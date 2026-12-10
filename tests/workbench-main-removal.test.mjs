// kaminos-test: node
// Exercise actual application removal and history release, not just the disposer.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import {createSceneMembershipOperations, membershipEditTargetId} from '../src/scene-membership-operations.mjs';
import {createWorkingScene} from '../src/working-scene.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {disposeOwnedSceneTree} from '../src/workbench-scene-host.mjs';
const pose={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};
function fixture(){
 const scene=new THREE.Scene(),texture=new THREE.Texture(),geometry=new THREE.BoxGeometry(),material=new THREE.MeshBasicMaterial({map:texture});
 const owned=new THREE.Group(),shared=new THREE.Mesh(geometry,material),borrowed=new THREE.Mesh(geometry,material);owned.add(shared);scene.add(owned,borrowed);
 const uniqueGeometry=new THREE.BoxGeometry(),uniqueMaterial=new THREE.MeshBasicMaterial();owned.add(new THREE.Mesh(uniqueGeometry,uniqueMaterial));
 const disposed=[];for(const [name,value]of Object.entries({texture,geometry,material,uniqueGeometry,uniqueMaterial}))value.addEventListener('dispose',()=>disposed.push(name));
 const edits=createSceneEdits({read:()=>pose,write(){}}),rows=[{id:'owned',type:'glb',object:owned},{id:'borrowed',type:'glb',object:borrowed}];
 const workingScene=createWorkingScene();workingScene.replaceObjects(rows);
 const c={scene,workingScene};
 const scopedDisposer=root=>disposeOwnedSceneTree(root,[scene,...workingScene.retainedObjects().map(row=>row.object)],[scene.environment,scene.background]);
 const membership=createSceneMembershipOperations({scene:workingScene,
  records:{serialize:entry=>({id:entry.id,type:entry.type}),reloadable:()=>false},
  roots:{detach:entry=>scene.remove(entry.object),dispose:()=>{throw Error('owner scoped disposal required');}},
  domains:{glb:{retainRoot:true}},
 });
 membership.attachHistory(edits);
 c.membershipEditTargetId=membershipEditTargetId;
 return {c,edits,membership,owned,borrowed,texture,geometry,material,disposed,
  close:()=>membership.removeOwned({id:'owned',root:owned},scopedDisposer)};
}
function intact(f){assert.equal(f.material.map,f.texture);assert.ok(!f.disposed.some(v=>['geometry','material','texture'].includes(v)));assert.equal(f.borrowed.parent,f.c.scene);}
test('unreferenced owner GLB releases immediately without destroying a registered comparison clone',()=>{
 const f=fixture();assert.equal(f.close(),true);assert.equal(Boolean(f.c.workingScene.retained('owned')),false,'owner without Undo references is released immediately');assert.ok(f.disposed.includes('uniqueGeometry'));assert.ok(f.disposed.includes('uniqueMaterial'));intact(f);
 f.edits.begin('borrowed');intact(f);f.edits.cancel();intact(f);
});
test('history-retained owner keeps its scoped disposer through eventual release',()=>{
 const f=fixture(),id=f.c.membershipEditTargetId('owned');let present=1;
 f.edits.register(id,{allowMissing:true,check:value=>value,read:()=>present,write:value=>{present=value;}});f.edits.recordApplied(id,null,1,'Insert owner');
 assert.equal(f.close(),true);assert.equal(Boolean(f.c.workingScene.retained('owned')),true);assert.deepEqual(f.disposed,[]);
 f.edits.begin('borrowed');assert.equal(Boolean(f.c.workingScene.retained('owned')),true);f.edits.cancel();
 f.edits.undo();assert.equal(f.edits.state().redoCount,1);assert.equal(Boolean(f.c.workingScene.retained('owned')),true);intact(f);
 f.edits.redo();assert.equal(f.edits.state().undoCount,1);assert.equal(Boolean(f.c.workingScene.retained('owned')),true);intact(f);
 f.edits.clear();assert.equal(Boolean(f.c.workingScene.retained('owned')),false);assert.ok(f.disposed.includes('uniqueGeometry'));assert.ok(f.disposed.includes('uniqueMaterial'));intact(f);
});
test('owner release protects resources held by another Undo root and borrowed scene textures',()=>{
 const f=fixture(),retained=new THREE.Mesh(f.geometry,f.material),id=f.c.membershipEditTargetId('retained');let present=1;
 f.c.scene.remove(f.borrowed);f.c.workingScene.forget('borrowed');f.c.scene.environment=f.texture;
 f.edits.register(id,{allowMissing:true,check:value=>value,read:()=>present,write:value=>{present=value;}});f.edits.recordApplied(id,null,1,'Retain other root');
 f.c.workingScene.retain({id:'retained',type:'glb',object:retained});
 f.close();assert.equal(Boolean(f.c.workingScene.retained('owned')),false);assert.equal(Boolean(f.c.workingScene.retained('retained')),true);assert.equal(f.material.map,f.texture);assert.ok(!f.disposed.some(v=>['geometry','material','texture'].includes(v)));assert.ok(f.disposed.includes('uniqueGeometry'));
});
