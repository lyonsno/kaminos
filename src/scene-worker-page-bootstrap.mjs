import {createSceneWorkerPage,captureSceneWorkerCamera,applySceneWorkerSurfaces,mergeSceneWorkerUi} from './scene-worker-page.mjs';
import {mountSceneWorkerEditor} from './scene-worker-editor-page.mjs';
import {createSceneWorkerImageController} from './scene-worker-image-controller.mjs';
import {createSceneWorkerMeshController} from './scene-worker-mesh-controller.mjs';
import {checkedCameraView} from './scene-camera-views.mjs';
import {resolveSceneWorkerStartupInput} from './scene-worker-startup-input.mjs';
import {mountSceneWorkerWaterControls} from './scene-worker-water-controls.mjs';
import {installSceneWorkerPointerSelection} from './scene-worker-pointer-selection.mjs';

export function assertSceneWorkerStartup(reply,{admission,preferences,ui=reply.output?.ui}){
 const applied=ui?.initialization;
 if((admission?.data!=null||admission?.sceneFile||admission?.body!=null)&&applied?.sceneApplied!==true)throw Error('Worker has not confirmed applying the saved scene');
 if(preferences!=null&&applied?.preferencesApplied!==true)throw Error('Worker has not confirmed applying startup preferences');
}

// Page presentation only. The actual worker entry supplies the domain graph,
// saved-scene application, registry commands and their plain status projection.
// The normal page route continues using its existing boot and editor setup.
export function mountSceneWorkerPage({document,window,THREE,createControls,installNavigation,installPlacement,frameBox,
 admission,preferences,readFlameControls,entryUrl='/src/scene-worker.entry.bundle.mjs',createWorker,
 report=()=>{},onProgress=()=>{},createPage=createSceneWorkerPage}={}){
 const viewport=document.getElementById('viewport');
 let ui=null,closed=false;
 const firstDrawStatus=document.getElementById('worker-first-draw');
 let drawn=false;
 const recoveryButton=document.getElementById('worker-recover-device');
 const playbackListeners=new Set();
 const playbackState=()=>ui?.firePlayback??{active:false,paused:null};
 function updateUi(next){
  const previous=playbackState();ui=next;
  const current=playbackState();
  if(current.active!==previous.active||current.paused!==previous.paused)for(const listener of playbackListeners)listener();
 }
 const canvases={};let controls,navigation,editor,waterControls,pointerSelection,placement;
 try {
 for(const id of ['kaminos-host-renderer-canvas','kaminos-volume-canvas'])if(document.getElementById(id))throw Error(`Worker page canvas already mounted: ${id}`);
 for(const [name,id] of [['scene','kaminos-host-renderer-canvas'],['volume','kaminos-volume-canvas']]){
  if(document.getElementById(id))throw Error(`Worker page canvas already mounted: ${id}`);
  const canvas=document.createElement('canvas');canvas.id=id;canvas.dataset.sceneWorkerSurface=name;
  if(name==='scene'){canvas.style.width='100%';canvas.style.height='100%';canvas.style.display='block';}
  viewport.appendChild(canvas);canvases[name]=canvas;
 }
 const readViewport=()=>({width:viewport.clientWidth,height:viewport.clientHeight,pixelRatio:Math.min(window.devicePixelRatio||1,2)});
 const size=readViewport(),camera=new THREE.PerspectiveCamera(40,size.width/size.height,.01,100);camera.position.set(0,.6,3);
 controls=createControls(camera,canvases.scene);
 Object.assign(controls,{enableDamping:true,dampingFactor:.06,rotateSpeed:-.72,panSpeed:.45,zoomSpeed:.85,screenSpacePanning:true,minDistance:.5,maxDistance:Infinity});
 controls.mouseButtons={LEFT:null,MIDDLE:null,RIGHT:null};controls.touches={ONE:THREE.TOUCH.ROTATE,TWO:THREE.TOUCH.DOLLY_PAN};controls.target.set(0,0,0);
 const saved=resolveSceneWorkerStartupInput({preferences,location:window.location,admission}).camera;
 if(saved){
  for(const key of ['position','up'])if(Array.isArray(saved[key])&&saved[key].length===3)camera[key].fromArray(saved[key]);
  if(Array.isArray(saved.target)&&saved.target.length===3)controls.target.fromArray(saved.target);
  for(const key of ['near','far','fov'])if(Number.isFinite(saved[key]))camera[key]=saved[key];
 }
 camera.updateProjectionMatrix();controls.update();
 const navigationInput=document.getElementById('navigation-input-mode');
 let savedInput;try{savedInput=window.localStorage.getItem('kaminos.navigationInput');}catch{}
 navigationInput.value=preferences?.navigationInput??(['trackpad','mouse'].includes(savedInput)?savedInput:/Mac/i.test(window.navigator.userAgentData?.platform||window.navigator.platform)?'trackpad':'mouse');
 const navigationHint=document.getElementById('navigation-hint');
 const hint=text=>{navigationHint.textContent=text||'Click geometry to select · Shift-click extends selection · navigation uses the current camera pivot';navigationHint.dataset.active=String(!!text);};hint('');
 function boundsFrame(value){
  if(!value){report('Scene bounds have not been reported by the worker');return false;}
  if(![value.min,value.max].every(row=>Array.isArray(row)&&row.length===3&&row.every(Number.isFinite)))throw Error('Worker scene bounds are malformed');
  return frameBox(new THREE.Box3(new THREE.Vector3(...value.min),new THREE.Vector3(...value.max)),camera,controls);
 }
 // Record the viewport at input time. A delayed camera operation may
 // run after a resize, while the next draw still needs the live aspect.
 function atInputAspect(action){
  const aspect=camera.aspect;
  return ()=>{
   const live=camera.aspect;
   if(live===aspect)return action();
   camera.aspect=aspect;camera.updateProjectionMatrix();
   try{return action();}
   finally{camera.aspect=live;camera.updateProjectionMatrix();}
  };
 }
 const withView=action=>editor?editor.withView(atInputAspect(action)):action();
 const withSceneBounds=frame=>editor?editor.withSceneBounds(atInputAspect(frame)):frame();
 const frameSelected=()=>withSceneBounds(frameSelection);
 function frameSelection(){
  const guide=ui?.domainGuide,objects=ui?.selectionBounds;
  if(!guide||!ui?.selection?.ids.includes(guide.id))return boundsFrame(objects);
  if(!objects)return boundsFrame(guide);
  return boundsFrame({min:guide.min.map((v,i)=>Math.min(v,objects.min[i])),max:guide.max.map((v,i)=>Math.max(v,objects.max[i]))});
 }
 navigation=installNavigation({canvas:canvases.scene,viewport,camera,controls,roots:()=>[],
  frameAll:()=>withSceneBounds(()=>boundsFrame(ui?.bounds)),frameSelected,withView,blocked:()=>!!placement?.active(),inputMode:()=>navigationInput.value,status:hint,document,window});
 const navigationChanged=()=>{try{window.localStorage.setItem('kaminos.navigationInput',navigationInput.value);}catch{}hint('');navigationInput.blur();};
 navigationInput.addEventListener('change',navigationChanged);
 const page=createPage({entryUrl,...(createWorker?{createWorker}:{}),sceneCanvas:canvases.scene,volumeCanvas:canvases.volume,
  readViewport,readCamera:()=>captureSceneWorkerCamera(camera,controls.target),readFlameControls,
  initializePayload:{camera:captureSceneWorkerCamera(camera,controls.target),admission,preferences,location:{href:window.location.href,search:window.location.search,hash:window.location.hash}},
  validateInitialization:(reply,ui)=>assertSceneWorkerStartup(reply,{admission,preferences,ui}),
  beforeFrame(){const size=readViewport();if(camera.aspect!==size.width/size.height){camera.aspect=size.width/size.height;camera.updateProjectionMatrix();placement?.sync();}controls.update();},
  applyUi(value){
   const restored=value.camera==null?null:checkedCameraView(value.camera);
   const next=mergeSceneWorkerUi(ui,value);
   if(next===ui)return;
   if(next.surfaces)applySceneWorkerSurfaces(canvases,next.surfaces);
   if(restored){
    // A document changes the page input owner too. Consume only this explicit
    // reply, never the merged cache on later surface/status updates.
    const damping=controls.enableDamping;controls.enableDamping=false;
    try{controls.update();camera.position.fromArray(restored.position);camera.up.fromArray(restored.up);controls.target.fromArray(restored.target);
     for(const key of ['fov','near','far'])camera[key]=restored[key];camera.updateProjectionMatrix();controls.update();}
    finally{controls.enableDamping=damping;}
   }
   if(value.environmentLoading){const state=value.environmentLoading,label=document.getElementById('env-loading');if(label){label.style.display=state.quality==='full'?'none':'block';label.textContent=state.pending?`${state.name??'Environment'} · lighting loading…`:`${state.name??'Environment'} · ${state.quality==='preview'?'preview lighting':'neutral fallback'} · full map unavailable`;}}
   if(value.fireSettingsWarning&&value.fireSettingsWarning!==ui?.fireSettingsWarning)report(value.fireSettingsWarning);
   const guideChanged='domainGuide' in value&&JSON.stringify(value.domainGuide)!==JSON.stringify(ui?.domainGuide);
   updateUi(next);if(Object.keys(value).some(key=>['objects','selection','groups','history','document'].includes(key))){editor?.render(ui);placement?.sync();}else if(guideChanged)placement?.sync();waterControls?.render(ui);
  },
  onFirstDraw(){drawn=true;if(firstDrawStatus)firstDrawStatus.hidden=true;},
  onPhase(value){
   if(firstDrawStatus)firstDrawStatus.hidden=drawn||value!=='active';
   for(const canvas of Object.values(canvases))canvas.dataset.sceneWorkerState=value;
   if(recoveryButton)recoveryButton.hidden=value!=='held'||!page.read().deviceRecoveryPending;
   if(value==='active'){
    // Holding clears the mounted controls. The page retains the current
    // epoch's projection, including updates received during the hold.
    const retained=page.read().ui;
    if(retained)updateUi(retained);
    report(ui?.fireSettingsWarning??'Scene initialized');editor?.render(ui);placement?.sync();waterControls?.render(ui);
   }
   if(['held','retiring','retired','closed'].includes(value)){updateUi(null);pointerSelection?.clear();navigation?.cancel?.();editor?.clearInteraction();placement?.sync();editor?.render(null);waterControls?.render(null);report(`Worker scene ${value}; previous scene metadata is unavailable`);}
  },
  onProgress,onError:error=>report(`Worker scene: ${error.message}`)});
 if(document.getElementById('scene-object-list'))editor=mountSceneWorkerEditor({document,window,page,readPlacement:()=>placement,readCamera:()=>captureSceneWorkerCamera(camera,controls.target),readUi:()=>ui,report});
 waterControls=mountSceneWorkerWaterControls({document,page,readUi:()=>ui,report});
 placement=installPlacement?.({viewport,camera,controls,page,readUi:()=>ui,frameSelected,withView,report});
 pointerSelection=installSceneWorkerPointerSelection({canvases,page,pick:editor?.pick,unavailable:()=>editor?.pick(null),report});
 const image=createSceneWorkerImageController({page});
 const mesh=createSceneWorkerMeshController({page});
 function detach(){if(closed)return;closed=true;recoveryButton?.removeEventListener('click',recover);placement?.dispose();pointerSelection?.dispose();waterControls?.dispose();editor?.dispose();navigation.dispose();controls.dispose();navigationInput.removeEventListener('change',navigationChanged);}
 const recover=async()=>{
  recoveryButton.disabled=true;report('Restoring the scene on a new GPU device…');
  try{await page.recoverDevice();report('GPU restored. Simulations restarted from their authored settings.');}
  catch(error){report('GPU recovery failed: '+error.message);}
  finally{recoveryButton.disabled=false;}
 };
 recoveryButton?.addEventListener('click',recover);
 const pagehide=()=>{page.holdFrames('Page leaving; resource retirement requested');void page.retire().then(detach,error=>report(`Worker cleanup held: ${error.message}`));};
 window.addEventListener('pagehide',pagehide,{once:true});
 const flame=Object.freeze({
  read:()=>({...playbackState()}),
  subscribe(listener){playbackListeners.add(listener);return ()=>playbackListeners.delete(listener);},
  coverageGesture:async data=>(await page.request('fire.coverageGesture',data).completion).output,
  readLighting:async()=>(await page.request('fire.liveLighting',{}).completion).output,
  setLighting:async (patch,generation)=>(await page.request('fire.configureLighting',generation===undefined?patch:{generation,patch}).completion).output.value,
  edits:editor?.edits,
  async readOpticalParticles(){
   return (await page.request('fire.readOpticalParticles',{}).completion).output;
  },
  async setOpticalParticles(settings,generation){
   return (await page.request('fire.setOpticalParticles',generation===undefined?settings:{generation,patch:settings}).completion).output.value;
  },
  async setAmbientBoundary(patch,generation){
   return (await page.request('fire.setAmbientBoundary',generation===undefined?patch:{generation,patch}).completion).output.value;
  },
  async setPaused(paused){
   if(page.read().phase!=='active')throw Error('Worker scene playback is unavailable');
   const {output}=await page.request('fire.pause',{paused}).completion;
   if(output?.mutationApplied!==true||output.value?.paused!==paused)throw Error('Worker did not confirm requested flame playback');
   return output.value;
  },
 });
 return Object.freeze({page,image,mesh,editor,flame,frameSelected,camera,controls,navigation,canvases,
  start:()=>page.start(),
  async retire(){const result=await page.retire();detach();window.removeEventListener('pagehide',pagehide);for(const canvas of Object.values(canvases))canvas.remove();return result;},
  read:()=>({worker:page.read(),ui,navigation:navigation.state()}),
 });
 }catch(error){placement?.dispose();pointerSelection?.dispose();waterControls?.dispose();editor?.dispose();navigation?.dispose();controls?.dispose();for(const canvas of Object.values(canvases))canvas.remove();throw error;}
}
