// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import {createCreatureAttention} from '../experiments/creature-motion/creature-attention.mjs';
import {creatureInterests} from '../experiments/creature-motion/encounter-engagement.mjs';
import {createEngagement} from '../experiments/creature-motion/engagement.mjs';
const names=['pelvis','spine-chest','neck','head','head-end'],parents=[null,'pelvis','spine-chest','neck','head'];
const points=[[0,0,0],[0,.2,-1],[0,.4,-1.4],[0,.5,-1.8],[0,.6,-2]];
const at=p=>[[1,0,0,p[0]],[0,0,1,p[1]],[0,-1,0,p[2]],[0,0,0,1]];
const rigFrame={bones:names.map((name,i)=>({name,parent:parents[i],restMatrix:at(points[i])}))};
function makeRig(){
const scene=new THREE.Scene(),placement=new THREE.Group(),group=new THREE.Group(),bones=new Map();scene.add(placement);placement.add(group);
for(const [i,name]of names.entries()){
 const bone=new THREE.Bone();bone.name=name;
 const matrix=new THREE.Matrix4().set(...at(points[i]).flat());
 if(parents[i])matrix.premultiply(new THREE.Matrix4().set(...at(points[names.indexOf(parents[i])]).flat()).invert());
 matrix.decompose(bone.position,bone.quaternion,bone.scale);(parents[i]?bones.get(parents[i]):group).add(bone);bones.set(name,bone);
}
scene.updateMatrixWorld(true);
const base=new Map([...bones].map(([n,b])=>[n,b.matrix.clone()]));
return {scene,placement,group,bones,base};
}
const {scene,placement,group,bones,base}=makeRig();
const restHeadPosition=new THREE.Vector3().setFromMatrixPosition(bones.get('head').matrixWorld);
const restForward=new THREE.Vector3(0,1,0).transformDirection(bones.get('head').matrixWorld);
let point=[.6,.5,-2.8],visible=true;
const attention=createCreatureAttention({THREE,rigFrame,profile:{forward:[0,1,0],up:[0,0,1]},interests:()=>creatureInterests({selfId:'amber',peers:[{id:'amber'},{id:'ochre',point,radius:.25,sensed:visible}]}),options:{idleScan:false}});
const engagement=createEngagement();
function step(time){
 for(const [name,matrix]of base)matrix.decompose(bones.get(name).position,bones.get(name).quaternion,bones.get(name).scale);
 scene.updateMatrixWorld(true);attention.modify({bones,group,time,placement});
 const a=attention.read();
 const intent=engagement.update({time,position:[0,0,-1.8],route:{velocity:[0,-1],radius:.25},observed:a.perceived,focus:a.focus});
 attention.setEngagement(intent.watch?.id??null,intent.watch);return {attention:a,intent};
}
let state=step(0);
assert.equal(state.attention.perceived[0]?.kind,'creature','Actual perception must carry the observed peer type into encounter engagement');
assert.equal(state.attention.perceived[0].radius,.25);
assert.equal(state.attention.perceived[0].approach,false);
for(let i=1;i<=15;i++){point[0]-=.02;state=step(i/30);}
assert.equal(state.attention.focus?.id,'creature:ochre');
assert.equal(state.intent.phase,'yielding');
assert.equal(state.intent.preserveDestination,true);
const forward=new THREE.Vector3(0,1,0).transformDirection(bones.get('head').matrixWorld);
const toward=new THREE.Vector3(...point).sub(new THREE.Vector3().setFromMatrixPosition(bones.get('head').matrixWorld)).normalize();
assert.ok(forward.dot(toward)>.9,'Production head pose turns toward the observed crossing');
const restToward=new THREE.Vector3(...point).sub(restHeadPosition).normalize();
assert.ok(forward.dot(toward)>restForward.dot(restToward)+.02,'Production gaze improves alignment over the unmodified pose for this target');
visible=false;point=[100,100,100];state=step(.6);
assert.equal(state.attention.perceived.length,0);
assert.equal(state.intent.watch.remembered,true);
assert.ok(Math.abs(state.intent.watch.point[0])<2,'Hidden peer transform must not enter encounter memory');
state=step(2);assert.equal(state.intent.speedScale,1);assert.equal(state.intent.watch,null);
attention.dispose();


assert.deepEqual(creatureInterests({selfId:'amber',peers:[{id:'amber'},{id:'gone',mounted:false}]}),[]);
assert.throws(()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point:[0,0,NaN],radius:.25}]}),/world point/);
assert.throws(()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point:[0,0,0],radius:.25},{id:'ochre',point:[0,0,0],radius:.25}]}),/unique/);

function history(hiddenX,{clear=false,stationary=false}={}){
 const {scene,placement,group,bones,base}=makeRig();let point=[.6,.5,-2.8],visible=true;
 const attention=createCreatureAttention({THREE,rigFrame,profile:{forward:[0,1,0],up:[0,0,1]},interests:()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point,radius:.25,sensed:visible}]}),options:{idleScan:false}});
 const engagement=createEngagement();
 function step(time){
  for(const [name,matrix]of base)matrix.decompose(bones.get(name).position,bones.get(name).quaternion,bones.get(name).scale);
  scene.updateMatrixWorld(true);attention.modify({bones,group,time,placement});const a=attention.read();
  const intent=engagement.update({time,position:[0,0,-1.8],route:{velocity:[0,-1],radius:.25},observed:a.perceived,focus:a.focus});
  attention.setEngagement(intent.watch?.id??null,intent.watch);return {attention:a,intent};
 }
 let state;
 if(stationary){
  point=[0,.5,-2.8];step(0);const prior=step(.1);visible=false;const hidden=step(.2);
  assert.equal(hidden.intent.phase,'yielding');assert.equal(hidden.intent.speedScale,prior.intent.speedScale);
  visible=true;state=step(.3);
  assert.equal(state.attention.perceived[0]?.id,'creature:ochre');
  assert.equal(state.intent.phase,'yielding','Reacquiring the same obstruction must not accelerate the actual perception/engagement connection');
  assert.equal(state.intent.speedScale,prior.intent.speedScale);
  assert.equal(state.intent.reason,'crossing motion unknown');
  assert.equal(state.intent.watch.id,'creature:ochre');attention.dispose();return state;
 }
 if(clear){
  for(let i=0;i<=450;i++){point=[.6-.02*Math.min(i,75),.5,-2.8];state=step(i/30);}
  attention.dispose();return state;
 }
 step(0);step(.1);visible=false;point=[hiddenX,.5,-2.8];step(.2);
 visible=true;point=[.6,.5,-2.8];state=step(.3);
 const reacquired={cause:state.attention.why?.cause,gaze:state.attention.gaze};
 point=[.45,.5,-1.59];state=step(.4);attention.dispose();
 return {reacquired,perceived:state.attention.perceived,intent:state.intent};
}
assert.deepEqual(history(.6),history(1.1),'Different hidden transforms with identical observed history cannot change later cause, pose, perception or pace');
const clear=history(0,{clear:true});
assert.equal(clear.intent.speedScale,1);
assert.equal(clear.intent.watch,null,'The crossing commitment must release after safe passage');
assert.ok(clear.attention.perceived.some(x=>x.id==='creature:ochre'),'The cleared peer remains in actual view');
assert.notEqual(clear.attention.focus?.id,'creature:ochre','Ordinary familiarity can release a still-visible, safely clear peer');
assert.ok(clear.attention.weight<.1,'The actual head modifier settles after the encounter releases');
history(0,{stationary:true});
console.log('Production perception and gaze distinguish observed history, retain short memory, and release a cleared crossing');
