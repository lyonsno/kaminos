// kaminos-test: node
import assert from 'node:assert/strict';
import {lampVector,validateStudy,validateChoice} from '../grist-light.mjs';
import definition from '../experiments/grist-light.experiment.mjs';

const sha256='a'.repeat(64), depth={url:'/depth',sha256};
const sample={id:'wet',label:'Wet',url:'/wet',sha256,size:128,job:'job1',note:'One surface'};
const dry={...sample,id:'dry',url:'/dry',sha256:'b'.repeat(64)};
const study={schema:'kaminos.grist-light.v1',a:'dry',b:'wet',depth,samples:[dry,sample]};
validateStudy(study);
for(const change of [{b:'unknown'},{depth:{}},{samples:[sample,sample]},{samples:[dry,{...sample,sha256:dry.sha256}]}]){
 assert.throws(()=>validateStudy({...study,...change}));
}
const model={levels:[{width:128,height:128}],provenance:{job:'job1',study:'wet',directDepth:sha256},source:{sha256}};
assert.equal(validateChoice(sample,model,depth),true);
for(const change of [{levels:[{width:256,height:256}]},{source:dry},{provenance:{...model.provenance,job:'stale'}},{provenance:{...model.provenance,directDepth:dry.sha256}}]){
 assert.throws(()=>validateChoice(sample,{...model,...change},depth));
}
for(const a of [-20,-6,0,6,20]){
 const [x,y,z]=lampVector(a);
 assert.ok(Math.abs(Math.hypot(x,y,z)-1)<1e-7 && y===.3);
 assert.ok(Math.abs((Math.atan2(-x,z)-Math.asin(.5/Math.sqrt(.91)))*180/Math.PI-a)<1e-6);
}
for(const a of [NaN,21,-21,'0'])assert.throws(()=>lampVector(a));
const profile={cell:[42,25],angles:Array.from({length:21},(_,i)=>i*2-20),trace:Array(21).fill(.12),fit:Array(21).fill(.014),taught:Array(5).fill(.11)};
const withGrain=grain=>validateChoice(sample,{...model,provenance:{...model.provenance,grain}},depth);
assert.equal(withGrain(profile),true);
for(const invalid of [{cell:[41,24]},{angles:[0]},{trace:[0]},{fit:Array(21).fill(NaN)},{taught:[1,1]}]){
 assert.throws(()=>withGrain({...profile,...invalid}),/profile/);
}
// Reject invalid display settings before touching the model server or scene.
for(const inputs of [{repeats:0},{repeats:NaN},{repeats:'2'},{relief:-1},{relief:Infinity},{mapping:'stale'}]){
 await assert.rejects(definition.create({inputs:{...inputs,catalog:'invalid:'}}),/Grist (repeats|relief|mapping)/);
}
