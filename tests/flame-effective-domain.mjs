// kaminos-test: node
import {integralReconstructionSettings} from '../src/volume-integral-reconstruction.mjs';
import {reconstructionSourceChanges} from '../src/volume-reconstruction-pause.mjs';
import {rayHistorySettings} from '../src/volume-history-allocation.mjs';
import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
import {primaryAuthoredFlameSource} from '../src/page/flame.mjs';
import {publishStage} from '../src/workbench-state/stage.mjs';
import {resolveAmbientBoundary} from '../src/volume-ambient-boundary.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import{readFileSync}from'node:fs';
import{flamePoseInDomain,flamePoseToDomain,normalizeFlameEmitterPose,immersedControlsForFlamePose,flameDomainTranslationForAcceptedPose,effectiveFlameDomainControls}from'../src/scene-flame-emitter.mjs';
import{buildSceneDocument,planSceneRestore}from'../src/scene-persistence-core.js';
import{applyVolumeEmitterFamilyRuntime}from'../src/volume-emitter-runtime.mjs';
import{gridTuningPlan}from'../src/volume-grid-tuning.mjs';
import{resolveWorldCalibration}from'../src/volume-world-calibration.mjs';
import{resolvePressureSolverConfig,resolveVelocityStaggeringConfig,resolveGridHeight,gridShapeAdmission,resolveImmersedSourceConfig,resolveDisplayReconstruction}from'../src/volume-core.js';
// The page writes this state through the flame module's setters; in this context they write the context's own.
const flameSetters='function setFlameEmitterPose(value){flameEmitterPose=value;}';
const html=readFileSync(process.env.KAMINOS_HEIGHT_PAGE_SOURCE||new URL('../index.html',import.meta.url),'utf8'),grab=name=>{const at=html.indexOf(`function ${name}(`);return html.slice(at,html.indexOf('\n}',at)+2);};
// The flame module reads the scene from the stage; it follows whichever fixture is running.
let page;publishStage({workingScene:{get objects(){return page.workingScene.objects;}}});
const pose=y=>({position:[0,y,0],rotation:[0,0,0],scale:[1,1,1]});
test('effective height admits the added rows and excludes removed rows through editor and immersed mapping',()=>{
 for(const [ratio,y,inside]of[[3,4,true],[1,2,false]]){
  const shape={resolution:64,gridHeightRatio:ratio},t=[.5,-.3,.2],s=1.5,p={...pose(y),position:[t[0],t[1]+y*s,t[2]]};
  assert.equal(flamePoseInDomain(p,t,s,shape),inside);
  const local=flamePoseToDomain(p,t,s);
  if(inside){assert.equal(immersedControlsForFlamePose({...shape,immersedRadius:.2},local,true).immersedCentreY,y);assert.deepEqual(flameDomainTranslationForAcceptedPose(p,t,{scale:s,shape}),t);}
  else assert.throws(()=>immersedControlsForFlamePose({...shape,immersedRadius:.2},local,true),/outside/);
  const calls=[],context={primaryAuthoredFlameSource,sceneObjects:[],FLAME_EMITTER_TYPE:'flame-emitter',FLAME_EMITTER_ID:'flame-emitter',projectAuthoredFlameSourceControls(){},syncAuthoredFlameSources(){},normalizeFlameEmitterPose,flamePoseInDomain,effectiveFlameDomainControls,volumePrototype:null,readVolumeControls:()=>shape,flameEmitterInjectionSuspended:false,authoredFlamePresent:true,flameDomainTranslation:t,flameDomainScale:s,window:{__kaminosVolumeEmitterReceipt:{effective:{family:'ring'}}},applyFlameEmitterPose:(p,o)=>calls.push(o.sourceEnabled),ensureAuthoredFlameEmitter(){},setInfo(){},renderSceneObjectList(){}};
  page=sceneContext(context);vm.runInContext(flameSetters+grab('writeAuthoredFlameEmitterPose'),context);context.writeAuthoredFlameEmitterPose(p);assert.equal(calls.at(-1),inside);
 }
});
test('following domain height is preserved through save and restore without recentering a legal tall source',()=>{
 const settings={domControls:{'volume-resolution':{value:64},'volume-grid-height-ratio':{value:3}},rendererControls:{},presentationControls:{}},composition={schema:'kaminos.stationary-flame-composition.v1',flame:{presetId:'vsp-'+'a'.repeat(64),stationary:true},lightGainStops:0,route:{volume_light_field:'1'}};
 const doc=buildSceneDocument({objects:[{id:'flame-emitter',type:'flame-emitter',source:'kaminos:analytic-flame',transform:pose(4)}],fireSettings:settings,composition,flameDomainTranslation:[0,0,0],flameDomainFollowSource:true});
 assert.deepEqual(planSceneRestore(doc).flameDomainTranslation,[0,0,0]);
 doc.objects.find(o=>o.type==='simulation-domain').simulation.settings['volume-grid-height-ratio'].value=1;
 assert.throws(()=>planSceneRestore(doc),/outside/);
});
test('voxel readout names the effective grid through preview, refused requests and missing identity',()=>{
 const input={},status={textContent:''},output={textContent:''},shape={simGridDimensions:[64,160,64]},context={document:{getElementById:id=>id==='kiln-collision-enabled'?input:id==='kiln-collision-status'?status:id==='kiln-voxel-resolution'?output:{value:'96'}},sceneObjects:[],isAuthoredKilnCollisionRoute:()=>true,syncCollisionVoxelView(){},volumePrototype:{debugState:()=>shape},window:{__kaminosVolumeGridPreview:{dimensions:[96,288,96]}}};
 sceneContext(context);vm.runInContext(grab('syncKilnCollisionControl'),context);context.syncKilnCollisionControl();assert.match(output.textContent,/64×160×64/);shape.simGridDimensions=[64,128,64];context.syncKilnCollisionControl();assert.match(output.textContent,/64×128×64/);delete shape.simGridDimensions;context.syncKilnCollisionControl();assert.match(output.textContent,/await|unavailable|unverified/i);
});

test('confirmed shape updates reevaluate an immersed source instead of retaining a stale suspension',()=>{
 const at=html.indexOf('  function applyVolumeEmitterFamilyRuntimeToCockpit('),end=html.indexOf('  applyFlameEmitterPose =',at),calls=[];
 const controls={resolution:64,gridHeightRatio:3,emitterSourceLaw:'immersed-source'},fields=new Map();
 const context={primaryAuthoredFlameSource,isSceneItemVisible:()=>true,performance,structuredClone,flamePoseInDomain,flamePoseToDomain,effectiveFlameDomainControls,flameEmitterPose:pose(4),flameDomainTranslation:[0,0,0],flameDomainScale:1,flameEmitterInjectionSuspended:true,authoredFlamePresent:true,routeExternalEmitters:null,volumeEmitterRuntimeFrame:0,volumePrototype:{debugState:()=>({frameCount:1})},document:{getElementById:id=>{if(id==='emitter-assay-family')return{value:'ring'};if(!fields.has(id))fields.set(id,{id,value:'0',textContent:''});return fields.get(id);}},emitterCompilerControls:x=>x,applyVolumeEmitterFamilyRuntime:request=>{calls.push(request.sourceEnabled);return {requested:{immersedControls:immersedControlsForFlamePose(request.controls,request.emitterPose,request.sourceEnabled)},effective:{family:'ring'}};},window:{},setVolumeControlValue(id,v){fields.get(id).value=String(v);},renderVolumeEmitterReceipt(){},syncAuthoredFlameSources(){},ensureAuthoredFlameEmitter(){}};
 context.sceneObjects=[];context.FLAME_EMITTER_TYPE='flame-emitter';context.FLAME_EMITTER_ID='flame-emitter';page=sceneContext(context);vm.runInContext(flameSetters+html.slice(at,end),context);context.applyVolumeEmitterFamilyRuntimeToCockpit(controls);assert.equal(calls.at(-1),true);assert.equal(context.flameEmitterInjectionSuspended,false);
 context.applyVolumeEmitterFamilyRuntimeToCockpit({...controls,gridHeightRatio:1});assert.equal(calls.at(-1),false);assert.equal(context.flameEmitterInjectionSuspended,true);assert.deepEqual(context.flameEmitterPose.position,[0,4,0]);
});
test('the actual cockpit and core admission prefix keep a source suspended after a refused grid request',()=>{
 const requested={resolution:96,gridHeightRatio:4,emitterSourceLaw:'immersed-source',immersedRadius:.2,immersedSpeed:.1,immersedFuel:.7,immersedTemperature:1,pressureSolver:'converged-open-top',projection:1,advectionScheme:'maccormack',commonGasTransport:true};
 const limits={maxStorageBufferBindingSize:128*1024*1024,maxBufferSize:256*1024*1024,maxTextureDimension3D:2048};
 const core=readFileSync(new URL('../src/volume-core.js',import.meta.url),'utf8'),at=core.indexOf('    setControls(next) {'),end=core.indexOf('      const sourceStateResetNeeded',at),prefix=core.slice(at+'    setControls(next) {'.length,end);
 const backend={resolveAmbientBoundary,productTransform:{scale:1},gridSize:96,gridHeight:192,gridShape:resolveGridHeight({gridHeightRatio:2},96),controlsSnapshot:{...requested,gridHeightRatio:2},state:{},device:{limits},resolveGridHeight,gridShapeAdmission,normalizeGridSize:Number,boundarySplatTelemetryControlSignature:()=>'',canonicalSourceControlSignature:()=>'',stripRetiredRaymarchControls:controls=>({controls}),applyRuntimeQualityControls:x=>x,updateRetiredRaymarchControlReceipt:()=>null};
 const acceptedControls=structuredClone(backend.controlsSnapshot);
 backend.resolveDisplayReconstruction=resolveDisplayReconstruction;
 Object.assign(backend,{gridTuningPlan,resolvePressureSolverConfig,resolveVelocityStaggeringConfig,resolveWorldCalibration,productTransform:{scale:1}});
 const validator=core.match(/    validateGridControls\(next\) \{[\s\S]*?\n    \},/)[0].trim().replace(/^validateGridControls/, 'function validateGridControls').replace(/,$/,'');
 Object.assign(backend,{integralReconstructionSettings,rayHistorySettings,reconstructionSourceChanges,rayStepTelemetry:null,assertIntegralSourceEditable(){}});sceneContext(backend);vm.runInContext(validator+'\nfunction setControls(next){'+prefix+'}',backend);
 const fields=new Map(),prototype={previewGridShape:c=>{const shape=resolveGridHeight(c,c.resolution);return{...gridShapeAdmission(shape,limits),dimensions:[shape.widthCells,shape.heightCells,shape.widthCells]};},debugState:()=>({active:true,frameCount:1,simGridDimensions:[backend.gridSize,backend.gridHeight,backend.gridSize],gridHeight:backend.state.gridHeight}),setControls:c=>backend.setControls(c),setAnalyticEmitterDescriptor:()=>({mode:'off',count:0}),setCoreEmitterSourceMode:()=>({effectiveMode:'analytic-only',effectiveFlowRate:0})};
 const cockpit={primaryAuthoredFlameSource,isSceneItemVisible:()=>true,performance,structuredClone,flamePoseInDomain,flamePoseToDomain,effectiveFlameDomainControls,flameEmitterPose:pose(4),flameDomainTranslation:[0,0,0],flameDomainScale:1,flameEmitterInjectionSuspended:true,authoredFlamePresent:true,routeExternalEmitters:null,volumeEmitterRuntimeFrame:0,volumePrototype:prototype,document:{getElementById:id=>{if(id==='emitter-assay-family')return{value:'ring'};if(!fields.has(id))fields.set(id,{id,value:'0',textContent:''});return fields.get(id);}},emitterCompilerControls:x=>x,applyVolumeEmitterFamilyRuntime,window:{},setVolumeControlValue(id,v){fields.get(id).value=String(v);},renderVolumeEmitterReceipt(){},syncAuthoredFlameSources(){},ensureAuthoredFlameEmitter(){}};
 cockpit.sceneObjects=[];cockpit.FLAME_EMITTER_TYPE='flame-emitter';cockpit.FLAME_EMITTER_ID='flame-emitter';const start=html.indexOf('  function applyVolumeEmitterFamilyRuntimeToCockpit('),stop=html.indexOf('  applyFlameEmitterPose =',start);page=sceneContext(cockpit);vm.runInContext(flameSetters+html.slice(start,stop),cockpit);assert.throws(()=>cockpit.applyVolumeEmitterFamilyRuntimeToCockpit(requested),/Fine material buffer exceeds/);
 assert.deepEqual(backend.controlsSnapshot,acceptedControls);assert.equal(backend.controlsSnapshot.gridHeightRatio,2,'admission refuses before replacing the accepted controls');assert.equal(backend.state.gridHeight,undefined,'no false admission receipt is published');assert.deepEqual(prototype.debugState().simGridDimensions,[96,192,96]);
 assert.equal(cockpit.window.__kaminosVolumeEmitterReceipt,undefined,'a refused edit publishes no new source receipt');assert.equal(cockpit.flameEmitterInjectionSuspended,true);assert.deepEqual(cockpit.flameEmitterPose.position,[0,4,0]);
});
test('a refused grid request cannot be saved as the accepted scene configuration',()=>{
 let message='',fireRoute=true;const runtime={active:true,gridHeight:{admitted:false}},context={activeSceneComposition:{},isFireLightFieldRoute:()=>fireRoute,scenePlacementTools:null,volumePrototype:{debugState:()=>runtime},greenroomPreviewIsActive:()=>false,sceneSaveBlockedByFailedRestore:false,setInfo:value=>message=value};
 sceneContext(context);vm.runInContext(grab('sceneSaveIsBlocked'),context);assert.equal(context.sceneSaveIsBlocked(),true);assert.match(message,/Undo.*supported dimensions/i);context.activeSceneComposition=null;assert.equal(context.sceneSaveIsBlocked(),true,'a fresh fire route is persisted even before its first composition record');fireRoute=false;assert.equal(context.sceneSaveIsBlocked(),false,'unrelated mesh scenes remain saveable');fireRoute=true;runtime.gridHeight.admitted=true;assert.equal(context.sceneSaveIsBlocked(),false);
});

test('a refused request uses retained bounds for subsequent placement and refuses missing effective identity',()=>{
 const controls={resolution:96,gridHeightRatio:4},prototype={previewGridShape:()=>({admitted:false}),debugState:()=>({active:true,simGridDimensions:[96,192,96]})};
 const effective=effectiveFlameDomainControls(controls,prototype);assert.equal(effective.gridHeightRatio,2);assert.equal(controls.gridHeightRatio,4,'the requested shape is not rewritten');
 assert.equal(flamePoseInDomain(pose(4),[0,0,0],1,effective),false);assert.notDeepEqual(flameDomainTranslationForAcceptedPose(pose(4),[0,0,0],{shape:effective}),[0,0,0]);
 prototype.debugState=()=>({active:false,simGridDimensions:[96,192,96]});assert.throws(()=>effectiveFlameDomainControls(controls,prototype),/no effective/);
});
