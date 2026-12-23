// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createGpuTestContext} from '../tools/shader-herder.mjs';
import {createPacketNetwork} from '../volume-packet-network.mjs';
import {createParticlePacketLighting} from '../particle-packet-lighting.mjs';
import {createParticleMaterialHandoff} from '../volume-optical-particles.mjs';
import {Group} from '../lib/three.core.js';
import {createPacketBundleTransport,finitePacketBundle} from '../volume-packet-bundle.mjs';

// Inspect the actual allocation and command stream, not simulated shader output.
test('oblique smoke keeps its candidate list and consumes beam means without gathering receiver totals',async()=>{
 const ctx=await createGpuTestContext({dawnFlags:['backend=null'],requiredVendor:null,allowFallbackAdapter:true});
 const d=ctx.device,owned=[],labels=[],buffers=new Map();
 const trace=new Proxy(d,{get(target,key){
  if(key==='createBuffer')return desc=>{const b=target.createBuffer(desc);if(desc.label)buffers.set(desc.label,b.size);return b;};
  const value=target[key];return typeof value==='function'?value.bind(target):value;
 }});
 function encoder(){
  const enc=d.createCommandEncoder();return new Proxy(enc,{get(target,key){
   if(key==='beginComputePass')return desc=>{labels.push(desc.label);return target.beginComputePass(desc);};
   const value=target[key];return typeof value==='function'?value.bind(target):value;
  }});
 }
 const make=(size,usage)=>{const b=d.createBuffer({size,usage});owned.push(b);return b;};
 const slots=40000,material={slots,particles:make(slots*96,GPUBufferUsage.STORAGE),birthGenerations:make(slots*4,GPUBufferUsage.STORAGE),options:make(592,GPUBufferUsage.UNIFORM),identity:{epoch:1,step:40,frame:40},domain:{origin:[0,0,0],dims:[24,24,24],pitch:.1}};
 const network=createPacketNetwork(trace),ref=createPacketBundleTransport(trace);
 try{
  for(const stride of [1,4]){
   labels.length=0;const e=encoder();d.pushErrorScope('validation');
   const field=network.encode(e,{material,settings:{mode:'oblique-reuse',sources:3,receivers:12,width:4,sections:16,rayStride:stride}});
   e.finish();const err=await d.popErrorScope();assert.equal(err,null,err?.message);
   assert.equal(buffers.get('current bundle and slot pairs'),24*Math.ceil(slots/stride)*4,'all sampled pairs fit, including the recorded 157343-candidate frame at stride 1');
   assert.equal(field.receipt.work.candidateCapacity,24*Math.ceil(slots/stride));
   assert.ok(labels.includes('packet bundle average')&&labels.includes('oblique compare'));
   assert.ok(!labels.includes('packet bundle gather'),'comparison consumes means directly');
  }
  const settings={mode:'oblique-history',sources:3,receivers:12,width:4,sections:16,rememberedSources:2,freshAudit:false};
  for(const [step,freshRays,beams] of [[41,47,2],[42,15,0],[43,0,0],[44,512,24]]){
   material.identity.step=step;labels.length=0;
   d.pushErrorScope('validation');
   const enc=encoder(),field=network.encode(enc,{material,settings:{...settings,freshRays}});
   enc.finish();
   const err=await d.popErrorScope();assert.equal(err,null,err?.message);
   assert.equal(field.receipt.work.subrays,beams*16);
   assert.equal(labels.includes('packet bundle average'),beams>0);
   if(beams)assert.equal(field.receipt.work.candidateCapacity,beams*slots);
  }
  const e=encoder(),b=finitePacketBundle({origin:[0,0,0],target:[0,0,1],halfSize:[1,1],far:2,weight:1});labels.length=0;
  d.pushErrorScope('validation');const regular=ref.encode(e,{material,bundles:[b,b,b,b],width:1,height:1,sections:2,receivers:1,cull:true});
  e.finish();const err=await d.popErrorScope();assert.equal(err,null,err?.message);
  assert.equal(regular.receipt.work.candidateCapacity,slots*2);
  assert.ok(regular.buffer&&labels.includes('packet bundle gather'),'ordinary receivers still get their total');
 }finally{network.dispose();ref.dispose();owned.forEach(b=>b.destroy());await d.queue.onSubmittedWorkDone();ctx.destroy();}
});

test('history spends once per successful simulation step, independent of compatibility resets',async()=>{
 const ctx=await createGpuTestContext({dawnFlags:['backend=null'],requiredVendor:null,allowFallbackAdapter:true});
 const d=ctx.device,owned=[],scene=new Group();
 const make=(size,usage)=>{const b=d.createBuffer({size,usage});owned.push(b);return b;};
 const frame={slots:6,particles:make(576,GPUBufferUsage.STORAGE),birthGenerations:make(24,GPUBufferUsage.STORAGE),options:make(592,GPUBufferUsage.UNIFORM),
  identity:{epoch:1,step:40,frame:40},domain:{origin:[0,0,0],dims:[16,16,16],pitch:.1,worldFromFine:{scale:1,translate:[0,0,0]}}};
 let incomplete=true,installed,prepared;
 const runtime={submitOpticalParticleMaterial(fn){
  const enc=d.createCommandEncoder();fn(enc,frame,d);d.queue.submit([enc.finish()]);return {available:true,identity:frame.identity};
 },setOpticalParticleIncident:v=>{installed=v;}};
 const controller=createParticlePacketLighting({runtime:()=>runtime,scene:()=>scene,createNetwork(...args){
  const network=createPacketNetwork(...args);
  return {...network,prepare:s=>(prepared=network.prepare(s)),encode:(e,p)=>network.encode(e,{...p,triangleCount:incomplete?2:0})};
 }});
 try{
  d.pushErrorScope('validation');
  controller.configure({enabled:true,mode:'oblique-history',sources:3,receivers:2,width:4,sections:2,freshRays:16,rememberedSources:1,freshAudit:false});
  controller.tick();await prepared;await new Promise(setImmediate);
  for(let i=0;i<2;i++){
   assert.match(controller.tick().error??'',/triangle buffer is incomplete/);assert.equal(installed,null);
  }
  incomplete=false;
  const rays=()=>controller.tick().receipt.work.subrays;
  assert.equal(rays(),16,'a discarded encoder cannot consume the budget');
  for(const patch of [{rememberedSources:2},{rememberedSources:3},{sections:4},{sections:2},{gain:2}]){
   controller.configure(patch);assert.equal(rays(),0,'held edits do not mint more work');
  }
  frame.identity.step++;assert.equal(rays(),16);
  const err=await d.popErrorScope();assert.equal(err,null,err?.message);
 }finally{controller.dispose();owned.forEach(b=>b.destroy());await d.queue.onSubmittedWorkDone();ctx.destroy();}
});

test('only submitted material queries publish history, including cold and warm same-step retries',async()=>{
 const ctx=await createGpuTestContext({dawnFlags:['backend=null'],requiredVendor:null,allowFallbackAdapter:true});
 const d=ctx.device,scene=new Group(),handoff=createParticleMaterialHandoff(d);
 const particles=d.createBuffer({size:576,usage:GPUBufferUsage.STORAGE}),options=d.createBuffer({size:592,usage:GPUBufferUsage.UNIFORM});
 const birthGenerations=d.createBuffer({size:24,usage:GPUBufferUsage.STORAGE});
 let installed,step=40,frame=0,prepared;
 const publish=reject=>{let checks=0;handoff.publish({step,frame:++frame,slots:6,dims:[16,16,16],transform:{scale:1,translate:[0,0,0]},
  particles,options,birthGenerations,acquisitionMode:2,materialStamp:'held',isCurrent:()=>!reject||++checks===1});};
 const runtime={submitOpticalParticleMaterial:fn=>handoff.submit(step,fn),setOpticalParticleIncident:v=>{installed=v;}};
 const controller=createParticlePacketLighting({runtime:()=>runtime,scene:()=>scene,createNetwork(...args){
  const network=createPacketNetwork(...args);return {...network,prepare:s=>(prepared=network.prepare(s))};
 }});
 try{
  d.pushErrorScope('validation');
  controller.configure({enabled:true,mode:'oblique-history',sources:3,receivers:2,width:4,sections:2,freshRays:16,rememberedSources:2,freshAudit:false});
  publish(false);controller.tick();await prepared;await new Promise(setImmediate);
  for(;step<=41;step++){
   publish(true);assert.match(controller.tick().receipt.reason,/changed during query/);
   assert.equal((await controller.inspectReuse()).available,false);
   publish(false);const retry=controller.tick();
   assert.equal(retry.receipt?.work?.subrays,16);
   assert.deepEqual(retry.receipt.identity,handoff.current());
   assert.deepEqual((await controller.inspectReuse()).identity,handoff.current());
   assert.deepEqual(installed.identity,handoff.current());
   controller.configure({gain:step});assert.equal(controller.tick().receipt.work.subrays,0);
  }
  const err=await d.popErrorScope();assert.equal(err,null,err?.message);
 }finally{controller.dispose();await d.queue.onSubmittedWorkDone();particles.destroy();options.destroy();birthGenerations.destroy();ctx.destroy();}
});
