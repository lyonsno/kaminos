// kaminos-test: node
import test from 'node:test';import {access} from 'node:fs/promises';import assert from 'node:assert/strict';
import * as kit from '../webgpu-inference-kit/src/core.js';
import * as u2net from '../models/u2net/index.js';
import {createAppGpuHost} from '../src/app-gpu-host.mjs';
import {device as recordingDevice,graph} from './helpers/u2net-device.mjs';
const url=new URL('../src/authoring-trellis-operation.mjs',import.meta.url);
const module=await import(url).catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND'&&e.url===url.href)return {};throw e;});
const create=options=>{assert.equal(typeof module.createTrellisAuthoringOperation,'function','actual TRELLIS page composition must be reusable inside the scene worker');return module.createTrellisAuthoringOperation(options);};
const pixels=new Float32Array(512*512*3),glb=new Uint8Array([103,108,84,70,2,0,0,0,12,0,0,0]).buffer;
function fixture(options={}){
 const calls=[],device={features:new Set(['shader-f16'])},app={device};
 const deps={
  './authoring-trellis-page.mjs':{createTrellisPageCheckpoints:async()=>({manifest:{pipelineType:'512',image:{}},manifestSha256:'observed',fetchTensor:async()=>pixels}),
   runTrellisInPage:async options=>{calls.push(['run',options]);return {glb,runId:options.runId,route:'trellis2.image-generation.webgpu.v0',timing:{scheduling:{kind:'per-duty-fence-task'}},receiptValidation:{ok:true}};}},
  '../models/trellis2/mesh-cleanup.js':{createBrowserMeshPostprocess:options=>{calls.push(['cleanup',options]);return async m=>m;}},
  '../models/trellis2/wasm-xatlas.js':{createWasmXatlasUnwrapper:options=>{calls.push(['unwrap',options]);return async m=>m;}},
  '../models/trellis2/material-bake.js':{createBrowserMaterialBaker:()=>async()=>({})},
 };
 const operation=create({appGpuHost:async()=>app,target:'scene-worker',request:async()=>({ok:true,json:async()=>({trellisPage:{mounted:true}})}),
  loadModule:async path=>{await access(new URL(path,url));assert.ok(deps[path],path);return deps[path];},WorkerClass:class{},...options});
 return {operation,calls,device,app,deps};
}
test('ordinary TRELLIS operation retains actual host, sampler forwarding and finishing defaults without page globals',async()=>{
 const h=fixture(),out=await h.operation.run({pixels,scheduling:'per-duty-fence-task',textureSize:4096});
 const run=h.calls.find(x=>x[0]==='run')[1];assert.equal(run.appGpu,h.app);assert.equal(run.pixelValues,pixels);
 assert.equal(run.scheduling,'per-duty-fence-task');assert.equal(run.textureSize,4096);assert.equal(run.decoderActivationStorage,'f16');
 assert.equal(run.onPreview,undefined,'no success-shaped optional history observer');
 assert.equal(out.generation.runId,run.runId);assert.equal(out.generation.scheduling.kind,'per-duty-fence-task');
 assert.equal(out.generation.target,'scene-worker');
 assert.equal(out.generation.history,undefined,'an unmounted worker history owner must not advertise a saved history URL');
 assert.equal(h.calls.find(x=>x[0]==='cleanup')[1].mode,'original-remesh');assert.equal(h.calls.find(x=>x[0]==='cleanup')[1].device,h.device);
 await h.operation.retire();
});
test('command currentness is checked before executing a fetched checkpoint and before publishing completed output',async()=>{
 const h=fixture();let current=false;
 const assertCurrent=()=>{if(!current)throw Object.assign(Error('stale operation'),{name:'AbortError'});};
 await assert.rejects(h.operation.run({pixels,assertCurrent}),{name:'AbortError'});assert.equal(h.calls.length,0);
 current=true;h.deps['./authoring-trellis-page.mjs'].runTrellisInPage=async()=>{current=false;return {glb,route:'trellis',runId:'r'};};
 await assert.rejects(h.operation.run({pixels,assertCurrent}),{name:'AbortError'});
});

function photoHost(device){
 return createAppGpuHost({sharedGpu:{device},kit,host:{setForegroundServiceActive(){},runForegroundFrame:fn=>fn()},
  frameOwner:()=>({setForegroundOpportunityRequester(){}})});
}
function photoFixture(t,{beforeImport,loadPackage,alpha=255}={}){
 const device=recordingDevice(), imports=[], prepared=[],host=photoHost(device);
 let current=host;
 const previous=Object.getOwnPropertyDescriptor(globalThis,'ImageDecoder');
 Object.defineProperty(globalThis,'ImageDecoder',{configurable:true,value:class{
  async decode(){return {complete:true,image:{format:'RGBA',codedWidth:1,codedHeight:1,
   async copyTo(out){out.set([200,100,50,alpha]);},close(){}}};}close(){}
 }});
 t.after(()=>{if(previous)Object.defineProperty(globalThis,'ImageDecoder',previous);else delete globalThis.ImageDecoder;});
 let h;h=fixture({appGpuHost:async()=>current,request:async path=>path==='/api/runtime-config'
  ?{ok:true,json:async()=>({trellisPage:{mounted:true}})}
  :{ok:true,blob:async()=>new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'})},
  loadModule:async path=>{
   if(!path.includes('/u2net/'))return h.deps[path];
   imports.push(path);
   await beforeImport?.();
   const load=loadPackage??(async()=>({graph,weights:new Float32Array()}));
   return {createU2NetApp:options=>u2net.createU2NetApp({...options,loadPackage:load})};
  }});
 h.deps['../models/trellis2/alpha-preparation.js']={prepareTrellisAlphaRgba:async input=>{prepared.push(input.pixels);return {};}};
 h.deps['../models/trellis2/generation-inputs.js']={normalizePreparedTrellisRgb:()=>pixels};
 const photo=signal=>h.operation.run({image:{source:'/photo.png'},signal});
 return {photo,device,host,imports,prepared,operation:h.operation,replaceHost:next=>{current=next;}};
}

for(const closeFirst of [false,true])test('a replacement page device retires the old cutout model; early close attempted '+closeFirst,async t=>{
 const h=photoFixture(t),next=photoHost(recordingDevice());
 await h.photo();
 if(closeFirst)await assert.rejects(h.host.retire(),/application/);
 h.replaceHost(next);await h.photo();
 assert.deepEqual(h.host.unsettledRuns(),[]);
 assert.ok(next.device.log.includes('model'));
 assert.ok(h.device.buffers.every(b=>b.destroyed===1));
 await h.operation.retire();await h.host.retire();await next.retire();
});

test('an alpha input reaches TRELLIS without importing or scheduling a background model',async t=>{
 const h=photoFixture(t,{alpha:127});
 const out=await h.photo();
 assert.equal(out.generation.input.preparation.route,'input-alpha');
 assert.deepEqual([...h.prepared[0]],[200,100,50,127]);
 assert.deepEqual(h.imports,[]);
 await h.operation.retire();await h.host.retire();
});

test('opaque photos reuse the admitted U2Net app, then retire it without closing the borrowed host',async t=>{
 let loads=0;
 const h=photoFixture(t,{loadPackage:async url=>{
  assert.equal(url,u2net.U2NET_HOSTED_WEIGHTS_URL);loads++;return {graph,weights:new Float32Array()};
 }});
 const session=await h.host.session(),routes=[];
 const allocate=h.device.createBuffer;
 h.device.createBuffer=options=>{
  const buffer=allocate(options);
  if(options.usage&1)buffer.getMappedRange=()=>new Float32Array(320*320).fill(1,160*320).buffer;
  return buffer;
 };
 const begin=h.host.beginRun;
 h.host.beginRun=(id,options)=>{
  routes.push(session.snapshot().routes.map(row=>row.routeId));
  return begin(id,options);
 };
 for(let i=0;i<2;i++){
  const out=await h.photo();
  assert.equal(out.generation.input.preparation.segmentation.route,u2net.FOREGROUND_ROUTE);
  assert.deepEqual([...h.prepared[i]],[100,50,25,127],'TRELLIS sees the cutout from the supplied half-mask');
  assert.deepEqual(h.host.unsettledRuns(),[]);
 }
 assert.equal(loads,1);
 assert.deepEqual(h.imports,['../models/u2net/index.js']);
 assert.equal(routes.length,2);
 for(const ids of routes)assert.ok(ids.some(id=>id.endsWith(':admission'))&&ids.some(id=>id.endsWith(':weights')));
 assert.equal(session.snapshot().routes.length,1);
 h.device.queue.onSubmittedWorkDone=async()=>{throw Error('queue not settled');};
 const before=h.device.buffers.map(b=>b.destroyed);
 assert.ok(before.includes(0));
 await assert.rejects(h.operation.retire(),{gpuRouteHeld:true});
 assert.deepEqual(h.device.buffers.map(b=>b.destroyed),before);
 await assert.rejects(h.host.retire(),{gpuRouteHeld:true});
 h.device.queue.onSubmittedWorkDone=async()=>{};
 await h.operation.retire();await h.operation.retire();
 assert.ok(h.device.buffers.every(b=>b.destroyed===1));
 assert.deepEqual(session.snapshot().routes,[]);
 assert.equal(session.snapshot().status,'active');
 await h.photo();assert.equal(loads,2);
 await h.operation.retire();await h.host.retire();
});

for(const phase of ['module','package','runner'])test(`failed U2Net ${phase} initialization permits retirement and a new attempt`,async t=>{
 let fail=true;
 function check(stage){if(fail&&phase===stage){fail=false;throw Error('checkpoint initialization failed');}}
 const h=photoFixture(t,{beforeImport:()=>check('module'),loadPackage:async()=>{check('package');return {graph,weights:new Float32Array()};}});
 const compile=h.device.createComputePipeline;
 h.device.createComputePipeline=(...args)=>{check('runner');return compile(...args);};
 await assert.rejects(h.photo(),/checkpoint initialization failed/);
 await h.operation.retire();
 assert.ok(h.device.buffers.every(b=>b.destroyed===1));
 await h.photo();
 assert.equal(h.prepared.length,1);
 await h.operation.retire();await h.host.retire();
});

test('retirement awaiting an in-flight failed initialization completes without hiding the run failure',async t=>{
 const entered=Promise.withResolvers(),gate=Promise.withResolvers();
 const h=photoFixture(t,{beforeImport(){entered.resolve();return gate.promise;}});
 const run=assert.rejects(h.photo(),/checkpoint initialization failed/);await entered.promise;
 const retired=h.operation.retire();gate.reject(Error('checkpoint initialization failed'));
 await run;await retired;await h.host.retire();
});

test('a loader abort just before Stop during route removal is a separate failure',async t=>{
 const stop=new AbortController(),bad=new DOMException('independent network failure','AbortError');
 const h=photoFixture(t,{loadPackage:async()=>{throw bad;}});
 const session=await h.host.session(),unregisterRoute=session.unregisterRoute;
 h.host.session=async()=>({...session,unregisterRoute(id){
  if(id.endsWith(':weights'))stop.abort();
  return unregisterRoute(id);
 }});
 const error=await h.photo(stop.signal).catch(error=>error);
 assert.equal(stop.signal.aborted,true);
 assert.deepEqual(error.errors,[stop.signal.reason,bad]);
 assert.deepEqual(h.host.unsettledRuns(),[]);
 await h.operation.retire();await h.host.retire();
});

for(const bad of [Error('corrupt U2Net weights'),new DOMException('separate failure','AbortError')])
test('a private cutout Stop retains a concurrent package error: '+bad.name,async t=>{
 const entered=Promise.withResolvers(),gate=Promise.withResolvers(),stop=new AbortController();
 const h=photoFixture(t,{loadPackage:async()=>{entered.resolve();return gate.promise;}});
 const run=h.photo(stop.signal).catch(error=>error);
 await entered.promise;stop.abort();gate.reject(bad);
 const error=await run;
 assert.ok(error instanceof AggregateError);
 assert.ok(error.errors.includes(stop.signal.reason));
 assert.ok(error.errors.includes(bad));
 assert.deepEqual(h.host.unsettledRuns(),[]);
 await h.operation.retire();await h.host.retire();
});

for(const worker of [false,true])test('a held cutout can be retired and retried on the same host; worker '+worker,async t=>{
 const h=photoFixture(t),bind=h.device.createBindGroup,fence=h.device.queue.onSubmittedWorkDone;
 h.device.createBindGroup=()=>{throw Error('bind failed');};
 h.device.queue.onSubmittedWorkDone=async()=>{throw Error('queue unavailable');};
 const {createTrellisSceneWorkerAdapter}=await import('../src/authoring-trellis-worker-adapter.mjs');
 const adapter=createTrellisSceneWorkerAdapter({appHost:async()=>h.host,operation:h.operation,
  availability:async()=>({status:'available'}),lease:async(_,run)=>({result:await run(),lease:{status:'unconfigured'}}),
  persistence:{async persist(out){return out;},async retire(){}}});
 const photo=()=>worker?adapter.commands['mesh.generate']({source:'/photo.png',name:'photo.png'},{
  signal:new AbortController().signal,assertCurrent(){},epoch:()=>({scene:0}),report(){},withFrames:work=>work()
 }):h.photo();
 await assert.rejects(photo(),{gpuRouteHeld:true});
 const first=[...h.device.buffers];
 assert.ok(first.length&&first.every(b=>b.destroyed===0));
 assert.equal(h.host.unsettledRuns().length,1);
 h.device.createBindGroup=bind;h.device.queue.onSubmittedWorkDone=fence;
 await photo();
 assert.ok(first.every(b=>b.destroyed===1));
 assert.equal(h.prepared.length,1);
 assert.deepEqual(h.host.unsettledRuns(),[]);
 await adapter.retire();await h.host.retire();
});

test('Stop during the private cutout download settles before TRELLIS can return its lease',async t=>{
 const started=Promise.withResolvers(),gate=Promise.withResolvers(),stop=new AbortController();
 let download;
 const h=photoFixture(t,{loadPackage:async(_url,{signal}={})=>{
  download=signal;started.resolve();await gate.promise;return {graph,weights:new Float32Array()};
 }});
 let settled=false;
 const run=h.photo(stop.signal).finally(()=>{settled=true;});
 const check=assert.rejects(run,error=>error===stop.signal.reason);
 await started.promise;stop.abort();await new Promise(resolve=>setImmediate(resolve));
 const during=[download?.aborted,settled,h.host.unsettledRuns().length];
 gate.resolve();await check;
 assert.deepEqual(during,[true,false,1]);
 assert.deepEqual(h.host.unsettledRuns(),[]);
 assert.equal(h.prepared.length,0);
 await h.photo();assert.equal(h.prepared.length,1);
 await h.operation.retire();await h.host.retire();
});

test('a server without a checkpoint package uses the hosted weights, downloaded before the GPU is asked for',async()=>{
 const order=[],phases=[];let loads=0;
 const pack={manifest:{pipelineType:'512'},manifestSha256:'hosted',fetchTensor:async()=>pixels,
  download:async({onProgress})=>{order.push('download');onProgress({doneBytes:5,totalBytes:10});}};
 const h=fixture({request:async()=>({ok:true,json:async()=>({})}),appGpuHost:async()=>{order.push('gpu');return {device:{}};},
  loadHostedWeights:async()=>{loads++;if(loads===1)throw Error('offline');return pack;}});
 h.deps['./authoring-trellis-page.mjs'].createTrellisPageCheckpoints=()=>assert.fail('this server mounts nothing');
 await assert.rejects(h.operation.prepare({}),/offline/);
 await h.operation.prepare({onPhase:e=>phases.push(e)});assert.deepEqual(order,['download']);
 assert.deepEqual(phases,[{phase:'weight-download',doneBytes:5,totalBytes:10}]);
 const out=await h.operation.run({pixels});assert.deepEqual(order,['download','download','gpu']);assert.equal(loads,2,'a failed load is retried, a good one is kept');
 assert.equal(h.calls.find(x=>x[0]==='run')[1].provenance.checkpointManifestSha256,'hosted');assert.equal(out.glb,glb);
 await assert.rejects(h.operation.run({pixels:'package'}),/no prepared image/);
});

test('a server error is reported, never answered with an 11 GB download',async()=>{
 const h=fixture({request:async()=>({ok:false,status:503,json:async()=>({})}),loadHostedWeights:()=>assert.fail('hosted weights are for a server that says it has none')});
 await assert.rejects(h.operation.prepare({}),/configuration HTTP 503/);
});
test('Stop reaches weight reads that have to go to the network',async()=>{
 const stop=new AbortController(),seen=[];const pack={manifest:{pipelineType:'512'},manifestSha256:'hosted',download:async()=>{},fetchTensor:async(name,options)=>{seen.push(options?.signal);return pixels;}};
 const h=fixture({request:async()=>({ok:true,json:async()=>({})}),loadHostedWeights:async({signal})=>{assert.equal(signal,stop.signal);return pack;}});
 await h.operation.run({pixels,signal:stop.signal});await h.calls.find(x=>x[0]==='run')[1].fetchTensor('a');assert.deepEqual(seen,[stop.signal]);
});
