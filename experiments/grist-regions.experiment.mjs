import {earthVisit,mountEarthPanel,EARTH_SCHEMA,PHYSICS_SCHEMA,checkSavedEarth,checkContinuation} from './grist-bench.mjs';
import {createFinePatch} from '../earth-gpu/fine-patch.mjs';
import {createWorkedInspection} from './grist-worked-inspection.mjs';
import {readGritBindings} from '../earth-gpu/worked-earth-integral.mjs';
import {readClayBonds} from '../earth-gpu/clay-state.mjs';
import {MIXING_RECIPE} from '../earth-gpu/mixing-recipe.mjs';
import * as THREE from '../lib/three.webgpu.js';
import {makeRegionState,regionSummary} from '../earth-gpu/regions.mjs';
import {createRegionSolver,MAX_CONNECTEDNESS,savedVector} from '../earth-gpu/region-solver.mjs';
import {installGristTrackpadGrip} from './grist-trackpad-input.mjs';
import {createPacketView} from '../earth-gpu/packet-view.mjs';
export default {id:'grist-regions',title:'Grist — two connected material regions',create:createGristRegions};

export async function createGristRegions({host,inputs={},record,updateInputs,checkpoint,bench},{slab=false,trackpad=false,compaction=false,mixing=false,worked=false}={}){
 const largeWorked=worked&&inputs.largeWorked===true;
 const deepWorked=worked&&inputs.deepWorked===true;
 const clodPair=worked&&inputs.clodPair===true;
 const clay=worked&&inputs.clay===true;
 const size=slab?(inputs.slabSize??3):null;
 const state=makeRegionState({slabSize:size,notch:inputs.notch??!worked,compaction,mixing,worked,largeWorked,deepWorked,clodPair,clay,
  samplesPerRegion:inputs.samplesPerRegion??(worked?96:mixing?MIXING_RECIPE.bed:compaction?3072:1536),
  gritCount:mixing?undefined:inputs.gritCount??(compaction?6:slab?12*size**2:24)});
 const population={...regionSummary(state),grit:state.mineralCount,
  ...(deepWorked?{layers:state.layers,wallHeight:state.trayWallHeight}:{})};
 const source=worked?'grist-worked-earth':mixing?'grist-mixing':compaction?'grist-compaction':trackpad?'grist-trackpad':slab?'grist-peel':'grist-regions';
 const width=state.width*100,depth=state.depth*100;
 const footprint=slab||compaction?Math.max(width,depth)/2.6:1;
 let session,renderer,device;
 let solver,view,stop,paused=inputs.paused??false,disposed=false,failure=null,panel,status,disposeDrag,directGrip,gripGain=1,frames=0,restarting=false,packingVisible=false,packingButton,resetButton,refineButton,refinement,restartError=null;
 let inspectButton,playButton,inspection,autoPose,autoPosition,autoAfter=0,lastFineStep=-1,manualStep=false;
 let restoredStep=checkpoint?.step??null,preparedLift=false,originLabel;
 let saving=false,saveError=null,saveNotice,leaveButton,discardButton,releaseButton,leaveChoice,visit;
 if(checkpoint){
  paused=true;
  gripGain=checkpoint.physics.controls.gripGain;
  packingVisible=checkpoint.packingVisible;
  // Leave lastFineStep unset. The last physical tick may have invalidated
  // accepted detail before the next automatic check, even with no retries.
  autoPose=checkpoint.autoPose;
  autoPosition=checkpoint.autoPosition;
 }
 const materialDrags=[],materialFields=[];
 const root=new THREE.Group();root.name=clay?'Earth with damp clay':worked?'Worked earth':mixing?'Earth mixture':compaction?'Loose earth bed':slab?'Peelable material slab':'Two connected material regions';root.scale.setScalar(100);
 const toolRadius=compaction?.0034:.0022;
 const tool=new THREE.Mesh(new THREE.SphereGeometry(toolRadius*100,24,16),new THREE.MeshStandardMaterial({color:0x9abbb7,roughness:.3,transparent:true,opacity:.28,depthWrite:false}));tool.name='Forming tool — move to press and drag';tool.position.set(0,.94,.25);
 if(compaction)tool.position.set(-.6,.92,0);
 if(worked)tool.position.set(-.68,.67,0);
 if(deepWorked)tool.position.y=state.trayWallHeight*100+.38;
 if(slab)tool.position.set(size*state.patchPitch[0]*40,1.05,-size*state.patchPitch[1]*39);
 const grip=new THREE.Group();grip.name='Right grip — move to pull the connection';grip.position.set(.75,.34,0);
 if(slab)grip.position.set(size*state.patchPitch[0]*50,.34,-(size-1)*state.patchPitch[1]*50);
 if(clodPair){
  const centers=state.grips.map(({node})=>new THREE.Vector3(...state.floats.subarray(node*24,node*24+3)));
  grip.position.set(0,0,0);
  for(const point of centers)grip.position.addScaledVector(point,100/centers.length);
  grip.name='Upper clay edge — press down or lift';
  grip.scale.set(.65,.65,.53);
  tool.position.set(-.86,.65,0);
 }
 const jawMaterial=new THREE.MeshStandardMaterial({color:0x536961,metalness:.3,roughness:.5});
 for(const z of [-.39,.39]){const jaw=new THREE.Mesh(new THREE.BoxGeometry(.12,.22,.07),jawMaterial);jaw.position.z=z;grip.add(jaw);}const handle=new THREE.Mesh(new THREE.BoxGeometry(.12,.07,.85),jawMaterial);handle.position.y=.12;grip.add(handle);
 const toolStart=tool.position.clone(),gripStart=grip.position.clone(),tray=new THREE.Mesh(new THREE.BoxGeometry(width,.03,depth),new THREE.MeshStandardMaterial({color:0x47413a,roughness:.9}));tray.position.y=-.025;
 if(mixing){
  const height=state.trayWallHeight===undefined?.36:state.trayWallHeight*100,thickness=.05;
  for(const alongX of [true,false])for(const side of [-1,1]){
   const rim=new THREE.Mesh(new THREE.BoxGeometry(
    alongX?width+thickness*2:thickness,height,alongX?thickness:depth),tray.material);
   rim.position.set(alongX?0:side*(width+thickness)/2,height/2+.01,alongX?side*(depth+thickness)/2:0);
   tray.add(rim);
  }
 }

 const hold=new THREE.Mesh(new THREE.BoxGeometry(.13,.13,slab?size*state.patchPitch[1]*100:.85),jawMaterial);hold.name='Fixed left edge';hold.position.set(slab?-size*state.patchPitch[0]*50:-.75,.03,0);
 const objects={root,tray,tool,...(clodPair?{grip}:{})};
 function objectPoses(){
  return Object.fromEntries(Object.entries(objects).map(([name,object])=>[name,{
   position:object.position.toArray(),quaternion:object.quaternion.toArray(),scale:object.scale.toArray(),
  }]));
 }
 function applyPoses(poses){
  for(const [name,object] of Object.entries(objects)){
   for(const [key,n] of [['position',3],['quaternion',4],['scale',3]]){
    const values=poses[name]?.[key];
    if(!savedVector(values,n))throw Error('Invalid saved '+name+' '+key);
    object[key].fromArray(values);
   }
  }
 }
 let toolAsset,gripAsset;
 const toolPose=()=>{root.updateMatrixWorld(true);tool.updateMatrixWorld(true);const p=root.worldToLocal(tool.getWorldPosition(new THREE.Vector3())),s=tool.getWorldScale(new THREE.Vector3()).x/root.getWorldScale(new THREE.Vector3()).x;return {position:p.toArray(),radius:toolRadius*100*s};};
 const gripDelta=()=>grip.position.clone().sub(gripStart).multiplyScalar(.01).toArray();
 const frame=()=>{
  session.setView(clodPair?{position:[1.75,1.63,2.10],target:[0,.13,0],fov:45}:deepWorked?{position:[2.83,5.82,3.52],target:[0,1.40,0],fov:35}:
   {position:[2.5*footprint,(compaction?2.6:1.9)*footprint,3.1*footprint],target:[0,.22,0],fov:35});
  return read();
 };
 const read=()=>({restarting,route:worked?'grist/worked-earth':mixing?'grist/mixing-bed':compaction?'grist/compaction-bed':trackpad?'grist/trackpad-peel':slab?'grist/peelable-slab':'grist/two-fixed-local-lattices',paused,failure,solver:solver?.read(),population,
  slabSize:size,notch:slab?state.notch:null,tool:toolPose(),gripDelta:gripDelta(),
  ...(compaction?{packingVisible}:{}),
  ...(mixing?{ingredients:state.ingredients,refinement:refinement?.read()}:{}),
  ...(clodPair?{gripHeld:gripGain!==0}:{}),
  ...(worked?{bench:{restoredStep,saving,saveError},inspection:inspection?.read(),preview:view?.read(),view:session.readView()}:{}),
  ...(trackpad?{gripInput:directGrip?.read(),gripGain}:{}),
  limits:worked?'Compactable clods with breakable interfaces and contact-dependent grit attachment.':mixing?'Detachable grains and crumbs over a compactable cohesive bed.':compaction?'One continuous matrix, retained local pore closure and analytical grit.':slab?'Breakable patch boundaries; each patch retains its own material history.':'Fixed two-region yielding-lattice surrogate; fine particles have compliant local response.',
  adapter:renderer.backend.adapter?.info??device.adapterInfo??null});
 function moveGrip(position) {
  grip.position.copy(position);
  if (trackpad) session.redraw();
  else host.scene.refreshPresentation(gripAsset);
  record({kind:'grist.grip',value:gripDelta()});
 }
 function setGripGain(gain) {
  if (gripGain===gain) return;
  gripGain=gain;
  record({kind:'grist.grip-gain',value:gain});
 }
 function requiresPageRecovery(){return Boolean(solver?.read().failure);}
 function update(){
  const inspecting=inspection?.active(),integral=inspection?.read();
  const blocked=saving||restarting||manualStep;
  if(leaveButton)leaveButton.disabled=blocked||integral.phase==='preparing'||integral.phase==='closing';
  if(discardButton)discardButton.disabled=leaveButton.disabled;
  if(releaseButton){
   releaseButton.disabled=blocked||Boolean(inspecting)||gripGain===0;
   releaseButton.textContent=gripGain===0?'Released':'Release grip';
  }
  if(inspectButton){
   inspectButton.textContent=integral.phase==='preparing'?'Cancel inspection':inspecting?'Back to shaping':'Inspect integral';
   inspectButton.disabled=blocked||integral.phase==='closing'||Boolean(solver?.read().failure&&!inspecting);
  }
  if(playButton){playButton.disabled=blocked||Boolean(inspecting);playButton.textContent=paused?'Play':'Pause';}
  if (resetButton) {
   resetButton.disabled=blocked||Boolean(inspecting);
   resetButton.textContent=restarting?'Restarting…':requiresPageRecovery()?'Reload page':'Start again';
  }
  const fine=refinement?.read();
  const refining=fine&&['capturing','solving','checking'].includes(fine.phase);
  if(refineButton){
   refineButton.disabled=restarting||refining||Boolean(solver?.read().failure);
   refineButton.textContent=refining?'Refining…':'Refine near tool';
  }
  for(const input of materialFields)input.disabled=blocked||Boolean(inspecting);
  if(packingButton){packingButton.disabled=blocked||Boolean(inspecting);packingButton.textContent=packingVisible?'Hide packing':'Show packing';packingButton.setAttribute('aria-pressed',String(packingVisible));}
  if (!status) return;
  // A blocked switch can coexist with an active inspection or a solver error.
  if(saveNotice){
   const message=saving?'Saving Earth in this browser…':saveError?'Save failed · '+saveError:'';
   saveNotice.hidden=!message;
   if(saveNotice.textContent!==message)saveNotice.textContent=message;
  }
  if(failure){status.textContent=failure;return;}
  if(integral?.failure){status.textContent=integral.failure;return;}
  if(integral?.phase==='preparing'){
   const progress=integral.progress;
   const messages={
    capturing:()=> 'Capturing the worked tray…',
    planning:()=> 'Preparing '+progress.packets.toLocaleString()+' damp packets…',
    relaxing:()=> 'Settling fine grains · pass '+progress.completed+' of '+progress.total,
    geometry:()=> 'Building geometry · '+progress.completed.toLocaleString()+' of '+progress.total.toLocaleString()+' packets and grains',
    indexing:()=> 'Building the ray index · '+progress.triangles.toLocaleString()+' triangles',
    starting:()=> 'Starting the path tracer…',
   };
   status.textContent=messages[progress?.stage]?.()??'Preparing the integral…';
   return;
  }
  if(integral?.phase==='integral'){
   const count=integral.completedSamples;
   const reconstructed=integral.source.reconstructedFrames;
   status.textContent=count?'Whole tray · '+count+(count===1?' sample':' samples')+(reconstructed?' · '+reconstructed+' rebuilt packet frames':''):'Tracing the frozen tray…';
   return;
  }
  if (restartError || restarting) {
   status.textContent=restartError??'Restoring the specimen…';
   return;
  }
  if (trackpad && !failure) {
   const input=directGrip.read();
   status.textContent=input.source==='webkit-force'
    ? 'Trackpad pressure '+Math.round(input.normalized*100)+'%'
    : 'Drag the corner grip to peel.';
   return;
  }
  if(clodPair&&gripGain===0&&!packingVisible){status.textContent=paused?'Grip released · Play to let the clods settle.':'Grip released · the clods are free to settle.';return;}
  if(!failure&&restoredStep!==null&&paused&&solver.read().steps===restoredStep&&!packingVisible){
   status.textContent=clodPair?'Grip held · Play to resume, or release the grip first.':'Play to continue shaping.';return;
  }
  if(!failure&&preparedLift&&paused&&solver.read().steps===122&&!packingVisible){
   status.textContent='Grip held · the ochre clod is lifting. Release grip, then Play to let it fall.';return;
  }
  if(!failure&&worked){status.textContent=packingVisible?'Damp packing · blue is loose, orange is packed.':clodPair?'Press the upper edge down, then lift it. Ochre marks the lower clod.':deepWorked?'Deep tray · '+state.mobileCount.toLocaleString()+' loose grains and crumbs':'Press and drag through the band of loose grit.';return;}
  if(!failure&&mixing&&refining){status.textContent='Solving fine material near the tool. The tray stays live.';return;}
  if(!failure&&mixing&&fine?.last&&!packingVisible){status.textContent=fine.last.message;return;}
  status.textContent=failure??(mixing?(packingVisible?'Damp matrix packing · blue is loose, orange is packed.':'Work the gold crumbs, sand and gray gravel into the damp bed.'):compaction?(packingVisible?'Packing cue · blue is loose, orange is packed.':'Lower the forming tool to press. Lift it, then drag across the bed.'):slab?'Move the corner grip to peel. The far edge is held.':'Left edge held · select the right grip to pull, or the translucent tool to press');}
 async function restart(){
  if(restarting||disposed) return read();
  if(inspection?.active())throw Error('Return to shaping before restarting');
  autoPose=null;
  autoPosition=null;
  lastFineStep=-1;
  restarting=true;
  restartError=null;
  saveError=null;
  directGrip?.cancel();
  update();
  try{
   await refinement?.reset();
   await solver.wait();
   if(disposed) return;
   solver.restart();
   restoredStep=null;preparedLift=false;
   originLabel?.remove();
   setGripGain(1);
   if(clodPair)grip.visible=true;
   if(!compaction||clodPair)moveGrip(gripStart);
   tool.position.copy(toolStart);
   tool.quaternion.identity();
   tool.scale.setScalar(1);
   if(worked)visit=earthVisit({objects,save:saveSpecimen});
   host.scene.refreshPresentation(toolAsset);
   session.redraw();
   record({kind:'grist.restart'});
  }catch(error){
   restartError=error.message;
   throw error;
  }finally{
   restarting=false;
   update();
  }
  return read();
 }
 function showPacking(value){
  if(!compaction||typeof value!=='boolean')throw Error('Packing display requires the compaction bed and a boolean');
  packingVisible=value;view.packing(value);session.redraw();update();return read();
 }
 async function refine(){
  if(restarting||disposed)throw Error('The specimen is restarting');
  const tool=toolPose();
  record({kind:'grist.refine-near-tool',value:tool});
  await refinement.refine(tool);
  return read();
 }
 function scheduleFine(tool){
  if(!worked)return;
  const shifted=autoPosition&&(
   Math.hypot(...tool.position.map((x,k)=>x-autoPosition.position[k]))>tool.radius*.015
   ||Math.abs(tool.radius-autoPosition.radius)>tool.radius*.015);
  autoPosition=tool;
  if(shifted){
   autoAfter=performance.now()+220;
   if(tool.position[1]-tool.radius<state.preparationHeight)autoPose=tool;
  }
 }
 function refreshFine(){
  const now=performance.now();
  if(now<autoAfter)return;
  const fine=refinement.read();
  if(['capturing','solving','checking'].includes(fine.phase))return;
  const step=solver.read().steps;
  const retry=fine.phase==='changed'&&fine.retryParents>0;
  const refreshCached=(fine.cachedParents>0||fine.retryParents>0)&&step!==lastFineStep;
  if(!autoPose&&!retry&&!refreshCached)return;
  const pose=autoPose;
  autoPose=null;
  lastFineStep=step;
  autoAfter=now+360;
  void refinement.refine(pose??null).catch(update);
 }
 async function advance({steps=1}={}){
  if(restarting||manualStep||inspection?.active())throw Error('The live tray is held');
  manualStep=true;
  saveError=null;
  try{
   if(worked)await refinement.wait()?.catch(()=>{});
   await solver.wait();
   if(restarting||inspection?.active())throw Error('The live tray is held');
   solver.control({gripDelta:gripDelta(),gripGain});
   const pose=toolPose();
   if(!solver.advance({steps,tool:pose}))throw Error('Material step not admitted');
   visit?.edit();
   scheduleFine(pose);
   await solver.wait();
   session.redraw();
   return read();
  }finally{manualStep=false;if(panel)update();}
 }
 function beforeLeave(){
  const choice=leaveChoice;
  leaveChoice=undefined;
  return visit.leave(choice);
 }
 async function saveSpecimen(replace){
  if(restarting||manualStep||saving||disposed)throw Error('Let the current Earth edit finish');
  saving=true;saveError=null;update();
  try{
   const frozen=inspection.checkpoint(),poses=objectPoses(),camera=session.readView();
   await refinement.wait()?.catch(()=>{});
   const {physicalSteps,controls,solverSettings,lastTool,floats,tets,linkWords}=await solver.capture();
   const specimen={schema:EARTH_SCHEMA,inputs,step:physicalSteps,view:camera,objects:poses,
    packingVisible,autoPose,autoPosition,fine:refinement.checkpoint(),inspection:frozen,
    physics:{schema:PHYSICS_SCHEMA,physicalSteps,controls,solverSettings,lastTool,floats,tets,linkWords}};
   checkSavedEarth(specimen);checkContinuation(specimen);
   await bench.write(specimen,{replace});
   return {step:physicalSteps,integral:Boolean(frozen)};
  }catch(error){
   saveError=error.message||String(error);
   throw error;
  }finally{saving=false;update();}
 }
 function clearReleasedSelection(){
  const selection=window.kaminosSelection;
  if(selection?.read().ids.includes(gripAsset.id))selection.clear();
 }
 // A direct setup for the same press and lift as the contact experiment.
 // Only the fresh link performs this gesture. Returning uploads the saved state.
 async function prepareLift(){
  let last=0;
  for(const [target,count] of [[0,8],[-.001,20],[-.001,16],[0,12],[.0028,36],[.005,30]]){
   for(let i=1;i<=count;i++){
    grip.position.copy(gripStart);
    grip.position.y+=(last+(target-last)*i/count)*100;
    await advance();
   }
   last=target;
  }
  host.scene.refreshPresentation(gripAsset);
 }
 function releaseGrip(){
  solver.control({gripGain:0});
  saveError=null;
  visit.edit();
  setGripGain(0);
  grip.visible=false;
  clearReleasedSelection();
  session.redraw();update();
  return read();
 }
 const ops={restart,...(clodPair?{releaseGrip}:{}),...(worked?{
  saveSpecimen:()=>visit.leave('save'),
  inspectIntegral:values=>{
   if(restarting||manualStep)throw Error('Let the current material edit finish before inspection');
   saveError=null;
   return inspection.inspect(values);
  },
  returnToShaping:()=>{saveError=null;return inspection.close();},
  material(values){
   if(inspection.active())throw Error('Return to shaping to tune the mixture');
   if(Object.keys(values).some(key=>!['pickup','breakability','clayCohesion'].includes(key)))throw Error('Unknown mixture control');
   const previous=solver.read();
   solver.control(values);
   saveError=null;
   if(Object.keys(values).some(key=>values[key]!==undefined&&values[key]!==previous[key]))visit.edit();
   for(const field of materialFields){
    const key=field.dataset.key;
    if(values[key]!==undefined&&field.valueAsNumber!==values[key])field.value=String(values[key]);
   }
   if(!checkpoint&&clay&&values.clayCohesion!==undefined)updateInputs?.({...inputs,clayCohesion:values.clayCohesion});
   record({kind:'grist.material',value:values});update();return read();
  },
 }:{}),...(mixing?{refine}:{}),...(compaction?{packing:showPacking}:{}),
  pause(value){
   if(typeof value!=='boolean')throw Error('Boolean pause required');
   if(paused&&!value)visit?.edit();
   paused=value;
   saveError=null;
   record({kind:'grist.pause',value});update();return read();
  },
  connection(value){
   solver.control({strength:value});
   visit?.edit();
   record({kind:'grist.connection',value});return read();
  },
  tool({position,radius}={}){if(position){if(position.length!==3||!position.every(Number.isFinite))throw Error('Finite tool position required');tool.position.fromArray(position.map(x=>x*100));}if(radius!==undefined){if(!(radius>0&&Number.isFinite(radius)))throw Error('Positive radius required');tool.scale.setScalar(radius/toolRadius);}host.scene.refreshPresentation(toolAsset);record({kind:'grist.tool',value:toolPose()});return read();},grip(value){if(gripGain===0)throw Error('The grip was released');if(compaction&&!clodPair)throw Error('The compaction bed uses the forming tool');if(value.length!==3||!value.every(Number.isFinite))throw Error('Finite grip displacement required');moveGrip(new THREE.Vector3(...value).multiplyScalar(100).add(gripStart));return read();},advance,async snapshot(){const s=await solver.capture();
  const connections=s.connections.map((_,index)=>{
   const offset=(s.attachments.length+index)*16;
   return {rest:s.linkWords[offset+13],damage:s.linkWords[offset+14]};
  });return {...s,...(refinement?{fine:refinement.snapshot(s)}:{}),floats:Array.from(s.floats),tets:Array.from(s.tets),triangles:Array.from(s.triangles),ties:Array.from(s.ties),linkWords:Array.from(s.linkWords),connections,...(worked?{gritBindings:readGritBindings(s)}:{}),...(clay?{clayBonds:readClayBonds(s)}:{}),solver:solver.read()};},frame};
 try{
  if(checkpoint){applyPoses(checkpoint.objects);grip.visible=gripGain!==0;}
  session=await host.scene.open();
  renderer=host.scene.renderer();
  device=renderer.backend.device;
  view=createPacketView(renderer,{...state,grainCount:state.mineralCount,packetCount:state.sampleCount+state.crumbCount});root.add(view.group);
  solver=await createRegionSolver({device,state,checkpoint:checkpoint?.physics,bodyBuffer:view.bodyBuffer,tetBuffer:view.tetBuffer,linkBuffer:view.linkBuffer,iterations:6,dt:1/480});
  if(!checkpoint&&clay&&inputs.clayCohesion!==undefined)solver.control({clayCohesion:inputs.clayCohesion});
  if(mixing)refinement=createFinePatch({
   capture:()=>solver.capture(),
   display:groups=>{view.setFinePatch(groups);if(!disposed)session.redraw();},
   changed:update,automatic:worked,checkpoint:checkpoint?.fine,
  });
  if(worked)inspection=createWorkedInspection({
   host,session,record,root,tray,tool,grip:clodPair?grip:null,
   capture:async()=>{await refinement.wait()?.catch(()=>{});return solver.capture();},
   history:()=>refinement.history(),changed:update,
  });
  await session.attach(root,{owned:true,metadata:{label:root.name,source:'kaminos:'+source,type:'experiment'}});await session.attach(tray,{owned:true,metadata:{label:'Material tray',source:'kaminos:grist-tray',type:'experiment'}});if(!compaction)await session.attach(hold,{owned:true,metadata:{label:hold.name,source:'kaminos:grist-hold',type:'experiment'}});
  toolAsset=await session.attach(tool,{owned:true,metadata:{label:tool.name,source:'kaminos:grist-forming-tool',type:'experiment'}});if(!compaction||clodPair)gripAsset=await session.attach(grip,{owned:true,presentation:trackpad,metadata:{label:grip.name,source:'kaminos:grist-grip',type:'experiment'}});
  if(checkpoint){
   view.packing(packingVisible);
   session.setView(checkpoint.view);
   if(clodPair&&gripGain===0)clearReleasedSelection();
   if(checkpoint.inspection)await inspection.reopen(checkpoint.inspection);
  }else{
   ops.frame();
   if(clodPair&&inputs.lifted===true){
    paused=true;
    await prepareLift();preparedLift=true;
   }
  }
  // Start tracking after the example's press and lift, including its scripted steps.
  if(worked)visit=earthVisit({objects,save:saveSpecimen,restored:Boolean(checkpoint)});
  if (trackpad) directGrip=installGristTrackpadGrip({
   canvas:renderer.domElement,camera:host.scene.viewportCamera(),grip,occluders:[tray,hold],
   admit:()=>!restarting&&host.scene.admitsViewportGrip(),move:moveGrip,setGain:setGripGain,changed:update,
  });
  stop=session.onFrame(()=>{if(disposed)return;try{if(!saving&&!restarting&&!manualStep&&!inspection?.active()){
   if(!paused){
    visit?.observe();
    const pose=toolPose();
    solver.control({gripDelta:gripDelta(),gripGain});
    if(solver.advance({steps:2,tool:pose}))scheduleFine(pose);
    session.redraw();
   }
   if(worked)refreshFine();
  }if(++frames%15===0)update();const f=solver.read().failure;if(f){failure=f;paused=true;update();}}catch(e){failure=e.message;paused=true;update();}});
  if(worked){
   for(const [name,operation] of Object.entries(ops)){
    ops[name]=value=>{
     if(saving)throw Error('Earth is being saved');
     if(inspection.active()&&!['snapshot','saveSpecimen','returnToShaping'].includes(name))
      throw Error('Return to shaping before changing the tray');
     return operation(value);
    };
   }
  }
  return {read,operations:ops,beforeLeave:worked?beforeLeave:undefined,mount({document,invoke,leave}){
  panel=mountEarthPanel(document,compaction);
  const {ui}=panel;
  if(worked)ui.classList.add('grist-bench');
  if(preparedLift||restoredStep!==null){
   originLabel=document.createElement('p');
   originLabel.textContent=preparedLift?'Pressed clay example · Save & leave keeps this step in your one local Earth slot.':
    'Saved Earth · restored from step '+restoredStep;
   ui.append(originLabel);
  }
  const play=document.createElement('button');play.textContent=paused?'Play':'Pause';play.onclick=()=>{ops.pause(!paused);play.textContent=paused?'Play':'Pause';};ui.append(play);playButton=play;resetButton=document.createElement('button');resetButton.onclick=()=>{
   if(requiresPageRecovery()) location.reload();
   else void invoke('restart').catch(()=>{});
  };ui.append(resetButton);
  if(compaction){
   packingButton=document.createElement('button');
   packingButton.onclick=()=>showPacking(!packingVisible);
   ui.append(packingButton);
  }
  if(worked){
   inspectButton=document.createElement('button');
   inspectButton.title='Pause shaping and render finer material across this tray';
   inspectButton.onclick=()=>void invoke(inspection.active()?'returnToShaping':'inspectIntegral').catch(update);
   ui.append(inspectButton);
   if(clodPair){
    releaseButton=document.createElement('button');
    releaseButton.onclick=()=>ops.releaseGrip();
    ui.append(releaseButton);
   }
   if(leave){
    leaveButton=document.createElement('button');
    leaveButton.textContent='Save & leave';
    leaveButton.title='Save this step in this browser. Choose Grist — mix an earth specimen to return.';
    leaveButton.onclick=()=>{leaveChoice='save';void leave().catch(update);};
    discardButton=document.createElement('button');
    discardButton.textContent='Leave without saving';
    discardButton.title='Keep the previous Earth save. You can return to it and try a different move.';
    discardButton.onclick=()=>{leaveChoice='discard';void leave().catch(update);};
    ui.append(leaveButton,discardButton);
    saveNotice=document.createElement('p');
    saveNotice.setAttribute('role','status');
    ui.append(saveNotice);
   }
   const mixture=document.createElement('div');mixture.className='mixture';ui.append(mixture);
   const fields=[['Breakability','breakability'],['Grit uptake','pickup']];
   if(clay)fields.push(['Clay cohesion','clayCohesion']);
   for(const [label,key] of fields){
    const row=document.createElement('label'),input=document.createElement('input');
    input.dataset.key=key;
    row.textContent=label+' ';
    input.type='number';input.min='0';input.max='4';input.step='.05';input.value=String(solver.read()[key]);
    input.setAttribute('aria-label',label);
    input.oninput=()=>{
     const value=input.valueAsNumber;
     if(Number.isFinite(value)&&value>=0&&value<=4&&!saving&&!inspection.active())ops.material({[key]:value});
    };
    row.append(input);mixture.append(row);materialFields.push(input);
    materialDrags.push(host.controls.installNumberDrag?.({input,grip:row,step:.05}));
   }
  }else if(mixing){
   refineButton=document.createElement('button');
   refineButton.onclick=()=>void invoke('refine').catch(()=>{});
   ui.append(refineButton);
  }
  if(slab){
   const label=document.createElement('label');
   label.textContent='Slab ';
   const select=document.createElement('select');
   select.setAttribute('aria-label','Slab size');
   for(const n of new Set([3,5,10,20,size])){
    select.add(new Option(n+' × '+n,n,false,n===size));
   }
   select.onchange=()=>{
    const url=new URL(location.href);
    url.searchParams.set('experiment_inputs',JSON.stringify({...inputs,slabSize:Number(select.value),paused:true}));
    location.assign(url);
   };
   label.append(select);
   ui.append(label);
  }
  if(!compaction){const label=document.createElement('label');label.textContent='Connectedness ';const input=document.createElement('input');input.type='number';input.min='0';input.max=String(MAX_CONNECTEDNESS);input.step='.05';input.value=String(solver.read().connectionStrength);input.setAttribute('aria-label','Connectedness');label.title='Above 1, seams tolerate more stretch before damage';input.setAttribute('aria-description',label.title);input.oninput=()=>{const x=input.valueAsNumber;if(Number.isFinite(x)&&x>=0&&x<=MAX_CONNECTEDNESS)ops.connection(x);};label.append(input);ui.append(label);disposeDrag=host.controls.installNumberDrag?.({input,grip:label,step:.05});}status=document.createElement('p');ui.append(status);update();},async dispose(){disposed=true;stop?.();directGrip?.dispose();disposeDrag?.dispose();for(const handle of materialDrags)handle?.dispose?.();panel?.dispose();await inspection?.dispose();await refinement?.reset();await solver?.wait();solver?.dispose();view?.dispose();tool.geometry.dispose();tool.material.dispose();tray.traverse(o=>o.geometry?.dispose());tray.material.dispose();jawMaterial.dispose();grip.traverse(o=>o.geometry?.dispose());hold.geometry.dispose();await session.dispose();}};
 }catch(e){
  disposed=true;stop?.();directGrip?.dispose();
  try{await inspection?.dispose();await refinement?.reset();solver?.dispose();view?.dispose();}
  finally{await session?.dispose();}
  throw e;
 }
}
