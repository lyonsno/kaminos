import {syncWorkerSpot,constructWorkerObject,ordinaryObjectType} from './scene-worker-objects.mjs';
import {checkedSceneLightRecord} from './scene-spot-light.mjs';
import {createSceneAppearanceResources,SCENE_HDR_PRESETS} from './scene-appearance-resources.mjs';
import {createSceneAOState} from './scene-ao-state.mjs';
import {createSceneEnvironmentState} from './scene-environment-state.mjs';
import {resolveSceneGIControlState} from './scene-gi-settings.mjs';
import {resolveReflectionSettings} from './scene-reflection-settings.mjs';
import {createSceneDisplayOwner} from './scene-display-owner.mjs';
import {createSceneBloom,checkedSceneBloom} from './scene-bloom.mjs';
import {bloom} from './scene-bloom-node.mjs';
import {createSelectionFeedback} from './scene-selection-feedback.mjs';
import {createSceneEmissiveCamera,applySceneEmissiveCamera} from './scene-emissive-camera.mjs';
import {createSceneFrameRuntime} from './scene-frame-runtime.mjs';
import {createSceneDrawRuntime} from './scene-draw-runtime.mjs';
import {createSimFrameCoordinator} from './mls-juice-contract.mjs';
import {createWorkingScene} from './working-scene.mjs';
import {createAuthoredSceneRuntime,restoreAuthoredSceneRecord} from './scene-authored-runtime.mjs';
import {createSceneWorkerAuthoring} from './scene-worker-authoring.mjs';
import {assertSelectionScene} from './scene-worker-editing.mjs';
import {buildSceneDocument} from './scene-persistence-core.js';
import {savedSceneLocation} from './scene-authoring.mjs';
import {createSceneDocumentApplication} from './scene-document-application.mjs';
import {createSceneGltfLoaderClass} from './scene-gltf-loader.mjs';
import {createSceneGlbLoader} from './scene-glb-loader.mjs';
import {sceneObjectTransformState,applySceneObjectTransformState,getMaterialStateForObject,applyMaterialStateToObject} from './scene-object-state.mjs';
import {createSceneMaterials} from './scene-material-recipes.mjs';
import {sceneRadianceSourceMaterial,sceneRadianceMaterialChain} from './scene-radiance.mjs';
import {sceneMaterialPrograms} from './scene-material-programs.mjs';
import {createSceneBeautyLodController} from './scene-lod-budget.mjs';
import {createGiProxyRegistry} from './scene-gi-proxies.mjs';
import {disposeOwnedSceneTree} from './workbench-scene-host.mjs';
import {readAssetBytes} from './asset-input-preparation.mjs';
import {prepareArrivedMeshMaterials,planArrivalStudioLights,inspectArrivalMaterialProfile,DEFAULT_STUDIO_LOOK_ID,resolveStudioLook,resolveAssetArrivalMode,createLoadingTelemetryTracker} from './asset-arrival.mjs';
import {resolveSceneWorkerStartupInput} from './scene-worker-startup-input.mjs';
import {checkedCameraView} from './scene-camera-views.mjs';
import {checkedViewportDisplay} from './viewport-display-settings.mjs';
import {sceneItemVisible,withViewportVisibility} from './scene-visibility.mjs';
import {createLightingPreparation,compileSceneLighting} from './scene-lighting-compile.mjs';
import {borrowViewportVisibility,withViewportVisibilityAsync} from './scene-visibility.mjs';
import {createViewportShading} from './viewport-shading.mjs';
import {prepareNavigationGeometry} from './scene-navigation.mjs';

const paramsFor=payload=>new URL(payload.location?.href??payload.location??'http://localhost/').searchParams;
const required=(value,name)=>{if(typeof value!=='function')throw Error(`Ordinary worker scene requires ${name}`);return value;};
function mergeCommands(...maps){const result=Object.create(null);for(const map of maps)for(const [key,value]of Object.entries(map??{})){
 if(Object.hasOwn(result,key))throw Error(`Ordinary scene command collision: ${key}`);result[key]=required(value,key);
}return result;}

// One ordinary scene, using the renderer/device retained by the common runtime.
// Allocation is deferred until initialize so failed construction still has its
// cleanup owner. Fire, water and their document meaning come from createDomains.
export function createSceneWorkerSceneResources(context){
 const {THREE,scene,camera,renderResources,sharedGpu,payload,viewport,createDomains,services={}}=context;
 required(createDomains,'createDomains');required(viewport,'viewport');
 const workingScene=createWorkingScene(),ao=createSceneAOState(),environment=createSceneEnvironmentState({presets:SCENE_HDR_PRESETS});
 let appearance=null,authored=null,document=null,domains=null,frames=null,display=null,sceneBloom=null,selection=null,materials=null,beautyLods=null,giProxies=null;
 let started=false,retiring=false,attached=false,frameCount=0,draw=null,output=null,shading=null,domainRetired=false,rootsRetired=false;
 let lightingPreparation=null,volume=null,lightingHeld=false,documentHolds=0,authoring=null,documentTemplate=null,prepareMesh=null;
 let presentationHeld=false,presentationReleased=false,presentationRestored=false;
 let gi=resolveSceneGIControlState(),reflections=resolveReflectionSettings(),bloomSettings=checkedSceneBloom({enabled:paramsFor(payload).get('scene_bloom')==='1',composeFlame:paramsFor(payload).get('scene_bloom')==='1'}),ground={},editorDisplay=checkedViewportDisplay(),startup=null,fireLightingWitnessMuted=false;
 let arrival={sceneKind:'static-asset',lookId:DEFAULT_STUDIO_LOOK_ID,studioLightsEnabled:true,materialTuningEnabled:false,bounds:null,materialProfile:inspectArrivalMaterialProfile([]),plan:null};
 const graphs=new Map(),wireMaterials=[],pendingRoots=new Set(),stops=[],lightingProxyRoots=new Map();
 const renderer=()=>renderResources.renderer,lighting=()=>renderResources.lighting;
 const readSharedGpu=typeof context.readSharedGpu==='function'?()=>context.readSharedGpu():()=>sharedGpu;
 const queue=()=>readSharedGpu()?.device?.queue;
 const params=new URL(payload.location?.href??payload.location??'http://localhost/').searchParams;
 const current=ctx=>{required(ctx?.assertCurrent,'current command context');ctx.assertCurrent();if(retiring)throw Error('Ordinary scene is retiring');};
 const report=(ctx,ui)=>ctx?.report?.({ui});
 const visible=id=>sceneItemVisible(id,editorDisplay.hiddenIds,workingScene);
 const roots=()=>[scene,...workingScene.retainedObjects().map(e=>e.object),...workingScene.suspendedObjects().map(e=>e.object)];
 function disposeRoot(root){
  if(root.userData?.kaminosSceneObject?.type==='light'||root.isLineSegments){
   const spot=root.getObjectByProperty('isSpotLight',true);
   if(spot){
    if(lightingPreparation&&!retiring&&!presentationHeld)lightingPreparation.deferDisposal(()=>spot.dispose());
    else spot.dispose();
   }
  }
  materials?.releaseObject(root);beautyLods?.release(root);giProxies?.release(root);
  disposeOwnedSceneTree(root,roots(),[scene.environment,scene.background]);pendingRoots.delete(root);
 }
 // Only the initial attachment drives the startup veil. Keep byte updates on
 // their existing UI channel without restarting the phase clock for each one.
 let startupPhase=null;
 const assetPhases={'reading-file':'Reading scene assets',downloading:'Downloading scene assets',
  decoding:'Decoding scene geometry','preparing-geometry':'Preparing scene geometry','preparing-materials':'Preparing scene materials'};
 const telemetry=createLoadingTelemetryTracker({onChange:value=>{
  if(value.primary?.id==='asset')startupPhase?.(assetPhases[value.primary.phase]);
  activeContext?.report?.({ui:{loading:value}});
 }});
 let activeContext=null;
 // Page requests can outpace Three's independent worker animation tick.
 // Claim a fresh node frame only for an admitted draw. Nested passes still
 // share its ID, and a replacement renderer starts with its own clock.
 const lastDrawIds=new WeakMap();
 function beginSceneDraw(){
  const active=renderer(),frame=active.inspector?.nodeFrame;
  if(!frame)return;
  if(lastDrawIds.get(frame)===frame.frameId)frame.update();
  // Both a stalled animation tick and compileAsync can leave Info one
  // frame behind. Preserve work already counted on a fresh animation tick.
  if(active.info.autoReset&&active.info.frame!==frame.frameId)active.info.reset();
  active.info.frame=frame.frameId;
  lastDrawIds.set(frame,frame.frameId);
 }
 function frameState(now){
  const value=domains.readFrameState(now);
  if(!value||typeof value.then==='function'||typeof value.radianceReady!=='boolean'||typeof value.transportRequired!=='boolean'
   ||['flame','water','ash'].some(name=>typeof value.simInputs?.[name]?.active!=='boolean'))throw Error('Ordinary scene requires live simulator state and render admission');
  return value;
 }
 function replanAppearance(){
  arrival.plan=planArrivalStudioLights({...arrival,groundY:ground.height??-.85});
  lighting()?.sceneGI.setOpticalFinish(resolveStudioLook(arrival.lookId).opticalFinish);
  if(appearance?.studio)appearance.applyStudio();appearance?.applyEnvironment();
 }
 function syncLighting(){
  const graph=lighting();if(!graph)return;
  const value=ao.read();for(const [field,key]of [['radius','radius'],['scale','scale'],['thickness','thickness'],['falloff','distanceFallOff']])graph.aoPass[key].value=value[field];
  graph.aoIntensity.value=value.enabled?value.intensity:0;
  graph.sceneGI.setSettings(gi);graph.sceneGI.setEstimatorSettings(gi.estimator);graph.sceneGI.reflections.setSettings(reflections);graph.syncReflections();
  display?.rebuild();
 }
 function settings(){return {ao:ao.document(),environment:environment.document(),gi:structuredClone(gi),reflections:structuredClone(reflections),ground:{...ground},editorDisplay:structuredClone(editorDisplay),arrival:structuredClone(arrival)};}
 function checkSettings(data){
  // Pure admission precedes asynchronous preparation and document mutation.
  const nextGI=resolveSceneGIControlState(data.postprocessing?.sceneGI??{}),nextReflections=resolveReflectionSettings(data.postprocessing?.reflections??{});
  const nextBloom=checkedSceneBloom(data.postprocessing?.bloom??{}),nextDisplay=checkedViewportDisplay(data.editorDisplay??{});
  const nextAO=createSceneAOState();if(data.postprocessing?.ao)nextAO.restoreDocument(data.postprocessing.ao);
  const nextEnvironment=createSceneEnvironmentState({presets:SCENE_HDR_PRESETS});if(data.environment)nextEnvironment.restoreDocument(data.environment);
  const savedGround=data.environment?.ground??{},nextGround={height:savedGround.height??-.85,visible:savedGround.visible??true,color:savedGround.color??'#808080',roughness:savedGround.roughness??.65,metalness:savedGround.metalness??0};
  if(!Number.isFinite(nextGround.height)||typeof nextGround.visible!=='boolean'||!Number.isFinite(nextGround.roughness)||!Number.isFinite(nextGround.metalness))throw Error('Invalid scene ground settings');
  const nextCamera=data.camera?checkedCameraView({...data.camera,up:data.camera.up??[0,1,0],fov:data.camera.fov??camera.fov,near:data.camera.near??camera.near,far:data.camera.far??camera.far}):null;
  return {nextGI,nextReflections,nextBloom,nextDisplay,nextAO,nextGround,nextCamera};
 }
 function applySettings(data,ctx){
  current(ctx);
  const {nextGI,nextReflections,nextBloom,nextDisplay,nextAO,nextGround,nextCamera}=checkSettings(data);
  gi=nextGI;reflections=nextReflections;bloomSettings=nextBloom;ground=nextGround;editorDisplay=nextDisplay;ao.patch(nextAO.read());
  if(data.environment)environment.restoreDocument(data.environment);
  if(nextCamera){context.cameraTarget?.fromArray(nextCamera.target);camera.position.fromArray(nextCamera.position);camera.up.fromArray(nextCamera.up??[0,1,0]);camera.lookAt(...nextCamera.target);for(const key of ['fov','near','far','zoom'])if(nextCamera[key]!==undefined)camera[key]=nextCamera[key];camera.updateProjectionMatrix();camera.updateMatrixWorld(true);}
  if(appearance?.ground)appearance.applyGround(ground);
  syncLighting();sceneBloom?.set(nextBloom);replanAppearance();
  if(appearance&&data.environment)appearance.environment.select(environment.read().name??'studio');
 }
 function assertOrdinarySupport(data,plan){
  checkSettings(data);
  // These need their actual presentation owners; the root's support callback
  // must implement/accept them before a document can clear the current scene.
  const supported=domains.document.assertSupported(data,plan);
  if(supported&&typeof supported.then==='function'){Promise.resolve(supported).catch(()=>{});throw Error('Scene document support must be synchronous');}
  if(supported===false)throw Error('Scene document support refused');return supported;
 }
 function registerLightingProxy(root){
  if(lightingProxyRoots.has(root))throw Error('Lighting proxy is already registered');
  const entry={release:lighting()?.sceneGI.surfaceLighting.registerProxyRoot(root)??null};lightingProxyRoots.set(root,entry);
  return()=>{entry.release?.();lightingProxyRoots.delete(root);entry.release=null;};
 }
 function buildPresentation(ctx){
    renderResources.initializeLighting(ctx);current(ctx);
    for(const [root,entry]of lightingProxyRoots)entry.release=lighting().sceneGI.surfaceLighting.registerProxyRoot(root);
    syncLighting();lighting().sceneGI.setOpticalFinish(resolveStudioLook(arrival.lookId).opticalFinish);
    const preparePasses=()=>gi.mode==='combined'?[lighting().sceneGI.source,lighting().sceneGI.beauty]:[lighting().prePass,lighting().scenePass];
    const frameOptions=()=>({viewportHeight:viewport().height*viewport().pixelRatio,pinnedObjects:new Set(workingScene.selection.ids)});
    const preparation=createLightingPreparation({
     hold(value){lightingHeld=value;return syncVolumeHold();},
     compile:({retryFailed})=>withViewportVisibilityAsync(workingScene.objects,visible,async()=>{await beautyLods.whenIdle();return compileSceneLighting(renderer(),preparePasses(),{retryFailed,visibility:()=>beautyLods.borrowFrame(camera,frameOptions())});}),
     liveCompile:options=>compileLive(preparePasses(),options),
     // Disposal can outlive the command. The host rejects progress on an
     // aborted request, but the outgoing lighting still has to finish retiring.
     onStatus(value){if(!activeContext?.signal?.aborted)report(activeContext,{lightingPreparation:value});}});
    function compileLive(passes,options){
     return compileSceneLighting(renderer(),passes,{...options,live:true,visibility:()=>{
      const restoreVisibility=borrowViewportVisibility(workingScene.objects,visible),restoreBeauty=beautyLods.borrowFrame(camera,frameOptions());
      return()=>{restoreBeauty();restoreVisibility();};
     }});
    }
    // Share renderer serialization with ordinary edits, without inheriting
    // their draw hold or failure state. A failed candidate owns no live inputs.
    const target=renderer(),device=readSharedGpu()?.device;
    const lifetime=new AbortController();
    let staging=null;
    function stageReceivers(build,wanted,demand){
     const signal=AbortSignal.any([demand,lifetime.signal]);
     const cancelled=new Promise(resolve=>signal.addEventListener('abort',()=>resolve([]),{once:true}));
     const active=()=>!signal.aborted&&lightingPreparation===owner&&!retiring&&(!presentationHeld||presentationRestored)
      &&renderer()===target&&!target._isDeviceLost&&readSharedGpu()?.device===device&&wanted();
     // Resolve the displayed detail before cloning. Loading it inside the
     // renderer lock would serialize unrelated lighting changes behind I/O.
     const inView=run=>withViewportVisibility(workingScene.objects,visible,()=>beautyLods.withFrame(camera,frameOptions(),run));
     const task=(async()=>{
      if(!active())return true;
      await Promise.race([beautyLods.prepareFrame(camera,frameOptions()),cancelled]);
      if(!active())return true;
      return preparation.withRenderer(async()=>{
       if(!active())return true;
       const passes=preparePasses(),{revision}=preparation.state(),candidate=inView(()=>build());
       candidate.resumeLights=()=>revision===preparation.state().revision;
       const sameOwner=()=>active()&&candidate.resumeLights()&&preparePasses().every((pass,i)=>pass===passes[i]);
       const current=()=>sameOwner()&&inView(candidate.matches);
       const refresh=()=>sameOwner()&&inView(candidate.refresh);
       let promoted=false;
       try{
        promoted=await compileLive(passes,{candidate,isCurrent:current,refresh,retryFailed:true,cancelled,signal});
        return promoted||!active();
       }catch(error){
        // A shared-uniform edit can keep a successful graph, but a failure
        // for the old values must not prevent trying the current ones.
        if(sameOwner()&&inView(()=>candidate.matches({rejection:true})))throw error;
        return !active();
       }finally{if(!promoted)candidate.discard();}
      });
     })();
     staging=task.catch(()=>{});
     return task;
    }
    function admitPreparation(cleanup=false){
     if(lightingPreparation!==owner||(!cleanup&&(retiring||(presentationHeld&&!presentationRestored))))throw Error('Ordinary scene presentation is held');
    }
    // Forward work through one lifetime fence. In particular retry's original
    // closure calls request internally, so spreading it would bypass admission.
    const owner=Object.freeze({state:preparation.state,
     async whenIdle(){try{await preparation.whenIdle();}finally{await staging;}},
     stageReceivers:target.beginLightingPreparation?stageReceivers:undefined,
     cancelStaging:()=>lifetime.abort(),
     request(change){admitPreparation();return preparation.request(change);},
     retry(){admitPreparation();return preparation.retry();},
     withRenderer(operation){admitPreparation();return preparation.withRenderer(()=>{admitPreparation();return operation();});},
     deferDisposal(dispose){admitPreparation();return preparation.deferDisposal(dispose);},
     setExternalHold(value){admitPreparation(!Boolean(value));return preparation.setExternalHold(value);},
    });
    lightingPreparation=owner;
    selection=createSelectionFeedback(camera);selection.setStyle({width:editorDisplay.outlineWidth,opacity:editorDisplay.outlineOpacity});
    shading=createViewportShading({createWireMaterial:()=>{const material=new THREE.MeshBasicNodeMaterial({color:0x15181c,wireframe:true,transparent:true,opacity:.42,depthWrite:false,side:THREE.DoubleSide});wireMaterials.push(material);return material;}});
    sceneBloom=createSceneBloom({bloom,convertToTexture:THREE.TSL.convertToTexture,vec4:THREE.TSL.vec4,rebuild:()=>display?.rebuild(),redraw(){},initial:bloomSettings});
    display=createSceneDisplayOwner({THREE,graphs,readSettings:()=>({...frameState(),...gi,sharedDeviceAvailable:!!readSharedGpu()?.device}),
     readResources:()=>({...lighting(),sceneBloom,selectionFeedback:selection}),createFireLightFieldReceiverPass:(...args)=>required(domains.createFireLightFieldReceiverPass??domains.createFireLightReceiver,'fire light-field receiver')(...args),createSceneEmissiveCamera,onOutput:value=>{output=value;output?.fireLightFieldPass?.setWitnessMute?.(fireLightingWitnessMuted);}});
    display.rebuild();
    current(ctx);
 }
 async function releasePresentation(ctx){
  // Each successful release drops its handle; a throwing release remains owned
  // for Retry. Authored roots, material recipes and LOD/proxy registries survive.
  ctx.assertCurrent();
  if(lightingPreparation){try{await lightingPreparation.whenIdle();}catch(error){if(!lightingPreparation.state().error)throw error;}ctx.assertCurrent();}
  appearance?.invalidateEnvironment();ctx.assertCurrent();
  for(const entry of lightingProxyRoots.values()){entry.release?.();entry.release=null;}ctx.assertCurrent();
  for(const [key,graph]of graphs){await graph.sceneEmissiveCamera?.dispose?.();graphs.delete(key);ctx.assertCurrent();}
  if(selection){await selection.dispose();selection=null;ctx.assertCurrent();}
  while(wireMaterials.length){await wireMaterials.at(-1).dispose();wireMaterials.pop();ctx.assertCurrent();}shading=null;
  if(sceneBloom){bloomSettings=sceneBloom.read().settings;await sceneBloom.dispose();sceneBloom=null;ctx.assertCurrent();}
  await renderResources.retireLighting(ctx);ctx.assertCurrent();
  lightingPreparation=null;lightingHeld=false;display=null;output=null;presentationReleased=true;presentationRestored=false;
 }
 const ordinary=Object.freeze({scene,camera,renderResources,workingScene,viewport,
  get sharedGpu(){return readSharedGpu();},
  get appearance(){return appearance;},get lighting(){return lighting();},get display(){return display;},get frames(){return frames;},get authored(){return authored;},get document(){return document;},get materials(){return materials;},get beautyLods(){return beautyLods;},get giProxies(){return giProxies;},
  get bloom(){return sceneBloom;},decorateOutput:node=>selection.output(node),
  get lightingPreparation(){return lightingPreparation;},get surfaceLighting(){return lighting()?.sceneGI.surfaceLighting;},
  get output(){return output;},get coordinator(){return coordinator;},readSettings:settings,get editorDisplay(){return editorDisplay;},applySettings,visible,
  get sources(){return domains?.authoring?.sources;},get startup(){return startup;},get editState(){return authoring?.editState?.()??null;},
  readBounds(){const box=new THREE.Box3();for(const row of workingScene.objects)if(row.object&&row.type!=='light'&&row.type!=='camera')box.expandByObject(row.object);return box.isEmpty()?null:{min:box.min.toArray(),max:box.max.toArray()};},
  rebuildDisplay:()=>display.rebuild(),registerSceneObject:(...args)=>authored.registerSceneObject(...args),
  setArrival(patch){arrival={...arrival,...structuredClone(patch)};replanAppearance();},
 });
 const coordinator=createSimFrameCoordinator();
 function plainCloneable(value,seen=new WeakSet()){
  if(value===null||typeof value!=='object')return typeof value==='function'||typeof value==='symbol'?undefined:value;
  if(seen.has(value))return undefined;
  if(ArrayBuffer.isView(value))return Array.from(value);
  if(Array.isArray(value)){seen.add(value);return value.map(item=>plainCloneable(item,seen)).filter(item=>item!==undefined);}
  const proto=Object.getPrototypeOf(value);
  if(proto!==Object.prototype&&proto!==null)return typeof value.toArray==='function'?value.toArray():undefined;
  seen.add(value);const out={};
  for(const [k,v] of Object.entries(value)){const clean=plainCloneable(v,seen);if(clean!==undefined)out[k]=clean;}
  return out;
 }
 function readReflectionsUi(){
  const live=plainCloneable(lighting()?.sceneGI?.reflections?.state?.())??{enabled:Boolean(reflections.enabled),effective:Boolean(reflections.enabled)};
  return {...live,enabled:Boolean(reflections.enabled),settings:{...reflections},effective:Boolean(live.effective)&&(gi.mode==='gtao'||gi.view==='scene')};
 }
 function readFireLightingUi(domainLighting){
  if(output?.fireLightFieldPass?.debugState){
   const state=plainCloneable(output.fireLightFieldPass.debugState())??{};
   return {...state,witnessMuted:Boolean(state.witnessMuted),witnessMuteRequested:fireLightingWitnessMuted};
  }
  if(domainLighting&&typeof domainLighting==='object'){
   const state=plainCloneable(domainLighting)??{};
   return {...state,witnessMuted:false,witnessMuteRequested:fireLightingWitnessMuted};
  }
  let requested=false;
  try{requested=Boolean(domains&&frameState().fireLightFieldRoute);}catch{}
  return {identity:'world-position-fire-light-field-receiver-pass-v0',requested,status:'pass-not-constructed',witnessMuted:false,witnessMuteRequested:fireLightingWitnessMuted};
 }
 const sceneForegroundCommands={
  'rendering.setGI'(input,ctx){
   current(ctx);assertSelectionScene(workingScene,input,'rendering');
   const patch=input?.patch??input??{};
   gi=resolveSceneGIControlState({...gi,...patch});
   syncLighting();
   output?.fireLightFieldPass?.setWitnessMute?.(fireLightingWitnessMuted);
   return {result:structuredClone(gi),ui:shell.readUi()};
  },
  'rendering.setReflections'(input,ctx){
   current(ctx);assertSelectionScene(workingScene,input,'rendering');
   const patch=input?.patch??input??{};
   reflections=resolveReflectionSettings({...reflections,...patch});
   syncLighting();
   output?.fireLightFieldPass?.setWitnessMute?.(fireLightingWitnessMuted);
   return {result:readReflectionsUi(),ui:shell.readUi()};
  },
  'rendering.muteFireLighting'(input,ctx){
   current(ctx);assertSelectionScene(workingScene,input,'rendering');
   fireLightingWitnessMuted=Boolean(input?.muted);
   const receipt=output?.fireLightFieldPass?.setWitnessMute
    ? plainCloneable(output.fireLightFieldPass.setWitnessMute(fireLightingWitnessMuted))
    : {error:'fire-light-field-pass-not-constructed',witnessMuteRequested:fireLightingWitnessMuted};
   return {result:receipt,ui:shell.readUi()};
  },
 };
 const shell={ordinary,projection,
  readUi(){const contributed=domains?.readUi?.()??{},groundY=ground.height??-.85;return {...contributed,
   rendering:{gi:structuredClone(gi),reflections:readReflectionsUi()},
   ground:{center:[0,groundY,0],height:groundY,radius:5,visible:(ground.visible??true)&&(editorDisplay?.floor!==false)},
   editorDisplay:structuredClone(editorDisplay),
   transformSettings:{orientation:'world',pivot:'median',explicit:true},
   fireLighting:readFireLightingUi(contributed.fireLighting),
   environmentLoading:appearance?.environment.read()??null,lightingPreparation:lightingPreparation?.state()??null,loading:telemetry.read(),
   surfaces:{...contributed.surfaces,scene:{...contributed.surfaces?.scene,active:attached&&!presentationHeld}},
  };},
  get lightingOptions(){return appearance?.lightingOptions;},get frames(){return frames;},
  get initialVolumeActive(){return domains?.initialVolumeActive;},get volumeOptions(){return domains?.volumeOptions;},get commands(){return commandMap;},get foregroundCommands(){return mergeCommands(authoring?.commands,domains?.foregroundCommands,sceneForegroundCommands);},
  async initialize(ctx){
   current(ctx);if(started)throw Error('Ordinary scene initialization already attempted');started=true;activeContext=ctx;
   try{
    startup=resolveSceneWorkerStartupInput(payload);
    if(startup.preferences?.studioLook)arrival.lookId=startup.preferences.studioLook;
    domains=createDomains({...context,ordinary});
    if(domains&&typeof domains.then==='function'){Promise.resolve(domains).catch(()=>{});throw Error('Scene domain constructor must return its retained shell synchronously');}
    for(const name of ['initialize','prepareVolume','attachVolume','retire','readFrameState','readDrawSettings','readDrawResources'])required(domains?.[name],`domains.${name}`);
    for(const name of ['assertSupported','prepareDocument','beforeReplace','afterReplace'])required(domains.document?.[name],`domains.document.${name}`);
    for(const name of ['beforeDraw','syncProxies'])required(domains.drawOperations?.[name],`domains.drawOperations.${name}`);
    required(domains.assertRecordSupported,'domains.assertRecordSupported');
    appearance=createSceneAppearanceResources({THREE,readScene:()=>scene,readRenderer:renderer,readPMREM:()=>renderResources.pmremGenerator,environmentState:environment,readEntries:()=>workingScene.objects,
     readArrival:()=>arrival,readGround:()=>({...ground,distributed:(domains.readRouteParams?.()??params).get('volume_light_field_distributed')==='1'}),
     readStudio:()=>({records:arrival.plan?.lights,enabled:arrival.studioLightsEnabled&&!frameState().fireLightFieldRoute}),
     readLighting:()=>({aoSettings:ao.read(),aoIntensityValue:ao.read().enabled?ao.read().intensity:0,giOptions:{reflections,filterImplementation:params.get('lighting_filter')==='separate'?'separate':'shared',surfaceReuse:params.get('lighting_surface_reuse')!=='0',sourceComparison:params.get('experiment')==='gi-source-study'}}),
     ...(services.loadHDR?{loadHDR:services.loadHDR}:{}),changed:value=>report(activeContext,{environmentLoading:value})});
    const GLTFLoader=createSceneGltfLoaderClass({THREE,readRenderer:renderer});
    const parseGlb=async bytes=>(await new GLTFLoader().parseAsync(bytes,'')).scene;
    giProxies=createGiProxyRegistry({THREE,parseGlb,...services.proxyOptions});
    beautyLods=createSceneBeautyLodController({THREE,scene,giProxies,parseGlb,
     surfaceLighting:{registerProxyRoot:registerLightingProxy},
     onRungLoaded:(_owner,root)=>{materials.sync();void prepareNavigationGeometry(root);},onRepresentationChanged:()=>materials.sync(),onRepresentationReleased:(_root,representation)=>materials.releaseObject(representation),canDisplayRung:(...args)=>materials.canDisplay(...args)});
    materials=createSceneMaterials({sourceMaterial:sceneRadianceSourceMaterial,materialChain:sceneRadianceMaterialChain,entries:()=>[...workingScene.objects,...workingScene.suspendedObjects()],retainedEntries:()=>workingScene.retainedObjects(),definitions:sceneMaterialPrograms,representations:entry=>beautyLods.materialRoots(entry.object)});
    const retireScene=async()=>{
     await queue()?.onSubmittedWorkDone();
     await domains.replacement?.context?.retire?.();
    };
    authored=createAuthoredSceneRuntime({scene,workingScene,readers:{transform:sceneObjectTransformState,materials:object=>materials.withSource(object,()=>getMaterialStateForObject(object)),...domains.recordReaders},
     roots:{...domains.roots,prepare(entry){if(entry.giProxy){const task=entry.giProxy.enabled?giProxies.select(entry.object,entry.giProxy.selection):giProxies.disable(entry.object,{retainLevels:true});Promise.resolve(task).catch(()=>{});}domains.roots?.prepare?.(entry);},restore(entry,record){restoreAuthoredSceneRecord(entry,record,{transform:applySceneObjectTransformState,materials:applyMaterialStateToObject,...domains.restoreOperations});domains.roots?.restore?.(entry,record);materials.sync();},dispose(root){domains.roots?.dispose?.(root);disposeRoot(root);}},
     membership:{...domains.membership,
      prepareRecord:record=>prepareMesh(record),
      prepareMutation:run=>authoring.prepare(run),commitMutation:run=>authoring.commit(run)},
     replacement:{...domains.replacement,context:{...domains.replacement?.context,retire:retireScene}},
     assertRecordSupported(record,loaders){if(record.type==='glb')return;
      if(ordinaryObjectType(record.type)){
       if(record.surface?.fieldBinding)throw Error('Flame-bound surface response requires the standard editor');
       return;
      }
      return domains.assertRecordSupported(record,loaders);},
     createLoaders({registerSceneObject}){
      const show=createSceneGlbLoader({GLTFLoader,workingScene,readScene:()=>scene,readAssetBytes:services.readAssetBytes??readAssetBytes,
       shouldClearSceneForImport:options=>options.clear===true,clearScene:()=>authored.lifecycle.clear(),resolveAssetArrivalMode,loadingTelemetry:telemetry,
       disposeObjectTree:disposeRoot,readEnvironmentIntensity:()=>environment.read().intensity,readMaxAnisotropy:()=>renderer().capabilities?.getMaxAnisotropy?.()||16,
       prepareArrivedMeshMaterials,applyAssetArrival:(root,mode)=>{pendingRoots.add(root);if(mode)throw Error('Fresh asset placement needs its ordinary geometry arrival service');return null;},
       registerSceneObject:(root,...args)=>{pendingRoots.delete(root);return registerSceneObject(root,...args);},
       ...services.glbOptions});
      function detached(record){
       const root=constructWorkerObject(THREE,record);
       let attached=false;
       return {
        root,
        commit(){
         registerSceneObject(root,record,{activate:false});
         scene.add(root);attached=true;return root;
        },
        dispose(){if(!attached)disposeRoot(root);},
       };
      }
      function loadObject(record,options){
       options.context?.assertCurrent();
       const item=detached(record);
       try{return item.commit();}finally{item.dispose();}
      }
      prepareMesh=async record=>{
       const ctx=authoring.constructionContext();
       if(ordinaryObjectType(record.type)){
        const item=detached(record);
        try{await prepareNavigationGeometry(item.root);ctx.assertCurrent();return item;}
        catch(error){item.dispose();throw error;}
       }
       if(record.type!=='glb'&&ordinary.sources)return ordinary.sources.prepareRecord(record,ctx);
       if(record.type!=='glb')throw Error('Detached reconstruction is not mounted for '+record.type);
       const prepared=await show.prepare(record.source,{clear:false,normalize:false,activate:false,returnAsset:true,metadata:record,signal:ctx.signal,isCurrent:()=>{try{ctx.assertCurrent();return true;}catch{return false;}}});
       try{await prepareNavigationGeometry(prepared.root);ctx.assertCurrent();
        return {commit:()=>prepared.commit().root,dispose:()=>prepared.dispose()};
       }catch(error){prepared.dispose();throw error;}
      };
      return {...domains.loaders,procedural:loadObject,light:loadObject,camera:loadObject,glb:(record,options)=>show(record.source,{...options,clear:false,normalize:false,metadata:record})};
     }});
    let outgoingLightingFailure;
    document=createSceneDocumentApplication({runtime:authored,assertSupported:assertOrdinarySupport,
     async prepareDocument(data,plan,meta){await materials.prepare(plan.materialLibrary??{recipes:[],bindings:[]});await domains.document.prepareDocument(data,plan,meta);},
     beforeReplace(data,plan,meta){
      startupPhase?.('Loading scene objects');
      // Switching domains can retire live fire and water. Wait for the
      // old drawing before touching either, and preserve history until clear.
      return {
       afterRetire:()=>domains.document.beforeReplace(data,plan,{...meta,deferCommit:true}),
       commitReplacement(){
        const state=lightingPreparation.state();
        outgoingLightingFailure=state.held&&state.error?state.revision:null;
        applySettings(data,meta.context);
        authoring?.clear();
       },
      };
     },
     async afterReplace(data,plan,meta){
      materials.write(plan.materialLibrary??{recipes:[],bindings:[]});
      startupPhase?.('Preparing lighting meshes');
      await giProxies.whenIdle();current(meta.context);
      // During first load the meshes already support exact raycasts. Let
      // their optional acceleration build in parallel with simulation setup.
      startupPhase?.('Starting navigation indexing');
      const indexing=workingScene.objects.map(row=>prepareNavigationGeometry(row.object));
      if(!startupPhase)await Promise.all(indexing);
      current(meta.context);
      startupPhase?.('Applying simulation settings');
      await domains.document.afterReplace(data,plan,meta,startupPhase);
      startupPhase?.('Applying scene appearance');
      appearance.applyEnvironment();
      // Only supersede that exact failure. New receiver requests, independent
      // holds and errors raised by the incoming graph keep their own lifetime.
      if(outgoingLightingFailure===lightingPreparation.state().revision){
       await lightingPreparation.retry();current(meta.context);
      }
      documentTemplate=structuredClone(data);
     },
     documentServices:{post:services.postSceneDocument??(body=>fetch('/api/save-scene',{method:'POST',headers:{'Content-Type':'application/json'},body})),restoreUrl:(_data,filename,address)=>savedSceneLocation(address.href,filename),readAddress:()=>{const url=new URL(payload.location?.href??payload.location);return {href:url.href,origin:url.origin,search:url.search,hash:url.hash};},...domains.documentServices}});
    authoring=createSceneWorkerAuthoring({THREE,ordinary,editing:true,extraUi:()=>shell.readUi(),domainPlacement:domains.authoring?.domainPlacement,fireInspector:domains.authoring?.fireInspector,materialDefinitions:sceneMaterialPrograms,fields:()=>domains.authoring?.fields?.()??[],domainGuide:()=>domains.authoring?.domainGuide?.(),transformed(row){
     if(row.type==='light')syncWorkerSpot(row.object,row.light);
     else domains.authoring?.transformed?.(row);
    },checkTransform:(row,pose)=>{
     if(ordinaryObjectType(row.type)){
      if(row.type==='light')checkedSceneLightRecord({...row,transform:pose});
      return;
     }
     if(!domains.authoring?.checkTransform)throw Error('Transform owner is not mounted: '+row.type);domains.authoring.checkTransform(row,pose);}});
    await domains.initialize(ctx);current(ctx);
    if(startup.startupDefaults.defaults){assertOrdinarySupport(startup.startupDefaults.defaults,{});applySettings(startup.startupDefaults.defaults,ctx);await domains.applyPreferences?.(startup,ctx);}
    ctx.report?.({phase:'Initializing scene lighting'});
    replanAppearance();await appearance.initialize(ctx);current(ctx);
    buildPresentation(ctx);
    frames=createSceneFrameRuntime({readInputs:()=>{const state=frameState();return {...state,lightingHeld:retiring||presentationHeld||!attached||lightingHeld||documentHolds>0||document.session.state().phase==='applying'||state.lightingHeld===true};},draw:()=>draw(),frameCount:()=>frameCount,
     prepare:()=>{if(presentationHeld||!attached)return;camera.updateMatrixWorld();const result=domains.prepareFrame?.();if(result&&typeof result.then==='function'){Promise.resolve(result).catch(()=>{});throw Error('Scene frame preparation must be synchronous');}output.fireLightFieldPass?.update();},readDepth:()=>renderer().backend.get(output.activeSceneDepth.value).texture,readSharedDevice:()=>readSharedGpu()?.device,readCamera:()=>camera,
     coordinator,readSimInputs:now=>frameState(now).simInputs});
    draw=createSceneDrawRuntime({THREE,readSettings:()=>({customToneMapping:false,giMode:gi.mode,giView:gi.view,matchFlameCamera:false,assetPreparationActive:false,capturing:false,
      beautyFrameOptions:{viewportHeight:viewport().height*viewport().pixelRatio,pinnedObjects:new Set(workingScene.selection.ids)},...domains.readDrawSettings(),held:retiring||presentationHeld||!attached}),
     readResources:()=>({...domains.readDrawResources(),...output,renderer:renderer(),renderPipeline:lighting().renderPipeline,sceneBeautyLods:beautyLods,transportFrame:frames.composition.transportFrame}),
     operations:{...domains.drawOperations,beforeDraw:t=>{
      beginSceneDraw();
      selection.suspend(!editorDisplay.overlays||!editorDisplay.outlines);selection.update(workingScene.objects.filter(e=>workingScene.selection.ids.includes(e.id)&&visible(e.id)),[workingScene.selection.activeId]);domains.drawOperations.beforeDraw(t);},
      readPhysicalCamera:()=>domains.drawOperations.readPhysicalCamera?.(),applyCamera:applySceneEmissiveCamera,planFrame:now=>frames.planFrame(now),
      withBeautyFrame:(options,run)=>withViewportVisibility(workingScene.objects,visible,()=>beautyLods.withFrame(camera,options,()=>{
       domains.prepareVisibleReceivers?.();
       return shading.renderWith(workingScene.objects.map(e=>e.object),editorDisplay.shading,run);
      }))},
     onCameraStatus:value=>report(frameContext,{cameraStatus:value}),onWaterFrame:value=>domains.onWaterFrame?.(value),onWaterError:(error,fallback)=>required(domains.onWaterError,'water failure handling')(error,fallback),
     afterDraw:(receipt,now)=>{frameCount++;domains.afterDraw?.(receipt,now);}});
    commandMap=mergeCommands(authoring.asyncCommands,{...document.commands,
     async 'scene.loadFile'({file,sceneFile=null}={},ctx){current(ctx);if(!(file instanceof Blob))throw Error('Scene file must be a Blob');const data=JSON.parse(await file.text());current(ctx);return commandMap['scene.applyDocument']({document:data,sceneFile,emptySettings:true},ctx);},
     async 'scene.openSaved'({name,store=null}={},ctx){current(ctx);savedSceneLocation(payload.location.href,name);
      const request=services.fetchSceneDocument??fetch;
      const response=store?await request('/api/scene-library-import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({store:store.id,name}),signal:ctx.signal}):await request('/api/read?root=scenes&path='+encodeURIComponent(name)+'&raw=1',{cache:'no-store',signal:ctx.signal});
      const value=await response.json();current(ctx);if(!response.ok)throw Error(value?.error??'Scene read failed');
      const data=store?value.document:value,filename=store?value.saved:name;savedSceneLocation(payload.location.href,filename);if(!data)throw Error('Scene import did not return its document');
      const result=await commandMap['scene.applyDocument']({document:data,sceneFile:filename,emptySettings:true},ctx);return {...result,filename,url:savedSceneLocation(payload.location.href,filename),dependencies:store?value.dependencies??[]:[]};
     },
     'scene.captureDocument'(input,ctx){current(ctx);return {document:captureDocument(input)};},
     'scene.beginSave'(_input,ctx){current(ctx);authoring.assertSettled();const intent=document.session.beginSave();intent.assertCurrent();return {saveIntent:intent.token,filename:intent.filename};},
     async 'scene.save'(input={},ctx){current(ctx);authoring.assertSettled();const intent=document.session.beginSave(input.saveIntent);intent.assertCurrent();const data=captureDocument(input);const result=await document.session.save(data,input.saveAs?null:intent.filename,{result:true,saveAsName:input.name??null,overwrite:input.overwrite===true});current(ctx);return {...result,ui:{document:document.session.state()}};},
     async 'scene.applyDocument'(input,context){
      current(context);
      const previousContext=activeContext,generation=workingScene.generation;
      function appliedUi(){
       const ui=projection();
       if(input.document?.camera)ui.camera=checkedCameraView({...input.document.camera,
        position:camera.position.toArray(),up:camera.up.toArray(),fov:camera.fov,near:camera.near,far:camera.far});
       return ui;
      }
      documentHolds++;activeContext=context;
      try{
       await syncVolumeHold();current(context);
       const result=await document.commands['scene.applyDocument'](input,context);current(context);
       return {...result,ui:appliedUi()};
      }catch(error){
       // A refused file leaves the drawing intact. A later failure can
       // leave empty or partially restored membership and a blocked save.
       if(!context.signal?.aborted){
        if(workingScene.generation!==generation)report(context,appliedUi());
        else report(context,{document:document.session.state()});
       }
       throw error;
      }finally{activeContext=previousContext;documentHolds--;await syncVolumeHold();}
    }},domains.commands);
    current(ctx);return shell;
   }finally{activeContext=null;}
  },
  stopRendererResources(){
   // Synchronous loss fence only. The root retires volume/model/device owners.
   presentationHeld=true;presentationRestored=false;attached=false;volume=null;
   lightingPreparation?.cancelStaging();
   appearance?.environment.invalidateResources();frames?.setForegroundServiceActive(false);
  },
  async releaseRendererPresentation(ctx){
   current(ctx);if(!presentationHeld)shell.stopRendererResources();
   if(!presentationReleased)await releasePresentation(ctx);
   return {released:true};
  },
  async restoreRendererPresentation(ctx){
   current(ctx);if(!presentationHeld||!presentationReleased)throw Error('Release retained presentation before restoring it');
   if(!readSharedGpu()?.device||!renderer())throw Error('Ordinary presentation requires the current supplied renderer/device');
   // Mark before allocation: failed/superseded builds must pass through release.
   presentationReleased=false;activeContext=ctx;
   try{buildPresentation(ctx);appearance.applyEnvironment();appearance.environment.select(environment.read().name??'studio');current(ctx);presentationRestored=true;return {restored:true};}
   finally{activeContext=null;}
  },
  async releaseVolume(input){
   current(input.context);if(!presentationHeld)throw Error('Stop presentation before releasing its volume');
   const result=await required(domains.releaseVolume,'domains.releaseVolume').call(domains,input);current(input.context);return result;
  },
  async reattachVolume(input){
   current(input.context);if(!presentationHeld||!presentationRestored)throw Error('Restore presentation before reattaching its volume');
   await required(domains.reattachVolume,'domains.reattachVolume').call(domains,input);current(input.context);
   authoring.cancelInterrupted(input.context);
   const ui=projection();current(input.context);attached=true;presentationHeld=false;appearance.environment.releaseFull();return {attached:true,ui};
  },
  async prepareVolume(input){current(input.context);volume=input.volume;await domains.prepareVolume(input);current(input.context);},
  async attachVolume(input){
   current(input.context);await domains.attachVolume(input);current(input.context);activeContext=input.context;
   let lastPhase;
   startupPhase=phase=>{
    if(!phase||phase===lastPhase)return;
    lastPhase=phase;input.context.report?.({phase});
   };
   try{
    if(payload.admission?.data)startupPhase('Preparing saved materials and settings');
    const applied=payload.admission?.data?await commandMap['scene.applyDocument']({document:payload.admission.data,sceneFile:payload.admission.sceneFile??null,emptySettings:true},input.context):null;
    current(input.context);attached=true;appearance.environment.releaseFull();report(input.context,{...(applied?.ui??projection()),initialization:{sceneApplied:true,preferencesApplied:true}});
   }finally{startupPhase=null;activeContext=null;}
  },
  applyFrameInputs(input,ctx){current(ctx);if(!attached||presentationHeld)throw Error('Ordinary scene is not attached');frameContext=ctx;domains.applyFrameInputs?.(input,ctx);},
  async retire(ctx){
   required(ctx?.assertCurrent,'retirement context');ctx.assertCurrent();retiring=true;attached=false;lightingPreparation?.cancelStaging();
   if(domains&&!domainRetired){await domains.retire(ctx);domainRetired=true;}
   if(lightingPreparation){try{await lightingPreparation.whenIdle();}catch(error){if(!lightingPreparation.state().error)throw error;}await queue()?.onSubmittedWorkDone();}
   if(!rootsRetired){
    materials?.clear();beautyLods?.dispose();giProxies?.clear();
    if(authored)await authored.lifecycle.clear();for(const root of pendingRoots){root.removeFromParent();disposeRoot(root);}rootsRetired=true;
   }
   while(stops.length){await stops.at(-1)();stops.pop();}
   await releasePresentation(ctx);
   if(appearance){await appearance.retire(ctx);appearance=null;}
   authored?.membership.dispose();frames=null;draw=null;display=null;output=null;commandMap=null;
   return {retired:true};
  },
 };
 let frameContext=null,commandMap=null;
 function syncVolumeHold(){if(volume&&typeof volume.setSceneLightingRebuildPending==='function')return volume.setSceneLightingRebuildPending(lightingHeld||documentHolds>0);if(lightingHeld||documentHolds)return queue()?.onSubmittedWorkDone();}
 function projection(){return {...(authoring?.projection?.()??{}),...shell.readUi()};}
 function captureDocument(input={}){
  if(document.session.state().blocked)throw Error('Scene save blocked until a scene loads successfully');
  const snapshot=authored.snapshot(),state=settings(),domain=domains.authoring?.capture?.()??{};
  const view=checkedCameraView(input.camera);
  const captured=buildSceneDocument({...domain,objects:snapshot.objects,groups:snapshot.groups,materialLibrary:materials.document(),
   activeObjectId:workingScene.activeObjectId,activeGroupId:workingScene.activeGroupId,activeFieldId:workingScene.activeFieldId,selectionIds:[...snapshot.selection.ids],
   provenance:documentTemplate?.provenance??null,capture:documentTemplate?.capture??null,camera:view,cameraViews:documentTemplate?.cameraViews,sceneCamera:documentTemplate?.sceneCamera,viewport:documentTemplate?.viewport,
   environment:{...state.environment,ground:state.ground},editorDisplay:state.editorDisplay,
   postprocessing:{...documentTemplate?.postprocessing,ao:state.ao,sceneGI:state.gi,reflections:state.reflections,bloom:{...(sceneBloom?.read().settings??bloomSettings)},...domain.postprocessing}});
  return {...structuredClone(documentTemplate??{}),...captured};
 }
 return shell;
}
