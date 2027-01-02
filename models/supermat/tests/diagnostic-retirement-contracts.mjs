// kaminos-test: node
// Run both browser entry points with the Kit session and a recording device.
// A partial package gets through the first encoder capture, then fails in the
// next block. No kernels execute and these checks make no parity claim.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { runSuperMatRouteWitness } from '../supermat-route-witness.js';
import * as stageWitness from '../supermat-witness.js';

const weights = new Uint8Array(260);
const manifest = {
  modelId: 'fixture', revision: 'v1',
  bundle: { byteLength: weights.length, sha256: createHash('sha256').update(weights).digest('hex') },
  allocations: [{ allocationId: 'weights', byteOffset: 0, byteLength: weights.length, usage: 0x88, tensors: [
    { name: 'vae.encoder.conv_in.weight', dtype: 'f32', shape: [1, 3, 3, 3], byteOffset: 0, byteLength: 108 },
    { name: 'vae.encoder.conv_in.bias', dtype: 'f32', shape: [1], byteOffset: 256, byteLength: 4 },
  ] }],
};

function fixture(t, route, { copyFailure, opsOptions, writeFailure } = {}) {
  const entered = Promise.withResolvers(), recovery = Promise.withResolvers(), retired = [];
  let failDiscard = route && !writeFailure;
  const writes = [];
  const device = {
    features: new Set(), limits: {}, lost: new Promise(() => {}),
    destroy() { retired.push('device'); },
    pushErrorScope() {}, popErrorScope() {},
    createTexture: () => ({ destroy() {} }),
    createBuffer({ label, size }) {
      const bytes = new ArrayBuffer(size);
      return { getMappedRange: () => bytes, unmap() {}, async mapAsync() {},
        destroy() { if (label !== 'supermat.decoded-image.readback') retired.push(label); } };
    },
    createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout() {} }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      copyTextureToBuffer() {}, copyBufferToBuffer() { if (copyFailure) throw copyFailure; }, finish() {},
    }),
    queue: {
      submit() {}, copyExternalImageToTexture() {},
      writeBuffer(buffer) { writes.push(buffer); if (writeFailure) throw writeFailure; },
      onSubmittedWorkDone() {
        if (failDiscard) { failDiscard = false; return Promise.reject(Error('discard failed')); }
        entered.resolve();
        return recovery.promise;
      },
    },
  };
  const globals = {
    location: new URL('https://example.invalid/'),
    navigator: { gpu: { requestAdapter: async () => ({ features: new Set(), limits: {}, requestDevice: async () => device }) } },
    ImageBitmap: class { width = 1; height = 1; close() {} },
    createImageBitmap: async () => new ImageBitmap(),
    async fetch(url) {
      switch (new URL(url, location).pathname) {
        case '/fixture/manifest.json': return Response.json({ status: 'succeeded', imageSize: 64,
          tensors: { 'input.rgb': { shape: [1, 3, 1, 1], file: 'rgb' } } });
        case '/fixture/rgb': return new Response(new Float32Array(3));
        case '/weights/package.json': return Response.json({ schema: 'supermat.browser-weight-package.v0',
          status: 'succeeded', constants: { vScale: 1 }, resources: [{ resourceId: 'vae-encoder', file: 'model', manifest }] });
        case '/weights/model': return new Response(weights);
        case '/image': return new Response();
        case '/decoded-reference': return new Response(null, { status: 404 });
        default: throw Error('Unexpected URL ' + url);
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
  const pending = route ? runSuperMatRouteWitness({ adapterOptions: { cpuWorker: false } })
    : stageWitness.runSuperMatWitness({ stage: 'vae-encoder', opsOptions });
  return { pending, retired, entered, recovery, queue: device.queue, device, writes };
}

for (const failure of ['profile', 'stage upload', 'route upload']) {
  test(`a failed ${failure} keeps diagnostic weights and device behind the original queue`, async t => {
    const { pending, entered, retired, recovery, queue, device, writes } = fixture(t, failure === 'route upload',
      failure === 'profile' ? { opsOptions: { profile: true } } : { writeFailure: Error('write refused') });
    const early = await Promise.race([entered.promise, pending]);
    assert.equal(writes.length, 1);
    assert.equal(early, undefined, JSON.stringify(early));
    assert.deepEqual(retired, []);
    device.queue = { async onSubmittedWorkDone() { throw Error('wrong queue'); } };
    recovery.reject(Error('weight fence refused'));
    const live = await pending;
    const report = JSON.parse(JSON.stringify(live));
    assert.equal(report.status, 'failed');
    assert.equal(report.phase, failure === 'profile' ? 'execution' : 'weights');
    assert.match(report.error, failure === 'profile' ? /timestamp-query/ : /write refused/);
    assert.match(report.cleanupError, /weight fence refused/);
    assert.deepEqual(retired, []);
    queue.onSubmittedWorkDone = () => undefined;
    await assert.rejects(live.retryCleanup(), /must return a Promise/);
    assert.deepEqual(retired, []);
    let calls = 0;
    queue.onSubmittedWorkDone = async () => { calls++; };
    await Promise.all([live.retryCleanup(), live.retryCleanup()]);
    assert.equal(calls, 1);
    assert.deepEqual(retired, ['fixture@v1:weights', 'device']);
  });
}

for (const route of [false, true]) {
  const name = route ? 'route' : 'stage';
  test(name + ' witness keeps an unsuccessful session close retryable', async t => {
    const { pending, recovery, retired, device } = fixture(t, route);
    let attempts = 0;
    const create = device.createBuffer;
    device.createBuffer = descriptor => {
      const buffer = create(descriptor);
      if (descriptor.label === 'fixture@v1:weights') {
        const destroy = buffer.destroy;
        buffer.destroy = () => {
          if (++attempts === 1) throw Error('weights still busy');
          destroy();
        };
      }
      return buffer;
    };
    recovery.resolve();
    const live = await pending;
    assert.match(live.error, /missing SuperMat weight/);
    assert.match(live.cleanupError, /weights still busy/);
    assert.ok(!retired.includes('device'));
    await live.retryCleanup();
    assert.equal(attempts, 2);
    assert.deepEqual(retired.slice(-2), ['fixture@v1:weights', 'device']);
  });
  for (const reject of [false, true]) {
    test(name + ' witness retains resources until recovery ' + (reject ? 'rejects' : 'succeeds'), async t => {
      const { pending, retired, entered, recovery, queue } = fixture(t, route);
      const outcome = pending.then(result => result, error => ({ error: String(error) }));
      try {
        const early = await Promise.race([entered.promise, outcome]);
        assert.equal(early, undefined, JSON.stringify(early));
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual([...retired], []);
        assert.equal(await Promise.race([outcome, 'pending']), 'pending');
        if (reject) recovery.reject(Error('recovery failed'));
      } finally { recovery.resolve(); }
      const live = await pending;
      const result = JSON.parse(JSON.stringify(live));
      assert.equal(result.status, 'failed');
      assert.equal(result.phase, route ? 'runs' : 'execution');
      assert.match(result.error, /missing SuperMat weight vae.encoder.down_blocks/);
      if (route) assert.match(result.error, /discard failed/);
      if (reject) {
        assert.match(result.cleanupError, /recovery failed/);
        assert.deepEqual(retired, []);
        let retries = 0;
        queue.onSubmittedWorkDone = async () => { retries++; };
        await Promise.all([live.retryCleanup(), live.retryCleanup()]);
        assert.equal(retries, 1);
      } else {
        assert.equal(result.cleanupError, undefined);
      }
      assert.equal(retired.at(-1), 'device');
      assert.equal(retired.filter(label => label === 'fixture@v1:weights').length, 1);
      if (!route) assert.equal(retired.filter(label => label === 'capture.vae.encoder.conv_in#0').length, 1);
    });
  }
}

test('a failed capture copy still owns its destination until retirement', async t => {
  const { pending, recovery, retired } = fixture(t, false, { copyFailure: Error('capture refused') });
  recovery.resolve();
  assert.match((await pending).error, /capture refused/);
  assert.ok(retired.includes('capture.vae.encoder.conv_in#0'));
});

test('cleanup alone can fail a completed comparison and retry skips finished steps', async () => {
  const result = { status: 'passed', phase: 'complete' }, events = [];
  const route = { routeId: 'test', async drain() { events.push('drain'); } };
  const session = {
    unregisterRoute(id) { events.push(id); throw Error('route held'); },
    close() { events.push('close'); },
  };
  await stageWitness.retireSuperMatWitness(result, session, route, [() => events.push('release')]);
  assert.equal(result.status, 'failed');
  assert.equal(result.phase, 'cleanup');
  assert.match(result.error, /route held/);
  assert.deepEqual(events, ['release', 'drain', 'test']);
  session.unregisterRoute = id => events.push(id);
  await result.retryCleanup();
  assert.deepEqual(events, ['release', 'drain', 'test', 'test', 'close']);
});
