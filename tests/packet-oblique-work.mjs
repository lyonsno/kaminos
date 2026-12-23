// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createGpuTestContext} from '../tools/shader-herder.mjs';
import {createPacketNetwork} from '../volume-packet-network.mjs';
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
   const enc=encoder(),field=network.encode(enc,{material,settings:{...settings,freshRays}});
   enc.finish();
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
