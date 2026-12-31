import { quarantineForegroundRun } from './foreground-opportunity.js';

function completion(session, settle) {
  const fence = settle ? settle() : session.device.queue.onSubmittedWorkDone();
  if (typeof fence?.then !== 'function') throw new TypeError('queue settlement must return a Promise');
  return fence;
}

// Destruction is a new attempt, not a replay of the run's rejected fence.
// The port still owns its model, session and device until this succeeds.
export async function settleForRelease(session, held) {
  try {
    await completion(session);
    await held?.recover();
  } catch (error) {
    const causes = held ? [held.error, error] : [error];
    throw Object.assign(new AggregateError(causes, 'GPU retirement failed'), { gpuRouteHeld: true });
  }
}

// One admission, two lifetimes: settle the model inside the job, then drain
// the outer route. Queue receipts carry only name/message, not the hold.
export function createApplicationSettlement({ session, settle, message, onFatal }) {
  const errors = [];
  let heldError, executionError, retained, resume, pendingAdmission;
  async function hold(run) {
    const causes = executionError ? [executionError, ...errors] : errors;
    heldError = Object.assign(new AggregateError(causes, message), { gpuRouteHeld: true });
    // Seal model admission and drain pending draws without acknowledging GPU
    // release. The service deliberately rejects its finish with this hold.
    if (run) retained = { frames: run.frames, modelRoute: run.modelRoute };
    try { if (run) resume = await run.frames[quarantineForegroundRun]?.(heldError); }
    catch (error) {
      if (error !== heldError && !errors.includes(error)) {
        errors.push(error);
        heldError.errors.push(error);
      }
    }
    onFatal(heldError);
    throw heldError;
  }

  async function handback(run) {
    if (run.modelRoute) {
      session.unregisterRoute(run.modelRoute.routeId);
      run.modelRoute = null;
    }
    resume?.();
    resume = null;
    await run.frames.finish();
  }

  async function releaseAdmission() {
    if (!pendingAdmission.drained) {
      await pendingAdmission.route.drain();
      pendingAdmission.drained = true;
    }
    session.unregisterRoute(pendingAdmission.route.routeId);
    pendingAdmission = null;
  }

  async function recover() {
    if (pendingAdmission) await releaseAdmission();
    if (retained) await handback(retained);
    retained = null;
  }

  async function finish(run, failure) {
    executionError = failure;
    if (!run.frames) return;
    try { await run.control?.close(); } catch (error) { errors.push(error); }
    run.control = null;
    try { await completion(session, settle); } catch (error) { errors.push(error); }
    // Unregistering can destroy runtime buffers. Neither it nor the host's
    // frame handback is safe while GPU work is outstanding.
    if (!errors.length) {
      try { await handback(run); } catch (error) { errors.push(error); }
    }
    if (errors.length) await hold(run);
  }

  async function drain(admission) {
    pendingAdmission = { route: admission, drained: false };
    try { await releaseAdmission(); }
    catch (error) { errors.push(error); await hold(); }
  }

  return { finish, drain, recover, get error() { return heldError; }, get failure() { return executionError; } };
}
