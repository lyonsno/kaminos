import { observeForegroundRun, quarantineForegroundRun } from './foreground-opportunity.js';
import { assertRelease, bindAllocationScope, createWebGpuAllocationScope } from './buffer-group.js';
import { captureQueuePrefix } from './queue-prefix.js';
import { createWebGpuInferenceControl } from './inference-control.js';
import { isResourceStop } from './resource-factory.js';

// A retry resumes at the first unfinished action, including async model callbacks.
function cleanup(steps) {
  let index = 0, result;
  return async () => {
    while (index < steps.length) {
      result = assertRelease(await steps[index]());
      index++;
    }
    return result;
  };
}

function detach(session, route) {
  return cleanup([() => route.drain(), () => session.unregisterRoute(route.routeId)]);
}

function loadingCauses(signal, ...errors) {
  if (signal.aborted) errors.unshift(signal.reason);
  return [...new Set(errors)];
}

// One owner per model instance. Runs come and go; the submitting queue and any
// obligations left by a failed run must survive until the last resource is gone.
export function createApplicationLifetime({ session, device = session.device, foreground, onFatal, settle, sleep, ownsResources }) {
  const allocations = createWebGpuAllocationScope(device);
  const { queue } = allocations;
  let flight, held, retirement, releaseAll, loadFailure;
  function assertOpen() {
    if (releaseAll) throw Error('application is retiring or already destroyed');
    if (held) throw held.error;
    if (loadFailure) throw loadFailure;
    // Legacy session adapters only expose device. Every route still has to
    // report the actual submitting queue before it can do any work.
    if (!queue || session.device !== device || ('queue' in session && session.queue !== queue) || device.queue !== queue
        || (foreground?.device && foreground.device !== device)
        || (foreground?.queue && foreground.queue !== queue)) {
      throw Error('application must use the session device and queue');
    }
  }
  assertOpen();

  // Older device-only facades provide neither claim. They retain their
  // original handback callbacks, not authority over a Kit-owned device.
  let releaseModel;
  function retainModel() { releaseModel ??= session.retainApplication?.(); }
  if (ownsResources) retainModel();
  const retainWork = id => session.retainApplicationWork?.(id) ?? foreground?.retainUpload?.(id);

  function checkRoute(route) {
    if (route.runtime?.device !== device || route.runtime.queue !== queue) {
      throw Error('registered runtime must use the application device and queue');
    }
    route[bindAllocationScope]?.(allocations);
  }

  function admit({ routeId, runId, signal, runtimeOptions, message, onQueued, onFinishing }, execute) {
    assertOpen();
    if (flight) throw Error('a model operation is already admitted');
    const run = {
      async invoke(runtimeLabel, scheduling, work) {
        const { frames } = run;
        run.modelRoute = await session.registerRoute({ routeId,
          runtimeOptions: { runtimeLabel, sleep, invocationSignal: signal, foregroundOpportunities: frames.foregroundOpportunities } });
        checkRoute(run.modelRoute);
        signal.throwIfAborted();
        // CPU work, readbacks and pause all borrow the same foreground window.
        // Each caller sees its own outcome; settlement waits for the whole line.
        run.windows = Promise.resolve();
        const withForeground = (phase, task) => {
          if (!run.windows) return Promise.reject(Error('foreground run is finishing or finished'));
          const window = run.windows.then(() => frames.withForeground(phase, task));
          run.windows = window.catch(() => {});
          return window;
        };
        const control = run.control = createWebGpuInferenceControl({ queue, signal, withForeground });
        const { runtime } = run.modelRoute;
        return runtime.runInvocation({ invocationId: runId }, invocation =>
          work({ ...scheduling, runtime, invocation, control, signal, withForeground }));
      },
    };
    const settlement = createRunSettlement({ session, queue, allocations, settle, message, onFatal, signal });
    let releaseRun;
    async function runModel() {
      let failure;
      try {
        signal.throwIfAborted();
        assertOpen();
        releaseRun = session.retainApplicationWork?.(runId);
        // Observe the actual service, not a possibly unrelated page host.
        const observe = foreground[observeForegroundRun]?.(runId, routeId);
        let frames;
        try {
          frames = await foreground.beginRun(runId, { routeId, onAcquired: value => { run.frames = value; } });
        } finally {
          run.frames = observe?.(frames) || run.frames;
        }
        if (observe && !run.frames) throw Error('foreground run was not acquired');
        if (!frames?.foregroundOpportunities || typeof frames.finish !== 'function' || typeof frames.withForeground !== 'function') {
          throw Error('invalid foreground run handle');
        }
        // A wrapper may observe finish(), but it cannot redirect this run to
        // earlier windows or take away the original quarantine capability.
        run.frames ??= frames;
        if (frames.foregroundOpportunities !== run.frames.foregroundOpportunities ||
            frames.withForeground !== run.frames.withForeground) throw Error('different foreground run returned');
        if (frames.finish !== run.frames.finish) run.finishWrapper = () => frames.finish();
        signal.throwIfAborted();
        return await execute(run);
      } catch (error) { failure = error; throw error; }
      finally {
        onFinishing?.();
        await settlement.finish(run, failure);
      }
    }
    flight = (async () => {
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
        // A cancelled queue entry can skip runModel entirely. Its route
        // still belongs to us until detach (or an explicit retry) succeeds.
        releaseRun ??= session.retainApplicationWork?.(runId);
        await settlement.drain(admission, failure);
      }
    })().finally(() => {
      if (settlement.error) held = { ...settlement, releaseRun };
      else releaseRun?.();
      flight = null;
    });
    return flight;
  }

  // Uploads use FIFO admission, but leave the renderer in idle service. Some
  // models borrow this route as their resident weights; others attach their own.
  let loading, releaseWeights, detachUpload, releaseUpload, loaded = false;
  async function unload() {
    if (releaseWeights) assertRelease(await releaseWeights());
    releaseWeights = null;
    loaded = false;
    if (detachUpload) await detachUpload();
    detachUpload = null;
  }

  // Some loaders invoke a scheduled warmup between uploads. Holding a FIFO job
  // around the loader would deadlock that warmup. Track the outer upload on
  // the host instead; a quarantined inner run already holds the same prefix.
  let preparing;
  function prepare(jobPrefix, work, discard) {
    assertOpen();
    if (preparing || loading || loaded) throw Error('another weight set is already owned');
    retainModel();
    releaseUpload = retainWork(`${jobPrefix}:${crypto.randomUUID()}`);
    preparing = Promise.resolve().then(() => {
      assertOpen();
      return trackedPreparation(work, discard);
    }).finally(() => { preparing = null; });
    return preparing;
  }

  async function trackedPreparation(work, discard) {
    const failures = [];
    try { return await work(); }
    catch (error) { failures.push(error); throw error; }
    finally {
      try {
        if (!held?.quarantined) await allocations.settle(() => !held && !releaseAll);
        // On failure the partial model is still ours until its teardown
        // succeeds, or explicit retirement retries that same callback.
        if (!held && !releaseAll) {
          if (failures.length) await discard?.();
          releaseUpload?.();
          releaseUpload = null;
        }
      } catch (error) {
        loadFailure = Object.assign(new AggregateError([...failures, error],
          'preparation did not settle'), { gpuRouteHeld: true });
        onFatal(loadFailure);
        throw loadFailure;
      }
    }
  }

  function load({ signal, routeId, runtimeOptions, jobPrefix, resident, upload, release, transfer = false }, progress) {
    assertOpen();
    // A replacement is handed to the pipeline only after prefix completion and
    // detachment. Never let it alias another upload's promise or retained weights.
    if (preparing || (transfer && (loading || loaded))) throw Error('another weight set is already owned');
    if (loading) return loading;
    if (loaded) return Promise.resolve();
    retainModel();
    loading = (async () => {
      signal.throwIfAborted();
      const jobId = `${jobPrefix}:${crypto.randomUUID()}`;
      releaseUpload = retainWork(jobId);
      const route = await session.registerRoute({ routeId, runtimeOptions });
      const releaseRoute = detach(session, route);
      detachUpload = () => {
        // A resident model can outlive the idle session that drained and
        // detached its route. Its own buffers and listeners still need cleanup.
        if (resident && route.snapshot?.().status === 'detached' && session.snapshot?.().status === 'closed') return;
        return releaseRoute();
      };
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
            // The adapter cannot release resources via an object it has not
            // returned yet. Keep its partial cleanup until ownership transfers.
            const retain = cleanup => { releaseWeights = cleanup; };
            await upload(route, progress, { checkRoute, retain });
            releaseWeights = release;
            // Retirement owns the prefix if it cancelled this upload. Do not
            // report a second settlement error as an unrelated load failure.
            if (releaseAll) signal.throwIfAborted();
            await captureQueuePrefix(queue);
            signal.throwIfAborted();
          } catch (error) {
            failure = error;
            // A failed upload can still leave commands in flight. Retain its
            // allocations if destruction has taken over or the fence is invalid.
            if (!releaseAll) {
              try {
                await allocations.settle(() => !releaseAll);
                if (!releaseAll) {
                  assertRelease(await releaseWeights());
                  releaseWeights = null;
                }
              } catch (cleanupError) {
                failure = loadFailure = Object.assign(new AggregateError(loadingCauses(signal, error, cleanupError), 'load cleanup failed'), { gpuRouteHeld: true });
                onFatal(failure);
              }
            }
            throw failure;
          }
        } });
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        const result = await job.completion;
        if (failure) {
          if (failure === loadFailure || !signal.aborted || failure === signal.reason) throw failure;
          if (isResourceStop(failure, signal)) throw signal.reason;
          throw new AggregateError(loadingCauses(signal, failure), 'load stopped with an upload failure');
        }
        if (signal.aborted && releaseWeights && !releaseAll) {
          // Abort can race the queue delivering a successfully fenced upload.
          try { assertRelease(await releaseWeights()); releaseWeights = null; }
          catch (error) {
            loadFailure = Object.assign(new AggregateError([signal.reason, error], 'cancelled upload cleanup failed'), { gpuRouteHeld: true });
            onFatal(loadFailure);
            throw loadFailure;
          }
        }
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
      if (transfer) {
        releaseWeights = null;
        loaded = false;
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

  function reserveRetirement() {
    const id = 'retirement:' + crypto.randomUUID();
    return session.retainApplicationWork?.(id) ?? foreground?.retainRetirement?.() ?? foreground?.retainUpload?.(id);
  }

  async function recover() {
    try {
      await allocations.settle();
      await held?.recover(() => {
        // The run reservation ends with handback; the remaining resident
        // disposal is still ours even if a model's destroy later fails.
        releaseUpload ??= reserveRetirement();
      });
      held?.releaseRun?.();
      held = null;
    } catch (error) {
      const causes = held ? [held.error, error] : [error];
      throw Object.assign(new AggregateError(causes, `GPU retirement failed: ${error.message}`), { gpuRouteHeld: true });
    }
  }

  function retire(pending, release, finalize) {
    if (retirement) return retirement;
    // The host can retire in the same turn as destroy(). An upload already
    // pins it; a quarantined run transfers its reservation in recover().
    if (!releaseAll) {
      if (!held?.quarantined) releaseUpload ??= reserveRetirement();
      const dispose = cleanup([
        () => Promise.allSettled([pending, flight, loading, preparing]),
        recover,
        unload,
        ...(Array.isArray(release) ? release : release ? [release] : []),
      ]);
      // Closing a private session is a separate, retryable finalizer. Drop
      // claims only after the last model-owned release actually succeeds.
      const finish = finalize && cleanup(Array.isArray(finalize) ? finalize : [finalize]);
      releaseAll = async () => {
        const result = await dispose();
        releaseModel?.();
        releaseModel = null;
        releaseUpload?.();
        releaseUpload = null;
        return finish ? finish() : result;
      };
    }
    retirement = Promise.resolve().then(releaseAll).catch(error => { retirement = null; throw error; });
    return retirement;
  }

  return { queue, allocations, assertOpen, admit, load, prepare, retire, get loading() { return loading ?? preparing; }, get loaded() { return loaded && !loadFailure; } };
}

// The model settles inside the admitted job. The admission itself can only
// drain outside that job. Preserve both errors even when the queue serializes one.
function createRunSettlement({ session, queue, allocations, settle, message, onFatal, signal }) {
  const errors = [];
  let heldError, executionError, retained, resume, pendingAdmission;
  async function hold(run) {
    const causes = [...new Set([
      ...(signal.aborted ? [signal.reason] : []),
      ...(executionError ? [executionError] : []),
      ...errors,
    ])];
    heldError = Object.assign(new AggregateError(causes, message), { gpuRouteHeld: true });
    // Seal model admission and drain pending draws without acknowledging GPU
    // release. The service deliberately rejects its finish with this hold.
    if (run) retained = run;
    try { if (run) resume = await run.frames[quarantineForegroundRun]?.(heldError); }
    catch (error) {
      if (error !== heldError && !causes.includes(error)) {
        errors.push(error);
        heldError.errors.push(error);
      }
    }
    onFatal(heldError);
    throw heldError;
  }

  async function handback(run, beforeFinish) {
    if (run.detachModel) {
      await run.detachModel();
      run.detachModel = null;
    }
    beforeFinish?.();
    if (resume) {
      run.endQuarantine = resume();
      resume = null;
    }
    if (run.finishWrapper) await run.finishWrapper();
    await run.frames.finish();
    run.endQuarantine?.();
  }

  async function releaseAdmission() {
    await pendingAdmission();
    pendingAdmission = null;
  }

  async function recover(beforeFinish) {
    if (pendingAdmission) await releaseAdmission();
    if (retained) await handback(retained, beforeFinish);
    retained = null;
  }

  async function finish(run, failure) {
    executionError = failure;
    if (!run.frames) return;
    if (run.modelRoute) {
      const route = run.modelRoute;
      run.detachModel = () => session.unregisterRoute(route.routeId);
    }
    try { await run.control?.close(); } catch (error) { errors.push(error); }
    run.control = null;
    // An early Promise.all rejection can leave another window running. Seal
    // admission before waiting, and close pause first so it can relinquish one.
    const windows = run.windows;
    run.windows = null;
    if (windows) await windows;
    // A caller hook can add work or fail, never certify this queue by itself.
    if (settle) {
      try { await settle(); } catch (error) { errors.push(error); }
    }
    try { await allocations.settle(() => !errors.length); } catch (error) { errors.push(error); }
    // Unregistering can destroy runtime buffers. Neither it nor the host's
    // frame handback is safe while GPU work is outstanding.
    if (!errors.length) {
      try { await handback(run); } catch (error) { errors.push(error); }
    }
    if (errors.length) await hold(run);
  }

  async function drain(admission, failure) {
    if (!heldError && failure) executionError ??= failure;
    pendingAdmission = detach(session, admission);
    try { await releaseAdmission(); }
    catch (error) { errors.push(error); await hold(); }
  }

  return { finish, drain, recover, get quarantined() { return !!resume; }, get error() { return heldError; }, get failure() { return executionError; } };
}
