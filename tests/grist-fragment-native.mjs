// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {makeFragmentState,fragmentContactShader} from '../earth-gpu/fragment.mjs';
import {REGION_WGSL} from '../earth-gpu/region-shader.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
const box={source:{asset:'numerical-closed-box',cell:0},vertices:[-1,-1,-1,1,-1,-1,1,1,-1,-1,1,-1,-1,-1,1,1,-1,1,1,1,1,-1,1,1],faces:[[0,3,2,1],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]]};
const out=process.env.GRIST_FRAGMENT_TEST_OUT;
async function retain(name,data){if(out){await fs.mkdir(out,{recursive:true});await fs.writeFile(path.join(out,name+'.json'),JSON.stringify(data)+'\n');}}

test('actual convex/triangle contact dents the support and reacts on the off-center rigid fragment',async()=>{
 const state=makeFragmentState({fragment:box,fragmentExtent:.004,samplesPerRegion:48,gritCount:4,density:2400});
 const ids=[state.grainCount,state.grainCount+1,state.grainCount+2];
 const triangle=[[-.004,.01,-.004],[-.004,.01,.006],[.0012,.01,-.004]];
 ids.forEach((id,k)=>state.floats.set(triangle[k],id*24));
 const before=state.floats.slice();before.set([.0007,.0115,0],0);state.floats.set(before);state.triangles.set(ids,0);
 const code=process.env.GRIST_FRAGMENT_BASELINE==='1'?REGION_WGSL:fragmentContactShader(state);
 await withKaminosGpu(async ctx=>{
  const d=ctx.device,U=GPUBufferUsage,owned=[],make=(size,usage=U.STORAGE)=>{const b=d.createBuffer({size:Math.max(16,size),usage:usage|U.COPY_DST|U.COPY_SRC});owned.push(b);return b;};
  const bodies=make(state.floats.byteLength),previous=make(state.floats.byteLength),delta=make(state.floats.length/24*32),params=make(96,U.UNIFORM);
  const heads=make(16),next=make(16),tets=make(state.tets.byteLength),faces=make(state.triangles.byteLength),links=make(state.linkWords.byteLength),control=make(32,U.UNIFORM);
  const data=new ArrayBuffer(96),u=new Uint32Array(data),f=new Float32Array(data);u.set([state.floats.length/24,state.grainCount,state.material.tets.length,1,1,1,1,state.tieCount]);f.set([state.width,state.depth,.002,1/480],8);f.set([0,.65,0,0],20);
  d.queue.writeBuffer(params,0,data);d.queue.writeBuffer(bodies,0,before);d.queue.writeBuffer(previous,0,before);d.queue.writeBuffer(faces,0,state.triangles);d.queue.writeBuffer(control,0,new Float32Array([1,18,1,0,0,0,0,4]));
  const layout=d.createBindGroupLayout({entries:[bodies,previous,heads,next,delta,tets,faces,params,links,control].map((b,binding)=>({binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:[7,9].includes(binding)?'uniform':binding===6?'read-only-storage':'storage'}}))});
  const pl=d.createPipelineLayout({bindGroupLayouts:[layout]}),module=d.createShaderModule({code});const info=await module.getCompilationInfo();assert.deepEqual(info.messages.filter(x=>x.type==='error').map(x=>x.message),[]);
  const kernels={};for(const entryPoint of ['formingContacts','apply'])kernels[entryPoint]=await d.createComputePipelineAsync({layout:pl,compute:{module,entryPoint}});
  const group=d.createBindGroup({layout,entries:[bodies,previous,heads,next,delta,tets,faces,params,links,control].map((buffer,binding)=>({binding,resource:{buffer}}))});
  async function run(input){d.queue.writeBuffer(bodies,0,input);d.queue.writeBuffer(previous,0,input);const e=d.createCommandEncoder();e.clearBuffer(delta);for(const name of ['formingContacts','apply']){const p=e.beginComputePass();p.setPipeline(kernels[name]);p.setBindGroup(0,group);p.dispatchWorkgroups(name==='formingContacts'?1:Math.ceil(input.length/24/64));p.end();}const read=d.createBuffer({size:bodies.size,usage:U.COPY_DST|U.MAP_READ});try{e.copyBufferToBuffer(bodies,0,read,0,bodies.size);d.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);return new Float32Array(read.getMappedRange()).slice();}finally{read.destroy();}}
  try{
   const result=await run(before),shifts=ids.map(id=>result[id*24+1]-before[id*24+1]);await retain('contact',{route:process.env.GRIST_FRAGMENT_BASELINE==='1'?'unchanged-region-contact':'grist/complete-convex-vs-moving-triangle',device:ctx.identity??null,ids,before:Array.from(before),after:Array.from(result),nodeYShifts:shifts});
   assert.ok(result[1]>before[1]+1e-6,'the actual hull must push the rigid body back from the triangle');assert.ok(shifts.some(x=>x< -1e-6),'the deforming triangle must receive the opposing reaction');
   assert.ok(Math.hypot(...result.slice(4,7))>1e-7,'an off-center press must produce a rigid angular reaction');
   const balance=[0,1,2].map(k=>[0,...ids].reduce((sum,id)=>sum+(result[id*24+k]-before[id*24+k])/before[id*24+3],0));assert.ok(Math.hypot(...balance)<5e-7,'contact corrections must conserve the shared mass-weighted linear displacement within atomic precision');
   const separated=before.slice();separated[1]+=.02;const free=await run(separated);await retain('separated',{before:Array.from(separated),after:Array.from(free)});for(const id of [0,...ids])assert.deepEqual(Array.from(free.slice(id*24,id*24+8)),Array.from(separated.slice(id*24,id*24+8)),'a separated hull cannot attract or rotate the contacted bodies');
  }finally{for(const b of owned)b.destroy();}
 },{wgslSources:[{label:'complete-fragment-triangle-contact',entryPoint:'formingContacts',code}]});
});
