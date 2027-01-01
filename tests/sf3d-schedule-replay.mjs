// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createWebGpuForegroundOpportunityInterlock} from '../webgpu-inference-kit/src/foreground-opportunity.js';
import {replaySf3dSchedule} from '../tools/sf3d-schedule-replay.mjs';

const phase = 'two-stream-backbone';
const runId = 'fixture';
const routeId = 'sf3d.image-to-mesh.webgpu-local.v0';
const renderer = 'ordinary-volume';

// Use the Kit's real request, submission and service records with a test clock.
// The two timing rows and three intervening callback arrivals reproduce the
// longest observed gap, rounded to 0.1 ms. The surrounding run is synthetic.
async function example(timeline = [
  [172187, 174375, 174376.3, 174377.5],
  [175397.7, 180190.2, 180412.6, 180478.4],
]) {
  let now;
  const service = createWebGpuForegroundOpportunityInterlock({
    runId, routeId, device: {}, queue: {submit() {}}, now: () => now,
  });
  const frames = [];
  for (const [requested, started, returned, settled] of timeline) {
    const n = frames.length + 1;
    now = requested;
    const handle = service.request({requestId: 'flame-' + n, run(ctx) {
      now = returned;
      ctx.submit([{}], {metadata: {renderer}});
      now = settled;
      return {renderer, status: 'submitted', frameCount: n, simStepCount: n, sceneDrawn: true,
        sceneFrameCountBefore: n - 1, sceneFrameCountAfter: n, sceneFrameCount: n};
    }});
    now = started;
    await service.serviceAtBoundary({invocationId: 'model', boundaryId: 'service-' + n,
      dutyId: 'request-' + n, phase, position: 'before-encode'});
    frames.push(await handle.completion);
  }
  const deviceReceipt = {producerCommit: 'producer', hostIdentity: 'shared-host'};
  const foregroundScheduling = 'producer-foreground-opportunities';
  const arm = {warm: {frames: [100, 112, 152], active: true, counter: 6}, total: 8600, glb: 'hash', bytes: 4,
    fire: {active: true, backend: 'WebGPU:apple', route: 'native', controls: {resolution: 32, raySteps: 8, renderScale: .4},
      ordinary: {mode: foregroundScheduling, completedFrames: 3}},
    route: {device: true, fallback: false, setup: 'mounted', visibility: 'visible', version: 'kit',
      preset: 'test-preset', preview: {requestedPresetRef: '@reactant-preview', effectivePresetId: 'test-preset'},
      route: {renderer, settingsPreset: '@reactant-preview', deviceTopology: 'same-device', producer: routeId,
        foregroundScheduling, deviceReceipt: {...deviceReceipt}}}};
  const summary = {runId, wallMs: arm.total, glbBytes: arm.bytes, glbSha256: arm.glb,
    identity: {runId, routeId, clock: 'performance.now', timeOrigin: 123, kitVersion: 'kit',
      producerCommit: 'producer', deviceTopology: 'host-injected-device', startedAtMs: 172000, finishedAtMs: 180600, durationMs: 8600},
    receiptValidation: {ok: true}, routeReceipt: {status: 'real', requestedRouteId: routeId,
      model: {id: 'stabilityai/stable-fast-3d', revision: 'test'},
      effectiveRouteId: routeId, backend: {kind: 'webgpu-local'}, kernel: {commit: 'producer', kitVersion: 'kit'}},
    presentation: {status: 'registered', objectId: 'chair', source: '/api/read?root=example', sha256: arm.glb, runId},
    deviceTopology: 'same-device', foregroundScheduling, deviceReceipt, inferenceGaps: {count: 5, maxMs: 2000},
    flameProgress: {before: {frameCount: 0, simStepCount: 0}, after: {frameCount: frames.length, simStepCount: frames.length}},
    framesDuringInference: 5, duties: {[phase]: 3}, cooperativeStatuses: {[phase]: 'succeeded'},
    backboneSchedule: {fences: 3, yields: 3, linearRowsPerDuty: 256, queueCompletionAuthority: 'per-gpu-duty-prefix-fence'},
    foregroundOpportunityReport: service.finish()};
  const callbacks = [100, 112, 152, 174270.8, 175397.7, 176705.7, 178748.7, 180500, 181000];
  return structuredClone({raw: {summary, frames, callbacks, error: null, hidden: []}, arm});
}

test('resolve submit-return gaps even with different request, callback and model counts', async () => {
  const {raw, arm} = await example();
  const result = replaySf3dSchedule(raw, arm);
  assert.ok(result?.worstGap, 'missing breakdown between ordinary queue-submit returns');
  const gap = result.worstGap;
  for (const [key, expected] of Object.entries({gapMs: 6036.3, priorTailMs: 1.2, untilRequestMs: 1020.2,
    requestToStartMs: 4792.5, startToReturnMs: 222.4, requestToSettlementMs: 5080.7})) {
    assert.ok(Math.abs(gap[key] - expected) < 1e-6, key);
  }
  assert.equal(gap.callbacksInside, 3);
  assert.equal(gap.callbacksStrictlyWaiting, 2);
  assert.equal(result.preClick.maxMs, 40);
  assert.equal(result.preClick.ordinaryCompletedBefore, 3);
  assert.equal(result.preClick.ordinaryCompletedAfter, 6);
  assert.equal(result.arrivals.count, 5);
  assert.equal(result.hudRafGaps.maxMs, 2000);
  assert.deepEqual(result.pending, {callbackArrivals: 3, requestsWithCallbacks: 2,
    overOneSecond: 2, overOneSecondWithCallbacks: 2});
  assert.equal(result.submitGaps.count, 1);
  assert.equal(result.backbone.duties, 3);
  assert.equal(result.backbone.submissions, 2);
  assert.equal(result.backbone.waitOverlap, null);
  assert.equal(result.worstGap.waitOverlap, null);
  assert.ok(Math.abs(Object.values(result.producerPartitionMs).reduce((a, b) => a + b) - 8600) < 1e-6);
});

test('reject unobserved, stale or inconsistent clocks and service even when the existing smoke passes', async () => {
  for (const mutate of [
    (r,a) => { a.route.fallback = true; },
    (r,a) => { a.route.preview.effectivePresetId = 'other'; },
    (r,a) => { a.fire.active = false; },
    (r,a) => { a.warm.counter = 3; },
    r => { r.summary.deviceReceipt.hostIdentity = 'different-host'; },
    r => { r.summary.identity.deviceTopology = 'private'; },
    r => { r.summary.routeReceipt.model.id = 'another-model'; },
    (r,a) => { a.warm.frames[0]++; },
    r => { r.summary.routeReceipt.effectiveRouteId = 'fallback'; },
    r => { r.summary.routeReceipt.kernel.kitVersion = 'old'; },
    r => { r.summary.foregroundOpportunityReport.services[1].receiptIds = ['flame-1']; },
    r => { r.summary.foregroundOpportunityReport.receipts[1].requestedAtMs++; },
    r => { r.frames[1].submissions[0].returnedAtMs = null; },
    r => { r.frames[1].result.sceneDrawn = false; },
    r => { r.callbacks.splice(5, 1); },
    r => { r.callbacks.reverse(); },
    r => { r.hidden.push('hidden'); },
    r => { r.frames[1].requestedAtMs = r.summary.foregroundOpportunityReport.receipts[1].requestedAtMs = 174377; },
  ]) {
    const {raw, arm} = await example();
    mutate(raw, arm);
    assert.throws(() => replaySf3dSchedule(raw, arm), assert.AssertionError, String(mutate));
  }
});

function withDutyClocks(raw) {
  // Three independent work units. Demand arrives partway through the first
  // fence, spans the next duty and is serviced before the third encode.
  const events = [
    [174300, 174400, 174500, 174600, 176000, 176010, 176120, 176150],
    [176170, 176180, 176210, 176250, 179000, 179010, 179210, 179220],
    [180185, 180490, 180495, 180500, 180530, 180540, 180550, 180560],
  ];
  const telemetry = {stageDuties: [], queueFences: [], browserYields: [], declaredDutyCount: 3, linearRowsPerDuty: 256};
  for (const [dutyIndex, times] of events.entries()) {
    const id = {dutyIndex, dutyId: 'work-' + dutyIndex};
    telemetry.stageDuties.push({...id, dutyStartedAtMs: times[0], encodeStartedAtMs: times[1],
      encodeCompletedAtMs: times[2], dutyCompletedAtMs: times[7]});
    telemetry.queueFences.push({...id, startedAtMs: times[3], completedAtMs: times[4]});
    telemetry.browserYields.push({...id, startedAtMs: times[5], completedAtMs: times[6]});
  }
  const progress = {totalItems: 3, completedItems: 3, progress: 1, percent: 100};
  const ranges = events.map((_, i) => ({rangeId: 'range-' + i, rangeIndex: i, itemStart: i, itemEnd: i + 1,
    itemCount: 1, status: 'completed'}));
  // As in SF3D, the invocation name is reused. The returned cooperative
  // report carries neither the producer run ID nor the page time origin.
  raw.coop = {schema: 'kaminos.webgpu-cooperative-execution-report.v0', manifestId: 'attention',
    routeId, invocationId: 'model', startedAtMs: 174300, endedAtMs: 180560, durationMs: 6260,
    schedulingMode: 'cooperative', queueCompletionAuthority: 'per-gpu-duty-prefix-fence', retention: 'uncapped',
    unfencedSubmittedGpuDutyCount: 0, inFlightGpuDutyCount: 0, inFlightGpuDutyIds: [], gpuDuties: [],
    issuedGpuDutyCount: 0, retiredGpuDutyCount: 0, maxObservedInFlightGpuDuties: 0,
    progress: {...progress, schema: 'kaminos.webgpu-cooperative-progress.v0', status: 'succeeded',
      routeId, invocationId: 'model', phases: [{...progress, phaseId: phase, status: 'complete'}]},
    boundaries: [{...progress, phaseId: phase, boundaryId: 'attention', kind: 'gpu-command', status: 'complete',
      rangeCount: 3, actualRangeCount: 3, rangeCountAuthority: 'actual', ranges}],
    submittedGpuDutyCount: 3, observedPrefixFenceCount: 3, completionPolicy: 'strict-prefix',
    status: 'succeeded', adapterTelemetry: telemetry};
  raw.stages = [{name: phase, start: 174300, end: 180560}];
}

function withCapture(raw) {
  withDutyClocks(raw);
  addDutyEvidence(raw);
  raw.clock = {clock: 'performance.now', timeOrigin: 123, connectedAtMs: 80};
  raw.all = [{runId: null}, ...structuredClone(raw.frames)];
  raw.inputs = [{seq: 1, delta: 20}];
  raw.runTiming = {runId, identity: {...raw.summary.identity}, stageSpans: raw.stages,
    cooperativeReports: {[phase]: raw.coop}, error: null};
}

function withBinding(raw) {
  withCapture(raw);
  raw.runTiming.backboneClock = {...raw.clock, source: 'producer.run', runId, routeId, invocationId: 'model',
    callStartedAtMs: 172000, callFinishedAtMs: 180600, startedAtMs: 174300, endedAtMs: 180560};
}

// SF3D times the fence inside the range's submit-to-completion interval.
// The same range appears in the boundary, planner and last boundary snapshot.
function addDutyEvidence(raw) {
  const {stageDuties, queueFences, browserYields} = raw.coop.adapterTelemetry;
  const boundary = raw.coop.boundaries[0];
  for (const [i, duty] of stageDuties.entries()) {
    const fence = queueFences[i], pause = browserYields[i];
    // Match the producer's activeStage shared by all three rows, including
    // the explicit nulls recorded for a duty without a linear row range.
    for (const row of [duty, fence, pause]) Object.assign(row, {
      kind: 'attention-tile', ownerId: 'block-3-fuse-out', tileIndex: i, tileCount: stageDuties.length,
      dutyId: 'block-3-fuse-out-tile-' + i, rangeIndex: null, rangeCount: null,
      rowStart: null, rowCount: null, rowEnd: null,
    });
    duty.encodeMs = duty.encodeCompletedAtMs - duty.encodeStartedAtMs;
    duty.dutyMs = duty.dutyCompletedAtMs - duty.dutyStartedAtMs;
    duty.submitStartedAtMs = duty.submitCompletedAtMs = duty.submitMs = null;
    fence.queueWaitMs = fence.completedAtMs - fence.startedAtMs;
    pause.elapsedMs = pause.completedAtMs - pause.startedAtMs;
    Object.assign(boundary.ranges[i], {timingAuthority: 'queue-work-done',
      observedDurationMs: fence.queueWaitMs + 1,
      metadata: {routeId, manifestId: raw.coop.manifestId, phaseId: phase, boundaryId: boundary.boundaryId}});
  }
  boundary.planner = {ranges: structuredClone(boundary.ranges)};
  raw.coop.lastTrustworthyBoundary = {boundaryId: boundary.boundaryId, ranges: structuredClone(boundary.ranges)};
}

test('a complete capture cannot lose duration or change the active stage to justify a different overlap', async t => {
  const {raw, arm} = await example();
  withBinding(raw);
  const valid = replaySf3dSchedule(raw, arm);
  assert.equal(valid.backbone.clockBinding, 'producer.run');
  for (const [field, change] of [
    ['queueWaitMs', (d, f) => { delete f.queueWaitMs; f.completedAtMs = f.startedAtMs; }],
    ['queueWaitMs', (d, f) => { delete f.queueWaitMs; }],
    ['elapsedMs', (d, f, y) => { delete y.elapsedMs; }],
    ['encodeMs', d => { delete d.encodeMs; }],
    ['dutyMs', d => { delete d.dutyMs; }],
    ['ownerId', (d, f) => { f.ownerId = 'another'; f.tileIndex = 8; }],
    ['tileIndex', (d, f) => { f.tileIndex = 8; }],
    ['tileCount', d => { d.tileCount--; }],
    ['kind', (d, f, y) => { y.kind = 'setup'; }],
    ['rangeIndex', (d, f) => { f.rangeIndex = 1; }],
    ['rowStart', (d, f, y) => { delete y.rowStart; }],
    ['ownerId', (d, f, y) => { for (const row of [d, f, y]) delete row.ownerId; }],
    ['dutyId', (d, f, y) => { for (const row of [d, f, y]) row.tileIndex = 8; }],
    ['dutyId', (d, f, y) => { for (const row of [d, f, y]) row.ownerId = 'another'; }],
    ['boundaryId', (d, f, y, b) => { b.ranges[1].metadata.boundaryId = 'other'; }],
    ['boundaryId', (d, f, y, b) => { delete b.ranges[1].metadata.boundaryId; }],
    ['phaseId', (d, f, y, b, last) => { last.phaseId = 'another'; }],
    ['range', (d, f, y, b) => { b.planner.ranges[1].itemStart = 0; }],
    ['phaseId', (d, f, y, b) => { b.planner.ranges[1].metadata.phaseId = 'other'; }],
    ['manifestId', (d, f, y, b, last) => { last.ranges[1].metadata.manifestId = 'other'; }],
    ['metadata', (d, f, y, b) => { delete b.ranges[1].metadata; }],
    ['observedDurationMs', (d, f, y, b) => { delete b.ranges[1].observedDurationMs; }],
    ['timingAuthority', (d, f, y, b) => { delete b.ranges[1].timingAuthority; }],
  ]) await t.test(String(change), () => {
    const bad = structuredClone(raw), c = bad.coop, a = c.adapterTelemetry;
    change(a.stageDuties[1], a.queueFences[1], a.browserYields[1], c.boundaries[0], c.lastTrustworthyBoundary);
    assert.throws(() => replaySf3dSchedule(bad, arm), error => {
      assert.match(error.message, new RegExp(field));
      assert.equal(error.serviceOnly.backbone.clockBinding, 'rejected');
      assert.equal(error.serviceOnly.backbone.waitOverlap, null);
      assert.equal(error.serviceOnly.worstGap.waitOverlap, null);
      assert.equal(error.serviceOnly.worstGap.requestToStartMs, valid.worstGap.requestToStartMs);
      return true;
    });
  });
});

test('an unbound full recording cannot silently discard a fence duration', async () => {
  const {raw, arm} = await example();
  withCapture(raw);
  delete raw.coop.adapterTelemetry.queueFences[1].queueWaitMs;
  assert.throws(() => replaySf3dSchedule(raw, arm), /queueWaitMs/);
});

function withLinearRanges(raw) {
  const {stageDuties, queueFences, browserYields} = raw.coop.adapterTelemetry;
  for (const rows of [stageDuties, queueFences, browserYields]) {
    rows[0].tileCount = 1;
    for (const i of [0, 1]) Object.assign(rows[i + 1], {
      kind: 'fuse-attention-linear-range', ownerId: 'block-0-fuse-out-attention-projection',
      dutyId: 'block-0-fuse-out-attention-projection-range-' + i, tileIndex: null, tileCount: null,
      rangeIndex: i, rangeCount: 2, rowStart: i * 256, rowCount: 256, rowEnd: (i + 1) * 256,
    });
  }
}

test('a linear duty keeps its local range identity independently of its position in the Kit history', async () => {
  const {raw, arm} = await example();
  withBinding(raw);
  withLinearRanges(raw);
  assert.equal(replaySf3dSchedule(raw, arm).backbone.clockBinding, 'producer.run');
  const {stageDuties, queueFences, browserYields} = raw.coop.adapterTelemetry;
  for (const rows of [stageDuties, queueFences, browserYields]) rows[1].rangeIndex = 1;
  assert.throws(() => replaySf3dSchedule(raw, arm), /dutyId/);
});

test('agreeing stage, fence and yield rows must still describe consecutive duties', async t => {
  const {raw, arm} = await example();
  withBinding(raw);
  const valid = replaySf3dSchedule(raw, arm);
  for (const [name, linear, change] of [
    ['repeat setup on the following preparation duty', false, rows => {
      const standalone = {ownerId: null, tileIndex: null, tileCount: null, dutyId: 'setup'};
      Object.assign(rows[0], standalone, {kind: 'setup'});
      Object.assign(rows[1], standalone, {kind: 'fuse-prepare'});
      Object.assign(rows[2], {tileIndex: 0, tileCount: 1, dutyId: rows[2].ownerId + '-tile-0'});
    }],
    ['repeat the preceding tile', false, rows => {
      rows[1].tileIndex = rows[0].tileIndex;
      rows[1].dutyId = rows[0].dutyId;
    }],
    ['swap two tiles with unique IDs', false, rows => {
      for (const key of ['tileIndex', 'dutyId']) [rows[1][key], rows[2][key]] = [rows[2][key], rows[1][key]];
    }],
    ['change tile count mid-group', false, rows => { rows[1].tileCount++; }],
    ['leave a group unfinished', false, rows => { for (const d of rows) d.tileCount++; }],
    ['repeat the preceding linear range', true, rows => {
      for (const key of ['rangeIndex', 'dutyId', 'rowStart', 'rowEnd']) rows[2][key] = rows[1][key];
    }],
    ['repeat only the linear rows', true, rows => { rows[2].rowStart = 0; rows[2].rowEnd = 256; }],
  ]) await t.test(name, () => {
    const bad = structuredClone(raw);
    if (linear) withLinearRanges(bad);
    const a = bad.coop.adapterTelemetry;
    for (const rows of [a.stageDuties, a.queueFences, a.browserYields]) change(rows);
    assert.throws(() => replaySf3dSchedule(bad, arm), error => {
      assert.match(error.message, /duty sequence/);
      assert.equal(error.serviceOnly.backbone.clockBinding, 'rejected');
      assert.equal(error.serviceOnly.backbone.waitOverlap, null);
      assert.equal(error.serviceOnly.worstGap.waitOverlap, null);
      assert.equal(error.serviceOnly.worstGap.requestToStartMs, valid.worstGap.requestToStartMs);
      return true;
    });
  });
});

function serviceCopies(raw, i) {
  const {services, receipts} = raw.summary.foregroundOpportunityReport;
  return [raw.frames[i], raw.all[i + 1], receipts[i], services[i]];
}

test('the worst wait cannot leave the backbone population through a relabeled service', async t => {
  const {raw, arm} = await example();
  withBinding(raw);
  const valid = replaySf3dSchedule(raw, arm);
  assert.equal(valid.backbone.submissions, 2);
  assert.equal(valid.worstGap.to, 'flame-2');
  assert.ok(Math.abs(valid.worstGap.waitOverlap.fenceMs - 3352.3) < 1e-6);
  for (const [name, change] of [
    ['service duty alone', copies => { copies[3].boundary.dutyId = 'request-1'; }],
    ['receipt duty alone', copies => { copies[2].boundary.dutyId = 'request-1'; }],
    ['missing duty', copies => { for (const row of copies) delete row.boundary.dutyId; }],
    ['repeated service duty', copies => { for (const row of copies) row.boundary.dutyId = 'request-1'; }],
    ['phase alone', copies => { for (const row of copies) row.boundary.phase = 'image-preprocess-worker'; }],
    ['invocation alone', copies => { for (const row of copies) row.boundary.invocationId = runId; }],
    ['foreign phase and invocation inside the backbone', copies => {
      for (const row of copies) Object.assign(row.boundary, {phase: 'image-preprocess-worker', invocationId: runId});
    }],
  ]) await t.test(name, () => {
    const bad = JSON.parse(JSON.stringify(raw)); // Detach shared Kit objects like the recorded JSON.
    change(serviceCopies(bad, 1));
    assert.throws(() => replaySf3dSchedule(bad, arm), error => {
      assert.match(error.message, /foreground service|backbone service/);
      assert.equal(error.serviceOnly, undefined);
      return true;
    });
  });
});

test('membership follows service time, including a request made before the backbone and a later outside gap', async () => {
  const {raw, arm} = await example([[172187, 174375, 174376.3, 174377.5], [175397.7, 180570, 180575, 180580]]);
  withBinding(raw);
  for (const row of serviceCopies(raw, 1)) Object.assign(row.boundary, {phase: 'glb-export', invocationId: runId});
  const result = replaySf3dSchedule(raw, arm);
  assert.equal(result.backbone.clockBinding, 'producer.run');
  assert.equal(result.backbone.submissions, 1);
  assert.equal(result.worstGap.phase, 'glb-export');
  assert.equal(result.worstGap.waitOverlap, null);
});

test('ordinary scene draws must advance continuously even if all receipt copies agree', async t => {
  const {raw, arm} = await example([
    [172187, 174375, 174376.3, 174377.5],
    [175397.7, 176171, 176172, 176173],
    [176200, 180190.2, 180412.6, 180478.4],
  ]);
  withBinding(raw);
  // Scene counters have their own origin, independent of flame progress.
  const setDraw = (r, i, before) => {
    const {receipts} = r.summary.foregroundOpportunityReport;
    for (const row of [r.frames[i], receipts[i], r.all[i + 1]]) Object.assign(row.result, {
      sceneFrameCountBefore: before, sceneFrameCountAfter: before + 1, sceneFrameCount: before + 1,
    });
  };
  for (const i of [0, 1, 2]) setDraw(raw, i, 3045 + i);
  assert.equal(replaySf3dSchedule(raw, arm).submissions, 3);
  for (const before of [3045, 3047, 3046.5]) await t.test('middle draw starts at ' + before, () => {
    const bad = structuredClone(raw);
    setDraw(bad, 1, before);
    assert.throws(() => replaySf3dSchedule(bad, arm), error => {
      assert.match(error.message, /scene.*draw.*2/i);
      assert.equal(error.serviceOnly, undefined);
      return true;
    });
  });
});

test('a fence timestamp cannot shorten attributed overlap while the supplied wait remains 2750 ms', async () => {
  const {raw, arm} = await example();
  withBinding(raw);
  const fence = raw.coop.adapterTelemetry.queueFences[1];
  assert.equal(fence.queueWaitMs, 2750);
  const valid = replaySf3dSchedule(raw, arm);
  assert.ok(Math.abs(valid.worstGap.waitOverlap.fenceMs - 3352.3) < 1e-6);
  fence.completedAtMs = fence.startedAtMs;
  const original = structuredClone(raw);
  assert.throws(() => replaySf3dSchedule(raw, arm), error => {
    assert.match(error.message, /queueWaitMs.*1/);
    const service = error.serviceOnly;
    assert.equal(service.backbone.clockBinding, 'rejected');
    assert.equal(service.backbone.waitOverlap, null);
    assert.equal(service.worstGap.waitOverlap, null);
    assert.equal(service.worstGap.requestToStartMs, valid.worstGap.requestToStartMs);
    assert.deepEqual(service.submitGaps, valid.submitGaps);
    return true;
  });
  assert.deepEqual(raw, original);
});

test('reject supplied per-duty timing, clock and completion contradictions before joining', async t => {
  const {raw, arm} = await example();
  withBinding(raw);
  for (const change of [
    (a, b) => { b.ranges[1].timingAuthority = 'host-submit-call-only'; },
    (a, b) => { b.planner.ranges[1].timingAuthority = 'host-submit-call-only'; },
    (a, b, last) => { last.ranges[1].timingAuthority = 'host-submit-call-only'; },
    (a, b, last) => { last.planner = structuredClone(b.planner); last.planner.ranges[1].timeOrigin = 999; },
    (a, b) => { b.ranges[1].observedDurationMs = 2749; },
    (a, b) => { b.planner.ranges[1].observedDurationMs++; },
    (a, b, last) => { last.ranges[1].rangeId = 'unrelated'; },
    (a, b) => { b.ranges[1].timeOrigin = 999; },
    (a, b) => { b.ranges[1].metadata.runId = 'stale'; },
    a => { a.queueFences[1].queueWaitMs = '2750'; },
    a => { a.queueFences[1].queueWaitMs = null; },
    a => { a.queueFences[1].runId = 'stale'; },
    a => { a.stageDuties[1].timeOrigin = 999; },
    a => { a.browserYields[1].clock = 'Date.now'; },
    a => { a.queueFences[1].timingAuthority = 'host-submit-call-only'; },
    a => { a.queueFences[1].queueCompletionAuthority = 'terminal-prefix-fence-pending'; },
    a => { a.stageDuties[1].encodeMs++; },
    a => { a.stageDuties[1].dutyMs--; },
    a => { a.browserYields[1].elapsedMs++; },
    a => { a.stageDuties[1].submitMs = 4; },
  ]) await t.test(String(change), () => {
    const bad = structuredClone(raw), c = bad.coop;
    change(c.adapterTelemetry, c.boundaries[0], c.lastTrustworthyBoundary);
    assert.throws(() => replaySf3dSchedule(bad, arm), assert.AssertionError);
  });
});

test('the range includes submit work and must contain the fence within the encode-to-yield window', async () => {
  const {raw, arm} = await example();
  withBinding(raw);
  const {boundaries: [b], lastTrustworthyBoundary: last, adapterTelemetry: a} = raw.coop;
  Object.assign(a.queueFences[1], {runId, routeId, clock: 'performance.now', timeOrigin: 123,
    queueCompletionAuthority: 'immediate-prefix-fence', extra: true});
  for (const ms of [2750, 2800, 2749, 2801]) {
    for (const copy of [b, b.planner, last]) copy.ranges[1].observedDurationMs = ms;
    if (ms < 2750 || ms > 2800) assert.throws(() => replaySf3dSchedule(raw, arm), /observedDurationMs/);
    else assert.ok(Math.abs(replaySf3dSchedule(raw, arm).worstGap.waitOverlap.fenceMs - 3352.3) < 1e-6);
  }
});

test('unbound duty clocks preserve service measurements without assigning any wait to a fence', async () => {
  for (const setup of [withDutyClocks, withCapture]) {
    const {raw, arm} = await example();
    setup(raw);
    if (!raw.runTiming) raw.summary.identity.timeOrigin = 999;
    const original = structuredClone(raw);
    const result = replaySf3dSchedule(raw, arm);
    assert.ok(Math.abs(result.worstGap.requestToStartMs - 4792.5) < 1e-6);
    assert.equal(result.worstGap.waitOverlap, null);
    assert.equal(result.backbone.waitOverlap, null);
    assert.equal(result.backbone.clockBinding, 'unbound');
    assert.deepEqual(raw, original);
  }
});

test('a standalone legacy excerpt cannot identify a run, even when the windows line up', async () => {
  const {raw, arm} = await example();
  withDutyClocks(raw);
  const {invocationId, startedAtMs, endedAtMs, submittedGpuDutyCount, observedPrefixFenceCount,
    completionPolicy, status, adapterTelemetry} = raw.coop;
  raw.coop = {routeId, invocationId, startedAtMs, endedAtMs, submittedGpuDutyCount,
    observedPrefixFenceCount, completionPolicy, status, adapterTelemetry};
  raw.summary.identity.timeOrigin = 999;
  const result = replaySf3dSchedule(raw, arm);
  assert.equal(result.services, 2);
  assert.equal(result.backbone.waitOverlap, null);
  assert.equal(result.worstGap.waitOverlap, null);
  raw.coop.unfencedSubmittedGpuDutyCount = 1;
  assert.throws(() => replaySf3dSchedule(raw, arm), /completion/);
});

test('replay the driver capture directly, including the earlier recording without a binding', async () => {
  const {raw, arm} = await example();
  withBinding(raw);
  arm.probe = {start: 90, clock: {...raw.clock}};
  arm.warm.end = 200;
  delete raw.stages;
  delete raw.coop;
  const result = replaySf3dSchedule(raw, arm);
  assert.ok(Math.abs(result.worstGap.waitOverlap?.fenceMs - 3352.3) < 1e-6);
  assert.equal(result.backbone.clockBinding, 'producer.run');
  assert.throws(() => replaySf3dSchedule(raw, {...arm, probe: {...arm.probe, clock: {...raw.clock, timeOrigin: 999}}}),
    /foreground clock/);
  assert.throws(() => replaySf3dSchedule(raw, {...arm, warm: {...arm.warm, end: 180000}}), /warm-up/);
  const {clock, ...withoutClock} = raw;
  assert.equal(replaySf3dSchedule(withoutClock, arm).backbone.waitOverlap, null);
  assert.deepEqual(replaySf3dSchedule({...withoutClock, foregroundClock: clock}, arm), result);
  delete raw.runTiming.backboneClock;
  assert.equal(replaySf3dSchedule(raw, arm).backbone.waitOverlap, null);
});

test('a producer interval must fit the observed wall even when all callback counts agree', async () => {
  const {raw, arm} = await example();
  raw.callbacks.pop(); // no post-run callback to move inside the longer interval
  raw.summary.identity.finishedAtMs += 500000;
  raw.summary.identity.durationMs += 500000;
  assert.throws(() => replaySf3dSchedule(raw, arm), /producer clock/);
});

test('reject conflicting clock copies, failed capture and false strict completion', async t => {
  const {raw, arm} = await example();
  withBinding(raw);
  for (const change of [
    r => { r.summary.identity.timeOrigin = 999; },
    r => { r.clock.timeOrigin++; },
    r => { r.foregroundClock = {...r.clock, timeOrigin: 999}; },
    r => { r.clock.connectedAtMs = 180000; },
    r => { r.runTiming.error = 'clock failure'; },
    r => { r.runTiming.runId = 'old'; },
    r => { r.runTiming.identity.finishedAtMs--; },
    r => { r.runTiming.backboneClock.runId = 'old'; },
    r => { r.runTiming.backboneClock.timeOrigin++; },
    r => { r.runTiming.backboneClock.callStartedAtMs++; r.runTiming.backboneClock.callFinishedAtMs++; },
    r => { r.runTiming.backboneClock.endedAtMs++; },
    r => { r.runTiming.cooperativeReports[phase] = {...r.coop, runId: 'other'}; },
    r => { r.coop = {...r.coop, endedAtMs: 180561, durationMs: 6261}; r.stages[0].end++; },
    r => { r.stages = [{...r.stages[0], start: 174299}]; },
    r => { r.stages.push({...r.stages[0]}); },
    r => { r.all.pop(); },
    r => { r.coop.clock = 'wall'; },
    r => { r.coop.unfencedSubmittedGpuDutyCount = 1; },
    r => { r.coop.queueCompletionAuthority = 'one-terminal-prefix-fence'; },
    r => { r.coop.inFlightGpuDutyCount = 1; },
    r => { r.coop.boundaries[0].ranges[0].status = 'pending'; },
    r => { r.coop.durationMs++; },
  ]) await t.test(String(change), () => {
    const bad = structuredClone(raw);
    change(bad);
    assert.throws(() => replaySf3dSchedule(bad, arm), assert.AssertionError);
  });
});

test('clip actual model windows to the pending request, never join by service ordinal', async () => {
  const {raw, arm} = await example();
  withBinding(raw);
  const report = replaySf3dSchedule(raw, arm);
  const overlap = report?.worstGap?.waitOverlap;
  assert.ok(overlap, 'missing overlap with recorded duty windows');
  assert.equal(overlap.encodeMs, 30);
  assert.equal(overlap.yieldMs, 310);
  assert.ok(Math.abs(overlap.fenceMs - 3352.3) < 1e-6);
  assert.ok(Math.abs(overlap.unclassifiedMs - 1100.2) < 1e-6);
  assert.equal(overlap.dutiesCompleted, 2);
  for (const mutate of [
    r => { r.coop.adapterTelemetry.queueFences.pop(); },
    r => { r.coop.adapterTelemetry.browserYields[0].startedAtMs = 175999; },
    r => { r.coop.adapterTelemetry.stageDuties[0].dutyId = 'other'; },
    r => { r.coop.adapterTelemetry.stageDuties[2].encodeStartedAtMs = 180400; },
    r => { r.coop.routeId = 'foreign'; },
    r => { r.stages[0].start = 180000; },
  ]) {
    const bad = structuredClone(raw);
    mutate(bad);
    assert.throws(() => replaySf3dSchedule(bad, arm), assert.AssertionError, String(mutate));
  }
});

test('summary counts alone do not license model attribution, even with a malformed trace present', async () => {
  const {raw, arm} = await example();
  arm.warm.frames = [100];
  assert.equal(replaySf3dSchedule(raw, arm).preClick.maxMs, null);
  for (const change of [
    r => { r.summary.backboneSchedule.fences--; },
    r => { r.summary.foregroundOpportunityReport.receipts[1].submissions[0].commandBufferCount = 0; },
    r => { r.summary.foregroundOpportunityReport.receipts[1].result.sceneFrameCount = 1; },
    r => { r.summary.foregroundOpportunityReport.receipts[1].boundary.invocationId = 'stale'; },
    r => { withDutyClocks(r); r.coop.runId = 'stale'; },
    r => { withDutyClocks(r); r.coop.timeOrigin = 999; },
    r => { withDutyClocks(r); r.coop.adapterTelemetry.linearRowsPerDuty = 128; },
  ]) {
    const bad = structuredClone(raw);
    change(bad);
    assert.throws(() => replaySf3dSchedule(bad, arm), assert.AssertionError, String(change));
  }
});

test('command preserves the failed source and reports failure before producing any measurements', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'sf3d-replay-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const bytes = Buffer.from('test');
  const {raw, arm} = await example();
  arm.glb = raw.summary.presentation.sha256 = raw.summary.glbSha256 = createHash('sha256').update(bytes).digest('hex');
  arm.served = 'test-bundle';
  const meta = {ok: false, phase: 'verification', arm, preset: 'test-preset', bundle: arm.served};
  const file = name => join(dir, name);
  const run = (name, status) => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/sf3d-schedule-replay.mjs', import.meta.url)),
      file('registry.json'), file(name)], {encoding: 'utf8'});
    assert.equal(result.status, status, result.stderr);
    return JSON.parse(readFileSync(file(name)));
  };
  writeFileSync(file('report.json'), JSON.stringify(meta));
  writeFileSync(file('registry.json'), JSON.stringify(raw));
  const missing = run('missing.json', 1);
  assert.equal(missing.phase, 'output-bytes');
  assert.ok(missing.error && missing.traceSha256 && !missing.schedule);
  writeFileSync(file('registry.glb'), Buffer.from('fake'));
  assert.equal(run('wrong.json', 1).phase, 'output-bytes');
  writeFileSync(file('registry.glb'), bytes);
  const replay = run('analysis.json', 0);
  assert.equal(replay.source.ok, false);
  assert.equal(replay.source.phase, 'verification');
  assert.equal(replay.source.fire.raySteps, 8);
  assert.equal(replay.source.model.revision, 'test');
  assert.equal(replay.schedule.requests, 2);
  withCapture(raw);
  delete raw.stages;
  delete raw.coop;
  writeFileSync(file('registry.json'), JSON.stringify(raw));
  const legacy = run('legacy.json', 0);
  assert.equal(legacy.source.ok, false);
  assert.equal(legacy.schedule.backbone.clockBinding, 'unbound');
  raw.runTiming.error = 'clock failure';
  writeFileSync(file('registry.json'), JSON.stringify(raw));
  const invalid = run('invalid.json', 1);
  assert.equal(invalid.phase, 'schedule');
  assert.equal(invalid.source.ok, false);
  assert.equal(invalid.source.phase, 'verification');
  assert.match(invalid.error, /clock failure/);
  assert.equal(invalid.schedule, undefined);
  assert.equal(invalid.serviceOnly, undefined);
  assert.deepEqual(JSON.parse(readFileSync(file('registry.json'))), raw);
  withBinding(raw);
  delete raw.stages;
  delete raw.coop;
  raw.runTiming.cooperativeReports[phase].adapterTelemetry.queueFences[1].queueWaitMs = 0;
  writeFileSync(file('registry.json'), JSON.stringify(raw));
  const rejected = run('bad-duty.json', 1);
  assert.equal(rejected.phase, 'schedule');
  assert.equal(rejected.source.ok, false);
  assert.match(rejected.error, /queueWaitMs/);
  assert.equal(rejected.schedule, undefined);
  assert.equal(rejected.serviceOnly.requests, 2);
  assert.equal(rejected.serviceOnly.backbone.waitOverlap, null);
  assert.equal(rejected.serviceOnly.worstGap.waitOverlap, null);
  meta.bundle = 'different';
  writeFileSync(file('report.json'), JSON.stringify(meta));
  const stale = run('stale.json', 1);
  assert.equal(stale.phase, 'observer');
  assert.equal(stale.source?.ok, false);
  assert.equal(stale.source?.phase, 'verification');
  assert.equal(stale.schedule, undefined);
});
