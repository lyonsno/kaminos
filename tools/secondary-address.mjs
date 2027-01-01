// Offline second-vertex experiment. Use material coordinates for the receivers;
// (original face, barycentrics) is the lossless address, even with stacked UVs.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {Vector3, Box3, Matrix3} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {SURFACE_TEACHER_COMMON_WGSL} from '../src/surface-teacher-wgsl.mjs';

export const sha=data=>createHash('sha256').update(data).digest('hex');
export function charts(triangles){
  const parent=triangles.map((_,i)=>i), edges=new Map();
  function root(i){
    while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}
    return i;
  }
  triangles.forEach(({a,b,c,uv,part=0},i)=>{
    if(uv?.length!==3||!uv.every(p=>p.length===2&&p.every(Number.isFinite)))throw Error('Missing finite UVs');
    const corners=[a,b,c].map((p,j)=>[part,...p,...uv[j]].join(','));
    corners.forEach((s,j)=>{
      const t=corners[(j+1)%3];
      if(s===t)return;
      const key=s<t?s+'|'+t:t+'|'+s;
      if(edges.has(key))parent[root(i)]=root(edges.get(key));
      else edges.set(key,i);
    });
  });
  return parent.map((_,i)=>root(i));
}

export function verify({authority,count,observed,replayed}){
  if(authority!=='hardware-execution')throw Error('Requires hardware execution');
  if(!count||observed.length!==count||replayed.length!==count)throw Error('Return length mismatch');
  if(!observed.some(x=>x>0))throw Error('blank light query');
  let sum=0,delta=0,worst=0;
  for(let i=0;i<count;i++){
    const x=observed[i],y=replayed[i];
    if(!(x>=0&&y>=0&&Number.isFinite(x+y)))throw Error('Invalid sample');
    sum+=x;delta+=Math.abs(x-y);worst=Math.max(worst,Math.abs(x-y));
  }
  if(delta/sum>.001)throw Error('Address replay differs from native return by '+delta/sum);
  return {relativeL1:delta/sum,worst};
}

// Compare the geometry of existing assets with one uniform blue finish. Keep
// native UV0 including seams. Uniform scaling makes ray offsets comparable.
export async function imported(file,material){
  const bytes=fs.readFileSync(file);
  const loader=new GLTFLoader().register(()=>({name:'geometry-only',loadTexture:async()=>null}));
  const {scene}=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
  scene.updateMatrixWorld(true);
  const box=new Box3().setFromObject(scene,true),center=box.getCenter(new Vector3());
  const scale=1.5/box.getSize(new Vector3()).length(),triangles=[];
  let part=0,degenerate=0;
  scene.traverse(m=>{
    if(!m.isMesh)return;
    if(m.isSkinnedMesh||m.isInstancedMesh||m.morphTargetInfluences?.some(v=>v!==0))
      throw Error('Expected static mesh');
    const {attributes:{position,uv,normal},index}=m.geometry;
    if(!uv||!normal)throw Error('Expected UV0 and vertex normals');
    const matrix=new Matrix3().getNormalMatrix(m.matrixWorld);
    const count=index?.count??position.count;
    for(let i=0;i<count;i+=3){
      const ids=[i,i+1,i+2].map(j=>index?index.getX(j):j);
      const [a,b,c]=ids.map(j=>new Vector3().fromBufferAttribute(position,j).applyMatrix4(m.matrixWorld).sub(center).multiplyScalar(scale));
      if(b.clone().sub(a).cross(c.clone().sub(a)).lengthSq()===0){degenerate++;continue;}
      const finish=ids.map(j=>({uv:[uv.getX(j),uv.getY(j)],color:material.color,
        normal:new Vector3().fromBufferAttribute(normal,j).applyNormalMatrix(matrix).toArray()}));
      triangles.push({a:a.toArray(),b:b.toArray(),c:c.toArray(),part,materialIndex:0,finish,uv:finish.map(v=>v.uv)});
    }
    part++;
  });
  const islands=charts(triangles);
  triangles.forEach((t,i)=>{t.chart=islands[i];});
  return {triangles,materials:[material],meta:{file,sha256:sha(bytes),scale,center:center.toArray(),part,degenerate,charts:new Set(islands).size}};
}

export function assetRays(side){
  const result=[];
  for(const axis of [[1,.6,1],[-1,.6,1],[1,.6,-1],[-1,.6,-1]]){
    const f=new Vector3(...axis).normalize().negate(),x=f.clone().cross(new Vector3(0,1,0)).normalize(),y=x.clone().cross(f);
    for(let j=0;j<side;j++)for(let i=0;i<side;i++){
      const o=f.clone().multiplyScalar(-2).addScaledVector(x,1.5*((i+.5)/side-.5)).addScaledVector(y,1.5*((j+.5)/side-.5));
      result.push({origin:o.toArray(),direction:f.toArray(),pixel:result.length});
    }
  }
  return result;
}

// Keep rejected BSDF draws (-2) distinct from traced misses (-1). No light
// enters these labels. Replay uses the measured light visibility at B, so it
// isolates lookup quality rather than claiming a trace-free runtime.
const capture=SURFACE_TEACHER_COMMON_WGSL+`
struct Query {origin:vec4<f32>,direction:vec4<f32>}
struct Path {ray:vec4<f32>,weight:vec4<f32>,frame:vec4<f32>}
@group(0) @binding(5) var<storage,read> queries:array<Query>;
@group(0) @binding(6) var<storage,read_write> paths:array<Path>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 let count=arrayLength(&queries); if(id.x>=count){return;}
 let index=id.x+count*id.y;
 let q=queries[id.x]; let d=normalize(q.direction.xyz);
 let a=trace(q.origin.xyz,d,1e20);
 var path:Path;
 path.ray.w=-3.0;
 if(a.id!=0xffffffffu){
   var s=bitcast<u32>(q.origin.w)*747796405u+(params.extent.z+id.y+1u)*2891336453u;
   let f=surfaceFinish(a,-d);
   _=cosineSample(f.normal,&s);
   let r=bsdfSample(f.normal,-d,f.material,&s);
   let pdf=bsdfPdf(f.normal,-d,r,f.material);
   path.ray=vec4<f32>(r,-2.0);
   path.frame=vec4<f32>(f.normal,0.0);
   if(pdf>0.0 && dot(a.normal,r)>0.0 && dot(f.normal,r)>0.0){
     let b=trace(q.origin.xyz+d*a.t+a.normal*.0001,r,1e20);
     path.ray.w=select(f32(b.id),-1.0,b.id==0xffffffffu);
     path.weight=vec4<f32>(bsdf(f.normal,-d,r,f.material)*dot(f.normal,r)/pdf,b.uv.x);
     path.frame.w=b.uv.y;
   }
 }
 paths[index]=path;
}`;
const relight=SURFACE_TEACHER_COMMON_WGSL+`
struct Path {ray:vec4<f32>,weight:vec4<f32>,frame:vec4<f32>}
@group(0) @binding(5) var<storage,read> paths:array<Path>;
@group(0) @binding(6) var<storage,read_write> values:array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 let k=id.x+id.y*params.extent.x;
 if(id.x>=params.extent.x||k>=arrayLength(&paths)){return;}
 let p=paths[k];values[k]=0.0;
 if(p.ray.w<0.0){return;}
 let j=u32(p.ray.w);let tri=triangles[j];
 let v=-p.ray.xyz;let uv=vec2<f32>(p.weight.w,p.frame.w);
 let gn=normalize(cross(tri.e1.xyz,tri.e2.xyz));
 let g=select(gn,-gn,dot(gn,v)<0.0);
 let f=surfaceFinish(Hit(0.0,j,g,uv),v);
 let o=tri.a.xyz+tri.e1.xyz*uv.x+tri.e2.xyz*uv.y+g*.0001;
 var sum=vec3<f32>(0.0);
 for(var i=0u;i<u32(params.knobs.w);i++){
   let l=normalize(lights[i].positionType.xyz);
   if(dot(g,l)>0.0&&dot(f.normal,l)>0.0&&trace(o,l,1e20).id==0xffffffffu){
     sum+=p.weight.xyz*bsdf(f.normal,v,l,f.material)*dot(f.normal,l)*lights[i].color.rgb;
   }
 }
 values[k]=dot(sum,vec3<f32>(.2126,.7152,.0722));
}`;

export async function probe(t,queries,samples,paths=null){
  const {device}=t, count=queries.length;
  const code=paths?relight:capture;
  const key=paths?'relightAddresses':'captureAddresses';
  const pipeline=t.pipelines[key]??=await device.createComputePipelineAsync({layout:'auto',
    compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
  const data=paths??new Float32Array(count*8);
  if(!paths){
    const words=new Uint32Array(data.buffer);
    queries.forEach((q,i)=>{
      data.set(q.origin,8*i);words[8*i+3]=q.pixel;data.set(q.direction,8*i+4);
    });
  }else if(paths.length!==count*samples*12)throw Error('Invalid path length');
  const size=count*samples*(paths?4:48);
  const storage=GPUBufferUsage.STORAGE;
  const input=device.createBuffer({size:data.byteLength,usage:storage|GPUBufferUsage.COPY_DST});
  const output=device.createBuffer({size,usage:storage|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
  const read=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{
    device.queue.writeBuffer(input,0,data);
    // Every invocation must write even when the predicted path is dark.
    if(paths)device.queue.writeBuffer(output,0,new Float32Array(size/4).fill(NaN));
    t.writeParams({frame:0,width:count});
    const buffers=[...t.common(),input,output];
    const entries=buffers.flatMap((buffer,binding)=>binding===3&&!paths?[]:[{binding,resource:{buffer}}]);
    const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries});
    const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();
    pass.setPipeline(pipeline);pass.setBindGroup(0,group);
    pass.dispatchWorkgroups(Math.ceil(count/64),samples);pass.end();
    cmd.copyBufferToBuffer(output,0,read,0,size);device.queue.submit([cmd.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    return new Float32Array(read.getMappedRange().slice(0));
  }finally{read.destroy();output.destroy();input.destroy();}
}

export function verifyAddresses(pred,expected,paths,n){
  if(sha(pred)!==expected)throw Error('Fit digest mismatch');
  if(pred.length*4!==paths.length||!pred.every(Number.isFinite))throw Error('Invalid predictions');
  for(let j=0;j<pred.length/3;j++){
    const id=pred[3*j],u=pred[3*j+1],v=pred[3*j+2],original=paths[j*12+3];
    if(!Number.isInteger(id)||id>=n||id< -3||u<0||v<0||u+v>1.00001||
      (original< -1?original!==id:id< -1))throw Error('Invalid predicted address');
  }
}

export function checkControl(values,expected){
  if(!values.some(v=>v>0))throw Error('blank relight control');
  if(sha(values)!==expected)throw Error('changed lighting control');
}
