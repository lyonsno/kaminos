// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {formDippingWatershed} from '../experiments/hill-terrain/watershed-dip.mjs';
import {formationConfig} from '../experiments/hill-terrain/formation.mjs';

// A single south-draining grade crossing a resistant cap. At one erosive
// event some neighbouring columns lose support while the rest of the bed stays put.
function fixture(){
 const config=formationConfig({resolution:65,width:3,length:3,incision:.25}),n=config.resolution,state=new Float64Array(4*n*n);
 for(let z=0;z<n;z++)for(let x=0;x<n;x++){
  const X=-6+12*x/(n-1),Z=-6+12*z/(n-1),top=3.25-Math.tan(Math.PI/15)*X;
  state[4*(z*n+x)]=(X<0?top-.03:1.8-.22*Z+.08*X)/4;
 }
 return {config,state};
}

test('the cut stops at its first failure and carries the spatial fine inventory into the following storm',()=>{
 const {ground,account,model}=formDippingWatershed(fixture(),{dipDegrees:12,stage:'first-release'});
 assert.ok(account.forcing.episodes>=1);
 assert.ok(model.bodies.length>0 && model.bodies.every(b=>!b.anchored));
 for(const [unit,a] of Object.entries(account.sources)){
  assert.equal(ground.pendingFines[unit].length,ground.n**2);
  assert.ok(Math.abs(ground.pendingFines[unit].reduce((s,v)=>s+v,0)-a.fineInTransit)<1e-7);
 }
});

test('the runoff obstruction follows the settled solid, passes underneath raised rock, and changes the route with conserved fines',async()=>{
 const {runPulse}=await import('../experiments/hill-terrain/headland-pulse.mjs');
 const {buildConvexRock}=await import('../experiments/hill-terrain/rock-geometry.mjs');
 const n=17,dx=.25,N=n*n,heights=Float32Array.from({length:N},(_,i)=>1-.02*Math.floor(i/n)+.035*Math.abs(i%n-8));
 const load=new Float64Array(N);load[4*n+8]=80;
 const g={n,dx,dz:dx,x0:-2,z0:-2,heights,pendingFines:{mantle:load}};
 const solid=buildConvexRock([[1,0,0,.75],[-1,0,0,.75],[0,1,0,.23],[0,-1,0,.23],[0,0,1,.21],[0,0,-1,.21]]);
 const section={ground:g,forcing:formationConfig({width:1,length:1,resolution:n}),model:{bodies:[{id:'slab',solid}]}};
 const pulse=(x,y,rotation=[0,0,0,1])=>runPulse(section,[[x,y,0,...rotation]],[false],true);
 const a=pulse(0,.99),high=pulse(0,2),side=pulse(1,.99);
 const control=runPulse(section,[[0,.99,0,0,0,0,1]],[false],false),mid=8*n+8;
 assert.ok(a.obstruction[mid]>.25);assert.equal(side.obstruction[mid],0);
 assert.deepEqual(high.area,control.area);
 assert.ok(a.area.some((v,i)=>Math.abs(v-control.area[i])>.1));
 assert.ok(a.deposit.some((v,i)=>Math.abs(v-control.deposit[i])>.001));
 // Uniform rain over the upstream rows must cross each section, even if the
 // priority-flood route turns north locally. The bank can shift that crossing.
 assert.ok(a.sections?.length===n-1,'measure where runoff crosses each reach');
 for(const [z,row] of a.sections.entries())assert.ok(Math.abs(row.area-(z+1)*n*dx*dx)<1e-9);
 assert.ok(a.sections.some((v,z)=>Math.abs(v.centerX-control.sections[z].centerX)>.002));
 const rotated=pulse(0,.99,[0,Math.SQRT1_2,0,Math.SQRT1_2]);
 assert.notDeepEqual(rotated.obstruction,a.obstruction);
 for(const p of [a,high,control,side]){
  const budget=p.sources.mantle;
  assert.ok(Math.abs(80-budget.stored-budget.exported)<1e-8);
  assert.ok(Math.abs(budget.stored-p.deposit.reduce((s,d)=>s+d,0)*1600*dx*dx)<1e-8);
 }
});

test('a transportable record requires the right scar, chronology and a sampled quiet window',async()=>{
 const {openFall,bedSignature}=await import('../experiments/hill-terrain/headland-record.mjs');
 const s=formDippingWatershed(fixture(),{dipDegrees:12,stage:'first-release'});
 const poses=s.model.bodies.map(b=>[...b.position,...b.rotation]);
 const rec={signature:await bedSignature(s),route:'hill/direct-volume-apic-frictional-v1',backend:'webgpu',
  ids:s.model.bodies.map(b=>b.id),dt:s.model.config.dt,steps:480,exported:poses.map(()=>false),
  frames:Array.from({length:7},(_,k)=>({t:.12*k,poses:structuredClone(poses)}))};
 assert.equal(await openFall(s,rec),rec);
 const hole={...rec,frames:[rec.frames[0],rec.frames.at(-1)]};
 await assert.rejects(openFall(s,hole),/sample|cadence/i);
 const motion=structuredClone(rec);motion.frames[4].poses[0][0]+=.06;
 await assert.rejects(openFall(s,motion),/moving/);
 await assert.rejects(openFall(s,{...rec,exported:poses.map(()=>true)}),/still in the basin/);
 s.ground.heights[0]+=.1;
 await assert.rejects(openFall(s,rec),/different ground/);
});
