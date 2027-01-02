// kaminos-test: node
// Real kit ownership/admission/control; small producer replaces expensive numerical kernels.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createAppGpuHost } from '../src/app-gpu-host.mjs';
import { checkUploadRetirement } from './helpers/upload-retirement.mjs';
import * as api from '../models/supermat/index.js';
import { createWebGpuInferenceSession, createWebGpuForegroundService, defineWebGpuModelResourceManifest } from '../webgpu-inference-kit/src/core.js';
assert.equal(typeof api.createSuperMatApp, 'function', 'the model package must expose the cooperative application entry point');
const { createSuperMatApp } = api;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const tick = () => new Promise(r => setImmediate(r));
function device() { return { features: new Set(), limits: {}, lost: new Promise(() => {}), destroyed: 0,
  destroy() { this.destroyed++; }, addEventListener() {}, removeEventListener() {},
  queue: { submit() {}, async onSubmittedWorkDone() {} } }; }

// Real adapter construction, package loader, leases and borrowed host. Only
// transport and the device are fixtures. No inference is required for setup.
async function weightHost(t, { fetchWeight, now } = {}) {
  const dev = device(), bytes = new Uint8Array(4);
  const writes = [];
  dev.createBuffer = ({ label }) => ({ label, destroy() {} });
  dev.queue.writeBuffer = buffer => writes.push(buffer.label);
  const host = createAppGpuHost({ sharedGpu: { device: dev }, kit: { createWebGpuForegroundService,
    createWebGpuInferenceSession: input => createWebGpuInferenceSession({ ...input, now }) } });
  const session = await host.session();
  const resources = ['first', 'second'].map(name => ({
    resourceId: name, file: name, manifest: {
      modelId: name, revision: 'test', bundle: { byteLength: 4, sha256: createHash('sha256').update(bytes).digest('hex') },
      allocations: [{ allocationId: 'weights', byteOffset: 0, byteLength: 4, usage: 0x88,
        tensors: [{ name, dtype: 'f32', shape: [1], byteOffset: 0, byteLength: 4 }] }],
    },
  }));
  t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).pathname === '/package.json') return Response.json({ schema: 'supermat.browser-weight-package.v0',
      status: 'succeeded', constants: { vScale: 1 }, resources });
    return fetchWeight ? fetchWeight(new URL(url).pathname) : new Response(bytes);
  });
  const options = { session, foreground: host, routeId: 'mat', weightsUrl: 'https://example.invalid/', load: false };
  function check(leases, holds) {
    const state = session.snapshot();
    assert.equal(state.residency.activeLeaseCount, leases);
    assert.deepEqual(state.routes.map(r => r.routeId), leases || holds ? ['mat:weights'] : []);
    assert.equal(host.unsettledRuns().length, holds);
    assert.equal(dev.destroyed, 0);
  }
  return { dev, host, session, options, resources, writes, check };
}

await test('a host that refused close with resident leases still admits their cleanup', async t => {
  const { host, options, check } = await weightHost(t);
  const app = await createSuperMatApp(options);
  await app.load();
  check(2, 0);
  await assert.rejects(host.retire(), /release every resource lease/);
  assert.throws(() => host.retainUpload('new-work'), /retiring/);
  await app.destroy();
  check(0, 0);
  await host.retire();
});

for (const chunked of [false, true]) await test(`destroy during ${chunked ? 'the second weight chunk' : 'real weight fetch'} returns the application cancellation`, async t => {
  const started = deferred(), gate = deferred();
  const { options, host, resources, check } = await weightHost(t, { fetchWeight(path) {
    if (chunked && path === '/head') return new Response(new Uint8Array(4));
    if (chunked) assert.equal(path, '/tail');
    started.resolve(); return gate.promise;
  } });
  if (chunked) {
    resources.pop();
    const [row] = resources, digest = row.manifest.bundle.sha256;
    row.manifest.bundle = { byteLength: 8, sha256: createHash('sha256').update(new Uint8Array(8)).digest('hex') };
    row.manifest.allocations[0].byteLength = 8;
    Object.assign(row.manifest.allocations[0].tensors[0], { byteLength: 8, shape: [2] });
    row.chunks = { files: { head: 'head', tail: 'tail' }, allocations: [{ allocationId: 'weights',
      chunks: ['head', 'tail'].map((chunkId, i) => ({ chunkId, byteOffset: i * 4, byteLength: 4, sha256: digest })) }] };
  }
  const app = await createSuperMatApp(options);
  const loading = app.load().catch(e => e);
  await started.promise;
  const retirement = app.destroy();
  gate.resolve(new Response(new Uint8Array(4)));
  const error = await loading;
  await retirement;
  check(0, 0);
  await host.retire();
  assert.equal(error.name, 'AbortError');
  assert.equal(error.message, 'SuperMat app destroyed');
});

await test('standalone SuperMat retries a failed managed disposal before finishing destruction', async t => {
  const { dev, host, options } = await weightHost(t);
  let attempts = 0;
  dev.createBuffer = () => ({ destroy() { if (++attempts === 1) throw Error('weight disposal interrupted'); } });
  const app = await createSuperMatApp({ device: dev, weightsUrl: options.weightsUrl });
  await assert.rejects(app.destroy(), /weight disposal interrupted/);
  assert.equal(app.session.snapshot().residency.invalidation.managedDisposal.failedCount, 1);
  await app.destroy();
  assert.equal(app.session.snapshot().residency.invalidation.managedDisposal.failedCount, 0);
  assert.equal(attempts, 3, 'only the failed weight gets a second attempt');
  assert.equal(dev.destroyed, 0);
  await host.retire();
});

await test('SuperMat validates device features before uploading weights', async t => {
  const { options, host, writes, check } = await weightHost(t);
  const app = await createSuperMatApp({ ...options, adapterOptions: { profile: true } });
  const failure = await app.load().catch(error => error);
  assert.deepEqual(writes, []);
  assert.match(failure.message, /profile needs the timestamp-query feature/);
  check(0, 0);
  await app.destroy();
  await host.retire();
});

await test('the Kit owns exactly one partial release before the first SuperMat allocation', async t => {
  const { dev, options, host, check } = await weightHost(t);
  await assert.rejects(createSuperMatApp({ ...options, adapterOptions: { retain() {} } }), /owns adapterOptions.retain/);
  const events = [];
  t.mock.method(dev, 'createBuffer', options => {
    events.push('allocate');
    return { label: options.label, destroy() {} };
  });
  const app = await createSuperMatApp({ ...options, Adapter: ({ retain, ...input }) => api.createSuperMatAdapter({
    ...input, retain(release) { events.push('retain'); retain(release); },
  }) });
  await app.load();
  assert.deepEqual(events, ['retain', 'allocate', 'allocate']);
  check(2, 0);
  await app.destroy();
  check(0, 0);
  await host.retire();
});

await test('SuperMat holds partial weights through failed fences and permits replacement on the same host', async t => {
  const { dev, host, options, resources, writes, check } = await weightHost(t);
  const second = resources[1].manifest;
  resources[1].manifest = { ...second, modelId: '' };
  const app = await createSuperMatApp(options);
  dev.queue.onSubmittedWorkDone = async () => { throw Error('upload unconfirmed'); };
  const failure = await app.load().catch(error => error);
  assert.equal(failure.gpuRouteHeld, true);
  assert.match(failure.errors[0].message, /modelId/);
  assert.match(failure.errors[1].message, /upload unconfirmed/);
  assert.equal(writes.length, 1);
  assert.equal(app.adapter, null);
  assert.equal(app.snapshot().loaded, false);
  check(1, 1);
  await assert.rejects(app.destroy(), { gpuRouteHeld: true });
  await assert.rejects(host.retire(), { gpuRouteHeld: true });
  check(1, 1);
  const recovery = deferred();
  dev.queue.onSubmittedWorkDone = () => recovery.promise;
  const closing = app.destroy();
  await tick();
  check(1, 1);
  recovery.resolve();
  await closing;
  check(0, 0);
  resources[1].manifest = second;
  const replacement = await createSuperMatApp({ ...options, load: true });
  assert.equal(replacement.snapshot().loaded, true);
  check(2, 0);
  await replacement.destroy();
  check(0, 0);
  await host.retire();
  assert.equal(dev.destroyed, 0);
});

for (const weightLoading of ['bundle', 'chunks']) {
  await test(`SuperMat retries failed ${weightLoading} release before the first replacement on the same host`, async t => {
    let failRelease = false;
    const { dev, host, options, resources, writes, check } = await weightHost(t, { now() {
      if (failRelease) {
        failRelease = false;
        throw Error('weight release clock failed');
      }
      return performance.now();
    } });
    resources.pop();
    const [row] = resources;
    row.chunks = { files: { one: 'one' }, allocations: [{ allocationId: 'weights',
      chunks: [{ chunkId: 'one', byteOffset: 0, byteLength: 4, sha256: row.manifest.bundle.sha256 }] }] };
    const open = () => createSuperMatApp({ ...options, load: true, adapterOptions: { weightLoading } });
    const app = await open();
    assert.equal(app.adapter.identity.weightLoading, weightLoading);
    check(1, 0);
    failRelease = true;
    await assert.rejects(app.destroy(), error => {
      assert.match(error.message, /weight release clock failed/);
      assert.equal(error.cause.status, 'release-failed');
      assert.equal(error.cause.failedReleaseCount, 1);
      return true;
    });
    check(1, 1);
    await assert.rejects(host.retire(), { gpuRouteHeld: true });
    await app.destroy();
    check(0, 0);
    const replacement = await open();
    assert.equal(replacement.snapshot().loaded, true);
    assert.equal(replacement.adapter.identity.weightLoading, weightLoading);
    check(1, 0);
    assert.equal(writes.length, 1, 'replacement reuses the resident weight');
    await replacement.destroy();
    check(0, 0);
    await host.retire();
    assert.equal(dev.destroyed, 0);
  });
}

for (const mode of ['second chunk', 'first write', 'second allocation']) {
  await test(`SuperMat retains unpublished weights on failed ${mode} through recovery and host reuse`, async t => {
    const bytes = new Uint8Array(8), half = bytes.subarray(0, 4);
    const sha = data => createHash('sha256').update(data).digest('hex');
    let failing = true;
    const { dev, host, options, resources, check } = await weightHost(t, { fetchWeight(path) {
      if (path === '/tail' && failing) return new Response(null, { status: 503 });
      return new Response(path === '/first' ? bytes : half);
    } });
    const [row, other] = resources;
    resources.pop();
    row.manifest.bundle = { byteLength: 8, sha256: sha(bytes) };
    const [allocation] = row.manifest.allocations;
    if (mode === 'second allocation') {
      row.manifest.allocations.push({ ...other.manifest.allocations[0], allocationId: 'second', byteOffset: 4 });
    } else {
      allocation.byteLength = 8;
      Object.assign(allocation.tensors[0], { byteLength: 8, shape: [2] });
    }
    if (mode === 'second chunk') {
      row.chunks = { files: { head: 'head', tail: 'tail' }, allocations: [{ allocationId: 'weights',
        chunks: ['head', 'tail'].map((chunkId, i) => ({ chunkId, byteOffset: 4 * i, byteLength: 4, sha256: sha(half) })) }] };
    }
    const queue = dev.queue, events = [], buffers = [];
    dev.createBuffer = () => {
      const buffer = { destroys: 0, destroy() { this.destroys++; events.push('destroy'); } };
      buffers.push(buffer);
      return buffer;
    };
    const prior = mode === 'second allocation' ? 1 : 0;
    queue.writeBuffer = () => {
      events.push('write');
      if (failing && mode !== 'second chunk' && buffers.length === prior + 1) throw Error('weight write failed');
    };
    queue.onSubmittedWorkDone = async () => { events.push('fence'); throw Error('unsafe upload'); };
    const app = await createSuperMatApp(options);
    const error = await app.load().catch(error => error);
    assert.equal(error.gpuRouteHeld, true);
    assert.match(error.errors[0].message, mode === 'second chunk' ? /503/ : /weight write failed/);
    assert.match(error.errors[1].message, /unsafe upload/);
    assert.deepEqual(events, [...Array(prior + 1).fill('write'), 'fence']);
    if (mode === 'second chunk') {
      assert.equal(error.errors[0].chunkReport.failedChunkId, 'tail');
      assert.deepEqual(error.errors[0].chunkReport.failedAllocation.chunks.map(c => c.chunkId), ['head']);
    }
    const partial = buffers.at(-1);
    if (mode === 'first write') {
      t.mock.method(partial, 'destroy', () => { throw Error('buffer busy'); }, { times: 1 });
    }
    check(prior, 1);
    dev.queue = { async onSubmittedWorkDone() { throw Error('wrong queue'); } };
    await assert.rejects(app.destroy(), /unsafe upload/);
    await assert.rejects(host.retire(), { gpuRouteHeld: true });
    const gate = deferred();
    queue.onSubmittedWorkDone = () => gate.promise;
    const closing = app.destroy();
    await tick();
    assert.equal(partial.destroys, 0);
    check(prior, 1);
    gate.resolve();
    if (mode === 'first write') {
      await assert.rejects(closing, /buffer busy/);
      check(prior, 1);
      assert.equal(partial.destroys, 0);
      await app.destroy();
    } else await closing;
    assert.equal(partial.destroys, 1);
    check(0, 0);
    dev.queue = queue;
    failing = false;
    const replacement = await createSuperMatApp({ ...options, load: true });
    check(prior + 1, 0);
    assert.equal(replacement.snapshot().loaded, true);
    assert.equal(buffers.length, prior + 2, 'the incomplete allocation must be loaded again');
    await replacement.destroy();
    await host.retire();
    assert.deepEqual(buffers.map(buffer => buffer.destroys), buffers.map(() => 1));
  });
}

for (const shared of [false, true]) {
  await test(`canceling SuperMat in the first write leaves destruction to ${shared ? 'the other resident' : 'queue recovery'}`, async t => {
    const { dev, session, host, options, resources } = await weightHost(t);
    const other = shared && await session.registerRoute({ routeId: 'other' });
    const app = await createSuperMatApp(options);
    const fence = deferred(), entered = deferred();
    let closing, joined, destroys = 0;
    dev.createBuffer = () => ({ destroy() { destroys++; } });
    dev.queue.onSubmittedWorkDone = () => { entered.resolve(); return fence.promise; };
    dev.queue.writeBuffer = () => {
      if (other) joined = other.loadResidentModelResources({ manifest: defineWebGpuModelResourceManifest(resources[0].manifest) });
      closing = app.destroy();
    };
    const failed = assert.rejects(app.load());
    try {
      await entered.promise;
      assert.equal(destroys, 0);
      assert.equal(host.unsettledRuns().length, 1);
    } finally { fence.resolve(); }
    await Promise.all([failed, closing]);
    assert.equal(destroys, shared ? 0 : 1);
    if (other) {
      const lease = await joined;
      assert.equal(lease.release().status, 'released');
      session.unregisterRoute(other.routeId);
    }
    await host.retire();
    assert.equal(destroys, 1);
  });
}

await test('SuperMat retries only the unfinished lease after construction fails beyond the last acquisition', async t => {
  const { host, options, session, check } = await weightHost(t);
  const releases = [], construction = Error('load clock failed'), cleanup = Error('second lease blocked');
  let blocked = true;
  const observed = { ...session, async registerRoute(input) {
    const route = await session.registerRoute(input);
    return { ...route, async loadModelResourcesFromSource(request) {
      const lease = await route.loadModelResourcesFromSource(request);
      // The next clock read finalizes weightLoadMs, after the resource loop.
      if (lease.modelId === 'second') t.mock.method(performance, 'now', () => { throw construction; }, { times: 1 });
      return { ...lease, release() {
        releases.push(lease.modelId);
        if (lease.modelId === 'second' && blocked) throw cleanup;
        return lease.release();
      } };
    } };
  } };
  // A forwarding adapter uses the same single options object as the public API.
  const app = await createSuperMatApp({ ...options, session: observed, Adapter: input => api.createSuperMatAdapter(input) });
  const failure = await app.load().catch(error => error);
  assert.deepEqual(failure.errors, [construction, cleanup]);
  assert.equal(failure.gpuRouteHeld, true);
  check(1, 1);
  blocked = false;
  await app.destroy();
  assert.deepEqual(releases, ['first', 'second', 'second']);
  check(0, 0);
  await host.retire();
});

await test('standalone SuperMat keeps a failed write retryable on the submitting queue', async t => {
  const { dev, host, session, options } = await weightHost(t);
  const route = await session.registerRoute({ routeId: 'standalone' });
  const queue = dev.queue;
  let destroys = 0;
  dev.createBuffer = () => ({ destroy() { destroys++; } });
  queue.writeBuffer = () => { throw Error('write refused'); };
  queue.onSubmittedWorkDone = async () => { throw Error('fence refused'); };
  const error = await api.createSuperMatAdapter({ weightsUrl: options.weightsUrl, route }).catch(e => e);
  assert.equal(destroys, 0);
  assert.match(error.errors[0].message, /write refused/);
  assert.match(error.errors[1].message, /fence refused/);
  dev.queue = { async onSubmittedWorkDone() { throw Error('wrong queue'); } };
  queue.onSubmittedWorkDone = async () => {};
  await error.retryCleanup();
  session.unregisterRoute(route.routeId);
  await host.retire();
  assert.equal(destroys, 1);
});

await test('standalone SuperMat unwinds setup and preserves a refused release for retry', async t => {
  const { dev, host, session, options, resources, check } = await weightHost(t);
  const route = await session.registerRoute({ routeId: 'mat:weights' });
  resources[1].manifest.modelId = '';
  let attempts = 0;
  const error = await api.createSuperMatAdapter({ weightsUrl: options.weightsUrl, route: { ...route,
    async loadModelResourcesFromSource(request) {
      const lease = await route.loadModelResourcesFromSource(request);
      return { ...lease, release() {
        if (++attempts === 1) return { status: 'release-failed', failures: [{ message: 'weight busy' }] };
        return lease.release();
      } };
    },
  } }).catch(e => e);
  assert.equal(attempts, 1);
  assert.ok(error instanceof AggregateError, 'preserve both setup and lease release failures');
  assert.match(error.errors[0].message, /modelId/);
  assert.match(error.errors[1].message, /weight busy/);
  check(1, 0);
  dev.queue.onSubmittedWorkDone = async () => { throw Error('unrelated later work'); };
  await error.retryCleanup();
  session.unregisterRoute(route.routeId);
  check(0, 0);
  await host.retire();
});

const created = [];
async function Adapter(options) {
  await options.loading?.(options.signal);
  options.onProgress?.({ phase: 'weights' });
  const producer = { options, released: 0, identity: { modelId: 'fixture' }, weightLoadMs: 1,
    release() { this.released++; }, async run(request) {
      this.received = request;
      await options.beforeDuty?.(request);
      const s = request.schedule;
      if (s) await s.control.runDuty(async () => {
        const d = await s.runtime.prepareCommandDutyAtBoundary({ phase: 'fixture', kind: 'compute' }, s.invocation);
        s.runtime.settleCommandDuty(d, { status: 'encoded' });
      });
      if (request.fail) throw new TypeError('producer failure');
      return { maps: { albedo: request.image }, custom: request.custom };
    } };
  created.push(producer); return producer;
}
await test('SuperMat waits for async adapter release before retiring weights', async () => {
  const gate = deferred(), entered = deferred();
  const app = await createSuperMatApp({ device: device(), Adapter: async () => ({
    async release() { entered.resolve(); await gate.promise; },
  }) });
  let closed = false;
  const closing = app.destroy().then(() => { closed = true; });
  await entered.promise; await tick();
  const premature = closed;
  const resident = app.session.snapshot().routes.some(route => route.routeId === `${app.routeId}:weights`);
  gate.resolve(); await closing;
  assert.equal(premature, false, 'destroy resolved before adapter release');
  assert.equal(resident, true, 'weights unregistered during adapter release');
});
await checkUploadRetirement(device, options => createSuperMatApp({ ...options, Adapter }),
  (dev, done, mode) => assert.equal(created.at(-1).released, Number(done), mode));
{
  const dev = device(), gate = deferred(), entered = deferred();
  const app = await createSuperMatApp({ device: dev, load: false, Adapter,
    adapterOptions: { loading: async () => { dev.queue.submit(['upload']); entered.resolve(); await gate.promise; } } });
  const aborted = assert.rejects(app.load(), { name: 'AbortError' });
  await entered.promise;
  dev.queue.onSubmittedWorkDone = () => undefined;
  const held = assert.rejects(app.destroy(), { gpuRouteHeld: true });
  gate.resolve(); await aborted; await held;
  const model = created.at(-1);
  assert.equal(model.released, 0, 'aborted load cannot release before destruction fences its upload');
  assert.equal(app.session.snapshot().routes.length, 1);
  dev.queue.onSubmittedWorkDone = async () => {};
  await app.destroy(); assert.equal(model.released, 1);
}
async function frame(foreground, id) { assert.equal((await foreground.request({ requestId: id,
  run: opportunity => opportunity.submit([id]) }).completion).status, 'completed'); }
const image = { width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) };
{
  const dev = device(), progress = [];
  const app = await createSuperMatApp({ device: dev, Adapter, adapterOptions: { attention: 'streaming' }, onProgress: p => progress.push(p) });
  const model = app.adapter;
  await app.load(); assert.equal(progress.length, 1);
  await frame(app.foreground, 'before');
  const custom = { preserve: true };
  assert.equal((await app.infer({ image, size: 768, custom, scheduling: { targetDutyMs: 30, dutyFlops: 123 } })).custom, custom);
  assert.equal(model.received.image, image); assert.equal(model.received.size, 768);
  assert.equal(model.received.schedule.targetDutyMs, 30); assert.equal(model.received.schedule.dutyFlops, 123);
  await assert.rejects(app.infer({ image, fail: true }), /producer failure/);
  await app.infer({ image }); await frame(app.foreground, 'after');
  assert.equal(app.foreground.snapshot().activeRun, null);
  assert.equal(app.snapshot().phase, 'idle');
  assert.equal(app.session.snapshot().routes.length, 1, 'only the resident weight route remains');
  const closing = app.destroy(); assert.equal(app.destroy(), closing); await closing;
  assert.equal(model.released, 1); assert.equal(dev.destroyed, 0);
  assert.equal(app.session.snapshot().status, 'closed'); assert.equal(app.foreground.snapshot().disposed, true);
  await assert.rejects(async () => app.infer({ image }), /destroyed/);
}
{
  let fail = true, loads = 0;
  const app = await createSuperMatApp({ device: device(), Adapter, load: false,
    adapterOptions: { loading: async () => { loads++; if (fail) throw Error('missing weights'); } } });
  const first = app.load(), second = app.load(); assert.equal(first, second);
  await assert.rejects(first, /missing weights/);
  assert.equal(app.session.snapshot().routes.length, 0); assert.equal(app.adapter, null);
  fail = false; await app.load(); assert.equal(loads, 2); await app.destroy();
}
{
  const dev = device(), session = await createWebGpuInferenceSession({ device: dev, sessionId: 'shared', adapterName: 'fixture' });
  const foreground = createWebGpuForegroundService({ device: dev, routeId: 'host' });
  const route = await session.registerRoute({ routeId: 'host' });
  const held = deferred(), entered = deferred();
  const host = route.enqueue({ jobId: 'host-load', execute: async () => {
    const run = await foreground.beginRun('host-load'); entered.resolve(); await held.promise; await run.finish();
  } });
  await entered.promise;
  const count = created.length;
  const app = await createSuperMatApp({ session, foreground, Adapter, load: false });
  const loading = app.load(); await tick();
  assert.equal(created.length, count, 'adapter loading must wait for host admission');
  held.resolve(); await host.completion; await loading;
  const b = await createSuperMatApp({ session, foreground, Adapter });
  assert.notEqual(app.routeId, b.routeId);
  await Promise.all([app.infer({ image }), b.infer({ image })]);
  const hold2 = deferred(), entered2 = deferred();
  const host2 = route.enqueue({ jobId: 'host-cancel', execute: async () => {
    const run = await foreground.beginRun('host-cancel'); entered2.resolve(); await hold2.promise; await run.finish();
  } });
  await entered2.promise;
  const pending = app.infer({ image }); app.stop();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(foreground.snapshot().activeRun, 'pending cancellation must preserve host foreground');
  hold2.resolve(); await host2.completion;
  await app.destroy(); await b.destroy();
  assert.equal(session.snapshot().status, 'active'); assert.equal(foreground.snapshot().disposed, false);
  assert.equal((await route.enqueue({ jobId: 'still-host', execute: () => 42 }).completion).output, 42);
  await frame(foreground, 'still-host'); await foreground.dispose(); session.close();
  await assert.rejects(() => createSuperMatApp({ session, Adapter }), /host foreground/);
  await assert.rejects(() => createSuperMatApp({ session, foreground, device: device(), Adapter }), /must match/);
}
{
  const entered = deferred(), release = deferred();
  const app = await createSuperMatApp({ device: device(), Adapter, adapterOptions: { beforeDuty: options =>
    options.schedule.withForeground('worker', async () => { entered.resolve(); await release.promise; }) } });
  const run = app.infer({ image }), outcome = run.then(value => ({ value }), error => ({ error }));
  await entered.promise;
  const pausing = app.pause(); await tick(); release.resolve();
  assert.equal((await pausing).status, 'paused'); await frame(app.foreground, 'paused');
  await app.resume(); assert.equal((await outcome).error, undefined);
  await app.destroy();
}
{
  const entered = deferred(), release = deferred();
  const app = await createSuperMatApp({ device: device(), Adapter, adapterOptions: { beforeDuty: async () => { entered.resolve(); await release.promise; } } });
  const run = app.infer({ image }); await entered.promise;
  await assert.rejects(async () => app.infer({ image }), /already running/);
  await app.pause(); app.stop(); release.resolve(); await assert.rejects(run, { name: 'AbortError' });
  await app.infer({ image }); await app.destroy();
}
console.log('SuperMat application ownership, admission, controls, retry and options passed');
