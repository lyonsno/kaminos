import {fineWorld,makeFineJob,resumeFinePatch} from './local-refinement.mjs';

export function runFineWorker(plan,signal){
 return runWorker(plan,signal,'groups');
}

export function runWorkedIntegralWorker(source,previous,poses,signal,progress){
 return runWorker({source,previous,poses},signal,'integral',progress);
}

function runWorker(plan,signal,output,progress){
 let abort;
 signal.throwIfAborted();
 const worker=new Worker(new URL('./local-refinement-worker.mjs',import.meta.url),{type:'module'});
 const result=new Promise((resolve,reject)=>{
  worker.onmessage=event=>{
   if(event.data.error)reject(new Error(event.data.error));
   else if(event.data.progress){if(!signal.aborted)progress?.(event.data.progress);}
   else if(event.data[output])resolve(event.data[output]);
   else reject(new Error('Fine solve worker returned no '+output));
  };
  worker.onerror=event=>reject(new Error(event.message||'Fine solve worker failed'));
  abort=()=>reject(signal.reason);
  signal.addEventListener('abort',abort,{once:true});
  worker.postMessage(plan);
 });
 return result.finally(()=>{
  signal.removeEventListener('abort',abort);
  worker.terminate();
 });
}

export function createFinePatch({capture,display,changed,solve=runFineWorker,automatic=false,checkpoint}){
 const groups=new Map(checkpoint?.groups.map(group=>[group.body,group]));
 const unfinished=new Set(checkpoint?.unfinished);
 if(groups.size)display([...groups.values()]);
 let active=null,last=null;
 function read(){
  // The automatic scheduler can retry rejected parents while the tray is paused.
  return {phase:active?.phase??last?.phase??(automatic&&unfinished.size?'changed':'idle'),cachedParents:groups.size,
   ...(automatic?{retryParents:unfinished.size}:{}),last};
 }
 async function execute(task,tool){
  const signal=task.controller.signal;
  const source=await capture();
  signal.throwIfAborted();
  const saved=[...groups.values()];
  const include=automatic?new Set([...unfinished,...resumeFinePatch(source,saved).needsSolve]):null;
  const plan=makeFineJob(source,tool,saved,include);
  if(!plan.parents.length){
   last={phase:'empty',sourceStep:source.physicalSteps,
    message:automatic?'':'Place the forming tool over the damp bed.'};
   return last;
  }
  task.phase='solving';changed();
  const start=performance.now();
  const result=await solve(plan,signal);
  const solveMilliseconds=performance.now()-start;
  signal.throwIfAborted();
  task.phase='checking';changed();
  const current=await capture();
  signal.throwIfAborted();
  const {current:currentParents,needsSolve}=resumeFinePatch(current,result);
  const accepted=new Set(currentParents);
  for(const group of result){
   if(accepted.has(group.body)){
    groups.set(group.body,group);
    unfinished.delete(group.body);
   }else if(automatic)unfinished.add(group.body);
  }
  if(accepted.size)display([...groups.values()]);
  last={
   phase:needsSolve.length?'changed':'solved',
   requested:result.length,accepted:accepted.size,resumed:result.filter(g=>g.resumed&&accepted.has(g.body)).length,
   needsSolve:needsSolve.length,children:result.filter(g=>accepted.has(g.body)).reduce((sum,g)=>sum+g.children.length,0),
   sourceStep:source.physicalSteps,endStep:current.physicalSteps,solveMilliseconds,
   message:automatic?'':needsSolve.length
    ?'The bed moved during refinement. Refine the reworked area again.'
    :'Fine material cached. Refine again after working this area.',
  };
  return last;
 }
 function refine(tool){
  if(active)return active.done;
  const task={controller:new AbortController(),phase:'capturing'};
  active=task;
  task.done=Promise.resolve().then(()=>execute(task,tool)).catch(error=>{
   if(task.controller.signal.aborted)return null;
   last={phase:'failed',message:error.message};
   throw error;
  }).finally(()=>{
   if(active===task)active=null;
   changed();
  });
  changed();
  return task.done;
 }
 async function reset(){
  const task=active;
  task?.controller.abort();
  await task?.done.catch(()=>{});
  groups.clear();
  unfinished.clear();
  display([]);
  last=null;
  changed();
 }
 const history=()=>[...groups.values()];
 return {refine,read,reset,wait:()=>active?.done,history,
  checkpoint:()=>({groups:history(),unfinished:[...unfinished]}),
  snapshot(coarse){
  const saved=[...groups.values()];
  const state=resumeFinePatch(coarse,saved),current=new Set(state.current);
  return {...read(),...state,groups:saved.map(g=>({...g,children:g.children.map(c=>({
   ...c,position:current.has(g.body)?fineWorld(coarse,g,c):null,
  }))}))};
 }};
}
