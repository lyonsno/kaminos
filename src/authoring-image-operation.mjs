import {readReferenceImage,referenceImageSource} from '../models/flux3-klein/reference-image.js';
// Text -> image in the Authoring workspace with Klein on the Kaminos shared
// device. The image is saved to the image inbox and becomes the selected source, so the
// existing Prepare -> SF3D path turns a prompt into a mesh while the kiln keeps rendering.
// The model lives in models/flux2-klein; this module only composes it into the host.

import {imageModel,KLEIN_TRANSFORMERS,kleinRotateViews} from './authoring-image-models.mjs';
import {createImagePreparation} from './authoring-image-preparation.mjs';
export {KLEIN_AUTHORING_ROUTE_ID,KLEIN_PUBLISHED_WEIGHTS,AUTHORING_IMAGE_MODELS,KLEIN_TRANSFORMERS,authoringImageWeightRoot,kleinRotateViews} from './authoring-image-models.mjs';
// Weights this server already holds on disk are not copied into the browser's cache. Decided per address: the local
// rotation transformer can run beside a hosted encoder and decoder.
const cachesWeights=url=>!/^\/klein(-rotate)?-weights\//.test(url);
export async function createAuthoringImagePipeline(device,urls,model='flux2'){
  imageModel(model);
  if(model==='flux3'){
    const {Flux3Pipeline}=await import('../models/flux3-klein/flux3-pipeline.js');return new Flux3Pipeline(device,{...urls,cacheWeights:false});
  }
  const {KleinPipeline}=await import('../models/flux2-klein/klein-pipeline.js');return new KleinPipeline(device,{...urls,cacheWeights:cachesWeights(urls.textEncoderUrl),cacheTransformer:cachesWeights(urls.transformerUrl)});
}
// The sizes klein's own demo offers and its README times.
export const KLEIN_IMAGE_SIZES=[256,384,512,768,1024];
// Transformer weight levels (models/flux2-klein package): the text encoder, decoder and tokenizer are shared,
// so a level change swaps only the transformer. 4-bit is the package's full level ("Mint").
// Landscape and portrait keep the selected size as the long side; the short side is 9/16 of it, to a multiple of 16
// (the pipeline's requirement).
export const KLEIN_ASPECTS=Object.freeze(['square','landscape','portrait']);
export function kleinImageDimensions(size,aspect='square'){
  const short=Math.round(size*9/16/16)*16;
  return aspect==='landscape'?{width:size,height:short}:aspect==='portrait'?{width:short,height:size}:{width:size,height:size};
}
export const KLEIN_WEIGHT_LEVELS=Object.freeze({'4-bit':'dit','3-bit':'dit-q3','2-bit':'dit-q2'});
export {kleinDeviceRequirements,composeDeviceRequirements,sharedDeviceHostRequirements} from './shared-device-requirements.mjs';

export function kleinImageName(prompt,seed,model='flux2',transformer='standard'){
  const slug=String(prompt).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80).replace(/-+$/,'');
  return `${model==='flux3'?'flux3-klein':transformer==='rotate'?'klein-turn':'klein'}-${slug||'image'}-s${seed}.png`;
}

// Generation provenance travels inside the PNG as an iTXt chunk (keyword below), so the
// image keeps its prompt, seed, model and route wherever it is stored or copied.
export const PNG_PROVENANCE_KEYWORD='kaminos:image-generation';
const CRC_TABLE=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;t[n]=c>>>0;}return t;})();
const crc32=bytes=>{let c=0xffffffff;for(const b of bytes)c=CRC_TABLE[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;};
export async function withPngProvenance(blob,provenance){
  const png=new Uint8Array(await blob.arrayBuffer()),enc=new TextEncoder();
  const data=new Uint8Array([...enc.encode(PNG_PROVENANCE_KEYWORD),0,0,0,0,0,...enc.encode(JSON.stringify(provenance))]);
  const chunk=new Uint8Array(12+data.length),view=new DataView(chunk.buffer);
  view.setUint32(0,data.length);chunk.set(enc.encode('iTXt'),4);chunk.set(data,8);view.setUint32(8+data.length,crc32(chunk.subarray(4,8+data.length)));
  const iend=png.length-12;
  if(new TextDecoder().decode(png.subarray(iend+4,iend+8))!=='IEND')throw Error('PNG does not end with IEND');
  return new Blob([png.subarray(0,iend),chunk,png.subarray(iend)],{type:'image/png'});
}
export function readPngProvenance(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),dec=new TextDecoder();
  for(let at=8;at+12<=bytes.length;){
    const length=view.getUint32(at),type=dec.decode(bytes.subarray(at+4,at+8));
    if(at+12+length>bytes.length)return null;
    if(type==='iTXt'){
      const body=bytes.subarray(at+8,at+8+length),key=dec.decode(body.subarray(0,body.indexOf(0)));
      if(key===PNG_PROVENANCE_KEYWORD){
        if(crc32(bytes.subarray(at+4,at+8+length))!==view.getUint32(at+8+length))return null;
        let i=key.length+3;i=body.indexOf(0,i)+1;i=body.indexOf(0,i)+1;
        try{return JSON.parse(dec.decode(body.subarray(i)));}catch{return null;}
      }
    }
    if(type==='IEND')return null;
    at+=12+length;
  }
  return null;
}

async function encodeCanvasPng(rgba,width,height){
  const canvas=new OffscreenCanvas(width,height);
  canvas.getContext('2d').putImageData(new ImageData(rgba,width,height),0,0);
  return canvas.convertToBlob({type:'image/png'});
}

const errorIdentity=value=>({name:typeof value?.name==='string'?value.name:'Error',message:typeof value?.message==='string'?value.message:String(value)});

export function createKleinAuthoringImageGeneration({context,deliver,weights,
  kit=()=>import('../webgpu-inference-kit/src/core.js'),
  createPipeline=createAuthoringImagePipeline,
  prepareReference=readReferenceImage,isolateReference=createImagePreparation(),
  encodePng=encodeCanvasPng,changed=()=>{},blocked=()=>null,appHost=null,clock=()=>performance.now(),
  retainOutputPixels=true,isRetryableOutputError=()=>true}){
  // appHost (src/app-gpu-host.mjs): borrow the page's session and run on its one foreground
  // service. Without it, klein keeps its own session and service (the earlier route).
  let loaded=null,retiring=null,heldError=null,active=false,abort=null,decodeRequested=false;
  let state={status:'idle',progress:'Weights load the first time you generate an image.',stage:null,percent:null,canStop:false,error:null,results:[],outputs:[],pending:null,preview:null,timing:null};
  const outputSaves=new Map();
  let startedAt=null,queuedAt=null,generationStartedAt=null,generationFinished=false;
  const timing=()=>!state.timing?null:{...state.timing,...(active&&!generationFinished?(generationStartedAt!==null?{generationMs:clock()-generationStartedAt}:queuedAt!==null?{queuedMs:clock()-queuedAt}:{loadMs:clock()-startedAt}):{})};
  // A computed image is kept until it is saved; a failed save retries these exact pixels.
  let pendingImage=null;
  async function savePending(){
    const {image,provenance,name,persist}=pendingImage;
    set({status:'saving',canStop:false,canDecode:false,stage:'Saving image',percent:null,progress:'Saving the image…'});
    const blob=await withPngProvenance(await encodePng(image.rgba,image.width,image.height),provenance);
    const file=new File([blob],name,{type:'image/png'});
    const entry=await persist(file,provenance);
    pendingImage=null;state.pending=null;state.results.push({...entry,provenance});
    set({status:'complete',error:null,preview:null,stage:'Complete',percent:100,progress:'Image saved.'});
    return entry;
  }
  const publish=()=>changed(structuredClone(state));
  const set=(values)=>{Object.assign(state,values);publish();};
  async function saveOutput(id){
    const pending=outputSaves.get(id),output=state.outputs.find(item=>item.id===id);
    if(!pending)throw Error('No caller output needs saving');
    if(output.status==='saving')throw Error('Caller output is already saving');
    output.status='saving';output.error=null;publish();
    try{
      if(!pending.file){
        const {rgba,width,height}=pending.image??output.preview;
        const blob=await withPngProvenance(await encodePng(rgba,width,height),output.provenance);
        pending.file=new File([blob],output.name,{type:'image/png'});
        pending.image=null;
      }
      const entry=await pending.persist(pending.file,output.provenance);
      output.entry=entry;output.status='complete';output.pending=false;
      state.results.push({...entry,provenance:output.provenance});outputSaves.delete(id);publish();
      return entry;
    }catch(error){
      const retryable=isRetryableOutputError(error);
      output.status=!retryable&&error?.name==='AbortError'?'stopped':'failed';output.error=errorIdentity(error).message;
      if(!retryable){output.pending=false;output.preview=null;outputSaves.delete(id);}
      publish();throw error;
    }
  }
  function unavailable(){
    if(heldError)return heldError.message;
    const {sharedGpu}=context();const device=sharedGpu?.device;
    if(!device)return 'Image generation needs the Kaminos shared GPU device.';
    if(!device.features?.has?.('shader-f16'))return 'This GPU device was created without shader-f16, which Klein needs.';
    return blocked();
  }
  async function releaseLoaded(){
    if(heldError)throw heldError;
    const previous=retiring??loaded;if(!previous)return;
    loaded=null;retiring=previous;
    await previous.pipeline?.destroy();
    if(!previous.app){
      const handoff=context().handoff;if(handoff?.owner()==='klein')await handoff.release();
      await previous.foreground?.dispose?.();await previous.session.close?.();
    }
    retiring=null;
  }
  async function runAdmitted(resource,{routeId,runId,label},work){
    // Only the outer job queues; frame ownership and GPU cleanup stay inside it.
    const {app,session,model}=resource,signal=abort.signal;
    signal.throwIfAborted();
    const route=await session.registerRoute({routeId:`${routeId}:admission`,runtimeOptions:{runtimeLabel:`${model}-${label}-admission`}});
    let job,failure;
    const cancelQueued=()=>job?.cancel('image-command-canceled-before-start');
    try{
      job=route.enqueue({jobId:runId,execute:async()=>{
        let run;
        try{
          signal.throwIfAborted();run=await app.beginRun(runId,{routeId});
          signal.throwIfAborted();return await work(run);
        }catch(error){failure=error;throw error;}
        finally{
          if(run){
            // Unknown queue settlement must not release the host's tracked run.
            try{await app.queue.onSubmittedWorkDone();await run.finish();}
            catch(error){
              heldError=Object.assign(new AggregateError([...(failure?[failure]:[]),error],`Klein ${label} settlement failed`),{gpuRouteHeld:true});
              throw heldError;
            }
          }
        }
      }});
      signal.addEventListener('abort',cancelQueued,{once:true});if(signal.aborted)cancelQueued();
      const completion=await job.completion;
      if(heldError)throw heldError;
      if(completion.status!=='succeeded'){
        signal.throwIfAborted();throw failure??Error(completion.failure?.message??completion.status);
      }
      return completion.output;
    }finally{
      signal.removeEventListener('abort',cancelQueued);
      try{await route.drain();session.unregisterRoute(route.routeId);}
      catch(error){heldError=Object.assign(error,{gpuRouteHeld:true});throw heldError;}
    }
  }
  async function runWarmup(resource,work){
    const signal=abort.signal;
    await runAdmitted(resource,{routeId:`${imageModel(resource.model).routeId}:warmup`,runId:`klein-warmup:${crypto.randomUUID()}`,label:'warmup'},async()=>{
      await work();signal.throwIfAborted();
    });
    signal.throwIfAborted();
  }
  // The rotation transformer carries background into the turned views, so a turn reads the object cut out of it.
  // The provenance still names the supplied image as the input.
  async function isolate(entry,signal){
    const source=referenceImageSource(entry);
    let result;
    try{result=await isolateReference({...entry,source},{signal});}
    catch(error){
      if(signal.aborted)throw error;
      throw Error(`The background could not be removed: ${errorIdentity(error).message}. Turn off Remove background first to use the picture as it is.`,{cause:error});
    }
    const {original,prepared,route,model}=result;
    return {source,sha256:original.sha256,background:{removed:true,route,source:prepared.source,sha256:prepared.sha256,...(model?{model:{name:model.name,sha256:model.sha256}}:{})}};
  }
  // Both transformers share a schema, config, bundle names and byte lengths, so either loads at the other's address
  // without an error. Only the adapter record in the manifest tells them apart.
  function admitTransformer(resource,transformerUrl,transformer){
    if(resource.model==='flux2'){
      const adapter=resource.pipeline.ditManifest?.source?.lora??null,named=typeof adapter?.sha256==='string'&&!!adapter.sha256;
      if(transformer==='rotate'&&!named)throw Error(`${transformerUrl} is not the rotation transformer: its manifest records no adapter`);
      if(transformer!=='rotate'&&adapter!==null)throw Error(`${transformerUrl} is an adapted transformer, not the ordinary FLUX.2 Klein weights`);
    }
    resource.transformerUrl=transformerUrl;
  }
  async function load(level,model,rotateUrl){
    const spec=imageModel(model);
    const {sharedGpu}=context();
    const core=await kit(),device=sharedGpu.device,root=await weights(model);
    if(typeof root!=='string'||!root.trim())throw Error(`No weights configured for ${spec.name}`);
    const base=root.replace(/\/$/,'');
    await releaseLoaded();
    const app=appHost?await appHost():null;
    const session=app?await app.session():await core.createWebGpuInferenceSession({sessionId:`kaminos-klein:${crypto.randomUUID()}`,device,adapterName:sharedGpu.adapter?.info?.description||'kaminos-shared-device',deviceOwnership:'borrowed'});
    const foreground=app?null:core.createWebGpuForegroundService({routeId:spec.routeId,device});
    const resource={core,session,foreground,pipeline:null,base,app,model,transformerUrl:null};
    try{
    const pipeline=resource.pipeline=await createPipeline(device,{textEncoderUrl:`${base}/te`,transformerUrl:rotateUrl??`${base}/${KLEIN_WEIGHT_LEVELS[level]}`,vaeUrl:`${base}/vae`},model);
    await pipeline.load((part,name,{loadedBytes,totalBytes})=>{
      if(abort?.signal.aborted)return;
      set({stage:'Loading weights',percent:totalBytes?Math.min(100,loadedBytes/totalBytes*100):null,progress:`Loading ${spec.name} weights (${part})`});
    },app?{runWarmup:work=>runWarmup(resource,work)}:undefined);
    return resource;
    }catch(error){
      retiring=resource;
      if(error?.gpuRouteHeld){heldError=error;throw error;}
      try{await releaseLoaded();}
      catch(cleanup){throw Object.assign(new AggregateError([error,cleanup],'Klein load failed and cleanup remains held'),{gpuRouteHeld:true});}
      throw error;
    }
  }
  return {
    read(){
      if(state.status==='idle'||state.status==='unavailable'){
        const reason=unavailable();
        return reason?{...structuredClone(state),status:'unavailable',error:reason}:{...structuredClone(state),status:state.status==='unavailable'?'idle':state.status};
      }
      return {...structuredClone(state),timing:timing()};
    },
    timing,
    busy:()=>active,
    async destroy(){
      if(active)throw Error('Image generation is already running');
      await releaseLoaded();
    },
    retryOutput:saveOutput,
    discardOutput(id,reason='Image output canceled'){
      const output=state.outputs.find(value=>value.id===id);
      if(!outputSaves.has(id))return false;
      if(output.status==='saving')throw Error('Caller output is already saving');
      outputSaves.delete(id);
      Object.assign(output,{pending:false,preview:null,status:'stopped',error:String(reason)});publish();return true;
    },
    async retryPersistence(){
      if(active)throw Error('Image generation is already running');
      if(!pendingImage)throw Error('No generated image needs saving');
      active=true;
      try{return await savePending();}
      catch(error){set({status:'failed',error:`persistence: ${errorIdentity(error).message}`});throw error;}
      finally{active=false;publish();}
    },
    decodeNow(){
      if(!active||state.status!=='running'||state.stage!=='Denoising'||decodeRequested||abort.signal.aborted)return false;
      decodeRequested=true;set({canDecode:false,progress:'Decoding after the current diffusion step…'});return true;
    },
    stop(){
      if(!active||!state.canStop||abort.signal.aborted)return false;
      abort.abort(new DOMException('Image generation stopped by operator','AbortError'));set({canStop:false,status:'stopping',progress:'Stopping… waiting for the current GPU work to settle.'});return true;
    },
    // Automation may retain its own result without selecting or preparing it in the editor.
    // Caller persistence has its own lifetime; it cannot hold the next GPU operation.
    async run({prompt,seed,size=512,level='4-bit',aspect='square',model='flux2',transformer='standard',reference=null,removeBackground=true,promptExpansion=null,deliver:persist=deliver,signal:commandSignal=null}){
      if(heldError)throw heldError;
      commandSignal?.throwIfAborted();
      if(active)throw Error('Image generation is already running');
      if(pendingImage)throw Error('Save the generated image before generating another');
      if(typeof persist!=='function')throw TypeError('Image result delivery must be a function');
      const text=String(prompt||'').trim();if(!text)throw Error('Describe the image to generate');
      const spec=imageModel(model);
      const routeId=reference?`${model}-klein.image-and-text.authoring-shared-device.v0`:spec.routeId;
      if(!KLEIN_IMAGE_SIZES.includes(size))throw Error('Image size must be 256, 384, 512, 768 or 1024');
      if(!Object.hasOwn(KLEIN_WEIGHT_LEVELS,level))throw Error('Weights level must be 4-bit, 3-bit or 2-bit');
      if(!spec.levels.includes(level))throw Error('FLUX.3 currently has 4-bit weights only');
      if(!KLEIN_ASPECTS.includes(aspect))throw Error('Aspect must be square, landscape or portrait');
      if(!KLEIN_TRANSFORMERS.includes(transformer))throw Error('Transformer must be standard or rotate');
      const rotate=transformer==='rotate';
      if(rotate){
        if(model!=='flux2')throw Error('Turning an object uses FLUX.2 Klein');
        if(!reference)throw Error('Choose a reference image of the object to turn');
        if(level!=='4-bit')throw Error('The rotation transformer has 4-bit weights only');
        if(aspect!=='square')throw Error('Turned views are made as a square grid');
      }
      if(typeof removeBackground!=='boolean')throw Error('removeBackground must be true or false');
      const {width,height}=kleinImageDimensions(size,aspect);
      const reason=unavailable();if(reason)throw Error(reason);
      const scene=context();if(!appHost&&(!scene.prototype?.foregroundGpuContext||!scene.host||!scene.handoff))throw Error('Image generation needs the Kaminos shared GPU device and its frame owner.');
      active=true;decodeRequested=false;abort=new AbortController();const runAbort=abort;let phase='reference',previous=null,handoff=null,frameRun=null,route=null,control=null,session=null;
      startedAt=clock();queuedAt=null;generationStartedAt=null;generationFinished=false;
      const runId=`kaminos-${model}-klein:${crypto.randomUUID()}`;
      const output=persist!==deliver?{id:runId,name:kleinImageName(text,seed,model,transformer),prompt:text,status:'generating',preview:null,pending:false,error:null}:null;
      if(output)state.outputs.push(output);
      set({request:{id:runId,prompt:text,model,seed,width,height},status:'loading',error:null,canStop:true,canDecode:false,preview:null,timing:{loadMs:0,queuedMs:null,generationMs:null},stage:null,percent:null,progress:loaded?.model===model?'Starting…':`Loading ${spec.name}…`});
      const cancelCommand=()=>{
        runAbort.abort(new DOMException(String(commandSignal.reason?.message??commandSignal.reason??'Image command canceled'),'AbortError'));
        if(state.canStop)set({canStop:false,status:'stopping',progress:'Stopping… waiting for the current GPU work to settle.'});
      };
      commandSignal?.addEventListener('abort',cancelCommand,{once:true});
      if(commandSignal?.aborted)cancelCommand();
      try{
        if(reference&&!reference.rgb){
          const maxArea=model==='flux2'?1024*1024:4096*4096,isolating=rotate&&removeBackground;
          if(isolating)set({stage:'Removing background',progress:'Cutting the object out of its background…'});
          const cutout=isolating?await isolate(reference,abort.signal):null;
          set({stage:'Reading reference image',progress:'Reading the selected reference image…'});
          const read=await prepareReference(cutout?{...reference,source:cutout.background.source}:reference,{signal:abort.signal,maxArea});
          if(cutout&&read.provenance.sha256!==cutout.background.sha256)throw Error('The cut-out image changed before it was read');
          reference=rotate?{...read,provenance:{...read.provenance,...(cutout??{background:{removed:false}})}}:read;
        }
        abort.signal.throwIfAborted();phase='weights';
        // Resolved before anything is unloaded: a missing rotation package leaves the loaded transformer in place.
        const rotateUrl=rotate?await weights(model,'rotate'):null;
        const fresh=!loaded||loaded.model!==model;
        if(fresh)loaded=await load(level,model,rotateUrl);
        const transformerUrl=rotateUrl??`${loaded.base}/${KLEIN_WEIGHT_LEVELS[level]}`,transformerName=rotate?'rotation':level;
        if(fresh)admitTransformer(loaded,transformerUrl,transformer);
        if(abort.signal.aborted)throw abort.signal.reason;
        if(loaded.transformerUrl!==transformerUrl){
          // The pipeline destroys the current transformer before loading the next, so until this resolves none
          // is loaded: a failed or stopped swap must make the next run load its transformer again.
          loaded.transformerUrl=null;
          set({stage:'Loading weights',percent:null,progress:`Loading the ${transformerName} transformer…`});
          await loaded.pipeline.loadTransformer(transformerUrl,(part,name,{loadedBytes,totalBytes})=>{
            if(!abort.signal.aborted)set({stage:'Loading weights',percent:totalBytes?Math.min(100,loadedBytes/totalBytes*100):null,progress:`Loading the ${transformerName} transformer`});},{cacheWeights:cachesWeights(transformerUrl),...(loaded.app?{runWarmup:work=>runWarmup(loaded,work)}:{})});
          admitTransformer(loaded,transformerUrl,transformer);
          if(abort.signal.aborted)throw abort.signal.reason;
        }
        ({session}=loaded);const {core,foreground,pipeline,base,app}=loaded;
        // The kiln of the scene loaded now; a reloaded scene has a new prototype and handoff.
        const current=context();handoff=current.handoff;const host=current.host;
        if(!app&&(!current.prototype?.foregroundGpuContext||!host||!handoff))throw Error('Image generation needs the Kaminos shared GPU device and its frame owner.');
        previous=handoff?.owner()??null;
        if(!app){
          handoff.install('klein',request=>foreground.request({...request,run:service=>host.runForegroundFrame(()=>request.run(service))}));
          await handoff.activate('klein');
        }
        const startGeneration=()=>{
          const elapsed=timing();generationStartedAt=clock();state.timing={...elapsed,generationMs:0};
          phase='inference';set({status:'running',stage:'Reading prompt',percent:null,progress:'Reading the prompt…'});
        };
        const generate=(runtime,invocation,inferenceControl,frames)=>pipeline.generate({prompt:text,seed,width,height,textLength:'fit16',reference,
          shouldDecode:()=>decodeRequested,
          onPhase:value=>{if(!abort.signal.aborted)set(value==='reference'?{stage:'Reading reference image',canDecode:false,percent:null,progress:'Reading the reference image…'}:value==='decode'?{stage:'Decoding',canDecode:false,percent:null,progress:'Decoding the image…'}:value==='text'?{stage:'Reading prompt',percent:null,progress:'Reading the prompt…'}:value==='denoise'?{stage:'Denoising',canDecode:!decodeRequested,progress:'Denoising…'}:{progress:'Swapping weights in from the browser cache…'});},
          onStep:(i,n)=>{if(!abort.signal.aborted)set({stage:'Denoising',canDecode:!decodeRequested,percent:i/n*100,progress:decodeRequested?'Decoding after the current diffusion step…':`Denoising, step ${i} of ${n}`});},
          onPreview:frame=>{
            // GPU readback can land after Stop, save, or the next run. Only the
            // current inference may replace its own provisional image.
            if(!active||abort!==runAbort||runAbort.signal.aborted||phase!=='inference'||state.status!=='running')return;
            if((output?.preview??state.preview)?.step>=frame.step)return;
            const preview={...frame,kind:'partial',runId};
            if(output){output.preview=preview;publish();}else set({preview});
          },
          schedule:{runtime,invocation,control:inferenceControl,signal:abort.signal,targetDutyMs:12,maxInFlight:2,withForeground:frames.withForeground}});
        let image;
        if(app){
          queuedAt=clock();state.timing={loadMs:queuedAt-startedAt,queuedMs:0,generationMs:null};
          phase='admission';set({status:'queued',stage:'Waiting for shared GPU',percent:null,progress:'Waiting for the shared GPU…'});
          image=await runAdmitted(loaded,{routeId,runId,label:'generation'},async frames=>{
            startGeneration();let modelRoute,inferenceControl;
            try{
              modelRoute=await session.registerRoute({routeId,runtimeOptions:{runtimeLabel:`${model}-klein`,foregroundOpportunities:frames.foregroundOpportunities}});
              abort.signal.throwIfAborted();
              inferenceControl=core.createWebGpuInferenceControl({queue:app.queue,signal:abort.signal,withForeground:frames.withForeground});
              return await modelRoute.runtime.runInvocation({invocationId:runId},invocation=>generate(modelRoute.runtime,invocation,inferenceControl,frames));
            }finally{
              try{await inferenceControl?.close();}
              finally{if(modelRoute)session.unregisterRoute(modelRoute.routeId);}
            }
          });
        }else{
          startGeneration();frameRun=await foreground.beginRun(runId);
          route=await session.registerRoute({routeId,runtimeOptions:{runtimeLabel:`${model}-klein`,foregroundOpportunities:frameRun.foregroundOpportunities}});
          control=core.createWebGpuInferenceControl({queue:context().sharedGpu.device.queue,signal:abort.signal,withForeground:frameRun.withForeground});
          const job=route.enqueue({jobId:runId,execute:invocation=>generate(route.runtime,invocation,control,frameRun)});
          const completion=await job.completion;
          if(completion.status!=='succeeded'){const error=Error(completion.failure?.message??completion.status);error.name=completion.failure?.name??'Error';throw error;}
          image=completion.output;
        }
        if(commandSignal?.aborted)throw runAbort.signal.reason;
        state.timing={...timing(),generationMs:clock()-generationStartedAt};generationFinished=true;
        // Completed pixels win a stop race; they are saved like any other result.
        phase='persistence';
        const provenance={schema:'kaminos.image-generation.v1',route:routeId,model:spec.name,prompt:text,seed,width:image.width,height:image.height,weights:base,aspect,weightsLevel:level,transformer:transformerUrl,timings:image.timings,elapsed:timing(),...(image.sampling?{completion:structuredClone(image.sampling)}:{}),...(promptExpansion?{promptExpansion:structuredClone(promptExpansion)}:{})};
        if(reference)provenance.reference=structuredClone(reference.provenance);
        if(pipeline.ditManifest?.source)provenance.source=structuredClone(pipeline.ditManifest.source);
        if(rotate)provenance.rotation={schema:'kaminos.turned-views.v1',backgroundRemoved:!!reference.provenance?.background?.removed,views:kleinRotateViews(image.width,image.height)};
        if(model==='flux3')Object.assign(provenance,{sampling:structuredClone(pipeline.sampling),source:structuredClone(pipeline.ditManifest.source),...(pipeline.ditManifest.lora?{lora:structuredClone(pipeline.ditManifest.lora)}:{})});
        if(output){
          Object.assign(output,{provenance,preview:retainOutputPixels?{rgba:image.rgba,width:image.width,height:image.height,kind:'final',runId}:null,pending:true});
          outputSaves.set(runId,{persist,file:null,image:retainOutputPixels?null:image});
          set({status:'complete',error:null,canStop:false,canDecode:false,stage:'Complete',percent:100,progress:'Image generated.'});
          // Do not await storage here: finally releases the route and foreground run.
          // The returned promise still reports this caller's exact persistence result.
          const saving=saveOutput(runId);saving.catch(()=>{});
          return saving;
        }
        const name=kleinImageName(text,seed,model,transformer);
        pendingImage={image,provenance,name,persist};state.pending={name,provenance};
        state.preview={rgba:image.rgba,width:image.width,height:image.height,kind:'final',runId};
        return await savePending();
      }catch(error){
        const identity=errorIdentity(error);
        if(output){output.status=abort.signal.aborted&&identity.name==='AbortError'?'stopped':'failed';output.error=identity.message;if(!retainOutputPixels)output.preview=null;}
        if(phase!=='persistence')state.preview=null;
        if(phase!=='persistence'&&abort.signal.aborted&&identity.name==='AbortError'){set({status:'stopped',error:null,stage:null,percent:null,progress:'Image generation stopped. Your scene is unchanged.'});return null;}
        set({status:'failed',error:`${phase}: ${identity.message}`,stage:null,percent:null});throw error;
      }finally{
        commandSignal?.removeEventListener('abort',cancelCommand);
        try{await control?.close();}catch{/* the control reports its own close failure */}
        if(route){await route.drain();session.unregisterRoute(route.routeId);}
        if(frameRun)await frameRun.finish();
        if(previous&&previous!=='klein'&&previous!=='app'&&handoff?.has(previous))await handoff.activate(previous);
        state.timing=timing();active=false;state.canStop=false;state.canDecode=false;abort=null;publish();
      }
    },
  };
}
