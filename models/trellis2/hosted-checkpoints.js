// TRELLIS.2 weights from a static host: an index plus files of about 64 MB, in the order generation
// reads them. Any host that serves the folder works (Hugging Face by default, a mirror, a local server).
// Files are kept in the browser's Cache API, so the download happens once and later runs work offline.
// When the browser will not keep them, a run reads the same files from the network instead.
import {validateGenerationCheckpoints} from './generation-inputs.js';
import {readGenerationTensor} from './generation-storage.js';

// The published weights, pinned to one commit and one index. Spread it with another baseUrl for a mirror.
export const TRELLIS_HOSTED_WEIGHTS=Object.freeze({
  baseUrl:'https://huggingface.co/BasinShapers/trellis2-webgpu/resolve/d412a9c21107c7653a32d8cd3b963b8ec2ba80df/',
  indexFile:'trellis2-512.json',indexSha256:'2e0b07230b51c6fa2fbfe0fa0dfab56074298d6b12c2e82d1586a4dd257850d2'});
export const HOSTED_SCHEMA='trellis2.hosted-checkpoints.v1';
export const TRELLIS_WEIGHT_CACHE='trellis2-weights-v1';

const sha256=async bytes=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
// Cached by content, not address: a mirror or a new revision reuses files the browser already has.
const cacheKey=file=>`https://weights.kaminos.invalid/trellis2/${file.sha256}`;
const wait=(ms,signal)=>new Promise((resolve,reject)=>{
  const abort=()=>{clearTimeout(timer);reject(signal.reason);};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);
  signal?.addEventListener('abort',abort,{once:true});
});

// The index stores one short row per tensor; expand it to the package manifest the model admits.
// Row: [file, offset, stored bytes, shape, sha256 of the float32 values, encoding?, sha256 of the stored bytes?]
export function hostedManifest(index){
  if(index?.schema!==HOSTED_SCHEMA)throw TypeError('TRELLIS hosted weight index required');
  const {files,tensors,...head}=index,rows={};
  for(const [name,row] of Object.entries(tensors)){
    const [file,offset,bytes,shape,sha,encoding,storedSha]=row;
    if(!files[file]||!Number.isSafeInteger(offset)||offset<0||offset+bytes>files[file].byteLength)throw TypeError(`tensor lies outside its file: ${name}`);
    rows[name]={file:`${name}.f32`,shape,dtype:'float32',byteLength:encoding?bytes*2:bytes,sha256:sha,
      ...(encoding?{storage:{encoding,file:`${name}.${encoding}`,byteLength:bytes,sha256:storedSha}}:{})};
  }
  const manifest={...head,schema:'trellis2.generation-inputs.v0',status:'succeeded',modelCalls:0,tensors:rows};
  validateGenerationCheckpoints(manifest);
  return manifest;
}

// baseUrl: the folder holding the index. indexSha256 pins it. expand is for tests.
export async function createTrellisHostedCheckpoints({baseUrl,indexFile='trellis2-512.json',indexSha256=null,
  fetch=globalThis.fetch.bind(globalThis),cacheStorage=globalThis.caches,signal,concurrency=4,residentFiles=6,
  retryDelayMs=1000,attempts=5,expand=hostedManifest}={}){
  if(typeof baseUrl!=='string'||!baseUrl)throw TypeError('TRELLIS weight location required');
  const base=baseUrl.endsWith('/')?baseUrl:`${baseUrl}/`;
  const cache=await Promise.resolve(cacheStorage?.open?.(TRELLIS_WEIGHT_CACHE)).catch(()=>null)??null;
  let cacheError=cache?null:'This browser has no Cache API on this page';

  // A dropped connection is normal over 11 GB; a missing file or a refused request is not retried.
  async function request(file,{signal,onBytes=()=>{},byteLength=null,sha256:expected=null}){
    for(let attempt=1;;attempt++){
      let received=0;
      try{
        signal?.throwIfAborted();
        const response=await fetch(new URL(file,base).href,{signal});
        if(!response.ok)throw Object.assign(Error(`TRELLIS weights: ${file} returned HTTP ${response.status}`),{final:response.status<500&&response.status!==408&&response.status!==429});
        let bytes;
        if(byteLength!==null&&response.body?.getReader){
          bytes=new Uint8Array(byteLength);const reader=response.body.getReader();
          for(;;){const {done,value}=await reader.read();if(done)break;
            if(received+value.byteLength>byteLength){await reader.cancel();throw Error(`TRELLIS weights: ${file} is longer than the index says`);}
            bytes.set(value,received);received+=value.byteLength;onBytes(value.byteLength);}
          if(received!==byteLength)throw Error(`TRELLIS weights: ${file} stopped at ${received} of ${byteLength} bytes`);
        }else bytes=new Uint8Array(await response.arrayBuffer());
        if(expected&&await sha256(bytes)!==expected)throw Error(`TRELLIS weights: ${file} does not match its SHA-256`);
        return bytes;
      }catch(error){
        if(received)onBytes(-received);
        if(signal?.aborted)throw signal.reason;
        if(error.final||attempt>=attempts)throw error;
        await wait(retryDelayMs*2**(attempt-1),signal);
      }
    }
  }
  const put=async(file,bytes)=>{
    if(!cache||cacheError)return false;
    try{await cache.put(cacheKey(file),new Response(bytes,{headers:{'content-type':'application/octet-stream'}}));return true;}
    catch(error){cacheError=`${error.name}: ${error.message}`;return false;}
  };
  const cached=async file=>{
    const response=await cache?.match(cacheKey(file)).catch(()=>null);if(!response)return null;
    const blob=await response.blob();if(blob.size===file.byteLength)return blob;
    await cache.delete(cacheKey(file)).catch(()=>{});return null;
  };

  const pinned={sha256:indexSha256};
  let indexBytes=indexSha256?await cache?.match(cacheKey(pinned)).then(r=>r?.arrayBuffer()).catch(()=>null):null;
  if(!indexBytes||await sha256(indexBytes)!==indexSha256){
    indexBytes=await request(indexFile,{signal,sha256:indexSha256});
    if(indexSha256)await put(pinned,indexBytes);
  }
  const index=JSON.parse(new TextDecoder().decode(indexBytes)),manifest=expand(index),manifestSha256=await sha256(indexBytes);
  const totalBytes=index.files.reduce((n,f)=>n+f.byteLength,0);

  // Generation walks the files in order; a few stay open so neighbouring tensors share one read.
  const open=new Map();
  function fileBlob(i,signal){
    let pending=open.get(i);
    if(pending)open.delete(i);
    else{
      const file=index.files[i];
      pending=(async()=>await cached(file)??await (async()=>{
        const bytes=await request(file.file,{signal,byteLength:file.byteLength,sha256:file.sha256});await put(file,bytes);return new Blob([bytes]);})())();
      pending.catch(()=>{if(open.get(i)===pending)open.delete(i);});
    }
    open.set(i,pending);
    while(open.size>residentFiles)open.delete(open.keys().next().value);
    return pending;
  }
  async function fetchTensor(name,{signal}={}){
    const row=manifest.tensors[name];if(!row)throw Error(`TRELLIS checkpoint tensor missing: ${name}`);
    const [i,offset,length]=index.tensors[name];
    const read=()=>readGenerationTensor(row,{hash:sha256,fetchFile:async()=>{
      const blob=await fileBlob(i,signal);return {ok:true,arrayBuffer:()=>blob.slice(offset,offset+length).arrayBuffer()};}});
    try{return await read();}
    catch(error){
      // A damaged stored copy is replaced once from the host, never used.
      if(signal?.aborted||!/checkpoint storage|reconstructed checkpoint/.test(error.message))throw error;
      open.delete(i);await cache?.delete(cacheKey(index.files[i])).catch(()=>{});
      return read();
    }
  }
  async function status(){
    const have=await Promise.all(index.files.map(async f=>await cache?.match(cacheKey(f)).catch(()=>null)?f.byteLength:0));
    const cachedBytes=have.reduce((a,b)=>a+b,0);
    return {totalBytes,cachedBytes,complete:cachedBytes===totalBytes,cacheError};
  }
  // Fill the cache before generating. Files already here are skipped, so an interrupted download
  // resumes. Stops early, with complete:false, when the browser refuses to store more.
  async function download({signal,onProgress=()=>{}}={}){
    const before=await status(),missing=[];let doneBytes=before.cachedBytes;
    const report=()=>onProgress({doneBytes,totalBytes});report();
    for(const file of index.files)if(!await cache?.match(cacheKey(file)).catch(()=>null))missing.push(file);
    // One failed file stops the others.
    const stop=new AbortController(),linked=signal?AbortSignal.any([signal,stop.signal]):stop.signal;
    const worker=async()=>{
      while(missing.length&&!cacheError){
        const file=missing.shift();
        const bytes=await request(file.file,{signal:linked,byteLength:file.byteLength,sha256:file.sha256,onBytes:n=>{doneBytes+=n;report();}});
        await put(file,bytes);
      }
    };
    try{await Promise.all(Array.from({length:concurrency},()=>worker().catch(error=>{stop.abort(error);throw error;})));}
    catch(error){if(signal?.aborted)throw signal.reason;throw error;}
    return status();
  }
  // Entry by entry: deleting the whole cache would leave every open page writing to an orphan.
  async function clear(){open.clear();if(!cache)return;for(const file of [pinned,...index.files])await cache.delete(cacheKey(file));cacheError=null;}
  return Object.freeze({manifest,manifestSha256,totalBytes,fetchTensor,status,download,clear,source:{baseUrl:base,indexFile}});
}
