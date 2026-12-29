// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createLivingScene} from '../experiments/creature-motion/living-scene.experiment.mjs';
import {readWanderPath} from '../experiments/creature-motion/wander-motion.mjs';
class Element{constructor(){this.children=[];this.style={};}append(...nodes){this.children.push(...nodes);}prepend(...nodes){this.children.unshift(...nodes);}setAttribute(){}remove(){}}
const scene=new THREE.Scene(),callbacks=new Set(),document={createElement:()=>new Element(),getElementById:()=>null};
const host={controls:{document},scene:{refreshPresentation(){},async open(){const owned=[],stops=[];return {async attach(root){scene.add(root);owned.push(root);return{id:root.uuid,root};},onFrame(fn){callbacks.add(fn);const stop=()=>callbacks.delete(fn);stops.push(stop);return stop;},redraw(){},readView:()=>({}),setView(){},async dispose(){stops.forEach(f=>f());owned.forEach(r=>r.removeFromParent());}};}}};
const I=[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],bones=[{name:'pelvis',parent:null,restMatrix:I,tail:[0,1,0]},{name:'spine-chest',parent:'pelvis',restMatrix:I.map((r,i)=>r.map((v,j)=>i===2&&j===3?1:v)),tail:[0,1,1]}];
const data={manifest:{bones,channels:['fixed','pelvis','spine-chest'],vertices:3,triangles:1},rest:new Float32Array([0,0,0,1,0,0,0,1,0]),triangles:new Uint32Array([0,1,2]),weights:new Float32Array([0,1,0,0,1,0,0,1,0]),frame:{canonicalWorldToSourceNormalized:I,bones},motion:{frames:3,joints:2,skeleton:{fps:30,jointNames:['pelvis','spine-chest'],parents:[-1,0]},positions:[0,.2,0,0,.2,1,0,.2,.01,0,.2,1.01,0,.2,.02,0,.2,1.02],localRotations:Array.from({length:6},()=>[1,0,0,0]).flat()},source:{motionSha256:'a'.repeat(64),frameSha256:'b'.repeat(64),caseSha256:'c'.repeat(64)}};
const recipe={encounters:{response:'physical',avoidance:false},actors:[{id:'a',label:'A',creature:{action:'wander',play:false,blend_frames:0,transform:{position:[0,0,0],quaternion:[0,0,0,1],scale:[1,1,1]}}},{id:'b',label:'B',creature:{action:'wander',play:false,blend_frames:0,transform:{position:[.7,0,0],quaternion:[0,0,0,1],scale:[1,1,1]}}}]};
const room=await createLivingScene({host,inputs:recipe},{loadSources:async()=>data});
try{
 const initial=room.read();await room.operations.advance({seconds:1/30});const stepped=room.read();
 assert.equal(stepped.encounters.physics.backend,'cannon-es-cpu');assert.ok(stepped.encounters.physics.steps>=4,'The complete interval must be physically resolved');
 assert.equal(stepped.encounters.physics.bodies,2,'Both actors must share one physical world');
 assert.ok(stepped.encounters.physics.contacts.length);
 assert.ok(stepped.actors.every((a,i)=>a.state.transform.position.some((x,j)=>x!==initial.actors[i].state.transform.position[j])),'Both accepted roots must be presented');
 for(const id of ['a','b'])await room.operations.actor({id,operation:'play'});
 assert.equal(callbacks.size,1,'Coupled bodies need one shared clock subscription');
 for(const cb of [...callbacks])cb({deltaSeconds:1/30,timestampMs:300});
 assert.ok(room.read().encounters.physics.steps>=4);
 assert.equal(room.read().encounters.physics.bodies,2);
 for(const id of ['a','b'])await room.operations.actor({id,operation:'pause'});assert.equal(callbacks.size,0);
 const saved=room.read().recipe;assert.equal(saved.encounters.response,'physical');
 await room.dispose();const reopened=await createLivingScene({host,inputs:saved},{loadSources:async()=>data});
 assert.deepEqual(reopened.read().actors.map(a=>a.state.action.motion.path.position),saved.actors.map(a=>readWanderPath(a.creature.wander.motion.path).position));
 await reopened.operations.contactBodies({visible:true});await reopened.dispose();
}finally{await room.dispose();}
assert.equal(callbacks.size,0);assert.equal(scene.children.length,0);
console.log('Actual scene batches root response, exact advance, clocks, pause and saved physical route');

// Engine supports must agree with the presented articulation, including while
// the root motor is accelerating below requested speed and beside an obstacle.
const articulated=structuredClone(data);articulated.motion.positions[9]=1;
// These regressions ask about a prescribed moving support, independently of
// autonomous goal choice. Retain an explicit forward destination in the setup.
const straightJourney={wander:{area:{position:[0,0,0],quaternion:[0,0,0,1],scale:[10,1,10]},motion:{schema:'kaminos.creature-wander-motion.v1',sourceKey:data.source.motionSha256+':'+data.source.frameSha256,elapsed:0,heldFrame:null,contactRate:1,travel:'source',path:{schema:'kaminos.creature-wander-locomotion.v1',area:{center:[0,0],radii:[10,10],yaw:0},position:[0,0],direction:[0,1],goal:[0,5],destination:[0,5],rng:1,distance:0,segments:0,zoneId:null,bodyLength:1,referenceSpeed:.3}}}};
const supportFactory=()=>{let palette;return {
 update(m){palette=m;},flush(){},dispose(){},read:()=>({backend:'instrumented-support'}),
 movementCores(m=palette){const p=new THREE.Vector3(0,0,1).applyMatrix4(new THREE.Matrix4().fromArray(m[2])).toArray();return [{a:p,b:[...p],radius:.1}];}
};};
for(const blocked of [false,true]){
 const a={id:'a',label:'A',creature:{...recipe.actors[0].creature,...straightJourney,deformation:'gpu'}};
 const b={id:'b',label:'Blocker',creature:{...recipe.actors[0].creature,action:'preview',deformation:'gpu',transform:{position:[1.15,0,0],quaternion:[0,0,0,1],scale:[1,1,1]}}};
 const probe=await createLivingScene({host,inputs:{encounters:recipe.encounters,actors:blocked?[a,b]:[a]}},{loadSources:async input=>input.label==='Blocker'?data:articulated,loadGpuDeformer:async()=>supportFactory});
 try{
  await probe.operations.advance({seconds:1/30});
  const state=probe.read(),body=await probe.operations.actor({id:'a',operation:'encounterBody'}),shapes=state.encounters.physics.shapes.filter(s=>s.id==='a');
  assert.equal(shapes.length,body.movementCores.length);
  for(let i=0;i<shapes.length;i++)assert.ok(Math.hypot(...shapes[i].position.map((x,j)=>x-body.movementCores[i].a[j]))<1e-7,'PHYSICAL-01: solved support differs from the presented articulation');
  if(blocked){
   const obstacle=await probe.operations.actor({id:'b',operation:'encounterBody'});
   assert.ok(state.encounters.physics.contacts.length,'Articulated motion must actually contact the obstacle');
   const distance=Math.hypot(...body.movementCores[0].a.map((x,j)=>x-obstacle.movementCores[0].a[j]));assert.ok(distance>.19,`Displayed support must stay outside the obstacle (${distance})`);
  }
 }finally{await probe.dispose();}
}

// A clip's stationary interval is not failed travel. It must remain able to
// reach its later moving frames, even when physical feedback controls gait.
const plateau=structuredClone(data),z=[0,.01,.01,.01,.02,.03];
plateau.motion.frames=z.length;plateau.motion.positions=z.flatMap(value=>[0,.2,value,0,.2,value+1]);
plateau.motion.localRotations=Array.from({length:z.length*2},()=>[1,0,0,0]).flat();
const plateauRoom=await createLivingScene({host,inputs:{encounters:recipe.encounters,actors:[{...recipe.actors[0],creature:{...recipe.actors[0].creature,...straightJourney}}]}},{loadSources:async()=>plateau});
try{
 for(let i=0;i<12;i++){await plateauRoom.operations.advance({seconds:1/30});assert.equal(plateauRoom.read().encounters.physics.contacts.length,0);}
 assert.ok(plateauRoom.read().actors[0].state.action.motion.elapsed>3/30,'PHYSICAL-03: unobstructed motion must advance beyond its stationary source interval');
}finally{await plateauRoom.dispose();}

const blockedRoomInputs={encounters:recipe.encounters,actors:[
 {id:'a',label:'A',creature:{...recipe.actors[0].creature,...straightJourney,deformation:'gpu'}},
 {id:'b',label:'B',creature:{...recipe.actors[0].creature,action:'preview',deformation:'gpu',transform:{position:[0,0,.2],quaternion:[0,0,0,1],scale:[1,1,1]}}}
]};
const blockedRoom=await createLivingScene({host,inputs:blockedRoomInputs},{loadSources:async()=>data,loadGpuDeformer:async()=>supportFactory});
try{
 let contacts=0;
 for(let i=0;i<3;i++){await blockedRoom.operations.advance({seconds:1/30});contacts+=blockedRoom.read().encounters.physics.contacts.length;}
 assert.ok(contacts>0,'Blocked control must actually encounter a physical obstacle');
 assert.ok(blockedRoom.read().actors[0].state.action.motion.elapsed<1/30,'Actual obstruction must slow the gait during contact');
}finally{await blockedRoom.dispose();}

// The requested stride enters a nearby goal before the physical body can.
// Do not spend the next destination or its random draw until the body arrives.
for(const blocked of [true,false]){
 const inputs=structuredClone(blockedRoomInputs);
 if(!blocked)inputs.actors.pop();
 const path=inputs.actors[0].creature.wander.motion.path;
 path.goal=[0,.052];path.destination=null;
 const room=await createLivingScene({host,inputs},{loadSources:async()=>data,loadGpuDeformer:async()=>supportFactory});
 try{
  let reached=false,contacts=0;
  for(let i=0;i<8;i++){
   await room.operations.advance({seconds:1/30});
   const state=room.read(),pose=state.actors[0].state.action.motion.path;
   contacts+=state.encounters.physics.contacts.length;
   reached ||= Math.hypot(pose.position[0],pose.position[1]-path.goal[1])<=pose.navigation.arrivalRadius;
   if(!i)assert.ok(!reached,'The first accepted stride must fall short');
   if(!reached){
    assert.equal(pose.segments,0,'A proposed arrival alone cannot choose a new goal');
    assert.deepEqual(pose.target,path.goal);
    assert.equal(state.recipe.actors[0].creature.wander.motion.path.rng,path.rng);
   }
  }
  assert.equal(contacts>0,blocked);
  assert.equal(reached,!blocked);
  assert.equal(room.read().actors[0].state.action.motion.path.segments,blocked?0:1);
 }finally{await room.dispose();}
}

// Repositioning a stationary neighbor into overlap must separate the bodies
// without converting the correction into a launch out of the scene.
for(const parts of [1,10,40]){
 const inputs=structuredClone(blockedRoomInputs);
 inputs.actors[1].creature.transform.position[2]=.13;
 const path=inputs.actors[0].creature.wander.motion.path;
 path.goal=path.destination=[0,0];
 const room=await createLivingScene({host,inputs},{loadSources:async()=>data,loadGpuDeformer:async()=>supportFactory});
 try{
  let contacts=0;
  for(let i=0;i<parts;i++){
   await room.operations.advance({seconds:1/(120*parts)});
   contacts+=room.read().encounters.physics.contacts.length;
  }
  const [x,z]=room.read().actors[0].state.action.motion.path.position;
  assert.ok(contacts>0&&z<0);
  assert.ok(Math.hypot(x,z)<=.07,`Overlap ejected a resting animal to ${x},${z}`);
 }finally{await room.dispose();}
}

// The rest of a delayed update belongs to the next approach after arrival.
async function depart(parts,live){
 const inputs=structuredClone(blockedRoomInputs);
 inputs.actors.pop();
 const path=inputs.actors[0].creature.wander.motion.path;
 path.goal=[0,.052];path.destination=null;
 const room=await createLivingScene({host,inputs},{loadSources:async()=>data,loadGpuDeformer:async()=>supportFactory});
 try{
  if(live)await room.operations.actor({id:'a',operation:'play'});
  for(let i=0;i<parts;i++){
   if(live){
    assert.equal(callbacks.size,1);
    for(const cb of [...callbacks])cb({deltaSeconds:4/parts,timestampMs:(i+1)*4000/parts});
   }else await room.operations.advance({seconds:4/parts});
  }
  const state=room.read();
  assert.ok(state.encounters.physics.steps>=4/parts*120-1e-8,'Physical readback must include the whole host interval');
  return state.actors[0].state.action.motion;
 }finally{await room.dispose();}
}
for(const live of [false,true]){
 const split=await depart(120,live),delayed=await depart(1,live);
 assert.equal(delayed.path.segments,1);
 assert.deepEqual(delayed.path.target,split.path.target);
 assert.ok(split.elapsed>2&&delayed.elapsed>2,'Arrival swallowed the remainder of the physical clock');
 assert.ok(Math.hypot(...delayed.path.position.map((x,i)=>x-split.path.position[i]))<.05,'Delay lost more than the arrival radius of travel');
}
