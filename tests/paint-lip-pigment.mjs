// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {appearanceWGSL,resolution,modelRows} from '../experiments/paint-lip/appearance.mjs';
import {pigmentWGSL} from '../experiments/paint-lip/pigment.mjs';

test('the shipped weights reconstruct both strokes and leave their adjacent substrate visible',async()=>{
  const asset=name=>new URL('../experiments/paint-lip/'+name,import.meta.url);
  const weights=readFileSync(asset('pigment-weights.bin'));
  const checkpoint=JSON.parse(readFileSync(asset('training/checkpoint.json')));
  assert.equal(createHash('sha256').update(weights).digest('hex'),checkpoint.modelSha256);
  assert.equal(createHash('sha256').update(pigmentWGSL).digest('hex'),checkpoint.source.shaderSha256);
  const sites=[[.47,-.12,0],[.55,.05,0],[.55,-.12,0],
    [.18,.21,1],[.27,.21,1],[.23,.21,1],
    [.79,-.015,2],[.838,.139,2],[.838,-.015,2],[-.55,.73,2],[1.51,-.70,2]];
  const code=appearanceWGSL+'\n'+pigmentWGSL+`
    @group(0) @binding(0) var weights:texture_2d<f32>;
    @group(0) @binding(1) var<storage,read_write> colors:array<vec4<f32>>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id:vec3<u32>){
      let sites=array<vec3<f32>,${sites.length}>(${sites.map(q=>'vec3<f32>('+q.map(x=>x.toFixed(5)).join(',')+')').join(',')});
      let q=sites[id.x];
      colors[id.x*2u]=vec4<f32>(trainedPigment(weights,q.xy,i32(q.z)),1.);
      colors[id.x*2u+1u]=vec4<f32>(lipPigment(q.xy,i32(q.z)),1.);
    }`;
  await withKaminosGpu(async({device,compileShaderModule})=>{
    const model=device.createTexture({size:[resolution,modelRows],format:'rgba32float',
      usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
    const bytes=sites.length*32;
    const buffer=device.createBuffer({size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    const staging=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    try {
      const module=await compileShaderModule({label:'trained-paint-readout',code});
      const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
      const bindings=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:model.createView()},{binding:1,resource:{buffer}}]});
      for(const blank of [false,true]){
        device.queue.writeTexture({texture:model},blank?new Uint8Array(weights.length):weights,
          {bytesPerRow:resolution*16},[resolution,modelRows]);
        const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
        pass.setPipeline(pipeline);pass.setBindGroup(0,bindings);pass.dispatchWorkgroups(sites.length);pass.end();
        encoder.copyBufferToBuffer(buffer,0,staging,0,bytes);device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        const result=new Float32Array(staging.getMappedRange()).slice();staging.unmap();
        for(const [i,site] of sites.entries()){
          assert.equal(result[i*8+3],1,'inference ran');
          assert.ok(result[i*8+5]>.01,'teacher stays illuminated');
          for(let c=0;c<3;c++){
            const expected=blank?0:result[i*8+4+c];
            assert.ok(Math.abs(result[i*8+c]-expected)<.018,JSON.stringify({site,blank,c,expected,got:result[i*8+c]}));
          }
        }
      }
    } finally {staging.destroy();buffer.destroy();model.destroy();}
  },{wgslSources:[{code,entryPoint:'main'}],onSeatbeltFallback:()=>assert.fail('paint readback requires hardware')});
});
