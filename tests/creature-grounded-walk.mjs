// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from 'three';
let feature={};try{feature=await import('../experiments/creature-motion/grounded-walk.mjs');}catch(e){if(e.code!=='ERR_MODULE_NOT_FOUND')throw e;}
assert.equal(typeof feature.solveLegTarget,'function','Grounded gait needs length-preserving foot placement');
const group=new THREE.Group(),a=new THREE.Bone(),b=new THREE.Bone(),c=new THREE.Bone(),toe=new THREE.Bone();group.add(a);a.add(b);b.add(c);c.add(toe);b.position.set(.4,-.8,0);c.position.set(-.4,-.8,0);toe.position.set(0,0,.2);group.updateMatrixWorld(true);
const at=o=>o.getWorldPosition(new THREE.Vector3()),lengths=[at(a).distanceTo(at(b)),at(b).distanceTo(at(c)),at(c).distanceTo(at(toe))];
const target=new THREE.Vector3(.3,-1.3,.4),result=feature.solveLegTarget({THREE,chain:[a,b,c,toe],target});
assert.ok(at(toe).distanceTo(target)<1e-7,'Reachable planted toe must meet its world target');
assert.ok(result.residual<1e-7);assert.deepEqual(b.position.toArray(),[.4,-.8,0]);assert.deepEqual(c.position.toArray(),[-.4,-.8,0]);
const residual=feature.solveLegTarget({THREE,chain:[a,b,c,toe],target:new THREE.Vector3(10,-10,0)});
assert.ok(residual.residual>1,'Unreachable contacts must report error, never stretch');
for(const [i,nodes] of [[a,b],[b,c],[c,toe]].entries())assert.ok(Math.abs(at(nodes[0]).distanceTo(at(nodes[1]))-lengths[i])<1e-8);
assert.equal(typeof feature.sampleLegGroups,'function');
const matrix=x=>new THREE.Matrix4().makeTranslation(x,0,0).toArray();
const source={frames:5,fps:4,frame(i){return {actorMatrix:matrix(100+i),bones:['pelvis','spine-chest','forelimb-left-shoulder','forelimb-right-toe','hindlimb-left-hip','hindlimb-right-toe'].map(name=>({name,parent:null,localMatrix:matrix(i)}))};}};
const base=source.frame(1),mixed=feature.sampleLegGroups({THREE,walking:source,base,front:.625,rear:.125});
assert.deepEqual(mixed.actorMatrix,base.actorMatrix);assert.deepEqual(mixed.bones[0],base.bones[0]);assert.deepEqual(mixed.bones[1],base.bones[1]);
assert.equal(mixed.bones[2].localMatrix[12],2.5);assert.equal(mixed.bones[4].localMatrix[12],.5);
assert.deepEqual(source.frame(1),base,'Sampling must not mutate the retained source');
// A custom limb is sampled with its group. An annotation with a matching
// prefix is not one of the controller's four independent clocks.
const extra=source.frame(1);
extra.bones[3].name='forelimb-aux-toe';
const custom={...source,frame(i){const pose=source.frame(i);pose.bones[3].name=extra.bones[3].name;return pose;}};
const sampleWith=legTimes=>feature.sampleLegGroups({THREE,walking:custom,base:extra,front:.625,rear:.125,legTimes});
assert.deepEqual(sampleWith({'forelimb-aux':0}),sampleWith({}));
console.log('Separate limb sampling and nonstretching world-foot IK pass');
assert.equal(typeof feature.createGroundedWalk,'function','Grounded gait must retain per-foot targets across accepted root turns');
const rows=[{name:'pelvis',parent:null,p:[0,2,0]},{name:'spine-chest',parent:'pelvis',p:[0,0,2]}];
for(const kind of ['forelimb','hindlimb'])for(const side of ['left','right']){
 const prefix=`${kind}-${side}`,parts=kind==='forelimb'?['shoulder','elbow','wrist','toe']:['hip','stifle','hock','toe'];
 parts.forEach((part,i)=>rows.push({name:`${prefix}-${part}`,parent:i?`${prefix}-${parts[i-1]}`:kind==='forelimb'?'spine-chest':'pelvis',p:i===0?[side==='left'?.3:-.3,0,0]:i===3?[0,0,.2]:[i===1?.15:-.15,-.9,0]}));
}
const cycle={frames:61,fps:30,frame(i){return {actorMatrix:new THREE.Matrix4().toArray(),bones:rows.map(r=>({name:r.name,parent:r.parent,localMatrix:new THREE.Matrix4().makeTranslation(...r.p).multiply(new THREE.Matrix4().makeRotationX(r.name.endsWith('shoulder')||r.name.endsWith('hip')?.2*Math.sin(i/60*Math.PI*2+(r.name.includes('right')?Math.PI:0)):0)).toArray()}))};}};
const baseFrame=(time,path)=>{const p=cycle.frame(Math.floor(time*30)%60);p.actorMatrix=new THREE.Matrix4().makeTranslation(path.position[0],0,path.position[1]).multiply(new THREE.Matrix4().makeRotationY(Math.atan2(path.direction[0],path.direction[1]))).toArray();return p;};
const initial={position:[0,0],direction:[0,1]},turn={position:[0,0],direction:[Math.sin(.2),Math.cos(.2)]};
const grounded=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial});
grounded.advance(initial,turn);
assert.ok(grounded.read().frontTime>grounded.read().rearTime*3,'Chest turning around pelvis must advance front steps more than rear steps');
const snapshot=grounded.snapshot(),copy=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial:turn,snapshot});
assert.deepEqual(copy.read(),grounded.read(),'Restoration must retain limb timing, contacts and release transitions');
const first=grounded.frame(baseFrame(0,turn));assert.deepEqual(first,grounded.frame(baseFrame(0,turn)),'Pose reads may not advance contact state');
assert.deepEqual(snapshot,grounded.snapshot());
const stationary=grounded.snapshot();grounded.advance(turn,turn);assert.deepEqual(grounded.snapshot(),stationary,'A held accepted body must not march in place');
console.log('Accepted turning drives distinct group timing; held state and restoration remain exact');
const next={position:[.02,.03],direction:[Math.sin(.25),Math.cos(.25)]};
grounded.advance(turn,next,.1);copy.advance(turn,next,.1);assert.deepEqual(copy.snapshot(),grounded.snapshot(),'Restored live continuation must preserve all clocks and contact memory');
const pose=grounded.frame(baseFrame(.1,next));
for(const name of ['pelvis','spine-chest'])assert.deepEqual(pose.bones.find(b=>b.name===name).localMatrix,baseFrame(.1,next).bones.find(b=>b.name===name).localMatrix,'Grounding may not move the physical torso');
for(const [name,foot] of Object.entries(grounded.read().feet))if(foot.stance){assert.deepEqual(foot.target,foot.anchor);assert.ok(pose.grounding.feet[name].residual<.01,'Fixture planted contact should be reachable');}
assert.throws(()=>feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial:next,snapshot:{...grounded.snapshot(),frontTime:NaN}}),/snapshot/);
const common=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial});
assert.ok(common.read().ground.every(g=>g.height===0),'All foot contacts must use one explicit support plane');
const {createWanderMotion}=await import('../experiments/creature-motion/wander-motion.mjs');
const {createWalkingPoseAdapter}=await import('../experiments/creature-motion/walking-pose.mjs');
const moving={...cycle,frame(i){const pose=cycle.frame(i);pose.actorMatrix=new THREE.Matrix4().makeTranslation(0,0,i*.04).toArray();const byName=new Map(pose.bones.map(b=>[b.name,b]));function world(b){return b.worldMatrix??(b.worldMatrix=new THREE.Matrix4().fromArray(b.parent?world(byName.get(b.parent)):pose.actorMatrix).multiply(new THREE.Matrix4().fromArray(b.localMatrix)).toArray());}pose.bones.forEach(world);return pose;}};
const walk=createWalkingPoseAdapter({THREE,adapter:moving});
const make=hindLegSolver=>createWanderMotion({THREE,adapter:moving,walking:walk,sourceKey:'curved-step-fixture',travel:'source',locomotion:{bodyLength:2},grounded:{groundHeight:0,hindLegSolver},area:{center:[0,0],radii:[9,6],yaw:0},position:[0,0],direction:[0,-1]});
const delayed=make(),split=make();delayed.advance(2);for(let i=0;i<60;i++)split.advance(1/30);
const da=delayed.read(),db=split.read();assert.ok(Math.hypot(...da.path.position.map((v,i)=>v-db.path.position[i]))<1e-8,'Compare the same actual body journey');
for(const key of ['frontTime','rearTime'])assert.ok(Math.abs(da.grounding[key]-db.grounding[key])<1e-5,'Delayed ticks must retain the curved attachment journey');
for(const name of Object.keys(da.grounding.feet)){assert.equal(da.grounding.feet[name].stance,db.grounding.feet[name].stance);assert.ok(Math.hypot(...da.grounding.feet[name].target.map((v,i)=>v-db.grounding.feet[name].target[i]))<1e-5);}
const identity=make(),ib=identity.snapshot();identity.advance(.1);const integrated=identity.snapshot().grounding,ip=identity.read().path;identity.contact(ib,{position:ip.position,direction:ip.direction});assert.deepEqual(identity.snapshot().grounding,integrated,'Identity physical feedback must preserve the curved integration');
const physical=make(),pb=physical.snapshot();physical.advance(.1);const finish={position:[.02,0],direction:[.1,-Math.sqrt(.99)]};
physical.contact(pb,{...finish,journey:[{position:[.01,0],direction:[0,-1],seconds:.05},{...finish,seconds:.1}]});assert.ok(physical.read().grounding.frontTime>0);
const lifted=grounded.snapshot(),oldOffset=grounded.read().bodySeatingOffset;assert.equal(typeof grounded.setGroundHeight,'function');grounded.setGroundHeight(.5);
assert.equal(grounded.read().groundHeight,.5);assert.equal(grounded.read().bodySeatingOffset,oldOffset+.5);for(const name of Object.keys(lifted.feet))assert.ok(Math.abs(grounded.read().feet[name].target[1]-lifted.feet[name].target[1]-.5)<1e-12);
const roundoffBefore=grounded.snapshot();grounded.advance(next,{position:[next.position[0]+Number.EPSILON,next.position[1]],direction:next.direction},roundoffBefore.baseTime+Number.EPSILON);assert.deepEqual(grounded.snapshot(),roundoffBefore,'Roundoff-only remainder must not advance phases or trigger contact transitions');

// Whole cycles are irrelevant to a cyclic limb's release trajectory. Replaying
// identical contact state later must not turn a swing into a one-frame jump.
const releasing=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial});
let priorPath=initial,releaseChecks=0;
for(let i=1;i<=180;i++){
 const path={position:[0,i/30],direction:[0,1]};releasing.advance(priorPath,path,i/30);
 const snap=releasing.snapshot();
 if(Object.values(snap.feet).some(f=>!f.stance&&f.release)){
  const later=structuredClone(snap),shift=14;later.frontTime+=shift;later.rearTime+=shift;
  for(const name of Object.keys(later.feet)){later.legTimes[name]+=shift;later.feet[name].releaseTime+=shift;}
  const makeCopy=snapshot=>feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial:path,snapshot});
  const normal=makeCopy(snap),translated=makeCopy(later),end={position:[0,path.position[1]+.01],direction:[0,1]};
  normal.advance(path,end,snap.baseTime+.01);translated.advance(path,end,snap.baseTime+.01);
  for(const name of Object.keys(snap.feet)){
   const a=normal.read().feet[name],b=translated.read().feet[name];
   assert.equal(a.stance,b.stance,`Whole-cycle clock shift changed stance for ${name} at ${i}`);
   assert.ok(Math.hypot(...a.target.map((v,k)=>v-b.target[k]))<1e-8,`Whole-cycle clock shift changed release target for ${name} at ${i}`);
  }
  releaseChecks++;
 }
 priorPath=path;
}
assert.ok(releaseChecks>20,'Exercise multiple real release transitions');
// A nearly stationary attachment can reverse velocity during a turn. That is
// not permission to rotate an already airborne foot across the whole body.
const swingSnapshot=releasing.snapshot(),swingPath=priorPath;
assert.ok(Object.values(swingSnapshot.feet).some(f=>!f.stance),'Exercise an airborne foot');
const reverseCopies=[-1,1].map(sign=>{
 const g=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial:swingPath,snapshot:swingSnapshot});
 g.advance(swingPath,{position:[sign*1e-6,swingPath.position[1]],direction:swingPath.direction},swingSnapshot.baseTime+1e-6);return g.read();
});
for(const name of Object.keys(swingSnapshot.feet))assert.ok(Math.hypot(...reverseCopies[0].feet[name].target.map((v,i)=>v-reverseCopies[1].feet[name].target[i]))<1e-4,`Infinitesimal velocity reversal jumped ${name}'s target`);
let touchdowns=0;
for(let index=1;index<60;index++){
 const time=index/30-1e-6;
 const g=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial,time});
 const before=g.read();g.advance(initial,{position:[0,4e-6],direction:[0,1]},time+4e-6);const after=g.read();
 for(const name of Object.keys(before.feet))if(!before.feet[name].stance&&after.feet[name].stance){
  touchdowns++;
  assert.ok(Math.hypot(...before.feet[name].target.map((v,k)=>v-after.feet[name].target[k]))<1e-3,`Touchdown must approach the support plane continuously: ${name}, source frame ${index}`);
 }
}
assert.ok(touchdowns>=4,'Exercise each leg landing');

// A turning body must choose landing points on the leg's own side. Exercise
// full left/right pivots, rather than accepting a short near-straight capture.
let crossedLandings=0,landings=0,maxLateralReach=0,maxSwingSplay=0;
for(const sign of [-1,1]){
 const g=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial});let from=initial,old=g.read();
 for(let i=1;i<=600;i++){
  const yaw=sign*i*.01,to={position:[0,i*.002],direction:[Math.sin(yaw),Math.cos(yaw)]};
  g.advance(from,to,i/60);const current=g.read();
  for(const [name,foot] of Object.entries(current.feet))if(foot.stance&&!old.feet[name].stance){
   const x=foot.target[0]-to.position[0],z=foot.target[2]-to.position[1],lateral=x*Math.cos(yaw)-z*Math.sin(yaw),side=name.endsWith('left')?1:-1;
   if(lateral*side<.15-1e-8)crossedLandings++;landings++;maxLateralReach=Math.max(maxLateralReach,Math.abs(lateral-side*.3));
  }
  for(const [name,foot] of Object.entries(current.feet))if(!foot.stance){const x=foot.target[0]-to.position[0],z=foot.target[2]-to.position[1],lateral=x*Math.cos(yaw)-z*Math.sin(yaw),side=name.endsWith("left")?1:-1;maxSwingSplay=Math.max(maxSwingSplay,Math.abs(lateral-side*.3));}
  from=to;old=current;
 }
}
assert.ok(landings>20,'Exercise repeated full turning steps');
assert.equal(crossedLandings,0,'A pivot must not place a foot across the body midline');

assert.ok(maxLateralReach<=.2,`A sagittal source gait must not turn into sideways landing reaches: ${maxLateralReach}`);

assert.ok(maxSwingSplay<=.25,`Swing must not swing wide sideways to reproduce a sagittal step: ${maxSwingSplay}`);

assert.equal(typeof grounded.turnScale,'function','Planted support must constrain requested body rotation');
const supportBefore=grounded.snapshot();
const supportScale=grounded.turnScale(next);assert.ok(supportScale>0&&supportScale<=1);
assert.deepEqual(grounded.snapshot(),supportBefore,'Reading support constraints must not advance the gait');
const {createWanderLocomotion}=await import('../experiments/creature-motion/wander-locomotion.mjs');
const navOptions={area:{center:[0,0],radii:[20,20],yaw:0},position:[0,0],direction:[0,1],bodyLength:2,referenceSpeed:1};
const freeTurn=createWanderLocomotion(navOptions),supportedTurn=createWanderLocomotion(navOptions);
for(const nav of [freeTurn,supportedTurn])nav.setDestination([10,0]);
freeTurn.advance(0,{seconds:.001});supportedTurn.advance(0,{seconds:.001,turnScale:()=>.5});
const yaw=p=>Math.atan2(p.direction[0],p.direction[1]);
assert.ok(Math.abs(yaw(supportedTurn.read())-.5*yaw(freeTurn.read()))<1e-10,'Support must actually reduce the motor turn, before contact resolution');

// A turning torso and independently sampled legs do not reproduce the same
// source offset. The approached endpoint must survive that change at landing.
const twistedBase=(time,path)=>{const pose=baseFrame(time,path),chest=pose.bones.find(b=>b.name==='spine-chest');chest.localMatrix=new THREE.Matrix4().fromArray(chest.localMatrix).multiply(new THREE.Matrix4().makeRotationY(.6)).toArray();return pose;};
let twistedLandings=0;
for(let index=1;index<60;index++){
 const time=index/30-1e-6,g=feature.createGroundedWalk({THREE,walking:cycle,baseFrame:twistedBase,forward:[0,1],speed:1,groundHeight:0,initial,time});
 const before=g.frame(twistedBase(time,initial)),state=g.read(),to={position:[0,4e-6],direction:[0,1]};
 g.advance(initial,to,time+4e-6);const after=g.frame(twistedBase(time+4e-6,to)),nextState=g.read();
 for(const name of Object.keys(state.feet))if(!state.feet[name].stance&&nextState.feet[name].stance){
  twistedLandings++;
  for(const key of ['target','reached'])assert.ok(Math.hypot(...before.grounding.feet[name][key].map((v,i)=>v-after.grounding.feet[name][key][i]))<1e-3,`Turning torso touchdown must preserve ${key}: ${name} at ${index}`);
 }
}
assert.ok(twistedLandings>=4);
// Support strain limits a requested turn; it must not throttle straight travel.
const straightFree=createWanderLocomotion(navOptions),straightSupported=createWanderLocomotion(navOptions);
for(const nav of [straightFree,straightSupported])nav.setDestination([0,10]);
straightFree.advance(1,{seconds:1});straightSupported.advance(1,{seconds:1,turnScale:()=>.5});
assert.ok(Math.abs(straightFree.read().distance-straightSupported.read().distance)<1e-10,'Straight travel must retain the source pace');

// A support-limited body must let already airborne feet finish landing.
// Body travel can clock stance, but cannot be the sole clock of its release.
const settling=feature.createGroundedWalk({THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial});
const airborne=Object.entries(settling.read().feet).filter(([,f])=>!f.stance).map(([name])=>name);
assert.ok(airborne.length>0,'Exercise a pending support handoff');
for(let i=0;i<60;i++)settling.advance(initial,initial,0,1/30);
for(const name of airborne)assert.equal(settling.read().feet[name].stance,true,`An airborne foot must finish its step while the body waits: ${name}`);
const settled=settling.snapshot();
for(let i=0;i<60;i++)settling.advance(initial,initial,0,1/30);
assert.deepEqual(settling.snapshot(),settled,'Settled support must not cycle or march when the body stays still');
// Admission rollback must still consume active swing time on the accepted hold.
const blocked=make(),blockedBefore=blocked.snapshot();
const blockedSwing=Object.entries(blocked.read().grounding.feet).filter(([,f])=>!f.stance).map(([name])=>name);
assert.ok(blockedSwing.length);
for(let i=0;i<60;i++)blocked.advance(1/30,{admit:()=>0});
assert.deepEqual(blocked.snapshot().path,blockedBefore.path,'Blocked travel must not change the accepted root');
for(const name of blockedSwing)assert.equal(blocked.read().grounding.feet[name].stance,true,`Admission hold must finish a pending swing: ${name}`);
// Delayed callbacks must settle the same pending handoff without releasing it again.
const blockedDelayed=make();blockedDelayed.advance(2,{admit:()=>0});
assert.deepEqual(blockedDelayed.snapshot(),blocked.snapshot(),'A delayed blocked interval must match its subdivided support handoff');
const blockedSettled=blockedDelayed.snapshot();blockedDelayed.advance(2,{admit:()=>0});
assert.deepEqual(blockedDelayed.snapshot(),blockedSettled,'Further blocked active time must leave settled feet planted');

// Interrogate the actual turned pose after the seek has rebuilt all contacts.
const trials=['geometry','restrained'].map(mode=>{
 const nav=make(mode);
 nav.seek(9);
 const path=nav.advance(.6);
 const pose=nav.frame(path.frame);
 assert.equal(path.grounding.hindLegSolver,mode);
 assert.deepEqual(pose,nav.frame(path.frame));
 for(const name of ['hindlimb-right','hindlimb-left'])assert.equal(pose.grounding.feet[name].solver,mode);
 return {pose,state:nav.snapshot()};
});
assert.deepEqual(trials[0].state,trials[1].state,'The pose comparison must preserve path, clocks and foot targets');
const front=p=>p.bones.filter(b=>!b.name.startsWith('hindlimb-'));
assert.deepEqual(front(trials[0].pose),front(trials[1].pose));
assert.notDeepEqual(trials[0].pose.bones,trials[1].pose.bones);
assert.throws(()=>make('misspelled'),/solver/);

// On this stride the left shoulder reaches its travel boundary at frame
// 13 while its hind partner is still planted. Changing contact must never
// fast-forward the source rotations, including on the opposite side.
const coordinated={THREE,walking:cycle,baseFrame,forward:[0,1],speed:1,groundHeight:0,initial,hindLegSolver:'geometry',gait:'coordinated'};
const paced=feature.createGroundedWalk(coordinated);
let prior=initial,midStride,plants=0;
for(let i=1;i<=120;i++){
 const path={position:[0,i/30],direction:[0,1]},before=paced.snapshot();
 paced.advance(prior,path,i/30,1/30);
 const state=paced.snapshot(),solved=paced.frame(baseFrame(i/30,path));
 for(const name of feature.groundedLegNames){
  const step=(state.legTimes[name]-before.legTimes[name])*30;
  assert.ok(Math.abs(step-1)<1e-9,`${name} advanced ${step} source frames on one frame of forward travel at ${i}`);
  const foot=state.feet[name];
  if(foot.stance&&before.feet[name].stance){
   assert.deepEqual(foot.anchor,before.feet[name].anchor);
   assert.ok(solved.grounding.feet[name].residual<1e-7);
   plants++;
  }
 }
 if(i===13)midStride=state;
 prior=path;
}
assert.ok(plants>60);
assert.equal(midStride.gait,'coordinated');
const resumed=feature.createGroundedWalk({...coordinated,snapshot:midStride});
const stop={...initial,position:[0,13/30]};
resumed.advance(stop,stop,13/30,2);
const still=resumed.snapshot();
assert.ok(Object.values(still.feet).every(f=>f.stance));
assert.deepEqual(still.legTimes,midStride.legTimes,'Finishing a step at rest must not wind the next stride forward');
resumed.advance(stop,stop,13/30,2);
assert.deepEqual(resumed.snapshot(),still);
const restart=feature.createGroundedWalk({...coordinated,snapshot:still});
for(const g of [resumed,restart])g.advance(stop,turn,.6,.2);
assert.deepEqual(resumed.snapshot(),restart.snapshot());
assert.throws(()=>feature.createGroundedWalk({...coordinated,gait:'typo'}),/gait/);
assert.throws(()=>feature.createGroundedWalk({...coordinated,gait:undefined,snapshot:still}),/gait/);
const withGait=createWanderMotion({THREE,adapter:moving,walking:walk,sourceKey:'coordinated',grounded:{groundHeight:0,gait:'coordinated'},area:navOptions.area,position:[0,0],direction:[0,1]});
withGait.seek(8);
assert.equal(withGait.read().grounding.gait,'coordinated');
const origin=withGait.snapshot();
withGait.advance(.2);
withGait.contact(origin,{...initial,journey:[{...initial,seconds:.2}]});
assert.deepEqual(withGait.snapshot().grounding.legTimes,origin.grounding.legTimes,'Rejection rolls back to the accepted stride');

// Infinitesimal forward and reverse travel from the same swing must
// converge to the same paw position, even just before landing.
const almost=feature.createGroundedWalk({...coordinated,time:26.5/30}).snapshot();
assert.equal(almost.feet['forelimb-right'].stance,false);
const opposite=[-1,1].map(sign=>{
 const g=feature.createGroundedWalk({...coordinated,snapshot:almost});
 g.advance(initial,{position:[sign*1e-7,0],direction:[0,1]},26.5/30+1e-7,1e-7);
 return g.read().feet['forelimb-right'].target;
});
const separation=Math.hypot(...opposite[0].map((v,k)=>v-opposite[1][k]));
assert.ok(separation<1e-4,`Reversing a tiny movement split one swing by ${separation}`);
const broken=structuredClone(almost);
broken.legTimes['forelimb-right']+=.1;
assert.throws(()=>feature.createGroundedWalk({...coordinated,snapshot:broken}),/snapshot/);

// The inside shoulder sweeps over a released toe. Interpolating two
// legal world endpoints alone would take that swing across the midline.
for(const sign of [-1,1]){
 const pivot=feature.createGroundedWalk(coordinated);
 let from=initial;
 for(let i=1;i<=300;i++){
  const angle=sign*i*.01,to={position:[0,i*.002],direction:[Math.sin(angle),Math.cos(angle)]};
  pivot.advance(from,to,i/60,1/60);
  for(const [name,f] of Object.entries(pivot.read().feet)){
   const lateral=(f.target[0]*Math.cos(angle)-(f.target[2]-to.position[1])*Math.sin(angle))*(name.endsWith('left')?1:-1);
   assert.ok(lateral>=0,`A turning foot crossed the body at ${i} on ${name}`);
   if(!f.stance)assert.ok(Math.abs(lateral-.3)<=.25,'Keep swing within the steering allowance');
  }
  from=to;
 }
}

// The initial blend must also agree with the unperturbed toe.
const initialToe=feature.createGroundedWalk({...coordinated,snapshot:almost}).frame(baseFrame(26.5/30,initial)).grounding.feet['forelimb-right'].reached;
for(const p of opposite)assert.ok(Math.hypot(...p.map((x,i)=>x-initialToe[i]))<1e-4,'Initial movement changed the landing rule');

const resting=feature.createGroundedWalk(coordinated);
resting.advance(initial,initial,0,2);
const settledAtZero=JSON.parse(JSON.stringify(resting.snapshot()));
assert.ok(Object.values(settledAtZero.feet).every(f=>f.stance));
assert.deepEqual(feature.createGroundedWalk({...coordinated,snapshot:settledAtZero}).snapshot(),settledAtZero);
delete settledAtZero.gait;
assert.throws(()=>feature.createGroundedWalk({...coordinated,snapshot:settledAtZero}),/snapshot/);
const legacyStart=feature.createGroundedWalk({...coordinated,gait:undefined}).snapshot();
assert.deepEqual(feature.createGroundedWalk({...coordinated,snapshot:legacyStart}).snapshot(),feature.createGroundedWalk(coordinated).snapshot());

// Exercise the last-support exception with one reachable hind anchor
// just outside the steering allowance as the next front lands.
const transfer=feature.createGroundedWalk({...coordinated,time:24/30}).snapshot();
const lastSupport=transfer.feet['hindlimb-left'];
const anchorPoint=[.55,0,.02];
Object.assign(lastSupport,{stance:true,step:null,until:0,anchor:anchorPoint,target:anchorPoint});
assert.equal(Object.values(transfer.feet).filter(f=>f.stance).length,1);
const incoming=transfer.feet['forelimb-left'].step;
incoming.elapsed=incoming.duration-1/240;
const exchange=feature.createGroundedWalk({...coordinated,snapshot:transfer});
const solvedStart=exchange.frame(baseFrame(24/30,initial)).grounding.feet['hindlimb-left'];
assert.ok(solvedStart.residual<1e-7);
const handoff={position:[0,1/120],direction:[0,1]};
exchange.advance(initial,handoff,24/30+1/120,1/120);
const finishState=exchange.read().feet;
assert.ok(finishState['forelimb-left'].stance);
assert.equal(finishState['hindlimb-left'].step.elapsed,0);
const solvedEnd=exchange.frame(baseFrame(24/30+1/120,handoff)).grounding.feet['hindlimb-left'];
assert.ok(Math.hypot(...solvedEnd.reached.map((x,i)=>x-solvedStart.reached[i]))<1e-7,'Release projected the anchor at zero swing time');

// On a flat swing the source rotations can be in stance after an early
// release. Check where the solved toe actually goes, including while the
// body and pose clocks are held. A label cannot establish clearance.
const stopped=feature.createGroundedWalk({...coordinated,time:24/30});
let movingAir=0;
const stoppedToe=()=>{
 const {reached}=stopped.frame(baseFrame(24/30,initial)).grounding.feet['forelimb-left'];
 return reached;
};
let lastToe=stoppedToe();
for(let i=0;i<60;i++){
 stopped.advance(initial,initial,24/30,1/60);
 const nextToe=stoppedToe();
 const [x,y,z]=nextToe;
 if(Math.hypot(x-lastToe[0],z-lastToe[2])>1e-5){
  assert.ok(y>1e-6||lastToe[1]>1e-6,'The moving toe slid along the plane during a hold');
  movingAir++;
 }
 lastToe=nextToe;
}
assert.ok(movingAir>2);

// The filtered velocity is part of the landing, even across a stop.
const forHistory=feature.createGroundedWalk({...coordinated,snapshot:JSON.parse(JSON.stringify(midStride))});
const uninterrupted=feature.createGroundedWalk(coordinated);
for(let i=1;i<=13;i++)uninterrupted.advance({position:[0,(i-1)/30],direction:[0,1]},{position:[0,i/30],direction:[0,1]},i/30,1/30);
const nowSwing=feature.groundedLegNames.find(n=>!midStride.feet[n].stance);
assert.ok(nowSwing);
const reachedToe=g=>g.frame(baseFrame(13/30,stop)).grounding.feet[nowSwing].reached;
const currentToe=reachedToe(uninterrupted);
for(const g of [uninterrupted,forHistory])g.advance(stop,stop,13/30,1e-8);
assert.deepEqual(reachedToe(uninterrupted),reachedToe(forHistory));
assert.ok(Math.hypot(...reachedToe(forHistory).map((x,i)=>x-currentToe[i]))<1e-5);
for(const affected of [[nowSwing],Object.keys(midStride.legTimes)]){
 const damaged=structuredClone(midStride);
 for(const n of affected)delete damaged.phaseVelocities[n];
 assert.throws(()=>feature.createGroundedWalk({...coordinated,snapshot:damaged}),/snapshot/);
}

// The paw was already in swing at setup. Its launch velocity stays zero
// even after its landing has learned from the accepted journey.
const early=feature.createGroundedWalk({...coordinated,time:24/30});
const shortStride={position:[0,1/30],direction:[0,1]};
early.advance(initial,shortStride,25/30,1/30);
const earlyState=JSON.parse(JSON.stringify(early.snapshot())),swingName='forelimb-right';
assert.deepEqual(earlyState.feet[swingName].step.velocity,[0,0]);
assert.ok(Math.hypot(...earlyState.phaseVelocities[swingName])>0);
const earlyCopy=feature.createGroundedWalk({...coordinated,initial:shortStride,snapshot:earlyState});
const earlyToe=g=>g.frame(baseFrame(25/30,shortStride)).grounding.feet[swingName].reached;
const leavingToe=earlyToe(early);
assert.deepEqual(earlyToe(earlyCopy),leavingToe);
for(const g of [early,earlyCopy])g.advance(shortStride,shortStride,25/30,1e-8);
assert.deepEqual(earlyToe(earlyCopy),earlyToe(early));
assert.ok(Math.hypot(...earlyToe(early).map((x,i)=>x-leavingToe[i]))<1e-5);
for(const raw of [undefined,{}]){
 const damaged=structuredClone(earlyState);
 delete damaged.phaseVelocities;
 if(raw)damaged.velocities=raw;else delete damaged.velocities;
 assert.throws(()=>earlyCopy.restore(damaged),/velocity snapshot/);
 assert.deepEqual(earlyCopy.snapshot(),early.snapshot());
}

// A planted wrist below the source upper arm can make the projection
// of the whole upper arm flip the elbow. Keep the source bend instead.
const arms=feature.createGroundedWalk(coordinated).snapshot(),plantedArm=arms.feet['forelimb-left'];
Object.assign(plantedArm,{stance:true,target:[.64,0,2.2],anchor:[.64,0,2.2],step:null,until:0});
const braced=feature.createGroundedWalk({...coordinated,snapshot:arms}).frame(baseFrame(0,initial));
const joint=part=>new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(braced.bones.find(b=>b.name==='forelimb-left-'+part).worldMatrix));
const axisArm=joint('wrist').sub(joint('shoulder')).normalize();
assert.ok(braced.grounding.feet['forelimb-left'].residual<1e-7);
assert.ok(joint('elbow').sub(joint('shoulder')).projectOnPlane(axisArm).x>0,'A coordinated elbow changed sides over the planted toe');

// A narrow forepaw finishes its step as the body brakes. On restart,
// the chest sweeps toward the plant while the other front is in flight.
// Give the landing room for the turn, without shifting the planted toe.
for(const sign of [1,-1]){
 const name=sign>0?'forelimb-left':'forelimb-right',time=(sign>0?56:26)/30;
 const narrow={...cycle,frame(i){
  const p=cycle.frame(i);
  p.bones.find(b=>b.name===name+'-toe').localMatrix[12]=-sign*.18;
  return p;
 }};
 const start={...initial,target:[sign*.7,5]};
 const g=feature.createGroundedWalk({...coordinated,walking:narrow,initial:start,time});
 assert.equal(g.snapshot().feet[name].stance,false);
 g.advance(start,start,time,1/30);
 const landed=g.snapshot().feet[name];
 assert.ok(landed.stance);
 let from=start;
 for(let i=1;i<=12;i++){
  const yaw=sign*.004*i,to={target:start.target,position:[0,i/30],direction:[Math.sin(yaw),Math.cos(yaw)]};
  g.advance(from,to,time+i/30,1/30);
  const f=g.snapshot().feet[name];
  assert.ok(f.stance,`${name} abandoned the new plant on restart tick ${i}`);
  assert.deepEqual(f.anchor,landed.anchor);
  const solved=g.frame(baseFrame(time+i/30,to)).grounding.feet[name];
  assert.ok(solved.residual<1e-7);
  from=to;
 }

 // A destination edit at the end of a swing must not kick the paw
 // sideways. The restored landing belongs to the ongoing approach.
 const late=feature.createGroundedWalk({...coordinated,walking:narrow,initial:start,time});
 const step=late.snapshot().feet[name].step;
 late.advance(start,start,time,step.duration-step.elapsed-1e-6);
 const saved=late.snapshot();
 assert.equal(saved.feet[name].stance,false);
 const before=late.frame(baseFrame(time,start)).grounding.feet[name].reached;
 for(const redirected of [{...start,target:[-sign*.7,5]},initial]){
  late.restore(saved);
  const copy=feature.createGroundedWalk({...coordinated,walking:narrow,initial:redirected,snapshot:saved});
  for(const foot of [late,copy]){
   foot.advance(start,redirected,time,1e-6);
   assert.ok(foot.snapshot().feet[name].stance);
   const after=foot.frame(baseFrame(time,redirected)).grounding.feet[name].reached;
   assert.ok(Math.hypot(...after.map((x,i)=>x-before[i]))<1e-4,'A destination edit kicked the landing sideways');
  }
  assert.deepEqual(copy.snapshot(),late.snapshot());
 }
}

// A pure turn cannot drag the outside paw away from its natural
// landing merely because the forward toe sweeps farther than the shoulder.
{
 const target=[10,0],start={...initial,target};
 const guided=feature.createGroundedWalk({...coordinated,initial:start});
 const ordinary=feature.createGroundedWalk(coordinated);
 let from=initial;
 for(let i=1;i<=40;i++){
  const yaw=i/30,to={position:[0,0],direction:[Math.sin(yaw),Math.cos(yaw)]};
  guided.advance({...from,target},{...to,target},0,1/30);
  ordinary.advance(from,to,0,1/30);
  const outside=g=>g.snapshot().feet['forelimb-right'].target;
  assert.ok(Math.hypot(...outside(guided).map((x,j)=>x-outside(ordinary)[j]))<1e-7,'Body yaw dragged the outside forepaw');
  from=to;
 }
}

// When encounter steering overrides a destination, identical requests
// to turn must agree even with opposite stored destinations. Verify both
// proposal and physical replay while leaving each actor its own goal.
for(const replay of [false,true]){
 const opts={THREE,adapter:moving,walking:walk,sourceKey:'avoidance',grounded:{groundHeight:0,gait:'coordinated'},area:navOptions.area,...initial};
 const ctrl=createWanderMotion(opts);ctrl.seek(18);
 const pair=[-1,1].map(sign=>{
  const g=createWanderMotion({...opts,snapshot:ctrl.snapshot()});
  g.setDestination([sign*8,8]);return g;
 });
 for(let i=0;i<12;i++){
  for(const g of pair){
   const before=g.snapshot(),seconds=1/30;
   const {position,direction}=g.advance(seconds,{direction:[.6,.8],awaitContact:replay}).path;
   if(replay)g.contact(before,{position,direction,journey:[{position,direction,seconds}]});
  }
  const foot=g=>g.snapshot().grounding.feet['forelimb-right'].target;
  assert.ok(Math.hypot(...foot(pair[0]).map((x,j)=>x-foot(pair[1])[j]))<1e-7,'Ignored destination steered the '+(replay?'accepted':'proposed')+' landing');
 }
 assert.deepEqual(pair.map(g=>g.read().path.target),[[-8,8],[8,8]]);
}

// Braking finishes this trailing step twelve source frames before
// contact. Hold it through the recorded exchange at frame 33.
{
 const name='forelimb-right';
 const behind={...cycle,frame(i){
  const p=cycle.frame(i);
  p.bones.find(b=>b.name===name+'-toe').localMatrix[14]-=.65;
  return p;
 }};
 const g=feature.createGroundedWalk({...coordinated,walking:behind});
 let p={position:[0,.1],direction:[0,1]};
 g.advance(initial,p,.1,.1);
 assert.equal(g.snapshot().feet[name].stance,false);
 g.advance(p,p,.1,1);
 const landed=g.snapshot().feet[name];
 assert.ok(landed.stance);
 for(let i=1;i<=31;i++){
  const q={position:[0,.1+i/30],direction:[0,1]};
  g.advance(p,q,(3+i)/30,1/30);
  const foot=g.snapshot().feet[name];
  if(i<=30)assert.deepEqual(foot.anchor,landed.anchor,'A braking step ran out of reach before the exchange');
  else assert.ok(!foot.stance&&!foot.earlyLift);
  p=q;
 }
}

// A moving approach can be interrupted with a hind paw still rising.
// Finish that swing on the spot, then spend the remaining travel to
// its source contact. A second lift in that interval loses the exchange.
{
 const name='hindlimb-right',g=feature.createGroundedWalk(coordinated);
 let p={position:[0,.1],direction:[0,1]};
 g.advance(initial,p,.1,.1);
 const before=g.snapshot(),step=before.feet[name].step;
 assert.ok(step&&step.until>before.rearTime);
 g.advance(p,p,.1,1);
 const landed=g.snapshot();
 assert.equal(landed.rearTime,before.rearTime);
 assert.ok(landed.feet[name].stance);
 for(let i=1;i<=24;i++){
  const q={position:[0,.1+i/30],direction:[0,1]};
  g.advance(p,q,(3+i)/30,1/30);
  const state=g.snapshot();
  assert.ok(state.rearTime<=step.until+1e-10);
  assert.deepEqual(state.feet[name].anchor,landed.feet[name].anchor,'Hind paw stepped twice before its source contact');
  assert.ok(g.frame(baseFrame((3+i)/30,q)).grounding.feet[name].residual<1e-7);
  p=q;
 }
}
