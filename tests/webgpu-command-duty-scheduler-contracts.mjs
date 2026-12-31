// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { KleinDutyScheduler } from '../models/flux2-klein/klein-duties.js';
import { createWebGpuInferenceControl } from '../webgpu-inference-kit/src/inference-control.js';
import { createWebGpuInferenceSession } from '../webgpu-inference-kit/src/inference-session.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  const events = [];
  const fences = [];
  let next = 0;
  const device = {
    createCommandEncoder() {
      const id = ++next;
      return { finish: () => ({ id }) };
    },
    queue: {
      submit(commands) { events.push(['submit', commands[0].id]); },
      onSubmittedWorkDone() { return fences.shift()?.promise ?? Promise.resolve(); },
    },
  };
  const descriptors = [];
  const runtime = {
    async prepareCommandDutyAtBoundary(input, invocation) {
      events.push(['foreground', input.phase, invocation.invocationId]);
      descriptors.push(input);
      return { ...input, dutyId: `duty-${descriptors.length}` };
    },
    settleCommandDuty(descriptor, result) { events.push(['settle', descriptor.dutyId, result.status]); },
  };
  const invocation = { invocationId: 'test-run' };
  return { device, runtime, invocation, descriptors, events, fences };
}

function tracked() {
  return { destroyed: 0, destroy() { this.destroyed += 1; } };
}

test('a shared scheduler records the actual consumer model in its command duties', async () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device, { model: 'unimate', label: 'motion' });
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, targetDutyMs: 0, dutyFlops: 10 });
  scheduler.encoder();
  scheduler.addFlops(10);
  await scheduler.flush('motion-forward');
  assert.equal(f.descriptors[0].metadata.model, 'unimate');
  assert.equal(f.descriptors[0].metadata.estimatedFlops, 10);
});

test('plain execution keeps work together until the producer forces a boundary', async () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.encoder();
  scheduler.addFlops(100);
  await scheduler.boundary('operator');
  assert.deepEqual(f.events, []);
  await scheduler.boundary('model-boundary', { force: true });
  assert.deepEqual(f.events, [['submit', 1]]);
  await scheduler.flush();
  assert.equal(scheduler.stats.duties, 0);
});

test('the control and foreground boundary admit work before it is submitted', async () => {
  const f = fixture();
  const gate = deferred();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, control: {
    async runDuty(work) { f.events.push(['control']); await gate.promise; await work(); },
  } });
  scheduler.encoder();
  const flushing = scheduler.flush('forward');
  assert.deepEqual(f.events, [['control']]);
  gate.resolve();
  await flushing;
  assert.deepEqual(f.events.map(x => x[0]), ['control', 'foreground', 'settle', 'submit']);
});

test('submitted transient buffers retire only after their queue fence', async () => {
  const f = fixture();
  const fence = deferred();
  f.fences.push(fence);
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  await scheduler.submitDuty('forward');
  assert.equal(buffer.destroyed, 0);
  fence.resolve();
  await scheduler.flush();
  assert.equal(buffer.destroyed, 1);
});

test('a racing Pause fences the host after the model prefix, not in its place', async () => {
  const f = fixture();
  const model = deferred(), host = deferred();
  f.fences.push(model, host);
  const control = createWebGpuInferenceControl({ queue: f.device.queue });
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, control });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  const submitting = scheduler.submitDuty('forward');
  const pausing = control.pause();
  await submitting;
  model.resolve();
  await new Promise(setImmediate);
  try {
    assert.equal(buffer.destroyed, 1, 'the model owns the first fence');
    assert.equal(control.snapshot().status, 'pausing', 'Pause still needs the host fence');
  } finally {
    host.resolve();
    await pausing;
    await control.close();
    await scheduler.flush();
  }
});

test('flush reports a failed prefix only after all overlapping submissions retire', async () => {
  const f = fixture();
  const first = deferred(), second = deferred();
  f.fences.push(first, second);
  const scheduler = new KleinDutyScheduler(f.device);
  const completed = [];
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, maxInFlight: 2,
    onDuty: row => completed.push(row.label) });
  const buffers = [];
  for (const label of ['first', 'second']) {
    buffers.push(scheduler.track(tracked()));
    scheduler.encoder();
    await scheduler.submitDuty(label);
  }
  assert.deepEqual(scheduler.stats.history.map(row => row.inFlightAtSubmit), [0, 1]);
  let settled = false;
  const flushing = assert.rejects(scheduler.flush(), /first prefix failed/).then(() => { settled = true; });
  first.reject(new Error('first prefix failed'));
  await new Promise(setImmediate);
  assert.equal(settled, false, 'the second prefix is still in flight');
  assert.deepEqual(buffers.map(buffer => buffer.destroyed), [1, 0]);
  assert.throws(() => scheduler.setSchedule(null), /pending/);
  second.resolve();
  await flushing;
  assert.deepEqual(buffers.map(buffer => buffer.destroyed), [1, 1]);
  assert.deepEqual(completed, ['second']);
});

async function withRegisteredScheduler(t, maxInFlight, run) {
  const f = fixture();
  f.device.lost = deferred().promise;
  const session = await createWebGpuInferenceSession({
    device: f.device, adapterName: 'fixture', sessionId: 'flush-overlap',
  });
  t.after(() => session.close());
  const { runtime } = await session.registerRoute({ routeId: 'flush-route' });
  const control = createWebGpuInferenceControl({ queue: f.device.queue });
  t.after(() => control.close());
  await runtime.runInvocation({ invocationId: 'flush-final-duty' }, async invocation => {
    const scheduler = new KleinDutyScheduler(f.device);
    scheduler.setSchedule({ runtime, invocation, control, maxInFlight });
    await run(f, scheduler, control);
  });
}

test('backpressure failure during the final submit drains the other accepted prefix', async t => {
  await withRegisteredScheduler(t, 2, async (f, scheduler) => {
    const first = deferred(), second = deferred();
    f.fences.push(first, second);
    const buffers = [];
    for (const label of ['A', 'B', 'C']) {
      buffers.push(scheduler.track(tracked()));
      scheduler.encoder();
      if (label !== 'C') await scheduler.submitDuty(label);
    }
    const failure = new Error('A failed');
    let settled = false;
    const flushing = assert.rejects(scheduler.flush('C'), error => error === failure)
      .then(() => { settled = true; });
    first.reject(failure);
    await new Promise(setImmediate);
    const beforeB = { settled, destroyed: buffers.map(buffer => buffer.destroyed) };
    second.resolve();
    await flushing;
    assert.deepEqual(beforeB, { settled: false, destroyed: [1, 0, 1] });
    assert.deepEqual(f.events, [['submit', 1], ['submit', 2]]);
    assert.deepEqual(buffers.map(buffer => buffer.destroyed), [1, 1, 1]);
    scheduler.setSchedule(null);
  });
});

test('flush rejects overlap while a real Pause is holding the pending submission', async t => {
  await withRegisteredScheduler(t, 1, async (f, scheduler, control) => {
    await control.pause();
    const buffer = scheduler.track(tracked());
    scheduler.encoder();
    const submission = scheduler.submitDuty('parked');
    try {
      await assert.rejects(scheduler.flush(), /submission/);
      assert.equal(buffer.destroyed, 0);
      assert.deepEqual(f.events, []);
    } finally {
      await control.resume();
      await submission;
      await scheduler.flush();
    }
    assert.equal(buffer.destroyed, 1);
    assert.deepEqual(f.events, [['submit', 1]]);
    assert.equal(scheduler.inFlight.length, 0);
  });
});

test('flush cannot bypass a submission waiting on the depth-one limit', async t => {
  await withRegisteredScheduler(t, 1, async (f, scheduler) => {
    const first = deferred();
    f.fences.push(first);
    scheduler.encoder();
    await scheduler.submitDuty('A');
    scheduler.encoder();
    const next = scheduler.submitDuty('B');
    try {
      await assert.rejects(scheduler.flush(), /submission/);
      assert.deepEqual(f.events, [['submit', 1]]);
    } finally {
      first.resolve();
      await next;
      await scheduler.flush();
    }
    assert.equal(scheduler.inFlight.length, 0);
    assert.deepEqual(f.events, [['submit', 1], ['submit', 2]]);
  });
});

test('a submission cannot bypass depth one while flush retires the older prefix', async t => {
  await withRegisteredScheduler(t, 1, async (f, scheduler) => {
    const first = deferred(), second = deferred();
    f.fences.push(first, second);
    scheduler.encoder();
    await scheduler.submitDuty('A');
    const flushing = scheduler.flush();
    await new Promise(setImmediate);
    scheduler.encoder();
    const buffer = scheduler.track(tracked());
    const overlap = await scheduler.submitDuty('B').catch(error => error);
    const beforeA = [...f.events];
    first.resolve();
    await flushing;
    const afterA = { inFlight: scheduler.inFlight.length, destroyed: buffer.destroyed };
    second.resolve();
    assert.deepEqual(beforeA, [['submit', 1]]);
    assert.match(overlap?.message, /flush/);
    assert.deepEqual(afterA, { inFlight: 0, destroyed: 0 });
    await scheduler.flush('B');
    assert.deepEqual(f.events, [['submit', 1], ['submit', 2]]);
    assert.equal(buffer.destroyed, 1);
    assert.equal(scheduler.inFlight.length, 0);
  });
});

test('plain forced submission cannot bypass an active flush', async () => {
  const f = fixture();
  const first = deferred();
  f.fences.push(first);
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.encoder();
  const flushing = scheduler.flush();
  scheduler.encoder();
  try {
    await assert.rejects(scheduler.boundary('B', { force: true }), /flush/);
    assert.deepEqual(f.events, [['submit', 1]]);
  } finally {
    first.resolve();
    await flushing;
  }
  await scheduler.flush();
  assert.deepEqual(f.events, [['submit', 1], ['submit', 2]]);
});

for (const cooperative of [false, true]) {
  test(`a missing ${cooperative ? 'cooperative' : 'plain'} submission fence retains buffers for discard`, async () => {
    const f = fixture();
    const scheduler = new KleinDutyScheduler(f.device);
    if (cooperative) scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
    const buffer = scheduler.track(tracked());
    scheduler.encoder();
    f.device.queue.onSubmittedWorkDone = () => { throw new Error('no prefix fence'); };
    await assert.rejects(scheduler.boundary('forward', { force: true }), /no prefix fence/);
    assert.equal(scheduler.stats.submits, 1);
    assert.equal(buffer.destroyed, 0);
    f.device.queue.onSubmittedWorkDone = () => undefined;
    await assert.rejects(scheduler.discard(), /onSubmittedWorkDone.*Promise/);
    assert.equal(buffer.destroyed, 0);
    const cleanup = new Error('discard fence failed');
    f.device.queue.onSubmittedWorkDone = () => Promise.reject(cleanup);
    await assert.rejects(scheduler.discard(), error => error === cleanup);
    assert.equal(buffer.destroyed, 0);
    assert.throws(() => scheduler.setSchedule(null), /discard/);
    const recovery = deferred();
    f.device.queue.onSubmittedWorkDone = () => recovery.promise;
    const discarding = scheduler.discard();
    assert.equal(buffer.destroyed, 0);
    recovery.resolve();
    await discarding;
    assert.equal(buffer.destroyed, 1);
    assert.deepEqual(f.events.filter(([event]) => event === 'submit'), [['submit', 1]]);
  });
}

test('a queue submit throw never fences or retains unsubmitted buffers', async () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
  f.device.queue.submit = () => { throw new Error('submit rejected'); };
  f.device.queue.onSubmittedWorkDone = () => assert.fail('no work was submitted');
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  await assert.rejects(scheduler.submitDuty('forward'), /submit rejected/);
  assert.equal(buffer.destroyed, 1);
  assert.equal(scheduler.stats.submits, 0);
  scheduler.setSchedule(null);
});

test('gate timing excludes encoder finalization and ends at submit return before fence capture', async t => {
  const f = fixture();
  const fence = deferred();
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  f.device.createCommandEncoder = () => ({ finish() { time += 10; return { id: 1 }; } });
  f.device.queue.submit = () => { time += 2; };
  f.device.queue.onSubmittedWorkDone = () => { time += 8; return fence.promise; };
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, control: {
    async runDuty(work) { time += 3; await work(); },
  } });
  scheduler.encoder();
  await scheduler.submitDuty('forward');
  time += 5;
  fence.resolve();
  await scheduler.flush();
  const { submittedAt, gateWaitMs, queueMs } = scheduler.stats.history[0];
  assert.deepEqual({ submittedAt, gateWaitMs, queueMs }, { submittedAt: 15, gateWaitMs: 5, queueMs: 13 });
});

for (const point of ['submission', 'completion']) {
  test(`a ${point} clock error leaves the accepted buffer with its fence`, async t => {
    const f = fixture();
    const fence = deferred();
    f.fences.push(fence);
    let failRead = false;
    const failure = new Error('scheduler clock failed');
    t.mock.method(performance, 'now', () => {
      if (failRead) { failRead = false; throw failure; }
      return 10;
    });
    f.device.queue.submit = () => { failRead = point === 'submission'; };
    const scheduler = new KleinDutyScheduler(f.device);
    scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
    scheduler.encoder();
    const buffer = scheduler.track(tracked());
    const flushing = assert.rejects(scheduler.flush(), error => error === failure);
    await new Promise(setImmediate);
    const beforeCompletion = buffer.destroyed;
    failRead = point === 'completion';
    fence.resolve();
    await flushing;
    assert.equal(beforeCompletion, 0);
    assert.equal(buffer.destroyed, 1);
    assert.equal(scheduler.stats.submits, 1);
    assert.equal(scheduler.adaptiveFlops, null);
  });
}

test('a rejected control gate releases work that was never submitted', async () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, control: {
    async runDuty() { throw new Error('stopped at control gate'); },
  } });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  await assert.rejects(scheduler.flush(), /stopped at control gate/);
  await scheduler.discard();
  assert.equal(f.events.filter(x => x[0] === 'submit').length, 0);
  assert.equal(buffer.destroyed, 1);
});

test('changing schedules cannot detach a still-running duty from its original consumer', async () => {
  const f = fixture();
  const fence = deferred();
  f.fences.push(fence);
  const scheduler = new KleinDutyScheduler(f.device);
  const rows = [];
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, onDuty: row => rows.push(row) });
  scheduler.encoder();
  await scheduler.submitDuty('first-model');
  assert.throws(() => scheduler.setSchedule(null), /flush|in.flight|pending/);
  fence.resolve();
  await scheduler.flush();
  assert.equal(rows.length, 1);
  scheduler.setSchedule(null);
  assert.equal(scheduler.cooperative, false);
});

test('Stop before a boundary submits no model work and discard releases its transients', async () => {
  const f = fixture();
  const controller = new AbortController();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, signal: controller.signal });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  controller.abort('operator Stop');
  await assert.rejects(scheduler.flush(), error => error.name === 'AbortError');
  await scheduler.discard();
  assert.deepEqual(f.events, []);
  assert.equal(buffer.destroyed, 1);
});

test('adaptive FLOP budgets retain the established drop, growth and queue-depth behavior', () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, targetDutyMs: 10,
    dutyFlops: 100, dutyFlopsBounds: [10, 1000], growthLimit: 1.5 });
  assert.equal(scheduler.budget(), 100);
  scheduler.observe(100, 20);
  assert.equal(scheduler.budget(), 50);
  scheduler.observe(100, 5);
  assert.equal(scheduler.budget(), 75);
  scheduler.observe(100, 40, 1);
  assert.equal(scheduler.budget(), 50);
});

test('the configured in-flight depth applies before admitting the next command duty', async () => {
  const f = fixture();
  const first = deferred();
  f.fences.push(first);
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, maxInFlight: 1 });
  scheduler.encoder();
  await scheduler.submitDuty('first');
  scheduler.encoder();
  const next = scheduler.submitDuty('second');
  assert.equal(f.descriptors.length, 1);
  assert.throws(() => scheduler.setSchedule(null), /pending/);
  first.resolve();
  await next;
  await scheduler.flush();
  assert.deepEqual(f.descriptors.map(x => x.phase), ['first', 'second']);
  assert.deepEqual(f.events.filter(x => x[0] === 'submit'), [['submit', 1], ['submit', 2]]);
});

test('a control failure after submission retains buffers until the submitted work settles', async () => {
  const f = fixture();
  const fence = deferred();
  f.fences.push(fence);
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, control: {
    async runDuty(work) { await work(); throw new Error('control completion failed'); },
  } });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  await assert.rejects(scheduler.submitDuty('forward'), /control completion failed/);
  assert.equal(buffer.destroyed, 0);
  fence.resolve();
  await scheduler.discard();
  assert.equal(buffer.destroyed, 1);
  assert.equal(scheduler.stats.submits, 1);
});

test('flush waits for the submitted prefix even if control fails on exit', async () => {
  const f = fixture();
  const fence = deferred();
  f.fences.push(fence);
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, control: {
    async runDuty(work) { await work(); throw new Error('control completion failed'); },
  } });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  let settled = false;
  const flushing = assert.rejects(scheduler.flush(), /control completion failed/).then(() => { settled = true; });
  await new Promise(setImmediate);
  const pending = !settled && !buffer.destroyed;
  fence.resolve();
  await flushing;
  assert.ok(pending);
  assert.equal(buffer.destroyed, 1);
  assert.equal(scheduler.stats.submits, 1);
});

test('flush reports a queue failure once and releases submitted transients', async () => {
  const f = fixture();
  const fence = deferred();
  f.fences.push(fence);
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
  const buffer = scheduler.track(tracked());
  scheduler.encoder();
  await scheduler.submitDuty('forward');
  fence.reject(new Error('device lost'));
  await assert.rejects(scheduler.flush(), /device lost/);
  assert.equal(buffer.destroyed, 1);
  await scheduler.discard();
  assert.equal(scheduler.cooperative, false);
});

for (const fault of ['throw', 'missing Promise', 'rejection']) {
  test(`the first generation after a rejected prefix and discard failure succeeds: ${fault}`, async () => {
    const f = fixture();
    const scheduler = new KleinDutyScheduler(f.device);
    const execution = new Error('execution'), cleanup = new Error('discard'), host = new Error('host');
    let calls = 0;
    f.device.queue.onSubmittedWorkDone = () => {
      calls++;
      if (calls === 1) return Promise.reject(execution);
      if (calls === 2) {
        if (fault === 'throw') throw cleanup;
        if (fault === 'missing Promise') return undefined;
        return Promise.reject(cleanup);
      }
      if (calls === 3 && fault === 'rejection') return Promise.reject(host);
      return Promise.resolve();
    };
    scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
    scheduler.encoder();
    const first = scheduler.track(tracked());
    await assert.rejects(scheduler.flush('first'), error => error === execution);
    await assert.rejects(scheduler.discard(), fault === 'missing Promise'
      ? /onSubmittedWorkDone.*Promise/ : error => error === cleanup);
    if (fault === 'rejection') {
      await assert.rejects(f.device.queue.onSubmittedWorkDone(), error => error === host);
    }
    await f.device.queue.onSubmittedWorkDone();
    // Retry the pending discard before installing the next generation's schedule.
    await scheduler.discard();
    scheduler.setSchedule({ runtime: f.runtime, invocation: { invocationId: 'next' } });
    scheduler.encoder();
    const next = scheduler.track(tracked());
    await scheduler.flush('next');
    assert.equal(calls, fault === 'rejection' ? 6 : 5);
    assert.deepEqual(f.events.filter(([name]) => name === 'submit'), [['submit', 1], ['submit', 2]]);
    assert.deepEqual([first.destroyed, next.destroyed], [1, 1]);
  });
}

test('discard reports unobserved prefix and cleanup failures once each in submission order', async () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, maxInFlight: 2 });
  const prefix = new Error('prefix'), cleanup = new Error('cleanup');
  const failures = [prefix, prefix, cleanup];
  f.device.queue.onSubmittedWorkDone = () => failures.length ? Promise.reject(failures.shift()) : Promise.resolve();
  for (const label of ['A', 'B']) {
    scheduler.encoder();
    await scheduler.submitDuty(label);
  }
  await assert.rejects(scheduler.discard(), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.cause, prefix);
    assert.equal(error.errors.length, 2);
    assert.equal(error.errors[0], prefix);
    assert.equal(error.errors[1], cleanup);
    return true;
  });
  await scheduler.discard();
});

test('a failure reported at backpressure is not replayed by discard', async () => {
  const f = fixture();
  const scheduler = new KleinDutyScheduler(f.device);
  scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation, maxInFlight: 1 });
  const first = deferred();
  f.fences.push(first);
  scheduler.encoder();
  await scheduler.submitDuty('A');
  const failure = new Error('prefix failed');
  first.reject(failure);
  scheduler.encoder();
  await assert.rejects(scheduler.submitDuty('B'), error => error === failure);
  await scheduler.discard();
  assert.equal(scheduler.stats.submits, 1);
});

test('the Kit entrypoints and both existing model names expose the shared implementation', async () => {
  const { WebGpuCommandDutyScheduler } = await import('../webgpu-inference-kit/src/core.js');
  const publicKit = await import('../webgpu-inference-kit/src/index.js');
  assert.equal(publicKit.WebGpuCommandDutyScheduler, WebGpuCommandDutyScheduler);
  // These modules use WebGPU usage constants at import time. No GPU is requested.
  globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, STORAGE: 128 };
  const { UniMateDutyScheduler } = await import('../models/unimate/unimate-cooperative.js');
  for (const [Scheduler, model] of [[KleinDutyScheduler, 'flux2-klein'], [UniMateDutyScheduler, 'unimate']]) {
    const f = fixture();
    const scheduler = new Scheduler(f.device);
    assert.ok(scheduler instanceof WebGpuCommandDutyScheduler);
    scheduler.setSchedule({ runtime: f.runtime, invocation: f.invocation });
    scheduler.encoder();
    await scheduler.flush('forward');
    assert.equal(f.descriptors[0].metadata.model, model);
  }
});
