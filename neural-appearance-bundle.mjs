import {readNeuralAppearanceDecoder} from './neural-appearance.mjs';

// The decoder retains the author's model.json layout. This small extension
// transports linear latent texels without a browser multi-channel EXR decoder.
function checkGuideValue(x,y,r,f){
 if(![x,y,r,f].every(Number.isFinite)||Math.abs(x)>1.5||Math.abs(y)>1.5||r<.14||r>1||f<0||f>Math.fround(.1))throw Error('Invalid specular guide value');
}
export function readNeuralAppearanceBundle(raw){
 if(typeof raw==='string')raw=JSON.parse(raw);
 const decoder=readNeuralAppearanceDecoder(raw),meta=raw?.kaminos;
 if(meta?.schema!=='kaminos.neural-appearance.bundle.v1')throw Error('Neural appearance spatial bundle metadata required');
 if(meta.response!=='projected-bsdf')throw Error('Unsupported neural appearance response convention');
 if(meta.filtering!=='nearest-authored-texel-mip')throw Error('Unsupported neural appearance filtering policy');
 if(!Array.isArray(meta.levels)||!meta.levels.length)throw Error('Authored latent levels required');
 const levels=meta.levels.map(level=>{
  if(!Number.isSafeInteger(level.width)||level.width<1||!Number.isSafeInteger(level.height)||level.height<1)throw Error('Invalid latent level dimension');
  if(typeof level.url!=='string'||!level.url)throw Error('Latent payload URL required');
  if(typeof level.sha256!=='string'||! /^[a-f0-9]{64}$/.test(level.sha256))throw Error('Latent payload SHA256 required');
  const byteLength=level.width*level.height*decoder.numLatents*4;
  if(!Number.isSafeInteger(byteLength))throw Error('Latent level dimension exceeds addressable payload');
  return {...level,byteLength};
 });
 let specularGuide;
 const guide=meta.specularGuide;
 if(guide!==undefined){
  if(guide?.schema!=='kaminos.specular-guide.v1'||!Array.isArray(guide.levels)||!Array.isArray(guide.flat)||
    guide.levels.length!==levels.length||guide.flat.length!==levels.length||
    (guide.mode!==undefined&&!['fitted','flat','height'].includes(guide.mode)))throw Error('Invalid specular guide layout');
  specularGuide={mode:guide.mode??'fitted',flat:structuredClone(guide.flat),levels:guide.levels.map((g,i)=>{
   const {width,height}=levels[i],v=guide.flat[i];
   if(!Array.isArray(v)||v.length!==4||v[0]!==0||v[1]!==0)throw Error('Invalid flat guide');
   checkGuideValue(...v);
   if(typeof g?.url!=='string'||!g.url||typeof g.sha256!=='string'||! /^[a-f0-9]{64}$/.test(g.sha256))throw Error('Invalid guide payload reference');
   return {url:g.url,sha256:g.sha256,width,height,byteLength:width*height*16};
  })};
  if(guide.mode==='height'){
   const d=guide.depth,{width,height}=levels[0];
   if(d?.encoding!=='reference-minus-hit-in-tiles-f32le'||typeof d.url!=='string'||!d.url||
      typeof d.sha256!=='string'||! /^[a-f0-9]{64}$/.test(d.sha256))throw Error('Invalid guide depth reference');
   specularGuide.depth={url:d.url,sha256:d.sha256,encoding:d.encoding,width,height,byteLength:width*height*4};
  }else if(guide.depth!==undefined)throw Error('Guide depth requires height mode');
 }
 return {decoder,levels,specularGuide,response:meta.response,filtering:meta.filtering,provenance:structuredClone(meta.provenance??null)};
}
const digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
export async function loadNeuralAppearanceBundle(url,{sha256,fetcher=fetch}={}){
 if(! /^[a-f0-9]{64}$/.test(sha256??''))throw Error('Checkpoint SHA256 required');
 const response=await fetcher(url);if(!response.ok)throw Error(`Neural appearance checkpoint HTTP ${response.status}`);
 const bytes=await response.arrayBuffer();if(await digest(bytes)!==sha256)throw Error('Neural appearance checkpoint digest mismatch');
 const raw=JSON.parse(new TextDecoder().decode(bytes)),bundle=readNeuralAppearanceBundle(raw);
 const base=new URL(url,globalThis.location?.href??'http://localhost/');
 const companionURL=relative=>{
  if(base.pathname==='/api/read'&&base.searchParams.has('path')&&! /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(relative)){
   const result=new URL(base),file=new URL(relative,new URL(base.searchParams.get('path'),'https://bundle.invalid/'));
   result.searchParams.set('path',decodeURIComponent(file.pathname.slice(1)));return result.href;
  }
  return new URL(relative,base).href;
 };
 const load=async(level,label)=>{
  const response=await fetcher(companionURL(level.url));if(!response.ok)throw Error(`${label} payload HTTP ${response.status}`);
  const bytes=await response.arrayBuffer();if(bytes.byteLength!==level.byteLength)throw Error(label+' payload byte count mismatch');
  if(await digest(bytes)!==level.sha256)throw Error(label+' payload digest mismatch');
  const view=new DataView(bytes),data=new Float32Array(bytes.byteLength/4);
  for(let i=0;i<data.length;i++){data[i]=view.getFloat32(i*4,true);if(!Number.isFinite(data[i]))throw Error('Nonfinite '+label+' payload');}
  if(label==='guide')for(let i=0;i<data.length;i+=4)checkGuideValue(data[i],data[i+1],data[i+2],data[i+3]);
  return {...level,data};
 };
 const g=bundle.specularGuide;
 const [levels,guideLevels,depth]=await Promise.all([
  Promise.all(bundle.levels.map(l=>load(l,'latent'))),
  g&&Promise.all(g.levels.map(l=>load(l,'guide'))),
  g?.depth&&load(g.depth,'guide depth')
 ]);
 if(depth?.data.some(x=>x<0))throw Error('Negative guide depth');
 return {...bundle,levels,specularGuide:g&&{...g,levels:guideLevels,...(depth&&{depth})},source:{url,sha256},checkpoint:raw};
}
