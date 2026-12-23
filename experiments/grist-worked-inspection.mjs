import {runWorkedIntegralWorker} from '../earth-gpu/fine-patch.mjs';
import {Group} from '../lib/three.core.js';
import {mountEarthPanel} from './grist-bench.mjs';

export function createWorkedInspection({host,session,record,root,tray,tool,grip,capture,history,changed}){
 let task, failure=null, disposed=false;

 function read(){
  if(!task)return {phase:failure?'failed':'live',failure};
  const rendered=task.preview?.read();
  return {phase:task.phase,progress:task.progress,source:task.source,transport:rendered?.effective,
    completedSamples:rendered?.completedSamples??0,
    failure:rendered?.failure??failure,savedView:task.view};
 }

 async function restore(current){
  try{await current.preview?.dispose();}
  finally{
   if(task===current)task=null;
   for(const [object,visible] of current.visibility)object.visible=visible;
   if(current.gizmos)window.kaminosViewportSettings.set({gizmos:true});
   if(!disposed)session.setView(current.view);
   session.redraw();
   changed();
  }
 }

 function inspect({scale=.5}={},saved){
  if(disposed)throw Error('The worked tray is closed');
  if(task)throw Error('Close the current integral first');
  if(!(Number.isFinite(scale)&&scale>0&&scale<=1))throw Error('Integral resolution scale must be above zero and at most one');
  failure=null;
  const controller=new AbortController(),signal=controller.signal;
  const current={phase:'preparing',controller,scale,view:saved?.shapingView??session.readView(),
    visibility:[root,tray,tool,grip].filter(Boolean).map(object=>[object,object.visible])};
  task=current;
  function progress(value){
   if(signal.aborted)return;
   current.progress=value;
   changed();
  }
  current.open=(async()=>{
   try{
    // The Workbench inspector can still edit a hidden object's transform.
    current.transforms=current.visibility.map(([object])=>{
     object.updateWorldMatrix(true,false);
     return [object,object.parent,object.matrixWorld.clone()];
    });
    const poses={material:root.matrixWorld.toArray(),tray:tray.matrixWorld.toArray()};
    const settings=window.kaminosViewportSettings;
    if(settings?.read().gizmos){
     settings.set({gizmos:false});
     current.gizmos=true;
    }
    tool.visible=false;
    if(grip)grip.visible=false;
    let source=saved?.source;
    if(!source){
     progress({stage:'capturing'});
     const frozen=await capture();
     signal.throwIfAborted();
     source=await runWorkedIntegralWorker(frozen,history(),poses,signal,progress);
    }
    signal.throwIfAborted();
    current.integral=source;
    current.source=source.config;
    progress({stage:'starting',triangles:source.config.triangles});
    const {presentSurfaceIntegral}=await import('./grist-integral-preview.mjs');
    signal.throwIfAborted();
    current.preview=await presentSurfaceIntegral({host,scene:root.parent,source,scale,changed});
    signal.throwIfAborted();
    root.visible=false;
    tray.visible=false;
    current.phase='integral';
    current.progress=null;
    record({kind:'grist.integral',value:current.source});
    session.redraw();
    changed();
    return read();
   }catch(error){
    failure=signal.aborted?null:error.message;
    await restore(current);
    if(!signal.aborted)throw error;
    return read();
   }
  })();
  return current.open;
 }

 async function close(){
  const current=task;
  if(!current)return read();
  if(current.closing)return current.closing;
  current.closing=(async()=>{
   if(current.phase==='preparing'){
    current.controller.abort();
    await current.open;
   }else{
    current.phase='closing';
    changed();
    await restore(current);
   }
   return read();
  })();
  return current.closing;
 }

 function checkpoint(){
  if(!task)return null;
  if(task.phase!=='integral')throw Error('Finish or cancel inspection before saving');
  for(const [object,parent,matrix] of task.transforms){
   object.updateWorldMatrix(true,false);
   if(object.parent!==parent||!matrix.equals(object.matrixWorld))
    throw Error('Scene moved during inspection. Go back to shaping before saving.');
  }
  return {source:task.integral,scale:task.scale,shapingView:task.view};
 }
 return {inspect:values=>inspect(values),reopen:saved=>inspect({scale:saved.scale},saved),checkpoint,
  close,read,active:()=>Boolean(task),async dispose(){disposed=true;await close();}};
}

// Even without compatible dynamics the saved teacher can be traced from new angles.
export async function openFrozenEarth({host},saved,reason){
 const {presentSurfaceIntegral}=await import('./grist-integral-preview.mjs');
 const {source,scale}=saved.inspection;
 const session=await host.scene.open(),anchor=new Group();
 let preview,panel;
 const read=()=>({route:'grist/frozen-earth',step:saved.step,reason,view:session.readView(),
  source:source.config,inspection:preview?.read()});
 function update(){
  if(panel)panel.ui.querySelector('span').textContent='Frozen Earth · step '+saved.step+' · '+
   (preview.read().failure??('Orbit only. '+reason));
 }
 async function dispose(){panel?.dispose();try{await preview?.dispose();}finally{await session.dispose();}}
 try{
  await session.attach(anchor,{owned:true,presentation:true});
  session.setView(saved.view);
  preview=await presentSurfaceIntegral({host,scene:anchor.parent,source,scale,changed:update});
  return {read,operations:{},dispose,mount({document,leave}){
   panel=mountEarthPanel(document);
   const {ui}=panel;
   ui.classList.add('grist-bench');
   const button=document.createElement('button');
   button.textContent='Leave Earth';
   button.onclick=()=>void leave();
   ui.append(document.createElement('span'),' ',button);
   update();
  }};
 }catch(error){await dispose();throw error;}
}
