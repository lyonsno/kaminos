// Replaceable BFL prompt/ordered-reference -> editable text operation.
// This adapter owns Transformers.js tensors; callers receive text and provenance.
import {prepareReference} from './reference-policy.mjs';
import {installTextRopeCompatibility} from './text-rope-compat.mjs';
export const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0';
export const BFL_SOURCE_REVISION = '3f3edb52b2c55de0d49feab28598b68f7f8e4830';

export function visionPositions(grid, side=48, merge=2) {
  const [t,h,w]=grid.map(Number);
  if(t!==1) throw Error('Encode one image at a time.');
  if(![h,w].every(v=>Number.isInteger(v)&&v>0&&v%merge===0)) throw Error('Image grid must respect spatial merge blocks.');
  const n=h*w, positionIds=new BigInt64Array(n*2), interpIndices=new BigInt64Array(n*4), interpWeights=new Float32Array(n*4);
  for(let i=0;i<n;i++){
    const row=Math.floor(i/(merge*merge*(w/merge)))*merge+Math.floor(i/merge)%merge;
    const col=(Math.floor(i/(merge*merge))%(w/merge))*merge+i%merge;
    positionIds[i*2]=BigInt(row);positionIds[i*2+1]=BigInt(col);
    // Canonical bilinear, align_corners=True learned-position interpolation.
    const y=Math.fround(Math.fround(row*(side-1))/Math.max(1,h-1)), x=Math.fround(Math.fround(col*(side-1))/Math.max(1,w-1));
    const loY=Math.floor(y),loX=Math.floor(x),hiY=Math.min(side-1,loY+1),hiX=Math.min(side-1,loX+1);
    const dy=y-loY,dx=x-loX;
    interpIndices.set([BigInt(loY*side+loX),BigInt(loY*side+hiX),BigInt(hiY*side+loX),BigInt(hiY*side+hiX)],i*4);
    interpWeights.set([(1-dy)*(1-dx),(1-dy)*dx,dy*(1-dx),dy*dx],i*4);
  }
  return {positionIds,interpIndices,interpWeights};
}
export function penalizeGenerated(ids,promptLength,logits,penalty){
  for(const id of new Set(ids.slice(promptLength))) logits[Number(id)]-=penalty;
}
export function helperMessages(prompt,referenceCount,systems,task='expand'){
  if(task==='describe'){
    if(referenceCount!==1)throw Error('Image description requires exactly one image.');
    return [{role:'system',content:'You are a helpful assistant.'},{role:'user',content:[{type:'image'},{type:'text',text:'Describe what is visibly present in this image as a standalone image-generation prompt. Include the main subjects, their shape, color and material, their arrangement, the background, lighting, camera view and visual style. Describe only visible details; do not invent hidden features, actions, objects or a story. Return only the prompt, without an introduction or editing instructions.'}]}];
  }
  if(task!=='expand')throw Error('Unknown prompt helper task.');
  if(!Number.isInteger(referenceCount)||referenceCount<0||referenceCount>10) throw Error('BFL accepts up to 10 ordered reference images.');
  if(!prompt.trim()) throw Error('Enter an image request.');
  const mode=referenceCount?'i2i':'t2i';
  const content=referenceCount?[...Array.from({length:referenceCount},()=>({type:'image'})),{type:'text',text:`Reference images follow in order (the first image, the second image, ...).\nUser request: ${prompt}\nOutput the caption.`}]:prompt;
  return [{role:'system',content:systems[mode]},{role:'user',content}];
}

export async function createBrowserPromptHelper({modelUrl,onProgress=()=>{},runtimeUrl=TRANSFORMERS_URL}={}){
  if(!modelUrl) throw Error('A BFL ONNX model package URL is required.');
  const base=new URL(modelUrl,globalThis.location?.href).href.replace(/\/$/,'');
  if(new URL(base).origin!==globalThis.location.origin)throw Error('Mount the local conversion package on the page origin for this browser trial.');
  // Transformers.js4.2 resolves same-origin packages as paths. Its hub loader
  // deliberately skips direct HTTP URLs, then rejects them as invalid HF IDs.
  const packagePath=new URL(base).pathname;
  const setupStarted=performance.now(),files=new Map();
  const report=event=>onProgress({...event,timestampMs:Date.now()});
  report({phase:'provenance'});
  const response=await fetch(base+'/provenance.json');
  if(!response.ok) throw Error(`Model provenance HTTP ${response.status}`);
  const provenance=await response.json();
  if(provenance.status!=='complete'||!provenance.source?.endsWith(BFL_SOURCE_REVISION)) throw Error('Package does not identify the exact completed BFL conversion.');
  report({phase:'system-prompts'});
  const systemsResponse=await fetch(base+'/system_prompts.json');
  if(!systemsResponse.ok) throw Error(`BFL prompts HTTP ${systemsResponse.status}`);
  const systems=await systemsResponse.json();
  if(!systems.t2i||!systems.i2i) throw Error('BFL system prompts are incomplete.');
  report({phase:'runtime'});
  const tf=await import(runtimeUrl);
  // Observe the bodies the pinned loader actually consumes. Its optional
  // progress_callback triggers extra metadata GETs with unread bodies; avoid it.
  // The pinned loader consumes arrayBuffer(). Fill its destination directly;
  // avoid a second Response/stream assembly for multi-gigabyte weight files.
  const withLoadProgress=async action=>{
    const previous=tf.env.fetch,fetchFile=previous??globalThis.fetch;
    const observed=async(input,options)=>{
      const url=new URL(input instanceof Request?input.url:input,base+'/');
      const response=await fetchFile(input,options);
      if(!url.href.startsWith(base+'/')||!response.ok||!response.body||options?.method==='HEAD')return response;
      const file=decodeURIComponent(url.pathname.slice(new URL(base).pathname.length+1));
      const length=response.headers.get('content-length'),encoding=response.headers.get('content-encoding');
      const totalBytes=length!==null&&(!encoding||encoding==='identity')&&Number.isFinite(Number(length))?Number(length):null;
      const row={file,loadedBytes:0,totalBytes,status:'downloading'};files.set(file,row);
      let lastReport=-Infinity;
      const update=force=>{const now=performance.now();if(force||now-lastReport>=100){lastReport=now;report({phase:'model-file',...row});}};
      update(true);
      Object.defineProperty(response,'arrayBuffer',{configurable:true,writable:true,value:async()=>{
        if(response.bodyUsed||response.body.locked)throw new TypeError('The model response body has already been consumed.');
        const reader=response.body.getReader();
        try{
          // Known file lengths get one destination allocation and one chunk copy.
          // Unknown-length responses retain all chunks until their size is known.
          const target=totalBytes===null?null:new Uint8Array(totalBytes),chunks=[];
          for(;;){
            const {done,value}=await reader.read();if(done)break;
            const offset=row.loadedBytes;row.loadedBytes+=value.byteLength;
            if(target){
              if(row.loadedBytes>totalBytes)throw Error(`Incomplete model file ${file}: ${row.loadedBytes}/${totalBytes} bytes`);
              target.set(value,offset);
            }else chunks.push(value.slice());
            update(false);
          }
          if(totalBytes!==null&&row.loadedBytes!==totalBytes)throw Error(`Incomplete model file ${file}: ${row.loadedBytes}/${totalBytes} bytes`);
          let data=target;
          if(!data){data=new Uint8Array(row.loadedBytes);let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}}
          row.status='downloaded';update(true);return data.buffer;
        }catch(error){
          row.status='failed';update(true);await reader.cancel(error).catch(()=>{});throw error;
        }finally{reader.releaseLock();}
      }});
      return response;
    };
    tf.env.fetch=observed;try{return await action();}finally{if(tf.env.fetch===observed)tf.env.fetch=previous;}
  };
  // The route explicitly requests WebGPU; do not turn an unsupported model into
  // a successful result from another backend. Disable duplicate browser disk cache
  // for the local conversion trial; deployment can opt into a published asset cache.
  tf.env.useBrowserCache=false;
  tf.env.allowLocalModels=true;
  report({phase:'processor'});
  const processor=await withLoadProgress(()=>tf.AutoProcessor.from_pretrained(packagePath));
  if(!processor.tokenizer)throw Error('The browser package must identify Qwen3VLProcessor, including its tokenizer.');
  report({phase:'template'});
  const templateResponse=await fetch(base+'/chat_template.jinja');
  if(!templateResponse.ok)throw Error(`BFL chat template HTTP ${templateResponse.status}`);
  processor.chat_template=await templateResponse.text();
  if(!processor.chat_template.trim())throw Error('The BFL chat template is empty.');
  const setupMs=performance.now()-setupStarted;
  let model=null,busy=false,visionMs=0,currentPromptTokens=0;
  async function load(){
    if(model)return;
    report({phase:'model'});
    let candidate;
    try{
      candidate=await withLoadProgress(()=>tf.Qwen3_5ForConditionalGeneration.from_pretrained(packagePath,{
      device:'webgpu',dtype:{embed_tokens:'q4f16',vision_encoder:'fp16',decoder_model_merged:'q4f16'},
      }));
    for(const [name,session] of Object.entries(candidate.sessions)){
      if(session.config?.device!=='webgpu')throw Error(`${name} did not select the WebGPU session.`);
    }
    installTextRopeCompatibility(candidate);
    // The exported single-image graph takes source-equivalent position inputs.
    candidate.encode_image=async({pixel_values,image_grid_thw})=>{
      const grids=image_grid_thw.tolist(),features=[];
      const visionStarted=performance.now();report({phase:'vision',imageCount:grids.length,patches:pixel_values.dims[0]});
      let offset=0;
      for(const grid of grids){
        const count=Number(grid[0])*Number(grid[1])*Number(grid[2]);
        const p=visionPositions(grid),pixels=pixel_values.slice([offset,offset+count],null);
        const feeds={pixel_values:pixels,
          position_ids:new tf.Tensor('int64',p.positionIds,[count,2]),
          interp_indices:new tf.Tensor('int64',p.interpIndices,[count,4]),
          interp_weights:new tf.Tensor('float32',p.interpWeights,[count,4])};
        try{features.push(await candidate._encode_input('vision_encoder',feeds,'image_features'));}
        finally{for(const t of Object.values(feeds))t.dispose();}
        offset+=count;
      }
      if(offset!==pixel_values.dims[0])throw Error('Reference grid does not account for all image patches.');
      visionMs+=performance.now()-visionStarted;report({phase:'prefill',promptTokens:currentPromptTokens});
      if(features.length===1)return features[0];
      const merged=tf.cat(features,0);for(const f of features)f.dispose();return merged;
    };
      model=candidate;report({phase:'model-ready'});
    }catch(error){await candidate?.dispose();throw error;}
  }
  return {
    backend:'transformers.js/onnx-webgpu',modelRevision:BFL_SOURCE_REVISION,
    async expand({prompt,images=[],task='expand',signal,onText=()=>{}}){
      if(busy)throw Error('The prompt helper is already generating.');
      busy=true;const started=performance.now();let output=null,inputs=null,stopping=null;
      visionMs=0;let firstTokenAt=null,generatedTokens=0,lastTokenReport=-Infinity;
      try{
        const messages=helperMessages(prompt,images.length,systems,task);
        if(signal?.aborted)throw signal.reason??Error('Prompt expansion cancelled.');
        const text=processor.apply_chat_template(messages,{add_generation_prompt:true,enable_thinking:false});
        report({phase:'reference',referenceCount:images.length});
        const preparationStarted=performance.now();
        const raw=await Promise.all(images.map(async image=>prepareReference(
          image instanceof tf.RawImage?image:await tf.RawImage.read(image),images.length,tf.RawImage)));
        // Original attachment order survives preparation and vision concatenation.
        report({phase:'tokenize'});
        inputs=await processor(text,raw.length?raw:undefined,{padding:false,truncation:false});
        const promptLength=inputs.input_ids.dims[1];currentPromptTokens=promptLength;
        const preparationMs=performance.now()-preparationStarted;
        if(signal?.aborted)throw signal.reason??Error('Prompt expansion cancelled.');
        const modelReused=!!model,loadStarted=performance.now();await load();
        const modelLoadMs=performance.now()-loadStarted;
        if(signal?.aborted)throw signal.reason??Error('Prompt expansion cancelled.');
        class GeneratedPresence extends tf.LogitsProcessor{
          _call(ids,logits){
            const vocab=logits.dims.at(-1);
            ids.forEach((row,i)=>penalizeGenerated(row,promptLength,logits.data.subarray(i*vocab,(i+1)*vocab),images.length?0:1.5));
            return logits;
          }
        }
        stopping=new tf.InterruptableStoppingCriteria();
        const abort=()=>stopping.interrupt();signal?.addEventListener('abort',abort,{once:true});
        if(signal?.aborted)abort();
        const generationStarted=performance.now();
        report({phase:'prefill',promptTokens:promptLength});
        let streamed='';
        try{
          output=await model.generate({...inputs,do_sample:false,max_new_tokens:3584,
            eos_token_id:[248046,248044],logits_processor:[new GeneratedPresence()],
            stopping_criteria:[stopping],return_dict_in_generate:true,
            streamer:new tf.TextStreamer(processor.tokenizer,{skip_prompt:true,skip_special_tokens:true,
              token_callback_function:tokens=>{
                const now=performance.now();firstTokenAt??=now;generatedTokens+=tokens.length;
                if(generatedTokens===tokens.length||now-lastTokenReport>=100){lastTokenReport=now;report({phase:'decoding',generatedTokens});}
              },
              callback_function:part=>{streamed+=part;onText(streamed);}})});
        }finally{signal?.removeEventListener('abort',abort);}
        const ids=output.sequences.tolist()[0].slice(promptLength);
        const expanded=processor.tokenizer.decode(ids,{skip_special_tokens:true}).trim();
        if(signal?.aborted)throw signal.reason??Error('Prompt expansion cancelled.');
        if(!expanded)throw Error('The prompt helper returned empty output.');
        const last=Number(ids.at(-1)),stopReason=[248046,248044].includes(last)?'eos':'output-limit';
        const finished=performance.now();
        report({phase:'decoded',generatedTokens:ids.length});
        return {task,modelReused,text:expanded,
          timings:{setupMs,preparationMs,modelLoadMs,visionMs,prefillMs:firstTokenAt===null?null:Math.max(0,firstTokenAt-generationStarted-visionMs),decodeMs:firstTokenAt===null?null:finished-firstTokenAt,firstTokenMs:firstTokenAt===null?null:firstTokenAt-started},
          timingScope:'Wall time; prefill is generate-to-first-token excluding separately measured vision; setup is helper creation, reused on resident requests.',
          loading:{files:Array.from(files.values(),row=>({...row}))},stopReason,partial:stopReason!=='eos',promptTokens:promptLength,generatedTokens:ids.length,
          generationMs:performance.now()-generationStarted,totalMs:performance.now()-started,
          backend:'transformers.js/onnx-webgpu',modelRevision:BFL_SOURCE_REVISION,modelUrl:base,referenceCount:images.length,
          runtimeCompatibility:['Transformers.js4.2 text-only continuation delta'],
          referencePreparation:{sizes:raw.map(image=>[image.width,image.height]),resizer:'browser-canvas',jpegQuality:.92,whiteBackdrop:true},
          sessions:Object.fromEntries(Object.entries(model.sessions).map(([name,s])=>[name,{...s.config,inputNames:s.inputNames,outputNames:s.outputNames}]))};
      }finally{
        if(output?.past_key_values)for(const t of Object.values(output.past_key_values))t?.dispose?.();
        output?.sequences?.dispose?.();
        if(inputs)for(const t of Object.values(inputs))t?.dispose?.();
        busy=false;
      }
    },
    async dispose(){if(busy)throw Error('Cancel the active request before disposing the prompt helper.');await model?.dispose();model=null;},
  };
}
