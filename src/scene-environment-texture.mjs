import {DataTexture,RGBAFormat,HalfFloatType,LinearSRGBColorSpace,LinearFilter} from '../lib/three.core.js';
// Decode original HDR bytes away from page input/scene construction. A failed
// worker leaves the loader's preview in place; never fall back to a UI decode.
export async function loadEnvironmentTexture(url,{fetch:fetchBytes=globalThis.fetch,createWorker=()=>new Worker(new URL('./scene-environment-decode.worker.bundle.mjs',import.meta.url),{type:'module'})}={}){
 const response=await fetchBytes(url);
 if(!response.ok)throw Error(`Environment HDR request failed (${response.status})`);
 const bytes=await response.arrayBuffer(),worker=createWorker();
 try {
  const image=await new Promise((resolve,reject)=>{
   worker.onmessage=({data})=>data?.error?reject(Error(data.error)):resolve(data);
   worker.onerror=error=>reject(Error(error.message||'Environment decoder worker failed'));
   worker.onmessageerror=()=>reject(Error('Environment decoder returned unreadable data'));
   worker.postMessage(bytes,[bytes]);
  });
  const {width,height,data}=image||{};
  if(!Number.isInteger(width)||width<=0||!Number.isInteger(height)||height<=0||!(data instanceof Uint16Array)||data.length!==width*height*4)throw Error('Invalid decoded environment HDR');
  const texture=new DataTexture(data,width,height,RGBAFormat,HalfFloatType);
  texture.colorSpace=LinearSRGBColorSpace;texture.minFilter=LinearFilter;texture.magFilter=LinearFilter;
  texture.generateMipmaps=false;texture.flipY=true;texture.needsUpdate=true;
  return texture;
 } finally {worker.terminate();}
}
