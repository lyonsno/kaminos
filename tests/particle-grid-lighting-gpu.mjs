// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';
import {createPacketNetwork,packetNetworkSettings,PACKET_NETWORK_WGSL} from '../src/volume-packet-network.mjs';
import {createParticlePacketLighting} from '../src/particle-packet-lighting.mjs';
import {createPacketIncidentGather} from '../src/volume-particle-packet-incident.mjs';
import {PARTICLE_LIGHT_MATERIAL_WGSL,createOpticalParticles,particleLightMaterialStamp,opticalParticleSettings} from '../src/volume-optical-particles.mjs';
import {THERMAL_LUT} from '../src/volume-physical-color.mjs';
import {createDistributedGridLighting,PARTICLE_DISTRIBUTED_GRID_WGSL} from '../src/particle-distributed-grid-lighting.mjs';
import {coverageBufferData,particleCoverage} from '../src/volume-particle-coverage.mjs';
import definition from '../experiments/optical-particles.experiment.mjs';

function makeMaterialBuffers(device,records,generations,{dims=[8,8,8],pitch=.25,smoke=null}={}){
 const owned=[];
 const make=(size,usage)=>{const b=device.createBuffer({size,usage});owned.push(b);return b;};
 const slots=generations.length;
 const particles=make(slots*96,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
 const options=make(592,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
 const birthGenerations=make(slots*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
 const f=new Float32Array(148);
 f.set([1,1],44); // radius=1, stretch=1
 f.set([1,1],56); // emission gain=1, opacity=1
 f.set([1,0,1,0],72); // scatteredGain=1, sharedIncidentEnabled=1
 f.set([1,1,.5,1],88); // density=1, extinction=1, albedo=0.5, smokeVisible=1
 f.set([1,0,1,0],104);
 f.set([1,0,1,0],108);
 device.queue.writeBuffer(options,0,f);
 device.queue.writeBuffer(particles,0,records);
 device.queue.writeBuffer(birthGenerations,0,new Uint32Array(generations));
 let smokeField=null;
 if(smoke){
  const count=smoke.shape.reduce((a,b)=>a*b,1);
  const buffer=make(count*16,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
  const params=make(80,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  device.queue.writeBuffer(buffer,0,smoke.cells);
  const extent=[2,2*dims[1]/dims[0],2],cellVolume=extent.reduce((v,n,i)=>v*n/smoke.shape[i],1);
  const paramBytes=new ArrayBuffer(80);
  new Uint32Array(paramBytes).set([...smoke.shape,count]);
  new Float32Array(paramBytes).set([...extent,cellVolume],4);
  device.queue.writeBuffer(params,0,paramBytes);
  smokeField={buffer,params,shape:[...smoke.shape],count,cellVolume};
 }
 return {
  owned,
  material:{
   particles,options,birthGenerations,slots,smoke:smokeField,
   identity:{epoch:3,step:10,frame:12,materialStamp:'grid-lighting-fixture'},
   domain:{origin:[-1,-1,-1],dims:[...dims],pitch,worldFromFine:{scale:1,translate:[0,0,0]}},
   coverage:{kind:'emitter-born',unsampled:'unknown'},
  },
 };
}

function setParticle(records,slot,{pos=[0,0,0],age=1,emission=[0,0,0],pitch=.05,interval=.2,soot=0}={}){
 const at=slot*24;
 records.set([...pos,age],at);
 records.set([...emission,1],at+8);
 records.set([pitch,0,0,interval],at+16);
 records[at+22]=soot;
}

test('distributed-grid settings validate receiver/extinction grids and old-world lighting gains while preserving legacy defaults',()=>{
 assert.equal(packetNetworkSettings().mode,'fine-reference');
 const s=packetNetworkSettings({
  mode:'distributed-grid',
  receiverGrid:12,
  extinctionGrid:24,
  sources:6,
  width:2,
  directions:24,
  smokeRefinement:2,
  gain:1.25,
  environmentGain:.8,
  sceneLightGain:1.5,
  environmentBlur:.35,
 });
 assert.equal(s.mode,'distributed-grid');
 assert.equal(s.receiverGrid,12);
 assert.equal(s.extinctionGrid,24);
 assert.equal(s.sources,6);
 assert.equal(s.width,2);
 assert.equal(s.directions,24);
 assert.equal(s.smokeRefinement,2);
 assert.equal(s.gain,1.25);
 assert.equal(s.environmentGain,.8);
 assert.equal(s.sceneLightGain,1.5);
 assert.equal(s.environmentBlur,.35);
 for(const bad of [
  {receiverGrid:0},
  {extinctionGrid:0},
  {directions:7},
  {directions:0},
  {smokeRefinement:0},
  {environmentGain:-.1},
  {sceneLightGain:-1},
  {environmentBlur:1.2},
 ])assert.throws(()=>packetNetworkSettings({mode:'distributed-grid',...bad}));
});

test('cooled former-seed carrier reseeds spawned emitter group instead of anchoring in cold smoke',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const records=new Float32Array(3*24);
  setParticle(records,0,{pos:[-.8,-.8,0],emission:[12,6,2]});
  setParticle(records,1,{pos:[-.75,-.8,0],emission:[9,4,1]});
  setParticle(records,2,{pos:[.75,-.8,0],emission:[10,5,1]});
  const {owned,material}=makeMaterialBuffers(d,records,[1,1,1]);
  const network=createPacketNetwork(d);
  const readBuffer=async buffer=>{
   const staging=d.createBuffer({size:buffer.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   const e=d.createCommandEncoder();e.copyBufferToBuffer(buffer,0,staging,0,buffer.size);d.queue.submit([e.finish()]);
   await staging.mapAsync(GPUMapMode.READ);const data=staging.getMappedRange().slice(0);staging.unmap();staging.destroy();return data;
  };
  try{
   await withGpuErrorScopes(d,'initial emitter seed',async()=>{
    const e=d.createCommandEncoder();
    network.encode(e,{material,settings:{sources:2,receivers:2,width:1,sections:8,receiverRadius:.4}});
    d.queue.submit([e.finish()]);
   });
   const firstKeys=Array.from(new Uint32Array(await readBuffer(network.buffers.sourceKeys)));
   assert.deepEqual(firstKeys,[0,1,2,1]);

   // Slot 0 finishes burning (emission -> 0, cold soot) and drifts 20+ cells to [+0.72, +0.85, 0],
   // while its birthGeneration (1) and anchor.w (1) remain live. Slot 1 at [-0.75, -0.8, 0] is still burning!
   setParticle(records,0,{pos:[.72,.85,0],emission:[0,0,0],soot:2});
   d.queue.writeBuffer(material.particles,0,records);
   material.identity.step++;
   await withGpuErrorScopes(d,'cooled emitter reseed',async()=>{
    const e=d.createCommandEncoder();
    network.encode(e,{material,settings:{sources:2,receivers:2,width:1,sections:8,receiverRadius:.4}});
    d.queue.submit([e.finish()]);
   });
   const secondKeys=Array.from(new Uint32Array(await readBuffer(network.buffers.sourceKeys)));
   const groups=new Float32Array(await readBuffer(network.buffers.groups));
   assert.deepEqual(secondKeys,[1,1,2,1],'cooled dark carrier must release its spawned emitter seed to burning slot 1');
   assert.ok(Math.abs(groups[0]+.75)<1e-5 && groups[3]>0,`group 0 stays anchored on active left burner (${groups[0]})`);
   assert.ok(Math.abs(groups[12]-.75)<1e-5 && groups[15]>0,`group 1 stays anchored on active right burner (${groups[12]})`);
  }finally{network.dispose();owned.forEach(b=>b.destroy());}
 },{wgslSources:[{label:'cooled seed sourceSeeds',code:PACKET_NETWORK_WGSL,entryPoint:'sourceSeeds'}]});
});

test('distributed-grid receivers light distant cold smoke without spawned receivers, obey particle + persistent-smoke extinction and solid occlusion, and mix in environment + punctual scene lights',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const owned=[],retired=[];
  // Slot 0..1: spawned emitters near [-0.6, -0.6, 0].
  // Slots 2..4: distant cold soot probes at near [-0.2, -0.6, 0], mid [0.2, -0.6, 0], far [0.7, 0.6, 0] — no emitters anywhere near them!
  const records=new Float32Array(6*24);
  setParticle(records,0,{pos:[-.62,-.6,0],emission:[40,20,8],pitch:.08,interval:.25});
  setParticle(records,1,{pos:[-.58,-.6,0],emission:[40,20,8],pitch:.08,interval:.25});
  setParticle(records,2,{pos:[-.15,-.6,0],emission:[0,0,0],soot:1});
  setParticle(records,3,{pos:[.25,-.6,0],emission:[0,0,0],soot:1});
  setParticle(records,4,{pos:[.65,-.6,0],emission:[0,0,0],soot:1});
  setParticle(records,5,{pos:[0,.6,0],emission:[0,0,0],soot:1}); // upper smoke probe

  const smokeShape=[8,8,8];
  const smokeCells=new Float32Array(8*8*8*4);
  const base=makeMaterialBuffers(d,records,[1,1,1,1,1,1],{dims:[8,8,8],pitch:.25,smoke:{shape:smokeShape,cells:smokeCells}});
  owned.push(...base.owned);

  // Create a uniform cyan-blue equirectangular environment GPU texture (4x2 rgba16float -> rgba32float/rgba16float).
  // Let's write a 4x2 rgba32float or rgba16float texture via render pass clear so format matches sceneSmokeEnvironment!
  const envTex=d.createTexture({size:[4,2],format:'rgba16float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  owned.push(envTex);
  {
   const e=d.createCommandEncoder();
   const p=e.beginRenderPass({colorAttachments:[{view:envTex.createView(),loadOp:'clear',storeOp:'store',clearValue:{r:.2,g:.5,b:1.0,a:1}}]});
   p.end();d.queue.submit([e.finish()]);
  }

  const scene=new THREE.Scene();
  const pointLight=new THREE.PointLight(0x00ff40,25,0,2);
  pointLight.position.set(.75,.6,0);
  pointLight.castShadow=true;
  scene.add(pointLight);

  let installed=null;
  const gather=createPacketIncidentGather(d,PARTICLE_LIGHT_MATERIAL_WGSL,items=>retired.push(...items));
  const staging=d.createBuffer({size:6*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  owned.push(staging);

  const runtime={
   submitOpticalParticleMaterial(encode){
    const e=d.createCommandEncoder();
    encode(e,base.material,d);
    d.queue.submit([e.finish()]);
    return {available:true,identity:base.material.identity};
   },
   setOpticalParticleIncident(field){installed=field;},
  };

  const controller=createParticlePacketLighting({
   runtime:()=>runtime,
   scene:()=>scene,
   environment:blur=>({texture:envTex,metadata:{route:'scene-pmrem-world-radiance-v1',blur,intensity:1,width:4,height:2,generation:1}}),
  });

  async function evaluate(patch){
   base.material.identity={...base.material.identity,step:base.material.identity.step+1,frame:base.material.identity.frame+1};
   controller.configure({
    enabled:true,
    mode:'distributed-grid',
    receiverGrid:8,
    extinctionGrid:8,
    sources:2,
    width:2,
    directions:16,
    smokeRefinement:1,
    ...patch,
   });
   controller.tick();
   while(controller.read().phase==='preparing')await new Promise(r=>setTimeout(r,5));
   controller.tick();
   assert.equal(controller.read().error,null,controller.read().error??'');
   assert.equal(controller.read().receipt?.available,true);
   assert.ok(installed?.smokeReconstruction?.texture,'distributed-grid must publish prepared 3D smokeReconstruction');
   assert.equal(installed.receiverKeys,undefined,'no spawned receiverKeys buffer in distributed-grid mode');

   let receipt;
   await withGpuErrorScopes(d,'sample distributed grid on particles',async()=>{
    gather.set(installed,base.material.identity);
    const e=d.createCommandEncoder();
    receipt=gather.encode(e,{
     identity:base.material.identity.epoch,
     step:base.material.identity.step,
     materialStamp:base.material.identity.materialStamp,
     particles:base.material.particles,
     slots:base.material.slots,
    });
    assert.equal(receipt.effective,'particle-distributed-grid');
    assert.equal(receipt.smokeReconstruction,installed.smokeReconstruction);
    e.copyBufferToBuffer(receipt.buffer,0,staging,0,6*16);
    d.queue.submit([e.finish()]);
   });
   await staging.mapAsync(GPUMapMode.READ);
   const values=Array.from(new Float32Array(staging.getMappedRange()));
   staging.unmap();
   const at=slot=>values.slice(slot*4,slot*4+3);
   return {at,receipt,state:controller.read()};
  }

  try{
   // 1. Spawned emitters only (environment=0, sceneLight=0): distant cold smoke probes receive smooth 1/r^2 light without spawned receivers.
   const fireOnly=await evaluate({gain:1,environmentGain:0,sceneLightGain:0});
   const nearR=fireOnly.at(2)[0],midR=fireOnly.at(3)[0],farR=fireOnly.at(4)[0];
   assert.ok(nearR>midR&&midR>farR&&farR>0,`expected inverse-square decay across distributed grid: ${nearR} > ${midR} > ${farR} > 0`);

   // 2. Persistent surrendered smoke (`material.smoke`) on the line of sight (y=-0.6 -> cells 1..2, z=0 -> cells 3..4, x in [-0.5,0.25] -> cells 2..4) attenuates firelight, while off-axis smoke (z=0..1) does not!
   for(let z=0;z<=1;z++)for(let y=1;y<=2;y++)for(let x=2;x<=4;x++)smokeCells[4*(x+8*(y+8*z))]=12.0;
   d.queue.writeBuffer(base.material.smoke.buffer,0,smokeCells);
   const offAxisSmoke=await evaluate({gain:1,environmentGain:0,sceneLightGain:0});
   assert.ok(Math.abs(offAxisSmoke.at(4)[0]-farR)<=farR*.05,`off-axis persistent smoke must not falsely darken on-axis receivers (${offAxisSmoke.at(4)[0]} vs ${farR})`);
   smokeCells.fill(0);
   for(let z=3;z<=4;z++)for(let y=1;y<=2;y++)for(let x=2;x<=4;x++)smokeCells[4*(x+8*(y+8*z))]=12.0;
   d.queue.writeBuffer(base.material.smoke.buffer,0,smokeCells);
   const smokeShadowed=await evaluate({gain:1,environmentGain:0,sceneLightGain:0});
   assert.ok(smokeShadowed.at(4)[0]<farR*.55,`persistent surrendered smoke on line of sight must shadow distant grid receivers (${smokeShadowed.at(4)[0]} vs clear ${farR})`);
   smokeCells.fill(0);d.queue.writeBuffer(base.material.smoke.buffer,0,smokeCells);

   // 3. Distributed Environment only (fire gain=0, environmentGain=1, sceneLightGain=0): environment illuminates smoke even at zero fire gain!
   const envOnly=await evaluate({gain:0,environmentGain:1,sceneLightGain:0});
   assert.ok(envOnly.at(5)[2]>envOnly.at(5)[0]*2 && envOnly.at(5)[2]>.4,`blue environment sky illuminates receivers at zero fire gain: ${envOnly.at(5)}`);

   // 4. Authored Three.js PointLight only (fire gain=0, environmentGain=0, sceneLightGain=1): green light near [0.75, 0.6, 0] lights upper/right smoke more than far-left!
   const lightOnly=await evaluate({gain:0,environmentGain:0,sceneLightGain:1});
   assert.ok(lightOnly.at(5)[1]>lightOnly.at(0)[1]*2 && lightOnly.at(5)[1]>0,`punctual Three.js light illuminates receivers with distance falloff: ${lightOnly.at(5)} vs ${lightOnly.at(0)}`);

   // 5. Full mix-in (fire + environment + scene light): superposes linearly at every grid receiver!
   const combined=await evaluate({gain:1,environmentGain:1,sceneLightGain:1});
   for(const slot of [2,3,4,5]){
    const c=combined.at(slot),f=fireOnly.at(slot),env=envOnly.at(slot),l=lightOnly.at(slot);
    for(let ch=0;ch<3;ch++){
     const expected=f[ch]+env[ch]+l[ch];
     assert.ok(Math.abs(c[ch]-expected)<=1e-3*Math.max(1,expected),`slot ${slot} ch ${ch}: combined ${c[ch]} != fire+env+light ${expected}`);
    }
   }

   // 6. Solid wall mesh between emitter (x=-0.6) and right probes (x>0) blocks firelight across x=0!
   const wall=new THREE.Mesh(new THREE.PlaneGeometry(4,4),new THREE.MeshStandardMaterial());
   wall.rotation.y=Math.PI/2;
   wall.position.set(0,0,0);
   wall.castShadow=true;
   scene.add(wall);
   const walled=await evaluate({gain:1,environmentGain:0,sceneLightGain:0});
   assert.ok(walled.at(4)[0]<farR*.05,`solid mesh wall must occlude spawned-emitter transport across wall (${walled.at(4)[0]} vs ${farR})`);
  }finally{
   controller.dispose();
   gather.dispose();
   for(const b of [...owned,...retired])b.destroy();
  }
 });
});

test('optical particles and persistent spent smoke both render nonzero scattered radiance from the particle distributed grid without old shared incident',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const owned=[];
  const makeTex=(size,format,usage)=>{const t=d.createTexture({size,format,usage});owned.push(t);return t;};
  const makeBuf=(size,usage)=>{const b=d.createBuffer({size,usage});owned.push(b);return b;};
  const target=makeTex([16,16],'rgba8unorm',GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC);
  const depth=makeTex([16,16],'depth32float',GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING);
  {
   const e=d.createCommandEncoder();
   e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthStoreOp:'store',depthClearValue:1}}).end();
   d.queue.submit([e.finish()]);
  }
  const reactants=d.createTexture({size:[4,4,4],dimension:'3d',format:'rg32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});owned.push(reactants);
  const fine=makeBuf(4*4*4*64,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
  const sourceBuf=makeBuf(16*16*64,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST);
  const sourceUniform=makeBuf(256,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  const identity=[1,0,0,0, 0,1,0,0, 0,0,.5,0, 0,0,.5,1];
  const invIdentity=[1,0,0,0, 0,1,0,0, 0,0,2,0, 0,0,-1,1];
  const cameraValues=new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,1,0,0, 16,16,1,0]);

  const op=createOpticalParticles(d,{transparent:true});
  const scene=new THREE.Scene();
  const spot=new THREE.PointLight(0xffffff,40,0,2);
  spot.position.set(0,0,-.5);
  scene.add(spot);

  const runtime={
   submitOpticalParticleMaterial:(encode)=>op.submitMaterialQuery(1,encode),
   setOpticalParticleIncident:(field)=>op.setPacketIncident(field),
  };
  const packet=createParticlePacketLighting({runtime:()=>runtime,scene:()=>scene});
  packet.configure({enabled:true,mode:'distributed-grid',receiverGrid:4,extinctionGrid:4,sources:1,width:1,directions:8,smokeRefinement:1,gain:0,environmentGain:0,sceneLightGain:0});

  let afterSubmit=null;
  const settings={
   enabled:true,acquisitionMode:2,capacity:4,depthMode:1,depthSlices:4,depthScale:1,
   reactionEnabled:false,transportEnabled:false,
   smokeHandoff:1,smokeGridWidth:4,smokeHandoffAge:3,smokeHandoffSteps:0,smokeHandoffSupport:0,
   smokeHandoffHeat:100,smokeHandoffFuel:1,smokeHandoffGlow:100,
   scatteredGain:2,opacity:2,gain:0,
  };
  const drawFrame=step=>{
   afterSubmit=null;
   const e=d.createCommandEncoder();
   const state=op.encode(e,{
    view:target.createView(),format:'rgba8unorm',
    source:{width:16,height:16,outputWidth:16,outputHeight:16,pixels:256,samples:0,step,held:false,backtrace:1,viewProj:identity,buffer:sourceBuf,uniform:sourceUniform},
    fine,reactants,dims:[4,4,4],invViewProj:invIdentity,settings,cameraValues,depth,depthZeroToOne:true,
    incident:null, // Old Eulerian shared incident is completely OFF / absent!
    material:{sharedIncidentEnabled:false,sharedIncidentOff:true,density:2,extinction:3,albedo:.8,smokeVisible:1},
    materialTransform:{scale:1,translate:[0,0,0]},
    materialSourceIsCurrent:()=>true,
    afterMaterialSubmit:fn=>{afterSubmit=fn;},
    identity:'smoke-handoff-lighting-test',
   });
   d.queue.submit([e.finish()]);
   afterSubmit?.();
   return state;
  };

  try{
   // Bootstrap step 0, then seed BOTH a surrendering cold soot carrier (slot 0) AND a surviving active soot carrier (slot 1)!
   drawFrame(0);
   let particleBuf=null,genBuf=null;
   op.submitMaterialQuery(0,(_e,frame)=>{particleBuf=frame.particles;genBuf=frame.birthGenerations;});
   assert.ok(particleBuf&&genBuf);
   const records=new Float32Array(4*24);
   // Carrier 0 at [-0.35, 0, 0]: age=5 >= smokeHandoffAge=3, surrenders on step 1 into persistent spent smoke!
   setParticle(records,0,{pos:[-.35,0,0],age:5,emission:[0,0,0],pitch:.22,interval:.6,soot:3});
   // Carrier 1 at [+0.35, 0, 0]: age=1 < smokeHandoffAge=3, zero heat & zero emission (reactionEnabled=false, gain=0), so it stays a strictly non-emissive active cold soot particle!
   setParticle(records,1,{pos:[.35,0,0],age:1,emission:[0,0,0],pitch:.22,interval:.6,soot:3});
   d.queue.writeBuffer(particleBuf,0,records);
   d.queue.writeBuffer(genBuf,0,new Uint32Array([1,1,0,0]));

   // Advance to step 1: carrier 0 surrenders to persistent smoke (`smokeCells`) while carrier 1 remains a cold dark soot particle!
   drawFrame(1);
   const smokeSnap=await op.smokeSnapshot();
   assert.ok(smokeSnap.active&&smokeSnap.soot>0,`carrier 0 surrendered soot to persistent smoke grid (${smokeSnap.soot})`);

   const measureSplit=async sceneLightGain=>{
    packet.configure({sceneLightGain});
    packet.tick();
    while(packet.read().phase==='preparing')await new Promise(r=>setTimeout(r,5));
    packet.tick();
    assert.equal(packet.read().receipt?.available,true);
    afterSubmit=null;
    const e=d.createCommandEncoder();
    const clearPass=e.beginRenderPass({colorAttachments:[{view:target.createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:0}}]});
    clearPass.end();
    const state=op.encode(e,{
     view:target.createView(),format:'rgba8unorm',
     source:{width:16,height:16,outputWidth:16,outputHeight:16,pixels:256,samples:0,step:1,held:true,backtrace:1,viewProj:identity,buffer:sourceBuf,uniform:sourceUniform},
     fine,reactants,dims:[4,4,4],invViewProj:invIdentity,settings,cameraValues,depth,depthZeroToOne:true,
     incident:null,
     material:{sharedIncidentEnabled:false,sharedIncidentOff:true,density:2,extinction:3,albedo:.8,smokeVisible:1},
     materialTransform:{scale:1,translate:[0,0,0]},
     materialSourceIsCurrent:()=>true,
     afterMaterialSubmit:fn=>{afterSubmit=fn;},
     identity:'smoke-handoff-lighting-test',
    });
    const rowBytes=256;
    const readback=makeBuf(rowBytes*16,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
    e.copyTextureToBuffer({texture:target},{buffer:readback,bytesPerRow:rowBytes,rowsPerImage:16},[16,16,1]);
    d.queue.submit([e.finish()]);
    afterSubmit?.();
    assert.equal(state.packetIncident.effective,'particle-distributed-grid');
    assert.equal(state.smokeHandoff.lighting,'current-particle-distributed-grid');
    await readback.mapAsync(GPUMapMode.READ);
    const bytes=new Uint8Array(readback.getMappedRange());
    let leftSmokeSum=0,rightParticleSum=0;
    for(let y=6;y<10;y++){
     for(let x=3;x<7;x++)leftSmokeSum+=bytes[y*rowBytes+x*4]+bytes[y*rowBytes+x*4+1]+bytes[y*rowBytes+x*4+2];
     for(let x=9;x<13;x++)rightParticleSum+=bytes[y*rowBytes+x*4]+bytes[y*rowBytes+x*4+1]+bytes[y*rowBytes+x*4+2];
    }
    readback.unmap();
    return {leftSmokeSum,rightParticleSum};
   };

   // Negative control (`sceneLightGain: 0`): zero intrinsic self-emission on both persistent smoke and active cold soot carrier!
   const dark=await measureSplit(0);
   assert.equal(dark.leftSmokeSum,0,`unlit persistent spent smoke must have zero self-emission, got ${dark.leftSmokeSum}`);
   assert.equal(dark.rightParticleSum,0,`unlit active cold soot particle must have zero self-emission, got ${dark.rightParticleSum}`);

   // Positive scattered witness (`sceneLightGain: 1`): PointLight illuminates BOTH persistent spent smoke and active cold soot particle!
   const lit=await measureSplit(1);
   assert.ok(lit.leftSmokeSum>0,`persistent spent smoke must render positive scattered light, got sum=${lit.leftSmokeSum}`);
   assert.ok(lit.rightParticleSum>0,`active cold soot particle must simultaneously render positive scattered light, got sum=${lit.rightParticleSum}`);
  }finally{
   packet.dispose();
   op.dispose();
   owned.forEach(r=>r.destroy());
  }
 });
});

test('Workbench packet illumination defaults fresh and inactive saves to distributed-grid and exposes live old-world lighting controls',async()=>{
 const document=new EventTarget();document.activeElement=null;
 class Element extends EventTarget{
  constructor(tag){super();this.ownerDocument=document;this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.style={};this.value='';this.min='';this.max='';const classes=new Set();this.classList={add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)};}
  append(...els){for(let el of els){if(typeof el==='string'){const node=new Element('span');node.textContent=el;el=node;}el.parentNode=this;this.children.push(el);}}
  setAttribute(k,v){(this.attrs??={})[k]=v;}
  getAttribute(k){return this.attrs?.[k]??null;}
  focus(){document.activeElement=this;}
  scrollIntoView(){}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(x=>x!==this);}
  fire(type,init={}){const e=new Event(type,{bubbles:true,cancelable:true});Object.assign(e,init);this.dispatchEvent(e);}
 }
 document.createElement=t=>new Element(t);document.getElementById=()=>null;
 let accepted={enabled:true,acquisitionMode:2,capacity:1024};
 const runtime={
  opticalParticleSettings:()=>accepted,
  setOpticalParticles:s=>{accepted={...accepted,...s};},
  setControls(){},
  splitIntegralSettings:()=>({mode:'off'}),
  setSplitIntegral(){},
  opticalParticleState:()=>({effective:'world-optical-particles',settings:accepted,sourceRenderScale:1,sourceRaySteps:8}),
  resetOpticalParticles(){throw Error('must not reset particles');},
 };
 document.defaultView={__kaminosVolumePrototype:runtime,Event,crypto:globalThis.crypto};
 // Inactive legacy save with mode:'fine-reference' (like THE_ONE_I_WOULD_KEEP_BITCH) upgrades default UI mode to 'distributed-grid'
 const inactiveLegacy={packetLighting:{enabled:false,mode:'fine-reference',receivers:8,sources:2}};
 const owner=await definition.create({
  host:{controls:{document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({attach:async()=>{},onFrame:()=>()=>{},redraw(){},dispose(){}})}},
  inputs:inactiveLegacy,record(){},updateInputs(){},
 });
 const root=new Element('div');
 owner.mount({root,document,invoke:(op,v)=>owner.operations[op](v)});
 const all=el=>[el,...el.children.flatMap(all)];
 const packetField=key=>all(root).find(el=>el.dataset?.packetSetting===key);
 try{
  assert.equal(owner.read().packetLighting.settings.mode,'distributed-grid');
  for(const key of ['receiverGrid','extinctionGrid','sources','width','directions','gain','environmentGain','sceneLightGain','environmentBlur']){
   const input=packetField(key);
   assert.ok(input,`missing distributed-grid Workbench control ${key}`);
   assert.equal(input.parentNode.hidden,false,`${key} should be visible in distributed-grid mode`);
  }
  assert.equal(packetField('receivers').parentNode.hidden,true,'spawned particle receivers count is hidden in distributed-grid mode');
  await owner.operations.setPacketLighting({receiverGrid:16,environmentGain:.75,sceneLightGain:1.25});
  const snap=owner.snapshotInputs().packetLighting;
  assert.equal(snap.mode,'distributed-grid');
  assert.equal(snap.receiverGrid,16);
  assert.equal(snap.environmentGain,.75);
  assert.equal(snap.sceneLightGain,1.25);
 }finally{await owner.dispose();}

 // Active legacy save omitting `mode` must preserve `fine-reference` rather than silently migrating an active look (F6.3)
 const activeLegacyOwner=await definition.create({
  host:{controls:{document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({attach:async()=>{},onFrame:()=>()=>{},redraw(){},dispose(){}})}},
  inputs:{packetLighting:{enabled:true,receivers:10,sources:3}},record(){},updateInputs(){},
 });
 try{
  assert.equal(activeLegacyOwner.read().packetLighting.settings.mode,'fine-reference');
  assert.equal(activeLegacyOwner.read().packetLighting.settings.receivers,10);
  assert.equal(activeLegacyOwner.read().packetLighting.settings.sources,3);
 }finally{await activeLegacyOwner.dispose();}

 // Shared `__kaminosSceneRadiance.projectSmokeEnvironment` throwing on incomplete environment must degrade cleanly to null without failing packet lighting (R2-F2)
 document.defaultView.__kaminosSceneRadiance={projectSmokeEnvironment(){throw Error('incomplete HDR extent');}};
 const resilientOwner=await definition.create({
  host:{controls:{document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({attach:async()=>{},onFrame:()=>()=>{},redraw(){},dispose(){}})}},
  inputs:{},record(){},updateInputs(){},
 });
 try{
  await resilientOwner.operations.setPacketLighting({enabled:true,mode:'distributed-grid',environmentGain:1});
  assert.equal(resilientOwner.read().packetLighting.error,null);
 }finally{
  delete document.defaultView.__kaminosSceneRadiance;
  await resilientOwner.dispose();
 }
});

test('distributed-grid survives live sources/extinctionGrid resizing without destroyed receiverTexture, rejects 800 K floor cold soot carriers with cross-stratum fallback, and preserves volumetric escaping-slab self-absorption',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const records=new Float32Array(4*24);
  const floorRgb=[THERMAL_LUT[0]*THERMAL_LUT[3],THERMAL_LUT[1]*THERMAL_LUT[3],THERMAL_LUT[2]*THERMAL_LUT[3]];
  setParticle(records,0,{pos:[-.75,-.7,0],emission:[14,7,2],pitch:.05,interval:.2,soot:.4});
  records[0*24+12]=.02; records[0*24+21]=.9;
  setParticle(records,1,{pos:[-.7,-.68,0],emission:[11,5,1],pitch:.05,interval:.2,soot:.4});
  records[1*24+12]=.02; records[1*24+21]=.85;
  setParticle(records,2,{pos:[.75,-.7,0],emission:[12,6,2],pitch:.05,interval:.2,soot:.4});
  records[2*24+12]=.02; records[2*24+21]=.9;
  setParticle(records,3,{pos:[-.55,-.65,0],emission:[10,5,1],pitch:.05,interval:.2,soot:.4});
  records[3*24+12]=.02; records[3*24+21]=.85;

  const {owned,material}=makeMaterialBuffers(d,records,[1,1,1,1],{dims:[8,8,8],pitch:.25});
  const opt=new Float32Array(148);
  opt.set([1,1],44);opt.set([1,1],56);opt.set([1,0,1,0],72);opt.set([1,2,.35,1],88);
  opt.set([1600,1,.08,.01],92);
  opt.set([1,0,1,0],104);opt.set([1,0,1,0],108);
  opt[115]=.01; // phaseGlowThreshold = 0.01 rejects visually black 820–1150 K cooling-tail smoke
  d.queue.writeBuffer(material.options,0,opt);

  const grid=createDistributedGridLighting(d);
  await grid.prepare();
  const baseSettings=packetNetworkSettings({mode:'distributed-grid',receiverGrid:8,extinctionGrid:8,sources:2,width:2,directions:8,smokeRefinement:1});
  try{
   await withGpuErrorScopes(d,'frame 1 sources=2 ext=8',async()=>{
    const e=d.createCommandEncoder();
    grid.encode(e,{material,settings:baseSettings});
    d.queue.submit([e.finish()]);
   });
   const resizedSettings=packetNetworkSettings({...baseSettings,sources:3,extinctionGrid:12});
   material.identity={...material.identity,step:11,frame:13};
   await withGpuErrorScopes(d,'frame 2 sources=3 ext=12',async()=>{
    const e=d.createCommandEncoder();
    grid.encode(e,{material,settings:resizedSettings});
    d.queue.submit([e.finish()]);
   });
   await d.queue.onSubmittedWorkDone();
   await new Promise(r=>setTimeout(r,10));
   material.identity={...material.identity,step:12,frame:14};
   await withGpuErrorScopes(d,'frame 3 after retired buffers destroy',async()=>{
    const e=d.createCommandEncoder();
    grid.encode(e,{material,settings:resizedSettings});
    d.queue.submit([e.finish()]);
   });

   // Slot 0 cools to 300 K (800 K LUT floor) and slot 1 cools to 980 K (`state.y = 0.425`, visually dark sub-`phaseGlowThreshold` cooling tail, ~9e-5 luminance < 0.01): both must release their seeds!
   const cooling980Rgb=[THERMAL_LUT[18*4]*THERMAL_LUT[18*4+3],THERMAL_LUT[18*4+1]*THERMAL_LUT[18*4+3],THERMAL_LUT[18*4+2]*THERMAL_LUT[18*4+3]];
   for(const s of [0,1]){
    const absorbing=8*1*2*(1-.35);
    const rgb=s===0?floorRgb:cooling980Rgb;
    setParticle(records,s,{pos:[s?.1:-.1,.85,0],emission:rgb.map(v=>v*absorbing),pitch:.06,interval:.25,soot:8});
    records[s*24+12]=-1;
    records[s*24+21]=s===0?0:.425;
   }
   d.queue.writeBuffer(material.particles,0,records);
   material.identity={...material.identity,step:13,frame:15};
   await withGpuErrorScopes(d,'reactive 800 K cooled-seed rejection + stratum fallback',async()=>{
    const e=d.createCommandEncoder();
    grid.encode(e,{material,settings:baseSettings});
    d.queue.submit([e.finish()]);
   });
   const inspected=await grid.inspect();
   assert.equal(inspected.activePackets,2,'both spawned emitter groups must stay active via cross-stratum fallback onto hot slots 2 and 3');
   for(const grp of inspected.emitterGroups){
    assert.ok(grp.center[1]<-.5,`emitter group ${grp.group} must anchor on lower flame burners, not cold 800K-floor smoke at y=+0.85 (got y=${grp.center[1]})`);
    assert.ok(grp.halfExtent[1]<.3,`emitter group ${grp.group} halfExtent must remain compact around flame, not inflated across cold smoke plume (got ${grp.halfExtent})`);
   }

   const probeRecords=new Float32Array(4*24);
   setParticle(probeRecords,0,{pos:[-.5,0,0],emission:[50,25,10],pitch:.12,interval:.3,soot:0});
   probeRecords[0*24+12]=.05;probeRecords[0*24+21]=1.2;
   setParticle(probeRecords,1,{pos:[.25,0,0],emission:[0,0,0],pitch:.05,interval:.2,soot:0});
   probeRecords[1*24+12]=-1;probeRecords[1*24+21]=0;
   const oneSource=packetNetworkSettings({...baseSettings,sources:1,extinctionGrid:16});
   const sampleProbe=async sootInsideFlame=>{
    probeRecords[0*24+22]=sootInsideFlame;
    d.queue.writeBuffer(material.particles,0,probeRecords);
    material.identity={...material.identity,step:material.identity.step+1,frame:material.identity.frame+1};
    const gather=createPacketIncidentGather(d,PARTICLE_LIGHT_MATERIAL_WGSL,items=>owned.push(...items));
    const staging=d.createBuffer({size:4*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    owned.push(staging);
    const e=d.createCommandEncoder();
    const out=grid.encode(e,{material,settings:oneSource});
    gather.set(out,material.identity);
    const rec=gather.encode(e,{identity:material.identity.epoch,step:material.identity.step,materialStamp:material.identity.materialStamp,particles:material.particles,slots:4});
    e.copyBufferToBuffer(rec.buffer,0,staging,0,4*16);
    d.queue.submit([e.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const val=new Float32Array(staging.getMappedRange())[4];
    staging.unmap();
    gather.dispose();
    return val;
   };
   const thinFlameLight=await sampleProbe(0);
   const thickSootyFlameLight=await sampleProbe(50);
   const escapeRatio=thickSootyFlameLight/Math.max(thinFlameLight,1e-12);
   assert.ok(escapeRatio>.04&&escapeRatio<.75,`thick sooty flame must escape via volumetric 1/tau slab skin rather than exponential blackout or unattenuated sum (ratio=${escapeRatio}, thin=${thinFlameLight}, thick=${thickSootyFlameLight})`);
  }finally{
   grid.dispose();
   owned.forEach(b=>b.destroy());
  }
 },{wgslSources:[{label:'distributed grid lighting',code:PARTICLE_DISTRIBUTED_GRID_WGSL,entryPoint:'sourceSeeds'}]});
});

test('particleLightMaterialStamp tracks opacity and optical coverage curves, depositParticleExtinction honors coverageStyle, and null envFrame does not throw on incomplete scene.environment',async()=>{
 const baseStamp=particleLightMaterialStamp(opticalParticleSettings({opacity:1}));
 assert.notEqual(particleLightMaterialStamp(opticalParticleSettings({opacity:2})),baseStamp,'opacity must update particleLightMaterialStamp on held frames');
 assert.notEqual(particleLightMaterialStamp(opticalParticleSettings({opticalCutoff:.002})),baseStamp,'opticalCutoff must update particleLightMaterialStamp on held frames');
 assert.notEqual(particleLightMaterialStamp(opticalParticleSettings({maxAge:50})),baseStamp,'maxAge must update particleLightMaterialStamp on held frames');
 assert.notEqual(particleLightMaterialStamp(opticalParticleSettings({phaseGlowThreshold:.02})),baseStamp,'phaseGlowThreshold must update particleLightMaterialStamp on held frames');
 assert.notEqual(
  particleLightMaterialStamp(opticalParticleSettings({coverage:{opacity:[[0,.25],[1,.25]]}})),
  baseStamp,
  'coverage opacity curve must update particleLightMaterialStamp on held frames',
 );

 const fakeScene=new THREE.Scene();
 fakeScene.environment={uuid:'loading-hdr-without-image-width',version:1};
 const fakeRuntime={
  submitOpticalParticleMaterial(fn){
   fn({},{identity:{epoch:1,step:1,frame:1,materialStamp:'s'},domain:{dims:[4,4,4],pitch:.5,origin:[-1,-1,-1],worldFromFine:{scale:1,translate:[0,0,0]}}},
    {limits:{maxTextureDimension3D:256,maxBufferSize:1e8,maxStorageBufferBindingSize:1e8,maxComputeWorkgroupsPerDimension:65535}});
   return {available:true,identity:{epoch:1,step:1,frame:1}};
  },
  setOpticalParticleIncident(){},
 };
 const fakeController=createParticlePacketLighting({
  runtime:()=>fakeRuntime,
  scene:()=>fakeScene,
  environment:()=>null,
  createGridNetwork:()=>({
   preparationKey:()=>'grid',
   prepare:()=>Promise.resolve(),
   encode:()=>({identity:{epoch:1,step:1,frame:1},smokeReconstruction:{texture:{},masks:{},planes:{}},receiverCount:64,maxAgeSteps:1,receipt:{gridShape:[4,4,4],extinctionShape:[4,4,4],sources:2}}),
   dispose(){},
  }),
 });
 fakeController.configure({enabled:true,mode:'distributed-grid',environmentGain:1});
 fakeController.tick();
 await new Promise(r=>setTimeout(r,5));
 fakeController.tick();
 assert.equal(fakeController.read().error,null,'null envFrame must not call sceneSmokeEnvironmentRecipe on incomplete scene.environment');
 assert.equal(fakeController.read().phase,'fresh-distributed-grid');
 fakeController.dispose();

 await withKaminosGpu(async({device:d})=>{
  const records=new Float32Array(2*24);
  setParticle(records,0,{pos:[-.6,0,0],emission:[30,15,5],pitch:.08,interval:.25,soot:0});
  setParticle(records,1,{pos:[-.1,0,0],emission:[0,0,0],pitch:.18,interval:.5,soot:10});
  const {owned,material}=makeMaterialBuffers(d,records,[1,1],{dims:[8,8,8],pitch:.25});
  const grid=createDistributedGridLighting(d);
  await grid.prepare();
  const s=packetNetworkSettings({mode:'distributed-grid',receiverGrid:8,extinctionGrid:12,sources:1,width:1,directions:8,smokeRefinement:1,gain:1,environmentGain:0,sceneLightGain:0});
  const measureBehindBlocker=async opacityMult=>{
   const covData=coverageBufferData(particleCoverage({opacity:[[0,opacityMult],[1,opacityMult]]}));
   const covBuf=d.createBuffer({size:covData.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   owned.push(covBuf);
   d.queue.writeBuffer(covBuf,0,covData);
   material.coverageCurves=covBuf;
   material.identity={...material.identity,step:material.identity.step+1,frame:material.identity.frame+1};
   const probeRecords=new Float32Array(3*24);
   probeRecords.set(records);
   setParticle(probeRecords,2,{pos:[.45,0,0],emission:[0,0,0],pitch:.05,interval:.2,soot:0});
   const pBuf=d.createBuffer({size:3*96,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   const gBuf=d.createBuffer({size:3*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   owned.push(pBuf,gBuf);
   d.queue.writeBuffer(pBuf,0,probeRecords);d.queue.writeBuffer(gBuf,0,new Uint32Array([1,1,1]));
   const m={...material,particles:pBuf,birthGenerations:gBuf,slots:3};
   const gather=createPacketIncidentGather(d,PARTICLE_LIGHT_MATERIAL_WGSL,items=>owned.push(...items));
   const staging=d.createBuffer({size:3*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   owned.push(staging);
   const e=d.createCommandEncoder();
   const out=grid.encode(e,{material:m,settings:s});
   gather.set(out,m.identity);
   const rec=gather.encode(e,{identity:m.identity.epoch,step:m.identity.step,materialStamp:m.identity.materialStamp,particles:pBuf,slots:3});
   e.copyBufferToBuffer(rec.buffer,0,staging,0,3*16);
   d.queue.submit([e.finish()]);
   await staging.mapAsync(GPUMapMode.READ);
   const v=new Float32Array(staging.getMappedRange())[8];
   staging.unmap();gather.dispose();
   return v;
  };
  try{
   const fullOpacityShadowed=await measureBehindBlocker(1.0);
   const lowOpacityShadowed=await measureBehindBlocker(0.1);
   assert.ok(lowOpacityShadowed>fullOpacityShadowed*1.35,`coverage opacity curve 0.1 must reduce particle extinction shadowing consistently with smoke handoff (${lowOpacityShadowed} vs ${fullOpacityShadowed})`);
  }finally{
   grid.dispose();
   owned.forEach(b=>b.destroy());
  }
 });
});
