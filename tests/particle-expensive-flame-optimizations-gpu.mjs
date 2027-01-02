// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createOpticalParticles} from '../src/volume-optical-particles.mjs';
import {createParticleField,particleFieldPlan} from '../src/volume-particle-field.mjs';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';

const particleWgsl='struct Particle {anchor:vec4<f32>,source:vec4<f32>,emission:vec4<f32>,motion:vec4<f32>,shape:vec4<f32>,state:vec4<f32>}';
const rec=(position,state,weight=1,active=1,emission=[7,8,9,10],motion=[11,12,13,1])=>[
 ...position,active,2,3,4,5,...emission,...motion,1,0,1,weight,...state,
];
const near=(a,b,label,tol=2e-5)=>assert.ok(Math.abs(a-b)<=tol*Math.max(1,Math.abs(b)),`${label}: ${a} vs ${b}`);

async function readFloats(d,b){
 const r=d.createBuffer({size:b.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
 try{
  const e=d.createCommandEncoder();
  e.copyBufferToBuffer(b,0,r,0,b.size);
  d.queue.submit([e.finish()]);
  await r.mapAsync(GPUMapMode.READ);
  return new Float32Array(r.getMappedRange().slice(0));
 }finally{r.unmap();r.destroy();}
}

function createEmitterHarness(d,{dims=[4,8,4],outputSize=16,lightValue=[0.4,0.7,1.2]}={}){
 const cellCount=dims[0]*dims[1]*dims[2];
 const pitch=2/dims[0];
 const fine=d.createBuffer({size:cellCount*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const reactants=d.createTexture({size:dims,dimension:'3d',format:'rg32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 const solid=d.createTexture({size:dims,dimension:'3d',format:'r8uint',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 const aperture=d.createTexture({size:[2,2,1],dimension:'2d',format:'r32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 const noise=d.createTexture({size:[2,2,1],dimension:'2d',format:'r32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 const collection=d.createTexture({size:[6,3,1],dimension:'2d',format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 d.queue.writeTexture({texture:solid},new Uint8Array(cellCount),{bytesPerRow:dims[0],rowsPerImage:dims[1]},dims);

 function uploadGrid({stateFn=()=>[0,0,0,1],velFn=()=>[0,0,0]}={}){
  const material=new Float32Array(cellCount*16);
  const oxygen=new Float32Array(cellCount*2);
  for(let z=0;z<dims[2];z++)for(let y=0;y<dims[1];y++)for(let x=0;x<dims[0];x++){
   const idx=x+dims[0]*(y+dims[1]*z);
   const pos=[-1+(x+0.5)*pitch,-1+(y+0.5)*pitch,-1+(z+0.5)*pitch];
   const s=stateFn(pos,[x,y,z]);
   const v=velFn(pos,[x,y,z]);
   material.set([v[0],v[1],v[2],0],idx*16);
   material.set([s[2],s[1],s[0],0],idx*16+4);
   oxygen.set([s[3],0.01],idx*2);
  }
  d.queue.writeBuffer(fine,0,material);
  d.queue.writeTexture({texture:reactants},oxygen,{bytesPerRow:dims[0]*8,rowsPerImage:dims[1]},dims);
 }
 uploadGrid();

 const lightTex=d.createTexture({size:[1,1,1],dimension:'3d',format:'rgba32float',usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
 d.queue.writeTexture({texture:lightTex},new Float32Array([lightValue[0],lightValue[1],lightValue[2],1]),{bytesPerRow:16,rowsPerImage:1},[1,1,1]);
 const masks=d.createBuffer({size:4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 d.queue.writeBuffer(masks,0,new Uint32Array([0x3fffffff]));
 const planes=d.createBuffer({size:16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const incident={texture:lightTex,masks,planes,generation:1,frame:1};

 const births=d.createBuffer({size:64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
 const sourceUniform=d.createBuffer({size:240,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const identity=[1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
 const sf=new Float32Array(60);
 sf.set(identity);
 sf.set([0,dims[0],pitch,0],28);
 d.queue.writeBuffer(sourceUniform,0,sf);
 const target=d.createTexture({size:[outputSize,outputSize],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
 const depth=d.createTexture({size:[outputSize,outputSize],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
 const camera=new Float32Array(20);
 camera.set([1,0,0,0, 0,1,0,0, 0,0,1,0, 1,1,1,0, outputSize,outputSize,1,0]);
 const uniformValues=[1,0.5,0.5,0.5, 0,1,0,0.5, 1,0.1,1,1, 1,0.25,0.25,0, 1,0,0,0, 0,1,0,0];
 const emitter={
  lo:[0,0,0],span:[1,1,1],uniformValues,aperture,noise,collection,solid,sourceStep:0,
 };
 const owner=createOpticalParticles(d,{transparent:true});
 const source={buffer:births,uniform:sourceUniform,width:1,height:1,outputWidth:outputSize,outputHeight:outputSize,displayWidth:outputSize,displayHeight:outputSize,pixels:0,samples:0,step:0,backtrace:1,viewProj:identity};

 async function draw(step,settings={},extra={}){
  source.step=step;
  source.held=extra.held===true;
  let publish;
  let pixels;
  await withGpuErrorScopes(d,'expensive-flame optimization harness',async()=>{
   const e=d.createCommandEncoder();
   const dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:extra.depthValue??1,depthStoreOp:'store'}});
   dp.end();
   owner.encode(e,{
    view:target.createView(),format:'rgba8unorm',source:{...source,step},fine,reactants,dims,invViewProj:identity,
    settings:{
     enabled:true,acquisitionMode:2,capacity:16,emitterBirthsPerStep:4,
     exchangeWholeSheet:true,exchangeCellSize:1,exchangeEmitterSubdivisions:2,
     depthMode:1,depthSlices:8,depthScale:1,stateLife:0,...settings,
    },
    cameraValues:camera,depth,identity:'opt-fixture',emitter:extra.emitter===null?null:{...emitter,sourceStep:step-1},solid,
    incident:extra.incident===undefined?incident:extra.incident,
    material:{density:1,extinction:2,albedo:0.4,smokeVisible:1,...(extra.material??{})},
    materialTransform:{scale:1,translate:[0,0,0]},
    afterMaterialSubmit:fn=>{publish=fn;},
   });
   const read=d.createBuffer({size:256*outputSize,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   e.copyTextureToBuffer({texture:target},{buffer:read,bytesPerRow:256},[outputSize,outputSize]);
   d.queue.submit([e.finish()]);
   publish?.();
   await read.mapAsync(GPUMapMode.READ);
   const raw=new Uint8Array(read.getMappedRange());
   pixels=new Uint8Array(outputSize*outputSize*4);
   for(let y=0;y<outputSize;y++)pixels.set(raw.subarray(y*256,y*256+outputSize*4),y*outputSize*4);
   read.unmap();read.destroy();
  });
  return pixels;
 }

 return {
  owner,draw,uploadGrid,dims,pitch,
  dispose(){
   owner.dispose();fine.destroy();reactants.destroy();solid.destroy();
   aperture.destroy();noise.destroy();collection.destroy();
   lightTex.destroy();masks.destroy();planes.destroy();
   births.destroy();sourceUniform.destroy();target.destroy();depth.destroy();
  },
 };
}

test('drawList autoCull excludes optically-zero waiting air while matching unculled optical pixels and retaining air in debugView',async()=>withKaminosGpu(async({device:d})=>{
 const h=createEmitterHarness(d,{dims:[4,4,4],outputSize:16});
 try{
  h.uploadGrid({stateFn:([x])=>x<0?[0.9,1.0,0.2,0.4]:[0,0,0,1]});
  const base={
   capacity:8,emitterBirthsPerStep:4,exchangeCellSize:2,exchangeEmitterSubdivisions:1,
   airEnabled:true,airCapacity:16,airBand:1,airVolume:0.25,airOxygenMin:0.1,airFuelMin:0.01,
   exchangeEvery:1,reactionEnabled:true,transportEnabled:false,
  };
  await h.draw(0,{...base,autoCull:true});
  await h.draw(1,{...base,autoCull:true});
  // Step 2 claims fresh waiting air parcels after exchange; before step 3 exchange they are unmixed oxygen.
  const culledImg=await h.draw(2,{...base,autoCull:true});
  const sample=await h.owner.sample();
  const snapOptical=await h.owner.drawListSnapshot();
  const activePrimary=[],waitingAir=[],mixedAir=[];
  for(let i=0;i<24;i++){
   const p=sample.records.subarray(i*24,(i+1)*24);
   if(!(p[3]>0))continue;
   if(i<8)activePrimary.push(i);
   else if(p[8]>0||p[9]>0||p[10]>0||p[11]>0||p[20]>0||p[21]>0||p[22]>0)mixedAir.push(i);
   else waitingAir.push(i);
  }
  assert.ok(activePrimary.length>0,'fixture has active primary fuel carriers');
  assert.ok(waitingAir.length>0,'fixture has live untouched waiting air carriers');
  assert.equal(mixedAir.length,0,'freshly claimed step-2 air has not mixed yet');
  assert.deepEqual([...snapOptical.slots].sort((a,b)=>a-b),activePrimary,'optical drawCull skips untouched waiting air');
  const unculledImg=await h.draw(2,{...base,autoCull:false},{held:true});
  assert.deepEqual(culledImg,unculledImg,'skipping untouched waiting air is byte-identical in optical presentation');

  // Diagnostic oxidizer view (debugView: 3) must retain untouched waiting air in drawList.
  const debugCulled=await h.draw(2,{...base,autoCull:true,debugView:3,depthMode:0},{held:true});
  const snapDebug=await h.owner.drawListSnapshot();
  assert.deepEqual([...snapDebug.slots].sort((a,b)=>a-b),[...activePrimary,...waitingAir],'debugView retains untouched waiting air');
  const debugUnculled=await h.draw(2,{...base,autoCull:false,debugView:3,depthMode:0},{held:true});
  assert.deepEqual(debugCulled,debugUnculled,'debugView autoCull matches unculled rendering');

  // Convert one waiting air slot into mixed soot/fuel and verify optical drawCull admits it immediately.
  const convertSlot=waitingAir[0];
  const edited=new Float32Array(sample.records.subarray(convertSlot*24,(convertSlot+1)*24));
  edited[11]=0.25;edited[22]=0.3;
  assert.ok(h.owner.submitMaterialQuery(2,(_,frame)=>d.queue.writeBuffer(frame.particles,convertSlot*96,edited)).available);
  const mixedCulled=await h.draw(2,{...base,autoCull:true},{held:true});
  const snapAfterMix=await h.owner.drawListSnapshot();
  assert.deepEqual([...snapAfterMix.slots].sort((a,b)=>a-b),[...activePrimary,convertSlot],'mixed air parcel joins the optical draw list');
  const mixedUnculled=await h.draw(2,{...base,autoCull:false},{held:true});
  assert.deepEqual(mixedCulled,mixedUnculled,'mixed air autoCull matches unculled optical rendering');
 }finally{h.dispose();}
}));

test('reduceField packs 8 nodes per workgroup across partial tails, multi-row indirect dispatches, refinement and slip sharing',async()=>withKaminosGpu(async({device:d})=>{
 const plan65=particleFieldPlan(d.limits,{slots:16,dims:[4,4,4],pitch:0.5,cellSize:1,exchangeWholeSheet:false});
 assert.equal(plan65.nodeCount,125);
 assert.equal(plan65.fieldDispatch.x,Math.ceil(125/8),'reduceField dispatches 1 workgroup per 8 nodes');

 const limited=new Proxy(d,{get(t,k){
  if(k==='limits')return new Proxy(t.limits,{get(l,p){return p==='maxComputeWorkgroupsPerDimension'?7:Reflect.get(l,p,l);}});
  const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;
 }});

 // Exercise partial workgroup tails (8, 12..16, 60+ occupied nodes) across multi-row indirect dispatch (row limit = 7 workgroups = 56 nodes/row; 7^3 = 343 nodes => 43 max workgroups <= 7*7).
 for(const count of [1,2,12]){
  const pts=[];
  for(let i=0;i<count;i++){
   const x=count===2&&i===1?-0.50:-0.88+0.58*(i%4);
   const y=-0.88+0.58*(Math.floor(i/4)%3);
   const z=-0.88+0.88*Math.floor(i/6);
   pts.push(rec([x,y,z],[1+(i%3),2*(i%4),0.5*(i%2),1+(i%5)],1+(i%4)));
  }
  const runField=async(dev,wholeSheet,extra={})=>{
   const patchNodes=extra.refineEmitter?5*5*5:0;
   const buf=d.createBuffer({size:pts.length*96,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
   const vel=d.createBuffer({size:(2*pts.length+7*7*7+patchNodes)*16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});
   const gen=d.createBuffer({size:pts.length*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   const owner=createParticleField(dev,{particleWgsl});
   try{
    d.queue.writeBuffer(buf,0,new Float32Array(pts.flat()));
    const vInit=new Float32Array((2*pts.length+7*7*7+patchNodes)*4);
    for(let i=0;i<pts.length;i++)vInit.set([i+1,-0.5*i,0.25*i,0],i*4);
    d.queue.writeBuffer(vel,0,vInit);
    d.queue.writeBuffer(gen,0,Uint32Array.from({length:pts.length},(_,i)=>i+1));
    let state;
    await withGpuErrorScopes(d,`reduceField wholeSheet=${wholeSheet} count=${count}`,async()=>{
     const e=d.createCommandEncoder();
     state=owner.encode(e,{
      particles:buf,velocities:vel,velocityExchange:0.6,slots:pts.length,dims:[3,3,3],pitch:2/3,
      stepDelta:1,step:1,frame:1,strength:1,time:1.5,cellSize:wholeSheet?1:0.5,
      exchangeWholeSheet:wholeSheet,exchangeEmitterSubdivisions:wholeSheet?2:1,
      mixFuelReference:extra.mixFuelReference??false,peerGenerations:gen,burnReference:1,peerBurnScale:1,
      heatRate:1,speciesRate:1,sootRate:1,...extra,
     });
     d.queue.submit([e.finish()]);
     await d.queue.onSubmittedWorkDone();
    });
    const stats=await owner.statistics({fineSupport:true});
    return {
     records:await readFloats(d,buf),
     velocities:(await readFloats(d,vel)).slice(0,pts.length*4),
     nodes:await readFloats(d,state.field.buffer),
     support:await readFloats(d,state.peerSupport),
     stats,
    };
   }finally{owner.dispose();buf.destroy();vel.destroy();gen.destroy();}
  };
  const dense=await runField(d,false);
  const compact=await runField(limited,true);
  if(count===1)assert.equal(compact.stats.reducedNodes,8,'single interior particle touches 8 trilinear nodes (exact 1 workgroup)');
  if(count===2)assert.ok(compact.stats.reducedNodes>8&&compact.stats.reducedNodes%8!==0,`partial tail workgroup exercised: ${compact.stats.reducedNodes}`);
  if(count===12)assert.ok(compact.stats.reducedNodes>56,`multi-row indirect workgroup dispatch (> 7 workgroups) exercised: ${compact.stats.reducedNodes}`);
  for(let i=0;i<dense.records.length;i++)near(compact.records[i],dense.records[i],`carrier[${i}] count=${count}`);
  for(let i=0;i<dense.velocities.length;i++)near(compact.velocities[i],dense.velocities[i],`vel[${i}] count=${count}`);
  // Node layout is [state.xyzw, mass.x, mass.y (wholeSheet/fine self-share moment), mass.z (burn), mass.w (fuelRef)]
  for(let i=0;i<dense.nodes.length;i++){
   if(i%8===5||i%8===7)continue;
   near(compact.nodes[i],dense.nodes[i],`node[${i}] count=${count}`);
  }
  for(let i=0;i<dense.support.length;i+=2)near(compact.support[i],dense.support[i],`peerSupport[${i}] count=${count}`);
  if(count===12){
   const withRef=await runField(limited,true,{mixFuelReference:true});
   const refBefore=pts.reduce((s,r)=>s+r[19]*r[11],0);
   const refAfter=pts.reduce((s,r,idx)=>s+r[19]*withRef.records[idx*24+11],0);
   near(refAfter,refBefore,'wholeSheet mixFuelReference weighted fuel-reference conservation');
   const patched=await runField(limited,false,{cellSize:1,exchangeEmitterPadding:0,exchangeEmitterSubdivisions:2,refineEmitter:{lo:[0,0,0],span:[1,1,1]}});
   for(let k=0;k<4;k++){
    const beforeSum=pts.reduce((s,r)=>s+r[19]*r[20+k],0);
    const afterSum=pts.reduce((s,r,idx)=>s+r[19]*patched.records[idx*24+20+k],0);
    near(afterSum,beforeSum,`refined patch conservation component ${k}`);
   }
  }
 }
}));

test('air coarse rich-fuel mask matches exact richContact across airBand 0/1/4, >128-bin multi-word X rows, boundary inflow and capacity deferral',async()=>withKaminosGpu(async({device:d})=>{
 // Reference oracle mirroring exact richContact(pos) in JS to check every claimed air carrier and eligible counter.
 function exactRichContactJs(pos,records,primarySlots,spacing,band,stoich,fuelFloor){
  const halfWidth=(1.5+band)*spacing;
  for(let i=0;i<primarySlots;i++){
   const base=i*24;
   if(!(records[base+3]>0))continue;
   if(Math.abs(records[base]-pos[0])<=halfWidth &&
      Math.abs(records[base+1]-pos[1])<=halfWidth &&
      Math.abs(records[base+2]-pos[2])<=halfWidth &&
      records[base+20]-records[base+23]/stoich>fuelFloor){
    return true;
   }
  }
  return false;
 }
 // Fault control: an off-by-one 4-bin block truncation misses rich contact across macro boundaries.
 const sampleRec=new Float32Array(24);
 sampleRec.set([-0.24,0,0,1]);sampleRec.set([0.8,1,0,0.1],20);
 assert.equal(exactRichContactJs([0.05,0,0],sampleRec,1,0.1,2,3.0,0.01),true);
 const faultyTruncatedOracle=(pos,records,spacing,band)=>{
  const qx=Math.floor((pos[0]+1)/spacing)>>2,px=Math.floor((records[0]+1)/spacing)>>2;
  return qx===px && Math.abs(records[0]-pos[0])<=(1.5+band)*spacing;
 };
 assert.notEqual(
  faultyTruncatedOracle([0.05,0,0],sampleRec,0.1,2),
  exactRichContactJs([0.05,0,0],sampleRec,1,0.1,2,3.0,0.01),
  'fault control: macro-cell lookup without cross-macro range check fails across 4-bin macro boundary'
 );

 // Exercise multi-word X rows (>32 macro-X blocks => >128 X bins: 18 * 8 = 144 bins, partial 36 macro-X => 2 u32 words/row)
 // plus non-divisible Y/Z dimensions, airBand 0/1/4, boundary inflow, and capacity deferral (eligible > placed).
 const h=createEmitterHarness(d,{dims:[18,6,6],outputSize:8});
 try{
  h.uploadGrid({
   stateFn:(_,[cx])=>cx===0?[0.9,1.1,0.1,0.2]:[0,0,0,1],
   velFn:()=>[0.12,0.08,0],
  });
  const observed={};
  for(const airBand of [0,1,4]){
   h.owner.reset();
   const cfg={
    capacity:12,emitterBirthsPerStep:6,
    exchangeWholeSheet:true,exchangeCellSize:1,exchangeEmitterSubdivisions:8, // 144 x 48 x 48 = 331,776 air cells (36 macro-X => 2 u32 words/row)
    airEnabled:true,airCapacity:24,airBand,airVolume:0.2,airOxygenMin:0.05,airFuelMin:0.01,
    exchangeEvery:1,transportEnabled:true,flow:1,carryVelocity:true,
   };
   await h.draw(0,cfg);
   await h.draw(1,{...cfg,reactionEnabled:false,transportEnabled:false,birthsEnabled:true});
   // Also place a rich carrier in cx=16 (x near +0.83 => bin x ~ 132 => macro mx = 33 >= 32, exercising word wx=1!)
   const farRich=new Float32Array(24);
   farRich.set([0.83,-0.83,-0.83,1]);
   farRich.set([0,0,0,0.9],8);
   farRich.set([2/18,0,1,0.05],16);
   farRich.set([0.9,1.1,0.1,0.2],20);
   assert.ok(h.owner.submitMaterialQuery(1,(_,frame)=>{
    d.queue.writeBuffer(frame.particles,11*96,farRich);
    d.queue.writeBuffer(frame.birthGenerations,11*4,new Uint32Array([1]));
   }).available);
   const afterStep1=await h.owner.sample();
   // Step 2 groups step-1 carriers (including slot 11 at mx=33) and runs claimAir + admitInflow.
   await h.draw(2,{...cfg,exchangeStrength:0.5});
   const afterStep2=await h.owner.sample();
   const stats=await h.owner.statistics();
   observed[airBand]=stats.air;
   const spacing=afterStep2.state.air.spacing;
   assert.equal(afterStep2.state.exchange.cellDims[0],144,'multi-word X bitmask (>128 bins) is active');
   assert.ok(stats.air.eligible>=stats.air.placed&&stats.air.placed>0,`airBand=${airBand} places parcels and tracks eligible count: ${JSON.stringify(stats.air)}`);
   let verifiedAir=0,nearSecondWord=0;
   for(let i=12;i<12+24;i++){
    const p=afterStep2.records.subarray(i*24,(i+1)*24);
    if(!(p[3]>0))continue;
    verifiedAir++;
    if(p[0]>0.5)nearSecondWord++;
    const stepShift=0.25*spacing+2/18;
    const ok=exactRichContactJs([p[0],p[1],p[2]],afterStep1.records,12,spacing,airBand+stepShift/spacing,3.63,0.01);
    assert.equal(ok,true,`claimed air slot ${i} (band=${airBand}) must satisfy richContact`);
   }
   assert.equal(verifiedAir,stats.air.placed);
   assert.ok(nearSecondWord>0,'second u32 word (mx >= 32, bin >= 128) places rich-contact air');
   if(airBand===4)assert.ok(stats.air.deferred>0,'capacity deferral (eligible > placed) exercised');
  }
  assert.deepEqual(observed,{
   0:{freeBefore:24,eligible:27,placed:24,deferred:3},
   1:{freeBefore:24,eligible:125,placed:24,deferred:101},
   4:{freeBefore:24,eligible:1331,placed:24,deferred:1307},
  },'coarse 4x4x4 32-bit macro bitmask matches brute-force richContact 3^3, 5^3 and 11^3 eligibility bit-for-bit');
 }finally{h.dispose();}
}));

test('smokeMarch skips empty voxels cleanly with active 3D incident light while preserving lit occupied smoke intervals',async()=>withKaminosGpu(async({device:d})=>{
 const h=createEmitterHarness(d,{dims:[4,4,4],outputSize:16,lightValue:[0.5,0.8,1.4]});
 try{
  const cfg={
   capacity:8,emitterBirthsPerStep:0,
   exchangeWholeSheet:true,exchangeCellSize:2,exchangeEmitterSubdivisions:1,
   depthMode:1,depthSlices:8,depthScale:1,
   smokeHandoff:1,smokeGridWidth:8,smokeHandoffAge:1,smokeHandoffHeat:0.5,smokeHandoffFuel:0.05,
   smokeHandoffSteps:0,smokeHandoffSupport:0,
   reactionEnabled:false,transportEnabled:false,birthsEnabled:false,
  };
  const emptyPixels=await h.draw(0,cfg);
  assert.ok(emptyPixels.every(v=>v===0),'all-empty lit smoke volume produces exact zero RGBA');

  // Seed one spent soot carrier in the left half so step 1 hands off soot to only a sparse subset of the 8^3 smoke grid;
  // the right half of the image marches through purely empty lit smoke voxels.
  const carrier=new Float32Array(24);
  carrier.set([-0.55,0.0,0.0,3]); // anchor.w = 3 => age 2 >= smokeHandoffAge (1)
  carrier.set([0.5,0.8,1.4,-1],4);
  carrier.set([0,0,0,0.2],8);
  carrier.set([0.5,0,1,0.35],16);
  carrier.set([0,0.05,0.8,0.5],20); // low fuel & heat, high soot => transfers to smokeGrid
  assert.ok(h.owner.submitMaterialQuery(0,(_,frame)=>{
   d.queue.writeBuffer(frame.particles,0,carrier);
   d.queue.writeBuffer(frame.birthGenerations,0,new Uint32Array([1]));
  }).available);

  const litSmoke=await h.draw(1,cfg);
  const snap=await h.owner.smokeSnapshot();
  assert.ok(snap.soot>0,'soot transferred into persistent smoke grid');
  let leftLit=0,rightNonZero=0;
  for(let y=0;y<16;y++)for(let x=0;x<16;x++){
   const o=(y*16+x)*4;
   const sum=litSmoke[o]+litSmoke[o+1]+litSmoke[o+2]+litSmoke[o+3];
   if(x<8&&litSmoke[o+2]>0&&litSmoke[o+3]>0)leftLit++;
   if(x>=13&&sum>0)rightNonZero++;
  }
  assert.ok(leftLit>0,'occupied smoke cells scatter 3D incident blue-weighted light');
  assert.equal(rightNonZero,0,'rays through empty smoke voxels remain exact zero with finite light integral');
 }finally{h.dispose();}
}));
