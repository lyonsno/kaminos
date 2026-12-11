import {createSceneRenderObjects} from './scene-render-bootstrap.mjs';
import {createSceneRenderResources} from './scene-render-resources.mjs';
import {createSceneWorkerView} from './scene-worker-view.mjs';
import {createOffscreenVolumeSurface} from './volume-runtime-surface.mjs';
import {createAppGpuHost} from './app-gpu-host.mjs';
import {createVolumeWorkerFrameBinding} from './volume-worker-frame-binding.mjs';
import {createSceneWorkerMutationBinding} from './scene-worker-mutation-binding.mjs';
import {createWebGpuForegroundService} from './webgpu-inference-kit/src/foreground-opportunity.js';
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
 let adapter;
 for(const key of ['read','generate','retrySave']){
  const name=prefix+'.'+key;
  commands[name]=async(input,ctx)=>{
   if(!adapter){
    const generation=await ctx.withFrames(()=>import('./scene-worker-generation.mjs'));
    ctx.assertCurrent();
    adapter=getAdapter(generation);
   }
   const invoke=()=>adapter.commands[name](input,ctx);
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
  let shared=null,renderResources=null,view=null,sceneResources=null,volume=null,appHost=null,frames=null,mutations=null,image=null,mesh=null,assets=null;
  let commands=null,foregroundCommands=null,started=false,queueSettled=false,appRetired=false;
  let appliedViewport={...payload.viewport},appliedControls=structuredClone(payload.flameControls);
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
  function current(){if(!frames)throw Error('scene worker runtime is not initialized');}
  return {
   get host(){return appHost;},get commands(){return commands;},get foregroundCommands(){return foregroundCommands;},
   async initialize(ctx){
    if(started)throw Error('scene worker runtime initialization already attempted');started=true;ctx.assertCurrent();
    const api=services.requestDevice&&services.createVolume?null:await import('./volume-core.js');
    const kit=services.kit??{createWebGpuForegroundService,
     createWebGpuInferenceSession:async options=>(await import('./scene-worker-generation.mjs')).createWebGpuInferenceSession(options)};
    shared=await (services.requestDevice??api.requestKaminosSharedWebGpuDevice)({hostRequirements:sharedDeviceHostRequirements({sam:samRequirements})});
    ctx.assertCurrent();
    if(!shared?.device||shared.queue&&shared.queue!==shared.device.queue)throw Error('scene worker acquisition did not return one shared device and queue');
    const device=shared.device;
    device.lost?.then(()=>{
     // A retired device may deliver its loss after its owner has released it.
     if(shared?.device===device)lifecycle.invalidate('device');
    });
    const objects=(services.createRenderObjects??createSceneRenderObjects)({THREE,viewport});
    renderResources=(services.createRenderResources??createSceneRenderResources)({THREE,...objects,canvas:payload.sceneCanvas,
     readViewport:viewport,readSharedGpu:()=>shared,readRendererOptions:()=>({exposure:payload.exposure??1}),
     // Domain state exists before lighting is constructed; the shell retains
     // each actual allocation even if construction of that graph fails.
     readLightingOptions:()=>sceneResources.lightingOptions});
    if(typeof renderResources?.initializeRenderer!=='function'||typeof renderResources?.retire!=='function')throw Error('scene worker requires its retained renderer resource owner');
    await renderResources.initializeRenderer(ctx);
    ctx.assertCurrent();
    view=createSceneWorkerView({camera:objects.camera,renderResources,readViewport:viewport,writeViewport:value=>{appliedViewport=value;}});
    view.apply({camera:payload.camera},ctx);

    sceneResources=createSceneResources({...objects,THREE,renderer:renderResources.renderer,pmremGenerator:renderResources.pmremGenerator,
     renderResources,sharedGpu:shared,readSharedGpu:()=>shared,payload,lifecycle,viewport,
     readFlameControls:()=>appliedControls,applyFlameControls,readAppHost:()=>appHost});
    if(typeof sceneResources?.retire!=='function'||typeof sceneResources?.initialize!=='function')throw Error('scene resource shell requires initialize and retire');
    await sceneResources.initialize(ctx);ctx.assertCurrent();
    if(!renderResources.lighting)throw Error('scene worker requires the actual initialized lighting graph');
    const sceneFrames=sceneResources.frames;
    if(typeof sceneFrames?.runForegroundFrame!=='function'||typeof sceneFrames?.setForegroundServiceActive!=='function')throw Error('scene worker requires the actual ordinary scene frame runtime');
    if(typeof sceneResources.applyFrameInputs!=='function')throw Error('scene worker requires the actual frame input consumer');
    appHost=createAppGpuHost({sharedGpu:shared,host:sceneFrames,kit,frameOwner:()=>frames});
    volume=(services.createVolume??api.createKaminosVolumePrototype)({...sceneResources.volumeOptions,
     THREE,camera:objects.camera,getControls:()=>appliedControls,
     presentationSurface:createOffscreenVolumeSurface({canvas:payload.volumeCanvas,readViewport:viewport,
      onActive:value=>{surfaceState.active=Boolean(value);},onTransparent:value=>{surfaceState.transparent=Boolean(value);}}),
     sharedGpuContext:shared,frameScheduleOwner:'host',productFrameOwner:'prototype'});
    if(sceneResources.prepareVolume){await sceneResources.prepareVolume({volume,context:ctx});ctx.assertCurrent();}
    await volume.setActive(sceneResources.initialVolumeActive??true);ctx.assertCurrent();
    frames=createVolumeWorkerFrameBinding({appHost,volume,applyFrameInputs,allowDormant:sceneResources.initialVolumeActive===false});
    mutations=createSceneWorkerMutationBinding({appHost});
    if(typeof sceneResources.attachVolume!=='function')throw Error('scene worker requires actual scene/flame source and transport attachment');
    await sceneResources.attachVolume({volume,appHost,context:ctx});ctx.assertCurrent();
    const imageCommands=imageOptions&&generationCommands('image',module=>image??=module.createImageAdapter(imageOptions,{
     context:()=>({sharedGpu:shared,prototype:volume,host:sceneFrames}),appHost:()=>appHost,
     ...(services.kit?{kit:()=>services.kit}:{})}));
    const meshCommands=meshOptions&&generationCommands('mesh',module=>mesh??=module.createTrellisSceneWorkerAdapter({...meshOptions,appHost:()=>appHost}));
    if(assetOptions)assets=createSceneWorkerAssets(assetOptions);
    commands=register(sceneResources.commands,imageCommands,meshCommands,assets?.commands);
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
    const result=frames.frame(local,ctx);return {...result,ui:runtimeUi()};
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
    if(appHost?.unsettledRuns().length)throw Object.assign(Error('scene worker still has unsettled inference runs'),{gpuRouteHeld:true});
    // Clear handles only after their cleanup succeeds. A failure leaves this
    // same retained shell available to explicit retirement retry.
    if(image){await image.retire();image=null;}
    if(mesh){await mesh.retire();mesh=null;}
    if(appHost&&!appRetired){await appHost.retire();appRetired=true;}
    if(shared&&!queueSettled){await shared.device.queue.onSubmittedWorkDone();queueSettled=true;}
    if(sceneResources){await sceneResources.retire(ctx);sceneResources=null;}
    if(volume){await volume.dispose();volume=null;}
    if(renderResources){await renderResources.retire();renderResources=null;}
    if(shared){shared.device.destroy();shared=null;}
    appHost=null;frames=null;mutations=null;view=null;commands=null;foregroundCommands=null;assets=null;
    return {retired:true};
   },
  };
 };
}
