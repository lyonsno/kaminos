// kaminos-test: node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createAppGpuHost } from '../src/app-gpu-host.mjs';
import { checkUploadRetirement } from './helpers/upload-retirement.mjs';
import * as api from '../models/u2net/u2net-webgpu.js';
import {createWebGpuInferenceSession, createWebGpuForegroundService} from '../webgpu-inference-kit/src/core.js';
import {removeForegroundU2Net} from '../models/u2net/rembg-u2net.js';
const tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const graph={schema:'kaminos.u2net-package.v0',input:{name:'input',shape:[1,3,320,320]},output:'out',ops:[
  {op:'sigmoid',inputs:['input'],output:'out',outShape:[1,1,320,320]}]};
function device({failPipeline=false,failMap=false}={}) {
  const buffers=[],log=[];
  return {buffers,log,features:new Set(),limits:{},lost:new Promise(()=>{}),destroyed:0,
    destroy(){this.destroyed++;},addEventListener(){},removeEventListener(){},
    createBuffer({size,usage}) { const b={size,usage,destroyed:0,destroy(){this.destroyed++;},
      async mapAsync(){if(failMap)throw Error('map failed');},unmap(){},getMappedRange(){return new ArrayBuffer(size);}};buffers.push(b);return b; },
    createShaderModule:()=>({}),createComputePipeline:()=>{if(failPipeline)throw Error('pipeline failed');return {getBindGroupLayout:()=>({})};},
    createBindGroup:()=>({}),createCommandEncoder:()=>({beginComputePass:()=>({setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}}),copyBufferToBuffer(){},finish:()=>('model')}),
    queue:{writeBuffer(){},submit(items){log.push(...items);},onSubmittedWorkDone:tick}
  };
}
// Failed construction must not strand buffers the application cannot reach.
{
  const dev=device({failPipeline:true});
  assert.throws(()=>api.createU2NetRunner({device:dev,graph,weights:new Float32Array()}),/pipeline failed/);
  assert.ok(dev.buffers.length>0);
  assert.ok(dev.buffers.every(b=>b.destroyed===1),'failed U2Net construction must release all model allocations');
}
// A rejected readback retires every temporary buffer and leaves resident state disposable.
{
  const dev=device({failMap:true}),r=api.createU2NetRunner({device:dev,graph,weights:new Float32Array()});
  await assert.rejects(r.run(new Float32Array(3*320*320),{capture:['input']}),/map failed/);
  assert.ok(dev.buffers.filter(b=>b.usage&1).every(b=>b.destroyed===1),'all staging buffers retire on readback failure');
  r.dispose();assert.ok(dev.buffers.every(b=>b.destroyed===1));
}
const {createU2NetApp}=await import('../models/u2net/u2net-app.js');
{
 const dev=device(),adapter={features:dev.features,limits:dev.limits,info:{vendor:'fixture'},requestDevice:async()=>dev};
 const app=await createU2NetApp({gpu:{requestAdapter:async()=>adapter},load:false});
 assert.equal(app.device,dev);await app.destroy();assert.equal(dev.destroyed,1,'owned device retires');
}
const pkg={graph,weights:new Float32Array()};
await test('U2Net registers partial cleanup once before allocation, or unwinds immediately when standalone', () => {
  const dev=device(), failure=Error('bind failed'), registrations=[];
  dev.createBindGroup=()=>{throw failure;};
  const retain=release=>registrations.push({allocated:dev.buffers.length,release});
  assert.throws(()=>api.createU2NetRunner({device:dev,...pkg,retain}),error=>error===failure);
  assert.deepEqual(registrations.map(r=>r.allocated),[0]);
  assert.deepEqual(dev.buffers.map(b=>b.destroyed),[0,0,0]);
  registrations[0].release();
  assert.throws(()=>api.createU2NetRunner({device:dev,...pkg}),error=>error===failure);
  assert.deepEqual(dev.buffers.map(b=>b.destroyed),[1,1,1,1,1,1]);
});
await checkUploadRetirement(device, options => createU2NetApp({ ...options, loadPackage: async () => pkg }),
  (dev, done, mode) => assert.ok(dev.buffers.length && dev.buffers.every(b => b.destroyed === Number(done)), mode));
{
  const dev=device(),app=await createU2NetApp({device:dev,load:false,loadPackage:async()=>pkg});
  let held;
  const load=app.load(({phase})=>{
    if(phase!=='loaded')return;
    dev.queue.onSubmittedWorkDone=()=>undefined;
    held=assert.rejects(app.destroy(),{gpuRouteHeld:true});
  });
  await assert.rejects(load,{name:'AbortError'});await held;
  assert.ok(dev.buffers.length>0&&dev.buffers.every(b=>b.destroyed===0));
  dev.queue.onSubmittedWorkDone=tick;await app.destroy();
  assert.ok(dev.buffers.every(b=>b.destroyed===1));
}
{
  const dev=device(),app=await createU2NetApp({device:dev,loadPackage:async()=>pkg});
  dev.queue.onSubmittedWorkDone=async()=>{throw Error('retirement failed');};
  await assert.rejects(app.destroy(),{gpuRouteHeld:true});
  assert.ok(dev.buffers.length>0&&dev.buffers.every(b=>b.destroyed===0));
  assert.equal(app.session.snapshot().routes.length,1);
  dev.queue.onSubmittedWorkDone=tick;await app.destroy();
  assert.ok(dev.buffers.every(b=>b.destroyed===1));assert.equal(dev.destroyed,0);
}
const pixels=new Uint8Array(4*3*3).fill(128),image={pixels,width:4,height:3};
async function borrowedU2Net(t) {
  const dev=device(), host=createAppGpuHost({sharedGpu:{device:dev},
    kit:{createWebGpuInferenceSession,createWebGpuForegroundService},
    host:{setForegroundServiceActive(){},runForegroundFrame:work=>work()},
    frameOwner:()=>({setForegroundOpportunityRequester(){}})});
  const session=await host.session(), weights=new Float32Array([1]);
  const manifest={...graph,weights:{file:'weights.bin',floats:weights.length,
    sha256:createHash('sha256').update(weights).digest('hex')}};
  t.mock.method(globalThis,'fetch',async url=>{
    if(url.pathname==='/graph.json')return Response.json(manifest);
    assert.equal(url.pathname,'/weights.bin');
    return new Response(weights.buffer);
  });
  const create=()=>createU2NetApp({session,foreground:host,load:false,routeId:'u2net-reuse',weightsUrl:'https://fixture.test/'});
  const app=await create(), counts=()=>dev.buffers.map(b=>b.destroyed);
  async function checkHeld() {
    assert.equal(host.unsettledRuns().length,1);
    assert.deepEqual(session.snapshot().routes.map(r=>r.routeId),['u2net-reuse:weights']);
    await assert.rejects(host.retire(),{gpuRouteHeld:true});
  }
  async function checkReuse() {
    assert.deepEqual(counts(),[1,1,1]);
    assert.equal(app.model,null);
    assert.deepEqual(host.unsettledRuns(),[]);
    assert.deepEqual(session.snapshot().routes,[]);
    const next=await create();
    await next.load();
    assert.equal(next.snapshot().loaded,true);
    await next.removeForeground(image);
    assert.ok(dev.log.includes('model'));
    await next.destroy();
    assert.equal(next.model,null);
    assert.ok(dev.buffers.every(b=>b.destroyed===1));
    assert.deepEqual(session.snapshot().routes,[]);
    await host.retire();
    assert.equal(dev.destroyed,0);
  }
  return {app,dev,counts,checkHeld,checkReuse};
}
await test('a failed U2Net bind after a uniform write retains every buffer until a covering fence',async t=>{
  const {app,dev,counts,checkHeld,checkReuse}=await borrowedU2Net(t);
  const bind=dev.createBindGroup, failure=Error('bind failed'), fence=Error('fence failed'), writes=[];
  dev.queue.writeBuffer=b=>writes.push(b);
  dev.createBindGroup=()=>{throw failure;};
  dev.queue.onSubmittedWorkDone=async()=>{throw fence;};
  await assert.rejects(app.load(),e=>e.gpuRouteHeld && e.errors[0]===failure && e.errors[1]===fence);
  assert.deepEqual(writes,[dev.buffers[2]]);
  assert.equal(app.model,null);
  assert.deepEqual(counts(),[0,0,0]);
  await assert.rejects(app.destroy(),{gpuRouteHeld:true});
  await checkHeld();
  const entered=deferred(), pending=deferred();
  dev.queue.onSubmittedWorkDone=()=>{entered.resolve();return pending.promise;};
  const retry=app.destroy();
  await entered.promise;
  await checkHeld();
  assert.deepEqual(counts(),[0,0,0]);
  pending.resolve();
  await retry;
  dev.createBindGroup=bind;
  dev.queue.onSubmittedWorkDone=tick;
  await checkReuse();
});
for(const index of [0,1])await test(`U2Net resumes disposal at failed buffer ${index} after upload recovery`,async t=>{
  const {app,dev,counts,checkHeld,checkReuse}=await borrowedU2Net(t);
  dev.queue.onSubmittedWorkDone=async()=>{throw Error('upload unconfirmed');};
  await assert.rejects(app.load(),{gpuRouteHeld:true});
  assert.deepEqual(counts(),[0,0,0]);
  dev.queue.onSubmittedWorkDone=tick;
  const target=dev.buffers[index], destroy=target.destroy, failure=Error('destroy failed');
  target.destroy=()=>{target.destroy=destroy;throw failure;};
  await assert.rejects(app.destroy(),e=>e===failure);
  assert.deepEqual(counts(),index===0?[0,0,0]:[1,0,0]);
  await checkHeld();
  await app.destroy();
  await checkReuse();
});
await test('a failed U2Net loaded notification leaves no disposed model visible',async t=>{
  const {app,checkReuse}=await borrowedU2Net(t);
  const failure=Error('progress failed');
  await assert.rejects(app.load(({phase})=>{if(phase==='loaded')throw failure;}),e=>e===failure);
  assert.equal(app.model,null);
  await app.destroy();
  await checkReuse();
});
async function frame(f,id){assert.equal((await f.request({requestId:id,run:c=>c.submit([id])}).completion).status,'completed');}
{
  const dev=device(),session=await createWebGpuInferenceSession({device:dev,sessionId:'u2net-shared',adapterName:'fixture'}),foreground=createWebGpuForegroundService({device:dev,routeId:'host'});
  const route=await session.registerRoute({routeId:'host'}),held=deferred(),entered=deferred();
  const host=route.enqueue({jobId:'host-run',execute:async()=>{const f=await foreground.beginRun('host-run');entered.resolve();await held.promise;await f.finish();}});
  await entered.promise;
  let loads=0,fail=true;
  const app=await createU2NetApp({session,foreground,load:false,loadPackage:async()=>{loads++;if(fail)throw Error('load failed');return pkg;}});
  const load=app.load();assert.equal(app.load(),load);await tick();assert.equal(loads,0,'load waits for admission');
  held.resolve();await host.completion;await assert.rejects(load,/load failed/);assert.equal(app.model,null);
  fail=false;await app.load();assert.equal(loads,2);
  const b=await createU2NetApp({session,foreground,loadPackage:async()=>pkg});assert.notEqual(app.routeId,b.routeId);
  const direct=await removeForegroundU2Net({...image,runner:app.model});
  const result=await app.removeForeground(image);assert.deepEqual(result,direct,'complete result/provenance retained');
  await Promise.all([app.removeForeground(image),b.removeForeground(image)]);
  const wait=deferred(),inHost=deferred();
  const busy=route.enqueue({jobId:'host-busy',execute:async()=>{const f=await foreground.beginRun('host-busy');inHost.resolve();await wait.promise;await f.finish();}});
  await inHost.promise;const pending=app.removeForeground(image);await tick();app.stop();await assert.rejects(pending,{name:'AbortError'});
  assert.equal(foreground.snapshot().activeRun.runId,'host-busy');wait.resolve();await busy.completion;
  await assert.rejects(app.removeForeground({...image,pixels:new Uint8Array(1)}),/complete/);
  await app.removeForeground(image);await frame(foreground,'after');
  const closing=app.destroy();assert.equal(app.destroy(),closing);await closing;await b.destroy();
  assert.equal(session.snapshot().routes.length,1);assert.equal(session.snapshot().status,'active');assert.equal(foreground.snapshot().disposed,false);assert.equal(dev.destroyed,0);
  await frame(foreground,'after-destroy');assert.ok(dev.buffers.every(b=>b.destroyed===1));
  assert.throws(()=>app.removeForeground(image),/destroyed/);
  await foreground.dispose();session.close();
}
// Pause owns the actual GPU duty; stop while parked releases it and permits a repeat.
{
  const dev=device(),app=await createU2NetApp({device:dev,loadPackage:async()=>pkg});
  const entered=deferred(),release=deferred();
  // A real control paused during the preceding CPU window also gates the GPU call.
  const run=app.removeForeground({...image,onPhase:async phase=>{if(phase==='u2net-input'){entered.resolve();await release.promise;}}});
  await entered.promise;const paused=app.pause();release.resolve();assert.equal((await paused).status,'paused');
  await frame(app.foreground,'paused');app.stop();await assert.rejects(run,{name:'AbortError'});
  await app.removeForeground(image);await app.destroy();assert.ok(dev.buffers.every(b=>b.destroyed===1));
}
// Only the signal's own cancellation is a clean Stop. A distinct exception
// from the loader is a second cause even if it has the same name.
for(const independent of [null,new DOMException('stopped','AbortError')]){
  const dev=device(),started=deferred();
  const app=await createU2NetApp({device:dev,load:false,loadPackage:async(_, {signal})=>{
    started.resolve(signal);
    await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(independent??signal.reason),{once:true});});
  }});
  const outcome=app.load().catch(e=>e);const signal=await started.promise;await app.destroy();
  const failure=await outcome;
  if(independent){
    assert.equal(failure.errors[0],signal.reason);
    assert.equal(failure.errors[1],independent);
  }else assert.equal(failure,signal.reason);
  assert.equal(dev.buffers.length,0);assert.equal(app.session.snapshot().status,'closed');
}
console.log('U2Net application admission, options, cancellation, retry and ownership passed');
