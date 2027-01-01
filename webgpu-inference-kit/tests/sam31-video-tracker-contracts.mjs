// kaminos-test: node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { createAppGpuHost } from '../../src/app-gpu-host.mjs';
import { createWebGpuInferenceSession } from '../src/inference-session.js';
import { createWebGpuForegroundService } from '../src/foreground-opportunity.js';
import { createSam31ResidentModelResources } from '../src/sam31-resident-model-resources.js';
const path = new URL('../src/sam31-video-tracker.js', import.meta.url);
assert.ok(existsSync(path), 'live tracking needs an owned or borrowed resident session');
const { createSam31VideoTrackerForTest } = await import(path);
function fixture() {
  const events = [], listeners = new Map(), routes = new Set();
  let status = 'active', failSetup = null, failFrame = false, loseFrame = false, executeHook = null;
  const device = { queue: { submit() {}, async onSubmittedWorkDone() { events.push('queue-drained'); } },
    addEventListener(name, fn) { listeners.set(name, fn); }, removeEventListener(name) { listeners.delete(name); } };
  const session = { sessionId: 'shared', adapter: { info: { description: 'mock' } }, device, queue: device.queue,
    snapshot: () => ({ status }), deviceLost: new Promise(() => {}),
    async registerRoute({ routeId, runtimeOptions }) {
      events.push('registered');
      routes.add(routeId);
      return { routeId,
        snapshot: () => ({ status: routes.has(routeId) ? 'registered' : 'detached' }),
        runtime: { device, queue: device.queue, routeId,
          runInvocation: ({ invocationId }, work) => work({ invocationId, routeId }),
          async prepareCommandDutyAtBoundary(input, invocation) {
            await runtimeOptions.foregroundOpportunities.serviceAtBoundary({ ...input, ...invocation,
              boundaryId: `${invocation.invocationId}:${events.length}`, dutyId: `${invocation.invocationId}:${events.length}`, position: 'before-encode' });
            return input;
          }, settleCommandDuty() {},
        },
        enqueue({ execute }) {
          events.push('admitted');
          const completion = Promise.resolve().then(execute).then(output => ({ status: 'succeeded', output }),
            error => ({ status: 'failed', failure: { name: error.name, message: error.message } }));
          return { completion, cancel() {} };
        }, async drain() { events.push('route-drained'); } };
    },
    unregisterRoute(routeId) {
      assert.ok(routes.delete(routeId), 'the route must still be attached');
      events.push('detached');
      return { status: 'detached' };
    },
    close() { events.push('session-closed'); return { status: 'closed' }; } };
  const packageRuntime = { packageId: 'test-package', modelPackage: { components: { stream: { schema: 'kaminos.sam31-stream-model.v1' } } } };
  const deps = {
    loadRuntime: async () => packageRuntime,
    createInferenceSession: async () => { events.push('device-created'); return session; },
    createResources: async () => ({ loadFloat32: () => new Float32Array([1]), loadUint8: () => new Uint8Array(4),
      bind() { events.push('bound'); }, residentTensorResolver: () => null,
      release() { events.push('released'); return { status: 'released' }; } }),
    async createDriver({ packageRuntime: runtime }) {
      if (failSetup) throw failSetup;
      await runtime.loadFloat32({ ...runtime.modelPackage.staticArtifacts?.[0], role: 'test-weight' });
      return { imageWidth: 2, imageHeight: 2,
        config: { frameTokenCount: 4, channels: 2, multiplexCount: 16, numMaskmem: 7, maxObjectPointerFrames: 16, maxConditioningFrames: 4 },
        async execute(input) {
          const { frameIndex } = input;
          await executeHook?.(input);
          if (failFrame) throw new Error('phase failed');
          if (loseFrame) status = 'device-lost';
          const data = n => new Float32Array(n).fill(frameIndex);
          return { frameIndex, sourceImageSha256: 'test-source', maskWidth: 2, maskHeight: 2, maskLogits: data(64), objectScores: data(16),
            memory: { memory: data(8), memoryPosition: data(8), image: data(8), imagePosition: data(8), pointers: data(32) } };
        }, close() { events.push('driver-closed'); } };
    },
  };
  return { events, listeners, session, packageRuntime, deps,
    failSetup(error = new Error('bad model tensor')) { failSetup = error; },
    failFrame(value) { failFrame = value; }, loseFrame() { loseFrame = true; },
    onExecute(hook) { executeHook = hook; } };
}
const options = { modelPackageRoot: 'https://example.test/model.json', cache: {} };
const input = timestamp => ({ rgba: new Uint8Array(16), timestamp });
{
  const f = fixture();
  f.session.adapter.info = { vendor: 'google', architecture: 'swiftshader', description: '' };
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session }, f.deps);
  assert.equal(tracker.adapterInfo.isFallbackAdapter, true, 'the video API must retain effective software-backend identity');
  await tracker.close();
}
for (const borrowed of [false, true]) {
  const f = fixture();
  const tracker = await createSam31VideoTrackerForTest({ ...options, ...(borrowed ? { inferenceSession: f.session } : {}) }, f.deps);
  assert.equal(tracker.packageId, 'test-package');
  assert.equal(tracker.snapshot().completedFrames, 0);
  await tracker.initialize({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) });
  await tracker.track(input(1));
  f.failFrame(true);
  await assert.rejects(tracker.track(input(2)), /phase failed/);
  assert.equal(tracker.snapshot().completedFrames, 2);
  f.failFrame(false);
  await tracker.track(input(2));
  await tracker.close(); await tracker.close();
  assert.equal(f.events.filter(e => e === 'released').length, 1);
  assert.equal(f.events.includes('session-closed'), !borrowed, 'borrowed session remains owned by its caller');
  assert.ok(f.events.indexOf('released') < f.events.indexOf('detached'));
  assert.equal(f.listeners.size, 0);
  await assert.rejects(tracker.track(input(3)), /closed/);
}
{
  const f = fixture(); f.failSetup();
  await assert.rejects(createSam31VideoTrackerForTest(options, f.deps), /bad model tensor/);
  assert.ok(f.events.includes('released') && f.events.includes('detached') && f.events.includes('session-closed'));
  assert.equal(f.listeners.size, 0);
}
{
  const f = fixture(); delete f.packageRuntime.modelPackage.components.stream;
  await assert.rejects(createSam31VideoTrackerForTest(options, f.deps), /stream model/);
  assert.deepEqual(f.events, [], 'fixture-only model rejection precedes device allocation');
}
{
  const f = fixture(), tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session }, f.deps);
  f.loseFrame();
  await assert.rejects(tracker.initialize({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) }), /device-lost/);
  assert.equal(tracker.snapshot().completedFrames, 0, 'lost-device output cannot commit memory');
  await tracker.close();
}
{
  const f = fixture();
  const foregroundService = createWebGpuForegroundService({ device: f.session.device, routeId: 'host' });
  await assert.rejects(createSam31VideoTrackerForTest({ ...options, foregroundService }, f.deps), /borrowed/);
  assert.deepEqual(f.events, [], 'invalid foreground ownership is rejected before model/device work');
  await assert.rejects(createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session,
    foregroundService: { ...foregroundService, device: {} } }, f.deps), /device.*queue/);
  assert.deepEqual(f.events, []);
  await foregroundService.dispose();
}
{
  const f = fixture(), foregroundService = createWebGpuForegroundService({ device: f.session.device, routeId: 'host' });
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session, foregroundService }, f.deps);
  assert.equal(f.events.filter(e => e === 'admitted').length, 1, 'static uploads are one admitted operation');
  let frameReceipt;
  f.onExecute(async ({ schedule }) => {
    assert.equal(schedule.runtime.device, f.session.device);
    assert.equal(foregroundService.snapshot().activeRun.runId, schedule.invocation.invocationId);
    frameReceipt = foregroundService.request({ requestId: 'host-frame', run() {} }).completion;
    await schedule.runtime.prepareCommandDutyAtBoundary({ phase: 'mask', kind: 'compute' }, schedule.invocation);
  });
  const initialized = await tracker.initialize({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) });
  assert.equal((await frameReceipt).status, 'completed');
  assert.equal(initialized.applicationInvocation.invocationId, initialized.foreground.runId);
  assert.equal(initialized.applicationInvocation.routeId, initialized.foreground.routeId);
  assert.equal(initialized.applicationInvocation.frameIndex, 0);
  assert.equal(tracker.snapshot().completedFrames, 1);
  assert.equal(tracker.snapshot().scheduling.lastRun.status, 'succeeded');
  assert.equal(foregroundService.snapshot().activeRun, null);
  let entered;
  const starting = new Promise(resolve => { entered = resolve; });
  let advance;
  const gate = new Promise(resolve => { advance = resolve; });
  let encoded = false;
  f.onExecute(async ({ schedule }) => {
    entered(); await gate;
    await schedule.control.runDuty(async () => { encoded = true; });
  });
  const stopped = tracker.track(input(1));
  await starting;
  await tracker.pause();
  tracker.stop('operator stop'); advance();
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(encoded, false);
  assert.equal(tracker.snapshot().completedFrames, 1, 'stopped frames do not advance memory');
  f.onExecute(null);
  await tracker.track(input(1));
  assert.equal(tracker.snapshot().completedFrames, 2, 'a stopped frame can be retried');
  await tracker.close();
  assert.equal(foregroundService.snapshot().disposed, false);
  assert.equal(f.events.includes('session-closed'), false);
  await foregroundService.dispose();
}
for (const mode of ['stop', 'failure']) {
  const f = fixture(), foregroundService = createWebGpuForegroundService({ device: f.session.device, routeId: 'host' });
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session, foregroundService }, f.deps);
  f.onExecute(() => {
    foregroundService.request({ requestId: 'final-frame', run() {
      if (mode === 'stop') tracker.stop('stopped during foreground handback');
      else throw new Error('renderer failed');
    } });
  });
  await assert.rejects(tracker.initialize({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) }),
    mode === 'stop' ? { name: 'AbortError' } : error => error.errors?.some(cause => /foreground/.test(cause.message)));
  assert.equal(tracker.snapshot().completedFrames, 0, 'no memory commit before successful foreground handback');
  await tracker.close();
  assert.equal(foregroundService.snapshot().activeRun, null);
  await foregroundService.dispose();
}
{
  const f = fixture(), foregroundService = createWebGpuForegroundService({ device: f.session.device, routeId: 'host' });
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session, foregroundService }, f.deps);
  let entered;
  const starting = new Promise(resolve => { entered = resolve; });
  let advance;
  const gate = new Promise(resolve => { advance = resolve; });
  f.onExecute(async ({ schedule }) => { entered(); await gate; await schedule.control.runDuty(async () => {}); });
  const running = tracker.initialize({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) });
  const rejected = assert.rejects(running, { name: 'AbortError' });
  await starting;
  await assert.rejects(tracker.track(input(1)), /busy/);
  const closed = tracker.close();
  advance(); await rejected; await closed;
  assert.equal(tracker.snapshot().status, 'closed');
  assert.equal(foregroundService.snapshot().activeRun, null);
  assert.equal(f.events.filter(e => e === 'released').length, 1);
  assert.equal(f.events.includes('session-closed'), false);
  await foregroundService.dispose();
}
test('concurrent close attempts share a checked fence and can retry a failed retirement', async () => {
  const f = fixture(), foregroundService = createWebGpuForegroundService({ device: f.session.device, routeId: 'host' });
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session, foregroundService }, f.deps);
  let settlements = 0;
  const failure = new Error('settlement failed once');
  f.session.queue.onSubmittedWorkDone = async () => { if (++settlements === 1) throw failure; };
  const first = tracker.close();
  assert.equal(tracker.close(), first, 'concurrent close calls coalesce');
  await assert.rejects(first, error => error.gpuRouteHeld && error.errors.includes(failure));
  await assert.rejects(tracker.initialize({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) }), /close failed|closed/);
  const original = f.session.device;
  original.queue.onSubmittedWorkDone = async () => {
    f.session.device = { queue: { onSubmittedWorkDone: () => assert.fail('wrong device') } };
  };
  await tracker.close(); await tracker.close();
  assert.equal(tracker.snapshot().status, 'closed');
  for (const event of ['released', 'driver-closed', 'detached']) assert.equal(f.events.filter(e => e === event).length, 1);
  assert.equal(f.listeners.size, 0);
  assert.equal(f.events.includes('session-closed'), false);
  assert.equal(foregroundService.snapshot().disposed, false);
  await foregroundService.dispose();
});

const borrowedClose = { modelReleased: true, ownerRouteDetached: true, sessionOwnership: 'borrowed', sessionClosed: false };
const seed = () => ({ ...input(0), mask: new Uint8Array([1, 0, 0, 0]) });

test('a direct tracker cannot return its resources on a missing queue completion Promise', async () => {
  const f = fixture();
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session }, f.deps);
  await tracker.initialize(seed());
  f.session.queue.onSubmittedWorkDone = () => undefined;
  await assert.rejects(tracker.close(), /Promise/);
  assert.ok(!f.events.includes('driver-closed') && !f.events.includes('released') && !f.events.includes('detached'));
  f.session.queue.onSubmittedWorkDone = async () => {};
  assert.deepEqual(await tracker.close(), borrowedClose);
});

async function sharedHost(now) {
  const f = fixture();
  const { device } = f.session;
  device.lost = new Promise(() => {});
  device.destroy = () => assert.fail('the borrowed device belongs to the host');
  device.queue.submit = () => f.events.push('submitted');
  const host = createAppGpuHost({ sharedGpu: { device },
    kit: { createWebGpuInferenceSession: input => createWebGpuInferenceSession({ ...input, now }), createWebGpuForegroundService },
    host: { setForegroundServiceActive() {}, runForegroundFrame: work => work() },
    frameOwner: () => ({ setForegroundOpportunityRequester() {} }) });
  const session = { ...await host.session() };
  const create = () => createSam31VideoTrackerForTest({ ...options, inferenceSession: session, foregroundService: host }, f.deps);
  f.onExecute(({ schedule }) => schedule.runtime.queue.submit(['frame']));
  return { ...f, session, create, host };
}

async function sharedTracker() {
  const f = await sharedHost();
  const tracker = await f.create();
  await tracker.initialize(seed());
  return { ...f, tracker };
}

function useResidentWeights({ packageRuntime, deps, session, events }) {
  const sources = new Map();
  packageRuntime.modelPackage.staticArtifacts = [1, 2].map(value => {
    const bytes = new Uint8Array(new Float32Array([value]).buffer);
    const file = `static/${value}.bin`;
    sources.set(file, bytes);
    return { file, byteLength: bytes.byteLength, aliases: [{ role: 'test-weight' }],
      sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
  });
  packageRuntime.loadUint8 = async entry => sources.get(entry.file).slice();
  deps.createResources = createSam31ResidentModelResources;
  session.device.createBuffer = () => ({ destroy() { events.push('buffer-destroyed'); } });
  session.queue.writeBuffer = () => events.push('upload');
}

function containsError(error, wanted) {
  return error === wanted || (error instanceof AggregateError && error.errors.some(cause => containsError(cause, wanted)));
}

test('a failed second package write keeps the first SAM weight until the upload fence recovers', async () => {
  const f = await sharedHost();
  useResidentWeights(f);
  const { queue } = f.session;
  let writes = 0;
  queue.writeBuffer = () => { if (++writes === 2) throw Error('second upload failed'); };
  queue.onSubmittedWorkDone = async () => { throw Error('fence unavailable'); };
  const failure = await f.create().catch(error => error);
  assert.equal(writes, 2);
  assert.equal(failure.gpuRouteHeld, true);
  assert.equal(f.session.snapshot().residency.activeLeaseCount, 1);
  assert.ok(!f.events.includes('buffer-destroyed'));
  queue.onSubmittedWorkDone = async () => {};
  await failure.retryCleanup();
  assert.equal(f.session.snapshot().residency.activeLeaseCount, 0);
  const replacement = await f.create();
  assert.equal((await replacement.initialize(seed())).frameIndex, 0);
  await replacement.close();
  await f.host.retire();
});

test('SAM retains only the failed package release and retries it before detach', async () => {
  let fail = false;
  const f = await sharedHost(() => {
    if (fail) { fail = false; throw Error('release clock failed'); }
    return performance.now();
  });
  useResidentWeights(f);
  const tracker = await f.create();
  fail = true;
  await assert.rejects(tracker.close(), /release clock failed/);
  assert.equal(f.session.snapshot().residency.activeLeaseCount, 1);
  assert.deepEqual(await tracker.close(), borrowedClose);
  assert.equal(f.session.snapshot().residency.activeLeaseCount, 0);
  await f.host.retire();
});

test('SAM failed setup retains both uploads until the original queue recovers, then the host can track again', async () => {
  const f = await sharedHost();
  useResidentWeights(f);
  const { session, events, listeners, create, host } = f;
  const setup = new Error('driver failed after upload'), fence = new Error('upload fence rejected');
  f.failSetup(setup);
  let attempts = 0, otherFences = 0, held;
  session.queue.onSubmittedWorkDone = async () => { attempts++; throw fence; };
  await assert.rejects(create(), error => { held = error; return true; });
  assert.equal(events.filter(event => event === 'upload').length, 2);
  assert.equal(session.snapshot().residency.activeLeaseCount, 2);
  assert.equal(session.snapshot().routes.length, 1);
  assert.equal(listeners.size, 1);
  assert.equal(host.unsettledRuns().length, 1, 'the application cannot release this upload');
  assert.equal(host.foreground.snapshot().activeRun, null, 'uploads must not open a frame run');
  assert.equal((await host.requester({requestId:'during-upload-hold',run(){}}).completion).status, 'completed');
  assert.equal(typeof held.retryCleanup, 'function');
  assert.equal(held.gpuRouteHeld, true);
  assert.ok(containsError(held, setup) && containsError(held, fence));

  const device = session.device;
  session.device = { queue: { async onSubmittedWorkDone() { otherFences++; } } };
  const beforeRetry = attempts;
  await assert.rejects(held.retryCleanup(), { gpuRouteHeld: true });
  assert.ok(attempts > beforeRetry);
  assert.equal(session.snapshot().residency.activeLeaseCount, 2);
  const recovery = Promise.withResolvers();
  device.queue.onSubmittedWorkDone = () => recovery.promise;
  const retry = held.retryCleanup();
  assert.equal(held.retryCleanup(), retry, 'concurrent cleanup retries must join');
  await new Promise(setImmediate);
  assert.equal(session.snapshot().residency.activeLeaseCount, 2);
  assert.equal(listeners.size, 1);
  recovery.resolve();
  assert.deepEqual(await retry, borrowedClose);
  assert.deepEqual(await held.retryCleanup(), borrowedClose);
  assert.equal(otherFences, 0);
  assert.equal(listeners.size, 0);
  assert.equal(session.snapshot().residency.activeLeaseCount, 0);
  assert.deepEqual(session.snapshot().routes, []);
  assert.equal(session.snapshot().status, 'active');
  assert.ok(!events.includes('buffer-destroyed'), 'the borrowed session owns the cache');

  session.device = device;
  device.queue.onSubmittedWorkDone = async () => {};
  f.failSetup(null);
  const tracker = await create();
  assert.equal((await tracker.initialize(seed())).frameIndex, 0);
  assert.deepEqual(await tracker.close(), borrowedClose);
  await host.retire();
  assert.equal(session.snapshot().status, 'closed');
  assert.equal(events.filter(event => event === 'buffer-destroyed').length, 2);
});

test('a host retirement blocked by failed SAM setup succeeds after the caller retries cleanup', async () => {
  const f = await sharedHost();
  useResidentWeights(f);
  f.failSetup();
  f.session.queue.onSubmittedWorkDone = async () => { throw new Error('unconfirmed uploads'); };
  let held;
  await assert.rejects(f.create(), error => { held = error; return true; });
  assert.equal(f.session.snapshot().residency.activeLeaseCount, 2);
  await assert.rejects(f.host.retire(), {gpuRouteHeld: true});
  assert.equal(f.session.snapshot().status, 'active');
  f.session.queue.onSubmittedWorkDone = async () => {};
  await held.retryCleanup();
  await f.host.retire();
  assert.equal(f.session.snapshot().status, 'closed');
  assert.equal(f.listeners.size, 0);
});

test('a constructed driver is not published or released without a covering upload fence', async () => {
  const f = await sharedHost();
  useResidentWeights(f);
  f.session.queue.onSubmittedWorkDone = () => undefined;
  let held;
  await assert.rejects(f.create(), error => { held = error; return error.gpuRouteHeld === true; });
  assert.equal(f.session.snapshot().residency.activeLeaseCount, 2);
  assert.ok(!f.events.includes('driver-closed'));
  f.session.queue.onSubmittedWorkDone = async () => {};
  assert.deepEqual(await held.retryCleanup(), borrowedClose);
  assert.equal(f.events.filter(event => event === 'driver-closed').length, 1);
  assert.deepEqual(f.session.snapshot().routes, []);
  await f.host.retire();
});

test('an owned SAM setup failure keeps its session reachable until a positive cleanup fence', async () => {
  const f = fixture();
  const { device } = f.session;
  device.lost = new Promise(() => {});
  device.destroy = () => f.events.push('device-destroyed');
  const session = await createWebGpuInferenceSession({ sessionId: 'sam-owned', device,
    adapterName: 'fixture', deviceOwnership: 'owned' });
  f.deps.createInferenceSession = async () => session;
  useResidentWeights({ ...f, session });
  f.failSetup();
  device.queue.onSubmittedWorkDone = () => undefined;
  let held;
  await assert.rejects(createSam31VideoTrackerForTest(options, f.deps), error => {
    held = error;
    return error.gpuRouteHeld === true;
  });
  assert.equal(session.snapshot().residency.activeLeaseCount, 2);
  assert.ok(!f.events.includes('buffer-destroyed') && !f.events.includes('device-destroyed'));
  device.queue.onSubmittedWorkDone = async () => {};
  const closed = await held.retryCleanup();
  assert.deepEqual(closed, { ...borrowedClose, sessionOwnership: 'owned', sessionClosed: true });
  await held.retryCleanup();
  assert.equal(session.snapshot().status, 'closed');
  assert.equal(f.events.filter(event => event === 'buffer-destroyed').length, 2);
  assert.equal(f.events.filter(event => event === 'device-destroyed').length, 1);
  assert.equal(f.listeners.size, 0);
});

test('SAM preserves the borrowed host run capabilities during frame execution', async () => {
  const { tracker, host, onExecute } = await sharedTracker();
  let drawn = false;
  onExecute(async ({ schedule }) => {
    host.requester({ requestId: 'work-window', run() { drawn = true; } });
    await schedule.withForeground('prepare-frame', async () => {});
    assert.equal(drawn, true, 'the frame must be served in the window, before final handback');
  });
  const frame = await tracker.track(input(1));
  assert.equal(frame.foreground.runId, frame.applicationInvocation.invocationId);
  assert.deepEqual(await tracker.close(), borrowedClose);
  await host.retire();
});

for (const fault of ['missing', 'malformed', 'throw', 'reject']) {
  test(`SAM holds the model and recovers the borrowed host on the first close retry: ${fault}`, async () => {
    const { session, events, listeners, tracker, create, host } = await sharedTracker();
    const owner = session.snapshot().routes[0].routeId;
    const failure = new Error('unconfirmed frame');
    let fences = 0;
    session.queue.onSubmittedWorkDone = () => {
      fences++;
      if (fault === 'missing') return undefined;
      if (fault === 'malformed') return { then: false };
      if (fault === 'throw') throw failure;
      return Promise.reject(failure);
    };
    let held;
    await assert.rejects(tracker.track(input(1)), error => {
      held = error;
      return error.gpuRouteHeld === true;
    });
    assert.equal(tracker.snapshot().completedFrames, 1, 'unconfirmed frame must not advance temporal memory');
    assert.equal(events.filter(event => event === 'submitted').length, 2);
    const original = session.device;
    let otherFences = 0;
    session.device = { queue: { async onSubmittedWorkDone() { otherFences++; } } };
    const beforeClose = fences;
    const first = tracker.close();
    assert.equal(tracker.close(), first);
    await assert.rejects(first, error => {
      assert.equal(error.gpuRouteHeld, true, 'a failed close must not certify model release');
      assert.ok(error.errors.includes(held));
      return true;
    });
    assert.ok(fences > beforeClose, 'retirement must try a new covering fence');
    assert.equal(tracker.snapshot().status, 'close-failed');
    assert.deepEqual(tracker.snapshot().spatialFrameIndices, [0], 'the last committed frame is still owned');
    assert.deepEqual(tracker.snapshot().pointerFrameIndices, [0]);
    assert.equal(listeners.size, 1);
    assert.ok(!events.includes('driver-closed') && !events.includes('released'));
    const run = host.foreground.snapshot().activeRun;
    assert.equal(run.finishing, true);
    const retained = session.snapshot().routes.map(route => route.routeId);
    assert.ok(retained.includes(owner) && retained.includes(run.routeId));
    assert.deepEqual(host.unsettledRuns(), [run.runId]);
    await assert.rejects(host.retire(), { gpuRouteHeld: true });
    const draw = host.requester({ requestId: 'while-held', run() { events.push('draw'); } });
    await new Promise(setImmediate);
    assert.ok(events.includes('draw'));
    assert.equal((await draw.completion).status, 'completed');

    const recovery = Promise.withResolvers();
    const beforeRetry = fences;
    session.queue.onSubmittedWorkDone = () => { fences++; return recovery.promise; };
    const retry = tracker.close();
    assert.equal(tracker.close(), retry);
    await new Promise(setImmediate);
    assert.ok(fences > beforeRetry);
    assert.ok(!events.includes('released'));
    assert.deepEqual(host.unsettledRuns(), [run.runId]);
    recovery.resolve();
    assert.deepEqual(await retry, borrowedClose);
    assert.equal(otherFences, 0, 'a replacement queue cannot settle frames issued by the original device');
    session.device = original;
    assert.deepEqual(await tracker.close(), borrowedClose);
    assert.equal(tracker.snapshot().status, 'closed');
    assert.deepEqual(tracker.snapshot().spatialFrameIndices, []);
    assert.deepEqual(tracker.snapshot().pointerFrameIndices, []);
    assert.deepEqual(events.filter(event => ['driver-closed', 'released'].includes(event)), ['driver-closed', 'released']);
    assert.equal(listeners.size, 0);
    assert.equal(session.snapshot().status, 'active');
    assert.deepEqual(session.snapshot().routes, []);
    assert.deepEqual(host.unsettledRuns(), []);
    assert.equal(host.foreground.snapshot().activeRun, null);
    session.queue.onSubmittedWorkDone = async () => { fences++; };
    const next = await create();
    const beforeFrame = fences;
    assert.equal((await next.initialize(seed())).frameIndex, 0);
    assert.ok(fences > beforeFrame);
    assert.deepEqual(await next.close(), borrowedClose);
    await host.retire();
  });
}

test('a successful first close after a held SAM run retires both model routes and finishes the host run', async () => {
  const { tracker, session, host } = await sharedTracker();
  session.queue.onSubmittedWorkDone = () => undefined;
  await assert.rejects(tracker.track(input(1)), { gpuRouteHeld: true });
  session.queue.onSubmittedWorkDone = async () => {};
  assert.deepEqual(await tracker.close(), borrowedClose);
  assert.deepEqual(host.unsettledRuns(), []);
  assert.deepEqual(session.snapshot().routes, []);
  await host.retire();
});

test('retrying a failed SAM owner detach preserves evidence of the earlier driver and resource release', async () => {
  const f = fixture();
  const foregroundService = createWebGpuForegroundService({ device: f.session.device, routeId: 'host' });
  const detach = f.session.unregisterRoute;
  const tracker = await createSam31VideoTrackerForTest({ ...options, inferenceSession: f.session, foregroundService }, f.deps);
  f.session.unregisterRoute = () => { throw new Error('owner still attached'); };
  await assert.rejects(tracker.close(), /owner still attached/);
  assert.equal(tracker.snapshot().status, 'close-failed');
  assert.equal(f.listeners.size, 1);
  f.session.unregisterRoute = detach;
  assert.deepEqual(await tracker.close(), borrowedClose);
  for (const event of ['released', 'driver-closed', 'detached']) assert.equal(f.events.filter(e => e === event).length, 1);
  assert.equal(f.listeners.size, 0);
  await foregroundService.dispose();
});
