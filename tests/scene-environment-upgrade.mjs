// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {loadSceneAppearance} from './helpers/load-scene-appearance.mjs';
import {createSceneEnvironmentState} from '../src/scene-environment-state.mjs';
const {THREE,createSceneAppearanceResources,SCENE_HDR_PRESETS}=await loadSceneAppearance();
function appearance(options){
 return createSceneAppearanceResources({THREE,readRenderer:()=>({}),readPMREM:()=>null,readEntries:()=>[],
  readStudio:()=>({}),readLighting:()=>({}),environmentState:createSceneEnvironmentState({presets:SCENE_HDR_PRESETS}),...options});
}
import {applySceneEnvironmentMap} from '../src/scene-environment-map.mjs';
import {applySceneEnvironmentBackground} from '../src/scene-environment-background.mjs';
const source=readFileSync(new URL('../index.html',import.meta.url),'utf8');
test('upgrading the environment preserves scene material versions and the authored intensity',()=>{
 const material=new THREE.MeshStandardMaterial(),root=new THREE.Mesh(new THREE.BoxGeometry(),material);
 const version=material.version,scene=new THREE.Scene(),map={};let dirty=0;
 const owner=appearance({readScene:()=>scene,readEntries:()=>[{object:root}],redraw:()=>dirty++});
 owner.applyEnvironmentMap(map,.7);
 assert.equal(scene.environment,map);assert.equal(scene.environmentIntensity,.7);assert.equal(material.envMapIntensity,.7);
 assert.equal(material.version,version,'a new lighting texture must not invalidate every material shader');assert.equal(dirty,1);
 root.geometry.dispose();material.dispose();
});
test('preview and full scene lighting share a graph and cache key while size uniforms update',()=>{
 const scene=new THREE.Scene(),map=hdrTexture(),full=new THREE.DataTexture(new Uint16Array(4),768,1024);map.mapping=full.mapping=THREE.CubeUVReflectionMapping;
 const first=applySceneEnvironmentMap(scene,map);first.updateBefore({});const key=first.getCacheKey();
 const next=applySceneEnvironmentMap(scene,full);assert.equal(next,first);next.updateBefore({});
 assert.equal(next.getCacheKey(),key);assert.equal(next._texture.value,full);assert.equal(next._height.value,1/1024);assert.equal(scene.environment,full);
 map.dispose();full.dispose();
});
test('preview to full backdrop replaces the PMREM texture without replacing its shader graph',()=>{
 const scene=new THREE.Scene(),recipe={showBackground:true,intensity:.7,backgroundBlur:.2,backgroundBrightness:1,backgroundContrast:1.3};
 const preview=new THREE.Texture(),full=new THREE.Texture();
 applySceneEnvironmentBackground(scene,recipe,preview);const graph=scene.backgroundNode;
 applySceneEnvironmentBackground(scene,recipe,full);assert.equal(scene.background,full);
 assert.equal(scene.backgroundNode,graph,'map upgrades should reuse backdrop graph and uniforms');
 applySceneEnvironmentBackground(scene,{...recipe,showBackground:false},full);assert.equal(scene.backgroundNode,null);
 applySceneEnvironmentBackground(scene,recipe,full);assert.equal(scene.backgroundNode,graph,'reopening the same backdrop should reuse it');
 preview.dispose();full.dispose();
});
function fakeRenderer(events=[]){
 let target={name:'display'};const display=target,compiled=new Map();
 return {display,hasInitialized:()=>true,autoClear:true,getRenderTarget:()=>target,getActiveCubeFace:()=>2,getActiveMipmapLevel:()=>1,
  setRenderTarget:t=>{target=t;},async compileAsync(mesh){events.push('compile:'+mesh.material.name);let targets=compiled.get(mesh.material);if(!targets)compiled.set(mesh.material,targets=new Set());targets.add(target);},
  render(mesh){assert.ok(compiled.get(mesh.material)?.has(target),'every actual conversion/filter target must be compiled before drawing');events.push('render:'+mesh.material.name);}};
}
function hdrTexture(){return new THREE.DataTexture(new Uint16Array(64*32*4),64,32,THREE.RGBAFormat,THREE.HalfFloatType);}
test('PMREM full-detail preparation compiles asynchronously and yields with the display target restored',async()=>{
 const events=[],renderer=fakeRenderer(events),generator=new THREE.PMREMGenerator(renderer),texture=hdrTexture();
 assert.equal(typeof generator.fromEquirectangularProgressive,'function','full-detail PMREM needs a cooperative preparation path');
 const result=await generator.fromEquirectangularProgressive(texture, {yieldToMain:async()=>{
  assert.equal(renderer.getRenderTarget(),renderer.display,'an intervening scene frame must draw to its own target');assert.equal(renderer.autoClear,true);events.push('yield');
 }});
 assert.equal(renderer.getRenderTarget(),renderer.display);assert.equal(renderer.autoClear,true);
 assert.ok(events.indexOf('compile:PMREM_equirect')<events.indexOf('render:PMREM_equirect'));
 const draws=events.filter(v=>v==='render:PMREM_ggx');assert.equal(draws.length,2*(generator._lodMeshes.length-1),'same two-pass GGX filter at every ordinary LOD');
 const first=events.indexOf('render:PMREM_ggx');assert.ok(events.indexOf('yield',first)>first);
 assert.equal(result.width,336);assert.equal(result.height,64);result.dispose();generator.dispose();texture.dispose();
});
test('retired progressive PMREM never publishes an unfinished map and disposes its target',async()=>{
 const renderer=fakeRenderer(),g=new THREE.PMREMGenerator(renderer);let current=true,disposed=0;
 const alloc=g._allocateTarget.bind(g);g._allocateTarget=(...args)=>{const out=alloc(...args);out.addEventListener('dispose',()=>disposed++);return out;};
 await assert.rejects(g.fromEquirectangularProgressive(hdrTexture(), {isCurrent:()=>current,yieldToMain:async()=>{current=false;}}),/retired/i);
 assert.equal(disposed,1);assert.equal(renderer.getRenderTarget(),renderer.display);g.dispose();
});

test('slow native filter pipelines release renderer admission so scene loading can continue',async()=>{
 const events=[],renderer=fakeRenderer(events),g=new THREE.PMREMGenerator(renderer);let admitted=false,releaseDriver,driverStarted;
 const started=new Promise(r=>driverStarted=r),driver=new Promise(r=>releaseDriver=r);let first=true;
 renderer.compileAsync=async(mesh,camera,target,{pipelineWork})=>{if(first){first=false;pipelineWork.push(driver);driverStarted();}};
 renderer.render=()=>{};
 const pending=g.fromEquirectangularProgressive(hdrTexture(),{yieldToMain:async()=>{},withRenderer:async work=>{assert.equal(admitted,false);admitted=true;try{return await work();}finally{admitted=false;}}});
 await started;await new Promise(r=>setImmediate(r));assert.equal(admitted,false,'slow native compilation must not retain the scene-loading renderer queue');assert.equal(renderer.getRenderTarget(),renderer.display);
 releaseDriver([]);const result=await pending;result.dispose();g.dispose();
});
test('page HDR resource retains texture disposal notifications and releases its whole render target',async()=>{
 let disposedTexture=0,disposedTarget=0,disposedInput=0,disposedGenerator=0;
 const map=new THREE.Texture();map.addEventListener('dispose',()=>disposedTexture++);
 const start=source.indexOf('prepareHDR:async(texture,isCurrent)=>');
 const end=source.indexOf('  mapApplied:',start);
 const renderer={},deviceRecoveryHeld=()=>false,sceneLightingPreparation={withRenderer:work=>work()};
 const prepareHDR=vm.runInNewContext('({'+source.slice(start,end)+'}).prepareHDR',
  {renderer,deviceRecoveryHeld,sceneLightingPreparation,THREE:{PMREMGenerator:class{
   async fromEquirectangularProgressive(){return {texture:map,dispose(){disposedTarget++;}};}
   dispose(){disposedGenerator++;}
  }}});
 const scene=new THREE.Scene(),generator={};
 const shell=appearance({readScene:()=>scene,readPMREM:()=>generator,prepareHDR,
  loadHDR:async()=>({dispose(){disposedInput++;}}),
  createPlaceholderTarget:()=>({texture:new THREE.Texture(),dispose(){}})});
 shell.environment.select('studio');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(shell.currentMap,map);assert.equal(disposedInput,1);assert.equal(disposedGenerator,1);
 map.dispose();assert.equal(disposedTexture,1);assert.equal(disposedTarget,1);
 await shell.retire({assertCurrent(){}});assert.equal(disposedTarget,1);
});
