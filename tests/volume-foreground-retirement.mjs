// kaminos-test: node
import {createSceneLifecycle} from '../src/scene-lifecycle.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createAuthoredFlameFeature} from '../src/authored-flame-feature.mjs';
import {createSceneSimulationActivity} from '../src/scene-simulation-activity.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {createWorkingScene} from '../src/working-scene.mjs';
import {giveStateSetters} from './page-state-setters.mjs';
import {createWebGpuForegroundService} from '../webgpu-inference-kit/src/foreground-opportunity.js';

// Execute the production renderer lifecycle against the exact kit service used
// by Generate. GPU encoding is replaced; admission and callback ordering are real.
const source=readFileSync(process.env.KAMINOS_LIFECYCLE_SOURCE || new URL('../src/volume-core.js',import.meta.url),'utf8');
const scheduling=source.slice(source.indexOf('  let foregroundRequester = null;'),source.indexOf('  function invalidateRaymarchReadouts('));
const activation=source.slice(source.indexOf('    async setActive(active) {'),source.indexOf('    setForegroundOpportunityRequester,'));
const disposal=source.slice(source.lastIndexOf('\n    async dispose() {')>=0 ? source.lastIndexOf('\n    async dispose() {') : source.lastIndexOf('\n    dispose() {'),source.lastIndexOf('\n  };'));
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function fixture({gate=null,failure=null,frameScheduleOwner='runtime'}={}){
 const submissions=[],scheduled=new Map(),events=[],destroyed=[];let nextRaf=0;
 const device={queue:{submit:commands=>submissions.push(...commands)}};
 const service=createWebGpuForegroundService({routeId:'retirement-test',device,queue:device.queue});
 const run=await service.beginRun('image-generation');
 const scope={state:{active:true,frameCount:0,simStepCount:0,error:null},device,raf:0,gpuInitialized:true,frameScheduleOwner,
  controlsSnapshot:{worldSmoke:'off'},productFrameOwner:'prototype',capturePaused:false,
  boundarySplatRequested:()=>false,browserResidualCanApply:()=>false,
  ensureGpu:async()=>{},ensureBrowserResidualModel:async()=>{},invalidateRaymarchReadouts:()=>{},
  requestAnimationFrame:fn=>{scheduled.set(++nextRaf,fn);return nextRaf;},cancelAnimationFrame:id=>scheduled.delete(id),
  surface:{setActive(){},dispose:()=>destroyed.push('canvas')},canvas:{classList:{add(){},remove(){}},remove:()=>destroyed.push('canvas')},emitStatus:event=>events.push(event),performance};
 for(const name of ['particleTimings','particleAcquisitionTarget','integralReconstruction','splitIntegral','opticalParticles','particleTelemetryCanvas','domainRemapper','worldRenderField','distributedBindings','worldOpticalFallback','worldRenderUniform','rayAllocationHistory','sceneTransportConsumer','sceneTransport','rayStepTelemetry','scenePointBindings','persistentSparseCohortGpuState','fourArmHeldStateRuntimeState','fourArmHeldStateResidualGrid','frameTexture','rayStartNoiseTexture','ordinarySceneDepthFallback','boundarySplatHdrTexture','boundarySplatOpticalTexture','fourArmHeldStateLinearTexture','fourArmHeldStateResidualTexture','fourArmHeldStateResidualParamsBuffer','browserResidualFeatureTexture','externalEmitterBuffer','analyticEmitterInjectionUniformBuffer','volumePresentationControlsBuffer','boundarySplatCameraBuffer'])scope[name]=null;
 scope.frameTexture={destroy:()=>destroyed.push('frameTexture')};
 scope.clearBoundarySplatLiveUnionCoefficientOverlay=()=>{};
 scope.destroyLiquidFireContactConsumer=()=>destroyed.push('liquidContact');
 scope.destroyFluidState=()=>destroyed.push('fluid');
 scope.renderOrdinaryFrame=(_,ctx)=>{
  if(failure)throw Error(failure);
  assert.equal(scope.state.active,true,'an admitted frame retains its active renderer');
  ctx.submit(['frame']);scope.state.frameCount++;scope.state.simStepCount++;
  return {status:'submitted'};
 };
 vm.createContext(scope);
 vm.runInContext(scheduling+'\nglobalThis.api={'+activation+disposal+'isActive:()=>state.active,setForegroundOpportunityRequester,setSceneLightingRebuildPending,render,drain:()=>foregroundDrain};',scope);
 if(frameScheduleOwner==='runtime')scope.api.setForegroundOpportunityRequester(request=>service.request({...request,async run(ctx){
  if(gate){gate.entered.resolve();await gate.release.promise;}
  return request.run(ctx);
 }}));
 let boundary=0;
 return {scope,api:scope.api,submissions,scheduled,events,destroyed,request:options=>service.request(options),
  boundary:()=>run.foregroundOpportunities.serviceAtBoundary({invocationId:'image-generation',boundaryId:'boundary-'+(++boundary),dutyId:'denoise-'+boundary,phase:'denoise',position:'before-encode'}),
  async close(){await run.finish().catch(()=>{});try{await service.dispose();}catch{}}
 };
}

test('host-scheduled ordinary flame draws inside the actual shared foreground service',async()=>{
 const f=await fixture({frameScheduleOwner:'host'});try{
  assert.throws(()=>f.api.setForegroundOpportunityRequester(()=>{}),/host-scheduled-volume/);
  const frame=f.request({requestId:'host-frame',run:service=>f.api.renderSharedFrame({now:17,service})});
  assert.deepEqual((await f.boundary()).failures,[]);
  assert.equal((await frame.completion).result.status,'submitted');
  assert.deepEqual(f.submissions,['frame']);assert.equal(f.scope.state.frameCount,1);assert.equal(f.scheduled.size,0);
  assert.throws(()=>f.api.renderSharedFrame({now:18,service:{device:{},queue:f.scope.device.queue,submit(){}}}),/shared-frame-device-queue/);
  await f.api.setSceneLightingRebuildPending(true);
  assert.equal(f.api.renderSharedFrame({now:19}).reason,'lighting-rebuild');
  assert.equal(f.scope.state.frameCount,1);
 }finally{await f.close();}
});

for(const when of ['before-admission','queued'])test('retire '+when+' without aborting the model boundary',async()=>{
 const f=await fixture();try{
  f.api.render(0);if(when==='queued')await turn();
  const stopped=f.api.setActive(false);await turn();
  const boundary=await f.boundary();
  assert.deepEqual(boundary.failures,[],'hiding the kiln must not fail image generation');
  await stopped;await f.api.drain();
  assert.deepEqual(f.submissions,['frame']);assert.equal(f.scope.state.active,false);
  assert.equal(f.scope.state.error,null);assert.equal(f.scheduled.size,0,'retirement cannot schedule another frame');
  assert.deepEqual((await f.boundary()).failures,[],'later model duties remain usable');
  await f.api.setActive(true);assert.equal(f.scheduled.size,1);
  const [id,callback]=f.scheduled.entries().next().value;f.scheduled.delete(id);callback(1);await turn();
  await f.boundary();await f.api.drain();assert.equal(f.submissions.length,2,'the same renderer can resume');
 }finally{await f.close();}
});

test('retirement drains a callback already admitted by the host',async()=>{
 const gate={entered:deferred(),release:deferred()},f=await fixture({gate});try{
  f.api.render(0);await turn();const boundary=f.boundary();await gate.entered.promise;
  let stopped=false;const retirement=f.api.setActive(false).then(()=>stopped=true);
  await turn();assert.equal(stopped,false,'resource retirement waits for admitted host work');
  gate.release.resolve();assert.deepEqual((await boundary).failures,[]);await retirement;
  assert.equal(f.scope.state.active,false);assert.equal(f.scope.state.error,null);assert.deepEqual(f.submissions,['frame']);
 }finally{gate.release.resolve();await f.close();}
});

test('retirement does not suppress a real render failure',async()=>{
 const f=await fixture({failure:'render sentinel'});try{
  f.api.render(0);await turn();const retirement=f.api.setActive(false);
  const boundary=await f.boundary();await retirement;
  assert.equal(boundary.failures.length,1);assert.match(boundary.failures[0].failure.error.message,/render sentinel/);
  assert.match(f.scope.state.error,/failed-before-submission/);assert.equal(f.submissions.length,0);
 }finally{await f.close();}
});

test('dispose keeps GPU resources alive until queued foreground work settles',async()=>{
 const f=await fixture();try{
  f.api.render(0);await turn();const disposed=f.api.dispose();await turn();
  assert.deepEqual(f.destroyed,[],'a queued frame still owns the renderer resources');
  assert.deepEqual((await f.boundary()).failures,[]);await disposed;
  assert.deepEqual(f.submissions,['frame']);assert.equal(f.scope.state.active,false);
  assert.deepEqual(f.destroyed,['frameTexture','liquidContact','fluid','canvas']);
  assert.equal(f.scheduled.size,0);
 }finally{await f.close();}
});

for(const changes of [[false,true],[true,false,true],[false,true,false]])test('visibility reconciles '+changes.join(' → ')+' while a frame is queued',async()=>{
 const f=await fixture();try{
  let wanted=true;
  const sync=createSceneSimulationActivity({prototype:()=>f.api,wanted:()=>wanted});
  f.api.render(0);await turn();
  const requests=[];
  for(const active of changes){wanted=active;requests.push(sync());await turn();}
  assert.deepEqual((await f.boundary()).failures,[]);
  await Promise.all(requests);
  assert.equal(f.api.isActive(),wanted,'the latest visibility request must survive the earlier retirement');
  assert.equal(f.scope.state.error,null);
  if(wanted){
   const [id,callback]=f.scheduled.entries().next().value;f.scheduled.delete(id);callback(1);await turn();
   await f.boundary();await f.api.drain();assert.equal(f.submissions.length,2,'visible frames continue');
  }else assert.equal(f.scheduled.size,0);
 }finally{await f.close();}
});

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
function authoredField(f){
 const initial={composition:{schema:'test'},sourcePresent:true,settings:{id:'old'},route:{volume_light_field:'1'}};
 const context={URL,URLSearchParams,structuredClone,burnerGraphWriting:false,
  location:{href:'http://localhost/#volume_light_field=1'},history:{state:null,replaceState(_,__,url){context.location.href=String(url);}},
  writes:[],activeSceneComposition:initial.composition,authoredFlamePresent:true,settings:initial.settings,workingScene:createWorkingScene(),
  volumePrototype:{...f.api,setSceneCompositionPresentation(){assert.equal(f.api.isActive(),false,'pause before changing scene presentation');}},
  firstFlameFieldState:()=>({composition:context.activeSceneComposition,sourcePresent:context.authoredFlamePresent,settings:context.settings,
   route:Object.fromEntries(new URL(context.location.href).hash.slice(1)?new URLSearchParams(new URL(context.location.href).hash.slice(1)):[])}),
  writeFlameSettingsState(value){context.writes.push(value.id);assert.equal(context.burnerGraphWriting,true,'selection changes remain inside their edit');if(value.id==='bad')throw Error('settings rejected');context.settings=value;},
  isSceneItemVisible:()=>true,syncAuthoredFireActivity:async()=>{},
  ensureAuthoredFlameEmitter(){},renderSceneObjectList(){},refreshRenderingControls(){},flameInspector:null,
  fireLightFieldRouteParams:()=>new URLSearchParams(),window:{},syncSceneRadianceRoute:async()=>{}};
 context.flameFeature=createAuthoredFlameFeature({runtime:()=>context.volumePrototype,visible:()=>true,composed:()=>!!context.activeSceneComposition});
 const start=html.indexOf('function writeFirstFlameFieldState('),end=html.indexOf('async function addFirstFlameField',start);
 vm.createContext(giveStateSetters(context));vm.runInContext(html.slice(start,end),context);
 const edits=createSceneEdits({read(){},write(){}});
 edits.register('@first-flame-field',{read:context.firstFlameFieldState,write:context.writeFirstFlameFieldState,check:value=>value});
 return {context,edits,initial};
}

test('registered flame edits and undo retain queued inputs until retirement settles',async()=>{
 const f=await fixture();try{
  const {context,edits,initial}=authoredField(f);
  const next={composition:{schema:'test',name:'next'},sourcePresent:true,settings:{id:'next'},route:{volume_light_field:'1',volume_collision:'off'}};
  for(const action of ['apply','undo']){
   const before=structuredClone(context.firstFlameFieldState()),writeCount=context.writes.length;
   f.api.render(0);await turn();
   const operation=Promise.resolve().then(()=>action==='apply'?edits.applySettled('@first-flame-field',next):edits.undo());
   const settled=operation.then(()=>null,error=>error);await turn();
   assert.deepEqual(context.firstFlameFieldState(),before,'pending frame inputs cannot be rewritten');
   assert.equal(context.writes.length,writeCount,'no temporary mutation while the admitted frame owns the inputs');
   assert.equal(context.burnerGraphWriting,false,'waiting must not block unrelated selection');
   assert.deepEqual((await f.boundary()).failures,[]);
   assert.equal(await settled,null,'the registered writer and history operation must complete');
   assert.deepEqual(structuredClone(context.firstFlameFieldState()),action==='apply'?next:initial);
   assert.equal(f.api.isActive(),true);assert.equal(context.burnerGraphWriting,false);
  }
  assert.equal(edits.state().undoCount,0);assert.equal(edits.state().redoCount,1);
 }finally{await f.close();}
});

test('failed flame edit restores authored state and releases its selection guard',async()=>{
 const f=await fixture();try{
  const {context,edits,initial}=authoredField(f);
  f.api.render(0);await turn();
  const operation=edits.applySettled('@first-flame-field',{...initial,settings:{id:'bad'}});
  const settled=operation.then(()=>null,error=>error);await turn();
  assert.deepEqual((await f.boundary()).failures,[]);
  assert.match((await settled).message,/settings rejected/);
  assert.deepEqual(structuredClone(context.firstFlameFieldState()),initial);
  assert.equal(context.burnerGraphWriting,false);assert.equal(f.api.isActive(),true);
  assert.equal(edits.state().undoCount,0);assert.equal(edits.state().active,null);
 }finally{await f.close();}
});

test('withdrawn activation cannot resurrect the retained flame after GPU acquisition',async()=>{
 const f=await fixture(),gate=deferred();
 try{
  await f.api.setActive(false);
  f.scope.ensureGpu=()=>gate.promise;
  const feature=createAuthoredFlameFeature({runtime:()=>f.api,visible:()=>true,composed:()=>true});
  const activating=feature.setActive(true);
  const clearing=feature.clear();
  await clearing;gate.resolve();await activating;
  assert.equal(f.api.isActive(),false);assert.equal(f.scheduled.size,0);
  assert.equal(f.events.filter(event=>event.phase==='active').length,0,'obsolete acquisition must never publish activation');
 }finally{gate.resolve();await f.close();}
});

test('scene replacement retains render inputs until admitted foreground work finishes',async()=>{
 const f=await fixture();
 try{
  const scene=createWorkingScene(),object={},destroyed=[];
  scene.put({id:'old',type:'glb',object});
  const lifecycle=createSceneLifecycle({scene,roots:{detach(){},dispose:o=>destroyed.push(o)},records:{},groups:{},selection:{},
   context:{retire:()=>f.api.setActive(false)}});
  f.api.render(0);await turn();
  const clearing=lifecycle.clear();await turn();
  assert.deepEqual(destroyed,[],'scene resources remain alive while the admitted frame is queued');
  assert.deepEqual((await f.boundary()).failures,[]);
  await clearing;assert.deepEqual(destroyed,[object]);
 }finally{await f.close();}
});

test('dispose keeps the world geometry buffer alive through fluid cleanup',async()=>{
 const f=await fixture();try{
  let destroyed=false,writes=0;
  f.scope.worldRenderUniform={destroy(){destroyed=true;}};
  f.scope.device.queue.writeBuffer=buffer=>{assert.equal(destroyed,false,'fluid cleanup writes world geometry before its buffer is destroyed');assert.equal(buffer,f.scope.worldRenderUniform);writes++;};
  for(const key of ['fineVelocity','worldSmoke','worldSolidProducer'])f.scope[key]=null;
  f.scope.simulationVariants=new Map();
  f.scope.retireIntermediateFlow=()=>{};
  // Execute the production cleanup prefix containing the world-geometry write;
  // later fluid allocations are irrelevant to this lifetime invariant.
  const start=source.indexOf('  function destroyFluidState('),end=source.indexOf('    separatedPressure?.destroy();',start);
  vm.runInContext(source.slice(start,end)+'}',f.scope);
  await f.api.dispose();assert.equal(writes,1);assert.equal(destroyed,true);
 }finally{await f.close();}
});

test('device loss retires immediately even with a queued model frame',async()=>{
 const f=await fixture();try{
  f.api.render(0);await turn();
  assert.equal(typeof f.api.retireLostDevice,'function','lost devices need retirement independent of a model drain');
  f.api.retireLostDevice();await f.api.setActive(false);
  assert.equal(f.api.isActive(),false);assert.equal(f.scheduled.size,0);
  await assert.rejects(f.api.setActive(true),/retired/);
  await f.boundary();assert.deepEqual(f.submissions,[]);
 }finally{await f.close();}
});
