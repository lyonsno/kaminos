// One TRELLIS generation inside a run that already holds the GPU: checkpoints, model, surfels and
// the finished GLB. The caller owns the run, its release and when the buffers made here are freed:
// src/authoring-trellis-page.mjs runs it on the Kaminos page, trellis-app.js in any page.

export const trellisModelDeps=async()=>{
  const [inputs,generation,material,mesh]=await Promise.all([import('./generation-inputs.js'),import('./trellis-generation.js'),
    import('./trellis-material.js'),import('./trellis-mesh.js')]);
  return {loadGenerationInputs:inputs.loadGenerationInputs,createTrellisImageGenerationAdapter:generation.createTrellisImageGenerationAdapter,
    createTrellisAssetAdapter:material.createTrellisAssetAdapter,createTrellisMeshAdapter:mesh.createTrellisMeshAdapter};
};

// What can be refused before any download.
export function validateTrellisOptions({textureSize=1024,targetFaces=1,decoderActivationStorage,onPreview},device){
  if(!Number.isSafeInteger(textureSize)||textureSize<1||!Number.isSafeInteger(textureSize**2))
    throw TypeError('positive representable texture size required');
  if(!Number.isSafeInteger(targetFaces)||targetFaces<1)throw RangeError('positive targetFaces required');
  if(onPreview!==undefined&&typeof onPreview!=='function')throw TypeError('preview observer must be a function');
  if(decoderActivationStorage!==undefined&&!['f32','f16'].includes(decoderActivationStorage))throw TypeError('f32 or f16 decoder activation storage');
  if(decoderActivationStorage==='f16'&&device?.features?.has?.('shader-f16')===false)throw Error('f16 decoder activations need shader-f16 on the page device');
}
export function validateTrellisRun({pixelValues,finishing,finishMesh=true,runId,...options},device){
  validateTrellisOptions(options,device);
  if(!(pixelValues instanceof Float32Array)||pixelValues.length!==512*512*3)
    throw TypeError('TRELLIS needs the selected image as prepared 512x512 RGB pixels');
  if(typeof runId!=='string'||!runId.trim())throw TypeError('nonblank runId required');
  if(finishMesh&&(typeof finishing?.postprocessMesh!=='function'||typeof finishing?.unwrapMesh!=='function'))
    throw TypeError('TRELLIS page finishing needs mesh cleanup and UV providers');
}

// Hold the result until the run is released, then dispose(). produce() takes runModel, which runs the
// learned model in the caller's own admitted job and returns its fields.
export function createTrellisAssetRun({manifest:source,fetchTensor,pixelValues,highResolutionPixelValues,finishing,finishMesh=true,surfels:wantSurfels=true,textureSize=1024,
  decoderActivationStorage,onPhase=()=>{},onPreview,provenance={},deps:d}){
  const manifest=decoderActivationStorage?structuredClone(source):source;
  if(decoderActivationStorage)for(const role of ['shapeDecoder','textureDecoder'])manifest.models[role].config.activationStorage=decoderActivationStorage;
  let generation,asset;
  // Per phase: wall time, and GPU time from the kit's timestamp-query timer (the change in
  // its running total; timings resolve lazily, so the totals are settled before release).
  const phases=[],clock=()=>globalThis.performance.now();let profiled=null;
  const gpuTotal=()=>profiled?.profile?.gpuTiming?.totalGpuMs??null;
  const closePhase=()=>{const last=phases.at(-1);if(!last||last.endMs!==undefined)return;last.endMs=clock();last.gpuEnd=gpuTotal();};
  const timed=async event=>{
    if(event?.phase&&event.phase!==phases.at(-1)?.phase){closePhase();phases.push({phase:event.phase,modelRole:event.modelRole??null,startMs:clock(),gpuStart:gpuTotal()});}
    return onPhase(event);
  };
  async function produce(run,runModel){
  profiled=run.route?.runtime;let result;
  finishing?.postprocessMesh?.setExecutionContext?.({withCpu:(phase,work)=>run.withForeground(phase,work),withGpu:(phase,work)=>run.withGpuDuty(phase,work)});
  try{
    await timed({phase:'checkpoint-loading'});
    // CPU/network spans open a foreground window so scene frames run while they wait;
    // GPU work and readbacks keep the run's boundary admission.
    const inputs=await run.withForeground('trellis-checkpoint-loading',()=>d.loadGenerationInputs(manifest,fetchTensor,{pixelValues,highResolutionPixelValues}));
    generation=d.createTrellisImageGenerationAdapter({...inputs,route:run.route,onPhase:timed,
      ...(onPreview?{runId:run.runId,onPreview}:{})});
    const out=await runModel(invocation=>generation.run(invocation));
    provenance={...provenance,conditioningShapes:out.conditioningShapes};
    // Surfels come from the raw dual-grid mesh plus the decoded material, before any cleanup, while the
    // run still holds its tensors. A surfel failure is recorded; it never costs the mesh.
    const surfelInputs={runtime:run.route.runtime,out,withForeground:(p,w)=>run.withForeground(p,w),
      provenance:{...provenance,route:run.route.routeId,runId:run.runId}};
    if(!finishMesh){
      const meshConsumer=d.createTrellisMeshAdapter({runtime:run.route.runtime,decoded:out.geometry});
      try{
        await timed({phase:'post-model-mesh-extraction'});const raw=await meshConsumer.run();
        if(raw.status!=='surface')throw Error('learned geometry has no surface; no asset');
        const built=await buildRunSurfels({...surfelInputs,rawMesh:raw});
        if(built.surfels.status!=='built')throw Error(`surfels could not be built: ${built.surfels.error}`);
        result={glb:null,...built,route:run.route.routeId,conditioningShapes:out.conditioningShapes};
      }finally{meshConsumer.dispose?.();}
    }else{
    let surfels=null;
    asset=d.createTrellisAssetAdapter({runtime:run.route.runtime,geometry:out.geometry,material:out.material,textureSize,
      postprocessMesh:async mesh=>{
        const rawMesh=mesh?.vertices instanceof Float32Array&&mesh?.triangles instanceof Uint32Array?{vertices:mesh.vertices,triangles:mesh.triangles}:null;
        if(wantSurfels)surfels=await buildRunSurfels({...surfelInputs,rawMesh});
        return finishing.postprocessMesh.setExecutionContext?finishing.postprocessMesh(mesh):run.withForeground('trellis-mesh-cleanup',()=>finishing.postprocessMesh(mesh));},
      unwrapMesh:mesh=>run.withForeground('trellis-uv-unwrap',()=>finishing.unwrapMesh(mesh)),
      ...(finishing.bakeMaterial?{bakeMaterial:finishing.bakeMaterial}:{}),
      provenance:{input:'caller-prepared pixels',...provenance,route:run.route.routeId,modelIdentities:out.modelIdentities},
      onPhase:timed});
    let finished;
    try{finished=await asset.run();}catch(error){if(surfels&&error&&typeof error==='object')error.trellisSurfels={...surfels,route:run.route.routeId,runId:run.runId};throw error;}
    if(!(finished.glb?.byteLength>=12)||new DataView(finished.glb).getUint32(0,true)!==0x46546c67)throw Error('TRELLIS page run returned bytes that are not a GLB');
    result={glb:finished.glb,conditioningShapes:out.conditioningShapes,meshFinishing:finished.mesh?.metadata?.postprocess??null,uv:finished.mesh?.uvMetadata??null,material:finished.textures?.metadata??null,route:run.route.routeId,
      ...(!wantSurfels?{}:surfels??{surfelGlb:null,surfels:{status:'failed',error:'the asset consumer did not hand over the raw mesh'}})};
    }
    return result;
  }catch(error){
    // While the run still holds its tensors: what a decoder-only replay needs.
    if(generation&&error&&typeof error==='object')
      error.trellisCapture=await captureFailure(generation,run.route.runtime).catch(failure=>({captureError:failure.message}));
    throw error;
  }
  }
  // Settled before release: timings resolve lazily from buffers the route owns.
  async function timing(run){
    const gpu=await run.route?.runtime?.settleGpuTiming?.().catch(()=>null);
    closePhase();
    return {scheduling:run.scheduling?.()??{kind:'current-timer-zero-delay'},gpu:gpu?{...gpu}:run.route?.runtime?.profile?.gpuTiming??null,stages:stageSummary(run.route?.runtime?.profile),phases:phases.map(p=>({phase:p.phase,modelRole:p.modelRole,
      wallMs:Math.round(p.endMs-p.startMs),gpuMs:p.gpuStart==null?null:Math.round(((p===phases.at(-1)?gpu?.totalGpuMs??p.gpuEnd:p.gpuEnd)-p.gpuStart)*10)/10}))};
  }
  return {produce,timing,previewDelivery:()=>generation?.previewDelivery,
    dispose(){finishing?.postprocessMesh?.dispose?.();asset?.dispose();generation?.dispose();}};
}

// Kit profile stages grouped by name: resolved GPU time per stage, not running-total deltas.
export function stageSummary(profile){
  const out={};
  for(const stage of profile?.stages??[]){
    const row=out[stage.name]??={count:0,wallMs:0,gpuMs:0,yields:0};
    row.count++;row.wallMs+=stage.ms??0;if(stage.gpuStatus==='resolved')row.gpuMs+=stage.gpuMs??0;row.yields+=stage.metadata?.yields?.length??0;
  }
  for(const row of Object.values(out)){row.wallMs=Math.round(row.wallMs*10)/10;row.gpuMs=Math.round(row.gpuMs*10)/10;}
  return out;
}

async function captureFailure(generation,runtime){
  const context=generation.decoderFailureContext;
  const tensors={};
  const read=async(name,tensor)=>{if(!tensor?.shape)return;tensors[name]={shape:[...tensor.shape],dtype:tensor.dtype,bytes:await runtime.readTensor(tensor)};};
  if(context){
    await read('inputs.sample',context.inputs?.sample);await read('inputs.coordinates',context.inputs?.coordinates);
    for(const [i,guide] of (context.inputs?.guideSubdivisions??[]).entries())await read(`inputs.guideSubdivisions.${i}`,guide);
    await read('coordinates',context.coordinates);await read('features',context.features);await read('subdivisionLogits',context.subdivisionLogits);
  }
  const noise={};
  for(const [stage,n] of Object.entries(generation.noiseInputs??{}))noise[stage]={shape:[...n.shape],values:n.values,seed:n.seed??null,source:n.source??null};
  return {decoder:context?{mode:context.mode,operation:context.operation,level:context.level,rows:context.rows,resolution:context.resolution,
    plan:JSON.parse(JSON.stringify(context.plan??null)),error:{...context.error}}:null,tensors,noise,stages:stageSummary(runtime?.profile)};
}

async function buildRunSurfels({runtime,out,rawMesh,withForeground,provenance}){
  let levelInputs;
  try{
    if(!rawMesh)throw Error('the asset consumer did not hand over the raw mesh');
    // Retain reconstruction inputs independently of optional surfel support.
    // Copy the raw mesh before a cleanup worker can transfer its buffers away.
    const decode={vertices:rawMesh.vertices.slice(),triangles:rawMesh.triangles.slice()};
    const [mc,mf]=await Promise.all([out.material.coordinates,out.material.features].map(t=>runtime.readTensor(t)));
    levelInputs={decode,materialFields:{features:new Float32Array(mf),coordinates:new Int32Array(mc),resolution:out.material.resolution}};
    const gc=await runtime.readTensor(out.geometry.coordinates);
    decode.coordinates=new Int32Array(gc);
    const {buildSurfelField,encodeSurfelGLB}=await import('../../src/trellis-surfels.mjs');
    return await withForeground('trellis-surfels',()=>{
      const field=buildSurfelField({...rawMesh,geometryCoordinates:new Int32Array(gc),
        material:{coordinates:new Int32Array(mc),features:new Float32Array(mf),resolution:out.material.resolution}});
      const surfelGlb=encodeSurfelGLB(field,{provenance});

      return {surfelGlb,surfels:{status:'built',count:field.count,bytes:surfelGlb.byteLength,resolution:field.resolution},levelInputs};
    });
  }catch(error){return {surfelGlb:null,surfels:{status:'failed',error:String(error?.message||error)},...(levelInputs?{levelInputs}:{})};}
}
