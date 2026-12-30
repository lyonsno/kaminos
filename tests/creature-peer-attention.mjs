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
const scene=new THREE.Scene(),placement=new THREE.Group(),group=new THREE.Group(),bones=new Map();scene.add(placement);placement.add(group);
for(const [i,name]of names.entries()){
 const bone=new THREE.Bone();bone.name=name;
 const matrix=new THREE.Matrix4().set(...at(points[i]).flat());
 if(parents[i])matrix.premultiply(new THREE.Matrix4().set(...at(points[names.indexOf(parents[i])]).flat()).invert());
 matrix.decompose(bone.position,bone.quaternion,bone.scale);(parents[i]?bones.get(parents[i]):group).add(bone);bones.set(name,bone);
}
scene.updateMatrixWorld(true);
const base=new Map([...bones].map(([n,b])=>[n,b.matrix.clone()]));
let point=[.6,.5,-2.8],visible=true;
const attention=createCreatureAttention({THREE,rigFrame,profile:{forward:[0,1,0],up:[0,0,1]},interests:()=>creatureInterests({selfId:'amber',peers:[{id:'amber'},{id:'ochre',point,radius:.25,sensed:visible}]}),options:{idleScan:false}});
const engagement=createEngagement();
function step(time){
 for(const [name,matrix]of base)matrix.decompose(bones.get(name).position,bones.get(name).quaternion,bones.get(name).scale);
 scene.updateMatrixWorld(true);attention.modify({bones,group,time,placement});
 const a=attention.read();
 const intent=engagement.update({time,position:[0,0,-1.8],route:{velocity:[0,-1],radius:.25},observed:a.perceived,focus:a.focus});
 attention.setEngagement(intent.watch?.id??null);return {attention:a,intent};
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
visible=false;point=[100,100,100];state=step(.6);
assert.equal(state.attention.perceived.length,0);
assert.equal(state.intent.watch.remembered,true);
assert.ok(Math.abs(state.intent.watch.point[0])<2,'Hidden peer transform must not enter encounter memory');
state=step(2);assert.equal(state.intent.speedScale,1);assert.equal(state.intent.watch,null);
attention.dispose();
console.log('Actual perception supplies peer identity and extent; production gaze watches crossing and hidden transforms stay out of engagement');

assert.deepEqual(creatureInterests({selfId:'amber',peers:[{id:'amber'},{id:'gone',mounted:false}]}),[]);
assert.throws(()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point:[0,0,NaN],radius:.25}]}),/world point/);
assert.throws(()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point:[0,0,0],radius:.25},{id:'ochre',point:[0,0,0],radius:.25}]}),/unique/);
