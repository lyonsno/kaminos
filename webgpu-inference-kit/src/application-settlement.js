import { quarantineForegroundRun } from './foreground-opportunity.js';
import { captureQueuePrefix } from './queue-prefix.js';

// A retry resumes at the first unfinished action, including async model callbacks.
function cleanup(steps) {
  let index = 0, result;
  return async () => {
    while (index < steps.length) {
      result = await steps[index]();
      index++;
    }
    return result;
  };
}

function detach(session, route) {
  return cleanup([() => route.drain(), () => session.unregisterRoute(route.routeId)]);
}

// One owner per model instance. Runs come and go; the submitting queue and any
// obligations left by a failed run must survive until the last resource is gone.
export function createApplicationLifetime({ session, device = session.device, foreground, onFatal, settle }) {
  const queue = device?.queue;
  let flight, held, retirement, releaseAll, loadFailure;
  function assertOpen() {
    if (releaseAll) throw Error('application is retiring');
    if (held) throw held.error;
    if (loadFailure) throw loadFailure;
    if (!queue || session.device !== device || session.queue !== queue || device.queue !== queue
        || (foreground?.device && foreground.device !== device)
        || (foreground?.queue && foreground.queue !== queue)) {
      throw Error('application must use the session device and queue');
    }
  }
  assertOpen();

  function checkRoute(route) {
    if (route.runtime?.device !== device || route.runtime.queue !== queue) {
      throw Error('registered runtime must use the application device and queue');
    }
  }

  function admit({ routeId, runId, signal, runtimeOptions, message, onQueued, onFinishing, direct = false }, execute) {
    assertOpen();
    if (flight) throw Error('a model operation is already admitted');
    const run = {
      queuedModel: direct,
      async register(runtimeOptions) {
        run.modelRoute = await session.registerRoute({ routeId, runtimeOptions });
        checkRoute(run.modelRoute);
        signal.throwIfAborted();
        return run.modelRoute;
      },
    };
    const settlement = createRunSettlement({ session, queue, settle, message, onFatal });
    async function runModel() {
      let failure;
      try {
        signal.throwIfAborted();
        assertOpen();
        // Remember the acquired handle even if a forwarding adapter loses it.
        const frames = await foreground.beginRun(runId, { routeId, onAcquired: value => { run.frames = value; } });
        if (!frames?.foregroundOpportunities || typeof frames.finish !== 'function' || typeof frames.withForeground !== 'function') {
          throw Error('invalid foreground run handle');
        }
        run.frames = frames;
        signal.throwIfAborted();
        return await execute(run);
      } catch (error) { failure = error; throw error; }
      finally {
        onFinishing?.();
        await settlement.finish(run, failure);
      }
    }
    flight = (async () => {
      // A private model route already enqueues the invocation itself.
      if (direct) return runModel();
      signal.throwIfAborted();
      const admission = await session.registerRoute({ routeId: `${routeId}:admission`, runtimeOptions });
      let job, failure;
      const cancel = () => job?.cancel('model stopped');
      try {
        signal.throwIfAborted();
        checkRoute(admission);
        onQueued?.();
        job = admission.enqueue({ jobId: runId, execute: runModel });
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        const result = await job.completion;
        if (settlement.error) throw settlement.error;
        if (result.status !== 'succeeded') {
          if (signal.aborted && settlement.failure && settlement.failure !== signal.reason) {
            throw new AggregateError([signal.reason, settlement.failure], 'model stopped with an execution failure');
          }
          signal.throwIfAborted();
          throw settlement.failure ?? Object.assign(Error(result.failure?.message ?? result.status), {
            name: result.failure?.name ?? 'Error' });
        }
        return result.output;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        signal.removeEventListener('abort', cancel);
        await settlement.drain(admission, failure);
      }
    })().finally(() => {
      if (settlement.error) held = settlement;
      flight = null;
    });
    return flight;
  }

  // Uploads use FIFO admission, but leave the renderer in idle service. Some
  // models borrow this route as their resident weights; others attach their own.
  let loading, releaseWeights, detachUpload, releaseUpload, loaded = false;
  async function unload() {
    if (releaseWeights) await releaseWeights();
    releaseWeights = null;
    loaded = false;
    if (detachUpload) await detachUpload();
    detachUpload = null;
    releaseUpload?.();
    releaseUpload = null;
  }

  function load({ signal, routeId, runtimeOptions, jobPrefix, resident, upload, release }, progress) {
    assertOpen();
    if (loading) return loading;
    if (loaded) return Promise.resolve();
    loading = (async () => {
      signal.throwIfAborted();
      const jobId = `${jobPrefix}:${crypto.randomUUID()}`;
      releaseUpload = foreground?.retainUpload?.(jobId);
      const route = await session.registerRoute({ routeId, runtimeOptions });
      detachUpload = detach(session, route);
      let job, failure;
      const cancel = () => job?.cancel('load cancelled');
      try {
        signal.throwIfAborted();
        checkRoute(route);
        job = route.enqueue({ jobId, execute: async () => {
          signal.throwIfAborted();
          assertOpen();
          releaseWeights = release;
          try {
            await upload(route, progress, checkRoute);
            await captureQueuePrefix(queue);
          } catch (error) {
            failure = error;
            // A failed upload can still leave commands in flight. Retain its
            // allocations if destruction has taken over or the fence is invalid.
            if (!releaseAll) {
              try {
                await captureQueuePrefix(queue);
                if (!releaseAll) { await releaseWeights(); releaseWeights = null; }
              } catch (cleanupError) {
                failure = loadFailure = Object.assign(new AggregateError([error, cleanupError], 'load cleanup failed'), { gpuRouteHeld: true });
                onFatal(failure);
              }
            }
            throw failure;
          }
        } });
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        const result = await job.completion;
        if (failure && releaseWeights && !releaseAll) throw failure;
        signal.throwIfAborted();
        if (result.status !== 'succeeded') throw failure ?? Object.assign(Error(result.failure?.message ?? result.status), {
          name: result.failure?.name ?? 'Error' });
        loaded = true;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        signal.removeEventListener('abort', cancel);
        if (!releaseAll && (loaded ? !resident : !releaseWeights)) {
          try { await detachUpload(); detachUpload = null; }
          catch (error) {
            const cause = failure ? new AggregateError([failure, error], 'load route cleanup failed') : error;
            loadFailure = Object.assign(cause, { gpuRouteHeld: true });
            onFatal(loadFailure);
            throw loadFailure;
          }
        }
      }
    })().finally(() => {
      loading = null;
      if (!loadFailure && !releaseAll) {
        releaseUpload?.();
        releaseUpload = null;
      }
    });
    return loading;
  }

  async function recover() {
    try {
      await captureQueuePrefix(queue);
      await held?.recover();
      held = null;
    } catch (error) {
      const causes = held ? [held.error, error] : [error];
      throw Object.assign(new AggregateError(causes, `GPU retirement failed: ${error.message}`), { gpuRouteHeld: true });
    }
  }

  function retire(pending, release) {
    if (retirement) return retirement;
    releaseAll ??= cleanup([
      () => Promise.allSettled([pending, flight, loading]),
      recover,
      unload,
      ...(Array.isArray(release) ? release : release ? [release] : []),
    ]);
    retirement = Promise.resolve().then(releaseAll).catch(error => { retirement = null; throw error; });
    return retirement;
  }

  return { queue, assertOpen, admit, load, retire, get loading() { return loading; }, get loaded() { return loaded && !loadFailure; } };
}

// The model settles inside the admitted job. The admission itself can only
// drain outside that job. Preserve both errors even when the queue serializes one.
function createRunSettlement({ session, queue, settle, message, onFatal }) {
  const errors = [];
  let heldError, executionError, retained, resume, pendingAdmission;
  async function hold(run) {
    const causes = executionError ? [executionError, ...errors] : errors;
    heldError = Object.assign(new AggregateError(causes, message), { gpuRouteHeld: true });
    // Seal model admission and drain pending draws without acknowledging GPU
    // release. The service deliberately rejects its finish with this hold.
    if (run) retained = run;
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
    if (run.detachModel) {
      await run.detachModel();
      run.detachModel = null;
    }
    resume?.();
    resume = null;
    await run.frames.finish();
  }

  async function releaseAdmission() {
    await pendingAdmission();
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
    if (run.modelRoute) {
      const route = run.modelRoute;
      run.detachModel = run.queuedModel ? detach(session, route) : () => session.unregisterRoute(route.routeId);
    }
    try { await run.control?.close(); } catch (error) { errors.push(error); }
    run.control = null;
    // A caller hook can add work or fail, never certify this queue by itself.
    if (settle) {
      try {
        const hook = settle();
        if (typeof hook?.then !== 'function') throw new TypeError('queue settlement must return a Promise');
        await hook;
      } catch (error) { errors.push(error); }
    }
    try { await captureQueuePrefix(queue); } catch (error) { errors.push(error); }
    // Unregistering can destroy runtime buffers. Neither it nor the host's
    // frame handback is safe while GPU work is outstanding.
    if (!errors.length) {
      try { await handback(run); } catch (error) { errors.push(error); }
    }
    if (errors.length) await hold(run);
  }

  async function drain(admission, failure) {
    if (!heldError && failure) executionError = failure;
    pendingAdmission = detach(session, admission);
    try { await releaseAdmission(); }
    catch (error) { errors.push(error); await hold(); }
  }

  return { finish, drain, recover, get error() { return heldError; }, get failure() { return executionError; } };
}
