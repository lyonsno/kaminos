// kaminos-test: node
import {sceneContext} from './helpers/scene-context.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import{readFileSync}from'node:fs';import{compositionRestoreUrl}from'../src/scene-authoring.mjs';
import {readOwnerExperimentAddress} from '../src/owner-experiment-entry.mjs';
import {readPageSource} from './helpers/page-source.mjs';
const startupSceneRedirect=Symbol('saved-scene-recovery-redirect');
const html=readPageSource();const start=html.indexOf('    const owner=plan.opticalParticleSetup?',html.indexOf('const startupSceneRedirect ='));const end=html.indexOf('    return {data, plan};',start);assert.ok(start>=0&&end>start);const code=html.slice(start,end);
const comp={schema:'kaminos.stationary-flame-composition.v1',flame:{presetId:'vsp-'+ 'a'.repeat(64),label:'Saved tuning',stationary:true},route:{volume_light_field:'1',volume_light_field_scene_depth:'1'},lightGainStops:0};
test('saved composition redirects a stale mounted basin to the saved recipe',()=>{let redirected=null;const c=vm.createContext({sceneWorkerRequested:false,plan:{composition:comp},sceneFile:'tuned.kaminos.json',compositionRestoreUrl,readOwnerExperimentAddress,startupSceneRedirect,hash:new URLSearchParams(),URLSearchParams,setInfo(){},location:{origin:'http://localhost:50825',search:'?settings_preset=vsp-'+ 'b'.repeat(64),replace:url=>redirected=url}});assert.doesNotThrow(()=>vm.runInContext('(function(){'+code+'})()',c),'a stale address must not refuse an intact saved scene');assert.equal(redirected,compositionRestoreUrl(comp,'tuned.kaminos.json','http://localhost:50825'));});
test('matching or ordinary documents do not redirect',()=>{for(const composition of [comp,null]){
 let count=0,writes=0;const url=new URL('http://localhost:50825/?settings_preset='+comp.flame.presetId+'#volume_light_field=0&extra=kept');
 const location={href:url.href,origin:url.origin,search:url.search,replace:()=>count++};
 vm.runInNewContext('(function(){'+code+'})()',{sceneWorkerRequested:false,plan:{composition},sceneFile:'tuned.kaminos.json',compositionRestoreUrl,readOwnerExperimentAddress,startupSceneRedirect,hash:new URLSearchParams(url.hash.slice(1)),URL,URLSearchParams,setInfo(){},location,history:{state:null,replaceState(_state,_title,next){location.href=next.href;writes++;}}});
 assert.equal(count,0);assert.equal(writes,composition?1:0);
 const hash=new URLSearchParams(new URL(location.href).hash.slice(1));
 assert.equal(hash.get('extra'),'kept');assert.equal(hash.get('volume_light_field'),'0','Explicit route choices remain intact');
 assert.equal(hash.get('volume_light_field_scene_depth'),composition?'1':null,'Matching saved recipes still restore missing scene-depth admission');
}});

test('saved document address preserves renderer and unknown view parameters',async()=>{
 const {savedSceneLocation}=await import('../src/scene-authoring.mjs');const before=new URL('http://localhost:50825/index.html?renderer=custom&mesh_root=assets#workspace=workbench&extra=kept&scene=old.kaminos.json'),after=new URL(savedSceneLocation(before.href,'new.kaminos.json'));
 assert.equal(after.origin,before.origin);assert.equal(after.pathname,before.pathname);assert.equal(after.search,before.search);const hash=new URLSearchParams(after.hash.slice(1));assert.equal(hash.get('scene'),'new.kaminos.json');assert.equal(hash.get('workspace'),'workbench');assert.equal(hash.get('extra'),'kept');assert.equal(hash.has('authoring'),false,'Save does not change workspace selection');
 for(const filename of ['../escape.kaminos.json','wrong.json',null])assert.throws(()=>savedSceneLocation(before.href,filename),/Saved scene filename/);
});

test('successful current in-place Load adopts the document address; superseded load cannot',async()=>{
 for(const current of [true,false]){
  const c=sceneContext({currentSceneFile:'A.kaminos.json',
   location:{href:'http://localhost/index.html?workspace=workbench#scene=A.kaminos.json&extra=kept'},
   async applySceneDocument(){if(!current)c.sceneLoadRequests.invalidate();},
  });
  const data={version:8,objects:[{id:'root',type:'pbr',source:'demos/cube.glb'}]};
  await c.sceneDocument.restore({text:async()=>JSON.stringify(data)},{sceneFile:'B.kaminos.json'});
  assert.equal(c.sceneDocument.state().filename,current?'B.kaminos.json':'A.kaminos.json');
  assert.equal(new URLSearchParams(new URL(c.location.href).hash.slice(1)).get('scene'),current?'B.kaminos.json':'A.kaminos.json');
 }
});

test('canonical stale-recipe recovery carries explicit Workbench through the actual preset forwarder',async()=>{
 const {forwardCompositionHash}=await import('../src/scene-authoring.mjs');
 let recovery;const search='?workspace=workbench&settings_preset=vsp-'+ 'b'.repeat(64);
 vm.runInNewContext('(function(){'+code+'})()',{sceneWorkerRequested:false,plan:{composition:comp},sceneFile:'tuned.kaminos.json',compositionRestoreUrl,readOwnerExperimentAddress,startupSceneRedirect,hash:new URLSearchParams(),URLSearchParams,setInfo(){},location:{origin:'http://localhost',search,replace:url=>recovery=url}});
 assert.equal(new URL(recovery).searchParams.get('workspace'),null,'workspace must not enter the canonical recipe parameter channel');
 assert.equal(new URLSearchParams(new URL(recovery).hash.slice(1)).get('workspace'),'workbench');
 const wrapper=readFileSync(new URL('../pages/volume-settings-preset.html',import.meta.url),'utf8');
 const match=wrapper.match(/location.replace\((forwardCompositionHash\(target, location.hash[^;]+)\);/);assert.ok(match);
 const destination=new URL(recovery);
 const forwarded=vm.runInNewContext(match[1],{forwardCompositionHash,target:'http://localhost/index.html?settings_preset='+comp.flame.presetId,location:{hash:destination.hash,search:destination.search}});
 assert.equal(new URL(forwarded).searchParams.get('workspace'),null);
 assert.equal(new URLSearchParams(new URL(forwarded).hash.slice(1)).get('workspace'),'workbench');
 assert.equal(new URLSearchParams(new URL(forwarded).hash.slice(1)).get('scene'),'tuned.kaminos.json');
});

test('hash-carried workspace survives another changed-recipe recovery',()=>{
 let recovery;
 vm.runInNewContext('(function(){'+code+'})()',{sceneWorkerRequested:false,plan:{composition:comp},sceneFile:'tuned.kaminos.json',compositionRestoreUrl,readOwnerExperimentAddress,startupSceneRedirect,hash:new URLSearchParams('workspace=workbench'),URLSearchParams,setInfo(){},location:{origin:'http://localhost',search:'?settings_preset=vsp-'+ 'b'.repeat(64),replace:url=>recovery=url}});
 assert.equal(new URLSearchParams(new URL(recovery).hash.slice(1)).get('workspace'),'workbench');
 assert.equal(new URL(recovery).searchParams.get('workspace'),null);
});

test('valid disk files cannot claim same-named or absent server documents',async()=>{
 for(const name of ['stored-B.kaminos.json','absent-file.kaminos.json']){
  const c=sceneContext({currentSceneFile:'stored-A.kaminos.json',applySceneDocument:async()=>true,
   location:{href:'http://localhost/index.html?workspace=workbench#scene=stored-A.kaminos.json&extra=kept'}});
  const data={version:8,objects:[{id:'root',type:'pbr',source:'demos/cube.glb'}]};
  await c.sceneDocument.restore({name,text:async()=>JSON.stringify(data)});
  assert.equal(c.sceneDocument.state().filename,null,'an imported file has no stored overwrite target');
  const url=new URL(c.location.href);assert.equal(new URLSearchParams(url.hash.slice(1)).has('scene'),false);
  assert.equal(url.searchParams.get('workspace'),'workbench');assert.equal(new URLSearchParams(url.hash.slice(1)).get('extra'),'kept');
 }
});
