// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
async function bench(){
 const module=new URL('../paint-bench.mjs',import.meta.url);
 assert.ok(existsSync(module),'Paint has no working panel history');
 const {paintHistory,blueStudy}=await import(module);
 const store=new Map();
 const storage={get length(){return store.size;},key:i=>[...store.keys()][i],getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
 return {history:paintHistory(storage),reload:()=>paintHistory(storage),storage,blueStudy};
}
const hand='enamel-hand-peel',trained='coating-field-live';
test('last view, prior tear and authored openings are independent even without a new pull',async()=>{
 const {history,reload}=await bench();
 const tear=history.save(hand,{damage:{bonds:'01',tears:'10',removed:'11'},view:{fov:38}});
 const fit=history.save(trained,{mode:'compare',load:.4,key:32,viewPair:[1,2]});
 assert.deepEqual(reload().last(),fit);
 assert.deepEqual(reload().hand(),tear);
 const fresh=history.save(hand,{view:{fov:43}});
 assert.notEqual(fresh.key,tear.key);
 assert.deepEqual(reload().read(tear.key),tear);
 assert.equal(reload().all().length,3);
 history.save(hand,{...tear.inputs,view:{fov:32}},tear.key);
 assert.equal(reload().last().inputs.view.fov,32);
 assert.deepEqual(reload().last().inputs.damage,tear.inputs.damage);
 assert.deepEqual(reload().read(fresh.key),fresh);
 assert.throws(()=>history.save(trained,{},tear.key),/different study/);
 assert.throws(()=>history.read(crypto.randomUUID()),/unavailable/);
});
test('failed save cannot discard the last recoverable working panel',async()=>{
 const {history,storage}=await bench();
 const first=history.save(hand,{view:1});
 storage.setItem=()=>{throw Error('storage full');};
 assert.throws(()=>history.save(trained,{}),/storage full/);
 assert.deepEqual(history.last(),first);
});
test('scored observation pins both revisions without carrying the tear to the visiting renderer',async()=>{
 const {history,blueStudy}=await bench();
 const panel=history.save(hand,{damage:'private-work'});
 const home='b'.repeat(40);
 const url=new URL(blueStudy({commit:home,dirty:false},panel.key));
 assert.match(url.pathname,/^\/@[0-9a-f]{40}$/);
 assert.equal(url.searchParams.get('experiment'),'spray-fit');
 const s=JSON.parse(url.searchParams.get('experiment_inputs'));
 assert.deepEqual([s.finish,s.mode,s.azimuth,s.elevation],['blue','teacher',18,39]);
 assert.equal(s.view.up[2],.3072985448566309);
 assert.equal(new URLSearchParams(url.hash.slice(1)).get('paint_home'),home);
 assert.equal(new URLSearchParams(url.hash.slice(1)).get('paint_panel'),panel.key);
 assert.ok(!url.href.includes('private-work'));
 for(const source of [{dirty:true,commit:home},{commit:'main',dirty:false},{}])
  assert.throws(()=>blueStudy(source,panel.key),/clean revision/);
});
test('a stale tab closing cannot roll back the tear or change the last view, and divergent edits get separate panels',async()=>{
 const {history,reload}=await bench();
 const first=history.save(hand,{removed:22});
 const older=reload();older.read(first.key);
 const advanced=history.save(hand,{removed:40},first.key);
 const comparison=history.save(trained,{mode:'compare'});
 older.all(); // refreshing the chooser does not refresh a mounted specimen
 older.save(hand,{removed:22},first.key);
 assert.deepEqual(reload().read(first.key),advanced);
 assert.deepEqual(reload().last(),comparison);
 assert.equal(reload().all().length,2);
 const fork=older.save(hand,{removed:37},first.key);
 assert.notEqual(fork.key,first.key);
 assert.deepEqual(reload().read(first.key),advanced);
 assert.equal(reload().read(fork.key).inputs.removed,37);
});

// Each instance shares storage but has its own page, orbit and session history.
async function twoTabs(run){
 const {storage,reload}=await bench();
 const {installPaintBench}=await import('../paint-bench.mjs');
 const globals={window:globalThis.window,Option:globalThis.Option,fetch:globalThis.fetch,location:globalThis.location};
 let visit;
 globalThis.Option=class{};
 globalThis.fetch=async()=>({ok:true,json:async()=>({source:{commit:'a'.repeat(40),dirty:false}})});
 globalThis.location={assign:url=>{visit=new URL(url);}};
 function tab(){
  const element={addEventListener(){},setAttribute(){},removeAttribute(){},append(){},replaceChildren(){},querySelector(){return this;}};
  const events={};
  const page=globalThis.window={localStorage:storage,addEventListener(type,f){events[type]=f;},
   history:{state:{other:1},replaceState(next){this.state=next;}}};
  let study,inputs;
  const lab=installPaintBench({document:{createElement:()=>element,defaultView:page},
   controls:{addEventListener(type,f){events[type]=f;}},root:{prepend(){}},
   open:(id,setup,context)=>{
    if(study)lab.beforeClose(study);
    inputs=structuredClone(setup);
    study={id,snapshotInputs:()=>inputs};
    lab.mounted(study,context);
    // The normal owner onChange only runs when opening or editing the study.
    page.history.state.paintPanel=lab.panel();
   }});
  return {go:action=>lab.navigate(action),key:lab.panel,read:()=>inputs,
   work:delta=>{Object.assign(inputs,delta);lab.changed(study.id);},
   orbit:view=>{inputs.view=view;events.end();},exit:events.pagehide,show:()=>events.pageshow?.({persisted:true}),entry:()=>page.history.state};
 }
 try{await run(tab,reload,()=>new URLSearchParams(visit.hash.slice(1)).get('paint_panel'));}
 finally{for(const [k,v] of Object.entries(globals))if(v===undefined)delete globalThis[k];else globalThis[k]=v;}
}

test('a comparison returns to its interrupted tear even after reload and a fresh sheet in another tab',()=>twoTabs(async(tab,reload,visited)=>{
 const a=tab(),b=tab();
 await a.go('peel');
 const tear=a.key(),worked={damage:'torn',view:23};
 a.work(worked);
 await a.go('compare');
 const comparison=a.key();
 await b.go('peel');
 assert.equal(reload().last().key,b.key());
 await a.go('blue');
 assert.equal(visited(),tear);
 const restored=tab();
 await restored.go(comparison);
 await restored.go('blue');
 assert.equal(visited(),tear);
 await restored.go('return');
 assert.equal(restored.key(),tear);
 assert.deepEqual(restored.read(),worked);
 await b.go('blue');
 assert.equal(visited(),b.key());
}));

test('exiting an unchanged tab leaves another panel current, reopening it deliberately takes the bench',()=>twoTabs(async(tab,reload)=>{
 const a=tab(),b=tab();
 await a.go('peel');
 a.work({removed:2});
 await b.go('peel');
 b.work({removed:40});
 a.exit();
 assert.equal(reload().last().key,b.key());
 await b.go('compare');
 a.exit();
 assert.equal(reload().last().key,b.key());
 const c=tab();
 await c.go(a.key());
 assert.equal(reload().last().key,a.key());
}));

test('orbit alone can fork a working copy and the tab reload must follow that new key',()=>twoTabs(async(tab,reload)=>{
 const a=tab(),b=tab();
 await a.go('peel');
 a.work({damage:'torn',view:1});
 await b.go(a.key());
 b.orbit(3);
 a.orbit(4);
 assert.notEqual(a.key(),b.key());
 assert.deepEqual(a.entry(),{paintPanel:a.key(),other:1});
 const restored=tab();
 await restored.go(a.entry().paintPanel);
 assert.deepEqual(restored.read(),{damage:'torn',view:4});
 assert.equal(reload().read(b.key()).inputs.view,3);
}));

test('the tear and camera at interruption survive work on that very panel in another tab',()=>twoTabs(async(tab,reload,visited)=>{
 const a=tab(),b=tab();
 await a.go('peel');
 const atCut={removed:22,view:23},later={removed:40,view:9};
 a.work(atCut);
 const cut=a.key();
 await a.go('compare');
 const savedComparison=a.key();
 await b.go(cut);
 b.work(later);
 await a.go('blue');
 const back=tab();
 await back.go(visited());
 assert.deepEqual(back.read(),atCut);
 assert.deepEqual(reload().read(b.key()).inputs,later);
 back.orbit(12);
 assert.deepEqual(reload().read(back.key()).inputs,{removed:22,view:12});
 const fromSaved=tab();
 await fromSaved.go(savedComparison);
 await fromSaved.go('return');
 assert.deepEqual(fromSaved.read(),atCut);
 assert.deepEqual(reload().read(b.key()).inputs,later);
}));

test('a direct blue visit protects even an unchanged view while the original panel advances',()=>twoTabs(async(tab,reload,visited)=>{
 const a=tab(),b=tab();
 await a.go('peel');
 a.work({removed:22,view:23});
 await b.go(a.key());
 b.work({removed:40,view:9});
 await a.go('blue');
 const ticket=visited();
 const c=tab();
 await c.go(ticket);
 c.orbit(18);
 assert.deepEqual(reload().read(ticket).inputs,{removed:22,view:23});
 assert.deepEqual(reload().read(b.key()).inputs,{removed:40,view:9});
 assert.deepEqual(reload().read(c.key()).inputs,{removed:22,view:18});
}));


test('idle orbit updates cannot take the bench back from another sheet or inspection',()=>twoTabs(async(tab,reload)=>{
 const {PerspectiveCamera}=await import('three');
 const {OrbitControls}=await import('three/addons/controls/OrbitControls.js');
 const {orbitCamera}=await import('../scene-navigation.mjs');
 const camera=new PerspectiveCamera(43,1,.01,100);
 const controls=new OrbitControls(camera);
 controls.enableDamping=true;controls.dampingFactor=.06;
 camera.position.set(.20,2.25,1.93);controls.target.set(0,.01,.04);controls.update();
 const snapshot=()=>({position:camera.position.toArray(),up:camera.up.toArray(),target:controls.target.toArray(),fov:camera.fov});
 const a=tab(),b=tab();
 await a.go('peel');
 a.work({removed:22,view:snapshot()});
 orbitCamera(camera,controls.target,controls.target.clone(),.05,.10);controls.update();
 a.orbit(snapshot());
 const original=a.key(),before=reload().read(original);
 for(const next of ['peel','compare']){
  await b.go(next);
  const last=reload().last(),count=reload().all().length;
  for(let n=0;n<60;n++)controls.update();
  a.read().view=snapshot();
  a.exit();
  assert.equal(reload().last().key,last.key);
  assert.equal(reload().all().length,count);
  assert.deepEqual(reload().read(original),before);
 }
 orbitCamera(camera,controls.target,controls.target.clone(),-.02,.03);
 a.orbit(snapshot());
 assert.deepEqual(reload().last().inputs.view,snapshot());
 assert.equal(reload().last().inputs.removed,22);
}));

test('leaving during a fall saves the moving strip at departure, including its next step',()=>twoTabs(async(tab,reload,visited)=>{
 const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
 const {damage,restore}=await import('../experiments/coating-peel/hand-state.mjs');
 const a=tab(),sheet=createSheet();
 await a.go('peel');
 assert.ok(sheet.grab(1248));
 sheet.pull([-.63,.85,-.56]);sheet.release();
 a.work({damage:damage(sheet)});
 // The animator advances between the release event and the next navigation.
 sheet.advance(.103);
 const leaving=damage(sheet);
 assert.ok(leaving.fall);
 a.read().damage=leaving;
 await a.go('blue');
 // A fresh frame or settlement can still arrive before the redirect commits.
 const later=restore(leaving);later.advance(.05);
 a.work({damage:damage(later)});
 a.exit();
 assert.equal(reload().all().length,1,'the outgoing animation created an unsolicited panel');
 assert.equal(reload().last().key,visited());
 assert.equal(a.entry().paintPanel,visited());
 const home=tab();
 await home.go(visited());
 const back=restore(home.read().damage);
 assert.deepEqual(damage(back),leaving);
 for(const elapsed of [.053,4]){
  back.advance(elapsed);sheet.advance(elapsed);
  assert.deepEqual(damage(back),damage(sheet));
 }
 assert.equal(damage(back).fall,null);
 home.work({damage:damage(back)});
 assert.notEqual(home.key(),visited());
 assert.deepEqual(reload().read(visited()).inputs.damage,leaving);
}));

test('a failed or restored departure does not disable later edits',()=>twoTabs(async(tab,reload,visited)=>{
 const a=tab();await a.go('peel');
 const assign=location.assign;
 try{
  location.assign=()=>{throw Error('navigation refused');};
  await assert.rejects(a.go('blue'),/navigation refused/);
 }finally{location.assign=assign;}
 a.work({removed:8});
 assert.equal(reload().last().inputs.removed,8);
 await a.go('blue');a.exit();a.show();
 a.work({removed:9});
 assert.equal(reload().last().inputs.removed,9);
 assert.equal(reload().read(visited()).inputs.removed,8);
}));

test('one blue panel retains a scored peel, its light and material across a Paint return',async()=>{
 const {history,reload}=await bench();
 const id='paint-neural',inputs={mode:'local',azimuth:34,elevation:47,strokes:[{points:[[3,2],[4,3]],depth:42}],peak:.95,load:.78,view:{fov:36}};
 const panel=history.save(id,inputs);
 const next={...inputs,mode:'deformation'};
 history.save(id,next,panel.key);
 assert.deepEqual(reload().last().inputs,next);
 assert.equal(reload().all().length,1);
});

test('thermal craquelure panel saves and restores quench state across a Paint return',async()=>{
 const {history,reload}=await bench();
 const id='enamel-craquelure';
 const inputs={mode:'deformation',compare:true,protocol:'quench-spots',steps:14,contraction:.092,quenchSpots:[{x:2.1,z:2.5,radius:.72,strength:1.2}],view:{fov:38}};
 const panel=history.save(id,inputs);
 const next={...inputs,mode:'teacher',steps:20};
 history.save(id,next,panel.key);
 assert.deepEqual(reload().last().inputs,next);
 assert.equal(reload().all().length,1);
});
