// kaminos-test: node
import assert from 'node:assert/strict';
import * as api from '../experiments/creature-motion/encounters.mjs';
assert.equal(typeof api.createPhysicalEncounterWorld,'function','Encounters need mutual contact response, not scalar admission');
const sphere=(x,z,r=.3)=>({a:[x,0,z],b:[x,0,z],radius:r});
const body=(id,x,z=0)=>({id,mounted:true,position:[x,z],direction:[1,0],radius:.5,movementCores:[sphere(x,z)]});
const world=api.createPhysicalEncounterWorld();
let rows=[body('a',-.31),body('b',.31)];
let touched=false;
for(let k=0;k<120;k++){
 const result=world.solve(rows,rows.map(b=>({id:b.id,motion:{pivot:[...b.position.slice(0,1),0,b.position[1]],translation:b.id==='a'?[.01,0,0]:[0,0,0],angle:0}})),1/120);
 touched ||= result.contacts.length>0;
 rows=rows.map(b=>api.moveTorso(b,result.motions.get(b.id)));
}
assert.ok(touched,'Actual engine contacts required');
assert.ok(rows[1].position[0]>.45,'The other body must yield instead of the mover freezing');
assert.ok(api.movementContactGap(...rows)>-.015,'Bodies remain mutually solid while pushing');
world.dispose();
// An off-center strike must exchange angular response as well as translation.
const turn=api.createPhysicalEncounterWorld();let rod={...body('rod',0),movementCores:[sphere(-1,0,.25),sphere(0,0,.25),sphere(1,0,.25)]},pusher=body('pusher',.8,-.55),yaw=0;
for(let k=0;k<100;k++){
 const out=turn.solve([rod,pusher],[{id:'rod',motion:{pivot:[0,0,0],translation:[0,0,0],angle:0}},{id:'pusher',motion:{pivot:[pusher.position[0],0,pusher.position[1]],translation:[0,0,.01],angle:0}}],1/120);
 yaw+=out.motions.get('rod').angle;rod=api.moveTorso(rod,out.motions.get('rod'));pusher=api.moveTorso(pusher,out.motions.get('pusher'));
}
assert.ok(Math.abs(yaw)>.03,'Off-center contact must rotate the body');turn.dispose();
console.log('Compound body contacts exchange translation and yaw');
// Both callbacks submit before solving: engine order cannot change the answer.
function ordered(reverse){const w=api.createPhysicalEncounterWorld(),a=body('a',-.31),b=body('b',.31),rows=reverse?[b,a]:[a,b],commands=rows.map(row=>({id:row.id,motion:{pivot:[row.position[0],0,0],translation:[row.id==='a'?.04:-.04,0,0],angle:.1}}));const result=w.solve(rows,commands,1/30);const value=[...result.motions].sort(([a],[b])=>a.localeCompare(b));w.dispose();return value;}
assert.deepEqual(ordered(false),ordered(true));
// A long compound turning about its rear must be moved by an obstacle rather
// than tunnel through it just because its requested endpoint is clear.
const spinning=api.createPhysicalEncounterWorld(),long={...body('long',0),movementCores:Array.from({length:13},(_,i)=>sphere(i/6-1,0,.18))},wall={...body('wall',0,.65),movementCores:[sphere(0,.65,.25)]};
const spun=spinning.solve([long,wall],[{id:'long',motion:{pivot:[-1,0,0],translation:[0,0,0],angle:Math.PI}}],.2);
assert.ok(spun.contacts.length,'Turning body must make actual contacts during its sweep');assert.ok(spun.steps>24,'Tip travel must refine temporal resolution for a fast turn');
assert.ok(api.movementContactGap(api.moveTorso(long,spun.motions.get('long')),wall)>-.04,'Turning leaves the end of the body outside the obstacle');spinning.dispose();
// The grounding consumer needs the accepted sweep, including angular motion.
const traced=api.createPhysicalEncounterWorld(),single=body('trace',0),trace=traced.solve([single],[{id:'trace',motion:{pivot:[0,0,0],translation:[.2,0,.1],angle:.3}}],.1),accepted=trace.motions.get('trace');
assert.equal(accepted.journey?.length,trace.steps,'Every accepted physical substep must reach the foot consumer');
assert.deepEqual(accepted.journey.at(-1).translation,accepted.translation);assert.equal(accepted.journey.at(-1).angle,accepted.angle);
assert.ok(Math.abs(accepted.journey.at(-1).seconds-.1)<1e-12);assert.ok(accepted.journey.every((s,i,a)=>s.seconds>0&&(!i||s.seconds>a[i-1].seconds)));traced.dispose();

// An unopposed turn must not turn a forward mass offset into walking.
function freeTurn(offset,dt){
 const world=api.createPhysicalEncounterWorld();
 let row={...body('walker',0),movementCores:[sphere(offset,0)]},travel=0,yaw=0;
 for(let i=0;i<Math.round(2/dt);i++){
  const motion={pivot:[row.position[0],0,row.position[1]],translation:[0,0,0],angle:dt};
  const step=world.solve([row],[{id:row.id,motion}],dt).motions.get(row.id);
  travel+=Math.hypot(...step.translation);yaw+=step.angle;
  row=api.moveTorso(row,step);
 }
 world.dispose();return {travel,yaw};
}
for(const dt of [1/30,1/23]){
 const centered=freeTurn(0,dt),forward=freeTurn(1.4,dt);
 assert.ok(centered.yaw>1.8&&centered.yaw<2,'The free turn still has a finite response time');
 assert.ok(Math.abs(forward.yaw-centered.yaw)<1e-8);
 assert.ok(forward.travel<.005,`A free turn at ${dt}s advanced the pelvis ${forward.travel} instead of turning in place`);
}

// A hit can spin an idle body. The motor should not turn that impulse into
// propulsion merely because the animation uses an offset pivot.
function passiveHit(pivot){
 const world=api.createPhysicalEncounterWorld();
 let rod={...body('rod',0),movementCores:[sphere(-1,0,.25),sphere(1,0,.25)]},pusher=body('pusher',1,-.55);
 const drive=b=>({id:b.id,motion:{pivot:[...b.position.slice(0,1),0,b.position[1]],translation:b.id==='rod'?[0,0,0]:[0,0,.1],angle:0}});
 const hit=world.solve([rod,pusher],[drive(rod),drive(pusher)],.1);
 assert.ok(hit.contacts.length);rod=api.moveTorso(rod,hit.motions.get('rod'));
 const idle=drive(rod);idle.motion.pivot[0]+=pivot;
 const step=world.solve([rod],[idle],.1).motions.get('rod');
 assert.ok(Math.abs(step.angle)>.001);world.dispose();
 return api.moveTorso(rod,step).position;
}
const passive=passiveHit(0),offset=passiveHit(1.4);
assert.ok(Math.hypot(...passive.map((x,i)=>x-offset[i]))<1e-6,'An idle pivot must not steer a contact impulse');

// The first impulse can send an idle receiver into a smaller neighbor before
// the next step. Measure every accepted displacement from the previous pose.
function transfer(radius,duration,parts){
 const world=api.createPhysicalEncounterWorld(),small=radius===.004;
 const at=(id,x,z,r)=>({...body(id,x,z),movementCores:[sphere(x,z,r)]});
 let rows=[{...body('walker',0),movementCores:[sphere(1.4,0,.4)]},at('b',1.4,radius<=.02 ? .526 : .65,radius)];
 if(small)rows.push(at('c',1.4,.548,radius));
 let hit=false,secondary=false,maxStep=0;
 for(let i=0;i<parts;i++){
  const seconds=duration/parts;
  const commands=rows.slice(0,2).map(row=>{
   const motion={pivot:[row.position[0],0,row.position[1]],translation:[0,0,0],angle:row.id==='walker'?5*seconds:0};
   return {id:row.id,motion,nextBody:api.moveTorso(row,motion)};
  });
  const out=world.solve(rows,commands,seconds);
  for(const c of out.contacts){
   const pair=[c.a,c.b].sort().join('/');
   hit ||= pair==='b/walker';secondary ||= pair==='b/c';
  }
  const {journey}=out.motions.get('b');
  let prior=[0,0,0],time=0;
  for(const {translation,seconds:elapsed} of journey){
   // The driven tip travels at most 9 units/s. Allow even a fully elastic
   // reversal plus separation, while rejecting energy from timestep retries.
   const speed=Math.hypot(...translation.map((x,j)=>x-prior[j]))/(elapsed-time);
   assert.ok(speed<27,`Transferred hit ejected the idle body at ${speed} for ${radius} in ${parts} calls`);
   time=elapsed;
   maxStep=Math.max(maxStep,Math.hypot(...translation.map((x,j)=>x-prior[j])));
   prior=translation;
  }
  assert.ok(Math.abs(journey.at(-1).seconds-seconds)<1e-12);
  rows=rows.map(r=>api.moveTorso(r,out.motions.get(r.id)));
 }
 world.dispose();assert.ok(hit);
 if(small)assert.ok(secondary,'Transferred motion skipped the second contact');
 assert.ok(maxStep<=radius*.2+1e-10,`Transferred support moved ${maxStep} in one accepted step, limit ${radius*.2}`);
}
transfer(.15,.2,1);
for(const parts of [1,10,40])transfer(.02,.0584,parts);
for(const parts of [1,10,40])transfer(.004,.079,parts);
