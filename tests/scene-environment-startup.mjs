// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as THREE from '../lib/three.core.js';
import {readFileSync} from 'node:fs';
const source=readFileSync(process.env.KAMINOS_STARTUP_TEST_INDEX || new URL('../index.html',import.meta.url),'utf8');
const code=source.slice(source.indexOf('async function loadEnvironment('),source.indexOf('\nfunction applyEnvMap('));
test('environment selection returns while actual HDR resource is unresolved',async()=>{
 let done=false;const node={style:{},classList:{toggle(){}}};
 const c={HDR_ENVS:{sunset:{url:'sunset.hdr',label:'Sunset'}},environmentLoadToken:0,envCache:{},
  sceneEnvironment:{select(){}},document:{querySelectorAll:()=>[],getElementById:()=>node},
  readEnvironmentRecipe:()=>({intensity:1}),RGBELoader:class {load(){}},
  environmentLoader:{select:()=>({name:'sunset',pending:true})}};
 vm.runInNewContext(code,c);c.loadEnvironment('sunset').then(()=>done=true);await new Promise(r=>setImmediate(r));
 assert.equal(done,true,'selected environment must not hold scene restoration behind its HDR download');
});
test('ordinary scene restore holds full-detail work until restoration settles and a frame can paint',async()=>{
 const start=source.indexOf('async function loadSceneFile('),end=source.indexOf('\nasync function applySceneDocument(',start);
 let held=0,finish;const frames=[];const pending=new Promise(r=>finish=r);
 const c={authoringBusy:false,vantageCaptureHeld:false,scenePlacementTools:null,
  environmentLoader:{holdFull(){held++;return()=>held--;}},sceneDocument:{restore:()=>pending},
  requestAnimationFrame:fn=>frames.push(fn),setTimeout:fn=>fn()};
 vm.runInNewContext(source.slice(start,end),c);const restored=c.loadSceneFile({},{});
 assert.equal(held,1);finish(true);assert.equal(await restored,true);assert.equal(held,1);
 frames.shift()();assert.equal(held,0);
});

test('the initial environment supplies a neutral cubeUV atlas without a render',()=>{
 const start=source.indexOf('function createPendingEnvironment('),end=source.indexOf('\nfunction createProceduralEnv(',start);
 const c={THREE,pmremGenerator:{fromEquirectangular(){assert.fail('constant radiance must not run PMREM');}}};
 vm.runInNewContext(source.slice(start,end),c);const texture=c.createPendingEnvironment();
 // A valid atlas has room for 16 px faces and CubeUV's seven extra roughness levels.
 assert.equal(texture.mapping,THREE.CubeUVReflectionMapping);
 assert.equal(texture.colorSpace,THREE.LinearSRGBColorSpace);
 assert.equal(texture.type,THREE.HalfFloatType);
 assert.equal(texture.image.width,3*16*7);
 assert.equal(texture.image.height,4*16);
 assert.equal(texture.minFilter,THREE.LinearFilter);
 assert.equal(texture.magFilter,THREE.LinearFilter);
 assert.equal(texture.generateMipmaps,false);
 assert.ok(texture.version>0,'the first draw must upload the atlas');
 assert.equal(texture.image.data.length,texture.image.width*texture.image.height*4);
 const gray=THREE.DataUtils.toHalfFloat(.18),one=THREE.DataUtils.toHalfFloat(1);
 assert.ok(texture.image.data.every((value,index)=>value===(index%4===3?one:gray)));
 texture.dispose();
});
