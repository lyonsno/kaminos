// kaminos-test: node
import {sceneContext} from './helpers/scene-context.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {compositionRestoreUrl,forwardCompositionHash} from '../src/scene-authoring.mjs';
import {buildSceneDocument,planSceneRestore} from '../src/scene-persistence-core.js';
import * as ownerAddress from '../src/owner-experiment-entry.mjs';
import {fireAtBoot} from '../src/fire-boot.mjs';
import {createSceneOwnerControls} from '../src/scene-owner-controls.mjs';
import {composeWorkbenchWiring} from '../src/workbench-wiring/compose.mjs';
import * as firstOpenAdmission from '../src/workbench-wiring/first-open-admission.wiring.mjs';
import {resolveStartupSceneDefaults} from '../src/user-preferences.mjs';
const html=fs.readFileSync(process.env.KAMINOS_RECOVERY_TEST_INDEX||new URL('../index.html',import.meta.url),'utf8');
const start=html.indexOf('// --- Init ---'),end=html.indexOf('</script>',start);assert.ok(start>=0&&end>start);
const tail=html.slice(start,end);
const entryStart=html.indexOf('async function installOwnerWorkbenchEntry()'),entryEnd=html.indexOf('\n}',entryStart);assert.ok(entryStart>=0&&entryEnd>entryStart);
const entry=html.slice(entryStart,entryEnd+2);
const selectionStart=html.indexOf('let workbenchWiring=null;'),selection=html.slice(selectionStart,html.indexOf('\n',selectionStart));assert.ok(selectionStart>=0&&selectionStart<entryStart);
const wrapper=fs.readFileSync(new URL('../pages/volume-settings-preset.html',import.meta.url),'utf8');
const forwardedExpression=wrapper.match(/location.replace\((forwardCompositionHash\(target, location.hash[^;]+)\);/)[1];
const preset='vsp-'+'a'.repeat(64),wrong='vsp-'+'b'.repeat(64);
const composition={schema:'kaminos.stationary-flame-composition.v1',flame:{presetId:preset,stationary:true},route:{volume_light_field:'1'},lightGainStops:0};
const inputs={size:2,label:'water & flame / Δ',nested:{step:1/240},samples:Array.from({length:1000},(_,i)=>i)};
const inputsText=JSON.stringify(inputs);
const incoming=new URL('http://localhost/index.html?workspace=workbench&experiment=fixture%2Fowner&experiment_inputs='+encodeURIComponent(inputsText)+'&settings_preset='+wrong+'#workspace=workbench&scene=tuned.kaminos.json');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function startup(url,{matching=false,restoreError=null,documentData=null}={}){
 let redirects=[],loads=0,admissions=0,owners=0,rejection=null,info=[];
 const location={href:url.href,search:url.search,hash:url.hash,origin:url.origin,replace:value=>redirects.push(value)};
 const history={state:null,replaceState(_state,_title,value){const u=new URL(String(value));Object.assign(location,{href:u.href,search:u.search,hash:u.hash});}};
 const c={URL,URLSearchParams,Promise,Symbol,File:class{},compositionRestoreUrl,forwardCompositionHash,resolveStartupSceneDefaults,...ownerAddress,grInit(){},initScene:()=>Promise.resolve(),settleStartupVeil:(_document,promise)=>promise,document:{body:{classList:{add(){}}},getElementById:()=>({value:'0.6'})},startupPreferences:null,startupPreferencesLoaded:Promise.resolve(),factorySceneDocument:null,preferencesUI:null,buildSceneData:()=>({environment:{}}),environmentDefaults:()=>({}),installUserPreferences:()=>({}),installRelativeNumberDrag(){},userPreferences:{state:()=>({receipt:{revision:null}})},window:{location},location,history,console:{error(){}},sceneSaveBlockedByFailedRestore:false,
 initEnvButtons(){},loadDemoButtons(){},restoreSettings(){return 'studio';},loadEnvironment:()=>Promise.resolve(),kaminosMeshAssetRouteFromSearch:()=>null,kaminosSplatAssetRouteFromSearch:()=>null,kaminosImageAssetRouteFromSearch:()=>null,
 fireAtBoot,initKaminosVolumeRoute:()=>Promise.resolve(),reportKaminosVolumeRouteInitFailure(){},initKaminosMotionAgencyRoute(){},initWorldChambersRoute(){},initKaminosFingerFluidBenchRoute(){},initKaminosFingerJuiceHostRoute(){},initKaminosFingerJuiceTabRoute(){},setActiveTab(){},compositionStatus(){},setInfo(text){info.push(text);},planSceneRestore:()=>documentData?planSceneRestore(documentData):({composition}),fetch:async()=>({ok:true,text:async()=>JSON.stringify(documentData??{})}),
 async loadSceneFile(){loads++;if(restoreError)return {ok:false,error:restoreError};c.sceneDocument.authoringChanged();return {ok:true};},resolveWorkbenchViewerReady(){admissions++;},rejectWorkbenchViewerReady(error){rejection=error.message;},async installOwnerWorkbenchEntry(){owners++;},};
 sceneContext(c);vm.runInContext(tail,c);for(let i=0;i<5;i++)await flush();return {redirects,loads,admissions,owners,rejection,info,location,experimentError:c.window.kaminosWorkbenchExperimentError,sceneError:c.window.kaminosSceneRestoreError,blocked:c.sceneDocument.state().blocked};
}
function destination(recovery){const url=new URL(recovery),target='http://localhost/index.html?settings_preset='+preset;return new URL(vm.runInNewContext(forwardedExpression,{forwardCompositionHash,target,location:{hash:url.hash,search:url.search}}));}
// Runs the page's own entry function and the line above it that answers the owner controls. The wiring is the real
// composer over the given files, so the address and the first open are the code the page runs.
async function openActualEntry(url,{contributions=[],placement=()=>null,isCurrent,installed=()=>{}}={}){
 let opened=null,options,asked;const host={};
 const location={href:url.href,search:url.search,hash:url.hash};
 const c={loadWorkbench:async request=>{asked=request;return {host,wiring:composeWorkbenchWiring({contributions,bind:request.bind,entry:{...request.entry,host}})};},ownerWorkbenchAdmitted:isCurrent,workbenchHostBinding:name=>({get value(){return c[name];},set value(next){c[name]=next;}}),URL,URLSearchParams,JSON,...ownerAddress,createSceneOwnerControls,sceneOwnerControls:null,selectedPlacementEntry:placement,ownerExperimentEntry:null,document:{getElementById:id=>({id})},location,history:{state:null,replaceState(state,_title,value){this.state=state;const u=new URL(String(value));Object.assign(location,{href:u.href,search:u.search,hash:u.hash});}},window:{},
 setActiveSceneObject(){},async installOwnerExperimentEntry(given){options=given;installed({options,location});return {state:()=>({id:opened?.id??null}),async open(id,inputs){opened={id,inputs};}};}};
 vm.createContext(c);vm.runInContext(selection,c);vm.runInContext(entry,c);
 const selected=()=>vm.runInContext('ownerControlsSelection()',c),before=selected();
 const result=await c.installOwnerWorkbenchEntry();
 assert.equal(asked.bind,c.workbenchHostBinding,'the entry composes its host and its wiring through the page’s binder');
 assert.equal(options.host,host);assert.equal(options.root,asked.entry.root);assert.equal(options.root.id,'experiment-owner-slot');
 return {opened,result,before,selected,options,asked,context:c,close:()=>options.onChange({id:null,inputs:null}),location};
}
const admission={source:'src/workbench-wiring/first-open-admission.wiring.mjs',module:firstOpenAdmission};
test('discovery cannot attach the departing particle experiment after scene replacement',async()=>{
 const url=new URL('http://localhost/#experiment=optical-particles');
 let current=true;
 const opening=openActualEntry(url,{isCurrent:()=>current,contributions:[admission]});
 current=false;
 assert.equal((await opening).opened,null);
});
test('a scene replaced during the first open keeps its address; later opens rewrite it',async()=>{
 const url=new URL('http://localhost/#experiment=optical-particles');
 let current=true;const addresses=[];
 const during={source:'during',module:{needs:[],hooks:['firstOpen'],install:()=>({async firstOpen({open}){
  current=false;await open();result.options.onChange({id:'optical-particles',inputs:{changed:true}});addresses.push(result.location.href);}})}};
 const result={};const entry=await openActualEntry(url,{isCurrent:()=>current,contributions:[admission,during],installed:options=>{result.options=options.options;result.location=options.location;}});
 assert.deepEqual(addresses,[url.href]);
 entry.options.onChange({id:'optical-particles',inputs:{changed:true}});
 assert.notEqual(entry.location.href,url.href);
});
test('mismatched and absent presets retain full owner setup through actual wrapper and destination installer',async()=>{
 for(const missing of [false,true]){const url=new URL(incoming);if(missing)url.searchParams.delete('settings_preset');const result=await startup(url);assert.equal(result.redirects.length,1);
  const recovery=new URL(result.redirects[0]);assert.deepEqual([...recovery.searchParams.keys()],['preset'],'frontend owner inputs stay outside canonical recipe parameters');
  const target=destination(recovery);const installed=await openActualEntry(target);assert.deepEqual(installed.opened,{id:'fixture/owner',inputs});assert.equal(target.hash.includes('scene='),true);
 }
});
test('departing recipe redirect cannot admit a viewer or allocate an owner on an unrestored scene',async()=>{
 const result=await startup(incoming);assert.equal(result.loads,0);assert.equal(result.admissions,0);assert.equal(result.owners,0);assert.equal(result.blocked,true);assert.match(result.rejection,/recover|navigat|redirect/i);
});
test('correct destination restores the scene before admitting the retained owner',async()=>{
 const recovery=await startup(incoming),target=destination(recovery.redirects[0]);const result=await startup(target);assert.equal(result.loads,1);assert.equal(result.admissions,1);assert.equal(result.owners,1);assert.equal(result.blocked,false);assert.deepEqual((await openActualEntry(target)).opened,{id:'fixture/owner',inputs});
});
test('closing an owner opened from recovery clears both address channels',async()=>{
 const target=destination((await startup(incoming)).redirects[0]),installed=await openActualEntry(target);installed.close();const closed=new URL(installed.location.href);
 for(const params of [closed.searchParams,new URLSearchParams(closed.hash.slice(1))])for(const key of ['experiment','experiment_inputs'])assert.equal(params.has(key),false);
 assert.equal(new URLSearchParams(closed.hash.slice(1)).get('scene'),'tuned.kaminos.json');assert.equal((await openActualEntry(closed)).opened,null);
});
test('the page’s entry hands its experiments to the wiring files, hears them, and answers with the first open',async()=>{
 const heard=[];
 const file={source:'/src/workbench-wiring/fixture.wiring.mjs',module:{needs:['sceneOwnerControls'],hooks:['selectedBefore','firstOpened','changed','mounted','beforeClose'],install:(page,given)=>({
  selectedBefore:()=>heard.length?'fixture context':null,
  firstOpened({id}){heard.push(['firstOpened',id,given.experiments(),typeof page.sceneOwnerControls.mount]);},
  changed(change,{rewritten}){heard.push(['changed',change.id,rewritten]);},
  mounted(study,context){heard.push(['mounted',study.id,context]);},
  beforeClose(study){heard.push(['beforeClose',study.id]);},
 })}};
 const installed=await openActualEntry(new URL(incoming.href.replace('&settings_preset='+wrong,'')),{contributions:[file],placement:()=>'placement'});
 assert.equal(installed.before,'placement','before the wiring is loaded the selected context is the placement selection');
 assert.equal(installed.result,'fixture/owner','the entry resolves to the experiment it first opened');assert.deepEqual(installed.opened,{id:'fixture/owner',inputs});
 assert.equal(installed.context.window.kaminosWorkbenchExperiments,installed.asked.entry.experiments(),'the wiring reaches the experiments the page published');
 assert.equal(installed.asked.entry.location,installed.context.location);assert.equal(installed.asked.entry.history,installed.context.history);
 assert.deepEqual(heard.map(([hook,id,,mount])=>[hook,id,mount]),[['firstOpened','fixture/owner','function']]);assert.equal(heard[0][2],installed.context.window.kaminosWorkbenchExperiments,'a wiring file reaches the experiments the page published');
 assert.equal(installed.selected(),'fixture context','once loaded, a file may answer before the placement selection');
 installed.options.onMounted({id:'study'},'context');await installed.options.beforeClose({id:'study'});installed.options.onChange({id:'study',inputs:{}});
 assert.deepEqual(heard.slice(1),[['mounted','study','context'],['beforeClose','study'],['changed','study',true]]);
 assert.equal(ownerAddress.readOwnerExperimentAddress(installed.location).id,'study');
 assert.equal('discover' in installed.options,false,'the page names no catalogue of its own; the entry module’s default is used');
 const bare=await openActualEntry(new URL('http://localhost/index.html?workspace=workbench'));assert.equal(bare.result,null);assert.equal(bare.opened,null);
});
test('ordinary query inputs override stale recovered inputs as one coherent pair',async()=>{
 const url=new URL(incoming);url.hash='experiment=stale&experiment_inputs='+encodeURIComponent('{"stale":true}');assert.deepEqual((await openActualEntry(url)).opened,{id:'fixture/owner',inputs});
});

for(const restoreError of ['Ash shape exceeds effective GPU capacity: annular plate (165 cubed)','Checkpoint scene geometry or poses differ; restore the scene first'])test('scene restoration preserves its actual refusal: '+restoreError,async()=>{
 const recovery=await startup(incoming),target=destination(recovery.redirects[0]);const result=await startup(target,{restoreError});
 assert.equal(result.loads,1);assert.equal(result.admissions,0);assert.equal(result.owners,0);assert.equal(result.blocked,true);assert.equal(result.rejection,restoreError);assert.equal(result.sceneError,restoreError);assert.equal(result.experimentError,undefined);assert.equal(result.info.at(-1),'Composition restore failed: '+restoreError);
});

test('saved optical settings restore from scene bytes without the original Workbench URL',async()=>{
 const opticalParticleSetup={particles:{expansion:1.74,depthMode:2,lightRefreshEvery:9,coverage:{basis:'mixing',opacity:[[0,.7],[1,1.35]]}},source:{raySteps:11,renderScale:.64},simulationReaction:{cooling:17.25},ambientBoundary:{widthWorld:0},sharedLighting:{intervalMs:95}};
 const documentData=JSON.parse(JSON.stringify(buildSceneDocument({composition,opticalParticleSetup})));
 assert.deepEqual(documentData.opticalParticleSetup,opticalParticleSetup);
 const url=new URL('http://localhost/index.html#scene=tuned.kaminos.json');
 const first=await startup(url,{documentData});assert.equal(first.redirects.length,1);
 const target=destination(first.redirects[0]);assert.deepEqual((await openActualEntry(target)).opened,{id:'optical-particles',inputs:opticalParticleSetup});
 assert.equal(new URLSearchParams(target.hash.slice(1)).get('workspace'),'workbench');
 const direct=new URL('http://localhost/index.html?settings_preset='+preset+'#scene=tuned.kaminos.json&experiment=optical-particles&experiment_inputs=%7B%22stale%22%3Atrue%7D');
 const matched=await startup(direct,{documentData});
 assert.equal(matched.loads,1);assert.equal(matched.owners,1);
 assert.deepEqual((await openActualEntry(new URL(matched.location.href))).opened,{id:'optical-particles',inputs:opticalParticleSetup});
 const override=new URL(incoming);const other=await startup(override,{documentData});
 assert.deepEqual((await openActualEntry(destination(other.redirects[0]))).opened,{id:'fixture/owner',inputs});
});

test('File Open chooses the incoming scene tune over the owner of the departing page',()=>{
 const start=html.indexOf('    restoreUrl:(data,filename,address)=>{'),end=html.indexOf('    apply:async',start);
 const restoreUrl=vm.runInNewContext('({'+html.slice(start,end)+'}).restoreUrl',{compositionRestoreUrl,...ownerAddress});
 const address={origin:'http://localhost',workspace:'workbench',owner:{id:'old-experiment',inputsText:'{"discard":true}'}};
 const data={composition,opticalParticleSetup:{particles:{expansion:1.73}}};
 assert.deepEqual(ownerAddress.readOwnerExperimentAddress(new URL(restoreUrl(data,'incoming.kaminos.json',address))),{id:'optical-particles',inputsText:'{"particles":{"expansion":1.73}}'});
 assert.deepEqual(ownerAddress.readOwnerExperimentAddress(new URL(restoreUrl({composition},'older.kaminos.json',address))),address.owner);
});
