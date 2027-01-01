// kaminos-test: node
import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
// Execute the actual main startup tail with controlled environment/restore I/O.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from '../lib/three.core.js';
import {createWorkbenchSceneHost,createWorkbenchFrameService} from '../src/workbench-scene-host.mjs';
import {readOwnerExperimentAddress,sceneOwnerExperimentAddress,writeOwnerExperimentAddress} from '../src/owner-experiment-entry.mjs';
import {fireAtBoot} from '../src/fire-boot.mjs';
import {newSceneDocument,sceneDefaultsFromDocument,sceneDefaultsApplyToLocation,resolveStartupSceneDefaults} from '../src/user-preferences.mjs';
const source=fs.readFileSync(process.env.KAMINOS_STARTUP_TEST_INDEX||new URL('../index.html',import.meta.url),'utf8');
const a=source.indexOf('// --- Init ---'),b=source.indexOf('</script>',a);assert.ok(a>=0&&b>a);
const tail=source.slice(a,b);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({particles=false,ownerGate=null,documentOptions=null,saved=true,authoring=true,restoreFailure=false,silentFailure=false,defaults=false,agent=false,existing=false,missing=false}={}){
 let releaseVolume,releaseRestore,resolveReady,rejectReady,ownerCount=0,fireStarts=0,session;
 const volume=new Promise(resolve=>releaseVolume=resolve),restore=new Promise(resolve=>releaseRestore=resolve),ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});ready.catch(()=>{});
 const scene=new THREE.Scene(),rows=[],frames=createWorkbenchFrameService(),events=[],documents=[];
 const host=createWorkbenchSceneHost({scene,camera:new THREE.PerspectiveCamera(),controls:{target:new THREE.Vector3()},loadAsset(){throw Error('fixture attaches a real Three root');},registerObject(root,metadata){const row={id:'owned',object:root,...metadata};rows.push(row);return row;},findObject:root=>rows.find(r=>r.object===root),removeObject:handle=>{scene.remove(handle.root);rows.splice(rows.findIndex(r=>r.id===handle.id),1);},redraw(){},onFrame:frames.onFrame});
 const c={URLSearchParams,Promise,grInit(){},initScene:()=>Promise.resolve(),settleStartupVeil:(_document,promise)=>promise,document:{body:{classList:{add(){}}},getElementById:()=>({value:'1',dispatchEvent(){}})},window:{location:{search:'?experiment=fixture'}},location:{href:agent?'http://localhost/?defaults=agent&workspace=workbench&experiment=fixture&experiment_inputs=%7B%22roughness%22%3A0.8%7D':'http://localhost/',hash:saved?(authoring?'#authoring=1&scene=saved.json':'#workspace=workbench&scene=saved.json'):'',search:defaults?'':'?experiment=fixture'},console:{error(){}},File:class{constructor(parts){this.text=async()=>parts.join('');}},sceneSaveBlockedByFailedRestore:false,
  startupPreferencesLoaded:Promise.resolve(),startupPreferences:agent?{sceneDefaults:{environment:{name:'studio',exposure:1}},agentSceneDefaults:{environment:{name:'studio',exposure:.4},postprocessing:{sceneGI:{resolutionScale:.1,slices:2,steps:6}}}}:defaults?{sceneDefaults:{}}:null,factorySceneDocument:null,preferencesUI:null,preferencesStartupSettled:false,sceneDefaultsApplied:false,
  environmentDefaults:()=>({exposure:1.1,intensity:.7}),buildSceneData:()=>({schema:'kaminos.scene.v1',version:10,environment:{name:'studio'}}),installUserPreferences:()=>({}),installRelativeNumberDrag(){},userPreferences:{state:()=>({})},sceneDefaultsFromDocument,sceneDefaultsApplyToLocation,resolveStartupSceneDefaults,newSceneDocument,sceneObjects:existing?[{id:'already-here'}]:[],scenePlacementTools:{state:()=>({undoCount:0,active:null})},
  initEnvButtons(){},loadDemoButtons(){},restoreSettings(){return 'studio';},loadEnvironment:()=>Promise.resolve(),kaminosMeshAssetRouteFromSearch:()=>null,kaminosSplatAssetRouteFromSearch:()=>null,kaminosImageAssetRouteFromSearch:()=>null,
  fireAtBoot,initKaminosVolumeRoute:()=>{fireStarts++;return volume;},reportKaminosVolumeRouteInitFailure(){},initKaminosMotionAgencyRoute(){},initWorldChambersRoute(){},initKaminosFingerFluidBenchRoute(){},initKaminosFingerJuiceHostRoute(){},initKaminosFingerJuiceTabRoute(){},setActiveTab(){},compositionStatus(){},setInfo(){},planSceneRestore:()=>({}),fetch:async()=>({ok:!missing,json:async()=>({}),text:async()=>'{"version":8}'}),
  async loadSceneFile(file){if(agent)documents.push(JSON.parse(await file.text()));events.push('restore started');await restore;if(restoreFailure)throw Error('saved restoration rejected');if(silentFailure){events.push('restore refused');return;}for(const row of rows){scene.remove(row.object);row.object.geometry?.dispose();}rows.length=0;c.sceneDocument.authoringChanged();events.push('restore completed');},
  resolveWorkbenchViewerReady(){events.push('viewer ready');resolveReady();},rejectWorkbenchViewerReady(error){events.push('viewer failed');rejectReady(error);},
  async installOwnerWorkbenchEntry(){const isCurrent=vm.runInContext('ownerWorkbenchAdmitted',c);await ready;ownerCount++;if(ownerGate)await ownerGate;if(!isCurrent())return;session=host.open();const root=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());await session.attach(root,{owned:true});session.onFrame(()=>{});events.push('owner attached');return readOwnerExperimentAddress(c.location).id;},
 };
 const holds=[];
 if(particles){
  const location=new URL('http://localhost/?fire=on#workspace=workbench&scene=saved.json');
  Object.assign(c,{URL,location,history:{replaceState(_s,_t,url){location.href=String(url);}},readOwnerExperimentAddress,sceneOwnerExperimentAddress,writeOwnerExperimentAddress,
   planSceneRestore:()=>({hasVolumePrimitiveScene:true,opticalParticleSetup:{particles:{enabled:true,showRaymarch:false}}}),
   sceneLightingPreparation:{state:()=>({held:false})},volumePrototype:{setSceneLightingRebuildPending(held){holds.push(held);}},
   initKaminosVolumeRoute(){fireStarts++;c.syncVolumeSceneFrameHold();return volume;},
   setInfo(message){events.push(message);},
  });
  c.window.location=location;
 }
 sceneContext(c);
 if(documentOptions)c.sceneDocument=c.createPageSceneDocumentSession({
  filename:'saved.kaminos.json',planRestore:()=>({objects:[]}),
  post:async()=>({ok:true,json:async()=>({saved:'saved.kaminos.json'})}),
  ...documentOptions,
 });
 vm.runInContext(tail,c);
 return {c,events,holds,documents,scene,rows,ready,releaseVolume,releaseRestore,ownerCount:()=>ownerCount,fireStarts:()=>fireStarts,frames,dispose:()=>session?.dispose()};
}
test('saved-scene startup admits owner only after actual restoration completes',async t=>{
 const f=fixture();t.after(f.dispose);await flush();assert.equal(f.ownerCount(),0,'owner must wait for saved-scene startup');f.releaseVolume();await flush();assert.equal(f.ownerCount(),0,'owner must wait for delayed restoration');f.releaseRestore();await f.ready;await flush();assert.deepEqual(f.events,['restore started','restore completed','viewer ready','owner attached']);assert.equal(f.rows.length,1);assert.equal(f.rows[0].object.parent,f.scene);assert.equal(f.frames.state().activeSubscriptions,1);
});
test('failed saved restoration rejects dependent scene availability without owner allocation',async t=>{
 const f=fixture({restoreFailure:true});t.after(f.dispose);f.releaseVolume();await flush();f.releaseRestore();await assert.rejects(f.ready,/saved restoration rejected/);await flush();assert.equal(f.ownerCount(),0);assert.equal(f.rows.length,0);assert.equal(f.frames.state().activeSubscriptions,0);assert.equal(f.c.window.kaminosSceneRestoreError,'saved restoration rejected');assert.equal(f.c.window.kaminosWorkbenchExperimentError,undefined,'scene refusal retains its own diagnostic channel');
});
test('ordinary route retains finite environment startup without waiting for volume',async t=>{
 const f=fixture({saved:false});t.after(f.dispose);await f.ready;await flush();assert.equal(f.ownerCount(),1);assert.deepEqual(f.events,['viewer ready','owner attached']);f.releaseVolume();f.releaseRestore();
});

test('Workbench saved-scene address also waits for the actual starting scene',async t=>{const f=fixture({authoring:false});t.after(f.dispose);await flush();assert.equal(f.ownerCount(),0,'Workbench saved scene must finish before owner entry');f.releaseVolume();await flush();assert.equal(f.ownerCount(),0);f.releaseRestore();await f.ready;await flush();assert.deepEqual(f.events,['restore started','restore completed','viewer ready','owner attached']);});
test('handled scene-loader failure cannot masquerade as a completed starting scene',async t=>{const f=fixture({silentFailure:true});t.after(f.dispose);f.releaseVolume();await flush();f.releaseRestore();await assert.rejects(f.ready,/restoration did not complete/);await flush();assert.equal(f.ownerCount(),0);assert.equal(f.rows.length,0);});

test('explicit new-scene defaults settle before a consumer can attach objects',async t=>{const f=fixture({saved:false,defaults:true});t.after(f.dispose);await flush();assert.equal(f.ownerCount(),0);assert.deepEqual(f.events,['restore started']);f.releaseRestore();await f.ready;await flush();assert.deepEqual(f.events,['restore started','restore completed','viewer ready','owner attached']);assert.equal(f.c.sceneDefaultsApplied,true);});

test('missing starting scene does not start fallback fire or admit an owner',async()=>{
 const f=fixture({missing:true});await assert.rejects(f.ready,/Scene unavailable/);await flush();
 assert.equal(f.fireStarts(),0);assert.equal(f.ownerCount(),0);
});


test('an explicit agent Workbench run restores authored defaults before its experiment attaches',async t=>{
 const f=fixture({saved:false,agent:true});t.after(f.dispose);await flush();
 assert.equal(f.ownerCount(),0,'agent settings restoration must precede owner attachment');
 assert.deepEqual(f.events,['restore started']);
 assert.equal(f.documents[0].postprocessing.sceneGI.resolutionScale,.1);
 assert.equal(f.documents[0].environment.exposure,.4);
 f.releaseRestore();await f.ready;await flush();
 assert.deepEqual(f.events,['restore started','restore completed','viewer ready','owner attached']);
 assert.equal(f.c.window.kaminosPreferences.startup().effective,'agent');
 assert.equal(f.c.window.kaminosPreferences.startup().usesDefaults,true);
});


test('agent startup reports when existing scene work prevents profile application',async t=>{
 const f=fixture({saved:false,agent:true,existing:true});t.after(f.dispose);await f.ready;await flush();
 assert.equal(f.documents.length,0);assert.equal(f.c.window.kaminosPreferences.startup().usesDefaults,false);
 assert.equal(f.c.window.kaminosPreferences.startup().effective,null);
 assert.equal(f.c.window.kaminosPreferences.startup().reason,'existing-scene-work');
});

test('saved particle flame stays parked from volume creation through delayed experiment mount',async t=>{
 const gate=Promise.withResolvers(),f=fixture({particles:true,ownerGate:gate.promise});t.after(f.dispose);
 f.releaseVolume();f.releaseRestore();await f.ready;await flush();
 assert.equal(f.ownerCount(),1);
 f.c.syncVolumeSceneFrameHold(false);
 assert.ok(f.holds.length>0&&f.holds.every(Boolean),'grid advanced before the saved particle experiment took ownership');
 gate.resolve();await flush();
 assert.equal(f.holds.at(-1),false,'particles must run after mount');
 assert.equal(f.c.window.kaminosSceneRestoreError,undefined);
});

test('a failed particle mount reports the incomplete restore and releases only its own hold',async()=>{
 const gate=Promise.withResolvers(),f=fixture({particles:true,ownerGate:gate.promise});
 f.releaseVolume();f.releaseRestore();await f.ready;await flush();
 f.c.sceneLightingPreparation.state=()=>({held:true});
 gate.reject(Error('missing particle module'));await flush();
 assert.match(f.c.window.kaminosSceneRestoreError??'',/missing particle module/);
 assert.throws(()=>f.c.sceneDocument.beginSave().assertCurrent(),/Scene save blocked/);
 assert.ok(f.holds.at(-1),'independent lighting change is still pending');
 f.c.syncVolumeSceneFrameHold(false);
 assert.equal(f.holds.at(-1),false);
});

for(const fails of [true,false])test('a replacement document ignores delayed particle discovery '+(fails?'failure':'success'),async t=>{
 const gate=Promise.withResolvers(),f=fixture({particles:true,ownerGate:gate.promise});t.after(f.dispose);
 f.releaseVolume();f.releaseRestore();await f.ready;await flush();
 assert.equal(f.ownerCount(),1);
 f.c.sceneDocument.sceneCleared();f.c.sceneDocument.authoringChanged();
 const save=f.c.sceneDocument.beginSave();save.assertCurrent();
 if(fails)gate.reject(Error('departed experiment'));else gate.resolve();
 await flush();
 assert.equal(f.holds.at(-1),false);
 assert.equal(f.c.window.kaminosSceneRestoreError,undefined);
 assert.equal(f.c.window.kaminosWorkbenchExperimentError,undefined);
 assert.equal(f.rows.length,0);
 assert.ok(!f.events.includes('Saved particle flame loaded'));
 save.assertCurrent();
});
for(const action of ['overwrite','refused read'])for(const fails of [false,true]){
 test('pending particle '+(fails?'failure':'mount')+' survives '+action+' on the same scene',async t=>{
  const gate=Promise.withResolvers(),f=fixture({particles:true,ownerGate:gate.promise,documentOptions:{}});t.after(f.dispose);
  f.releaseVolume();f.releaseRestore();await f.ready;await flush();
  const doc=f.c.sceneDocument,oldSave=doc.beginSave();oldSave.assertCurrent();
  if(action==='overwrite'){
   const result=await doc.save({version:8,objects:[]},oldSave.filename,{result:true});
   assert.equal(result.ok,true,result.error);
  }else{
   const result=await doc.restore({text:async()=>'{bad json'});
   assert.match(result.error,/Invalid scene file/);
  }
  assert.equal(doc.state().filename,'saved.kaminos.json');
  assert.throws(()=>oldSave.assertCurrent(),/Scene changed during Save/);
  assert.equal(f.holds.at(-1),true);
  if(fails)gate.reject(Error('particle module missing'));else gate.resolve();
  await flush();
  assert.equal(f.holds.at(-1),false);
  if(fails){
   assert.match(f.c.window.kaminosSceneRestoreError??'',/particle module missing/);
   assert.throws(()=>doc.beginSave().assertCurrent(),/Scene save blocked/);
  }else{
   assert.equal(f.rows.length,1);
   assert.ok(f.events.includes('Saved particle flame loaded'));
   doc.beginSave().assertCurrent();
  }
 });
}
test('a rejected read cannot undo a concurrent failure to restore the current particles',async()=>{
 const gate=Promise.withResolvers(),file=Promise.withResolvers(),f=fixture({particles:true,ownerGate:gate.promise,documentOptions:{}});
 f.releaseVolume();f.releaseRestore();await f.ready;await flush();
 const doc=f.c.sceneDocument,read=doc.restore({text:()=>file.promise});
 assert.equal(doc.state().phase,'reading');
 gate.reject(Error('failed during read'));await flush();
 file.resolve('invalid');assert.match((await read).error,/Invalid scene file/);
 assert.throws(()=>doc.beginSave().assertCurrent(),/Scene save blocked/);
 assert.match(f.c.window.kaminosSceneRestoreError??'',/failed during read/);
});
test('beginning replacement under the same filename cancels the old particle mount',async t=>{
 const gate=Promise.withResolvers(),apply=Promise.withResolvers();
 const f=fixture({particles:true,ownerGate:gate.promise,documentOptions:{apply:()=>apply.promise}});t.after(f.dispose);
 f.releaseVolume();f.releaseRestore();await f.ready;await flush();
 const doc=f.c.sceneDocument,opening=doc.restore({text:async()=>'{"version":8}'},{mounted:true,sceneFile:doc.state().filename});
 await flush();assert.equal(doc.state().phase,'applying');
 gate.resolve();await flush();
 assert.equal(f.rows.length,0);
 assert.equal(f.c.window.kaminosSceneRestoreError,undefined);
 assert.equal(f.holds.at(-1),false);
 apply.resolve(true);const result=await opening;assert.equal(result.ok,true,result.error);doc.beginSave().assertCurrent();
});
test('failed particle document releases the volume before the experiment can attach',async()=>{
 const f=fixture({particles:true,restoreFailure:true});
 f.releaseVolume();f.releaseRestore();await assert.rejects(f.ready,/saved restoration rejected/);await flush();
 assert.equal(f.ownerCount(),0);
 assert.equal(f.holds[0],true);
 assert.equal(f.holds.at(-1),false);
});
