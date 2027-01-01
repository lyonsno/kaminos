// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {orbitCamera,zoomCamera} from '../src/scene-navigation.mjs';
const unavailable=()=>{throw Error('Shared scene host adapter is unavailable on baseline');};
const {createWorkbenchFrameService=unavailable,createWorkbenchSceneHost=unavailable,disposeOwnedSceneTree=unavailable}=await import('../src/workbench-scene-host.mjs').catch(error=>{
 if(error.code==='ERR_MODULE_NOT_FOUND'&&error.url?.endsWith('/src/workbench-scene-host.mjs'))return {};
 throw error;
});
function harness(extra={}){
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(45,1,.1,100);
 camera.position.set(0,1,5);
 const controls={target:new THREE.Vector3(),enableDamping:true,update(){camera.lookAt(this.target);}};
 const rows=new Map(),loads=[],removed=[];let id=0;
 const register=(root,metadata)=>{const row={...metadata,id:'mesh-'+(++id),object:root};rows.set(row.id,row);return row;};
 const frameService=createWorkbenchFrameService({onError(){}});
 const host=createWorkbenchSceneHost({scene,camera,controls,
  loadAsset:async(url,options)=>{loads.push({url,options});const root=new THREE.Group();scene.add(root);const row=register(root,{source:url});return {id:row.id,root,clips:[],source:url};},
  registerObject:register,findObject:root=>[...rows.values()].find(row=>row.object===root),
  removeObject:handle=>{const row=rows.get(handle.id);if(row?.object!==handle.root)return false;rows.delete(handle.id);scene.remove(handle.root);removed.push(handle.id);return true;},
  redraw(){},onFrame:frameService.onFrame,...extra,
 });
 return {host,scene,camera,controls,rows,loads,removed,register,frameService};
}
test('a renderer experiment borrows the current app render context without creating another device or camera',()=>{
 let renderer={backend:{device:{identity:'first'}}};
 const h=harness({renderContext:()=>({renderer})});
 assert.equal(h.host.rendering?.().renderer,renderer);
 renderer={backend:{device:{identity:'replacement'}}};
 assert.equal(h.host.rendering().renderer,renderer);
});
test('host frame clock uses seconds, excludes unsubscribe time and isolates a failed producer',()=>{
 const failures=[],frames=[],service=createWorkbenchFrameService({onError:error=>failures.push(error.message)});
 const cancel=service.onFrame(frame=>frames.push(frame));service.onFrame(()=>{throw Error('domain failure');});
 service.tick(1000);service.tick(1025);assert.equal(frames[0].deltaSeconds,0);assert.equal(frames[1].deltaSeconds,.025);
 assert.deepEqual(failures,['domain failure']);cancel();service.tick(5000);
 service.onFrame(frame=>frames.push(frame));service.tick(6000);assert.equal(frames.at(-1).deltaSeconds,0);
});
test('actual scene host loads native coordinates and releases only its owned registration',async()=>{
 const h=harness(),session=h.host.open();const root=new THREE.Group();h.scene.add(root);const borrowed=h.register(root,{source:'existing.glb'});
 const existing=await session.attach(root,{owned:false});assert.equal(existing.id,borrowed.id);
 const asset=await session.loadAsset('/retained/body.glb');assert.equal(asset.owned,true);
 assert.equal(h.loads[0].options.normalize,false);assert.equal(h.loads[0].options.arrival,null);
 await session.dispose();assert.equal(h.scene.children.includes(root),true);assert.equal(h.removed.length,1);
});
test('owned attachment cannot acquire an unrelated existing registration or parent',async()=>{
 const h=harness(),session=h.host.open(),root=new THREE.Group();h.scene.add(root);h.register(root,{source:'existing.glb'});
 await assert.rejects(session.attach(root,{owned:true}),/already|parent/);
 assert.equal(h.scene.children.includes(root),true);
});
test('shared camera rejects an invalid view before mutation and round trips the applied view',()=>{
 const h=harness(),session=h.host.open(),before=session.readView();
 assert.throws(()=>session.setView({...before,position:[0,NaN,1]}),/view|finite/);
 assert.deepEqual(session.readView(),before);
 const view={...before,position:[2,3,4],target:[0,.2,0],fov:55,zoom:1.2};
 assert.deepEqual(session.setView(view),view);
 h.camera.up.set(-0.56,0.82,-0.02).normalize();
 const upright=session.setView({position:[3.8,2.4,4.8],target:[0,0.65,0]});
 assert.deepEqual(upright.up,[0,1,0],'setView without explicit up must reset tilted orbit camera.up to upright');
 const right=new THREE.Vector3(1,0,0).applyQuaternion(h.camera.quaternion);
 assert.ok(Math.abs(right.y)<1e-9,`setView must keep horizon level, got right.y=${right.y}`);
});
test('fresh controls restore a navigated close-up without changing the first frame or later frames',()=>{
 const camera=new THREE.PerspectiveCamera(43,1.5,.01,80);
 camera.position.set(.2,.9,2.8);
 const controls=new OrbitControls(camera);
 controls.target.set(.01,.02,-.05);
 controls.update();
 orbitCamera(camera,controls.target,controls.target.clone(),.05,.10);
 zoomCamera(camera,controls.target,Math.exp(-.15*15));
 controls.update();
 camera.updateMatrixWorld(true);
 const shot=harness({camera,controls}).host.open().readView();
 const distance=camera.position.distanceTo(controls.target);
 assert.ok(distance>.02&&distance<.5,'the saved shot must be closer than the startup limit');
 const fresh=new THREE.PerspectiveCamera(50,camera.aspect,.2,1000);
 fresh.position.z=5;
 const orbit=new OrbitControls(fresh);
 orbit.enableDamping=true;
 orbit.minDistance=.5;
 const {host}=harness({camera:fresh,controls:orbit});
 const session=host.open();
 function check(view){
  assert.ok(fresh.position.distanceTo(camera.position)<1e-12,
   'restored eye distance '+fresh.position.distanceTo(orbit.target)+' should be '+distance);
  assert.deepEqual(view.target,shot.target);
  assert.deepEqual(view.up,shot.up);
  assert.deepEqual(fresh.projectionMatrix.elements,camera.projectionMatrix.elements);
  for(const [i,x] of fresh.matrixWorldInverse.elements.entries())
   assert.ok(Math.abs(x-camera.matrixWorldInverse.elements[i])<1e-12,'changed view matrix at '+i);
 }
 check(session.setView(shot));
 assert.equal(orbit.enableDamping,true);
 for(let i=0;i<5;i++){orbit.update();fresh.updateMatrixWorld(true);}
 check(session.readView());
 // A later lens can also raise the approach limit. Use the new near plane
 // even if the previous lens allowed a closer look.
 session.setView({...shot,near:.25,position:[.01,.02,.65]});
 zoomCamera(fresh,orbit.target,.1);orbit.update();
 assert.ok(Math.abs(fresh.position.distanceTo(orbit.target)-.5)<1e-12);
 assert.equal(orbit.minDistance,.5);
 check(session.setView(shot));
});
test('owned tree cleanup preserves shared geometry, materials and textures',()=>{
 const geometry=new THREE.BoxGeometry(),material=new THREE.MeshStandardMaterial(),texture=new THREE.Texture();material.map=texture;
 const a=new THREE.Mesh(geometry,material),b=new THREE.Mesh(geometry,material),events=[];
 for(const [resource,name]of [[geometry,'geometry'],[material,'material'],[texture,'texture']])resource.addEventListener('dispose',()=>events.push(name));
 disposeOwnedSceneTree(a,[b]);assert.deepEqual(events,[]);assert.equal(material.map,texture);
 disposeOwnedSceneTree(a,[]);assert.deepEqual(events.sort(),['geometry','material','texture']);
});
