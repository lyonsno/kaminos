import { captureQueuePrefix } from './queue-prefix.js';
import { createWebGpuInferenceControl } from './inference-control.js';
import { createApplicationLifetime } from './application-settlement.js';

// The runner sequences model work. Its lifetime owns the queue, pending
// handbacks, admission and retirement across preparation and invocation.
export function createWebGpuApplicationRunner({ session, device, foreground, routeId,
  label, phase, runtimeLabel, prepare, execute, scheduling = {},
  assertOpen, getError, onFatal, settle, weights } = {}) {
  const owner = createApplicationLifetime({ session, device, foreground, onFatal, settle });
  let active = null, warming = null;
  const reason = value => value?.name === 'AbortError' ? value
    : new DOMException(String(value?.message ?? value ?? `${label} stopped`), 'AbortError');
  const checkResult = signal => {
    const error = getError();
    if (error) throw error;
    signal.throwIfAborted();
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

  function warmup(work) {
    assertOpen();
    if (warming) throw Error('a warmup is already running');
    const abort = new AbortController();
    const result = owner.admit({ routeId, runId: `${runtimeLabel}-warmup:${crypto.randomUUID()}`,
      signal: abort.signal, message: `${label} warmup cleanup failed` }, async () => {
      assertOpen();
      const value = await work();
      checkResult(abort.signal);
      return value;
    });
    warming = abort;
    return result.finally(() => { warming = null; });
  }

  function run({ signal, cooperative = true, scheduling: runScheduling = {}, ...options } = {}) {
    assertOpen();
    owner.assertOpen();
    if (active) throw new Error(`a ${label} is already running`);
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
      else await prepare(abort.signal);
      abort.signal.throwIfAborted();
      const runId = `${runtimeLabel}:${crypto.randomUUID()}`;
      const result = await owner.admit({ routeId, runId, signal: abort.signal, message: `${label} cleanup failed`,
        onQueued: () => { current.phase = 'queued'; },
        onFinishing: () => { current.phase = 'finishing'; },
      }, async run => {
        assertOpen();
        current.phase = phase;
        if (!cooperative) return execute(options, null);
        const { frames } = run;
        await run.register({ runtimeLabel, foregroundOpportunities: frames.foregroundOpportunities });
        // CPU preparation/reloads and a pause share one ordered window stream.
        let tail = Promise.resolve();
        const withForeground = (name, work) => {
          const window = tail.then(() => frames.withForeground(name, work));
          tail = window.catch(() => {});
          return window;
        };
        run.control = current.control = createWebGpuInferenceControl({ queue: owner.queue, signal: abort.signal, withForeground });
        const { runtime } = run.modelRoute;
        return runtime.runInvocation({ invocationId: runId }, invocation => execute(options, {
          ...scheduling, ...runScheduling, runtime, invocation,
          control: current.control, signal: abort.signal, withForeground }));
      });
      checkResult(abort.signal);
      return result;
    }).finally(() => {
      signal?.removeEventListener('abort', forward);
      active = null;
    });
    return current.promise;
  }

  function retire(pending, release) {
    warming?.abort(reason(`${label} destroyed`));
    return owner.retire(Promise.allSettled([active?.promise, pending]), release);
  }

  return Object.freeze({ allocations: owner.allocations, run, warmup, retire, load, prepareWeights: (work, discard) => owner.prepare(runtimeLabel, work, discard),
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
