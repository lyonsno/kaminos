import { captureQueuePrefix } from './queue-prefix.js';
import { createApplicationLifetime } from './application-settlement.js';

// The runner sequences model work. Its lifetime owns the queue, pending
// handbacks, admission and retirement across preparation and invocation.
export function createWebGpuApplicationRunner({ session, device, foreground, routeId, identify, keepCompletedOnStop = false,
  label, phase, runtimeLabel, prepare, execute, scheduling = {},
  assertOpen, getError, onFatal, settle, weights, sleep, ownsResources = false } = {}) {
  const owner = createApplicationLifetime({ session, device, foreground, onFatal, settle, sleep, ownsResources });
  let active = null, warming = null, transferring = false;
  const reason = value => value?.name === 'AbortError' ? value
    : new DOMException(String(value?.message ?? value ?? `${label} stopped`), 'AbortError');
  const checkResult = (signal, keepCompleted = false) => {
    const error = getError();
    if (error) throw error;
    if (!keepCompleted) signal.throwIfAborted();
  };

  function load(progress) {
    assertOpen();
    return owner.load(weights, progress);
  }

  // A stopped invocation stops waiting; it does not cancel a shared download.
  async function waitForWeights(signal) {
    const pending = load();
    let abort;
    try {
      await Promise.race([pending, new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      })]);
    } finally { signal.removeEventListener('abort', abort); }
  }

  // The pipeline adopts the replacement after a successful upload. The
  // runner still owns a failed upload, including partial allocations.
  async function transferWeights({ signal, routeId, jobPrefix, upload, release }) {
    assertOpen();
    if (weights || active || warming || transferring) throw Error('cannot replace weights while the runner is busy or owns resident weights');
    transferring = true;
    try { await owner.load({ signal, routeId, jobPrefix, upload, release, transfer: true }); }
    finally { transferring = false; }
  }

  function warmup(work, { signal, routeId: warmupRoute = routeId, runId = `${runtimeLabel}-warmup:${crypto.randomUUID()}` } = {}) {
    assertOpen();
    if (warming) throw Error('a warmup is already running');
    if (transferring) throw Error('weights are being replaced');
    const abort = new AbortController();
    const stop = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    const result = owner.admit({ routeId: warmupRoute, runId,
      signal: stop, message: `${label} warmup cleanup failed` }, async () => {
      assertOpen();
      const value = await work();
      checkResult(stop);
      return value;
    });
    warming = abort;
    return result.finally(() => { warming = null; });
  }

  function run({ signal, cooperative = true, scheduling: runScheduling = {}, ...options } = {}) {
    assertOpen();
    owner.assertOpen();
    if (active) throw new Error(`a ${label} is already running`);
    if (transferring) throw Error('weights are being replaced');
    if (Object.hasOwn(options, 'schedule')) throw new Error('use scheduling here, or the model directly for an existing invocation');
    for (const key of ['runtime', 'invocation', 'control', 'signal', 'withForeground']) {
      if (Object.hasOwn(scheduling, key) || Object.hasOwn(runScheduling, key)) throw new Error(`${label} owns scheduling.${key}`);
    }
    const abort = new AbortController(), forward = () => abort.abort(reason(signal.reason));
    signal?.addEventListener('abort', forward, { once: true });
    if (signal?.aborted) forward();
    const current = { abort, control: null, phase: 'loading', cooperative, promise: null };
    active = current;
    current.promise = Promise.resolve().then(async () => {
      abort.signal.throwIfAborted();
      if (weights) await waitForWeights(abort.signal);
      else if (prepare) await prepare(abort.signal);
      abort.signal.throwIfAborted();
      // Only a host-supplied resolver may bind caller identity to admission.
      const identity = identify ? identify(options) : { routeId, runId: `${runtimeLabel}:${crypto.randomUUID()}` };
      const result = await owner.admit({ routeId: identity.routeId, runId: identity.runId,
        signal: abort.signal, message: `${label} cleanup failed`,
        onQueued: () => { current.phase = 'queued'; },
        onFinishing: () => { current.phase = 'finishing'; },
      }, async run => {
        assertOpen();
        current.phase = phase;
        if (!cooperative) return execute(options, null);
        return run.invoke(runtimeLabel, { ...scheduling, ...runScheduling }, schedule => {
          current.control = schedule.control;
          return execute(options, schedule);
        });
      });
      // Only a successful, fully settled invocation has a result to keep.
      checkResult(abort.signal, keepCompletedOnStop);
      return result;
    }).finally(() => {
      signal?.removeEventListener('abort', forward);
      active = null;
    });
    return current.promise;
  }

  function retire(pending, release, finalize) {
    warming?.abort(reason(`${label} destroyed`));
    return owner.retire(Promise.allSettled([active?.promise, pending]), release, finalize);
  }

  return Object.freeze({ allocations: owner.allocations, run, warmup, retire, load, transferWeights,
    prepareWeights: (work, discard, jobPrefix = runtimeLabel) => owner.prepare(jobPrefix, work, discard),
    get loading() { return owner.loading; },
    get loaded() { return owner.loaded; },
    settleUploads: () => captureQueuePrefix(owner.queue),
    pause: async () => active?.control ? active.control.pause() : null,
    resume: async () => active?.control ? active.control.resume() : null,
    stop: (message = 'stopped by user') => active?.abort.abort(reason(message)),
    get pending() { return active?.promise; },
    snapshot: () => ({ phase: active?.phase ?? null, cooperative: active?.cooperative ?? null,
      control: active?.control?.snapshot() ?? null }),
  });
}
