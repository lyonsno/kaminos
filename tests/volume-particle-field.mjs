// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createParticleField} from '../src/volume-particle-field.mjs';
import {PARTICLE_STATE_WGSL} from '../src/volume-particle-state.mjs';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';
const create=createParticleField;
const particleWgsl='struct Particle {anchor:vec4<f32>,source:vec4<f32>,emission:vec4<f32>,motion:vec4<f32>,shape:vec4<f32>,state:vec4<f32>}';
const rec=(position,state,weight=1,active=1)=>[...position,active,2,3,4,5,6,7,8,9,10,11,12,13,1,0,1,weight,...state];
async function read(d,b){const r=d.createBuffer({size:b.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});try{const e=d.createCommandEncoder();e.copyBufferToBuffer(b,0,r,0,b.size);d.queue.submit([e.finish()]);await r.mapAsync(GPUMapMode.READ);return new Float32Array(r.getMappedRange().slice(0));}finally{r.unmap();r.destroy();}}
async function fixture(d,rows,run){const b=d.createBuffer({size:rows.length*96,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC}),owner=create(d,{particleWgsl}),before=new Float32Array(rows.flat());d.queue.writeBuffer(b,0,before);let step=0;
 function encode(e,options={}){return owner.encode(e,{particles:b,slots:rows.length,dims:[4,4,4],pitch:.5,stepDelta:1,frame:++step,step,strength:1,time:1,cellSize:1,heatRate:1,speciesRate:1,sootRate:1,...options});}
 async function update(options={}){let state;await withGpuErrorScopes(d,'overlapping exchange field',async()=>{const e=d.createCommandEncoder();state=encode(e,options);d.queue.submit([e.finish()]);await d.queue.onSubmittedWorkDone();});return {records:await read(d,b),state};}
 try{await run({b,owner,before,encode,update});}finally{owner.dispose();b.destroy();}}
const near=(a,b,label)=>assert.ok(Math.abs(a-b)<2e-5*Math.max(1,Math.abs(b)),`${label}: ${a} versus ${b}`);
test('overlapping field transfers heat across an old bin face, includes all local contributors and preserves weighted state',async()=>withKaminosGpu(async({device:d})=>fixture(d,[rec([-.51,-.75,-.75],[1,4,2,1],2),rec([-.49,-.75,-.75],[3,0,0,2],1),rec([-.48,-.75,-.75],[2,0,1,3],3),rec([.75,.75,.75],[7,0,4,5],1)],async({before,update})=>{
 const {records:a}=await update();assert.ok(a[45]>0,'cold carrier across the old bin wall receives heat');assert.ok(a[69]>0,'third local carrier participates in the same update');assert.equal(a[93],0,'distant carrier receives no heat');
 for(let k=0;k<4;k++){let x=0,y=0;for(let i=0;i<4;i++){x+=before[i*24+19]*before[i*24+20+k];y+=a[i*24+19]*a[i*24+20+k];}near(y,x,'weighted component conservation');}
 for(let i=0;i<a.length;i++)if(i%24<20)assert.equal(a[i],before[i],'exchange changes composition only');
})));
test('component rates are independent and zero work skips grouping unless following requires it',async()=>withKaminosGpu(async({device:d})=>fixture(d,[rec([-.51,-.75,-.75],[1,4,2,1]),rec([-.49,-.75,-.75],[3,0,0,2])],async({before,update})=>{
 const off=await update({strength:0,requireGrouping:false});assert.deepEqual(off.records,before);assert.equal(off.state.work.grouping,false,'off means no hidden count/prefix/scatter');
 const a=await update({heatRate:1,speciesRate:0,sootRate:0});assert.ok(a.records[45]>0);for(const i of [20,22,23,44,46,47])assert.equal(a.records[i],before[i],'non-thermal rates stay frozen');
})));
test('a connected hot-seed ignition front advances through retained fuel across grouping boundaries',async()=>withKaminosGpu(async({device:d})=>{
 const rows=Array.from({length:16},(_,i)=>rec([-.85+i*.1,-.75,-.75],[1,i<2?1:0,0,3]));
 await fixture(d,rows,async({b,owner,encode})=>{
  const code=particleWgsl+PARTICLE_STATE_WGSL+'@group(0) @binding(0) var<storage,read_write> p:array<Particle>; @compute @workgroup_size(64) fn burn(@builtin(global_invocation_id) id:vec3<u32>){if(id.x>=arrayLength(&p)){return;}p[id.x].state=particleCompositionBurn(p[id.x].state,.2,vec4<f32>(1,3,.15,.5),vec4<f32>(.5,1000,0,1000)).state;}';
  const pipeline=d.createComputePipeline({layout:'auto',compute:{module:d.createShaderModule({code}),entryPoint:'burn'}}),bind=d.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:b}}]});
  const ignition=Array(16).fill(null);for(let t=0;t<36;t++){const e=d.createCommandEncoder();encode(e,{dims:[10,10,10],pitch:.2,stepDelta:.2,time:.3,speciesRate:0,sootRate:0});const pass=e.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(1);pass.end();d.queue.submit([e.finish()]);owner.invalidate?.();const current=await read(d,b);if(t===0)assert.equal(current[15*24+20],1,'distant fuel remains unignited after the first exchange/reaction');for(let i=0;i<16;i++)if(ignition[i]===null&&current[i*24+20]<.95)ignition[i]=t+1;}
  await d.queue.onSubmittedWorkDone();const a=await read(d,b);assert.ok(a[7*24+20]<.95,'fuel initially cold several bins away is ignited by the connected front');assert.ok(ignition[7]>ignition[2]&&ignition[15]>ignition[7],'ignition progresses through space over multiple updates');console.log('Connected-front ignition updates',JSON.stringify(ignition));
 });
}));

test('field cadence accumulates elapsed reaction time and grouping remains available for following',async()=>withKaminosGpu(async({device:d})=>fixture(d,[rec([-.5,-.75,-.75],[1,2,1,1]),rec([-.49,-.75,-.75],[0,0,0,0])],async({owner,update})=>{const a=await update({step:1,stepDelta:1,interval:3});assert.equal(a.state.work.fieldGather,true);owner.invalidate();const held=await update({step:2,stepDelta:1,interval:3});assert.equal(held.state.work.fieldGather,false);assert.equal(held.state.work.grouping,false);assert.deepEqual(held.records,a.records);const follow=await update({step:3,stepDelta:1,interval:3,requireGrouping:true});assert.equal(follow.state.work.grouping,true);assert.equal(follow.state.work.fieldGather,false);const compact=await owner.statistics();assert.equal(compact.active,2);assert.equal(compact.step,3);const b=await update({step:4,stepDelta:1,interval:3});near(b.state.fractions[0],-Math.expm1(-3),'accumulated exchange fraction');assert.equal(b.state.work.fieldGather,true);const pause=await update({step:4,stepDelta:0,interval:3});assert.equal(pause.state.work.fieldGather,false);assert.deepEqual(pause.records,b.records);})));

test('all dense contributors participate and a two-dimensional node dispatch covers the final node',async()=>withKaminosGpu(async({device:d})=>{const limited=new Proxy(d,{get(t,k){if(k==='limits')return new Proxy(t.limits,{get(l,p){return p==='maxComputeWorkgroupsPerDimension'?8:Reflect.get(l,p,l);}});const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;}});const rows=Array.from({length:131},(_,i)=>rec([.99,.99,.99],[0,i===130?131:0,0,0]));await fixture(limited,rows,async({update})=>{const r=await update({dims:[4,4,4],pitch:.5,time:1e-6});assert.ok(r.state.field.nodeCount>64,'fixture must use more than one 8-node workgroup dispatch row');for(let i=0;i<rows.length;i++)near(r.records[i*24+21],1,'complete dense weighted mean');});}));

test('paused spacing edits keep resident grouping and field distinct from the next plan',async()=>withKaminosGpu(async({device:d})=>fixture(d,[rec([-.51,-.75,-.75],[1,2,1,1]),rec([-.49,-.75,-.75],[0,0,0,0])],async({update})=>{const a=await update({step:1});const b=await update({step:1,stepDelta:0,cellSize:2});assert.deepEqual(b.state.cellDims,a.state.cellDims,'current grouping dimensions belong to its resident ID buffers');assert.equal(b.state.work.nodeCount,0,'held field does not reduce any nodes');assert.deepEqual(b.state.planned.cellDims,[2,2,2]);assert.deepEqual(b.state.field.nodeDims,a.state.field.nodeDims);assert.equal(b.state.field.spacing,a.state.field.spacing);assert.equal(b.state.lastFieldStep,1);const next=await update({step:2,cellSize:2});assert.deepEqual(next.state.cellDims,[2,2,2]);assert.deepEqual(next.state.field.nodeDims,[3,3,3]);})));

test('emitter patch matches half spacing in its core and ordinary spacing far away, and conserves unequal carriers through the transition',async()=>withKaminosGpu(async({device:d})=>{
 const rows=Array.from({length:31},(_,i)=>rec([-.99+i*.065,-.63,-.63],[i%3,i%5,i%4,i%7],1+i%5));
 const options={dims:[8,8,8],pitch:.25,cellSize:1};
 const run=async(extra)=>{let result;await fixture(d,rows,async({update})=>{result=await update({...options,...extra});});return result;};
 const coarse=await run({}),fine=await run({cellSize:.5}),patch=await run({refineEmitter:{lo:[0,0,0],span:[2,3,3]}});
 assert.ok(Math.abs(fine.records[21]-coarse.records[21])>.01,'fixture distinguishes the two exchange lengths');
 for(let k=0;k<4;k++){
  near(patch.records[20+k],fine.records[20+k],'core exchanges at half spacing');
  near(patch.records[30*24+20+k],coarse.records[30*24+20+k],'far plume keeps coarse spacing');
  const total=rows.reduce((sum,row,i)=>sum+row[19]*patch.records[i*24+20+k],0);
  near(total,rows.reduce((sum,row)=>sum+row[19]*row[20+k],0),'weighted total including cross-boundary exchange');
 }
 assert.deepEqual(patch.state.fractions,coarse.state.fractions);
 assert.ok(patch.state.field.patch.nodeCount<fine.state.field.nodeCount);
}));

test('fine exchange reports the actual mass-weighted contribution from other carriers',async()=>withKaminosGpu(async({device:d})=>{
 const rows=[rec([-.85,-.85,-.85],[1,0,0,1]),rec([-.85,-.85,-.85],[0,1,0,1],3)];
 for(const count of [1,2])await fixture(d,rows.slice(0,count),async({owner,update})=>{
  await update({refineEmitter:{lo:[0,0,0],span:[1,1,1]}});
  const stats=await owner.statistics({fineSupport:true});
  // With coincident weights 1 and 3, average self fraction is (1²+3²)/4².
  near(stats.finePeerShare,count===1?0:0.375,'non-self weight on the fine lattice');
 });
}));

test('local extent moves the refinement boundary independently of three-way subdivision',async()=>withKaminosGpu(async({device:d})=>{
 const rows=Array.from({length:31},(_,i)=>rec([-.99+i*.06,-.7,-.7],[1,i%5,0,1],1+i%3));
 const run=async(opts)=>{let res;await fixture(d,rows,async({update})=>{res=await update({dims:[8,8,8],pitch:.25,...opts});});return res;};
 const refineEmitter={lo:[0,0,0],span:[1,3,3]};
 const fine=await run({cellSize:1/3}),coarse=await run({});
 const small=await run({refineEmitter,exchangeEmitterPadding:0,exchangeEmitterSubdivisions:3});
 const large=await run({refineEmitter,exchangeEmitterPadding:5,exchangeEmitterSubdivisions:3});
 const i=14*24+21;
 assert.ok(Math.abs(coarse.records[i]-fine.records[i])>.01);
 near(large.records[i],fine.records[i],'expanded core reaches the three-way neighborhood');
 near(small.records[i],coarse.records[i],'unexpanded region leaves that carrier coarse');
 near(small.records[21],fine.records[21],'root granularity stays fixed');
 near(large.state.field.patch.spacing,small.state.field.patch.spacing,'extent preserves granular spacing');
 const unity=await run({refineEmitter,exchangeEmitterSubdivisions:1});
 assert.equal(unity.state.field.patch,null);
 assert.deepEqual(unity.records,coarse.records);
}));

test('reacting peer density excludes self and cold neighbors, follows material weight per volume, and carries slot identity',async()=>withKaminosGpu(async({device:d})=>{
 for(const divisions of [1,2]){
  const rows=[1,2,4].map(weight=>rec([-.5,-.5,-.5],[1,.4,1,1],weight));
  rows[0][12]=rows[1][12]=1;rows[2][12]=-1;
  await fixture(d,rows,async({update})=>{
   const generations=d.createBuffer({size:12,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   d.queue.writeBuffer(generations,0,new Uint32Array([3,7,2]));
   try{
    const {state,records}=await update({peerGenerations:generations,burnReference:1,exchangeEmitterSubdivisions:divisions,refineEmitter:{lo:[0,0,0],span:[4,4,4]}});
    assert.ok(state.peerSupport,'field supplies raw per-carrier support to the draw');
    const raw=await read(d,state.peerSupport),keys=new Uint32Array(raw.buffer);
    assert.deepEqual([keys[1],keys[3],keys[5]],[3,7,2]);
    const volume=(.5/divisions)**3;
    near(raw[0],2/volume,'only the other hot carrier supplies support');
    near(raw[2],1/volume,'own reacting mass is excluded');
    near(raw[4],3/volume,'cold particle contributes zero burning mass');
    for(const [peerBurnScale,expected] of [[2,.5],[0,1]]){
     const next=await update({peerGenerations:generations,burnReference:1,peerBurnScale,exchangeEmitterSubdivisions:divisions,refineEmitter:{lo:[0,0,0],span:[4,4,4]}});
     near((await read(d,next.state.peerSupport))[0],expected*2/volume,'adjustable burn weighting counts only reacting neighbors');
    }
    for(let i=0;i<rows.length;i++)assert.deepEqual([...records.slice(24*i,24*i+20)],[...new Float32Array(rows[i].slice(0,20))]);
   }finally{generations.destroy();}
  });
 }
}));

test('whole sheet uses the core pitch beyond the emitter and only reduces nodes touching occupied bins',async()=>withKaminosGpu(async({device:d})=>{
 const rows=[rec([-.99,-.99,-.99],[1,4,0,1],3),rec([-.92,-.98,-.96],[2,1,2,1]),rec([.98,.94,.96],[2,3,1,4]),rec([.9,.9,.9],[4,1,1,5],2)];
 let dense;
 await fixture(d,rows,async({update})=>{dense=await update({cellSize:1/3});});
 await fixture(d,rows,async({b,before,owner,update})=>{
  const opts={exchangeWholeSheet:true,exchangeEmitterSubdivisions:3,refineEmitter:{lo:[0,0,0],span:[1,1,1]}};
  const a=await update(opts);
  near(a.state.field.spacing,1/6,'subdivided pitch through entire volume');
  assert.equal(a.state.field.patch,null);
  assert.deepEqual(a.state.fractions,dense.state.fractions);
  a.records.forEach((v,i)=>near(v,dense.records[i],'fine exchange '+i));
  const stats=await owner.statistics({fineSupport:true});
  assert.equal(stats.reducedNodes,16,'two disjoint bins at opposite corners');
  assert.ok(stats.finePeerShare>0);
  const held=await update({...opts,stepDelta:0,exchangeWholeSheet:false});
  assert.equal(held.state.field.wholeSheet,true);
  assert.equal(held.state.planned.wholeSheet,false);
  d.queue.writeBuffer(b,0,new Float32Array(before.length));owner.invalidate();
  const empty=await update(opts);
  assert.equal((await owner.statistics()).reducedNodes,0);
  assert.ok((await read(d,empty.state.field.buffer)).every(v=>v===0),'no old heat in an empty field');
 });
}));

test('whole sheet compact dispatch handles adjacent bins, a partial last row and a non-cubic domain',async()=>withKaminosGpu(async({device:d})=>{
 const limited=new Proxy(d,{get(t,k){if(k==='limits')return new Proxy(t.limits,{get(l,p){return p==='maxComputeWorkgroupsPerDimension'?4:Reflect.get(l,p,l);}});const v=Reflect.get(t,k,t);return typeof v==='function'?v.bind(t):v;}});
 const rows=[rec([-.4,-.8,-.8],[1,1,0,1]),rec([-.2,-.8,-.8],[3,0,1,2]),rec([.9,1.5,.9],[2,1,1,1]),rec([.9,-.8,.9],[1,2,0,1]),rec([-.8,1.5,.9],[0,3,1,1])];
 await fixture(limited,rows,async({owner,update})=>{
  const a=await update({exchangeWholeSheet:true,exchangeEmitterSubdivisions:1,dims:[3,4,3],pitch:2/3});
  assert.equal((await owner.statistics()).reducedNodes,36);
  assert.ok(a.records[45]>0);near(a.records[21]+a.records[45],1,'across a bin face');
  near((await read(d,a.state.field.buffer))[(3+4*(4+5*3))*8+1],1,'far corner');
 });
}));

test('carriers share slip by represented volume without changing chemistry, far carriers or velocity history',async()=>withKaminosGpu(async({device:d})=>{
 const cold=[0,0,0,3],hot=[1,4,1,0],p=[-.65,-.7,-.82];
 await fixture(d,[rec(p,cold,2),rec(p,hot),rec([.75,.75,.75],cold)],async({update,before})=>{
  const velocities=d.createBuffer({size:(2*3+9**3)*16,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
  try{
   const v=new Float32Array([3,0,0,0, 0,3,-3,0, 2,1,8,0, 1,2,3,1, 3,2,1,1, 7,6,5,1]);d.queue.writeBuffer(velocities,0,v);
   const opts={velocities,velocityExchange:Math.log(2),exchangeWholeSheet:true,exchangeEmitterSubdivisions:2,heatRate:0,speciesRate:0,sootRate:0};
   const {records}=await update(opts);assert.deepEqual(records,before);
   const a=await read(d,velocities);
   [2.5,.5,-.5,0, 1,2,-2,0, ...v.slice(8)].forEach((x,i)=>near(a[i],x,'velocity '+i));
   await update({...opts,stepDelta:0});assert.deepEqual((await read(d,velocities)).slice(0,24),a.slice(0,24));
  }finally{velocities.destroy();}
 });
}));
