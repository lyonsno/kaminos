import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuApplicationRunner, createWebGpuForegroundService, createWebGpuInferenceSession } from '../src/core.js';

async function fixture(t, options = {}) {
  const calls = [];
  let blocked = false;
  const queue = { submit() { calls.push('submit'); }, async onSubmittedWorkDone() {
    calls.push('fence');
    if (blocked) throw new Error('original queue unavailable');
  } };
  const device = { queue, features: new Set(), limits: {}, lost: new Promise(() => {}) };
  const session = await createWebGpuInferenceSession({ sessionId: 'owner', device, adapterName: 'fixture' });
  const host = { ...session };
  const foreground = createWebGpuForegroundService({ routeId: 'renderer', device });
  t.after(async () => { if (!foreground.snapshot().activeRun) { await foreground.dispose(); session.close(); } });
  const runner = createWebGpuApplicationRunner({
    session: host, device, foreground, routeId: 'model', runtimeLabel: 'fixture', phase: 'executing', label: 'fixture',
    assertOpen() {}, getError() {}, onFatal() {}, prepare: async () => {},
    execute() { queue.submit([]); return 'result'; }, ...options,
  });
  return { runner, host, foreground, calls, block(value) { blocked = value; } };
}

test('a completion hook cannot replace the submitting queue receipt', async t => {
  const h = await fixture(t, { settle: async () => {} });
  h.block(true);
  await assert.rejects(h.runner.run(), { gpuRouteHeld: true });
  assert.ok(h.foreground.snapshot().activeRun);
  h.block(false);
  await h.runner.retire();
  assert.equal(h.foreground.snapshot().activeRun, null);
});

test('retirement uses the original queue even if the host wrapper has moved on', async t => {
  const h = await fixture(t);
  h.block(true);
  await assert.rejects(h.runner.run(), { gpuRouteHeld: true });
  let alien = 0, released = 0;
  h.host.queue = { async onSubmittedWorkDone() { alien++; } };
  h.host.device = { queue: h.host.queue };
  const release = () => { released++; };
  await assert.rejects(h.runner.retire(null, release), { gpuRouteHeld: true });
  assert.equal(alien, 0);
  assert.equal(released, 0);
  h.block(false);
  await h.runner.retire(null, release);
  assert.equal(released, 1);
  assert.deepEqual(h.host.snapshot().routes, []);
});

test('the runner itself seals admission after a failed cleanup', async t => {
  const { runner } = await fixture(t);
  let busy = true;
  const release = async () => { if (busy) throw Error('busy'); };
  await assert.rejects(runner.retire(null, release), /busy/);
  await assert.rejects(async () => runner.run(), /retir/);
  busy = false;
  await runner.retire(null, release);
});

test('retirement seals new work and retries only unfinished steps on the first cleanup plan', async t => {
  const { runner, calls } = await fixture(t);
  let failing = true;
  const plan = [
    async () => { calls.push('model'); },
    () => { calls.push('detach'); if (failing) throw Error('route still busy'); },
    () => { calls.push('done'); return 42; },
  ];
  const first = runner.retire(null, plan);
  assert.equal(runner.retire(null, plan), first);
  await assert.rejects(first, /route still busy/);
  await assert.rejects(async () => runner.run(), /retir/);
  failing = false;
  assert.equal(await runner.retire(null, assert.fail), 42);
  assert.equal(await runner.retire(), 42);
  assert.deepEqual(calls, ['fence', 'model', 'detach', 'detach', 'done']);
});

test('the owner rejects another model device before any work', async t => {
  await assert.rejects(fixture(t, { device: { queue: { submit() {} } } }), /device and queue/);
});
