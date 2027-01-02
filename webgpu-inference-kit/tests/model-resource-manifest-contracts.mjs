import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as kit from '../src/index.js';

assert.equal(typeof kit.defineWebGpuModelResourceManifest, 'function');
assert.equal(typeof kit.validateWebGpuModelResourceManifest, 'function');
assert.equal(typeof kit.verifyWebGpuModelResourceBundle, 'function');
assert.equal(typeof kit.loadWebGpuModelResources, 'function');
assert.equal(typeof kit.prepareWebGpuModelResourceBundle, 'function');
assert.equal(Object.isFrozen(kit.WEBGPU_MODEL_RESOURCE_SHARING_POLICIES), true);

const {
  WEBGPU_BUFFER_USAGE,
  createWebGpuResourceFactory,
  createWebGpuResourceResidency,
  defineWebGpuModelResourceManifest,
  loadWebGpuModelResources,
  prepareWebGpuModelResourceBundle,
  validateWebGpuModelResourceManifest,
  verifyWebGpuModelResourceBundle,
} = kit;

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value != null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function withRecomputedSemanticIds(manifest) {
  const allocations = manifest.allocations.map(allocation => {
    const semanticIdentity = canonicalJson({
      modelId: manifest.modelId,
      revision: manifest.revision,
      manifestMetadata: manifest.metadata,
      allocationId: allocation.allocationId,
      allocationMetadata: allocation.metadata,
      tensors: allocation.tensors,
    });
    const semanticResourceId = `${allocation.physicalResourceId}:semantic:${encodeURIComponent(semanticIdentity)}`;
    return {
      ...allocation,
      semanticResourceId,
      resourceId: manifest.resourceSharing.policy === 'content-addressed-physical-dedupe'
        ? allocation.physicalResourceId
        : semanticResourceId,
    };
  });
  return { ...manifest, allocations };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function manifestFor(bytes, overrides = {}) {
  return defineWebGpuModelResourceManifest({
    modelId: 'acme/vision-model',
    revision: '0123456789abcdef',
    bundle: {
      byteLength: bytes.byteLength,
      sha256: sha256(bytes),
    },
    allocations: [
      {
        allocationId: 'encoder',
        byteOffset: 0,
        byteLength: 16,
        usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
        tensors: [
          { name: 'encoder.weight', dtype: 'f32', shape: [2], byteOffset: 0, byteLength: 8 },
          { name: 'encoder.bias', dtype: 'f32', shape: [2], byteOffset: 8, byteLength: 8 },
        ],
      },
      {
        allocationId: 'decoder',
        byteOffset: 16,
        byteLength: 16,
        usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
        tensors: [
          { name: 'decoder.weight', dtype: 'f16', shape: [4], byteOffset: 0, byteLength: 8 },
          { name: 'decoder.bias', dtype: 'u32', shape: [2], byteOffset: 8, byteLength: 8 },
        ],
      },
    ],
    ...overrides,
  });
}

function runtimeFixture(options = {}) {
  const created = [];
  const writes = [];
  return {
    created,
    writes,
    createBuffer(descriptor) {
      if (options.failLabel && descriptor.label.includes(options.failLabel)) {
        throw new Error(`fixture allocation failed for ${descriptor.label}`);
      }
      const buffer = {
        descriptor: { ...descriptor },
        destroyed: false,
        destroy() { this.destroyed = true; },
      };
      created.push(buffer);
      return buffer;
    },
    writeBuffer(buffer, data, offset = 0) {
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      writes.push({ buffer, offset, bytes: Uint8Array.from(bytes) });
    },
  };
}

function routeFixture({ routeId, runtime, residency, factory }) {
  return {
    routeId,
    runtime,
    residency: {
      acquireOrCreate(input) {
        return factory.acquireOrCreate({ ...input, routeId });
      },
      snapshot() { return residency.routeSnapshot(routeId); },
    },
  };
}

const bundle = Uint8Array.from({ length: 32 }, (_, index) => index);
const manifest = manifestFor(bundle);
assert.equal(manifest.schema, 'kaminos.webgpu-model-resource-manifest.v1');
assert.equal(manifest.identity, `acme/vision-model@0123456789abcdef#sha256:${sha256(bundle)}`);
assert.equal(manifest.allocations.length, 2);
assert.equal(manifest.resourceSharing.policy, 'semantic-identity');
assert.match(manifest.allocations[0].physicalResourceId, new RegExp(`sha256:${sha256(bundle)}:0:16:${WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst}$`));
assert.equal(manifest.allocations[0].resourceId, manifest.allocations[0].semanticResourceId);
assert.notEqual(manifest.allocations[0].resourceId, manifest.allocations[0].physicalResourceId);
assert.equal(Object.isFrozen(manifest), true);
assert.equal(Object.isFrozen(manifest.allocations), true);
assert.equal(Object.isFrozen(manifest.allocations[0].tensors[0].shape), true);
assert.throws(() => { manifest.allocations.push({}); }, /read only|not extensible|object is not extensible/i);
assert.deepEqual(validateWebGpuModelResourceManifest(manifest), { ok: true, errors: [] });

const priorPhysicalOnlyManifest = {
  ...manifest,
  schema: 'kaminos.webgpu-model-resource-manifest.v0',
  resourceSharing: undefined,
  allocations: manifest.allocations.map(allocation => {
    const { physicalResourceId, semanticResourceId, ...priorAllocation } = allocation;
    return { ...priorAllocation, resourceId: physicalResourceId };
  }),
};
assert.deepEqual(validateWebGpuModelResourceManifest(priorPhysicalOnlyManifest), {
  ok: false,
  errors: [
    'schema kaminos.webgpu-model-resource-manifest.v0 is an unsupported prior physical-only manifest; regenerate it as kaminos.webgpu-model-resource-manifest.v1 and choose resourceSharing policy explicitly',
  ],
});

const verification = await verifyWebGpuModelResourceBundle(manifest, bundle);
assert.deepEqual(verification, {
  schema: 'kaminos.webgpu-model-resource-bundle-verification.v0',
  status: 'verified',
  algorithm: 'SHA-256',
  expectedByteLength: 32,
  effectiveByteLength: 32,
  expectedSha256: sha256(bundle),
  effectiveSha256: sha256(bundle),
  byteCustody: 'loader-owned-snapshot-before-verification',
});
assert.equal(Object.isFrozen(verification), true);

const copiedSource = Uint8Array.from(bundle);
const copiedBundle = await prepareWebGpuModelResourceBundle(manifest, copiedSource);
assert.equal(copiedBundle.schema, 'kaminos.webgpu-model-resource-bundle-custody.v0');
assert.equal(copiedBundle.identity, manifest.identity);
assert.equal(copiedBundle.ownership, 'copy');
assert.equal(copiedBundle.byteLength, bundle.byteLength);
assert.equal(copiedBundle.verification.byteCustody, 'loader-owned-copy-before-verification');
assert.equal(Object.isFrozen(copiedBundle), true);
assert.equal(Object.hasOwn(copiedBundle, 'bytes'), false, 'owned bytes must not be publicly mutable');
copiedSource.fill(0xff);
const copiedResidency = createWebGpuResourceResidency({ sessionId: 'copied-custody' });
const copiedRuntime = runtimeFixture();
const copiedModel = await loadWebGpuModelResources({
  manifest,
  bundle: copiedBundle,
  route: routeFixture({
    routeId: 'copied-custody-route',
    runtime: copiedRuntime,
    residency: copiedResidency,
    factory: createWebGpuResourceFactory({ sessionId: 'copied-custody', residency: copiedResidency }),
  }),
});
assert.deepEqual(
  copiedRuntime.writes.map(write => [...write.bytes]),
  [[...bundle.subarray(0, 16)], [...bundle.subarray(16, 32)]],
);
copiedModel.release();

const transferSource = Uint8Array.from(bundle).buffer;
const transferredBundle = await prepareWebGpuModelResourceBundle(manifest, transferSource, {
  ownership: 'transfer',
  byteCustody: 'caller-forged-label',
});
assert.equal(transferSource.byteLength, 0, 'transfer custody must detach caller ArrayBuffer');
assert.equal(transferredBundle.ownership, 'transfer');
assert.equal(transferredBundle.verification.byteCustody, 'loader-owned-transfer-before-verification');

const custodyResidency = createWebGpuResourceResidency({ sessionId: 'custody' });
const custodyRuntime = runtimeFixture();
const custodyRoute = routeFixture({
  routeId: 'custody-route',
  runtime: custodyRuntime,
  residency: custodyResidency,
  factory: createWebGpuResourceFactory({ sessionId: 'custody', residency: custodyResidency }),
});
const custodyModel = await loadWebGpuModelResources({ manifest, bundle: transferredBundle, route: custodyRoute });
assert.deepEqual(
  custodyRuntime.writes.map(write => [...write.bytes]),
  [[...bundle.subarray(0, 16)], [...bundle.subarray(16, 32)]],
);
custodyModel.release();
assert.equal(transferredBundle.release().status, 'released');
assert.equal(transferredBundle.release().status, 'already-released');
await assert.rejects(
  () => loadWebGpuModelResources({ manifest, bundle: transferredBundle, route: custodyRoute }),
  /bundle custody.*released/i,
);

const counterfeitRuntime = runtimeFixture();
await assert.rejects(
  () => loadWebGpuModelResources({
    manifest,
    bundle: {
      schema: 'kaminos.webgpu-model-resource-bundle-custody.v0',
      identity: manifest.identity,
      ownership: 'transfer',
      byteLength: bundle.byteLength,
      verification,
    },
    route: { routeId: 'counterfeit', runtime: counterfeitRuntime, residency: { acquireOrCreate() {} } },
  }),
  /authentic|module-issued|bundle custody/i,
);
assert.equal(counterfeitRuntime.created.length, 0);

const foreignManifest = manifestFor(bundle, { revision: 'foreign-revision' });
const foreignPrepared = await prepareWebGpuModelResourceBundle(foreignManifest, bundle);
await assert.rejects(
  () => loadWebGpuModelResources({ manifest, bundle: foreignPrepared, route: custodyRoute }),
  /manifest identity|prepared.*identity/i,
);
foreignPrepared.release();

const layoutPrepared = await prepareWebGpuModelResourceBundle(manifest, bundle);
const sameIdentityDifferentLayout = {
  ...manifest,
  allocations: [...manifest.allocations].reverse(),
};
assert.deepEqual(validateWebGpuModelResourceManifest(sameIdentityDifferentLayout), { ok: true, errors: [] });
await assert.rejects(
  () => loadWebGpuModelResources({ manifest: sameIdentityDifferentLayout, bundle: layoutPrepared, route: custodyRoute }),
  /manifest content|manifest fingerprint|prepared.*manifest/i,
);
layoutPrepared.release();

await assert.rejects(
  () => prepareWebGpuModelResourceBundle(manifest, Uint8Array.from(bundle), { ownership: 'transfer' }),
  /transfer.*ArrayBuffer/i,
);
await assert.rejects(
  () => prepareWebGpuModelResourceBundle(manifest, Uint8Array.from(bundle).buffer, { ownership: 'borrowed' }),
  /ownership.*copy or transfer/i,
);
copiedBundle.release();

const wrongLengthRuntime = runtimeFixture();
await assert.rejects(
  () => loadWebGpuModelResources({
    manifest,
    bundle: bundle.subarray(0, 28),
    route: { routeId: 'wrong-length', runtime: wrongLengthRuntime, residency: { acquireOrCreate() {} } },
  }),
  /bundle byteLength 28.*expected 32/i,
);
assert.equal(wrongLengthRuntime.created.length, 0, 'length mismatch must fail before GPU allocation');

const wrongHash = Uint8Array.from(bundle);
wrongHash[0] ^= 0xff;
const wrongHashRuntime = runtimeFixture();
await assert.rejects(
  () => loadWebGpuModelResources({
    manifest,
    bundle: wrongHash,
    route: { routeId: 'wrong-hash', runtime: wrongHashRuntime, residency: { acquireOrCreate() {} } },
  }),
  /bundle SHA-256 .* does not match expected/i,
);
assert.equal(wrongHashRuntime.created.length, 0, 'hash mismatch must fail before GPU allocation');

assert.equal(validateWebGpuModelResourceManifest({ ...manifest, allocations: [manifest.allocations[0], { ...manifest.allocations[1], allocationId: 'encoder' }] }).ok, false);
assert.match(
  validateWebGpuModelResourceManifest({ ...manifest, allocations: [{ ...manifest.allocations[0], byteOffset: 4 }, manifest.allocations[1]] }).errors.join('\n'),
  /allocation ranges.*overlap/i,
);
assert.match(
  validateWebGpuModelResourceManifest({ ...manifest, allocations: [{ ...manifest.allocations[0], byteLength: 36 }] }).errors.join('\n'),
  /outside bundle|exceeds bundle/i,
);
assert.match(
  validateWebGpuModelResourceManifest({
    ...manifest,
    allocations: [{
      ...manifest.allocations[0],
      tensors: [manifest.allocations[0].tensors[0], { ...manifest.allocations[0].tensors[1], name: 'encoder.weight' }],
    }],
  }).errors.join('\n'),
  /duplicate tensor name/i,
);
assert.match(
  validateWebGpuModelResourceManifest({
    ...manifest,
    allocations: [{
      ...manifest.allocations[0],
      tensors: [manifest.allocations[0].tensors[0], { ...manifest.allocations[0].tensors[1], byteOffset: 4 }],
    }],
  }).errors.join('\n'),
  /tensor ranges.*overlap/i,
);

const residency = createWebGpuResourceResidency({ sessionId: 'models' });
const factory = createWebGpuResourceFactory({ sessionId: 'models', residency });
const runtimeA = runtimeFixture();
const runtimeB = runtimeFixture();
const routeA = routeFixture({ routeId: 'sharp', runtime: runtimeA, residency, factory });
const routeB = routeFixture({ routeId: 'sf3d', runtime: runtimeB, residency, factory });
const [modelA, modelB] = await Promise.all([
  loadWebGpuModelResources({ manifest, bundle, route: routeA }),
  loadWebGpuModelResources({ manifest, bundle, route: routeB }),
]);

assert.equal(runtimeA.created.length + runtimeB.created.length, 2, 'each allocation uploads exactly once');
assert.equal(runtimeA.writes.length + runtimeB.writes.length, 2);
assert.equal(modelA.schema, 'kaminos.webgpu-model-resource-lease.v0');
assert.equal(modelA.identity, manifest.identity);
assert.equal(modelA.verification.status, 'verified');
assert.equal(modelA.allocations.length, 2);
assert.equal(modelA.allocations[0].buffer, modelB.allocations[0].buffer);
assert.equal(modelA.allocations[1].buffer, modelB.allocations[1].buffer);
assert.notEqual(modelA.allocations[0].leaseId, modelB.allocations[0].leaseId);
assert.equal(modelA.tensors['encoder.bias'].buffer, modelA.allocations[0].buffer);
assert.equal(modelA.tensors['encoder.bias'].bufferOffset, 8);
assert.equal(modelA.tensors['encoder.bias'].byteLength, 8);
assert.deepEqual(modelA.tensors['encoder.bias'].shape, [2]);
assert.deepEqual(modelA.tensors['encoder.bias'].strides, [1]);
assert.equal(modelA.tensors['encoder.bias'].ownsBuffer, false);
assert.equal(residency.snapshot().activeLeaseCount, 4);
assert.equal(modelA.release().status, 'released');
assert.equal(modelA.release().status, 'already-released');
assert.equal(residency.snapshot().activeLeaseCount, 2);
assert.equal(modelB.release().status, 'released');
assert.equal(residency.snapshot().activeLeaseCount, 0);
assert.equal(residency.snapshot().evictionCandidates.length, 2);

// A failed allocation remains live. Its siblings must not be released again,
// even if the session is invalidated before the next attempt.
async function checkReleaseRetry(load, invalidate) {
  const sessionId = 'retry-release';
  const ledger = createWebGpuResourceResidency({ sessionId });
  const route = routeFixture({ routeId: 'retry', runtime: runtimeFixture(), residency: ledger,
    factory: createWebGpuResourceFactory({ sessionId, residency: ledger }) });
  const acquire = route.residency.acquireOrCreate;
  const calls = [];
  let busy = true;
  route.residency.acquireOrCreate = async input => {
    const lease = await acquire(input);
    return { ...lease, release() {
      calls.push(lease.leaseId);
      if (busy && input.metadata.allocationId === 'decoder') {
        return { status: 'release-failed', failures: [{ message: 'busy' }] };
      }
      return lease.release();
    } };
  };
  const model = await load(route);
  const [encoder, decoder] = model.allocations;
  const failed = model.release();
  assert.equal(failed.status, 'release-failed');
  assert.equal(failed.identity, model.identity);
  assert.equal(failed.routeId, route.routeId);
  assert.equal(failed.releasedLeaseCount, 1);
  assert.deepEqual(failed.failures, [{ resourceId: decoder.resourceId, message: 'busy' }]);
  assert.equal(ledger.snapshot().activeLeaseCount, 1);
  busy = false;
  if (invalidate) ledger.invalidateAll({ reason: 'device-lost:test' });
  const retry = model.release();
  assert.equal(retry.status, invalidate ? 'invalidated' : 'released');
  assert.equal(retry.identity, model.identity);
  assert.equal(retry.routeId, route.routeId);
  assert.equal(retry.invalidatedLeaseCount, invalidate ? 1 : 0);
  assert.equal(retry.releasedLeaseCount, invalidate ? 0 : 1);
  assert.equal(ledger.snapshot().activeLeaseCount, 0);
  assert.equal(model.release().status, 'already-released');
  assert.deepEqual(calls, [decoder.leaseId, encoder.leaseId, decoder.leaseId]);
}

const sources = {};
const plan = kit.defineWebGpuModelResourceChunkPlan({
  planId: 'retry-chunks', manifest,
  allocations: manifest.allocations.map(({ allocationId, byteOffset, byteLength }) => {
    const bytes = bundle.slice(byteOffset, byteOffset + byteLength);
    sources[allocationId] = new Blob([bytes]);
    return { allocationId, chunks: [{ chunkId: allocationId, byteOffset: 0, byteLength, sha256: sha256(bytes) }] };
  }),
});
for (const invalidate of [false, true]) {
  await checkReleaseRetry(route => loadWebGpuModelResources({ manifest, bundle, route }), invalidate);
  await checkReleaseRetry(route => kit.loadWebGpuModelResourceChunksFromSources({ plan, sources, route }), invalidate);
}

const invalidatedModelResidency = createWebGpuResourceResidency({ sessionId: 'invalidated-model' });
const invalidatedModelFactory = createWebGpuResourceFactory({
  sessionId: 'invalidated-model',
  residency: invalidatedModelResidency,
});
const invalidatedModel = await loadWebGpuModelResources({
  manifest,
  bundle,
  route: routeFixture({
    routeId: 'invalidated-model-route',
    runtime: runtimeFixture(),
    residency: invalidatedModelResidency,
    factory: invalidatedModelFactory,
  }),
});
invalidatedModelResidency.invalidateAll({ reason: 'device-lost:test' });
const invalidatedModelRelease = invalidatedModel.release();
assert.equal(invalidatedModelRelease.status, 'invalidated');
assert.equal(invalidatedModelRelease.releasedLeaseCount, 0);
assert.equal(invalidatedModelRelease.invalidatedLeaseCount, 2);
assert.deepEqual(
  invalidatedModelRelease.releases.map(release => release.status),
  ['invalidated', 'invalidated'],
);

const revisionManifest = manifestFor(bundle, { revision: 'fedcba9876543210' });
const roleManifest = manifestFor(bundle, {
  metadata: {
    role: 'depth-backbone',
    kernelProfile: { family: 'vit', precision: 'f16' },
  },
});
const tensorSemanticManifest = manifestFor(bundle, {
  allocations: manifest.allocations.map((allocation, allocationIndex) => ({
    ...allocation,
    tensors: allocation.tensors.map((tensor, tensorIndex) => ({
      ...tensor,
      metadata: allocationIndex === 0 && tensorIndex === 0
        ? { role: 'query-projection', layout: 'row-major' }
        : tensor.metadata,
    })),
  })),
});
assert.notEqual(
  manifest.allocations[0].resourceId,
  revisionManifest.allocations[0].resourceId,
  'identical bytes under different model revisions must not share authenticated resource identity by default',
);
assert.notEqual(
  manifest.allocations[0].resourceId,
  roleManifest.allocations[0].resourceId,
  'manifest role and kernel-profile metadata must participate in default resource identity',
);
assert.notEqual(
  manifest.allocations[0].resourceId,
  tensorSemanticManifest.allocations[0].resourceId,
  'tensor semantic metadata must participate in default resource identity',
);

const semanticResidency = createWebGpuResourceResidency({ sessionId: 'semantic-isolation' });
const semanticFactory = createWebGpuResourceFactory({ sessionId: 'semantic-isolation', residency: semanticResidency });
const semanticRuntimeA = runtimeFixture();
const semanticRuntimeB = runtimeFixture();
const semanticModelA = await loadWebGpuModelResources({
  manifest,
  bundle,
  route: routeFixture({ routeId: 'semantic-a', runtime: semanticRuntimeA, residency: semanticResidency, factory: semanticFactory }),
});
const semanticModelB = await loadWebGpuModelResources({
  manifest: revisionManifest,
  bundle,
  route: routeFixture({ routeId: 'semantic-b', runtime: semanticRuntimeB, residency: semanticResidency, factory: semanticFactory }),
});
assert.equal(
  semanticRuntimeA.created.length + semanticRuntimeB.created.length,
  4,
  'default semantic isolation must materialize both revisions instead of silently reusing one physical allocation pair',
);
assert.notEqual(semanticModelA.allocations[0].buffer, semanticModelB.allocations[0].buffer);
semanticModelA.release();
semanticModelB.release();

const physicalSharing = { policy: 'content-addressed-physical-dedupe' };
const physicalManifestA = manifestFor(bundle, { resourceSharing: physicalSharing });
const physicalManifestB = manifestFor(bundle, {
  revision: 'physically-compatible-revision',
  metadata: { role: 'alternate-consumer', kernelProfile: { family: 'vit', precision: 'f32' } },
  resourceSharing: physicalSharing,
});
assert.equal(physicalManifestA.resourceSharing.policy, 'content-addressed-physical-dedupe');
assert.equal(physicalManifestA.allocations[0].resourceId, physicalManifestA.allocations[0].physicalResourceId);
assert.equal(physicalManifestA.allocations[0].physicalResourceId, physicalManifestB.allocations[0].physicalResourceId);
assert.notEqual(physicalManifestA.allocations[0].semanticResourceId, physicalManifestB.allocations[0].semanticResourceId);

const physicalResidency = createWebGpuResourceResidency({ sessionId: 'explicit-physical-sharing' });
const physicalFactory = createWebGpuResourceFactory({ sessionId: 'explicit-physical-sharing', residency: physicalResidency });
const physicalRuntimeA = runtimeFixture();
const physicalRuntimeB = runtimeFixture();
const physicalModelA = await loadWebGpuModelResources({
  manifest: physicalManifestA,
  bundle,
  route: routeFixture({ routeId: 'physical-a', runtime: physicalRuntimeA, residency: physicalResidency, factory: physicalFactory }),
});
const physicalModelB = await loadWebGpuModelResources({
  manifest: physicalManifestB,
  bundle,
  route: routeFixture({ routeId: 'physical-b', runtime: physicalRuntimeB, residency: physicalResidency, factory: physicalFactory }),
});
assert.equal(physicalRuntimeA.created.length + physicalRuntimeB.created.length, 2, 'explicit content policy may reuse each physical allocation once');
assert.equal(physicalModelA.allocations[0].buffer, physicalModelB.allocations[0].buffer);
assert.notEqual(physicalModelA.allocations[0].semanticLeaseId, physicalModelB.allocations[0].semanticLeaseId);
assert.notEqual(physicalModelA.allocations[0].semanticResourceId, physicalModelB.allocations[0].semanticResourceId);
physicalModelA.release();
physicalModelB.release();

assert.throws(
  () => manifestFor(bundle, { resourceSharing: { policy: 'implicit-byte-equality' } }),
  /resourceSharing.*policy|semantic-identity|content-addressed-physical-dedupe/i,
);
assert.throws(
  () => manifestFor(bundle, { resourceSharing: 'content-addressed-physical-dedupe' }),
  /resourceSharing must be an object/i,
);
assert.throws(
  () => manifestFor(bundle, { metadata: { role: undefined } }),
  /manifest metadata.*undefined|undefined.*manifest metadata/i,
);
assert.throws(
  () => manifestFor(bundle, {
    allocations: [
      { ...manifest.allocations[0], metadata: { role: () => 'encoder' } },
      manifest.allocations[1],
    ],
  }),
  /allocation metadata.*function|function.*allocation metadata/i,
);
assert.throws(
  () => manifestFor(bundle, {
    allocations: [
      {
        ...manifest.allocations[0],
        tensors: [
          { ...manifest.allocations[0].tensors[0], metadata: { quantizationScale: Number.NaN } },
          manifest.allocations[0].tensors[1],
        ],
      },
      manifest.allocations[1],
    ],
  }),
  /tensor metadata.*finite number|finite number.*tensor metadata/i,
);

const forgedMalformedManifest = withRecomputedSemanticIds({
  ...manifest,
  metadata: { role: undefined },
  allocations: manifest.allocations.map((allocation, allocationIndex) => ({
    ...allocation,
    metadata: allocationIndex === 0 ? { dropped: undefined } : allocation.metadata,
    tensors: allocation.tensors.map((tensor, tensorIndex) => ({
      ...tensor,
      metadata: allocationIndex === 0 && tensorIndex === 0
        ? { quantizationScale: Number.NaN }
        : tensor.metadata,
    })),
  })),
});
const forgedValidation = validateWebGpuModelResourceManifest(forgedMalformedManifest);
assert.equal(forgedValidation.ok, false, 'public validation must reject forged manifests with lossy semantic metadata');
assert.match(forgedValidation.errors.join('\n'), /manifest metadata|allocation metadata|tensor metadata/i);
const forgedRuntime = runtimeFixture();
const forgedResidency = createWebGpuResourceResidency({ sessionId: 'forged-metadata' });
await assert.rejects(
  () => loadWebGpuModelResources({
    manifest: forgedMalformedManifest,
    bundle,
    route: routeFixture({
      routeId: 'forged-metadata-route',
      runtime: forgedRuntime,
      residency: forgedResidency,
      factory: createWebGpuResourceFactory({ sessionId: 'forged-metadata', residency: forgedResidency }),
    }),
  }),
  /invalid WebGPU model resource manifest|metadata/i,
);
assert.equal(forgedRuntime.created.length, 0, 'malformed external metadata must fail before GPU allocation');
assert.equal(forgedRuntime.writes.length, 0, 'malformed external metadata must fail before GPU upload');

const mutableSource = Uint8Array.from(bundle);
const mutationResidency = createWebGpuResourceResidency({ sessionId: 'mutation' });
const mutationFactory = createWebGpuResourceFactory({ sessionId: 'mutation', residency: mutationResidency });
const mutationRuntime = runtimeFixture();
const mutationModel = await loadWebGpuModelResources({
  manifest,
  bundle: mutableSource,
  route: routeFixture({
    routeId: 'mutation-route',
    runtime: mutationRuntime,
    residency: mutationResidency,
    factory: mutationFactory,
  }),
  subtle: {
    async digest(algorithm, bytes) {
      const digest = await globalThis.crypto.subtle.digest(algorithm, bytes);
      mutableSource.fill(0xff);
      return digest;
    },
  },
});
assert.deepEqual(
  mutationRuntime.writes.map(write => [...write.bytes]),
  [[...bundle.subarray(0, 16)], [...bundle.subarray(16, 32)]],
  'uploaded bytes must come from the loader-owned snapshot that was actually verified',
);
mutationModel.release();

const magicBundle = new Uint8Array(4);
const magicManifest = defineWebGpuModelResourceManifest({
  modelId: 'acme/magic-name',
  revision: 'r1',
  bundle: { byteLength: 4, sha256: sha256(magicBundle) },
  allocations: [{
    allocationId: 'magic',
    byteOffset: 0,
    byteLength: 4,
    usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
    tensors: [{ name: '__proto__', dtype: 'u32', shape: [1], byteOffset: 0, byteLength: 4 }],
  }],
});
const magicResidency = createWebGpuResourceResidency({ sessionId: 'magic' });
const magicModel = await loadWebGpuModelResources({
  manifest: magicManifest,
  bundle: magicBundle,
  route: routeFixture({
    routeId: 'magic-route',
    runtime: runtimeFixture(),
    residency: magicResidency,
    factory: createWebGpuResourceFactory({ sessionId: 'magic', residency: magicResidency }),
  }),
});
assert.equal(Object.hasOwn(magicModel.tensors, '__proto__'), true);
assert.deepEqual(Object.keys(magicModel.tensors), ['__proto__']);
assert.equal(magicModel.tensors.__proto__.name, '__proto__');
magicModel.release();

// A warmup or sibling upload can settle the same scope before this load
// can hand back its aggregate lease. Neither buffers nor leases are orphans.
{
  const ledger = createWebGpuResourceResidency({ sessionId: 'in-flight' });
  const factory = createWebGpuResourceFactory({ sessionId: 'in-flight', residency: ledger });
  const runtime = runtimeFixture();
  const route = routeFixture({ routeId: 'loading', runtime, residency: ledger, factory });
  const scope = kit.createWebGpuAllocationScope({ queue: { async onSubmittedWorkDone() {} } });
  const acquire = route.residency.acquireOrCreate;
  route.residency.acquireOrCreate = async options => {
    await scope.settle();
    const lease = await acquire(options);
    await scope.settle();
    return lease;
  };
  const loaded = await loadWebGpuModelResources({ manifest, bundle, route, retainPartial: scope.retain });
  assert.equal(ledger.snapshot().activeLeaseCount, manifest.allocations.length);
  assert.equal(runtime.created.some(buffer => buffer.destroyed), false);
  assert.equal(scope.pending, false);
  assert.equal(loaded.release().releasedLeaseCount, manifest.allocations.length);
}

const partialResidency = createWebGpuResourceResidency({ sessionId: 'partial-model' });
const partialFactory = createWebGpuResourceFactory({ sessionId: 'partial-model', residency: partialResidency });
const partialRuntime = runtimeFixture({ failLabel: 'decoder' });
const partialRoute = routeFixture({
  routeId: 'partial-route', runtime: partialRuntime, residency: partialResidency, factory: partialFactory,
});
let partialError;
try {
  await loadWebGpuModelResources({ manifest, bundle, route: partialRoute });
} catch (error) {
  partialError = error;
}
assert.equal(partialError?.phase, 'allocation');
assert.equal(partialError?.allocationId, 'decoder');
assert.equal(partialError?.cleanup?.releasedLeaseCount, 1);
assert.equal(partialResidency.snapshot().activeLeaseCount, 0);
assert.deepEqual(partialResidency.snapshot().evictionCandidates.map(candidate => candidate.resourceId), [manifest.allocations[0].resourceId]);

const aborted = new AbortController();
aborted.abort('caller-left');
const cancelledRuntime = runtimeFixture();
const cancelledResidency = createWebGpuResourceResidency({ sessionId: 'cancelled' });
await assert.rejects(
  () => loadWebGpuModelResources({
    manifest,
    bundle,
    route: routeFixture({
      routeId: 'cancelled',
      runtime: cancelledRuntime,
      residency: cancelledResidency,
      factory: createWebGpuResourceFactory({
        sessionId: 'cancelled',
        residency: cancelledResidency,
      }),
    }),
    signal: aborted.signal,
  }),
  /aborted|caller-left/i,
);
assert.equal(cancelledRuntime.created.length, 0);

const manyBundle = new Uint8Array(96 * 4);
const manyManifest = defineWebGpuModelResourceManifest({
  modelId: 'acme/uncapped',
  revision: 'r1',
  bundle: { byteLength: manyBundle.byteLength, sha256: sha256(manyBundle) },
  allocations: Array.from({ length: 96 }, (_, index) => ({
    allocationId: `part-${index}`,
    byteOffset: index * 4,
    byteLength: 4,
    usage: WEBGPU_BUFFER_USAGE.storage | WEBGPU_BUFFER_USAGE.copyDst,
    tensors: [{ name: `tensor.${index}`, dtype: 'u32', shape: [1], byteOffset: 0, byteLength: 4 }],
  })),
});
const manyResidency = createWebGpuResourceResidency({ sessionId: 'many' });
const manyRuntime = runtimeFixture();
const manyModel = await loadWebGpuModelResources({
  manifest: manyManifest,
  bundle: manyBundle,
  route: routeFixture({
    routeId: 'many-route',
    runtime: manyRuntime,
    residency: manyResidency,
    factory: createWebGpuResourceFactory({ sessionId: 'many', residency: manyResidency }),
  }),
});
assert.equal(manyModel.allocations.length, 96);
assert.equal(Object.keys(manyModel.tensors).length, 96);
assert.equal(manyRuntime.created.length, 96);
manyModel.release();

const lost = new Promise(() => {});
const sessionRuntime = runtimeFixture();
const session = await kit.createWebGpuInferenceSession({
  sessionId: 'manifest-session',
  device: {
    queue: { writeBuffer: sessionRuntime.writeBuffer.bind(sessionRuntime) },
    createBuffer: sessionRuntime.createBuffer.bind(sessionRuntime),
    features: new Set(),
    limits: {},
    lost,
  },
  adapterName: 'fixture-adapter',
});
const sessionRoute = await session.registerRoute({ routeId: 'session-route' });
assert.equal(typeof sessionRoute.loadModelResources, 'function');
const sessionModel = await sessionRoute.loadModelResources({ manifest, bundle });
assert.equal(sessionModel.allocations.length, 2);
sessionModel.release();
assert.equal(session.unregisterRoute(sessionRoute.routeId).status, 'detached');
assert.throws(
  () => sessionRoute.loadModelResources({ manifest, bundle }),
  /detached|unregistered/i,
);

const lossDuringCreate = deferred();
let lossBufferDestroyCount = 0;
const lossSession = await kit.createWebGpuInferenceSession({
  sessionId: 'loss-during-model-create',
  device: {
    queue: { writeBuffer() {}, async onSubmittedWorkDone() {} },
    createBuffer() {
      lossDuringCreate.resolve({ reason: 'lost-during-create', message: 'fixture loss' });
      return {
        destroy() { lossBufferDestroyCount += 1; },
      };
    },
    features: new Set(),
    limits: {},
    lost: lossDuringCreate.promise,
  },
  adapterName: 'fixture-adapter',
});
const lossRoute = await lossSession.registerRoute({ routeId: 'loss-route' });
await assert.rejects(
  () => lossRoute.loadModelResources({ manifest: magicManifest, bundle: magicBundle }),
  /device-lost|invalidated|lost-during-create/i,
);
await lossSession.deviceLost;
await lossSession.resourceFactory.drain();
assert.equal(lossSession.resourceFactory.snapshot().flights[0].status, 'invalidated');
assert.equal(lossBufferDestroyCount, 1, 'managed model buffer rejected by invalidation must be destroyed exactly once');

// The disposer handed to residency lives as long as the resident buffer. It must not close over the
// loader's per-load scope, or every resource keeps its full uploaded host bytes alive (SAM: ~3.1 GB).
{
  const disposers = [];
  const retentionResidency = createWebGpuResourceResidency({ sessionId: 'dispose-retention' });
  const retentionFactory = createWebGpuResourceFactory({ sessionId: 'dispose-retention', residency: retentionResidency });
  const retentionRuntime = runtimeFixture();
  const route = routeFixture({ routeId: 'dispose-retention-route', runtime: retentionRuntime, residency: retentionResidency, factory: retentionFactory });
  const capturing = { ...route, residency: { ...route.residency, acquireOrCreate(input) { disposers.push(input.dispose); return route.residency.acquireOrCreate(input); } } };
  for (const seed of [1, 2]) {
    const bytes = Uint8Array.from({ length: 32 }, (_, index) => (index * seed) & 255);
    await loadWebGpuModelResources({ manifest: manifestFor(bytes), bundle: bytes, route: capturing });
  }
  assert.equal(disposers.length, 4, 'two allocations per load');
  assert.equal(new Set(disposers).size, 1, 'one shared disposer: it captures no per-load bytes');
  const probe = { destroyed: 0, destroy() { this.destroyed += 1; } };
  disposers[0](probe);
  assert.equal(probe.destroyed, 1, 'the shared disposer still destroys the buffer');
}

console.log('model resource manifest contracts passed');
