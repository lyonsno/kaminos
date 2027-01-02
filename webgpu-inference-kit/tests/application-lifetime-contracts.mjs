import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebGpuAllocationScope, createWebGpuBufferGroup, createWebGpuApplicationRunner, createWebGpuForegroundService, createWebGpuInferenceSession } from '../src/core.js';

test('a fence settles only groups still owned and last allocated before its prefix', async () => {
  const events = [];
  const device = {
    queue: {
      writeBuffer(buffer) { events.push('write ' + buffer.label); },
      async onSubmittedWorkDone() { events.push('fence'); },
    },
    createBuffer({ label }) { return { label, destroy() { events.push('destroy ' + label); } }; },
  };
  const scope = createWebGpuAllocationScope(device);
  const group = () => createWebGpuBufferGroup(device, scope);
  const upload = (buffers, label) => device.queue.writeBuffer(buffers.createBuffer({ label, size: 4 }), 0, new Uint8Array(4));
  const growing = group(), resident = group();
  upload(group(), 'early');
  upload(growing, 'first');
  upload(resident, 'resident');
  const settlement = scope.settle();
  resident.publish();
  upload(group(), 'late');
  upload(growing, 'second');
  await settlement;
  assert.deepEqual(events, ['write early', 'write first', 'write resident', 'fence', 'write late', 'write second', 'destroy early']);
  assert.equal(scope.pending, true);
  events.length = 0;
  await scope.settle();
  assert.equal(events.shift(), 'fence');
  assert.deepEqual(events.sort(), ['destroy first', 'destroy late', 'destroy second']);
  assert.equal(scope.pending, false);
  resident.destroy();
});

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

test('a renderer can activate the public service before each run, including a refused activation', async t => {
  const h = await fixture(t);
  const events = [];
  const foreground = createWebGpuForegroundService({ device: h.host.device, routeId: 'page',
    async beforeRun({ routeId, runId }) {
      events.push([routeId, runId]);
      if (runId === 'early') throw Error('no renderer');
    } });
  await assert.rejects(foreground.beginRun('early', { routeId: 'photo' }), /no renderer/);
  assert.equal(foreground.snapshot().activeRun, null);
  const next = await foreground.beginRun('next', { routeId: 'image' });
  await next.finish();
  assert.deepEqual(events, [['photo', 'early'], ['image', 'next']]);
  await foreground.dispose();
  await h.runner.retire();
});

test('preparation claims the session in the calling turn and only the model stays after loading', async t => {
  const { runner, host } = await fixture(t);
  const loading = runner.prepareWeights(async () => {});
  try {
    assert.equal(host.unsettledApplicationWork().length, 1);
    assert.throws(() => host.close(), { gpuRouteHeld: true });
    await loading;
    assert.deepEqual(host.unsettledApplicationWork(), []);
    assert.equal(host.snapshot().applicationCount, 1);
  } finally {
    await loading;
    await runner.retire();
  }
});

test('a refused admission still owns a failed detach until the runner retries', async t => {
  const stop = new AbortController();
  const { runner, host, calls } = await fixture(t);
  const { registerRoute, unregisterRoute } = host;
  host.registerRoute = async options => {
    const route = await registerRoute(options);
    stop.abort();
    return route;
  };
  host.unregisterRoute = () => { throw Error('cannot detach'); };
  try {
    await assert.rejects(runner.run({ signal: stop.signal }), { gpuRouteHeld: true });
    assert.deepEqual(calls, []);
    assert.throws(() => host.close(), { gpuRouteHeld: true });
  } finally {
    host.unregisterRoute = unregisterRoute;
    await runner.retire();
  }
  assert.deepEqual(host.unsettledApplicationWork(), []);
});

test('failed weight release receipts keep the callback and session alive', async t => {
  let attempts = 0, lease;
  const h = await fixture(t, { weights: {
    signal: new AbortController().signal, routeId: 'model:weights', jobPrefix: 'load', resident: true,
    upload(route) { lease = route.acquireResource({ resourceId: 'weights', resource: {}, declaredBytes: 4 }); },
    release() { return ++attempts === 1 ? {status:'release-failed',message:'weight held'} : lease.release(); },
  } });
  await h.runner.load();
  await assert.rejects(h.runner.retire(), /weight held/);
  assert.equal(h.host.snapshot().residency.activeLeaseCount, 1);
  await h.runner.retire();
  assert.equal(attempts, 2);
  assert.equal(h.host.snapshot().residency.activeLeaseCount, 0);
});

test('one resident runner takes the host request identity through admission and invocation', async t => {
  const h = await fixture(t, {
    identify: ({ request }) => request,
    execute(_, { invocation }) {
      const { routeId, runId } = h.foreground.snapshot().activeRun;
      return { routeId, runId, invocationId: invocation.invocationId };
    },
  });
  for (const request of [{ routeId: 'text', runId: 'one' }, { routeId: 'reference', runId: 'two' }]) {
    assert.deepEqual(await h.runner.run({ request }), { ...request, invocationId: request.runId });
  }
  await h.runner.retire();
});

for (const keepCompletedOnStop of [false, true]) test('Stop during delivery: keep completed output ' + keepCompletedOnStop, async t => {
  const stop = new DOMException('requested', 'AbortError');
  const h = await fixture(t, { keepCompletedOnStop, execute() {
    h.runner.stop(stop);
    return 'complete';
  } });
  if (keepCompletedOnStop) assert.equal(await h.runner.run(), 'complete');
  else await assert.rejects(h.runner.run(), e => e === stop);
  await h.runner.retire();
});

test('a host can cancel a warmup without starting its model work', async t => {
  const h = await fixture(t);
  let ran = false;
  const signal = AbortSignal.abort();
  await assert.rejects(h.runner.warmup(() => { ran = true; }, { signal }), e => e === signal.reason);
  assert.equal(ran, false);
  await h.runner.retire();
});

test('a transformer replacement cannot overlap inference, and only unfinished uploads are returned', async t => {
  const h = await fixture(t);
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  let released = 0;
  const replacement = { routeId: 'transformer', jobPrefix: 'swap', signal: new AbortController().signal,
    upload() { started.resolve(); return gate.promise; }, release() { released++; } };
  const pending = h.runner.transferWeights(replacement);
  await started.promise;
  await assert.rejects(async () => h.runner.run(), /weight/);
  gate.resolve();await pending;
  assert.deepEqual(h.host.snapshot().routes, []);
  assert.equal(await h.runner.run(), 'result');
  await assert.rejects(h.runner.transferWeights({ ...replacement, upload() { throw Error('partial'); } }), /partial/);
  assert.equal(released, 1);
  await h.runner.retire();
  assert.equal(released, 1);
});

test('a synchronous port cleanup hook still gets a real queue fence', async t => {
  const h = await fixture(t, { settle() { h.calls.push('port'); } });
  assert.equal(await h.runner.run(), 'result');
  assert.deepEqual(h.calls, ['submit', 'port', 'fence']);
  await h.runner.retire();
});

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

test('the owner waits for initial preparation even without an external pending promise', async t => {
  const { runner, calls } = await fixture(t);
  const gate = Promise.withResolvers();
  const loading = runner.prepareWeights(async () => {
    await gate.promise;
    calls.push('uploaded');
  });
  await Promise.resolve(); // The upload has started, not just been requested.
  const retirement = runner.retire(null, () => calls.push('released'));
  await new Promise(resolve => setImmediate(resolve));
  const prior = calls.slice();
  gate.resolve();
  await Promise.all([loading, retirement]);
  assert.deepEqual(prior, []);
  // Preparation fences its own writes; retirement checks the final prefix.
  assert.deepEqual(calls, ['uploaded', 'fence', 'fence', 'released']);
});

test('device-only session facades use the actual runtime queue; conflicting queues fail', async t => {
  const h = await fixture(t);
  delete h.host.queue;
  assert.equal(await h.runner.run(), 'result');
  h.host.queue = {};
  assert.throws(() => h.runner.run(), /device and queue/);
  await h.runner.retire();
});

test('the owner rejects another model device before any work', async t => {
  await assert.rejects(fixture(t, { device: { queue: { submit() {} } } }), /device and queue/);
});

for (const step of ['weights','invocation']) test('an inconsistent registration cannot submit during '+step, async t => {
  const alien=await fixture(t);
  let uploads=0;
  const h=await fixture(t, step==='weights' ? { weights: {
    signal:new AbortController().signal,routeId:'weights',jobPrefix:'load',resident:true,
    upload(){uploads++;},release:assert.fail,
  }} : {});
  const local=h.host.registerRoute;
  h.host.registerRoute=opts=>opts.routeId.endsWith(':admission')?local(opts):alien.host.registerRoute(opts);
  const detach=h.host.unregisterRoute;
  h.host.unregisterRoute=id=>id.endsWith(':admission')?detach(id):alien.host.unregisterRoute(id);
  await assert.rejects(h.runner.run(), /device and queue/);
  assert.equal(uploads,0);
  assert.ok(!h.calls.includes('submit'));
  assert.deepEqual(alien.host.snapshot().routes, []);
  await h.runner.retire();
});

test('an empty foreground handle cannot skip settlement or strand the acquired run', async t => {
  const h=await fixture(t);
  const runner=createWebGpuApplicationRunner({
    session:h.host,foreground:{async beginRun(...args){await h.foreground.beginRun(...args);}},
    assertOpen(){},getError(){},onFatal(){},prepare:async()=>{},routeId:'empty',label:'test',runtimeLabel:'empty',
    execute(){h.calls.push('submit');},
  });
  await assert.rejects(runner.run({cooperative:false}),/foreground run/);
  assert.ok(!h.calls.includes('submit'));
  assert.equal(h.foreground.snapshot().activeRun,null);
  await runner.retire();
});

test('queued cancellation and failed unregister both survive retirement',async t=>{
  const h=await fixture(t);
  const admitted=Promise.withResolvers(),gate=Promise.withResolvers();
  const other=await h.host.registerRoute({routeId:'other'});
  const occupied=other.enqueue({jobId:'other-job',execute:async()=>{admitted.resolve();await gate.promise;}});
  await admitted.promise;
  const detach=h.host.unregisterRoute;
  const failure=Error('failed admission cleanup');
  h.host.unregisterRoute=()=>{throw failure;};
  const pending=h.runner.run();
  await new Promise(setImmediate);
  h.runner.stop('stopped in queue');
  const error=await pending.catch(e=>e);
  gate.resolve();await occupied.completion;
  h.host.unregisterRoute=detach;
  await h.runner.retire();
  await other.drain();detach('other');
  assert.ok(error.gpuRouteHeld);
  assert.deepEqual(error.errors.map(x=>x.message),['stopped in queue',failure.message]);
});

test('a model failure is not erased by a simultaneous stop',async t=>{
  const failure=Error('model failed after stop');
  const h=await fixture(t,{execute(){h.runner.stop('stopped in model');throw failure;}});
  const error=await h.runner.run().catch(e=>e);
  await h.runner.retire();
  assert.ok(error.errors?.includes(failure));
  assert.equal(error.errors.filter(x=>x.name==='AbortError').length,1);
});

test('a resource allocated before the model exists stays owned until a valid fence', async t => {
  const created = Error('failed after first upload');
  let partial = 0, released = 0;
  const h = await fixture(t, { weights: {
    routeId:'weights', jobPrefix:'load', signal:new AbortController().signal, resident:true,
    async upload(route, progress, {retain}) {
      retain(async () => { partial++; });
      h.block(true);
      throw created;
    },
    release() { released++; },
  }});
  await assert.rejects(h.runner.load(), error => error.gpuRouteHeld && error.errors.includes(created));
  assert.equal(partial, 0);
  await assert.rejects(h.runner.retire(), {gpuRouteHeld:true});
  assert.equal(partial, 0);
  h.block(false);
  await h.runner.retire();
  assert.equal(partial, 1);
  assert.equal(released, 0);
  assert.deepEqual(h.host.snapshot().routes, []);
});

for (const throwModel of [false,true]) test('stop survives failed settlement, model failure '+throwModel, async t => {
  const stop=new DOMException('cancel','AbortError'), error=Error('model');
  const h=await fixture(t,{execute(){
    h.runner.stop(stop);
    h.block(true);
    if(throwModel) throw error;
  }});
  const held=await h.runner.run().catch(e=>e);
  assert.equal(held.gpuRouteHeld,true);
  assert.ok(held.errors.includes(stop));
  assert.equal(held.errors.includes(error),throwModel);
  assert.equal(held.errors.filter(e=>e.message==='original queue unavailable').length,1);
  h.block(false);
  await h.runner.retire();
});

test('one failed pause observed by execute and close is one cause, apart from the final fence',async t=>{
  const h=await fixture(t,{execute(_,schedule){ h.block(true);return schedule.control.pause(); }});
  const held=await h.runner.run().catch(e=>e);
  assert.equal(held.gpuRouteHeld,true);
  assert.equal(held.errors.length,2);
  assert.notEqual(held.errors[0],held.errors[1]);
  h.block(false);
  await h.runner.retire();
});

test('a failed unregister after Stop and model failure retains each cause once',async t=>{
  const model=Error('model'),detach=Error('detach');
  const h=await fixture(t,{execute(){h.runner.stop('stopped');throw model;}});
  const unregister=h.host.unregisterRoute;
  h.host.unregisterRoute=id=>{
    if(id.endsWith(':admission'))throw detach;
    return unregister(id);
  };
  const error=await h.runner.run().catch(e=>e);
  h.host.unregisterRoute=unregister;
  await h.runner.retire();
  const errors=error.errors.flatMap(e=>e.errors??e);
  assert.equal(errors[0].name,'AbortError');
  assert.deepEqual(errors.slice(1),[model,detach]);
});
