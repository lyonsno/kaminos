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

// Only Workbench owns the link to the library. Grist persists its actual
// camera together with the last applied settings, even on an orbit alone.
const {connectGristShot}=await import('../grist-light.mjs');
const {makeLibraryView,connectMaterialLibrary}=await import('../material-library-view.mjs');
const {writeOwnerExperimentAddress,readOwnerExperimentAddress}=await import('../owner-experiment-entry.mjs');
const {mock}=await import('node:test');
const origin='http://127.0.0.1:8605',url='http://127.0.0.1:8604/?experiment=grist-light';
const initial={position:[0,1,4],target:[0,1,0],up:[0,1,0],near:.01,far:150,fov:38};
const moved={...initial,position:[1,2,3]};
let change,view=initial;
const scene={onViewChange(fn){change=fn;return ()=>{change=null;};}};
const settings=()=>({a:'dry64',b:'lamp128',side:'a',repeats:8,angle:8,camera:view});
const written=[],sent=[];
mock.timers.enable({apis:['setTimeout']});
try{
 globalThis.location=new URL(url);
 const direct=connectGristShot(scene,settings,v=>written.push(v));
 view=moved;change();mock.timers.runAll();
 assert.deepEqual(written,[settings()]);
 change();direct.dispose();mock.timers.runAll();
 assert.equal(change,null);assert.equal(written.length,1);

 globalThis.location=new URL(makeLibraryView(url,origin,initial,settings()));
 globalThis.window={parent:{postMessage:(data,to)=>sent.push({data,to})}};
 let send;
 function publish(inputs){
  globalThis.location=new URL(writeOwnerExperimentAddress(location.href,{id:'grist-light',inputs}));
  send?.();
 }
 const embedded=connectGristShot(scene,settings,publish);
 assert.equal(sent.length,0,'the experiment must leave messaging to Workbench');
 publish(settings());
 send=connectMaterialLibrary({
  readSetup:()=>readOwnerExperimentAddress(location),readView:()=>view,
  writeView:v=>{view=v;},onChange:()=>{}
 });
 assert.deepEqual(sent[0].data.view,moved,'a stale opening view must not undo an orbit');
 view=initial;change();mock.timers.runAll();
 assert.equal(sent[1].to,origin);
 assert.equal(sent[1].data.experiment,'grist-light');
 assert.deepEqual(sent[1].data.inputs,settings());
 assert.deepEqual(sent[1].data.view,initial);
 change();embedded.dispose();mock.timers.runAll();
 assert.equal(change,null);assert.equal(sent.length,2);
}finally{
 mock.timers.reset();delete globalThis.location;delete globalThis.window;
}
