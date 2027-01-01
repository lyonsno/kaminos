// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import {prepareNavigationGeometry} from '../src/scene-navigation.mjs';
import {pickSceneWorkerObject} from '../src/scene-worker-picking.mjs';
import {captureSceneWorkerCamera} from '../src/scene-worker-page.mjs';
import {Worker as NodeWorker} from 'node:worker_threads';

function fixture(indexed){
 const camera=new THREE.PerspectiveCamera(50,1,.1,100);camera.position.z=5;camera.updateMatrixWorld(true);
 const geometry=new THREE.BoxGeometry(),materials=Array.from({length:6},()=>new THREE.MeshBasicMaterial({side:THREE.FrontSide}));materials[4].side=THREE.BackSide;
 const front=new THREE.Mesh(indexed?geometry:geometry.toNonIndexed(),materials),back=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());back.position.z=-3;
 front.updateMatrixWorld(true);back.updateMatrixWorld(true);
 const ordinary={camera,workingScene:{objects:[{id:'front',object:front},{id:'back',object:back}],selection:{ids:[]}},visible:()=>true};
 const input={ndc:{x:0,y:0},viewport:{width:100,height:100},camera:captureSceneWorkerCamera(camera,new THREE.Vector3())};
 const ray=new THREE.Raycaster(new THREE.Vector3(0,0,5),new THREE.Vector3(0,0,-1),.1,100);
 const hits=()=>ray.intersectObject(front,false).map(h=>({face:h.faceIndex,material:h.face.materialIndex,distance:h.distance})).sort((a,b)=>a.face-b.face||a.material-b.material);
 return {front,back,materials,ray,hits,pick:()=>pickSceneWorkerObject({THREE,ordinary,input}),dispose(){for(const mesh of [front,back]){mesh.geometry.dispose();for(const m of [].concat(mesh.material))m.dispose();}if(!indexed)geometry.dispose();}};
}
async function exercise(indexed){
 const f=fixture(indexed);try{
  const positions=Array.from(f.front.geometry.attributes.position.array),indices=f.front.geometry.index?Array.from(f.front.geometry.index.array):null;
  const expected=f.hits();assert.equal(f.pick(),'back');for(const mesh of [f.front,f.back]){
   assert.deepEqual(await prepareNavigationGeometry(mesh),[true],'navigation index preparation must succeed');
   assert.equal(typeof mesh.geometry.boundsTree?.raycast,'function','successful preparation installs a usable bounds tree');
   assert.notEqual(mesh.raycast,THREE.Mesh.prototype.raycast,'successful preparation installs accelerated raycasting');
  }
  assert.equal(f.pick(),'back','material-group side culling must survive index installation');assert.deepEqual(f.hits(),expected,'face/material identity must agree with the original raycast');
  assert.deepEqual(Array.from(f.front.geometry.attributes.position.array),positions);
  if(indices)assert.deepEqual(Array.from(f.front.geometry.index.array),indices,'render triangle order stays unchanged');
  else if(f.front.geometry.index)assert.deepEqual(Array.from(f.front.geometry.index.array),Array.from({length:positions.length/3},(_,i)=>i));
  for(const material of f.materials)material.side=THREE.DoubleSide;
  const accelerated=f.hits();const method=f.front.raycast;f.front.raycast=THREE.Mesh.prototype.raycast;const native=f.hits();f.front.raycast=method;assert.deepEqual(accelerated,native);
  f.ray.firstHitOnly=true;const closest=f.ray.intersectObject(f.front,false)[0];assert.equal(closest.face.materialIndex,4);assert.equal(closest.distance,4.5);
 }finally{f.dispose();}
}
test('fallback index preserves grouped-material picking for indexed and nonindexed source triangles',async()=>{await exercise(true);await exercise(false);});

async function exerciseNormalizedPositions(){
 // Two objects under the same pixel. Integer coordinates are stored in
 // normalized units, so indexing raw shorts would miss the whole front mesh.
 const positions=[];
 for(let i=0;i<32;i++){
  const x=8192+i*512;
  positions.push(x,8192,0, x+512,8192,0, x+256,24576,0);
 }
 const geometry=new THREE.BufferGeometry();
 geometry.setAttribute('position',new THREE.BufferAttribute(new Int16Array(positions),3,true));
 const front=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial());
 const back=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());
 const target=new THREE.Vector3(.5078125,.5,0);
 const camera=new THREE.PerspectiveCamera(50,1,.1,100);
 camera.position.copy(target);camera.position.z=5;camera.updateMatrixWorld(true);
 back.position.copy(target);back.position.z=-3;back.updateMatrixWorld(true);
 const ordinary={camera,workingScene:{objects:[{id:'front',object:front},{id:'back',object:back}],selection:{ids:[]}},visible:()=>true};
 const input={ndc:{x:0,y:0},viewport:{width:100,height:100},camera:captureSceneWorkerCamera(camera,target)};
 const pick=()=>pickSceneWorkerObject({THREE,ordinary,input});
 try{
  assert.equal(pick(),'front','unindexed selection');
  await Promise.all([front,back].map(async mesh=>assert.deepEqual(await prepareNavigationGeometry(mesh),[true])));
  assert.equal(pick(),'front','indexed selection must use normalized position coordinates');
 }finally{for(const mesh of [front,back]){mesh.geometry.dispose();mesh.material.dispose();}}
}

test('actual committed navigation worker serialization preserves material groups and triangle identity',async()=>{
 const owned=new Set(),previous=globalThis.Worker;let rejectBuild=false;
 class BrowserWorker{
  constructor(url){
   const code=`import {parentPort,workerData} from 'node:worker_threads';globalThis.self={postMessage:(data,transfer)=>parentPort.postMessage(data,transfer)};Object.defineProperty(self,'onmessage',{set(fn){parentPort.on('message',data=>data.rejectBuild?parentPort.postMessage({id:data.id,error:'test-injected index-build failure'}):fn({data}));parentPort.postMessage({adapterReady:true});}});await import(workerData.url);`;
   this.worker=new NodeWorker(new URL('data:text/javascript,'+encodeURIComponent(code)),{type:'module',workerData:{url:String(url)}});owned.add(this.worker);
   this.ready=new Promise((resolve,reject)=>{this.worker.on('message',data=>data.adapterReady?resolve():this.onmessage?.({data}));this.worker.on('error',e=>{reject(e);this.onerror?.(e);});});
  }
  postMessage(data,transfer){void this.ready.then(()=>this.worker.postMessage({...data,rejectBuild},transfer));}
  terminate(){return this.worker.terminate();}
 }
 globalThis.Worker=BrowserWorker;
 try{await exercise(true);await exercise(false);await exerciseNormalizedPositions();rejectBuild=true;await assert.rejects(()=>exercise(true),/navigation index preparation must succeed/);}
 finally{globalThis.Worker=previous;await Promise.all([...owned].map(w=>w.terminate()));}
});
