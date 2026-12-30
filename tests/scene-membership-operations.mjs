// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createWorkingScene} from '../src/working-scene.mjs';
import {registerSceneObjectPoseHistory,scenePlacementHistory} from '../src/scene-object-pose-history.mjs';
import {createLiveActorRoot} from '../experiments/creature-motion/live-actor-root.mjs';
import * as THREE from '../lib/three.core.js';
import {Group,Vector3} from '../lib/three.core.js';
import {checkedGroupEdit,identityGroupPose,moveGroupMembers} from '../src/scene-group.mjs';
import {applySceneObjectTransformState,sceneObjectTransformState} from '../src/scene-object-state.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {installSceneVisibility} from '../src/scene-visibility.mjs';
import {createSceneSelectionHistory,createSelectionTransformTarget} from '../src/scene-selection.mjs';
import {createSceneMembershipOperations, membershipEditTargetId} from '../src/scene-membership-operations.mjs';

function fixture({selectionScope = () => null, admit = () => {}, domains = {fixture:{retainRoot:true}}, reloadable = record => record.source !== null, services={}, poses={}} = {}) {
  const scene = createWorkingScene(), calls = [], messages = [];
  const edits = createSceneEdits({read:() => null, write(){}, admit,...poses});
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
 const before=f.edits.state(),task=f.edits.undo();Promise.resolve(task).catch(()=>{});
 assert.equal(prepared,1);assert.equal(Boolean(f.scene.find('one')),false);assert.equal(f.edits.state().replaying,true);
 assert.equal(f.edits.state().undoCount,before.undoCount);finish();await task;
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

for(const undone of [false,true])test('Permanent owner closure removes only dependent '+(undone?'Redo':'Undo')+' entries',async()=>{
  const pose=x=>({position:[x,0,0],rotation:[0,0,0],scale:[1,1,1]});
  const values={actor:pose(0),cube:pose(0)};
  const poses={read:id=>scene.find(id)&&values[id],write:(id,v)=>{values[id]=v;}};
  const {scene,edits,operations,add}=fixture({poses});
  const actor=add('actor');add('cube');
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  const transform=createSelectionTransformTarget({edits,selection:()=>scene.selection,groups:()=>[],
    preferences:()=>({pivot:'median',orientation:'world'}),...poses,check(){}});
  scene.select(['cube']);
  edits.apply('cube',pose(5));
  selection.set(['actor','cube'],'cube');
  transform.apply({position:[4,0,0]});
  selection.set(['cube']);
  edits.apply('actor',pose(3));
  assert.equal(values.cube.position[0],6.5);
  if(undone)while(edits.state().undoCount)assert.ok(await edits.undo());
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  assert.throws(()=>selection.set(['actor']),/absent/);
  assert.equal(edits.state()[undone?'redoCount':'undoCount'],2);
  assert.equal(values.cube.position[0],undone?0:6.5);
  for(const [action,x] of (undone?[['redo',5],['redo',6.5],['undo',5],['undo',0]]
                                 :[['undo',5],['undo',0],['redo',5],['redo',6.5]])){
    assert.ok(await edits[action]());
    assert.equal(values.cube.position[0],x);
  }
});

test('Retiring a group’s last member also retires selection of that group',()=>{
  const {scene,edits,operations,add}=fixture();
  const actor=add('actor');add('cube');
  scene.setGroups([{id:'pack',objectIds:['actor']}]);scene.select(['cube']);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  selection.set(['@group:pack']);selection.set(['cube']);
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  assert.equal(edits.undo(),false);
});

function placedMember(add,id,x){
  const entry=add(id);
  const {position,rotation,scale}=new Group();
  Object.assign(entry.object,{position,rotation,scale});
  position.x=x;
  return entry;
}

function pairPlacement(scene,edits){
  let frame=identityGroupPose();
  const read=()=>({...frame,frame,members:Object.fromEntries(scene.groups[0].objectIds.map(id=>
    [id,sceneObjectTransformState(scene.find(id).object)]))});
  const write=value=>{
    const poses=moveGroupMembers(value.frame,value,value.members);
    assert.deepEqual(Object.keys(poses).sort(),[...scene.groups[0].objectIds].sort());
    for(const [id,pose] of Object.entries(poses))applySceneObjectTransformState(scene.find(id).object,pose);
    const {position,rotation,scale}=value;
    frame={position,rotation,scale};
  };
  edits.register('@group:pair',{check:checkedGroupEdit,read,write});
  return {read,write};
}

test('An accepted successor keeps its group slot through grouping, selection and movement history',()=>{
  const {scene,edits,operations,add,messages}=fixture();
  const actor=placedMember(add,'actor',0),cube=placedMember(add,'cube',2);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  edits.register('@scene-groups',{read:()=>({groups:scene.groups}),check:v=>v,write:v=>scene.setGroups(v.groups)});
  edits.apply('@scene-groups',{groups:[{id:'pair',objectIds:['actor','cube']}]});
  selection.set(['@group:pair']);
  pairPlacement(scene,edits);
  edits.apply('@group:pair',{position:[1,0,0]});
  const next=placedMember(add,'next',8);
  selection.replace('actor','next');
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  assert.deepEqual(scene.groups[0].objectIds,['next','cube']);
  assert.equal(next.object.userData.kaminosSceneObject.groupId,'pair');
  assert.match(messages.at(-1),/Updated.*next/);
  assert.ok(edits.undo());assert.equal(cube.object.position.x,2);
  assert.equal(next.object.position.x,7);
  assert.ok(edits.redo());assert.equal(next.object.position.x,8);
  assert.ok(edits.undo());
  assert.ok(edits.undo());assert.deepEqual(scene.selection.ids,[]);
  assert.ok(edits.undo());assert.equal(scene.groups.length,0);
  const last=placedMember(add,'last',10);
  selection.replace('next','last');
  assert.ok(operations.removeOwned({id:'next',root:next.object}));
  assert.ok(edits.redo());assert.deepEqual(scene.groups[0].objectIds,['last','cube']);
  assert.ok(edits.redo());assert.equal(scene.activeGroupId,'pair');
  assert.ok(edits.redo());assert.equal(cube.object.position.x,3);
  assert.equal(last.object.position.x,11);
});

test('An incoming placement follows earlier moves on either side of the current group frame',()=>{
  const {scene,edits,operations,add}=fixture();
  const actor=placedMember(add,'actor',0);
  placedMember(add,'cube',2);
  scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
  const group=pairPlacement(scene,edits);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  selection.set(['@group:pair']);
  const transform=createSelectionTransformTarget({edits,selection:()=>scene.selection,groups:()=>scene.groups,
    preferences:()=>({pivot:'median',orientation:'world'}),check:(_,v)=>checkedGroupEdit(v),
    read:group.read,write:(_,v)=>group.write(v)});
  edits.apply('@group:pair',{position:[1,0,0]});
  transform.apply({position:[3,0,0]});
  edits.apply('@group:pair',{position:[4,0,0]});
  assert.ok(edits.undo());
  const next=placedMember(add,'next',8);
  selection.replace('actor','next');
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  for(const [step,x] of [['undo',6],['undo',5],['redo',6],['redo',8],['redo',9]]){
    assert.ok(edits[step]());
    assert.equal(next.object.position.x,x);
  }
});

for(const mixed of [false,true])for(const pending of [false,true]){
  test(`Group ${pending?'redo':'undo'} uses authored placement after a seek (${mixed?'mixed':'direct'})`,()=>{
    const {scene,edits,operations,add}=fixture({poses:{
      history:scenePlacementHistory(id=>scene.find(id)?.object),
    }});
    const actor=placedMember(add,'actor',0);
    placedMember(add,'cube',2);
    scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
    const group=pairPlacement(scene,edits);
    const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
    selection.set(['@group:pair']);
    const move=x=>edits.apply('@group:pair',{position:[x,0,0]});
    if(mixed){
      const transform=createSelectionTransformTarget({edits,selection:()=>scene.selection,groups:()=>scene.groups,
        preferences:()=>({pivot:'median',orientation:'world'}),check:(_,v)=>checkedGroupEdit(v),
        read:group.read,write:(_,v)=>group.write(v)});
      transform.apply({position:[2,0,0]});
    }else move(2);
    if(pending)edits.undo();
    const next=placedMember(add,'next',8);
    let offset=1;
    const shift=(pose,dz)=>({...pose,position:[pose.position[0],pose.position[1],pose.position[2]+dz]});
    next.object.isObject3D=true;
    registerSceneObjectPoseHistory(next.object,{capture:p=>shift(p,-offset),restore:p=>shift(p,offset)});
    next.object.position.z=offset;
    selection.replace('actor','next');
    operations.removeOwned({id:'actor',root:actor.object});
    next.object.position.z=++offset;
    const step=pending?'redo':'undo',back=pending?'undo':'redo';
    assert.ok(edits[step]());
    assert.deepEqual(next.object.position.toArray(),[pending?10:6,0,offset]);
    assert.ok(edits[back]());
    assert.deepEqual(next.object.position.toArray(),[8,0,offset]);
    move(3);
    next.object.position.z=++offset;
    assert.ok(edits.undo());
    assert.deepEqual(next.object.position.toArray(),[8,0,offset]);
  });
}

for(const pending of [false,true])test(`A near-quarter turn follows the new orientation on ${pending?'redo':'undo'}`,()=>{
  const skipped=[];
  const {scene,edits,operations,add}=fixture({poses:{settled:event=>{
    if(event.operation!=='commit')skipped.push(...(event.after.skippedStretchIds??[]));
  }}});
  const actor=placedMember(add,'actor',0);
  placedMember(add,'cube',2);
  scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
  pairPlacement(scene,edits);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  edits.apply('@group:pair',{rotation:[0,Math.PI/2,0]});
  if(pending)edits.undo();
  const next=placedMember(add,'next',8);
  const sign=pending?1:-1,angle=sign*Math.PI/18000;
  next.object.rotation.y=angle;
  selection.replace('actor','next');
  operations.removeOwned({id:'actor',root:actor.object});
  const {position,rotation}=next.object;
  const direction=()=>new Vector3(1,0,0).applyEuler(rotation);
  assert.ok(edits[pending?'redo':'undo']());
  assert.ok(position.distanceTo(new Vector3(0,0,-8*sign))<1e-9);
  assert.ok(direction().distanceTo(new Vector3(1,0,0).applyAxisAngle(new Vector3(0,1,0),angle+sign*Math.PI/2))<1e-9);
  assert.deepEqual(skipped,[]);
  assert.ok(edits[pending?'undo':'redo']());
  assert.deepEqual(position.toArray(),[8,0,0]);
  assert.ok(Math.abs(rotation.y-angle)<1e-9);
});

for(const mixed of [false,true])test(`A round trip of a ${mixed?'selected':'direct'} group preserves pending Redo after Open`,()=>{
  const {scene,edits,operations,add}=fixture({poses:{history:scenePlacementHistory(id=>scene.find(id)?.object)}});
  const actor=placedMember(add,'actor',0);
  placedMember(add,'companion',1.5);
  scene.setGroups([{id:'pair',objectIds:['actor','companion']}]);
  const group=pairPlacement(scene,edits);
  const other=placedMember(add,'other',0);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  selection.set(mixed?['@group:pair','other']:['@group:pair']);
  const target=createSelectionTransformTarget({edits,selection:()=>scene.selection,groups:()=>scene.groups,
    preferences:()=>({pivot:'median',orientation:'world'}),check:(id,v)=>id==='other'?v:checkedGroupEdit(v),
    read:id=>id==='other'?sceneObjectTransformState(other.object):group.read(),
    write:(id,v)=>id==='other'?applySceneObjectTransformState(other.object,v):group.write(v)});
  edits.apply('@group:pair',{position:[2,0,0]});
  assert.ok(edits.undo());
  const next=placedMember(add,'next',0);
  next.object.position.y=1.2;
  selection.replace('actor','next');
  operations.removeOwned({id:'actor',root:actor.object});
  const begin=()=>{if(mixed)target.prepare();edits.begin(mixed?target.id:'@group:pair');};
  const before=edits.state();
  begin();
  for(const y of [.1,.2,.25,0])edits.preview({position:[0,y,0]});
  edits.commit();
  assert.ok(Math.abs(next.object.position.y-1.2)<1e-12);
  assert.deepEqual(edits.state(),before);
  begin();
  for(const y of [10,20,25,0])edits.preview({rotation:[0,y*Math.PI/180,0]});
  edits.commit();
  assert.deepEqual(edits.state(),before);
  assert.ok(edits.redo());
  assert.ok(Math.abs(next.object.position.x-2)<1e-12);
  assert.ok(edits.undo());
  // A member can still change even if the frame returns to its start.
  begin();
  next.object.position.y+=.001;
  edits.commit();
  assert.equal(edits.state().redoCount,0);
  assert.ok(edits.undo());
  assert.ok(Math.abs(next.object.position.y-1.2)<1e-12);
});


for(const aligned of [true,false])for(const pending of [true,false]){
  test(`Live quarter-turn replacement keeps its basis on ${pending?'Redo':'Undo'} of an ${aligned?'aligned':'incompatible'} stretch`,()=>{
    const skipped=[];
    const {scene,edits,operations,add}=fixture({poses:{
      history:scenePlacementHistory(id=>scene.find(id)?.object),
      settled:event=>{if(event.operation!=='commit')skipped.push(...(event.after.skippedStretchIds??[]));},
    }});
    const actor=placedMember(add,'actor',0);
    placedMember(add,'cube',2);
    scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
    pairPlacement(scene,edits);
    const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
    const axis=new Vector3(0,1,0),sign=pending?1:-1;
    const turn=sign*90.01*Math.PI/180,frame=aligned?turn:sign*89.99*Math.PI/180;
    const stretch=()=>edits.apply('@group:pair',{scale:[2,1,1]});
    edits.apply('@group:pair',{rotation:[0,frame,0]});
    stretch();
    if(pending)edits.undo();
    const start=new Vector3(8,0,4),placement=new Group();
    placement.position.copy(start);
    placement.quaternion.setFromAxisAngle(axis,turn);
    scene.put({...add('next'),object:placement});
    const live=createLiveActorRoot({THREE,placement});
    registerSceneObjectPoseHistory(placement,live.history);
    const seek=x=>live.apply({actorMatrix:new THREE.Matrix4().toArray(),
      bones:[{parent:null,localMatrix:new THREE.Matrix4().makeTranslation(x,1,.35).toArray()}]});
    const check=(position,factor)=>{
      const pose=live.read();
      assert.ok(new Vector3(...pose.position).distanceTo(position)<1e-9,pose.position.join(','));
      assert.ok(new Vector3(...pose.scale).distanceTo(new Vector3(factor,1,1))<1e-9);
      const q=new THREE.Quaternion(...pose.quaternion);
      for(const v of [new Vector3(1,0,0),new Vector3(0,0,1)]){
        assert.ok(v.clone().applyQuaternion(q).distanceTo(v.applyAxisAngle(axis,turn))<1e-9);
      }
    };
    seek(.5);
    selection.replace('actor','next');
    operations.removeOwned({id:'actor',root:actor.object});
    seek(.8);
    check(start,1);
    if(pending&&!aligned){
      assert.throws(stretch,/shear/);
      edits.cancel();
      check(start,1);
    }
    const factor=aligned?(pending?2:.5):1;
    const expected=start.clone().applyAxisAngle(axis,-frame).multiply(new Vector3(factor,1,1)).applyAxisAngle(axis,frame);
    assert.ok(edits[pending?'redo':'undo']());
    check(expected,factor);
    assert.deepEqual(skipped,aligned?[]:['next']);
    assert.ok(edits[pending?'undo':'redo']());
    check(start,1);
    seek(-.5);
    edits.apply('@group:pair',{position:[1,0,0]});
    check(start.clone().add(new Vector3(1,0,0)),1);
    assert.ok(edits.undo());
    check(start,1);
    if(pending&&aligned){stretch();check(expected,2);}
  });
}

test('Older group turns use the new location and keep a placement that cannot take an old stretch',()=>{
  const skipped=[];
  const {scene,edits,operations,add}=fixture({poses:{settled:event=>{
    if(event.operation!=='commit')skipped.push(event.after.skippedStretchIds??[]);
  }}});
  const actor=placedMember(add,'actor',0),cube=placedMember(add,'cube',2);
  scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
  pairPlacement(scene,edits);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  edits.apply('@group:pair',{scale:[2,1,1]});
  edits.apply('@group:pair',{rotation:[0,0,Math.PI/2]});
  const next=placedMember(add,'next',8);
  next.object.rotation.z=Math.PI/4;
  selection.replace('actor','next');
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  assert.ok(edits.undo());
  const {position,rotation}=next.object;
  assert.ok(Math.abs(position.y+8)<1e-9 && Math.abs(rotation.z+Math.PI/4)<1e-9);
  const turned=sceneObjectTransformState(next.object);
  assert.ok(edits.undo());
  assert.deepEqual(sceneObjectTransformState(next.object),turned);
  assert.equal(cube.object.position.x,2);
  assert.ok(edits.redo());assert.equal(cube.object.position.x,4);
  assert.ok(edits.redo());
  assert.equal(position.x,8);assert.equal(rotation.z,Math.PI/4);
  assert.deepEqual(skipped,[[],['next'],['next'],[]]);
  placedMember(add,'aligned',8).object.rotation.z=Math.PI/2;
  selection.replace('next','aligned');
  assert.ok(operations.removeOwned({id:'next',root:next.object}));
  assert.ok(edits.undo());assert.ok(edits.undo());
  assert.deepEqual(skipped.slice(-2),[[],[]]);
});

test('Undoing removal of a companion restores the group order around the replacement',async()=>{
  const {scene,edits,operations,add}=fixture();
  const actor=add('actor','live',null);add('cube');
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
  scene.select(['actor']);
  operations.remove('cube');
  add('next');
  selection.replace('actor','next');
  operations.removeOwned({id:'actor',root:actor.object});
  assert.ok(await edits.undo());
  assert.deepEqual(scene.groups[0].objectIds,['next','cube']);
  assert.equal(scene.activeObjectId,'next');
  assert.ok(await edits.redo());
  assert.deepEqual(scene.groups[0].objectIds,['next']);
});

test('A surviving group can still replay its placement and grouping after an owner closes',()=>{
  const {scene,edits,operations,add}=fixture();
  const actor=add('actor');add('cube');
  edits.register('@scene-groups',{read:()=>({groups:scene.groups}),check:v=>v,write:v=>scene.setGroups(v.groups)});
  edits.apply('@scene-groups',{groups:[{id:'pair',objectIds:['actor','cube']}]});
  let x=0;
  edits.register('@group:pair',{check:v=>v,read:()=>({members:Object.fromEntries(scene.groups[0].objectIds.map(id=>[id,{x}]))}),
    write:v=>{assert.deepEqual(Object.keys(v.members),scene.groups[0].objectIds);x=v.members.cube.x;}});
  edits.apply('@group:pair',{members:{actor:{x:1},cube:{x:1}}});
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  assert.ok(edits.undo());assert.equal(x,0);
  assert.ok(edits.undo());assert.equal(scene.groups.length,0);
  assert.ok(edits.redo());assert.deepEqual(scene.groups[0].objectIds,['cube']);
  assert.ok(edits.redo());assert.equal(x,1);
});

test('Replaying a mixed move after ungrouping forgets an expired group at the time it was selected',()=>{
  const {scene,edits,operations,add}=fixture();
  const actor=add('actor');add('cube');
  scene.select(['cube']);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  edits.register('@scene-groups',{read:()=>({groups:scene.groups}),check:v=>v,write:v=>scene.setGroups(v.groups)});
  edits.apply('@scene-groups',{groups:[{id:'pack',objectIds:['actor']}]});
  const pose=x=>({position:[x,0,0],rotation:[0,0,0],scale:[1,1,1]});
  let cube=pose(0);
  const transform=createSelectionTransformTarget({edits,selection:()=>scene.selection,groups:()=>scene.groups,
    preferences:()=>({pivot:'median',orientation:'world'}),check(){},
    read:id=>{
      if(id==='cube')return cube;
      assert.equal(scene.groups[0]?.id,'pack');
      return {...pose(0),members:{actor:pose(0)}};
    },write:(id,value)=>{if(id==='cube')cube=value;}});
  selection.set(['@group:pack','cube']);
  transform.apply({position:[3,0,0]});
  selection.set(['cube']);
  edits.apply('@scene-groups',{groups:[]});
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  assert.equal(edits.state().undoCount,1);
  assert.ok(edits.undo());assert.equal(cube.position[0],0);
  assert.ok(edits.redo());assert.equal(cube.position[0],3);
});

for(const undone of [false,true])test('A reversible removal can leave a creature alone in a group during '+(undone?'Redo':'Undo'),async()=>{
  const pose=x=>({position:[x,0,0],rotation:[0,0,0],scale:[1,1,1]});
  let box=pose(0);
  const {scene,edits,operations,add}=fixture({poses:{read:()=>box,write:(_,v)=>{box=v;}}});
  const actor=add('actor');add('cube');add('other');
  scene.setGroups([{id:'pair',objectIds:['actor','cube']}]);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  scene.select(['other']);
  selection.set(['@group:pair']);
  selection.set(['other']);
  assert.ok(operations.remove('cube'));
  selection.set(['@group:pair']);
  selection.set(['other']);
  edits.apply('other',pose(9));
  if(undone)while(edits.state().undoCount)assert.ok(await edits.undo());
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  if(!undone)while(edits.state().undoCount)assert.ok(await edits.undo());
  assert.equal(box.position[0],0);
  assert.deepEqual(scene.groups[0].objectIds,['cube']);
  assert.ok(await edits.redo());
  assert.equal(scene.activeGroupId,'pair','the earlier selection still has a Cube');
  while(edits.state().redoCount)assert.ok(await edits.redo());
  assert.equal(scene.groups.length,0);
  assert.equal(box.position[0],9);
});

for(const mode of ['group','direct','replacement'])test('Visibility replay retains the Cube edit after '+mode+' retirement',()=>{
  const {scene,edits,operations,add}=fixture();
  const actor=add('actor');add('cube');add('other');add('hidden');
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  if(mode==='group')scene.setGroups([{id:'pair',objectIds:['actor']}]);
  scene.select(['other',mode==='group'?'@group:pair':'actor']);
  let hidden=['hidden'];
  const api=installSceneVisibility({document:new EventTarget(),edits,scene:()=>({objects:scene.objects,groups:scene.groups,fields:[]}),
    readHidden:()=>hidden,writeHidden:ids=>{hidden=ids;},selection:()=>scene.selection,setSelection:(ids,id)=>scene.select(ids,id)});
  api.set('cube',false);
  if(mode==='replacement'){add('next');selection.replace('actor','next');}
  assert.ok(operations.removeOwned({id:'actor',root:actor.object}));
  scene.select([]);
  const selected=mode==='replacement'?['other','next']:['other'];
  assert.ok(edits.undo());
  assert.deepEqual(hidden,['hidden']);assert.deepEqual(scene.selection.ids,selected);
  assert.equal(scene.selection.activeId,selected.at(-1));
  assert.ok(edits.redo());
  assert.deepEqual(hidden,['hidden','cube']);assert.deepEqual(scene.selection.ids,selected);
});

test('A rejected visibility selection leaves the previous hidden set and Undo intact',()=>{
  const {scene,edits,add}=fixture();
  add('cube');add('other');scene.select(['other']);
  let hidden=[],reject=false;
  const api=installSceneVisibility({document:new EventTarget(),edits,scene:()=>({objects:scene.objects,groups:scene.groups,fields:[]}),
    readHidden:()=>hidden,writeHidden:ids=>{hidden=ids;},selection:()=>scene.selection,
    setSelection:(ids,id)=>{if(reject)throw Error('selection unavailable');scene.select(ids,id);}});
  api.set('cube',false);
  reject=true;
  assert.throws(()=>edits.undo(),/selection unavailable/);
  assert.deepEqual(hidden,['cube']);
  assert.equal(edits.state().undoCount,1);
  reject=false;
  assert.ok(edits.undo());assert.deepEqual(hidden,[]);
});

test('A temporary detach during an asynchronous history operation does not discard the replaying stack',async()=>{
  const {scene,edits,operations,add}=fixture();
  add('temporary');
  let present=true;
  edits.register('@rebuild',{read:()=>present,check:value=>value,async write(value){
    await Promise.resolve();
    if(!value)operations.remove('temporary',{recordHistory:false});
    else add('temporary');
    present=value;
  }});
  edits.recordApplied('@rebuild',false,true);
  assert.ok(await edits.undo());
  assert.equal(scene.find('temporary'),undefined);
  assert.ok(await edits.redo());
  assert.ok(scene.find('temporary'));
});

test('Reversible removal keeps selection history until the member returns',async()=>{
  const {scene,edits,operations,add}=fixture();
  add('cube');add('actor');scene.select(['cube']);
  const selection=createSceneSelectionHistory({scene,edits,write:v=>scene.select(v.ids,v.activeId)});
  selection.set(['actor']);
  operations.remove('actor');
  assert.ok(await edits.undo());
  assert.equal(scene.activeObjectId,'actor');
  assert.ok(await edits.undo());
  assert.equal(scene.activeObjectId,'cube');
  assert.ok(await edits.redo());
  assert.equal(scene.activeObjectId,'actor');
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
