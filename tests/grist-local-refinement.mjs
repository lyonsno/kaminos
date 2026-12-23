// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeRegionState} from '../earth-gpu/regions.mjs';
import {makeFineJob, solveFineJob, resumeFinePatch, fineWorld} from '../earth-gpu/local-refinement.mjs';

const tool={position:[-.006,.0092,0],radius:.0034};
const copy=s=>({...s,floats:s.floats.slice(),linkWords:s.linkWords.slice()});
const specimen=()=>makeRegionState({compaction:true,mixing:true,samplesPerRegion:1152,gritCount:272});

test('a restored fine patch republishes its retained children without relaxing them again',async()=>{
 const {createFinePatch}=await import('../earth-gpu/fine-patch.mjs');
 const state=specimen();
 const groups=solveFineJob(makeFineJob(state,tool));
 const pending=state.attachments.find(a=>!groups.some(g=>g.body===a.body)).body;
 let visible=[];
 const patch=createFinePatch({capture:async()=>state,display:values=>{visible=values;},changed(){},
  automatic:true,checkpoint:structuredClone({groups,unfinished:[pending]})});
 assert.deepEqual(visible.map(g=>g.body),groups.map(g=>g.body));
 assert.deepEqual(visible[0].children,groups[0].children);
 assert.deepEqual(patch.checkpoint(),{groups,unfinished:[pending]});
});

test('a local fine solve replaces parent mass, keeps mineral identity, and uses a physical halo',()=>{
 const s=specimen(),job=makeFineJob(s,tool);
 assert.ok(job.parents.length>0&&job.parents.length<s.sampleCount);
 assert.ok(job.obstacles.some(o=>o.body<s.mobileCount));
 assert.ok(job.obstacles.some(o=>o.body>=s.mobileCount));
 const fine=solveFineJob(job);
 assert.equal(fine.length,job.parents.length);
 for(const group of fine){
  assert.equal(group.children.length,8);
  const o=group.body*24;
  assert.ok(Math.abs(group.children.reduce((sum,c)=>sum+c.mass,0)-s.floats[o+23])<1e-12);
  assert.ok(group.children.every(c=>Math.abs(c.radius*2-s.floats[o+11])<1e-12));
  assert.ok(group.children.every(c=>fineWorld(s,group,c)?.every(Number.isFinite)));
 }
 assert.ok(fine.some(group=>group.relaxation>1e-6));
});

test('a worked patch rides a material translation and wakes the same fine IDs and offsets',()=>{
 const s=specimen(),fine=solveFineJob(makeFineJob(s,tool)),next=copy(s),shift=[.0005,.0003,-.0001];
 for(let i=0;i<next.floats.length;i+=24)for(let k=0;k<3;k++)next.floats[i+k]+=shift[k];
 const [group]=fine,c=group.children[0],a=fineWorld(s,group,c),b=fineWorld(next,group,c);
 assert.ok(a.every((x,k)=>Math.abs(b[k]-x-shift[k])<1e-8));
 const wake=makeFineJob(next,{...tool,position:tool.position.map((x,i)=>x+shift[i])},fine);
 const resumed=wake.parents.find(p=>p.body===group.body);
 assert.ok(resumed.resumed);
 assert.deepEqual(resumed.children.map(child=>child.id),group.children.map(child=>child.id));
 assert.ok(resumed.children[0].position.every((x,k)=>Math.abs(x-b[k])<1e-9));
});

test('new contact work invalidates the display without deleting fine history',()=>{
 const s=specimen(),fine=solveFineJob(makeFineJob(s,tool)),next=copy(s),group=fine[0];
 next.linkWords[(group.body-s.mobileCount)*16+15]=group.work+group.tolerance*2;
 const view=resumeFinePatch(next,fine);
 assert.ok(view.current.length<fine.length);
 assert.deepEqual(view.needsSolve,[group.body]);
 assert.deepEqual(makeFineJob(next,tool,fine).parents[0].children.map(c=>c.id),group.children.map(c=>c.id));
 const repaired=solveFineJob(makeFineJob(next,tool,fine));
 assert.equal(resumeFinePatch(next,repaired).needsSolve.length,0);
});

test('an asynchronously solved patch can only publish parents whose capture still applies',async()=>{
 const {createFinePatch}=await import('../earth-gpu/fine-patch.mjs');
 const s=specimen(),later=copy(s);
 let solveReady,release;
 const entered=new Promise(resolve=>{solveReady=resolve;});
 const paused=new Promise(resolve=>{release=resolve;});
 let snapshots=0,published=[];
 const patch=createFinePatch({
  capture:async()=>snapshots++===0?{...s,physicalSteps:22}:{...later,physicalSteps:26},
  display:groups=>{published=groups;},changed:()=>{},
  async solve(job){solveReady(job);await paused;return solveFineJob(job);},
 });
 const done=patch.refine(tool);
 const job=await entered;
 const excluded=job.parents[0].body;
 later.linkWords[(excluded-s.mobileCount)*16+15]=.002;
 assert.equal(patch.refine(tool),done);
 assert.equal(patch.read().phase,'solving');
 release();
 const result=await done;
 assert.equal(result.phase,'changed');
 assert.equal(result.needsSolve,1);
 assert.ok(published.length>0);
 assert.ok(!published.some(g=>g.body===excluded));
 assert.equal(result.sourceStep,22);
 assert.equal(result.endStep,26);
});

test('reset does not install an older in-flight solve into the new bed',async()=>{
 const {createFinePatch}=await import('../earth-gpu/fine-patch.mjs');
 let entered;
 const started=new Promise(resolve=>{entered=resolve;});
 const s=specimen();
 let published=[];
 const patch=createFinePatch({
  capture:async()=>s,display:groups=>{published=groups;},changed:()=>{},
  async solve(job,signal){
   entered();
   await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
   return solveFineJob(job);
  },
 });
 const done=patch.refine(tool);
 await started;
 await patch.reset();
 assert.equal(await done,null);
 assert.equal(patch.read().phase,'idle');
 assert.deepEqual(published,[]);
});

test('retained pore closure changes the fine arrangement at an identical carrier pose',()=>{
 const loose=specimen(),packed={...loose,material:structuredClone(loose.material)};
 for(const t of packed.material.tets)t.packing=.72;
 const make=state=>{
  const job=makeFineJob(state,tool),groups=solveFineJob(job);
  const mean=groups.reduce((sum,g)=>sum+g.children.reduce((sum,c)=>{
   const p=fineWorld(state,g,c),offset=g.body*24;
   return sum+Math.hypot(...p.map((x,k)=>x-state.floats[offset+k]));
  },0),0)/(groups.length*8);
  return {groups,mean};
 };
 const a=make(loose),b=make(packed);
 assert.equal(a.groups.length,b.groups.length);
 assert.ok(b.mean<a.mean-1e-6);
 assert.ok(b.groups.every((g,i)=>g.children.every((c,j)=>c.mass===a.groups[i].children[j].mass)));
 assert.ok(resumeFinePatch(packed,a.groups).needsSolve.length===a.groups.length);
});

test('automatic refinement refreshes a worked patch after the tool moves far away',async()=>{
 const {createFinePatch}=await import('../earth-gpu/fine-patch.mjs');
 const s=specimen(),state=copy(s);
 let displayed=[];
 const patch=createFinePatch({
  automatic:true,capture:async()=>state,display:groups=>{displayed=groups;},changed(){},
  solve:async job=>solveFineJob(job),
 });
 await patch.refine(tool);
 const before=displayed[0];
 state.linkWords[(before.body-state.mobileCount)*16+15]=before.work+before.tolerance*2;
 await patch.refine({...tool,position:[.006,.0092,0]});
 assert.deepEqual(patch.snapshot(state).needsSolve,[]);
 const after=displayed.find(g=>g.body===before.body);
 assert.deepEqual(after.children.map(c=>c.id),before.children.map(c=>c.id));
 assert.ok(after.work>before.work);
});

test('automatic refinement revisits an unfinished parent after publication rejects it',async()=>{
 const {createFinePatch}=await import('../earth-gpu/fine-patch.mjs');
 const s=specimen(),state=copy(s);
 let changedBody,displayed=[];
 const patch=createFinePatch({
  automatic:true,capture:async()=>state,display:groups=>{displayed=groups;},changed(){},
  async solve(job){
   const result=solveFineJob(job);
   if(changedBody===undefined){
    changedBody=result[0].body;
    state.linkWords[(changedBody-state.mobileCount)*16+15]=.002;
   }
   return result;
  },
 });
 await patch.refine(tool);
 assert.ok(!displayed.some(g=>g.body===changedBody));
 const restored=createFinePatch({
  automatic:true,checkpoint:structuredClone(patch.checkpoint()),capture:async()=>state,
  display:values=>{displayed=values;},changed(){},solve:job=>solveFineJob(job),
 });
 assert.equal(restored.read().phase,'changed');
 assert.equal(restored.read().retryParents,1);
 await restored.refine(null);
 assert.ok(displayed.some(g=>g.body===changedBody));
 assert.equal(restored.read().retryParents,0);
 await patch.refine({...tool,position:[.006,.0092,0]});
 assert.ok(displayed.some(g=>g.body===changedBody),'a rejected parent remains eligible after the tool leaves');
 assert.deepEqual(patch.snapshot(state).needsSolve,[]);
});
