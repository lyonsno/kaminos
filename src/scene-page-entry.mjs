// The ordinary page module is a file. Choosing the worker route must happen
// before the browser fetches or imports that module graph.
export async function startScenePage({document=globalThis.document,location=globalThis.location,
 loadWorker=()=>import('./scene-worker-page-entry.mjs'),
 legacyModule=new URL('./scene-legacy-page-module.mjs',import.meta.url).href}={}){
 const address=new URL(location.href);
 if(address.searchParams.get('scene_worker')==='1'){
  const entry=await loadWorker();return entry.startSceneWorkerPage();
 }
 const script=document.createElement('script');script.type='module';script.src=legacyModule;
 document.body.appendChild(script);return {route:'legacy'};
}
