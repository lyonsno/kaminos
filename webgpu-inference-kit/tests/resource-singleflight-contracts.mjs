import assert from 'node:assert/strict';
import * as kit from '../src/index.js';
// The consuming model can bundle its own Kit alongside the host's copy.
import { isResourceStop } from '../src/resource-factory.js?bundled-model';

assert.equal(typeof kit.createWebGpuResourceFactory, 'function');

const {
  WEBGPU_RESOURCE_CANCELLATION_MODES,
  createWebGpuResourceFactory,
  createWebGpuResourceResidency,
} = kit;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const residency = createWebGpuResourceResidency({ sessionId: 'singleflight' });
const factory = createWebGpuResourceFactory({ sessionId: 'singleflight', residency });

const preAborted = new AbortController();
preAborted.abort('cancelled-before-resource-request');
let preAbortedCreateCount = 0;
await assert.rejects(
  () => factory.acquireOrCreate({
    resourceId: 'pre-aborted',
    routeId: 'already-gone',
    declaredBytes: 64,
    signal: preAborted.signal,
    async create() {
      preAbortedCreateCount += 1;
      return new Promise(() => {});
    },
    dispose() {},
  }),
  /aborted|cancelled-before-resource-request/i,
);
await Promise.resolve();
assert.equal(preAbortedCreateCount, 0, 'a pre-aborted first waiter must not start resource creation');
assert.equal(factory.snapshot().activeFlightCount, 0, 'a pre-aborted first waiter must not strand an active flight');
assert.equal(factory.snapshot().flights.at(-1)?.status, 'cancelled');

const sameTurnAbort = new AbortController();
let sameTurnCreateCount = 0;
const sameTurnRequest = factory.acquireOrCreate({
  resourceId: 'same-turn-abort',
  routeId: 'same-turn-gone',
  declaredBytes: 64,
  signal: sameTurnAbort.signal,
  async create() {
    sameTurnCreateCount += 1;
    return new Promise(() => {});
  },
  dispose() {},
});
sameTurnAbort.abort('cancelled-before-creator-dispatch');
await assert.rejects(sameTurnRequest, /aborted|cancelled-before-creator-dispatch/i);
await Promise.resolve();
assert.equal(sameTurnCreateCount, 0, 'same-turn final-waiter cancellation must win before creator dispatch');
assert.equal(factory.snapshot().activeFlightCount, 0, 'same-turn cancellation must not strand an active flight');
assert.equal(factory.snapshot().flights.find(flight => flight.resourceId === 'same-turn-abort')?.status, 'cancelled');

await assert.rejects(
  () => factory.acquireExisting({
    resourceId: 'not-present',
    routeId: 'resident-probe',
    declaredBytes: 4,
    kind: 'model-weight',
    metadata: null,
  }),
  error => error.code === 'WEBGPU_RESOURCE_NOT_RESIDENT' && error.resourceId === 'not-present',
);
const creation = deferred();
let createCount = 0;
const requests = Array.from({ length: 32 }, (_, index) => factory.acquireOrCreate({
  resourceId: 'weights.shared',
  routeId: `route.${index}`,
  declaredBytes: 4096,
  kind: 'model-weight',
  metadata: { precision: 'f16' },
  async create({ signal }) {
    createCount += 1;
    assert.equal(signal.aborted, false);
    return creation.promise;
  },
  dispose(resource) { resource.destroyed = true; },
}));

await Promise.resolve();
assert.equal(createCount, 1);
assert.equal(factory.snapshot().activeFlightCount, 1);
assert.equal(factory.snapshot().flights.find(flight => flight.resourceId === 'weights.shared')?.waiterCount, 32);
await assert.rejects(
  () => factory.acquireOrCreate({
    resourceId: 'weights.shared', routeId: 'conflict', declaredBytes: 8192,
    kind: 'model-weight', metadata: { precision: 'f16' }, async create() { return {}; }, dispose() {},
  }),
  /conflicting.*descriptor/i,
);

const shared = { label: 'shared-weight-buffer' };
creation.resolve(shared);
const leases = await Promise.all(requests);
assert.equal(createCount, 1);
assert.equal(new Set(leases.map(lease => lease.resource)).size, 1);
assert.equal(leases[0].resource, shared);
assert.equal(residency.snapshot().totalResidentDeclaredBytes, 4096);
assert.equal(residency.snapshot().activeLeaseCount, 32);
leases.forEach(lease => lease.release());
const residentLease = await factory.acquireExisting({
  resourceId: 'weights.shared',
  routeId: 'resident-reuse',
  declaredBytes: 4096,
  kind: 'model-weight',
  metadata: { precision: 'f16' },
});
assert.equal(residentLease.resource, shared);
assert.equal(createCount, 1, 'resident-only acquisition must not invoke a creator');
assert.equal(residentLease.release().status, 'released');

const partial = deferred();
const partialAbort = new AbortController();
let partialCreatorSignal;
const cancelled = factory.acquireOrCreate({
  resourceId: 'partial', routeId: 'cancelled', declaredBytes: 16, signal: partialAbort.signal,
  async create({ signal }) { partialCreatorSignal = signal; return partial.promise; }, dispose() {},
});
const survivor = factory.acquireOrCreate({
  resourceId: 'partial', routeId: 'survivor', declaredBytes: 16, async create() { throw new Error('must not run'); }, dispose() {},
});
partialAbort.abort('caller-left');
await assert.rejects(cancelled, /aborted|caller-left/i);
assert.equal(partialCreatorSignal.aborted, false);
partial.resolve({ label: 'partial' });
assert.equal((await survivor).routeId, 'survivor');

let failedCreates = 0;
await assert.rejects(
  () => factory.acquireOrCreate({
    resourceId: 'retry', routeId: 'first', declaredBytes: 8,
    async create() { failedCreates += 1; throw new Error('upload failed'); }, dispose() {},
  }),
  /upload failed/,
);
const retryLease = await factory.acquireOrCreate({
  resourceId: 'retry', routeId: 'second', declaredBytes: 8,
  async create() { failedCreates += 1; return { label: 'retry-success' }; }, dispose() {},
});
assert.equal(failedCreates, 2);
assert.equal(retryLease.resource.label, 'retry-success');
assert.deepEqual(factory.snapshot().flights.filter(flight => flight.resourceId === 'retry').map(flight => flight.status), ['failed', 'succeeded']);

const allAbortGate = deferred();
const allAbort = new AbortController();
let allAbortCreatorSignal;
const abandoned = factory.acquireOrCreate({
  resourceId: 'abandoned', routeId: 'gone', declaredBytes: 4, signal: allAbort.signal,
  async create({ signal }) { allAbortCreatorSignal = signal; return allAbortGate.promise; }, dispose() {},
});
await Promise.resolve();
assert.ok(allAbortCreatorSignal, 'the running-creator cancellation case must cross the dispatch boundary before abort');
allAbort.abort('all-waiters-left');
await assert.rejects(abandoned, /aborted|all-waiters-left/i);
assert.equal(allAbortCreatorSignal.aborted, true);
allAbortGate.reject(new Error('creator observed abort'));
await factory.drain();
assert.equal(factory.snapshot().activeFlightCount, 0);

const creatorSettlementAbort = new AbortController();
let creatorSettlementSignal;
const creatorSettlementRequests = ['creator', 'joiner'].map((routeId, index) => factory.acquireOrCreate({
  resourceId: 'creator-settlement',
  routeId,
  declaredBytes: 12,
  signal: creatorSettlementAbort.signal,
  cancellationMode: WEBGPU_RESOURCE_CANCELLATION_MODES.creatorSettlement,
  async create({ signal }) {
    assert.equal(index, 0, 'only the creator callback may run');
    creatorSettlementSignal = signal;
    const rejectWithCreatorIdentity = () => {
      const error = new DOMException('creator retained exact cancellation identity', 'AbortError');
      error.creatorFailureIdentity = 'chunk-1';
      return error;
    };
    if (signal.aborted) throw rejectWithCreatorIdentity();
    await new Promise((_, reject) => signal.addEventListener('abort', () => {
      reject(rejectWithCreatorIdentity());
    }, { once: true }));
  },
  dispose() {},
}));
creatorSettlementAbort.abort('all-report-bearing-waiters-left');
const creatorSettlementResults = await Promise.allSettled(creatorSettlementRequests);
assert.equal(creatorSettlementSignal.aborted, true);
assert.deepEqual(creatorSettlementResults.map(result => result.status), ['rejected', 'rejected']);
assert.equal(creatorSettlementResults[0].reason, creatorSettlementResults[1].reason);
assert.equal(creatorSettlementResults[1].reason.creatorFailureIdentity, 'chunk-1');

assert.equal(factory.snapshot().retention, 'uncapped-until-explicit-forget-flight');
assert.equal(factory.snapshot().flights.length, 8);
assert.equal(factory.forgetFlight(factory.snapshot().flights[0].flightId), true);

// The creator observed exactly the factory's Stop, not an independent error.
const callers = [new AbortController(), new AbortController()];
const stopped = callers.map(({ signal }, index) => factory.acquireOrCreate({
  resourceId: 'shared-stop', routeId: 'stop-' + index, declaredBytes: 4, signal,
  cancellationMode: WEBGPU_RESOURCE_CANCELLATION_MODES.creatorSettlement,
  async create({ signal }) { signal.throwIfAborted(); assert.fail('expected a cancelled flight'); },
  dispose() {},
}));
for (const [index, caller] of callers.entries()) caller.abort(new DOMException('Stop ' + index, 'AbortError'));
for (const [index, result] of (await Promise.allSettled(stopped)).entries()) {
  assert.ok(isResourceStop(result.reason, callers[index].signal));
  assert.equal(isResourceStop(result.reason, AbortSignal.abort()), false);
  assert.equal(isResourceStop(creatorSettlementResults[0].reason, creatorSettlementAbort.signal), false);
}

// A caller can arrive while the already-aborted creator is cleaning up.
{
  const gate = deferred(), started = deferred();
  const join = signal => factory.acquireOrCreate({
    signal, resourceId: 'late-stop', routeId: 'stop', declaredBytes: 4,
    cancellationMode: WEBGPU_RESOURCE_CANCELLATION_MODES.creatorSettlement,
    async create({ signal }) { started.resolve(); await gate.promise; signal.throwIfAborted(); },
    dispose() {},
  });
  const first = new AbortController(), second = new AbortController(), third = new AbortController();
  const a = join(first.signal);
  await started.promise;
  first.abort();
  const b = join(second.signal), c = join(third.signal);
  second.abort();
  gate.resolve();
  const [one, two, live] = await Promise.allSettled([a, b, c]);
  assert.ok(isResourceStop(one.reason, first.signal));
  assert.ok(isResourceStop(two.reason, second.signal));
  assert.equal(isResourceStop(live.reason, third.signal), false);
}

const lost = deferred();
const session = await kit.createWebGpuInferenceSession({
  sessionId: 'session-singleflight',
  device: { queue: {}, features: new Set(), limits: {}, lost: lost.promise },
  adapterName: 'test-adapter',
});
assert.equal(session.resourceFactory.snapshot().flights.length, 0);
const routeA = await session.registerRoute({ routeId: 'sharp' });
const routeB = await session.registerRoute({ routeId: 'sf3d' });
const sessionGate = deferred();
let sessionCreateCount = 0;
const routeRequestA = routeA.residency.acquireOrCreate({
  resourceId: 'session.weights', declaredBytes: 128,
  async create() { sessionCreateCount += 1; return sessionGate.promise; }, dispose() {},
});
const routeRequestB = routeB.residency.acquireOrCreate({
  resourceId: 'session.weights', declaredBytes: 128,
  async create() { sessionCreateCount += 1; return {}; }, dispose() {},
});
await Promise.resolve();
assert.equal(sessionCreateCount, 1);
assert.throws(() => session.unregisterRoute('sharp'), /resource creation|waiter.*settle/i);
assert.throws(() => session.close(), /resource creation|flight.*settle/i);
sessionGate.resolve({ label: 'session.weights' });
const [sessionLeaseA, sessionLeaseB] = await Promise.all([routeRequestA, routeRequestB]);
assert.equal(sessionLeaseA.resource, sessionLeaseB.resource);
sessionLeaseA.release();
sessionLeaseB.release();

const detachedCreatorGate = deferred();
const detachedCreatorAbort = new AbortController();
let detachedCreatorStarted = false;
const detachedCreator = routeB.residency.acquireOrCreate({
  resourceId: 'detached.creator', declaredBytes: 32, signal: detachedCreatorAbort.signal,
  async create() { detachedCreatorStarted = true; return detachedCreatorGate.promise; }, dispose() {},
});
await Promise.resolve();
assert.equal(detachedCreatorStarted, true, 'the detach-blocking case must cross creator dispatch before cancellation');
detachedCreatorAbort.abort('route-cancelled');
await assert.rejects(detachedCreator, /aborted|route-cancelled/i);
assert.throws(
  () => session.unregisterRoute(routeB.routeId),
  /resource creation|active flight|settle/i,
);
detachedCreatorGate.reject(new Error('creator settled after abort'));
await session.resourceFactory.drain();
assert.equal(session.unregisterRoute(routeB.routeId).status, 'detached');

const lossGate = deferred();
const lossRequest = routeA.residency.acquireOrCreate({
  resourceId: 'loss.weights', declaredBytes: 64,
  async create({ signal }) {
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('loss-aborted')), { once: true }));
    return lossGate.promise;
  },
  dispose() {},
});
lost.resolve({ reason: 'unknown', message: 'fixture loss' });
await session.deviceLost;
await assert.rejects(lossRequest, /device-lost|invalidated|loss-aborted/i);
assert.equal(session.resourceFactory.snapshot().status, 'invalidated');
assert.equal(session.resourceFactory.snapshot().activeFlightCount, 0);

console.log('resource single-flight contracts passed');
