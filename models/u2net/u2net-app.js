import { createWebGpuForegroundService, createWebGpuApplicationRunner, createWebGpuInferenceSession,
  requestBrowserWebGpuDevice } from '../../webgpu-inference-kit/src/core.js';
import { loadU2NetPackage, createU2NetRunner } from './u2net-webgpu.js';
import { removeForegroundU2Net } from './rembg-u2net.js';
export const U2NET_ROUTE_ID = 'u2net.foreground-removal';

export const U2NET_HOSTED_WEIGHTS_URL = 'https://huggingface.co/BasinShapers/u2net-webgpu/resolve/f4f82a54b6e8d7ffd4321005dbff1cb03198c78b/f32/';
// Application lifecycle around the existing U2Net producer. Loading keeps a resident route;
// each inference takes session admission before acquiring its foreground run and model runtime.
export async function createU2NetApp({ device, session, foreground, gpu = globalThis.navigator?.gpu,
  adapterName = 'u2net-app', weightsUrl = U2NET_HOSTED_WEIGHTS_URL,
  scheduling = {}, onProgress, load = true, loadPackage = loadU2NetPackage,
  routeId = `${U2NET_ROUTE_ID}:${crypto.randomUUID()}` } = {}) {
  const ownsDevice = !device && !session, ownsSession = !session, ownsForeground = !foreground;
  if (session && !foreground) throw Error('a shared U2Net session requires its host foreground service');
  if (session && device && device !== session.device) throw Error('U2Net session and device must match');
  device ??= session?.device;
  let adapter = null, runner = null, destroyed = false, fatal = null;
  const loadAbort = new AbortController();
  function assertOpen() {
    if (destroyed) throw Error('this U2Net app has been destroyed');
    if (fatal) throw fatal;
    if (session.snapshot().status !== 'active') throw Error('U2Net inference session is not active');
  }
  const onGpuError = event => { fatal = event.error ?? Error('U2Net GPU error'); runner?.stop(fatal); loadAbort.abort(fatal); };
  try {
    let context;
    if (!device) {
      if (!gpu) throw Error('WebGPU is unavailable');
      context = await requestBrowserWebGpuDevice(gpu, { adapterName });
      device = context.device;
    }
    if (session && session.queue !== device.queue) throw Error('U2Net session must use the device queue');
    if (foreground && (foreground.device !== device || foreground.queue !== device.queue)) throw Error('U2Net foreground and device must match');
    session ??= await createWebGpuInferenceSession({ sessionId: `u2net-app:${crypto.randomUUID()}`, device,
      ...(context ? { adapter: context.adapter, backendIdentity: context.backendIdentity } : { adapterName }) });
    foreground ??= createWebGpuForegroundService({ device, routeId });
    device.addEventListener?.('uncapturederror', onGpuError);
    device.lost.then(info => {
      if (destroyed) return;
      fatal = Error(`U2Net device lost: ${info.reason}: ${info.message}`);
      runner?.stop(fatal); loadAbort.abort(fatal);
    });
  } catch (error) {
    if (ownsSession) session?.close();
    if (ownsDevice) device?.destroy();
    throw error;
  }

  runner = createWebGpuApplicationRunner({ session, device, foreground, routeId,
    label: 'U2Net inference', phase: 'inferring', runtimeLabel: 'u2net-app', scheduling, assertOpen,
    getError: () => fatal, onFatal: error => { fatal = error; },
    weights: {
      signal: loadAbort.signal, routeId: `${routeId}:weights`, jobPrefix: 'u2net-load', resident: true,
      async upload(_route, progress = onProgress, { retain }) {
        assertOpen();
        progress?.({phase:'loading'});
        const pkg = await loadPackage(weightsUrl, {signal: loadAbort.signal});
        loadAbort.signal.throwIfAborted();
        assertOpen();
        const model = createU2NetRunner({ ...pkg, device, retain });
        progress?.({phase:'loaded',source:pkg.graph.source,weights:pkg.graph.weights});
        adapter = model;
      },
      async release() { await adapter?.dispose(); adapter = null; },
    },
    execute: (options, schedule) => {
      for(const key of ['runner','foreground'])if(Object.hasOwn(options,key))throw Error(`U2Net app owns ${key}; use the low-level function directly`);
      return removeForegroundU2Net({...options,runner:adapter,schedule});
    },
  });
  const { run: removeForeground, pause, resume, stop } = runner;

  const loadWeights = runner.load;
  function snapshot() { const run = runner.snapshot();
    return { loaded: runner.loaded, destroyed, ...run, phase: run.phase ?? (runner.loading ? 'loading' : 'idle'),
    error: fatal?.message ?? null, routeId,
    ownership: { device: ownsDevice ? 'owned' : 'borrowed', session: ownsSession ? 'owned' : 'borrowed', foreground: ownsForeground ? 'owned' : 'borrowed' } }; }
  function destroy(reason) {
    if (!destroyed) {
      destroyed = true; stop('U2Net app destroyed');
      loadAbort.abort(reason ?? new DOMException('U2Net app destroyed', 'AbortError'));
    }
    return runner.retire(null, [
      () => ownsForeground && foreground.dispose(),
      () => device.removeEventListener?.('uncapturederror', onGpuError),
    ], [
      () => ownsSession && session.close(),
      () => { if (ownsDevice) device.destroy(); },
    ]);
  }
  const app = Object.freeze({ device, session, foreground, routeId, get model() { return adapter; },
    load: loadWeights, removeForeground, pause, resume, stop, snapshot, destroy });
  if (load) { try { await loadWeights(); } catch (error) {
    try { await destroy(); } catch (cleanup) {
      throw Object.assign(new AggregateError([error, cleanup], 'U2Net setup cleanup failed'),
        { gpuRouteHeld: cleanup.gpuRouteHeld, retryCleanup: destroy });
    }
    throw error;
  } }
  return app;
}
