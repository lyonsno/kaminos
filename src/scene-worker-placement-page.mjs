import {installScenePlacementTools} from './scene-placement-tools.mjs';

// Only the start pose, pending pointer destination and worker gesture token live
// on the page. The worker owns previews, confirmation, cancellation and history.
export function installWorkerPlacement({viewport,camera,controls,page,readUi,frameSelected,withView,shortcutTarget,report}){
 let gesture=null,settlement=null,duplicating=false,tools;
 const row=()=>{const ui=readUi();return ui?.selection?.ids.length===1?(ui.objects?.find(obj=>obj.id===ui.selection.activeId)??ui.fields?.find(field=>field.id===ui.selection.activeId&&field.transform)):null;};
 const request=async (input,name='scene.placement')=>{const {output}=await page.request(name,input).completion;return output.value??output;};
 // Capture input immediately on the source pose. Escape, numeric motion and
 // confirmation may arrive while the worker is still constructing the copy.
 function duplicate({id}={}){
  if(gesture||settlement||tools.waiting())throw Error('Finish the current placement');
  const source=row();
  if(!source||(id!=null&&source.id!==id)||!readUi().objects.some(object=>object.id===source.id))throw Error('Select one object to duplicate');
  duplicating=true;
  try{if(!tools.startDuplicate())throw Error('Could not start duplicate placement');}
  finally{duplicating=false;}
 }
 function begin(id){
  if(gesture||settlement)throw Error('Finish the current placement');
  const before=structuredClone(row().transform),sceneGeneration=readUi().sceneGeneration;
  const g={id,before,next:null,token:null,running:null,error:null};gesture=g;
  const pending=duplicating?request({id,before,sceneGeneration,interactive:true},'scene.duplicate'):request({id,before,sceneGeneration,phase:'begin'});
  g.begin=pending.then(result=>{
   g.id=result.objectId??id;g.token=result.token;
   if(gesture===g&&row()?.id!==g.id)tools.finish(false);
  }).catch(error=>{g.error=error;});
 }
 function preview(pose){
  const g=gesture;if(!g)return;
  g.next=pose;
  if(!g.running)g.running=(async()=>{
   await g.begin;
   while(!g.error&&g.next){const next=g.next;g.next=null;await request({phase:'preview',id:g.id,token:g.token,pose:next});}
  })().catch(error=>{g.error=error;}).finally(()=>{g.running=null;if(g.error&&gesture===g)tools.finish(false);});
 }
 function end(commit){
  const g=gesture;if(!g)return;
  gesture=null;if(!commit)g.next=null;
  settlement=(async()=>{
   await g.begin;await g.running;
   try{
    if(g.token)await request({phase:commit&&!g.error?'commit':'cancel',id:g.id,token:g.token});
   }catch(error){g.error??=error;}
   // A rejected preview may already have removed a copy. Neither the error
   // nor a subsequent cancel with the expired token carries the updated UI.
   if(g.error&&page.read().phase==='active'){
    try{await request({},'scene.editorState');}
    catch(error){g.error=Error(g.error.message+' (refresh failed: '+error.message+')');}
   }
  })().finally(()=>{settlement=null;if(g.error)report(g.error.message);});
 }
 const edits={begin,preview,commit:()=>end(true),cancel:()=>end(false),state:()=>({active:gesture})};
 tools=installScenePlacementTools({viewport,camera,controls,placementEdits:edits,shortcutTarget,
  domainGuide:()=>{const ui=readUi(),guide=ui?.domainGuide;return guide?.visible?{...guide,selected:ui.selection?.ids.includes(guide.id)}:null;},
  selected:()=>row()?.id,read:()=>row()?.transform,object:()=>null,refresh:()=>{},frameSelected,withView,
  allowed:()=>page.read().phase==='active'&&!!row(),busy:()=>!!settlement||(!gesture&&Boolean(readUi()?.history?.active||readUi()?.history?.replaying))});
 function startAfterChoice(key,confirm){
  // The choice may still be in flight when the shortcut arrives.
  const sceneGeneration=readUi()?.sceneGeneration;
  return tools.waitForPose(()=>{
   if(sceneGeneration!==readUi()?.sceneGeneration)throw Error('The placement scene was replaced');
   if(key==='d')duplicate();
   else tools.start({g:'translate',r:'rotate',s:'scale'}[key]);
  },confirm);
 }
 function sync(){
  // A hold invalidates the modal even before begin returns a token.
  // end(false) drops the preview and cancels the token on delivery.
  if(!readUi()){tools.clearPending();if(gesture)tools.finish(false);}
  else if(gesture?.token&&row()?.id!==gesture.id)tools.finish(false);
  tools.draw();
 }
 return {duplicate,startAfterChoice,ownsShortcut:tools.ownsShortcut,active:()=>!!gesture||tools.capturing(),settled:()=>settlement,sync,dispose:tools.dispose};
}
