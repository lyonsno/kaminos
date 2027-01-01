// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry, Mesh, MeshBasicMaterial, PerspectiveCamera, Vector3, DoubleSide} from '../lib/three.webgpu.js';

const feature = await import('../src/surface-view-pair.mjs').catch(e => {
  if (e.code !== 'ERR_MODULE_NOT_FOUND' || !e.url?.endsWith('/src/surface-view-pair.mjs')) throw e;
  return {};
});
function setup() {
  assert.equal(typeof feature.createSurfaceViewPair, 'function', 'shared surface comparison is available');
  const mesh = new Mesh(new BoxGeometry(2,2,2), new MeshBasicMaterial({side:DoubleSide}));
  mesh.scale.set(1.2,.9,1.4);
  mesh.rotation.y=.32;
  const camera=new PerspectiveCamera(40,1.7,.02,200);
  camera.position.set(.4,3,4); camera.lookAt(0,0,0); camera.updateMatrixWorld();
  let view={position:camera.position.toArray(),target:[0,0,0],up:[0,1,0],fov:40,zoom:1,near:.02,far:200};
  const tool=feature.createSurfaceViewPair({camera,mesh,readView:()=>view,setView(v){
    view=structuredClone(v);camera.position.fromArray(v.position);camera.lookAt(...v.target);camera.updateMatrixWorld();return view;
  }});
  return {tool,mesh,camera};
}
test('off-center pick retains incoming local X across distinct centered views on a transformed mesh',()=>{
  const {tool,mesh}=setup();
  tool.pick({ndc:[.1,.12],degrees:28});
  const a=tool.show('A'),b=tool.show('B');
  assert.equal(a.visible,true);assert.equal(b.visible,true);
  assert.deepEqual(a.view.target,b.view.target);assert.notDeepEqual(a.view.position,b.view.position);
  const incoming=s=>mesh.worldToLocal(new Vector3(...s.view.target)).sub(mesh.worldToLocal(new Vector3(...s.view.position))).normalize();
  assert.ok(Math.abs(incoming(a).x-incoming(b).x)<1e-10);
  assert.ok(Math.abs(incoming(a).z-incoming(b).z)>.1);
  assert.equal(a.view.fov,b.view.fov);
  assert.deepEqual(tool.show('A').view,a.view);
});
test('reports occlusion, rejects empty picks and invalidates a replaced surface',()=>{
  const {tool,mesh}=setup();
  assert.throws(()=>tool.pick({ndc:[.99,.99],degrees:30}),/surface/i);
  tool.pick({ndc:[0,0],degrees:170});
  assert.equal(tool.show('B').visible,false);
  assert.throws(()=>tool.show('C'),/A or B/);
  mesh.geometry=new BoxGeometry(1,1,1);
  assert.equal(tool.read(),null);
  assert.throws(()=>tool.show('A'),/pick/i);
});
test('the recorded line of sight expires on native scene edits even when the camera stays put',()=>{
  const {tool,mesh,camera}=setup();
  tool.pick({ndc:[0,0]});
  assert.equal(tool.observationState(),'fixed');
  mesh.visible=false;
  assert.equal(tool.observationState(),'hidden');
  mesh.visible=true;mesh.position.x+=1;
  assert.equal(tool.observationState(),'moved');
  tool.show('A');
  assert.equal(tool.observationState(),'fixed');
  camera.near=50;camera.updateProjectionMatrix();
  assert.equal(tool.observationState(),'free');
  mesh.geometry.attributes.position.needsUpdate=true;
  assert.equal(tool.observationState(),'empty');
});
test('background navigation indexing preserves a picked point when triangle order is identical',()=>{
  const {tool,mesh}=setup();
  mesh.geometry=mesh.geometry.toNonIndexed();
  tool.pick({ndc:[0,0]});
  mesh.geometry.setIndex(Array.from({length:mesh.geometry.attributes.position.count},(_,i)=>i));
  assert.equal(tool.observationState(),'fixed');
  mesh.geometry.index.needsUpdate=true;
  assert.equal(tool.observationState(),'empty');
});
test('restoring a free inspection retains both sides of the held point, while an observation still opens on B',()=>{
 const {tool}=setup();
 tool.pick({ndc:[.1,.12],degrees:28});
 const a=tool.show('A').view,b=tool.show('B').view,recipe=tool.read();
 const free={...b,position:[1,1,4]};
 const restored=setup();
 restored.tool.restore(recipe,{resumeView:free});
 assert.deepEqual(restored.camera.position.toArray(),free.position);
 assert.equal(restored.tool.observationState(),'free');
 assert.deepEqual(restored.tool.show('A').view,a);
 assert.deepEqual(restored.tool.show('B').view,b);
 const observation=setup();
 observation.tool.restore(recipe);
 assert.deepEqual(observation.camera.position.toArray(),b.position);
 assert.equal(observation.tool.observationState(),'fixed');
});
