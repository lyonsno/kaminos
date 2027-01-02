import {createWebGpuApplicationRunner,createWebGpuForegroundService,createWebGpuInferenceSession,requestBrowserWebGpuDevice} from '../../webgpu-inference-kit/src/core.js';
import {GENERATION_ROUTE} from './sparse-generation-witness-checks.js';
import {createTrellisFrameAwareSleep} from './frame-aware-yield.js';
import {createTrellisHostedCheckpoints,TRELLIS_HOSTED_WEIGHTS} from './hosted-checkpoints.js';
import {createTrellisAssetRun,trellisModelDeps,validateTrellisOptions,validateTrellisRun} from './trellis-run.js';

const U2NET_WEIGHTS='https://huggingface.co/BasinShapers/u2net-webgpu/resolve/f4f82a54b6e8d7ffd4321005dbff1cb03198c78b/f32/';

export {TRELLIS_HOSTED_WEIGHTS};

const abortError=signal=>signal.reason?.name==='AbortError'?signal.reason:
  Object.assign(Error(String(signal.reason?.message??signal.reason??'TRELLIS stopped')),{name:'AbortError'});
const checkSignal=signal=>{if(signal?.aborted)throw abortError(signal);};
// Wait for shared work without cancelling it for anyone else who is waiting.
const waitFor=(promise,signal)=>!signal?promise:new Promise((resolve,reject)=>{
  const abort=()=>reject(abortError(signal));
  if(signal.aborted)return abort();
  signal.addEventListener('abort',abort,{once:true});
  promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
});

async function readImage(image,signal){
  if(image instanceof Blob)return {bytes:new Uint8Array(await image.arrayBuffer()),type:image.type||undefined};
  if(image instanceof ArrayBuffer||ArrayBuffer.isView(image))
    return {bytes:image instanceof ArrayBuffer?new Uint8Array(image):new Uint8Array(image.buffer,image.byteOffset,image.byteLength)};
  if(typeof image!=='string'&&!(image instanceof URL))throw TypeError('TRELLIS needs an image: a File or Blob, encoded bytes, or a URL');
  const response=await fetch(image,{signal});if(!response.ok)throw Error(`TRELLIS input image HTTP ${response.status}`);
  return readImage(await response.blob(),signal);
}

// The Kaminos finisher: original remesh, xatlas UVs and a PBR texture bake, in workers and on the GPU.
async function defaultFinishing({device,signal,resolution,targetFaces}){
  const [{createBrowserMeshPostprocess},{createWasmXatlasUnwrapper},{createBrowserMaterialBaker}]=await Promise.all([
    import('./mesh-cleanup.js'),import('./wasm-xatlas.js'),import('./material-bake.js')]);
  const WorkerClass=globalThis.Worker;
  const postprocessMesh=createBrowserMeshPostprocess({targetFaces,WorkerClass,signal,mode:'original-remesh',device,resolution});
  return {postprocessMesh,unwrapMesh:createWasmXatlasUnwrapper({WorkerClass,signal,normalMode:'source-original'}),
    bakeMaterial:createBrowserMaterialBaker({WorkerClass,signal,projectPositions:postprocessMesh.projectMaterialPositions,withCpu:postprocessMesh.withCpu})};
}

// Image to textured GLB in any page:
//   const app=await createTrellisApp(); const {glb}=await app.generate({image:file});
// With no host it requests its own GPU device. An application that already renders on WebGPU lends its
// device with session+foreground, or its Kaminos app host as appGpu; lent things are never destroyed.
export async function createTrellisApp({appGpu,session:lentSession,foreground:lentForeground,gpu=globalThis.navigator?.gpu,
  weights=TRELLIS_HOSTED_WEIGHTS,routeId=`${GENERATION_ROUTE}:${crypto.randomUUID()}`,scheduling={},stopOnGpuError,deps,...defaults}={}){
  if(appGpu&&(lentSession||lentForeground))throw Error('one TRELLIS application host source required');
  if(!!lentSession!==!!lentForeground)throw Error('TRELLIS needs the session host foreground service');
  const owned=!appGpu&&!lentSession;
  let device,session,foreground;
  if(owned){
    if(!gpu)throw Error('WebGPU is unavailable in this browser');
    const context=await requestBrowserWebGpuDevice(gpu,{adapterOptions:{powerPreference:'high-performance'},requirements:{requiredFeatures:['shader-f16']}});
    device=context.device;
    try{
      session=await createWebGpuInferenceSession({sessionId:`trellis-app:${crypto.randomUUID()}`,device,adapter:context.adapter,backendIdentity:context.backendIdentity});
      foreground=createWebGpuForegroundService({device,routeId});
    }catch(error){session?.close();device.destroy();throw error;}
  }else{
    session=appGpu?await appGpu.session():lentSession;device=appGpu?.device??session?.device;foreground=appGpu?.foreground??lentForeground;
  }
  const queue=device?.queue;
  if(!session||session.device!==device||session.queue!==queue||typeof queue?.onSubmittedWorkDone!=='function')
    throw Error('TRELLIS needs an application session on the same device and queue');
  if(appGpu&&(appGpu.queue!==queue||typeof appGpu.beginRun!=='function'))throw Error('TRELLIS needs the actual app foreground owner');
  if(!appGpu&&(foreground.device!==device||foreground.queue!==queue))throw Error('TRELLIS needs the session host foreground service');

  let destroyed=false,fatal=null,closing=null,modelFailure,gpuFailure=null,executing=false,work=null,request=null,sleep=null,u2net=null,u2netPackage=null;
  // The background model's code; a caller's deps can stand in for it as they do for the generation model.
  const background=async()=>deps?.u2net??{...await import('../u2net/u2net-webgpu.js'),...await import('../u2net/rembg-u2net.js')};
  const assertOpen=()=>{if(destroyed)throw Error('TRELLIS app destroyed');if(fatal)throw fatal;
    if(session.snapshot().status!=='active')throw Error('TRELLIS session is not active');};
  const held=error=>Object.assign(Error(`TRELLIS GPU route was not released: held (${error.message})`,{cause:error}),{gpuRouteHeld:true});

  // Weights: one index and one download, shared by load() and every generate() that waits for it.
  let source=null,download=null;
  const checkpoints=()=>{
    if(!source){
      const pending=typeof weights?.fetchTensor==='function'?Promise.resolve(weights):createTrellisHostedCheckpoints(weights);
      source=pending;pending.catch(()=>{if(source===pending)source=null;});
    }
    return source;
  };
  // load(onProgress), as the other model apps take it, or load({signal, onProgress}).
  async function load(options={}){
    if(typeof options!=='function'&&(options===null||typeof options!=='object'))throw TypeError('TRELLIS load takes a progress function or {signal, onProgress}');
    const {signal,onProgress}=typeof options==='function'?{onProgress:options}:options;
    assertOpen();checkSignal(signal);
    if(!download){
      const flight={stop:new AbortController(),observers:new Set(),waiting:0,last:null};
      flight.done=(async()=>{const pack=await checkpoints();checkSignal(flight.stop.signal);
        return pack.download?.({signal:flight.stop.signal,onProgress:state=>{flight.last=state;for(const observe of flight.observers)observe(state);}})??null;})()
        .finally(()=>{flight.finished=true;if(download===flight)download=null;});
      flight.done.catch(()=>{});download=flight;
    }
    const flight=download;flight.waiting++;
    if(onProgress){flight.observers.add(onProgress);if(flight.last)onProgress(flight.last);}
    try{return await waitFor(flight.done,signal);}
    finally{flight.observers.delete(onProgress);if(--flight.waiting===0&&!flight.finished){flight.stop.abort(new DOMException('TRELLIS download stopped','AbortError'));if(download===flight)download=null;}}
  }


  // The CPU and network half of the input, before the GPU is taken: a bad image also fails here.
  async function readInput(options,signal){
    const {decodeImageForTrellis}=await import('./image-input.js'),decoded=await decodeImageForTrellis(await readImage(options.image,signal));checkSignal(signal);
    if(!decoded.hasAlpha&&!u2net&&!u2netPackage)
      u2netPackage=await (await background()).loadU2NetPackage(options.backgroundWeightsUrl??U2NET_WEIGHTS,{signal});
    return decoded;
  }
  async function prepareInput(options,schedule){
    const {signal}=schedule;
    const [{prepareImageForTrellis},{prepareTrellisAlphaRgba},{normalizePreparedTrellisRgb}]=await Promise.all([
      import('./image-input.js'),import('./alpha-preparation.js'),import('./generation-inputs.js')]);
    const highResolution=options.manifest.pipelineType!=='512';
    const prepared=await prepareImageForTrellis({decoded:options.decoded,signal,highResolution,
      prepareTrellisAlphaRgba:input=>schedule.withForeground('trellis-image-preparation',()=>prepareTrellisAlphaRgba(input)),
      runner:async()=>{
        if(!u2net){
          u2net=(await background()).createU2NetRunner({device,...u2netPackage});u2netPackage=null;
        }
        return u2net;
      },
      removeForegroundU2Net:async input=>(await background()).removeForegroundU2Net({...input,schedule})});
    return {pixelValues:normalizePreparedTrellisRgb(prepared),...(highResolution?{highResolutionPixelValues:normalizePreparedTrellisRgb(prepared.highResolution)}:{}),
      cutout:prepared.cutout,provenance:prepared.provenance};
  }

  const runner=createWebGpuApplicationRunner({session,foreground:appGpu??foreground,routeId,label:'TRELLIS generation',
    phase:'generating',runtimeLabel:'trellis-app',scheduling,assertOpen,getError:()=>fatal,ownsResources:true,
    sleep:ms=>sleep(ms),onFatal:error=>{fatal=held(error);},
    // Before the GPU is taken: another model can run while the image is read and the weights arrive.
    async prepare(signal){
      // Use posted tasks for zero-delay duties even in a background tab.
      sleep=createTrellisFrameAwareSleep({queue,signal,perDutyFence:true});
      try{
        if(!request.options.pixelValues)request.options={...request.options,decoded:await readInput(request.options,signal)};
        const {options}=request;if(options.manifest)return;
        const state=await load({signal,onProgress:progress=>options.onPhase?.({phase:'weight-download',...progress})});
        const pack=await checkpoints();
        request.options={...options,manifest:pack.manifest,fetchTensor:name=>pack.fetchTensor(name,{signal}),weights:{manifestSha256:pack.manifestSha256,...pack.source,stored:state?.complete??null}};
      }catch(error){throw modelFailure=signal.aborted?abortError(signal):error;}
    },
    async execute(_options,schedule){
      if(!schedule)throw Error('TRELLIS requires cooperative application execution');
      executing=true;
      const {runtime:base,control}=schedule,runId=schedule.invocation.invocationId;
      // The admitted job is named after the run; previews and captures report both.
      const invocation=Object.freeze({...schedule.invocation,jobId:runId});let options=request.options,finishing;
      const attributed=value=>{
        if(value.schedulerInvocation&&value.schedulerInvocation!==invocation)throw Error('TRELLIS requires its actual admitted invocation');
        return {...value,schedulerInvocation:invocation};
      };
      const runtime={...base,
        runKernel:(kernel,value={})=>control.runDuty(()=>base.runKernel(kernel,attributed(value))),
        readTensor:(tensor,value={})=>control.runDuty(()=>base.readTensor(tensor,attributed(value)))};
      const run={runId,route:{routeId,runtime},withForeground:schedule.withForeground,scheduling:()=>sleep.snapshot(),
        // A finisher that encodes its own commands is one duty, like a kernel.
        withGpuDuty:(phase,encode)=>control.runDuty(async()=>{
          const duty=await base.prepareCommandDutyAtBoundary({phase,kind:'compute',metadata:{operation:'mesh-finishing'}},invocation);let encoded=false;
          try{
            checkSignal(schedule.signal);
            const result=await encode(()=>{base.settleCommandDuty(duty,{status:'encoded'});encoded=true;});
            if(!encoded)throw Error('finishing GPU duty did not encode its command');
            await base.yieldToBrowser({reason:`${phase}.post-submit`},invocation);return result;
          }catch(error){if(!encoded)base.settleCommandDuty(duty,{status:'failed-before-encode',phase,error});throw error;}
        })};
      try{
        // From here GPU buffers may exist, so settlement must be proved before the route is released.
        let input=null;
        if(!options.pixelValues){await options.onPhase?.({phase:'image-preparation'});input=await prepareInput(options,schedule);options={...options,...input,provenance:{...options.provenance,input:'image prepared in the browser'}};await options.onInput?.(input);}
        finishing=options.finishing??(options.finishMesh===false?undefined:await defaultFinishing({device,signal:schedule.signal,
          resolution:options.manifest.pipelineType==='512'?512:1024,targetFaces:options.targetFaces??200000}));
        const decoderActivationStorage=options.decoderActivationStorage??(device.features?.has?.('shader-f16')&&options.manifest.models?'f16':undefined);
        options={...options,finishing,decoderActivationStorage,runId};
        validateTrellisRun(options,device);
        work=createTrellisAssetRun({surfels:false,...options,deps:deps??await trellisModelDeps()});
        let result,timing;
        try{result=await work.produce(run,model=>model(invocation));}finally{timing=await work.timing(run);}
        return {...result,runId,timing,input,weights:options.weights??null,...(options.onPreview?{previewDelivery:work.previewDelivery()}:{})};
      }catch(error){if(!work)finishing?.postprocessMesh?.dispose?.();throw modelFailure=schedule.signal.aborted&&!error?.gpuRouteHeld?abortError(schedule.signal):error;}
    },
    async settle(){
      await runner.settleUploads();executing=false;work?.dispose();work=null;
      // After a GPU error the background model's buffers may be invalid too: the next picture builds it again.
      if(gpuFailure){u2net?.dispose();u2net=null;}
    },
  });

  // image: a File or Blob, encoded bytes, or a URL. An image with transparency is used as it is; an
  // opaque photo has its background removed first. Returns {glb, input, timing, …}; glb is an ArrayBuffer.
  async function generate({signal,cooperative,scheduling:runScheduling,...options}={}){
    assertOpen();
    if(runner.pending)throw Error('a TRELLIS generation is already running');
    if(cooperative===false)throw Error('TRELLIS requires cooperative application execution');
    const merged={...defaults,...options};
    if(!merged.image===!merged.pixelValues)throw TypeError('TRELLIS needs one image (or prepared pixelValues)');
    validateTrellisOptions(merged,device);request={options:merged};modelFailure=gpuFailure=null;
    try{
      const result=await runner.run({signal,...(runScheduling?{scheduling:runScheduling}:{})});
      return {...result,receiptValidation:{ok:true,by:'trellis-application',checks:['route-released',...(result.glb?['glb-magic']:[])]}};
    }catch(error){if(fatal)throw fatal;throw gpuFailure??modelFailure??error;}
    finally{request=null;}
  }
  // A GPU error while the model has the GPU (out of memory, an invalid buffer) would leave it computing
  // on nothing. On its own device the app stops the run with the reason and stays usable. A lent device's
  // errors are its host's to judge, unless the host asks for the same with stopOnGpuError. While the run
  // is still downloading or waiting its turn, an error is someone else's.
  function onGpuError(event){
    if(!executing||gpuFailure)return;
    const error=event?.error,detail=error?.message??String(error??'unknown');
    gpuFailure=Error(`${error?.name==='GPUOutOfMemoryError'||error?.constructor?.name==='GPUOutOfMemoryError'?'The GPU ran out of memory':'The GPU reported an error'}: ${detail}`,{cause:error});
    runner.stop(gpuFailure);
  }
  const watchGpuErrors=stopOnGpuError??owned;
  if(watchGpuErrors)device.addEventListener?.('uncapturederror',onGpuError);
  const onLost=info=>{if(destroyed||fatal)return;fatal=Error(`The GPU device was lost: ${info.message||info.reason}`);runner.stop(fatal);download?.stop.abort(fatal);};
  device.lost?.then?.(onLost);
  function destroy(){
    if(closing)return closing;destroyed=true;runner.stop('TRELLIS app destroyed');download?.stop.abort(new DOMException('TRELLIS app destroyed','AbortError'));
    closing=runner.retire(null,[
      ()=>{work?.dispose();work=null;},
      ()=>{u2net?.dispose();u2net=u2netPackage=null;},
      ()=>owned&&foreground.dispose(),
      ()=>{if(watchGpuErrors)device.removeEventListener?.('uncapturederror',onGpuError);},
    ],[
      ()=>owned&&session.close(),
      ()=>{if(owned)device.destroy();},
    ]).then(()=>{if(fatal?.gpuRouteHeld)fatal=null;},error=>{
      closing=null;fatal=held(error);throw fatal;
    });
    return closing;
  }
  return Object.freeze({device,session,foreground,routeId,generate,load,
    // {totalBytes, cachedBytes, complete}: whether generating still means a download.
    weightStatus:async()=>await(await checkpoints()).status?.()??null,
    clearWeights:async()=>{await (await checkpoints()).clear?.();await (await import('../u2net/u2net-webgpu.js')).clearU2NetWeights();},
    pause:runner.pause,resume:runner.resume,stop:runner.stop,destroy,
    snapshot:()=>{const own=owned?'owned':'borrowed';return {...runner.snapshot(),destroyed,error:fatal?.message??null,gpuRouteHeld:Boolean(fatal?.gpuRouteHeld),
      ownership:{device:own,session:own,foreground:own}};}});
}
