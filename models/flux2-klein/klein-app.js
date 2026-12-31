import { KleinPipeline } from './klein-pipeline.js';
import { createWebGpuForegroundService, createWebGpuApplicationRunner, createWebGpuInferenceSession }
  from '../../webgpu-inference-kit/src/core.js';

export const KLEIN_ROUTE_ID = 'flux2-klein.text-to-image.webgpu-local.v0';

// The demo's cooperative lifecycle, usable without its canvas or scene. A caller can borrow the
// app's device/foreground service, or lend an existing session/device/foreground service to it.
// load:false exposes the app before the first download. Loading itself has no pause/stop contract.
export async function createKleinApp({ device, session, foreground, gpu = globalThis.navigator?.gpu,
  deviceDescriptor, adapterName = 'application-provided-device', pipelineOptions = {},
  Pipeline = KleinPipeline, load = true, onProgress, scheduling = {},
  routeId = `${KLEIN_ROUTE_ID}:${crypto.randomUUID()}` } = {}) {
  const ownsDevice = !device && !session, ownsSession = !session, ownsForeground = !foreground;
  if (session && !foreground) throw new Error('a shared Klein session requires its host foreground service');
  if (session && device && device !== session.device) throw new Error('Klein session and device must match');
  device ??= session?.device;
  if (device && !device.features?.has('shader-f16')) throw new Error('Klein requires shader-f16 on the effective device');
  if (foreground && device && (foreground.device !== device || foreground.queue !== device.queue)) {
    throw new Error('Klein foreground and device must match');
  }
  if (session && session.queue !== device.queue) throw new Error('Klein session must use the device queue');
  let pipeline, loading = null, loaded = false, runner = null, closing = null, destroyed = false, fatal = null;
  const onGpuError = event => { fatal ??= event.error ?? new Error('Klein WebGPU error'); runner?.stop(fatal); };
  function assertOpen() {
    if (destroyed) throw new Error('this Klein app has been destroyed');
    if (fatal) throw fatal;
    if (session.snapshot().status !== 'active') throw new Error('Klein inference session is not active');
  }
  try {
    if (!device) {
      const adapter = await gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter?.features.has('shader-f16')) throw new Error('WebGPU with shader-f16 is required');
      const requiredLimits = Object.fromEntries(['maxBufferSize', 'maxStorageBufferBindingSize',
        'maxStorageBuffersPerShaderStage', 'maxComputeWorkgroupStorageSize'].map(k => [k, adapter.limits[k]]));
      device = await adapter.requestDevice({ ...deviceDescriptor,
        requiredFeatures: [...new Set(['shader-f16', ...(deviceDescriptor?.requiredFeatures ?? [])])],
        requiredLimits: deviceDescriptor?.requiredLimits ?? requiredLimits });
      adapterName = adapter.info?.description || adapter.info?.device || 'browser-primary-adapter';
    }
    if (foreground && (foreground.device !== device || foreground.queue !== device.queue)) {
      throw new Error('Klein foreground and device must match');
    }
    session ??= await createWebGpuInferenceSession({ sessionId: `klein-app:${crypto.randomUUID()}`, device, adapterName });
    foreground ??= createWebGpuForegroundService({ routeId, device });
    pipeline = new Pipeline(device, pipelineOptions);
    device.addEventListener?.('uncapturederror', onGpuError);
    device.lost.then(info => {
      if (destroyed) return;
      fatal ??= new Error(`Klein WebGPU device lost: ${info.reason}: ${info.message}`);
      runner?.stop(fatal);
    });
  } catch (error) {
    if (ownsSession) session?.close();
    if (ownsDevice) device?.destroy();
    throw error;
  }

  let heldRunner;
  const host = { session, foreground, routeId, assertOpen, getError: () => fatal };
  // Loading precedes generation admission. Its dispatch owns a separate run
  // with the same settlement rules, but no cooperative model schedule.
  const warmup = createWebGpuApplicationRunner({ ...host, label: 'Klein warmup',
    onFatal: error => { fatal = error; heldRunner = warmup; },
    phase: 'loading', runtimeLabel: 'klein-warmup', prepare: async () => {},
    execute: ({ work }) => { assertOpen(); return work(); } });
  const runWarmup = work => warmup.run({ cooperative: false, work });

  function loadWeights(progress = onProgress) {
    assertOpen();
    if (loading) return loading;
    if (loaded) return Promise.resolve();
    loading = Promise.resolve().then(async () => {
      pipeline ??= new Pipeline(device, pipelineOptions);
      try { await pipeline.load(progress, { runWarmup }); assertOpen(); loaded = true; }
      catch (error) {
        if (error?.gpuRouteHeld) throw error;
        // A failed load cannot leave a half-built instance for a retry to overwrite.
        try { await pipeline.destroy(); pipeline = null; }
        catch (cleanup) { fatal = new AggregateError([error, cleanup], 'Klein load and cleanup failed'); throw fatal; }
        throw error;
      }
    }).finally(() => { loading = null; });
    return loading;
  }

  runner = createWebGpuApplicationRunner({ ...host,
    onFatal: error => { fatal = error; heldRunner = runner; },
    label: 'Klein generation', phase: 'generating', runtimeLabel: 'klein-app',
    scheduling: { maxInFlight: 2, ...scheduling },
    prepare: () => loadWeights(),
    execute: (options, schedule) => pipeline.generate(schedule ? { ...options, schedule } : options),
  });
  const { run: generate, pause, resume, stop } = runner;

  function snapshot() {
    const run = runner.snapshot();
    return { loaded, destroyed, ...run, phase: run.phase ?? (loading ? 'loading' : 'idle'),
      ownership: { device: ownsDevice ? 'owned' : 'borrowed', session: ownsSession ? 'owned' : 'borrowed',
        foreground: ownsForeground ? 'owned' : 'borrowed' }, routeId, error: fatal?.message ?? null };
  }
  function destroy() {
    if (closing) return closing;
    destroyed = true;
    stop('Klein app destroyed');
    warmup.stop('Klein app destroyed');
    closing = (async () => {
      // The original operation retains its own failure; destruction waits for it to retire.
      await Promise.allSettled([runner.pending, loading]);
      // Ordinary pipeline destruction already fences its own resources. A held
      // warmup or generation must first recover its particular foreground run.
      await heldRunner?.retire();
      try {
        await pipeline?.destroy(); pipeline = null; loaded = false;
        if (ownsForeground) await foreground.dispose();
        if (ownsSession) session.close();
        device.removeEventListener?.('uncapturederror', onGpuError);
        if (ownsDevice) device.destroy();
      } catch (error) { throw new AggregateError([error], 'Klein app destruction failed'); }
    })().catch(error => { closing = null; throw error; });
    return closing;
  }
  const app = Object.freeze({ device, session, foreground, routeId, get pipeline() { return pipeline; },
    load: loadWeights, generate, pause, resume, stop, snapshot, destroy });
  if (load) {
    try { await loadWeights(); }
    catch (error) {
      // The eager factory cannot return the app on failure. Keep cleanup
      // reachable without giving the caller a way to use a failed producer.
      if (error?.gpuRouteHeld) throw Object.assign(error, { retryCleanup: destroy });
      try { await destroy(); } catch (cleanup) {
        throw Object.assign(new AggregateError([error, cleanup], 'Klein setup and cleanup failed'),
          { gpuRouteHeld: cleanup.gpuRouteHeld, retryCleanup: destroy });
      }
      throw error;
    }
  }
  return app;
}
