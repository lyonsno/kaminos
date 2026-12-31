// SuperMat image-to-PBR model port for the Kaminos WebGPU inference kit.
// One adapter keeps the F32 weights, pipelines and activation pool resident on
// a registered route; each run maps one RGBA image to albedo, roughness and
// metallic maps at 512x512, following the pinned source pipeline.
import {
  defineWebGpuModelResourceChunkPlan, defineWebGpuModelResourceManifest, runWebGpuWorkerPhase,
} from '../../webgpu-inference-kit/src/core.js';
import { captureQueuePrefix } from '../../webgpu-inference-kit/src/queue-prefix.js';
import { createSuperMatOps } from './supermat-ops.js';
import { createWeightAccessor, decodeLatent, encodeImage, runUnet, timeEmbedding } from './supermat-model.js';
import { preprocessForSuperMat, resizeRgbaBilinear } from './supermat-preprocess.js';
import { mapsFromPlanes } from './supermat-maps.js';

export { mapsFromPlanes };

export const SUPERMAT_ROUTE_ID = 'supermat.image-to-pbr.webgpu-local.v0';
export const SUPERMAT_IMAGE_SIZE = 512;
// Cooperative duties start at this much encoded work and adapt toward the
// target completed-queue time; large GEMMs split into column ranges to fit.
export const DEFAULT_DUTY_FLOPS = 4e9;
export const DEFAULT_TARGET_DUTY_MS = 12;
const PACKAGE_SCHEMA = 'supermat.browser-weight-package.v0';

// Optional device features SuperMat uses when present (subgroup-matrix GEMM).
export const SUPERMAT_OPTIONAL_FEATURES = ['chromium-experimental-subgroup-matrix', 'subgroups', 'shader-f16', 'timestamp-query'];

// Device options for requestBrowserWebGpuDevice / createWebGpuInferenceSession
// that request only the optional features this adapter actually exposes.
export async function superMatDeviceOptions(gpu, { adapterName = 'supermat' } = {}) {
  const adapter = await gpu.requestAdapter();
  const requiredFeatures = SUPERMAT_OPTIONAL_FEATURES.filter(feature => adapter?.features?.has(feature));
  return { adapterName, requirements: { requiredFeatures } };
}

const CPU_WORKER_MODULE = 'supermat.cpu-phases.v0';

// CPU phases run in a module Worker when available (`cpuWorker: false` keeps
// them inline). Both paths call the same preprocessing and quantization code.
async function runCpuPhase(useWorker, operationId, payload, transfer, signal) {
  if (!useWorker) {
    if (operationId === 'supermat.preprocess') {
      const image = { width: payload.width, height: payload.height, data: new Uint8Array(payload.data) };
      const planes = preprocessForSuperMat(image, payload.size);
      const resized = resizeRgbaBilinear(image, payload.size, payload.size);
      const alpha = new Uint8ClampedArray(payload.size * payload.size);
      for (let i = 0; i < alpha.length; i++) alpha[i] = resized.data[i * 4 + 3];
      return { planes: planes.buffer, alpha: alpha.buffer };
    }
    const maps = mapsFromPlanes(new Float32Array(payload.albedo), new Float32Array(payload.orm), payload.size);
    return Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, map.data.buffer]));
  }
  const { output } = await runWebGpuWorkerPhase({
    executionId: crypto.randomUUID(), operationId, moduleId: CPU_WORKER_MODULE,
    createWorker: () => ({
      worker: new Worker(new URL('./supermat-cpu-worker.js', import.meta.url), { type: 'module', name: 'supermat-cpu' }),
      identity: { moduleId: CPU_WORKER_MODULE, workerType: 'module', source: 'supermat-cpu-worker.js' },
    }),
    payload, transfer, signal,
    validateOutput(value) {
      const required = operationId === 'supermat.preprocess' ? ['planes', 'alpha'] : ['albedo', 'roughness', 'metallic', 'orm'];
      for (const name of required) if (!(value?.[name] instanceof ArrayBuffer)) throw new Error(`${operationId} output lacks ${name}`);
      return value;
    },
  });
  return output;
}

const ADAPTER_OPTIONS = Object.freeze(['route', 'weightsUrl', 'signal', 'onProgress', 'retain', 'cpuWorker', 'attention', 'gemmKernel',
  'weightLoading', 'gemmPrecision', 'activations', 'fuseNorm', 'targetDutyMs', 'profile', 'attentionKernel']);

// Both diagnostics and the application can lose an upload before the Kit
// returns a lease. Publishing a resident buffer withdraws its provisional
// cleanup. Only remove a remaining entry once its release succeeds.
export function createSuperMatWeights() {
  const leases = new Set();
  function retainPartial(lease) {
    leases.add(lease);
    return () => leases.delete(lease);
  }
  function releaseWeights() {
    for (const lease of leases) {
      const result = lease.release();
      if (result?.status === 'release-failed') {
        const reason = result.failures?.map(row => row.message).join(', ') || result.message;
        throw new Error(reason || 'SuperMat weight release failed', { cause: result });
      }
      leases.delete(lease);
    }
  }
  return { retainPartial, releaseWeights, get pending() { return leases.size > 0; } };
}

export async function createSuperMatAdapter(options = {}) {
  const unknown = Object.keys(options).filter(key => !ADAPTER_OPTIONS.includes(key));
  if (unknown.length) throw new Error(`unknown SuperMat adapter option: ${unknown.join(', ')}`);
  const { route, weightsUrl, signal, onProgress, retain, cpuWorker = typeof Worker !== 'undefined',
    attention = 'streaming', gemmKernel = 'tiled', weightLoading = 'auto', gemmPrecision = 'f32', activations = 'f32', fuseNorm = false,
    // Cooperative chunk target: ms of the GPU each duty may hold before foreground
    // frames get their turn. Lower is smoother, higher finishes sooner; a run's
    // schedule.targetDutyMs overrides it.
    targetDutyMs = DEFAULT_TARGET_DUTY_MS,
    // Diagnostic: per-dispatch GPU timings on blocking runs (returned as run.profile).
    profile = false,
    // Streaming attention implementation (see createSuperMatOps).
    attentionKernel = 'kit-tiled' } = options;
  if (!(targetDutyMs > 0)) throw new Error(`targetDutyMs must be a positive number of milliseconds, got ${targetDutyMs}`);
  if (!['auto', 'chunks', 'bundle'].includes(weightLoading)) throw new Error(`unknown weight loading mode ${weightLoading}`);
  if (!route?.runtime?.device || typeof route.loadModelResourcesFromSource !== 'function') {
    throw new Error('SuperMat adapter requires a registered kit session route');
  }

  const weights = createSuperMatWeights();
  const { retainPartial, releaseWeights } = weights;
  // Until the adapter returns, the Kit needs a way to release the weights
  // after the submitting queue settles, including a partially loaded package.
  retain?.(releaseWeights);

  // Ops construction validates the requested features before any upload.
  const device = route.runtime.device;
  const queue = route.runtime.queue;
  const ops = createSuperMatOps(device, { label: 'supermat', attention, attentionKernel, gemmKernel, gemmPrecision, activations, fuseNorm, profile });
  const base = new URL(weightsUrl, globalThis.location?.href);
  const response = await fetch(new URL('package.json', base), { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`SuperMat weight package: HTTP ${response.status}`);
  const weightPackage = await response.json();
  if (weightPackage.schema !== PACKAGE_SCHEMA || weightPackage.status !== 'succeeded') {
    throw new Error('SuperMat weight package must be a succeeded browser-weight-package.v0');
  }
  const vScale = weightPackage.constants?.vScale;
  if (!Number.isFinite(vScale)) throw new Error('SuperMat weight package lacks the source scheduler vScale');

  const tensors = {}, loadedVia = new Set();
  let weightLoadMs, w, identity;
  const loadStart = performance.now();
  try {
    for (const [index, row] of weightPackage.resources.entries()) {
      const manifest = defineWebGpuModelResourceManifest(row.manifest);
      const report = event => onProgress?.({ phase: 'weights', resourceId: row.resourceId, resourceIndex: index,
        resourceCount: weightPackage.resources.length, loadedBytes: event.loadedBytes ?? event.sourceEvent?.loadedBytes,
        totalBytes: event.totalBytes ?? event.sourceEvent?.totalBytes, chunkIndex: event.chunkIndex, chunkCount: event.chunkCount });
      const chunked = row.chunks && weightLoading !== 'bundle';
      if (weightLoading === 'chunks' && !row.chunks) throw new Error(`weight resource ${row.resourceId} has no chunk plan`);
      // Chunked loading verifies and uploads one small chunk at a time, so a
      // renderer sharing the device keeps getting frames during the load.
      const lease = chunked
        ? await route.loadModelResourceChunksFromSources({
          plan: defineWebGpuModelResourceChunkPlan({ planId: `${row.resourceId}:chunks`, manifest,
            allocations: row.chunks.allocations }),
          sources: Object.fromEntries(Object.entries(row.chunks.files).map(([chunkId, file]) => [chunkId, new URL(file, base)])),
          signal, onProgress: report, retainPartial })
        : await route.loadModelResourcesFromSource({ manifest, source: new URL(row.file, base), signal, onProgress: report, retainPartial });
      retainPartial(lease);
      loadedVia.add(chunked ? 'chunks' : 'bundle');
      Object.assign(tensors, lease.tensors);
    }
    weightLoadMs = performance.now() - loadStart;
    w = createWeightAccessor(tensors);
    identity = Object.freeze({
      routeId: SUPERMAT_ROUTE_ID, backend: 'webgpu-local', modelId: 'supermat.single-image',
      revision: weightPackage.revision, weightDtype: weightPackage.dtype ?? 'f32', defaultImageSize: SUPERMAT_IMAGE_SIZE, attention, attentionKernel,
      gemmKernel: ops.gemmKernel, gemmPrecision, activations, fuseNorm, targetDutyMs, profile, weightLoading: [...loadedVia].join('+'),
      provenance: weightPackage.provenance,
    });
  } catch (error) {
    if (retain || !weights.pending) throw error;
    let settled = false;
    const retryCleanup = async () => {
      if (!settled) {
        await captureQueuePrefix(queue);
        settled = true;
      }
      releaseWeights();
    };
    try { await retryCleanup(); }
    catch (cleanup) {
      throw Object.assign(new AggregateError([error, cleanup], 'SuperMat setup and cleanup failed', { cause: error }),
        { retryCleanup });
    }
    throw error;
  }
  let runs = 0, retiring = false, busy = false, releasing = null;
  // Retired cooperative work per (size, attention), learned from completed runs.
  const totalFlopsBySize = new Map();

  // image: { width, height, data: RGBA bytes }. Returns 512x512 RGBA8 maps,
  // the float planes and per-phase timings. `schedule` makes the run
  // cooperative: { runtime, invocation } from a per-run route job, plus an
  // optional kit inference control (pause/resume), AbortSignal and dutyFlops.
  // size: square model resolution, a multiple of 64 (SuperMat recommends 512).
  // onRunProgress receives { phase, phaseIndex, phaseCount, dutyLabel, duties, completedFlops,
  // totalFlops (null until one cooperative run at this size has completed), lastDutyMs }.
  async function run(options = {}) {
    if (retiring) throw new Error('SuperMat adapter is released');
    if (busy) throw new Error('SuperMat adapter already has an active run');
    busy = true;
    try {
      if (ops.discardPending) await ops.discard();
      return await runImage(options);
    } finally { busy = false; }
  }

  async function runImage({ image, schedule = null, size = SUPERMAT_IMAGE_SIZE, onRunProgress = null } = {}) {
    if (!Number.isSafeInteger(size) || size < 64 || size % 64) throw new Error('SuperMat size must be a positive multiple of 64');
    const timings = {};
    const phases = ['preprocess', 'encode', 'unet', 'decode-albedo', 'decode-orm', 'pack-maps'];
    const progress = { phase: 'preprocess', phaseIndex: 0, phaseCount: phases.length, dutyLabel: null, duties: 0,
      completedFlops: 0, totalFlops: schedule ? totalFlopsBySize.get(`${size}:${attention}`) ?? null : null, lastDutyMs: null };
    const emit = () => { try { onRunProgress?.({ ...progress }); } catch { /* telemetry must not fail inference */ } };
    const enter = phase => { progress.phase = phase; progress.phaseIndex = phases.indexOf(phase); emit(); };
    const onDuty = row => {
      progress.duties++;
      progress.completedFlops += row.estimatedFlops;
      progress.dutyLabel = row.label;
      progress.lastDutyMs = row.queueMs;
      emit();
    };
    emit();
    const dutiesBefore = ops.stats.duties, historyStart = ops.stats.dutyHistory.length, profileStart = ops.stats.profile.length;
    const mark = async (name, start) => {
      await ops.flush();
      timings[name] = performance.now() - start;
      onProgress?.({ phase: name });
    };
    // schedule.withForeground (kit foreground run): CPU-only phases and waits on
    // submitted GPU work keep servicing foreground frames.
    const cpuWindow = (phase, work) => schedule?.withForeground ? schedule.withForeground(phase, work) : work();
    let t = performance.now();
    const source = new Uint8Array(image.data);
    const prepared = await cpuWindow('supermat-preprocess', () => runCpuPhase(cpuWorker, 'supermat.preprocess',
      { width: image.width, height: image.height, data: source.buffer, size: size }, [source.buffer], schedule?.signal));
    const input = new Float32Array(prepared.planes);
    timings.preprocessMs = performance.now() - t;
    device.pushErrorScope('validation');
    device.pushErrorScope('out-of-memory');
    let failed = false;
    try {
      ops.setSchedule(schedule ? { dutyFlops: DEFAULT_DUTY_FLOPS, targetDutyMs, ...schedule, onDuty,
        waitWindow: schedule.withForeground ? work => schedule.withForeground('supermat-gpu-wait', work) : null } : null);
      enter('encode');
      t = performance.now();
      const pixels = ops.upload([3, size, size], input, 'input');
      const latent = await encodeImage(ops, w, pixels);
      ops.release(pixels);
      await mark('encodeMs', t);
      enter('unet');
      t = performance.now();
      const tembSilu = await timeEmbedding(ops, w);
      const heads = await runUnet(ops, w, latent, { tensor: w('conditioning.empty_prompt'), rows: 77 }, tembSilu);
      ops.release(latent);
      ops.release(tembSilu);
      await mark('unetMs', t);
      const planes = [];
      for (const [index, v] of heads.entries()) {
        enter(index === 0 ? 'decode-albedo' : 'decode-orm');
        t = performance.now();
        const x0 = ops.affine({ x: v, shape: v.shape, scale: vScale, name: `x0.${index}` });
        ops.release(v);
        const decoded = await decodeLatent(ops, w, x0, { call: index });
        ops.release(x0);
        await mark(index === 0 ? 'decodeAlbedoMs' : 'decodeOrmMs', t);
        t = performance.now();
        planes.push(await ops.read(decoded));
        ops.release(decoded);
        timings[index === 0 ? 'readAlbedoMs' : 'readOrmMs'] = performance.now() - t;
      }
      enter('pack-maps');
      t = performance.now();
      const packed = await cpuWindow('supermat-pack-maps', () => runCpuPhase(cpuWorker, 'supermat.maps',
        { albedo: planes[0].slice().buffer, orm: planes[1].slice().buffer, size: size }, [], schedule?.signal));
      const maps = Object.fromEntries(Object.entries(packed).map(([name, buffer]) => [name,
        { width: size, height: size, data: new Uint8ClampedArray(buffer) }]));
      timings.packMapsMs = performance.now() - t;
      const alpha = new Uint8ClampedArray(prepared.alpha);
      runs++;
      if (schedule) totalFlopsBySize.set(`${size}:${attention}`, progress.completedFlops);
      const duties = ops.stats.dutyHistory.slice(historyStart).map(row => ({ ...row }));
      return { width: size, height: size, maps, planes: { albedo: planes[0], orm: planes[1] },
        alpha, timings, run: runs, identity, size, cooperative: Boolean(schedule), cpuWorker,
        dutyCount: ops.stats.duties - dutiesBefore, duties, schedule: schedule ? ops.scheduleState() : null,
        profile: profile ? ops.stats.profile.slice(profileStart) : null, opStats: { ...ops.stats, dutyHistory: undefined, profile: undefined } };
    } catch (caught) {
      failed = true;
      try { await ops.discard(); }
      catch (cleanup) {
        if (cleanup === caught) throw caught;
        throw new AggregateError([caught, cleanup], 'SuperMat execution and discard failed', { cause: caught });
      }
      throw caught;
    } finally {
      if (!failed) ops.setSchedule(null);
      const oom = await device.popErrorScope();
      const validation = await device.popErrorScope();
      const gpuError = oom ?? validation;
      if (gpuError && !failed) throw new Error(`SuperMat WebGPU ${oom ? 'out-of-memory' : 'validation'} error: ${gpuError.message}`);
    }
  }

  function release() {
    if (releasing) return releasing;
    if (busy) throw new Error('cannot release a running SuperMat adapter');
    // A partial teardown can be retried, but the model can no longer run.
    retiring = true;
    const pending = ops.destroy();
    if (!pending) return releaseWeights();
    releasing = pending.then(releaseWeights).finally(() => { releasing = null; });
    return releasing;
  }

  return { identity, weightLoadMs, run, release };
}
