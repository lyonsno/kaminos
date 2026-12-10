// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {createPacketNetwork} from '../volume-packet-network.mjs';

test('a moving receiver borrows a previous neighbor observation and audits its own current path',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const own=[],make=(size,usage)=>{const b=d.createBuffer({size,usage});own.push(b);return b;};
  const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST;
  const particles=make(6*96,storage),options=make(592,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),birthGenerations=make(24,storage);
  const generations=new Uint32Array(6).fill(1),records=new Float32Array(6*24),f=new Float32Array(148);
  f.set([1,1],44);f.set([1,1],56);f.set([1,1,1,1],88);f.set([1,0,1,0],104);f.set([1,0,1,0],108);d.queue.writeBuffer(options,0,f);
  const row=(i,xyz,red,soot,rad=.12)=>{const a=i*24;records.set([...xyz,1],a);records.set([red,0,0],a+8);records.set([rad,0,0,.2],a+16);records[a+22]=soot;};
  row(0,[0,0,0],0,12,.002);row(1,[.5,.3,1],4,0);row(3,[.06,0,0],0,12,.002);row(4,[-.45,.5,1.3],3,0);
  const material={particles,options,birthGenerations,slots:6,identity:{epoch:1,frame:4,step:4},domain:{origin:[-2,-2,-2],dims:[16,16,16],pitch:.25},coverage:{kind:'fixture'}};
  const network=createPacketNetwork(d),settings={mode:'oblique-reuse',receivers:2,sources:2,receiverRadius:.6,width:1,sections:32,reuseEvery:100};
  async function sample(step,display='borrowed'){
   material.identity={epoch:material.identity.epoch,step,frame:step};d.queue.writeBuffer(particles,0,records);d.queue.writeBuffer(birthGenerations,0,generations);
   d.pushErrorScope('validation');const enc=d.createCommandEncoder();const result=network.encode(enc,{material,settings:{...settings,reuseDisplay:display}});
   const read=make(32,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);enc.copyBufferToBuffer(result.radiance,0,read,0,32);d.queue.submit([enc.finish()]);
   const err=await d.popErrorScope();assert.equal(err,null,err?.message);await read.mapAsync(GPUMapMode.READ);const rgb=new Float32Array(read.getMappedRange().slice(0));read.unmap();return rgb;
  }
  try{
   assert.equal((await sample(4))[7],0,'unmeasured is not black');
   records[3*24]=.07;
   const borrow=await sample(5);assert.equal(borrow[7],1);assert.ok(borrow[4]>0);
   const info=await network.inspectReuse();assert.ok(info.draw.submitted>0 && info.draw.submitted<=24);assert.ok(info.draw.candidates<=info.draw.submitted);assert.equal(info.rows[1].donor,0);assert.equal(info.rows[1].age,1);assert.equal(info.rows[1].source,0);assert.ok(info.rows[1].direction.every(n=>Math.abs(n)>.1));
   row(2,[.285,.15,.5],0,10);
   const blocked=await sample(6,'fresh');assert.equal(blocked[7],1);assert.ok(blocked[4]<borrow[4]*.4);
   const same=await sample(6);assert.equal(same[4],borrow[4],'display toggle cannot refresh or erase retained observation');
   generations[1]++;assert.equal((await sample(7))[7],0,'recycled source cannot inherit');
   material.identity.epoch++;assert.equal((await sample(8))[7],0,'epoch clears donor records');
  }finally{network.dispose();own.forEach(b=>b.destroy());}
 });
});
