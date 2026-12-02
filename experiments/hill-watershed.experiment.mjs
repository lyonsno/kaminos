import * as THREE from '../lib/three.core.js';
import volume from './hill-volume.experiment.mjs';

export function prepare(recipe){
 const worker=new Worker(new URL('./hill-terrain/watershed-worker.mjs',import.meta.url),{type:'module'});
 return new Promise((resolve,reject)=>{
  worker.onerror=e=>reject(Error(e.message));
  worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data);
  worker.postMessage(recipe);
 }).finally(()=>worker.terminate());
}

export function geometry(g){
 const p=new Float32Array(3*g.n*g.n),colors=new Float32Array(p.length),index=[];
 const bed=new THREE.Color(0xc9a684),fine=new THREE.Color(0x9e865e),talus=new THREE.Color(0x977854);
 const stone=new THREE.Color(0x82735f),meadow=new THREE.Color(0x768551),color=new THREE.Color();
 for(let z=0;z<g.n;z++)for(let x=0;x<g.n;x++){
  const i=z*g.n+x;
  p.set([g.x0+x*g.dx,g.heights[i],g.z0+z*g.dz],3*i);
  color.copy(g.exposed?.[i]?bed:stone).lerp(meadow,Math.min(1,g.cover[i]/.58));
  if(g.fineDeposit)color.lerp(fine,1-Math.exp(-g.fineDeposit[i]/.16));
  if(g.coarseDepth)color.lerp(talus,1-Math.exp(-Math.max(0,g.coarseDepth[i]-(g.buriedCoarseDepth?.[i]??0))/.10));
  color.toArray(colors,3*i);
  if(x+1<g.n&&z+1<g.n)index.push(i,i+g.n,i+1,i+1,i+g.n,i+g.n+1);
 }
 const geo=new THREE.BufferGeometry();
 geo.setAttribute('position',new THREE.BufferAttribute(p,3));geo.setAttribute('color',new THREE.BufferAttribute(colors,3));
 geo.setIndex(index);geo.computeVertexNormals();return geo;
}

export default {id:'hill-watershed',title:'Hill · shedding hillside',create(options){
 return volume.create({...options,watershed:{prepare,geometry}});
}};
