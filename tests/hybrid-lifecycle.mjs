// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import {mountDistributedSceneRadiance} from '../src/scene-hybrid-radiance.mjs';
import {fireShadowSceneRoute} from '../src/fire-shadow-scene-settings.mjs';
globalThis.GPUBufferUsage={STORAGE:1,COPY_DST:2,UNIFORM:4,COPY_SRC:8};
globalThis.GPUTextureUsage={STORAGE_BINDING:1,TEXTURE_BINDING:2,COPY_SRC:4};
const passes=[],uploads=[],pipelines=[];
let failPass=null,failSource=null;
const consumedSources=[];
const pipeline={getBindGroupLayout(){return {};}};
const device={limits:{maxUniformBufferBindingSize:65536,maxStorageBufferBindingSize:1e9,maxTextureDimension2D:1024,maxTextureDimension3D:256,maxComputeWorkgroupsPerDimension:65535},
 queue:{writeBuffer(buffer,offset,data){uploads.push([buffer.label,new Float32Array(data)]);},submit(){}},
 createBuffer({label}){return {label,destroy(){}};},createTexture(){return {createView(){return {};},destroy(){}};},
 createShaderModule(){return {};},createComputePipeline(descriptor){pipelines.push(descriptor.label);return pipeline;},createBindGroup({entries}){const source=entries.find(e=>e.binding===5)?.resource?.source;if(source===failSource&&source)throw Error('injected source binding failure');return {source};},
 createCommandEncoder(){return {beginComputePass({label}={}){passes.push(label);if(label===failPass)throw Error('injected preparation failure');return {setPipeline(){},setBindGroup(_,group){if(label==='live distributed flame transport')consumedSources.push(group.source);},dispatchWorkgroups(){},end(){}};},finish(){return {};}};}};
let consume,hostFrame;
const field={source:{status:'encoded',texture:{createView(){return {source:'A'};}},dimensions:[4,8,4],localMax:[1,3,1],generation:1,frame:1}};
const prototype={setSceneMediumSource(){},setSceneSourceFrameConsumer(fn){consume=fn;},setSceneDistributedLightFrame(frame){hostFrame=frame;},sceneVolumeSourceField:()=>field.source};
const renderer={library:new THREE.StandardNodeLibrary(),backend:{get(){return {};}}},scene=new THREE.Scene();
const geometry=new THREE.BoxGeometry(),material=new THREE.MeshStandardMaterial({color:0xaaff88});
const mesh=new THREE.Mesh(geometry,material);mesh.castShadow=true;scene.add(mesh);
const patterns=[],batches=[];
let compileRelease,compileCalls=0,held=false;
const rebuild={hold(value){held=value;},compile(){compileCalls++;return new Promise(resolve=>compileRelease=resolve);}};
const shadowSetups=[];
const mount=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,pointCount:2,createShadow:({filterPattern})=>{
  patterns.push(filterPattern);
  const index=shadowSetups.push(0)-1;
  const visibility=THREE.TSL.Fn(()=>{shadowSetups[index]++;return THREE.TSL.float(1);})();
  return {visibility,render(batch){batches.push(batch);},debugState:()=>({fixture:true}),dispose(){}};
}});
function checkSourceGraph(count){
  // A shared TSL expression can still be expanded once in each control-flow branch.
  const graphRenderer=new THREE.WebGPURenderer({canvas:{width:1,height:1}});
  const builder=graphRenderer.backend.createNodeBuilder(mesh,graphRenderer);
  builder.camera=new THREE.PerspectiveCamera();
  builder.scene=scene;
  builder.context.setupNormal=()=>THREE.TSL.vec3(0,0,1);
  builder.setBuildStage('setup');
  builder.setShaderStage('fragment');
  mesh.material.sceneRadianceNode.build(builder);
  assert.deepEqual(shadowSetups.slice(-count),Array(count).fill(1),'construct one visibility graph per source across sampling modes');
}
assert.equal(typeof mount.setSmokeShadowQuality,'function','live surface lighting must expose independent smoke transport quality');
assert.equal(patterns[0].route,'runtime-arithmetic');assert.equal(patterns[0],patterns[1],'sources must share the same uniform node, not duplicate buffers');
assert.equal(typeof mount.setSurfaceEnabled,'function');
mount.setSurfaceEnabled(false);const offBatches=batches.length;
consume(field);assert.equal(mount.canRender(),true);assert.equal(batches.length,offBatches,'off skips all surface shadow captures');
assert.equal(mount.debugState().capturedPointCount,0);assert.equal(mount.debugState().evaluatedPointCount,0);assert.equal(mount.debugState().frame.pointRegions,null,'off skips point source reduction, not only brightness');
assert(hostFrame,'distributed smoke remains live');assert.throws(()=>mount.readPointRegions(),/disabled/);
const fineTexture=hostFrame.texture,fineBuilds=mount.debugState().geometryBuilds;
field.source.exterior={status:'encoded',texture:device.createTexture(),dimensions:[8,16,8],localMin:[-3,-3,-3],localMax:[3,9,3],generation:1,frame:1};
consume(field);
assert(hostFrame.exterior?.smokeReconstruction,'exterior smoke must receive its own current lighting field');
assert.equal(hostFrame.texture,fineTexture,'adding exterior must preserve fine texture and resolution');
assert.equal(mount.debugState().geometryBuilds,fineBuilds);
assert.deepEqual(hostFrame.exterior.smokeReconstruction.localMax,[3,9,3]);
field.source.exterior=null;consume(field);
assert.equal(hostFrame.exterior,null,'disabled world must remove the camera field');
mount.setSurfaceEnabled(true);
consume(field);assert.equal(mount.canRender(),true);assert.equal(mesh.geometry,geometry,'hybrid must not clone/build surface receivers');
assert(Object.values(mesh.material).some(value=>value?.isNode),'injected live lighting must be visible to Three material refresh, including unchanged surfaces in the GI source pass');
assert.equal(batches[0],batches[1]);
assert.equal(mount.debugState().frame.pointRegions.partition,'spatial');
const twoSourceMaterialKey=mesh.material.customProgramCacheKey();
mount.setPointCount(1);assert.equal(mount.canRender(),false,'changed source layout must await current reduction');consume(field);
assert.notEqual(mesh.material.customProgramCacheKey(),twoSourceMaterialKey,'replacement irradiance graph must invalidate Three shader cache, not only material version');
assert.equal(mount.debugState().pointCount,1);assert.equal(mount.debugState().shadows.length,1);
mount.setPointCount(2);consume(field);assert.equal(mount.debugState().pointCount,2);assert.equal(mount.debugState().shadows.length,2);
mount.setPointCount(4);consume(field);
assert(patterns.slice(-4).every(p=>p===patterns.at(-1)),'all four sources share pattern storage');
assert(batches.slice(-4).every(b=>b===batches.at(-1)),'all four fresh captures share current preparation');
assert.equal(mount.debugState().frame.pointRegions.partition,'spatial','four regions must partition emission, not empty geometric bands');
assert.equal(mount.debugState().shadows.length,4);
mount.setPointSampling('paired');consume(field);
const priorQualityKey=mesh.material.customProgramCacheKey();
assert.equal(typeof mount.setShadowQuality,'function','hybrid consumer must expose lighting quality');
mount.setShadowQuality({resolution:128,blockerSamples:3,filterSamples:8});
assert.equal(mount.canRender(),false,'replacement shadows require a current capture');
consume(field);
assert.equal(mount.debugState().shadowResolution,128);
assert.equal(mount.debugState().blockerSamples,3);
assert.equal(mount.debugState().filterSamples,8);
assert.equal(patterns.at(-1).count,8,'changed quality must rebuild the pattern at its actual tap count');
assert.notEqual(mesh.material.customProgramCacheKey(),priorQualityKey);
const qualityKey=mesh.material.customProgramCacheKey();
mount.setShadowQuality({resolution:128});
assert.equal(mesh.material.customProgramCacheKey(),qualityKey,'unchanged budgets must not rebuild');
for(const quality of [{resolution:0},{resolution:2048},{filterSamples:0},{blockerSamples:1.5}])
  assert.throws(()=>mount.setShadowQuality(quality),/positive integer|device/);
assert.equal(mount.canRender(),true,'invalid quality must leave current resources valid');
assert.equal(mesh.material.customProgramCacheKey(),qualityKey);
mount.setShadowQuality({resolution:256,blockerSamples:9,filterSamples:16});consume(field);
assert.equal(mount.debugState().pointSampling,'paired');
checkSourceGraph(4);
assert.equal(mount.debugState().evaluatedPointCount,2);
assert.equal(mount.debugState().shadows.length,4,'budgeted receiver sampling must retain four current cube captures');
assert.throws(()=>mount.setQuadrature(2,'paired'),/four/);
assert.equal(mount.debugState().pointCount,4,'rejected mode must preserve current source resources');
mount.setPointSampling('all');assert.equal(mount.debugState().evaluatedPointCount,4);
mount.setPointCount(2);consume(field);assert.equal(mount.debugState().pointSampling,'all');
for(const count of [6,8]){mount.setPointCount(count);consume(field);assert.equal(mount.debugState().capturedPointCount,count);assert.equal(mount.debugState().evaluatedPointCount,count);assert.equal(mount.debugState().shadows.length,count);}
mount.setPointCount(8);consume(field);
checkSourceGraph(8);
const budgetKey=mesh.material.customProgramCacheKey(),budgetPipelines=pipelines.length;
for(const budget of [2,4,6,8,0]){
 mount.setPointEvaluationBudget(budget);consume(field);
 assert.equal(mount.debugState().pointEvaluationBudget,budget);
 assert.equal(mount.debugState().capturedPointCount,8,'receiver budget must retain all eight current captures');
 assert.equal(mount.debugState().evaluatedPointCount,budget||8);
 assert.equal(mesh.material.customProgramCacheKey(),budgetKey,'receiver budget is a live uniform edit');
 assert.equal(pipelines.length,budgetPipelines,'receiver budget must not compile another lighting graph');
 assert.equal(fireShadowSceneRoute(mount.debugState()).volume_light_field_hybrid_point_evaluation_budget,String(budget));
}
mount.setPointEvaluationBudget(6);mount.setPointCount(4);consume(field);
assert.equal(mount.debugState().pointEvaluationBudget,6,'retain requested budget when fewer sources exist');
assert.equal(mount.debugState().evaluatedPointCount,4,'effective receiver budget cannot exceed available sources');
assert.throws(()=>mount.setPointEvaluationBudget(-1),/budget/);assert.equal(mount.debugState().pointEvaluationBudget,6);
mount.setPointEvaluationBudget(0);mount.setPointCount(2);consume(field);

assert.throws(()=>mount.setPointCount(0),/point count/);assert.equal(mount.canRender(),true);
assert.equal(geometry.hasAttribute('sceneReceiverIndex'),false);assert.equal(mount.debugState().surfaceReceivers,0);assert.equal(hostFrame.volumeReceivers,16);
const first=mount.debugState();mount.setReceiverSpacing(.8);mount.setSurfaceReconstruction(8);field.source.generation++;field.source.frame++;consume(field);
assert.equal(typeof mount.setShadowComparison,'function','same-scene implementation and grain comparison must be available');
const comparisonKey=mesh.material.customProgramCacheKey(),sourceBefore=field.source;
mount.setShadowComparison({implementation:'legacy',grain:'screen'});
assert.equal(mount.canRender(),false);consume(field);
assert.equal(patterns.at(-1).route,'arithmetic');
assert.equal(patterns.at(-1).reason,'legacy-comparison');
assert.equal(batches.at(-1),undefined,'legacy must prepare each source separately');
assert.equal(mount.debugState().shadowImplementation,'legacy');
assert.equal(mount.debugState().shadowGrain,'screen');
assert.equal(field.source,sourceBefore);assert.equal(mount.debugState().geometryBuilds,first.geometryBuilds);
assert.notEqual(mesh.material.customProgramCacheKey(),comparisonKey);
const grainKey=mesh.material.customProgramCacheKey();
assert.throws(()=>mount.setShadowComparison({grain:'bad'}),/grain/);
assert.throws(()=>mount.setShadowComparison({implementation:'fake'}),/implementation/);
assert.throws(()=>mount.setShadowComparison({worldCellSize:0}),/cell size/);
assert.equal(mesh.material.customProgramCacheKey(),grainKey);
mount.setShadowComparison({implementation:'shared',grain:'world',worldCellSize:.025});consume(field);
assert.equal(patterns.at(-1).route,'runtime-arithmetic');assert(batches.at(-1));
assert.equal(mount.debugState().shadowWorldCellSize,.025);
mount.setShadowComparison({grain:'ordered'});consume(field);
assert.deepEqual(first.frame.smokeReconstruction.dimensions,[2,4,2],'explicit cheap smoke reconstruction must be effective');
assert.equal(mount.debugState().geometryBuilds,first.geometryBuilds,'surface spacing controls must not construct an unused cache');
field.source.worldTransform={translate:[2,-1,4],scale:2};field.source.generation++;consume(field);
assert.equal(mount.debugState().geometryBuilds,1,'source movement reuses world BVH');
assert.equal(passes.filter(p=>p==='reproject world BVH without CPU rebuild').length,3,'fine initial + exterior initial + moved fine');
assert.equal(passes.filter(p=>p==='prepare static smoke interpolation').length,3,'source movement must invalidate dependent smoke geometry');
assert.equal(passes.filter(p=>p==='static kiln visibility preparation').length,3,'source movement must invalidate smoke ray visibility');
assert.equal(uploads.filter(([label])=>label==='surface and smoke receivers').length,2,'separate fine and exterior receivers');
field.source.generation++;assert.equal(mount.canRender(),false,'new generation must not render stale point fields');consume(field);
const pipelineCount=pipelines.length,preparations=passes.filter(p=>p==='static kiln visibility preparation').length;
mount.setEditing(true);
for(let i=1;i<=3;i++){
 mesh.position.x=i*.25;mesh.rotation.y=i*.2;mesh.scale.set(1+i*.1,1,1-i*.1);field.source.generation++;consume(field);
 assert.equal(mount.debugState().geometryBuilds,1,'solid transforms must reuse mesh-local BVHs');
 assert.equal(mount.canRender(),true,'transformed smoke and surface lighting must share the current frame');
}
mount.setEditing(false);
assert.equal(pipelines.length,pipelineCount,'solid transforms must not recreate compute pipelines');
assert.equal(passes.filter(p=>p==='static kiln visibility preparation').length,preparations+3,'every changed pose must refresh smoke visibility');
geometry.attributes.position.needsUpdate=true;consume(field);
assert.equal(mount.debugState().geometryBuilds,2,'actual vertex edits must rebuild local visibility');
mesh.position.x=2;failPass='live distributed flame transport';
assert.throws(()=>consume(field),/injected preparation failure/);assert.equal(mount.canRender(),false);
const failedProjectionCount=passes.filter(p=>p==='reproject world BVH without CPU rebuild').length;
failPass=null;consume(field);
assert.equal(passes.filter(p=>p==='reproject world BVH without CPU rebuild').length,failedProjectionCount+1,'retry must re-encode an abandoned transform');
mesh.position.x=3;failPass='live distributed flame transport';assert.throws(()=>consume(field),/injected/);
mesh.position.x=2;failPass=null;consume(field);const restoredCount=passes.filter(p=>p==='reproject world BVH without CPU rebuild').length;
mesh.position.x=3;consume(field);
assert.equal(passes.filter(p=>p==='reproject world BVH without CPU rebuild').length,restoredCount+1,'returning to a committed pose must discard a different pending transform');
assert.equal(consumedSources.at(-1),'A');
field.source.texture={createView(){return {source:'B'};}};field.source.generation++;failSource='B';
assert.throws(()=>consume(field),/injected source binding failure/);assert.equal(mount.canRender(),false);
failSource=null;consume(field);
assert.equal(consumedSources.at(-1),'B','retry must consume the replacement source, not merely publish its generation');
assert.equal(mount.canRender(),true);
for(const ratio of [1,1.5,3,4,2]){
 field.source.dimensions=[4,4*ratio,4];field.source.localMax=[1,-1+2*ratio,1];field.source.generation++;
 consume(field);assert.equal(mount.canRender(),true,'source aspect changes must replace dependent smoke resources');
 assert.deepEqual(hostFrame.sourceDomain.hi,field.source.localMax);
 assert.deepEqual(hostFrame.smokeReconstruction.coarseDimensions,[2,2*ratio,2]);
 assert.equal(hostFrame.volumeReceivers,8*ratio);
 assert.equal(hostFrame.pointRegions.generation,field.source.generation);
}
const afterAspect=mount.debugState().geometryBuilds;
field.source.dimensions=[8,16,8];field.source.generation++;consume(field);
assert.equal(mount.debugState().geometryBuilds,afterAspect,'same-domain resolution changes reuse visibility and receivers');
mount.setSmokeShadowQuality({steps:8,resolution:4});consume(field);
assert.equal(mount.debugState().frame.smokeShadow.generation,field.source.generation);
assert(passes.includes('live smoke shadow prefix integration'));
mount.setSmokeShadowQuality({mediumResolution:2});consume(field);assert.deepEqual(mount.debugState().frame.smokeShadow.medium.dimensions,[2,4,2]);assert.equal(mount.debugState().smokeShadowMediumResolution,2);assert.equal(mount.debugState().smokeShadowResolution,4);assert.equal(mount.debugState().smokeShadowSteps,8);mount.setSmokeShadowQuality({mediumResolution:0});consume(field);assert.equal(mount.debugState().frame.smokeShadow.medium.mode,'raw');
mount.setSmokeShadowQuality({filter:true});consume(field);
assert.equal(mount.debugState().smokeShadowFilter,true);
assert.equal(mount.debugState().frame.smokeShadow.directionFilter,'angular-tent-transmission');
assert(passes.includes('current smoke directional filter'));
const heldAngle=mount.debugState().smokeShadowFilterAngle;mount.setSmokeShadowQuality({resolution:8});consume(field);assert.equal(mount.debugState().smokeShadowFilterAngle,heldAngle,'map resolution must not change angular blur');
mount.setSmokeShadowQuality({angleDegrees:8.5,tapsPerAxis:5});consume(field);assert.equal(mount.debugState().frame.smokeShadow.angleDegrees,8.5);assert.equal(mount.debugState().frame.smokeShadow.work.filterDirectionsPerPrefix,25);
assert.throws(()=>mount.setSmokeShadowQuality({filter:1}),/boolean/);
mount.setSmokeShadowQuality({filter:false});const unfilteredPasses=passes.length;consume(field);
assert.equal(mount.debugState().frame.smokeShadow.directionFilter,'off');
assert(!passes.slice(unfilteredPasses).includes('current smoke directional filter'));
mount.setSmokeShadowQuality({steps:0});consume(field);
assert.equal(mount.debugState().frame.smokeShadow,null);
mount.setLightGrid(4);consume(field);assert.equal(mount.debugState().volumeGrid,4);assert.equal(mount.debugState().frame.volumeReceivers,128);
assert.throws(()=>mount.setLightGrid(0),/positive/);assert.throws(()=>mount.setLightGrid(99999),/capacity|texture/);assert.equal(mount.debugState().volumeGrid,4);
const priorFrame=hostFrame,priorBuilds=mount.debugState().geometryBuilds;
const bindingLimit=device.limits.maxStorageBufferBindingSize,dispatchLimit=device.limits.maxComputeWorkgroupsPerDimension;
device.limits.maxStorageBufferBindingSize=40000;
assert.throws(()=>mount.setLightGrid(8),/cached first solid distance/,'prepared storage fits but ray cache must be refused before mutation');
assert.equal(mount.debugState().volumeGrid,4);assert.equal(hostFrame,priorFrame);assert.equal(mount.canRender(),true);assert.equal(mount.debugState().geometryBuilds,priorBuilds);
assert.throws(()=>mount.setDirections(96),/cached first solid distance/);assert.equal(mount.debugState().directions,24);assert.equal(mount.canRender(),true);
device.limits.maxStorageBufferBindingSize=bindingLimit;device.limits.maxComputeWorkgroupsPerDimension=4;
assert.throws(()=>mount.setLightGrid(8),/dispatch/);assert.equal(mount.debugState().volumeGrid,4);assert.equal(mount.canRender(),true);
device.limits.maxComputeWorkgroupsPerDimension=dispatchLimit;
mount.setLightGrid(2);consume(field);
mesh.material.color.setHex(0xff0000);mount.dispose();assert.equal(mesh.material.color.getHex(),0xff0000);assert.equal(mesh.geometry,geometry);assert.equal(mount.canRender(),false);assert.equal(hostFrame,null);
const asyncMount=mountDistributedSceneRadiance({renderer,scene,prototype,device,rebuild,volumeGrid:2,smokeRefinement:1,createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})});
consume(field);
asyncMount.setShadowQuality({filterSamples:3});
assert.equal(held,true,'settings rebuild must hold presentation before retiring live bindings');
await Promise.resolve();await Promise.resolve();
assert.equal(compileCalls,1,'quality change must use asynchronous host-pass compilation');
assert.equal(asyncMount.canRender(),false);
asyncMount.setShadowQuality({filterSamples:4});
compileRelease();await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(compileCalls,2,'changes during compile are serialized, never compiled against retired bindings');
assert.equal(held,true);compileRelease();await asyncMount.whenRebuilt();
assert.equal(held,false);consume(field);assert.equal(asyncMount.canRender(),true);
assert.equal(asyncMount.debugState().filterSamples,4);
const compileOriginal=rebuild.compile;
rebuild.compile=async()=>{throw Error('injected pipeline rejection');};
asyncMount.setShadowQuality({filterSamples:5});
await assert.rejects(asyncMount.whenRebuilt(),/injected pipeline rejection/);
assert.equal(held,true,'failed compilation keeps obsolete resources out of submitted frames');
assert.equal(asyncMount.debugState().status,'lighting-compile-failed');
assert.equal(asyncMount.canRender(),false);
rebuild.compile=compileOriginal;
const retry=asyncMount.retryRebuild();
await Promise.resolve();await Promise.resolve();
compileRelease();await retry;consume(field);
assert.equal(held,false);assert.equal(asyncMount.canRender(),true);
asyncMount.dispose();
for(const count of [2,1]){
  let transitioning;
  const saved=[];
  transitioning=mountDistributedSceneRadiance({renderer,scene,prototype,device,rebuild,volumeGrid:2,smokeRefinement:1,pointCount:4,pointSampling:'paired',
    onStatus(){if(transitioning)saved.push(fireShadowSceneRoute(transitioning.debugState()));},
    createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})});
  consume(field);
  const before=compileCalls;
  transitioning.setQuadrature(count,'all');
  assert.equal(held,true);
  await Promise.resolve();await Promise.resolve();
  assert.equal(compileCalls,before+1);
  compileRelease();await transitioning.whenRebuilt();consume(field);
  assert.equal(held,false);assert.equal(transitioning.canRender(),true);
  assert.equal(transitioning.debugState().pointCount,count);
  assert.equal(transitioning.debugState().pointSampling,'all');
  assert.equal(transitioning.debugState().shadows.length,count);
  assert(saved.length>0);assert.doesNotThrow(()=>fireShadowSceneRoute(transitioning.debugState()));
  transitioning.dispose();
}
console.log('hybrid lifecycle and honest rebuild boundaries passed');

// The shared host must own graph replacement as well as asynchronous compile.
let queuedChange;
const queued=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,
 rebuild:{hold(){},prepare(change){queuedChange=change;return new Promise(r=>compileRelease=r);}},
 createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})});
consume(field);const beforeQueuedKey=mesh.material.customProgramCacheKey();
queued.setPointCount(1);await Promise.resolve();await Promise.resolve();
assert.equal(mesh.material.customProgramCacheKey(),beforeQueuedKey,'pending shared compilation retains current flame bindings');
queuedChange();assert.notEqual(mesh.material.customProgramCacheKey(),beforeQueuedKey);
compileRelease();await queued.whenRebuilt();queued.dispose();

// Public retry must resume the failed flame owner as well as shared compilation.
const {createLightingPreparation}=await import('../src/scene-lighting-compile.mjs');
let failShared=true,composed;
const owner=createLightingPreparation({hold(){},compile:async()=>{if(failShared)throw Error('composed pipeline rejection');},
 recover:()=>composed.debugState().status==='lighting-compile-failed'?composed.retryRebuild():undefined});
composed=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,
 rebuild:{hold:owner.setExternalHold,prepare:owner.request},
 createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})});
consume(field);composed.setPointCount(1);
await assert.rejects(composed.whenRebuilt(),/composed pipeline rejection/);
assert.equal(owner.state().held,true);
failShared=false;
await (owner.retry?.()??owner.request());
assert.equal(owner.state().held,false,'public retry must release the failed flame owner hold');
consume(field);assert.equal(composed.canRender(),true,'retry must consume the current source');
composed.dispose();

// Parallel wrong-object check: a TRELLIS surfel object with a loaded GI proxy must succeed in hybrid prepare(field)
// (including localVisibility.snapshot(scene)) and build smoke visibility from the stunt-double proxy rather than
// throwing static-light-dynamic-caster on SurfelChunkMesh (InstancedMesh).
const {createSurfelObject}=await import('../src/trellis-surfels.mjs');
const surfelHolder=new THREE.Group();
const surfelRoot=createSurfelObject(THREE,{
  resolution:16,radiusVoxels:1.5,count:2,
  cells:new Uint32Array([1|(2<<10)|(3<<20),4|(5<<10)|(6<<20)]),
  offsets:new Int8Array(6),normals:new Int8Array([0,0,127,0,0,127]),
  color:new Uint8Array([200,100,50,200,100,50]),metalRough:new Uint8Array([0,200,0,200]),
},{levels:[1]});
surfelHolder.add(surfelRoot);scene.add(surfelHolder);
const surfelProxy=new THREE.Group(),surfelProxyMesh=new THREE.Mesh(new THREE.TetrahedronGeometry(),new THREE.MeshStandardMaterial());
surfelProxy.add(surfelProxyMesh);
globalThis.window={
  kaminosGiProxies:{
    handleFor:r=>r===surfelHolder?{
      state:'loaded',representation:'surfels',proxyRoot:surfelProxy,
      effective:{sha:'1'.repeat(64),faces:4,withinBudget:true},
      error:{reference:{kind:'hero',sha256:'0'.repeat(64)},relative:{p95:0.002}},
      placement:s=>new THREE.Matrix4().copy(s.matrixWorld).invert().multiply(surfelHolder.updateWorldMatrix(true,false)??surfelHolder.matrixWorld),
    }:null,
    registerConsumer(){return ()=>{};},
  },
};
try{
  const surfelMount=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,pointCount:2,createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})});
  field.source.generation++;field.source.frame++;
  consume(field);
  assert.equal(surfelMount.canRender(),true,'hybrid lighting must succeed when a TRELLIS surfel object has a loaded GI proxy');
  assert.equal(surfelMount.debugState().staticTriangles,16,'12 box triangles + 4 tetrahedron GI proxy triangles in smoke visibility');
  surfelMount.dispose();
}finally{
  scene.remove(surfelHolder);
  delete globalThis.window;
}


const paced=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,pointCount:2,surfaceEnabled:false});
try{
 let finish;
 device.queue.onSubmittedWorkDone=()=>new Promise(resolve=>{finish=resolve;});
 consume({...field,domainIdentity:'a'});
 const original=hostFrame;
 assert.equal(original.heldPolicy,'paced-last-solve','the working scene field can survive the handoff to paced lighting');
 paced.configureLiveLighting({enabled:true,intervalMs:1,gain:.6,directions:8,volumeGrid:4,sourceGrid:8});
 paced.setGain(0);paced.setDirections(24);paced.setLightGrid(2);
 assert.equal(hostFrame,original,'scene setting replay cannot blank the previous field');
 assert.equal(paced.liveLightingState().requested.gain,.6,'scene setting replay must not reset an explicit popup gain');
 assert.equal(paced.liveLightingState().requested.directions,8);
 assert.equal(paced.liveLightingState().requested.volumeGrid,4);
 assert.throws(()=>paced.configureLiveLighting({directions:3}),/even/);
 assert.throws(()=>paced.configureLiveLighting({sourceGrid:1.5}),/integer/);
 consume({...field,domainIdentity:'a',source:{...field.source,dimensions:[8,16,8]}});
 assert.equal(paced.liveLightingState().applied.directions,8);
 assert.equal(paced.liveLightingState().applied.volumeGrid,4);
 assert.equal(paced.liveLightingState().applied.sourceGrid,8);
 assert.deepEqual(paced.liveLightingState().applied.sourceDimensions,[8,16,8]);
 assert.equal(hostFrame.volumeReceivers,128);
 assert.equal(paced.liveLightingState().applied.gain,.6);
 assert.equal(hostFrame.heldPolicy,'paced-last-solve');
 assert.equal(hostFrame.domainIdentity,'a');
 const generation=hostFrame.generation,work=passes.length;
 field.source.generation++;
 consume({...field,domainIdentity:'a'});
 assert.equal(passes.length,work,'new frame cannot overlap the outstanding solve');
 assert.equal(hostFrame.generation,generation,'held source retains its provenance');
 paced.configureLiveLighting({enabled:false});
 assert.equal(hostFrame,null,'off detaches the distributed field immediately');
 assert.equal(paced.canRender(),true,'off keeps the host presentable');
 consume({...field,domainIdentity:'a'});
 assert.equal(passes.length,work,'off never submits lighting');
 finish();await new Promise(resolve=>setImmediate(resolve));
 paced.configureLiveLighting({enabled:true,gain:.8});
 consume({...field,domainIdentity:'b',source:{...field.source,dimensions:[8,16,8]}});
 assert.ok(passes.length>work);
 assert.equal(hostFrame.generation,field.source.generation);
 assert.equal(paced.liveLightingState().applied.gain,.8);
 finish();await new Promise(resolve=>setImmediate(resolve));
 const lastGood=hostFrame;
 paced.configureLiveLighting({volumeGrid:6});
 failPass='live distributed flame transport';
 consume({...field,domainIdentity:'b',source:{...field.source,dimensions:[8,16,8]}});
 assert.equal(hostFrame,lastGood,'failed receiver replacement holds last complete field');
 assert.equal(paced.liveLightingState().applied.volumeGrid,4);
 assert.match(paced.liveLightingState().error,/injected/);
 assert.equal(paced.canRender(),true);
 finish();await new Promise(resolve=>setImmediate(resolve));
 failPass=null;
 paced.configureLiveLighting({volumeGrid:6});
 consume({...field,domainIdentity:'b',source:{...field.source,dimensions:[8,16,8]}});
 assert.equal(paced.liveLightingState().applied.volumeGrid,6,'valid edit recovers from a failed replacement');
 finish();await new Promise(resolve=>setImmediate(resolve));
 const priorEdit=hostFrame.appearanceEdit;
 paced.configureLiveLighting(null);
 consume({...field,domainIdentity:'b'});
 assert.equal(paced.liveLightingState().requested,null);
 assert.equal(hostFrame.directions,24,'the restored solve uses Scene quality');
 assert.ok(hostFrame.appearanceEdit>priorEdit,'restoring Scene defaults must refresh held camera-carrier illumination once');
 const restoredEdit=hostFrame.appearanceEdit;
 consume({...field,domainIdentity:'b'});
 assert.equal(hostFrame.appearanceEdit,restoredEdit,'ordinary strict solves do not force refresh on every draw');

}finally{failPass=null;delete device.queue.onSubmittedWorkDone;paced.dispose();}
// Particle Kiln loads with smoke enabled and surface lighting disabled. Its
// saved override arrives after the proxy adapter, before the first field.
{
 const {default:SceneSurfaceLighting}=await import('../src/scene-surface-lighting.mjs');
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera();
 const source=THREE.TSL.pass(scene,camera,{samples:0});
 source.setMRT(THREE.TSL.mrt({output:THREE.TSL.output}));
 const receivers=new SceneSurfaceLighting(source,camera);
 const makeMesh=()=>new THREE.Mesh(geometry,new THREE.MeshStandardMaterial());
 const wall=makeMesh(),proxy=makeMesh(),late=makeMesh(),wallMaterial=wall.material,proxyMaterial=proxy.material;
 scene.add(wall);
 const unregister=receivers.registerProxyRoot(proxy);
 const lamp=mountDistributedSceneRadiance({renderer,scene,prototype,device:{...device,queue:{...device.queue,async onSubmittedWorkDone(){}}},volumeGrid:2,smokeRefinement:1,
  surfaceLighting:receivers,createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})});
 lamp.configureLiveLighting({enabled:true,intervalMs:1,lightSurfaces:false,sourceGrid:4});
 consume(field);
 assert.ok(hostFrame,'the smoke solve must still run');
 assert.equal(receivers.state().mounted,false,'smoke alone must leave the GI attachment layout untouched');
 assert.ok(wall.material===wallMaterial&&proxy.material===proxyMaterial,'unlit scene and proxy keep authored materials');
 const releaseLate=receivers.registerProxyRoot(late);
 assert.equal(receivers.state().materials,0);
 lamp.configureLiveLighting(null);
 consume(field);
 assert.equal(receivers.state().materials,3,'first native lit solve binds both existing and newly registered receivers');
 assert.ok(wall.material!==wallMaterial&&proxy.material!==proxyMaterial);
 const lit=wall.material,key=lit.customProgramCacheKey();
 lamp.setSurfaceEnabled(false);consume(field);
 assert.equal(lamp.debugState().frame.pointRegions,null);
 lamp.setSurfaceEnabled(true);consume(field);
 assert.ok(wall.material===lit);
 assert.equal(lit.customProgramCacheKey(),key,'cycling lighting keeps the prepared graph');
 unregister();releaseLate();assert.ok(proxy.material===proxyMaterial);
 lamp.dispose();assert.equal(receivers.state().materials,0);source.dispose();
}

// The worker can stage a first lit draw without replacing the already owned
// shadow resources. Recheck the final live settings once the hold drains.
{
 const scene=new THREE.Scene(),wall=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial());
 const authored=wall.material;scene.add(wall);
 let staged,compileCount=0,shadows=0,holding=false;
 const lamp=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,
  rebuild:{hold(value){holding=value;},prepare(change){compileCount++;return new Promise(done=>{staged=()=>{change();done();};});}},
  createShadow(){shadows++;return {visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}};}});
 const count=shadows;
 assert.equal(typeof lamp.prepareSurfaceMaterials,'function','worker must be able to stage the actual receiving materials');
 lamp.configureLiveLighting({enabled:true,lightSurfaces:false});lamp.prepareSurfaceMaterials();
 lamp.configureLiveLighting({enabled:false,lightSurfaces:true});lamp.prepareSurfaceMaterials();
 assert.equal(holding,false);
 lamp.configureLiveLighting(null);lamp.prepareSurfaceMaterials();
 assert.equal(holding,true);
 lamp.prepareSurfaceMaterials();
 await Promise.resolve();await Promise.resolve();
 assert.ok(wall.material===authored);
 staged();const prepared=wall.material;
 assert.ok(prepared.sceneRadianceNode);
 await lamp.whenRebuilt();assert.equal(holding,false);
 consume(field);assert.ok(wall.material===prepared);
 lamp.prepareSurfaceMaterials();
 assert.equal(compileCount,1);assert.equal(shadows,count);
 lamp.dispose();
}

// Surface demand can return after a queued graph change ran unlit but
// before its pipelines settled. Do not hand that debt to a live draw.
{
 const scene=new THREE.Scene(),wall=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial());
 const authored=wall.material;scene.add(wall);
 let apply,finish,notify,held=false,shadowCount=0;
 const lamp=mountDistributedSceneRadiance({renderer,scene,prototype,device,volumeGrid:2,smokeRefinement:1,
  rebuild:{hold(value){held=value;},prepare(change){apply=change;return new Promise(resolve=>{finish=resolve;notify('queued');});}},
  createShadow(){shadowCount++;return {visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}};}});
 const demand=lightSurfaces=>{lamp.configureLiveLighting({enabled:true,lightSurfaces});lamp.prepareSurfaceMaterials();};
 const queued=()=>new Promise(resolve=>{notify=resolve;});
 const first=queued();demand(true);
 lamp.setPointCount(2);
 await first;demand(false);apply();
 assert.ok(wall.material===authored);
 assert.equal(lamp.debugState().shadows.length,2);
 const count=shadowCount,second=queued();
 demand(true);finish();
 assert.equal(await Promise.race([second,lamp.whenRebuilt().then(()=>'released')]),'queued','returning demand needs preparation before release');
 assert.equal(held,true);apply();finish();await lamp.whenRebuilt();
 assert.ok(wall.material.sceneRadianceNode);
 assert.equal(shadowCount,count,'catching up on demand must preserve the latest layout');
 assert.equal(held,false);
 await lamp.dispose();
}
