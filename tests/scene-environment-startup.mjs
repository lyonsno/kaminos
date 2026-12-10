// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import * as THREE from '../lib/three.webgpu.js';
import {applySceneEnvironmentMap} from '../src/scene-environment-map.mjs';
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
 const c={sceneWorkerRequested:false,authoringBusy:false,vantageCaptureHeld:false,scenePlacementTools:null,
  environmentLoader:{holdFull(){held++;return()=>held--;}},sceneDocument:{restore:()=>pending},
  requestAnimationFrame:fn=>frames.push(fn),setTimeout:fn=>fn()};
 vm.runInNewContext(source.slice(start,end),c);const restored=c.loadSceneFile({},{});
 assert.equal(held,1);finish(true);assert.equal(await restored,true);assert.equal(held,1);
 frames.shift()();assert.equal(held,0);
});

test('the constant placeholder clears an atlas with the HDR sampling convention',()=>{
 const start=source.indexOf('function createPendingEnvironment('),end=source.indexOf('\nfunction createProceduralEnv(',start);
 const previous={target:{name:'previous pass'},face:2,level:1,color:new THREE.Color().setRGB(.1,.2,.3),alpha:.5};
 let {target,face,level,color,alpha}=previous;
 const clears=[];
 const renderer={
  getRenderTarget:()=>target,getActiveCubeFace:()=>face,getActiveMipmapLevel:()=>level,
  setRenderTarget:(next,f=0,l=0)=>{target=next;face=f;level=l;},
  getClearColor:out=>out.copy(color),getClearAlpha:()=>alpha,
  setClearColor:(next,a)=>{color=next;alpha=a;},
  clear:(...flags)=>clears.push({target,flags,color:color.toArray(),alpha}),
 };
 const c={THREE,renderer,pmremGenerator:{fromEquirectangular(){assert.fail('constant radiance must not run PMREM');}}};
 vm.runInNewContext(source.slice(start,end),c);const atlas=c.createPendingEnvironment();
 const texture=atlas.texture??atlas;
 assert.equal(texture.isRenderTargetTexture,true,'preserve the directional sampling convention when HDR arrives');
 assert.equal(texture.mapping,THREE.CubeUVReflectionMapping);
 assert.equal(texture.colorSpace,THREE.LinearSRGBColorSpace);
 assert.equal(texture.type,THREE.HalfFloatType);
 assert.equal(atlas.width,3*16*7);
 assert.equal(atlas.height,4*16);
 assert.equal(texture.minFilter,THREE.LinearFilter);
 assert.equal(texture.magFilter,THREE.LinearFilter);
 assert.equal(texture.generateMipmaps,false);
 assert.deepEqual(clears,[{target:atlas,flags:[true,false,false],color:[.18,.18,.18],alpha:1}]);
 assert.equal(target,previous.target);assert.equal(face,previous.face);assert.equal(level,previous.level);
 assert.deepEqual(color.toArray(),previous.color.toArray());assert.equal(alpha,previous.alpha);
 const scene=new THREE.Scene(),node=applySceneEnvironmentMap(scene,texture);
 const builder={renderer:{},context:{getUV:()=>THREE.TSL.vec3(1,2,3),getTextureLevel:()=>THREE.TSL.float(.5)}};
 const flipCount=graph=>{let count=0;graph.node.rawInputs[1].traverse(child=>{if(child.method==='negate')count++;});return count;};
 const initial=node.setup(builder),key=node.getCacheKey();
 // Production PMREM textures have the RenderTarget convention.
 const preview=new THREE.RenderTarget(336,128);preview.texture.mapping=THREE.CubeUVReflectionMapping;
 assert.equal(applySceneEnvironmentMap(scene,preview.texture),node);
 node.updateBefore({});
 assert.equal(node.getCacheKey(),key);assert.equal(node._texture.value,preview.texture);
 assert.equal(flipCount(initial),1);assert.equal(flipCount(initial),flipCount(node.setup(builder)));
 atlas.dispose();preview.dispose();node.dispose();
});
