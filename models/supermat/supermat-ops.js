// Model-owned op executor for SuperMat. Encodes dispatches into one compute
// pass per flush, reuses activation buffers by exact byte size, and creates one
// small uniform buffer per dispatch (destroyed after the flush completes).
import {
  gemmShader, gemmTileShape, GEMM_PARAMS_WORDS, GROUPNORM_CHUNK, groupNormPartialShader,
  groupNormCombineShader, groupNormApplyShader, groupNormChannelAffineShader, layerNormShader, softmaxShader, gegluShader,
  affineShader, gemmSubgroupMatrixShader, SUBGROUP_MATRIX_TILE, flashAttentionShader, flashAttentionVec4Shader, FLASH_HEAD_DIM, FLASH_QUERY_TILE,
} from './supermat-kernels.js';
import { chooseTiledGemmTile } from '../../webgpu-inference-kit/src/tiled-gemm-kernel.js';
import { captureQueuePrefix, observeQueuePrefix, readQueueTime, submitQueuePrefix } from '../../webgpu-inference-kit/src/queue-prefix.js';
import {
  createWebGpuTiledFlashAttentionShader, flashAttentionParams, flashAttentionDispatch, FLASH_ATTENTION_BLOCK_QUERIES,
} from '../../webgpu-inference-kit/src/flash-attention-kernel.js';

const STORAGE = 0x0080, COPY_SRC = 0x0004, COPY_DST = 0x0008, UNIFORM = 0x0040;
const ACTIVATION_USAGE = STORAGE | COPY_SRC | COPY_DST;
const now = () => performance.now();

export function elements(shape) {
  return shape.reduce((product, dim) => product * dim, 1);
}

// Accept kit tensor views ({buffer, bufferOffset, byteLength}) and op tensors.
export function bindingView(tensor, label = 'tensor') {
  if (!tensor?.buffer) throw new Error(`${label}: GPU tensor view required`);
  const offset = tensor.bufferOffset ?? tensor.offset ?? 0;
  const size = tensor.byteLength ?? tensor.size;
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error(`${label}: positive byte length required`);
  return { buffer: tensor.buffer, offset, size };
}

// Storage kind of a tensor: op tensors carry `storage`; kit weight views with
// dtype 'f16' hold checkpoint binary16 pairs packed in u32 words.
export function storageKind(tensor) {
  return tensor?.storage ?? (tensor?.dtype === 'f16' ? 'f16packed' : 'f32');
}

function dispatch1D(total, workgroupSize = 256, limit = 65535) {
  const groups = Math.ceil(total / workgroupSize);
  const x = Math.min(groups, limit);
  const y = Math.ceil(groups / x);
  if (y > limit) throw new RangeError('dispatch exceeds device workgroup grid');
  return [x, y, 1];
}

// attention: 'streaming' (online softmax, no score matrix) or 'materialized'.
// gemmTile: { tm, tn, bk } per-thread outputs and K step (16x16 threads per workgroup).
// attentionKernel: 'kit-tiled' (default; the inference kit's register-tiled flash attention, head dims a
// multiple of 16 up to 256; 1.9x the scalar kernel on the 4096-token UNet layer, 2026-10-13 bench) or the
// model-owned 'scalar' / 'vec4' streaming kernels (head dim 64), kept as baselines.
// gemmKernel: 'tiled' (default), 'subgroup-matrix' (experimental Apple
// simdgroup matrices; correct but ~2x slower than tiled in the 2026-10-09
// bench with one subgroup per workgroup), or 'auto' (subgroup matrices when
// the device enables them with a fixed 32-lane subgroup).
export function subgroupMatrixUsable(device) {
  const info = device.adapterInfo;
  return device.features.has('chromium-experimental-subgroup-matrix')
    && info?.subgroupMinSize === 32 && info?.subgroupMaxSize === 32;
}

function elapsedMs(start, end) {
  return start == null || end == null ? null : end - start;
}

// A duty's own execution time: from when it can start (submitted, and the work
// queued ahead of it has completed) to its fence.
export function dutyExecutionMs({ submittedAt, precedingDoneAt, doneAt }) {
  if (submittedAt == null || precedingDoneAt == null) return null;
  return elapsedMs(Math.max(submittedAt, precedingDoneAt), doneAt);
}

// Next duty FLOP budget: geometric step toward the size that would take
// targetMs at the observed rate, clamped to bounds. Unusable samples keep it.
export function adaptDutyFlops({ current, flops, ownMs, targetMs, bounds: [min, max] }) {
  if (!(ownMs > 0) || !(flops > 0) || !(targetMs > 0)) return current;
  const ideal = flops * targetMs / ownMs;
  return Math.min(max, Math.max(min, current * Math.sqrt(ideal / current)));
}

export const SUPERMAT_OPS_OPTIONS = Object.freeze(['label', 'attention', 'gemmTile', 'fuseNorm', 'attentionKernel', 'gemmKernel',
  'gemmPrecision', 'activations', 'profile', 'largeGemmTile', 'pairedWeightLoads']);

export function createSuperMatOps(device, options = {}) {
  const unknown = Object.keys(options).filter(key => !SUPERMAT_OPS_OPTIONS.includes(key));
  if (unknown.length) throw new Error(`unknown SuperMat ops option: ${unknown.join(', ')}`);
  const { label = 'supermat', attention = 'streaming', gemmTile = { tm: 4, tn: 4, bk: 16 }, fuseNorm = false,
    attentionKernel = 'kit-tiled', gemmKernel = 'tiled', gemmPrecision = 'f32', activations = 'f32',
    // profile: per-dispatch GPU timestamps (own pass per dispatch) for unscheduled runs; diagnostic only.
    profile = false,
    // Per-GEMM tile policy: GEMMs that still yield >= minWorkgroups workgroups
    // with the larger per-thread tile use it (large decoder convs); smaller
    // ones keep gemmTile. null disables. Summation order per output is unchanged.
    largeGemmTile = { tm: 8, tn: 4, bk: 16, minWorkgroups: 1024 },
    // Packed-f16 weights load two consecutive k per u32 where layout allows.
    pairedWeightLoads = true } = options;
  if (profile && !device.features?.has?.('timestamp-query')) throw new Error('profile needs the timestamp-query feature');
  // activations: storage of intermediate tensors ('f16' halves memory traffic; math stays F32).
  if (!['f32', 'f16'].includes(activations)) throw new Error(`unknown activation storage ${activations}`);
  if (activations === 'f16' && !device.features.has('shader-f16')) throw new Error('f16 activations need the shader-f16 feature');
  if (!['f32', 'f16-tiles', 'f16-partial'].includes(gemmPrecision)) throw new Error(`unknown gemm precision ${gemmPrecision}`);
  if (gemmPrecision !== 'f32' && !device.features.has('shader-f16')) throw new Error(`${gemmPrecision} GEMM needs the shader-f16 feature`);
  if (!['auto', 'tiled', 'subgroup-matrix'].includes(gemmKernel)) throw new Error(`unknown gemm kernel ${gemmKernel}`);
  const subgroupMatrix = gemmKernel === 'subgroup-matrix' || (gemmKernel === 'auto' && subgroupMatrixUsable(device));
  if (subgroupMatrix && !subgroupMatrixUsable(device)) throw new Error('subgroup-matrix GEMM requested but unavailable on this device');
  const tileShape = subgroupMatrix ? { ...SUBGROUP_MATRIX_TILE } : gemmTileShape(gemmTile);
  const largeTile = !subgroupMatrix && largeGemmTile ? gemmTileShape(largeGemmTile) : null;
  if (largeTile && largeTile.bn !== tileShape.bn) throw new Error('largeGemmTile must keep the base tile column width');
  const largeTileMinWorkgroups = largeGemmTile?.minWorkgroups ?? 1024;
  if (!['streaming', 'materialized'].includes(attention)) throw new Error(`unknown attention mode ${attention}`);
  if (!['scalar', 'vec4', 'kit-tiled'].includes(attentionKernel)) throw new Error(`unknown attention kernel ${attentionKernel}`);
  const kitAttention = attentionKernel === 'kit-tiled';
  const attentionHeadDimSupported = headDim => kitAttention
    ? Number.isInteger(headDim) && headDim >= 16 && headDim <= 256 && headDim % 16 === 0 : headDim === FLASH_HEAD_DIM;
  // Submission and a later discard must fence the same queue.
  const queue = device.queue;
  const pipelines = new Map();
  const pool = new Map();
  const owned = new Set();
  let encoder = null, pass = null, transient = [];
  // Cooperative schedule for one run: { runtime, invocation, control, signal, dutyFlops }.
  // Without it every op lands in one submission at flush().
  let schedule = null, pendingFlops = 0, lastFence = Promise.resolve(), adaptiveFlops = null;
  // Duty budget adapts toward schedule.targetDutyMs from each duty's own
  // execution time (see dutyExecutionMs). Bounds are caller-overridable.
  function currentDutyFlops() {
    if (!schedule) return 0;
    if (!schedule.targetDutyMs) return schedule.dutyFlops ?? 0;
    return adaptiveFlops ?? schedule.dutyFlops ?? 4e9;
  }
  function observeDuty(flops, ownMs) {
    if (!schedule?.targetDutyMs || !(ownMs > 0)) return;
    adaptiveFlops = adaptDutyFlops({ current: currentDutyFlops(), flops, ownMs, targetMs: schedule.targetDutyMs,
      bounds: schedule.dutyFlopsBounds ?? [5e8, 6.4e10] });
  }
  const stats = { dispatches: 0, pipelines: 0, createdBuffers: 0, createdBytes: 0, liveBytes: 0, peakLiveBytes: 0, flushes: 0,
    duties: 0, dutyHistory: [], profile: [] };

  function pipeline(code) {
    let entry = pipelines.get(code);
    if (!entry) {
      const module = device.createShaderModule({ label: `${label}.shader`, code });
      entry = device.createComputePipeline({ label: `${label}.pipeline`, layout: 'auto', compute: { module, entryPoint: 'main' } });
      pipelines.set(code, entry);
      stats.pipelines++;
    }
    return entry;
  }

  // `fresh` bypasses the pool: queue.writeBuffer runs before already-encoded
  // commands are submitted, so an upload must never land in a recycled buffer.
  function alloc(shape, name = 'activation', { fresh = false, dtype = activations } = {}) {
    const count = elements(shape);
    if (!Number.isSafeInteger(count) || count <= 0) throw new Error(`${name}: positive shape required`);
    const byteLength = Math.ceil((count * (dtype === 'f16' ? 2 : 4)) / 4) * 4;
    let buffer = fresh ? undefined : pool.get(byteLength)?.pop();
    if (!buffer) {
      buffer = device.createBuffer({ label: `${label}.${name}`, size: byteLength, usage: ACTIVATION_USAGE });
      stats.createdBuffers++;
      stats.createdBytes += byteLength;
    }
    owned.add(buffer);
    stats.liveBytes += byteLength;
    stats.peakLiveBytes = Math.max(stats.peakLiveBytes, stats.liveBytes);
    return { buffer, offset: 0, byteLength, shape: [...shape], name, storage: dtype };
  }

  function release(tensor) {
    if (!tensor || !owned.has(tensor.buffer)) return;
    owned.delete(tensor.buffer);
    stats.liveBytes -= tensor.byteLength;
    const list = pool.get(tensor.byteLength) ?? [];
    list.push(tensor.buffer);
    pool.set(tensor.byteLength, list);
  }

  function track(resource) { transient.push(resource); return resource; }

  function params(words) {
    const size = Math.max(16, Math.ceil(words.byteLength / 16) * 16);
    const buffer = device.createBuffer({ label: `${label}.params`, size, usage: UNIFORM | COPY_DST, mappedAtCreation: true });
    new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(words.buffer, words.byteOffset, words.byteLength));
    buffer.unmap();
    return { buffer: track(buffer), offset: 0, size };
  }

  // Under a schedule, every compute pass of a duty writes begin/end GPU
  // timestamps (when the device has timestamp-query); the duty's GPU time is
  // last end - first begin. Foreground frames are separate submissions and
  // cannot interleave inside it.
  const DUTY_QUERY_CAPACITY = 128;
  const timestamps = device.features?.has?.('timestamp-query') ?? false;
  let dutyQuery = null;
  function ensurePass() {
    encoder ??= device.createCommandEncoder({ label: `${label}.encoder` });
    if (!pass && schedule && timestamps) {
      dutyQuery ??= { set: track(device.createQuerySet({ type: 'timestamp', count: DUTY_QUERY_CAPACITY })), used: 0, incomplete: false };
      if (dutyQuery.used + 2 <= DUTY_QUERY_CAPACITY) {
        pass = encoder.beginComputePass({ label: `${label}.pass`, timestampWrites: { querySet: dutyQuery.set,
          beginningOfPassWriteIndex: dutyQuery.used, endOfPassWriteIndex: dutyQuery.used + 1 } });
        dutyQuery.used += 2;
      } else dutyQuery.incomplete = true;
    }
    pass ??= encoder.beginComputePass({ label: `${label}.pass` });
    return pass;
  }

  // Query buffers share the uniform lifetime, including cancellation before
  // submission and recovery when a submitted prefix couldn't be observed.
  function resolveTimestamps(set, count) {
    const bytes = count * 8;
    const resolve = track(device.createBuffer({ size: bytes, usage: 0x0200 | 0x0004 })); // QUERY_RESOLVE | COPY_SRC
    const readback = track(device.createBuffer({ size: bytes, usage: 0x0001 | 0x0008 })); // MAP_READ | COPY_DST
    encoder.resolveQuerySet(set, 0, count, resolve, 0);
    encoder.copyBufferToBuffer(resolve, 0, readback, 0, bytes);
    return async () => {
      await readback.mapAsync(0x0001);
      const values = new BigUint64Array(readback.getMappedRange().slice(0));
      readback.unmap();
      return values;
    };
  }

  function resolveDutyTimestamps() {
    const query = dutyQuery;
    dutyQuery = null;
    if (!query?.used || !encoder) return null;
    const read = resolveTimestamps(query.set, query.used);
    return async () => {
      try {
        const values = await read();
        let begin = null, end = null;
        for (let index = 0; index < values.length; index += 2) {
          const b = values[index], e = values[index + 1];
          if (!b || !e || e < b) return null;
          if (begin === null || b < begin) begin = b;
          if (end === null || e > end) end = e;
        }
        return query.incomplete || begin === null ? null : Number(end - begin) / 1e6;
      } catch { return null; }
    };
  }

  // Profile mode: each unscheduled dispatch runs in its own timestamped pass;
  // rows ({ label, flops, ms }) resolve at flush into stats.profile.
  const PROFILE_CAPACITY = 4096;
  let profileQuery = null;
  function profilePass(label, flops) {
    if (pass) { pass.end(); pass = null; }
    encoder ??= device.createCommandEncoder({ label: `${label}.encoder` });
    profileQuery ??= { set: track(device.createQuerySet({ type: 'timestamp', count: PROFILE_CAPACITY })), rows: [] };
    if (profileQuery.rows.length * 2 + 2 > PROFILE_CAPACITY) { stats.profileOverflow = true; return ensurePass(); }
    const index = profileQuery.rows.length * 2;
    profileQuery.rows.push({ label, flops });
    pass = encoder.beginComputePass({ timestampWrites: { querySet: profileQuery.set,
      beginningOfPassWriteIndex: index, endOfPassWriteIndex: index + 1 } });
    return pass;
  }
  function resolveProfile() {
    const query = profileQuery;
    profileQuery = null;
    if (!query?.rows.length || !encoder) return null;
    const read = resolveTimestamps(query.set, query.rows.length * 2);
    return async () => {
      const values = await read();
      query.rows.forEach((row, index) => {
        const begin = values[index * 2], end = values[index * 2 + 1];
        stats.profile.push({ ...row, ms: begin && end && end >= begin ? Number(end - begin) / 1e6 : null });
      });
    };
  }

  function dispatch(code, views, groups, label = 'dispatch', flops = 0) {
    const compute = pipeline(code);
    const bindGroup = device.createBindGroup({
      layout: compute.getBindGroupLayout(0),
      entries: views.map((view, binding) => ({ binding, resource: view })),
    });
    const target = profile && !schedule ? profilePass(label, flops) : ensurePass();
    target.setPipeline(compute);
    target.setBindGroup(0, bindGroup);
    target.dispatchWorkgroups(...groups);
    stats.dispatches++;
    if (profile && !schedule) { pass.end(); pass = null; }
  }

  function copy(source, destination, { sourceOffset = 0, destinationOffset = 0, size }) {
    if (pass) { pass.end(); pass = null; }
    encoder ??= device.createCommandEncoder({ label: `${label}.encoder` });
    const src = bindingView(source, 'copy source'), dst = bindingView(destination, 'copy destination');
    encoder.copyBufferToBuffer(src.buffer, src.offset + sourceOffset, dst.buffer, dst.offset + destinationOffset, size);
  }

  function throwIfStopped() {
    const signal = schedule?.signal;
    if (!signal?.aborted) return;
    if (signal.reason?.name === 'AbortError') throw signal.reason;
    const error = new Error(String(signal.reason?.message ?? signal.reason ?? 'SuperMat stopped'));
    error.name = 'AbortError';
    throw error;
  }

  function retire(fenceOutcome, measure) {
    const buffers = transient;
    transient = [];
    return fenceOutcome.then(async done => {
      if (!done.ok) throw done.error;
      try { await measure?.(done); }
      finally { destroyBuffers(buffers); }
    }).catch(error => {
      // Keep only unfinished scratch alongside any work encoded since.
      if (buffers.length) transient = buffers.concat(transient);
      throw error;
    });
  }

  // Submit the encoded block as one command duty: wait for the previous duty's
  // queue fence (one duty in flight), pass the pause gate, let pending
  // foreground frames submit first, then submit and settle.
  async function submitDuty(label) {
    if (pass) { pass.end(); pass = null; }
    throwIfStopped();
    if (!encoder) return;
    const readGpuMs = resolveDutyTimestamps();
    const commands = encoder.finish();
    encoder = null;
    const flops = pendingFlops;
    pendingFlops = 0;
    await lastFence;
    const { runtime, invocation, control } = schedule;
    const gate = readQueueTime(now);
    let preceding, prefix;
    const work = async () => {
      throwIfStopped();
      const descriptor = await runtime.prepareCommandDutyAtBoundary({ phase: label, kind: 'compute',
        metadata: { model: 'supermat', estimatedFlops: flops } }, invocation);
      runtime.settleCommandDuty(descriptor, { status: 'encoded' });
      throwIfStopped();
      // Bracket only the model submission. Control can queue a pause fence
      // or more foreground work as soon as this callback returns.
      preceding = observeQueuePrefix(queue, now);
      prefix = submitQueuePrefix(queue, [commands], now);
      if (!prefix.fenceOutcome) throw prefix.error;
    };
    if (control) await control.runDuty(work); else await work();
    const submitted = prefix.submittedAtMs;
    stats.duties++;
    const row = { label, estimatedFlops: flops, submittedAt: submitted, gateWaitMs: elapsedMs(gate.time, submitted) };
    function recordClockError(sample, { timingError }) {
      if (timingError) (row.timingErrors ??= []).push({ sample, name: timingError.name, message: timingError.message });
    }
    recordClockError('gate', gate);
    recordClockError('submit', prefix);
    stats.dutyHistory.push(row);
    row.dutyFlopsBudget = currentDutyFlops();
    lastFence = retire(prefix.fenceOutcome, async done => {
      const prior = await preceding;
      recordClockError('preceding', prior);
      recordClockError('completion', done);
      if (!prior.ok) throw prior.error;
      const doneAt = done.completedAtMs;
      row.queueMs = elapsedMs(submitted, doneAt);
      row.ownMs = dutyExecutionMs({ submittedAt: submitted, precedingDoneAt: prior.completedAtMs, doneAt });
      row.gpuMs = readGpuMs ? await readGpuMs() : null;
      // GPU timestamps when available; the fence-derived estimate otherwise
      // (Chrome can deliver completion callbacks late and in batches).
      observeDuty(flops, row.gpuMs ?? row.ownMs);
      try { schedule?.onDuty?.(row); } catch { /* telemetry must not fail inference */ }
    });
    lastFence.catch(() => {}); // The next submission or flush awaits the original rejection.
  }

  // Before encoding work of `flops`, submit what is pending if adding it would
  // carry the current duty past its budget, so duties stay near the budget.
  async function admit(flops, label) {
    if (!schedule || pendingFlops <= 0) return;
    if (pendingFlops + flops > currentDutyFlops()) await submitDuty(`${label}:before`);
  }

  // Graph yield point: submit once the encoded block reaches the duty budget.
  async function yieldPoint(label) {
    if (!schedule) return;
    throwIfStopped();
    if (pendingFlops >= currentDutyFlops()) await submitDuty(label);
  }

  function destroyBuffers(buffers) {
    while (buffers.length) {
      buffers.at(-1).destroy();
      buffers.pop();
    }
  }

  // A failed fence or partial release must survive the end of this invocation.
  let discardPending = false;
  async function discard() {
    discardPending = true;
    const unfinished = pass;
    pass = null;
    encoder = null;
    dutyQuery = profileQuery = null;
    pendingFlops = 0;
    unfinished?.end();
    await lastFence.catch(() => {});
    await captureQueuePrefix(queue);
    destroyBuffers(transient);
    schedule = null;
    lastFence = Promise.resolve();
    discardPending = false;
  }

  function setSchedule(next) {
    if (discardPending) throw new Error('SuperMat discard must complete before changing the schedule');
    if (encoder || pass) throw new Error('cannot change the SuperMat schedule with unsubmitted work');
    if (next && (typeof next.runtime?.prepareCommandDutyAtBoundary !== 'function'
      || typeof next.runtime?.settleCommandDuty !== 'function' || !next.invocation)) {
      throw new Error('SuperMat schedule requires a route runtime and its queued invocation');
    }
    schedule = next;
    pendingFlops = 0;
    lastFence = Promise.resolve();
  }
  const scheduleState = () => ({ adaptiveFlops, currentDutyFlops: currentDutyFlops(), targetDutyMs: schedule?.targetDutyMs ?? null });

  // CPU-side waits on already-submitted GPU work run inside the schedule's
  // foreground window (schedule.waitWindow) so foreground frames keep being
  // serviced; GPU boundaries never happen inside it.
  const waitOutside = work => schedule?.waitWindow ? schedule.waitWindow(work) : work();

  async function flush() {
    if (schedule) {
      await submitDuty('flush');
      await waitOutside(() => lastFence);
      return;
    }
    if (pass) { pass.end(); pass = null; }
    if (!encoder) return captureQueuePrefix(queue);
    const readProfile = resolveProfile();
    const commands = encoder.finish();
    encoder = null;
    const prefix = submitQueuePrefix(queue, [commands], now);
    if (!prefix.fenceOutcome) throw prefix.error;
    stats.flushes++;
    await retire(prefix.fenceOutcome, readProfile);
  }

  function gemmWords(spec) {
    const words = new Uint32Array(GEMM_PARAMS_WORDS);
    const floats = new Float32Array(words.buffer);
    words.set([spec.M, spec.N, spec.K], 0);
    floats[3] = spec.alpha ?? 1;
    words.set([spec.aOff ?? 0, spec.aSM, spec.aSK, spec.aSB ?? 0], 4);
    words.set([spec.bOff ?? 0, spec.bSK, spec.bSN, spec.bSB ?? 0], 8);
    words.set([spec.cOff ?? 0, spec.cSM, spec.cSN, spec.cSB ?? 0], 12);
    words.set([spec.padTop ?? 0, spec.padLeft ?? 0, spec.nBase ?? 0, 0], 16);
    return words;
  }

  // One dispatch of the general strided, batched GEMM (optionally a
  // tile-aligned column range). Output tensor `c` is allocated unless given.
  function issueGemm(spec) {
    const { M, N, K, batch = 1 } = spec;
    for (const [name, value] of Object.entries({ M, N, K, batch })) {
      if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`gemm ${name} must be positive`);
    }
    const c = spec.c ?? alloc(spec.outShape ?? [batch, M, N], spec.name ?? 'gemm', { dtype: spec.dtype ?? activations });
    const nCountForTile = spec.nCount ?? N - (spec.nBase ?? 0);
    const useLarge = largeTile && chooseTiledGemmTile({ M, N: nCountForTile, batch },
      { base: gemmTile, large: largeGemmTile, minWorkgroups: largeTileMinWorkgroups }) === largeGemmTile;
    const tile = useLarge ? largeTile : tileShape;
    const layout = {
      aKContiguous: spec.aSK === 1, bNContiguous: spec.bSN === 1,
      biasM: Boolean(spec.biasM), biasM2: Boolean(spec.biasM2), biasN: Boolean(spec.biasN),
      residual: Boolean(spec.residual), conv: spec.conv ?? null, tile: useLarge ? largeGemmTile : gemmTile, precision: gemmPrecision,
      normB: spec.normB ? { silu: Boolean(spec.normB.silu) } : null,
      aPairs: pairedWeightLoads && storageKind(spec.a) === 'f16packed' && spec.aSK === 1 && K % 2 === 0 && spec.aSM % 2 === 0
        && (spec.aOff ?? 0) % 2 === 0 && (spec.aSB ?? 0) % 2 === 0,
      types: { a: storageKind(spec.a), b: storageKind(spec.b), c: storageKind(c),
        ...(spec.biasM ? { biasM: storageKind(spec.biasM) } : {}), ...(spec.biasM2 ? { biasM2: storageKind(spec.biasM2) } : {}),
        ...(spec.biasN ? { biasN: storageKind(spec.biasN) } : {}), ...(spec.residual ? { residual: storageKind(spec.residual) } : {}) },
    };
    const views = [bindingView(spec.a, 'gemm a'), bindingView(spec.b, 'gemm b')];
    if (spec.biasM) views.push(bindingView(spec.biasM, 'gemm biasM'));
    if (spec.biasM2) views.push(bindingView(spec.biasM2, 'gemm biasM2'));
    if (spec.biasN) views.push(bindingView(spec.biasN, 'gemm biasN'));
    if (spec.residual) views.push(bindingView(spec.residual, 'gemm residual'));
    if (spec.normB) views.push(bindingView(spec.normB.ss, 'norm scale/shift'));
    views.push(bindingView(c, 'gemm c'));
    views.push(params(gemmWords(spec)));
    const nBase = spec.nBase ?? 0, nCount = spec.nCount ?? N - nBase;
    if (nBase % tile.bn || nBase < 0 || nCount <= 0 || nBase + nCount > N) throw new Error('gemm column range must be tile-aligned and inside N');
    const groups = [Math.ceil(nCount / tile.bn), Math.ceil(M / tile.bm), batch];
    if (groups.some(value => value > 65535)) throw new RangeError('gemm grid exceeds device workgroup limit');
    dispatch(subgroupMatrix ? gemmSubgroupMatrixShader(layout) : gemmShader(layout), views, groups,
      `${spec.conv ? (spec.normB ? 'conv+norm' : 'conv') : 'gemm'}:${spec.name ?? 'gemm'}`, 2 * M * nCount * K * batch);
    pendingFlops += 2 * M * nCount * K * batch;
    return c;
  }

  // NCHW conv2d (batch 1) as implicit GEMM. Bottom/right padding is implied by
  // the output size; `upsample` reads a nearest-2x view of the input.
  // Under a cooperative schedule, a GEMM larger than the current duty budget
  // is issued as tile-aligned output-column ranges with a yield between them.
  async function gemm(spec) {
    const c = spec.c ?? alloc(spec.outShape ?? [spec.batch ?? 1, spec.M, spec.N], spec.name ?? 'gemm', { dtype: spec.dtype ?? activations });
    const batch = spec.batch ?? 1;
    const flops = 2 * spec.M * spec.N * spec.K * batch;
    const budget = schedule ? currentDutyFlops() : 0;
    if (!budget || flops <= budget) {
      await admit(flops, spec.name ?? 'gemm');
      issueGemm({ ...spec, c });
    } else {
      const perColumn = 2 * spec.M * spec.K * batch;
      const columns = Math.max(tileShape.bn, Math.floor(budget / perColumn / tileShape.bn) * tileShape.bn);
      for (let nBase = 0; nBase < spec.N; nBase += columns) {
        await admit(perColumn * Math.min(columns, spec.N - nBase), `${spec.name ?? 'gemm'}[${nBase}]`);
        issueGemm({ ...spec, c, nBase, nCount: Math.min(columns, spec.N - nBase) });
        await yieldPoint(`${spec.name ?? 'gemm'}[${nBase}]`);
      }
    }
    return c;
  }

  // NCHW conv2d (batch 1) as implicit GEMM. Bottom/right padding is implied by
  // the output size; `upsample` reads a nearest-2x view of the input.
  // norm: { gamma, beta, eps, silu, groups } applies GroupNorm(+SiLU) to x
  // inside the conv's input loader instead of materializing the normed tensor.
  async function conv2d({ x, shape: [cin, h, w], weight, bias, biasM2, residual, kernel = 3, stride = 1,
    pad = [1, 1, 1, 1], upsample = false, name = 'conv', norm = null }) {
    const [cout, wcin, kh, kw] = weight.shape;
    if (wcin !== cin || kh !== kernel || kw !== kernel) throw new Error(`${name}: weight shape ${weight.shape} does not match input ${cin}x${kernel}x${kernel}`);
    const [top, left, bottom, right] = pad;
    const eh = upsample ? h * 2 : h, ew = upsample ? w * 2 : w;
    const hout = Math.floor((eh + top + bottom - kh) / stride) + 1;
    const wout = Math.floor((ew + left + right - kw) / stride) + 1;
    const N = hout * wout, K = cin * kh * kw;
    const c = alloc([cout, hout, wout], name);
    let normB = null;
    if (norm) {
      const groups = norm.groups ?? 32;
      const statsTensor = groupNormStats({ x, shape: [cin, h, w], groups, eps: norm.eps, name: `${name}.norm` });
      const ss = alloc([cin * 2], `${name}.norm.ss`, { dtype: 'f32' });
      dispatch(groupNormChannelAffineShader(), [bindingView(statsTensor), bindingView(norm.gamma, `${name} gamma`),
        bindingView(norm.beta, `${name} beta`), bindingView(ss), params(new Uint32Array([cin, cin / groups, 0, 0]))],
      [Math.ceil(cin / 64), 1, 1], `norm-affine:${name}`);
      release(statsTensor);
      normB = { ss, silu: norm.silu };
    }
    const spec = kh === 1 && stride === 1 && !upsample && top === 0 && left === 0 && !normB
      ? { a: weight, b: x, c, M: cout, N, K: cin, aSM: cin, aSK: 1, bSK: h * w, bSN: 1, cSM: N, cSN: 1, biasM: bias, biasM2, residual }
      : { a: weight, b: x, c, M: cout, N, K, aSM: K, aSK: 1, bSK: h, bSN: w, bSB: wout, cSM: N, cSN: 1,
        padTop: top, padLeft: left, biasM: bias, biasM2, residual, conv: { kh, kw, stride, upsample }, normB };
    await gemm({ ...spec, name });
    if (normB) release(normB.ss);
    c.shape = [cout, hout, wout];
    return c;
  }

  // Multi-head self/cross attention over token-major Q [queries, heads*headDim] and
  // K/V [keys, heads*headDim]; splits query ranges to the duty budget.
  async function flashAttention({ q, k, v, queries, keys, heads, headDim = FLASH_HEAD_DIM, scale, name = 'attention' }) {
    if (!attentionHeadDimSupported(headDim)) throw new Error(`${name}: ${attentionKernel} attention does not support head dim ${headDim}`);
    const channels = heads * headDim;
    const out = alloc([queries, channels], name);
    const flops = 4 * queries * keys * headDim * heads;
    const budget = schedule ? currentDutyFlops() : 0;
    const tile = kitAttention ? FLASH_ATTENTION_BLOCK_QUERIES : FLASH_QUERY_TILE;
    const rows = !budget || flops <= budget ? queries
      : Math.max(tile, Math.floor(budget / (4 * keys * headDim * heads) / tile) * tile);
    for (let rowBase = 0; rowBase < queries; rowBase += rows) {
      const count = Math.min(rows, queries - rowBase);
      await admit(4 * count * keys * headDim * heads, `${name}[${rowBase}]`);
      if (kitAttention) {
        const storage = Object.fromEntries([['q', q], ['k', k], ['v', v], ['out', out]].map(([key, t]) => [key, storageKind(t)]));
        if (Object.values(storage).some(type => type !== 'f32' && type !== 'f16')) throw new Error(`${name}: kit attention needs f32 or f16 activations`);
        if (!(Math.abs(scale - 1 / Math.sqrt(headDim)) <= 1e-7 / Math.sqrt(headDim))) throw new Error(`${name}: kit attention scale is 1/sqrt(headDim)`);
        const half = Object.fromEntries(Object.entries(storage).filter(([, type]) => type === 'f16'));
        dispatch(createWebGpuTiledFlashAttentionShader({ headDim, storage: half }),
          [bindingView(q), bindingView(k), bindingView(v), bindingView(out),
            params(flashAttentionParams({ queryTokens: queries, keyTokens: keys, heads, headDim, queryOffset: rowBase, queryCount: count }))],
          flashAttentionDispatch({ queryCount: count, heads }), `attention:${name}`, 4 * count * keys * headDim * heads);
        pendingFlops += 4 * count * keys * headDim * heads;
        if (rows < queries) await yieldPoint(`${name}[${rowBase}]`);
        continue;
      }
      const words = new Uint32Array(8);
      const floats = new Float32Array(words.buffer);
      words.set([queries, keys, channels, channels, channels, rowBase], 0);
      floats[6] = scale;
      const types = { q: storageKind(q), k: storageKind(k), v: storageKind(v), o: storageKind(out) };
      if (attentionKernel === 'vec4' && Object.values(types).some(type => type !== 'f32')) throw new Error('vec4 attention supports F32 storage only');
      dispatch(attentionKernel === 'vec4' ? flashAttentionVec4Shader() : flashAttentionShader(types), [bindingView(q), bindingView(k), bindingView(v), bindingView(out), params(words)],
        [Math.ceil(count / FLASH_QUERY_TILE), heads, 1], `attention:${name}`, 4 * count * keys * FLASH_HEAD_DIM * heads);
      pendingFlops += 4 * count * keys * FLASH_HEAD_DIM * heads;
      if (rows < queries) await yieldPoint(`${name}[${rowBase}]`);
    }
    return out;
  }

  // Per-group [mean, rstd] (F32) of an NCHW tensor.
  function groupNormStats({ x, shape: [channels, h, w], groups = 32, eps, name = 'groupnorm' }) {
    const groupSize = (channels / groups) * h * w;
    if (!Number.isSafeInteger(groupSize)) throw new Error(`${name}: channels must divide into groups`);
    const chunks = Math.ceil(groupSize / GROUPNORM_CHUNK);
    const partial = alloc([groups * chunks * 3], `${name}.partial`, { dtype: 'f32' });
    const statsTensor = alloc([groups * 2], `${name}.stats`, { dtype: 'f32' });
    const groupWords = new Uint32Array([groupSize, chunks, groups, 0]);
    dispatch(groupNormPartialShader({ x: storageKind(x) }), [bindingView(x), bindingView(partial), params(groupWords)], [chunks, groups, 1],
      `norm-stats:${name}`);
    dispatch(groupNormCombineShader(eps), [bindingView(partial), bindingView(statsTensor), params(groupWords)],
      [Math.ceil(groups / 64), 1, 1], `norm-combine:${name}`);
    release(partial);
    return statsTensor;
  }

  function groupNorm({ x, shape: [channels, h, w], groups = 32, gamma, beta, eps, silu = false, name = 'groupnorm' }) {
    const statsTensor = groupNormStats({ x, shape: [channels, h, w], groups, eps, name });
    const total = channels * h * w;
    const y = alloc([channels, h, w], name);
    dispatch(groupNormApplyShader({ silu, x: storageKind(x), y: storageKind(y) }), [bindingView(x), bindingView(statsTensor), bindingView(gamma, `${name} gamma`),
      bindingView(beta, `${name} beta`), bindingView(y), params(new Uint32Array([total, h * w, channels / groups, 0]))],
    dispatch1D(total), `norm-apply:${name}`);
    release(statsTensor);
    return y;
  }

  function layerNorm({ x, rows, channels, gamma, beta, eps, name = 'layernorm' }) {
    const y = alloc([rows, channels], name);
    dispatch(layerNormShader(eps, { x: storageKind(x), y: storageKind(y) }), [bindingView(x), bindingView(gamma), bindingView(beta), bindingView(y),
      params(new Uint32Array([rows, channels, 0, 0]))], dispatch1D(rows, 1), `layernorm:${name}`);
    return y;
  }

  function softmax({ s, rows, cols }) {
    if (storageKind(s) !== 'f32') throw new Error('softmax scores must be F32');
    dispatch(softmaxShader(), [bindingView(s), params(new Uint32Array([rows, cols, 0, 0]))], dispatch1D(rows, 1), 'softmax');
    return s;
  }

  function geglu({ x, rows, inner, name = 'geglu' }) {
    const y = alloc([rows, inner], name);
    dispatch(gegluShader({ x: storageKind(x), y: storageKind(y) }), [bindingView(x), bindingView(y), params(new Uint32Array([rows, inner, 0, 0]))],
      dispatch1D(rows * inner), `geglu:${name}`);
    return y;
  }

  function affine({ x, shape, scale = 1, shift = 0, clamp01 = false, silu = false, name = 'affine', dtype = activations }) {
    const total = elements(shape);
    const y = alloc(shape, name, { dtype });
    const words = new Uint32Array(4);
    const floats = new Float32Array(words.buffer);
    words[0] = total; floats[1] = scale; floats[2] = shift;
    dispatch(affineShader({ clamp01, silu, x: storageKind(x), y: storageKind(y) }), [bindingView(x), bindingView(y), params(words)], dispatch1D(total), `affine:${name}`);
    return y;
  }

  function upload(shape, data, name = 'upload') {
    const t = alloc(shape, name, { fresh: true, dtype: 'f32' });
    queue.writeBuffer(t.buffer, 0, data.buffer, data.byteOffset, data.byteLength);
    return t;
  }

  async function read(tensor) {
    if (storageKind(tensor) !== 'f32') throw new Error('readback needs an F32 tensor');
    const view = bindingView(tensor, 'readback');
    const staging = device.createBuffer({ label: `${label}.readback`, size: view.size, usage: 0x0001 | COPY_DST });
    try {
      copy(tensor, { buffer: staging, offset: 0, byteLength: view.size }, { size: view.size });
      await flush();
      await waitOutside(() => staging.mapAsync(0x0001));
      const values = new Float32Array(staging.getMappedRange().slice(0));
      staging.unmap();
      staging.destroy();
      return values;
    } catch (error) {
      track(staging);
      throw error;
    }
  }

  function destroy() {
    if (discardPending || transient.length) return discard().then(destroy);
    for (const list of pool.values()) destroyBuffers(list);
    pool.clear();
    for (const buffer of owned) {
      buffer.destroy();
      owned.delete(buffer);
    }
    stats.liveBytes = 0;
  }

  return { alloc, release, gemm, conv2d, groupNorm, layerNorm, softmax, geglu, affine, copy, upload, read, flush, yieldPoint,
    setSchedule, scheduleState, discard, get discardPending() { return discardPending; },
    destroy, stats, flashAttention, attentionHeadDimSupported, attentionKernel,
    attentionMode: attention, gemmTile: tileShape, gemmPrecision, activations, fuseNorm, gemmKernel: subgroupMatrix ? 'subgroup-matrix' : 'tiled' };
}
