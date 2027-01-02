// kaminos-test: node
// Drive the real SuperMat op and Kit foreground boundary on a recording queue.
// Synthetic completion times isolate frame latency, duty time and control work.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuForegroundService, createWebGpuInferenceRuntime } from '../../../webgpu-inference-kit/src/core.js';
import { createSuperMatApp } from '../supermat-app.js';
import { createSuperMatOps } from '../supermat-ops.js';
import { SUPERMAT_ROUTE_ID as routeId } from '../supermat-route.js';

const flops = 4 * 64 ** 3;
function fixture(t, { timestamps = false, profile = false, fences = [], submitError } = {}) {
  const events = [], destroyed = [];
  const device = {
    features: new Set(timestamps ? ['timestamp-query'] : []),
    createQuerySet: () => ({ destroy() { destroyed.push('query'); } }),
    createBuffer({ size, label, usage }) {
      const bytes = new ArrayBuffer(size);
      return {
        getMappedRange: () => bytes, unmap() {},
        async mapAsync() { new BigUint64Array(bytes).set([1n, 6000001n]); },
        destroy() { destroyed.push(label ?? (usage & 1 ? 'readback' : 'resolve')); },
      };
    },
    createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout() {} }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
      resolveQuerySet() {}, copyBufferToBuffer() {}, finish: () => 'model',
    }),
    queue: {
      submit([command]) { events.push(command); if (submitError) throw submitError; },
      onSubmittedWorkDone() { events.push('fence'); return fences.length ? fences.shift() : Promise.resolve(); },
    },
  };
  const ops = createSuperMatOps(device, { profile });
  t.after(() => ops.destroy());
  async function encode(schedule = {}) {
    ops.setSchedule({
      runtime: { async prepareCommandDutyAtBoundary(d) { return d; }, settleCommandDuty() {} },
      invocation: { invocationId: 'model' }, dutyFlops: flops, targetDutyMs: 12, dutyFlopsBounds: [1, 1e9],
      ...schedule,
    });
    const q = ops.alloc([64, 64]);
    await ops.flashAttention({ q, k: q, v: q, queries: 64, keys: 64, heads: 1, headDim: 64, scale: 0.125 });
  }
  return { ops, device, events, destroyed, encode };
}

for (const timestamps of [false, true]) {
  test(`capture both prefixes before control resumes, adapt from ${timestamps ? 'GPU time' : 'own time'}`, async t => {
    const before = Promise.withResolvers(), after = Promise.withResolvers();
    const { ops, device, events, destroyed, encode } = fixture(t, { timestamps, fences: [before.promise, after.promise] });
    const foreground = createWebGpuForegroundService({ routeId, device });
    const run = await foreground.beginRun('material');
    t.after(async () => { await run.finish(); await foreground.dispose(); });
    const runtime = await createWebGpuInferenceRuntime({ device, routeId, adapterName: 'recording',
      foregroundOpportunities: run.foregroundOpportunities });
    let clock = 100;
    t.mock.method(performance, 'now', () => clock);
    const frame = foreground.request({ requestId: 'frame', run: context => context.submit(['frame']) });
    await runtime.runInvocation({ invocationId: 'material' }, async invocation => {
      await encode({ runtime, invocation, control: { async runDuty(work) {
        await work();
        events.push('resume');
        clock = 130; before.resolve(); await Promise.resolve();
        assert.deepEqual(destroyed, []);
        clock = 142; after.resolve(); await Promise.resolve();
        clock = 190;
      } }, waitWindow(work) { events.push('wait'); return work(); } });
      await ops.flush();
    });
    assert.equal((await frame.completion).status, 'completed');
    assert.deepEqual(events, ['frame', 'fence', 'model', 'fence', 'resume', 'wait']);
    const [row] = ops.stats.dutyHistory;
    assert.equal(row.submittedAt, 100);
    assert.equal(row.queueMs, 42);
    assert.equal(row.ownMs, 12);
    assert.equal(row.gpuMs, timestamps ? 6 : null);
    assert.equal(ops.scheduleState().currentDutyFlops, timestamps ? flops * Math.sqrt(2) : flops);
    assert.deepEqual(destroyed.sort(), timestamps ? ['query', 'readback', 'resolve', 'supermat.params'] : ['supermat.params']);
  });
}

// The four wall clock reads are gate, submission, preceding work and completion.
// A lost gate sample still leaves a complete interval for model feedback.
for (const [index, sample, gateWaitMs, queueMs, ownMs] of [
  [0, 'gate', null, 20, 10],
  [1, 'submit', null, null, null],
  [2, 'preceding', 10, 20, null],
  [3, 'completion', 10, null, null],
]) {
  test(`a failed ${sample} clock invalidates only dependent duty measurements`, async t => {
    const { ops, encode, events, destroyed } = fixture(t);
    const rows = [];
    await encode({ onDuty: row => rows.push(row) });
    const error = Error(`${sample} unavailable`);
    let read = 0;
    t.mock.method(performance, 'now', () => {
      if (read++ === index) throw error;
      return read * 10;
    });
    await ops.flush();
    assert.deepEqual(events, ['fence', 'model', 'fence']);
    assert.deepEqual(destroyed, ['supermat.params']);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.submittedAt, index === 1 ? null : 20);
    assert.equal(row.gateWaitMs, gateWaitMs);
    assert.equal(row.queueMs, queueMs);
    assert.equal(row.ownMs, ownMs);
    assert.equal(ops.scheduleState().currentDutyFlops, ownMs === null ? flops : flops * Math.sqrt(12 / ownMs));
    assert.deepEqual(row.timingErrors, [{ sample, name: error.name, message: error.message }]);
  });
}

test('independent GPU timestamps still adapt the budget when all wall clock reads fail', async t => {
  const { ops, encode } = fixture(t, { timestamps: true });
  await encode();
  t.mock.method(performance, 'now', () => NaN);
  await ops.flush();
  const [row] = ops.stats.dutyHistory;
  assert.equal(row.gateWaitMs, null);
  assert.equal(row.queueMs, null);
  assert.equal(row.ownMs, null);
  assert.equal(row.gpuMs, 6);
  assert.equal(ops.scheduleState().currentDutyFlops, flops * Math.sqrt(2));
  assert.deepEqual(row.timingErrors.map(e => e.sample), ['gate', 'submit', 'preceding', 'completion']);
});

test('a missing completion after submission cannot release scratch until a recovery fence', async t => {
  const recovery = Promise.withResolvers();
  const { ops, events, destroyed, encode } = fixture(t, { timestamps: true, fences: [Promise.resolve(), undefined, recovery.promise] });
  await encode();
  await assert.rejects(ops.flush(), /onSubmittedWorkDone must return a Promise/);
  assert.deepEqual(events, ['fence', 'model', 'fence']);
  assert.deepEqual(destroyed, []);
  const cleanup = ops.discard();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(destroyed, []);
  recovery.resolve();
  await cleanup;
  assert.deepEqual(destroyed.sort(), ['query', 'readback', 'resolve', 'supermat.params']);
  assert.equal(ops.stats.dutyHistory.length, 0);
});

test('a refused submission keeps its error and releases the unsubmitted uniform on discard', async t => {
  const error = new Error('submit refused');
  const { ops, encode, destroyed, events } = fixture(t, { submitError: error });
  await encode();
  await assert.rejects(ops.flush(), e => e === error);
  assert.deepEqual(events, ['fence', 'model']);
  await ops.discard();
  assert.deepEqual(destroyed, ['supermat.params']);
  assert.equal(ops.stats.duties, 0);
});

test('cancelling after encoding releases the unused timestamp set and starts the next run clean', async t => {
  const { ops, encode, events, destroyed } = fixture(t, { timestamps: true });
  const controller = new AbortController();
  await encode({ signal: controller.signal });
  controller.abort();
  await assert.rejects(ops.flush(), error => error === controller.signal.reason);
  await ops.discard();
  assert.deepEqual(events, ['fence']);
  assert.deepEqual(destroyed.sort(), ['query', 'supermat.params']);
  await encode();
  await ops.flush();
  assert.equal(ops.stats.dutyHistory[0].gpuMs, 6);
});

test('discard cannot turn an absent recovery fence into a completed submission', async t => {
  const { ops, encode, destroyed } = fixture(t, { fences: [Promise.resolve(), undefined, undefined] });
  await encode();
  await assert.rejects(ops.flush());
  await assert.rejects(ops.discard(), /onSubmittedWorkDone must return a Promise/);
  assert.deepEqual(destroyed, []);
  await ops.discard();
  assert.deepEqual(destroyed, ['supermat.params']);
});

// Real app, default adapter and first numerical dispatch. Empty weights stop
// the encoder immediately after it allocates the input transform's scratch.
const request = { image: { width: 1, height: 1, data: new Uint8Array([1, 2, 3, 255]) }, size: 64 };
async function modelFixture(t) {
  const { device, destroyed, events } = fixture(t, { timestamps: true });
  const faults = [];
  device.lost = new Promise(() => {});
  device.pushErrorScope = () => {};
  device.popErrorScope = async () => null;
  device.queue.writeBuffer = () => events.push('upload');
  device.queue.onSubmittedWorkDone = async () => {
    events.push('fence');
    const error = faults.shift();
    if (error) throw error;
  };
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    schema: 'supermat.browser-weight-package.v0', status: 'succeeded', constants: { vScale: 1 }, resources: [],
  }));
  const app = await createSuperMatApp({ device, routeId, adapterOptions: { cpuWorker: false } });
  t.after(() => app.destroy());
  events.length = 0;
  return { app, device, events, destroyed, faults };
}

test('a failed input write survives a failed discard and successful application settlement', async t => {
  const { app, device, faults, events } = await modelFixture(t);
  const write = Error('input rejected'), discard = Error('discard rejected');
  device.queue.writeBuffer = () => { events.push('upload'); throw write; };
  faults.push(discard);
  await assert.rejects(app.infer(request), error => {
    assert.deepEqual(events, ['upload', 'fence', 'fence']);
    assert.ok(error instanceof AggregateError);
    assert.equal(error.cause, write);
    assert.deepEqual(error.errors, [write, discard]);
    return true;
  });
});

test('failed discard blocks the next upload until the old uniform and query can be retired', async t => {
  const { app, events, destroyed, faults } = await modelFixture(t);
  const retry = Error('still no completion');
  faults.push(Error('discard rejected'));
  await assert.rejects(app.infer(request));
  assert.deepEqual(destroyed, []);
  faults.push(retry);
  await assert.rejects(app.infer(request), e => e === retry);
  assert.equal(events.filter(e => e === 'upload').length, 1);
  assert.deepEqual(destroyed, []);
  events.length = 0;
  await assert.rejects(app.infer(request), /missing SuperMat weight vae.encoder.conv_in.weight/);
  assert.deepEqual(events, ['fence', 'upload', 'fence', 'fence']);
  assert.deepEqual(destroyed.filter(x => x === 'query' || x === 'supermat.params').sort(),
    ['query', 'query', 'supermat.params', 'supermat.params']);
  await app.destroy();
  assert.equal(destroyed.length, 8);
});

test('destruction retries failed model discard before releasing scratch, activations or the weights route', async t => {
  const { app, destroyed, faults } = await modelFixture(t);
  faults.push(Error('discard rejected'));
  await assert.rejects(app.infer(request));
  const retry = Error('model retry failed');
  faults.push(null, retry); // Kit retirement succeeds, then the model retries its own discard.
  await assert.rejects(app.destroy(), e => e === retry);
  assert.deepEqual(destroyed, []);
  assert.ok(app.session.snapshot().routes.some(route => route.routeId === `${routeId}:weights`));
  await app.destroy();
  await app.destroy();
  assert.deepEqual(destroyed.sort(), ['query', 'supermat.input', 'supermat.params', 'supermat.vae.input']);
});

test('a partially destroyed adapter permits teardown retry but cannot start another model run', async t => {
  const { app, device, destroyed } = await modelFixture(t);
  const adapter = app.adapter, make = device.createBuffer;
  const failure = Error('activation still held');
  device.createBuffer = options => {
    const buffer = make(options), destroy = buffer.destroy;
    if (options.label === 'supermat.vae.input') buffer.destroy = () => {
      buffer.destroy = destroy;
      throw failure;
    };
    return buffer;
  };
  await assert.rejects(app.infer(request), /missing SuperMat weight/);
  await assert.rejects(app.destroy(), e => e === failure);
  await assert.rejects(adapter.run(request), /released/);
  await app.destroy();
  assert.deepEqual(destroyed.sort(), ['query', 'supermat.input', 'supermat.params', 'supermat.vae.input']);
});

test('failed readback and discard keep staging until the submitting queue recovers', async t => {
  const { ops, device, destroyed } = fixture(t, { fences: [undefined, undefined, undefined] });
  await assert.rejects(ops.read(ops.alloc([4])), /onSubmittedWorkDone/);
  await assert.rejects(ops.discard(), /onSubmittedWorkDone/);
  device.queue = { onSubmittedWorkDone: async () => {} };
  await assert.rejects(ops.destroy(), /onSubmittedWorkDone/);
  assert.deepEqual(destroyed, []);
  await ops.destroy();
  assert.deepEqual(destroyed.sort(), ['supermat.activation', 'supermat.readback']);
});

test('direct destruction after a failed flush also waits for retained scratch', async t => {
  const recovery = Promise.withResolvers();
  const { ops, destroyed } = fixture(t, { fences: [undefined, recovery.promise] });
  ops.affine({ x: ops.alloc([1]), shape: [1] });
  await assert.rejects(ops.flush(), /onSubmittedWorkDone/);
  const retirement = ops.destroy();
  assert.deepEqual(destroyed, []);
  recovery.resolve();
  await retirement;
  assert.deepEqual(destroyed.sort(), ['supermat.activation', 'supermat.affine', 'supermat.params']);
});

test('a partial discard retries only unfinished scratch and permits another submission', async t => {
  const { ops, device, events, encode } = fixture(t);
  const make = device.createBuffer, failure = Error('second uniform cleanup');
  const released = [];
  let fail = true;
  device.createBuffer = options => {
    const buffer = make(options);
    if (options.label === 'supermat.params') buffer.destroy = () => {
      if (fail && released.length === 1) { fail = false; throw failure; }
      released.push(buffer);
    };
    return buffer;
  };
  await encode();
  ops.affine({ x: ops.alloc([1]), shape: [1] });
  await assert.rejects(ops.discard(), e => e === failure);
  assert.equal(released.length, 1);
  await ops.discard();
  assert.equal(released.length, 2);
  assert.notEqual(released[0], released[1]);
  await encode();
  await ops.flush();
  assert.equal(released.length, 3);
  assert.equal(events.filter(e => e === 'model').length, 1);
});

test('the application holds admission through both prefix captures and services the requested frame first', async t => {
  const { device, ops, events, encode } = fixture(t);
  device.lost = new Promise(() => {});
  // Replace weight loading and the full network with one real op. Keep the
  // application, session, foreground service, invocation and pause control.
  const depths = [];
  let frame;
  const app = await createSuperMatApp({ device, routeId, Adapter: async () => ({
    release() {},
    async run({ schedule }) {
      const capture = device.queue.onSubmittedWorkDone;
      device.queue.onSubmittedWorkDone = () => {
        depths.push(schedule.control.snapshot().activeDutyCount);
        return capture();
      };
      try {
        frame = app.foreground.request({ requestId: 'live-frame', run: context => context.submit(['frame']) });
        await encode(schedule);
        await ops.flush();
      } finally { device.queue.onSubmittedWorkDone = capture; }
      return ops.stats.duties;
    },
  }) });
  t.after(() => app.destroy());
  events.length = 0;
  assert.equal(await app.infer(), 1);
  assert.equal((await frame.completion).status, 'completed');
  assert.deepEqual(events, ['frame', 'fence', 'model', 'fence', 'fence']);
  assert.deepEqual(depths, [1, 1]);
  assert.equal(app.snapshot().phase, 'idle');
  assert.equal(app.session.snapshot().routes.length, 1);
});

test('a rejected prefix remains visible while the next block encodes, without releasing either uniform early', async t => {
  const own = Promise.withResolvers(), error = Error('duty failed');
  const { ops, encode, events, destroyed } = fixture(t, { fences: [Promise.resolve(), own.promise] });
  await encode();
  await ops.yieldPoint('first');
  const x = ops.alloc([1]);
  ops.affine({ x, shape: [1] });
  own.reject(error);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(destroyed, []);
  await assert.rejects(ops.flush(), e => e === error);
  assert.deepEqual(events, ['fence', 'model', 'fence']);
  await ops.discard();
  assert.deepEqual(destroyed, ['supermat.params', 'supermat.params']);
});

for (const profile of [false, true]) {
  test(`unscheduled flush requires a real fence before releasing scratch (profile=${profile})`, async t => {
    const { ops, destroyed, events } = fixture(t, { timestamps: true, profile, fences: [undefined] });
    ops.affine({ x: ops.alloc([1]), shape: [1] });
    await assert.rejects(ops.flush(), /onSubmittedWorkDone must return a Promise/);
    assert.deepEqual(destroyed, []);
    await ops.discard();
    assert.deepEqual(events, ['model', 'fence', 'fence']);
    assert.deepEqual(destroyed.sort(), profile ? ['query', 'readback', 'resolve', 'supermat.params'] : ['supermat.params']);
    assert.equal(ops.stats.profile.length, 0);
    ops.affine({ x: ops.alloc([1]), shape: [1] });
    await ops.flush();
    assert.deepEqual(ops.stats.profile.map(row => row.ms), profile ? [6] : []);
  });
}

test('a stop during the foreground turn settles the encoded descriptor without submitting', async t => {
  const controller = new AbortController();
  const { ops, encode, events, destroyed } = fixture(t);
  const runtime = {
    async prepareCommandDutyAtBoundary(d) { controller.abort(); return d; },
    settleCommandDuty(d, result) { events.push([d.phase, result.status]); },
  };
  await encode({ runtime, signal: controller.signal });
  await assert.rejects(ops.flush(), error => error === controller.signal.reason);
  assert.deepEqual(events, [['flush', 'encoded']]);
  await ops.discard();
  assert.deepEqual(destroyed, ['supermat.params']);
});
