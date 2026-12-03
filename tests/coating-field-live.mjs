// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadPilot} from '../experiments/coating-field/tracked-view.mjs';
import {pilot,trainLocal} from '../experiments/coating-field/tracked-fit.mjs';
import {createHash} from 'node:crypto';

test('live viewport loads the actual fitted endpoints without requesting a held camera atlas',async t=>{
  const geometry=new Float32Array([0,0,0,0,0,0,0,0]);
  const rows=trainLocal([{geometry,view:0,labels:[0,1,2].map(()=>new Float32Array([.2,.3,.4]))}]).rows;
  const descriptor={file:'model.f32',words:rows.length,sha256:createHash('sha256').update(Buffer.from(rows.buffer)).digest('hex')};
  const manifest={...pilot,route:'hardware',phase:'complete',physicalTiles:9,captureRevision:'1'.repeat(40),model:{'tracked-0':descriptor,'tracked-1':descriptor}};
  t.mock.method(globalThis,'fetch',async url=>new URL(url).pathname==='/m.json'?Response.json(manifest):new URL(url).pathname==='/model.f32'?new Response(rows.buffer):new Response(null,{status:404}));
  const previous=globalThis.location;globalThis.location=new URL('http://localhost');
  try{
    const study=await loadPilot('/m.json');
    assert.equal(typeof study.model,'function','live model access must be independent of frame()');
    assert.deepEqual((await study.model('tracked',1)).rows,rows);
  }finally{if(previous)globalThis.location=previous;else delete globalThis.location;}
});

for(const terms of [2,6])test(terms+'-term GPU appearance matches the CPU regression at seams, sparse chart positions, light knots and partial loads',async()=>{
  const {withKaminosGpu}=await import('../tools/shader-herder.mjs');
  const {openModel,queryBasis}=await import('../experiments/coating-field/tracked-fit.mjs');
  const {packChart,readTexelWGSL,chartShaders}=await import('../experiments/coating-field/live-chart.mjs');
  const shaders=chartShaders(terms);
  function rows(endpoint){
    const values=[];
    for(const [owner,x,z] of [[0,0,0],[0,7,0],[2,2,3],...(endpoint?[[3,1,2]]:[])]){
      values.push(owner,x,z);
      for(let l=0;l<3;l++)for(let c=0;c<3;c++)values.push(.2+.01*(endpoint+c+2*l+x+z+owner),.1*(c-1),...(terms===6?[.32,-.08,.2,-.3]:[]));
    }
    return openModel(Float32Array.from(values),8,terms);
  }
  const models=[rows(0),rows(1)],packed=models.map(packChart);
  const points=[[0,.97,-.99,24,30,.65,.1],[2,-.32,.67,-39,-58,.65,0],[3,-.4,0,0,60,1,0],[3,-.4,0,0,-60,.4,0],[3,-.4,0,0,15,0,0],[1,.6,.2,0,0,1,0]];
  await withKaminosGpu(async({device})=>{
    const textures=packed.map(({width,height,data})=>{
      const tex=device.createTexture({size:[width,height],format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
      device.queue.writeTexture({texture:tex},data,{bytesPerRow:width*16},[width,height]);return tex;
    });
    const size=points.length*16,out=device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    const read=device.createBuffer({size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    const f=n=>Number(n).toFixed(8);
    // Choose off-axis rays so a lost component or mistaken cross term changes RGB.
    const basis=view=>{const x=Math.sin(view*Math.PI/180),z=.45;return terms===2?[1,x]:[1,x,z,x*x,x*z,z*z];};
    const probes=points.map(([owner,x,z,view,key,load,shift],i)=>{
      const b=basis(view),dir=terms===2?f(b[1]):'vec2<f32>('+[b[1],b[2]].map(f)+')';
      return 'out['+i+']=vec4<f32>(liveCoating(a,b,vec3<f32>('+[x,z,owner].map(f)+'),vec2<i32>(2,3),'+dir+','+[key,load].map(f)+',vec2<f32>('+f(shift)+',0.0)),1.0);';
    });
    const module=device.createShaderModule({code:[readTexelWGSL,shaders.response,shaders.query,shaders.blend,'@group(0) @binding(0) var a:texture_2d<f32>; @group(0) @binding(1) var b:texture_2d<f32>; @group(0) @binding(2) var<storage,read_write> out:array<vec4<f32>>; @compute @workgroup_size(1) fn main(){',...probes,'}'].join('\n')});
    try{
      const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
      const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[...textures.map((t,i)=>({binding:i,resource:t.createView()})),{binding:2,resource:{buffer:out}}]});
      const enc=device.createCommandEncoder(),pass=enc.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(1);pass.end();enc.copyBufferToBuffer(out,0,read,0,size);device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);const result=new Float32Array(read.getMappedRange());
      points.forEach(([owner,x,z,view,key,load,shift],i)=>{
        const wrap=v=>((v+1)%2+2)%2-1;
        const addr=[owner,owner===0?wrap(x+2*shift):x,0,z];
        const [a,b]=models.map(model=>queryBasis(model,addr,basis(view),key));
        const rgb=load===0?a:load===1?b:a&&b?a.map((v,j)=>v+(b[j]-v)*load):a??b;
        for(let j=0;j<3;j++)assert.ok(Math.abs(result[4*i+j]-(rgb?.[j]??0))<1e-5,'case '+i+' channel '+j);
      });
    }finally{read.destroy();out.destroy();textures.forEach(t=>t.destroy());}
  });
});
