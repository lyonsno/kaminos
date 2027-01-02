// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {KleinPipeline} from '../models/flux2-klein/klein-pipeline.js';
import {createKleinApp} from '../models/flux2-klein/klein-app.js';
import {createSuperMatApp} from '../models/supermat/supermat-app.js';
import {createKleinAuthoringImageGeneration} from '../src/authoring-image-operation.mjs';
import {createAppGpuHost} from '../src/app-gpu-host.mjs';
import * as kit from '../webgpu-inference-kit/src/core.js';
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const tick=()=>new Promise(r=>setImmediate(r));

class WarmupProducer extends KleinPipeline{
 constructor(device,preparing){
  super(device);this.preparing=preparing;this.retired=false;
  for(const name of ['textEncoder','transformer','vae'])this[name]={weightsResident:true,destroy(){}};
 }
 async load(_progress,options){this.preparing.resolve();await this.precompile(options);await this.afterLoad?.();}
 async loadTransformer(_url,_progress,options){await this.precompile(options);}
 async generateScheduled(){
  if(this.collecting)return;
  this.sched.encoder();await this.sched.flush('fixture');
  await this.afterDispatch?.();
  return {width:1,height:1,rgba:new Uint8ClampedArray([1,2,3,255])};
 }
 async destroy(){await super.destroy();this.retired=true;}
}
async function fixture(t,{settled=async()=>{},afterDispatch=null,afterLoad=null,clock,deliver=null}={}){
 const preparing=deferred(),submissions=[],pipelines=[],saved=[];
 let app;
 const device={features:new Set(['shader-f16']),lost:new Promise(()=>{}),destroy(){assert.fail('borrowed device destroyed');},createCommandEncoder:()=>({finish:()=>({})}),
  queue:{submit:()=>submissions.push(app.foreground.snapshot().activeRun?.routeId??null),onSubmittedWorkDone:()=>settled({submitted:submissions.length})}};
 app=createAppGpuHost({sharedGpu:{device},kit,host:{setForegroundServiceActive(){},runForegroundFrame:work=>work()},frameOwner:()=>({setForegroundOpportunityRequester(){}})});
 const session=await app.session();
 const operation=createKleinAuthoringImageGeneration({clock,context:()=>({sharedGpu:{device}}),appHost:async()=>app,kit:async()=>kit,
  weights:async()=>'/fixture-weights',createPipeline:()=>{const pipeline=new WarmupProducer(device,preparing);pipeline.afterDispatch=afterDispatch;pipeline.afterLoad=afterLoad;pipelines.push(pipeline);return pipeline;},
  encodePng:async()=>new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64')],{type:'image/png'}),
  deliver:async(file,provenance)=>{await deliver?.(file,provenance);saved.push({file,provenance});return {name:file.name};}});
 t.after(async()=>{if(!app.unsettledRuns().length){await operation.destroy();await app.foreground.dispose();session.close();}});
 return {preparing,submissions,pipelines,saved,operation,app,session};
}
const request={prompt:'A brass hinge',seed:1,size:256};

// Use the installed frame requester, not just the run ledger. A stranded
// callback must fail the test without waiting forever on its completion.
function pendingDraw(app,upload){
 const drawn=[];
 const draw=requestId=>app.requester({requestId,run:service=>{
  service.submit([requestId]);drawn.push(requestId);
 }}).completion;
 const pending=draw('pending');
 return async()=>{
  const later=draw('later');
  await tick();
  assert.deepEqual(drawn,['pending','later']);
  assert.equal((await pending).status,'completed');
  assert.equal((await later).status,'completed');
  assert.equal((await later).runId,null);
  const run=app.foreground.snapshot().activeRun;
  assert.equal(run.finishing,true);
  assert.equal(run.pressure.pendingRequestCount,0);
  assert.deepEqual(app.unsettledRuns(),upload?[upload,run.runId]:[run.runId]);
  await assert.rejects(app.retire(),{gpuRouteHeld:true});
 };
}

async function publicKlein(h){
 return createKleinApp({session:h.session,foreground:h.app,load:false,Pipeline:WarmupProducer,pipelineOptions:deferred()});
}

test('editor pause waits behind a weight window; Stop then returns the device for another image',async t=>{
 const h=await fixture(t),entered=deferred(),release=deferred();
 await h.operation.run(request);
 const pipeline=h.pipelines[0];
 let pause,control;
 pipeline.afterDispatch=async()=>{
  const schedule=pipeline.sched.schedule;
  control=schedule.control;
  const reload=schedule.withForeground('klein-weight-swap',async()=>{entered.resolve();await release.promise;});
  pause=control.pause().catch(error=>error);
  await reload;
  schedule.signal.throwIfAborted();
 };
 const result=h.operation.run(request).catch(error=>error);
 await entered.promise;await tick();
 const during=control.snapshot().status;
 const stopped=h.operation.stop();
 release.resolve();
 const output=await result;
 assert.equal(during,'pausing');
 assert.equal(stopped,true);
 assert.equal(await pause,control.signal.reason);
 assert.equal(output,null);
 assert.equal(h.operation.read().status,'stopped');
 assert.equal(h.saved.length,1);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 pipeline.afterDispatch=null;
 await h.operation.run(request);
 assert.equal(h.saved.length,2);
});

for(const consumer of ['editor','Klein','SuperMat'])
test(consumer+' settles the second foreground window when the first rejects',async t=>{
 const h=await fixture(t),entered=deferred(),release=deferred(),failure=Error('first window failed');
 const order=[];
 async function overlap(schedule){
  return Promise.all([
   schedule.withForeground('first',async()=>{order.push('first');entered.resolve();throw failure;}),
   schedule.withForeground('second',async()=>{order.push('second');await release.promise;order.push('drained');}),
  ]);
 }
 let run,destroy;
 if(consumer==='SuperMat'){
  const model=await createSuperMatApp({session:h.session,foreground:h.app,
   Adapter:async()=>({release(){},run:({schedule})=>overlap(schedule)})});
  run=model.infer({});destroy=model.destroy;
 }else{
  const model=consumer==='editor'?null:await publicKlein(h);
  if(model)await model.load();else await h.operation.run(request);
  const pipeline=model?.pipeline??h.pipelines[0];
  pipeline.afterDispatch=()=>overlap(pipeline.sched.schedule);
  run=model?model.generate(request):h.operation.run(request);
  destroy=model?.destroy;
 }
 const result=run.catch(error=>error).finally(()=>order.push('returned'));
 await entered.promise;await tick();
 release.resolve();
 const error=await result;
 assert.deepEqual(order,['first','second','drained','returned']);
 assert.equal(error,failure);
 await destroy?.();
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.deepEqual(h.session.snapshot().routes,[]);
 if(h.pipelines[0])h.pipelines[0].afterDispatch=null;
 const before=h.saved.length;
 await h.operation.run(request);
 assert.equal(h.saved.length,before+1);
});

for(const mode of ['throw','reject','missing'])test(`public Klein retains an unfenced generation and serves frames: ${mode}`,async t=>{
 const h=await fixture(t),klein=await publicKlein(h);
 await klein.load();
 const primary=Error('scheduler fence failed'),recovery=Error('recovery fence failed');
 let checkDraws,attempts=0;
 h.app.queue.onSubmittedWorkDone=()=>{
  checkDraws??=pendingDraw(h.app);
  const error=attempts++?recovery:primary;
  if(mode==='throw')throw error;
  if(mode==='reject')return Promise.reject(error);
 };
 const error=await klein.generate(request).catch(e=>e);
 assert.equal(error.gpuRouteHeld,true);
 assert.ok(attempts>=2);
 if(mode!=='missing')assert.ok(error.errors.flatMap(e=>e.errors??[e]).includes(primary),'initiating fence error is retained');
 assert.ok(h.session.snapshot().routes.some(route=>route.routeId===klein.routeId));
 await checkDraws();
 await assert.rejects(klein.destroy(),{gpuRouteHeld:true});
 assert.equal(klein.pipeline.retired,false);
});

for(const [first,discard] of [['throw','throw'],['reject','throw'],['reject','missing']])
test(`public Klein recovers before the next generation: ${first}, discard ${discard}`,async t=>{
 const h=await fixture(t),klein=await publicKlein(h);
 await klein.load();
 const primary=Error('scheduler fence failed'),cleanup=Error('discard fence failed');
 let attempts=0;
 h.app.queue.onSubmittedWorkDone=()=>{
  if(++attempts===1){if(first==='throw')throw primary;return Promise.reject(primary);}
  if(attempts===2){if(discard==='throw')throw cleanup;return undefined;}
  return Promise.resolve();
 };
 const error=await klein.generate(request).catch(e=>e);
 assert.equal(attempts,3);
 assert.ok(error instanceof AggregateError,'both execution and discard must be reported');
 assert.equal(error.errors[0],primary);
 if(discard==='missing')assert.match(error.errors[1].message,/Promise/);
 else assert.equal(error.errors[1],cleanup);
 assert.ok(!error.gpuRouteHeld);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.deepEqual(h.session.snapshot().routes,[]);
 const before=h.submissions.length;
 assert.equal((await klein.generate(request)).rgba[0],1);
 assert.equal(h.submissions.length,before+1);
 await klein.destroy();
});

test('public Klein preserves distinct submission, discard and host rejections exactly once',async t=>{
 const h=await fixture(t),klein=await publicKlein(h);
 await klein.load();
 const failures=['submit','discard','host'].map(name=>Error(name));
 let attempts=0;
 h.app.queue.onSubmittedWorkDone=()=>Promise.reject(failures[attempts++]);
 const error=await klein.generate(request).catch(e=>e);
 assert.equal(error.gpuRouteHeld,true);
 assert.equal(attempts,3);
 const causes=error.errors.flatMap(e=>e.errors??[e]);
 assert.equal(causes.length,failures.length);
 failures.forEach((failure,i)=>assert.equal(causes[i],failure));
 assert.equal(h.app.unsettledRuns().length,1);
 h.app.queue.onSubmittedWorkDone=async()=>{};
 await klein.destroy();
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.deepEqual(h.session.snapshot().routes,[]);
 assert.equal(h.session.snapshot().status,'active');
});

for(const stage of ['eager warmup','lazy warmup','lazy generation'])
test(`private Klein retries real cleanup after held ${stage}`,async()=>{
 const eager=stage==='eager warmup',listeners=new Set(),failure=Error('host fence failed');
 let pipeline,app,failing=false,waits=0,destroyed=0;
 const device={features:new Set(['shader-f16']),lost:new Promise(()=>{}),destroy(){destroyed++;},
  addEventListener(_name,fn){listeners.add(fn);},removeEventListener(_name,fn){listeners.delete(fn);},
  createCommandEncoder:()=>({finish:()=>({})}),queue:{submit(){},async onSubmittedWorkDone(){
   waits++;if(failing)throw failure;
  }}};
 const gpu={requestAdapter:async()=>({features:device.features,limits:{},requestDevice:async()=>device})};
 class Producer extends WarmupProducer{
  constructor(device){super(device,deferred());pipeline=this;}
  afterDispatch(){failing=true;}
 }
 async function run(){
  app=await createKleinApp({gpu,load:eager,Pipeline:Producer});
  if(stage==='lazy generation'){
   pipeline.afterDispatch=null;await app.load();
   pipeline.afterDispatch=()=>{failing=true;};
   return app.generate(request);
  }
  return app.load();
 }
 const held=await run().catch(e=>e);
 assert.equal(held.gpuRouteHeld,true);
 const destroy=eager?held.retryCleanup:app.destroy;
 assert.equal(typeof destroy,'function');
 const before=waits;
 await assert.rejects(destroy(),{gpuRouteHeld:true});
 assert.ok(waits>before,'a failed close must attempt a fresh fence');
 assert.equal(pipeline.retired,false);assert.equal(destroyed,0);assert.equal(listeners.size,1);
 if(app)assert.equal(app.session.snapshot().status,'active');
 failing=false;
 const retry=destroy();assert.equal(destroy(),retry);await retry;await destroy();
 assert.equal(pipeline.retired,true);assert.equal(destroyed,1);assert.equal(listeners.size,0);
 if(app){
  assert.equal(app.session.snapshot().status,'closed');
  assert.equal(app.foreground.snapshot().disposed,true);
 }
});

test('public Klein warmup holds the same borrowed host and pipeline as authoring on settlement failure',async t=>{
 const h=await fixture(t),klein=await publicKlein(h),pipeline=klein.pipeline;
 let checkDraws;
 h.app.queue.onSubmittedWorkDone=()=>{
  if(!h.submissions.length)return Promise.resolve();
  const [upload]=h.app.unsettledRuns();
  assert.match(upload,/^klein-app:/);
  checkDraws??=pendingDraw(h.app,upload);
  return Promise.reject(Error('warmup fence failed'));
 };
 await assert.rejects(klein.load(),{gpuRouteHeld:true});
 await checkDraws();
 assert.equal(h.submissions[0],klein.routeId);
 assert.equal(klein.pipeline,pipeline);
 pipeline.assertUsable();
 assert.ok(pipeline.transformer);
 await assert.rejects(klein.destroy(),{gpuRouteHeld:true});
});

for(const result of [undefined,{then:false}])test(`authoring rejects a non-Promise handback without losing the prior image: ${typeof result}`,async t=>{
 const h=await fixture(t);
 await h.operation.run(request);
 const previous=h.operation.read().results;
 h.pipelines[0].afterDispatch=()=>{h.app.queue.onSubmittedWorkDone=()=>result;};
 await assert.rejects(h.operation.run({...request,seed:2}),{gpuRouteHeld:true});
 assert.deepEqual(h.operation.read().results,previous);
 assert.equal(h.saved.length,1);
 assert.equal(h.app.unsettledRuns().length,1);
});

for(const mode of ['fence','throw','missing','malformed','unregister','spread','projection'])test(`SuperMat seals a failed run while serving pending and later host draws: ${mode}`,async t=>{
 const h=await fixture(t);
 let checkDraws,releases=0,blocked=true;
 const session={...h.session,unregisterRoute(id){
  if(blocked&&mode==='unregister'&&id===materials.routeId)throw Error('model unregister failed');
  return h.session.unregisterRoute(id);
 }};
 const foreground={...h.app,async beginRun(...args){
  const run=await h.app.beginRun(...args);
  if(mode==='projection'){
   const {foregroundOpportunities,withForeground,finish}=run;
   return {foregroundOpportunities,withForeground,finish};
  }
  return mode==='spread'?{...run}:run;
 }};
 const materials=await createSuperMatApp({session,foreground,Adapter:async()=>({release(){releases++;},run(){
  h.app.queue.submit(['model']);
  checkDraws=pendingDraw(h.app);
  if(['fence','spread','projection'].includes(mode))h.app.queue.onSubmittedWorkDone=()=>Promise.reject(Error('fence failed'));
  if(mode==='throw')h.app.queue.onSubmittedWorkDone=()=>{throw Error('fence threw');};
  if(mode==='missing')h.app.queue.onSubmittedWorkDone=()=>undefined;
  if(mode==='malformed')h.app.queue.onSubmittedWorkDone=()=>({then:1});
  return {};
 }})});
 const held=await materials.infer({}).catch(e=>e);
 assert.equal(held.gpuRouteHeld,true);
 await checkDraws();
 const routes=()=>h.session.snapshot().routes.map(route=>route.routeId);
 assert.ok(routes().includes(materials.routeId));
 const failed=await materials.destroy().catch(e=>e);
 assert.equal(releases,0);
 assert.equal(failed.gpuRouteHeld,true);
 assert.ok(failed.errors.includes(held),'the initiating hold is preserved');
 assert.ok(routes().includes(`${materials.routeId}:weights`));
 assert.ok(routes().includes(materials.routeId));
 assert.equal(h.app.unsettledRuns().length,1);
 blocked=false;
 const fence=deferred();h.app.queue.onSubmittedWorkDone=()=>fence.promise;
 const retry=materials.destroy();assert.equal(materials.destroy(),retry);
 await tick();assert.equal(releases,0);
 fence.resolve();await retry;await materials.destroy();
 assert.equal(releases,1);
 assert.deepEqual(routes(),[]);assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.equal(h.session.snapshot().status,'active');
 assert.equal(h.app.foreground.snapshot().disposed,false);
 if(mode==='missing'){
  const next=await publicKlein(h);
  assert.equal((await next.generate(request)).rgba[0],1);
  await next.destroy();
 }
});

test('SuperMat execution error survives a later admission unregister failure even when the model fence succeeds',async t=>{
 const h=await fixture(t),primary=Error('failed execution'),cleanup=Error('failed admission cleanup');
 let blocked=true,drains=0;
 const session={...h.session,async registerRoute(options){
  const route=await h.session.registerRoute(options);
  return options.routeId.endsWith(':admission')?{...route,drain(){drains++;return route.drain();}}:route;
 },unregisterRoute(id){
  if(blocked&&id.endsWith(':admission'))throw cleanup;
  return h.session.unregisterRoute(id);
 }};
 const materials=await createSuperMatApp({session,foreground:h.app,Adapter:async()=>({release(){},run(){throw primary;}})});
 const error=await materials.infer({}).catch(e=>e);
 assert.equal(error.gpuRouteHeld,true);
 assert.deepEqual(error.errors,[primary,cleanup]);
 await assert.rejects(materials.destroy(),{gpuRouteHeld:true});
 assert.ok(h.session.snapshot().routes.some(route=>route.routeId.endsWith(':admission')));
 blocked=false;await materials.destroy();
 assert.deepEqual(h.session.snapshot().routes,[]);
 assert.equal(drains,1,'successful admission drain must not be repeated');
});

async function holdOtherModel(t,h){
 const release=deferred(),entered=deferred();t.after(()=>release.resolve());
 const route=await h.session.registerRoute({routeId:'other-model'});
 const holding=route.enqueue({jobId:'other',execute:async()=>{
  const run=await h.app.beginRun('other',{routeId:'other-model'});entered.resolve();
  try{await release.promise;}finally{await run.finish();}
 }});
 await entered.promise;
 return async()=>{release.resolve();await holding.completion;await route.drain();h.session.unregisterRoute(route.routeId);};
}

test('warm image generation waits for shared admission without claiming the other model frame run',async t=>{
 let now=0;const h=await fixture(t,{clock:()=>now});await h.operation.run(request);
 const release=await holdOtherModel(t,h),before=h.submissions.length;
 const generating=h.operation.run({...request,seed:2}).then(value=>({value}),error=>({error}));
 await tick();const waiting=h.operation.read();now=500;const elapsed=h.operation.timing();
 const owners=h.app.unsettledRuns(),submitted=h.submissions.length;
 await release();const outcome=await generating;
 assert.equal(waiting.status,'queued');assert.equal(waiting.stage,'Waiting for shared GPU');
 assert.equal(elapsed.loadMs,0);assert.equal(elapsed.queuedMs,500);assert.equal(elapsed.generationMs,null);
 assert.deepEqual(owners,['other']);assert.equal(submitted,before);
 assert.equal(outcome.error,undefined);assert.ok(outcome.value);
 assert.equal(h.pipelines.length,1);assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.equal(h.saved[1].provenance.elapsed.queuedMs,500);
 assert.equal(h.saved[1].provenance.elapsed.generationMs,0);
});

test('Stop cancels queued warm generation without waiting for the current model',async t=>{
 const h=await fixture(t);await h.operation.run(request);const release=await holdOtherModel(t,h);
 const before=h.submissions.length;
 let completed=false;const generating=h.operation.run({...request,seed:2}).then(value=>({value}),error=>({error})).then(value=>{completed=true;return value;});
 await tick();const accepted=h.operation.stop();await tick();const stoppedBeforeRelease=completed;
 const owners=h.app.unsettledRuns();await release();const result=await generating;
 assert.equal(accepted,true);assert.equal(stoppedBeforeRelease,true);assert.equal(result.error,undefined);assert.equal(result.value,null);
 assert.deepEqual(owners,['other']);assert.equal(h.submissions.length,before);assert.equal(h.saved.length,1);
 assert.equal(h.operation.read().status,'stopped');
});

test('completed pixels still win private Stop, but external command cancellation prevents saving',async t=>{
 const h=await fixture(t);await h.operation.run(request);
 for(const external of [false,true]){
  const entered=deferred(),release=deferred();t.after(()=>release.resolve());
  h.pipelines[0].afterDispatch=async()=>{entered.resolve();await release.promise;};
  const controller=new AbortController(),before=h.saved.length;
  const generating=h.operation.run({...request,seed:external?3:2,signal:controller.signal});
  await entered.promise;
  if(external)controller.abort();else assert.equal(h.operation.stop(),true);
  release.resolve();const result=await generating;
  assert.equal(h.saved.length,before+(external?0:1));
  assert.equal(result===null,external);assert.deepEqual(h.app.unsettledRuns(),[]);
 }
});

test('default image storage does not hold GPU admission after completed generation',async t=>{
 const saving=deferred(),release=deferred();t.after(()=>release.resolve());
 const h=await fixture(t,{deliver:async()=>{saving.resolve();await release.promise;}});
 const generating=h.operation.run(request);await saving.promise;await tick();
 const owners=h.app.unsettledRuns();
 assert.equal(h.operation.busy(),true,'page save remains busy independently of the GPU');
 release.resolve();await generating;assert.deepEqual(owners,[]);
});

test('caller save keeps its own result while another actual session generation finishes',async t=>{
 const h=await fixture(t),saving=deferred(),release=deferred();t.after(()=>release.resolve());
 const first=h.operation.run({...request,deliver:async(file,provenance)=>{saving.resolve();await release.promise;return {seed:provenance.seed,name:file.name};}});
 await saving.promise;await tick();assert.equal(h.operation.busy(),false);assert.deepEqual(h.app.unsettledRuns(),[]);
 const second=await h.operation.run({...request,seed:2});assert.ok(second);
 release.resolve();assert.equal((await first).seed,1);
 assert.equal(h.pipelines.length,1);assert.deepEqual(h.operation.read().outputs.map(o=>o.provenance.seed),[1]);
});

for(const phase of ['warmup','generation'])test(`authoring retires a held ${phase} and releases the same host for another Klein`,async t=>{
 let failing=phase==='warmup',attempts=0;
 const h=await fixture(t,{settled:async({submitted})=>{
  attempts++;if(submitted&&failing)throw Error('transient queue failure');
 }});
 if(!failing){await h.operation.run(request);failing=true;}
 const held=await h.operation.run({...request,seed:2}).catch(error=>error);
 assert.equal(held.gpuRouteHeld,true);
 const before=attempts;
 await assert.rejects(h.operation.destroy(),{gpuRouteHeld:true});
 assert.ok(attempts>before,'retirement must attempt a new fence');
 const owners=h.app.unsettledRuns();
 assert.equal(owners.length,phase==='warmup'?2:1);
 if(phase==='warmup')assert.match(owners[0],/:load:/);
 assert.equal(owners.at(-1),h.app.foreground.snapshot().activeRun.runId);
 assert.equal(h.pipelines[0].retired,false);
 failing=false;
 await h.operation.destroy();
 assert.equal(h.pipelines[0].retired,true);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.deepEqual(h.session.snapshot().routes,[]);
 assert.deepEqual(h.saved.map(item=>item.provenance.seed),phase==='warmup'?[]:[1]);
 const next=await publicKlein(h);
 assert.equal((await next.generate(request)).rgba[0],1);
 await next.destroy();
});

test('unknown normal-generation settlement retains app ownership and blocks model reuse',async t=>{
 let failing=false;const h=await fixture(t,{settled:async()=>{if(failing)throw Error('normal settlement unavailable');}});
 await h.operation.run(request);failing=true;
 await assert.rejects(h.operation.run({...request,seed:2}),error=>error.gpuRouteHeld===true);
 assert.equal(h.saved.length,1);assert.equal(h.app.unsettledRuns().length,1);
 await assert.rejects(h.operation.run(request),error=>error.gpuRouteHeld===true);
 await assert.rejects(h.operation.destroy(),error=>error.gpuRouteHeld===true);
 assert.equal(h.pipelines[0].retired,false);
});

test('Stop during the final Klein fence cannot dispose the model route or mask a failed settlement',async t=>{
 const entered=deferred(),release=deferred();
 let failing=false;const h=await fixture(t,{settled:async()=>{
  if(failing){entered.resolve();await release.promise;throw Error('normal settlement unavailable');}
 }});
 await h.operation.run(request);
 h.pipelines[0].afterDispatch=()=>{failing=true;};
 const failed=assert.rejects(h.operation.run({...request,seed:2}),error=>error.gpuRouteHeld===true);
 await entered.promise;
 const routeId=h.app.foreground.snapshot().activeRun.routeId;
 const registered=()=>h.session.snapshot().routes.some(route=>route.routeId===routeId);
 const stopped=h.operation.stop(),duringFence=registered();
 release.resolve();await failed;
 assert.equal(stopped,true);
 assert.equal(duringFence,true,'unregistering the runtime can destroy its buffers before the fence');
 assert.equal(registered(),true,'unknown settlement must retain the model route');
 assert.equal(h.saved.length,1);assert.equal(h.app.unsettledRuns().length,1);
 assert.equal(h.operation.read().status,'failed');
});

for(const failCleanup of [false,true])test(`public runner retains the image host after fence failure (admission cleanup ${failCleanup?'fails':'succeeds'})`,async t=>{
 const failure=Error('inference fence unavailable'),cleanup=Error('admission cleanup failed');
 let failing=false;
 const h=await fixture(t,{settled:async()=>{if(failing)throw failure;}});
 await h.operation.run(request);
 const session=failCleanup?{...h.session,unregisterRoute(id){
  if(failing&&id.endsWith(':admission'))throw cleanup;
  return h.session.unregisterRoute(id);
 }}:h.session;
 const materials=await createSuperMatApp({session,foreground:h.app,
  Adapter:async()=>({release(){},run(){failing=true;return {};}})});
 t.after(async()=>{
  failing=false;await materials.destroy();
  assert.deepEqual(h.app.unsettledRuns(),[]);
  assert.ok(!h.session.snapshot().routes.some(route=>route.routeId.startsWith(materials.routeId)));
  const replacement=await h.session.registerRoute({routeId:materials.routeId+':admission'});
  await replacement.drain();h.session.unregisterRoute(replacement.routeId);
 });
 const error=await materials.infer({}).catch(error=>error);
 assert.equal(error.gpuRouteHeld,true);
 assert.deepEqual(error.errors,failCleanup?[failure,cleanup]:[failure]);
 assert.equal(h.app.unsettledRuns().length,1,'only a settled queue permits the host to finish');
 assert.equal(h.app.foreground.snapshot().activeRun.routeId,materials.routeId);
 assert.ok(h.session.snapshot().routes.some(route=>route.routeId===materials.routeId));
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
});

test('authoring warmup waits for shared admission, owns a tracked app run and covers transformer swaps',async(t)=>{
 const h=await fixture(t),release=deferred(),entered=deferred();t.after(()=>release.resolve());
 const host=await h.session.registerRoute({routeId:'other-model'});
 const holding=host.enqueue({jobId:'other',execute:async()=>{const run=await h.app.beginRun('other',{routeId:'other-model'});entered.resolve();await release.promise;await run.finish();}});
 await entered.promise;
 const generating=h.operation.run(request).then(value=>({value}),error=>({error}));
 await h.preparing.promise;await tick();const premature=h.submissions.slice();
 release.resolve();await holding.completion;const outcome=await generating;
 assert.deepEqual(premature,[],'loading warmup must not submit while another model owns admission');
 assert.equal(outcome.error,undefined);
 await h.operation.run({...request,level:'3-bit'});
 assert.equal(h.pipelines.length,1);
 assert.deepEqual(h.submissions.map(id=>id?.endsWith(':warmup')),[true,false,true,false]);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 await host.drain();h.session.unregisterRoute(host.routeId);
});

test('Stop cancels a queued warmup without dispatching or waiting for another model',async(t)=>{
 const h=await fixture(t),release=deferred(),entered=deferred();t.after(()=>release.resolve());
 const host=await h.session.registerRoute({routeId:'other-model'});
 const holding=host.enqueue({jobId:'other',execute:async()=>{const run=await h.app.beginRun('other',{routeId:'other-model'});entered.resolve();await release.promise;await run.finish();}});
 await entered.promise;
 const controller=new AbortController(),generating=h.operation.run({...request,signal:controller.signal}).then(value=>({value}),error=>({error}));
 await h.preparing.promise;await tick();controller.abort();
 const result=await generating;assert.equal(result.error,undefined);assert.equal(result.value,null);
 assert.deepEqual(h.submissions,[]);assert.equal(h.pipelines[0].retired,true);
 assert.deepEqual(h.app.unsettledRuns(),['other']);
 release.resolve();await holding.completion;await host.drain();h.session.unregisterRoute(host.routeId);
});

test('failed warmup settlement holds app ownership and retains model resources across retry and retirement',async(t)=>{
 const h=await fixture(t,{settled:async({submitted})=>{if(submitted)throw Error('queue settlement unavailable');}});
 await assert.rejects(h.operation.run(request),error=>error.gpuRouteHeld===true);
 const [upload]=h.app.unsettledRuns();
 assert.match(upload,/:load:/);
 assert.deepEqual(h.app.unsettledRuns(),[upload,h.app.foreground.snapshot().activeRun.runId]);
 assert.equal(h.pipelines[0].retired,false);
 await assert.rejects(h.operation.run(request),error=>error.gpuRouteHeld===true);
 await assert.rejects(h.operation.destroy(),error=>error.gpuRouteHeld===true);
 assert.equal(h.pipelines.length,1);assert.equal(h.pipelines[0].retired,false);
});

test('warmup body failure settles admission, retires only its producer and permits retry',async(t)=>{
 let fail=true;
 const h=await fixture(t,{afterDispatch:()=>{if(fail)throw Error('warmup fixture failed');}});
 await assert.rejects(h.operation.run(request),/warmup fixture failed/);
 assert.equal(h.pipelines[0].retired,true);assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.deepEqual(h.session.snapshot().routes,[]);
 fail=false;await h.operation.run(request);assert.equal(h.pipelines.length,2);
});

test('Stop during admitted warmup retains ownership until work returns and settlement finishes',async(t)=>{
 const entered=deferred(),release=deferred();t.after(()=>release.resolve());
 const h=await fixture(t,{afterDispatch:async()=>{entered.resolve();await release.promise;}});
 const controller=new AbortController(),generating=h.operation.run({...request,signal:controller.signal});
 await entered.promise;controller.abort();await tick();
 assert.equal(h.operation.busy(),true);assert.equal(h.pipelines[0].retired,false);
 const [upload,warmup]=h.app.unsettledRuns();
 assert.match(upload,/:load:/);assert.equal(warmup,h.app.foreground.snapshot().activeRun.runId);
 assert.deepEqual(h.app.unsettledRuns(),[upload,warmup]);
 release.resolve();assert.equal(await generating,null);
 assert.deepEqual(h.app.unsettledRuns(),[]);assert.equal(h.pipelines[0].retired,true);
});

test('production transformer reload forwards its caller admission to precompile',async(t)=>{
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 globalThis.fetch=async()=>({ok:true,json:async()=>({bundles:{}})});
 let admitted=0;
 const receiver=new KleinPipeline({queue:{}},{cacheWeights:false});
 receiver.createTransformer=()=>({loadBundles:async()=>{},destroy(){}});
 receiver.precompile=async options=>options?.runWarmup?.(async()=>{admitted++;});
 await receiver.loadTransformer('https://fixture.invalid/dit',()=>{},{runWarmup:work=>work()});
 assert.equal(admitted,1);
});

test('authoring retirement retries actual producer cleanup without closing the borrowed app session',async(t)=>{
 let failing=false;
 const h=await fixture(t,{settled:async()=>{if(failing)throw Error('retirement queue unsettled');}});
 await h.operation.run(request);const pipeline=h.pipelines[0];
 failing=true;await assert.rejects(h.operation.destroy(),/retirement queue unsettled/);
 assert.equal(pipeline.destroyed,true);assert.ok(pipeline.transformer);assert.equal(pipeline.retired,false);
 failing=false;await h.operation.destroy();
 assert.equal(pipeline.transformer,null);assert.equal(pipeline.retired,true);
 assert.equal(h.session.snapshot().status,'active');assert.equal(await h.app.session(),h.session);
});

for(const where of ['public','editor'])test('Klein holds its host through the first '+where+' upload, including after warmup',async t=>{
 const entered=deferred(),release=deferred();
 let broken=false;
 const afterLoad=async()=>{entered.resolve();await release.promise;broken=true;throw Error('late upload failure');};
 const h=await fixture(t,{afterLoad,settled:async()=>{if(broken)throw Error('unsettled first load');}});
 const publicApp=where==='public'?await publicKlein(h):null;
 if(publicApp)publicApp.pipeline.afterLoad=afterLoad;
 const loading=publicApp?publicApp.load():h.operation.run(request);
 await entered.promise;
 const during=h.app.unsettledRuns();release.resolve();
 const error=await loading.catch(e=>e);
 assert.equal(during.length,1);
 assert.equal(error.gpuRouteHeld,true);
 assert.deepEqual(h.app.unsettledRuns(),during);
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
 broken=false;
 if(publicApp)await publicApp.destroy();else await h.operation.recoverHeld();
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.equal(h.session.snapshot().status,'active');
});

test('failed editor destruction blocks a new request before allocating output and reports the hold',async t=>{
 let failing=false;
 const h=await fixture(t,{settled:async()=>{if(failing)throw Error('retirement refused');}});
 await h.operation.run(request);
 failing=true;
 const held=await h.operation.destroy().catch(error=>error);
 assert.equal(held.gpuRouteHeld,true);
 const state=h.operation.read();
 assert.equal(state.status,'failed');
 assert.match(state.error,/retirement refused/);
 await assert.rejects(h.operation.run(request),error=>error===held);
 assert.equal(h.operation.read().outputs.length,state.outputs.length);
 failing=false;
 await h.operation.recoverHeld();
 await h.operation.run(request);
 await h.operation.destroy();
});

test('failed load and failed cleanup retain the partial producer for explicit retirement retry',async(t)=>{
 let failing=false;
 const h=await fixture(t,{afterLoad:()=>{failing=true;throw Error('partial load failed');},
  settled:async()=>{if(failing)throw Error('cleanup queue unavailable');}});
 await assert.rejects(h.operation.run(request));const pipeline=h.pipelines[0];
 assert.ok(pipeline.transformer);assert.equal(pipeline.retired,false);
 await assert.rejects(h.operation.destroy(),/cleanup queue unavailable/);
 failing=false;await h.operation.destroy();
 assert.equal(pipeline.transformer,null);assert.equal(pipeline.retired,true);
 assert.equal(h.session.snapshot().status,'active');
});

async function swapping(t,failDownload=false){
 const h=await fixture(t);
 await h.operation.run(request);
 const pipeline=h.pipelines[0], device=pipeline.device;
 pipeline.loadTransformer=KleinPipeline.prototype.loadTransformer;
 pipeline.cacheWeights=false;
 const original=globalThis.fetch,usage=globalThis.GPUBufferUsage;
 t.after(()=>{ globalThis.fetch=original;if(usage===undefined)delete globalThis.GPUBufferUsage; });
 globalThis.GPUBufferUsage??={STORAGE:128,COPY_DST:8};
 const bundle=file=>({file,bytes:4,tensors:[]});
 globalThis.fetch=async url=>{
  if(url.endsWith('manifest.json'))return Response.json({config:{},bundles:{first:bundle('one'),second:bundle('two')}});
  if(url.endsWith('/one')||!failDownload)return new Response(new Uint8Array(4));
  return new Response(null,{status:503});
 };
 return {...h,pipeline,device};
}

test('repeated swaps transfer the fenced transformer to the pipeline and retire each buffer once',async t=>{
 const h=await swapping(t);
 const live=new Set();
 h.device.createBuffer=()=>{
  const buf={destroy(){assert.equal(live.delete(buf),true);}};
  live.add(buf);return buf;
 };
 h.device.queue.writeBuffer=()=>{};
 for(const level of ['3-bit','4-bit']){
  await h.operation.run({...request,level});
  assert.equal(live.size,2);
  assert.equal(h.pipeline.transformer.weightsResident,true);
  assert.deepEqual(h.app.unsettledRuns(),[]);
  assert.deepEqual(h.session.snapshot().routes,[]);
 }
 assert.equal(h.saved.length,3);
 await h.operation.destroy();assert.equal(live.size,0);
});

test('Stop during a transformer upload keeps the buffers and host until the queue settles',async t=>{
 const h=await swapping(t);
 const ctl=new AbortController(),waiting=deferred(),settled=deferred();
 let created=0,released=0;
 h.device.createBuffer=()=>{created++;return {destroy(){released++;}};};
 h.device.queue.writeBuffer=()=>{
  h.device.queue.onSubmittedWorkDone=()=>{waiting.resolve();return settled.promise;};
 };
 const running=h.operation.run({...request,level:'3-bit',signal:ctl.signal});
 await waiting.promise;ctl.abort();await tick();
 assert.equal(created,2);assert.equal(released,0);assert.equal(h.app.unsettledRuns().length,1);
 settled.resolve();assert.equal(await running,null);assert.equal(released,2);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 await h.operation.run(request);assert.equal(h.saved.length,2);
});

test('standalone Klein retries a partial swap only after the original queue settles',async t=>{
 const {device,pipeline}=await swapping(t,true);
 let released=0;
 device.createBuffer=()=>({destroy(){released++;}});
 device.queue.writeBuffer=()=>{};
 const swap=()=>pipeline.loadTransformer('https://fixture.invalid/dit');
 await assert.rejects(swap(),/two: 503/);
 device.queue.onSubmittedWorkDone=async()=>{throw Error('unsettled');};
 await assert.rejects(swap(),/unsettled/);
 assert.equal(released,0);
 device.queue.onSubmittedWorkDone=async()=>{};
 await assert.rejects(swap(),/two: 503/);
 assert.equal(released,1);
 await pipeline.destroy();assert.equal(released,2);
});

for (const failure of ['download', 'write']) test('Klein keeps a partial transformer on the host after a failed '+failure,async t=>{
 const h=await swapping(t,true),{device}=h;
 let writes=0,fenced=false,released=0,canRelease=false;
 device.createBuffer=()=>({destroy(){
  released++;
  if(!canRelease)throw Error('buffer release failed');
 }});
 device.queue.writeBuffer=()=>{
  writes++;
  device.queue.onSubmittedWorkDone=async()=>{if(!fenced)throw Error('swap fence failed');};
  if(failure==='write')throw Error('swap write failed');
 };
 const swap={...request,level:'3-bit'};
 const error=await h.operation.run(swap).catch(e=>e);
 assert.equal(writes,1);
 assert.equal(released,0,'partial upload destroyed before queue completion');
 assert.equal(error.gpuRouteHeld,true);
 assert.match(error.errors[0].message,failure==='write'?/swap write/:/two: 503/);
 assert.match(error.errors[1].message,/swap fence/);
 assert.equal(h.app.unsettledRuns().length,1);
 await assert.rejects(h.operation.run(swap),{gpuRouteHeld:true});
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
 await assert.rejects(h.operation.recoverHeld(),{gpuRouteHeld:true});
 assert.equal(released,0);
 fenced=true;
 await assert.rejects(h.operation.recoverHeld(),/buffer release failed/);
 assert.equal(released,1);
 assert.equal(h.app.unsettledRuns().length,1);
 canRelease=true;
 await h.operation.recoverHeld();
 assert.equal(released,2);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.deepEqual(h.session.snapshot().routes,[]);
 await h.operation.run(request);
 assert.equal(h.saved.length,2);
});

for(const filter of [false,true])test('a stale foreground handle cannot redirect handback; drop callback '+filter,async t=>{
 const h=await fixture(t);
 const stale=await h.app.beginRun('old',{routeId:'earlier'});await stale.finish();
 const foreground={...h.app,async beginRun(id,options){await h.app.beginRun(id,filter?{routeId:options.routeId}:options);return stale;}};
 let runs=0;
 const model=await createSuperMatApp({session:h.session,foreground,Adapter:async()=>({release(){},run(){runs++;}})});
 await assert.rejects(model.infer({cooperative:false}),/foreground run/);
 assert.equal(runs,0);
 assert.deepEqual(h.app.unsettledRuns(),[]);
 assert.equal(h.app.foreground.snapshot().activeRun,null);
 await model.destroy();
});

test('passing the host service directly cannot lose the initial Klein upload',async t=>{
 const h=await fixture(t);
 const app=await createKleinApp({session:h.session,foreground:h.app.foreground,load:false,
   Pipeline:WarmupProducer,pipelineOptions:deferred()});
 const upload=Error('late write'),fence=Error('queue still busy');
 app.pipeline.afterLoad=()=>{h.app.queue.onSubmittedWorkDone=async()=>{throw fence;};throw upload;};
 const error=await app.load().catch(e=>e);
 assert.equal(error.gpuRouteHeld,true);
 assert.deepEqual(error.errors,[upload,fence]);
 assert.equal(h.app.unsettledRuns().length,1);
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
 h.app.queue.onSubmittedWorkDone=async()=>{};
 await app.destroy();assert.deepEqual(h.app.unsettledRuns(),[]);
});

for(const rejectFence of [false,true])test('a stopped transformer swap retains its write error, failed fence '+rejectFence,async t=>{
 const h=await swapping(t),controller=new AbortController();
 const write=Error('bad write'),fence=Error('queue still busy');
 h.device.createBuffer=()=>({destroy(){}});
 h.device.queue.writeBuffer=()=>{
  controller.abort(Error('stop'));
  if(rejectFence)h.device.queue.onSubmittedWorkDone=async()=>{throw fence;};
  throw write;
 };
 const error=await h.operation.run({...request,level:'3-bit',signal:controller.signal}).catch(e=>e);
 assert.equal(h.operation.read().status,'failed');
 assert.equal(error.errors[0].name,'AbortError');
 assert.deepEqual(error.errors.slice(1),rejectFence?[write,fence]:[write]);
 h.app.queue.onSubmittedWorkDone=async()=>{};
 await h.operation.destroy();
 assert.deepEqual(h.app.unsettledRuns(),[]);
});

for(const where of ['public','editor'])test(where+' Klein cleanup can fail after a settled preparation and still block host retirement',async t=>{
 const write=Error('upload'),disposal=Error('dispose');
 let producer,attempts=0;
 const afterLoad=()=>{
  const destroy=producer.destroy.bind(producer);
  producer.destroy=async()=>{if(!attempts++)throw disposal;return destroy();};
  throw write;
 };
 const h=await fixture(t,{afterLoad:()=>{producer=h.pipelines[0];afterLoad();}});
 const app=where==='public'?await publicKlein(h):null;
 if(app){producer=app.pipeline;producer.afterLoad=afterLoad;}
 const error=await (app?app.load():h.operation.run(request)).catch(e=>e);
 assert.deepEqual(error.errors,[write,disposal]);
 assert.equal(h.app.unsettledRuns().length,1);
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
 if(app)await app.destroy();else await h.operation.recoverHeld();
 assert.equal(attempts,2);assert.equal(producer.retired,true);
 assert.deepEqual(h.app.unsettledRuns(),[]);
});

test('a nested warmup can return its run without releasing the still-failing upload',async t=>{
 const h=await fixture(t),app=await publicKlein(h);
 const producer=app.pipeline,destroy=producer.destroy.bind(producer);
 let attempts=0;
 producer.destroy=async()=>{if(!attempts++)throw Error('cleanup refused');return destroy();};
 h.app.queue.onSubmittedWorkDone=async()=>{if(h.submissions.length)throw Error('warmup failed');};
 await assert.rejects(app.load(),{gpuRouteHeld:true});
 h.app.queue.onSubmittedWorkDone=async()=>{};
 await assert.rejects(app.destroy(),/destruction failed/);
 assert.equal(h.app.foreground.snapshot().activeRun,null);
 assert.equal(h.app.unsettledRuns().length,1);
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
 await app.destroy();
 assert.equal(attempts,2);
 assert.deepEqual(h.app.unsettledRuns(),[]);
});

test('a stopped editor swap must report an independent AbortError from the queue',async t=>{
 const h=await swapping(t),controller=new AbortController();
 const fence=new DOMException('independent queue rejection','AbortError');
 h.device.createBuffer=()=>({destroy(){}});
 h.device.queue.writeBuffer=()=>{};
 h.device.queue.onSubmittedWorkDone=async()=>{
  if(!controller.signal.aborted){controller.abort(Error('stop'));throw fence;}
 };
 const error=await h.operation.run({...request,level:'3-bit',signal:controller.signal}).catch(e=>e);
 assert.equal(h.operation.read().status,'failed');
 assert.equal(error.errors[0].name,'AbortError');
 assert.equal(error.errors[1],fence);
 await h.operation.destroy();
});

test('a second service on the same device cannot release the host during a failed fence',async t=>{
 const h=await fixture(t),foreground=kit.createWebGpuForegroundService({device:h.app.device,routeId:'other'});
 const model=await createSuperMatApp({session:h.session,foreground,Adapter:async()=>({release(){},run(){}})});
 h.app.queue.onSubmittedWorkDone=async()=>{throw Error('held');};
 await assert.rejects(model.infer({cooperative:false}),{gpuRouteHeld:true});
 await assert.rejects(h.app.retire(),{gpuRouteHeld:true});
 h.app.queue.onSubmittedWorkDone=async()=>{};
 await model.destroy();
 await foreground.dispose();
 assert.deepEqual(h.app.unsettledRuns(),[]);
});

test('a second failed handback cannot readmit a run before the wrapper succeeds',async t=>{
 const h=await fixture(t);
 let failed=0;
 const foreground={...h.app,async beginRun(...args){
  const run=await h.app.beginRun(...args);
  return {...run,async finish(){
   if(failed++<2)throw Error('handoff failed');
   return run.finish();
  }};
 }};
 const model=await createSuperMatApp({session:h.session,foreground,Adapter:async()=>({release(){},run(){}})});
 await assert.rejects(model.infer({cooperative:false}),{gpuRouteHeld:true});
 await assert.rejects(model.destroy(),{gpuRouteHeld:true});
 assert.ok(h.app.foreground.snapshot().activeRun);
 await model.destroy();
 assert.equal(h.app.foreground.snapshot().activeRun,null);
 assert.deepEqual(h.app.unsettledRuns(),[]);
});

for(const rename of [false,true])for(const fail of [false,true])test(`wrapped inner run, renamed ${rename}, adapter throws ${fail}`,async t=>{
 const h=await fixture(t),service=h.app.foreground,draws=[];
 const draw=requestId=>h.app.requester({requestId,run:service=>{service.submit([requestId]);draws.push(requestId);}}).completion;
 let pending,ran=false;
 const foreground={...service,async beginRun(id,{routeId}){
  const run=await service.beginRun(rename?'wrapped:'+id:id,{routeId});
  pending=draw('pending');
  if(fail)throw Error('forwarding failed');
  return run;
 }};
 const model=await createSuperMatApp({session:h.session,foreground,Adapter:async()=>({release(){},run(){ran=true;}})});
 const result=await model.infer({cooperative:false}).catch(e=>e);
 await model.destroy();
 const later=draw('later');
 await tick();
 assert.deepEqual(draws,['pending','later']);
 for(const receipt of await Promise.all([pending,later]))assert.equal(receipt.submissionCount,1);
 assert.equal(service.snapshot().activeRun,null);
 if(fail)assert.match(result.message,/forwarding failed/);
 assert.equal(ran,!fail);
 await h.app.retire();
});

test('Klein Stop at a real command boundary still means stopped in the editor',async t=>{
 let stop=true;
 const controller=new AbortController();
 const h=await fixture(t,{afterDispatch:async()=>{
  const scheduler=h.pipelines[0].sched;
  if(!scheduler.cooperative||!stop)return;
  stop=false;
  controller.abort();
  await scheduler.boundary('step0',{force:true});
 }});
 assert.equal(await h.operation.run({...request,signal:controller.signal}),null);
 assert.equal(h.operation.read().status,'stopped');
 await h.operation.run(request);
 assert.equal(h.saved.length,1);
});

for(const rename of [false,true])test('a thin foreground adapter never loses the actual acquired handle, rename '+rename,async t=>{
 const h=await fixture(t),service=rename?h.app.foreground:kit.createWebGpuForegroundService({device:h.app.device,routeId:'other'});
 const foreground={device:service.device,queue:service.queue,
  beginRun:(id,{routeId})=>rename?service.beginRun('wrapped:'+id):service.beginRun(id,{routeId})};
 const model=await createSuperMatApp({session:h.session,foreground,Adapter:async()=>({release(){},run(){return 'done';}})});
 await model.infer({cooperative:false});
 assert.equal(service.snapshot().activeRun,null);
 const draw=service.request({requestId:'after',run(){}});
 assert.equal((await draw.completion).status,'completed');
 await model.destroy();
 if(!rename)await service.dispose();
});

test('a stale wrapper cannot invent a run without an acquisition',async t=>{
 const h=await fixture(t);
 const stale=await h.app.beginRun('old',{routeId:'prior'});await stale.finish();
 const foreground={...h.app,async beginRun(){return stale;}};
 let ran=false;
 const model=await createSuperMatApp({session:h.session,foreground,Adapter:async()=>({release(){},run(){ran=true;}})});
 await assert.rejects(model.infer({cooperative:false}),/foreground run/);
 assert.equal(ran,false);
 await model.destroy();
});
