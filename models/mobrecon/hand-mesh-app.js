import { createWebGpuApplicationRunner, createWebGpuForegroundService, createWebGpuInferenceSession,
  requestBrowserWebGpuDevice } from '../../webgpu-inference-kit/src/core.js';
import { createBrowserHandMeshRoute, HAND_MESH_ROUTE_ID } from './hand-mesh-route.js';

// Camera and input lifetime stay with the caller. A shared session serializes whole
// model operations; getFrame is evaluated after admission to avoid capturing stale input.
export async function createHandMeshApp({ device, session, foreground, gpu = globalThis.navigator?.gpu,
  adapterName = 'hand-mesh-app', mobreconPackageUrl, detectorPackageUrl, mobreconPackageSource,
  detectorPackageSource, onProgress, load = true, Route = createBrowserHandMeshRoute,
  routeId = `${HAND_MESH_ROUTE_ID}:${crypto.randomUUID()}` } = {}) {
  const ownsDevice = !device && !session, ownsSession = !session, ownsForeground = !foreground;
  if (session && !foreground) throw Error('a shared hand session requires its host foreground service');
  if (session && device && session.device !== device) throw Error('hand session and device must match');
  device ??= session?.device;
  let route = null, releasePartial, destroyed = false, fatal = null, runner;
  const loadAbort = new AbortController();
  function assertOpen() {
    if (destroyed) throw Error('this hand app has been destroyed');
    if (fatal) throw fatal;
    if (session.snapshot().status !== 'active') throw Error('hand inference session is not active');
  }
  const onFatal = error => { fatal = error; runner?.stop(error); loadAbort.abort(error); };
  const onGpuError = event => onFatal(event.error ?? Error('Hand WebGPU error'));
  try {
    let context;
    if (!device) { context = await requestBrowserWebGpuDevice(gpu, { adapterName }); device = context.device; }
    if (session && session.queue !== device.queue) throw Error('hand session must use the device queue');
    if (foreground && (foreground.device !== device || foreground.queue !== device.queue)) throw Error('hand foreground and device must match');
    session ??= await createWebGpuInferenceSession({ device, sessionId: `hand-app:${crypto.randomUUID()}`,
      ...(context ? { adapter: context.adapter, backendIdentity: context.backendIdentity } : { adapterName }) });
    foreground ??= createWebGpuForegroundService({ device, routeId });
    device.addEventListener?.('uncapturederror', onGpuError);
    device.lost.then(info => { if (!destroyed) onFatal(Error(`Hand device lost: ${info.reason}: ${info.message}`)); });
  } catch (error) {
    if (ownsForeground) await foreground?.dispose();
    if (ownsSession) session?.close();
    if (ownsDevice) device?.destroy();
    throw error;
  }
  runner = createWebGpuApplicationRunner({ session, device, foreground, routeId, label: 'hand inference', phase: 'inferring',
    runtimeLabel: 'hand-mesh-app', assertOpen, getError: () => fatal, onFatal,
    weights: {
      signal: loadAbort.signal, routeId: `${routeId}:load`, jobPrefix: 'hand-load', resident: false,
      async upload(_route, progress = onProgress, checkRoute) {
        assertOpen();
        route = await Route({ session, routeId, mobreconPackageUrl, detectorPackageUrl,
          checkRoute, retain: release => { releasePartial = release; },
          mobreconPackageSource, detectorPackageSource, signal: loadAbort.signal, onProgress: progress });
      },
      async release() {
        if (route) await route.release();
        else await releasePartial?.();
        route = null;
        releasePartial = null;
      },
    },
    execute: async ({ getFrame, handedness = 'right', acquisition, ...input }, schedule) => {
      const frame = getFrame ? await getFrame({ signal: schedule?.signal }) : input;
      schedule?.signal.throwIfAborted();
      assertOpen();
      if (!frame?.source) throw Error('hand inference requires a source frame');
      const width = frame.width ?? frame.source.videoWidth ?? frame.source.width;
      const height = frame.height ?? frame.source.videoHeight ?? frame.source.height;
      if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) throw Error('hand frame dimensions must be positive integers');
      const result = await route.infer({ ...input, ...frame, width, height, handedness,
        acquisition: { mode: 'detector', threshold: .8, padding: 1.4, onMiss: 'skip', ...acquisition }, schedule });
      return { ...result, input: { width, height, frameId: frame.frameId ?? null } };
    },
  });
  function infer(options = {}) {
    if (options.getFrame != null && typeof options.getFrame !== 'function') throw TypeError('getFrame must be a function');
    if (options.getFrame && options.source != null) throw Error('choose source or getFrame for hand input');
    return runner.run(options);
  }
  const loadWeights = runner.load;
  function snapshot() {
    const run = runner.snapshot();
    return { api: 'kaminos.hand-mesh-app.v0', ...run, phase: run.phase ?? (runner.loading ? 'loading' : 'idle'), loaded: runner.loaded, destroyed,
      error: fatal?.message ?? null, routeId, admission: 'whole-operation-fifo', gpuBoundary: 'detector-and-reconstruction',
      ownership: { device: ownsDevice ? 'owned' : 'borrowed', session: ownsSession ? 'owned' : 'borrowed', foreground: ownsForeground ? 'owned' : 'borrowed' } };
  }
  function destroy() {
    if (!destroyed) {
      destroyed = true; runner.stop('Hand app destroyed'); loadAbort.abort(new DOMException('Hand app destroyed', 'AbortError'));
    }
    return runner.retire(null, [
      () => ownsForeground && foreground.dispose(),
      () => ownsSession && session.close(),
      () => device.removeEventListener?.('uncapturederror', onGpuError),
      () => { if (ownsDevice) device.destroy(); },
    ]);
  }
  const app = Object.freeze({ device, session, foreground, routeId, get route() { return route; },
    get identity() { return route?.identity ?? null; }, get faces() { return route?.faces ?? null; },
    load: loadWeights, infer, pause: runner.pause, resume: runner.resume, stop: runner.stop, snapshot, destroy });
  if (load) { try { await loadWeights(); } catch (error) {
    try { await destroy(); } catch (cleanup) {
      throw Object.assign(new AggregateError([error, cleanup], 'Hand setup cleanup failed'),
        { gpuRouteHeld: error.gpuRouteHeld || cleanup.gpuRouteHeld, retryCleanup: destroy });
    }
    throw error;
  } }
  return app;
}
