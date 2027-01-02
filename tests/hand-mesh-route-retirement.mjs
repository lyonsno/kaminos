// kaminos-test: node
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createWebGpuForegroundService, createWebGpuInferenceSession } from '../webgpu-inference-kit/src/core.js';

// Keep the public app, composite route and Kit registration real. Substitute
// only the two numerical loaders and crop construction.
const sources = new Map([
  ['mobrecon-route.js', 'export const MOBRECON_ROUTE_ID="mesh", loadMobRecon=({route})=>route.runtime.device.mesh;'],
  ['detector-route.js', 'export const HAND_DETECTOR_ROUTE_ID="detector", loadHandDetector=({route})=>route.runtime.device.detector;'],
  ['mobrecon-crop.js', 'export const createMobReconCrop=({device})=>device.crop();'],
]);
const hooks = registerHooks({ load(url, context, next) {
  const source = sources.get(url.split('/').at(-1));
  return source ? { format: 'module', shortCircuit: true, source } : next(url, context);
} });
const { createHandMeshApp } = await import('../models/mobrecon/hand-mesh-app.js').finally(() => hooks.deregister());
globalThis.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2, RENDER_ATTACHMENT: 16 };
const input = { source: {}, width: 8, height: 8 };
const order = ['frame', 'crop', 'detector', 'mesh', 'hand:detector', 'hand:mobrecon'];

async function fixture(t, fault) {
  const calls = [];
  function step(name) {
    calls.push(name);
    return fault(name);
  }
  const device = {
    lost: new Promise(() => {}), destroy() { assert.fail('destroyed borrowed device'); },
    queue: { submit() {}, copyExternalImageToTexture() {}, async onSubmittedWorkDone() {} },
    createTexture: () => ({ destroy: () => step('frame') }),
    crop: () => ({ dispose: () => step('crop') }),
    mesh: { network: { input: {} }, release: () => step('mesh') },
    detector: { detect: async () => [], release: () => step('detector') },
  };
  const session = await createWebGpuInferenceSession({ device, sessionId: 'hand-host', adapterName: 'fixture' });
  const foreground = createWebGpuForegroundService({ device, routeId: 'host' });
  t.after(async () => { await foreground.dispose(); session.close(); });
  const host = { ...session, unregisterRoute(id) {
    if (id === 'hand:detector' || id === 'hand:mobrecon') {
      const pending = step(id);
      if (pending) return pending.then(() => session.unregisterRoute(id));
    }
    return session.unregisterRoute(id);
  } };
  const open = (load = true) => createHandMeshApp({ session: host, foreground, routeId: 'hand', load });
  const routes = () => session.snapshot().routes.map(route => route.routeId).sort();
  return { calls, device, open, routes, host };
}

for (const [name, sync] of [['hand:mobrecon', true], ['detector', false], ['hand:mobrecon', false]]) {
  test(`hand teardown resumes at failed ${sync ? 'sync' : 'async'} ${name} and permits first reuse`, async t => {
    const failure = Error(`${name} failed`), gate = Promise.withResolvers();
    let blocked = true;
    const { calls, open, routes } = await fixture(t, action => {
      if (action !== name) return;
      if (!blocked) return sync ? undefined : tick();
      if (sync) throw failure;
      return gate.promise;
    });
    const app = await open();
    const route = app.route;
    assert.equal((await app.infer(input)).hasHand, false);
    const closing = app.destroy();
    assert.equal(app.destroy(), closing);
    let settled = false;
    const result = closing.catch(error => error).finally(() => { settled = true; });
    const index = order.indexOf(name);
    if (!sync) {
      await tick();
      assert.equal(settled, false, 'destruction settled before the pending step');
      assert.deepEqual(calls, order.slice(0, index + 1));
      const joined = assert.rejects(route.release(), error => error === failure);
      gate.reject(failure);
      await joined;
    }
    assert.equal(await result, failure);
    assert.deepEqual(routes(), name === 'detector' ? ['hand:detector', 'hand:mobrecon'] : ['hand:mobrecon']);
    blocked = false;
    await app.destroy();
    await app.destroy();
    assert.deepEqual(routes(), [], 'retry left a child registered');
    assert.deepEqual(calls, [...order.slice(0, index + 1), ...order.slice(index)]);
    const replacement = await open();
    assert.deepEqual(routes(), ['hand:detector', 'hand:mobrecon']);
    assert.equal((await replacement.infer(input)).hasHand, false);
    await replacement.destroy();
    assert.deepEqual(routes(), []);
  });
}

test('failed hand construction keeps the remaining teardown reachable', async t => {
  const primary = Error('crop failed'), cleanup = Error('unregister failed');
  let blocked = true;
  const { calls, device, open, routes } = await fixture(t, name => {
    if (blocked && name === 'hand:mobrecon') throw cleanup;
  });
  const crop = device.crop;
  device.crop = () => { throw primary; };
  const failure = await open().catch(error => error);
  assert.deepEqual(failure.errors[0].errors, [primary, cleanup]);
  assert.equal(failure.errors[1], cleanup);
  assert.equal(failure.gpuRouteHeld, true);
  assert.deepEqual(routes(), ['hand:load', 'hand:mobrecon']);
  blocked = false;
  await failure.retryCleanup();
  assert.deepEqual(calls, ['detector', 'mesh', 'hand:detector', 'hand:mobrecon', 'hand:mobrecon', 'hand:mobrecon']);
  assert.deepEqual(routes(), []);
  device.crop = crop;
  const replacement = await open();
  await replacement.destroy();
});

for (const suffix of ['detector', 'mobrecon']) test('hand rejects foreign queue on '+suffix+' before upload',async t=>{
  const { host, open, calls, routes } = await fixture(t, () => {});
  const register = host.registerRoute;
  host.registerRoute = async options => {
    const route = await register(options);
    if (options.routeId !== 'hand:'+suffix) return route;
    return { ...route, runtime: { ...route.runtime, queue: {} } };
  };
  await assert.rejects(open(), /application device and queue/);
  assert.deepEqual(routes(), []);
  assert.ok(calls.every(name => name.startsWith('hand:')), 'weights must not be acquired');
});

test('failed hand setup retains its partial resources behind the Kit fence', async t => {
  const { device, open, calls, routes } = await fixture(t, () => {});
  const app = await open(false);
  const failure = Error('crop setup failed');
  const original = device.queue.onSubmittedWorkDone;
  device.crop = () => {
    device.queue.onSubmittedWorkDone = async () => { throw Error('fence failed'); };
    throw failure;
  };
  await assert.rejects(app.load(), error => error.gpuRouteHeld && error.errors.includes(failure));
  assert.deepEqual(calls, []);
  await assert.rejects(app.destroy(), { gpuRouteHeld: true });
  assert.deepEqual(calls, []);
  device.queue.onSubmittedWorkDone = original;
  await app.destroy();
  assert.deepEqual(calls, ['detector', 'mesh', 'hand:detector', 'hand:mobrecon']);
  assert.deepEqual(routes(), []);
});
