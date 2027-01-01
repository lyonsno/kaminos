// A selected image becomes TRELLIS input in the page, with no server step: decoded RGBA with
// real alpha goes straight to the alpha preparation; an opaque photo is first segmented by
// browser U2Net (models/u2net). Decoding copies native pixels, as the alpha preparation does.
const at=(data,offset,text)=>[...text].every((c,i)=>data[offset+i]===c.charCodeAt(0));
const imageType=data=>at(data,0,'\x89PNG\r\n\x1a\n')?'image/png':at(data,0,'\xff\xd8\xff')?'image/jpeg':
  at(data,0,'RIFF')&&at(data,8,'WEBP')?'image/webp':at(data,4,'ftypavif')||at(data,4,'ftypavis')?'image/avif':at(data,0,'GIF8')?'image/gif':null;

// Decoding needs no GPU, so a caller may do it before taking one.
export async function decodeImageForTrellis({bytes,type,ImageDecoderClass=globalThis.ImageDecoder}){
  if(typeof ImageDecoderClass!=='function')throw Error('ImageDecoder is unavailable; no Canvas pixel fallback');
  const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
  type||=imageType(data);
  if(!type)throw Error('image MIME type is required');
  const decoder=new ImageDecoderClass({type,data,colorSpaceConversion:'none',preferAnimation:false});
  let rgba,width,height,nativeFormat;
  try{
    const decoded=await decoder.decode({frameIndex:0,completeFramesOnly:true});const frame=decoded.image;
    if(!decoded.complete||!frame)throw Error('incomplete decoded image');
    nativeFormat=frame.format;width=frame.codedWidth;height=frame.codedHeight;rgba=new Uint8Array(width*height*4);
    const layout=[{offset:0,stride:width*4}];
    if(['RGBA','BGRA','RGBX','BGRX'].includes(nativeFormat)){
      // Packed: copy native bytes, reorder channels only; X formats carry no alpha.
      await frame.copyTo(rgba,{layout});
      if(nativeFormat[0]==='B')for(let i=0;i<rgba.length;i+=4){const b=rgba[i];rgba[i]=rgba[i+2];rgba[i+2]=b;}
      if(nativeFormat.endsWith('X'))for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
    }else{
      // Planar YUV (a JPEG decodes as I420): the decoder converts to sRGB RGBA. Only the formats
      // with an A plane carry alpha; the rest are opaque. (Chrome decodes transparent WebP as BGRA.)
      await frame.copyTo(rgba,{layout,format:'RGBA',colorSpace:'srgb'});
      if(!/^I4\d\dA/.test(nativeFormat))for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
    }
    frame.close();
  }finally{decoder.close();}
  let hasAlpha=false;for(let i=3;i<rgba.length;i+=4)if(rgba[i]!==255){hasAlpha=true;break;}
  return {rgba,width,height,nativeFormat,hasAlpha};
}

export async function prepareImageForTrellis({bytes,type,decoded,signal,ImageDecoderClass=globalThis.ImageDecoder,
  prepareTrellisAlphaRgba,removeForegroundU2Net,runner,highResolution=false}){
  let {rgba,width,height,nativeFormat,hasAlpha}=decoded??await decodeImageForTrellis({bytes,type,ImageDecoderClass});
  if(signal?.aborted)throw signal.reason;
  let segmentation=null;
  if(!hasAlpha){
    const cut=await removeForegroundU2Net({pixels:rgba,width,height,channels:4,runner:await runner(),signal});
    segmentation=cut.provenance;rgba=cut.rgba;width=cut.width;height=cut.height;
  }
  const prepared=await prepareTrellisAlphaRgba({pixels:rgba,width,height,signal,highResolution});
  // The cutout itself is returned so the caller can keep and show the input it actually used.
  return {...prepared,cutout:hasAlpha?null:{rgba,width,height},provenance:{route:hasAlpha?'input-alpha':'browser-u2net',decoder:{nativeFormat,converted:!['RGBA','BGRA','RGBX','BGRX'].includes(nativeFormat)},segmentation,preparation:prepared.provenance}};
}
