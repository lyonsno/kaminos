// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAppGpuHost} from '../src/app-gpu-host.mjs';
import * as kit from '../webgpu-inference-kit/src/core.js';
import {createTrellisApp} from '../models/trellis2/trellis-app.js';
import {createTrellisOccupancyPreview} from '../models/trellis2/occupancy-coordinates.js';

const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
const glb=new Uint32Array([0x46546c67,2,12]).buffer;
function fixture({now}={}){
  const events=[];
  const device={features:new Set(),limits:{maxBufferSize:2**30,maxStorageBufferBindingSize:2**29},lost:new Promise(()=>{}),
    queue:{submit(){events.push('submit');},async onSubmittedWorkDone(){events.push('settled');}},
    createCommandEncoder(){events.push('encode');return{beginComputePass(){return{setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}};},finish(){return{};}};}};
  const owner={setForegroundOpportunityRequester(){events.push('install');},foregroundGpuContext:()=>({renderer:'kaminos-app',device,queue:device.queue})};
  const appGpu=createAppGpuHost({sharedGpu:{device,queue:device.queue,adapter:{info:{description:'controlled-test-device'}}},
    kit:{...kit,createWebGpuForegroundService:options=>kit.createWebGpuForegroundService({...options,...(now?{now}:{})})},
    frameOwner:()=>owner,host:{device,setForegroundServiceActive(){},runForegroundFrame:work=>work()}});
  const deps={
    async loadGenerationInputs(){events.push('load');return{};},
    createTrellisImageGenerationAdapter({route}){return{async run(invocation){events.push('model');
      await route.runtime.runKernel({name:'controlled-model',pipeline:{},bindGroup:{},bindings:[]},{stage:'model',dispatch:[1],schedulerInvocation:invocation});
      return{geometry:{},material:{}};},dispose(){events.push('model.dispose');}};},
    createTrellisAssetAdapter(){return{async run(){events.push('asset');return{glb};},dispose(){events.push('asset.dispose');}};},
  };
  return{appGpu,device,deps,events};
}
const options=f=>({appGpu:f.appGpu,manifest:{},fetchTensor:async()=>{},pixelValues:new Float32Array(512*512*3),
  finishing:{postprocessMesh:async m=>m,unwrapMesh:async m=>m},deps:f.deps});

test('the app waits for shared admission before taking foreground or loading model inputs',async()=>{
  const f=fixture(),session=await f.appGpu.session(),entered=deferred(),release=deferred();
  const other=await session.registerRoute({routeId:'other-model'});
  const job=other.enqueue({jobId:'held-other-model',async execute(){entered.resolve();await release.promise;}});
  await entered.promise;
  const app=await createTrellisApp(options(f)),result=app.generate();result.catch(()=>{});
  try{
    await new Promise(setImmediate);
    assert.equal(f.appGpu.unsettledRuns().length,0,'TRELLIS took foreground before its queue admission');
    assert.ok(!f.events.includes('load'),'TRELLIS prepared its model before admission');
  }finally{release.resolve();await job.completion;}
  assert.equal((await result).glb,glb);assert.equal(f.appGpu.unsettledRuns().length,0);
  await app.destroy();await other.drain();session.unregisterRoute(other.routeId);session.close();await f.appGpu.foreground.dispose();
});

test('queued cancellation leaves the other model foreground alone, then the same app can retry',async()=>{
  const f=fixture(),session=await f.appGpu.session(),entered=deferred(),release=deferred();
  const other=await session.registerRoute({routeId:'other-model'});
  const job=other.enqueue({jobId:'other',async execute(){
    const frame=await f.appGpu.beginRun('other',{routeId:'other-model'});
    entered.resolve();await release.promise;await frame.finish();
  }});
  await entered.promise;
  const app=await createTrellisApp(options(f)),running=app.generate();running.catch(()=>{});
  await new Promise(setImmediate);
  assert.equal(app.snapshot().phase,'queued');
  app.stop('cancel pending TRELLIS');await assert.rejects(running,{name:'AbortError'});
  assert.equal(f.appGpu.foreground.snapshot().activeRun.runId,'other');
  assert.deepEqual(f.appGpu.unsettledRuns(),['other']);
  release.resolve();await job.completion;
  assert.equal((await app.generate()).glb,glb);
  assert.equal((await app.generate()).glb,glb);
  await app.destroy();assert.equal(session.snapshot().status,'active');
  assert.equal(f.appGpu.foreground.snapshot().disposed,false);
  await other.drain();session.unregisterRoute(other.routeId);session.close();await f.appGpu.foreground.dispose();
});

test('pause parks the next real runtime duty while the host keeps serving frames',async()=>{
  const f=fixture(),entered=deferred(),next=deferred(),produce=f.deps.createTrellisImageGenerationAdapter;
  f.deps.createTrellisImageGenerationAdapter=options=>{
    const original=produce(options);return {...original,async run(invocation){
      await original.run(invocation);entered.resolve();await next.promise;return original.run(invocation);
    }};
  };
  const app=await createTrellisApp(options(f)),running=app.generate();await entered.promise;
  await assert.rejects(app.generate(),/already running/);
  assert.equal((await app.pause()).status,'paused');
  const count=f.events.filter(e=>e==='encode').length;
  const frame=f.appGpu.foreground.request({requestId:'paused-frame',run:ctx=>ctx.submit([{}])});
  await frame.completion;
  next.resolve();await new Promise(setImmediate);
  assert.equal(f.events.filter(e=>e==='encode').length,count,'no next duty while paused');
  await app.resume();assert.equal((await running).glb,glb);
  assert.equal(f.events.filter(e=>e==='encode').length,count+1);
  await app.destroy();const session=await f.appGpu.session();session.close();await f.appGpu.foreground.dispose();
});

test('Stop delivered by a foreground callback prevents the following model encode',async()=>{
  const f=fixture(),produce=f.deps.createTrellisImageGenerationAdapter,abort=new AbortController();let frame;
  f.deps.createTrellisImageGenerationAdapter=options=>{const original=produce(options);return {...original,async run(invocation){
    frame=f.appGpu.foreground.request({requestId:'stop-frame',run:ctx=>{abort.abort('Stop at frame');ctx.submit([{}]);}});
    return original.run(invocation);
  }};};
  const app=await createTrellisApp(options(f));await assert.rejects(app.generate({signal:abort.signal}),{name:'AbortError'});
  await frame.completion;assert.ok(!f.events.includes('encode'));
  assert.equal(f.appGpu.unsettledRuns().length,0);
  await app.destroy();const session=await f.appGpu.session();session.close();await f.appGpu.foreground.dispose();
});

for(const missing of [false,true])test('a '+(missing?'missing':'rejected')+' queue fence retains resident model resources and poisons reuse',async()=>{
  const f=fixture(),produce=f.deps.createTrellisImageGenerationAdapter;let fail=false,bufferDestroyed=0;
  f.device.createBuffer=({size})=>({size,destroy(){bufferDestroyed++;}});
  f.device.queue.onSubmittedWorkDone=()=>!fail?Promise.resolve():missing?undefined:Promise.reject(Error('completion lost'));
  f.deps.createTrellisImageGenerationAdapter=options=>{const original=produce(options);
    options.route.runtime.createBuffer({size:4,usage:128,label:'resident-model-field'});return {...original,async run(invocation){
      const out=await original.run(invocation);fail=true;return out;
    }};
  };
  const app=await createTrellisApp(options(f));
  await assert.rejects(app.generate(),error=>error.gpuRouteHeld===true);
  assert.equal(app.snapshot().gpuRouteHeld,true);assert.equal(bufferDestroyed,0);
  assert.ok(!f.events.includes('model.dispose'));assert.ok(!f.events.includes('asset.dispose'));
  await assert.rejects(app.generate(),/not released/);await assert.rejects(app.destroy(),/not released/);
  const session=await f.appGpu.session();assert.ok(session.snapshot().routes.some(r=>r.routeId===app.routeId));
  // A later positive fence lets the application release its own run.
  fail=false;await app.destroy();
  assert.equal(app.snapshot().gpuRouteHeld,false);
  assert.ok(f.events.includes('model.dispose'));assert.ok(f.events.includes('asset.dispose'));
  assert.deepEqual(f.appGpu.unsettledRuns(),[]);
  assert.deepEqual(session.snapshot().routes,[]);
  await f.appGpu.retire();
});

test('successful model settlement cannot erase a failed foreground finish and host hold',async()=>{
  let breakFinish=false,arm=false;
  const f=fixture({now(){if(breakFinish)throw Error('foreground finish observation failed');return performance.now();}});
  f.device.queue.onSubmittedWorkDone=async()=>{if(arm)breakFinish=true;};
  f.deps.createTrellisAssetAdapter=()=>({async run(){
    f.appGpu.foreground.request({requestId:'last-frame',run(){}});arm=true;return{glb};
  },dispose(){f.events.push('asset.dispose');}});
  const app=await createTrellisApp(options(f));
  await assert.rejects(app.generate(),error=>error.gpuRouteHeld===true);
  assert.equal(app.snapshot().gpuRouteHeld,true);
  const [original]=f.appGpu.unsettledRuns();
  assert.ok(original,'the actual host keeps its unresolved-release ledger');
  await assert.rejects(app.destroy(),error=>error.gpuRouteHeld===true);
  const reservations=f.appGpu.unsettledRuns();
  assert.ok(reservations.includes(original),'the failed handback cannot be replaced by a disposal hold');
  assert.equal(reservations.filter(id=>id.startsWith('retirement:')).length,1);
  await assert.rejects(app.destroy(),{gpuRouteHeld:true});
  assert.deepEqual(f.appGpu.unsettledRuns(),reservations);
  await assert.rejects(f.appGpu.retire(),{gpuRouteHeld:true});
});


// A weight store with the hosted reader's interface, without 11 GB.
function weights({hold}={}){
  const calls=[];return {calls,manifest:{},manifestSha256:'index',source:{baseUrl:'test'},async fetchTensor(name){calls.push(name);return new Float32Array(1);},
    async status(){return {totalBytes:10,cachedBytes:0,complete:false};},
    async download({signal,onProgress}){calls.push('download');onProgress({doneBytes:4,totalBytes:10});
      if(hold)await new Promise((resolve,reject)=>{hold.promise.then(resolve);signal.addEventListener('abort',()=>{calls.push('aborted');reject(signal.reason);},{once:true});});
      onProgress({doneBytes:10,totalBytes:10});return {complete:true};}};
}
const close=async f=>{(await f.appGpu.session()).close();await f.appGpu.foreground.dispose();};
test('weights arrive before the GPU is taken, with progress, and the result names them',async()=>{
  const f=fixture(),hold=deferred(),store=weights({hold}),phases=[],{manifest:_,fetchTensor:__,...rest}=options(f);
  f.deps.loadGenerationInputs=async(manifest,fetchTensor)=>{assert.equal(manifest,store.manifest);await fetchTensor('dino.patch');return{};};
  const app=await createTrellisApp({...rest,weights:store}),running=app.generate({onPhase:e=>{phases.push(e);}});
  await new Promise(setImmediate);
  assert.deepEqual(phases.at(-1),{phase:'weight-download',doneBytes:4,totalBytes:10});
  assert.equal(f.appGpu.unsettledRuns().length,0,'a download must not hold the GPU from other models');
  hold.resolve();const result=await running;
  assert.equal(result.weights.manifestSha256,'index');assert.equal(result.weights.stored,true);assert.deepEqual(store.calls,['download','dino.patch']);
  await app.destroy();await close(f);
});
test('load takes a progress function, as the other model apps do, or {signal, onProgress}',async()=>{
  const f=fixture(),hold=deferred(),store=weights({hold}),{manifest:_,fetchTensor:__,...rest}=options(f),app=await createTrellisApp({...rest,weights:store});
  const plain=[],named=[],first=app.load(e=>plain.push(e)),second=app.load({onProgress:e=>named.push(e)});
  await new Promise(setImmediate);hold.resolve();await Promise.all([first,second]);
  for(const seen of [plain,named]){assert.deepEqual(seen[0],{doneBytes:4,totalBytes:10});assert.deepEqual(seen.at(-1),{doneBytes:10,totalBytes:10});}
  await assert.rejects(app.load(42),/progress function/);
  await app.destroy();await close(f);
});
test('Stop ends a download only when nobody else is waiting for it',async()=>{
  const f=fixture(),hold=deferred(),store=weights({hold}),{manifest:_,fetchTensor:__,...rest}=options(f);
  const app=await createTrellisApp({...rest,weights:store}),loading=app.load(),running=app.generate();running.catch(()=>{});
  await new Promise(setImmediate);app.stop();await assert.rejects(running,{name:'AbortError'});
  assert.ok(!store.calls.includes('aborted'),'load() still wants the weights');
  hold.resolve();assert.equal((await loading).complete,true);
  assert.equal(store.calls.filter(x=>x==='download').length,1,'one shared download');
  const again=weights({hold:deferred()}),second=await createTrellisApp({...rest,weights:again}),only=second.generate();only.catch(()=>{});
  await new Promise(setImmediate);second.stop();await assert.rejects(only,{name:'AbortError'});assert.ok(again.calls.includes('aborted'));
  await app.destroy();await second.destroy();await close(f);
});
test('a mesh finisher encodes inside the run, and a duty that encodes nothing fails',async()=>{
  const f=fixture();let context;
  const postprocessMesh=Object.assign(async m=>m,{setExecutionContext(value){context=value;}});
  f.deps.createTrellisAssetAdapter=()=>({async run(){
    assert.equal(await context.withGpu('remesh',async encoded=>{f.events.push('remesh');encoded();return 7;}),7);
    await assert.rejects(context.withGpu('remesh',async()=>{}),/did not encode/);return{glb};},dispose(){}});
  const app=await createTrellisApp({...options(f),finishing:{postprocessMesh,unwrapMesh:async m=>m}});
  const {timing}=await app.generate();assert.ok(f.events.includes('remesh'));
  assert.equal(timing.scheduling.kind,'per-duty-fence-task');assert.ok(timing.scheduling.taskYields>0,'yields must not depend on throttled timers');
  await app.destroy();await close(f);
});
test('a GPU error during a run stops it with the reason, and the app can run again',async()=>{
  const f=fixture(),listeners=new Set(),produce=f.deps.createTrellisImageGenerationAdapter;let report=null;
  f.device.addEventListener=(type,fn)=>{assert.equal(type,'uncapturederror');listeners.add(fn);};
  f.device.removeEventListener=(type,fn)=>{listeners.delete(fn);};
  f.deps.createTrellisImageGenerationAdapter=options=>{const original=produce(options);return {...original,async run(invocation){
    if(report){const error=report;report=null;for(const fn of listeners)fn({error});}
    return original.run(invocation);}};};
  const quiet=await createTrellisApp(options(f));assert.equal(listeners.size,0,'a lent device keeps its own error policy');await quiet.destroy();
  const app=await createTrellisApp({...options(f),stopOnGpuError:true});assert.equal(listeners.size,1);
  const encodes=()=>f.events.filter(e=>e==='encode').length;
  report=Object.assign(Error('Out of memory allocating a buffer'),{name:'GPUOutOfMemoryError'});
  await assert.rejects(app.generate(),error=>error.name!=='AbortError'&&/ran out of memory/.test(error.message)&&/Out of memory allocating a buffer/.test(error.message));
  assert.equal(encodes(),0,'no model duty follows the error');assert.equal(f.appGpu.unsettledRuns().length,0);
  report=Error('Buffer is invalid');
  await assert.rejects(app.generate(),error=>error.name!=='AbortError'&&/GPU reported an error/.test(error.message)&&/Buffer is invalid/.test(error.message));
  assert.equal(app.snapshot().error,null);assert.ok((await app.generate()).glb,'the next run is clean');
  // Between runs it is not this model's error to report.
  for(const fn of listeners)fn({error:Error('someone else')});assert.ok((await app.generate()).glb);
  await app.destroy();assert.equal(listeners.size,0);await close(f);
});
test('a GPU error before the model has the GPU is not its error: the download and the run go on',async()=>{
  const f=fixture(),listeners=new Set(),hold=deferred(),store=weights({hold}),{manifest:_,fetchTensor:__,...rest}=options(f);
  f.device.addEventListener=(type,fn)=>{listeners.add(fn);};f.device.removeEventListener=(type,fn)=>{listeners.delete(fn);};
  const app=await createTrellisApp({...rest,weights:store,stopOnGpuError:true}),running=app.generate();
  await new Promise(setImmediate);assert.equal(f.appGpu.unsettledRuns().length,0,'still downloading, the GPU is not taken');
  for(const fn of listeners)fn({error:Error('the host renderer')});
  hold.resolve();assert.ok((await running).glb);
  await app.destroy();await close(f);
});
test('after a GPU error the background model is built again, not reused',async()=>{
  const f=fixture(),listeners=new Set(),{pixelValues:_,...rest}=options(f),was=globalThis.ImageDecoder;let created=0,disposed=0,fail=true;
  f.device.addEventListener=(type,fn)=>{listeners.add(fn);};f.device.removeEventListener=(type,fn)=>{listeners.delete(fn);};
  globalThis.ImageDecoder=class{async decode(){return {complete:true,image:{format:'RGBA',codedWidth:1,codedHeight:1,async copyTo(d){d.fill(255);},close(){}}};}close(){}};
  f.deps.u2net={async loadU2NetPackage(){return {graph:{},weights:new Float32Array(1)};},
    createU2NetRunner(){created++;return {dispose(){disposed++;}};},
    async removeForegroundU2Net({pixels,width,height}){
      if(fail)for(const fn of listeners)fn({error:Object.assign(Error('buffer allocation failed'),{name:'GPUOutOfMemoryError'})});
      return {rgba:pixels,width,height,provenance:{}};}};
  try{
    const app=await createTrellisApp({...rest,stopOnGpuError:true}),image=new Uint8Array([0xff,0xd8,0xff,0xe0]);
    await assert.rejects(app.generate({image}),/The GPU ran out of memory: buffer allocation failed/);
    assert.deepEqual([created,disposed],[1,1],'its buffers may be invalid');
    fail=false;await app.generate({image}).catch(()=>{});
    assert.equal(created,2,'the next picture gets a new background model');assert.equal(disposed,1,'a healthy one is kept for the picture after');
    await app.destroy();assert.equal(disposed,2);
  }finally{globalThis.ImageDecoder=was;}
  await close(f);
});
test('an app result is the GLB, without the surfel scene asset only Kaminos uses',async()=>{
  const f=fixture(),session=await f.appGpu.session(),app=await createTrellisApp(options(f));
  const plain=await app.generate();assert.equal('surfels' in plain,false);
  const asked=await app.generate({surfels:true});assert.ok('surfels' in asked);
  await app.destroy();session.close();await f.appGpu.foreground.dispose();
});
test('the coarse-shape preview is delivered with the identities of the real run',async()=>{
  const f=fixture(),support=new Map(),seen=[];
  const coordinates={shape:[2,3],dtype:'i32',byteLength:24,usage:0x84,buffer:support};
  const plan={resolution:64,outputResolution:32,candidateRows:32**3,threshold:0,downsample:'2-cubed-max-any',coordinateOrder:'z-y-x-lexicographic'};
  const produce=f.deps.createTrellisImageGenerationAdapter;
  f.deps.createTrellisImageGenerationAdapter=o=>({...produce(o),async run(invocation){
    o.onPreview(createTrellisOccupancyPreview({runtime:{device:f.device},coordinates,plan,runId:o.runId,routeId:o.route.routeId,steps:8,invocation,isCurrent:()=>true}));
    return produce(o).run(invocation);}});
  const app=await createTrellisApp(options(f)),{runId,...result}=await app.generate({onPreview:p=>{seen.push(p);}});
  assert.ok('previewDelivery' in result,'a preview that failed must be visible');
  assert.equal(seen.length,1);assert.equal(seen[0].runId,runId);assert.equal(seen[0].jobId,runId);assert.equal(seen[0].count,2);
  await app.destroy();await close(f);
});
test('the image and the background model are read before the weights and before the GPU is taken',async()=>{
  const f=fixture(),store=weights({hold:deferred()}),{manifest:_,fetchTensor:__,pixelValues:___,...rest}=options(f),was={fetch:globalThis.fetch,ImageDecoder:globalThis.ImageDecoder};
  const asked=[];globalThis.fetch=async url=>{asked.push(String(url));assert.equal(f.appGpu.unsettledRuns().length,0,'a download must not hold the GPU');return new Response('',{status:503});};
  globalThis.ImageDecoder=class{async decode(){return {complete:true,image:{format:'RGBA',codedWidth:1,codedHeight:1,async copyTo(d){d.fill(255);},close(){}}};}close(){}};
  try{
    const app=await createTrellisApp({...rest,weights:store});
    await assert.rejects(app.generate({image:new Uint8Array([0xff,0xd8,0xff,0xe0])}),/U2Net graph: HTTP 503/);
    assert.equal(asked.length,1);assert.deepEqual(store.calls,[],'no 11 GB download for a run that cannot start');
    await app.destroy();
  }finally{Object.assign(globalThis,was);}
  await close(f);
});
test('Stop while the image or background model is being read is an AbortError, and the app can run again',async()=>{
  const f=fixture(),{pixelValues:_,...rest}=options(f),was=globalThis.fetch,asked=deferred();
  globalThis.fetch=(url,{signal})=>new Promise((_,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason));asked.resolve();});
  try{
    const app=await createTrellisApp(rest),running=app.generate({image:'https://host.test/a.png'});running.catch(()=>{});
    await asked.promise;app.stop();await assert.rejects(running,{name:'AbortError'});
    assert.equal((await app.generate({image:undefined,pixelValues:new Float32Array(512*512*3)})).glb,glb);await app.destroy();
  }finally{globalThis.fetch=was;}
  await close(f);
});
test('a wrong option fails before anything is downloaded',async()=>{
  const f=fixture(),store=weights({hold:deferred()}),{manifest:_,fetchTensor:__,...rest}=options(f),app=await createTrellisApp({...rest,weights:store});
  await assert.rejects(app.generate({textureSize:.5}),/texture size/);await assert.rejects(app.generate({onPreview:1}),/preview observer/);await assert.rejects(app.generate({targetFaces:0}),/targetFaces/);
  await assert.rejects(app.generate({decoderActivationStorage:'f8'}),/f32 or f16/);assert.deepEqual(store.calls,[]);
  await app.destroy();await close(f);
});
test('one image is required, and a missing WebGPU says so',async()=>{
  const f=fixture(),{pixelValues:_,...rest}=options(f),app=await createTrellisApp(rest);
  await assert.rejects(app.generate(),/one image/);await assert.rejects(app.generate({image:42}),/File or Blob/);
  assert.equal(app.snapshot().gpuRouteHeld,false);await app.destroy();await close(f);
  await assert.rejects(createTrellisApp({gpu:null}),/WebGPU is unavailable/);
});

test('clearWeights removes the background model as well as the TRELLIS weights',async()=>{
  const f=fixture(),removed=[],before=Object.getOwnPropertyDescriptor(globalThis,'caches');
  Object.defineProperty(globalThis,'caches',{configurable:true,value:{delete:async name=>{removed.push(name);return true;}}});
  const {manifest,fetchTensor,...rest}=options(f);
  try{
    const app=await createTrellisApp({...rest,weights:{manifest,fetchTensor,clear:async()=>{removed.push('trellis');}}});
    await app.clearWeights();await app.destroy();
    assert.deepEqual(removed,['trellis','u2net-weights-v1']);
  }finally{if(before)Object.defineProperty(globalThis,'caches',before);else delete globalThis.caches;}
});
