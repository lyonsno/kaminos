import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  WEBGPU_BUFFER_USAGE,
  WEBGPU_MODEL_RESOURCE_CHUNK_ALLOCATION_PROVENANCE_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_PLAN_SCHEMA,
  WEBGPU_MODEL_RESOURCE_CHUNK_PLAN_VERIFICATION_SCHEMA,
  createWebGpuInferenceSession,
  defineWebGpuModelResourceChunkPlan,
  defineWebGpuModelResourceManifest,
  validateWebGpuModelResourceChunkPlan,
} from '../src/index.js';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate) {
  while (!predicate()) await new Promise(resolve => setImmediate(resolve));
}

function responseFor(bytes) {
  return new Response(bytes, {
    headers: {
      'content-length': String(bytes.byteLength),
      'content-type': 'application/octet-stream',
    },
  });
}

function deviceFixture(input = {}) {
  const buffers = [];
  const writes = [];
  const device = {
    queue: {
      async onSubmittedWorkDone() {},
      writeBuffer(buffer, bufferOffset, data, dataOffset = 0, size = undefined) {
        const view = data instanceof ArrayBuffer
          ? new Uint8Array(data)
          : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const byteLength = size ?? (view.byteLength - dataOffset);
        writes.push({
          buffer,
          bufferOffset,
          bytes: Uint8Array.from(view.subarray(dataOffset, dataOffset + byteLength)),
        });
        input.onWrite?.({ writes, write: writes.at(-1) });
      },
    },
    features: new Set(),
    limits: {},
    lost: new Promise(() => {}),
    createBuffer(descriptor) {
      const buffer = {
        descriptor,
        destroyCount: 0,
        destroy() { this.destroyCount += 1; },
      };
      buffers.push(buffer);
      return buffer;
    },
  };
  return { device, buffers, writes };
}

const bundle = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const chunkBytes = {
  'encoder-0': bundle.slice(0, 8),
  'encoder-1': bundle.slice(8, 16),
  'decoder-0': bundle.slice(16, 24),
  'decoder-1': bundle.slice(24, 32),
};

function manifestFor(tensorSuffix = 'weight') {
  return defineWebGpuModelResourceManifest({
    modelId: 'acme/chunked-browser-model',
    revision: 'revision-a',
    bundle: { byteLength: bundle.byteLength, sha256: sha256(bundle) },
    allocations: [
      {
        allocationId: 'encoder',
        byteOffset: 0,
        byteLength: 16,
        usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
        tensors: [{
          name: `encoder.${tensorSuffix}`,
          dtype: 'u32',
          shape: [4],
          byteOffset: 0,
          byteLength: 16,
        }],
      },
      {
        allocationId: 'decoder',
        byteOffset: 16,
        byteLength: 16,
        usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
        tensors: [{
          name: 'decoder.weight',
          dtype: 'u32',
          shape: [4],
          byteOffset: 0,
          byteLength: 16,
        }],
      },
    ],
  });
}

function planInput(manifest = manifestFor()) {
  return {
    planId: 'acme/chunked-browser-model:browser-f16-chunks',
    manifest,
    allocations: [
      {
        allocationId: 'encoder',
        chunks: [
          { chunkId: 'encoder-0', byteOffset: 0, byteLength: 8, sha256: sha256(chunkBytes['encoder-0']) },
          { chunkId: 'encoder-1', byteOffset: 8, byteLength: 8, sha256: sha256(chunkBytes['encoder-1']) },
        ],
      },
      {
        allocationId: 'decoder',
        chunks: [
          { chunkId: 'decoder-0', byteOffset: 0, byteLength: 8, sha256: sha256(chunkBytes['decoder-0']) },
          { chunkId: 'decoder-1', byteOffset: 8, byteLength: 8, sha256: sha256(chunkBytes['decoder-1']) },
        ],
      },
    ],
  };
}

const manifest = manifestFor();
const plan = defineWebGpuModelResourceChunkPlan(planInput(manifest));
assert.equal(plan.schema, WEBGPU_MODEL_RESOURCE_CHUNK_PLAN_SCHEMA);
assert.equal(plan.manifest, manifest);
assert.deepEqual(plan.chunkIds, ['encoder-0', 'encoder-1', 'decoder-0', 'decoder-1']);
assert.equal(plan.totalSourceByteLength, 32);
assert.equal(plan.largestChunkByteLength, 8);
assert.equal(Object.isFrozen(plan), true);

const sharedFixture = deviceFixture();
const sharedSession = await createWebGpuInferenceSession({ sessionId: 'chunk-owner-retirement', device: sharedFixture.device, adapterName: 'chunk-fixture' });
const creator = await sharedSession.registerRoute({ routeId: 'chunk-creator' });
const survivor = await sharedSession.registerRoute({ routeId: 'chunk-survivor' });
const sharedSources = Object.fromEntries(Object.entries(chunkBytes).map(([id, bytes]) => [id, new Blob([bytes])]));
const creatorLease = await creator.loadModelResourceChunksFromSources({ plan, sources: sharedSources });
const survivorLease = await survivor.loadModelResourceChunksFromSources({ plan, sources: sharedSources });
assert.strictEqual(creatorLease.allocations[0].buffer, survivorLease.allocations[0].buffer);
creatorLease.release();
sharedSession.unregisterRoute(creator.routeId);
assert.deepEqual(sharedFixture.buffers.map(buffer => buffer.destroyCount), [0, 0],
  'unregistering the creator must not destroy weights still leased by another route');
assert.equal(sharedSession.snapshot().residency.activeLeaseCount, 2);
survivorLease.release();
sharedSession.unregisterRoute(survivor.routeId);
sharedSession.close();
assert.deepEqual(sharedFixture.buffers.map(buffer => buffer.destroyCount), [1, 1],
  'final residency teardown must destroy each shared chunk allocation exactly once');
assert.equal(Object.isFrozen(plan.allocations[0].chunks), true);
assert.deepEqual(validateWebGpuModelResourceChunkPlan(plan), { ok: true, errors: [] });
assert.notEqual(plan.allocations[0].resourceId, manifest.allocations[0].resourceId);

// Reporting can fail after residency has issued allocation leases but before
// the caller receives the aggregate lease that normally releases them.
{
  const { device, writes } = deviceFixture();
  const session = await createWebGpuInferenceSession({ sessionId: 'chunk-report', device, adapterName: 'chunk-fixture' });
  const route = await session.registerRoute({ routeId: 'creator' });
  const partial = new Set();
  const input = { plan, sources: sharedSources,
    retainPartial(lease) { partial.add(lease); return () => partial.delete(lease); } };
  await assert.rejects(route.loadModelResourceChunksFromSources({ ...input, now() {
    if (writes.length === plan.chunkIds.length) throw Error('chunk report clock failed');
    return 0;
  } }), /chunk report clock failed/);
  assert.equal(session.snapshot().residency.activeLeaseCount, 2);
  assert.equal(partial.size, 2);
  for (const lease of partial) lease.release();
  partial.clear();
  assert.equal(session.snapshot().residency.activeLeaseCount, 0);
  const complete = await route.loadModelResourceChunksFromSources(input);
  assert.equal(partial.size, 0, 'only the aggregate lease should own a completed upload');
  complete.release();
  session.unregisterRoute(route.routeId);
  session.close();
}

const semanticVariant = defineWebGpuModelResourceChunkPlan(planInput(manifestFor('projection.weight')));
assert.notEqual(
  semanticVariant.identity,
  plan.identity,
  'chunk-plan identity must bind existing normalized allocation and tensor semantics',
);
const renamedChunkInput = planInput(manifest);
renamedChunkInput.allocations[0].chunks[0].chunkId = 'renamed-encoder-0';
const renamedChunkPlan = defineWebGpuModelResourceChunkPlan(renamedChunkInput);
assert.notEqual(
  renamedChunkPlan.identity,
  plan.identity,
  'chunk-plan identity must bind logical chunk ids used by source maps and reports',
);
assert.doesNotThrow(() => validateWebGpuModelResourceChunkPlan({
  ...plan,
  allocations: [
    { ...plan.allocations[0], chunks: [null] },
    plan.allocations[1],
  ],
}));
assert.equal(validateWebGpuModelResourceChunkPlan({
  ...plan,
  allocations: [
    { ...plan.allocations[0], chunks: [null] },
    plan.allocations[1],
  ],
}).ok, false);

const gapInput = planInput(manifest);
gapInput.allocations[0].chunks[1].byteOffset = 12;
assert.throws(
  () => defineWebGpuModelResourceChunkPlan(gapInput),
  /contiguous|coverage|offset/i,
);
const overlapInput = planInput(manifest);
overlapInput.allocations[0].chunks[1].byteOffset = 4;
assert.throws(
  () => defineWebGpuModelResourceChunkPlan(overlapInput),
  /contiguous|coverage|offset/i,
);
assert.throws(
  () => defineWebGpuModelResourceChunkPlan({ ...planInput(manifest), maxChunks: 4 }),
  /uncapped|maxChunks/i,
);

const fixture = deviceFixture();
const session = await createWebGpuInferenceSession({
  sessionId: 'chunk-plan-session',
  device: fixture.device,
  adapterName: 'fixture-adapter',
});
const sharp = await session.registerRoute({ routeId: 'sharp.chunk-plan' });
const sf3d = await session.registerRoute({ routeId: 'sf3d.chunk-plan' });
assert.equal(typeof sharp.loadModelResourceChunksFromSources, 'function');

const sources = Object.freeze(Object.fromEntries(
  plan.chunkIds.map(chunkId => [chunkId, `https://models.example/${chunkId}.bin`]),
));
const bytesByUrl = new Map(plan.chunkIds.map(chunkId => [sources[chunkId], chunkBytes[chunkId]]));
const gates = new Map(plan.chunkIds.map(chunkId => [sources[chunkId], deferred()]));
const fetchStarts = [];
const cacheEntries = new Map();
const cache = {
  cacheId: 'chunk-plan-cache',
  async get(key) { return cacheEntries.get(key)?.slice(0) || null; },
  async put(key, bytes) { cacheEntries.set(key, bytes.slice(0)); },
  async delete(key) { return cacheEntries.delete(key); },
};
const loading = sharp.loadModelResourceChunksFromSources({
  plan,
  sources,
  cache,
  async fetch(url) {
    fetchStarts.push(String(url));
    await gates.get(String(url)).promise;
    return responseFor(bytesByUrl.get(String(url)));
  },
});
const joinedLoading = sf3d.loadModelResourceChunksFromSources({
  plan,
  sources,
  cache,
  async fetch() { throw new Error('successful active-flight reuse must not fetch'); },
});
for (let index = 0; index < plan.chunkIds.length; index += 1) {
  await waitFor(() => fetchStarts.length === index + 1);
  assert.deepEqual(
    fetchStarts,
    plan.chunkIds.slice(0, index + 1).map(chunkId => sources[chunkId]),
    'chunk sources must be acquired strictly in declaration order',
  );
  gates.get(sources[plan.chunkIds[index]]).resolve();
}
const sharpLease = await loading;
const sf3dJoinedLease = await joinedLoading;
assert.equal(sharpLease.chunkReport.status, 'loaded');
assert.equal(sharpLease.verification.schema, WEBGPU_MODEL_RESOURCE_CHUNK_PLAN_VERIFICATION_SCHEMA);
assert.equal(sharpLease.chunkReport.allocations.length, 2);
assert.equal(sharpLease.chunkReport.sourceMemoryBound.largestChunkByteLength, 8);
assert.equal(sharpLease.chunkReport.sourceMemoryBound.authority, 'sequential-chunk-acquisition-declared-byte-length');
assert.deepEqual(fixture.writes.map(write => write.bufferOffset), [0, 8, 0, 8]);
assert.equal(Math.max(...fixture.writes.map(write => write.bytes.byteLength)), 8);
assert.deepEqual([...fixture.writes[0].bytes, ...fixture.writes[1].bytes], [...bundle.slice(0, 16)]);
assert.deepEqual([...fixture.writes[2].bytes, ...fixture.writes[3].bytes], [...bundle.slice(16, 32)]);
assert.equal(fixture.buffers.length, 2);
assert.deepEqual(
  sf3dJoinedLease.chunkReport.allocations.map(allocation => allocation.chunks.length),
  [2, 2],
  'a successful flight joiner must retain the creator chunk verification provenance',
);
assert.equal(
  sf3dJoinedLease.chunkReport.allocations[0].provenance.schema,
  WEBGPU_MODEL_RESOURCE_CHUNK_ALLOCATION_PROVENANCE_SCHEMA,
);
assert.equal(
  sf3dJoinedLease.chunkReport.allocations[0].provenance,
  sharpLease.chunkReport.allocations[0].provenance,
  'a successful flight joiner must reference the immutable creator provenance object',
);
assert.equal(Object.isFrozen(sf3dJoinedLease.chunkReport.allocations[0].provenance), true);
assert.equal(sf3dJoinedLease.release().status, 'released');

const sf3dLease = await sf3d.loadModelResourceChunksFromSources({
  plan,
  sources,
  cache,
  async fetch() { throw new Error('resident reuse must not fetch'); },
});
assert.equal(fixture.buffers.length, 2, 'a second route must reuse chunk-backed resident allocations');
assert.equal(sharpLease.tensors['encoder.weight'].buffer, sf3dLease.tensors['encoder.weight'].buffer);
assert.deepEqual(
  sf3dLease.chunkReport.allocations.map(allocation => allocation.chunks.length),
  [2, 2],
  'resident reuse must retain the chunk verification provenance that authorized publication',
);
assert.equal(
  sf3dLease.chunkReport.allocations[0].provenance,
  sharpLease.chunkReport.allocations[0].provenance,
  'resident reuse must reference the immutable provenance retained with the resident buffer',
);
assert.equal(sharpLease.release().status, 'released');
assert.equal(sf3dLease.release().status, 'released');

for (const allocation of plan.allocations) {
  assert.equal(session.residency.evict(allocation.resourceId).status, 'evicted');
}
const warm = await sharp.loadModelResourceChunksFromSources({
  plan,
  sources,
  cache,
  async fetch() { throw new Error('verified chunk cache hit must not fetch'); },
});
assert.equal(
  warm.chunkReport.allocations.every(allocation => (
    allocation.chunks.every(chunk => chunk.acquisitionReport.cache.status === 'hit')
  )),
  true,
);
assert.equal(fixture.buffers.length, 4);
assert.equal(warm.release().status, 'released');

const corruptCacheKey = warm.chunkReport.allocations[0].chunks[1].acquisitionReport.cache.key;
cacheEntries.set(corruptCacheKey, Uint8Array.from({ length: 8 }, () => 0xff).buffer);
for (const allocation of plan.allocations) {
  assert.equal(session.residency.evict(allocation.resourceId).status, 'evicted');
}
const recoveryFetches = [];
const recovered = await sharp.loadModelResourceChunksFromSources({
  plan,
  sources,
  cache,
  async fetch(url) {
    recoveryFetches.push(String(url));
    return responseFor(bytesByUrl.get(String(url)));
  },
});
assert.deepEqual(recoveryFetches, [sources['encoder-1']]);
assert.equal(
  recovered.chunkReport.allocations[0].chunks[1].acquisitionReport.cache.status,
  'rejected-refetched-stored',
);
assert.equal(recovered.release().status, 'released');

const physicalManifest = defineWebGpuModelResourceManifest({
  modelId: manifest.modelId,
  revision: manifest.revision,
  bundle: manifest.bundle,
  resourceSharing: { policy: 'content-addressed-physical-dedupe' },
  allocations: manifest.allocations,
});
const physicalPlanInputA = planInput(physicalManifest);
physicalPlanInputA.planId = 'physical-plan-a';
const physicalPlanInputB = planInput(physicalManifest);
physicalPlanInputB.planId = 'physical-plan-b';
const physicalPlanA = defineWebGpuModelResourceChunkPlan(physicalPlanInputA);
const physicalPlanB = defineWebGpuModelResourceChunkPlan(physicalPlanInputB);
assert.notEqual(physicalPlanA.identity, physicalPlanB.identity);
assert.deepEqual(
  physicalPlanA.allocations.map(allocation => allocation.resourceId),
  physicalPlanB.allocations.map(allocation => allocation.resourceId),
);
const physicalA = await sharp.loadModelResourceChunksFromSources({
  plan: physicalPlanA,
  sources,
  cache,
  async fetch() { throw new Error('physical plan must use the verified chunk cache'); },
});
const physicalB = await sf3d.loadModelResourceChunksFromSources({
  plan: physicalPlanB,
  sources,
  cache,
  async fetch() { throw new Error('physical resident reuse must not fetch'); },
});
assert.equal(physicalA.tensors['encoder.weight'].buffer, physicalB.tensors['encoder.weight'].buffer);
assert.equal(physicalA.release().status, 'released');
assert.equal(physicalB.release().status, 'released');
session.unregisterRoute(sharp.routeId);
session.unregisterRoute(sf3d.routeId);
session.close();

const failureFixture = deviceFixture();
const failureSession = await createWebGpuInferenceSession({
  sessionId: 'chunk-plan-failure',
  device: failureFixture.device,
  adapterName: 'fixture-adapter',
});
const failureRoute = await failureSession.registerRoute({ routeId: 'chunk-plan-failure-route' });
const joinedFailureRoute = await failureSession.registerRoute({ routeId: 'chunk-plan-joined-failure-route' });

await assert.rejects(
  () => failureRoute.loadModelResourceChunksFromSources({
    plan,
    sources: {
      'encoder-0': new Blob([chunkBytes['encoder-0']]),
      'encoder-1': {},
      'decoder-0': new Blob([chunkBytes['decoder-0']]),
      'decoder-1': new Blob([chunkBytes['decoder-1']]),
    },
  }),
  /source.*URL|Request|Response|Blob|ArrayBuffer|typed array/i,
);
assert.equal(failureFixture.buffers.length, 0, 'all chunk source classes must be validated before GPU work');

await assert.rejects(
  () => failureRoute.loadModelResourceChunksFromSources({
    plan,
    sources: { ...chunkBytes },
  }),
  /multi-chunk.*mutable|mutable.*Blob|immutable.*Blob/i,
);
assert.equal(failureFixture.buffers.length, 0, 'mutable multi-chunk sources must fail before GPU work');

const corrupt = Uint8Array.from(chunkBytes['encoder-1']);
corrupt[0] ^= 0xff;
await assert.rejects(
  () => failureRoute.loadModelResourceChunksFromSources({
    plan,
    sources: {
      'encoder-0': new Blob([chunkBytes['encoder-0']]),
      'encoder-1': new Blob([corrupt]),
      'decoder-0': new Blob([chunkBytes['decoder-0']]),
      'decoder-1': new Blob([chunkBytes['decoder-1']]),
    },
  }),
  error => {
    assert.equal(error.chunkReport.status, 'failed');
    assert.equal(error.chunkReport.failedAllocationId, 'encoder');
    assert.equal(error.chunkReport.failedChunkId, 'encoder-1');
    assert.equal(error.chunkReport.failedAllocation.status, 'failed-before-publication');
    assert.deepEqual(
      error.chunkReport.failedAllocation.chunks.map(chunk => chunk.chunkId),
      ['encoder-0'],
      'a failed allocation must retain every trustworthy prior chunk acquisition report',
    );
    return true;
  },
);
assert.equal(failureFixture.buffers.length, 1);
assert.equal(failureFixture.buffers[0].destroyCount, 1, 'failed allocation buffer must be destroyed before publication');
assert.equal(failureSession.residency.snapshot().activeLeaseCount, 0);

const joinedCorruptSources = {
  'encoder-0': new Blob([chunkBytes['encoder-0']]),
  'encoder-1': new Blob([corrupt]),
  'decoder-0': new Blob([chunkBytes['decoder-0']]),
  'decoder-1': new Blob([chunkBytes['decoder-1']]),
};
const joinedFailures = await Promise.allSettled([
  failureRoute.loadModelResourceChunksFromSources({ plan, sources: joinedCorruptSources }),
  joinedFailureRoute.loadModelResourceChunksFromSources({ plan, sources: joinedCorruptSources }),
]);
assert.deepEqual(joinedFailures.map(result => result.status), ['rejected', 'rejected']);
assert.deepEqual(
  joinedFailures.map(result => result.reason.chunkReport.failedChunkId),
  ['encoder-1', 'encoder-1'],
  'every waiter on a failed allocation flight must receive the exact creator chunk failure identity',
);
assert.deepEqual(
  joinedFailures.map(result => result.reason.chunkReport.failedAllocation.chunks.length),
  [1, 1],
  'every failed-flight waiter must retain the creator partial allocation report',
);

const stalled = deferred();
const secondStarted = deferred();
const controller = new AbortController();
const canceledCreator = failureRoute.loadModelResourceChunksFromSources({
  plan,
  sources,
  signal: controller.signal,
  async fetch(url) {
    if (String(url) === sources['encoder-0']) return responseFor(chunkBytes['encoder-0']);
    secondStarted.resolve();
    await stalled.promise;
    return responseFor(bytesByUrl.get(String(url)));
  },
});
const canceledJoiner = joinedFailureRoute.loadModelResourceChunksFromSources({
  plan,
  sources,
  signal: controller.signal,
  async fetch() { throw new Error('joined canceled waiter must not fetch'); },
});
await secondStarted.promise;
controller.abort('cancel-chunk-plan');
const canceledResults = await Promise.allSettled([canceledCreator, canceledJoiner]);
assert.deepEqual(canceledResults.map(result => result.status), ['rejected', 'rejected']);
assert.deepEqual(
  canceledResults.map(result => result.reason.chunkReport.routeId),
  [failureRoute.routeId, joinedFailureRoute.routeId],
  'shared creator failure identity must still produce caller-specific immutable reports',
);
for (const result of canceledResults) {
  assert.equal(result.reason.name, 'AbortError');
  assert.equal(result.reason.chunkReport.status, 'canceled');
  assert.equal(result.reason.chunkReport.failedChunkId, 'encoder-1');
  assert.deepEqual(
    result.reason.chunkReport.failedAllocation.chunks.map(chunk => chunk.chunkId),
    ['encoder-0'],
    'every canceled waiter must retain the creator failed-chunk and partial verified-chunk identity',
  );
}
assert.equal(failureFixture.buffers.at(-1).destroyCount, 1);
assert.equal(failureSession.residency.snapshot().activeLeaseCount, 0);

let postWriteAbortController;
const postWriteAbortFixture = deviceFixture({
  onWrite({ writes }) {
    if (writes.length === 2) postWriteAbortController.abort('cancel-after-final-verified-write');
  },
});
const postWriteAbortSession = await createWebGpuInferenceSession({
  sessionId: 'chunk-plan-post-write-abort',
  device: postWriteAbortFixture.device,
  adapterName: 'fixture-adapter',
});
const postWriteAbortCreatorRoute = await postWriteAbortSession.registerRoute({
  routeId: 'chunk-plan-post-write-creator',
});
const postWriteAbortJoinerRoute = await postWriteAbortSession.registerRoute({
  routeId: 'chunk-plan-post-write-joiner',
});
postWriteAbortController = new AbortController();
const postWriteAbortSources = Object.fromEntries(
  plan.chunkIds.map(chunkId => [chunkId, new Blob([chunkBytes[chunkId]])]),
);
const postWriteAbortResults = await Promise.allSettled([
  postWriteAbortCreatorRoute.loadModelResourceChunksFromSources({
    plan,
    sources: postWriteAbortSources,
    signal: postWriteAbortController.signal,
  }),
  postWriteAbortJoinerRoute.loadModelResourceChunksFromSources({
    plan,
    sources: postWriteAbortSources,
    signal: postWriteAbortController.signal,
  }),
]);
assert.deepEqual(postWriteAbortResults.map(result => result.status), ['rejected', 'rejected']);
assert.deepEqual(postWriteAbortResults.map(result => result.reason.name), ['AbortError', 'AbortError']);
assert.deepEqual(
  postWriteAbortResults.map(result => result.reason.chunkReport.failedChunkId),
  [null, null],
  'post-write cancellation must not mislabel the final verified chunk as failed',
);
assert.deepEqual(
  postWriteAbortResults.map(result => result.reason.chunkReport.routeId),
  [postWriteAbortCreatorRoute.routeId, postWriteAbortJoinerRoute.routeId],
);
assert.deepEqual(
  postWriteAbortResults.map(result => (
    result.reason.chunkReport.failedAllocation.chunks.map(chunk => chunk.chunkId)
  )),
  [
    ['encoder-0', 'encoder-1'],
    ['encoder-0', 'encoder-1'],
  ],
  'every post-write canceled waiter must retain the creator complete trustworthy chunk evidence',
);
assert.equal(postWriteAbortFixture.buffers.length, 1);
assert.equal(postWriteAbortFixture.buffers[0].destroyCount, 1);
assert.equal(postWriteAbortSession.residency.snapshot().activeLeaseCount, 0);
await postWriteAbortSession.drain();
postWriteAbortSession.unregisterRoute(postWriteAbortCreatorRoute.routeId);
postWriteAbortSession.unregisterRoute(postWriteAbortJoinerRoute.routeId);
postWriteAbortSession.close();

const singleBytes = bundle.slice(0, 16);
const singleManifest = defineWebGpuModelResourceManifest({
  modelId: manifest.modelId,
  revision: manifest.revision,
  bundle: { byteLength: singleBytes.byteLength, sha256: sha256(singleBytes) },
  allocations: [{
    allocationId: 'single',
    byteOffset: 0,
    byteLength: singleBytes.byteLength,
    usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
    tensors: [{
      name: 'single.weight',
      dtype: 'u32',
      shape: [4],
      byteOffset: 0,
      byteLength: singleBytes.byteLength,
    }],
  }],
});
const singlePlan = defineWebGpuModelResourceChunkPlan({
  planId: 'single-chunk-plan',
  manifest: singleManifest,
  allocations: [{
    allocationId: 'single',
    chunks: [{
      chunkId: 'single-0',
      byteOffset: 0,
      byteLength: singleBytes.byteLength,
      sha256: sha256(singleBytes),
    }],
  }],
});
const mutableSingleSource = Uint8Array.from(singleBytes);
const singleLoad = failureRoute.loadModelResourceChunksFromSources({
  plan: singlePlan,
  sources: { 'single-0': mutableSingleSource },
});
mutableSingleSource.fill(0xff);
const singleLease = await singleLoad;
assert.equal(singleLease.chunkReport.status, 'loaded');
assert.equal(singleLease.release().status, 'released');

await failureSession.drain();
failureSession.unregisterRoute(failureRoute.routeId);
failureSession.unregisterRoute(joinedFailureRoute.routeId);
failureSession.close();

const fetchOptionsFixture = deviceFixture();
const fetchOptionsSession = await createWebGpuInferenceSession({
  sessionId: 'chunk-plan-fetch-options',
  device: fetchOptionsFixture.device,
  adapterName: 'fixture-adapter',
});
const fetchOptionsRoute = await fetchOptionsSession.registerRoute({
  routeId: 'chunk-plan-fetch-options-route',
});
const directFetchStarted = deferred();
const directFetchRelease = deferred();
const directFetchOptions = {
  headers: new Headers({ authorization: 'direct-admitted' }),
  custom: {},
};
const observedDirectAuthorizations = [];
const observedDirectRouting = [];
const observedDirectTopLevelRouting = [];
const observedDirectNullPrototypes = [];
const observedDirectRequestMethods = [];
const directSources = Object.freeze(Object.fromEntries(
  plan.chunkIds.map(chunkId => [chunkId, `https://models.example/direct-${chunkId}.bin`]),
));
const directBytesByUrl = new Map(
  plan.chunkIds.map(chunkId => [directSources[chunkId], chunkBytes[chunkId]]),
);
const originalRoutingDescriptor = Object.getOwnPropertyDescriptor(Object.prototype, 'routing');
const originalMethodDescriptor = Object.getOwnPropertyDescriptor(Object.prototype, 'method');
let directLease;
try {
  const directLoad = fetchOptionsRoute.loadModelResourceChunksFromSources({
    plan,
    sources: directSources,
    fetchOptions: directFetchOptions,
    async fetch(url, options) {
      observedDirectAuthorizations.push(new Headers(options.headers).get('authorization'));
      observedDirectRouting.push(options.custom.routing ?? null);
      observedDirectTopLevelRouting.push(options.routing ?? null);
      observedDirectNullPrototypes.push(Object.getPrototypeOf(options) === null);
      observedDirectRequestMethods.push(new Request(url, options).method);
      if (url === directSources['encoder-0']) {
        directFetchStarted.resolve();
        await directFetchRelease.promise;
        options.headers.authorization = 'direct-mutated-by-first-fetch';
        Object.defineProperty(Object.prototype, 'routing', {
          value: 'direct-mutated-by-first-fetch-prototype',
          configurable: true,
          writable: true,
        });
        Object.defineProperty(Object.prototype, 'method', {
          value: 'POST',
          configurable: true,
          writable: true,
        });
      }
      return responseFor(directBytesByUrl.get(url));
    },
  });
  await directFetchStarted.promise;
  directFetchOptions.headers.set('authorization', 'direct-mutated-after-admission');
  Object.defineProperty(Object.prototype, 'routing', {
    value: 'direct-mutated-after-admission-prototype',
    configurable: true,
    writable: true,
  });
  Object.defineProperty(Object.prototype, 'method', {
    value: 'POST',
    configurable: true,
    writable: true,
  });
  directFetchRelease.resolve();
  directLease = await directLoad;
} finally {
  directFetchRelease.resolve();
  if (originalRoutingDescriptor) {
    Object.defineProperty(Object.prototype, 'routing', originalRoutingDescriptor);
  } else {
    delete Object.prototype.routing;
  }
  if (originalMethodDescriptor) {
    Object.defineProperty(Object.prototype, 'method', originalMethodDescriptor);
  } else {
    delete Object.prototype.method;
  }
}
assert.deepEqual(
  observedDirectAuthorizations,
  ['direct-admitted', 'direct-admitted', 'direct-admitted', 'direct-admitted'],
  'direct chunk loading must snapshot at admission and materialize independently per fetch',
);
assert.deepEqual(
  observedDirectRouting,
  [null, null, null, null],
  'direct chunk loading must sever inherited prototype authority for every fetch',
);
assert.deepEqual(
  observedDirectTopLevelRouting,
  [null, null, null, null],
  'direct chunk loading must sever inherited authority on the final RequestInit wrapper',
);
assert.deepEqual(
  observedDirectNullPrototypes,
  [true, true, true, true],
  'direct chunk loading must materialize every final RequestInit with a null prototype',
);
assert.deepEqual(
  observedDirectRequestMethods,
  ['GET', 'GET', 'GET', 'GET'],
  'direct chunk loading must prevent Request from consuming inherited init members',
);
const buffersBeforeNestedArray = fetchOptionsFixture.buffers.length;
let nestedArrayFetchCount = 0;
await assert.rejects(
  () => fetchOptionsRoute.loadModelResourceChunksFromSources({
    plan,
    sources: directSources,
    fetchOptions: { custom: [] },
    async fetch() {
      nestedArrayFetchCount += 1;
      throw new Error('nested-array rejection must precede fetch');
    },
  }),
  /fetchOptions.*arrays.*headers|arrays.*fetchOptions\.headers/i,
);
assert.equal(nestedArrayFetchCount, 0);
assert.equal(fetchOptionsFixture.buffers.length, buffersBeforeNestedArray);
assert.equal(directLease.release().status, 'released');
fetchOptionsSession.unregisterRoute(fetchOptionsRoute.routeId);
fetchOptionsSession.close();

console.log('model resource chunk plan contracts passed');
