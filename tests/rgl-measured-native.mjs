// kaminos-test: node
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,access} from 'node:fs/promises';
import {parseRgl,packRgl} from '../rgl-measured.mjs';
import {rglWgsl} from '../rgl-measured-wgsl.mjs';
import {withKaminosGpu,withGpuErrorScopes,createGpuTestContext} from '../tools/shader-herder.mjs';

test(process.env.RGL_SHADER_ROUTE==='compiler-only'?'production measured-response WGSL compiles and validates its pipeline (no numerical execution)':'production measured-response WGSL agrees with the author evaluator',async t=>{
 const fixture=JSON.parse(await readFile(new URL('./fixtures/rgl/sari-author.json',import.meta.url)));
 const source=process.env.RGL_SILK_SOURCE??join(homedir(),'.local/state/kaminos/assets/images/inbox/artful-measured-silk-1117/sari.bsdf');
 try{await access(source);}catch{t.skip('External measured source unavailable; set RGL_SILK_SOURCE to hash-pinned sari BSDF');return;}
 const bytes=await readFile(source);assert.equal(createHash('sha256').update(bytes).digest('hex'),fixture.sourceSha256);
 const packed=packRgl(parseRgl(bytes)),s=rglWgsl(packed);
 const rows=fixture.rows.filter(r=>!r.atanBranchCut),input=new Float32Array(rows.length*8);
 rows.forEach((r,i)=>{input.set(r.wi,i*8);input.set(r.wo,i*8+4);});
 const code=`${s.code}
 @group(0) @binding(0) var atlas:texture_2d<f32>;
 @group(0) @binding(1) var<storage,read> queries:array<vec4<f32>>;
 @group(0) @binding(2) var<storage,read_write> results:array<vec4<f32>>;
 @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
  if(id.x<${rows.length}u){results[id.x]=vec4<f32>(rglResponse(atlas,queries[id.x*2u].xyz,queries[id.x*2u+1u].xyz),1.);}
 }`;
 if(process.env.RGL_SHADER_ROUTE==='compiler-only'){
  const ctx=await createGpuTestContext({requiredVendor:null,allowFallbackAdapter:true,dawnFlags:['backend=null']});
  try{const module=await ctx.compileShaderModule({code,label:'measured-silk-source'});await withGpuErrorScopes(ctx.device,'measured-silk-pipeline',async()=>{ctx.device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});});t.diagnostic('Explicit compiler-only route: module and pipeline validated; no GPU numerical or rendered-pixel claim.');}
  finally{ctx.destroy();}
  return;
 }
 await withKaminosGpu(async ctx=>{
  const {device,GPUBufferUsage:U,GPUMapMode:M}=ctx;
  const texture=device.createTexture({size:[packed.width,packed.height],format:'rgba32float',usage:ctx.GPUTextureUsage.TEXTURE_BINDING|ctx.GPUTextureUsage.COPY_DST});
  device.queue.writeTexture({texture},packed.data,{bytesPerRow:packed.width*16},{width:packed.width,height:packed.height});
  const buffer=(size,usage)=>device.createBuffer({size,usage});
  const a=buffer(input.byteLength,U.STORAGE|U.COPY_DST),b=buffer(rows.length*16,U.STORAGE|U.COPY_SRC),read=buffer(rows.length*16,U.COPY_DST|U.MAP_READ);
  try{
   device.queue.writeBuffer(a,0,input);const module=await ctx.compileShaderModule({code,label:'measured-silk-source'});
   await withGpuErrorScopes(device,'measured-silk-execution',async()=>{
    const pipeline=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}});
    const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:texture.createView()},{binding:1,resource:{buffer:a}},{binding:2,resource:{buffer:b}}]});
    const e=device.createCommandEncoder(),pass=e.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(Math.ceil(rows.length/64));pass.end();e.copyBufferToBuffer(b,0,read,0,rows.length*16);device.queue.submit([e.finish()]);
    await read.mapAsync(M.READ);const result=new Float32Array(read.getMappedRange().slice(0));read.unmap();
    for(let i=0;i<rows.length;i++)for(let c=0;c<3;c++)assert.ok(Math.abs(result[4*i+c]-rows[i].rgb[c])<3e-4+3e-4*rows[i].rgb[c],`query${i}, channel${c}: ${result[4*i+c]} != ${rows[i].rgb[c]}`);
   });
  }finally{texture.destroy();a.destroy();b.destroy();read.destroy();}
 },{wgslSources:[{label:'measured-silk',entryPoint:'main',code}]});
});
