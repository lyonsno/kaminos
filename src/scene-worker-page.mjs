import {createSceneWorkerClient} from './scene-worker-handoff.mjs';
export {captureSceneWorkerCamera} from './scene-worker-view.mjs';

const copy=value=>structuredClone(value);
function viewport(value){
 if(!value||!['width','height','pixelRatio'].every(key=>Number.isFinite(value[key])&&value[key]>0))throw Error('Worker viewport requires positive finite dimensions and pixel ratio');
 return {width:value.width,height:value.height,pixelRatio:value.pixelRatio};
}
// UI messages are partial projections within one epoch. Explicit null values
// clear metadata; omission cannot erase current bounds or invent surface flags.
export function mergeSceneWorkerUi(previous,update){
 if(!update||typeof update!=='object'||Array.isArray(update))throw Error('Worker UI projection must be an object');
 // A foreground choice may finish after a replacement. Within an epoch
 // the old document can never supply the new selection or history.
 if(update.sceneGeneration!=null&&previous?.sceneGeneration!=null&&update.sceneGeneration<previous.sceneGeneration)return previous;
 const next=copy(update),merged={...(previous??{}),...next};
 if(Object.hasOwn(next,'surfaces')){
  if(!next.surfaces||typeof next.surfaces!=='object'||Array.isArray(next.surfaces))throw Error('Worker surfaces must be an object');
  merged.surfaces={...previous?.surfaces,...next.surfaces};
  for(const name of ['scene','volume','telemetry'])if(Object.hasOwn(next.surfaces,name)){
   const value=next.surfaces[name];if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Worker surface state must be an object');
   merged.surfaces[name]={...previous?.surfaces?.[name],...value};
  }
 }
 if(Object.hasOwn(next,'initialization')){
  if(!next.initialization||typeof next.initialization!=='object'||Array.isArray(next.initialization))throw Error('Worker initialization projection must be an object');
  merged.initialization={...previous?.initialization,...next.initialization};
 }
 return merged;
}
export function applySceneWorkerSurfaces(canvases,surfaces){
 if(!surfaces||typeof surfaces!=='object'||Array.isArray(surfaces))throw Error('Worker surfaces must be an object');
 for(const [name,state] of Object.entries(surfaces)){
  if(!canvases[name])continue;
  if(!state||typeof state!=='object'||['active','transparent','visible'].some(key=>Object.hasOwn(state,key)&&typeof state[key]!=='boolean'))throw Error('Worker surface flags must be actual booleans');
 }
 for(const [name,state] of Object.entries(surfaces)){
  const canvas=canvases[name];if(!canvas)continue;
  if(Object.hasOwn(state,'active')){canvas.classList.toggle('active',state.active);canvas.hidden=!state.active;}
  if(Object.hasOwn(state,'transparent'))canvas.style.background=state.transparent?'transparent':'';
  if(Object.hasOwn(state,'visible'))canvas.style.visibility=state.visible?'':'hidden';
 }
}

// The existing page owns input, DOM canvases and this frame-demand loop. The
// canonical worker facade owns operations; no page GPU host or domain clone is
// constructed here. Camera snapshots coalesce; authored commands never do.
export function createSceneWorkerPage({entryUrl='/src/scene-worker.entry.bundle.mjs',createWorker=url=>new Worker(url,{type:'module'}),
 sceneCanvas,volumeCanvas,telemetryCanvas=null,readViewport,readCamera,readFlameControls,initializePayload={},
 applyUi=()=>{},validateInitialization=()=>{},onProgress=()=>{},onError=()=>{},onPhase=()=>{},onFirstDraw=()=>{},beforeFrame=()=>{},
 requestAnimationFrame:raf=callback=>globalThis.requestAnimationFrame(callback),cancelAnimationFrame:caf=id=>globalThis.cancelAnimationFrame(id),
 now=()=>performance.now(),timeOrigin=globalThis.performance?.timeOrigin,sessionId}={}){
 if([readViewport,readCamera,readFlameControls,createWorker,raf,caf].some(value=>typeof value!=='function'))throw Error('Worker page requires input readers and scheduling callbacks');
 const canvases={scene:sceneCanvas,volume:volumeCanvas,...(telemetryCanvas?{telemetry:telemetryCanvas}:{})};
 // Both input and edits can run ahead of the canvas. Keep them paired
 // at the last confirmed draw, even while later commands are in flight.
 let drawnView=null,viewGeneration=0,awaitingProjection=null;
 function invalidateView(){drawnView=awaitingProjection=null;viewGeneration++;}
 let deviceEpoch=0,recovering=null;
 let worker=null,client=null,startPromise=null,retirePromise=null,rafId=null,pendingFrame=null,epoch=null,projectionError=null;
 const pending=new Map(),listeners=[],subscribers=new Set();
 const notifySubscribers=()=>{for(const fn of subscribers)observe(fn,state);};
 function listen(type,callback){worker.addEventListener(type,callback);listeners.push([type,callback]);}
 function detach(){for(const [type,callback] of listeners)worker?.removeEventListener(type,callback);listeners.length=0;}
 const state={phase:'new',firstDraw:null,deviceRecoveryPending:false,initialized:false,entryUrl,initializations:0,frameRequests:0,frameCompletions:0,error:null,lastFrame:null,ui:null,observerErrors:[]};
 function observe(callback,...args){try{callback(...args);}catch(error){state.observerErrors.push(String(error?.message??error));}}
 const phase=value=>{if(value!=='active')invalidateView();state.phase=value;observe(onPhase,value);if(value==='active')notifySubscribers();};
 function stopFrames(){if(rafId!==null){caf(rafId);rafId=null;}}
 function fail(error){state.error=String(error?.message??error);if(!['retiring','closed','retired'].includes(state.phase))phase('held');stopFrames();observe(onError,error);}
 function epochChanged(){
  if(!client)return;
  const next=client.read().epoch,key=JSON.stringify(next);
  if(next.device!==deviceEpoch){deviceEpoch=next.device;state.deviceRecoveryPending=state.initialized;}
  if(epoch!==null&&epoch!==key){state.ui=null;if(!['retiring','retired','closed'].includes(state.phase)){phase('held');stopFrames();}}
  epoch=key;
 }
 function project(ui,meta){
  if(ui==null)return;
  if(typeof ui!=='object'||Array.isArray(ui))throw Error('Worker UI projection must be an object');
  const next=mergeSceneWorkerUi(state.ui,ui);
  if(next===state.ui)return;
  // A request sent before load can draw *after* replacement. The worker's
  // document identity decides which drawings belong to that scene.
  if(ui.sceneGeneration!=null&&ui.sceneGeneration!==drawnView?.pickScene?.generation)drawnView=null;
  else if(ui.camera!=null)invalidateView();
  applyUi(copy(ui),meta);state.ui=next;
  if(awaitingProjection&&awaitingProjection.sceneGeneration===ui.sceneGeneration){
   recordDraw(awaitingProjection,ui,viewGeneration);
  }
  notifySubscribers();
 }
 function progress(event,generation){
  epochChanged();
  recordDraw(event.value?.sceneDraw,event.value,generation);
  try{project(event.value?.ui,{kind:'progress',requestId:event.requestId,epoch:event.epoch});observe(onProgress,event);}
  catch(error){projectionError=error;fail(error);}
 }
 function recordDraw(result,ui,generation,inputCamera){
  if(generation!==viewGeneration||state.phase!=='active'||result?.sceneDrawn!==true)return false;
  const scene=result.sceneGeneration;
  // An ordered edit reports its draw before its final projection. A
  // canceled load can make this the first draw of a newer document.
  if(scene!=null&&state.ui?.sceneGeneration!=null&&scene!==state.ui.sceneGeneration){
   if(scene>state.ui.sceneGeneration){drawnView=null;awaitingProjection=result;}
   return false;
  }
  awaitingProjection=null;
  const camera=result.drawnCamera??inputCamera??drawnView?.camera;
  const objects=result.pickObjects??drawnView?.pickScene?.objects;
  if(!camera||(scene!=null&&!objects))return false;
  drawnView={camera,viewGeneration,pickScene:objects?{generation:scene,objects,domainGuide:ui?.domainGuide}:undefined};
  return true;
 }
 function track(handle,kind,operation){
  const generation=viewGeneration;
  const completion=handle.completion.then(result=>{
   epochChanged();
   if(result.output?.applied===true&&result.output.ui?.sceneGeneration==null&&['scene.applyDocument','scene.loadFile','scene.openSaved'].includes(operation))invalidateView();
   try{project(result.output?.ui??result.output?.value?.ui??result.output?.result?.ui,{kind,requestId:handle.requestId,epoch:result.epoch});}
   catch(error){error.workerResult=result;fail(error);throw error;}
   recordDraw(result.output?.foregroundReceipt?.result,result.output?.ui,generation);
   return result;
  }).finally(()=>pending.delete(handle.requestId));
  // The owner may observe later; keep transport failures from becoming global
  // unhandled rejections without replacing the caller's completion Promise.
  completion.catch(()=>{});pending.set(handle.requestId,{handle,completion});
  return Object.freeze({requestId:handle.requestId,completion,cancel:handle.cancel,control:handle.control,get progress(){return handle.progress;}});
 }
 function schedule(){if(state.phase==='active'&&rafId===null)rafId=raf(frame);}
 function frame(){
  rafId=null;if(state.phase!=='active')return;
  schedule();
  try{
   beforeFrame();
   if(pendingFrame)return;
   const stamp=now();if(!Number.isFinite(stamp)||!Number.isFinite(timeOrigin))throw Error('Worker page frame clock must be finite');
   const generation=viewGeneration;
   const input={now:stamp,timeOrigin,viewport:viewport(readViewport()),camera:copy(readCamera())};
   if(state.ui?.sceneGeneration!=null)input.sceneGeneration=state.ui.sceneGeneration;
   if(state.ui?.document)input.documentBlocked=state.ui.document.blocked;
   if(!drawnView)input.needPickObjects=true;
   const handle=track(client.request('frame',input),'frame');pendingFrame=handle;state.frameRequests++;
   handle.completion.then(result=>{
    state.lastFrame=result;state.frameCompletions++;notifySubscribers();
    // A successful request can skip rendering while lighting is held. Only
    // record a confirmed scene draw. This does not time GPU presentation.
    if(!recordDraw(result.output?.result,result.output?.result?.ui,generation,input.camera))return;
    if(!state.firstDraw){
     state.firstDraw=Object.freeze({requestedAt:stamp,completedAt:now(),attempts:state.frameRequests});
     observe(onFirstDraw,state.firstDraw);
    }
   },fail).finally(()=>{pendingFrame=null;});
  }catch(error){fail(error);}
 }
 function start(){
  if(startPromise)return startPromise;
  startPromise=(async()=>{
   phase('initializing');
   try{
    const initialViewport=viewport(readViewport());
    if(Object.values(canvases).some(canvas=>typeof canvas?.transferControlToOffscreen!=='function'))throw Error('Worker rendering requires transferable HTML canvases');
    worker=createWorker(entryUrl);client=createSceneWorkerClient({port:worker,sessionId});
    const message=()=>{epochChanged();if(client.read().closed&&!['closed','retired'].includes(state.phase))fail(Error(client.read().error));};
    listen('message',message);
    listen('error',()=>fail(Error(client.read().error??'Worker entry failed; settlement unknown')));
    listen('messageerror',()=>fail(Error('Worker message transfer failed; settlement unknown')));
    const transferred=Object.fromEntries(Object.entries(canvases).map(([name,canvas])=>[`${name}Canvas`,canvas.transferControlToOffscreen()]));
    const payload={...copy(initializePayload),...transferred,viewport:initialViewport,flameControls:copy(readFlameControls())};
    state.initializations++;
    const result=await track(client.initialize(payload,{transfer:Object.values(transferred),onProgress:progress}),'initialize').completion;
    if(projectionError)throw projectionError;
    validateInitialization(result,state.ui);
    epochChanged();
    if(!['retiring','closed','retired'].includes(state.phase)){state.initialized=true;phase('active');schedule();}
    return result;
   }catch(error){fail(error);throw error;}
  })();startPromise.catch(()=>{});return startPromise;
 }
 function request(operation,payload=null,options={}){
  if(!client||!state.initialized||!['active','held'].includes(state.phase))throw Error('Worker page is not initialized for commands');
  if(operation==='scene.pick'&&payload?.viewGeneration!=null){
   const scene=payload.pickScene?.generation;
   if(payload.viewGeneration!==viewGeneration||(scene!=null&&state.ui?.sceneGeneration!=null&&scene!==state.ui.sceneGeneration))throw Error('The clicked scene was replaced');
  }
  const observer=options.onProgress,generation=viewGeneration;
  return track(client.request(operation,payload,{...options,onProgress:event=>{progress(event,generation);observer?.(event);}}),'command',operation);
 }
 function recoverDevice(){
  if(recovering)return recovering;
  if(!state.deviceRecoveryPending||state.phase!=='held')return Promise.reject(Error('No held GPU device to replace'));
  const deviceAtStart=deviceEpoch;
  recovering=(async()=>{
   const result=await request('device.recover').completion;
   if(!result.output?.recovered||deviceEpoch!==deviceAtStart||state.phase!=='held')throw Error('GPU replacement was not confirmed for this scene');
   state.deviceRecoveryPending=false;state.error=null;phase('active');schedule();return result;
  })().finally(()=>{recovering=null;});
  return recovering;
 }
 function retire(){
  if(retirePromise)return retirePromise;
  retirePromise=(async()=>{
   stopFrames();phase('retiring');
   for(const {handle} of pending.values())handle.cancel('Page retirement requested');
   await Promise.allSettled([...pending.values()].map(entry=>entry.completion));
   if(!client)throw Error('Worker page has no initialized transport to retire');
   const result=await client.request('retire').completion;
   client.disconnect();detach();worker.terminate?.();state.initialized=false;phase('retired');return result;
  })().catch(error=>{if(!['closed','retired'].includes(state.phase))phase('held');fail(error);retirePromise=null;throw error;});
  retirePromise.catch(()=>{});return retirePromise;
 }
 return Object.freeze({start,request,retire,recoverDevice,
  readDrawnView:()=>copy(drawnView),
  holdFrames(reason='Worker frame requests held'){if(['retiring','retired','closed'].includes(state.phase))return;stopFrames();state.error=reason;phase('held');},
  resumeFrames(){if(!client||client.read().closed||!state.initialized||state.phase!=='held')throw Error('Worker page cannot resume frame requests');state.error=null;phase('active');schedule();},
  disconnect(){stopFrames();client?.disconnect();detach();phase('closed');},
  subscribe(listener){if(typeof listener!=='function')return ()=>{};subscribers.add(listener);return ()=>subscribers.delete(listener);},
  read:()=>({...state,pendingFrame:pendingFrame?.requestId??null,transport:client?.read()??null}),
 });
}
