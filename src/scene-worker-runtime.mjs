import {captureQueuePrefix} from '../webgpu-inference-kit/src/queue-prefix.js';
import {createSceneRenderObjects} from './scene-render-bootstrap.mjs';
import {createSceneRenderResources} from './scene-render-resources.mjs';
import {createDeviceRecovery} from './scene-device-recovery.mjs';
import {drawnPickObjects} from './scene-worker-picking.mjs';
import {captureSceneWorkerCamera,createSceneWorkerView} from './scene-worker-view.mjs';
import {createOffscreenVolumeSurface} from './volume-runtime-surface.mjs';
import {createAppGpuHost} from './app-gpu-host.mjs';
import {createVolumeWorkerFrameBinding} from './volume-worker-frame-binding.mjs';
import {createSceneWorkerMutationBinding} from './scene-worker-mutation-binding.mjs';
import {createWebGpuForegroundService} from '../webgpu-inference-kit/src/foreground-opportunity.js';
import {createSceneWorkerAssets} from './scene-worker-assets.mjs';
import {sharedDeviceHostRequirements} from './shared-device-requirements.mjs';

const reserved=new Set(['initialize','retire','frame']);
function register(...maps){
 const commands=Object.create(null);
 for(const map of maps)for(const [name,handler] of Object.entries(map??{})){
  if(reserved.has(name)||Object.hasOwn(commands,name))throw Error(`scene worker command collision or reserved operation: ${name}`);
  if(typeof handler!=='function')throw Error(`scene worker command is not callable: ${name}`);
  commands[name]=handler;
 }
 return commands;
}

// Register the command protocol immediately. Module loading and resource ownership
// begin at the first command, after checking that its caller still owns the epoch.
function generationCommands(prefix,getAdapter){
 const commands={};
 let generation;
 for(const key of ['read','generate','retrySave']){
  const name=prefix+'.'+key;
  commands[name]=async(input,ctx)=>{
   if(!generation){
    generation=await ctx.withFrames(()=>import('./scene-worker-generation.mjs'));
    ctx.assertCurrent();
   }
   const invoke=()=>getAdapter(generation).commands[name](input,ctx);
   return key==='read'?ctx.withFrames(invoke):invoke();
  };
 }
 return commands;
}

// This factory and its domain constructor live inside the Worker. Only plain
// initialization data and transferred canvases cross the message boundary.
// createSceneResources returns its cleanup-capable shell before allocating;
// its initialize/attachVolume methods construct the actual local domain graph.
// There is deliberately no basic-renderer or alternate-device fallback.
export function createSceneWorkerRuntimeFactory({THREE,createSceneResources,imageOptions=null,meshOptions=null,assetOptions=null,samRequirements=null,services={}}={}){
 if(!THREE||typeof createSceneResources!=='function')throw Error('scene worker needs its Three namespace and actual scene resource constructor');
 return ({payload,lifecycle})=>{
  let shared=null,sharedQueue=null,renderResources=null,view=null,sceneResources=null,volume=null,appHost=null,frames=null,mutations=null,image=null,mesh=null,assets=null;
  let commands=null,foregroundCommands=null,started=false,queueSettled=false,appRetired=false;
  let acquireDevice,createHost,createVolume,recovery,playback=null;
  let retiring=false,held=false,recoveredUi=null,pickObjects;
  const cameraTarget=new THREE.Vector3();
  let pickGeneration,appliedViewport={...payload.viewport},appliedControls=structuredClone(payload.flameControls);
  const surfaceState={active:false,transparent:false};
  const viewport=()=>appliedViewport;
  function applyFrameInputs(input,context){
   if(Object.hasOwn(input,'flameControls'))throw Error('authored flame settings require the flame.controls command');
   view.apply(input,context);
   return sceneResources.applyFrameInputs(input,context);
  }
  function applyFlameControls(input,context){
   context.assertCurrent();const next=structuredClone(input);
   if(volume)volume.setControls(next);
   appliedControls={...appliedControls,...next};
   return {acceptedControls:structuredClone(appliedControls)};
  }
  function runtimeUi(extra={}){
   const live=sceneResources?.readUi?.()??{};
   return {...live,...extra,surfaces:{...live.surfaces,...extra.surfaces,
    volume:{...live.surfaces?.volume,...extra.surfaces?.volume,...surfaceState}}};
  }
  async function recoverHeldImage(){
   await image?.recoverHeldImage?.();
   await mesh?.recoverHeld();
  }
  async function releaseHost(){
   await recoverHeldImage();
   if(appHost?.unsettledRuns().length)throw Object.assign(Error('Scene worker still has unsettled inference runs'),{gpuRouteHeld:true});
   if(image){await image.retire();image=null;}
   if(mesh){await mesh.retire();mesh=null;}
   if(appHost&&!appRetired){await appHost.retire();appRetired=true;}
  }
  async function rebuild({watch,assertCurrent}){
   const ctx={...recoveryContext,assertCurrent};
   await releaseHost();assertCurrent();
   await sceneResources.releaseVolume({volume,context:ctx});assertCurrent();
   if(volume){await volume.dispose();volume=null;}assertCurrent();
   await sceneResources.releaseRendererPresentation(ctx);assertCurrent();
   const next=await acquireDevice();
   try{
    assertCurrent();
    if(!next?.device||next.device===shared?.device||next.queue&&next.queue!==next.device.queue)throw Error('Replacement must supply a fresh shared GPU device and its queue');
   }catch(error){if(next?.device!==shared?.device)next?.device?.destroy();throw error;}
   watch(next.device);
   const previous=shared;shared=next;sharedQueue=next.device.queue;queueSettled=false;previous.device.destroy();
   await renderResources.replaceRenderer(next,ctx);assertCurrent();
   await sceneResources.restoreRendererPresentation(ctx);assertCurrent();
   appHost=createHost();appRetired=false;volume=createVolume();
   await sceneResources.prepareVolume({volume,context:ctx});assertCurrent();
   await volume.setActive(playback.active);assertCurrent();volume.setSimulationPaused(playback.paused);
   frames=createVolumeWorkerFrameBinding({appHost,volume,applyFrameInputs,allowDormant:!playback.active});
   mutations=createSceneWorkerMutationBinding({appHost});
   const result=await sceneResources.reattachVolume({volume,appHost,context:ctx});assertCurrent();
   recoveredUi=result.ui;
  }
  let recoveryContext=null;
  async function recover(_input,ctx){
   ctx.assertCurrent();
   if(!held||retiring||recoveryContext)throw Error('No available device recovery');
   recoveryContext=ctx;
   try{
    const action=recovery.state().phase==='failed'?'retry':'recover';
    await recovery[action](ctx);ctx.assertCurrent();
    if(recovery.state().phase!=='active')throw Error('Replacement device did not become active');
    held=false;playback=null;ctx.activate();return {recovered:true,ui:runtimeUi(recoveredUi)};
   }finally{recoveryContext=null;}
  }
  function current(){if(held)throw Error('GPU device lost; rendering is held');if(!frames)throw Error('scene worker runtime is not initialized');}
  return {
   recoverHeldImage,
   get host(){return appHost;},get commands(){return commands;},get foregroundCommands(){return foregroundCommands;},
   async initialize(ctx){
    if(started)throw Error('scene worker runtime initialization already attempted');started=true;ctx.assertCurrent();
    // Consume the original download in this worker, before creating a GPU owner.
    const admission=payload.admission;
    if(admission?.body!=null||admission?.sceneFile&&admission.data==null){
     const {body,sceneFile}=admission;
     if(!(body instanceof Blob)||admission.data!=null)throw Error('Expected saved scene bytes for '+sceneFile);
     ctx.report({phase:'Parsing saved scene'});
     const text=await body.text();ctx.assertCurrent();
     let data;
     try{data=JSON.parse(text);}catch(error){throw Error('Invalid saved scene '+sceneFile+': '+error.message);}
     if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid saved scene '+sceneFile);
     payload={...payload,admission:{sceneFile,data}};
    }
    const api=services.requestDevice&&services.createVolume?null:await import('./volume-core.js');
    const kit=services.kit??{createWebGpuForegroundService,
     createWebGpuInferenceSession:async options=>(await import('./scene-worker-generation.mjs')).createWebGpuInferenceSession(options)};
    acquireDevice=()=> (services.requestDevice??api.requestKaminosSharedWebGpuDevice)({hostRequirements:sharedDeviceHostRequirements({sam:samRequirements})});
    ctx.report({phase:'Requesting GPU device'});
    shared=await acquireDevice();sharedQueue=shared?.device?.queue;ctx.assertCurrent();
    if(!sharedQueue||shared.queue&&shared.queue!==sharedQueue)throw Error('scene worker acquisition did not return one shared device and queue');
    const device=shared.device;
    if(device.lost?.then)recovery=createDeviceRecovery({device,automatic:false,rebuild,stop(){
     if(retiring)return;
     held=true;
     playback??={active:Boolean(volume?.isActive?.()),paused:Boolean(volume?.isSimulationPaused?.())};
     lifecycle.invalidate('device');
     sceneResources?.stopRendererResources?.();volume?.retireLostDevice?.();
    }});
    ctx.report({phase:'Initializing renderer'});
    const objects=(services.createRenderObjects??createSceneRenderObjects)({THREE,viewport});
    renderResources=(services.createRenderResources??createSceneRenderResources)({THREE,...objects,canvas:payload.sceneCanvas,
     readViewport:viewport,readSharedGpu:()=>shared,readRendererOptions:()=>({exposure:payload.exposure??1}),
     // Domain state exists before lighting is constructed; the shell retains
     // each actual allocation even if construction of that graph fails.
     readLightingOptions:()=>sceneResources.lightingOptions});
    if(typeof renderResources?.initializeRenderer!=='function'||typeof renderResources?.retire!=='function')throw Error('scene worker requires its retained renderer resource owner');
    await renderResources.initializeRenderer(ctx);
    ctx.assertCurrent();
    view=createSceneWorkerView({camera:objects.camera,cameraTarget,renderResources,readViewport:viewport,writeViewport:value=>{appliedViewport=value;}});
    view.apply({camera:payload.camera},ctx);

    ctx.report({phase:'Preparing scene settings'});
    sceneResources=createSceneResources({...objects,cameraTarget,THREE,renderer:renderResources.renderer,pmremGenerator:renderResources.pmremGenerator,
     renderResources,sharedGpu:shared,readSharedGpu:()=>shared,payload,lifecycle,viewport,
     readFlameControls:()=>appliedControls,applyFlameControls,readAppHost:()=>appHost});
    if(typeof sceneResources?.retire!=='function'||typeof sceneResources?.initialize!=='function')throw Error('scene resource shell requires initialize and retire');
    await sceneResources.initialize(ctx);ctx.assertCurrent();
    if(!renderResources.lighting)throw Error('scene worker requires the actual initialized lighting graph');
    const sceneFrames=sceneResources.frames;
    if(typeof sceneFrames?.runForegroundFrame!=='function'||typeof sceneFrames?.setForegroundServiceActive!=='function')throw Error('scene worker requires the actual ordinary scene frame runtime');
    if(typeof sceneResources.applyFrameInputs!=='function')throw Error('scene worker requires the actual frame input consumer');
    ctx.report({phase:'Preparing simulation resources'});
    // The foreground service can draw after either a frame request or an
    // edit. Capture in that same synchronous scope, before another edit runs.
    const host={
     setForegroundServiceActive:value=>sceneFrames.setForegroundServiceActive(value),
     runForegroundFrame(run){
      const result=sceneFrames.runForegroundFrame(run);
      if(!result.sceneDrawn||!sceneResources.ordinary?.workingScene)return result;
      const sceneGeneration=sceneResources.ordinary.workingScene.generation;
      const next=drawnPickObjects(sceneResources.ordinary,sceneGeneration===pickGeneration?pickObjects:undefined);
      // Only ordinary frames can signal that the page has a usable
      // baseline. An edit can be the first draw after resume.
      const includeRoots=next!==pickObjects||result.needPickObjects||result.mutationApplied===true;
      pickObjects=next;pickGeneration=sceneGeneration;
      // A document can change the camera independently of frame input.
      const drawnCamera=captureSceneWorkerCamera(objects.camera,cameraTarget);
      return {...result,drawnCamera,sceneGeneration,...(includeRoots?{pickObjects}:{})};
     }
    };
    createHost=()=>createAppGpuHost({sharedGpu:shared,host,kit,frameOwner:()=>frames});
    appHost=createHost();
    createVolume=()=> (services.createVolume??api.createKaminosVolumePrototype)({...sceneResources.volumeOptions,
     THREE,camera:objects.camera,getControls:()=>appliedControls,
     presentationSurface:createOffscreenVolumeSurface({canvas:payload.volumeCanvas,readViewport:viewport,
      onActive:value=>{surfaceState.active=Boolean(value);},onTransparent:value=>{surfaceState.transparent=Boolean(value);}}),
     sharedGpuContext:shared,frameScheduleOwner:'host',productFrameOwner:'prototype'});
    volume=createVolume();
    if(sceneResources.prepareVolume){await sceneResources.prepareVolume({volume,context:ctx});ctx.assertCurrent();}
    await volume.setActive(sceneResources.initialVolumeActive??true);ctx.assertCurrent();
    frames=createVolumeWorkerFrameBinding({appHost,volume,applyFrameInputs,allowDormant:sceneResources.initialVolumeActive===false});
    mutations=createSceneWorkerMutationBinding({appHost});
    if(typeof sceneResources.attachVolume!=='function')throw Error('scene worker requires actual scene/flame source and transport attachment');
    await sceneResources.attachVolume({volume,appHost,context:ctx});ctx.assertCurrent();
    ctx.report({phase:'Connecting editor controls'});
    const imageCommands=imageOptions&&generationCommands('image',module=>image??=module.createImageAdapter(imageOptions,{
     context:()=>({sharedGpu:shared,prototype:volume,host:sceneFrames}),appHost:()=>appHost,
     ...(services.kit?{kit:()=>services.kit}:{})}));
    const meshCommands=meshOptions&&generationCommands('mesh',module=>mesh??=module.createTrellisSceneWorkerAdapter({...meshOptions,appHost:()=>appHost}));
    if(assetOptions)assets=createSceneWorkerAssets(assetOptions);
    commands=register({'device.recover':recover},sceneResources.commands,imageCommands,meshCommands,assets?.commands);
    for(const [name,handler] of Object.entries(commands)){
     if(['device.recover','scene.captureDocument','scene.beginSave','scene.save'].includes(name))continue;
     commands[name]=(...args)=>{if(held)throw Error('GPU device lost; recover the scene before continuing');return handler(...args);};
    }
    foregroundCommands=register({'flame.controls':applyFlameControls},sceneResources.foregroundCommands);
    for(const name of Object.keys(foregroundCommands))if(Object.hasOwn(commands,name))throw Error(`scene worker command collision: ${name}`);
    ctx.assertCurrent();
    ctx.report({ui:runtimeUi()});
   },
   frame(input,ctx){
    current();let local=input;
    if(Object.hasOwn(input,'timeOrigin')){
     if(!Number.isFinite(input.now)||!Number.isFinite(input.timeOrigin))throw Error('frame clock requires finite now and timeOrigin');
     local={...input,now:input.now+input.timeOrigin-(services.timeOrigin??performance.timeOrigin)};
    }
    const result=frames.frame(local,ctx);
    // Cancellation can suppress the reply. Save admission can change
    // even if the interruption occurred before membership was cleared.
    const ordinary=sceneResources.ordinary,session=ordinary?.document?.session.state();
    const refresh=(input.sceneGeneration!=null&&input.sceneGeneration!==ordinary?.workingScene.generation)||
     (session?.phase==='idle'&&session.blocked!==input.documentBlocked);
    return {...result,ui:runtimeUi(refresh?sceneResources.projection():undefined),...(input.needPickObjects||refresh?{needPickObjects:true}:{})};
   },
   async requestFrame(input,ctx,draw){
    current();const receipt=await frames.requestFrame(input,ctx,draw);
    return {...receipt,ui:receipt.result.ui};
   },
   async requestMutation(operation,input,ctx,apply){
    current();const receipt=await mutations.requestMutation(operation,input,ctx,apply);
    return {...receipt,ui:runtimeUi(receipt.value?.ui)};
   },
   control(action,input,ctx){current();if(!image)throw Error('scene worker has no image operation');return image.control(action,input,ctx);},
   async retire(ctx){
    retiring=true;recovery?.dispose();
    await releaseHost();
    if(shared&&!queueSettled){await captureQueuePrefix(sharedQueue);queueSettled=true;}
    if(sceneResources){await sceneResources.retire(ctx);sceneResources=null;}
    if(volume){await volume.dispose();volume=null;}
    if(renderResources){await renderResources.retire();renderResources=null;}
    if(shared){shared.device.destroy();shared=null;sharedQueue=null;}
    appHost=null;frames=null;mutations=null;view=null;commands=null;foregroundCommands=null;assets=null;
    return {retired:true};
   },
  };
 };
}
