import { createWebGpuForegroundService, createWebGpuApplicationRunner, createWebGpuInferenceSession,
  requestBrowserWebGpuDevice } from '../../webgpu-inference-kit/src/core.js';
import { createSuperMatAdapter, superMatDeviceOptions, SUPERMAT_ROUTE_ID } from './supermat-route.js';

export const SUPERMAT_HOSTED_WEIGHTS_URL = 'https://huggingface.co/BasinShapers/supermat-webgpu-weights/resolve/7cd6ed65c0c4db59f9cdf431f3ad6316d4ca7f49/f16/';
// Application lifecycle around the existing adapter. Loading keeps a resident resource route;
// each inference takes session admission before acquiring its foreground run and model runtime.
export async function createSuperMatApp({ device, session, foreground, gpu = globalThis.navigator?.gpu,
  adapterName = 'supermat-app', weightsUrl = SUPERMAT_HOSTED_WEIGHTS_URL, adapterOptions = {},
  scheduling = {}, onProgress, load = true, Adapter = createSuperMatAdapter,
  routeId = `${SUPERMAT_ROUTE_ID}:${crypto.randomUUID()}` } = {}) {
  const ownsDevice = !device && !session, ownsSession = !session, ownsForeground = !foreground;
  if (session && !foreground) throw Error('a shared SuperMat session requires its host foreground service');
  if (session && device && device !== session.device) throw Error('SuperMat session and device must match');
  if (Object.hasOwn(adapterOptions, 'retain')) throw Error('the SuperMat app owns adapterOptions.retain');
  for (const name of ['route', 'weightsUrl', 'signal', 'onProgress']) {
    if (Object.hasOwn(adapterOptions, name)) throw Error(`use the SuperMat app option ${name} instead of adapterOptions.${name}`);
  }
  device ??= session?.device;
  let adapter = null, runner = null, destroyed = false, fatal = null;
  const loadAbort = new AbortController();
  function assertOpen() {
    if (destroyed) throw Error('this SuperMat app has been destroyed');
    if (fatal) throw fatal;
    if (session.snapshot().status !== 'active') throw Error('SuperMat inference session is not active');
  }
  const onGpuError = event => { fatal = event.error ?? Error('SuperMat GPU error'); runner?.stop(fatal); loadAbort.abort(fatal); };
  try {
    let context;
    if (!device) {
      if (!gpu) throw Error('WebGPU is unavailable');
      context = await requestBrowserWebGpuDevice(gpu, await superMatDeviceOptions(gpu, { adapterName }));
      device = context.device;
    }
    if (session && session.queue !== device.queue) throw Error('SuperMat session must use the device queue');
    if (foreground && (foreground.device !== device || foreground.queue !== device.queue)) throw Error('SuperMat foreground and device must match');
    session ??= await createWebGpuInferenceSession({ sessionId: `supermat-app:${crypto.randomUUID()}`, device,
      ...(context ? { adapter: context.adapter, backendIdentity: context.backendIdentity } : { adapterName }) });
    foreground ??= createWebGpuForegroundService({ device, routeId });
    device.addEventListener?.('uncapturederror', onGpuError);
    device.lost.then(info => {
      if (destroyed) return;
      fatal = Error(`SuperMat device lost: ${info.reason}: ${info.message}`);
      runner?.stop(fatal); loadAbort.abort(fatal);
    });
  } catch (error) {
    if (ownsSession) session?.close();
    if (ownsDevice) device?.destroy();
    throw error;
  }

  runner = createWebGpuApplicationRunner({ session, device, foreground, routeId,
    label: 'SuperMat inference', phase: 'inferring', runtimeLabel: 'supermat-app', scheduling, assertOpen,
    getError: () => fatal, onFatal: error => { fatal = error; },
    weights: {
      signal: loadAbort.signal, routeId: `${routeId}:weights`, jobPrefix: 'supermat-load', resident: true,
      async upload(route, progress = onProgress, { retain }) {
        assertOpen();
        adapter = await Adapter({ ...adapterOptions, route, weightsUrl, onProgress: progress, signal: loadAbort.signal, retain });
      },
      async release() { await adapter?.release(); adapter = null; },
    },
    execute: (options, schedule) => adapter.run(schedule ? { ...options, schedule } : options),
  });
  const { run: infer, pause, resume, stop } = runner;

  const loadWeights = runner.load;
  function snapshot() { const run = runner.snapshot();
    return { loaded: runner.loaded, destroyed, ...run, phase: run.phase ?? (runner.loading ? 'loading' : 'idle'),
    error: fatal?.message ?? null, routeId,
    ownership: { device: ownsDevice ? 'owned' : 'borrowed', session: ownsSession ? 'owned' : 'borrowed', foreground: ownsForeground ? 'owned' : 'borrowed' } }; }
  function destroy() {
    if (!destroyed) {
      destroyed = true; stop('SuperMat app destroyed'); loadAbort.abort(new DOMException('SuperMat app destroyed', 'AbortError'));
    }
    return runner.retire(null, [
      () => ownsForeground && foreground.dispose(),
      () => device.removeEventListener?.('uncapturederror', onGpuError),
    ], [
      () => ownsSession && session.close(),
      () => { if (ownsDevice) device.destroy(); },
    ]);
  }
  const app = Object.freeze({ device, session, foreground, routeId, get adapter() { return adapter; },
    load: loadWeights, infer, pause, resume, stop, snapshot, destroy });
  if (load) { try { await loadWeights(); } catch (error) {
    try { await destroy(); } catch (cleanup) {
      throw Object.assign(new AggregateError([error, cleanup], 'SuperMat setup cleanup failed'),
        { gpuRouteHeld: cleanup.gpuRouteHeld, retryCleanup: destroy });
    }
    throw error;
  } }
  return app;
}
