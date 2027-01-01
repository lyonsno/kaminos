// TRELLIS 2 in this page: the selected image's prepared pixels run on the app GPU host
// (src/app-gpu-host.mjs) through the model's own bridge (models/trellis2/shared-host.js), and
// the learned fields are finished into a GLB in the page. No server model process, no GPU
// queue. The GLB is finished while the run still holds its route: the bridge releases the
// resident geometry and material tensors when the run finishes.

import {createTrellisAssetRun,trellisModelDeps,validateTrellisRun} from '../models/trellis2/trellis-run.js';
export {stageSummary} from '../models/trellis2/trellis-run.js';
export {prepareImageForTrellis} from '../models/trellis2/image-input.js';

const MODEL_DEPS=async()=>{
  const [host,model]=await Promise.all([import('../models/trellis2/shared-host.js'),trellisModelDeps()]);
  return {createTrellisSharedHost:host.createTrellisSharedHost,...model};
};

// decoderActivationStorage 'f16' is the queued route's accepted setting (half the decoder
// activation memory); it needs shader-f16 on the shared device.
// Every run also yields a surfel asset (src/trellis-surfels.mjs) from the decoded field, built from the raw
// mesh before any cleanup. finishMesh:false stops there: no cleanup, UV or bake, and no mesh GLB.
export async function runTrellisInPage({appGpu,manifest,fetchTensor,pixelValues,highResolutionPixelValues,finishing,finishMesh=true,textureSize=1024,decoderActivationStorage,scheduling,signal,onPhase=()=>{},onPreview,runId=`authoring-trellis-page-${globalThis.crypto.randomUUID()}`,provenance={},deps}){
  validateTrellisRun({pixelValues,finishing,finishMesh,textureSize,decoderActivationStorage,onPreview,runId},appGpu.device);
  const d=deps??await MODEL_DEPS();
  const stop=signal??new AbortController().signal;
  const work=createTrellisAssetRun({manifest,fetchTensor,pixelValues,highResolutionPixelValues,finishing,finishMesh,textureSize,
    decoderActivationStorage,onPhase,onPreview,provenance,deps:d});
  // The bridge takes the session itself; the app host hands it out asynchronously.
  const session=await appGpu.session();
  const host=await d.createTrellisSharedHost({appGpu:{device:appGpu.device,queue:appGpu.queue,session,
    beginRun:(runId,options)=>appGpu.beginRun(runId,options)}});
  let run,released=false,result,timing=null,primaryError;
  try{
    run=await host.beginRun({runId,signal:stop,scheduling});
    result=await work.produce(run,async execute=>{
      const completed=await run.route.enqueue({jobId:run.runId+':image-to-fields',execute}).completion;
      if(completed.status!=='succeeded'){
        const error=Error(completed.failure?.message??`TRELLIS generation ${completed.status}`);
        error.name=completed.failure?.name??'Error';throw error;
      }
      return completed.output;
    });
  }catch(error){
    primaryError=error;throw error;
  }finally{
    let failure=null;
    if(run){
      timing=await work.timing(run);
      const report=await run.finish().catch(error=>({status:'held',error}));
      released=report?.status==='released';
      // gpuRouteHeld: GPU work did not settle, so a holder of the GPU (a Greenroom lease) must not hand it back.
      if(!released)failure=Object.assign(Error(`TRELLIS GPU route was not released: ${report?.status}${report?.error?` (${report.error.message})`:''}`),{gpuRouteHeld:true});
    }else released=true;
    // A held run keeps its tensors; disposing under it would free resources still in use.
    if(released&&primaryError?.trellisSurfels)primaryError.trellisSurfels.receiptValidation={ok:true,by:'authoring-trellis-page',checks:['route-released']};
    if(released){work.dispose();await host.dispose();}
    if(failure)throw failure;
  }
  // Checked here: the run's GPU route was released and the asset is a GLB.
  return {...result,runId:run.runId,timing,...(onPreview?{previewDelivery:work.previewDelivery()}:{}),receiptValidation:{ok:true,by:'authoring-trellis-page',checks:['route-released','glb-magic']}};
}

const sha256=async bytes=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
// The checkpoint package the server mounts (serve.py /trellis-checkpoints/). The manifest
// must be the one the runtime config identified; each tensor is checked by the model's reader.
export async function createTrellisPageCheckpoints({config,fetch=globalThis.fetch}){
  if(!config?.mounted||!config.checkpointUrl)throw Error('no TRELLIS checkpoint package is mounted on this server');
  const base=config.checkpointUrl.replace(/\/$/,'');
  const response=await fetch(`${base}/manifest.json`,{cache:'no-store'});
  if(!response.ok)throw Error(`TRELLIS checkpoint manifest unavailable (${response.status})`);
  const bytes=await response.arrayBuffer(),manifestSha256=await sha256(bytes);
  if(manifestSha256!==config.manifestSha256)throw Error('the TRELLIS checkpoint manifest changed since the server identified it');
  const manifest=JSON.parse(new TextDecoder().decode(bytes));
  const {readGenerationTensor}=await import('../models/trellis2/generation-storage.js');
  const fetchTensor=name=>{
    const row=manifest.tensors?.[name];if(!row)throw Error(`TRELLIS checkpoint tensor missing: ${name}`);
    return readGenerationTensor(row,{fetchFile:file=>fetch(`${base}/${file}`),hash:sha256});
  };
  return {manifest,manifestSha256,fetchTensor};
}

// The Generate drawer's service for TRELLIS in this page: same read/run/stop/retryPersistence
// shape as the SF3D and queued TRELLIS services. The input is the selected image.
const STAGES=[[/^weight-download$/,'Downloading the model'],[/^waiting-for-gpu$/,'Waiting for GPU'],[/^(dinov3|load-dinov3|checkpoint-loading|image-preparation)/,'Reading the image'],[/^sparse-structure|^occupancy/,'Shape structure'],
  [/^low-resolution-shape|^high-resolution-shape|learned-geometry/,'Shape detail'],[/texture-sampling|material-decoding/,'Texture'],
  [/^post-model-(mesh-extraction|material-readback|mesh-postprocess)/,'Cleaning the mesh'],[/^post-model-uv/,'Unwrapping UVs'],[/^post-model-(texture-bake|pbr-glb)/,'Baking textures']];
export function trellisPageStage(phase){return STAGES.find(([pattern])=>pattern.test(String(phase||'')))?.[1]??'Generating';}

export function createTrellisPageAuthoringGeneration({availability,runPage,persist,changed=()=>{},blocked=()=>null,now=()=>Date.now()}){
  let active=false,abort=null,started=0;
  let state={status:'idle',progress:'TRELLIS 2 runs in this page on its GPU; it takes many minutes.',stage:null,percent:null,canStop:false,error:null,results:[],pending:null};
  const publish=()=>changed(structuredClone({...state,pending:state.pending?{label:state.pending.label}:null}));
  const set=values=>{Object.assign(state,values);publish();};
  const unavailable=()=>{const reason=blocked();if(reason)return reason;const value=availability();if(!value)return 'TRELLIS availability is loading.';
    return value.status==='available'?null:(value.message||'TRELLIS cannot run in this page');};
  const elapsed=()=>{const s=Math.round((now()-started)/1000);return s<60?`${s}s`:`${Math.floor(s/60)}m ${String(s%60).padStart(2,'0')}s`;};
  async function storePending(){
    const {glb,generation,label,surfelGlb,surfels,levelInputs,meshError}=state.pending;
    const recovery=!glb&&!surfelGlb&&!!levelInputs,kept=recovery?'raw reconstruction':'surfels';
    set({status:'saving',stage:glb?'Saving mesh':`Saving ${kept}`,progress:glb?'Saving generated mesh…':`Saving the ${kept} from the decoded field…`});
    const saved=await persist(glb,generation,label,{surfelGlb,surfels,levelInputs});
    state.results.push(saved);state.pending=null;
    // A mesh-finishing failure stays the run's outcome; the surfels are what it kept.
    if(meshError)set({status:'failed',error:`inference: ${meshError}; ${kept} saved`,stage:null,progress:`The mesh could not be finished. The ${kept} from the decoded field was saved.`});
    else set({status:'complete',error:null,stage:'Complete',progress:'Mesh saved. Add it to this scene when you want.'});
    return saved;
  }
  return {
    preparesInput:true,
    // The drawer keeps the model choice bound to this service while it runs, saves, or
    // holds a generated mesh that still needs saving.
    busy:()=>active||!!state.pending,
    read(){
      const view={...structuredClone({...state,pending:null}),pending:state.pending?{label:state.pending.label}:null};
      if(state.status==='idle'||state.status==='unavailable'){const reason=unavailable();if(reason)return {...view,status:'unavailable',error:reason};
        const note=availability()?.note;return {...view,status:'idle',...(note?{progress:note}:{})};}
      return view;
    },
    stop(){if(!active||!abort||abort.signal.aborted)return false;abort.abort(new DOMException('TRELLIS stopped','AbortError'));set({status:'stopping',canStop:false,progress:'Stopping at the next GPU step…'});return true;},
    discardPending(reason='TRELLIS output belongs to an obsolete command'){
      if(active)throw Error('Generation is already running');
      state.pending=null;set({status:'stopped',error:String(reason),stage:null,canStop:false});
    },
    async retryPersistence(){
      if(active)throw Error('Generation is already running');if(!state.pending)throw Error('No generated output needs saving');
      active=true;try{return await storePending();}catch(error){set({status:'failed',error:`persistence: ${error.message}`});throw error;}finally{active=false;publish();}
    },
    async run(input){
      const commandSignal=input?.signal;commandSignal?.throwIfAborted();
      if(active)throw Error('Generation is already running');
      if(state.pending)throw Error('Save the retained generated output before another run');
      // The selected image itself: the page prepares it (alpha, or browser U2Net for a photo).
      const cutout=input?.source;if(!cutout)throw Error('Choose a source image');
      const reason=unavailable();if(reason)throw Error(reason);
      active=true;abort=new AbortController();started=now();let phase='inference';
      const cancelCommand=()=>abort.abort(commandSignal.reason);
      commandSignal?.addEventListener('abort',cancelCommand,{once:true});if(commandSignal?.aborted)cancelCommand();
      set({status:'running',error:null,inputPreview:null,stage:'Reading the image',canStop:true,progress:'Starting TRELLIS in this page…'});
      const label=(input.label||input.name||'Generated').replace(/\.[^.]+$/,'');
      try{
        const out=await runPage({image:{source:cutout},label,signal:abort.signal,onInput:used=>set({inputPreview:{...used,input:input.source}}),onPhase:event=>{
          const stage=trellisPageStage(event?.phase),download=event?.phase==='weight-download'&&event.totalBytes>0;
          set({stage,progress:`${stage}${download?` ${(event.doneBytes/1e9).toFixed(1)} of ${(event.totalBytes/1e9).toFixed(1)} GB`:''} · ${elapsed()}`});}});
        commandSignal?.throwIfAborted();
        state.pending={glb:out.glb,generation:{...out.generation,input:{...out.generation?.input,source:input.source}},label:out.label||label,surfelGlb:out.surfelGlb??null,surfels:out.surfels??null,levelInputs:out.levelInputs??null};
        phase='persistence';return await storePending();
      }catch(error){
        // A clean stop is the cancellation itself; a release or settlement failure met while
        // stopping is still a failure (the run may hold resources).
        const cancelled=error===abort.signal.reason||error?.name==='AbortError';
        if(commandSignal?.aborted)state.pending=null;
        if(abort.signal.aborted&&cancelled&&phase!=='persistence'){set({status:'stopped',error:null,stage:null,progress:'TRELLIS stopped. Your scene is unchanged.'});return null;}
        // Decoding succeeded and mesh finishing failed: keep the surfels built before cleanup, saved
        // through the same pending/retry path, with the mesh failure as the run's outcome.
        const kept=phase==='inference'&&!cancelled&&!commandSignal?.aborted?error?.trellisSurfelsRun:null;
        if(kept?.surfelGlb||kept?.levelInputs){
          const message=error?.message||String(error);
          state.pending={glb:null,generation:{...kept.generation,input:{...kept.generation?.input,source:input.source}},label:kept.label||label,
            surfelGlb:kept.surfelGlb,surfels:kept.surfels??null,levelInputs:kept.levelInputs??null,meshError:message};
          try{await storePending();}catch(persistError){set({status:'failed',error:`inference: ${message}; decoded output not saved yet: ${persistError.message}`,stage:null});}
          throw error;
        }
        set({status:'failed',error:`${phase}: ${error?.message||error}`,stage:null});throw error;
      }finally{commandSignal?.removeEventListener('abort',cancelCommand);active=false;abort=null;state.canStop=false;publish();}
    },
  };
}

// What the page actually fed TRELLIS, for the drawer: an image that already had alpha is used
// as it is; a browser U2Net cutout is saved to the image library so it can be seen and reused.
// A cutout that could not be saved is reported as such, never replaced by the original photo.
export async function describeTrellisInput({image,cutout,label,fetch=globalThis.fetch,encode}){
  if(!cutout)return {kind:'original-alpha',source:image.source};
  try{
    const png=await encode(cutout),name=`${String(label).replace(/[^\w.-]+/g,'-')}-cutout.png`;
    const response=await fetch('/api/ingest-image?'+new URLSearchParams({name}),{method:'POST',body:png});
    const saved=await response.json().catch(()=>null);
    if(!response.ok||!saved?.entry?.source)throw Error(saved?.error||`cutout storage HTTP ${response.status}`);
    return {kind:'cutout',source:saved.entry.source};
  }catch(error){return {kind:'cutout-unsaved',source:null,error:error?.message||String(error)};}
}
