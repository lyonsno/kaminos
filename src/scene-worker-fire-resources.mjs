import {createSceneColliderCollection} from './scene-collider.mjs';
import {opticalParticleSettings} from './volume-optical-particles.mjs';
import {prepareFirstFlame,newWaterSource,checkWaterInsertion} from './scene-worker-sources.mjs';
import {GRID_TUNING_FIELDS} from './volume-grid-tuning.mjs';
import {FLAME_PROPERTY_GROUPS,FLAME_EMITTER_QUICK_GROUPS} from './flame-authoring.mjs';
import {planSceneRestore} from './scene-persistence-core.js';
import {createSceneWorkerFireSettingsLoader} from './scene-worker-fire-settings.mjs';
import {fireControlOwner,flameSourceInputs,checkedFireSourceRecord} from './scene-fire-domain.mjs';
import {FLAME_EMITTER_TYPE,createFlameEmitterHandle,flamePoseInDomain,normalizeFlameDomainScale} from './scene-flame-emitter.mjs';
import {checkedPose} from './scene-edit-session.mjs';
import {applySceneObjectTransformState} from './scene-object-state.mjs';
import {checkedFireRendering} from './scene-fire-render-settings.mjs';
import {LOCAL_LIQUID_EMITTER_TYPE,normalizeLocalLiquidEmitter,normalizeLocalLiquidSetup} from './local-liquid-setup.mjs';
import {createWaterDropPreview,createLocalLiquidEmitterObject,isLocalLiquidEmitterSceneRecord} from './local-liquid-scene-object.mjs';
import {resolveAuthoredWaterSampling} from './authored-water-drop.mjs';
import {createAuthoredWaterFeature} from './authored-water-feature.mjs';
import {mountSceneRadianceResources} from './scene-radiance-resource-mount.mjs';
import {readFireShadowSceneSettings} from './fire-shadow-scene-settings.mjs';
import {createSceneFireLightReceiver} from './scene-fire-light-receiver.mjs';
import {createFireLightFieldShadow,renderFireShadowBatch} from './fire-light-field-shadow.mjs';
import {createFireShadowCasters} from './fire-shadow-casters.mjs';
import {createSceneFlameHDR} from './scene-flame-hdr.mjs';
import {patchFineCoverageControls,readFineCoverageControls} from './volume-fine-coverage-controls.mjs';
import {FineCoverageController} from './volume-fine-coverage.mjs';
import {hasAuthoredAdaptiveMaterial,patchAdaptiveMaterialControls,readAdaptiveMaterialControls} from './volume-adaptive-material-controls.mjs';

function plainCloneableData(value,seen=new WeakSet()){
 if(value===null||typeof value!=='object')return typeof value==='function'||typeof value==='symbol'?undefined:value;
 if(seen.has(value))return undefined;
 if(ArrayBuffer.isView(value))return Array.from(value);
 if(Array.isArray(value)){seen.add(value);return value.map(item=>plainCloneableData(item,seen)).filter(item=>item!==undefined);}
 const proto=Object.getPrototypeOf(value);
 if(proto!==Object.prototype&&proto!==null)return typeof value.toArray==='function'?value.toArray():undefined;
 seen.add(value);const out={};
 for(const [k,v] of Object.entries(value)){const clean=plainCloneableData(v,seen);if(clean!==undefined)out[k]=clean;}
 return out;
}

// These are the already-applied route coefficients supplied by the actual page
// mapper. A saved control write clears preset UI identity, as on the page.
function routeValues(c){
 return {activeVolumeRayBudgetPreset:'',routedVolumeRayBudgetPreset:'',activeCanonicalVolumeMacroPreset:'',
  routedCanonicalSourceMode:c.canonicalSourceMode,routedCanonicalRenderMode:c.canonicalRenderMode,routedCanonicalMotionMode:c.canonicalMotionMode,routedCanonicalContentMode:c.canonicalContentMode,
  routedCanonicalSourceY:c.canonicalSourceY,routedCanonicalInjection:c.canonicalSourceInjection,routedCanonicalBuoyancy:c.canonicalBuoyancy,
  routedVolumeReactionFuelScale:c.reactionFuelScale,routedVolumePressureIterations:c.pressureIterations,routedVolumePressureStrategy:c.pressureStrategy,routedVolumePressureMode:c.pressureMode,
  routedVolumeSimProfile:c.simProfile,routedVolumeLifecycleEffect:c.lifecycleEffect,routedVolumeLifecycleT:c.lifecycleT,routedVolumeQuenchVapor:c.quenchVapor,
  routedVolumeRuntimeQuality:c.runtimeQualityRequested,routedVolumeGpuPressure:c.gpuPressure,routedVolumeQualityReason:c.runtimeQualityReason,
  routedBonfireAblationControls:Object.fromEntries(Object.entries(c).filter(([key])=>key.startsWith('bonfire')))};
}

// The actual fire contribution to the ordinary scene owner. Return this shell
// synchronously so every later allocation remains reachable on failed setup.
export function createSceneWorkerFireResources(input,{definitions,fetch:request=globalThis.fetch,settingsLoader=null,loadWaterHost=()=>import('./authored-water-host.mjs'),mountRadiance=mountSceneRadianceResources}={}){
 const {THREE,scene,camera,sharedGpu,renderResources,payload,ordinary,readFlameControls,applyFlameControls}=input;
 const readGpu=()=>typeof input.readSharedGpu==='function'?input.readSharedGpu():sharedGpu;
 const url=new URL(payload.location?.href??payload.location??'http://localhost/');
 let volume=null,plan=null,prepared=null,radiance=null,hdr=null,retiring=false,transport=false,lightingStatus=null,configured=null,sourceSignature=null;
 let rendering=checkedFireRendering(),documentData=null,waterPreview=false,waterContext=null,waterSignature=null,adaptiveMaterialAuthored=false;
 let adaptiveMaterialObservation={header:false,topology:false};
 let fineCoverageController=new FineCoverageController(),fineCoverageStatus={status:'off'};
 const preparedDocuments=new WeakMap(),receiverOwners=new Set(),pendingHandles=new Set();
 const present=()=>Boolean(plan?.composition||plan?.hasVolumePrimitiveScene||url.searchParams.get('kaminos_volume_smoke')==='1');
 const route=(target=plan)=>{const result=new URLSearchParams(url.search);for(const [key,value]of new URLSearchParams(url.hash.slice(1)))if(!result.has(key))result.set(key,value);for(const [key,value]of Object.entries(target?.composition?.route??{}))if(!result.has(key))result.set(key,value);return result;};
 const loader=settingsLoader??createSceneWorkerFireSettingsLoader({definitions,fetch:request,mappingOptions:next=>({route:routeValues(readFlameControls()),params:url.searchParams,lightFieldParams:route(next)})});
 const check=ctx=>{ctx.assertCurrent();if(retiring)throw Error('Fire resources are retiring');};
 const records=()=>ordinary.workingScene.objects.filter(row=>row.type===FLAME_EMITTER_TYPE).map(row=>ordinary.authored.records.serialize(row));
 const colliders=createSceneColliderCollection(THREE,{giProxies:()=>ordinary.giProxies,beautyLods:()=>ordinary.beautyLods});
 const collisionEnabled=()=>plan?.fireDomain?.simulation.collision??(plan?.composition?.route?.volume_collision==='kiln');
 function colliderOptions(){
  return {grid:readFlameControls().resolution,domainScale:plan?.flameDomainScale??1};
 }
 function getSceneCollision(){
  return collisionEnabled()?colliders.update(ordinary.workingScene.objects,colliderOptions()):null;
 }
 async function prepareCollision(ctx){
  if(!collisionEnabled())return;
  await colliders.prepare(ordinary.workingScene.objects,colliderOptions());
  check(ctx);
 }
 // The domain switch is authoritative, including a saved explicit off.
 function savedComposition(){
  const composition=plan?.composition;
  if(!composition||!plan.fireDomain||collisionEnabled()===(composition.route?.volume_collision==='kiln'))return composition??null;
  return {...composition,route:{...composition.route,volume_collision:collisionEnabled()?'kiln':'off'}};
 }
 const waterFeature=createAuthoredWaterFeature({services:()=>({renderer:renderResources.renderer,scene,camera,pipeline:ordinary.lighting.renderPipeline,device:readGpu().device,
   readColliders:()=>ordinary.workingScene.objects,decorateOutput:node=>ordinary.decorateOutput(node),
   getDisplayPolicy:()=>({rawOutput:ordinary.output.rawSceneOutput,cameraState:ordinary.output.sceneEmissiveCamera&&(ordinary.readSettings().gi.mode==='gtao'||ordinary.readSettings().gi.view==='scene')?ordinary.output.sceneEmissiveCamera.debugState():{effective:false}})}),
  loadHost:async()=>{const context=waterContext,{createAuthoredWaterHost}=await loadWaterHost();return {createAuthoredWaterHost:options=>createAuthoredWaterHost({...options,isCurrent:()=>{try{context?.assertCurrent();return options.isCurrent();}catch{return false;}}})};},
  emitters:waterRecords,enabledEmitters:enabledWaterRecords,runtimeEmitters:enabledWaterRecords,
  visible:()=>ordinary.visible('water-field'),preview:value=>{waterPreview=value;syncWaterPreview();}});
 // During first-field startup the ordered command owns the frame boundary.
 // Give the host its proposed input without publishing a half-built scene.
 let startingSource=null,priorFire=null;
 function waterRecords(){
  if(startingSource?.type===LOCAL_LIQUID_EMITTER_TYPE)return [startingSource];
  return ordinary.workingScene.objects.filter(row=>row.type===LOCAL_LIQUID_EMITTER_TYPE).map(row=>ordinary.authored.records.serialize(row));
 }
 // A finite volume shares the particle target with all the other drops.
 // Change only the preview child so the authored handle keeps its identity.
 function syncDropPreviews(){
  if(!waterFeature.setup)return;
  const records=waterRecords();
  const sampling=resolveAuthoredWaterSampling(records,waterFeature.setup);
  waterFeature.setup=normalizeLocalLiquidSetup({...waterFeature.setup,waterSampling:sampling});
  for(const record of records){
   if(record.localLiquidEmitter.mode!=='finite_drop')continue;
   const root=ordinary.workingScene.find(record.id).object;
   const previous=root.children.find(node=>node.userData.kaminosWaterPreview);
   if(previous.userData.spacing===sampling.spacing/record.transform.scale[0]&&
      previous.userData.requestedVolume===(record.localLiquidEmitter.drop.width*record.transform.scale[0])**3)continue;
   const next=createWaterDropPreview(THREE,record,sampling);
   next.visible=previous.visible;root.remove(previous);root.add(next);
   previous.dispose();previous.geometry.dispose();previous.material.dispose();
  }
 }
 function enabledWaterRecords(){return waterRecords().filter(row=>ordinary.visible(row.id));}
 function syncWaterSources(){if(!waterFeature.host){waterSignature=null;return;}const signature=JSON.stringify([enabledWaterRecords(),waterFeature.setup]);if(signature!==waterSignature){waterFeature.sync();waterSignature=signature;}}
 async function waterOperation(ctx,action){
  check(ctx);if(!waterFeature.setup)throw Error('Add a water source');waterContext=ctx;
  try{const mounted=await action();check(ctx);if(!mounted)throw Error(waterFeature.failure??'Water host was not mounted');waterSignature=waterFeature.host?JSON.stringify([enabledWaterRecords(),waterFeature.setup]):null;syncTransport();return {ui:{water:readWater()}};}
  finally{waterContext=null;}
 }
 function syncWaterPreview(){for(const row of ordinary.workingScene.objects)if(row.type===LOCAL_LIQUID_EMITTER_TYPE)row.object.traverse(node=>{if(node.userData.kaminosWaterPreview)node.visible=waterPreview&&ordinary.visible('water-field')&&ordinary.visible(row.id);});}
 function readWater(){return {present:waterFeature.setup!==null,preview:waterFeature.setup!==null&&waterPreview,paused:waterFeature.paused,simulationMounted:waterFeature.host!==null,failure:waterFeature.failure,host:waterFeature.host?.state()??null};}
 function assertWaterRecord(record){
  if(!isLocalLiquidEmitterSceneRecord(record))throw Error('Water emitter requires its stable source identity');
  normalizeLocalLiquidEmitter(record.localLiquidEmitter,record.transform);
 }
 function renderingFor(data,next){
  const params=route(next),shadow=params.get('volume_light_field_hybrid')==='1'?readFireShadowSceneSettings(params):{};
  return checkedFireRendering({...('directions'in shadow?{'rendering-angular-samples':shadow.directions}:{}),...('angularPattern'in shadow?{'rendering-angular-pattern':shadow.angularPattern}:{}),...data.postprocessing?.fireLighting});
 }
 function domainGuide(){
  const display=ordinary.editorDisplay;
  if(!present()||!volume||!display)return null;
  const visible=ordinary.visible('flame-field')&&display.overlays&&display.helpers&&display.domains&&display.domainOpacity>0;
  return {id:'flame-field',...volume.fineDomainBounds(),visible,width:display.domainWidth,opacity:display.domainOpacity};
 }
 function refreshOrdinaryLighting(){ordinary.appearance.applyStudio();ordinary.rebuildDisplay();}
 function sourceRecords(){
  if(startingSource?.type===FLAME_EMITTER_TYPE)return [startingSource];
  const live=records();return live.length||documentData?live:plan?.flameSources??[];
 }
 function inputsForFrame(translation,scale){
  const sources=sourceRecords(),controls=readFlameControls();
  if(sources.length>1&&(controls.emitterSourceLaw!=='immersed-source'||sources.some(record=>(record.emission?.settings?.['volume-emitter-source-law']?.value??controls.emitterSourceLaw)!=='immersed-source')))throw Error('Multiple scene sources require the immersed source law');
  const immersed=sources.every(record=>(record.emission?.settings?.['volume-emitter-source-law']?.rawValue??record.emission?.settings?.['volume-emitter-source-law']?.value??controls.emitterSourceLaw)==='immersed-source');
  return immersed?flameSourceInputs(sources,{controls,translation,scale,visible:ordinary.visible,
   worldSources:controls.worldSmoke==='on'&&controls.emitterSourceLaw==='immersed-source'}):[];
 }
 function setSources(values){
  const key=JSON.stringify(values);if(key!==sourceSignature){volume.setImmersedSources(values);sourceSignature=key;}
 }
 function syncSources(){
  if(volume&&plan?.composition)setSources(inputsForFrame(plan.flameDomainTranslation??[0,0,0],plan.flameDomainScale??1));
 }
 function updateAutomaticFineCoverage(now=performance.now()/1000){
  try{
   const options=fireInspector.readFineCoverage();
   if(!options||options.mode==='off'){fineCoverageController.release();fineCoverageStatus={status:'off'};return;}
   if(!present()||!volume?.isActive()){fineCoverageStatus={status:'awaiting-runtime'};return;}
   const editState=ordinary.editState;
   if(retiring||ordinary.document?.session.state().blocked||editState?.replaying||editState?.active?.id==='@flame-domain'){fineCoverageStatus={status:'editing'};return;}
   if(!fineCoverageController.due(options,now))return;
   const input=volume.fineCoverageInputs?.({activity:options.mode==='fire'});
   if(input?.status!=='active'){fineCoverageStatus={status:input?.status??'awaiting-runtime'};return;}
   const result=fineCoverageController.update(input,options,now);
   fineCoverageStatus={...result,demandStatus:input.demandStatus,demandSampledAt:input.demandSampledAt,demandRevision:input.demandRevision};
   if(!result.target)return;
   const previous=plan.flameDomainTranslation??[0,0,0],oldScale=plan.flameDomainScale??1;
   const nextTranslate=result.target.translate,nextScale=result.target.scale;
   const nextSources=inputsForFrame(nextTranslate,nextScale);
   try{
    volume.relocateOrdinaryDomain(nextTranslate,localPrimitives(nextTranslate,nextScale),nextScale);
    setSources(nextSources);
    if(configured)Object.assign(configured,{translation:nextTranslate,scale:nextScale,primitives:localPrimitives(nextTranslate,nextScale)});
    plan={...plan,flameDomainTranslation:nextTranslate,flameDomainScale:nextScale};
    fineCoverageController.accept(result.target,now);
   }catch(error){
    volume.relocateOrdinaryDomain(previous,localPrimitives(previous,oldScale),oldScale);
    sourceSignature=null;syncSources();throw error;
   }
  }catch(error){fineCoverageStatus={status:'error',error:error.message};}
 }
 function localPrimitives(translation,scale){
  return (plan?.volumePrimitives?.primitives??[]).map(primitive=>{
   const transform=primitive?.transform??{};
   const position=transform.position??[0,-.74,0],size=transform.scale??[.12,.12,.12];
   return {...primitive,transform:{...transform,position:position.map((v,i)=>(v-translation[i])/scale),scale:size.map(v=>v/scale)}};
  });
 }
 function domainPose(){
  const [x,y,z]=plan?.flameDomainTranslation??[0,0,0],s=plan?.flameDomainScale??1;
  return {position:[x,y+s,z],rotation:[0,0,0],scale:[s,s,s]};
 }
 function domainFields(){
  return [
   ...(present()?[{id:'flame-field',label:'Fire & smoke',...(plan&&volume?{transform:domainPose()}:{})}]:[]),
   ...(waterFeature.setup?[{id:'water-field',label:'Water simulation'}]:[]),
  ];
 }
 const domainPlacement={
  read(){
   if(!volume||!plan||!present())throw Error('Load a fire domain before placing it');
   return {...domainPose(),followSource:plan.flameDomainFollowSource??true};
  },
  write(value){
   if(!volume||!plan||!present())throw Error('Load a fire domain before placing it');
   const pose=checkedPose(value),scale=normalizeFlameDomainScale(pose.scale[0]);
   if(pose.rotation.some(v=>v!==0)||pose.scale.some(v=>v!==scale))throw Error('The fire domain supports move and uniform scale');
   const [x,y,z]=pose.position,translation=[x,y-scale,z];
   const previous=plan.flameDomainTranslation??[0,0,0],oldScale=plan.flameDomainScale??1;
   if(scale!==oldScale||translation.some((v,i)=>v!==previous[i])){
    const sources=inputsForFrame(translation,scale);
    try{
     volume.relocateOrdinaryDomain(translation,localPrimitives(translation,scale),scale);
     setSources(sources);
    }catch(error){
     volume.relocateOrdinaryDomain(previous,localPrimitives(previous,oldScale),oldScale);
     sourceSignature=null;syncSources();throw error;
    }
    if(configured)Object.assign(configured,{translation,scale,primitives:localPrimitives(translation,scale)});
   }
   plan={...plan,flameDomainScale:scale,flameDomainTranslation:translation,flameDomainFollowSource:value.followSource};
  },
 };
 // The ordinary transform inspector owns emitter pose. Allocation and transport
 // changes need the grid editor's validation, separate from live scalar edits.
 const fieldKeys=new Set(FLAME_PROPERTY_GROUPS.filter(group=>['look','motion'].includes(group.view)).flatMap(group=>group.fields.map(([key])=>key)));
 fieldKeys.add('volume-steps');
 const emitterKeys=new Set([...FLAME_PROPERTY_GROUPS.filter(group=>group.scope==='emitter'),...FLAME_EMITTER_QUICK_GROUPS].flatMap(group=>group.fields.map(([key])=>key)));
 function inspectorValues(id){
  if(!prepared||!documentData)throw Error('Load an authored fire scene before editing');
  const source=id==='flame-field'?null:ordinary.workingScene.objects.find(row=>row.id===id&&row.type===FLAME_EMITTER_TYPE);
  if(id!=='flame-field'&&!source)throw Error('Flame source is absent: '+id);
  const settings={};
  for(const key of source?emitterKeys:fieldKeys){
   const entry=(source&&fireControlOwner(key)==='source'?source.emission?.settings?.[key]:null)??prepared.settings.domControls[key];
   if(entry)settings[key]=entry;
  }
  return {source,settings};
 }
 function scenePatch(input){
  if(!input||!Object.hasOwn(input,'generation'))return input;
  if(input.generation!==ordinary.workingScene.generation)throw Error('The fire scene changed before the edit applied');
  return input.patch;
 }
 const fireInspector={
  readCoverage(){
   const {pixelFloor,maxFootprint,coverage}=volume.opticalParticleSettings();
   return {pixelFloor,maxFootprint,coverage};
  },
  writeCoverage(settings){
   if(!volume?.isActive()||Object.keys(settings).some(k=>!['coverage','pixelFloor','maxFootprint'].includes(k)))throw Error('Invalid particle coverage edit');
   volume.setOpticalParticles(settings);
  },
  readSourceEnabled(){
   const entry=ordinary.workingScene.objects.find(row=>row.id==='flame-emitter'&&row.type===FLAME_EMITTER_TYPE)??ordinary.workingScene.objects.find(row=>row.type===FLAME_EMITTER_TYPE);
   if(!entry)throw Error('Add a flame source before toggling emission');
   const enabled=(entry.object?.userData?.kaminosSceneObject?.emissionEnabled??entry.emissionEnabled)!==false;
   return {id:entry.id,enabled};
  },
  writeSourceEnabled({id,enabled}={},ctx){
   check(ctx);
   if(typeof enabled!=='boolean')throw Error('Fire source enablement requires a Boolean');
   const entry=(id?ordinary.workingScene.objects.find(row=>row.id===id&&row.type===FLAME_EMITTER_TYPE):null)
    ??ordinary.workingScene.objects.find(row=>row.id==='flame-emitter'&&row.type===FLAME_EMITTER_TYPE)
    ??ordinary.workingScene.objects.find(row=>row.type===FLAME_EMITTER_TYPE);
   if(!entry)throw Error('Add a flame source before toggling emission');
   entry.emissionEnabled=enabled;
   if(entry.object?.userData?.kaminosSceneObject)entry.object.userData.kaminosSceneObject.emissionEnabled=enabled;
   syncSources();
   return {id:entry.id,enabled};
  },
  readFineCoverage(){
   if(!prepared?.settings?.domControls)return null;
   try{return readFineCoverageControls(prepared.settings.domControls);}catch{return null;}
  },
  writeFineCoverage(patch,ctx){
   check(ctx);
   if(!prepared?.settings?.domControls)throw Error('Add or load a flame before editing Fine coverage');
   shell.authoring.capture();
   const saved=structuredClone(prepared.settings);
   saved.domControls=patchFineCoverageControls(saved.domControls,patch??{});
   const mapped=loader.mapEdit(saved,plan);
   applyInspectorControls(mapped,ctx);
   prepared={...prepared,...mapped};
   return readFineCoverageControls(prepared.settings.domControls);
  },
  readAdaptiveMaterial(){
   if(!prepared?.settings?.domControls)return {authored:adaptiveMaterialAuthored,value:null};
   try{return {authored:adaptiveMaterialAuthored,value:readAdaptiveMaterialControls(prepared.settings.domControls)};}
   catch{return {authored:adaptiveMaterialAuthored,value:null};}
  },
  writeAdaptiveMaterial({patch,authored=true}={},ctx){
   check(ctx);
   if(!prepared?.settings?.domControls)throw Error('Add or load a flame before editing adaptive material');
   shell.authoring.capture();
   const saved=structuredClone(prepared.settings);
   saved.domControls=patchAdaptiveMaterialControls(saved.domControls,patch??{});
   const mapped=loader.mapEdit(saved,plan);
   applyInspectorControls(mapped,ctx);
   const value=readAdaptiveMaterialControls(mapped.settings.domControls);
   volume?.setControls?.({adaptiveMaterial:value.enabled?value.options:null});
   if(adaptiveMaterialObservation.header)volume?.observeAdaptiveMaterial?.(adaptiveMaterialObservation);
   prepared={...prepared,...mapped};
   adaptiveMaterialAuthored=Boolean(authored);
   return value;
  },
  adoptAdaptiveMaterial(inputs={},ctx){
   check(ctx);
   if(adaptiveMaterialAuthored||!prepared?.settings?.domControls)return false;
   this.writeAdaptiveMaterial({patch:{enabled:inputs?.enabled??true,options:inputs?.options},authored:true},ctx);
   return true;
  },
  observeAdaptiveMaterial(options={},ctx){
   check(ctx);
   adaptiveMaterialObservation={header:Boolean(options?.header),topology:false};
   volume?.observeAdaptiveMaterial?.(adaptiveMaterialObservation);
   return {...adaptiveMaterialObservation};
  },
  grid(){
   if(!prepared||!volume?.isActive())throw Error('Load an authored fire scene to edit its grids');
   const controls=readFlameControls();
   return {generation:ordinary.workingScene.generation,controls:structuredClone(controls)};
  },
  gridValues(){
   const {controls}=this.grid();
   return Object.fromEntries(GRID_TUNING_FIELDS.map(([key])=>[key,controls[key]]));
  },
  writeGrid(patch,ctx){
   check(ctx);shell.authoring.capture();
   const saved=structuredClone(prepared.settings);
   for(const [key,id] of GRID_TUNING_FIELDS){
    const descriptor=saved.domControls[id],value=patch[key];
    if(!descriptor||value==null)throw Error('Missing simulation grid setting '+key);
    descriptor.value=descriptor.tagName==='SELECT'?String(value):value;
    if('rawValue' in descriptor)descriptor.rawValue=String(value);
   }
   const mapped=loader.mapEdit(saved,plan);
   for(const [key] of GRID_TUNING_FIELDS)if(String(mapped.controls[key])!==String(patch[key]))throw Error('Unsupported grid value for '+key);
   volume.validateGridControls(mapped.controls);
   checkSources(plan,mapped);applyInspectorControls(mapped,ctx);
   prepared={...prepared,...mapped};
  },
  inspect(id){return {id,generation:ordinary.workingScene.generation,settings:structuredClone(inspectorValues(id).settings)};},
  value(id,key){
   const {settings}=inspectorValues(id);
   if(!Object.hasOwn(settings,key))throw Error('Control is unavailable for this fire selection: '+key);
   return {id,key,value:settings[key].value};
  },
  write({id,key,value},ctx){
   check(ctx);const {source,settings}=inspectorValues(id);
   if(!Object.hasOwn(settings,key))throw Error('Control is unavailable for this fire selection: '+key);
   const definition=definitions[key],type=definition.type;
   if(['range','number'].includes(type)&&(!Number.isFinite(value)||definition.min!==''&&value<Number(definition.min)||key!=='volume-immersed-radius'&&definition.max!==''&&value>Number(definition.max))
     ||type==='select-one'&&!definition.options.includes(value)
     ||type==='checkbox'&&typeof value!=='boolean')throw Error('Invalid fire control value: '+key);
   if(key==='volume-emitter-source-law'&&!['inflow-boundary','immersed-source'].includes(value))throw Error('Reactant fire requires an inflow or immersed source');
   if(key==='emitter-assay-family'&&value==='cluster')throw Error('Cluster basins cannot be placed as a flame source');
   shell.authoring.capture(); // Preserve the existing guard against unowned runtime writes.
   const saved=structuredClone(prepared.settings),local=source&&fireControlOwner(key)==='source';
   const descriptor={...settings[key],value};
   if(Object.hasOwn(descriptor,'rawValue'))descriptor.rawValue=type==='checkbox'?value:String(value);
   saved.domControls[key]=descriptor;
   const mapped=loader.mapEdit(saved,plan);
   if(mapped.clamps.some(entry=>entry.id===key))throw Error('Fire setting would be clamped: '+key);
   const sources=records(),primary=sources.find(row=>row.id==='flame-emitter')??sources[0];
   const target=local?sources.find(row=>row.id===id):null;
   if(target){
    target.emission??={domainId:'flame-field',settings:{}};
    target.emission.settings[key]=mapped.settings.domControls[key];
   }
   const shared=!local||id===primary?.id;
   checkSources({...plan,flameSources:sources},shared?mapped:prepared);
   const previous=prepared,oldEmission=source?.emission;
   const previousParticle=shared&&documentData?.opticalParticleSetup?captureParticles().opticalParticleSetup:null;
   try{
    if(shared){applyInspectorControls(mapped,ctx);prepared={...prepared,...mapped};}
    if(target)source.emission=target.emission;
    syncSources();
   }catch(error){
    if(target)source.emission=oldEmission;
    if(shared){
     applyFlameControls(previous.controls,ctx);prepared=previous;
     if(previousParticle?.source)volume.setControls(previousParticle.source);
     if(previousParticle?.simulationReaction)volume.setParticleSimulationReaction(previousParticle.simulationReaction);
    }
    sourceSignature=null;syncSources();throw error;
   }
  },
 };
 function configure(){
  if(!volume)return;
  const translation=plan?.flameDomainTranslation??[0,0,0],scale=plan?.flameDomainScale??1;
  const primitives=localPrimitives(translation,scale);
  const next={primitives,world:plan?.flameWorldFrame??null,translation,scale};
  if(configured===null||JSON.stringify(configured.primitives)!==JSON.stringify(primitives))volume.setVolumePrimitives(primitives);
  if(configured===null||JSON.stringify(configured.world)!==JSON.stringify(next.world))volume.restoreWorldFrame(next.world);
  if(configured===null||JSON.stringify(configured.translation)!==JSON.stringify(next.translation)||configured.scale!==next.scale)volume.relocateOrdinaryDomain(next.translation,primitives,next.scale);
  if(prepared){const receipt=volume.setRaymarchSmokePresentationMode(prepared.presentation);if(receipt?.fallbackReason||receipt?.effectiveMode!==prepared.presentation)throw Error('Smoke presentation did not apply');}
  if(adaptiveMaterialObservation.header)volume?.observeAdaptiveMaterial?.(adaptiveMaterialObservation);
  configured=structuredClone(next);syncSources();
 }
 function syncTransport(){
  if(!volume)return;
  const settings=ordinary.readSettings(),p=route();
  const common=volume.isActive()&&ordinary.visible('flame-field')&&(settings.editorDisplay?.fire??'full')==='full'
   &&p.get('volume_light_field_scene_depth')==='1'&&camera.isPerspectiveCamera;
  const water=common&&ordinary.visible('water-field')&&p.get('volume_light_field_water_transport')!=='0'
   &&waterFeature.host?.supportsVolumeTransport===true&&waterFeature.host.presentation==='full';
  const standalone=common&&!waterFeature.host&&ordinary.bloom?.read().settings.composeFlame&&(settings.gi.mode==='gtao'||settings.gi.view==='scene');
  const wanted=Boolean(water||standalone);
  if(wanted!==transport){volume.setSceneTransportConsumer(wanted?frame=>ordinary.frames.consumeTransport(frame):null);transport=wanted;}
 }
 function prepareSurfaceMaterials(){
  if(volume?.isActive()&&ordinary.visible('flame-field'))radiance?.prepareSurfaceMaterials?.();
 }
 let receiverPreparation=null;
 function prepareReceivers(change){
  const owner=ordinary.lightingPreparation,task=owner.request(change);
  receiverPreparation={owner,revision:owner.state().revision};
  return task;
 }
 async function releaseRadiance(){
  lightingStatus=null;
  if(volume&&transport){volume.setSceneTransportConsumer(null);transport=false;}
  if(radiance){await radiance.dispose();radiance=null;}
  if(hdr){await hdr.dispose();hdr=null;}
  const outgoing=receiverPreparation;receiverPreparation=null;
  return outgoing;
 }
 // Saved particles can turn off a lit route. Device recovery can override
 // them in turn. Admit only the final request, on every way into a field.
 async function mount(ctx,{startupPhase,particles,liveParticles,lighting}={}){
  await mountLighting(ctx,startupPhase);check(ctx);
  if(particles){
   startupPhase?.('Restoring particle settings');
   restoreParticles(particles);
  }else if(liveParticles)volume.setOpticalParticles(liveParticles);
  if(lighting&&radiance?.configureLiveLighting)radiance.configureLiveLighting(lighting);
  prepareSurfaceMaterials();
 }
 async function mountLighting(ctx,startupPhase){
  check(ctx);await releaseRadiance();check(ctx);
  const params=route();if(!present()||params.get('volume_light_field')!=='1'){refreshOrdinaryLighting();return;}
  startupPhase?.('Preparing flame lighting');
  radiance=await mountRadiance({params,readResources:()=>({renderer:renderResources.renderer,scene,prototype:volume,device:readGpu().device,
   surfaceLighting:ordinary.surfaceLighting,giProxies:ordinary.giProxies,shadowSettings:params.get('volume_light_field_hybrid')==='1'?readFireShadowSceneSettings(params):undefined,
   rebuild:{hold:value=>ordinary.lightingPreparation.setExternalHold(value),prepare:prepareReceivers,stage:ordinary.lightingPreparation.stageReceivers},
   readSourceRecords:sourceRecords,readControls:readFlameControls,
   getSourceGuide:()=>{const c=readFlameControls();return {position:sourceRecords()[0]?.transform.position??[0,0,0],radius:c.inputRadius,height:c.plumeHeight,depth:c.emitterSourceDepth};},
   onStatus:state=>{lightingStatus=structuredClone(state);}})});
  check(ctx);
  if(params.get('volume_light_field_distributed')==='1'){
   radiance.setGain(2**(plan?.composition?.lightGainStops??0));radiance.setSurfaceGain(2**rendering['rendering-surface-gain']);
   radiance.setSurfaceScattering(rendering['rendering-surface-scattering']);radiance.setSmokeMode(rendering['rendering-smoke-solver']);radiance.setSourceSoftness(rendering['rendering-source-softness']);
   radiance.setDirections(rendering['rendering-angular-samples']);radiance.setAngularPattern(rendering['rendering-angular-pattern']);
  }
  if(params.get('volume_light_field_hybrid')==='1'&&params.has('volume_light_field_hybrid_caster_level')){
   try{await radiance.setShadowCasterLevel(readFireShadowSceneSettings(params).shadowCasterLevel);}
   catch(error){if(!radiance.debugState?.().casters?.error)throw error;}check(ctx);
  }
  if(radiance.prepareShadowCasters){const t=plan?.flameDomainTranslation??[0,0,0],s=plan?.flameDomainScale??1,c=readFlameControls();
   await radiance.prepareShadowCasters({flameBox:{min:t.map(value=>value-s),max:[t[0]+s,t[1]+(2*(c.gridHeightRatio??2)-1)*s,t[2]+s]}});check(ctx);}
  refreshOrdinaryLighting();syncTransport();
 }
 // Optical appearance is owned by the saved scene, including while its popup is closed.
 function checkParticleSetup(setup){
  if(setup==null)return;
  if(!setup.particles||typeof setup.particles!=='object'||Array.isArray(setup.particles))throw Error('Invalid saved particle settings');
  const supported=opticalParticleSettings();
  for(const key of Object.keys(setup.particles))if(!Object.hasOwn(supported,key))throw Error('Particle setting unavailable in this worker: '+key);
  opticalParticleSettings(setup.particles);
  if(setup.packetLighting?.enabled||setup.lightSlice?.enabled||setup.integralView)throw Error('Saved particle diagnostic view is unavailable in this worker');
  for(const [key,value] of Object.entries(setup.source??{})){
   if(!['raySteps','renderScale'].includes(key)||!Number.isFinite(value)||value<=0)throw Error('Invalid saved particle source setting: '+key);
  }
 }
 let particleBaseline=null;
 function applyInspectorControls(mapped,ctx){
  // The particle experiment can own source and reaction overrides. Replaying an
  // unchanged basin value during an unrelated authoring edit loses that override.
  const controls=documentData?.opticalParticleSetup?Object.fromEntries(Object.entries(mapped.controls)
   .filter(([key,value])=>JSON.stringify(value)!==JSON.stringify(prepared.controls[key]))):mapped.controls;
  applyFlameControls(controls,ctx);
 }
 function releaseParticles(){
  if(!particleBaseline)return;
  volume.setOpticalParticles(particleBaseline.particles);
  if(particleBaseline.boundary)volume.setAmbientBoundary(particleBaseline.boundary);
  volume.setControls(particleBaseline.controls);
  particleBaseline=null;
 }
 function restoreParticles(setup){
  if(!setup)return;
  volume.validateOpticalParticleBudget?.(setup.particles,setup.source??{});
  const controls=readFlameControls();
  particleBaseline={particles:volume.opticalParticleSettings(),
   boundary:setup.ambientBoundary?volume.ambientBoundaryState().settings:null,controls:{
    ...Object.fromEntries(Object.keys(setup.source??{}).map(key=>[key,controls[key]])),
    ...(setup.simulationReaction?{reactantMixingTime:controls.reactantMixingTime,reactantCoolingTime:controls.reactantCoolingTime,
     reactantSootYield:controls.reactantSootYield,reactantModelOverrides:structuredClone(controls.reactantModelOverrides??{})}:{})}};
  if(setup.source)volume.setControls(setup.source);
  if(setup.ambientBoundary)volume.setAmbientBoundary(setup.ambientBoundary);
  if(setup.simulationReaction)volume.setParticleSimulationReaction(setup.simulationReaction);
  volume.setOpticalParticles(opticalParticleSettings(setup.particles));
  if(setup.sharedLighting){
   if(!radiance?.configureLiveLighting)throw Error('Saved particle lighting requires distributed flame lighting');
   radiance.configureLiveLighting(setup.sharedLighting);
  }
 }
 function captureParticles(){
  const saved=documentData?.opticalParticleSetup;
  if(!saved||!volume)return {};
  const state=volume.opticalParticleState?.();
  return {opticalParticleSetup:{...saved,particles:volume.opticalParticleSettings(),
   ...(saved.source?{source:{renderScale:state.sourceRenderScale,raySteps:state.sourceRaySteps}}:{}),
   ...(saved.simulationReaction?{simulationReaction:state.simulationReaction}:{}),
   ...(saved.ambientBoundary?{ambientBoundary:volume.ambientBoundaryState().settings}:{}),
   ...(saved.sharedLighting?{sharedLighting:radiance.liveLightingState().requested}:{})}};
 }
 function checkSources(next,values){
  const controls=values?.controls??readFlameControls(),sources=next.flameSources??[];
  if(sources.length>1&&(controls.emitterSourceLaw!=='immersed-source'||sources.some(record=>(record.emission?.settings?.['volume-emitter-source-law']?.rawValue??record.emission?.settings?.['volume-emitter-source-law']?.value??controls.emitterSourceLaw)!=='immersed-source')))throw Error('Multiple scene sources require the immersed source law');
  if(sources.length&&controls.emitterSourceLaw==='immersed-source')flameSourceInputs(sources,{controls,translation:next.flameDomainTranslation??[0,0,0],scale:next.flameDomainScale??1,worldSources:controls.worldSmoke==='on'});
 }
 async function prepareDocument(data,next,meta){check(meta.context);const values=await loader.prepare(next,meta.context);check(meta.context);checkSources(next,values);const waterSetup=next.localLiquid?normalizeLocalLiquidSetup({...next.localLiquid,waterSampling:resolveAuthoredWaterSampling((next.objects??[]).filter(row=>row.type===LOCAL_LIQUID_EMITTER_TYPE),next.localLiquid)}):null;preparedDocuments.set(next,{values,rendering:renderingFor(data,next),waterSetup});}
 function accept(data,next,values,ctx,nextRendering=renderingFor(data,next),authoredAdaptiveOverride=undefined){
  check(ctx);checkSources(next,values);plan=next;prepared=values;rendering=nextRendering;
  const savedDomain=Array.isArray(data?.objects)?data.objects.find(row=>row.type==='simulation-domain'):null;
  adaptiveMaterialAuthored=typeof authoredAdaptiveOverride==='boolean'
   ?authoredAdaptiveOverride
   :Boolean((savedDomain?.simulation?.settings&&Object.hasOwn(savedDomain.simulation.settings,'volume-adaptive-material'))||hasAuthoredAdaptiveMaterial(values?.source));
  fineCoverageController=new FineCoverageController();fineCoverageStatus={status:values?'awaiting-scene':'off'};
  if(values)applyFlameControls(values.controls,ctx);
 }
 let recoveryState=null;
 async function stopField(type,ctx){
  if(type===LOCAL_LIQUID_EMITTER_TYPE){
   waterFeature.clear();waterSignature=null;waterPreview=false;syncTransport();return;
  }
  const dormant=priorFire??{plan:null,prepared:null,documentData:null,rendering:checkedFireRendering(),adaptiveMaterialAuthored:false};
  releaseParticles();
  await volume.setActive(false);
  const outgoing=await releaseRadiance();
  colliders.clear();
  for(const row of ordinary.workingScene.objects)if(row.collision)row.collision=null;
  volume.setSceneCompositionPresentation(false);
  ({plan,prepared,documentData,rendering}=dormant);
  adaptiveMaterialAuthored=Boolean(dormant.adaptiveMaterialAuthored);
  fineCoverageController=new FineCoverageController();fineCoverageStatus={status:'off'};
  if(dormant.controls)applyFlameControls(dormant.controls,ctx);
  priorFire=null;configured=null;sourceSignature=null;
  setSources([]);configure();refreshOrdinaryLighting();syncTransport();
  // Deletion and undo retire a field in place, without document replacement.
  // A failed retry stays visible on the owner. Finish removing the source
  // even then, so history and the field cannot disagree about its lifetime.
  if(outgoing&&outgoing.owner===ordinary.lightingPreparation){
   const {revision,held,error}=outgoing.owner.state();
   if(held&&error&&revision===outgoing.revision)await outgoing.owner.retry().catch(()=>{});
  }
 }
 const sources={
  capture(type){
   if(type===LOCAL_LIQUID_EMITTER_TYPE)return {setup:structuredClone(waterFeature.setup)};
   if(!prepared||!plan?.composition||plan.hasVolumePrimitiveScene||url.searchParams.get('kaminos_volume_smoke')==='1')throw Error('This fire field has independent volume inputs');
   const {composition,flameDomainScale,flameDomainTranslation,flameDomainFollowSource,flameWorldFrame,opticalParticleSetup}=shell.authoring.capture();
   const memberships=ordinary.workingScene.objects.filter(row=>row.collision).map(row=>({id:row.id,collision:row.collision}));
   return structuredClone({composition,memberships,flameDomainScale,flameDomainTranslation,flameDomainFollowSource,flameWorldFrame,
    opticalParticleSetup,rendering,adaptiveMaterialAuthored,values:{...prepared,source:prepared.source?{presetId:prepared.source.presetId,label:prepared.source.label??null}:null}});
  },
  async prepare(input,ctx){
   check(ctx);
   if(input.kind!=='flame-emitter')return newWaterSource(input,waterRecords(),waterFeature.setup,ordinary.workingScene);
   if(!present())return prepareFirstFlame(input.presetId,loader,ctx);
   const live=records(),parent=live.find(row=>row.id===input.fromId)??live[0];
   if(!parent||!prepared)throw Error('This scene has no placeable flame source to copy');
   const record={...parent,id:'flame-emitter:'+crypto.randomUUID(),label:'Flame source '+(live.length+1),groupId:null,createdAt:new Date().toISOString()};
   if(!input.fromId)record.transform.position[0]+=.35*(plan.flameDomainScale??1);
   return {record};
  },
  async start({field,record},ctx){
   check(ctx);
   if(record.type===FLAME_EMITTER_TYPE){
    if(!volume||present()||volume.isActive())throw Error('A dormant fire simulation is required');
    priorFire={plan,prepared,documentData,rendering,adaptiveMaterialAuthored,controls:structuredClone(readFlameControls())};
   }else if(waterFeature.setup)throw Error('Water simulation already exists');
   startingSource=record;
   try{
    if(record.type===LOCAL_LIQUID_EMITTER_TYPE){
     waterFeature.setup=structuredClone(field.setup);
     await waterOperation(ctx,()=>waterFeature.restore());
    }else{
     const next={composition:field.composition,flameSources:[record],flameDomainTranslation:field.flameDomainTranslation??[0,0,0],
      flameDomainScale:field.flameDomainScale??1,flameDomainFollowSource:field.flameDomainFollowSource??true,flameWorldFrame:field.flameWorldFrame??null};
     documentData={...documentData,composition:next.composition,opticalParticleSetup:field.opticalParticleSetup};
     volume.setSceneCompositionPresentation(true);
     accept(documentData,next,field.values,ctx,field.rendering,field.adaptiveMaterialAuthored);
     for(const member of field.memberships??[]){
      const row=ordinary.workingScene.objects.find(entry=>entry.id===member.id);
      if(!row)throw Error('Missing fire obstacle: '+member.id);
      row.collision=structuredClone(member.collision);
     }
     configure();await prepareCollision(ctx);await volume.setActive(ordinary.visible('flame-field'));check(ctx);
     await mount(ctx,{particles:field.opticalParticleSetup});
    }
   }catch(error){await stopField(record.type,ctx);throw error;}
   finally{startingSource=null;}
  },
  stop:stopField,
  prepareRecord(record,ctx){
   check(ctx);
   const fire=record.type===FLAME_EMITTER_TYPE;
   if(fire)checkSources({...plan,flameSources:[...records(),record]},prepared);
   else if(record.type===LOCAL_LIQUID_EMITTER_TYPE)checkWaterInsertion(record,startingSource?[]:waterRecords(),waterFeature.setup,Boolean(waterFeature.host));
   else throw Error('Unsupported source type: '+record.type);
   const load=fire?shell.loaders.flame:shell.loaders.water;
   return {commit(){
    const root=load(record,{activate:false,context:ctx});
    if(!fire&&record.localLiquidEmitter.mode==='finite_drop')syncDropPreviews();
    return root;
   },dispose(){}};
  },
 };
 const shell={
  get initialVolumeActive(){return !payload.admission?.data&&present();},
  get volumeOptions(){return {getSceneCollision,transparentCanvas:Boolean(plan?.composition),externalProductTransform:{translate:plan?.flameDomainTranslation??[0,0,0],scale:plan?.flameDomainScale??1},
   getSceneDepth:()=>ordinary.frames.depth({enabled:route().get('volume_light_field_scene_depth')==='1',held:retiring})};},
  async initialize(ctx){check(ctx);if(payload.admission?.data){const data=payload.admission.data;const next=planSceneRestore(data,{allowEmpty:true});shell.document.assertSupported(data,next);const values=await loader.prepare(next,ctx);accept(data,next,values,ctx);}},
  async prepareVolume({volume:next,context}){check(context);if(volume!==next){configured=null;sourceSignature=null;}volume=next;configure();},
  async attachVolume({volume:next,context}){check(context);volume=next;if(!payload.admission?.data)await mount(context);},
  async releaseVolume({context}){
   check(context);
   recoveryState??={particles:captureParticles().opticalParticleSetup??documentData?.opticalParticleSetup,
    liveParticles:volume?.opticalParticleSettings?.(),
    lighting:radiance?.liveLightingState?.()?.requested,world:volume?.worldFrame?.(),water:waterFeature.recoveryRequested,waterPaused:waterFeature.paused};
   particleBaseline=null;
   if(waterFeature.host||waterFeature.isLoading())waterFeature.restart(waterFeature.setup);
   waterSignature=null;
   await releaseRadiance();check(context);
   for(const owner of receiverOwners){await owner.dispose();receiverOwners.delete(owner);}
   volume=null;configured=null;sourceSignature=null;
  },
  async reattachVolume({volume:next,context}){
   check(context);if(next!==volume)throw Error('Prepare the replacement volume before reattachment');
   configure();
   if(recoveryState?.world)volume.restoreWorldFrame(recoveryState.world);
   await mount(context,{particles:recoveryState?.particles??documentData?.opticalParticleSetup,
    liveParticles:recoveryState?.liveParticles,lighting:recoveryState?.lighting});
   if(recoveryState?.water)await waterOperation(context,()=>waterFeature.recover(recoveryState.waterPaused));
   syncTransport();check(context);recoveryState=null;
  },
  prepareVisibleReceivers(){if(volume?.isActive()&&ordinary.visible('flame-field'))radiance?.prepareVisibleReceivers?.();},
  prepareFrame(){if(adaptiveMaterialObservation.header)volume?.observeAdaptiveMaterial?.(adaptiveMaterialObservation);syncSources();updateAutomaticFineCoverage();syncWaterSources();syncTransport();syncWaterPreview();},
  afterDraw(){if(adaptiveMaterialObservation.header)volume?.observeAdaptiveMaterial?.(adaptiveMaterialObservation);},
  readFrameState(){syncTransport();const params=route(),waterState=waterFeature.host?.state();return {transportRequired:transport,radianceReady:!radiance||!volume?.isActive()||!ordinary.visible('flame-field')||radiance.canRender(),fireLightFieldRoute:present()&&params.get('volume_light_field')==='1',distributed:present()&&params.get('volume_light_field_distributed')==='1',
   simInputs:{flame:{active:Boolean(volume?.isActive()&&ordinary.visible('flame-field'))},water:{active:Boolean(waterFeature.active&&ordinary.visible('water-field')),pending:Boolean(waterState?.solver?.pending),backlogSeconds:waterState?.clock?.backlogSeconds},ash:{active:false,due:false}}};},
  readDrawSettings(){return {waterVisible:ordinary.visible('water-field'),flameHDRActive:transport,customToneMapping:readFlameControls().toneMapping==='custom',matchFlameCamera:present()&&rendering['rendering-match-flame-camera']};},
  readRouteParams:route,
  readDrawResources:()=>({waterFeature}),
  readUi:()=>{
   const activeSources=sourceRecords(),primary=activeSources.find(row=>row.id==='flame-emitter')??activeSources[0]??null;
   const fineOptions=fireInspector.readFineCoverage();
   const adaptiveValue=fireInspector.readAdaptiveMaterial().value;
   const adaptiveRuntime=plainCloneableData(volume?.adaptiveMaterialState?.()??null)??null;
   const controls=readFlameControls?.()??{};
   const translation=plan?.flameDomainTranslation??[0,0,0],scale=plan?.flameDomainScale??1;
   const sourceLaw=primary?.emission?.settings?.['volume-emitter-source-law']?.rawValue
    ??primary?.emission?.settings?.['volume-emitter-source-law']?.value
    ??controls.emitterSourceLaw
    ??null;
   const worldSources=controls.worldSmoke==='on'&&controls.emitterSourceLaw==='immersed-source';
   let injectionSuspended=false;
   if(present()&&primary&&primary.emissionEnabled!==false&&sourceLaw==='immersed-source'){
    try{
     const [mappedPrimary]=flameSourceInputs([primary],{controls,translation,scale,visible:()=>true,worldSources});
     injectionSuspended=mappedPrimary?.controls?.immersedSourceEnabled!==true;
    }catch{
     injectionSuspended=true;
    }
   }
   return {
    domainGuide:domainGuide(),
    fields:domainFields(),
    firePlayback:{active:Boolean(volume?.isActive()),paused:volume?.isActive()?volume.isSimulationPaused():null},
    fireEmitter:{
     registered:Boolean(primary),
     authoredPresent:Boolean(present()&&primary),
     active:Boolean(volume?.isActive()),
     id:primary?.id??null,
     emissionEnabled:primary?primary.emissionEnabled!==false:false,
     pose:primary?structuredClone(primary.transform):{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},
     sources:structuredClone(activeSources),
     domain:'translated-world-aligned-volume',
     domainTranslation:[...translation],
     domainScale:scale,
     followSource:plan?.flameDomainFollowSource??true,
     source:null,
     effectiveMode:null,
     authoredSourceLaw:sourceLaw,
     basinSource:prepared?.source?{presetId:prepared.source.presetId,label:prepared.source.label??null}:null,
     injectionSuspended,
     adaptiveMaterialState:adaptiveRuntime,
    },
    fireSettings:prepared?.settings?structuredClone({...prepared.settings,...(prepared.source?{source:{presetId:prepared.source.presetId,label:prepared.source.label??null}}:{})}):null,
    fireCoverage:fineOptions?plainCloneableData({options:fineOptions,...fineCoverageController.read(),...fineCoverageStatus}):null,
    fireAdaptiveMaterial:adaptiveValue,
    fireAdaptiveMaterialState:adaptiveRuntime,
    fireAdaptiveMaterialObservation:{...adaptiveMaterialObservation},
    fireSettingsWarning:prepared?.warning??null,
    water:readWater(),
    fireLighting:structuredClone(lightingStatus),
    surfaces:{volume:{visible:!transport}},
   };
  },
  createFireLightReceiver:(base,depth,normal)=>createSceneFireLightReceiver({THREE,sharedGpu:readGpu(),renderer:renderResources.renderer,scene,camera,sceneGiProxies:ordinary.giProxies,routeParams:route(),
   readLightField:()=>volume?.fireIrradianceLightField()??null,createFireLightFieldShadow,createFireShadowCasters,renderFireShadowBatch,retain:owner=>receiverOwners.add(owner)},base,depth,normal),
  drawOperations:{beforeDraw(){},syncProxies(){},readPhysicalCamera:()=>volume?.emissiveCameraState(),renderFlameHDR(frame){
   hdr??=createSceneFlameHDR({renderer:renderResources.renderer,camera,device:readGpu().device,bloom:ordinary.bloom,decorate:node=>ordinary.decorateOutput(node)});
   return hdr.render({...frame,physical:volume.emissiveCameraState()});
  }},
  onWaterError(error,fallback){waterSignature=null;waterFeature.fail(error);syncTransport();fallback();},
  applyFrameInputs(_input,ctx){check(ctx);},
  assertRecordSupported(record){if(record.type===LOCAL_LIQUID_EMITTER_TYPE){assertWaterRecord(record);return;}if(record.type!==FLAME_EMITTER_TYPE)throw Error('Unsupported worker domain not mounted: '+record.type);checkedFireSourceRecord(record);},
  loaders:{flame(record,options){options.context?.assertCurrent();const source=checkedFireSourceRecord(record),object=createFlameEmitterHandle(THREE);applySceneObjectTransformState(object,source.transform);
   pendingHandles.add(object);scene.add(object);ordinary.registerSceneObject(object,source,{activate:options.activate});pendingHandles.delete(object);return object;},
   water(record,options){options.context?.assertCurrent();assertWaterRecord(record);if(!waterFeature.setup)throw Error('Water setup must be applied before source construction');const {object}=createLocalLiquidEmitterObject(THREE,record,{sampling:waterFeature.setup.waterSampling});pendingHandles.add(object);scene.add(object);ordinary.registerSceneObject(object,record,{activate:options.activate});pendingHandles.delete(object);return object;}},
  restoreOperations:{flamePose(id,pose){const record=ordinary.workingScene.objects.find(row=>row.id===id);if(!record)throw Error('Flame source absent: '+id);applySceneObjectTransformState(record.object,pose);}},
  replacement:{selection:{fields:()=>[...(present()?['flame-field']:[]),...(waterFeature.setup?['water-field']:[])]}},
  document:{
   assertSupported(data,next){
    checkParticleSetup(data.opticalParticleSetup);
    if(data.postprocessing?.dof?.enabled)throw Error('DOF presentation is not mounted in this worker constructor');
    if(data.backdrop===true)throw Error('Backdrop presentation is not mounted in this worker constructor');
    if(next.localLiquid){const sources=(next.objects??[]).filter(row=>row.type===LOCAL_LIQUID_EMITTER_TYPE);if(!sources.length)throw Error('Water simulation requires an authored source');for(const source of sources)assertWaterRecord(source);}
    if(next.sceneCamera?.activeId)throw Error('Output-camera presentation is not mounted yet');
   },prepareDocument,
   async beforeReplace(data,next,meta){
    check(meta.context);
    const cached=preparedDocuments.get(next);
    if(!cached)throw Error('Scene fire settings were not prepared');
    const outgoing=volume,generation=ordinary.workingScene.generation;
    const running=outgoing?.isActive(),lit=!!radiance;
    const lighting=radiance?.liveLightingState?.()?.requested;
    // Cancellation belongs to the incoming file. Restore only the outgoing
    // owner that is still mounted, without resuming a dormant volume.
    const retained=()=>!retiring&&volume===outgoing&&ordinary.workingScene.generation===generation;
    async function rollback(){
     if(!retained())return;
     if(running&&!outgoing.isActive())await outgoing.setActive(true);
     if(!retained())return;
     if(lit&&!radiance){
      await mountLighting({assertCurrent(){if(!retained())throw Error('Outgoing fire was replaced');}});
      if(lighting)radiance?.configureLiveLighting?.(lighting);
      prepareSurfaceMaterials();
     }
     syncTransport();
    }
    function commit(){
     check(meta.context);
     if(volume){releaseParticles();volume.setSceneCompositionPresentation(Boolean(next.composition));}
     colliders.clear();
     accept(data,next,cached.values,meta.context,cached.rendering);
     priorFire=null;waterSignature=null;waterFeature.clear();waterFeature.setup=structuredClone(cached.waterSetup);
     waterPreview=false;documentData=null;configured=null;sourceSignature=null;
    }
    try{
     if(volume)await volume.setActive(false);
     check(meta.context);
     await releaseRadiance();
     check(meta.context);
    }catch(error){
     try{await rollback();}catch(cause){throw new AggregateError([error,cause],error.message+' (restoring outgoing fire failed: '+cause.message+')');}
     throw error;
    }
    if(meta.deferCommit)return {commit,rollback};
    commit();return {};
   },
   async afterReplace(data,next,meta,startupPhase){
    const ctx=meta.context;
    check(ctx);documentData=data;plan=next;configure();
    if(collisionEnabled())startupPhase?.('Preparing fire collisions');
    await prepareCollision(ctx);
    if(volume){
     const active=present()&&ordinary.visible('flame-field');
     if(active)startupPhase?.('Starting fire simulation');
     await volume.setActive(active);check(ctx);
     if(adaptiveMaterialObservation.header)volume.observeAdaptiveMaterial(adaptiveMaterialObservation);
     await mount(ctx,{startupPhase,particles:data.opticalParticleSetup});
    }
    if(waterFeature.setup){
     startupPhase?.('Restoring water setup');
     await waterOperation(ctx,()=>waterFeature.restore());
    }
   },
  },
  membership:{domains:{[LOCAL_LIQUID_EMITTER_TYPE]:{removed(entry){
   if(entry.localLiquidEmitter.mode==='finite_drop')syncDropPreviews();
  }}}},
  authoring:{
   transformed(row){if(row.localLiquidEmitter?.mode==='finite_drop')syncDropPreviews();},
   sources,
   fireInspector,
   domainGuide,domainPlacement,
   fields:domainFields,
   checkTransform(row,pose){
    if(row.type===FLAME_EMITTER_TYPE){checkedFireSourceRecord({...ordinary.authored.records.serialize(row),transform:pose});return;}
    if(row.type===LOCAL_LIQUID_EMITTER_TYPE){normalizeLocalLiquidEmitter(row.localLiquidEmitter,pose);return;}
    throw Error('Transform owner is not mounted: '+row.type);
   },
   capture(){
    if(prepared&&Object.entries(prepared.controls).some(([key,value])=>JSON.stringify(readFlameControls()[key])!==JSON.stringify(value)))throw Error('Fire controls changed outside the saved settings owner; saving would lose those changes');
    return {...(recoveryState?.particles?{opticalParticleSetup:recoveryState.particles}:captureParticles()),composition:savedComposition(),fireSettings:prepared?.settings??null,volumePrimitives:plan?.volumePrimitives,
     flameDomainTranslation:plan?.flameDomainTranslation,flameDomainScale:plan?.flameDomainScale??1,flameDomainFollowSource:plan?.flameDomainFollowSource??true,
     flameWorldFrame:recoveryState?.world??volume?.worldFrame?.()??plan?.flameWorldFrame??null,localLiquid:waterFeature.setup,postprocessing:{fireLighting:structuredClone(rendering)}};
   },
  },
  foregroundCommands:{
   'fire.configureLighting'(patch,ctx){
    check(ctx);if(!radiance?.configureLiveLighting)throw Error('Distributed flame lighting is unavailable in this scene');
    radiance.configureLiveLighting(scenePatch(patch));prepareSurfaceMaterials();return radiance.liveLightingState();
   },
   'fire.setOpticalParticles'(settings,ctx){
    check(ctx);if(!volume?.isActive())throw Error('An active flame is required');
    settings=scenePatch(settings);
    if(!settings||!Object.keys(settings).length||Object.keys(settings).some(key=>!['enabled','coverage','pixelFloor','maxFootprint'].includes(key))||('enabled' in settings&&typeof settings.enabled!=='boolean'))throw Error('Expected a particle toggle or coverage edit');
    return volume.setOpticalParticles(settings);
   },
   'fire.pause'({paused}={},ctx){
    check(ctx);
    if(typeof paused!=='boolean')throw Error('Fire playback requires a Boolean');
    if(!volume?.isActive())throw Error('An active flame is required');
    return volume.setSimulationPaused(paused);
   },
   'water.pause'({paused}={},ctx){check(ctx);if(typeof paused!=='boolean')throw Error('Water pause requires a Boolean');if(!waterFeature.host)throw Error('Release water before changing playback');waterFeature.setPaused(paused);return {ui:{water:readWater()}};},
   'water.reset'(_input,ctx){check(ctx);if(!waterFeature.setup)throw Error('Add a water source');waterSignature=null;waterFeature.reset();syncTransport();return {ui:{water:readWater()}};},
  },
  commands:{'fire.grid'(_input,ctx){check(ctx);return fireInspector.grid();},
   async 'fire.sampleCollision'(_input,ctx){
    check(ctx);if(!volume?.isActive())throw Error('An active flame is required');
    const {status,runtime}=await volume.sampleSceneCollisionMask();check(ctx);
    return {status,runtime};
   },
   'fire.liveLighting'(_input,ctx){check(ctx);return radiance?.liveLightingState?.()??null;},
   'fire.readOpticalParticles'(_input,ctx){
   check(ctx);if(!volume?.isActive())throw Error('An active flame is required');
   const {effective,reason}=volume.opticalParticleState();
   return {settings:volume.opticalParticleSettings(),sceneOwnsSetup:Boolean(documentData?.opticalParticleSetup),effective,reason,generation:ordinary.workingScene.generation};
  },'fire.inspect'({id},ctx){check(ctx);return fireInspector.inspect(id);},'water.release'(_input,ctx){return waterOperation(ctx,()=>waterFeature.release());},'water.read'(_input,ctx){check(ctx);return readWater();},'fire.read'(_input,ctx){check(ctx);return {active:Boolean(volume?.isActive()),present:present(),source:prepared?.source?{presetId:prepared.source.presetId}:null,lighting:structuredClone(lightingStatus)};}},
  async retire(ctx){ctx.assertCurrent();retiring=true;if(volume)releaseParticles();if(volume)await volume.setActive(false);colliders.clear();await colliders.whenIdle();await releaseRadiance();for(const owner of receiverOwners){await owner.dispose();receiverOwners.delete(owner);}for(const object of pendingHandles){object.removeFromParent();object.traverse(node=>{node.geometry?.dispose();for(const material of [].concat(node.material??[]))material.dispose();});pendingHandles.delete(object);}waterSignature=null;waterFeature.clear();volume=null;},
 };
 return shell;
}
