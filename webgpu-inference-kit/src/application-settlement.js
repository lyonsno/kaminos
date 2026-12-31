import { quarantineForegroundRun } from './foreground-opportunity.js';

// One admission, two lifetimes: settle the model inside the job, then drain
// the outer route. Queue receipts carry only name/message, not the hold.
export function createApplicationSettlement({ session, settle, message, onFatal }) {
  const errors = [];
  let heldError, executionError;
  async function hold(frames) {
    const causes = executionError ? [executionError, ...errors] : errors;
    heldError = Object.assign(new AggregateError(causes, message), { gpuRouteHeld: true });
    // Seal model admission and drain pending draws without acknowledging GPU
    // release. The service deliberately rejects its finish with this hold.
    try { await frames?.[quarantineForegroundRun]?.(heldError); }
    catch (error) {
      if (error !== heldError && !errors.includes(error)) {
        errors.push(error);
        heldError.errors.push(error);
      }
    }
    onFatal(heldError);
    throw heldError;
  }

  async function finish(run, failure) {
    executionError = failure;
    if (!run.frames) return;
    try { await run.control?.close(); } catch (error) { errors.push(error); }
    run.control = null;
    try {
      const fence = settle ? settle() : session.device.queue.onSubmittedWorkDone();
      if (typeof fence?.then !== 'function') throw new TypeError('queue settlement must return a Promise');
      await fence;
    } catch (error) { errors.push(error); }
    // Unregistering can destroy runtime buffers. Neither it nor the host's
    // frame handback is safe while GPU work is outstanding.
    if (!errors.length) {
      try {
        if (run.modelRoute) session.unregisterRoute(run.modelRoute.routeId);
        await run.frames.finish();
      } catch (error) { errors.push(error); }
    }
    if (errors.length) await hold(run.frames);
  }

  async function drain(admission) {
    try { await admission.drain(); session.unregisterRoute(admission.routeId); }
    catch (error) { errors.push(error); await hold(); }
  }

  return { finish, drain, get error() { return heldError; }, get failure() { return executionError; } };
}
