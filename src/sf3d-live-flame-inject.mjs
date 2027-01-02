/**
 * src/sf3d-live-flame-inject.mjs — composition module for the live Kaminos app:
 * SF3D (Stable Fast 3D, image → textured GLB) running its cooperative product
 * route alongside the app's own fire route, in one page.
 *
 * Loaded by index.html's `#composition_module_url=` seam after the volume
 * prototype exists (the seam MoGe's composition introduced). Same pattern as
 * src/moge-live-flame-inject.mjs: HUD with the independent frame-cadence witness,
 * a run button, and receipts the HUD never upgrades.
 *
 * The host loads this module's buffer requirements before device acquisition
 * and injects its exact device at mount. Ordinary scene+volume frames run in
 * producer-granted foreground opportunities on that device.
 * The HUD's independent rAF probe does not prove flame simulation advances.
 *
 * The producer is the SF3D library build vendored at ./lib/sf3d/ (code only;
 * weights.bin and tets/ are served from an SF3D checkout — see
 * serve-sf3d-elfinblue.sh).
 */
import { createSf3dProducer, createLoaderMemoryBudget } from '../lib/sf3d/sf3d-producer.js';
import { createSharedDeviceSf3dProducer, snapshotSf3dSharedDevice, connectSf3dForeground } from './sf3d-host-device.mjs';
export { sharedGpuBufferRequirements } from './sf3d-host-device.mjs';

const hostMemoryBudgets = new WeakMap();
export async function acquireSharedGpuDevice(adapter, descriptor) {
  // Reuse the producer's exact authority before any host allocator sees the
  // device. These uncapped explicit counters buy a baseline, not physical-fit
  // authority. No production RAM quota is guessed from them; the source hold
  // below remains the M2 full-model launch boundary.
  const budget = createLoaderMemoryBudget({
    cpuBytes: Number.MAX_SAFE_INTEGER, gpuBytes: Number.MAX_SAFE_INTEGER,
    totalBytes: Number.MAX_SAFE_INTEGER,
  });
  budget.setPhase('ordinary-host-acquisition');
  const device = await budget.requestOwnedDevice(adapter, descriptor);
  hostMemoryBudgets.set(device, budget);
  return device;
}

export function snapshotSf3dHostMemory(device) {
  const budget = hostMemoryBudgets.get(device);
  return budget ? {authority: 'observation-only', budget: budget.snapshot(),
    meaning: 'explicit host/producer reservations; no physical capacity inferred; textures/private backing excluded'} :
    {authority: 'unverified', budget: null, meaning: 'device was not acquired through the composition ledger'};
}

// Single-submit reference for the current foreground-framed demo chair.
const CANONICAL_DEMO_CHAIR_GLB_SHA256 = 'd4aa21fe836328493c562dde4dfb96d995176f3284422348c21d67079fbf5557';
const WEIGHTS_URL = './lib/sf3d/weights.bin';
const IMAGE_URL = './fixtures/sf3d-demo-chair.png';

const hud = id => document.getElementById(id);
const state = {
  frameIntervals: [],      // rolling, all time
  inferring: false,
  framesDuringInference: 0,
  inferenceGaps: [],
  worstGapDuringInference: 0,
  lastResult: null,
  lastError: null,
  activeRunId: null,
  foregroundFrames: [],
  allForegroundFrames: [],
  foregroundClock: null,
  runTiming: null,
  pendingOutput: null,
};

function injectHud() {
  const style = document.createElement('style');
  style.textContent = `
    #sf3d-hud { position: fixed; top: 12px; right: 12px; z-index: 10000; width: 360px;
      background: rgba(10,10,14,0.88); border: 1px solid #2a2a33; border-radius: 10px;
      padding: 14px 16px; color: #e8e4da; font-family: system-ui, sans-serif; backdrop-filter: blur(6px); }
    #sf3d-hud h1 { font-size: 0.95rem; font-weight: 600; margin: 0 0 2px; }
    #sf3d-hud .sub { color: #8f8a7e; font-size: 0.72rem; margin-bottom: 10px; }
    #sf3d-hud .row { display: flex; justify-content: space-between; font-size: 0.78rem; padding: 2px 0; gap: 8px; }
    #sf3d-hud .row .k { color: #9a958a; white-space: nowrap; } #sf3d-hud .row .v { font-variant-numeric: tabular-nums; text-align: right; }
    #sf3d-run { margin-top: 10px; width: 100%; padding: 9px 0; font-size: 0.85rem; font-weight: 600;
      background: #2a6bb3; color: #fff; border: none; border-radius: 7px; cursor: pointer; }
    #sf3d-run:disabled { background: #3a3a42; color: #777; cursor: default; }
    #sf3d-download { margin-top: 6px; width: 100%; padding: 7px 0; font-size: 0.8rem; background: #2f2f38; color: #e8e4da; border: 1px solid #3a3a44; border-radius: 7px; cursor: pointer; }
    #sf3d-hud .warn { color: #d9a04a; } #sf3d-hud .good { color: #79c98f; } #sf3d-hud .bad { color: #e06c5a; }
    #sf3d-hud progress { width: 100%; height: 6px; margin-top: 6px; }
  `;
  document.head.appendChild(style);
  const el = document.createElement('div');
  el.id = 'sf3d-hud';
  el.innerHTML = `
    <h1>SF3D × Live App Route</h1>
    <div class="sub" id="sf3d-topology">App fire route + SF3D image→mesh — device binding unverified; foreground scheduling unconnected</div>
    <div class="row"><span class="k">fire</span><span class="v" id="sf3d-fire">—</span></div>
    <div class="row"><span class="k">frame p95 (rolling)</span><span class="v" id="sf3d-p95">—</span></div>
    <div class="row"><span class="k">rAF ticks during inference</span><span class="v" id="sf3d-frames">—</span></div>
    <div class="row"><span class="k">ordinary serviced frames</span><span class="v" id="sf3d-flame-frames">—</span></div>
    <div class="row"><span class="k">worst gap during inference</span><span class="v" id="sf3d-worst">—</span></div>
    <div class="row"><span class="k">weights</span><span class="v" id="sf3d-weights">not loaded</span></div>
    <div class="row"><span class="k">inference</span><span class="v" id="sf3d-infer">idle</span></div>
    <div class="row"><span class="k">duties (dino / two-stream / post / bake)</span><span class="v" id="sf3d-duties">—</span></div>
    <div class="row"><span class="k">GLB</span><span class="v" id="sf3d-glb">—</span></div>
    <progress id="sf3d-progress" value="0" max="100"></progress>
    <button id="sf3d-run" disabled>Loading SF3D weights…</button>
    <button id="sf3d-download" style="display:none">Download GLB</button>`;
  document.body.appendChild(el);
}

function mirrorFireStatus() {
  const src = document.getElementById('volume-backend');
  const paint = () => {
    const text = src?.textContent?.trim() || 'unknown';
    hud('sf3d-fire').textContent = text;
    hud('sf3d-fire').className = `v ${/error|unavailable/i.test(text) ? 'bad' : 'good'}`;
  };
  paint();
  if (src) new MutationObserver(paint).observe(src, { childList: true, characterData: true, subtree: true });
}

function startFrameMonitor() {
  let last = performance.now();
  const tick = now => {
    const dt = now - last;
    state.frameIntervals.push(dt);
    if (state.frameIntervals.length > 600) state.frameIntervals.shift();
    if (state.inferring) {
      state.framesDuringInference += 1;
      state.inferenceGaps.push(dt);
      if (dt > state.worstGapDuringInference) state.worstGapDuringInference = dt;
      hud('sf3d-frames').textContent = String(state.framesDuringInference);
      hud('sf3d-worst').textContent = `${state.worstGapDuringInference.toFixed(1)}ms`;
      hud('sf3d-worst').className = `v ${state.worstGapDuringInference < 34 ? 'good' : state.worstGapDuringInference < 100 ? 'warn' : 'bad'}`;
    }
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  setInterval(() => {
    const xs = [...state.frameIntervals].sort((a, b) => a - b);
    if (!xs.length) return;
    const p95 = xs[Math.floor(0.95 * xs.length)];
    hud('sf3d-p95').textContent = `${p95.toFixed(1)}ms`;
    hud('sf3d-p95').className = `v ${p95 < 20 ? 'good' : p95 < 34 ? 'warn' : 'bad'}`;
  }, 500);
}

async function loadImage(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function summarizeGaps(gaps) {
  const xs = [...gaps].sort((a, b) => a - b);
  const pick = q => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] : null);
  return { count: xs.length, p50Ms: pick(0.5), p95Ms: pick(0.95), p99Ms: pick(0.99), maxMs: xs.length ? xs[xs.length - 1] : null,
    over33_3: xs.filter(g => g > 33.3).length, over100: xs.filter(g => g > 100).length };
}

// The two-stream invocation name is reused between runs. Check the clocks
// supplied by the producer before binding its exact return to this call.
export function sf3dBackboneTimingError(identity, stageSpans, report, {excerpt = false} = {}) {
  const spans = Array.isArray(stageSpans) ? stageSpans.filter(s => s?.name === 'two-stream-backbone') : [];
  if (!report || spans.length !== 1 || !stageSpans.every(span =>
      Number.isFinite(span?.start) && Number.isFinite(span.end) &&
      identity.startedAtMs <= span.start && span.start <= span.end && span.end <= identity.finishedAtMs)) {
    return 'missing backbone report or invalid stage spans';
  }
  const {startedAtMs, endedAtMs, submittedGpuDutyCount: n, adapterTelemetry: telemetry} = report;
  // Standalone historical excerpts can omit fields. Their independent
  // foreground records remain usable, but they never get a capture binding.
  const agrees = (field, value) => report[field] === value || (excerpt && report[field] === undefined);
  if (report.routeId !== identity.routeId || !report.invocationId ||
      [report, spans[0]].some(row => ['runId', 'clock', 'timeOrigin'].some(k =>
        row[k] !== undefined && row[k] !== identity[k])) ||
      !Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs) ||
      startedAtMs < spans[0].start || endedAtMs < startedAtMs || endedAtMs > spans[0].end ||
      !agrees('durationMs', endedAtMs - startedAtMs)) return 'incompatible backbone clock';
  if (report.status !== 'succeeded' || report.failure != null || !agrees('schedulingMode', 'cooperative') ||
      !agrees('retention', 'uncapped') || report.completionPolicy !== 'strict-prefix' ||
      !agrees('queueCompletionAuthority', 'per-gpu-duty-prefix-fence') ||
      !Number.isSafeInteger(n) || n <= 0 || report.observedPrefixFenceCount !== n ||
      !agrees('unfencedSubmittedGpuDutyCount', 0) || !agrees('inFlightGpuDutyCount', 0) ||
      (!(excerpt && report.inFlightGpuDutyIds === undefined) &&
        (!Array.isArray(report.inFlightGpuDutyIds) || report.inFlightGpuDutyIds.length)) ||
      telemetry?.declaredDutyCount !== n || ![telemetry.stageDuties, telemetry.queueFences, telemetry.browserYields]
        .every(rows => Array.isArray(rows) && rows.length === n)) return 'inconsistent backbone completion';
  return null;
}

// Keep the producer's full records off the compact result used by existing
// smokes. Flag an unusable join without suppressing the raw data or the GLB.
function captureRunTiming(result, requestedRunId, clock, callStartedAtMs, callFinishedAtMs) {
  const {runId, identity, stageSpans, cooperativeReports} = result;
  const report = cooperativeReports?.['two-stream-backbone'];
  let error = null;
  if (runId !== requestedRunId || identity?.runId !== runId ||
      identity.routeId !== window.__compositionRoute.producer || identity.deviceTopology !== 'host-injected-device' ||
      clock !== state.foregroundClock || clock?.clock !== 'performance.now' || clock.timeOrigin !== performance.timeOrigin ||
      identity.clock !== clock.clock || identity.timeOrigin !== clock.timeOrigin ||
      !Number.isFinite(clock.timeOrigin) || !Number.isFinite(clock.connectedAtMs) || clock.connectedAtMs > callStartedAtMs ||
      !Number.isFinite(callStartedAtMs) || !Number.isFinite(callFinishedAtMs) ||
      !Number.isFinite(identity.startedAtMs) || !Number.isFinite(identity.finishedAtMs) || identity.durationMs <= 0 ||
      identity.durationMs !== identity.finishedAtMs - identity.startedAtMs ||
      identity.startedAtMs < callStartedAtMs || identity.finishedAtMs > callFinishedAtMs) {
    error = 'producer run, route or clock mismatch';
  } else {
    error = sf3dBackboneTimingError(identity, stageSpans, report);
  }
  // This is a host observation. Leave the producer's own fields untouched.
  const backboneClock = error ? null : Object.freeze({...clock, source: 'producer.run', runId: requestedRunId,
    callStartedAtMs, callFinishedAtMs, routeId: report.routeId, invocationId: report.invocationId,
    startedAtMs: report.startedAtMs, endedAtMs: report.endedAtMs});
  return Object.freeze({runId, identity, stageSpans, cooperativeReports, backboneClock, error});
}

async function runSf3d(producer, image, host, prototype) {
  const button = hud('sf3d-run');
  button.disabled = true;
  state.inferring = true;
  state.framesDuringInference = 0;
  state.inferenceGaps = [];
  state.worstGapDuringInference = 0;
  state.lastError = null;
  state.lastResult = null;
  state.pendingOutput = null;
  state.runTiming = null;
  state.foregroundFrames = [];
  const flameBefore = prototype.debugState();
  let phase = 'inference';
  hud('sf3d-infer').textContent = 'running…';
  hud('sf3d-infer').className = 'v warn';
  hud('sf3d-progress').value = 0;
  const runId = `sf3d-live-flame-${Date.now()}`;
  state.activeRunId = runId;
  const clock = state.foregroundClock;
  const t0 = performance.now();
  try {
    const result = await producer.run(image, {
      runId,
      onProgress: (msg) => {
        const m = /(\d+)\s*\/\s*(\d+)/.exec(String(msg));
        if (m) hud('sf3d-progress').value = Math.round(100 * Number(m[1]) / Number(m[2]));
        hud('sf3d-infer').textContent = String(msg).slice(0, 44);
      },
    });
    state.inferring = false;
    const flameAfter = prototype.debugState();
    const t1 = performance.now();
    const wallMs = t1 - t0;
    state.runTiming = captureRunTiming(result, runId, clock, t0, t1);
    const glbSha256 = await sha256Hex(result.glb);
    const canonical = glbSha256 === CANONICAL_DEMO_CHAIR_GLB_SHA256;
    const duties = ['dinov2-tokenizer', 'two-stream-backbone', 'post-processor', 'texture-bake']
      .map(k => result.cooperativeReports?.[k]?.submittedGpuDutyCount ?? '?');
    const backbone = result.cooperativeReports?.['two-stream-backbone'];
    const telemetry = backbone?.adapterTelemetry;
    const gaps = summarizeGaps(state.inferenceGaps);
    const output = {
      runId, wallMs, glbSha256, canonical, glbBytes: result.glb.byteLength,
      numVertices: result.numVertices, numFaces: result.numFaces,
      duties: { 'dinov2-tokenizer': duties[0], 'two-stream-backbone': duties[1], 'post-processor': duties[2], 'texture-bake': duties[3] },
      cooperativeStatuses: Object.fromEntries(Object.entries(result.cooperativeReports || {}).map(([k, r]) => [k, r.status])),
      dinoKitVersion: result.cooperativeReports?.['dinov2-tokenizer']?.kitVersion ?? null,
      backboneSchedule: {
        linearRowsPerDuty: telemetry?.linearRowsPerDuty ?? null,
        queueCompletionAuthority: backbone?.queueCompletionAuthority ?? null,
        fences: telemetry?.queueFences?.length ?? null,
        yields: telemetry?.browserYields?.length ?? null,
      },
      offloads: result.offloads,
      identity: result.identity,
      receiptValidation: result.receiptValidation,
      foregroundOpportunityReport: result.foregroundOpportunityReport,
      routeReceipt: result.receipt,
      foregroundFrames: [...state.foregroundFrames],
      flameProgress: {before:{frameCount:flameBefore.frameCount,simStepCount:flameBefore.simStepCount},after:{frameCount:flameAfter.frameCount,simStepCount:flameAfter.simStepCount}},
      framesDuringInference: state.framesDuringInference,
      inferenceGaps: gaps,
      deviceTopology: window.__compositionRoute.deviceTopology,
      deviceReceipt: window.__compositionRoute.deviceReceipt,
      foregroundScheduling: window.__compositionRoute.foregroundScheduling,
      fireStatus: hud('sf3d-fire').textContent,
      glb: result.glb,
    };
    // Keep inference evidence/output even when persistence or host import fails.
    state.pendingOutput = output;
    phase = 'host-output-presentation';
    const presentation = await host.presentGlb(result.glb, {runId,sha256:glbSha256});
    state.lastResult = Object.freeze({...output,presentation});
    state.pendingOutput = null;
    hud('sf3d-infer').textContent = `done in ${(wallMs / 1000).toFixed(1)}s · ${result.numVertices}v/${result.numFaces}f`;
    hud('sf3d-infer').className = 'v good';
    hud('sf3d-duties').textContent = duties.join(' / ');
    hud('sf3d-glb').textContent = `${glbSha256.slice(0, 12)}… ${canonical ? '= canonical' : '≠ canonical'}`;
    hud('sf3d-glb').className = `v ${canonical ? 'good' : 'warn'}`;
    hud('sf3d-progress').value = 100;
    const dl = hud('sf3d-download');
    dl.style.display = 'block';
    dl.onclick = () => {
      const blob = new Blob([result.glb], { type: 'model/gltf-binary' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `sf3d-live-flame-${runId}.glb`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    };
  } catch (error) {
    state.inferring = false;
    state.lastError = { phase, message: error?.message || String(error), sf3dRun: error?.sf3dRun ?? null };
    hud('sf3d-infer').textContent = `error: ${state.lastError.message}`.slice(0, 60);
    hud('sf3d-infer').className = 'v bad';
    console.error('SF3D run failed:', error);
  } finally {
    state.activeRunId = null;
    button.disabled = false;
    button.textContent = 'Run SF3D again';
  }
}

export async function mountComposition({ prototype, params, sharedGpu, host } = {}) {
  injectHud();
  startFrameMonitor();
  mirrorFireStatus();
  window.__flameVolumePrototype = prototype || window.__kaminosVolumePrototype || null;
  window.__compositionRoute = {
    settingsPreset: params?.get('settings_preset') || null,
    settingsPresetAuthority: params?.get('settings_preset_authority') || null,
    deviceTopology: 'unverified',
    deviceReceipt: null,
    memoryObservation: snapshotSf3dHostMemory(sharedGpu?.device),
    foregroundScheduling: 'independent-render-loops',
    producer: 'sf3d.image-to-mesh.webgpu-local.v0',
  };
  window.__sf3dLiveFlame = state;
  window.__sf3dLiveFlameReady = false;
  window.__sf3dProducer = null;
  state.lastError = null;
  state.lastResult = null;
  state.pendingOutput = null;
  state.runTiming = null;
  state.foregroundClock = null;
  state.foregroundFrames = [];
  const allForegroundFrames = state.allForegroundFrames = [];

  // No producer-owned fallback device: this route requires the host context.
  let producer;
  try {
    // Ask the actual source server before constructing a loader. This is the
    // existing M2 full-route hold, not a weight-only positive memory estimate.
    let sourceAdmission;
    try {
      const requestId = crypto.randomUUID();
      const response = await fetch('/api/sf3d-source-admission?requestId='+encodeURIComponent(requestId), {cache: 'no-store'});
      if (!response.ok) throw new Error(`source-host preflight HTTP ${response.status}`);
      sourceAdmission = await response.json();
      if (sourceAdmission?.schema !== 'kaminos.sf3d-source-admission.v0' ||
          sourceAdmission.authority !== 'circuit-breaker-only' ||
          !['refused', 'not-applicable'].includes(sourceAdmission.verdict)) {
        throw new Error('unverified source-host admission contract');
      }
      if (sourceAdmission.requestId !== requestId) throw new Error('stale or mismatched source-host preflight');
      if (sourceAdmission.verdict === 'not-applicable') {
        const observation = sourceAdmission.observation;
        if (typeof observation?.platform !== 'string' || !observation.platform ||
            !Number.isSafeInteger(observation.atUnixMs) || observation.atUnixMs <= 0 ||
            observation.source !== (observation.platform === 'darwin' ? 'live-macos-sysctl' : 'live-source-host')) {
          throw new Error('unknown source identity is not an unmatched-host permission');
        }
        const weightSource = sourceAdmission.weightSource;
        const weightUrl = new URL(WEIGHTS_URL, window.location.href);
        if (weightSource?.source !== 'live-source-file-stat' ||
            weightUrl.origin !== window.location.origin || weightSource.requestedPath !== weightUrl.pathname ||
            typeof sourceAdmission.sourcePath !== 'string' || !sourceAdmission.sourcePath ||
            weightSource.sourcePath !== sourceAdmission.sourcePath ||
            !Number.isSafeInteger(weightSource.bytes) || weightSource.bytes < 16) {
          throw new Error('unverified weight-source size or path provenance');
        }
      }
      window.__compositionRoute.sourceAdmission = sourceAdmission;
      if (sourceAdmission.verdict === 'refused') throw new Error(sourceAdmission.reason || 'full-model source held');
    } catch (cause) {
      const error = new Error(`SF3D source held: ${cause.message}`, {cause});
      error.name = 'SF3DSourceHoldError';
      error.sourceAdmission = sourceAdmission ?? {verdict: 'refused', authority: 'unverified', error: cause.message};
      throw error;
    }
    const memoryBudget = hostMemoryBudgets.get(sharedGpu?.device);
    if (!memoryBudget) throw new Error('SF3D requires acquisition instrumentation before producer construction');
    producer = await createSharedDeviceSf3dProducer(createSf3dProducer, sharedGpu, {
      weightsUrl: WEIGHTS_URL,
      expectedWeightBytes: sourceAdmission.weightSource.bytes,
      memoryBudget,
      onWeightsProgress: (received, total) => {
        if (total > 0) {
          const pct = Math.round(100 * received / total);
          hud('sf3d-weights').textContent = `loading ${pct}%`;
          hud('sf3d-progress').value = pct;
        }
      },
    });
    window.__compositionRoute.deviceReceipt = snapshotSf3dSharedDevice(sharedGpu);
    window.__compositionRoute.deviceTopology = 'same-device';
    const clock = Object.freeze({clock: 'performance.now', timeOrigin: performance.timeOrigin, connectedAtMs: performance.now()});
    connectSf3dForeground(producer, prototype, host, receipt => {
      // An idle request can settle after Generate while beginRun drains it.
      // Keep it in the connection history and classify by the actual Kit ID.
      allForegroundFrames.push(receipt);
      if (state.inferring && receipt.runId === state.activeRunId) {
        state.foregroundFrames.push(receipt);
        hud('sf3d-flame-frames').textContent = String(state.foregroundFrames.filter(row=>row.status==='completed').length);
      }
    });
    state.foregroundClock = clock;
    window.__compositionRoute.foregroundScheduling = 'producer-foreground-opportunities';
    window.__compositionRoute.renderer = 'ordinary-volume';
    hud('sf3d-topology').textContent = 'Ordinary flame + SF3D — shared host device; foreground frame service connected';
  } catch (error) {
    state.lastError = { phase: 'producer-initialization', message: error?.message || String(error), sourceAdmission: error.sourceAdmission ?? null };
    hud('sf3d-weights').textContent = `error: ${error.message}`.slice(0, 60);
    hud('sf3d-weights').className = 'v bad';
    hud('sf3d-run').textContent = 'SF3D unavailable';
    throw error;
  }
  hud('sf3d-weights').textContent = `real (${producer.resources.weightsSource}, kit ${producer.kitVersion})`;
  hud('sf3d-weights').className = 'v good';
  hud('sf3d-progress').value = 0;
  window.__sf3dProducer = producer;

  const image = await loadImage(IMAGE_URL);
  const button = hud('sf3d-run');
  button.disabled = false;
  button.textContent = 'Run SF3D image → mesh (cooperative)';
  button.onclick = () => runSf3d(producer, image, host, prototype);
  window.__sf3dLiveFlameReady = true;
  return { producer, image };
}
