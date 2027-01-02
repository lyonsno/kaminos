import assert from 'node:assert/strict';
import test from 'node:test';
import { createAppGpuHost } from '../../src/app-gpu-host.mjs';
import { createWebGpuForegroundService, createWebGpuInferenceSession } from '../../webgpu-inference-kit/src/core.js';

// The upload failed, but a covering fence succeeded. A later unregister fault
// must leave only unfinished cleanup for the next attempt on this same host.
async function checkUploadAdmission(t, dev, create, checkReleased, suffix) {
  const routeId = 'upload-reuse', target = `${routeId}:${suffix}`;
  const session = await createWebGpuInferenceSession({ device: dev, sessionId: routeId, adapterName: 'fixture' });
  const foreground = createWebGpuForegroundService({ device: dev, routeId: 'host' });
  t.after(async () => { await foreground.dispose(); session.close(); });
  let blocked = true, drains = 0, faults = 0;
  const host = { routeId, foreground, session: { ...session,
    async registerRoute(options) {
      const route = await session.registerRoute(options);
      if (route.routeId !== target) return route;
      return { ...route, async drain() { const result = await route.drain(); drains++; return result; } };
    },
    unregisterRoute(id) {
      if (blocked && id === target) { faults++; throw Error('upload unregister failed'); }
      return session.unregisterRoute(id);
    },
  } };
  const app = await create({ ...host, load: false });
  let fences = 0;
  dev.queue.onSubmittedWorkDone = async () => { if (++fences === 1) throw Error('upload failed'); };
  await assert.rejects(app.load());
  assert.ok(faults, `expected a failed unregister of ${target}`);
  assert.equal(drains, 1, 'the initial upload drain must have completed');
  assert.ok(session.snapshot().routes.some(route => route.routeId === target));
  blocked = false;
  await app.destroy();
  checkReleased(dev, true, target);
  assert.deepEqual(session.snapshot().routes.map(route => route.routeId), [], 'retry left upload routes registered');
  const drainsAfterRetry = drains;
  const next = await create({ ...host, load: true });
  assert.equal(next.snapshot().loaded, true);
  assert.ok(session.snapshot().routes.some(route => route.routeId === `${routeId}:weights`));
  await next.destroy();
  checkReleased(dev, true, target);
  assert.equal(drainsAfterRetry, 1, 'retry repeated a completed upload drain');
  assert.deepEqual(session.snapshot().routes, []);
  assert.equal(session.snapshot().status, 'active');
  assert.equal(foreground.snapshot().disposed, false);
  assert.equal(dev.destroyed, 0);
}

// A borrowed device must keep the upload alive until a real covering fence settles.
export async function checkUploadRetirement(device, create, checkReleased, suffix = 'weights') {
  await test(`retire a failed :${suffix} upload admission once and reuse the borrowed session`,
    t => checkUploadAdmission(t, device(), create, checkReleased, suffix));
  await test('the host cannot return an unsettled upload as an idle model', async () => {
    const dev = device();
    const host = createAppGpuHost({ sharedGpu: {device:dev},
      kit: {createWebGpuInferenceSession,createWebGpuForegroundService},
      host: {setForegroundServiceActive(){},runForegroundFrame:work=>work()},
      frameOwner:()=>({setForegroundOpportunityRequester(){}}) });
    const app = await create({session:await host.session(),foreground:host,routeId:'partial',load:false});
    dev.queue.onSubmittedWorkDone = async () => { throw Error('upload unconfirmed'); };
    await assert.rejects(app.load(), {gpuRouteHeld:true});
    assert.equal(app.snapshot().loaded,false);
    assert.equal(host.unsettledRuns().length,1);
    assert.equal(host.foreground.snapshot().activeRun,null);
    assert.equal((await host.requester({requestId:'draw',run(){}}).completion).status,'completed');
    await assert.rejects(host.retire(),{gpuRouteHeld:true});
    await assert.rejects(app.destroy(),{gpuRouteHeld:true});
    checkReleased(dev,false,'partial');
    dev.queue.onSubmittedWorkDone=async()=>{};
    await app.destroy();
    checkReleased(dev,true,'partial');
    assert.deepEqual(host.unsettledRuns(),[]);
    await host.retire();
  });
  for (const mode of ['missing', 'malformed', 'throw', 'reject', 'destroy-during-cleanup']) {
    const dev = device();
    let n = 0, retirement;
    const lazy = mode === 'destroy-during-cleanup';
    const app = lazy ? await create({ device: dev, load: false }) : null;
    dev.queue.onSubmittedWorkDone = () => {
      if (++n === 1) return Promise.reject(Error('upload failed'));
      if (n !== 2 || mode === 'missing') return undefined;
      if (mode === 'throw') throw Error('cleanup failed');
      if (mode === 'malformed') return { then: 1 };
      if (!lazy) return Promise.reject(Error('cleanup failed'));
      retirement = assert.rejects(app.destroy(), { gpuRouteHeld: true });
      return Promise.resolve();
    };
    let retry;
    if (lazy) {
      await assert.rejects(app.load());
      assert.ok(retirement);
      await retirement;
      retry = app.destroy;
    } else {
      const error = await create({ device: dev, load: true }).catch(e => e);
      assert.equal(error.gpuRouteHeld, true, mode);
      retry = error.retryCleanup;
    }
    checkReleased(dev, false, mode);
    dev.queue.onSubmittedWorkDone = async () => {};
    await retry();
    checkReleased(dev, true, mode);
    assert.equal(dev.destroyed, 0);
  }
}
