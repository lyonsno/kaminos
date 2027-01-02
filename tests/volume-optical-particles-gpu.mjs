// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu,evalWgslBatch,withGpuErrorScopes} from '../tools/shader-herder.mjs';
import {PARTICLE_STATE_WGSL} from '../src/volume-particle-state.mjs';
test('actual reactants burn stoichiometrically, release heat, make soot and freeze at zero simulation time',async()=>{
 await withKaminosGpu(async ctx=>{
  const rows=await evalWgslBatch(ctx,{preamble:PARTICLE_STATE_WGSL,argTypes:['f32','f32','f32'],returnType:'vec4<f32>',body:'return particleCompositionBurn(vec4<f32>(arg0,1,0,arg2),arg1,vec4<f32>(2,2,.15,.75),vec4<f32>(2,100,.5,1000)).state;',inputs:[[1,0,2],[1,1,2],[0,1,2],[1,1,0]]});
  assert.deepEqual(Array.from(rows[0]),[1,1,0,2]);
  assert.ok(rows[1][0]>0&&rows[1][0]<1,'reaction consumes carried fuel');
  assert.ok(rows[1][1]>1,'burning available reactants releases heat');assert.ok(Math.abs(rows[1][3]-2*rows[1][0])<1e-6,'oxygen consumption follows the declared stoichiometry');
  assert.ok(rows[1][2]>0,'reaction produces actual soot');
  assert.equal(rows[2][0],0);assert.ok(rows[2][1]<1,'spent material cools');
  assert.equal(rows[3][0],1,'fuel cannot burn without oxygen');assert.equal(rows[3][2],0);
 });
});

import {createOpticalParticles,opticalParticleSettings,PARTICLE_LIGHT_MATERIAL_WGSL} from '../src/volume-optical-particles.mjs';
test('reaction visibility defaults to all particles and rejects unknown modes',()=>{
 assert.equal(opticalParticleSettings().phaseFilter,0);
 assert.throws(()=>opticalParticleSettings({phaseFilter:8}),/reaction phase/i);
});
function actualGrid(d,{state=[1,1,.2,3],velocity=[0,0,0]}={}){
 const fine=d.createBuffer({size:8*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const reactants=d.createTexture({size:[2,2,2],dimension:'3d',format:'rg32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 function upload(next=state){const material=new Float32Array(8*16),oxygen=new Float32Array(8*2);for(let i=0;i<8;i++){const s=typeof next==='function'?next([i%2,Math.floor(i/2)%2,Math.floor(i/4)].map(v=>v-.5)):next;material.set([...(typeof velocity==='function'?velocity([i%2,Math.floor(i/2)%2,Math.floor(i/4)].map(v=>v-.5)):velocity),0],i*16);material.set([s[2],s[1],s[0],0],i*16+4);oxygen.set([s[3],.01],i*2);}d.queue.writeBuffer(fine,0,material);d.queue.writeTexture({texture:reactants},oxygen,{bytesPerRow:16,rowsPerImage:2},[2,2,2]);}
 upload();return {fine,reactants,upload,dispose(){fine.destroy();reactants.destroy();}};
}
async function readBirthGenerations(device,owner,step){
 let read;
 try{
  const receipt=owner.submitMaterialQuery(step,(encoder,frame)=>{
   assert.ok(frame.birthGenerations,'current material exposes the GPU birth-generation buffer');
   assert.equal(frame.birthGenerations.size,frame.slots*4);
   read=device.createBuffer({size:frame.slots*4,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
   encoder.copyBufferToBuffer(frame.birthGenerations,0,read,0,read.size);
  });
  assert.equal(receipt.available,true);
  await read.mapAsync(GPUMapMode.READ);
  return {epoch:receipt.identity.epoch,values:Array.from(new Uint32Array(read.getMappedRange()))};
 }finally{if(read){read.unmap();read.destroy();}}
}
test('production particle update transports actual fine flow, preserves paused state and renders supported material',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const owner=createOpticalParticles(d),n=16;
  const births=d.createBuffer({size:n*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  const sourceUniform=d.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const grid=actualGrid(d,{velocity:[.1,.2,.3]}),{fine,reactants}=grid;
  const rows=new Float32Array(n*16);rows.set([5,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);d.queue.writeBuffer(births,0,rows);
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];const sf=new Float32Array(60);sf.set(identity);sf.set([0,2,1,0],28);d.queue.writeBuffer(sourceUniform,0,sf);
  const target=d.createTexture({size:[4,4],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const depth=d.createTexture({size:[1,1],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  const camera=new Float32Array(20);camera.set([1,0,0,0,0,1,0,0,0,0,1,0,0,1,1,0,0,0,1,0]);
  const source={buffer:births,uniform:sourceUniform,width:4,height:4,pixels:n,step:0,backtrace:1,viewProj:identity};
  async function draw(step,settings={}){source.step=step;let publish;const e=d.createCommandEncoder();const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});dp.end();
   owner.encode(e,{view:target.createView(),format:'rgba8unorm',source,fine,reactants,dims:[2,2,2],invViewProj:identity,settings:{enabled:true,refresh:0,exchangeStrength:0,stateLife:0,...settings},cameraValues:camera,depth,identity:'fixture',material:{sharedIncidentEnabled:false},materialTransform:{scale:1.5,translate:[2,3,4]},afterMaterialSubmit:cb=>{publish=cb;}});assert.equal(owner.submitMaterialQuery(step,()=>assert.fail('not submitted')).available,false);d.queue.submit([e.finish()]);publish();await d.queue.onSubmittedWorkDone();return owner.sample();}
  try{
   const first=await draw(0);assert.equal(first.records[3],1);assert.equal(first.records[12],0);
   const code=PARTICLE_LIGHT_MATERIAL_WGSL+`
@group(0) @binding(0) var<storage,read> material:array<Particle>;
@group(0) @binding(1) var<uniform> params:Options;
@group(0) @binding(2) var<storage,read_write> out:array<vec4<f32>>;
@compute @workgroup_size(1) fn probe(){
 let p=material[0];
 out[0]=vec4<f32>(particleLightIntrinsic(p),particleLightExtinction(p,params));
 out[1]=vec4<f32>(particleLightBaseRadius(p,params),p.shape.w);
 out[2]=p.source;
 var retired=p;retired.anchor.w=0.0;out[3]=vec4<f32>(particleLightIntrinsic(retired),particleLightExtinction(retired,params));
}`;
   const pipeline=d.createComputePipeline({layout:'auto',compute:{module:d.createShaderModule({code}),entryPoint:'probe'}});
   const terms=d.createBuffer({size:64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
   const copy=d.createBuffer({size:64,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   try{
    const receipt=owner.submitMaterialQuery(0,(e,f,device)=>{
     assert.equal(device,d);assert.equal(f.coverage.kind,'camera-acquired');assert.equal(f.fine,fine);
     const pass=e.beginComputePass();pass.setPipeline(pipeline);
     pass.setBindGroup(0,d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:f.particles}},{binding:1,resource:{buffer:f.options}},{binding:2,resource:{buffer:terms}}]}));
     pass.dispatchWorkgroups(1);pass.end();e.copyBufferToBuffer(terms,0,copy,0,64);
    });
    assert.equal(receipt.available,true);assert.equal(receipt.identity.step,0);
    await copy.mapAsync(GPUMapMode.READ);
    const actual=new Float32Array(copy.getMappedRange());
    assert.deepEqual(Array.from(actual.slice(0,3)),Array.from(first.records.slice(8,11)),'intrinsic is the live carried value, without captured light');
    assert.ok(Math.abs(actual[3]-2*first.records[22])<1e-6,'extinction follows carried soot');
    assert.equal(actual[7],first.records[19],'the acquired interval is preserved independently of the support');
    assert.ok(actual[8]>0,'fixture has captured light to distinguish from intrinsic emission');
    assert.ok(actual[4]>0&&actual[5]>0&&actual[6]>0);
    assert.deepEqual(Array.from(actual.slice(12,16)),[0,0,0,0],'retired row does not emit or extinguish light');
   }finally{copy.unmap();copy.destroy();terms.destroy();}

   const moved=await draw(1);assert.ok(Math.abs(moved.records[0]-.1)<1e-5);assert.ok(Math.abs(moved.records[1]-.2)<1e-5);assert.ok(Math.abs(moved.records[2]-.3)<1e-5);assert.ok(moved.records[20]<1,'potential consumed');
   const paused=await draw(1,{refresh:1});assert.deepEqual(paused.records,moved.records,'paused material and flow do not evolve with presentation draws');
   let stamp;
   const center=d.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   const radiance=d.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   d.queue.writeBuffer(center,0,new Float32Array([.1,.2,.3,1]));
   async function pixels(){
    const b=d.createBuffer({size:1024,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    try{const e=d.createCommandEncoder();e.copyTextureToBuffer({texture:target},{buffer:b,bytesPerRow:256},[4,4]);d.queue.submit([e.finish()]);await b.mapAsync(GPUMapMode.READ);
     const raw=new Uint8Array(b.getMappedRange());return Uint8Array.from({length:64},(_,i)=>raw[Math.floor(i/16)*256+i%16]);
    }finally{b.unmap();b.destroy();}
   }
   try{
    const field={centers:center,radiance,receiverCount:1,grid:{origin:[-1,-1,-1],dims:[2,2,2],pitch:1}};
    for(const depthMode of [0,1]){
     const settings={depthMode,gain:0,profileMode:1,emissionFalloff:1,emissionEdgeSoftness:.1};
     async function snapshot(green,overrides={}){
      const current={...settings,...overrides};
      const before=stamp;
      const held=await draw(1,current);
      owner.submitMaterialQuery(1,(_,frame)=>{stamp=frame.identity;});
      if(before&&before.materialStamp!==stamp.materialStamp)assert.equal(held.state.packetIncident.effective,'legacy-light','same-step coefficient edit invalidates an older result');
      d.queue.writeBuffer(radiance,0,new Float32Array([0,green,0,1]));owner.setPacketIncident({...field,identity:stamp});
      const lit=await withGpuErrorScopes(d,'native packet raster depth mode '+depthMode,()=>draw(1,current));
      assert.equal(lit.state.packetIncident.effective,'packet-incident-only');
      assert.deepEqual(lit.records,paused.records,'incident feedback does not modify carried material or captured light');
      return pixels();
     }
     const dark=await snapshot(0),lit=await snapshot(8);
     assert.ok(lit.some((x,i)=>i%4===1&&x>dark[i]+5),'packet light remains visible with no compatible legacy field');
     assert.deepEqual(await snapshot(8,{emissionFalloff:4,emissionEdgeSoftness:.9}),lit,'packet scatter is independent of intrinsic emission footprint');
    }
   }finally{owner.setPacketIncident(null);center.destroy();radiance.destroy();}
   owner.reset();assert.equal((await owner.sample()).available,false,'reset invalidates old readback immediately');
  }finally{owner.dispose();births.destroy();sourceUniform.destroy();grid.dispose();target.destroy();depth.destroy();}
 });
});

import {createSplitIntegral,SPLIT_OPTICAL_WGSL} from '../src/volume-split-integral.mjs';
import {particleAcquisitionData} from '../src/volume-particle-acquisition.mjs';
test('native birth-generation distinguishes legacy and ring replacement from held updates and reset',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);
  rows.set([5,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);
  for(const acquisitionMode of [0,1]){
   const cfg={capacity:1,acquisitionMode,refresh:1};
   seed(rows);
   await draw(0,cfg);
   const first=await readBirthGenerations(d,owner,0);
   assert.deepEqual(first.values,[1]);
   assert.equal((await owner.sample()).records[3],1);
   await draw(0,cfg);
   assert.deepEqual(await readBirthGenerations(d,owner,0),first,'held draw does not replace a carrier');
   await draw(1,{...cfg,birthsEnabled:false});
   assert.deepEqual(await readBirthGenerations(d,owner,1),first,'advection and reaction preserve birth identity');
   assert.ok((await owner.sample()).records[3]>1,'carrier really advanced');
   upload(new Float32Array(rows.length));
   await draw(2,cfg);
   assert.deepEqual(await readBirthGenerations(d,owner,2),first,'rejected acquisition cannot change identity');
   upload(rows);
   await draw(3,cfg);
   assert.deepEqual(await readBirthGenerations(d,owner,3),{epoch:first.epoch,values:[2]});
   assert.equal((await owner.sample()).records[3],1,'replacement really wrote the same live slot');
   await draw(4,{...cfg,birthsEnabled:false,maxAge:1});
   assert.equal((await owner.sample()).records[3],0,'slot is retired');
   assert.deepEqual(await readBirthGenerations(d,owner,4),{epoch:first.epoch,values:[2]},'retirement retains the counter, live flag controls admission');
   owner.reset();
   assert.equal(owner.submitMaterialQuery(4,()=>assert.fail('old frame after reset')).available,false);
   await draw(4,{...cfg,birthsEnabled:false});
   const cleared=await readBirthGenerations(d,owner,4);
   assert.notEqual(cleared.epoch,first.epoch);
   assert.deepEqual(cleared.values,[0],'same allocation is cleared under a new epoch');
  }
 },{materialQuery:true}));
});

test('native source-only producer retains intrinsic emission separately and clears uncovered pixels',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const owner=createSplitIntegral(d),arenaLayout=d.createBindGroupLayout({entries:[{binding:39,visibility:GPUShaderStage.FRAGMENT,buffer:{type:'storage'}}]});
  const code=`fn worldInsideFine(p:vec3<f32>)->bool{return true;}fn worldToCell(p:vec3<f32>)->vec3<f32>{return p;}fn sampleFluidSlot(p:vec3<f32>,slot:u32)->vec4<f32>{return vec4<f32>(0);}${SPLIT_OPTICAL_WGSL}
  @vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position)vec4<f32>{let p=array<vec2<f32>,3>(vec2<f32>(-1,-1),vec2<f32>(3,-1),vec2<f32>(-1,3));return vec4<f32>(p[i],0,1);}
  @fragment fn fs(@builtin(position) p:vec4<f32>)->@location(0)vec4<f32>{if(p.x>1){return vec4<f32>(0);}var r=splitInit(p.xy,vec3<f32>(0),vec3<f32>(0,0,1),0,2,.5);splitObserve(&r,0u,vec3<f32>(0,0,1),vec3<f32>(5,3,2),1,1,0,2,.25);splitIntrinsic(&r,0u,vec3<f32>(4,1,0));return splitFinish(r,splitAcquisitionIndex(p.xy,4u),vec3<f32>(0),vec3<f32>(0,0,1));}`;
  const module=d.createShaderModule({code});const pipeline=d.createRenderPipeline({layout:d.createPipelineLayout({bindGroupLayouts:[arenaLayout,owner.emptyLayout,owner.emptyLayout,owner.layout]}),vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format:'rgba32float'}]}});
  const target=d.createTexture({size:[2,2],format:'rgba32float',usage:GPUTextureUsage.RENDER_ATTACHMENT});
  const flow=d.createBuffer({size:128,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE}),expected=new Float32Array(32).fill(.125);d.queue.writeBuffer(flow,0,expected);
  const acquisition=particleAcquisitionData({settings:{acquisitionMode:1,filmJitter:0,sourceBias:0,fineCoverage:1,coarseCoverage:0},batch:{width:2,height:2,samples:4},phase:0,vp:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],fine:{lo:[-1,-1,-1],hi:[1,1,1]}});
  try{const e=d.createCommandEncoder();const prepared=owner.prepare(e,{width:2,height:2,acquisition,world:{velocity:flow,plan:{flowDims:[2,2,2],min:[-1,-1,-1],flowPitch:1},map:[0,0,0,1]},settings:{mode:'transport',fresh:1},sourcesOnly:true,identity:'genuine-producer-fixture',step:4,viewProj:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],backtrace:1,fineScale:1,staggered:false});
   const p=e.beginRenderPass({colorAttachments:[{view:target.createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:0}}]});p.setPipeline(pipeline);p.setBindGroup(0,d.createBindGroup({layout:arenaLayout,entries:[{binding:39,resource:{buffer:owner.buffer}}]}));p.setBindGroup(1,owner.emptyGroup);p.setBindGroup(2,owner.emptyGroup);p.setBindGroup(3,prepared.group);p.draw(3);p.end();d.queue.submit([e.finish()]);const sample=await owner.sample({includeFlow:true});
   assert.equal(sample.records.length,64);assert.deepEqual(Array.from(sample.records.slice(0,4)),[5,3,2,1]);assert.deepEqual(Array.from(sample.records.slice(12,15)),[4,1,0]);assert.equal(sample.records[11],.25);assert.ok(sample.records.slice(16,32).every(x=>x===0),'uncovered source rows are cleared');assert.equal(sample.records[32],5,'second row follows acquisition stride, not output stride');assert.deepEqual(sample.flow.actual,expected,'source raster must preserve adjacent flow snapshots');assert.deepEqual(sample.flow.expected,expected);assert.equal(sample.state.effective,'source-observations');
  }finally{owner.dispose();target.destroy();flow.destroy();}
 });
});

async function opticalFixture(d,run,view={}){
 const owner=createOpticalParticles(d,{transparent:view.transparent??true,indexedQuads:view.indexedQuads??true,fusedResolve:view.fusedResolve??true}),n=16,identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
 const births=d.createBuffer({size:n*64+128,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});const uniform=d.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});const grid=actualGrid(d,{state:view.state,velocity:view.velocity}),{fine,reactants}=grid;
 const sf=new Float32Array(60);sf.set(identity);sf.set([0,2,1,0],28);if(view.sourceUniform)sf.set(view.sourceUniform);d.queue.writeBuffer(uniform,0,sf);
 const outputSize=view.outputSize??4;
 const target=d.createTexture({size:[outputSize,outputSize],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});const depth=d.createTexture({size:[1,1],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
 const camera=new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,1,1,0,0,0,1,0]);const source={buffer:births,uniform,width:4,height:4,pixels:n,outputWidth:outputSize,outputHeight:outputSize,step:0,backtrace:view.backtrace??0,reactionStepScale:view.stepScale??1,viewProj:view.vp??identity};
 const seed=rows=>{d.queue.writeBuffer(births,0,rows);owner.reset();};
 const draw=async(step=0,settings={})=>{source.step=step;let publish;const e=d.createCommandEncoder();if(view.background){const bg=e.beginRenderPass({colorAttachments:[{view:target.createView(),loadOp:"clear",storeOp:"store",clearValue:view.background}]});bg.end();}const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:view.depth??1,depthStoreOp:'store'}});dp.end();const measured=view.trace||view.passTrace||view.occlusion?new Proxy(e,{get(target,key){if(key==='beginRenderPass')return desc=>{view.passTrace?.push(desc.label);const queried=!!view.occlusion&&desc.label==='spatial material support'&&desc.colorAttachments[0].loadOp==='clear';const pass=target.beginRenderPass(queried?{...desc,occlusionQuerySet:view.occlusion.query}:desc);if(queried)pass.beginOcclusionQuery(0);return desc.label==='spatial material support'?new Proxy(pass,{get(p,k){const value=p[k];return typeof value==='function'?function(...args){if(k==='draw'||k==='drawIndexed')view.trace?.push({method:k,args});if(k==='end'&&queried)p.endOcclusionQuery();return value.apply(p,args);}:value;}}):pass;};const value=target[key];return typeof value==='function'?value.bind(target):value;}}):e;owner.encode(measured,{inspectionPaused:view.inspectionPaused,view:target.createView(),format:'rgba8unorm',source,fine,reactants,dims:[2,2,2],invViewProj:view.inverse??identity,depthZeroToOne:view.depthZeroToOne??false,settings:{enabled:true,refresh:0,exchangeStrength:0,stateLife:0,smokeHandoffSteps:0,smokeHandoffSupport:0,smokeHandoffAge:0,...settings},cameraValues:camera,depth,identity:'fixture',incident:view.incident,material:view.material,gridExtinction:view.gridExtinction,allowUnavailableGridExtinction:view.allowUnavailableGridExtinction,...(view.materialQuery?{materialTransform:{scale:1,translate:[0,0,0]},afterMaterialSubmit:fn=>{publish=fn;}}:{}),profileWrites:label=>{view.profiles?.push(label);return {};}});if(view.occlusion){e.resolveQuerySet(view.occlusion.query,0,1,view.occlusion.result,0);e.copyBufferToBuffer(view.occlusion.result,0,view.occlusion.read,0,8);}const read=d.createBuffer({size:256*outputSize,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});e.copyTextureToBuffer({texture:target},{buffer:read,bytesPerRow:256},[outputSize,outputSize]);d.queue.submit([e.finish()]);publish?.();await read.mapAsync(GPUMapMode.READ);const pixels=new Uint8Array(read.getMappedRange().slice(0));read.unmap();read.destroy();return pixels;};
 try{await run({owner,seed,draw,hold:()=>{source.held=true;},setMaterial:grid.upload,upload:rows=>d.queue.writeBuffer(births,0,rows)});}finally{owner.dispose();births.destroy();uniform.destroy();grid.dispose();target.destroy();depth.destroy();}
}
test('grouping view uses allocated bins at the closed upper wall even when two pitches round to the same float',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  async function paint(x,spacing,cells){
   const rows=new Float32Array(16*16);
   rows.set([1,.5,.25,.1,x,0,0,1,-.5,.5,1,1,1,.5,.25,0]);seed(rows);
   const opts={debugView:7,exchangeEnabled:true,groupingEnabled:true,exchangeStrength:1,
    exchangeSpacing:spacing,transportEnabled:false,reactionEnabled:false};
   await draw(0,opts);
   const pixels=await draw(1,opts);
   assert.equal(owner.read().exchange.residentGrouping.cellDims[0],cells);
   assert.ok(pixels.some(v=>v));
   return pixels;
  }
  const smaller=1-1e-9;
  assert.deepEqual(await paint(.99,1,2),await paint(.99,smaller,3));
  const wall=await paint(1,1,2),extra=await paint(1,smaller,3);
  assert.ok(wall.some((v,i)=>v!==extra[i]),'wall belongs to the last allocated grouping cell');
 },{outputSize:16,vp:[1,0,0,0,0,1,0,0,0,0,1,0,-.5,0,0,1],state:[1,1,0,3]}));
});
test('optically negligible carriers cannot dilute an overlapping live carrier',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);const alone=await draw();
  rows.set([0,0,0,1e-12,0,0,0,1,-.5,.5,1,1,0,0,0,0],16);seed(rows);const together=await draw();
  for(let y=0;y<4;y++)for(let x=0;x<16;x++)assert.ok(Math.abs(together[256*y+x]-alone[256*y+x])<=1,'near-empty optical state must not erase existing light or extinction');
 },{state:[1,1,0,3]}));
});
test('sparse carrier display restores the same held population and draws a repeatable subset',async()=>{
 await withKaminosGpu(async({device})=>opticalFixture(device,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);
  for(let slot=0;slot<16;slot++){
   const x=(slot%4-1.5)/2,y=(Math.floor(slot/4)-1.5)/2;
   rows.set([1,.5,.25,.1,x,y,0,1,-.5,.5,1,1,1,.5,.25,0],slot*16);
  }
  seed(rows);
  for(const depthMode of [0,2]){
   const show=visiblePercent=>draw(0,{depthMode,visiblePercent,depthScale:1,depthSlices:4});
   const full=await show(100),records=(await owner.sample()).records;
   assert.ok(full.some(v=>v>0));
   assert.ok((await show(0)).every(v=>v===0),'zero percent removes all optical contributions');
   const half=await show(50);
   assert.ok(half.some(v=>v>0));assert.notDeepEqual(half,full);
   assert.deepEqual(await show(100),full);
   assert.deepEqual(await show(50),half);
   assert.deepEqual((await owner.sample()).records,records);
  }
  let kept=0,omitted=0;
  for(let slot=0;slot<16;slot++){
   const isolated=new Float32Array(rows.length);
   isolated.set(rows.subarray(slot*16,slot*16+16),slot*16);
   seed(isolated);
   const full=await draw(0,{visiblePercent:100}),half=await draw(0,{visiblePercent:50});
   assert.ok(full.some(v=>v>0));
   if(half.every(v=>v===0))omitted++;
   else {assert.deepEqual(half,full,'a selected carrier keeps its full optical contribution');kept++;}
  }
  assert.ok(kept>0&&omitted>0,'thinning keeps whole carriers and drops others');
 }));
});
test('pausing at full visibility bypasses redundant neighborhoods and preserves the reference underlay',async()=>{
 const view={inspectionPaused:false,background:{r:0,g:.4,b:0,a:1}};
 await withKaminosGpu(async({device})=>opticalFixture(device,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);rows.set([1,0,0,.1,0,0,0,1,-.2,.2,1,.01,1,0,0,0]);seed(rows);
  const settings={acquisitionMode:1,capacity:16,showRaymarch:true,showSeedNeighbors:true,radius:.1};
  const playing=await draw(0,settings),records=(await owner.sample()).records;
  view.inspectionPaused=true;
  const paused=await draw(0,settings);
  assert.equal(owner.read().seedNeighborhood,'off');
  assert.equal(playing[1],102,'the reference underlay is green outside particle support');
  assert.equal(paused[1],102,'pausing must not clear the enabled reference underlay');
  assert.deepEqual((await owner.sample()).records,records,'pausing and drawing do not advance material');
  const hidden=await draw(0,{...settings,showRaymarch:false});
  assert.equal(hidden[1],0,'explicitly hiding the reference still clears the underlay');
 },view));
});
test('paused seed neighborhoods recover nearby original material and exclude an equally bright remote carrier',async()=>{
 const view={inspectionPaused:true};
 await withKaminosGpu(async({device})=>opticalFixture(device,async({seed,draw,owner})=>{
  // At 5%, generation one selects slot 1. Slot 2 is across the seed cell boundary.
  const rows=new Float32Array(16*16);
  const put=(slot,x,light)=>rows.set([...light,.2,x,0,0,1,-.2,.2,1,1,...light,0],slot*16);
  put(1,-.02,[1,0,0]);put(2,.02,[0,1,0]);
  for(const depthMode of [0,2]){
   rows.fill(0,3*16);seed(rows);
   const settings={depthMode,depthScale:1,depthSlices:4};
   const expected=await draw(0,settings);
   put(3,.75,[0,0,1]);seed(rows);
   const dense=await draw(0,settings);assert.notDeepEqual(dense,expected);
   const sparse={...settings,visiblePercent:5},gather={...sparse,showSeedNeighbors:true,seedRadiusCells:.1};
   const seeds=await draw(0,sparse),records=(await owner.sample()).records;
   assert.notDeepEqual(seeds,expected);
   assert.deepEqual(await draw(0,gather),expected,'gather the near green carrier at its original optical weight');
   assert.equal(owner.read().neighborhoodBytes,16*12+4);
   assert.deepEqual(await draw(0,{...gather,seedRadiusCells:1}),dense);
   assert.deepEqual(await draw(0,{...gather,visiblePercent:0}),new Uint8Array(dense.length));
   view.inspectionPaused=false;
   assert.deepEqual(await draw(0,gather),seeds,'playing shows only the live seeds');
   assert.equal(owner.read().neighborhoodBytes,0);
   view.inspectionPaused=true;
   assert.deepEqual(await draw(0,gather),expected);
   assert.deepEqual((await owner.sample()).records,records);
  }
 },view));
});
test('live source comparison isolates the picked neighborhood at native optical weight',async()=>{
 await withKaminosGpu(async({device})=>opticalFixture(device,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);
  rows.set([1,.2,0,.2,0,0,0,1,-.1,.1,1,1,1,.2,0,0],16);
  seed(rows);
  const settings={visiblePercent:5,cohortRadiusCells:.1,radius:.04,stretch:1};
  const isolated=await draw(0,settings);
  assert.ok(isolated.some(x=>x>0));
  rows.set([0,1,.2,.2,.75,0,0,1,-.1,.1,1,1,0,1,.2,0],16*2);
  seed(rows);
  assert.notDeepEqual(await draw(0,{...settings,visiblePercent:100}),isolated);
  const picked={point:[0,0],pixelScale:[16,16],radiusPixels:2};
  assert.equal(typeof owner.setLiveCohort,'function','the optical renderer accepts an inspection pick');
  owner.setLiveCohort({view:'original',pick:picked});
  const acquisition=owner.liveCohortState().acquisition;
  assert.ok(Number.isSafeInteger(acquisition));
  assert.deepEqual(await draw(0,settings),isolated);
  owner.setLiveCohort({view:'fresh'});
  assert.deepEqual(await draw(0,settings),isolated);
  const wider=await draw(0,{...settings,cohortFootprintScale:2});
  assert.notDeepEqual(wider,isolated,'a display-only footprint setting reaches the native raster');
  assert.deepEqual(await draw(0,settings),isolated,'footprint tuning restores the original draw without picking again');
  assert.equal(owner.liveCohortState().acquisition,acquisition);
  owner.setLiveCohort({view:'fresh',pick:picked});
  assert.ok(owner.liveCohortState().acquisition>acquisition,'same-step picks have distinct timing identities');
  owner.setLiveCohort({view:'off'});
  assert.equal(owner.liveCohortState().acquisition,null);
  assert.deepEqual(await draw(0,{...settings,cohortFootprintScale:2}),isolated,'normal rendering ignores the inspection footprint');
 }));
});
test('cohort footprint widens the production splat and preserves optically thin extinction',async()=>{
 await withKaminosGpu(async({device})=>opticalFixture(device,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);
  rows.set([.2,.1,0,.1,0,0,0,1,-.1,.1,1,1,.2,.1,0,0],16);
  seed(rows);
  const settings={visiblePercent:5,cohortRadiusCells:.1,radius:.18,stretch:1,gain:0,scatteredGain:0};
  await draw(0,settings);
  owner.setLiveCohort({view:'original',pick:{point:[0,0],pixelScale:[24,24],radiusPixels:2}});
  function alpha(pixels){
   const values=[];
   for(let y=0;y<48;y++)for(let x=0;x<48;x++)values.push(pixels[y*256+x*4+3]);
   return {peak:Math.max(...values),sum:values.reduce((sum,v)=>sum+v,0),pixels:values.filter(v=>v>0).length};
  }
  const native=alpha(await draw(0,settings));
  const wide=alpha(await draw(0,{...settings,cohortFootprintScale:2}));
  assert.ok(wide.pixels>native.pixels*2,'the same particle covers more pixels '+JSON.stringify({native,wide}));
  assert.ok(wide.peak<native.peak*.6,'spreading extinction reduces the peak');
  assert.ok(Math.abs(wide.sum/native.sum-1)<.16,JSON.stringify({native,wide}));
 },{outputSize:48,state:[0,0,.15,1]}));
});
test('reaction-phase solo changes the held optical draw without changing its carrier records',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);
  const settings={depthMode:2,depthScale:1,depthSlices:4,burnTime:1,cooling:4,heatRelease:0,smokeLife:10000,phaseBurnThreshold:.5,phaseGlowThreshold:.05};
  const blank=await draw(0,{...settings,phaseFilter:1});
  assert.ok(blank.every(v=>v===0),'a fresh optical birth has no measured burn yet');
  upload(new Float32Array(16*16));
  const all=await draw(1,settings);const active=await draw(1,{...settings,phaseFilter:1});const held=(await owner.sample()).records;
  assert.ok(all.some(v=>v>0));assert.deepEqual(active,all);
  assert.deepEqual(await draw(1,{...settings,phaseFilter:2}),blank);
  assert.deepEqual(await draw(1,{...settings,phaseFilter:3}),blank);
  assert.deepEqual((await owner.sample()).records,held);
  const cold=await draw(120,settings);
  assert.ok(cold.some(v=>v>0),'the cooled carrier still blocks light');
  assert.deepEqual(await draw(120,{...settings,phaseFilter:3}),cold);
  assert.deepEqual(await draw(120,{...settings,phaseFilter:1}),blank);
  assert.deepEqual(await draw(120,settings),cold,'clearing solo restores the same held optical result');
 },{state:[1,1,1,3]}));
});
test('material stretch view is an opt-in diagnostic',()=>{
 assert.equal(opticalParticleSettings({debugView:9}).debugView,9);
 assert.throws(()=>opticalParticleSettings({debugView:10}),/Unknown particle material view/);
});
test('native carriers measure directional stretch from transport, distinguishing expansion, shear and rigid flow',async()=>{
 await withKaminosGpu(async({device:d})=>{
  for(const [velocity,expected] of [
   [()=>[.03,.05,.02],-1],
   [([x,y])=>[-.2*y,.2*x,0],-1],
   [([x,y])=>[.2*x,-.2*y,0],.2],
   [([,y])=>[.4*y,0,0],.2],
   [([x,y,z])=>[.2*x,.2*y,.2*z],.2],
   [([x,y,z])=>[-.2*x,-.2*y,-.2*z],-1],
  ])await opticalFixture(d,async({owner,seed,draw})=>{
   const rows=new Float32Array(16*16);rows.set([1,0,0,1,0,0,0,1,-.2,.2,0,.1,0,0,0,0]);seed(rows);
   const settings={reactionEnabled:false,transportEnabled:true,flow:.5,opticalCutoff:0};
   await draw(0,settings);await draw(1,settings);
   assert.equal((await owner.sample()).records[14],0,'normal rendering collects no extra velocity samples');
   await draw(2,{...settings,debugView:9});const sample=await owner.sample(),record=sample.records;
   assert.deepEqual(sample.state.stretch,{status:'latest-update',fieldStep:2,fromStep:1,flow:.5,backtrace:2,referenceStepScale:1});
   assert.ok(Math.abs(record[14]-expected)<1e-5,`expected ${expected}, got ${record[14]}`);
   await draw(2,{...settings,debugView:9,flow:.25});const held=await owner.sample();
   assert.deepEqual(held.records,record,'a paused view does not measure or advance transport');
   assert.deepEqual(held.state.stretch,{...sample.state.stretch,status:'held'},'the measurement retains its own flow and step after an edit');
   await draw(3,{...settings,debugView:9,transportEnabled:false});
   const unavailable=await owner.sample();
   assert.equal(unavailable.records[14],0,'no measurement when transport is off');
   assert.deepEqual(unavailable.state.stretch,{status:'unmeasured'});
  },{state:[0,0,1,0],velocity,backtrace:2,stepScale:1});
 });
});
test('Fine-flow stretch is a rate in reference time, not a finite displacement',async()=>{
 await withKaminosGpu(async({device:d})=>{
  for(const dtScale of [.5,.8])await opticalFixture(d,async({owner,seed,draw})=>{
   const rows=new Float32Array(16*16);rows.set([1,0,0,1,.125,0,0,1,-.2,.2,0,.1,0,0,0,0]);seed(rows);
   const settings={debugView:9,reactionEnabled:false,flow:.4};
   await draw(0,settings);
   await draw(2,settings);
   const state=(await owner.sample()).records;
   assert.ok(Math.abs(state[14]-.24/dtScale)<1e-5,`rate per reference step at scale ${dtScale}`);
   assert.ok(Math.abs(state[0]-.185)<1e-5,'native center motion spans both elapsed steps, independently of reference scale');
  },{state:[0,0,1,0],velocity:([x,y])=>[.2*x,-.2*y,0],backtrace:3,stepScale:dtScale});
 });
});
test('Fine-flow stretch leaves a clamped velocity stencil unmeasured',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([1,0,0,1,0,.75,0,1,-.2,.2,0,.1,0,0,0,0]);seed(rows);
  const settings={debugView:9,reactionEnabled:false,flow:1};
  await draw(0,settings);await draw(1,settings);
  const state=(await owner.sample()).records;
  assert.equal(state[3],2,'carrier remains live beside the wall');
  assert.equal(state[14],0,'rigid spin at a clamped face is not a material stretch observation');
 },{state:[0,0,1,0],velocity:([x,y])=>[-.2*y,.2*x,0],backtrace:1}));
});
test('reaction creates soot extinction from actual fuel and oxygen when the initial grid has no soot',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);await draw();const initial=(await owner.sample()).records[20];
  const result=await draw(100,{burnTime:1,cooling:1,heatRelease:0,sootYield:1,smokeLife:10000});const s=await owner.sample();assert.ok(Math.abs(s.records[22]-(initial-s.records[20])*Math.exp(-.01))<1e-5,'soot matches consumed actual fuel and retirement');assert.ok(s.records[22]>.5,'available reactants produce substantial smoke');assert.ok(s.records[21]<1e-10,'material has cooled');
  let alpha=0;for(let y=0;y<4;y++)for(let x=0;x<4;x++)alpha=Math.max(alpha,result[256*y+4*x+3]);assert.ok(alpha>10,'new soot must remain visible as extinction after light ends');
 },{state:[1,1,0,3]}));
});

import {PerspectiveCamera,Matrix4,WebGPUCoordinateSystem} from '../lib/three.core.js';
function cameraView(camera){camera.updateProjectionMatrix();camera.updateMatrixWorld();const vp=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);return {vp:vp.toArray(),inverse:vp.clone().invert().toArray(),depthZeroToOne:true};}
test('native WebGPU perspective depth stays in zero-to-one clip space',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const camera=new PerspectiveCamera(45,1,.5,10);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1;const view=cameraView(camera);
  for(const [z,depth,visible] of [[-.5,.8,true],[-.5,.6,false],[.75,1,false]])await opticalFixture(d,async({seed,draw})=>{
   const rows=new Float32Array(16*16);rows.set([4,2,1,1,0,0,z,1,-.5,.5,1,1,4,2,1,0]);seed(rows);const result=await draw();let alpha=0;for(let y=0;y<4;y++)for(let x=0;x<4;x++)alpha=Math.max(alpha,result[256*y+4*x+3]);assert.equal(alpha>0,visible,JSON.stringify({z,depth,alpha}));
  },{...view,depth});
 });
});

test('initial optical emission does not seed chemistry or limit soot from actual reactants',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const states=[];
  for(const light of [1e-12,4]){const rows=new Float32Array(16*16);rows.set([light,light,light,0,0,0,0,1,-.5,.5,1,1,light,light,light,0]);seed(rows);await draw();const born=await owner.sample();assert.equal(born.records[20],1);await draw(100,{burnTime:1,cooling:1,heatRelease:0,sootYield:1,smokeLife:10000});states.push((await owner.sample()).records.slice(20,24));}
  assert.deepEqual(states[0],states[1],'equal actual reactants evolve equally despite different source light');assert.ok(states[0][2]>.5,'faint optical source still carries real fuel and oxygen');
 },{state:[1,1,0,3]}));
});
test('explicit particle spacing reduces the retained allocation, independently from source image dimensions',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);for(let i=0;i<16;i++)rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0],16*i);seed(rows);await draw(0,{spacing:2});const sample=await owner.sample();
  assert.equal(sample.records.length,4*24);assert.equal(sample.state.slots,4);assert.equal(sample.state.width,4);
 }));
});
test('maximum age retires an unrefreshed observation instead of carrying its state forever',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);await draw(0,{maxAge:2});upload(new Float32Array(16*16));await draw(3,{maxAge:2});assert.equal((await owner.sample()).records[3],0);
 }));
});
test('particle reaction follows the simulation reference-time scale rather than render-step count',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);await draw();upload(new Float32Array(16*16));await draw(1,{heatRelease:0,cooling:10});const sample=await owner.sample();assert.ok(Math.abs(sample.records[21]-Math.exp(-.1/10))<1e-5);assert.ok(Math.abs(sample.records[3]-1.1)<1e-5);
 },{stepScale:.1}));
});
test('a carrier outside every velocity field does not extrapolate clamped boundary flow',async()=>{
 const sf=new Float32Array(60);sf.set([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);sf.set([0,2,1,0],28);sf.set([0,0,0,1],32);sf.set([2,2,2,1],36);sf.set([0,0,0,1],40);new Uint32Array(sf.buffer).set([0,0,64,0],56);
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16+32);rows.set([4,2,1,0,4,0,0,1,-.5,.5,1,1,4,2,1,0]);for(let i=0;i<8;i++)rows.set([1,0,0,0],256+i*4);seed(rows);await draw();rows.fill(0,0,256);upload(rows);await draw(1);assert.equal((await owner.sample()).records[0],4);
 },{sourceUniform:sf,backtrace:1}));
});
test('population dimensions and optical target scale are independent from source pixels',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);for(let i=0;i<16;i++)rows.set([4,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0],i*16);seed(rows);
  await draw(0,{populationWidth:2,populationHeight:3,targetScale:.5});const a=await owner.sample();assert.equal(a.state.slots,6,'explicit2x3pool must allocate6records');assert.equal(a.records.length,6*24);assert.deepEqual(a.state.targetSize,[2,2]);
  const records=a.records;await draw(0,{populationWidth:2,populationHeight:3,targetScale:1});assert.deepEqual((await owner.sample()).records,records,'paused target-size edit preserves population');
 }));
});
test('explicit retained capacity uses a rotating pool instead of duplicating source pixels',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);for(let i=0;i<16;i++)rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0],16*i);seed(rows);
  await draw(0,{capacity:37,acquisitionMode:1,refresh:1});const first=await owner.sample();assert.equal(first.state.slots,37,'capacity is independent of source dimensions');assert.equal(first.records.filter((x,i)=>i%24===3&&x>0).length,16,'one birth per fresh observation, not one duplicate per retained slot');
  await draw(1,{capacity:37,acquisitionMode:1,refresh:1});assert.equal((await owner.sample()).records.filter((x,i)=>i%24===3&&x>0).length,32,'new observations fill distinct retained slots');
 }));
});
test('soot yield changes actual production and total extinction gain changes its held visibility',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);await draw(0);await draw(8,{sootYield:0});assert.equal((await owner.sample()).records[22],0);
  seed(rows);await draw(0);await draw(8,{sootYield:2});const born=await owner.sample();assert.ok(born.records[22]>0);
  const hidden=await draw(8,{gain:0,scatteredGain:0,opacity:0});const visible=await draw(8,{gain:0,scatteredGain:0,opacity:20});assert.notDeepEqual(visible,hidden,'total soot visibility responds without another sim step');assert.deepEqual((await owner.sample()).records,born.records);
  assert.deepEqual(await draw(8,{gain:0,scatteredGain:0,opacity:20,carriedSmokeGain:0,generatedSmokeGain:0}),visible,'legacy split gains cannot override actual total soot');
 },{state:[1,1,0,3]}));
});

import {PARTICLE_PROJECTION_WGSL} from '../src/volume-optical-particles.mjs';
test('production support projection uses the local perspective footprint at near and far distances',async()=>{
 const c=new PerspectiveCamera(45,1,.1,100);const matrix=c.projectionMatrix.elements;const k=matrix[0]*32;
 await withKaminosGpu(async ctx=>{
  const result=await evalWgslBatch(ctx,{preamble:PARTICLE_PROJECTION_WGSL,argTypes:['f32','f32'],returnType:'vec3<f32>',body:`let vp=mat4x4<f32>(${matrix.join(',')});return particleProjectedCovariance(vp,vec3<f32>(arg0,0,arg1),vec3<f32>(.2),vec3<f32>(0,1,0),vec2<f32>(64));`,inputs:[[.5,-2],[1,-4]]});
  for(let i=0;i<2;i++){const d=i===0?2:4;const expected=k*k*.04/(d*d)*(1+.25*.25);assert.ok(Math.abs(result[i][0]-expected)<.001,`projected variance ${result[i][0]} differs from local footprint ${expected}`);}
 });
});
test('transverse axis stays continuous when flow turns through the camera direction',async()=>{
 await withKaminosGpu(async ctx=>{
  const matrix='1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1';
  const rows=await evalWgslBatch(ctx,{preamble:PARTICLE_PROJECTION_WGSL,argTypes:['f32'],returnType:'vec3<f32>',
   body:`let dir=vec3<f32>(0,sqrt(1-arg0*arg0),arg0);return particleProjectedCovariance(mat4x4<f32>(${matrix}),vec3<f32>(0),vec3<f32>(1,.5,.1),dir,vec2<f32>(2));`,
   inputs:[[.989],[.991],[1]]});
  for(const [xx,yy,xy] of rows)assert.ok(Math.abs(xx-1)<.001&&yy<.02&&Math.abs(xy)<.001,'width should remain on X through the turn');
 });
});
test('the carried ribbon retains its roll around a closed turn, including a full reversal',async()=>{
 await withKaminosGpu(async ctx=>{
  // Up → right → forward → up is a spherical octant. Its parallel-transport
  // rotation is a quarter turn, which a fresh frame from the last axis loses.
  const rows=await evalWgslBatch(ctx,{preamble:PARTICLE_PROJECTION_WGSL,argTypes:['f32','f32'],returnType:'vec4<f32>',
   body:`var orientation=vec2<f32>(0,1);
    orientation=particleTurn(orientation,vec3<f32>(1,0,0));
    orientation=particleTurn(orientation,vec3<f32>(0,0,1));
    orientation=particleTurn(orientation,vec3<f32>(0,1,0));
    if(arg0<0){orientation=particleTurn(orientation,vec3<f32>(0,-1,0));}
    let frame=particleFrame(orientation,arg1,true);
    return vec4<f32>(frame[0],frame[1].y);`,
   inputs:[[1,1],[-1,1],[1,0],[1,.01]]});
  for(const [i,want] of [[0,1],[1,-1]]){
   assert.ok(Math.abs(rows[i][2])>.999&&Math.abs(rows[i][3]-want)<.001);
  }
  assert.deepEqual(rows[2],[1,0,0,1]);
  assert.ok(rows[3][0]>.99,'alignment approaching zero also releases the roll');
 });
});
test('half-aligned ribbon crosses a perpendicular roll without a projected width jump',async()=>{
 await withKaminosGpu(async ctx=>{
  // Same three turns either side of a quarter turn. The
  // diagonal camera sees a face/edge swap if the chosen width sign flips.
  const rows=await evalWgslBatch(ctx,{preamble:PARTICLE_PROJECTION_WGSL,argTypes:['f32'],returnType:'vec3<f32>',
   body:`var o=particleTurn(vec2<f32>(0,1),vec3<f32>(1,0,0));
    let a=radians(arg0);
    o=particleTurn(o,vec3<f32>(0,cos(a),sin(a)));
    o=particleTurn(o,vec3<f32>(0,1,0));
    let f=particleFrame(o,.5,true);
    let k=sqrt(.5);
    let vp=mat4x4<f32>(k,0,k,0, 0,1,0,0, -k,0,k,0, 0,0,0,1);
    let variance=particleFrameCovariance(vp,vec3<f32>(0),vec3<f32>(1,.5,.1),f,vec2<f32>(2));
    return vec3<f32>(variance.x,f[0].x,f[0].z);`,
   inputs:[[89.8],[90.2]]});
  assert.ok(Math.abs(rows[1][0]-rows[0][0])<.01,`half-aligned width variance jumped: ${rows}`);
  assert.ok(rows.every(([v,x,z])=>v<.011&&x>.7&&z>.7),'the accumulated quarter turn contributes half its angle');
 });
});
test('half-aligned ribbon retains the sense of successive turns past 180 degrees',async()=>{
 await withKaminosGpu(async ctx=>{
  const rows=await evalWgslBatch(ctx,{preamble:PARTICLE_PROJECTION_WGSL,argTypes:['f32'],returnType:'vec3<f32>',
   body:`var o=vec2<f32>(0,1);
    for(var i=0;i<i32(arg0);i++){
     o=particleTurn(o,vec3<f32>(1,0,0));
     o=particleTurn(o,vec3<f32>(0,0,1));
     o=particleTurn(o,vec3<f32>(0,1,0));
    }
    return particleFrame(o,.5,true)[0];`,inputs:[[1],[2],[3],[4]]});
  for(const [i,[x,y,z]] of rows.entries()){
   const a=(i+1)*Math.PI/4;
   assert.ok(Math.hypot(x-Math.cos(a),y,z-Math.sin(a))<.002,`turn ${i+1} lost its roll: ${rows}`);
  }
 });
});
test('optional flow orientation reuses advection without changing particle trajectory or reaction',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);await draw(0);await draw(1,{flowAlignment:0});const a=(await owner.sample()).records;
  seed(rows);await draw(0);await draw(1,{flowAlignment:1});const b=(await owner.sample()).records;
  for(let i=0;i<a.length;i++)if(i%24!==17&&i%24!==18)assert.equal(b[i],a[i]);
  assert.ok(Math.abs(b[17]-1/6)<1e-6&&Math.abs(b[18]-1/3)<1e-6,'stored direction comes from actual nonzero grid velocity');
 },{velocity:[.1,.2,.3]}));
});
import {SPLIT_FINE_PROPOSAL_WGSL} from '../src/volume-split-integral.mjs';
test('Fine acquisition proposes within the actual intersected interval while keeping the original zero-bias depth',async()=>{
 await withKaminosGpu(async ctx=>{
  const rows=await evalWgslBatch(ctx,{preamble:SPLIT_FINE_PROPOSAL_WGSL,argTypes:['f32','f32'],returnType:'f32',body:'return splitFineProposal(8,vec2<f32>(2,4),vec2<f32>(0,10),arg0,arg1,.25);',inputs:[[0,0],[1,.5],[.25,.5],[.75,.5]]});
  assert.deepEqual(rows.map(x=>Number(x)),[8,2.5,8,2.5]);
 });
});
test('particles-only source batch clears the old display when both display toggles are off',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);await draw(0,{acquisitionMode:1,capacity:16});const hidden=await draw(0,{acquisitionMode:1,capacity:16,showParticles:false,showRaymarch:false});
  for(let y=0;y<4;y++)for(let x=0;x<16;x++)assert.equal(hidden[256*y+x],0,'turning display off must not leave the preceding particle image');
 }));
});

test('indexed particle quads use the native index route with exactly the expanded route pixels',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const images=[],calls=[[],[]];
  for(const indexedQuads of [false,true])await opticalFixture(d,async({seed,draw})=>{
   const rows=new Float32Array(16*16);rows.set([.1,.2,.3,.4,-.2,0,0,1,-.25,.25,.5,.5,.1,.1,.1,0]);rows.set([.2,.1,.05,.2,.3,.25,-.1,1,-.25,.25,.5,.5,.05,.02,.01,0],16);seed(rows);images.push(await draw(0,{gain:.2,opacity:.5,radius:.3,stretch:1.5}));
  },{indexedQuads,trace:calls[Number(indexedQuads)]});
  assert.ok(images[0].some(x=>x>0),'the geometry comparison must contain visible material');
  assert.deepEqual(images[1],images[0],'indexing must preserve the exact production rendered pixels');
  assert.ok(calls[0].some(x=>x.method==='draw'&&x.args[0]===6),'expanded comparison must execute its actual native route');
  assert.ok(calls[1].some(x=>x.method==='drawIndexed'&&x.args[0]===6),'requested indexed geometry must not silently fall back to six repeated vertices');
 });
});


test('same-size particle presentation transfers optics directly with exact resolved pixels',async()=>{
 await withKaminosGpu(async({device:d})=>{
  for(const targetScale of [1,.5,2]){
   const images=[],passes=[[],[]];
   for(const fusedResolve of [false,true])await opticalFixture(d,async({seed,draw})=>{
    const rows=new Float32Array(16*16);rows.set([.1,.2,.3,.4,-.2,0,0,1,-.25,.25,.5,.5,.1,.1,.1,0]);rows.set([.2,.1,.05,.2,.3,.25,-.1,1,-.25,.25,.5,.5,.05,.02,.01,0],16);seed(rows);images.push(await draw(0,{gain:.2,opacity:.5,radius:.3,stretch:1.5,targetScale}));
   },{fusedResolve,passTrace:passes[Number(fusedResolve)]});
   assert.ok(images[0].some(x=>x>0));assert.deepEqual(images[1],images[0],'direct transfer must preserve the resolved image');
   assert.ok(passes[0].includes('material optical moment transfer'),'comparison must execute the original transfer pass');
   assert.equal(passes[1].includes('material optical moment transfer'),targetScale!==1,'only equal-size output may omit the separate transfer pass');
  }
 });
});

test('pure emission trails submit no covered fragments in the separate current-smoke draw',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const query=d.createQuerySet({type:'occlusion',count:1}),result=d.createBuffer({size:8,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC}),read=d.createBuffer({size:8,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{await opticalFixture(d,async({seed,draw})=>{
   const rows=new Float32Array(16*16);rows.set([1,0,0,0,0,0,0,1,-.2,.2,1,.2,1,0,0,0]);seed(rows);
   await draw(0,{acquisitionMode:1,capacity:16,shutterSteps:1,radius:1});
   await read.mapAsync(GPUMapMode.READ);const count=new BigUint64Array(read.getMappedRange())[0];read.unmap();assert.equal(count,0n,'current-smoke pass must reject pure emitters before rasterizing their zero contribution');
  },{state:[1,1,0,3],occlusion:{query,result,read}});}finally{query.destroy();result.destroy();read.destroy();}
 });
});

test('carried heat follows the viewing camera when the optical frame stays pinned',async()=>{
 const vp=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],inverse=vp.slice();
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  const rows=new Float32Array(16*16);rows.set([0,0,0,.4,.1,0,0,1,-.2,.2,1,.1,0,0,0,0]);
  setMaterial(()=>[0,.35,.4,1]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,coverage:{basis:'heat',heatMax:1},carrierView:1,lockIntegrationView:true};
  const marker=pixels=>pixels.findIndex((v,i)=>!(i%4)&&v===67&&pixels[i+1]===143&&pixels[i+2]===196);
  const before=marker(await draw(0,cfg)),records=(await owner.sample()).records;
  assert.ok(before>=0);
  vp[12]=.5;inverse[12]=-.5;
  const moved=marker(await draw(0,cfg));
  assert.equal(owner.read().opticalView.viewProj[12],0,'integration stays pinned');
  assert.deepEqual((await owner.sample()).records,records);
  assert.equal(moved,before+8*4,'half an NDC unit moves a heat marker eight pixels');
 },{outputSize:32,vp,inverse}));
});

test('live carrier inspection shows hottest centers, isolated bands and only actual incoming soot, without changing material',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  const rows=new Float32Array(16*16);
  rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffAge:1,smokeHandoffHeat:.5,
   reactionEnabled:false,transportEnabled:false,coverage:{basis:'heat',heatMax:1}};
  const has=(pixels,r,g,b)=>pixels.some((v,i)=>!(i%4)&&v===r&&pixels[i+1]===g&&pixels[i+2]===b&&pixels[i+3]===255);
  setMaterial(()=>[0,.35,.4,1]);seed(rows);
  const optical=await draw(0,cfg),initial=(await owner.sample()).records;
  assert.ok(initial[21]>.2&&initial[21]<.4,'seed in second heat band');
  const map=await draw(0,{...cfg,carrierView:1});
  assert.ok(has(map,67,143,196),'second band at heat .35');
  assert.ok(!has(await draw(0,{...cfg,carrierView:3}),67,143,196),'isolate lower band');
  assert.ok(has(await draw(0,{...cfg,carrierView:4}),67,143,196),'second band only');
  assert.ok(has(await draw(0,{...cfg,carrierView:1,coverage:{basis:'heat',heatMax:.4}}),255,250,223),'follows the accepted heat axis');
  assert.deepEqual((await owner.sample()).records,initial);
  assert.deepEqual(await draw(0,cfg),optical);
  const grid={...cfg,carrierView:2,birthsEnabled:false};
  const ping=p=>has(p,255,193,82);
  assert.equal(ping(await draw(0,grid)),false);
  setMaterial(()=>[0,0,.4,1]);seed(rows);await draw(0,cfg);
  assert.equal(ping(await draw(1,grid)),true,'new deposits ping');
  const total=(await owner.smokeSnapshot()).soot;
  assert.ok(total>0);
  assert.equal(ping(await draw(1,grid)),true,'pause keeps last transfer');
  assert.equal((await owner.smokeSnapshot()).soot,total);
  assert.equal(ping(await draw(1,{...grid,smokeHandoff:0})),false,'no stale pings while disabled');
  const stored=await draw(2,grid);
  assert.equal(ping(stored),false,'retained grid is distinct from arrivals');
  const peak=Math.max(...(await owner.smokeSnapshot()).records.filter((_,i)=>i%4===0));
  assert.ok(peak>0);
  const blue=Math.max(...stored.filter((_,i)=>i%4===2));
  const expected=Math.round(10+229*peak/(.01+peak));
  assert.ok(Math.abs(blue-expected)<=1,`stored soot at ${peak} should reach blue ${expected}, saw ${blue}`);
 },{outputSize:32}));
});

test('emitter soot keeps its represented amount and optical depth through a change of view and handoff',async t=>{
 await withKaminosGpu(async({device:d})=>{
  // An elongated parcel with a narrow third axis. At the origin the two
  // perspective cameras have identical pixels per unit of normal area.
  const results=[];
  for(const [x,z,radius,thicknessRadius] of [[0,6,.5,.2],[6,0,.5,.2],[0,6,.32,.2],[6,0,.32,1]]){
   const camera=new PerspectiveCamera(20,1,.1,20);
   camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.set(x,0,z);camera.lookAt(0,0,0);
   await opticalFixture(d,async({draw,owner})=>{
    const cfg={acquisitionMode:2,capacity:16,depthMode:1,depthScale:1,smokeHandoff:1,smokeGridWidth:12,
     birthsEnabled:false,exchangeEnabled:false,groupingEnabled:false,transportEnabled:false,reactionEnabled:false,
     radius,stretch:1.5,thicknessRadius,emitterDepthScale:.6,parcelDensity:1,
     coverage:{opacity:[[0,.75],[1,.75]]}};
    await draw(0,cfg);
    const parcel=new Float32Array(24);
    parcel[3]=10;parcel[11]=1;
    parcel.set([.4,0,1,.5,0,.125,.5,0],16);
    assert.ok(owner.submitMaterialQuery(0,(_,frame)=>{
     d.queue.writeBuffer(frame.particles,0,parcel);
     d.queue.writeBuffer(frame.birthGenerations,0,new Uint32Array([1]));
    }).available);
    const tau=pixels=>{
     let total=0;
     for(let i=3;i<pixels.length;i+=4)total-=Math.log1p(-pixels[i]/255);
     return total;
    };
    const original=tau(await draw(0,{...cfg,parcelDensity:0}));
    const before=tau(await draw(0,cfg));
    const after=tau(await draw(1,cfg));
    const {soot,heat}=await owner.smokeSnapshot();
    const legacy=tau(await draw(1,{...cfg,parcelDensity:0}));
    const restored=tau(await draw(1,cfg));
    const dimmed=tau(await draw(1,{...cfg,emitterDepthScale:.3}));
    results.push({x,z,radius,thicknessRadius,soot,heat,original,before,after,legacy,restored,dimmed});
   },{...cameraView(camera),outputSize:64,materialQuery:true});
  }
  // The near-axis projected integral includes opacity, extinction and camera
  // gain. Allow for the finite ray step and RGBA8 quantization at the tails.
  const volume=.4**2*.5,scale=32/(6*Math.tan(Math.PI/18));
  const tau=volume*.5*2*.6*.75*scale**2;
  t.diagnostic(JSON.stringify({tau,results}));
  for(const m of results){
   const details=JSON.stringify(results);
   assert.ok(Math.abs(m.soot-volume*.5)<1e-6&&Math.abs(m.heat-volume*.125)<1e-6,details);
   for(const value of [m.before,m.after,m.dimmed*2])assert.ok(Math.abs(value/tau-1)<.06,details);
   assert.equal(m.restored,m.after);
   assert.ok(Math.abs(m.legacy-m.after)>1,details);
  }
 });
});

test('spent soot transfers once into a persistent grid instead of vanishing with its carrier',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);
  const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const settings={acquisitionMode:1,capacity:16,depthMode:1,depthScale:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffAge:1,smokeHandoffHeat:.1,smokeHandoffFuel:.02,reactionEnabled:false,transportEnabled:false};
  await draw(0,settings);await draw(1,settings);
  const records=(await owner.sample()).records;
  assert.equal(records[3],0,'eligible spent soot must release the original carrier slot');
  const transferred=await owner.smokeSnapshot();
  assert.ok(transferred.soot>0,'retiring the carrier must leave actual soot in the grid');
  assert.equal(owner.read().depthField.precomputed,false,'a transferring grid needs raw depth');
  await draw(1,settings);
  assert.equal((await owner.smokeSnapshot()).soot,transferred.soot,'holding active transfer preserves the soot');
  await draw(1,{...settings,smokeHandoff:0});
  assert.equal(owner.read().depthField.precomputed,false,'the retained grid still reads cumulative depth after transfer stops');
  const held=await owner.smokeSnapshot();assert.equal(held.soot,transferred.soot,'paused redraws neither redeposit nor decay smoke');
  await draw(2,settings);
  const evolved=await owner.smokeSnapshot();assert.ok(evolved.soot>0&&evolved.soot<held.soot,'the persistent grid continues after the originating particle is gone');
 }));
});

test('automatic live draw lists omit released smoke carriers without CPU count readback',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={autoCull:true,acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffAge:1,reactionEnabled:false,transportEnabled:false};
  await draw(0,cfg);const first=await owner.drawListSnapshot();assert.equal(first.count,1);assert.deepEqual(first.slots,[0]);
  await draw(1,{...cfg,birthsEnabled:false});const after=await owner.drawListSnapshot();assert.equal(after.count,0);assert.deepEqual(after.slots,[]);
  assert.ok((await owner.smokeSnapshot()).soot>0);
 }));
});

test('smoke handoff conserves reference optical volume, stops new transfers, and resets explicitly',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);
  const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,depthScale:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffAge:1,radius:.2,stretch:2,expansion:0,reactionEnabled:false,transportEnabled:false};
  await draw(0,cfg);const before=(await owner.sample()).records;
  const radius=before[16]*cfg.radius,expected=before[22]*6.1281*radius*radius*cfg.stretch*before[19];
  await draw(1,{...cfg,birthsEnabled:false});const transferred=await owner.smokeSnapshot();
  assert.ok(Math.abs(transferred.soot-expected)<expected*1e-5,`${transferred.soot} vs reference optical volume ${expected}`);
  await draw(2,{...cfg,smokeHandoff:0,birthsEnabled:false});
  const off=await owner.smokeSnapshot();assert.ok(off.soot>0&&off.soot<transferred.soot,'off preserves and transports existing smoke');
  owner.reset();await draw(2,{...cfg,smokeHandoff:0,birthsEnabled:false});assert.equal((await owner.smokeSnapshot()).soot,0,'explicit reset clears transferred state');
 }));
});

test('grid transfer curve targets a cumulative share by heat, independent of the optical axis and thresholds',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,.25,.4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,refresh:0,depthMode:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffSteps:30,smokeHandoffAge:100,smokeHandoffHeat:0,smokeHandoffSupport:50,reactionEnabled:false,transportEnabled:false,smokeLife:1e9,cooling:1e9};
  await draw(0,cfg);
  const initial=(await owner.sample()).records,s=opticalParticleSettings(cfg),heat=initial[21];
  assert.ok(heat>0&&initial[19]>0&&initial[22]>0);
  const volume=6.1281*(initial[16]*s.radius*2)**2*s.stretch*initial[19]*.5;
  async function check(step,heatMax,share,{points=[[0,1],[1,0]],enabled=true,smokeHandoff=1}={}){
   const coverage={basis:'mixing',heatMax,footprint:[[0,2],[1,2]],opacity:[[0,.5],[1,.5]],scale:[[0,1],[1,3]],thickness:[[0,1],[1,2]],gridTransfer:{enabled,points}};
   await draw(step,{...cfg,birthsEnabled:false,coverage,smokeHandoff});
   const p=(await owner.sample()).records,grid=await owner.smokeSnapshot();
   assert.ok(Math.abs(p[19]/initial[19]-(1-share))<1e-5,'retained share at step '+step+' was '+p[19]/initial[19]);
   assert.ok(Math.abs(grid.soot/volume/initial[22]-share)<1e-5,'soot share at step '+step);
   assert.ok(Math.abs(grid.heat/volume/heat-share)<1e-5,'heat share at step '+step);
   assert.equal(p[3]>0,share<1);
  }
  await check(0,2*heat,0); // held
  await check(1,2*heat,0,{enabled:false});
  await check(2,2*heat,.5);
  await check(3,2*heat,.5); // plateau
  await check(4,heat,.5); // lower target cannot pull smoke back
  await check(5,4*heat,.5,{smokeHandoff:0});
  await check(6,4*heat,.75);
  await check(7,heat,1,{points:[[0,1],[1,1]]});

  // Actual cooling halves the heat each step. Transfer reads the state
  // entering that step, before the next reaction.
  seed(rows);
  const cooling={...cfg,reactionEnabled:true,cooling:1/Math.LN2,coverage:{heatMax:heat,gridTransfer:{enabled:true,points:[[0,1],[.25,1],[.5,.5],[1,0]]}}};
  await draw(0,cooling);
  for(const [step,left] of [[1,1],[2,.5],[3,0]]){
   await draw(step,{...cooling,birthsEnabled:false});
   const p=(await owner.sample()).records;
   assert.ok(Math.abs(p[19]/initial[19]-left)<1e-5,'cooling into transfer at step '+step);
   assert.equal(p[3]>0,left>0);
  }
 }));
});

test('gradual smoke surrender conserves the combined optical amount through completion',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,refresh:0,depthMode:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffSteps:4,smokeHandoffSupport:0,reactionEnabled:false,transportEnabled:false,smokeLife:1e9};
  await draw(0,cfg);const initial=(await owner.sample()).records,volume=6.1281*(initial[16]*opticalParticleSettings(cfg).radius)**2*opticalParticleSettings(cfg).stretch;
  const expected=initial[22]*volume*initial[19];
  for(let step=1;step<=4;step++){
   await draw(step,{...cfg,birthsEnabled:false});const particle=(await owner.sample()).records,grid=await owner.smokeSnapshot();
   assert.ok(Math.abs(particle[19]/initial[19]-(1-step/4))<1e-5,'the retained optical interval surrenders linearly');
   assert.ok(Math.abs(grid.soot+particle[22]*volume*particle[19]-expected)<expected*1e-5,'grid plus carrier preserves the represented soot amount');
   assert.equal(particle[3]>0,step<4,'slot stays live until the transfer completes');
  }
 }));
});

test('the smoke handoff retains supports narrower than the receiving grid bandwidth',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffSupport:.5,radius:.05,reactionEnabled:false,transportEnabled:false};
  await draw(0,cfg);await draw(1,{...cfg,birthsEnabled:false});assert.ok((await owner.sample()).records[3]>0);assert.equal((await owner.smokeSnapshot()).soot,0,'narrow cold material is still a particle');
  await draw(2,{...cfg,birthsEnabled:false,radius:4});assert.equal((await owner.sample()).records[3],0);assert.ok((await owner.smokeSnapshot()).soot>0,'broad material can surrender');
 }));
});

test('persistent smoke follows Fine velocity after its original carrier is released',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:8,reactionEnabled:false,transportEnabled:false};
  await draw(0,cfg);await draw(1,{...cfg,birthsEnabled:false});const before=await owner.smokeSnapshot();
  await draw(2,{...cfg,birthsEnabled:false,transportEnabled:true,flow:1});const after=await owner.smokeSnapshot();
  const center=s=>{let n=0,m=0;for(let i=0;i<s.records.length;i+=4){const v=s.records[i];n+=v*(-1+(i/4%s.shape[0]+.5)*2/s.shape[0]);m+=v;}return n/m;};
  assert.ok(Math.abs(center(after)-center(before)-.25)<1e-5,'grid smoke moves by the sampled Fine velocity rather than staying at old particle centers');
 },{velocity:[.25,0,0],backtrace:1}));
});

test('smoke grid resizing preserves concentrated soot, heat and unfinished carrier transfer',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,.15,.4,1]);const rows=new Float32Array(16*16);
  rows.set([0,0,0,.4,-.35,.1,.23,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4,smokeHandoffSteps:4,
   reactionEnabled:false,transportEnabled:false,smokeLife:1e9,cooling:1e9};
  await draw(0,cfg);cfg.birthsEnabled=false;
  await draw(1,cfg);const before=await owner.smokeSnapshot(),held=await owner.sample();
  assert.ok(before.soot>0&&before.heat>0);
  for(const width of [8,7,3]){
   await draw(1,{...cfg,smokeGridWidth:width,smokeHandoff:0});
   const grid=await owner.smokeSnapshot();
   assert.deepEqual(grid.shape,[width,width,width]);
   for(const key of ['soot','heat'])assert.ok(Math.abs(grid[key]/before[key]-1)<1e-5,key);
   assert.deepEqual((await owner.sample()).records,held.records);
   if(width===8)for(let z=0;z<8;z++)for(let y=0;y<8;y++)for(let x=0;x<8;x++){
    const old=4*((x>>1)+4*((y>>1)+4*(z>>1))),next=4*(x+8*(y+8*z));
    assert.deepEqual(grid.records.slice(next,next+2),before.records.slice(old,old+2));
   }
  }
  for(let step=2;step<=4;step++){
   await draw(step,{...cfg,smokeGridWidth:5});
   assert.ok(Math.abs((await owner.smokeSnapshot()).soot/before.soot-step)<1e-5,'transfer continues across resize');
   assert.equal((await owner.sample()).records[3]>0,step<4);
  }
 }));
});

test('rejecting an oversized smoke grid resize preserves the next simulation interval',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(()=>[0,0,.4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,.4,0,0,0,1,-.2,.2,1,.1,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4,reactionEnabled:false,transportEnabled:false,birthsEnabled:true,smokeLife:10};
  await draw(0,cfg);await draw(1,{...cfg,birthsEnabled:false});const before=await owner.smokeSnapshot();
  await assert.rejects(draw(2,{...cfg,birthsEnabled:false,smokeGridWidth:1000000}),/grid exceeds effective GPU capacity/);
  await draw(2,{...cfg,birthsEnabled:false});const after=await owner.smokeSnapshot();
  assert.ok(Math.abs(after.soot/before.soot-Math.exp(-.1))<1e-5,'a rejected option edit must not consume the simulation step');
 }));
});

test('reset and clearSmoke release the persistent smoke route before changing inspection mode, with clearSmoke keeping live carriers intact',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,.3,0,0,0,1,-.2,.2,1,.25,1,.4,.1,0]);seed(rows);
  await draw(0,{acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4});
  const carriersBefore=(await owner.sample()).records;
  assert.ok(carriersBefore[3]>0,'live carrier exists before clearSmoke');
  owner.clearSmoke();
  assert.equal((await owner.smokeSnapshot()).active,false,'clearSmoke drops retained smoke grid');
  await draw(0,{acquisitionMode:1,capacity:16,smokeHandoff:0,depthMode:0,debugView:1});
  assert.deepEqual((await owner.sample()).records,carriersBefore,'clearSmoke preserves live carriers in place across diagnostic view');
  await draw(0,{acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4});
  owner.reset();await draw(0,{smokeHandoff:0,depthMode:0,debugView:1});
  assert.equal((await owner.smokeSnapshot()).active,false);
 }));
});

for(const transition of ['inspection','pre-draw view','cohort','disable'])test('persistent smoke validates '+transition+' before rendering',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({draw,owner})=>{
  const cfg={enabled:true,acquisitionMode:1,refresh:0,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4};
  if(transition==='inspection')assert.throws(()=>owner.validateSettings(cfg,{inspectionView:true}),/ordinary camera/);
  if(transition==='pre-draw view')assert.throws(()=>owner.validateView(cfg),/persistent smoke/i);
  if(transition==='cohort'){owner.setLiveCohort({view:'original'});assert.throws(()=>owner.validateSettings(cfg),/ordinary camera/);}
  if(transition==='disable'){await draw(0,cfg);assert.doesNotThrow(()=>owner.validateSettings({...cfg,enabled:false,depthMode:0,smokeHandoff:0}));}
 }));
});

test('hot, fuel-rich, or intrinsically glowing carriers are not surrendered',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,smokeHandoff:1,smokeGridWidth:4,reactionEnabled:false,transportEnabled:false};
  for(const [state,emission] of [[[0,.5,4,1],0],[[1,0,4,1],0],[[0,0,4,1],1]]){
   setMaterial(()=>state);const rows=new Float32Array(16*16);rows.set([emission,0,0,4,0,0,0,1,-.2,.2,1,.1,emission,0,0,0]);seed(rows);
   await draw(0,cfg);await draw(1,{...cfg,birthsEnabled:false});
   assert.ok((await owner.sample()).records[3]>0,`carrier remains for ${JSON.stringify(state)}, glow ${emission}`);
   assert.equal((await owner.smokeSnapshot()).soot,0);
  }
 }));
});

test('persistent smoke uses current incident light and clips against current opaque depth',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const light=d.createTexture({size:[1,1,1],dimension:'3d',format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const masks=d.createBuffer({size:4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST}),planes=d.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});d.queue.writeBuffer(masks,0,new Uint32Array([0x3fffffff]));
  const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1.5;
  const view={...cameraView(camera),transparent:false,incident:{texture:light,masks,planes,generation:1,frame:1}};
  const illuminate=v=>d.queue.writeTexture({texture:light},new Float32Array([v,0,0,0]),{},[1,1,1]);
  try{await opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
   setMaterial(()=>[0,0,4,1]);const rows=new Float32Array(16*16);rows.set([0,0,0,4,0,0,0,1,-.2,.2,1,.3,0,0,0,0]);seed(rows);
   const cfg={acquisitionMode:1,capacity:16,depthMode:1,depthSlices:8,depthScale:1,radius:.8,smokeHandoff:1,smokeGridWidth:4,reactionEnabled:false,transportEnabled:false};
   illuminate(2);await draw(0,cfg);const lit=await draw(1,{...cfg,birthsEnabled:false});const material=(await owner.smokeSnapshot()).soot;
   const sum=p=>{let n=0;for(let y=0;y<4;y++)for(let x=0;x<4;x++)n+=p[y*256+x*4];return n;};
   assert.equal((await owner.sample()).records[3],0);assert.ok(sum(lit)>0,'the grid itself scatters shared light');
   illuminate(0);const dark=await draw(1,cfg);assert.equal(sum(dark),0,'old captured light is not retained by the smoke field');
   illuminate(2);view.depth=0;const blocked=await draw(1,cfg);
   assert.equal((await owner.smokeSnapshot()).soot,material,'appearance edits do not alter persistent soot');
   owner.reset();const empty=await draw(1,{...cfg,smokeHandoff:0,birthsEnabled:false});assert.deepEqual(blocked,empty,'opaque foreground clips the grid integral to the ordinary empty background');
  },view);}finally{light.destroy();masks.destroy();planes.destroy();}
 });
});

test('an empty persistent grid does not spread depth slices across the whole Fine box',async()=>{
 const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1.5;
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,setMaterial})=>{
  setMaterial(p=>p[2]>0?[0,1,4,1]:[1,1,0,3]);
  const rows=new Float32Array(16*16);rows.set([1,.4,.1,0,0,0,-.05,1,-.2,.2,1,.3,1,.4,.1,0]);rows.set([0,0,0,4,0,0,.05,1,-.2,.2,1,.3,0,0,0,0],16);seed(rows);
  const cfg={acquisitionMode:1,capacity:16,depthMode:1,depthSlices:4,depthScale:1,radius:.8,reactionEnabled:false,transportEnabled:false};
  const baseline=await draw(0,cfg),empty=await draw(0,{...cfg,smokeHandoff:1,smokeGridWidth:4});
  assert.deepEqual(empty,baseline,'empty auxiliary state must preserve ordinary particle depth resolution');
 },{...cameraView(camera),transparent:false}));
});

test('surrendered foreground soot still occludes a retained rear flame',async()=>{
 const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1.5;const view=cameraView(camera);
 view.transparent=false;
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
  setMaterial(p=>p[2]>0?[0,0,4,1]:[1,1,0,3]);
  const rows=new Float32Array(16*16);rows.set([1,.4,.1,0,0,0,-.5,1,-.2,.2,1,.3,1,.4,.1,0]);rows.set([0,0,0,4,0,0,.5,1,-.2,.2,1,.3,0,0,0,0],16);seed(rows);
  const settings={acquisitionMode:1,capacity:16,depthMode:1,depthSlices:8,depthScale:1,radius:.8,smokeHandoff:1,smokeGridWidth:4,smokeHandoffFuel:1,reactionEnabled:false,transportEnabled:false};
  await draw(0,settings);
  const occluded=await draw(1,settings),clear=await draw(1,{...settings,opacity:0});
  assert.equal((await owner.sample()).records[27],0,'foreground smoke must actually have left the carrier pool');
  const sum=x=>{let n=0;for(let y=1;y<3;y++)for(let xx=1;xx<3;xx++)n+=x[y*256+xx*4];return n;};
  assert.ok(sum(clear)>0,'rear flame must be visible without extinction');
  assert.ok(sum(occluded)<sum(clear)*.8,`transferred soot must remain in the optical integral: ${sum(occluded)} vs ${sum(clear)}`);
 },view));
});

test('depth field suppresses a rear flame through foreground smoke without sorting particles',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1.5;const view=cameraView(camera);
  await opticalFixture(d,async({seed,draw,owner,setMaterial})=>{
   const rows=new Float32Array(16*16),pixels=p=>{let sum=0;for(let y=1;y<3;y++)for(let x=1;x<3;x++)sum+=p[y*256+x*4];return sum;};
   const config={depthMode:1,depthSlices:8,depthScale:1,radius:.8,stretch:1.1,pixelFloor:0};
   setMaterial(p=>p[2]>0?[0,0,4,0]:[1,1,0,3]);rows.set([1,.4,.1,0,0,0,-.5,1,-.5,.5,1,2,1,.4,.1,0]);rows.set([0,0,0,0,0,0,.5,1,-.5,.5,1,1,0,0,0,0],16);seed(rows);
   const behind=await draw(0,config),held=(await owner.sample()).records;
   const more=await draw(0,{...config,depthSlices:16});assert.deepEqual((await owner.sample()).records,held,'changing slices preserves retained material');
   assert.ok(pixels(more)<=pixels(behind)+4,'separated layers remain occluded at higher depth resolution');
   setMaterial(p=>p[2]<0?[0,0,4,0]:[1,1,0,3]);rows.set([1,.4,.1,0,0,0,.5,1,-.5,.5,1,1,1,.4,.1,0]);rows.set([0,0,0,0,0,0,-.5,1,-.5,.5,1,2,0,0,0,0],16);seed(rows);
   const inFront=await draw(0,config);const mixedOne=await draw(0,{...config,depthSlices:1});const fractionalFront=await draw(0,{...config,depthSlices:1,depthMode:2});assert.ok(pixels(fractionalFront)>pixels(mixedOne),'fractional source depth differs from uniform mixing inside a slice');assert.ok(pixels(inFront)>0,`front light is visible: ${pixels(inFront)}, behind ${pixels(behind)}`);
   assert.ok(pixels(behind)<pixels(inFront)*.4,`foreground smoke must attenuate rear light: ${pixels(behind)} vs ${pixels(inFront)}`);
   const swapped=rows.slice();swapped.set(rows.slice(16,32));swapped.set(rows.slice(0,16),16);seed(swapped);assert.deepEqual(await draw(0,config),inFront,'particle order does not change depth visibility');
   const resized=await draw(0,{...config,depthScale:.5,targetScale:.5});assert.ok(resized.some(x=>x>0),'different visibility and draw resolutions produce real output');assert.equal((await owner.sample()).state.depthField.width,1);
  },view);
 });
});
test('captured light can be removed while inherited extinction and retained material persist',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,3,0,0,0,1,-.5,.5,1,1,0,0,0,0]);seed(rows);
  const lit=await draw(),records=(await owner.sample()).records;
  const dark=await draw(0,{scatteredGain:0});assert.deepEqual((await owner.sample()).records,records);
  const old=await draw(8,{refresh:0,smokeLife:1000,scatteredLife:1});assert.deepEqual((await owner.sample()).records.slice(4,8),records.slice(4,8),'light lifetime does not alter captured extinction');assert.notDeepEqual(old,lit,'short light lifetime quenches old illumination');
  let light=0,opacity=0;for(let y=0;y<4;y++)for(let x=0;x<4;x++){light+=dark[y*256+x*4];opacity=Math.max(opacity,dark[y*256+x*4+3]);}
  assert.equal(light,0,'captured illumination is independent of intrinsic emission');assert.ok(opacity>50,'removing illumination must keep inherited smoke');assert.notDeepEqual(lit,dark);
 }));
});
test('equal horizontal and vertical particle radii produce a visible round footprint',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);const image=await draw(0,{stretch:1});
  assert.ok(image.some((x,i)=>i%4!==3&&x>0),'isotropic covariance must not generate invalid vertex coordinates');
 }));
});
test('fractional depth preserves an isolated carrier self transfer when harmless range anchors change',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1;const view=cameraView(camera);
  await opticalFixture(d,async({seed,draw})=>{
   const rows=new Float32Array(16*16);rows.set([.1,.05,.01,0,0,0,.5,1,-.5,.5,1,1,.1,.05,.01,0]);seed(rows);const settings={depthMode:2,depthSlices:7,depthScale:1,radius:.6};const alone=await draw(0,settings);assert.ok(alone.some((v,i)=>i%4===0&&v>0),'isolated source is actually visible');
   rows.set([0,0,0,0,0,0,-.5,1,-.5,.5,1,1,0,0,0,0],16);seed(rows);const range=await draw(0,settings);
   for(let y=0;y<4;y++)for(let x=0;x<16;x++)assert.ok(Math.abs(alone[y*256+x]-range[y*256+x])<=1,'a negligible far source cannot change isolated self attenuation');
  },{...view,state:p=>p[2]>0?[1,1,2,3]:[0,0,5e-7,0]});
 });
});
test('subpixel smoke survives coarse visibility deposition instead of vanishing between atlas samples',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=1.5;const view=cameraView(camera);
  await opticalFixture(d,async({seed,draw})=>{
   const rows=new Float32Array(16*16),settings={depthMode:1,depthSlices:8,depthScale:.25,radius:.001,stretch:1,pixelFloor:.5};
   rows.set([4,2,1,0,-.6,0,-.5,1,-.5,.5,1,1,4,2,1,0]);seed(rows);const alone=await draw(0,settings);
   rows.set([0,0,0,0,-.3,0,.5,1,-.5,.5,1,1,0,0,0,0],16);seed(rows);const smoke=await draw(0,settings);
   let a=0,b=0;for(let y=0;y<4;y++)for(let x=0;x<4;x++){a+=alone[y*256+x*4];b+=smoke[y*256+x*4];}assert.ok(a>0);assert.ok(b<a*.9,`coarse smoke must attenuate: ${b} vs ${a}`);
  },{...view,state:p=>p[2]>0?[0,0,100,0]:[1,1,0,3]});
 });
});
test('actual composition is independent of represented optical length and legacy proxy seed settings',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const states=[];
  for(const coupling of [0,1])for(const length of [.25,1]){
   const rows=new Float32Array(16*16);rows.set([.2,.1,.05,.3,0,0,0,1,0,length,1,.25,.2,.1,.05,0]);seed(rows);
   await draw(0,{reactionSupportCoupling:coupling,reactionSeedLength:.5});const r=(await owner.sample()).records;
   assert.equal(r[19],length,'represented optical length retains its independent value');states.push(r.slice(20,24));
  }
  for(const state of states)assert.deepEqual(state,states[0],'material comes from the grid, not optical support or legacy reserve knobs');assert.equal(states[0][0],1);
 }));
});
test('a carrier exiting the single grid retires while stationary in-domain material survives',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);rows.set([1,.5,.1,.3,.9,0,0,1,0,.25,1,.25,1,.5,.1,0]);seed(rows);await draw();upload(new Float32Array(16*16));await draw(1);
  assert.equal((await owner.sample()).records[3],0,'a boundary crossing must remove the optical carrier');
 },{velocity:[.5,0,0],backtrace:1}));
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);rows.set([1,.5,.1,.3,0,0,0,1,0,.25,1,.25,1,.5,.1,0]);seed(rows);await draw();upload(new Float32Array(16*16));await draw(1);
  assert.ok((await owner.sample()).records[3]>0,'zero velocity is valid inside the domain');
 },{backtrace:1}));
});

test('compact renewal readback distinguishes real observations, placed births, replacements and expiry',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw,upload})=>{
  const rows=new Float32Array(16*16);rows.set([0,0,0,2,0,0,0,1,0,.25,1,.25,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:1,refresh:1,renewalDiagnostics:true,maxAge:2};await draw(0,cfg);
  assert.equal(typeof owner.statistics,'function','the actual GPU population supplies a compact readout');
  const first=await owner.statistics();assert.equal(first.active,1);assert.equal(first.evaluated,1);assert.equal(first.valid,1);assert.equal(first.placed,1);assert.equal(first.overwritten,0);assert.equal(first.extinctive,1);
  await draw(1,cfg);const next=await owner.statistics();assert.equal(next.placed,1);assert.equal(next.overwritten,1);assert.equal(next.active,1);
  upload(new Float32Array(16*16));await draw(4,{...cfg,refresh:0});const last=await owner.statistics();assert.equal(last.active,0);assert.equal(last.placed,0);assert.equal(last.expired,1);assert.equal(last.valid,0);assert.equal(last.overwriteUpdates,null);
 }));
});
async function withExtinctionFixture(d,run,options={}){
 const grid=d.createTexture({size:[4,4,4],dimension:'3d',format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 const voxels=new Float32Array(4*4*4*4);for(let i=0;i<64;i++)voxels[4*i+3]=options.sigma??4;
 d.queue.writeTexture({texture:grid},voxels,{bytesPerRow:64,rowsPerImage:4},[4,4,4]);
 const field={status:'encoded',texture:grid,frame:0,expectedFrame:0,generation:1,coefficientLengthSpace:'volume-local',dimensions:[4,4,4],localMin:[-1,-1,-1],localMax:[1,1,1]};
 const camera=new PerspectiveCamera(45,1,.1,20);camera.coordinateSystem=WebGPUCoordinateSystem;camera.position.z=4;camera.updateProjectionMatrix();camera.updateMatrixWorld();const vp=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
 try{await opticalFixture(d,x=>run({...x,field}),{vp:vp.toArray(),inverse:vp.clone().invert().toArray(),depthZeroToOne:true,transparent:options.transparent??false,gridExtinction:field,allowUnavailableGridExtinction:options.allowUnavailableGridExtinction,profiles:options.profiles});}finally{grid.destroy();}
}
const centerLight=image=>image[256+4]+image[256+8]+image[512+4]+image[512+8];
test('independent grid extinction hides a rear particle without changing retained state and off remains exact',async()=>{
 await withKaminosGpu(async({device:d})=>withExtinctionFixture(d,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);rows.set([1,.4,.1,.1,0,0,-.5,1,0,.25,1,.3,1,.4,.1,0]);seed(rows);
  const cfg={depthMode:1,depthSlices:8,depthScale:1,radius:1,pixelFloor:0};const plain=await draw(0,cfg),records=(await owner.sample()).records;
  const guarded=await draw(0,{...cfg,fillExtinction:1});assert.ok(centerLight(guarded)<centerLight(plain)*.6,'foreground grid opacity must attenuate actual rendered source light');assert.deepEqual((await owner.sample()).records,records,'visibility controls preserve the medium');
  const suppressed=await draw(0,{...cfg,extinctionView:2});assert.ok(centerLight(suppressed)>0,'suppressed-light view exposes the consequential missing opacity');
  assert.deepEqual(await draw(0,{...cfg,fillExtinction:0}),plain,'turning assist off restores exact baseline pixels');
 }));
});
test('same-size assist uses one presentation pass and exact off restores the unassisted pass set',async()=>{
 const profiles=[];
 await withKaminosGpu(async({device:d})=>withExtinctionFixture(d,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);rows.set([1,.4,.1,.1,0,0,-.5,1,0,.25,1,.3,1,.4,.1,0]);seed(rows);
  const cfg={depthMode:2,depthSlices:8,depthScale:1,radius:1};
  const drawPasses=async patch=>{profiles.length=0;const pixels=await draw(0,{...cfg,...patch});return {pixels,passes:[...profiles],state:owner.read()};};
  await draw(0,cfg);const initial=await drawPasses({}),on=await drawPasses({fillExtinction:1}),off=await drawPasses({fillExtinction:0});
  assert.equal(on.state.gridAssist.effective,'current-single-grid-extinction');
  assert.ok(on.passes.includes('gridExtinction'));
  assert.ok(centerLight(on.pixels)<centerLight(initial.pixels)*.8);
  assert.equal(off.state.gridAssist.effective,'off');
  assert.deepEqual(off.passes,initial.passes);
  assert.deepEqual(off.pixels,initial.pixels);
  assert.ok(!on.passes.includes('resolve'),'the assist must apply transmission directly in same-size presentation');
 },{profiles}));
});
test('Fill toggles do not reallocate the ordinary particle depth textures',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const allocations=[];const device=new Proxy(d,{get(target,key){
   if(key==='createTexture')return desc=>{allocations.push(desc.label);return target.createTexture(desc);};
   const value=target[key];return typeof value==='function'?value.bind(target):value;
  }});
  await withExtinctionFixture(device,async({seed,draw,owner})=>{
   const rows=new Float32Array(16*16);rows.set([1,.4,.1,.1,0,0,-.5,1,0,.25,1,.3,1,.4,.1,0]);seed(rows);
   const cfg={depthMode:1,depthSlices:8,depthScale:1,radius:1};
   await draw(0,cfg);const off=owner.read().depthField;
   await draw(0,{...cfg,fillExtinction:1});const on=owner.read().depthField;
   await draw(0,cfg);assert.equal(owner.read().depthField.bytes,off.bytes);
   assert.ok(on.bytes>off.bytes,'active grid memory still appears in the budget');
   assert.equal(allocations.filter(label=>label==='particle per-slice optical depth').length,1);
   assert.equal(allocations.filter(label=>label==='particle slice depth or visibility').length,1);
   assert.equal(off.precomputed,true);
   assert.equal(on.precomputed,false);
   assert.equal(owner.read().depthField.precomputed,true);
  });
 });
});
test('zero independent extinction cannot add opacity already represented by particles',async()=>{
 await withKaminosGpu(async({device:d})=>withExtinctionFixture(d,async({seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([.2,.1,.05,2,0,0,0,1,0,.25,1,.3,.2,.1,.05,0]);seed(rows);const cfg={depthMode:2,depthSlices:8,depthScale:1,radius:1};
  const baseline=await draw(0,cfg);assert.deepEqual(await draw(0,{...cfg,fillExtinction:1}),baseline,'a zero deficit preserves the complete original transfer');
 },{sigma:0}));
});
test('grid extinction contributes background opacity even when no particles cover it',async()=>{
 await withKaminosGpu(async({device:d})=>withExtinctionFixture(d,async({seed,draw})=>{
  seed(new Float32Array(16*16));const p=await draw(0,{depthMode:1,depthSlices:8,depthScale:1,fillExtinction:1});assert.ok(p[256+4+3]>150,'terminal transmission includes independent smoke without a particle footprint');
 },{transparent:true}));
});
test('stale independent extinction is refused before changing retained state',async()=>{
 await withKaminosGpu(async({device:d})=>withExtinctionFixture(d,async({seed,draw,owner,field})=>{
  const rows=new Float32Array(16*16);rows.set([1,.4,.1,0,0,0,0,1,0,.25,1,.3,1,.4,.1,0]);seed(rows);const cfg={depthMode:1,depthSlices:8,depthScale:1};await draw(0,cfg);const old=(await owner.sample()).records;field.expectedFrame=1;
  await assert.rejects(()=>draw(0,{...cfg,fillExtinction:1}),/extinction.*(stale|current)|current.*extinction/i);assert.deepEqual((await owner.sample()).records,old);
 }));
});


test('paused renewal readouts preserve the last population update and its tracking provenance',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([0,0,0,2,0,0,0,1,0,.25,1,.25,0,0,0,0]);seed(rows);
  const cfg={acquisitionMode:1,capacity:1,refresh:1,renewalDiagnostics:true};await draw(0,cfg);await draw(1,cfg);const next=await owner.statistics();assert.equal(next.overwritten,1);
  await draw(1,{...cfg,fillExtinction:0});const paused=await owner.statistics();assert.equal(paused.overwritten,1,'presentation redraw cannot erase actual replacement');assert.equal(paused.placed,1);assert.equal(paused.reactionDelta,1);assert.deepEqual(paused.renewal,next.renewal);assert.ok(paused.identity.frame>paused.renewal.frame,'readout and renewal clocks remain distinguishable');
  await draw(2,{...cfg,renewalDiagnostics:false});await draw(2,cfg);const untracked=await owner.statistics();assert.equal(untracked.overwritten,null,'enabling diagnostics on pause cannot invent past counters');assert.equal(untracked.renewal.tracked,false);
 }));
});
test('unavailable grid assist can explicitly suspend at a live host without changing the original transfer',async()=>{
 await withKaminosGpu(async({device:d})=>withExtinctionFixture(d,async({seed,draw,owner,field})=>{
  const rows=new Float32Array(16*16);rows.set([1,.4,.1,.1,0,0,-.5,1,0,.25,1,.3,1,.4,.1,0]);seed(rows);const cfg={depthMode:1,depthSlices:8,depthScale:1};const plain=await draw(0,cfg),records=(await owner.sample()).records;
  for(const unavailable of [{expectedFrame:1},{exterior:{}},{texture:null}]){
   const old={...field};Object.assign(field,unavailable);assert.deepEqual(await draw(0,{...cfg,fillExtinction:1}),plain,'unsupported assist uses the exact unassisted transfer');const state=owner.read();assert.equal(state.gridAssist.requested,true);assert.equal(state.gridAssist.effective,'unavailable');assert.ok(state.gridAssist.reason);assert.equal(state.gridAssist.effectiveStrength,0);assert.deepEqual((await owner.sample()).records,records);Object.assign(field,old);
  }
 },{allowUnavailableGridExtinction:true}));
});

test('paused rendering cannot advance the next rotating birth slot',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([0,0,0,2,0,0,0,1,0,.25,1,.25,0,0,0,0]);seed(rows);const cfg={acquisitionMode:1,capacity:5,refresh:1,renewalDiagnostics:true};await draw(0,cfg);await draw(1,cfg);await draw(1,cfg);await draw(2,cfg);assert.ok((await owner.sample()).records[2*24+3]>0,'the third actual birth belongs to slot2 despite a paused redraw');
 }));
});

test('paused lifetime edits defer retirement and preserve renewal provenance until the next update',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{
  const rows=new Float32Array(16*16);rows.set([0,0,0,2,0,0,0,1,0,.25,1,.25,0,0,0,0]);seed(rows);const cfg={acquisitionMode:1,capacity:5,refresh:0,renewalDiagnostics:true};await draw(0,cfg);await draw(2,cfg);const before=(await owner.sample()).records,stats=await owner.statistics();await draw(2,{...cfg,maxAge:1});assert.deepEqual((await owner.sample()).records,before,'paused lifetime edits cannot retire material outside a population update');assert.deepEqual((await owner.statistics()).renewal,stats.renewal);assert.equal((await owner.statistics()).expired,stats.expired);await draw(3,{...cfg,maxAge:1});const after=await owner.statistics();assert.equal(after.active,0);assert.equal(after.expired,1);assert.equal(after.renewal.step,3);
 }));
});

test('birth-only source-focused updates clear renewal counters even with carrier advance disabled',async()=>withKaminosGpu(async({device:d})=>opticalFixture(d,async({owner,seed,draw})=>{const rows=new Float32Array(16*16);for(let i=0;i<16;i++)rows.set([4,2,1,0,0,0,0,1,-.5,.5,1,1,4,2,1,0],16*i);seed(rows);const settings={acquisitionMode:1,capacity:4,refresh:1,updateEnabled:false,birthsEnabled:true};await draw(0,settings);const a=await owner.statistics();await draw(1,settings);const b=await owner.statistics();assert.equal(a.accepted,16);assert.equal(b.accepted,16,'birth count describes this draw rather than accumulating across held updates');assert.equal(b.placed,4);})));

test('emitter births use admitted supply without a ray batch, and light refresh preserves existing carriers',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const owner=createOpticalParticles(d,{transparent:true}),grid=actualGrid(d,{state:[.8,1,.3,.6]});
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const emitterVP=[1,0,0,0,0,1,0,0,0,0,1,0,.5,.5,0,1];
  const buf=(size,usage)=>d.createBuffer({size,usage:usage|GPUBufferUsage.COPY_DST});
  const tex=(size,format,dimension='3d')=>d.createTexture({size,format,dimension,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const sourceUniform=buf(240,GPUBufferUsage.UNIFORM),dummy=buf(64,GPUBufferUsage.STORAGE);
  const sf=new Float32Array(60);sf.set(identity);sf.set([0,2,1,0],28);d.queue.writeBuffer(sourceUniform,0,sf);
  const aperture=tex([2,2,1],'r32float','2d'),noise=tex([2,2,1],'r32float','2d');
  const collection=tex([6,3,1],'rgba32float','2d'),solid=tex([2,2,2],'r8uint');
  const target=d.createTexture({size:[32,32],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const depth=d.createTexture({size:[1,1],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  const mask=buf(4,GPUBufferUsage.STORAGE),planes=buf(16,GPUBufferUsage.STORAGE);
  d.queue.writeBuffer(mask,0,new Uint32Array([0x3fffffff]));
  const light=tex([1,1,1],'rgba32float');
  const illuminate=v=>d.queue.writeTexture({texture:light},new Float32Array([v,0,0,0]),{},[1,1,1]);
  const camera=new Float32Array(20);camera.set([1,0,0,0,0,1,0,0,0,0,1,0,0,1,1,0,0,0,1,0]);
  const uniformValues=[1,.5,.5,.5,0,1,0,.5,1,.1,1,1,1,.25,.25,0,1,0,0,0,0,1,0,0];
  const emitter={lo:[0,0,0],span:[1,1,1],uniformValues,aperture,noise,collection,solid,sourceStep:0};
  const source={buffer:dummy,uniform:sourceUniform,width:1,height:1,pixels:0,samples:0,outputWidth:32,outputHeight:32,backtrace:1,viewProj:emitterVP};
  async function draw(step,settings={},appearanceEdit=null,material={},capture=false,admit=true){
   let publish;const e=d.createCommandEncoder(),dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});dp.end();
   owner.encode(e,{view:target.createView(),format:'rgba8unorm',source:{...source,step},fine:grid.fine,reactants:grid.reactants,dims:[2,2,2],invViewProj:identity,
     settings:{enabled:true,acquisitionMode:2,capacity:4,emitterBirthsPerStep:4,lightRefreshEvery:3,acquisitionEnabled:false,exchangeEnabled:false,groupingEnabled:false,transportEnabled:false,reactionEnabled:false,stateLife:0,...settings},
     material,solid,emitter:admit?{...emitter,sourceStep:step-1}:null,incident:{texture:light,masks:mask,planes,generation:step,frame:step,appearanceEdit},cameraValues:camera,depth,identity:'emitter-fixture',materialTransform:{scale:1,translate:[0,0,0]},afterMaterialSubmit:fn=>{publish=fn;}});
   const read=capture?d.createBuffer({size:8192,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ}):null;
   if(read)e.copyTextureToBuffer({texture:target},{buffer:read,bytesPerRow:256},[32,32]);
   d.queue.submit([e.finish()]);publish();
   if(read){await read.mapAsync(GPUMapMode.READ);const pixels=new Uint8Array(read.getMappedRange().slice(0));read.destroy();return pixels;}
   await d.queue.onSubmittedWorkDone();return owner.sample();
  }
  const cohort=(r)=>Array.from({length:4},(_,i)=>Array.from(r.records.slice(i*24,(i+1)*24)));
  try{
   illuminate(2);
   const initial=await draw(0);assert.ok(initial.records.every(x=>x===0),'presentation alone cannot emit');
   assert.deepEqual((await readBirthGenerations(d,owner,0)).values,[0,0,0,0]);
   const born=await draw(1);const first=cohort(born),birthKeys=await readBirthGenerations(d,owner,1);
   assert.deepEqual(birthKeys.values,[1,1,1,1]);
   assert.equal(born.state.freshSamples,0);
   assert.equal(first.filter(p=>p[3]===1).length,4);
   assert.ok(first.every(p=>p.slice(0,3).every(x=>x>=-1&&x<0)&&p[20]>.79));
   assert.ok(Math.abs(first.reduce((q,p)=>q+p[16]**2*p[19],0)-.25)<1e-6,'sum of parcel weights is supplied volume');
   illuminate(7);
   const held=await draw(2);assert.deepEqual(cohort(held).map(p=>p.slice(0,3)),first.map(p=>p.slice(0,3)),'a full pool cannot overwrite existing carriers');
   assert.equal((await owner.statistics()).droppedBirths,4);
   assert.deepEqual(await readBirthGenerations(d,owner,2),birthKeys,'dropped emitter births do not change identities');
   assert.ok(cohort(held).every(p=>p[3]===2&&p[4]===2));
   const paused=await draw(2,{lightRefreshEvery:1,emitterBirthsPerStep:2});assert.deepEqual(paused.records,held.records);
   assert.deepEqual(await readBirthGenerations(d,owner,2),birthKeys);
   // Hold the parcels and remove all light so readback isolates optical
   // coverage. A ceiling may move extinction inward but must not erase the
   // represented column weight. Use an unclipped emitter and low optical
   // depth so the image sum approximates integrated tau.
   const extinctionImage=(settings,extinction=1)=>draw(2,{gain:0,scatteredGain:0,radius:.15,stretch:1,pixelFloor:0,...settings},null,{extinction},true);
   const measure=p=>{let tau=0,pixels=0;
    for(let y=0;y<32;y++)for(let x=0;x<32;x++){const a=p[y*256+x*4+3]/255;if(a){tau-=Math.log1p(-a);pixels++;}}
    return {tau,pixels};
   };
   for(const depthMode of [0,1,2]){
    const options={depthMode,depthSlices:4,depthScale:1};
    const wide=measure(await extinctionImage({...options,maxFootprint:0}));
    const limited=measure(await extinctionImage({...options,maxFootprint:8}));
    assert.ok(wide.tau>1&&limited.pixels<wide.pixels,'the ceiling actually narrows visible support');
    assert.ok(Math.abs(limited.tau/wide.tau-1)<.1,`bounded emitter support must keep optical weight: ${JSON.stringify({depthMode,wide,limited})}`);
    const stronger=measure(await extinctionImage({...options,maxFootprint:8},2));
    assert.ok(Math.abs(stronger.tau/limited.tau-2)<.15,'the native material extinction knob increases held dark smoke optical depth');

   }
   for(const depthMode of [0,1,2]){
    const cfg={depthMode,depthScale:1,depthSlices:4,maxFootprint:8};
    const limited=measure(await extinctionImage(cfg));
    const scaled=measure(await extinctionImage({...cfg,particleScale:.7}));
    assert.ok(scaled.pixels<limited.pixels,'global scale must reach a saturated footprint');
    assert.ok(Math.abs(scaled.tau/limited.tau-1)<.15,'shrink redistributes the same emitter weight');
    const pulse={basis:'heat',heatMax:2,scale:[[0,1],[.5,1.5],[1,1]]};
    const widened=measure(await extinctionImage({...cfg,coverage:pulse}));
    assert.ok(widened.pixels>limited.pixels,'a heat pulse reaches a saturated emitter footprint');
    assert.ok(Math.abs(widened.tau/limited.tau-1)<.15,'the same optical amount spreads over the new pixels');
    const heavier=measure(await extinctionImage({...cfg,emitterDepthScale:2}));
    assert.ok(Math.abs(heavier.tau/limited.tau-2)<.15,'emitter optical weight is independent of footprint');
    assert.equal(measure(await extinctionImage({...cfg,emitterDepthScale:0})).pixels,0);
   }
   assert.deepEqual((await draw(2)).records,held.records,'display edits leave material, velocity direction and life intact');
   const darkMaterial={extinction:3};
   const smokeImage=(cfg={},step=2,material=darkMaterial,gain=0)=>draw(step,{radius:.12,stretch:1,pixelFloor:0,maxFootprint:5,scatteredGain:0,gain,...cfg},null,material,true);
   // Hold a dark emitter cohort. Widen without relying on light, remapping
   // birth volume, or changing the general footprint ceiling.
   const selectSmoke={radius:2,minExtinction:0.05,maxEmission:1e6,ageStart:.25,ageRamp:.5,maxFootprint:14};
   for(const depthMode of [0,1,2]){
    const opts={depthMode,depthSlices:4,depthScale:1};
    const compact=await smokeImage(opts),baseline=measure(compact);
    const widened=measure(await smokeImage({...opts,coverage:{smoke:selectSmoke}}));
    assert.ok(widened.pixels>baseline.pixels*1.5,'selected smoke covers a larger area through its own footprint ceiling');
    assert.ok(Math.abs(widened.tau/baseline.tau-1)<.18,`spreading must retain optical weight ${JSON.stringify({baseline,widened})}`);
    for(const excluded of [{ageStart:2},{minExtinction:100},{maxEmission:1e-8}]){
     const probe={...opts,coverage:{smoke:{...selectSmoke,...excluded}}};
     // Initial carried heat emits with the ordinary material at birth. An
     // emission threshold must ignore the presentation gain of zero.
     const material='maxEmission' in excluded?{extinction:3}:darkMaterial;
     assert.deepEqual(await smokeImage(probe,2,material),await smokeImage(opts,2,material));
    }
   }
   assert.deepEqual((await draw(2)).records,held.records,'redistributing draw support leaves the original parcels and reaction state unchanged');
   const refreshed=await draw(3,{lightRefreshEvery:1,emitterBirthsPerStep:2});
   assert.ok(cohort(refreshed).every(p=>p[3]===3&&Math.abs(p[4]-7)<1e-5),JSON.stringify(cohort(refreshed).map(p=>p.slice(3,8))));
   assert.deepEqual(cohort(refreshed).map(p=>p.slice(8)),first.map(p=>p.slice(8)),'refresh cannot change material, support or survival');
   illuminate(9);
   const editedLight=await draw(3,{lightRefreshEvery:0},11);
   assert.ok(cohort(editedLight).every(p=>p[3]===3&&Math.abs(p[4]-9)<1e-5),'authored lighting edits relight already-held carriers even with periodic refresh off');
   assert.deepEqual(cohort(editedLight).map(p=>[...p.slice(0,4),...p.slice(8)]),cohort(refreshed).map(p=>[...p.slice(0,4),...p.slice(8)]));
   illuminate(12);
   assert.deepEqual((await draw(3,{lightRefreshEvery:0},11)).records,editedLight.records,'the same edit does not resample on subsequent draws');
   const expired=await draw(4,{birthsEnabled:false,maxAge:1});
   assert.ok(cohort(expired).every(p=>p[3]===0));
   assert.deepEqual(await readBirthGenerations(d,owner,4),birthKeys);
   const reborn=await draw(5);
   assert.ok(cohort(reborn).every(p=>p[3]===1));
   assert.deepEqual(await readBirthGenerations(d,owner,5),{epoch:birthKeys.epoch,values:[2,2,2,2]});
   illuminate(7);owner.reset();
   await draw(3,{emitterBirthsPerStep:2});
   const lowerRate=cohort(await draw(4,{emitterBirthsPerStep:2,lightRefreshEvery:0})).filter(p=>p[3]>0);
   assert.equal(lowerRate.length,2);
   assert.ok(lowerRate.every(p=>Math.abs(p[4]-7)<1e-5),'new carriers receive initial illumination even with refresh disabled');
   assert.ok(Math.abs(lowerRate.reduce((q,p)=>q+p[16]**2*p[19],0)-.25)<1e-6,'lower birth rate keeps the supplied volume');
   illuminate(11);
   const secondCohort=cohort(await draw(5,{emitterBirthsPerStep:2,lightRefreshEvery:0}));
   assert.ok(secondCohort.every(p=>Math.abs(p[4]-(p[3]===1?11:7))<1e-5),'newborn lighting leaves earlier cached samples alone');
   // Static grid. The only possible transverse motion comes from the virtual wall.
   const jet={transportEnabled:true,carryVelocity:true,nozzleBlend:1,nozzleLength:0,nozzleRoughness:0,velocityDecay:0,velocityMemory:0,velocityExchange:0};
   owner.reset();await draw(0,jet);
   const launch=cohort(await draw(1,jet)),up=cohort(await draw(2,jet));
   const check=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+' versus '+b);
   for(let i=0;i<4;i++){
    check(up[i][1]-launch[i][1],.1);check(up[i][0],launch[i][0]);check(up[i][2],launch[i][2]);
    assert.deepEqual(up[i].slice(16),launch[i].slice(16));
   }
   const decay={...jet,velocityDecay:Math.log(2),exchangeEnabled:true,groupingEnabled:true,velocityExchange:.1};
   assert.deepEqual(cohort(await draw(2,decay)),up,'held velocity edits preserve particles');
   const half=cohort(await draw(3,decay)),quarter=cohort(await draw(4,{...decay,exchangeWholeSheet:true,exchangeEmitterSubdivisions:3}));
   for(let i=0;i<4;i++){
    check(half[i][1]-up[i][1],.05/Math.log(2));check(quarter[i][1]-half[i][1],.025/Math.log(2));
   }
   const released=cohort(await draw(5,{...jet,carryVelocity:false}));
   const restored=cohort(await draw(6,{...jet,nozzleBlend:0}));
   for(let i=0;i<4;i++){check(released[i][1],quarter[i][1]);check(restored[i][1],released[i][1]);}
   const wall={...jet,nozzleRoughness:.75,nozzleLength:1};
   owner.reset();await draw(0,wall);
   const entry=cohort(await draw(1,wall)),exit=cohort(await draw(2,wall));
   assert.deepEqual(entry.map(p=>p.slice(0,3)).sort(),launch.map(p=>p.slice(0,3)).sort(),'wall preserves stratification');
   assert.ok(exit.some((p,i)=>Math.hypot(p[0]-entry[i][0],p[2]-entry[i][2])>.001),'some rim flow turns');
   for(let i=0;i<4;i++)assert.ok(Math.hypot(...exit[i].slice(0,3).map((x,j)=>x-entry[i][j]))<=.10001,'wall adds no speed');
   await draw(3,{...wall,maxAge:1,birthsEnabled:false});
   const neutral={...jet,nozzleBlend:0};
   const freshSlots=cohort(await draw(4,neutral)),still=cohort(await draw(5,neutral));
   assert.ok(still.every((p,i)=>p[3]===2&&p.slice(0,3).every((x,k)=>x===freshSlots[i][k])),'recycled slots lose old slip');
   // A small smooth aperture in a single admitted cell. Placement must
   // also work without turning on velocity retention or a rough lip.
   const apertureOnly={...jet,carryVelocity:false,apertureBirth:true};
   uniformValues[7]=.16;
   const smoothGrid={...apertureOnly,apertureBirth:false};
   owner.reset();await draw(0,smoothGrid);
   const original=cohort(await draw(1,smoothGrid));
   owner.reset();await draw(0,apertureOnly);
   const contained=cohort(await draw(1,apertureOnly));
   const radial=p=>Math.hypot(p[0]+.5,p[2]+.5);
   assert.ok(original.some(p=>radial(p)>.16),'this population crosses the real rim');
   assert.ok(contained.every(p=>radial(p)<=.160001),'smooth aperture contains outside births');
   assert.deepEqual(contained.map(p=>p[1]).sort(),original.map(p=>p[1]).sort(),'unchanged axial distribution');
   assert.deepEqual(contained.map(p=>p.slice(16)).sort(),original.map(p=>p.slice(16)).sort(),'unchanged support, weight and material at equal source radius');
   const neutralExit=cohort(await draw(2,apertureOnly));
   assert.deepEqual(neutralExit.map(p=>p.slice(0,3)),contained.map(p=>p.slice(0,3)));
   uniformValues[7]=.5;
   // The source already supplies momentum to the grid. Starting at jet
   // speed should never add that same speed a second time.
   const gridFlow=y=>{for(let i=0;i<8;i++)d.queue.writeBuffer(grid.fine,i*64,new Float32Array([0,y,0]));};
   for(const memory of [0,.5,1]){
    const follow={...jet,velocityMemory:memory};
    owner.reset();gridFlow(.04);await draw(0,follow);
    const atBirth=cohort(await draw(1,follow)),moving=cohort(await draw(2,follow));
    gridFlow(-.02);const turned=cohort(await draw(3,follow));
    for(let i=0;i<4;i++){
     check(moving[i][1]-atBirth[i][1],.1);
     check(turned[i][1]-moving[i][1],.04+.06*memory);
    }
   }
   // Zero flow gain scales displacement only. The velocity clock and
   // last grid sample must keep advancing through a change of direction.
   for(const velocityExchange of [0,.1]){
    const carry={...jet,velocityMemory:.5,velocityDecay:Math.log(2),velocityExchange,
     exchangeEnabled:true,groupingEnabled:true,exchangeStrength:0};
    owner.reset();gridFlow(.04);await draw(0,carry);
    const start=cohort(await draw(1,carry));
    gridFlow(-.02);
    const parked=cohort(await draw(2,{...carry,flow:0}));
    const vel=owner.read().velocity;
    gridFlow(.02);
    const again=cohort(await draw(3,carry));
    for(let i=0;i<4;i++){
     check(parked[i][1],start[i][1]);
     // (.06 + .5 * .06) / 2 = .045 slip, then .5 * (-.04) from the new grid.
     check(again[i][1]-parked[i][1],.02+.025*.5/Math.log(2));
    }
    assert.equal(vel.advancing,true);
    assert.equal(vel.sharingFraction>0,velocityExchange>0);
    // An explicit transport hold freezes both clocks and the last sample.
    gridFlow(-.04);const held=cohort(await draw(4,{...carry,transportEnabled:false}));
    assert.equal(owner.read().velocity.advancing,false);
    assert.equal(owner.read().velocity.sharingFraction,0);
    gridFlow(.02);const continued=cohort(await draw(5,carry));
    for(let i=0;i<4;i++){
     check(held[i][1],again[i][1]);
     check(continued[i][1]-held[i][1],.02+.0125*.5/Math.log(2));
    }
   }
   gridFlow(0);
   // All four parked births occupy one coarse cell. The resident fine
   // lattice separates them even while a coarser edit waits for its turn.
   owner.reset();
   const bins={debugView:7,exchangeEnabled:true,groupingEnabled:true,exchangeWholeSheet:true,
    exchangeStrength:1,exchangeSpacing:1,exchangeEvery:2,exchangeEmitterSubdivisions:4};
   const coarse={...bins,exchangeEmitterSubdivisions:1};
   await draw(0,bins);
   const fixed=cohort(await draw(1,bins));
   assert.ok(new Set(fixed.map(p=>p.slice(0,3).map(v=>Math.floor((v+1)*4)).join())).size>1);
   const binImage=(step,opts)=>draw(step,opts,null,{},true);
   const fineImage=await binImage(3,bins);
   assert.equal(owner.read().exchange.residentGrouping.spacing,.25);
   assert.ok(fineImage.some(x=>x));
   assert.deepEqual(await binImage(3,coarse),fineImage,'paused edit retains the last grouping');
   assert.deepEqual(await binImage(4,coarse),fineImage,'cadence holds the same bin display');
   const coarseImage=await binImage(5,coarse);
   assert.equal(owner.read().exchange.residentGrouping.spacing,1);
   assert.ok(coarseImage.some((v,i)=>v!==fineImage[i]),'actual grouping pitch must change the bin colors');
   assert.deepEqual(await binImage(7,{...coarse,exchangeSpacing:.25}),fineImage,'same pitch gives same colors');
   assert.deepEqual(cohort(await draw(7,bins)).map(p=>p.slice(0,3)),fixed.map(p=>p.slice(0,3)));
   // No flow, no new oxygen. A rich inlet on the left has access to
   // air on the right through their common trilinear nodes.
   owner.reset();
   const air={...coarse,debugView:0,exchangeEvery:1,airEnabled:true,airCapacity:8,
    airVolume:.125,airLifetime:10,airBand:0,airOxygenMin:.1,airFuelMin:.01};
   const split=([x])=>x>0?[0,0,0,1]:[.8,1,.3,.6];
   grid.upload(split);
   const empty=await draw(0,air);
   assert.equal(empty.records.length,12*24,'air gets its own slots beyond the unchanged emitter budget');
   const cold=r=>Array.from({length:8},(_,i)=>r.records.slice((4+i)*24,(5+i)*24)).filter(p=>p[3]>0);
   const rich=await draw(1,air);
   assert.equal(cold(rich).length,0,'no birth ahead of contact');
   assert.equal(cohort(rich).filter(p=>p[3]>0).length,4);
   check(cohort(rich).reduce((v,p)=>v+p[16]**2*p[19],0),.25);
   const contact=await draw(2,air);
   assert.equal(cold(contact).length,4,'only the oxygen-rich side has supply');
   assert.ok(cold(contact).every(p=>p[0]>0&&p[20]===0&&p[11]===0&&p[23]>.99));
   check(cold(contact).reduce((v,p)=>v+p[16]**2*p[19]*p[23],0),.5*(.999+.001*(.6-3*.8))); // Fine clamps to the last center minus .001
   assert.deepEqual((await owner.statistics()).air,{freeBefore:8,eligible:4,placed:4,deferred:0});
   const airCenters=async step=>{
    // The emitter camera shifts both populations half a unit right. Center
    // the view so x > 0 contains only the four air parcels.
    source.viewProj=identity;
    try{
     const pixels=await draw(step,{...air,carrierView:1,coverage:{basis:'heat',heatMax:1}},null,{},true);
     return pixels.some((v,i)=>i%4===0&&i%256>=16*4&&i%256<32*4&&v>3);
    }finally{source.viewProj=emitterVP;}
   };
   assert.equal(await airCenters(2),false,'untouched oxygen is not cold flame material');
   assert.deepEqual((await draw(2,air)).records,contact.records,'paused air is held');
   const mixed=await draw(3,air);
   assert.equal(cold(mixed).length,4,'no double spend');
   assert.equal(await airCenters(3),true,'mixed parcels join the carried heat bands');
   assert.ok(cold(mixed).some(p=>p[20]>0&&p[21]>0&&p[11]>=p[20]),'a cold birth inherits heat, fuel and its reference');
   const total=(r,k)=>[...cohort(r),...cold(r)].reduce((v,p)=>v+p[16]**2*p[19]*p[k],0);
   for(const k of [11,20,21,22,23])check(total(contact,k),total(mixed,k));
   const spent=await draw(4,{...air,maxAge:1,birthsEnabled:false});
   assert.equal(cold(spent).length,0);
   await draw(5,air);
   assert.equal(cold(await draw(6,air)).length,0,'reopening a gap cannot renew static air');
   // Static Fine oxygen remains unchanged. Only moving the air into
   // the spent footprint makes a second withdrawal possible.
   const movingAir={...air,transportEnabled:true,carryVelocity:true,velocityMemory:0,nozzleBlend:0};
   owner.reset();await draw(0,movingAir);await draw(1,movingAir);
   const stillAir=await draw(2,movingAir);
   assert.equal(cold(stillAir).length,4);
   gridFlow(.25);
   const lift=await draw(3,movingAir);
   assert.equal(cold(lift).length,4);
   for(const p of cold(lift))check(Math.abs(p[1]-.25),.5);
   const inflow=cold(await draw(4,movingAir)).filter(p=>p[3]===2);
   assert.equal(inflow.length,2,'inlet edge alone refreshes');
   for(const p of inflow){check(p[1],-.25);check(p[19],air.airVolume*.25);}
   // A parcel which has already reached the unmixed limit gets no
   // last exchange, even with an inactive source. A mixed one survives.
   for(const [admit,updateEnabled] of [[true,true],[false,true],[false,false]]){
    owner.reset();grid.upload(split);
    const short={...air,airLifetime:1};
    await draw(0,short);await draw(1,short);
    const initial=await draw(2,short);
    assert.equal(cold(initial).length,4);
    const paused=await draw(2,{...short,updateEnabled},null,{},false,admit);
    assert.equal(cold(paused).length,4,'same step does not age or retire a parcel');
    const gone=await draw(3,{...short,updateEnabled},null,{},false,admit);
    assert.equal(cold(gone).length,0,'expired oxygen cannot participate in the next exchange');
    for(const k of [20,23])check(total(gone,k),cohort(initial).reduce((v,p)=>v+p[16]**2*p[19]*p[k],0));
    if(!updateEnabled){
     const resumed=await draw(4,short);
     assert.equal(cold(resumed).length,0,'expired air stays spent on resuming movement');
    }
   }
   // Cold fuel and air that has just picked up fuel, heat and soot are
   // still reactants. Even full cold-side transfer must let them ignite.
   owner.reset();grid.upload(([x])=>x>0?[0,0,0,1]:[.8,.05,.3,.6]);
   const heatIntake={...air,depthMode:1,depthSlices:4,depthScale:1,smokeGridWidth:4,smokeHandoff:1,
    reactionEnabled:true,coverage:{heatMax:1,gridTransfer:{enabled:true,points:[[0,1],[.1,1],[.2,0],[1,0]]}}};
   const intakeOff={...heatIntake,smokeHandoff:0};
   await draw(0,intakeOff);await draw(1,intakeOff);
   const fresh=await draw(2,intakeOff),mixedCold=await draw(3,{...heatIntake,birthsEnabled:false});
   assert.equal(cold(fresh).length,4);
   assert.equal(cold(mixedCold).length,4,'first contact cannot surrender newly mixed oxygen');
   assert.ok(cold(mixedCold).some(p=>p[20]>0&&p[21]>0&&p[22]>0&&p[23]>.5));
   assert.ok(cohort(mixedCold).every(p=>p[3]>0&&p[20]>0),'cold fuel is still live');
   for(const k of [20,23])check(total(mixedCold,k),total(fresh,k));
   check((await owner.smokeSnapshot()).soot,0);
   // Ignite one mixed air parcel. Keep it hot for a step, then force
   // cooling while it still has fuel. History belongs to this birth.
   const at=Array.from({length:8},(_,i)=>i+4).find(i=>mixedCold.records[i*24+20]>0);
   // Give the other three soot and a rising temperature below ignition.
   // Include air that picked up no fuel and air with only a trace of it.
   const other=Array.from({length:8},(_,i)=>i+4).filter(i=>i!==at&&mixedCold.records[24*i+3]>0);
   const heatAt=(step,value)=>assert.ok(owner.submitMaterialQuery(step,(_,frame)=>{
    d.queue.writeBuffer(frame.particles,96*at+84,new Float32Array([value]));
    for(const [j,i] of other.entries())d.queue.writeBuffer(frame.particles,96*i+80,new Float32Array([j*1e-6,.06+(step-3)*.01,.125,.9]));
   }).available);
   const apart={...heatIntake,birthsEnabled:false,exchangeEnabled:false,smokeLife:1e9};
   heatAt(3,1);
   const ignited=await draw(4,apart);
   assert.ok(ignited.records[24*at+12]>0,'actual particle burn');
   heatAt(4,1);
   const quiet=await draw(5,{...apart,reactionEnabled:false});
   assert.equal(cold(quiet).length,4);
   heatAt(5,.05);
   const cooled=await draw(6,apart);
   assert.equal(cold(cooled).length,3,'still warming air survives while the burned parcel transfers');
   assert.equal(cooled.records[24*at+3],0);
   assert.ok(cold(cooled).every(p=>p[12]<=0&&p[22]>0));
   const afterBurn=(await owner.smokeSnapshot()).soot;
   assert.ok(afterBurn>0);
   assert.ok(owner.submitMaterialQuery(6,(_,frame)=>{
    d.queue.writeBuffer(frame.particles,96*at,mixedCold.records.slice(24*at,24*(at+1)));
    d.queue.writeBuffer(frame.birthGenerations,4*at,new Uint32Array([2]));
   }).available);
   const reused=await draw(7,apart);
   assert.ok(reused.records[24*at+3]>0,'slot reuse cannot inherit an earlier burn');
   assert.equal(cold(reused).length,1,'cooled soot from the neighbors must transfer even without a local burn');
   assert.ok((await owner.smokeSnapshot()).soot>afterBurn,'the grid receives their soot');
   assert.ok(cohort(reused).every(p=>p[3]===0),'cold soot-bearing fuel also leaves the pool');
   // Repeat the first observed temperature exactly, with no local burn.
   assert.ok(owner.submitMaterialQuery(7,(_,frame)=>d.queue.writeBuffer(frame.particles,96*at+84,mixedCold.records.slice(24*at+21,24*at+22))).available);
   assert.equal(cold(await draw(8,{...apart,reactionEnabled:false})).length,0,'a cold plateau can also clear');
   // A smoke-only transfer has nowhere to store unused oxygen. Hold
   // exchange after contact so these four remain untouched. Convert one
   // of those same air slots to spent soot to check ordinary transfer.
   for(const [smokeHandoffSteps,coverage] of [[0],[4],[0,{gridTransfer:{enabled:true,points:[[0,1],[.5,0],[1,0]]}}]]){
    owner.reset();grid.upload(split);
    const transfer={...air,depthMode:1,depthSlices:4,depthScale:1,smokeGridWidth:4,parcelDensity:1,smokeLife:100,
     smokeHandoff:1,smokeHandoffSteps,smokeHandoffAge:1,smokeHandoffSupport:0,coverage};
    await draw(0,transfer);await draw(1,transfer);
    const before=await draw(2,transfer);
    assert.equal(cold(before).length,4);
    const isolated={...transfer,exchangeEnabled:false,birthsEnabled:false};
    const held=await draw(3,isolated);
    assert.equal(cold(held).length,4,'spent smoke transfer must leave untouched oxygen alive');
    for(const p of cold(held))check(p[19],cold(before)[0][19]);
    check(total(held,23),total(before,23));
    check((await owner.smokeSnapshot()).soot,0);
    const index=Array.from({length:8},(_,i)=>4+i).find(i=>held.records[24*i+3]>0);
    const spentAir=held.records.slice(24*index,24*(index+1));
    spentAir[11]=.2;spentAir.set([0,0,.125,0],20);
    assert.ok(owner.submitMaterialQuery(3,(_,frame)=>d.queue.writeBuffer(frame.particles,96*index,spentAir)).available);
    let stored=0;
    const portion=spentAir[16]**2*spentAir[19]*spentAir[22]/Math.max(1,smokeHandoffSteps);
    for(let j=0;j<Math.max(1,smokeHandoffSteps);j++){
     const after=await draw(4+j,isolated);
     assert.equal(cold(after).filter(p=>p[23]>.99).length,3);
     stored=stored*Math.exp(-1/transfer.smokeLife)+portion;
     check((await owner.smokeSnapshot()).soot,stored);
     check(after.records[24*index+19],spentAir[19]*(1-(j+1)/Math.max(1,smokeHandoffSteps)));
    }
    assert.equal(cold(await draw(8,isolated)).length,3);
   }
   owner.reset();grid.upload(split);
   const frozenLight={...air,lightRefreshEvery:0,airLifetime:2};
   illuminate(2);await draw(0,frozenLight);await draw(1,frozenLight);
   illuminate(9);const litAir=await draw(2,frozenLight);
   assert.equal(cold(litAir).length,4);
   assert.ok(cold(litAir).every(p=>p[4]===9&&p[7]<0),'air gets incident light at birth with refresh disabled');
   assert.ok(cohort(litAir).every(p=>p[4]===2),'air birth does not relight older fuel');
   illuminate(5);await draw(3,frozenLight);
   const retained=await draw(4,frozenLight);
   assert.ok(cold(retained).some(p=>p[4]===9&&p[22]>0),'mixed air keeps its light and survives its unmixed limit');
   // Feed one real air shape and the same material at the emitter width
   // through the shutter raster. The saved support floor dominates both.
   const raster=async (shape,channel)=>{
    const opt={...frozenLight,shutterSteps:2,shutterFraction:1,depthMode:1,depthScale:1,depthSlices:4,
     transportEnabled:true,flow:1,birthsEnabled:false,supportFloor:.5334765625,
     radius:.28,pixelFloor:0,scatteredGain:channel==='lit'?1:0,gain:1};
    owner.reset();gridFlow(.02);await draw(0,opt);
    const p=new Float32Array(24);
    p.set([0,0,0,1]);p.set([9,0,0,-1],4);p.set([0,3,0,1],8);p.set(shape,16);p[22]=1;
    assert.ok(owner.submitMaterialQuery(0,(_,frame)=>{
     d.queue.writeBuffer(frame.particles,0,p);
     d.queue.writeBuffer(frame.birthGenerations,0,new Uint32Array([1]));
    }).available);
    const image=await draw(1,opt,null,{density:1,extinction:2,albedo:.5},true);
    assert.equal(owner.read().shutter.active,true);
    return image;
   };
   const byFinerContact={...air,exchangeSpacing:.5,airCapacity:64,airVolume:1};
   owner.reset();grid.upload(split);await draw(0,byFinerContact);await draw(1,byFinerContact);
   const fineAir=await draw(2,byFinerContact);
   assert.ok((await owner.statistics()).air.placed>0);
   const sampleIndex=Array.from({length:byFinerContact.airCapacity},(_,i)=>(i+4)*24)
    .find(i=>fineAir.records[i+3]>0&&fineAir.records[i+16]**2*fineAir.records[i+19]>.03);
   assert.ok(sampleIndex,'an admitted air parcel at the finer pitch');
   const shape=fineAir.records.slice(sampleIndex+16,sampleIndex+20);
   const sameVolume=[1,shape[1],shape[2],shape[0]**2*shape[3]];
   const picture=await raster(shape,'lit'),dark=await raster(shape,'dark');
   assert.ok(picture.some((v,i)=>i%4===1&&v>0)&&picture.some((v,i)=>i%4===3&&v>0));
   assert.ok(picture.some((v,i)=>i%4===0&&v>dark[i]),'incident light adds scattered red');
   assert.deepEqual(picture,await raster(sameVolume,'lit'),'equal air and fuel volumes have matched optical weight');
   gridFlow(0);
   // Move a fuel packet and its surrounding air together, inside a larger
   // uniform domain. A subcell translation creates no new interface.
   const translate=async (start,speed,shift=0,interrupt=false)=>{
    owner.reset();grid.upload([0,0,0,1]);gridFlow(speed);
    const moving={...movingAir,airCapacity:128,airOxygenMin:.05,exchangeSpacing:.25,flow:1,exchangeTime:100};
    await draw(0,moving);
    const packet=new Float32Array(4*24);
    for(let i=0;i<4;i++){
     packet.set([.125,start,.125,1],i*24);
     packet[i*24+11]=1;
     packet.set([.25,0,1,.25,1,0,0,0],i*24+16);
    }
    assert.ok(owner.submitMaterialQuery(0,(_,frame)=>d.queue.writeBuffer(frame.particles,0,packet)).available);
    const r=await draw(1,moving);
    check(r.records[1],start+speed);
    const initial=(await owner.statistics()).air;
    assert.equal(initial.placed,27);
    if(shift)assert.ok(owner.submitMaterialQuery(1,(_,frame)=>{
     for(let i=0;i<4;i++)d.queue.writeBuffer(frame.particles,96*i+4,new Float32Array([start+shift]));
    }).available);
    let extra=0;
    for(let step=2;step<=5;step++){
     const next=await draw(step,moving,null,{},false,!interrupt||step>3);
     check(next.records[1],start+step*speed+shift);
     extra+=(await owner.statistics()).air.placed;
    }
    return extra;
   };
   // Also start off center. Sharing a new lattice corner while the
   // separation is unchanged must not create new contact.
   for(const start of [.125,.21875,.03125]){
    assert.equal(await translate(start,0),0);
    for(const speed of [.0625,-.0625]){
     assert.equal(await translate(start,speed),0,'translation alone cannot entrain fresh air');
     assert.equal(await translate(start,speed,0,true),0,'withdrawing an emitter cannot stall the surrounding air');
    }
    assert.equal(await translate(start,0,.25),9,'fuel moving a cell relative to air reaches one new face');
   }
   illuminate(11);grid.upload(split);
   const small={...air,airCapacity:1,airLifetime:1};
   owner.reset();await draw(0,small);await draw(1,small);
   await draw(2,small);
   assert.deepEqual((await owner.statistics()).air,{freeBefore:1,eligible:4,placed:1,deferred:3});
   await draw(3,{...small,exchangeEnabled:false});
   assert.equal(cold(await draw(3,small)).length,0,'unmixed air expires without exchange');
   await draw(4,small);
   assert.deepEqual((await owner.statistics()).air,{freeBefore:1,eligible:3,placed:1,deferred:2});
   owner.reset();grid.upload();
   // The ray-born comparison can opt in to the same refresh; old presets
   // keep their captured scattering until it is explicitly requested.
   owner.reset();
   d.queue.writeBuffer(dummy,0,new Float32Array([8,0,0,1,-.5,-.5,-.5,1,-.5,.5,1,1,3,0,0,0]));
   source.samples=1;source.pixels=1;
   const ray=(await draw(6,{acquisitionMode:1,acquisitionEnabled:true,refresh:1,lightRefreshEvery:0})).records.slice(0,24);
   assert.equal(ray[4],5);assert.ok(ray[7]>0);
   const relit=(await draw(7,{acquisitionMode:1,acquisitionEnabled:false,lightRefreshEvery:1})).records.slice(0,24);
   assert.ok(Math.abs(relit[4]-11)<1e-5);assert.ok(relit[7]<0);
   assert.equal(relit[3],ray[3]+1);
   assert.deepEqual(relit.slice(8),ray.slice(8));
  }finally{owner.dispose();grid.dispose();for(const resource of [sourceUniform,dummy,aperture,noise,collection,solid,target,depth,mask,planes,light])resource.destroy();}
 });
});

test('production coverage curves change footprint and depth opacity on held carriers',async()=>{
 await withKaminosGpu(async({device:d})=>opticalFixture(d,async({seed,draw,owner})=>{
  const rows=new Float32Array(16*16);rows.set([4,2,1,1,0,0,0,1,-.5,.5,1,1,4,2,1,0]);seed(rows);
  const settings={depthMode:2,depthSlices:4,depthScale:1,gain:0,scatteredGain:0};
  const normal=await draw(0,settings), original=await owner.sample();
  const centerAlpha=(pixels)=>Math.max(...[0,1,2,3].flatMap(y=>[0,1,2,3].map(x=>pixels[y*256+x*4+3])));
  assert.ok(centerAlpha(normal)>10,'fixture has a visible opaque contribution');
  const noExtinction=await draw(0,{...settings,coverage:{opacity:[[0,0],[1,1]]}});
  assert.equal(centerAlpha(noExtinction),0,'opacity is sampled at birth and removes optical depth');
  const hidden=await draw(0,{...settings,coverage:{footprint:[[0,0],[1,1]]}});
  assert.ok(hidden.every(x=>x===0),'a zero footprint removes the carrier despite the pixel floor');
  assert.deepEqual((await owner.sample()).records,original.records,'curve edits must not reset or evolve the retained records');
  assert.deepEqual(await draw(0,settings),normal,'flat curves restore the image');
 }));
});

test('reacting fade hides a lone luminous sooty carrier and retains an equally bright supported pair in the held render',async()=>{
 await withKaminosGpu(async({device})=>opticalFixture(device,async({owner,draw,hold})=>{
  const cfg={capacity:3,acquisitionMode:1,exchangeStrength:1,exchangeSpacing:.25,reactingFadeFull:.005,
   updateEnabled:false,birthsEnabled:false,depthMode:1,depthScale:1,depthSlices:4,radius:.8,stretch:1};
  await draw(0,cfg);
  const row=x=>[x,0,0,1, 0,0,0,0, 2,.5,.2,1, 1,0,0,0, .12,0,1,.5, 1,1,.7,1];
  const lone=row(-.5);lone[12]=1e-8;
  const records=new Float32Array([lone,row(.5),row(.5)].flat());
  assert.ok(owner.submitMaterialQuery(0,(_encoder,frame)=>{
   device.queue.writeBuffer(frame.particles,0,records);
   device.queue.writeBuffer(frame.birthGenerations,0,new Uint32Array([1,1,1]));
  }).available);
  const pixels=async (strength,extra={})=>draw(1,{...cfg,reactingFadeWeakBurn:0,reactingFadeStrength:strength,...extra});
  // The first draw at step 1 gathers the exchange field. Only subsequent draws hold that state.
  await pixels(1);
  const held=(await owner.sample()).records;
  assert.equal(owner.read().materialHeld,false);
  for(const [i,value] of records.entries()){
   if(i%24===22)assert.ok(Math.abs(held[i]-value)<1e-7,'uniform soot survives the first exchange within one f32 step');
   else assert.equal(held[i],value);
  }
  hold();
  const hidden=await pixels(1),visible=await pixels(0),partial=await pixels(.5);
  assert.equal(owner.read().materialHeld,true);
  const channels=(image,left)=>{const sums=[0,0];for(let y=0;y<32;y++)for(let x=left?0:16;x<(left?16:32);x++){
   const i=y*256+x*4;sums[0]+=image[i];sums[1]+=image[i+3];
  }return sums;};
  const full=channels(visible,true),half=channels(partial,true);
  for(let channel=0;channel<2;channel++)assert.ok(full[channel]>half[channel]&&half[channel]>0,'red light and opacity both respond to strength');
  assert.deepEqual(channels(hidden,true),[0,0]);
  assert.deepEqual(channels(await pixels(1,{reactingFadeWeakBurn:.1}),true),full,'legacy protection preserves a very weak burn');
  assert.ok(channels(hidden,false).every(v=>v>0));
  assert.deepEqual(channels(hidden,false),channels(visible,false),'the supported tongue holds its light and opacity');
  assert.deepEqual((await owner.sample()).records,held,'held presentation edits preserve carried state');
  assert.ok(owner.submitMaterialQuery(1,(_encoder,frame)=>device.queue.writeBuffer(frame.particles,48,new Float32Array([-1]))).available);
  assert.deepEqual(channels(await pixels(1),true),full,'measured afterglow is normally visible');
  assert.deepEqual(channels(await pixels(1,{reactingFadeAfterglow:true}),true),[0,0],'afterglow can opt in to the same fade');
 },{outputSize:32,materialQuery:true}));
});
