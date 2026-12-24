// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {createPacketNetwork} from '../volume-packet-network.mjs';

test('a moving receiver borrows a previous neighbor observation and audits its own current path',async()=>{
 await withKaminosGpu(async({device:d})=>{
  const own=[],make=(size,usage)=>{const b=d.createBuffer({size,usage});own.push(b);return b;};
  const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST;
  const particles=make(12*96,storage),options=make(592,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST),birthGenerations=make(48,storage);
  const generations=new Uint32Array(12).fill(1),records=new Float32Array(12*24),f=new Float32Array(148);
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
   settings.freshAudit=false;
   assert.equal((await sample(9))[7],1,'comparison works without a fresh audit');
   assert.equal((await network.inspectReuse()).rows[1].fresh,null);
   assert.equal(network.read().bundles,2);
   settings.donorRadius=.01;
   assert.equal((await sample(9))[7],0,'comparison cannot borrow beyond its own radius');
   settings.donorRadius=.6;settings.receiverRadius=.01;
   assert.equal((await sample(9))[7],1,'comparison does not borrow by reconstruction radius');
   settings.receiverRadius=.6;

   row(2,[.285,.15,.5],0,0);
   Object.assign(settings,{mode:'oblique-history',rememberedSources:2,freshRays:4});
   assert.equal((await sample(10))[7],0,'new history starts unmeasured');
   assert.equal(network.read().work.subrays,4);
   assert.equal((await network.inspectReuse()).acquisitions.length,4);
   const held=await sample(11);
   const history=await network.inspectReuse();
   assert.equal(history.rows.length,4);
   for(const r of [0,1]){
    const entries=history.rows.filter(v=>v.receiver===r&&v.valid);
    assert.deepEqual(entries.map(v=>v.source).sort(),[0,1]);
    assert.ok(entries.every(v=>v.age===1&&v.donor===r&&v.fresh===null&&v.borrowed[0]>0));
    assert.ok(Math.abs(held[r*4]-entries.reduce((sum,v)=>sum+v.borrowed[0],0))<1e-6);
   }
   settings.freshAudit=true;
   await sample(11,'fresh');
   assert.equal(network.read().work.subrays,4,'only audits on redraw');
   const audited=await network.inspectReuse();
   assert.equal(audited.acquisitions.length,0);
   assert.ok(audited.rows.every(v=>v.fresh[0]>0));
   settings.freshAudit=false;settings.freshRays=0;
   assert.deepEqual(await sample(12),held);
   assert.equal(network.read().work.subrays,0);
   assert.equal((await network.inspectReuse()).draw.submitted,0);
   await sample(13);
   assert.ok((await network.inspectReuse()).rows.every(v=>v.age===2),'audit never reseeds history');
   settings.freshRays=1;records[4*24+8]=30;
   await sample(14);
   const refreshed=await network.inspectReuse();
   assert.equal(refreshed.acquisitions.length,1,'global not per receiver');
   assert.equal(refreshed.acquisitions[0].source,1,'changed source gets the budget');
   generations[4]++;settings.freshRays=0;
   await sample(15);
   assert.equal((await network.inspectReuse()).rows.filter(v=>v.valid).length,2,'recycled source leaves the sum');
   material.identity.epoch++;
   assert.equal((await sample(16))[7],0,'zero budget never fabricates measurements');
   settings.rememberedSources=1;settings.freshRays=1;
   await sample(17);await sample(18);
   const shared=await network.inspectReuse();
   assert.equal(shared.rows.length,2);
   assert.ok(shared.rows.some(v=>v.valid&&v.receiver!==v.donor),'one nearby measurement can cover another receiver');
   assert.deepEqual(shared.measurements,{distinct:1,connections:2,slots:2,maxReuse:2});
   const summary=await network.inspectReuse({summaryOnly:true});
   assert.deepEqual(summary.measurements,shared.measurements);
   assert.deepEqual(summary.identity,shared.identity);
   assert.equal(summary.rows,undefined);
   settings.donorRadius=0;
   await sample(18);
   assert.deepEqual((await network.inspectReuse()).measurements,{distinct:1,connections:1,slots:2,maxReuse:1});
   settings.receiverRadius=.01;settings.donorRadius=.6;
   await sample(18);
   assert.deepEqual((await network.inspectReuse()).measurements,shared.measurements,'reconstruction must not restrict borrowing');
   assert.equal(network.read().work.subrays,0);
   settings.receiverRadius=.6;
   settings.freshRays=0;records[1*24+8]=300;
   await sample(19);
   assert.ok((await network.inspectReuse()).rows.every(v=>v.valid&&v.source===1),'a rank swap without a replacement must not evict live measurements');
   settings.freshRays=1;settings.freshAudit=true;
   await sample(20);
   const swapping=await network.inspectReuse();
   assert.equal(swapping.acquisitions[0].source,0);
   assert.ok(swapping.rows.every(v=>v.source===1&&v.fresh[0]>0),'audit follows the retained paths, not the pending replacements');
   await sample(21);
   assert.ok((await network.inspectReuse()).rows.some(v=>v.valid&&v.source===0));

   // Both paths to source 1 start blocked. Probe just one after the smoke
   // clears, then return to the original power and endpoint geometry.
   material.identity.epoch++;
   Object.assign(settings,{rememberedSources:2,freshRays:4,freshAudit:false});
   records[24+8]=4;records[4*24+8]=3;
   row(2,[-.21,.25,.65],0,10);
   await sample(30);
   row(2,[-.21,.25,.65],0,0);
   settings.freshRays=1;records[4*24+8]=3.3;
   await sample(31);
   const first=(await network.inspectReuse()).acquisitions[0];
   assert.equal(first.source,1);
   records[4*24+8]=3;
   await sample(32);
   const contrast=await network.inspectReuse(),sameSource=contrast.rows.filter(v=>v.source===1);
   const dim=sameSource.find(v=>v.receiver!==first.receiver),lit=sameSource.find(v=>v.receiver===first.receiver);
   assert.ok(dim.borrowed[0]<lit.borrowed[0]*.4,'neighbor sees light the other measurement missed');
   assert.deepEqual(contrast.acquisitions,[{receiver:dim.receiver,source:1}],'new neighbor disagreement should trigger a recheck, not a brightness correction');
   settings.freshRays=0;settings.freshAudit=true;
   row(2,[-.21,.25,.65],0,10);
   const auditedHold=await sample(33);
   const check=(await network.inspectReuse()).rows.find(v=>v.source===1&&v.receiver===dim.receiver);
   assert.ok(check.fresh[0]<check.borrowed[0]*.4);
   settings.freshAudit=false;
   assert.deepEqual(await sample(34),auditedHold,'changed extinction on audit must not overwrite measurements');
   const baseline=await network.inspectReuse();
   assert.equal(baseline.rows.find(v=>v.source===1&&v.receiver===dim.receiver).age,2);
   settings.freshRays=1;row(2,[-.21,.25,.65],0,0);records[4*24+8]=1e8;
   await sample(35);
   const rejected=await network.inspectReuse();
   assert.equal(rejected.acquisitions.length,0,'saturated measurements cannot count as acquisitions');
   assert.equal(rejected.rejected.length,1);
   const bad=rejected.rejected[0];assert.equal(bad.source,1);
   // Compare with the same activity and refitted solid angle, before saturation.
   const incumbent=baseline.rows.find(v=>v.receiver===bad.receiver&&v.source===bad.source);
   assert.equal(incumbent.donor,bad.receiver);
   settings.freshRays=0;records[4*24+8]=3;await sample(36);
   const after=(await network.inspectReuse()).rows.find(v=>v.receiver===bad.receiver&&v.source===bad.source);
   assert.equal(after.donor,incumbent.donor);
   assert.equal(after.age,incumbent.age+2);
   assert.deepEqual(after.borrowed,incumbent.borrowed);

   // The 1-in-3 sample keeps slot 5 instead of the stronger colocated
   // anchor at 4. There is still real support in both source groups.
   material.identity.epoch++;
   row(2,[-.21,.25,.65],0,0);row(5,[-.45,.5,1.3],1,0);
   Object.assign(settings,{freshRays:4,emitterStride:1,rayStride:1});
   await sample(40);
   const full=await sample(41);
   const paths=async()=> (await network.inspectReuse()).rows.filter(v=>v.valid);
   function checkField(field,observations){
    for(const r of [0,1]){
     const entries=observations.filter(v=>v.receiver===r);
     assert.ok(entries.length>0);
     assert.equal(field[r*4+3],1);
     for(let c=0;c<3;c++){
      const total=entries.reduce((sum,v)=>sum+v.borrowed[c],0);
      assert.ok(Math.abs(field[r*4+c]-total)<1e-6);
     }
    }
   }
   assert.equal((await paths()).length,4);
   settings.emitterStride=3;
   const heldEdit=await sample(41);
   assert.equal(network.read().work.subrays,0,'no extra acquisitions for a held sampling edit');
   const edited=await paths();
   checkField(heldEdit,edited);
   assert.equal(edited.length,4,'a sparser estimate of the same live sources must not black out the field');
   assert.ok(edited.every(v=>v.age===1&&v.priorSampling&&v.borrowed[0]>0));
   row(5,[-.45,.5,1.3],0,0);
   const lost=await sample(41),remaining=await paths();
   assert.deepEqual(remaining.map(v=>v.source),[0,0],'a live locator cannot light an unsupported group');
   checkField(lost,remaining);
   assert.ok(lost[0]>0&&lost[0]<heldEdit[0]);
   row(5,[-.45,.5,1.3],1,0);
   settings.emitterStride=1;
   assert.deepEqual(await sample(41),full,'restoring the stride on pause must restore the original field');
   assert.equal(network.read().work.subrays,0);
   assert.ok((await paths()).every(v=>v.priorSampling===false));

   settings.emitterStride=3;
   checkField(await sample(42),await paths());
   assert.equal((await paths()).length,4,'the moving edit must not introduce an empty frame');
   assert.equal((await network.inspectReuse()).acquisitions.length,4);
   const renewedField=await sample(43);
   const renewed=await paths();
   checkField(renewedField,renewed);
   assert.equal(renewed.length,4);
   assert.ok(renewed.every(v=>!v.priorSampling&&v.age===1));
   const sourceRed=rows=>rows.find(v=>v.receiver===0&&v.source===1).borrowed[0];
   assert.ok(sourceRed(renewed)>0);
   assert.ok(sourceRed(renewed)<sourceRed(edited),'new samples really use the weaker representative');
   settings.rayStride=2;
   await sample(43);
   assert.equal((await paths()).filter(v=>v.priorSampling).length,4);
   settings.rayStride=1;
   generations[4]++;
   await sample(44);
   assert.deepEqual((await paths()).map(v=>v.source),[0,0],'a recycled locator still invalidates its group');

   // The original save uses matched comparison. Unlike history, it must
   // never measure a difference between two different sampling policies.
   material.identity.epoch++;
   Object.assign(settings,{mode:'oblique-reuse',emitterStride:1,rayStride:1});
   await sample(60);
   const reference=await sample(61);
   assert.ok(reference[4]>0);
   for(const key of ['emitterStride','rayStride']){
    settings[key]=3;
    await sample(61);
    assert.equal((await paths()).length,0,'no donor at the new sampling settings yet');
    settings[key]=1;
    assert.deepEqual(await sample(61),reference,'undo on pause must restore the matching previous step');
   }
   settings.emitterStride=3;
   await sample(61);
   assert.equal(network.read().work.awaitingMatchedStep,true);
   await sample(62);
   assert.equal(network.read().work.awaitingMatchedStep,false);
   assert.ok((await paths()).length>0,'matching previous step acquired');
   settings.emitterStride=1;
   await sample(62);
   assert.equal((await paths()).length,0,'a prior step with different sampling is not a match');

   // At stride 2 the last four slots have no sampled emitter. Going
   // dense creates a third anchor at 8, closer to 3 than the dimmed 0.
   material.slots=12;
   for(const mode of ['oblique-reuse','oblique-history']){
    material.identity.epoch++;records.fill(0);
    row(1,[0,0,0],0,12,.002);row(7,[.06,0,0],0,12,.002);
    row(0,[0,0,1],4,0);row(3,[0,0,1.1],1,0);
    row(4,[-.45,.5,1.3],3,0);row(8,[0,0,1.11],1,0);
    Object.assign(settings,{mode,sources:3,rememberedSources:3,emitterStride:2,freshRays:6});
    await sample(4);row(0,[0,0,1],0,0);
    const before=await sample(5),donors=await paths();
    assert.ok(before[0]>0&&before[4]>0);
    if(mode==='oblique-reuse')assert.deepEqual(donors.map(v=>v.donor),[1,0]);
    assert.deepEqual([...new Set(donors.map(v=>v.source))].sort(),[0,1]);
    settings.emitterStride=1;
    const preview=await sample(5),survivors=await paths();
    if(mode==='oblique-reuse'){
     assert.equal(survivors.length,0);
    }else{
     assert.deepEqual(survivors.map(v=>v.source),[1,1],'both receivers keep the supported group during preview');
     checkField(preview,survivors);
     assert.ok(preview[0]>0&&preview[4]>0);
     assert.equal(network.read().work.subrays,0);
    }
    settings.emitterStride=2;
    assert.deepEqual(await sample(5),before,mode+' undo must also restore a previously empty source partition');
    assert.deepEqual(await paths(),donors);
    if(mode==='oblique-history')assert.equal(network.read().work.subrays,0);
    // In comparison, group 2 is not scheduled until the next rotation.
    settings.emitterStride=1;await sample(5);await sample(106);await sample(107);
    assert.ok((await paths()).some(v=>v.source===2),'advancing on the new sample admits its new anchor');
   }

   material.identity.epoch++;records.fill(0);
   row(0,[.2,.3,1],4,0);row(1,[0,0,0],0,12,.002);row(7,[.3,0,0],0,12,.002);
   Object.assign(settings,{mode:'oblique-history',receivers:2,sources:1,rememberedSources:1,
    receiverPlacement:'spatial',donorRadius:0,receiverRadius:.4,emitterStride:1,freshRays:2});
   await sample(10);const spatial=await sample(11);
   assert.ok(spatial[0]>0&&spatial[4]>0);
   const fixed=await paths();
   assert.deepEqual(fixed.map(v=>v.origin),[[-1,0,0],[1,0,0]]);
   row(0,[.5,.3,1],4,0);row(1,[.2,0,0],0,12,.002);generations[7]++;
   await sample(12);
   const moved=await paths();
   assert.deepEqual(moved.map(v=>v.origin),fixed.map(v=>v.origin));
   assert.ok(moved.every(v=>v.end[0]===.5&&v.oldEnd[0]!==v.end[0]),'the sources still move');
   assert.deepEqual((await network.inspectReuse()).measurements,{distinct:2,connections:2,slots:2,maxReuse:1});
   settings.receiverPlacement='moving';await sample(12);
   assert.equal(network.read().work.subrays,0,'a held switch cannot mint a second budget');
   assert.equal((await paths()).length,0,'moving receivers cannot inherit spatial observations');
   await sample(13);await sample(14);
   const mobile=await paths();
   assert.equal(mobile.length,2);assert.ok(mobile.every(v=>Math.abs(v.origin[0])<.6));
   row(7,[.4,0,0],0,12,.002);await sample(15);
   assert.ok(Math.abs((await paths())[1].origin[0]-.4)<1e-6);
   settings.receiverPlacement='spatial';await sample(16);
   assert.equal((await paths()).length,0);
   material.domain={origin:[1,-2,-3],dims:[8,16,24],pitch:.25};
   settings.receivers=7;settings.freshRays=7;
   await sample(17);await sample(18);
   const sites=await paths();
   assert.equal(new Set(sites.map(v=>v.origin.join())).size,7,'no dropped or duplicate sites for a non-cube count');
   for(const {origin:[x,y,z]} of sites)assert.ok(x>1&&x<3&&y>-2&&y<2&&z>-3&&z<3);
   assert.ok(sites.some(v=>v.origin[2]<-1)&&sites.some(v=>v.origin[2]>1));
  }finally{network.dispose();own.forEach(b=>b.destroy());}
 });
});
