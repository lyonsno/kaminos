// kaminos-test: node
import assert from 'node:assert/strict';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';
import {packNeuralAppearanceAtlas,buildAppearanceGuideWGSL} from '../neural-appearance-material.mjs';

// A ray at the first texel moves one cell on the first read. The second
// depth puts it two cells from the origin, not three. Read a distinct guide
// component from each texel so an atlas row error is observable too.
const levels=[4,2].map(width=>({width,height:width,data:new Float32Array(width*width*8)}));
const guide={mode:'height',depth:{data:new Float32Array([.25,.5,.5,.25, .5,.25,.25,.25, .25,.25,.25,.25, .25,.25,.25,.25])},
 levels:levels.map(({width},i)=>({data:Float32Array.from({length:width*width*4},(_,j)=>[i*16+Math.floor(j/4),0,.4,.02][j%4])}))};
const packed=packNeuralAppearanceAtlas({decoder:{numLatents:8},levels,specularGuide:guide});
const {data,width,height}=packed.atlas.image;
const cases=[
 [.125,.125, 0,0,1,0,0], [.125,.125, -1,0,1,0,2], [.125,.125, 0,-1,1,0,8],
 [.875,.125, 1,0,1,0,1], [1.125,-.875, -1,0,1,0,2],
 [.125,.125, -1,0,1,1,17], // depth stays at the fine level
 [.125,.125, 1,0,1,0,0], [.125,.125, 0,0,0,0,0],
 [.125,.125, -1,0,.5,0,0], // second address leaves this specimen
];
const code=`
@group(0) @binding(0) var atlasTex:texture_2d<f32>;
@group(0) @binding(1) var<storage,read_write> results:array<f32>;
${buildAppearanceGuideWGSL(packed.levels,guide)}
@compute @workgroup_size(1) fn main(){
${cases.map(([u,v,x,y,z,m],i)=>`results[${i}]=appearanceGuide(atlasTex,vec2<f32>(${u},${v}),${m}.,vec3<f32>(${x},${y},${z})).x;`).join('\n')}
}`;
await withKaminosGpu(async ctx=>withGpuErrorScopes(ctx.device,'neural height guide',async()=>{
 const device=ctx.device,size=cases.length*4;
 const tex=device.createTexture({size:[width,height],format:'rgba32float',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
 const result=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
 const copy=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
 try {
  device.queue.writeTexture({texture:tex},data,{bytesPerRow:width*16},[width,height]);
  const layout=device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.COMPUTE,texture:{sampleType:'unfilterable-float'}},{binding:1,visibility:GPUShaderStage.COMPUTE,buffer:{type:'storage'}}]});
  const pipeline=await device.createComputePipelineAsync({layout:device.createPipelineLayout({bindGroupLayouts:[layout]}),compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
  const group=device.createBindGroup({layout,entries:[{binding:0,resource:tex.createView()},{binding:1,resource:{buffer:result}}]});
  const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
  pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(1);pass.end();
  encoder.copyBufferToBuffer(result,0,copy,0,size);device.queue.submit([encoder.finish()]);
  await copy.mapAsync(GPUMapMode.READ);
  assert.deepEqual([...new Float32Array(copy.getMappedRange())],cases.map(c=>c.at(-1)));
 } finally {copy.destroy();result.destroy();tex.destroy();packed.atlas.dispose();}
}),{wgslSources:[{label:'height guide',code,entryPoint:'main'}]});
