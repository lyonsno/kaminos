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
