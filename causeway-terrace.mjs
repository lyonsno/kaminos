// Each baked boundary face retains its two material IDs. Positions use one
// period in x/z and one authored relief in y so the GPU can scale the tile.
import {formation, regions, vertices, faces} from './causeway-terrace-data.mjs';
export {formation, regions};
export const terraceDefaults = Object.freeze({terrace:1,width:.12,depth:.12,relief:.0237});
export const terraceMaterials=Array.from({length:32},(_,i)=>{
 const v=.045+i*.006;
 return {name:'Basalt '+i,color:[v*.91,v*.98,v*1.08],roughness:.87,metalness:0};
});

export function terraceConfig(options={}){
 const config={...terraceDefaults,...options};
 if(config.terrace!==1 || Object.keys(config).some(k=>!(k in terraceDefaults)) ||
    [config.width,config.depth,config.relief].some(v=>!Number.isFinite(v)||v<=0)){
  throw Error('Terrace source requires positive tile dimensions and relief');
 }
 return config;
}

let mesh;
export function terraceMesh(){
 if(mesh)return mesh;
 const bytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 const points=bytes(vertices),records=bytes(faces);
 const fv=new DataView(points.buffer),fr=new DataView(records.buffer);
 const positions=new Float32Array(points.length/4);
 for(let i=0;i<positions.length;i++)positions[i]=fv.getFloat32(i*4,true);
 const count=records.length/16,indices=new Uint32Array(3*count);
 const column=new Int8Array(count),neighbor=new Int8Array(count),region=new Uint8Array(count),shade=new Uint8Array(count);
 for(let i=0;i<count;i++){
  for(let j=0;j<3;j++) indices[i*3+j]=fr.getUint32(i*16+j*4,true);
  column[i]=fr.getInt8(i*16+12);neighbor[i]=fr.getInt8(i*16+13);
  region[i]=fr.getUint8(i*16+14);shade[i]=fr.getUint8(i*16+15);
 }
 mesh={positions,indices,column,neighbor,region,shade,count};
 return mesh;
}

export function createTerraceTrainingSource(options){
 const config=terraceConfig(options),{width,depth,relief}=config;
 const {positions,indices,column,neighbor,region,shade,count}=terraceMesh();
 const points=[];
 let minY=Infinity,maxY=-Infinity;
 for(let k=0;k<positions.length;k+=3){
  const y=positions[k+1]*relief;
  points.push([positions[k]*width,y,positions[k+2]*depth]);
  minY=Math.min(y,minY);maxY=Math.max(y,maxY);
 }
 const triangles=Array.from({length:count},(_,i)=>({
  a:points[indices[3*i]],b:points[indices[3*i+1]],c:points[indices[3*i+2]],
  column:column[i],neighbor:neighbor[i],materialIndex:shade[i],region:regions[region[i]],identity:'terrace:'+i,tile:[0,0]
 }));
 return {schema:'kaminos.causeway-terrace.v1',config,formation,triangles,materials:terraceMaterials,
  captureDomain:{width,depth},periodic:{width,depth,minY,maxY},referenceHeight:.00005,
  chart:{width,depth,offsetMeters:.004,boundary:'repeat'},representation:'Authored periodic erosion cut through a depth-evolving joint network.'};
}
