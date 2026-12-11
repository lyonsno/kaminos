export async function form(seed,comparison){
  const worker=new Worker(new URL('./spray-worker.mjs',import.meta.url),{type:'module'});
  try{return await new Promise((ok,bad)=>{
    worker.onmessage=e=>e.data.failure?bad(Error(e.data.failure)):ok(e.data);
    worker.onerror=e=>bad(Error(e.message));worker.postMessage({seed,comparison});
  });}finally{worker.terminate();}
}
