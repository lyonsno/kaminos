// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {createAppGpuHost} from '../src/app-gpu-host.mjs';
import {createWebGpuForegroundService,createWebGpuInferenceSession} from '../webgpu-inference-kit/src/core.js';

function fixture(){
 const submissions=[],device={queue:{submit:b=>submissions.push(b),onSubmittedWorkDone:async()=>{}}},adapter={info:{description:'test-adapter'}};
 const sessions=[];const kit={createWebGpuForegroundService,createWebGpuInferenceSession:async options=>{sessions.push(options);return {device:options.device,queue:options.device.queue,close:async()=>{}};}};
 const installs=[];const owner={setForegroundOpportunityRequester:r=>installs.push(r),foregroundGpuContext:()=>({renderer:'kaminos-app',productFrameOwner:'app',device,queue:device.queue})};
 const host={device,setForegroundServiceActive(){},runForegroundFrame:run=>run()};
 return {device,adapter,kit,sessions,installs,owner,host,submissions};
}

test('host retries only failed managed disposals on a closed borrowed session',async()=>{
 const f=fixture();
 f.device.lost=new Promise(()=>{});
 const app=createAppGpuHost({sharedGpu:{device:f.device},kit:{createWebGpuForegroundService,createWebGpuInferenceSession}});
 const session=await app.session(),route=await session.registerRoute({routeId:'weights'});
 const attempts=[];
 for(const id of ['good','flaky'])route.acquireResource({
  resourceId:id,declaredBytes:4,resource:{},ownership:'managed',dispose(){
   attempts.push(id);
   if(id==='flaky'&&attempts.length===2)throw Error('managed release refused');
  },
 }).release();
 await assert.rejects(app.retire(),/managed release refused/);
 assert.deepEqual(attempts,['good','flaky']);
 await app.retire();await app.retire();
 assert.deepEqual(attempts,['good','flaky','flaky']);
 assert.equal(session.snapshot().residency.invalidation.managedDisposal.failedCount,0);
});

test('one borrowed session and one app foreground service for the page',async()=>{
 const f=fixture();const app=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit:f.kit,frameOwner:()=>f.owner});
 const a=await app.session(),b=await app.session();
 assert.equal(a,b,'the session is created once');assert.equal(f.sessions.length,1);
 assert.equal(f.sessions[0].deviceOwnership,'borrowed');assert.equal(f.sessions[0].device,f.device);
 assert.equal(app.device,f.device);assert.equal(app.queue,f.device.queue);
});

test('a model run is identified by its route and frames go through the one service',async()=>{
 const f=fixture();const app=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit:f.kit,frameOwner:()=>f.owner});
 const run=await app.beginRun('klein:1',{routeId:'flux2-klein'});
 assert.equal(run.routeId,'flux2-klein');assert.equal(typeof run.withForeground,'function');
 assert.equal(f.installs.length,1,'the frame owner gets the app requester');
 await assert.rejects(app.beginRun('sam:1',{routeId:'sam3'}),/already has an active run/,'one model run at a time');
 await run.finish();
 const next=await app.beginRun('sam:1',{routeId:'sam3'});assert.equal(next.routeId,'sam3');await next.finish();
 assert.equal(f.installs.length,1,'the requester is installed once, not per run');
});

test('without a shared device there is no app host',()=>{
 const f=fixture();
 assert.throws(()=>createAppGpuHost({sharedGpu:null,host:f.host,kit:f.kit,frameOwner:()=>f.owner}),/shared GPU device/);
});

test('a model run whose finish rejects is marked as still holding the GPU (a Greenroom lease must not be handed back)',async()=>{
 const f=fixture();
 const failing={...f.kit,createWebGpuForegroundService:options=>{const real=createWebGpuForegroundService(options);
   let failed=0;return {...real,beginRun:async(...args)=>{const run=await real.beginRun(...args);
     return {...run,finish:async()=>{const receipt=await run.finish();if(failed++===0)throw Error('finish receipt clock failed');return receipt;}};}};}};
 const app=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit:failing,frameOwner:()=>f.owner});
 const run=await app.beginRun('u2net:1',{routeId:'u2net.foreground-removal'});
 const error=await run.finish().catch(e=>e);
 assert.match(error.message,/finish receipt clock failed/);assert.equal(error.gpuRouteHeld,true);
 const ok=await app.beginRun('klein:1',{routeId:'flux2-klein'}).catch(e=>e);
 if(ok?.finish){const settled=await ok.finish();assert.ok(!settled?.gpuRouteHeld);}
});

test('the host keeps a ledger of runs whose settlement is unresolved: a settled run leaves it, a rejected finish stays',async()=>{
 const f=fixture();let failNext=true;
 const kit={...f.kit,createWebGpuForegroundService:options=>{const real=createWebGpuForegroundService(options);
   return {...real,beginRun:async(...args)=>{const run=await real.beginRun(...args);
     return {...run,finish:async()=>{const r=await run.finish();if(failNext){failNext=false;throw Error('finish receipt clock failed');}return r;}};}};}};
 const app=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit,frameOwner:()=>f.owner});
 const a=await app.beginRun('u2net:1',{routeId:'u2net.foreground-removal'});assert.deepEqual(app.unsettledRuns(),['u2net:1'],'an active run is unsettled');
 await a.finish().catch(()=>{});assert.deepEqual(app.unsettledRuns(),['u2net:1'],'a rejected finish never settles it');
 const b=await app.beginRun('klein:1',{routeId:'flux2-klein'});await b.finish();
 assert.deepEqual(app.unsettledRuns(),['u2net:1'],'a settled run leaves the ledger');
});


test('retirement closes only an existing borrowed session and rejects later admission',async()=>{
 const f=fixture();let closed=0;f.kit.createWebGpuInferenceSession=async options=>{f.sessions.push(options);return {close(){closed++;}};};
 const app=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit:f.kit,frameOwner:()=>f.owner});
 assert.equal(typeof app.retire,'function','the owner must retire an existing session without creating one');
 await app.retire();assert.equal(f.sessions.length,0);assert.equal(closed,0);
 await assert.rejects(app.activateFrames(),/retir/);await assert.rejects(app.beginRun('late',{routeId:'model'}),/retir/);
 assert.throws(()=>app.session(),/retir/);assert.throws(()=>app.requester({}),/retir/);
 const other=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit:f.kit,frameOwner:()=>f.owner});
 await other.session();await other.retire();await other.retire();assert.equal(f.sessions.length,1);assert.equal(closed,1);
});
test('unsettled admission blocks retirement; failed session close retains it for retry',async()=>{
 const f=fixture();let closes=0;f.kit.createWebGpuInferenceSession=async()=>({close(){if(++closes===1)throw Error('leases still retained');}});
 const app=createAppGpuHost({sharedGpu:{adapter:f.adapter,device:f.device,queue:f.device.queue},host:f.host,kit:f.kit,frameOwner:()=>f.owner});
 assert.equal(typeof app.retire,'function');await app.session();
 const run=await app.beginRun('active',{routeId:'model'});await assert.rejects(app.retire(),/unsettled/);assert.equal(closes,0);
 await run.finish();await assert.rejects(app.retire(),/leases still retained/);
 await assert.rejects(app.activateFrames(),/retir/);await app.retire();assert.equal(closes,2);
});

test('a duplicate run or stale release cannot clear another upload',async()=>{
 const f=fixture(), app=createAppGpuHost({sharedGpu:{device:f.device},host:f.host,kit:f.kit,frameOwner:()=>f.owner});
 const old=app.retainUpload('shared');
 await assert.rejects(app.beginRun('shared',{routeId:'model'}),/duplicate/);
 old();
 const current=app.retainUpload('shared');
 old();
 await assert.rejects(app.retire(),{gpuRouteHeld:true});
 current();
 const first=await app.beginRun('shared',{routeId:'model'});
 await first.finish();
 const next=await app.beginRun('shared',{routeId:'model'});
 await first.finish();
 assert.deepEqual(app.unsettledRuns(),['shared']);
 await next.finish();await app.retire();
});
