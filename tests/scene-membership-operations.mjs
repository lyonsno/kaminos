// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createWorkingScene} from '../src/working-scene.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {createSceneSelectionHistory} from '../src/scene-selection.mjs';
import {createSceneMembershipOperations, membershipEditTargetId} from '../src/scene-membership-operations.mjs';

function fixture({selectionScope = () => null, admit = () => {}, domains = {fixture:{retainRoot:true}}, reloadable = record => record.source !== null, services={}} = {}) {
  const scene = createWorkingScene(), calls = [], messages = [];
  const edits = createSceneEdits({read:() => null, write(){}, admit});
  const add = (id, type = 'fixture', source = id) => {
    const entry = {id, type, source, label:id, object:{mounted:true, disposed:false, userData:{kaminosSceneObject:{id}}}};
    scene.put(entry);
    return entry;
  };
  const operations = createSceneMembershipOperations({scene, domains, selectionScope,
    records:{serialize:entry => ({id:entry.id, type:entry.type, source:entry.source, label:entry.label}),
      reloadable, async load(record){calls.push('load');return add(record.id, record.type, record.source).object;}},
    roots:{
      attach(entry){entry.object.mounted = true;calls.push('attach');},
      detach(entry){entry.object.mounted = false;calls.push('detach');},
      restore(){calls.push('restore');},
      dispose(root){root.disposed = true;calls.push('dispose');},
    },
    captureContext:() => ({activeCameraId:'camera-before'}),
    status:message => messages.push(message),
    changed:({operation}) => calls.push(operation),
    ...services,
  });
  operations.attachHistory(edits);
  return {scene, edits, operations, add, calls, messages};
}

test('Add remembers the selection before admission even when activation is separate',async()=>{
 for(const activate of [true,false]){
  const {scene,operations,edits,add}=fixture();
  add('cube');add('light');scene.select(['cube']);
  const entry={id:'second',type:'fixture',source:'second',label:'second',object:{}};
  operations.admit(entry,{activate});
  if(!activate)scene.select(['second']);
  operations.recordInsertion('second');
  await edits.undo();assert.deepEqual(scene.selection,{ids:['cube'],activeId:'cube'});
  await edits.redo();assert.deepEqual(scene.selection,{ids:['second'],activeId:'second'});
  operations.remove('second');assert.equal(scene.activeObjectId,'light');
  await edits.undo();await edits.redo();assert.equal(scene.activeObjectId,'light');
 }
});

test('a selection restored by insertion history is as deliberate as Undo of a row choice',async()=>{
 const {scene,operations,edits,add}=fixture();
 const selection=createSceneSelectionHistory({scene,edits,fields:()=>[],write:value=>scene.select(value.ids,value.activeId)});
 add('first');add('neighbor');scene.select(['first']);
 const previousSelection=scene.selection;
 add('new');scene.select(['new']);operations.recordInsertion('new',{previousSelection});
 selection.refuse();
 assert.throws(()=>selection.assertTarget(),/Select/);
 await edits.undo();assert.deepEqual(scene.selection,previousSelection);
 assert.doesNotThrow(()=>selection.assertTarget());
 selection.refuse();await edits.redo();assert.equal(scene.activeObjectId,'new');
 assert.doesNotThrow(()=>selection.assertTarget());
 selection.refuse();assert.equal(await edits.redo(),false);
 assert.throws(()=>selection.assertTarget(),/Select/);
});

test('insertion Undo restores mixed live targets and falls back when a field retires',async()=>{
 let fields=['water-field'];
 const {scene,operations,edits,add}=fixture({services:{selectionFields:()=>fields}});
 add('first');add('neighbor');scene.select(['first','water-field'],'water-field',fields);
 const previousSelection=scene.selection;
 add('copy');scene.select(['copy']);operations.recordInsertion('copy',{previousSelection});
 await edits.undo();assert.deepEqual(scene.selection,previousSelection);
 await edits.redo();fields=[];
 await edits.undo();assert.deepEqual(scene.selection,{ids:['neighbor'],activeId:'neighbor'});
});

test('only Undo of the insertion restores its previous selection, with fallback if the source is gone',async()=>{
 for (const missing of [false,true]) {
  const {scene,operations,edits,add}=fixture();
  add('source');add('neighbor');scene.select(['source']);
  const previousSelection=scene.selection;
  add('copy');scene.select(['copy']);
  operations.recordInsertion('copy',{previousSelection});
  operations.remove('copy');assert.equal(scene.activeObjectId,'neighbor');
  await edits.undo();assert.equal(scene.activeObjectId,'copy');
  await edits.redo();assert.equal(scene.activeObjectId,'neighbor');
  await edits.undo();assert.equal(scene.activeObjectId,'copy');
  if(missing)operations.remove('source',{recordHistory:false});
  await edits.undo();assert.equal(scene.activeObjectId,missing?'neighbor':'source');
  await edits.redo();assert.equal(scene.activeObjectId,'copy');
 }
});

test('membership history preserves root, group order, active group and insertion position', async () => {
  const f = fixture(), first = f.add('first');f.add('second');f.add('third');
  f.scene.setGroups([{id:'pair',objectIds:['first','second']}]);f.scene.select(['@group:pair']);
  f.operations.remove('first');
  assert.deepEqual(f.scene.objects.map(row => row.id), ['second','third']);
  assert.deepEqual(f.scene.groups[0].objectIds, ['second']);
  assert.equal(f.scene.activeGroupId,'pair');
  await f.edits.undo();
  assert.equal(f.scene.find('first').object,first.object);
  assert.deepEqual(f.scene.objects.map(row => row.id), ['first','second','third']);
  assert.deepEqual(f.scene.groups[0].objectIds, ['first','second']);
  assert.equal(f.scene.activeGroupId,'pair');
  f.edits.clear();
  assert.equal(first.object.disposed,false,'dropping history cannot destroy a mounted root');
});

test('asynchronous membership replay prepares detached and commits root, groups and selection inside admission',async()=>{
 let finish,prepared=0,admissions=0,inside=false;
 const pending=new Promise(resolve=>{finish=resolve;});
 const f=fixture({domains:{},services:{
  async prepareRecord(record){prepared++;await pending;return {commit(){assert.equal(inside,true);return f.add(record.id,record.type,record.source).object;},dispose(){}};},
  async prepareMutation(run){const result=await run();assert.equal(Boolean(f.scene.find('one')),false);return result;},
  commitMutation(run){admissions++;inside=true;try{return run();}finally{inside=false;}},
  select(ids,active){assert.equal(inside,true);f.scene.select(ids,active);},
 }});
 f.add('one');f.add('other');f.scene.select(['one']);
 f.scene.setGroups([{id:'both',objectIds:['one','other']}]);
 inside=true;f.operations.remove('one');inside=false;
 const selection=createSceneSelectionHistory({scene:f.scene,edits:f.edits,fields:()=>[],write:value=>f.scene.select(value.ids,value.activeId)});
 selection.refuse();
 const before=f.edits.state(),task=f.edits.undo();Promise.resolve(task).catch(()=>{});
 selection.refuse(); // A newer press while the old history step is preparing.
 assert.equal(prepared,1);assert.equal(Boolean(f.scene.find('one')),false);assert.equal(f.edits.state().replaying,true);
 assert.equal(f.edits.state().undoCount,before.undoCount);finish();await task;
 assert.throws(()=>selection.assertTarget(),/Select/);
 assert.equal(admissions,1);assert.deepEqual(f.scene.groups[0].objectIds,['one','other']);
 assert.equal(f.scene.activeObjectId,'one');assert.equal(f.edits.state().replaying,false);
 assert.equal(f.calls.includes('load'),false,'replay uses detached constructor instead of old publishing loader');
 await f.edits.redo();assert.equal(admissions,2,'the inverse also uses admitted membership mutation');
});

test('a rejected edit leaves membership, groups, selection and resources intact', () => {
  const f = fixture({admit:() => {throw Error('held by consumer');}}), entry = f.add('one');
  f.scene.setGroups([{id:'group',objectIds:['one']}]);f.scene.select(['one']);
  assert.equal(f.operations.remove('one'),false);
  assert.equal(f.scene.find('one'),entry);
  assert.deepEqual(f.scene.groups[0].objectIds,['one']);
  assert.deepEqual(f.scene.selection.ids,['one']);
  assert.equal(entry.object.disposed,false);assert.equal(entry.object.mounted,true);
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.messages,['held by consumer']);
});

test('removal retargets the active object while pruning a surviving multi-selection', () => {
  const f = fixture();for(const id of ['one','two','three'])f.add(id);
  f.scene.select(['two']);f.operations.remove('two');
  assert.equal(f.scene.activeObjectId,'three');
  f.scene.select(['one','three'],'three');f.operations.remove('one');
  assert.deepEqual(f.scene.selection.ids,['three']);
});

test('compound history keeps an owner-closed root through unrelated ledger notifications', () => {
  const f = fixture(), entry = f.add('one');
  f.edits.register('@compound',{read:() => 1,write(){},check:value => value});
  f.edits.recordApplied('@compound',null,1);
  f.operations.retainForHistory('one','@compound');
  let disposed = 0;
  assert.equal(f.operations.removeOwned({id:'one',root:entry.object},() => disposed++),true);
  f.edits.register('@other',{read:() => 0,write(){},check:value => value});
  f.edits.begin('@other');f.edits.cancel();assert.equal(disposed,0);
  f.edits.clear();assert.equal(disposed,1);
});

test('owner closure rejects a stale handle for a replacement with the same ID', () => {
  const f = fixture(), old = f.add('one'), replacement = f.add('one');
  assert.equal(f.operations.removeOwned({id:'one',root:old.object}),false);
  assert.equal(f.scene.find('one'),replacement);assert.deepEqual(f.calls,[]);
});

test('domain lifecycle runs around membership changes without page globals', async () => {
  const effects = [];
  const f = fixture({domains:{fixture:{retainRoot:true,
    detached:entry => effects.push(['detached',Boolean(f.scene.find(entry.id))]),
    removed:entry => effects.push(['removed',entry.object.mounted]),
    attach:(_entry,snapshot) => effects.push(['attach',snapshot.activeCameraId]),
    restored:entry => effects.push(['restored',f.scene.find(entry.id) === entry]),
  }}});
  f.add('one');f.operations.remove('one');await f.edits.undo();
  assert.deepEqual(effects,[['detached',false],['removed',false],['attach','camera-before'],['restored',true]]);
});

test('a domain-owned compound removal retains its own implementation authority', () => {
  const removed=[];const f=fixture({domains:{fixture:{remove:id=>{removed.push(id);return 'domain-result';}}}});
  const entry=f.add('one');assert.equal(f.operations.remove('one'),'domain-result');
  assert.deepEqual(removed,['one']);assert.equal(f.scene.find('one'),entry);assert.deepEqual(f.calls,[]);
});

test('non-retained reloadable records restore through the source adapter', async () => {
  const f=fixture({domains:{}}), entry=f.add('one');
  f.operations.remove('one');assert.equal(entry.object.disposed,true);
  await f.edits.undo();assert.notEqual(f.scene.find('one').object,entry.object);
  assert.ok(f.calls.includes('load'));assert.ok(f.calls.includes('restore'));
});

test('history target cleanup permits reuse and separate scenes retain separate histories', async () => {
  const a=fixture(), b=fixture();const root=a.add('same');b.add('same');
  a.operations.recordInsertion('same');assert.equal(a.edits.state().undoCount,1);assert.equal(b.edits.state().undoCount,0);
  assert.throws(()=>a.operations.clearHistoryTargets(),/retained by scene history/);
  a.edits.clear();a.operations.clearHistoryTargets();
  a.operations.recordInsertion('same');await a.edits.undo();
  assert.equal(root.object.mounted,false);assert.equal(b.scene.find('same').object.mounted,true);
});

test('membership snapshots reject mismatched identity and malformed group provenance', () => {
  const f=fixture();f.add('one');const value=f.operations.snapshot('one');
  assert.throws(()=>f.operations.check(value,'other'),/cannot be restored/);
  assert.throws(()=>f.operations.check({...value,groups:[{id:'g',groupIndex:-1,objectIds:['one']}]},'one'),/cannot be restored/);
  const checked=f.operations.check(value,'one');checked.record.label='changed';assert.equal(value.record.label,'one');
  assert.equal(membershipEditTargetId('a/b'),'@scene-membership:a%2Fb');
});

test('admission owns ordering, grouping and optional selection for constructed domain records', () => {
  const scene=createWorkingScene(), effects=[];
  const operations=createSceneMembershipOperations({scene, records:{}, roots:{
    prepare:entry=>effects.push(['prepare',scene.find(entry.id)===entry]),
  }, createGroup:(ids,label)=>scene.setGroups([{id:'group',objectIds:ids,label}]),
  changed:({operation})=>effects.push([operation])});
  assert.equal(typeof operations.admit,'function','the membership service must admit constructed records');
  const row=id=>({id,type:'fixture',object:{userData:{}}});
  const one=row('one'),two=row('two');
  operations.admit(one,{activate:true});
  operations.admit(two,{index:0,group:{label:'Pair'}});
  assert.deepEqual(scene.objects.map(entry=>entry.id),['two','one']);
  assert.equal(scene.activeObjectId,'one','domain mounting must not steal selection');
  assert.deepEqual(scene.groups[0].objectIds,['two']);
  assert.deepEqual(effects,[['prepare',true],['admit'],['prepare',true],['admit']]);
  assert.throws(()=>operations.admit({...row('duplicate'),object:one.object}),/unique object IDs and roots/);
  assert.deepEqual(scene.objects.map(entry=>entry.id),['two','one']);
  assert.equal(effects.length,4,'invalid admission must precede presentation effects');
});

test('record reconstruction can be consumed without creating history or changing selection', async () => {
  const f=fixture(), entry=f.add('one');f.add('selected');f.scene.select(['selected']);
  const record=f.operations.snapshot('one').record;
  f.scene.forget('one');f.scene.retain(entry);entry.object.mounted=false;
  assert.equal(typeof f.operations.reconstruct,'function','reconstruction must be an imported operation independent of Undo');
  assert.equal(await f.operations.reconstruct(record),entry);
  assert.equal(entry.object.mounted,true);assert.equal(f.scene.activeObjectId,'selected');
  assert.equal(f.edits.state().undoCount,0);assert.equal(f.calls.includes('load'),false);
  assert.deepEqual(f.calls,['admit','attach','restore']);
});

 test('component removal keeps fallback selection inside the active assembly', async () => {
  const f=fixture({selectionScope:()=>['body','support']});f.add('body');f.add('support');f.add('outside');
  f.scene.setGroups([{id:'assembly',objectIds:['body','support'],assembly:{kind:'assembly',roles:{body:'body',support:'collision'}}}]);
  f.scene.select(['support']);f.operations.remove('support');assert.equal(f.scene.activeObjectId,'body');
  await f.edits.undo();assert.equal(f.scene.activeObjectId,'support');assert.equal(f.scene.groups[0].assembly.roles.support,'collision');
  await f.edits.redo();assert.equal(f.scene.activeObjectId,'body');
 });

test('membership restores a mixed selection on Delete Undo and retains only live fields',async()=>{
 let fields=['owner-field'];
 const {scene,operations,edits,add}=fixture({services:{selectionFields:()=>fields}});
 add('first');add('second');scene.select(['first','owner-field'],'owner-field',fields);
 const selected=scene.selection;
 operations.remove('first');
 assert.deepEqual(scene.selection,{ids:['owner-field'],activeId:'owner-field'});
 await edits.undo();assert.deepEqual(scene.selection,selected);
 await edits.redo();assert.equal(scene.activeFieldId,'owner-field');
 fields=[];await edits.undo();assert.deepEqual(scene.selection,{ids:['first'],activeId:'first'});
});

test('membership restores the simulation selected before deleting an unrelated object',async()=>{
 const fields=['flame-field'];
 const {scene,operations,edits,add}=fixture({services:{selectionFields:()=>fields}});
 add('source');add('other');scene.select(fields,'flame-field',fields);
 operations.remove('other');assert.equal(scene.activeFieldId,'flame-field');
 await edits.undo();assert.equal(scene.activeFieldId,'flame-field');
 await edits.redo();assert.equal(scene.activeFieldId,'flame-field');
});

test('closing the study removes only its selections, hidden targets and group members on both stacks',()=>{
  const {scene,operations,edits,add}=fixture();
  const key=add('key'),shoe=add('shoe');add('other');
  const group={id:'pair',objectIds:['key','other']};
  const temporary={id:'study',objectIds:['key','shoe']};
  const empty={ids:[],activeId:null},selection={ids:['key','other'],activeId:'key'};
  const other={ids:['other'],activeId:'other'};
  const single={ids:['@group:study'],activeId:'@group:study'};
  let visibility={hiddenIds:[],selection},groups={groups:[group]};
  edits.register('@scene-visibility',{read:()=>visibility,write:v=>{scene.select(v.selection.ids,v.selection.activeId);visibility=v;},check:v=>v});
  edits.register('@scene-groups',{read:()=>groups,write:v=>{scene.setGroups(v.groups);groups=v;},check:v=>v});
  edits.register('@scene-selection',{read:()=>scene.selection,write:v=>scene.select(v.ids,v.activeId),check:v=>v});
  edits.recordApplied('@scene-groups',{groups:[]},{groups:[group]});
  edits.apply('@scene-visibility',{hiddenIds:['key','other'],selection:empty});
  edits.apply('@scene-groups',{groups:[temporary]});
  edits.apply('@scene-selection',single);
  edits.undo();edits.undo();
  for(const entry of [key,shoe])operations.removeOwned({id:entry.id,root:entry.object,retireHistory:true});
  assert.equal(edits.undo(),true);
  assert.deepEqual(visibility,{hiddenIds:[],selection:other});
  assert.equal(edits.undo(),true);
  assert.deepEqual(groups.groups,[]);
  assert.equal(edits.redo(),true);
  assert.deepEqual(groups.groups,[{id:'pair',objectIds:['other']}]);
  assert.equal(edits.redo(),true);
  assert.deepEqual(visibility,{hiddenIds:['other'],selection:empty});
  assert.equal(edits.redo(),true);
  assert.deepEqual(groups.groups,[]);
  assert.equal(edits.state().redoCount,0);
});

test('retiring a temporary light keeps the other members of selection and deletion history',()=>{
  const {scene,edits,operations,add}=fixture();
  const lamp=add('key');add('other');
  const both={ids:['other','key'],activeId:'key'},empty={ids:[],activeId:null};
  const group={id:'pair',objectIds:both.ids};
  let selection=both;
  let batch={objects:[],groups:[],selection:empty};
  const before={objects:both.ids.map(id=>({id})),groups:[group],selection:both};
  const check=value=>value;
  edits.register('@scene-selection',{read:()=>selection,write:v=>{selection=v;},check});
  edits.register('@selection-membership',{read:()=>batch,write:v=>{batch=v;},check});
  edits.recordApplied('@scene-selection',empty,both);
  edits.recordApplied('@selection-membership',before,batch);
  assert.equal(edits.undo(),true);
  operations.retainForHistory('key','@selection-membership');
  operations.removeOwned({id:'key',root:lamp.object,retireHistory:true});
  assert.equal(scene.find('key')?.object,undefined);
  assert.equal(edits.undo(),true);
  assert.deepEqual(selection,empty);
  assert.equal(edits.redo(),true);
  assert.deepEqual(selection,{ids:['other'],activeId:'other'});
  assert.equal(edits.redo(),true);
  assert.deepEqual(batch.objects,[]);
  assert.equal(edits.undo(),true);
  assert.deepEqual(batch,{objects:[{id:'other'}],groups:[{id:'pair',objectIds:['other']}],selection});
  assert.equal(lamp.object.disposed,true);
});
