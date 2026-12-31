// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from '../lib/three.core.js';
import {createCreatureAttention} from '../experiments/creature-motion/creature-attention.mjs';
import {createEngagement} from '../experiments/creature-motion/engagement.mjs';
import {creatureInterests} from '../experiments/creature-motion/encounter-engagement.mjs';
const names=['pelvis','spine-chest','neck','head','head-end'],parents=[null,'pelvis','spine-chest','neck','head'];
const points=[[0,0,0],[0,.2,-1],[0,.4,-1.4],[0,.5,-1.8],[0,.6,-2]];
const at=p=>[[1,0,0,p[0]],[0,0,1,p[1]],[0,-1,0,p[2]],[0,0,0,1]];
function fixture({feedback=true}={}){
 const scene=new THREE.Scene(),placement=new THREE.Group(),group=new THREE.Group(),bones=new Map();scene.add(placement);placement.add(group);
 for(const [i,name]of names.entries()){
  const bone=new THREE.Bone();bone.name=name;const matrix=new THREE.Matrix4().set(...at(points[i]).flat());
  if(parents[i])matrix.premultiply(new THREE.Matrix4().set(...at(points[names.indexOf(parents[i])]).flat()).invert());
  matrix.decompose(bone.position,bone.quaternion,bone.scale);(parents[i]?bones.get(parents[i]):group).add(bone);bones.set(name,bone);
 }
 scene.updateMatrixWorld(true);const base=new Map([...bones].map(([name,bone])=>[name,bone.matrix.clone()]));
 let point=[0,.5,-2.8],visible=true,motionGap=false;
 const attention=createCreatureAttention({THREE,rigFrame:{bones:names.map((name,i)=>({name,parent:parents[i],restMatrix:at(points[i])}))},profile:{forward:[0,1,0],up:[0,0,1]},interests:()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point,radius:.25,sensed:visible}]}).map(p=>({...p,motionGap})),options:{idleScan:false}});
 const engagement=createEngagement();
 function step(time,{observationTime=time,next=point,sensed=true,gap=false,clear=false,attentionOnly=false}={}){
  point=next;visible=sensed;motionGap=gap;
  if(clear)attention.setEngagement(null);
  for(const [name,matrix]of base)matrix.decompose(bones.get(name).position,bones.get(name).quaternion,bones.get(name).scale);
  scene.updateMatrixWorld(true);attention.modify({bones,group,time,observationTime,placement});const a=attention.read();
  if(attentionOnly)return {attention:a};
  const intent=engagement.update({time,position:[0,0,-1.8],route:{time:observationTime,velocity:[0,-1],radius:.25},observed:a.perceived,focus:a.focus});
  if(feedback)attention.setEngagement(intent.watch?.id??null,intent.watch);
  return {attention:a,intent};
 }
 return {step,attention,engagement,dispose:()=>attention.dispose()};
}
function expiredHistory({extra=false,clear=false,poseHeld=false}={}){
 const f=fixture();let state;const trace=[];
 for(let i=0;i<=640;i++)state=f.step(i/64);
 for(let i=1;i<=51;i++)state=f.step(10+i/64,{sensed:false});
 assert.equal(state.intent.watch.id,'creature:ochre');
 if(extra)f.step(poseHeld?10+51/64+.0001:10+51.5/64,{observationTime:10+51.5/64,sensed:false});
 for(let i=52;i<=84;i++){
  state=f.step(poseHeld?10+51/64+(i-51)/6400:10+i/64,{observationTime:10+i/64,next:[.8,.5,-2.8],clear:clear&&i===52});
  if(i===52||i===84)trace.push(state);
 }
 for(let i=85;i<=115;i++)f.step(poseHeld?10+51/64+(i-51)/6400:10+i/64,{observationTime:10+i/64,sensed:false});
 state=f.step(poseHeld?10+51/64+65/6400:10+116/64,{observationTime:10+116/64,next:[.45,.5,-1.59]});trace.push(state);
 state=f.step(poseHeld?10+51/64+66/6400:10+117/64,{observationTime:10+117/64,next:[.43,.5,-1.59]});trace.push(state);f.dispose();return trace;
}
const comparison=state=>({focus:state.attention.focus,gaze:state.attention.gaze,perceived:state.attention.perceived.map(x=>x.id),pace:state.intent.speedScale});
test('An expired watch cannot renew a familiar peer before engagement processes its return',()=>{
 const normal=expiredHistory(),control=expiredHistory({clear:true});
 assert.equal(normal[0].attention.focus,null,'First post-expiry perception must not be scored by the old encounter watch');
 assert.deepEqual(normal.map(comparison),control.map(comparison),'Clearing only the prior ID before modify must not change actual gaze, later perception or pace');
 const extra=expiredHistory({extra:true});
 assert.equal(extra[0].attention.focus,null);
 assert.equal(normal.at(-1).intent.speedScale,extra.at(-1).intent.speedScale);
});
test('Physical observation age expires feedback while the pose clock barely advances',()=>{
 const states=expiredHistory({poseHeld:true});
 assert.equal(states[0].attention.focus,null);
 assert.equal(states[0].intent.watch,null);
});
test('An edited familiar peer replaces the old projected trajectory on the first actual return',()=>{
 const f=fixture({feedback:false});let state;
 for(let i=0;i<=700;i++)state=f.step(i/64,{next:[.1*Math.sin(i/80),.5,-2.8]});
 const familiar=state.attention.familiarity['creature:ochre'],weight=state.attention.weight;
 const edited=[-.5,.5,-2.5];state=f.step(701/64,{next:edited,gap:true});
 assert.deepEqual(state.attention.focus?.point,edited,'A currently perceived edit must replace stale pursuit, even after familiarity');
 assert.ok(state.attention.familiarity['creature:ochre']>=familiar,'Relocation is fresh stationary evidence, not a movement novelty impulse');
 assert.ok(state.attention.weight>=weight-1e-12,'An observed edit does not drop an already held look');
 assert.notEqual(state.attention.why?.cause,'moved');
 assert.ok(state.attention.perceived.some(p=>p.motionGap));
 state=f.step(702/64,{sensed:false});
 assert.deepEqual(state.attention.focus?.point,edited,'A gap-marked edit cannot carry the previous velocity into memory');f.dispose();
});
test('Explicit observation resumption drops preview time and motion but retains familiarity',()=>{
 const f=fixture();let state;
 for(let i=0;i<=640;i++)state=f.step(i/64);
 const learned=state.attention.familiarity['creature:ochre'];
 assert.throws(()=>f.step(11,{observationTime:2}),/observationTime.*monotone/);
 assert.equal(typeof f.attention.resumeObservations,'function','The walking owner needs an explicit preview-to-room observation boundary');
 f.attention.resumeObservations();
 f.engagement.reset();
 assert.equal(f.attention.read().focus,null);
 assert.equal(f.attention.read().perceived.length,0);
 assert.equal(f.attention.read().familiarity['creature:ochre'],learned);
 state=f.step(11,{observationTime:2,next:[.8,.5,-2.8],sensed:false});
 assert.equal(state.attention.focus,null);f.dispose();
});
test('A long missed interval expires ordinary pursuit before the first returning pose',()=>{
 const f=fixture({feedback:false});let state;
 for(let i=0;i<=700;i++)state=f.step(i/64,{next:[.1*Math.sin(i/80),.5,-2.8]});
 state=f.step(701/64,{observationTime:14,next:[.8,.5,-2.8],sensed:false,gap:true});
 assert.equal(state.attention.focus,null,'Missing physical seconds must expire memory before any pose-clock continuation');f.dispose();
});
test('A short valid watch survives loss of sight and a room pause does not age it',()=>{
 const f=fixture();let state;
 for(let i=0;i<=640;i++)state=f.step(i/64);
 const before=state;
 state=f.step(10.125,{sensed:false});
 assert.equal(state.intent.watch.observedAt,10);
 assert.equal(state.intent.watch.expiresAt,10.8);
 assert.equal(state.attention.focus.id,'creature:ochre');
 state=f.step(20,{observationTime:10.125,sensed:false});
 assert.equal(state.intent.speedScale,before.intent.speedScale);
 assert.equal(state.attention.focus.id,'creature:ochre');
 state=f.step(20.01,{observationTime:10.25,next:[.1,.5,-2.8]});
 assert.equal(state.attention.focus.id,'creature:ochre');
 assert.deepEqual(state.attention.focus.point,[.1,.5,-2.8]);f.dispose();
});
test('Expired feedback does not suppress an independently novel first return',()=>{
 const f=fixture();f.step(0);
 f.step(.1,{sensed:false});
 const state=f.step(.2,{observationTime:3,next:[.2,.5,-2.8],gap:true});
 assert.equal(state.attention.focus?.id,'creature:ochre');
 assert.deepEqual(state.attention.focus.point,[.2,.5,-2.8]);f.dispose();
});
test('A malformed watch cannot replace the current valid request',()=>{
 const f=fixture();let state;
 for(let i=0;i<=640;i++)state=f.step(i/64);
 assert.throws(()=>f.attention.setEngagement('creature:ochre',{id:'other',observedAt:10,expiresAt:11}),/matching identity/);
 assert.throws(()=>f.attention.setEngagement('creature:ochre',{id:'creature:ochre',observedAt:10,expiresAt:Infinity}),/finite observation lifetime/);
 state=f.step(10.1,{next:[.1,.5,-2.8]});
 assert.equal(state.attention.focus.id,'creature:ochre');f.dispose();
});
test('A gap-marked return cannot re-anchor an already expired familiar look',()=>{
 const f=fixture();let state;
 for(let i=0;i<=640;i++)state=f.step(i/64);
 state=f.step(10.01,{observationTime:14,next:[.8,.5,-2.8],gap:true});
 assert.equal(state.attention.focus,null,'Expiry wins over re-anchoring a familiar peer after missed physical time');
 assert.equal(state.intent.watch,null);f.dispose();
});
test('The exact 30Hz watch deadline expires before returning perception is scored',()=>{
 function history(clear=false){
  const f=fixture();let state;
  for(let i=0;i<=224;i++)state=f.step(i/30);
  for(let i=1;i<=23;i++)f.step((224+i)/30,{sensed:false});
  const result=[];
  for(let i=24;i<=40;i++){
   state=f.step((224+i)/30,{next:[.8,.5,-2.8],clear:clear&&i===24});
   if(i===24||i===40)result.push(state);
  }
  for(let i=41;i<=52;i++)f.step((224+i)/30,{sensed:false});
  for(const [i,x]of [[53,.45],[54,.4]])result.push(f.step((224+i)/30,{next:[x,.5,-1.59]}));
  f.dispose();return result;
 }
 const normal=history(),control=history(true);
 assert.equal(normal[0].attention.focus,null,'The exact added deadline must agree with encounter expiry');
 assert.deepEqual(normal.map(comparison),control.map(comparison));
 assert.equal(normal.at(-1).intent.speedScale,1);
});
function familiarPursuit(f){
 let state;for(let i=0;i<=700;i++)state=f.step(i/64,{next:[.1*Math.sin(i/80),.5,-2.8]});
 assert.ok(state.attention.familiarity['creature:ochre']>.85);
 return state;
}
test('Repeated missed-step corrections cannot renew a familiar pursuit deadline',()=>{
 const f=fixture(),before=familiarPursuit(f),deadline=before.attention.focus.expiresAt;
 let state=f.step(700/64+1,{next:[.8,.5,-2.8],gap:true});
 assert.equal(state.intent.watch,null);
 assert.deepEqual(state.attention.focus?.point,[.8,.5,-2.8]);
 assert.ok(state.attention.focus.expiresAt<=deadline,'Correcting the current bearing cannot restart its old pursuit lifetime');
 state=f.step(700/64+2,{next:[.8,.5,-2.8],gap:true});
 assert.equal(state.attention.focus,null,'A second missed interval cannot keep the familiar stationary peer alive');f.dispose();
});
test('Ordinary sight-break reacquisition replaces a phantom trajectory without renewing it',()=>{
 const f=fixture({feedback:false}),before=familiarPursuit(f),deadline=before.attention.focus.expiresAt;
 f.step(701/64,{sensed:false});
 const actual=[-.5,.5,-2.5];let state=f.step(702/64,{next:actual});
 assert.deepEqual(state.attention.perceived[0].point,actual);
 assert.deepEqual(state.attention.focus?.point,actual,'A fresh perceived point must replace pre-loss extrapolation even without motionGap');
 assert.ok(state.attention.focus.expiresAt<=deadline);
 state=f.step(703/64,{sensed:false});assert.deepEqual(state.attention.focus?.point,actual);
 f.dispose();
});
test('Invalid pose time is rejected before either attention clock advances',()=>{
 const f=fixture({feedback:false});f.step(0);const before=f.attention.read();
 assert.throws(()=>f.step(NaN,{observationTime:1,attentionOnly:true}),/time.*finite/i);
 assert.deepEqual(f.attention.read(),before);
 assert.doesNotThrow(()=>f.step(.1));
 assert.ok(Number.isFinite(f.attention.read().weight));f.dispose();
});
test('A dated watch requires a nonempty string identity before replacing valid feedback',()=>{
 const f=fixture();for(let i=0;i<=640;i++)f.step(i/64);
 for(const id of [null,undefined,'',3])assert.throws(()=>f.attention.setEngagement(id,{id,observedAt:10,expiresAt:11}),/matching identity/);
 const state=f.step(10.1,{next:[.1,.5,-2.8]});assert.equal(state.attention.focus.id,'creature:ochre');f.dispose();
});
