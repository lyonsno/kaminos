// kaminos-test: node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openAsBlob, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createHandMeshApp } from '../models/mobrecon/hand-mesh-app.js';
import { createBrowserHandMeshRoute } from '../models/mobrecon/hand-mesh-route.js';
import { loadMobRecon } from '../models/mobrecon/mobrecon-route.js';
import { loadHandDetector } from '../models/wilor-hand-detector/detector-route.js';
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

for (const [name, source, load] of [
  ['mesh', mesh.source, loadMobRecon],
  ['detector', tinyDetector.source, loadHandDetector],
]) test('direct registered ' + name + ' upload is held until its own fence recovers', async () => {
  const { host, weights } = await fixture();
  const session = await host.session(), route = await session.registerRoute({ routeId: name });
  host.queue.writeBuffer = () => { throw Error('weight upload'); };
  host.queue.onSubmittedWorkDone = async () => { throw Error('queue unavailable'); };
  const failure = await load({ route, packageSource: source }).catch(e => e);
  assert.equal(weights.length, 1);
  assert.equal(weights[0].destroyed, 0);
  assert.equal(failure.gpuRouteHeld, true);
  assert.throws(() => session.unregisterRoute(name), /upload/);
  assert.throws(() => session.close(), /upload/);
  host.queue.onSubmittedWorkDone = async () => {};
  await failure.retryCleanup();
  assert.equal(weights[0].destroyed, 1);
  session.unregisterRoute(name);
  await host.retire();
});

async function retryDetector() {
  const root = process.env.KAMINOS_TEST_HAND_MODELS;
  if (!root) return tinyDetector;
  const metadata = JSON.parse(readFileSync(join(root, 'detector.package.json')));
  return { source: { metadata, bundle: await openAsBlob(join(root, metadata.resources[0].file)) } };
}

async function fixture({ now, detector = tinyDetector } = {}) {
  const buffers = [], weights = [], fault = {}, releases = [];
  const weightPrefixes = [mesh, detector].map(model => model.source.metadata.resources[0].manifest.modelId + '@');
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
      const buffer = { label, size, destroyed: 0,
        async mapAsync() { if (fault.map) throw fault.setup; buffer.mapped = true; }, unmap() {},
        getMappedRange() {
          return size === 1538 * 12 ? Uint32Array.from({ length: size / 4 }, (_, i) => i % 778).buffer : new ArrayBuffer(size);
        },
        destroy() {
          if (label === fault.destroy) throw fault.cleanup;
          buffer.destroyed++;
        } };
      // Published weights belong to session residency, not the child graph.
      (weightPrefixes.some(prefix => label.startsWith(prefix)) ? weights : buffers).push(buffer);
      return buffer;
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
    assert.equal(next.device, device);
    assert.equal(next.session, borrowed);
    assert.equal(next.routeId, 'hand');
    assert.equal(leases(), 2);
    assert.equal((await next.infer({ source: {}, width: 8, height: 8 })).hasHand, false);
    await next.destroy();
    retired();
    await host.retire();
    for (const b of weights) assert.equal(b.destroyed, 1, b.label);
  }
  return { host, borrowed, open, fault, buffers, weights, releases, leases, replace };
}

test('standalone hand route can retry a held child upload through the outer error alone', async () => {
  const { host, borrowed, fault, weights } = await fixture();
  host.queue.writeBuffer = () => { throw Error('weight write failed'); };
  fault.fence = Error('queue unavailable');
  const error = await createBrowserHandMeshRoute({ session: borrowed, routeId: 'hand',
    mobreconPackageSource: mesh.source, detectorPackageSource: tinyDetector.source }).catch(e => e);
  assert.equal(weights[0].destroyed, 0);
  assert.equal(error.gpuRouteHeld, true);
  await assert.rejects(error.retryCleanup(), /queue unavailable/);
  delete fault.fence;
  await Promise.all([error.retryCleanup(), error.retryCleanup()]);
  assert.equal(weights[0].destroyed, 1);
  assert.deepEqual(borrowed.snapshot().routes, []);
  await host.retire();
});

for (const [name, source, load] of [
  ['mobrecon', mesh.source, loadMobRecon],
  ['detector', tinyDetector.source, loadHandDetector],
]) test('direct ' + name + ' setup failure fences before releasing child resources', async () => {
  const { host, borrowed, buffers, fault, leases } = await fixture();
  const route = await borrowed.registerRoute({ routeId: 'hand:' + name });
  let copies = 0, writes = 0;
  host.queue.submit = () => { copies++; };
  host.queue.writeBuffer = () => {
    if (++writes > 1 && name === 'detector') throw Error('post-weight write failed');
  };
  if (name === 'mobrecon') { fault.map = true; fault.setup = Error('map after copy failed'); }
  fault.fence = Error('queue unavailable');
  const error = await load({ route, packageSource: source }).catch(e => e);
  if (name === 'mobrecon') assert.equal(copies, 1);
  else assert.equal(writes, 2);
  assert.ok(buffers.length > 0);
  assert.ok(buffers.every(buffer => !buffer.destroyed));
  assert.equal(leases(), 1);
  assert.equal(error.gpuRouteHeld, true);
  host.device.queue = { async onSubmittedWorkDone() {} };
  await assert.rejects(error.retryCleanup(), /queue unavailable/);
  delete fault.fence;
  await error.retryCleanup();
  assert.ok(buffers.every(buffer => buffer.destroyed === 1));
  assert.equal(leases(), 0);
  borrowed.unregisterRoute(route.routeId);
  await host.retire();
});

for (const child of ['mobrecon', 'wilor-hand-detector']) {
  test(`${child} retains the failed first weight write until the original queue settles`, async () => {
    const h = await fixture(), app = await h.open(false);
    const { device, queue } = h.host;
    const originalFence = queue.onSubmittedWorkDone;
    const label = `${child}@fixture:weights`;
    const write = Error('first weight write failed'), fence = Error('unsafe upload');
    const writes = [], draws = [];
    const draw = requestId => h.host.requester({ requestId, run(service) {
      service.submit([requestId]);
      draws.push(requestId);
    } }).completion;
    let held, pending, beforeFence;
    queue.writeBuffer = buffer => {
      if (buffer.label !== label) return;
      writes.push(buffer);
      if (writes.length > 1) return;
      held = h.host.unsettledRuns();
      pending = draw('pending');
      throw write;
    };
    queue.onSubmittedWorkDone = async () => {
      if (!writes.length) return;
      beforeFence ??= writes[0].destroyed;
      throw fence;
    };
    await assert.rejects(app.load(), error => error.gpuRouteHeld && error.errors.includes(fence)
      && error.errors.some(e => e === write || e.cause === write));
    const [partial] = writes;
    assert.ok(h.weights.includes(partial));
    assert.equal(held.length, 1);
    assert.deepEqual(h.host.unsettledRuns(), held);
    await assert.rejects(h.host.retire(), { gpuRouteHeld: true });

    // A resolving replacement queue cannot cover the failed write.
    device.queue = { async onSubmittedWorkDone() {} };
    await assert.rejects(app.destroy(), { gpuRouteHeld: true });
    const gate = Promise.withResolvers();
    let requested = false;
    queue.onSubmittedWorkDone = () => { requested = true; return gate.promise; };
    const closing = app.destroy();
    await tick();
    assert.equal(requested, true);
    const later = draw('later');
    await tick();
    assert.deepEqual(draws, ['pending', 'later']);
    for (const receipt of await Promise.all([pending, later])) {
      assert.equal(receipt.status, 'completed');
      assert.equal(receipt.submissionCount, 1);
    }
    assert.deepEqual(h.host.unsettledRuns(), held);
    assert.equal(h.leases(), child === 'mobrecon' ? 0 : 1);
    assert.deepEqual(h.releases, []);
    // Keep the timing evidence so the same run also exercises first reuse.
    const waiting = partial.destroyed;
    for (const b of h.weights) if (b !== partial) assert.equal(b.destroyed, 0, b.label);
    gate.resolve();
    await closing;
    assert.equal(partial.destroyed, 1);
    assert.deepEqual(h.releases, child === 'mobrecon' ? [] : ['hand:mobrecon']);
    assert.equal(writes.length, 1);
    device.queue = queue;
    queue.onSubmittedWorkDone = originalFence;
    await h.replace();
    assert.equal(writes.length, 2, 'replacement must upload the failed allocation again');
    assert.notEqual(writes[1], partial);
    assert.deepEqual({ beforeFence, waiting }, { beforeFence: 0, waiting: 0 }, label);
  });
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
    for (const b of [...h.buffers, ...h.weights]) assert.equal(b.destroyed, b.mapped ? 1 : 0, b.label);
    delete h.fault.fence; delete h.fault.pipeline; delete h.fault.map;
    await app.destroy();
    await h.replace();
  });
}
