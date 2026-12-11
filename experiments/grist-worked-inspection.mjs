import {runWorkedIntegralWorker} from '../earth-gpu/fine-patch.mjs';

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

 function inspect({scale=.5}={}){
  if(disposed)throw Error('The worked tray is closed');
  if(task)throw Error('Close the current integral first');
  if(!(Number.isFinite(scale)&&scale>0&&scale<=1))throw Error('Integral resolution scale must be above zero and at most one');
  failure=null;
  const controller=new AbortController(),signal=controller.signal;
  const current={phase:'preparing',controller,view:session.readView(),
    visibility:[root,tray,tool,grip].filter(Boolean).map(object=>[object,object.visible])};
  task=current;
  function progress(value){
   if(signal.aborted)return;
   current.progress=value;
   changed();
  }
  current.open=(async()=>{
   try{
    root.updateWorldMatrix(true,false);
    tray.updateWorldMatrix(true,false);
    const poses={material:root.matrixWorld.toArray(),tray:tray.matrixWorld.toArray()};
    const settings=window.kaminosViewportSettings;
    if(settings?.read().gizmos){
     settings.set({gizmos:false});
     current.gizmos=true;
    }
    tool.visible=false;
    if(grip)grip.visible=false;
    progress({stage:'capturing'});
    const frozen=await capture();
    signal.throwIfAborted();
    const source=await runWorkedIntegralWorker(frozen,history(),poses,signal,progress);
    signal.throwIfAborted();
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

 return {inspect,close,read,active:()=>Boolean(task),async dispose(){disposed=true;await close();}};
}
