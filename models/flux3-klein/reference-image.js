import {createCooperativeYield} from '../../webgpu-inference-kit/src/inference-runtime.js';

// The pinned diffusers Flux3ImageProcessor keeps each reference's own resolution,
// scales only above 4096² pixels, then center-crops to the 16-pixel latent grid.
// Browser resampling uses Canvas high quality; transparent inputs get a white
// background explicitly, matching the images presented to the operator.
export function referenceImageGeometry(sourceWidth,sourceHeight,{maxArea=4096*4096}={}){
 if(!Number.isInteger(sourceWidth)||!Number.isInteger(sourceHeight)||Math.min(sourceWidth,sourceHeight)<16)throw Error('Reference image must be at least 16 pixels on each side');
 const scale=Math.min(1,Math.sqrt(maxArea/(sourceWidth*sourceHeight)));
 const resizedWidth=Math.floor(sourceWidth*scale),resizedHeight=Math.floor(sourceHeight*scale);
 const width=Math.floor(resizedWidth/16)*16,height=Math.floor(resizedHeight/16)*16;
 if(!width||!height)throw Error('Reference image becomes smaller than the 16-pixel grid');
 return {sourceWidth,sourceHeight,resizedWidth,resizedHeight,left:Math.floor((resizedWidth-width)/2),top:Math.floor((resizedHeight-height)/2),width,height};
}
export function referenceRgb(rgba){
 const out=new Float32Array(rgba.length/4*3);
 for(let p=0;p<rgba.length/4;p++)for(let c=0;c<3;c++){const a=rgba[p*4+3]/255;out[p*3+c]=(rgba[p*4+c]*a+255*(1-a))/127.5-1;}
 return out;
}
export async function referenceRgbCooperative(rgba,{width,signal,targetDutyMs=12,now=()=>performance.now(),yieldToBrowser=createCooperativeYield()}={}){
 signal?.throwIfAborted();
 if(!Number.isInteger(width)||width<=0||rgba.length%(width*4)!==0)throw Error('Reference pixels must contain complete RGBA rows');
 if(!Number.isFinite(targetDutyMs)||targetDutyMs<=0)throw Error('Reference targetDutyMs must be finite and positive');
 const out=new Float32Array(rgba.length/4*3),height=rgba.length/(width*4);let started=now();
 for(let y=0;y<height;y++){
  signal?.throwIfAborted();
  for(let p=y*width;p<(y+1)*width;p++)for(let c=0;c<3;c++){const a=rgba[p*4+3]/255;out[p*3+c]=(rgba[p*4+c]*a+255*(1-a))/127.5-1;}
  if(y+1<height&&now()-started>=targetDutyMs){
   await yieldToBrowser({reason:'reference-rgb',metadata:{rows:y+1,height}});
   signal?.throwIfAborted();started=now();
  }
 }
 return out;
}
export function referenceImageSource(entry){
 if(entry?.kind!=='image'||entry?.visibility?.status==='withheld')throw Error('Choose an available source image for reference conditioning');
 return entry.source||`/api/read?${new URLSearchParams({root:entry.root_id||entry.root,path:entry.path})}`;
}
export async function readReferenceImage(entry,{signal,maxArea,targetDutyMs,now,yieldToBrowser}={}){
 signal?.throwIfAborted();
 const source=referenceImageSource(entry);
 const response=await fetch(source,{signal});if(!response.ok)throw Error(`Reference image: ${response.status}`);
 const blob=await response.blob();signal?.throwIfAborted();
 const bytes=await blob.arrayBuffer();signal?.throwIfAborted();
 const sha256=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
 signal?.throwIfAborted();
 const bitmap=await createImageBitmap(blob);let canvas;
 try{
  signal?.throwIfAborted();
  const geometry=referenceImageGeometry(bitmap.width,bitmap.height,{maxArea}),{width,height,resizedWidth,resizedHeight,left,top}=geometry;
  canvas=new OffscreenCanvas(width,height);const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white';ctx.fillRect(0,0,width,height);ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(bitmap,-left,-top,resizedWidth,resizedHeight);signal?.throwIfAborted();
  const rgb=await referenceRgbCooperative(ctx.getImageData(0,0,width,height).data,{width,signal,targetDutyMs,now,yieldToBrowser});
  return {width,height,rgb,provenance:{source,name:entry.name,sha256,geometry,alphaBackground:'white',resize:'canvas-high-quality'}};
 }finally{bitmap.close();if(canvas){canvas.width=1;canvas.height=1;}}
}
