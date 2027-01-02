// UniMate text-to-motion generation on a host's WebGPU device, without any scene: the model,
// its text encoder, the generation skeleton (a published bundle or an imported rig's in-memory
// one) and a cooperative generation as a kit route. A host supplies its device, a kit inference
// session and its foreground service's beginRun(runId) (the Kaminos app host's shape, or the demo
// page's own), so the host keeps drawing frames while each network evaluation runs as GPU duties.
//
//   const g = await createUniMateGenerator({ device, session, beginRun, weightsBase, t5Base, bundleBase });
//   const result = await g.generate({ text: 'A dog runs forward.', seed: 1 });   // result.motion: decoded joints
import { CooperativeUniMateDenoiser, UniMateDutyScheduler, createCooperativeCfgDrift } from './unimate-cooperative.js';
import { dopri5Solve } from './unimate-dopri5.js';
import { decodeUniMateMotion, groundedOffsets } from './unimate-decode.js';
import { T5Encoder } from './unimate-t5.js';
import { createWebGpuApplicationRunner } from '../../webgpu-inference-kit/src/core.js';

export const UNIMATE_ROUTE_ID = 'unimate.text-to-motion.webgpu-local.v0';

// Gaussian noise from a 32-bit seed (splitmix32 + Box-Muller). Not torch's generator:
// a browser seed names a browser draw, never the matching PyTorch seed.
export function gaussianNoise(seed, n) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x9e3779b9) >>> 0; let z = s; z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0; z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0; return ((z ^ (z >>> 16)) >>> 0) / 4294967296; };
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 2) {
    const u = Math.max(next(), 1e-12), v = next(), r = Math.sqrt(-2 * Math.log(u));
    out[i] = r * Math.cos(2 * Math.PI * v);
    if (i + 1 < n) out[i + 1] = r * Math.sin(2 * Math.PI * v);
  }
  return out;
}

export function bundleArrays(index, bytes) {
  const out = {};
  for (const e of index.arrays) out[e.name] = new (e.dtype === 'int32' ? Int32Array : Float32Array)(bytes, e.offset, e.byteLength / 4);
  return out;
}

// Fetch with byte progress (content-length when the server sends it). With expectBytes, the
// response is kept in the Cache API so a return visit skips the download; a cached copy of the
// wrong length is discarded and fetched again.
const WEIGHT_CACHE = 'kaminos-unimate-weights-v1';
export async function fetchBytes(url, onBytes, { expectBytes = null } = {}) {
  let cache = null;
  if (expectBytes) {
    try { cache = await caches.open(WEIGHT_CACHE); } catch { cache = null; }
    const hit = await cache?.match(url).catch(() => null);
    if (hit) {
      const bytes = await hit.arrayBuffer();
      if (bytes.byteLength === expectBytes) { onBytes?.(bytes.byteLength, bytes.byteLength); return bytes; }
      await cache.delete(url).catch(() => {});
    }
  }
  // Tee the network response for Cache Storage. Building another Response from the full
  // ArrayBuffer synchronously copies up to 219 MB on the page thread.
  let cacheResponse = null;
  const buffer = await download(url, onBytes, response => {
    if (cache) cacheResponse = response.clone();
  });
  if (expectBytes && buffer.byteLength !== expectBytes) throw new Error(`${url}: ${buffer.byteLength} bytes, expected ${expectBytes}`);
  if (cacheResponse) await cache.put(url, cacheResponse).catch(e => console.warn('could not cache', url, e));
  return buffer;
}
async function download(url, onBytes, onResponse) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  onResponse?.(res);
  const total = Number(res.headers.get('content-length')) || null;
  if (!res.body || !onBytes) return res.arrayBuffer();
  const reader = res.body.getReader(), chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); loaded += value.byteLength;
    onBytes(loaded, total);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out.buffer;
}


// skeleton: a published bundle directory (bundleBase) or in-memory data ({ b, a }, skeletonData).
// routeId: the model's kit route. A run starts with beginRun(runId, { routeId }), so the host's
// foreground service (its own or an app-wide one) carries UniMate's identity for the run.
export async function createUniMateGenerator({ device, session, beginRun, routeId = `${UNIMATE_ROUTE_ID}:${crypto.randomUUID()}`, weightsBase, t5Base, bundleBase = null, skeletonData = null,
  onStatus = () => {}, onBytes = () => {} }) {
  if (!device?.queue || session?.device !== device || session.queue !== device.queue) {
    throw new Error('UniMate must use the session device and queue');
  }
  let fatalError = null, destroyed = false, changingSkeleton = null;
  const assertOpen = () => {
    if (destroyed) throw new Error('UniMate generator is destroyed');
    if (fatalError) throw fatalError;
  };
  const foreground = { beginRun };
  const g = { bundle: null, arrays: null, skeleton: null, parameterCount: null, forwardFlops: null };
  // The generation skeleton (conditioning bundle). useSkeleton() swaps it between runs.
  let bundle, arrays, J, parents, jointNames, fps, T, rest, offsets;
  const Fe = 12;
  const fetchSkeleton = async base => {
    const b = await (await fetch(`${base}demo.json`)).json();
    return { b, a: bundleArrays(b, await fetchBytes(`${base}demo.bin`)) };
  };
  const applySkeleton = ({ b, a }) => {
    bundle = b; arrays = a;
    ({ joints: J, parents, jointNames, fps, frames: T } = b.skeleton);
    rest = Array.from({ length: J }, (_, j) => Array.from(arrays.restPositions.subarray(j * 3, j * 3 + 3)));
    offsets = groundedOffsets(rest, parents);
    Object.assign(g, { bundle, arrays, skeleton: { name: b.skeleton.name, parents, jointNames, rest, fps, frames: T } });
  };
  onStatus({ phase: 'load', detail: 'skeleton and prompts' });
  applySkeleton(skeletonData ?? await fetchSkeleton(bundleBase));
  // Downloads: weights and text encoder, reported together.
  const manifest = await (await fetch(`${weightsBase}manifest.json`)).json();
  let t5Manifest = null;
  try { t5Manifest = await (await fetch(`${t5Base}t5-manifest.json`)).json(); } catch (e) { console.warn('text encoder unavailable; captured prompts only', e); }
  const progress = { weights: [0, null], t5: [0, null] };
  const report = () => {
    const loaded = progress.weights[0] + progress.t5[0];
    const known = progress.weights[1] !== null && (!t5Manifest || progress.t5[1] !== null);
    onBytes(loaded, known ? progress.weights[1] + (t5Manifest ? progress.t5[1] : 0) : null);
  };
  onStatus({ phase: 'load', detail: 'model weights' });
  const [weightBytes, t5Bytes] = await Promise.all([
    fetchBytes(`${weightsBase}${manifest.file}`, (l, t) => { progress.weights = [l, t]; report(); }, { expectBytes: manifest.byteLength }),
    t5Manifest ? fetchBytes(`${t5Base}${t5Manifest.file}`, (l, t) => { progress.t5 = [l, t]; report(); }, { expectBytes: t5Manifest.byteLength }).catch(e => { console.warn('text encoder download failed', e); return null; }) : null,
  ]);
  onStatus({ phase: 'load', detail: 'GPU pipelines' });
  let den, scheduler, t5;
  const zeros = new Float32Array(768);
  const conditioningFor = caption => {
    const two = a => { const o = new a.constructor(a.length * 2); o.set(a, 0); o.set(a, a.length); return o; };
    const cap = new Float32Array(2 * 768); cap.set(caption, 0); cap.set(zeros, 768);
    return { tpos: two(arrays.tpos), tposParents: two(arrays.tposParents), depths: two(arrays.depths), jointNamesEmb: two(arrays.jointNamesEmb),
      spectral: two(arrays.spectral), graphDist: two(arrays.graphDist), jointRelations: two(arrays.jointRelations), caption: cap,
      motionLength: [bundle.motionLength, bundle.motionLength] };
  };

  function decode(final) {
    // Denormalize (motion * std + mean, float32) into [T, J, 12] features, then decode.
    const features = new Float32Array(T * J * Fe);
    for (let t = 0; t < T; t++) for (let j = 0; j < J; j++) for (let d = 0; d < Fe; d++) {
      features[(t * J + j) * Fe + d] = Math.fround(Math.fround(final[(j * Fe + d) * T + t] * arrays.std[j * Fe + d]) + arrays.mean[j * Fe + d]);
    }
    const motion = decodeUniMateMotion({ features, frames: T, parents, offsets });
    return { motion, features };
  }

  // Failed discard keeps the old schedule and its allocations until a covering fence.
  let solverPending = false, drift;
  async function discardSolver() {
    if (!solverPending) return;
    await scheduler.discard();
    drift?.dispose();
    drift = null;
    solverPending = false;
  }

  async function solve({ caption, noise, schedule, onEvaluation, onStep, onPartial, rtol, atol, cfgScale }) {
    scheduler.setSchedule(schedule);
    solverPending = true;
    let failure;
    try {
      den.writeConditioning(conditioningFor(caption));
      den.encodePrepare(scheduler.encoder());
      await scheduler.flush('unimate.prepare');
      drift = createCooperativeCfgDrift(device, den, scheduler, { prompts: 1, onEvaluation, cfgScale });
      const res = await dopri5Solve({ y0: noise, drift, outputTimes: bundle.outputTimes, rtol, atol, onStep,
        onSample: onPartial ? async ({ state, t, index }) => {
          schedule?.signal.throwIfAborted();
          await onPartial({ motion: decode(state).motion, t, index, skeleton: g.skeleton, evaluations: drift.evaluations });
        } : null });
      const final = res.solution.at(-1);
      const { motion, features } = decode(final);
      return { motion, features, steps: res.steps, evaluations: drift.evaluations, duties: scheduler.stats.history.slice() };
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try { await discardSolver(); }
      catch (cleanup) {
        if (!failure || failure === cleanup) throw cleanup;
        throw new AggregateError([failure, cleanup], 'UniMate execution and discard failed', { cause: failure });
      }
    }
  }

  const runner = createWebGpuApplicationRunner({ session, device, foreground, routeId,
    label: 'generation', phase: 'generating', runtimeLabel: 'unimate', ownsResources: true,
    assertOpen, getError: () => fatalError, onFatal: error => { fatalError = error; },
    prepare: async () => {},
    execute: async ({ text, match, seed, onEvaluation, onStep, onPartial, rtol, atol, cfgScale, encodeOnly = false }, schedule) => {
      if (solverPending) await discardSolver();
      const encodeStart = performance.now();
      // The prompt encoder belongs to the admitted run, before its solver duties.
      const encoding = t5 ? await t5.encode(text, { schedule }) : null;
      const caption = encoding ? encoding.pooled : arrays[bundle.prompts[match].caption];
      schedule?.signal.throwIfAborted();
      if (encodeOnly) return caption;
      const encodeMs = performance.now() - encodeStart;
      const prompt = match >= 0 ? bundle.prompts[match] : { text };
      const noise = seed === null ? Float32Array.from(arrays[prompt.referenceNoise]) : gaussianNoise(seed, J * Fe * T);
      scheduler.stats.history.length = 0;
      const started = performance.now();
      const result = await solve({ caption, noise, onEvaluation, onStep, onPartial, rtol, atol, cfgScale, schedule });
      result.solver = { method: 'dopri5', rtol, atol, cfgScale, endTime: bundle.outputTimes.at(-1) };
      result.prompt = text;
      result.seed = seed;
      result.textEncoder = t5 ? 'browser T5' : 'captured embedding';
      result.encodeMs = encodeMs;
      result.encodeDuties = encoding?.duties ?? [];
      result.noise = seed === null ? 'reference (accepted CPU run)' : `browser seed ${seed}`;
      result.wallMs = performance.now() - started;
      result.cooperative = Boolean(schedule);
      result.dutyCount = result.duties.length;
      result.longestDutyMs = Math.max(0, ...result.duties.map(d => d.queueMs ?? 0));
      const ref = prompt.referencePositions && seed === null ? arrays[prompt.referencePositions] : null;
      if (ref) {
        let maxDev = 0;
        const p = result.motion.positions;
        for (let i = 0; i < T * J; i++) maxDev = Math.max(maxDev, Math.hypot(p[i * 3] - ref[i * 3], p[i * 3 + 1] - ref[i * 3 + 1], p[i * 3 + 2] - ref[i * 3 + 2]));
        result.referenceMaxJointDeviation = maxDev;
      }
      result.skeleton = g.skeleton;
      return result;
    },
  });

  // text: any prompt (browser T5), or promptIndex: a captured bundle prompt. seed null replays
  // the accepted run's noise, which exists only for captured prompts.
  async function generate({ text = null, promptIndex = null, seed = null, cooperative = true, targetDutyMs = 12, maxInFlight = 1,
    onEvaluation, onStep, onPartial, rtol = 1e-3, atol = 1e-6, cfgScale = 3, signal } = {}) {
    assertOpen();
    if (changingSkeleton) throw new Error('the generation skeleton is changing');
    if (![rtol, atol].every(v => Number.isFinite(v) && v > 0)) throw new RangeError('solver tolerance must be finite and positive');
    if (!Number.isFinite(cfgScale)) throw new RangeError('guidance must be finite');
    if (text === null) text = bundle.prompts[promptIndex ?? 0].text;
    const match = bundle.prompts.findIndex(p => p.text === text);
    if (seed === null && match < 0) throw new Error('the accepted run\'s noise exists only for captured prompts; choose a browser seed');
    if (!t5 && match < 0) throw new Error('no text encoder loaded: choose one of the captured prompts');
    return runner.run({ text, match, seed, cooperative, onEvaluation, onStep, onPartial, rtol, atol, cfgScale, signal,
      scheduling: { targetDutyMs, maxInFlight } });
  }

  async function togglePause() {
    const control = runner.snapshot().control;
    if (!control) return null;
    if (control.status === 'paused' || control.pauseRequested) { await runner.resume(); return 'running'; }
    await runner.pause(); return 'paused';
  }
  const stop = reason => runner.stop(reason);

  function changeSkeleton(load) {
    assertOpen();
    if (runner.pending) throw new Error('a generation is running');
    if (changingSkeleton) throw new Error('the generation skeleton is changing');
    changingSkeleton = Promise.resolve().then(load).then(data => {
      assertOpen(); applySkeleton(data); den.configure({ B: 2, J }); return bundle;
    }).finally(() => { changingSkeleton = null; });
    return changingSkeleton;
  }

  // Switch the generation skeleton (a bundle directory) between runs.
  async function useSkeleton(base) {
    return changeSkeleton(() => fetchSkeleton(base));
  }

  // Switch to an in-memory skeleton bundle ({ b, a }: index and arrays, e.g. from the rig importer).
  async function useSkeletonData(data) {
    return changeSkeleton(() => data);
  }
  // The pooled Flan-T5 encoding of a text (a prompt, or a joint label for an imported rig).
  async function encodeText(text) {
    assertOpen();
    if (changingSkeleton) throw new Error('the generation skeleton is changing');
    if (!t5) throw new Error('the text encoder is not loaded');
    return runner.run({ text, encodeOnly: true });
  }

  function destroy() {
    if (!destroyed) {
      destroyed = true;
      runner.stop('UniMate generator destroyed');
    }
    return runner.retire(changingSkeleton, [
      discardSolver,
      () => { t5?.destroy(); t5 = null; },
      () => den?.destroy(),
    ]);
  }

  // Claim the session before allocating. Until we return, the caller has
  // no generator to retire if setup or its final notification fails.
  try {
    den = await CooperativeUniMateDenoiser.create(device, manifest, weightBytes);
    den.configure({ B: 2, J });
    scheduler = new UniMateDutyScheduler(device, { label: 'unimate' });
    if (t5Bytes) {
      try { t5 = await T5Encoder.create(device, t5Manifest, t5Bytes, await (await fetch(`${t5Base}t5-tokenizer.json`)).json()); }
      catch (e) { console.warn('text encoder unavailable; captured prompts only', e); }
    }
    Object.assign(g, { generate, togglePause, stop, destroy, useSkeleton, useSkeletonData, encodeText, hasTextEncoder: () => Boolean(t5),
      snapshot: runner.snapshot, routeId, forwardFlops: den.forwardFlops, parameterCount: manifest.parameterCount });
    Object.defineProperty(g, 'running', { get: () => Boolean(runner.pending || changingSkeleton) });
    onStatus({ phase: 'ready', detail: `${manifest.parameterCount.toLocaleString()} parameters${t5 ? ' · type any prompt' : ''}` });
    return g;
  } catch (error) {
    try { await destroy(); }
    catch (cleanup) {
      throw Object.assign(new AggregateError([error, cleanup], 'UniMate setup and cleanup failed', { cause: error }),
        { gpuRouteHeld: true, retryCleanup: destroy });
    }
    throw error;
  }
}
