import {DataTexture,RedFormat,FloatType,HalfFloatType,DataUtils,RepeatWrapping,LinearFilter,PlaneGeometry,SphereGeometry} from './lib/three.core.js';
import {loadNeuralAppearanceBundle} from './neural-appearance-bundle.mjs';

// Light travel is measured relative to the central shared-lamp query.
// The displayed plane has V down, so the material's -Y points up in world space.
export function lampVector(angle) {
  if(!Number.isFinite(angle)||Math.abs(angle)>20)throw Error('Lamp angle outside ±20°');
  const a=Math.asin(.5/Math.sqrt(.91))+angle*Math.PI/180;
  return [-Math.sqrt(.91)*Math.sin(a),.3,Math.sqrt(.91)*Math.cos(a)];
}

function file(item) {
  return typeof item?.url==='string' && /^\/(?!\/)/.test(item.url) && /^[a-f0-9]{64}$/.test(item.sha256);
}
export function validateStudy(study) {
  const samples=study?.samples;
  if(study?.schema!=='kaminos.grist-light.v1'||!Array.isArray(samples)||!file(study.depth)||
     samples.some(s=>!file(s)||![s.id,s.label,s.note,s.job].every(t=>typeof t==='string'&&t.trim())||!Number.isSafeInteger(s.size)||s.size<=0)||
     ['id','sha256'].some(key=>new Set(samples.map(s=>s[key])).size!==samples.length)||
     ![study.a,study.b].every(id=>samples.some(s=>s.id===id))||study.a===study.b)throw Error('Invalid Grist comparison or missing checkpoint');
  return study;
}
export function validateChoice(sample,bundle,depth) {
  const p=bundle.provenance,level=bundle.levels[0];
  if(bundle.source.sha256!==sample.sha256 || p?.study!==sample.id || p.job!==sample.job ||
    bundle.levels.length!==1 || level.width!==sample.size || level.height!==sample.size ||
    (p.directDepth!==null && p.directDepth!==depth.sha256))throw Error('Mismatched Grist checkpoint, grid or height map');
  if (p.grain!==undefined) {
    const {cell,angles,trace,fit,taught}=p.grain??{};
    const curve=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(x=>Number.isFinite(x)&&x>=0);
    if (!Array.isArray(cell)||cell.length!==2||cell[0]!==42||cell[1]!==25||
        !Array.isArray(angles)||angles.length!==21||angles.some((v,i)=>v!==2*i-20)||
        !curve(trace,21)||!curve(fit,21)||(taught!==undefined&&!curve(taught,5)))throw Error('Invalid frontal grain profile');
  }
  return p.directDepth!==null;
}
export async function loadStudy(url) {
  const response=await fetch(url,{cache:'no-store'});
  if(!response.ok)throw Error('Grist study unavailable at '+url);
  const {samples,depth,a,b}=validateStudy(await response.json());
  const file=await fetch(depth.url);
  if(!file.ok)throw Error('Grist height image unavailable');
  const raw=await file.arrayBuffer();
  const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',raw))].map(n=>n.toString(16).padStart(2,'0')).join('');
  const data=new Float32Array(raw);
  if(hash!==depth.sha256||data.length!==64*64||data.some(x=>!Number.isFinite(x)||x<0))throw Error('Grist depth verification failed');
  const map=new DataTexture(data,64,64,RedFormat,FloatType);
  map.needsUpdate=true;
  // The preview places mean height on the mesh. Preserve the original
  // point-sampled distances from the capture plane for exact replay.
  const mean=data.reduce((a,b)=>a+b,0)/data.length;
  const centered=Uint16Array.from(data,d=>DataUtils.toHalfFloat(d-mean));
  const reliefMap=new DataTexture(centered,64,64,RedFormat,HalfFloatType);
  reliefMap.wrapS=reliefMap.wrapT=RepeatWrapping;
  reliefMap.magFilter=reliefMap.minFilter=LinearFilter;
  reliefMap.needsUpdate=true;
  return {a,b,samples,dispose(){map.dispose();reliefMap.dispose();},async load(sample){
    const bundle=await loadNeuralAppearanceBundle(sample.url,sample);
    const registered=validateChoice(sample,bundle,depth);
    return {bundle,directDepth:registered?map:null,directRelief:registered?reliefMap:null};
  }};
}

export function swatchGeometry(shape) {
  if(!['flat','folds','sphere'].includes(shape))throw Error('Unknown Grist surface');
  const geometry=shape==='sphere'?new SphereGeometry(1,128,96):new PlaneGeometry(2,2,128,96);
  const {position,uv}=geometry.attributes;
  if(shape==='folds'){
    for(let i=0;i<position.count;i++){
      const x=position.getX(i),y=position.getY(i);
      position.setZ(i,.105*Math.sin(7*x+1.3*y)+.044*Math.cos(6*y-3*x));
    }
    geometry.computeVertexNormals();
  }
  for(let i=0;i<uv.count;i++)uv.setY(i,1-uv.getY(i));
  geometry.computeTangents();
  return geometry;
}

// Persist an orbit even when it is the last edit. Workbench alone forwards
// the resulting inputs and view to the material library.
export function connectGristShot(scene,settings,updateInputs){
  let timer;
  const unsubscribe=scene.onViewChange(()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>updateInputs(settings()),150);
  });
  return {dispose(){unsubscribe();clearTimeout(timer);}};
}
