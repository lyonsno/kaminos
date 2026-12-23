// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Mesh,BoxGeometry,MeshStandardMaterial} from '../lib/three.core.js';
import {materialDefinitions,createSceneMaterials} from '../scene-material-recipes.mjs';
import {createSceneMaterialOperations} from '../scene-material-operations.mjs';
import {createSceneEdits} from '../scene-edit-session.mjs';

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
  objects:()=>[],environment:{read:()=>room,apply:async p=>{room=p;}}}};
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
