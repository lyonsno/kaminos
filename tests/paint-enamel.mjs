// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Mesh,BoxGeometry,MeshStandardMaterial} from '../lib/three.core.js';
import {materialDefinitions,createSceneMaterials} from '../scene-material-recipes.mjs';
import {createSceneMaterialOperations} from '../scene-material-operations.mjs';
import {createSceneEdits} from '../scene-edit-session.mjs';
import {createSceneEnvironmentState,experimentEnvironment} from '../scene-environment-state.mjs';
import {openExperiment} from '../workbench-experiments.mjs';
import {createInvestigationRecording} from '../investigation-recording.mjs';
import {createWorkingScene} from '../working-scene.mjs';
import {createSceneMembershipOperations} from '../scene-membership-operations.mjs';
import {bindSceneEnvironmentControls,environmentLegacySettings} from '../scene-environment-controls.mjs';
import {createSceneAOState,bindSceneAOControls} from '../scene-ao-state.mjs';
import paint from '../experiments/paint-enamel.experiment.mjs';

const finish={name:'A · Lagoon',implementation:'kiln-glaze',version:1,mapping:'object-local',
 parameters:{clay:'#733e21',glaze:'#00afbe',coverage:.85,scale:12,roughness:.17,relief:.3}};
const targets=['west','east'].map(objectId=>({objectId,slot:'1:0'}));
function editor(){
 const entries=['west','east'].map(id=>{
  const object=new Group();
  for(const name of ['Kiln body','Enamel door'])object.add(new Mesh(new BoxGeometry(),new MeshStandardMaterial({name})));
  return {id,object};
 });
 const definitions=materialDefinitions.filter(d=>d.id==='kiln-glaze').map(d=>({...d,create:({parameters})=>{
  const material=new MeshStandardMaterial({color:parameters.glaze});
  return {material,update:p=>material.color.set(p.glaze),dispose:()=>material.dispose()};
 }}));
 const materials=createSceneMaterials({entries:()=>entries,definitions});
 const edits=createSceneEdits({read:()=>null,write:()=>{}});
 edits.register('@materials',{read:materials.read,write:materials.write,check:materials.check});
 const api=createSceneMaterialOperations({materials,definitions,selected:id=>entries.find(e=>e.id===id),
  apply:(doc,label)=>edits.apply('@materials',doc,label)});
 return {api,materials,edits,entries};
}

test('the kiln owns one shared finish, one undo, independent of the original bench',()=>{
 const {api,entries,edits}=editor();
 const bodies=entries.map(e=>e.object.children[0].material);
 const before=api.read(),sample=structuredClone(finish);
 const id=api.applyFinish({finish:sample,targets});
 sample.parameters.glaze='#ffffff';
 const after=api.read();
 assert.deepEqual(after.bindings,targets.map(t=>({...t,recipeId:id})));
 assert.equal(after.recipes.length,1);
 assert.deepEqual(after.recipes[0].parameters,finish.parameters);
 entries.forEach((entry,i)=>{assert.equal(entry.object.children[0].material,bodies[i]);assert.equal(entry.object.children[1].material.color.getHexString(),'00afbe');});
 edits.undo();assert.deepEqual(api.read(),before);
 edits.redo();assert.deepEqual(api.read(),after);
 const restored=editor();
 restored.materials.write(JSON.parse(JSON.stringify(after)));
 assert.deepEqual(restored.api.read(),after);
 const next=restored.api.applyFinish({finish:{...finish,parameters:{...finish.parameters,glaze:'#ff8800'}},targets:[targets[0]]});
 assert.notEqual(next,id);
 assert.equal(restored.api.read().bindings.find(t=>t.objectId==='east').recipeId,id);
 restored.edits.undo();assert.deepEqual(restored.api.read(),after);
});

test('invalid versions, incomplete finishes and stale selections never leave a partially painted scene',()=>{
 const {api,entries}=editor(),before=api.read();
 for(const patch of [{version:2},{mapping:'UV'},{parameters:{}},{parameters:{...finish.parameters,scale:null}},{implementation:'neumip'},{parameters:{...finish.parameters,url:'file'}}])
  assert.throws(()=>api.applyFinish({finish:{...finish,...patch},targets}),/finish|mapping|parameter|implementation|version/i);
 for(const invalid of [[],[targets[0],targets[0]],[targets[0],{objectId:'east',slot:'4:0'}],[targets[0],{objectId:'gone',slot:'1:0'}],[{slot:'1:0'}]])
  assert.throws(()=>api.applyFinish({finish,targets:invalid}),/target|mesh|slot/i);
 entries[1].burnable={enabled:true};
 assert.throws(()=>api.applyFinish({finish,targets}),/burning/i);
 assert.deepEqual(api.read(),before);
});

test('a new Paint edition cannot replace a saved comparison and only the chosen finish travels',async()=>{
 const {default:paint}=await import('../experiments/paint-enamel.experiment.mjs');
 const mem=new Map(),storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
 const cam={position:[1,2,3],target:[0,1,0]};
 const host={scene:{open:async()=>({attach:async()=>{},readView:()=>cam,setView:()=>{},dispose:()=>{},redraw:()=>{}})}};
 const open=(inputs={})=>paint.create({host,inputs,storage,record:()=>{}});
 const first=await open();
 await first.operations.edit({roughness:.42});
 await first.operations.light(65);
 const left=first.read();
 assert.equal(left.samples[0].parameters.roughness,.42);
 const transfer=first.operations.take();
 assert.deepEqual(transfer,left.samples[0]);
 await first.dispose();
 const fresh=await open({edition:'new'});
 assert.notEqual(fresh.read().samples[0].name,transfer.name);
 await fresh.dispose();
 const back=await open();
 assert.deepEqual(back.read(),left);
 await back.dispose();
});

test('closing a stale tab cannot overwrite the more recent Paint edit',async()=>{
 const {default:paint}=await import('../experiments/paint-enamel.experiment.mjs');
 const mem=new Map(),storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
 const cam={position:[1,2,3],target:[0,1,0]};
 const host={scene:{open:async()=>({attach:async()=>{},readView:()=>cam,setView:()=>{},dispose:()=>{},redraw:()=>{}})}};
 const open=()=>paint.create({host,inputs:{},storage,record:()=>{}});
 const first=await open();await first.operations.edit({roughness:.42});
 const second=await open();await second.operations.edit({roughness:.6});
 await first.dispose();
 const back=await open();
 assert.equal(back.read().samples[0].parameters.roughness,.6);
 await second.dispose();await back.dispose();
});

test('a destination must pick a real unambiguous enamel door on every selected object',async()=>{
 const {default:paint}=await import('../experiments/paint-enamel.experiment.mjs');
 let applied,ids=['west','east'];
 const slots={west:[{sourceName:'Enamel door',key:'1:0'}],east:[{sourceName:'Body',key:'0:0'}]};
 const host={scene:{open:async()=>({dispose:()=>{}}),selection:()=>({memberIds:ids}),
  materials:{slots:id=>slots[id],applyFinish:data=>{applied=data;return 'id';}}}};
 const kiln=await paint.create({host,inputs:{finish},storage:{},record:()=>{}});
 assert.throws(()=>kiln.operations.apply(),/exactly one/);
 assert.equal(applied,undefined);
 slots.east.push({sourceName:'Enamel door',key:'2:0'});
 kiln.operations.apply();
 assert.deepEqual(applied.targets,[{objectId:'west',slot:'1:0'},{objectId:'east',slot:'2:0'}]);
 await kiln.dispose();
});

test('resuming an empty Paint workbench restores its own room light and releases it on close',async()=>{
 const {default:paint}=await import('../experiments/paint-enamel.experiment.mjs');
 const mem=new Map(),storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
 const cam={position:[1,2,3],target:[0,1,0]};
 const studio={name:'studio',showBackground:true,intensity:.7},sunset={name:'sunset',showBackground:false,intensity:1.1};
 let room=studio;
 const host={scene:{open:async()=>({attach:async()=>{},readView:()=>cam,setView:()=>{},dispose:()=>{},redraw:()=>{}}),
  objects:()=>[],environment:{read:()=>room,retain:()=>{const before=room;return ()=>{room=before;};},apply:async p=>{room=p;}}}};
 const open=()=>paint.create({host,inputs:{},storage,record:()=>{}});
 const bench=await open();await bench.dispose();
 room=sunset;
 const restored=await open();
 assert.deepEqual(room,studio);
 await restored.dispose();assert.deepEqual(room,sunset);
 host.scene.objects=()=>[{id:'existing'}];
 const borrowed=await open();
 assert.deepEqual(room,sunset);await borrowed.dispose();
 room=studio;
 const resumed=await open();
 assert.deepEqual(room,studio);await resumed.dispose();
});


const view={position:[4,5,8],target:[0,1,0],fov:41};
const snapshot={samples:[finish,{...finish,name:'B'}],angle:15,solo:false,pick:0,
 view:{position:[1,2,3],target:[0,1,0],fov:32},
 room:{name:'studio',exposure:1.1,intensity:.7,showBackground:true}};
function fixture(){
 const mem=new Map(),storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v)};
 let camera=view;
 const session={attach:async()=>{},readView:()=>camera,setView:v=>{camera=v;},dispose:()=>{},redraw:()=>{}};
 return {definition:{...paint,create:context=>paint.create({...context,storage})},session,host:{scene:{objects:()=>[],open:async()=>session}}};
}
test('Paint returns every borrowed HDR recipe on close and failed open, including an absent recipe',async()=>{
 for(const known of [true,false])for(const fail of [false,true]){
  const {host,definition,session}=fixture();
  const presets={studio:{exposure:1.1,intensity:.7},sunset:{exposure:1.5,intensity:1}};
  const state=createSceneEnvironmentState({presets});
  if(known){state.select('studio');state.patch({intensity:2.2,exposure:1.9});}
  state.select('sunset');state.patch({intensity:1.8,showBackground:false});
  const before=state.document();
  host.scene.environment=experimentEnvironment(state,presets,async name=>state.select(name));
  const open=()=>openExperiment(definition,{host,inputs:{snapshot}});
  if(fail){session.redraw=()=>{throw Error('Failed after lighting');};await assert.rejects(open,/Failed after lighting/);}
  else{
   const bench=await open();assert.equal(state.read().name,'studio');assert.equal(state.read().intensity,.7);
   await bench.dispose();
  }
  assert.deepEqual(state.document(),before);
  assert.equal(state.readSettings(),state.read());
  assert.deepEqual(session.readView(),view);
  assert.equal(state.select('studio').intensity,known?2.2:.7);
  assert.equal(state.select('sunset').intensity,1.8);
 }
});
test('a scene added while Paint is open keeps its own lighting and framing',async()=>{
 const {host,definition,session}=fixture();
 let room={name:'sunset'},active=[];
 host.scene.objects=()=>active;
 host.scene.environment={read:()=>room,retain:()=>canRestore=>assert.equal(canRestore(),false),apply:p=>{room=p;}};
 const bench=await openExperiment(definition,{host,inputs:{snapshot}});
 active=[{id:'mounted'}];room={name:'new'};const pose={...view,fov:54};session.setView(pose);
 await bench.dispose();assert.equal(room.name,'new');assert.deepEqual(session.readView(),pose);
 const again=await openExperiment(definition,{host,inputs:{snapshot}});
 assert.deepEqual(session.readView(),pose);await again.dispose();
});

test('native investigation observes resolved Paint actions and only successful door assignments',async()=>{
 const {host,definition}=fixture(),{api}=editor();
 const recording=createInvestigationRecording({id:'paint',source:{kind:'workbench'},initial:{},startingConditions:{kind:'test'}});
 let result;
 try{
  const bench=await openExperiment(definition,{host});
  await bench.invoke('light',-62);await bench.invoke('edit',{roughness:.19});
  const sent=await bench.invoke('take');await bench.dispose();
  let ids=['west','missing'];
  host.scene.selection=()=>({memberIds:ids});
  host.scene.materials={slots:id=>id==='missing'?[]:[{sourceName:'Enamel door',key:'1:0'}],applyFinish:api.applyFinish};
  const kiln=await openExperiment(definition,{host,inputs:{finish}});
  await kiln.invoke('receive');
  await assert.rejects(kiln.invoke('apply'),/exactly one/);
  ids=['west','east'];const id=await kiln.invoke('apply');await kiln.dispose();
  result=recording.snapshot();assert.deepEqual(result.issues,[]);assert.equal(result.complete,true);
  assert.deepEqual(result.operations.map(o=>o.kind),['light','edit','take','receive','apply'].map(op=>'paint-enamel.'+op));
  assert.ok(result.operations.every(o=>o.phase==='applied'&&o.target.length));
  assert.equal(result.operations[0].effective.angle,-62);
  assert.deepEqual(result.operations[1].effective.samples[0],sent);
  assert.deepEqual(result.operations[2].effective,sent);
  assert.deepEqual(result.operations[3].effective,sent);
  assert.deepEqual(result.operations[4].effective,{targets,id,finish:sent});
 }finally{recording.finish();}
});

test('saving AO during Paint keeps the editor lighting on a fresh launch',async()=>{
 for(const known of [true,false]){
  const {host,definition}=fixture();
  const presets={studio:{exposure:1.1,intensity:.7},sunset:{exposure:1.5,intensity:1}};
  const state=createSceneEnvironmentState({presets}),ao=createSceneAOState();
  if(known){state.select('studio');state.patch({intensity:2.2,exposure:1.9});}
  state.select('sunset');state.patch({intensity:1.8,showBackground:false});
  const before=state.document();
  const toggle=new EventTarget(),document={getElementById:id=>id==='ao-toggle'?toggle:null};
  let stored;
  const controls=bindSceneAOControls({state:ao,document,onAccepted:()=>{
   stored=JSON.stringify({...environmentLegacySettings(state),...ao.legacySettings()});
  }});
  host.scene.environment=experimentEnvironment(state,presets,async name=>state.select(name));
  const bench=await openExperiment(definition,{host,inputs:{snapshot}});
  assert.equal(state.read().name,'studio');assert.equal(state.read().intensity,.7);
  toggle.checked=false;toggle.dispatchEvent(new Event('change'));
  await bench.dispose();controls.dispose();
  assert.deepEqual(state.document(),before);
  const settings=JSON.parse(stored),next=createSceneEnvironmentState({presets}),nextAO=createSceneAOState();
  nextAO.restoreLegacy(settings);next.restoreRecipes(settings.environmentRecipes);
  next.patch({showBackground:settings['show-env-bg']});next.select(settings.environmentName);
  assert.equal(nextAO.read().enabled,false);
  assert.deepEqual(next.document(),before);
  state.patch({exposure:3});
  assert.equal(environmentLegacySettings(state).environmentRecipes.sunset.exposure,3);
 }
});
test('a newly populated editor can save its own lighting during Paint and after disposal',async()=>{
 const {host,definition}=fixture();
 const presets={studio:{exposure:1.1,intensity:.7},sunset:{exposure:1.5,intensity:1}};
 const state=createSceneEnvironmentState({presets});state.select('sunset');
 host.scene.environment=experimentEnvironment(state,presets,async name=>state.select(name));
 const bench=await openExperiment(definition,{host,inputs:{snapshot}});
 let entries=[{id:'ordinary-scene'}];host.scene.objects=()=>entries;
 state.restoreDocument({name:'studio',intensity:4,showBackground:false});
 assert.equal(environmentLegacySettings(state)['env-intensity-slider'],'4');
 await bench.dispose();entries=[];
 assert.equal(state.read().intensity,4);
 assert.equal(environmentLegacySettings(state)['env-intensity-slider'],'4');
});

function membershipFixture(){
 const f=fixture(),scene=createWorkingScene(),presets={studio:{exposure:1.1,intensity:.7},sunset:{exposure:1.5,intensity:1},warehouse:{exposure:1.2,intensity:1.2}};
 const state=createSceneEnvironmentState({presets}),ao=createSceneAOState();
 const operations=createSceneMembershipOperations({scene,domains:{fixture:{retainRoot:true}},
  records:{serialize:({id,type})=>({id,type}),reloadable:()=>true},
  roots:{attach(){},detach(){},dispose(){},restore(){}}});
 operations.attachHistory(createSceneEdits({read:()=>null,write(){}}));
 const load=name=>{state.select(name);};
 f.host.scene.objects=()=>scene.objects;
 f.host.scene.environment=experimentEnvironment(state,presets,load);
 const add=()=>scene.put({id:'kiln',label:'Kiln',type:'fixture',object:{userData:{}}});
 const remove=()=>{operations.remove('kiln');assert.equal(scene.objects.length,0);};
 let stored;
 const save=()=>{stored=JSON.stringify({...environmentLegacySettings(state),...ao.legacySettings()});};
 const intensity=new EventTarget(),toggle=new EventTarget();
 const document={getElementById:id=>({'env-intensity-slider':intensity,'ao-toggle':toggle})[id]};
 const lighting=bindSceneEnvironmentControls({state,document,onAccepted:save});
 const controls=bindSceneAOControls({state:ao,document,onAccepted:save});
 const fresh=()=>{
  const prefs=JSON.parse(stored),next=createSceneEnvironmentState({presets}),nextAO=createSceneAOState();
  next.restoreRecipes(prefs.environmentRecipes);next.patch({showBackground:prefs['show-env-bg']});next.select(prefs.environmentName);
  nextAO.restoreLegacy(prefs);return {room:next.document(),ao:nextAO.read().enabled};
 };
 return {...f,scene,state,add,remove,save,fresh,load,edit(v){intensity.value=String(v);intensity.dispatchEvent(new Event('input'));},
  disableAO(){toggle.checked=false;toggle.dispatchEvent(new Event('change'));},dispose(){controls.dispose();lighting.dispose();}};
}
for(const known of [true,false])test('ordinary object admission permanently releases Paint and preserves '+(known?'edited':'absent')+' inactive maps',async()=>{
 const f=membershipFixture(),{state,host,definition}=f;
 if(known){state.select('studio');state.patch({intensity:2.2,exposure:1.9});}
 state.select('sunset');state.patch({intensity:1.8,showBackground:false});f.save();
 const original=f.fresh().room;
 const bench=await openExperiment(definition,{host,inputs:{snapshot}});
 assert.equal(state.read().intensity,.7);
 f.add();f.load('warehouse');f.edit(4);
 const accepted=f.fresh().room;
 assert.deepEqual(accepted.recipes.studio,original.recipes.studio);
 assert.deepEqual(accepted.recipes.sunset,original.recipes.sunset);
 assert.equal(accepted.name,'warehouse');assert.equal(accepted.intensity,4);assert.equal(accepted.showBackground,false);
 const newView={...view,fov:53};f.session.setView(newView);
 f.remove();f.disableAO();
 assert.deepEqual(f.fresh(),{room:accepted,ao:false});
 await bench.dispose();f.save();
 assert.deepEqual(state.document(),accepted);assert.deepEqual(f.fresh(),{room:accepted,ao:false});
 assert.deepEqual(f.session.readView(),newView);f.dispose();
});
test('after loading a room, removing its last object cannot revive the old comparison',async()=>{
 const f=membershipFixture(),{host,definition,state}=f;
 state.select('sunset');const bench=await openExperiment(definition,{host,inputs:{snapshot}});
 state.restoreDocument({name:'warehouse',intensity:4,showBackground:true,recipes:{studio:{intensity:3.5}}});
 const saved=state.document();f.add();f.remove();f.disableAO();
 assert.deepEqual(f.fresh(),{room:saved,ao:false});
 await bench.dispose();assert.deepEqual(state.document(),saved);f.dispose();
});
test('the first ordinary object returns the borrowed map even with no controls touched',async()=>{
 const f=membershipFixture(),{host,definition,state,scene}=f;
 const maps=[];
 host.scene.environment=experimentEnvironment(state,{studio:{},sunset:{}},name=>{maps.push(name);state.select(name);},scene);
 state.select('sunset');state.patch({intensity:1.8,showBackground:false});
 const saved=state.document(),bench=await openExperiment(definition,{host,inputs:{snapshot}});
 f.add();assert.deepEqual(state.document(),saved);assert.deepEqual(maps,['studio','sunset']);
 f.remove();state.patch({intensity:3});await bench.dispose();
 assert.equal(state.read().intensity,3);assert.deepEqual(maps,['studio','sunset']);f.dispose();
});
