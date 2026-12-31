// kaminos-test: node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openAsBlob, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createHandMeshApp } from '../models/mobrecon/hand-mesh-app.js';
import { createAppGpuHost } from '../src/app-gpu-host.mjs';
import * as kit from '../webgpu-inference-kit/src/core.js';

globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, UNIFORM: 64, STORAGE: 128 };
globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 };
globalThis.GPUMapMode ??= { READ: 1 };

// Exercise actual package verification, leases, child loaders and graph construction.
// Each graph gets shape-only views over a tiny fixture allocation, not model weights.
function model(id) {
  const bytes = Uint8Array.of(1, 2, 3, 4);
  const manifest = { modelId: id, revision: 'fixture',
    bundle: { byteLength: 4, sha256: createHash('sha256').update(bytes).digest('hex') },
    allocations: [{ allocationId: 'weights', byteOffset: 0, byteLength: 4,
      usage: kit.WEBGPU_BUFFER_USAGE.storage | kit.WEBGPU_BUFFER_USAGE.copyDst,
      tensors: [{ name: 'sample', dtype: 'f32', shape: [1], byteOffset: 0, byteLength: 4 }] }] };
  const metadata = { schema: id + '.browser-weight-package.v0', status: 'succeeded', resources: [{ manifest }] };
  const { tensors } = JSON.parse(readFileSync(new URL(`../models/${id}/fixtures/tensor-shapes.json`, import.meta.url)));
  return { source: { metadata, bundle: new Blob([bytes]) }, tensors };
}
const mesh = model('mobrecon'), tinyDetector = model('wilor-hand-detector');

async function retryDetector() {
  const root = process.env.KAMINOS_TEST_HAND_MODELS;
  if (!root) return tinyDetector;
  const metadata = JSON.parse(readFileSync(join(root, 'detector.package.json')));
  return { source: { metadata, bundle: await openAsBlob(join(root, metadata.resources[0].file)) } };
}

async function fixture({ now, detector = tinyDetector } = {}) {
  const buffers = [], fault = {}, releases = [];
  const weights = [mesh, detector].map(model => model.source.metadata.resources[0].manifest.modelId + '@');
  const device = {
    lost: new Promise(() => {}), destroy() { assert.fail('borrowed device destroyed'); },
    queue: { submit() {}, copyExternalImageToTexture() {}, writeBuffer() {},
      async onSubmittedWorkDone() { if (fault.fence) throw fault.fence; } },
    createShaderModule() { return {}; },
    createComputePipeline({ label }) {
      if (fault.pipeline && label.startsWith(fault.pipeline)) throw fault.setup;
      return { getBindGroupLayout() { return {}; } };
    },
    createBindGroup() { return {}; },
    createTexture() { return { createView() {}, destroy() {} }; },
    createCommandEncoder() { return { copyBufferToBuffer() {}, finish() {},
      beginComputePass() { return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }; } }; },
    createBuffer({ label = 'staging', size }) {
      const record = { label, destroyed: 0 };
      if (!weights.some(prefix => label.startsWith(prefix))) buffers.push(record);
      return { size, async mapAsync() { if (fault.map) throw fault.setup; record.mapped = true; }, unmap() {},
        getMappedRange() {
          return size === 1538 * 12 ? Uint32Array.from({ length: size / 4 }, (_, i) => i % 778).buffer : new ArrayBuffer(size);
        },
        destroy() {
          if (label === fault.destroy) throw fault.cleanup;
          record.destroyed++;
        } };
    },
  };
  const host = createAppGpuHost({ sharedGpu: { device },
    kit: { ...kit, createWebGpuInferenceSession: options => kit.createWebGpuInferenceSession({ ...options, now }) },
    host: { setForegroundServiceActive() {}, runForegroundFrame: work => work() },
    frameOwner: () => ({ setForegroundOpportunityRequester() {} }) });
  const session = await host.session();
  const borrowed = { ...session, async registerRoute(options) {
    const route = await session.registerRoute(options);
    return { ...route, async loadModelResourcesFromSource(input) {
      const lease = await route.loadModelResourcesFromSource(input);
      const model = route.routeId === 'hand:mobrecon' ? mesh : detector;
      const tensors = model.tensors ? Object.fromEntries(model.tensors.map(row => [row.name, {
        ...lease.tensors.sample, ...row, byteLength: row.shape.reduce((a, b) => a * b, 4),
      }])) : lease.tensors;
      return { ...lease, tensors, release() {
        releases.push(route.routeId);
        if (route.routeId === fault.lease) return fault.pending.promise;
        return lease.release();
      } };
    } };
  } };
  const open = load => createHandMeshApp({ session: borrowed, foreground: host, routeId: 'hand', load,
    mobreconPackageSource: mesh.source, detectorPackageSource: detector.source });
  const leases = () => session.snapshot().residency.activeLeaseCount;
  function retired() {
    assert.equal(leases(), 0);
    assert.deepEqual(session.snapshot().routes, []);
    assert.deepEqual(host.unsettledRuns(), []);
    for (const b of buffers) assert.equal(b.destroyed, 1, b.label);
  }
  async function replace() {
    retired();
    const next = await open(true);
    assert.equal(leases(), 2);
    assert.equal((await next.infer({ source: {}, width: 8, height: 8 })).hasHand, false);
    await next.destroy();
    retired();
    await host.retire();
  }
  return { host, open, fault, buffers, releases, leases, replace };
}

test('a failed letterbox disposal retries the unfinished buffer before releasing detector weights', async () => {
  const h = await fixture(), app = await h.open(true);
  h.fault.destroy = 'hand-detector-letterbox:rows';
  h.fault.cleanup = Error('letterbox disposal failed');
  await assert.rejects(app.destroy(), e => e === h.fault.cleanup);
  assert.equal(h.leases(), 2);
  delete h.fault.destroy;
  await app.destroy();
  assert.deepEqual(h.releases, ['hand:detector', 'hand:mobrecon']);
  await h.replace();
});

test('async MobRecon lease failure does not repeat completed child disposals', async () => {
  const h = await fixture(), app = await h.open(true);
  const failure = Error('mesh lease release failed');
  h.fault.lease = 'hand:mobrecon';
  h.fault.pending = Promise.withResolvers();
  let finished = false;
  const closing = app.destroy().catch(e => e).finally(() => { finished = true; });
  await tick();
  assert.deepEqual(h.releases, ['hand:detector', 'hand:mobrecon']);
  assert.equal(finished, false);
  h.fault.pending.reject(failure);
  assert.equal(await closing, failure);
  assert.equal(h.leases(), 1);
  delete h.fault.lease;
  await app.destroy();
  assert.deepEqual(h.releases, ['hand:detector', 'hand:mobrecon', 'hand:mobrecon']);
  await h.replace();
});

for (const kind of ['fulfilled', 'residency']) {
  test(`a ${kind} detector release-failed receipt keeps the lease retryable before first reuse`, async t => {
    let busy = false;
    const detector = await retryDetector();
    const h = await fixture({ detector, now() {
      if (busy) throw Error('busy');
      return performance.now();
    } });
    const app = await h.open(true);
    assert.equal(app.identity.detector.bundleSha256, detector.source.metadata.resources[0].manifest.bundle.sha256);
    t.diagnostic(`detector: ${app.identity.detector.modelId} ${app.identity.detector.bundleSha256}`);
    const receipt = { status: 'release-failed', failures: [{ message: 'busy' }] };
    if (kind === 'fulfilled') {
      h.fault.lease = 'hand:detector';
      h.fault.pending = Promise.withResolvers();
      h.fault.pending.resolve(receipt);
    } else busy = true;
    await assert.rejects(app.destroy(), error => {
      assert.match(error.message, /busy/);
      assert.equal(error.cause?.status, 'release-failed');
      if (kind === 'fulfilled') assert.equal(error.cause, receipt);
      return true;
    });
    busy = false;
    assert.deepEqual(h.releases, ['hand:detector']);
    assert.equal(h.leases(), 2);
    delete h.fault.lease;
    await app.destroy();
    assert.deepEqual(h.releases, ['hand:detector', 'hand:detector', 'hand:mobrecon']);
    await h.replace();
  });
}

for (const [stage, leases] of [['mobrecon:', 1], ['topology', 1], ['hand-detector:', 2], ['hand-detector-letterbox', 2], ['mobrecon-crop', 2]]) {
  test(`held hand setup preserves allocations before ${stage} returns`, async () => {
    const h = await fixture(), app = await h.open(false);
    h.fault.setup = Error('construction failed');
    h.fault.fence = Error('unconfirmed upload');
    if (stage === 'topology') h.fault.map = true;
    else h.fault.pipeline = stage;
    await assert.rejects(app.load(), e => e.gpuRouteHeld && e.errors.includes(h.fault.setup));
    assert.equal(h.host.unsettledRuns().length, 1);
    await assert.rejects(h.host.retire(), { gpuRouteHeld: true });
    await assert.rejects(app.destroy(), { gpuRouteHeld: true });
    assert.equal(h.leases(), leases);
    assert.deepEqual(h.releases, []);
    assert.ok(h.buffers.length);
    for (const b of h.buffers) assert.equal(b.destroyed, b.mapped ? 1 : 0, b.label);
    delete h.fault.fence; delete h.fault.pipeline; delete h.fault.map;
    await app.destroy();
    await h.replace();
  });
}
