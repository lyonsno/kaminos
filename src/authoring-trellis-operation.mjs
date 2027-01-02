import {prepareImageForTrellis,describeTrellisInput} from './authoring-trellis-page.mjs';

// Where this page's TRELLIS weights come from. A server with no package installed uses the published
// ones; a package that is disabled or fails its check keeps its own reason and is not replaced.
export function trellisPageAvailability(config,{webgpu=true}={}){
 if(!webgpu)return {status:'unavailable',message:'TRELLIS in this page needs WebGPU'};
 if(config?.trellisPage?.mounted)return {status:'available',weights:'server'};
 const report=config?.modelAvailability?.trellisPage;
 if(config?.trellisPage||(report&&report.status!=='not-installed'))return {status:'unavailable',message:report?.reason||'This server could not mount its TRELLIS checkpoint package'};
 return {status:'available',weights:'hosted',note:'TRELLIS 2 runs in this page on its GPU; it takes many minutes. The first run downloads 11 GB of model weights and keeps them in this browser. They include DINOv3 by Meta; downloading means accepting the DINOv3 License (huggingface.co/BasinShapers/trellis2-webgpu).'};
}

// The same answer for a page that asks its server. webgpu is read once the server has replied.
export async function readTrellisPageAvailability({webgpu=()=>true,request=globalThis.fetch}={}){
 try{
  const response=await request('/api/runtime-config',{cache:'no-store'});if(!response.ok)throw Error(`HTTP ${response.status}`);
  return trellisPageAvailability(await response.json(),{webgpu:webgpu()});
 }catch(error){return {status:'unavailable',message:`TRELLIS availability: ${error.message}`};}
}

// The ordinary page and scene worker use this same model composition.
export function createTrellisAuthoringOperation({appGpuHost,request=globalThis.fetch,history=null,capture=()=>{},target='this-page',
 loadModule=specifier=>import(specifier),WorkerClass=globalThis.Worker,loadHostedWeights=async({signal}={})=>{
  const {createTrellisHostedCheckpoints,TRELLIS_HOSTED_WEIGHTS}=await loadModule('../models/trellis2/hosted-checkpoints.js');return createTrellisHostedCheckpoints({...TRELLIS_HOSTED_WEIGHTS,signal});}}={}){
 if(typeof appGpuHost!=='function')throw TypeError('TRELLIS requires the actual application GPU host');
 let background=null,cutoutFailure=null;
 async function backgroundApp(host){
  if(background&&(await background).foreground!==host)await retire();
  if(!background){
   const pending=background=(async()=>{
    const {createU2NetApp}=await loadModule('../models/u2net/index.js');
    return createU2NetApp({session:await host.session(),foreground:host,load:false});
   })();
   pending.catch(()=>{if(background===pending)background=null;});
  }
  return background;
 }
 async function retire(reason){
  const pending=background;if(!pending)return;
  const app=await pending.catch(()=>null);
  try{await app?.destroy(reason);}
  catch(error){cutoutFailure??=error;throw error;}
  if(background===pending){background=null;cutoutFailure=null;}
 }
 async function recoverHeld(failure){
  if(!cutoutFailure||failure&&failure!==cutoutFailure)return false;
  await retire();
  return true;
 }
 // Only this operation owns the download. Observe load directly: stopping
 // a shared inference waiter alone would lose a concurrent package error.
 async function loadCutout(app,signal){
  signal?.throwIfAborted();
  let closing;
  const stop=()=>{closing=retire(signal.reason);closing.catch(()=>{});};
  signal?.addEventListener('abort',stop,{once:true});
  let failure;
  try{await app.load();}
  catch(error){failure=error;}
  finally{signal?.removeEventListener('abort',stop);}
  if(closing){
   // A different AbortError can already be unwinding when Stop arrives.
   const causes=[signal.reason];
   const errors=failure instanceof AggregateError?failure.errors:failure?[failure]:[];
   for(const error of errors)if(error!==signal.reason)causes.push(error);
   try{await closing;}catch(cleanup){
    throw Object.assign(new AggregateError([...causes,cleanup],'U2Net cancellation cleanup failed'),{gpuRouteHeld:true});
   }
   if(causes.length>1)throw new AggregateError(causes,'U2Net stopped with a load failure');
   signal.throwIfAborted();
  }
  if(failure)throw failure;
 }
 async function segment({runner:app,...input}){
  try{
   if(!app.snapshot().loaded)await loadCutout(app,input.signal);
   return await app.removeForeground(input);
  }catch(error){
   if(background&&(error?.gpuRouteHeld||app.snapshot().error))cutoutFailure=error;
   throw error;
  }
 }
  let hosted=null;
  async function checkpoints({signal,onPhase}={}){
    await recoverHeld();
    const response=await request('/api/runtime-config',{cache:'no-store'});if(!response.ok)throw Error(`TRELLIS configuration HTTP ${response.status}`);
    const config=await response.json(),source=trellisPageAvailability(config);
    if(source.status!=='available')throw Error(source.message);
    if(source.weights==='server'){const {createTrellisPageCheckpoints}=await loadModule('./authoring-trellis-page.mjs');return createTrellisPageCheckpoints({config:config.trellisPage,fetch:request});}
    const pending=hosted??=loadHostedWeights({signal});
    let pack;try{pack=await pending;}catch(error){if(hosted===pending)hosted=null;throw error;}
    await pack.download({signal,onProgress:progress=>onPhase?.({phase:'weight-download',...progress})});return pack;
  }
  const run=async({pixels,highResolutionPixels,image,label='TRELLIS page',signal,onPhase,onInput,onPreview,finishMesh=true,textureSize=1024,scheduling,finishingMode='original-remesh',assertCurrent=()=>{}}={})=>{
    const check=()=>{signal?.throwIfAborted();assertCurrent();};check();
    const [{runTrellisInPage},{createBrowserMeshPostprocess},{createWasmXatlasUnwrapper}]=await Promise.all([
      loadModule('./authoring-trellis-page.mjs'),loadModule('../models/trellis2/mesh-cleanup.js'),loadModule('../models/trellis2/wasm-xatlas.js')]);
    check();const pack=await checkpoints({signal,onPhase});check();
    if(pixels==='package'&&!pack.manifest.image)throw Error('The published TRELLIS weights have no prepared image; select an image');
    // pixels:'package' (the stand-in), or an alpha image (a saved SAM cutout, or the
    // Generate step's prepared image) prepared here by the model's own browser kernel.
    let pixelValues=pixels==='package'?await pack.fetchTensor(pack.manifest.image.pixelTensor):pixels,preparation=null,imageSha256=pixels==='package'?pack.manifest.image.pixelValuesSha256:null;
    const needsHighConditioning=(pack.manifest.pipelineType??'1024_cascade')==='1024_cascade';
    if(pixels==='package'&&needsHighConditioning&&!pack.manifest.image.highResolution?.pixelTensor)
      throw Error('This image package has only 512 pixels; select the original image or prepare the package again for 1024 conditioning');
    let highResolutionPixelValues=pixels==='package'&&needsHighConditioning
      ?await pack.fetchTensor(pack.manifest.image.highResolution?.pixelTensor):highResolutionPixels;
    const appGpu=await appGpuHost();if(!appGpu)throw Error('TRELLIS in this page needs the app GPU host');
    if(image){
      // In the page, no server step: real alpha goes to the alpha preparation, an opaque photo
      // through browser U2Net first (weights from the shop's hosted package).
      const [{prepareTrellisAlphaRgba},{normalizePreparedTrellisRgb}]=await Promise.all([
        loadModule('../models/trellis2/alpha-preparation.js'),loadModule('../models/trellis2/generation-inputs.js')]);
      const response=await request(image.source,{signal});if(!response.ok)throw Error(`TRELLIS input image HTTP ${response.status}`);
      const blob=await response.blob(),bytes=new Uint8Array(await blob.arrayBuffer());
      imageSha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      const prepared=await prepareImageForTrellis({bytes,type:blob.type||undefined,signal,prepareTrellisAlphaRgba,highResolution:needsHighConditioning,
        removeForegroundU2Net:segment,runner:()=>backgroundApp(appGpu)});
      check();pixelValues=normalizePreparedTrellisRgb(prepared);
      highResolutionPixelValues=needsHighConditioning?normalizePreparedTrellisRgb(prepared.highResolution):undefined;preparation={source:image.source,...prepared.provenance};
      // What TRELLIS actually used, kept and shown: the image itself, or the saved U2Net cutout.
      const used=await describeTrellisInput({image,cutout:prepared.cutout,label,fetch:request,encode:async({rgba,width,height})=>{
        const canvas=new OffscreenCanvas(width,height);canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba),width,height),0,0);
        return (await canvas.convertToBlob({type:'image/png'})).arrayBuffer();}});
      preparation.used=used;if(used.kind==='cutout')preparation.cutoutSource=used.source;if(used.error)preparation.cutoutSaveError=used.error;
      await onInput?.(used);
    }
    // Caller pixels without an image are identified by their own bytes.
    imageSha256??=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixelValues)),b=>b.toString(16).padStart(2,'0')).join('');
    const runId=`authoring-trellis-page-${crypto.randomUUID()}`;
    // Initialization/capture and durable history finish never join model progress.
    let historyForRun=null;
    const historyStarted=(history?history():Promise.resolve(null)).then(history=>{
      if(!history)return null;
      history.start({runId,label,source:{routeId:'trellis2.image-generation.webgpu.v0',inputSha256:imageSha256,checkpointManifestSha256:pack.manifestSha256}});
      historyForRun=history;return history;
    });
    historyStarted.catch(error=>console.warn('TRELLIS history initialization failed',error));
    const previewForProduct=preview=>{
      if(history&&!historyForRun)throw Error('TRELLIS history viewer was unavailable at preview delivery');
      historyForRun?.capture(preview);
      return onPreview?.(preview);
    };
    const finishHistory=status=>{historyStarted.then(history=>history?.finish(runId,status)).catch(error=>console.warn('TRELLIS history retention failed',error));};
    const postprocessMesh=createBrowserMeshPostprocess({targetFaces:200000,WorkerClass,signal,mode:finishingMode,
      device:appGpu.device,resolution:needsHighConditioning?1024:512});
    const {createBrowserMaterialBaker}=await loadModule('../models/trellis2/material-bake.js');
    const bakeMaterial=createBrowserMaterialBaker({WorkerClass,signal,projectPositions:postprocessMesh.projectMaterialPositions,
      withCpu:postprocessMesh.withCpu});
    try{
      const result=await runTrellisInPage({appGpu,runId,manifest:pack.manifest,fetchTensor:name=>pack.fetchTensor(name,{signal}),pixelValues,highResolutionPixelValues,signal,onPhase,...(history||onPreview?{onPreview:previewForProduct}:{}),scheduling,decoderActivationStorage:'f16',finishMesh:finishMesh!==false,textureSize,
        // Stop reaches the finishing providers too (cleanup and UV in workers where supported).
        finishing:{postprocessMesh,bakeMaterial,unwrapMesh:createWasmXatlasUnwrapper({WorkerClass,signal,normalMode:finishingMode==='original-remesh'?'source-original':'post-uv'})},
        provenance:{checkpointManifestSha256:pack.manifestSha256,
          input:image?`alpha image prepared by ${target}: ${image.source}`:pixels==='package'?'checkpoint package prepared pixels (Python-prepared stand-in), not a selected image':'caller-prepared pixels'}});
      check();finishHistory('completed');
      const generation={schema:'kaminos.asset-generation.v1',runId,route:result.route,target,
        ...(history?{history:{schema:'trellis2.voxel-history.v1',runId,source:'/api/trellis-history?'+new URLSearchParams({runId}),retention:'independent-of-generation-completion'}}:{}),
        receiptValidation:result.receiptValidation,conditioningShapes:result.conditioningShapes,input:{sha256:imageSha256,pixels:image?'page-alpha-prepared':pixels==='package'?'checkpoint-package-prepared':'caller-prepared',source:image?.source??null,preparation,checkpointManifestSha256:pack.manifestSha256},decoderActivationStorage:'f16',
        meshFinishing:result.meshFinishing,uv:result.uv,material:result.material,scheduling:result.timing?.scheduling,
        ...(result.previewDelivery?{previewDelivery:result.previewDelivery}:{})};
      return {glb:result.glb,generation,label,timing:result.timing,surfelGlb:result.surfelGlb??null,surfels:result.surfels??null,levelInputs:result.levelInputs??null};
    }catch(error){
      finishHistory(signal?.aborted?'stopped':'failed');
      // Kept for a decoder-only replay: the run's own capture plus the exact input and settings.
      // Decoding succeeded and mesh finishing failed: the surfels built before cleanup go back with the run's identity.
      if((error?.trellisSurfels?.surfelGlb||error?.trellisSurfels?.levelInputs)&&!signal?.aborted)error.trellisSurfelsRun={surfelGlb:error.trellisSurfels.surfelGlb,surfels:error.trellisSurfels.surfels,levelInputs:error.trellisSurfels.levelInputs,label,
        generation:{schema:'kaminos.asset-generation.v1',runId,route:error.trellisSurfels.route,target,receiptValidation:error.trellisSurfels.receiptValidation,
          input:{sha256:imageSha256,pixels:image?'page-alpha-prepared':pixels==='package'?'checkpoint-package-prepared':'caller-prepared',source:image?.source??null,preparation,checkpointManifestSha256:pack.manifestSha256},
          decoderActivationStorage:'f16',meshFinishing:{status:'failed',error:error.message}}};
      if(error?.trellisCapture)capture({...error.trellisCapture,error:{name:error.name,message:error.message},
        input:{pixels:pixelValues,highResolutionPixels:highResolutionPixelValues,sha256:imageSha256,source:image?.source??null,preparation,checkpointManifestSha256:pack.manifestSha256,decoderActivationStorage:'f16'}});
      throw error;
    }
  };

 // prepare() downloads published weights if they are needed: call it before taking the GPU, which would
 // otherwise wait on the network. run() checks again and returns at once when they are stored.
 return {run,async prepare(options){await checkpoints(options);},recoverHeld,retire};
}
