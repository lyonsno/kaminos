// kaminos-test: node
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {createWebGpuForegroundService} from '../webgpu-inference-kit/src/foreground-opportunity.js';

// Mount the actual page module and use the Kit's idle/run handoff, with a
// deterministic image producer and a fake DOM. No real device or weights.
const phase = 'two-stream-backbone';
const routeId = 'sf3d.image-to-mesh.webgpu-local.v0';
const nodes = new Map();
const node = id => {
  if (!nodes.has(id)) nodes.set(id, {style: {}});
  return nodes.get(id);
};
const window = {location: new URL('http://localhost/index.html')};
const device = {
  limits: {maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30}, features: new Set(),
  queue: {submit() {}}, createBuffer() { throw Error('unexpected GPU allocation'); }, destroy() {},
};
const adapter = {requestDevice: async () => device};
const host = {device, runForegroundFrame: run => run(), setForegroundServiceActive() {},
  presentGlb: async () => ({status: 'registered'})};
let request, frameCount = 0, produced, changeResult;
const prototype = {
  foregroundGpuContext: () => ({device, queue: device.queue, productFrameOwner: 'prototype'}),
  setForegroundOpportunityRequester: fn => { request = fn; },
  debugState: () => ({frameCount, simStepCount: frameCount}),
};
function frame(id) {
  return request({requestId: id, run(service) {
    service.submit([{}], {metadata: {renderer: 'ordinary-volume'}});
    return {renderer: 'ordinary-volume', status: 'submitted', frameCount: ++frameCount, sceneDrawn: true};
  }}).completion;
}
function createProducer(options) {
  assert.equal(options.device, device);
  const service = createWebGpuForegroundService({device, routeId});
  return {device, deviceInjected: true, kitVersion: 'fixture', resources: {weightsSource: 'fixture'},
    requestForegroundOpportunity: service.request,
    async run(image, {runId}) {
      const run = await service.beginRun(runId);
      const start = performance.now();
      const completion = frame('during-' + runId);
      await run.foregroundOpportunities.serviceAtBoundary({
        phase, position: 'before-encode', invocationId: 'model', boundaryId: 'service', dutyId: 'one',
      });
      await completion;
      const foregroundOpportunityReport = await run.finish();
      const end = performance.now();
      produced = {
        runId, identity: {runId, routeId, clock: 'performance.now', timeOrigin: performance.timeOrigin,
          deviceTopology: 'host-injected-device', startedAtMs: start, finishedAtMs: end},
        stageSpans: [{name: phase, start, end}],
        cooperativeReports: {[phase]: {status: 'succeeded', submittedGpuDutyCount: 1,
          adapterTelemetry: {stageDuties: [{dutyId: 'one'}], queueFences: [{completedAtMs: end}], browserYields: [{}]}},
          'texture-bake': {status: 'succeeded', submittedGpuDutyCount: 2}},
        glb: new Uint8Array([1, 2]), foregroundOpportunityReport,
      };
      changeResult?.(produced);
      return produced;
    }};
}

test('SF3D ordinary frame and producer clocks on the mounted host', async t => {
  const globals = {
    window, document: {head: {appendChild() {}}, body: {appendChild() {}}, createElement: () => ({}),
      getElementById: id => id === 'volume-backend' ? null : node(id)},
    requestAnimationFrame: () => 1, Image: class { async decode() {} }, __sf3dFixture: createProducer,
  };
  const prior = Object.getOwnPropertyDescriptors(globalThis);
  t.after(() => {
    for (const key of Object.keys(globals)) {
      if (prior[key]) Object.defineProperty(globalThis, key, prior[key]);
      else delete globalThis[key];
    }
  });
  Object.assign(globalThis, globals);
  t.mock.method(globalThis, 'setInterval', () => 1);
  t.mock.method(globalThis, 'fetch', async url => ({ok: true, json: async () => ({
    schema: 'kaminos.sf3d-source-admission.v0', authority: 'circuit-breaker-only', verdict: 'not-applicable',
    requestId: new URL(url, window.location).searchParams.get('requestId'),
    observation: {source: 'live-source-host', platform: 'linux', atUnixMs: 1}, sourcePath: '/fixture/weights.bin',
    weightSource: {source: 'live-source-file-stat', requestedPath: '/lib/sf3d/weights.bin',
      sourcePath: '/fixture/weights.bin', bytes: 32},
  })}));
  let epoch = 10000;
  t.mock.method(Date, 'now', () => ++epoch);
  const composition = new URL('../src/sf3d-live-flame-inject.mjs', import.meta.url);
  const hooks = registerHooks({resolve(specifier, context, next) {
    if (context.parentURL !== composition.href || !specifier.endsWith('/sf3d-producer.js')) return next(specifier, context);
    const source = 'export {createLoaderMemoryBudget} from "' + new URL(specifier, composition).href + '";' +
      'export const createSf3dProducer = globalThis.__sf3dFixture;';
    return {url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true};
  }});
  const page = await import(composition.href).finally(() => hooks.deregister());
  await page.acquireSharedGpuDevice(adapter, {});
  const mount = () => page.mountComposition({prototype, host, sharedGpu: {device, queue: device.queue, adapter}});
  await mount();
  const s = window.__sf3dLiveFlame;
  const generate = () => node('sf3d-run').onclick();
  const before = await frame('warm');
  await t.test('warm receipts are available without ever clicking Generate', () => {
    assert.equal(window.__compositionRoute.deviceTopology, 'same-device');
    assert.equal(window.__compositionRoute.foregroundScheduling, 'producer-foreground-opportunities');
    assert.deepEqual(s.allForegroundFrames, [before]);
    assert.equal(before.runId, null);
    assert.equal(s.foregroundClock.clock, 'performance.now');
    assert.equal(s.foregroundClock.timeOrigin, performance.timeOrigin);
    assert.ok(s.foregroundClock.connectedAtMs <= before.requestedAtMs);
    assert.equal(s.runTiming, null);
    assert.deepEqual(s.foregroundFrames, []);
  });
  const idle = frame('idle-completes-after-click');
  await generate();
  const crossing = await idle;
  const first = s.lastResult;
  await t.test('a late idle completion stays out of the per-run receipt list', async () => {
    assert.equal(s.lastError, null);
    const after = await frame('after');
    assert.deepEqual(first.foregroundFrames.map(row => row.runId), [first.runId]);
    assert.deepEqual(s.allForegroundFrames, [before, crossing, ...first.foregroundFrames, after]);
    assert.equal(s.allForegroundFrames[2], first.foregroundFrames[0]);
    assert.equal(s.allForegroundFrames[2].submissions[0].submissionStatus, 'queue-submit-returned');
    assert.equal(node('sf3d-flame-frames').textContent, '1');
  });
  await t.test('stage data survives transport with the actual clock and every cooperative report', () => {
    assert.ok(s.runTiming, 'producer clocks discarded on successful run');
    const timing = JSON.parse(JSON.stringify(s.runTiming));
    assert.equal(timing.runId, first.runId);
    assert.deepEqual(timing.identity, first.identity);
    assert.deepEqual(timing.stageSpans, produced.stageSpans);
    assert.deepEqual(timing.cooperativeReports, produced.cooperativeReports);
    assert.equal(timing.error, null);
    assert.equal(s.runTiming.cooperativeReports, produced.cooperativeReports);
    assert.equal(first.cooperativeReports, undefined);
  });
  await t.test('failure and retry never reuse old timing or erase connection history', async t => {
    t.mock.method(console, 'error', () => {});
    const history = s.allForegroundFrames;
    changeResult = () => { throw Error('model failure'); };
    const failed = generate();
    const timingWhileRunning = s.runTiming;
    await failed;
    changeResult = null;
    assert.equal(timingWhileRunning, null);
    assert.equal(s.lastError.phase, 'inference');
    assert.equal(s.runTiming, null);
    assert.equal(s.lastResult, null);
    t.mock.method(host, 'presentGlb', async () => { throw Error('presentation failure'); });
    await generate();
    assert.equal(s.lastError.phase, 'host-output-presentation');
    assert.equal(s.runTiming.runId, s.pendingOutput.runId);
    assert.notEqual(s.runTiming.runId, first.runId);
    assert.equal(s.runTiming.error, null);
    assert.equal(s.allForegroundFrames, history);
    assert.equal(history.length, 6);
    assert.equal(first.foregroundFrames.length, 1);
  });
  await t.test('foreign clocks and missing telemetry cannot silently supply a joined observation', async () => {
    for (const change of [r => { r.identity.timeOrigin++; }, r => { r.identity.runId = 'stale'; },
      r => { r.runId = 'wrong'; }, r => { r.identity.clock = 'wall'; }, r => { r.stageSpans = []; },
      r => { r.identity.routeId = 'alternate'; }, r => { r.identity.deviceTopology = 'private'; },
      r => { r.stageSpans[0].start = r.identity.finishedAtMs + 1; },
      r => { r.stageSpans[0].end = null; },
      r => { delete r.cooperativeReports[phase]; }]) {
      changeResult = change;
      await generate();
      assert.ok(s.lastResult, 'timing problems must not block presentation');
      assert.ok(s.runTiming?.error, 'invalid producer clocks need an explicit error');
      assert.equal(s.runTiming.identity, produced.identity);
    }
  });
  await t.test('remount starts a fresh history while an old receipt is still outstanding', async () => {
    const history = s.allForegroundFrames;
    const pending = frame('old-connection');
    await mount();
    await pending;
    assert.ok(Array.isArray(history), 'missing connection history');
    assert.equal(history.at(-1).requestId, 'old-connection');
    assert.deepEqual(window.__sf3dLiveFlame.allForegroundFrames, []);
    assert.equal(window.__sf3dLiveFlame.runTiming, null);
    assert.equal(window.__sf3dLiveFlame.pendingOutput, null);
  });
});
