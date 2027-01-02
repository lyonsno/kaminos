// One run of a browser finishing step in a module worker, ended by its result
// or by the caller's Stop. An already-aborted signal starts no worker; Stop
// terminates the worker and rejects with AbortError. Messages carrying
// `progress` go to onProgress and do not end the run.
export function abortError(signal){
  const reason=signal?.reason;
  return reason?.name==='AbortError'?reason:new DOMException('finishing stopped','AbortError');
}

export function admitSignal(signal){
  if(signal!==undefined&&!(signal instanceof AbortSignal))throw TypeError('signal must be an AbortSignal');
}

// A browser starts a worker only from the page's own origin. When these modules are imported from
// another site (a CDN, GitHub Pages), start the worker from a same-origin module that imports the file.
export function startModuleWorker(WorkerClass,url,{origin=globalThis.location?.origin}={}){
  const file=new URL(url);
  if(!origin||origin==='null'||file.origin===origin||!/^https?:$/.test(file.protocol))return new WorkerClass(file,{type:'module'});
  const module=URL.createObjectURL(new Blob([`import ${JSON.stringify(file.href)};`],{type:'text/javascript'}));
  const release=()=>URL.revokeObjectURL(module);
  let worker;try{worker=new WorkerClass(module,{type:'module'});}catch(error){release();throw error;}
  for(const type of ['message','error'])worker.addEventListener?.(type,release,{once:true});
  // A worker stopped before it has loaded reports nothing: its stop releases the module as well.
  const terminate=worker.terminate;
  if(typeof terminate==='function')worker.terminate=function(){release();return terminate.call(this);};
  return worker;
}

export function runFinishingWorker({WorkerClass,url,message,transfer,signal,label,onProgress}){
  return new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(abortError(signal));
    const id=Math.random().toString(36).slice(2),worker=startModuleWorker(WorkerClass,url);
    let settled=false;
    const settle=(fn,value)=>{if(settled)return;settled=true;signal?.removeEventListener('abort',onAbort);worker.terminate();fn(value);};
    const onAbort=()=>settle(reject,abortError(signal));
    signal?.addEventListener('abort',onAbort,{once:true});
    worker.onmessage=({data})=>{
      if(data?.id!==id)return settle(reject,Error(label+' worker response identity mismatch'));
      if(Object.hasOwn(data,'progress')){if(!settled)onProgress?.(data.progress);return;}
      if(data.ok!==true)return settle(reject,Error(label+' worker failed: '+data.error));
      settle(resolve,data);
    };
    worker.onerror=e=>settle(reject,Error(label+' worker error: '+(e?.message??e)));
    // A dispatch that throws (e.g. DataCloneError) still releases the run.
    try{worker.postMessage({id,...message},transfer);}catch(error){settle(reject,error);}
  });
}
