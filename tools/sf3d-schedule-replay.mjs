// Offline analysis of a shared-device SF3D trace and its matching observer arm.
// Clock intervals describe host observations. Neither a fence's elapsed time
// nor a returned queue.submit measures GPU execution or display latency.
// node tools/sf3d-schedule-replay.mjs <capture.json> <new-analysis.json>
// The capture's siblings are report.json (warm-up and route) and <capture>.glb.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {join, parse, resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {judgeSf3dSmoke} from '../src/sf3d-host-device.mjs';
import {sf3dBackboneTimingError} from '../src/sf3d-live-flame-inject.mjs';
import {validateWebGpuCooperativeExecutionReport} from '../webgpu-inference-kit/src/cooperative-report-validation.js';

const backbone = 'two-stream-backbone';
const ordered = times => times.every((t, i) => Number.isFinite(t) && (!i || times[i - 1] <= t));

function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = q => sorted[Math.floor(sorted.length * q)] ?? null;
  return {count: sorted.length, p50Ms: at(.5), p95Ms: at(.95), p99Ms: at(.99),
    maxMs: sorted.at(-1) ?? null, over100: sorted.filter(t => t > 100).length};
}

function cadence(times) {
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  return {...distribution(gaps), count: times.length, intervals: gaps.length, spanMs: times.at(-1) - times[0]};
}

function checkCapture({summary: s, frames, hidden, error, callbacks}, arm) {
  const {identity: id, routeReceipt: route, foregroundOpportunityReport: log} = s;
  const {route: observed, warm, fire} = arm;
  assert.equal(error, null);
  assert.deepEqual(hidden, []);
  assert.deepEqual(judgeSf3dSmoke({...s, foregroundFrames: frames}), []);
  assert.ok(observed.device === true && observed.fallback === false && observed.setup === 'mounted' &&
    observed.visibility === 'visible' && observed.route.renderer === 'ordinary-volume' &&
    observed.route.deviceTopology === 'same-device' && observed.route.producer === id.routeId &&
    id.deviceTopology === 'host-injected-device' && s.deviceReceipt.producerCommit === id.producerCommit &&
    s.deviceReceipt.hostIdentity && s.deviceReceipt.hostIdentity === observed.route.deviceReceipt.hostIdentity &&
    observed.route.foregroundScheduling === s.foregroundScheduling && route.model.id === 'stabilityai/stable-fast-3d' &&
    route.status === 'real' && route.backend.kind === 'webgpu-local' && !route.fallbackReason &&
    route.requestedRouteId === id.routeId && route.effectiveRouteId === id.routeId &&
    id.routeId === 'sf3d.image-to-mesh.webgpu-local.v0', 'wrong foreground or producer route');
  assert.ok(id.kitVersion && observed.version === id.kitVersion && route.kernel.kitVersion === id.kitVersion &&
    id.producerCommit && observed.route.deviceReceipt.producerCommit === id.producerCommit &&
    route.kernel.commit === id.producerCommit && arm.glb === s.glbSha256 && arm.bytes === s.glbBytes &&
    arm.total === s.wallMs, 'mismatched observer arm');
  assert.ok(id.runId && id.runId === s.runId && id.clock === 'performance.now' && Number.isFinite(id.timeOrigin) &&
    ordered([0, id.startedAtMs, id.finishedAtMs]) && id.finishedAtMs - id.startedAtMs === id.durationMs &&
    id.durationMs > 0 && Number.isFinite(s.wallMs) && id.durationMs <= s.wallMs,
    'invalid producer clock');
  assert.ok(observed.preset && observed.preview.effectivePresetId === observed.preset &&
    observed.preview.requestedPresetRef === observed.route.settingsPreset && fire.active && !fire.error &&
    fire.ordinary.mode === s.foregroundScheduling && Number.isSafeInteger(fire.ordinary.completedFrames) &&
    Number.isSafeInteger(warm.counter) && warm.counter > fire.ordinary.completedFrames, 'invalid warm-up route or progress');
  assert.ok(warm.active && warm.frames.length && warm.frames.at(-1) <= id.startedAtMs &&
    ordered(callbacks) && warm.frames.every((t, i) => t === callbacks[i]), 'invalid pre-click callback prefix');
  const arrivals = callbacks.filter(t => t >= id.startedAtMs && t <= id.finishedAtMs);
  assert.ok(arrivals.length && arrivals.length === s.framesDuringInference && s.inferenceGaps.count === s.framesDuringInference,
    'callback count differs across monitors');

  // This volume requests the next frame only after the previous one settles.
  // Check that invariant before adding intervals or matching one receipt per service.
  assert.ok(log.status === 'succeeded' && log.retention === 'uncapped' && log.runId === id.runId &&
    log.routeId === id.routeId && [log.pendingRequestCount, log.activeRequestCount, log.activeServiceCount,
      log.queuedServiceCount].every(n => n === 0) && [log.requestCount, log.receiptCount, log.serviceCount,
      log.services.length, log.receipts.length, new Set(frames.map(f => f.requestId)).size].every(n => n === frames.length),
    'incomplete foreground records');
  const {before, after} = s.flameProgress;
  const counters = ['frameCount', 'simStepCount'];
  assert.ok(counters.every(k => after[k] === before[k] + frames.length), 'incorrect final counters');
  const serviceDuties = new Map();
  for (const [i, f] of frames.entries()) {
    const a = log.services[i], b = log.receipts[i], submit = f.submissions[0];
    const keys = ['requestId', 'requestSequence', 'requestedAtMs', 'startedAtMs', 'settledAtMs', 'status'];
    const {invocationId, dutyId} = f.boundary;
    const seen = serviceDuties.get(invocationId) ?? new Set();
    assert.ok(f.requestId && f.requestSequence === i + 1 && keys.every(k => b[k] === f[k]) &&
      typeof dutyId === 'string' && dutyId.trim() && !seen.has(dutyId) &&
      [a, b, f].every(x => x.runId === id.runId && x.routeId === id.routeId &&
        x.boundary.boundaryId === f.boundary.boundaryId && x.boundary.phase === f.boundary.phase &&
        x.boundary.invocationId === invocationId && x.boundary.dutyId === dutyId && x.boundary.position === 'before-encode') &&
      a.serviceSequence === i + 1 && a.status === 'serviced' && !a.failures.length &&
      a.servicedRequestCount === 1 && a.capturedRequestCount === 1 && a.receiptIds.length === 1 &&
      a.receiptIds[0] === f.requestId, 'mismatched foreground service ' + (i + 1));
    seen.add(dutyId);
    serviceDuties.set(invocationId, seen);
    assert.ok([b, f].every(x => x.result.sceneDrawn === true && x.result.renderer === 'ordinary-volume' &&
      x.result.status === 'submitted' && x.result.sceneFrameCount === x.result.sceneFrameCountAfter &&
      x.result.sceneFrameCount === f.result.sceneFrameCount &&
      x.result.sceneFrameCountAfter === x.result.sceneFrameCountBefore + 1 &&
      counters.every(k => x.result[k] === before[k] + i + 1) && x.submissions.length === 1 &&
      x.submissions[0].metadata.renderer === 'ordinary-volume' &&
      x.submissions[0].submissionStatus === 'queue-submit-returned' && x.submissions[0].commandBufferCount > 0 &&
      x.submissions[0].submittedAtMs === submit.submittedAtMs &&
      x.submissions[0].returnedAtMs === submit.returnedAtMs), 'missing ordinary submission or draw ' + (i + 1));
    // The scene has its own counter origin. A locally valid +1 can still
    // repeat the previous draw or skip an intervening one in every copy.
    const {sceneFrameCountBefore: start, sceneFrameCountAfter: end} = f.result;
    assert.ok(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) &&
      (i === 0 || start === frames[i - 1].result.sceneFrameCountAfter), 'discontinuous scene draw ' + (i + 1));
    assert.ok(ordered([frames[i - 1]?.settledAtMs ?? id.startedAtMs, f.requestedAtMs, a.startedAtMs,
      f.startedAtMs, submit.submittedAtMs, submit.returnedAtMs, f.settledAtMs, a.settledAtMs, id.finishedAtMs]),
      'invalid foreground clock ' + (i + 1));
  }
  return arrivals;
}

// Only callbacks strictly inside the wait are evidence of a browser tick
// while demand was pending. A timestamp tied with the request can be its cause.
function countPendingCallbacks(frames, arrivals) {
  const counts = {callbackArrivals: 0, requestsWithCallbacks: 0, overOneSecond: 0, overOneSecondWithCallbacks: 0};
  let i = 0;
  for (const {requestedAtMs, startedAtMs} of frames) {
    while (arrivals[i] <= requestedAtMs) i++;
    const first = i;
    while (arrivals[i] < startedAtMs) i++;
    counts.callbackArrivals += i - first;
    if (i > first) counts.requestsWithCallbacks++;
    if (startedAtMs - requestedAtMs > 1000) {
      counts.overOneSecond++;
      if (i > first) counts.overOneSecondWithCallbacks++;
    }
  }
  return counts;
}

// The driver writes runTiming directly. Older callers also unpacked two of
// its fields. Never let those copies override a conflicting captured record.
function backboneTiming(raw, {probe, warm}) {
  const {summary, frames, runTiming: timing} = raw;
  const id = summary.identity;
  const clock = raw.clock ?? raw.foregroundClock;
  for (const c of [raw.clock, raw.foregroundClock, probe?.clock]) {
    if (c !== undefined) assert.ok(c?.clock === id.clock && c.timeOrigin === id.timeOrigin &&
      (!clock || c.connectedAtMs === clock.connectedAtMs) && ordered([0, c.connectedAtMs, warm.frames[0]]),
      'conflicting foreground clock');
  }
  if (probe?.clock !== undefined) assert.ok(ordered([probe.clock.connectedAtMs, probe.start, warm.frames[0],
    warm.frames.at(-1), warm.end, id.startedAtMs]), 'invalid probe or warm-up interval');
  if (raw.all !== undefined) assert.ok(Array.isArray(raw.all) &&
    isDeepStrictEqual(raw.all.filter(f => f?.runId === id.runId), frames), 'inconsistent connection history');
  let {stages, coop} = raw;
  if (timing != null) {
    assert.equal(timing.error, null, 'capture timing error: ' + timing.error);
    assert.ok(timing.runId === id.runId && ['runId', 'routeId', 'clock', 'timeOrigin', 'startedAtMs',
      'finishedAtMs', 'durationMs', 'producerCommit', 'kitVersion', 'deviceTopology'].every(k =>
      timing.identity?.[k] === id[k]), 'conflicting capture identity');
    const report = timing.cooperativeReports?.[backbone];
    assert.ok((stages === undefined || isDeepStrictEqual(stages, timing.stageSpans)) &&
      (coop === undefined || isDeepStrictEqual(coop, report)), 'conflicting copies of producer timing');
    stages = timing.stageSpans;
    coop = report;
  }
  if (!timing && coop === undefined && stages === undefined) return {clockBinding: 'unavailable'};
  const excerpt = !timing && coop?.schema === undefined;
  const error = sf3dBackboneTimingError(id, stages, coop, {excerpt});
  assert.equal(error, null, error);
  const n = summary.duties[backbone];
  if (!excerpt) {
    const check = validateWebGpuCooperativeExecutionReport(coop, {expectedRouteId: id.routeId,
      expectedSchedulingMode: 'cooperative', expectedCompletionPolicy: 'strict-prefix', expectedGpuDutyCount: n});
    assert.ok(check.ok, check.errors.join(', '));
  }
  const {stageDuties, linearRowsPerDuty} = coop.adapterTelemetry;
  assert.ok(stageDuties.length === n && (!summary.backboneSchedule || linearRowsPerDuty === summary.backboneSchedule.linearRowsPerDuty),
    'incomplete or incompatible backbone clocks');
  // Earlier captures can still establish service waits. Invocation names,
  // similar intervals and a shared outer identity cannot bind a duty to a run.
  const binding = timing?.backboneClock;
  if (binding == null) return {clockBinding: 'unbound', coop};
  assert.ok(binding.source === 'producer.run' && binding.runId === id.runId && binding.clock === id.clock &&
    binding.timeOrigin === id.timeOrigin && ['routeId', 'invocationId', 'startedAtMs', 'endedAtMs'].every(k =>
      binding[k] === coop[k]) && ordered([0, binding.connectedAtMs, warm.end ?? warm.frames.at(-1),
      binding.callStartedAtMs, id.startedAtMs, id.finishedAtMs, binding.callFinishedAtMs]) &&
    binding.callFinishedAtMs - binding.callStartedAtMs === summary.wallMs &&
    (!clock || clock.connectedAtMs === binding.connectedAtMs), 'conflicting backbone capture clock');
  return {clockBinding: clock ? binding.source : 'unbound', coop};
}

// The producer appends one complete, zero-based tile or linear range sequence
// per owner. All three copies of a duty can agree on the same repeated tile.
function checkDutySequence(duties) {
  const seen = new Set();
  for (const [i, d] of duties.entries()) {
    const error = 'inconsistent duty sequence at duty ' + i;
    assert.ok(typeof d.dutyId === 'string' && d.dutyId.trim() && !seen.has(d.dutyId), error);
    seen.add(d.dutyId);
    if (d.ownerId == null) continue;
    const previous = duties[i - 1];
    const first = previous?.ownerId !== d.ownerId, last = duties[i + 1]?.ownerId !== d.ownerId;
    const tile = d.kind === 'attention-tile';
    const index = tile ? 'tileIndex' : 'rangeIndex', count = tile ? 'tileCount' : 'rangeCount';
    assert.ok(first ? d[index] === 0 : d.kind === previous.kind && d[count] === previous[count] &&
      d[index] === previous[index] + 1, error);
    if (last) assert.equal(d[index] + 1, d[count], error);
    if (!tile) assert.ok(d.rowStart === (first ? 0 : previous.rowEnd) && Number.isSafeInteger(d.rowCount) &&
      d.rowCount > 0 && d.rowEnd === d.rowStart + d.rowCount, error);
  }
}

function checkDutyTimings(coop, identity, full) {
  const {stageDuties: duties, queueFences, browserYields} = coop.adapterTelemetry;
  const boundary = coop.boundaries?.[0], last = coop.lastTrustworthyBoundary;
  const histories = [boundary, boundary?.planner, last, last?.planner]
    .map(source => source?.ranges).filter(rows => rows !== undefined);
  if (boundary || last) assert.ok(coop.boundaries?.length === 1 && boundary?.phaseId === backbone &&
    boundary.kind === 'gpu-command' && (!last || last.boundaryId === boundary.boundaryId) &&
    histories.every(rows => Array.isArray(rows) && rows.length === duties.length), 'incompatible backbone range history');
  const {runId, routeId, clock, timeOrigin} = identity;
  const rangeSource = Object.entries({routeId, manifestId: coop.manifestId,
    phaseId: backbone, boundaryId: boundary?.boundaryId});
  const expected = [...rangeSource, ...Object.entries({runId, clock, timeOrigin, invocationId: coop.invocationId,
    timingAuthority: 'queue-work-done'})];
  for (const snapshot of [last, last?.boundary]) {
    for (const [key, value] of rangeSource) {
      if (snapshot?.[key] !== undefined) assert.equal(snapshot[key], value, 'inconsistent boundary ' + key);
    }
  }
  // SF3D copies the active stage into both callbacks. Its local rangeIndex
  // is distinct from the Kit range index, which counts every duty.
  const stageKeys = ['kind', 'ownerId', 'tileIndex', 'tileCount', 'rangeIndex', 'rangeCount',
    'rowStart', 'rowCount', 'rowEnd'];
  for (const [i, d] of duties.entries()) {
    const f = queueFences[i], y = browserYields[i];
    assert.ok(d?.dutyId && [d, f, y].every(e => e?.dutyIndex === i && e.dutyId === d.dutyId) &&
      ordered([duties[i - 1]?.dutyCompletedAtMs ?? coop.startedAtMs, d.dutyStartedAtMs, d.encodeStartedAtMs,
        d.encodeCompletedAtMs, f.startedAtMs, f.completedAtMs, y.startedAtMs, y.completedAtMs,
        d.dutyCompletedAtMs, coop.endedAtMs]), 'invalid duty timeline ' + i);
    const check = (row, key, value, required = false) => {
      assert.ok(Object.hasOwn(row, key) ? row[key] === value : !required,
        'missing or inconsistent ' + key + ' at duty ' + i);
    };
    for (const key of stageKeys) {
      if (full) assert.ok(d[key] !== undefined, 'missing ' + key + ' at duty ' + i);
      check(f, key, d[key], full);
      check(y, key, d[key], full);
    }
    // createTwoStreamAttentionDutyPlan also identifies each tile or linear
    // range in the duty ID, independently of the three copied stage records.
    if (full && (d.kind === 'attention-tile' || d.ownerId != null || d.tileIndex != null || d.rangeIndex != null)) {
      const tile = d.kind === 'attention-tile';
      const index = tile ? d.tileIndex : d.rangeIndex, count = tile ? d.tileCount : d.rangeCount;
      assert.ok(typeof d.ownerId === 'string' && d.ownerId && Number.isSafeInteger(index) &&
        Number.isSafeInteger(count) && index >= 0 && index < count &&
        d.dutyId === d.ownerId + (tile ? '-tile-' : '-range-') + index, 'inconsistent dutyId at duty ' + i);
    }
    const wait = f.completedAtMs - f.startedAtMs;
    check(f, 'queueWaitMs', wait, full);
    check(y, 'elapsedMs', y.completedAtMs - y.startedAtMs, full);
    check(d, 'encodeMs', d.encodeCompletedAtMs - d.encodeStartedAtMs, full);
    check(d, 'dutyMs', d.dutyCompletedAtMs - d.dutyStartedAtMs, full);
    // The current producer leaves all three submit fields null.
    if (d.submitStartedAtMs != null || d.submitCompletedAtMs != null || d.submitMs != null) {
      assert.ok(ordered([d.encodeCompletedAtMs, d.submitStartedAtMs, d.submitCompletedAtMs, f.startedAtMs]),
        'invalid submit interval at duty ' + i);
      check(d, 'submitMs', d.submitCompletedAtMs - d.submitStartedAtMs);
    }
    const ranges = histories.map(rows => rows[i]);
    let duration;
    for (const r of ranges) {
      assert.ok(r?.rangeIndex === i && r.rangeId === ranges[0].rangeId &&
        r.itemStart === i && r.itemEnd === i + 1 && r.itemCount === 1, 'inconsistent range at duty ' + i);
      if (full) {
        assert.ok(r.metadata, 'missing range metadata at duty ' + i);
        for (const [key, value] of rangeSource) check(r.metadata, key, value, true);
        check(r, 'timingAuthority', 'queue-work-done', true);
      } else if (!Object.hasOwn(r, 'observedDurationMs')) continue;
      // The Kit starts before submit and finishes after the fence, before
      // yielding. Its range duration may legitimately exceed queueWaitMs.
      const ms = r.observedDurationMs;
      assert.ok(ordered([wait, ms, y.startedAtMs - d.encodeCompletedAtMs]) &&
        (duration === undefined || ms === duration), 'inconsistent observedDurationMs at duty ' + i);
      duration = ms;
    }
    const checkSource = row => {
      for (const [key, value] of expected) check(row, key, value);
      if (Object.hasOwn(row, 'queueCompletionAuthority')) {
        assert.ok(['immediate-prefix-fence', 'per-gpu-duty-prefix-fence'].includes(row.queueCompletionAuthority),
          'inconsistent queueCompletionAuthority at duty ' + i);
      }
    };
    for (const row of [d, f, y, ...ranges]) {
      checkSource(row);
      if (row.metadata) checkSource(row.metadata);
    }
  }
  if (full) checkDutySequence(duties);
}

// Sweep the two ordered streams. Service IDs advance on demand only, so their
// numeric suffixes cannot identify the model duty active during a wait.
function joinBackbone(coop, rows) {
  const {stageDuties: duties, queueFences, browserYields} = coop.adapterTelemetry;
  const n = duties.length;
  const totals = {encodeMs: 0, fenceMs: 0, yieldMs: 0, unclassifiedMs: 0, dutiesCompleted: 0};
  let i = 0;
  for (const row of rows) {
    const {requestedAtMs: start, startedAtMs: end, settledAtMs} = row.frame;
    const clip = (a, b) => Math.max(0, Math.min(end, b) - Math.max(start, a));
    const parts = {encodeMs: 0, fenceMs: 0, yieldMs: 0, dutiesCompleted: 0};
    while (i < n && duties[i].dutyCompletedAtMs <= start) i++;
    while (i < n && duties[i].encodeStartedAtMs < end) {
      const d = duties[i], f = queueFences[i], y = browserYields[i];
      assert.ok(d.dutyCompletedAtMs <= end, 'foreground service overlaps model work');
      parts.encodeMs += clip(d.encodeStartedAtMs, d.encodeCompletedAtMs);
      parts.fenceMs += clip(f.startedAtMs, f.completedAtMs);
      parts.yieldMs += clip(y.startedAtMs, y.completedAtMs);
      parts.dutiesCompleted++;
      i++;
    }
    assert.ok(i < n && ordered([duties[i].dutyStartedAtMs, end, settledAtMs, duties[i].encodeStartedAtMs]),
      'service outside the recorded pre-encode window');
    parts.unclassifiedMs = end - start - parts.encodeMs - parts.fenceMs - parts.yieldMs;
    row.waitOverlap = parts;
    for (const key of Object.keys(totals)) totals[key] += parts[key];
  }
  return totals;
}

export function replaySf3dSchedule(raw, arm) {
  const arrivals = checkCapture(raw, arm);
  const {summary: s, frames} = raw;
  const {clockBinding, coop} = backboneTiming(raw, arm);
  // Verify both sides of the phase filter. Demand can predate the backbone,
  // but its service must agree with the invocation and any bound clock.
  if (coop) for (const [i, service] of s.foregroundOpportunityReport.services.entries()) {
    const {boundary, startedAtMs, settledAtMs} = service;
    const inside = boundary.phase === backbone;
    assert.equal(inside, boundary.invocationId === coop.invocationId, 'conflicting backbone service ' + (i + 1));
    if (clockBinding === 'producer.run') {
      assert.ok(inside ? startedAtMs >= coop.startedAtMs && settledAtMs <= coop.endedAtMs
        : settledAtMs <= coop.startedAtMs || startedAtMs >= coop.endedAtMs, 'invalid backbone service interval ' + (i + 1));
    }
  }
  const rows = frames.map(frame => ({frame, returned: frame.submissions[0].returnedAtMs, waitOverlap: null}));
  const model = rows.filter(r => r.frame.boundary.phase === backbone);
  const duties = s.duties[backbone];
  assert.ok(model.length && Number.isSafeInteger(duties) && duties > 0 &&
    s.cooperativeStatuses[backbone] === 'succeeded', 'missing successful backbone');
  // Earlier instrumented captures supplied only the underlying duty records.
  const schedule = s.backboneSchedule;
  if (schedule) assert.ok(schedule.queueCompletionAuthority === 'per-gpu-duty-prefix-fence' &&
    schedule.fences === duties && schedule.yields === duties &&
    Number.isSafeInteger(schedule.linearRowsPerDuty) && schedule.linearRowsPerDuty > 0, 'inconsistent strict-prefix schedule');
  const waits = frames.map(f => f.startedAtMs - f.requestedAtMs);
  const services = frames.map(f => f.settledAtMs - f.startedAtMs);
  const between = frames.slice(1).map((f, i) => f.requestedAtMs - frames[i].settledAtMs);
  const sum = a => a.reduce((total, t) => total + t, 0);
  const gaps = rows.slice(1).map((r, i) => r.returned - rows[i].returned);
  const index = gaps.reduce((best, gap, i) => gap > gaps[best] ? i : best, 0);
  const previous = rows[index], next = rows[index + 1], f = next.frame;
  const inside = arrivals.filter(t => t > previous.returned && t < next.returned);
  const result = {
    identity: s.identity, wallMs: s.wallMs,
    preClick: {...cadence(arm.warm.frames), ordinaryCompletedBefore: arm.fire.ordinary.completedFrames,
      ordinaryCompletedAfter: arm.warm.counter},
    arrivals: cadence(arrivals), hudRafGaps: s.inferenceGaps, pending: countPendingCallbacks(frames, arrivals),
    requests: frames.length, services: s.foregroundOpportunityReport.serviceCount, submissions: rows.length,
    requestToStart: distribution(waits),
    requestToSettlement: distribution(frames.map(f => f.settledAtMs - f.requestedAtMs)),
    producerPartitionMs: {beforeFirst: frames[0].requestedAtMs - s.identity.startedAtMs,
      betweenRequests: sum(between), requestToStart: sum(waits), service: sum(services),
      afterLast: s.identity.finishedAtMs - frames.at(-1).settledAtMs},
    submitGaps: distribution(gaps),
    backbone: {duties, schedule: schedule ?? null, submissions: model.length, clockBinding, waitOverlap: null,
      requestToStartMs: sum(model.map(({frame}) => frame.startedAtMs - frame.requestedAtMs)),
      submitGaps: distribution(model.slice(1).map((r, i) => r.returned - model[i].returned))},
    worstGap: {from: previous.frame.requestId, to: f.requestId, phase: f.boundary.phase,
      fromMs: previous.returned, toMs: next.returned, gapMs: gaps[index],
      priorTailMs: previous.frame.settledAtMs - previous.returned, untilRequestMs: between[index],
      requestToStartMs: waits[index + 1], startToReturnMs: next.returned - f.startedAtMs,
      requestToSettlementMs: f.settledAtMs - f.requestedAtMs, callbacksInside: inside.length,
      callbacksStrictlyWaiting: inside.filter(t => t > f.requestedAtMs && t < f.startedAtMs).length,
      waitOverlap: null},
  };
  // A rejected producer timeline cannot erase independent service evidence
  // or expose a partially accumulated join as a successful schedule.
  try {
    // A runTiming capture contains the producer's full records, including
    // those from before the page recorded a call binding. Standalone older
    // excerpts may omit fields and can never authorize the join.
    if (coop) checkDutyTimings(coop, s.identity, raw.runTiming != null);
    if (clockBinding === 'producer.run') {
      result.backbone.waitOverlap = joinBackbone(coop, model);
      result.worstGap.waitOverlap = next.waitOverlap;
    }
  } catch (error) {
    if (error instanceof assert.AssertionError) {
      result.backbone.clockBinding = 'rejected';
      error.serviceOnly = result;
    }
    throw error;
  }
  return result;
}

// Keep the source verdict intact. Even a failed comparison may have usable
// raw timings. An offline replay cannot grant the original run a pass.
if (import.meta.main) {
  const [trace, output] = process.argv.slice(2);
  if (!trace || !output) throw Error('expected <capture.json> <new-analysis.json>');
  const {dir, name} = parse(resolve(trace));
  const sha = data => createHash('sha256').update(data).digest('hex');
  const report = {trace: resolve(trace), phase: 'trace'};
  try {
    const data = readFileSync(trace);
    report.traceSha256 = sha(data);
    const raw = JSON.parse(data);
    report.phase = 'observer';
    const metadata = readFileSync(join(dir, 'report.json'));
    report.observerSha256 = sha(metadata);
    const source = JSON.parse(metadata);
    report.source = {ok: source.ok, phase: source.phase, kaminos: source.kaminos, browser: source.browser,
      archive: source.archive, manifest: source.manifest, sourceKind: source.sourceKind};
    const arm = source.arm ?? source.arms?.find(a => a.name === name);
    assert.ok(arm && typeof source.ok === 'boolean' && source.preset && source.preset === arm.route.preset &&
      arm.served && (source.arm ? source.bundle === arm.served : arm.route.tag?.name === name &&
        arm.route.tag.source === arm.source), 'mismatched observer configuration');
    const {resolution, raySteps, renderScale} = arm.fire.controls;
    report.source = {...report.source, model: raw.summary.routeReceipt.model, preview: arm.route.preview,
      fire: {route: arm.fire.route, backend: arm.fire.backend, resolution, raySteps, renderScale},
      image: source.image, weights: source.weights, served: arm.served, preset: arm.route.preset,
      requestedPreset: arm.route.route.settingsPreset, vendor: arm.route.vendor, architecture: arm.route.architecture,
      backend: raw.summary.routeReceipt.backend.kind, kernel: raw.summary.routeReceipt.kernel,
      requestedRoute: raw.summary.routeReceipt.requestedRouteId, effectiveRoute: raw.summary.routeReceipt.effectiveRouteId};
    report.phase = 'output-bytes';
    const glb = readFileSync(join(dir, name + '.glb'));
    report.glbSha256 = sha(glb);
    assert.ok(glb.length > 0 && glb.length === arm.bytes && report.glbSha256 === arm.glb, 'unverified GLB');
    report.phase = 'schedule';
    report.schedule = replaySf3dSchedule(raw, arm);
    report.phase = 'replayed';
  } catch (error) {
    report.error = error.message;
    if (error.serviceOnly) report.serviceOnly = error.serviceOnly;
    process.exitCode = 1;
  }
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
}
