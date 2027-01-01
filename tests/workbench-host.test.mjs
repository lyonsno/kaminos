// kaminos-test: node
// The Workbench host: how capability modules compose, what each of today's
// groups does with the page it is given, and whether the host still answers
// every use of it in experiments. The modules are imported and run; nothing
// here reads the page for wording.
import {test} from 'node:test';
import {STEP_RUNNERS} from '../tools/scene-start-steps.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {composeWorkbenchHost,loadWorkbenchHost,bindingsFrom,workbenchHostMembers} from '../src/workbench-host/compose.mjs';
import {live,mount,operation,snapshot,checkMember,crossesToWorker} from '../src/workbench-host/contract.mjs';
import * as controls from '../src/workbench-host/controls.host.mjs';
import * as fluid from '../src/workbench-host/fluid.host.mjs';
import * as scene from '../src/workbench-host/scene.host.mjs';
import * as volume from '../src/workbench-host/volume.host.mjs';
import * as fire from '../src/workbench-host/fire.host.mjs';
import * as atmosphere from '../src/workbench-host/atmosphere.host.mjs';
import * as rendering from '../src/workbench-host/rendering.host.mjs';
import * as flame from '../src/workbench-host/flame.host.mjs';
import {setVolumePrototype} from '../src/workbench-state/stage.mjs';
import {installRelativeNumberDrag} from '../src/scene-control-history.mjs';
import {BoxGeometry,Mesh,PerspectiveCamera,Vector3} from '../lib/three.core.js';
import {resolveChain,binderReaches,ENTRY_STATEMENTS} from '../tools/workbench-host-check.mjs';
import {setRenderer} from '../src/workbench-state/stage.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const value=returns=>snapshot(returns);
const one=(module,page,source=module.group+'.host.mjs')=>composeWorkbenchHost({contributions:[{source,module}],bind:bindingsFrom(page)})[module.group];
const calls=()=>{const log=[];const record=name=>(...args)=>{log.push([name,...args]);};return {log,record};};

test('modules add to one group and one namespace without touching each other',()=>{
  const page={count:1};
  const a={group:'scene',needs:['count'],members:{open:value('a'),'materials.read':value('m')},install:p=>({open:()=>p.count,materials:{read:()=>'read'}})};
  const b={group:'scene',needs:[],members:{replaceSelection:value('b'),'materials.slots':value('s')},install:()=>({replaceSelection:()=>'replaced',materials:{slots:()=>'slots'}})};
  const c={group:'paint',needs:[],members:{open:value('c')},install:()=>({open:()=>'paint'})};
  const host=composeWorkbenchHost({contributions:[{source:'b.host.mjs',module:b},{source:'c.host.mjs',module:c},{source:'a.host.mjs',module:a}],bind:bindingsFrom(page)});
  assert.deepEqual(Object.keys(host),['scene','paint']);
  assert.deepEqual(Object.keys(host.scene).sort(),['materials','open','replaceSelection']);
  assert.deepEqual([host.scene.open(),host.scene.replaceSelection(),host.scene.materials.read(),host.scene.materials.slots(),host.paint.open()],[1,'replaced','read','slots','paint']);
  page.count=2;assert.equal(host.scene.open(),2,'a capability reads the page binding when it runs, not when it was installed');
  const members=workbenchHostMembers(host);
  assert.deepEqual(Object.keys(members).sort(),['paint.open','scene.materials.read','scene.materials.slots','scene.open','scene.replaceSelection']);
  assert.equal(members['scene.materials.slots'].source,'b.host.mjs');
});

test('a getter stays live and a value keeps its identity through composition',()=>{
  const document={},page={ready:'first',document};
  const module={group:'volume',needs:['ready','document'],members:{ready:live('a promise'),document:live('the Document')},install:p=>({get ready(){return p.ready;},document:p.document})};
  const group=one(module,page);
  assert.equal(group.ready,'first');page.ready='second';assert.equal(group.ready,'second');
  assert.equal(group.document,document);
});

test('two modules providing one member is refused, naming both',()=>{
  const make=()=>({group:'scene',needs:[],members:{open:value('x')},install:()=>({open(){}})});
  assert.throws(()=>composeWorkbenchHost({contributions:[{source:'one.host.mjs',module:make()},{source:'two.host.mjs',module:make()}],bind:bindingsFrom({})}),
    /scene\.open is provided by both one\.host\.mjs and two\.host\.mjs/);
});

test('a member and a namespace cannot share a path',()=>{
  const leaf={group:'scene',needs:[],members:{materials:value('x')},install:()=>({materials:{}})};
  const under={group:'scene',needs:[],members:{'materials.read':value('x')},install:()=>({materials:{read(){}}})};
  assert.throws(()=>composeWorkbenchHost({contributions:[{source:'a.host.mjs',module:leaf},{source:'b.host.mjs',module:under}],bind:bindingsFrom({})}),/b\.host\.mjs adds members under scene\.materials, which a\.host\.mjs provides as a member/);
  assert.throws(()=>composeWorkbenchHost({contributions:[{source:'a.host.mjs',module:under},{source:'b.host.mjs',module:leaf}],bind:bindingsFrom({})}),/b\.host\.mjs provides scene\.materials as a member, but a\.host\.mjs adds members under it/);
});

test('what a module provides and what it declares must be the same set',()=>{
  const undeclared={group:'fire',needs:[],members:{'coverage.read':value('x')},install:()=>({coverage:{read(){},set(){}}})};
  assert.throws(()=>one(undeclared,{}),/fire\.host\.mjs provides fire\.coverage\.set without declaring it in members/);
  const missing={group:'fire',needs:[],members:{read:value('x'),settings:value('y')},install:()=>({read(){}})};
  assert.throws(()=>one(missing,{}),/fire\.host\.mjs declares fire\.settings but install\(\) does not provide it/);
});

test('needs is the whole account of what a capability takes from the page',()=>{
  const reads={group:'scene',needs:['camera'],members:{camera:live('the camera'),renderer:live('the renderer')},install:p=>({camera:()=>p.camera,renderer:()=>p.renderer})};
  const group=one(reads,{camera:'camera',renderer:'renderer'});
  assert.equal(group.camera(),'camera');
  assert.throws(()=>group.renderer(),/scene\.host\.mjs reads the page binding renderer without naming it in needs/);
  const writes={group:'volume',needs:['draft'],members:{clear:operation('clears',{handles:'none',revision:'none',disposal:'none'})},install:p=>({clear(){p.draft=null;}})};
  assert.throws(()=>one(writes,{draft:1}).clear(),/volume\.host\.mjs assigns the page binding draft without naming it in writes/);
  const page={draft:1};one({...writes,needs:[],writes:['draft']},page).clear();assert.equal(page.draft,null);
  assert.throws(()=>one(reads,{renderer:'renderer'}),/scene\.host\.mjs needs the page binding camera: camera is not defined/);
  assert.throws(()=>one({...reads,needs:['camera; alert(1)']},{}),/is not a binding name/);
});

test('a declaration says what its kind owes',()=>{
  assert.throws(()=>checkMember('scene.open',live('')),/scene\.open is live and must say what makes it page-only/);
  assert.throws(()=>checkMember('scene.open',mount()),/is mount and must say what makes it page-only/);
  assert.throws(()=>checkMember('scene.ground',snapshot('')),/is a snapshot and must say what it returns/);
  assert.throws(()=>checkMember('scene.select',operation('selects',{handles:'the object id, in',revision:'none'})),/is an operation and must state its disposal/);
  assert.throws(()=>checkMember('scene.select',{kind:'thing'}),/unknown kind "thing"/);
  assert.throws(()=>one({group:'scene',needs:[],members:{select:operation('selects')},install:()=>({select(){}})},{}),/scene\.select is an operation and must state its handles/);
  assert.equal(crossesToWorker(operation('x',{handles:'none',revision:'none',disposal:'none'})),true);
  assert.equal(crossesToWorker(operation('x',{handles:'none',revision:'none',disposal:'none',pageOnly:'returns callbacks'})),false);
  assert.equal(crossesToWorker(live('a renderer')),false);
});

test('loading discovers, imports and composes, and says which file failed',async()=>{
  const module={group:'scene',needs:[],members:{open:value('x')},install:()=>({open:()=>'opened'})};
  const host=await loadWorkbenchHost({bind:bindingsFrom({}),discover:async()=>['/src/workbench-host/scene.host.mjs'],load:async()=>module});
  assert.equal(host.scene.open(),'opened');
  await assert.rejects(loadWorkbenchHost({bind:bindingsFrom({}),discover:async()=>[],load:async()=>module}),/discovery listed no capability modules/);
  await assert.rejects(loadWorkbenchHost({bind:bindingsFrom({}),discover:async()=>['/src/workbench-host/broken.host.mjs'],load:async()=>{throw Error('Unexpected token');}}),/\/src\/workbench-host\/broken\.host\.mjs did not load: Unexpected token/);
  const fetch=async(url,options)=>{assert.equal(url,'/api/workbench-host');assert.equal(options.cache,'no-store');return {ok:false,status:503};};
  const {discoverWorkbenchHost}=await import('../src/workbench-host/compose.mjs');
  await assert.rejects(discoverWorkbenchHost({fetch}),/Workbench host discovery HTTP 503/);
});

test('controls hands out the page’s own controls',()=>{
  const mountObject=()=>{},document={},registered=[];
  const page={document,sceneOwnerControls:{mount:mountObject},transformPreferences:{orientation:'world',pivot:'median'},sceneComponents:{register:(...args)=>registered.push(args)}};
  const group=one(controls,page);
  assert.equal(group.document,document);assert.equal(group.installNumberDrag,installRelativeNumberDrag);assert.equal(group.mountObject,mountObject);
  const settings=group.transformSettings();assert.deepEqual(settings,{orientation:'world',pivot:'median'});assert.notEqual(settings,page.transformPreferences);
  const adapter={};group.components.register('rig',adapter);assert.deepEqual(registered,[['rig',adapter]]);
});

test('fluid.open waits for the viewer, opens the water experiment, then shows its tool',async()=>{
  const order=[];let admit;const ready=new Promise(resolve=>admit=resolve);
  const page={workbenchViewerReady:ready,waterFeature:{async openExperiment(setup){order.push(['open',setup]);return 'capability';}},setActiveTab:tab=>order.push(['tab',tab])};
  const opening=one(fluid,page).open({depth:2});await Promise.resolve();assert.deepEqual(order,[]);
  admit();assert.equal(await opening,'capability');assert.deepEqual(order,[['open',{depth:2}],['tab','finger-fluid-bench']]);
});

test('scene wraps the working scene, its materials and the viewport',async()=>{
  const {log,record}=calls();
  const camera=new PerspectiveCamera(50,1,.1,100),orbit={target:new Vector3(0,0,-5),update:record('controls')},ground={position:{x:1,y:.5,z:-2},visible:true},objects=[{id:'a'}],session={};
  const page={workbenchViewerReady:Promise.resolve(),workbenchSceneHost:{open:()=>session,rendering:()=>'context'},setActiveTab:record('tab'),
    refreshWorkbenchAssetPresentation(){},isSceneItemVisible:id=>id==='a',workingScene:{objects},
    window:{selectSceneObject:id=>'selected '+id,kaminosSetSceneObjectTransform:(id,pose)=>[id,pose],_kaminosDirty:record('dirty')},
    materialInspector:{create:options=>['create',options],edit:(id,patch)=>['edit',id,patch]},sceneMaterials:{read:()=>'materials'},
    scenePlacementTools:{edits:{subscribe:fn=>['subscribed',fn]}},groundPlane:ground,camera,controls:orbit,authoringWorkspace:{setMode:record('mode')}};
  const group=one(scene,page);
  assert.equal(await group.open(),session);assert.deepEqual(log,[['tab','assets']]);
  assert.equal(group.refreshPresentation,page.refreshWorkbenchAssetPresentation);
  assert.equal(group.rendering(),'context');assert.equal(group.isVisible('a'),true);assert.equal(group.isVisible('b'),false);
  try{setRenderer('first');assert.equal(group.renderer(),'first');setRenderer('rebuilt');assert.equal(group.renderer(),'rebuilt','a renderer rebuilt after a lost device is the one in use');}finally{setRenderer(undefined);}
  assert.equal(group.objects(),objects);assert.equal(group.select('a'),'selected a');
  assert.deepEqual(group.materials.create({kind:'glaze'}),['create',{kind:'glaze'}]);assert.deepEqual(group.materials.edit('m',{name:'n'}),['edit','m',{name:'n'}]);
  assert.equal(group.materials.read(),'materials');const listener=()=>{};assert.deepEqual(group.materials.subscribe(listener),['subscribed',listener]);
  assert.deepEqual(group.ground(),{center:[1,.5,-2],height:.5,radius:5,visible:true});
  log.length=0;const framed=new Mesh(new BoxGeometry(2,2,2));framed.position.set(3,0,0);group.frame([framed]);
  assert.deepEqual(orbit.target.toArray(),[3,0,0],'the page’s view controls turn about what was framed');assert.ok(camera.position.distanceTo(framed.position)>2);assert.deepEqual(log,[['controls'],['dirty']]);
  assert.deepEqual(group.setTransform('a',{position:[0,1,0]}),['a',{position:[0,1,0]}]);
  log.length=0;group.enterWorkbench();assert.deepEqual(log,[['mode','workbench'],['tab','assets',{reveal:false}]]);
  page.workbenchSceneHost=null;await assert.rejects(group.open(),/Shared scene host unavailable/);
});

test('volume.followObject moves the flame domain with the object it follows',()=>{
  const {log,record}=calls();let binding;
  const page={ownerVolumeReady:'loading',followFlameDomain:translation=>{record('follow')(translation);return 'primitives';}};
  const group=one(volume,page),runtime=answer=>({bindFollowingDomain(options){binding=options;return answer;}});
  assert.equal(group.ready,'loading');page.ownerVolumeReady='loaded';assert.equal(group.ready,'loaded');
  const object={getWorldPosition:target=>target.set(4,5,6)};
  try{
    const first=runtime('bound'),rebuilt=runtime('bound again');
    assert.equal(group.get(),null,'there is no runtime until the page starts one');
    setVolumePrototype(first);assert.equal(group.get(),first);
    assert.equal(group.followObject(object),'bound');assert.deepEqual(binding.getPosition(),[4,5,6]);
    assert.equal(binding.onTranslation([1,2,3]),'primitives','the runtime gets the collision primitives the page answers with');
    assert.deepEqual(log,[['follow',[1,2,3]]]);
    setVolumePrototype(rebuilt);assert.equal(group.get(),rebuilt,'a runtime rebuilt after a lost device is the one in use');
    assert.equal(group.followObject(object),'bound again');
  }finally{setVolumePrototype(null);}
});

test('no capability file assigns a page binding',()=>{
  for(const [name,module] of Object.entries({controls,fluid,scene,volume,fire,atmosphere,rendering,flame}))assert.deepEqual(module.writes??[],[],`${name} asks the page to change its own variables`);
});

test('fire places an owned unit with an explicit handle and disposal',async()=>{
  const {log,record}=calls();const unitRoot={},style={};
  const page={addFireUnitFromBasin:async(preset,options)=>{log.push(['basin',preset,options]);return 'unit-1';},authoredFireUnits:new Map([['unit-1',{owner:{root:unitRoot}}]]),
    workingScene:{find:id=>id==='unit-1'?{object:unitRoot}:null},sceneMembership:{removeOwned:record('removeOwned')},
    window:{kaminosSceneAuthoring:{addFlameEmitter:(id,options)=>['added',id,options]},kaminosFlameEmitterState:()=>'emitter',kaminosFlameAuthoring:{read:()=>'settings'},selectSceneObject:id=>'selected '+id,_kaminosDirty:record('dirty')},
    scenePlacementTools:{edits:{apply:(...args)=>args}},
    readFineCoverageState(){},setFineCoverageSettings(){},readAdaptiveMaterialSettings(){},setAdaptiveMaterialSettings(){},adoptAdaptiveMaterialExperiment(){},
    primaryAuthoredFlameSource:()=>({id:'flame-source'})};
  const group=one(fire,page);
  const placed=await group.placeBasin('vsp-1',{scale:2});
  assert.deepEqual(log,[['basin','vsp-1',{scale:2}]]);assert.equal(placed.id,'unit-1');assert.equal(placed.active(),true);
  page.workingScene.find=()=>({object:{}});assert.equal(placed.active(),false,'another object under the same id is not this unit');
  placed.dispose();assert.deepEqual(log.at(-1),['removeOwned',{id:'unit-1',root:unitRoot}]);
  globalThis.window={location:{search:'?volume_light_field=0&volume_collision=kiln&other=2',hash:''}};
  try{assert.deepEqual(group.add('vsp-2'),['added','vsp-2',{lightingRoute:{volume_light_field:'0',volume_collision:'kiln'}}]);}finally{delete globalThis.window;}
  assert.ok(!fire.needs.includes('fireLightFieldRouteParams'),'the route comes from src/page/shared.mjs, not through the page');
  assert.deepEqual(group.setEnabled(false),['@flame-source-enabled',{enabled:false},'Disable fire source']);
  assert.deepEqual(group.setEnabled(true),['@flame-source-enabled',{enabled:true},'Enable fire source']);
  assert.equal(group.read(),'emitter');assert.equal(group.settings(),'settings');
  assert.equal(group.coverage.read,page.readFineCoverageState);assert.equal(group.coverage.set,page.setFineCoverageSettings);
  assert.equal(group.adaptiveMaterial.read,page.readAdaptiveMaterialSettings);assert.equal(group.adaptiveMaterial.set,page.setAdaptiveMaterialSettings);assert.equal(group.adaptiveMaterial.adopt,page.adoptAdaptiveMaterialExperiment);
  assert.equal(group.select(),'selected flame-source');
  try{setVolumePrototype({canvasElement:()=>({style})});group.setVisible(false);assert.equal(style.opacity,'0');group.setVisible(true);assert.equal(style.opacity,'1');}finally{setVolumePrototype(null);}
});

test('atmosphere.open shares ash settings with the volume through the page',async()=>{
  let created;const shared=[];
  const page={workbenchViewerReady:Promise.resolve(),ownerVolumeReady:Promise.resolve(),scene:'scene',camera:'camera',
    keepSharedAshAtmosphere:next=>shared.push(next),groundPlane:{position:{y:.25}},sceneAshAtmosphereSettings:{density:0,color:[0,0,0]}};
  const group=composeWorkbenchHost({contributions:[{source:'atmosphere.host.mjs',module:{...atmosphere,install:p=>atmosphere.install(p,{loadAtmosphere:async()=>({createAshAtmosphere:options=>{created=options;return 'atmosphere';}})})}}],bind:bindingsFrom(page)}).atmosphere;
  try{setRenderer('renderer');assert.equal(await group.open({density:.3}),'atmosphere');}finally{setRenderer(undefined);}
  assert.deepEqual([created.scene,created.camera,created.renderer,created.groundY,created.settings],['scene','camera','renderer',.25,{density:.3}]);
  const read=created.volume.sharedAshAtmosphere();assert.deepEqual(read,{density:0,color:[0,0,0]});assert.notEqual(read,page.sceneAshAtmosphereSettings);
  const next={density:1,color:[1,1,1]};created.volume.setSharedAshAtmosphere(next);
  assert.deepEqual(shared,[next],'the page keeps them and tells the volume');
});

test('rendering reads and sets scene lighting through the page',()=>{
  const {log,record}=calls();const settings={mode:'combined'};
  const page={setSceneGIControls:value=>['gi',value],sceneGISettings:settings,window:{kaminosSceneReflections:{set:value=>['reflections',value],read:()=>'reflections'},
    kaminosFireLightFieldDebugState:()=>'fire lighting',kaminosFireLightFieldSetWitnessMute:record('mute')}};
  const group=one(rendering,page);
  assert.deepEqual(group.gi({slices:2}),['gi',{slices:2}]);const read=group.readGI();assert.deepEqual(read,settings);assert.notEqual(read,settings);
  assert.deepEqual(group.reflections({on:true}),['reflections',{on:true}]);assert.equal(group.readReflections(),'reflections');
  assert.equal(group.readFireLighting(),'fire lighting');group.muteFireLighting(true);assert.deepEqual(log,[['mute',true]]);
  assert.throws(()=>group.openGISourceComparison({},[]),/Open this comparison with \?experiment=gi-source-study/);
  page.window.kaminosGISourceComparison={open:(root,candidates)=>['comparison',root,candidates]};assert.deepEqual(group.openGISourceComparison('root',['a']),['comparison','root',['a']]);
});

test('flame.open waits for the viewer',async()=>{
  let admit;const ready=new Promise(resolve=>admit=resolve);let opened=0;
  const opening=one(flame,{workbenchViewerReady:ready,openFlameWorkbench:()=>{opened++;return 'workbench';}}).open();
  await Promise.resolve();assert.equal(opened,0);admit();assert.equal(await opening,'workbench');
});

// The check has to be able to fail. Each case below is a checkout with one fault,
// and the check is run on it the way lanes and CI run it: as the command.
function checkout(files){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'kaminos-workbench-host-'));
  for(const [name,text] of Object.entries(files)){if(text===undefined)continue;const file=path.join(directory,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);}
  return directory;
}
const page=script=>`<template id="kaminos-legacy-page-module"><script type="module">\n${script}\n</script></template>`;
const capability=({needs="['workingScene']",writes='[]',members="{objects:{kind:'live',pageOnly:'live records'},isVisible:{kind:'snapshot',returns:'shown',pageOnly:false}}",
  install='page=>({objects:()=>page.workingScene.objects,isVisible:()=>true})'}={})=>
  `export const group='scene';export const needs=${needs};export const writes=${writes};export const members=${members};export const install=${install};`;
const sound={
  'index.html':page("import {working} from './src/working-scene.mjs';\nconst workingScene=working;\nlet draft=null;\nfunction helper(){const hidden=1;return hidden;}"),
  'src/workbench-host/scene.host.mjs':capability(),
  'experiments/study.experiment.mjs':"export default {create({host}){host.scene.objects();return host.scene.isVisible('a');}};",
};
const tool=path.join(root,'tools','workbench-host-check.mjs');
const BINDER="function workbenchHostBinding(__workbenchHostName){return eval(`({get value(){return ${__workbenchHostName};},set value(__workbenchHostValue){${__workbenchHostName}=__workbenchHostValue;}})`);}";
const bound={...sound,'index.html':page("import {working} from './src/working-scene.mjs';\nconst workingScene=working;\nlet draft=null;\nfunction helper(){const hidden=1;return hidden;}\n"+BINDER)};
function runCheck(change,{json=true,both=false}={}){
  const directory=checkout({...bound,...change});
  const command=(...flags)=>spawnSync(process.execPath,['--expose-internals',tool,'--repo-root',directory,...flags],{encoding:'utf8',maxBuffer:64*1024*1024});
  try{
    const result={};
    if(!json){const run=command();result.status=run.status;result.text=run.stdout;if(!both)return result;}
    const run=command('--json');result.status=run.status;
    try{result.report=JSON.parse(run.stdout);}catch{throw Error(`the check printed no report (exit ${run.status}): ${run.stderr||run.stdout}`);}
    return result;
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
}
// The check parses with the Acorn inside Node. Where that cannot be loaded the cases
// that run the command are skipped with a warning, as tests/index-html-unresolved-names-contracts.mjs does.
const parser=spawnSync(process.execPath,['--expose-internals',tool,'--repo-root',root,'--json'],{encoding:'utf8',maxBuffer:64*1024*1024});
const unavailable=parser.status===3?(parser.stderr||'').trim()||'parser unavailable':null;
if(unavailable)console.log(`kaminos-test-warning: the Workbench host check did not run: ${unavailable.replace(/\s+/g,' ')}; use a Node release that bundles acorn, or set KAMINOS_UNRESOLVED_ACORN_MODULE to its module path`);
const checked=(name,run)=>test(name,t=>unavailable?t.skip('the check cannot run: '+unavailable):run(t));
const experiment=body=>({'experiments/study.experiment.mjs':body});
const unresolved=report=>report.uses.unresolved.map(use=>[use.file,use.line,use.chain,use.reason]);
const bindingProblems=report=>(report.bindings.problems??[]).map(problem=>[problem.kind,problem.name]);

checked('a comment or a message that ends a sentence with “host.” is not a use of the host',()=>{
  const {status,report}=runCheck(experiment('// Uses the Workbench host.\nexport default {create({host}){if(!host)throw Error("No host. Open Workbench first.");/* the host. Next */return host.scene.objects();}};'));
  assert.deepEqual(unresolved(report),[]);assert.equal(report.uses.checked,1);assert.equal(report.ok,true);assert.equal(status,0);
});

checked('destructuring the host with a default and a rest is read as written',()=>{
  const {report}=runCheck(experiment('export default {create({host}){const {scene=null,...rest}=host;return [scene,rest];}};'));
  assert.deepEqual(unresolved(report),[]);assert.equal(report.ok,true);
  const unknown=runCheck(experiment('export default {create({host}){const {lighting=null,...rest}=host;return [lighting,rest];}};')).report;
  assert.deepEqual(unresolved(unknown),[['experiments/study.experiment.mjs',1,'host.lighting','lighting is not a host group']]);
});

checked('nested destructuring is followed to the members it names',()=>{
  const {status,report}=runCheck(experiment('export default {create({host}){\n const {scene:{objects,bogus}}=host;return [objects,bogus];}};'));
  assert.deepEqual(unresolved(report),[['experiments/study.experiment.mjs',2,'host.scene.bogus','the host has no scene.bogus']]);assert.equal(status,1);
  const parameter=runCheck(experiment('export default {create({host:{scene:{isVisible,missing}}}){return [isVisible,missing];}};')).report;
  assert.deepEqual(unresolved(parameter),[['experiments/study.experiment.mjs',1,'host.scene.missing','the host has no scene.missing']]);
});

checked('a helper’s own variable named host does not hide the experiment’s uses',()=>{
  const {report}=runCheck(experiment("function mk(){const host=document.createElement('div');host.append('x');return host;}\nexport default {create({host}){mk();return host.nonexistent.foo();}};"));
  assert.deepEqual(unresolved(report),[['experiments/study.experiment.mjs',2,'host.nonexistent.foo','nonexistent is not a host group']]);
});

checked('a group kept under another name is counted as handed on, and the host under another name is still the host',()=>{
  const {report}=runCheck(experiment('export default {create({host}){const {scene}=host,fire=host.fire,h=host;\n scene.bogus();fire.read();\n return h.scene.gone();}};'));
  assert.deepEqual(unresolved(report),[['experiments/study.experiment.mjs',1,'host.fire','fire is not a host group'],['experiments/study.experiment.mjs',3,'host.scene.gone','the host has no scene.gone']]);
  assert.deepEqual(report.uses.passedAlong.map(use=>[use.line,use.chain]),[[1,'host.scene']],'scene.bogus() is not followed');
});

// A member read without a call and taken apart by a pattern that names no key of it is still a use of that member.
// Each form's second line reads a member the host has, so the form is shown to be counted and not only refused.
for(const [form,body] of Object.entries({
  'an array pattern':'const [first]=host.scene.bogus;\n const [second]=host.scene.objects;return [first,second];',
  'an empty object pattern':'const {}=host.scene.bogus;\n const {}=host.scene.objects;return 1;',
  'a rest-only object pattern':'const {...rest}=host.scene.bogus;\n const {...kept}=host.scene.objects;return [rest,kept];',
  'a rest-only object pattern in an assignment':'let rest,kept;({...rest}=host.scene.bogus);\n ({...kept}=host.scene.objects);return [rest,kept];',
  'a member of another object as the target':'const holder={};({bogus:holder.first}=host.scene);\n ({objects:holder.second}=host.scene);return holder;',
  'a key written in brackets':"const key='x',{[key]:first}=host.scene.bogus;\n const {[key]:second}=host.scene.objects;return [first,second];",
}))checked('a host member read without a call and taken apart by '+form+' is a use of that member',()=>{
  const {status,report}=runCheck(experiment(`export default {create({host}){\n ${body}}};`));
  assert.deepEqual(unresolved(report),[['experiments/study.experiment.mjs',2,'host.scene.bogus','the host has no scene.bogus']]);
  assert.equal(report.uses.checked,2,'the member the host has is counted as a use');assert.equal(status,1);
});

checked('window and document cannot be assigned, and the check says so',()=>{
  const {status,report}=runCheck({'src/workbench-host/scene.host.mjs':capability({writes:"['draft','window','document']"})});
  assert.deepEqual(bindingProblems(report),[['unwritable','document'],['unwritable','window']]);assert.equal(report.ok,false);assert.equal(status,1);
});

test('reading a page binding takes needs; writes alone only assigns',()=>{
  const module={group:'volume',needs:[],writes:['draft'],members:{peek:value('the draft'),clear:operation('clears',{handles:'none',revision:'none',disposal:'none'})},install:p=>({peek:()=>p.draft,clear(){p.draft=null;}})};
  const page={draft:1},group=one(module,page);
  assert.throws(()=>group.peek(),/volume\.host\.mjs reads the page binding draft without naming it in needs/);
  group.clear();assert.equal(page.draft,null);
  assert.equal(one({...module,needs:['draft']},{draft:2}).peek(),2);
});

test('a name every object already has cannot be a group or a member',()=>{
  const make=(group,path)=>({group,needs:[],members:{[path]:value('x')},install:()=>path.split('.').reduceRight((inner,part)=>({[part]:inner}),()=>'x')});
  try{
    for(const [group,path] of [['constructor','kaminosHostProbe'],['scene','toString'],['scene','hasOwnProperty.kaminosHostProbe']])
      assert.throws(()=>one(make(group,path),{},'probe.host.mjs'),/probe\.host\.mjs .*which every object already has/,`${group}.${path}`);
    const proto={group:'scene',needs:[],members:{['__proto__.kaminosHostProbe']:value('x')},install:()=>({['__proto__']:{kaminosHostProbe:()=>'x'}})};
    assert.throws(()=>one(proto,{},'probe.host.mjs'),/probe\.host\.mjs .*which every object already has/,'__proto__');
  }finally{delete Object.kaminosHostProbe;delete Object.prototype.hasOwnProperty.kaminosHostProbe;}
});

checked('a page whose module script is missing is reported, not read as something else',()=>{
  const {status,report}=runCheck({'index.html':'<!DOCTYPE html><script>var other=1;</script><template id="kaminos-legacy-page-module"></template>'});
  assert.match(report.bindings.error??'',/the page module script was not found/);assert.equal(report.ok,false);assert.equal(status,1);
});

checked('a name the page’s binder declares for itself is reported as out of reach',()=>{
  const eager="function workbenchHostBinding(name){return eval(`({get value(){return ${name};},set value(next){${name}=next;}})`);}";
  const parameters=runCheck({'index.html':page("const workingScene={};\nlet draft=null,name='page',next=1;\n"+eager),'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','name']",writes:"['next']"})}).report;
  assert.deepEqual(bindingProblems(parameters),[['shadowed','name'],['shadowed','next']]);assert.equal(parameters.ok,false);
  const late="function workbenchHostBinding(__n){const accessor=eval(`({get value(){return ${__n};},set value(__v){${__n}=__v;}})`);const host=accessor,{id,inputsText}=host;return accessor;}";
  const locals=runCheck({'index.html':page("const workingScene={},host='h',id='i',inputsText='t';\n"+late),'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','host','id','inputsText']"})}).report;
  assert.deepEqual(bindingProblems(locals),[['shadowed','host'],['shadowed','id'],['shadowed','inputsText']]);
  const absent=runCheck({'index.html':sound['index.html']}).report;
  assert.equal(absent.ok,false);assert.match(JSON.stringify(absent.bindings),/no workbenchHostBinding function/);
});

checked('the check passes a sound checkout and fails each faulty one for its own reason',()=>{
  const ok=runCheck({});assert.equal(ok.report.ok,true,JSON.stringify(ok.report.warnings));assert.equal(ok.status,0);assert.equal(ok.report.uses.checked,2);assert.deepEqual(ok.report.warnings,[]);

  const renamed=runCheck(experiment("export default {create({host}){return host.scene.visible('a')+host.scene.objects().length;}};"));
  assert.equal(renamed.status,1);assert.deepEqual(unresolved(renamed.report),[['experiments/study.experiment.mjs',1,'host.scene.visible','the host has no scene.visible']]);
  assert.match(runCheck(experiment("export default {create({host}){return host.scene.visible('a')+host.scene.objects().length;}};"),{json:false}).text,/uses  FAILED  1 of 2 host chains do not resolve/);

  const group=runCheck(experiment('export default {create({host}){return host.lighting.read();}};')).report;
  assert.equal(group.ok,false);assert.equal(group.uses.unresolved[0].reason,'lighting is not a host group');

  const elsewhere=runCheck({'src/feature.mjs':'export const run=host=>host.scene.missing()+host.append(1);'}).report;
  assert.equal(elsewhere.ok,false);assert.deepEqual(elsewhere.uses.unresolved.map(use=>use.chain),['host.scene.missing'],'outside experiments only chains that start with a host group are held to it');

  const removed=runCheck({'src/workbench-host/scene.host.mjs':capability({members:"{objects:{kind:'live',pageOnly:'live records'}}",install:'page=>({objects:()=>page.workingScene.objects})'})}).report;
  assert.equal(removed.ok,false);assert.deepEqual(removed.uses.unresolved.map(use=>use.chain),['host.scene.isVisible']);

  const undeclared=runCheck({'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','hidden','sceneSelectionHistory']"})}).report;
  assert.equal(undeclared.ok,false);assert.equal(undeclared.uses.ok,true);
  assert.deepEqual(bindingProblems(undeclared),[['undeclared','hidden'],['undeclared','sceneSelectionHistory']],'a name inside a function is not a page binding');

  const constant=runCheck({'src/workbench-host/scene.host.mjs':capability({writes:"['workingScene','draft']"})}).report;
  assert.equal(constant.ok,false);assert.deepEqual(bindingProblems(constant),[['unwritable','workingScene']]);

  const assigned=runCheck({'src/workbench-host/scene.host.mjs':capability({writes:"['working','helper','draft']"})}).report;
  assert.deepEqual(bindingProblems(assigned),[['unwritable','working']],'an import cannot be assigned; a function and a let can');

  const imported=runCheck({'src/workbench-host/scene.host.mjs':capability({needs:"['working','window']"}).replace('page.workingScene','page.working')}).report;
  assert.equal(imported.ok,true,'a name the page imports still resolves; it is a warning and not a failure');

  const twice=runCheck({'src/workbench-host/scene.more.host.mjs':capability()}).report;
  assert.equal(twice.ok,false);assert.match(twice.composition.error,/scene\.objects is provided by both src\/workbench-host\/scene\.host\.mjs and src\/workbench-host\/scene\.more\.host\.mjs/);

  const none=runCheck({'src/workbench-host/scene.host.mjs':undefined}).report;
  assert.equal(none.ok,false);assert.match(none.composition.error,/holds no \*\.host\.mjs modules/);
});

checked('chains are read from code as written',()=>{
  const {report}=runCheck(experiment("export default {create({host}){const a=host?.scene?.objects(),b=this.host.scene.x,c=host\n  .scene.isVisible('a');import('./scene-host.mjs');\n return [a,b,c,`${host.scene.gone} host.scene.text`,host['scene'].computed];}};"));
  assert.deepEqual(unresolved(report),[['experiments/study.experiment.mjs',3,'host.scene.gone','the host has no scene.gone']]);
  assert.equal(report.uses.checked,3,'this.host, text inside a string and a computed key are not chains');
  const members=new Set(['scene.open','fire.coverage.read']);
  assert.equal(resolveChain(['fire','coverage'],members).state,'passed-along');
  assert.equal(resolveChain(['fire','coverage','write'],members).state,'unresolved');
  assert.equal(resolveChain(['scene','open','then'],members).state,'resolved');
  assert.equal(resolveChain(['particleQualityHost','read'],members,{strict:true}).state,'not-host');
});

checked('a file the parser cannot read is reported, not passed over',()=>{
  const {status,report}=runCheck({'experiments/broken.experiment.mjs':'export default {create({host}){return host.scene.objects(;}};'});
  assert.deepEqual(report.uses.unparsed.map(entry=>entry.file),['experiments/broken.experiment.mjs']);assert.equal(report.ok,false);assert.equal(status,1);
});

checked('each problem is one warning that names the file, the member or binding, and the remedy',()=>{
  const use=runCheck(experiment("export default {create({host}){\n return host.scene.visible('a');}};")).report;
  assert.equal(use.warnings.length,1);
  assert.match(use.warnings[0],/^Workbench host: experiments\/study\.experiment\.mjs:2 uses host\.scene\.visible: the host has no scene\.visible\. Remedy: /);
  const binding=runCheck({'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','hidden']",writes:"['workingScene','workingScene']"})}).report;
  assert.equal(binding.warnings.length,2);
  assert.match(binding.warnings[0],/^Workbench host: src\/workbench-host\/scene\.host\.mjs names the page binding hidden, which the page module does not declare at its top level\. Remedy: /);
  assert.match(binding.warnings[1],/^Workbench host: src\/workbench-host\/scene\.host\.mjs lists workingScene in writes, but the page declares it as a constant\. Remedy: take workingScene out of writes and change what it holds through its own methods, or declare it with let in the page\.$/);
  const moved=runCheck({'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','working','working']",writes:"['working','working']"})}).report;
  assert.deepEqual(moved.warnings.length,2);
  assert.match(moved.warnings[0],/^Workbench host: src\/workbench-host\/scene\.host\.mjs lists working in writes, but the page imports it from \.\/src\/working-scene\.mjs, and only that module can assign it\. Remedy: take working out of writes, and import and call the function that module exports for changing it/);
  assert.match(moved.warnings[1],/^Workbench host: src\/workbench-host\/scene\.host\.mjs names the page binding working, which the page itself imports/,'a file that lists a name twice is named once');
});

// The entry function as the check lists it, for a small page that has the function. Whether the shipped page still
// matches the list is a warning of the check on this checkout, like its other findings, and no test fails for it.
const ENTRY=`async function installOwnerWorkbenchEntry() {\n  ${ENTRY_STATEMENTS.join('\n  ')}\n}`;
const withEntry=entry=>({'index.html':bound['index.html'].replace('\n</script>','\n'+entry+'\n</script>')});
const INLINE=/^Workbench entry: installOwnerWorkbenchEntry in index\.html /;
const inline=(...edits)=>{
  let entry=ENTRY;for(const [from,to] of edits){assert.equal(entry.split(from).length,2,from);entry=entry.replace(from,()=>to);}
  const {status,report}=runCheck(withEntry(entry));assert.equal(report.ok,true,'it reports and never refuses');assert.equal(status,0);
  const lines=report.warnings.filter(line=>INLINE.test(line));assert.ok(lines.length<=1,'one line, however many steps');return {line:lines[0]??null,entry:report.entry};
};
checked('the listed entry function is not reported, whatever its spacing or comments',()=>{
  assert.equal(inline().line,null);
  assert.equal(inline(["if(ownerExperimentEntry)return;","// Opened once.\n  if (ownerExperimentEntry)\n    return;"],['workbenchWiring=wiring;','workbenchWiring = wiring /* for the owner controls */']).line,null);
  assert.equal(runCheck({}).report.warnings.length,0,'a page without the function has nothing to report');
});
// Each of these is what one family of lane branches does to the function.
for(const [what,edits,expected] of [
  ['a service installed between the host and the entry',[['ownerExperimentEntry=await installOwnerExperimentEntry',"window.kaminosPaint=installPaintBench({host});\n  ownerExperimentEntry=await installOwnerExperimentEntry"]],'window.kaminosPaint=installPaintBench({host});'],
  ['listeners of its own at the entry',[['...wiring.listeners}','...wiring.listeners,onMounted:paintMounted}']],'ownerExperimentEntry=await installOwnerExperimentEntry({document,root,host,...wiring.listeners,onMounted:paintMounted});'],
  ['another selected context for the owner controls',[['selected:ownerControlsSelection','selected:()=>selectedPlacementEntry()??sceneComponents?.inspection()']],'sceneOwnerControls??=createSceneOwnerControls('],
  ['a parameter that says whether the scene was replaced',[['installOwnerWorkbenchEntry()','installOwnerWorkbenchEntry(isCurrent=()=>true)']],'(isCurrent=()=>true)'],
  ['a step written only with names the function already uses',[['  return wiring.firstOpen();',"  if(location.hash)history.replaceState(null,'',location.pathname);\n  return wiring.firstOpen();"]],"if(location.hash)history.replaceState(null,'',location.pathname);"],
])checked('a step kept in the entry function is reported: '+what,()=>{
  const {line,entry}=inline(...edits);assert.ok(line,'it is reported');assert.ok(line.includes(expected),line);assert.equal(entry.own.length,1);
  assert.match(line,/Remedy: put the step in a file in src\/workbench-wiring\//);
});

checked('a wiring file that cannot be read is reported like any other that does not load',()=>{
  const directory=checkout(bound);
  try{
    fs.mkdirSync(path.join(directory,'src/workbench-wiring'),{recursive:true});fs.symlinkSync('nowhere.mjs',path.join(directory,'src/workbench-wiring/gone.wiring.mjs'));
    const run=spawnSync(process.execPath,['--expose-internals',tool,'--repo-root',directory,'--json'],{encoding:'utf8'});
    const report=JSON.parse(run.stdout);assert.equal(report.ok,false);assert.equal(report.wiring.ok,false);assert.match(report.warnings[0],/gone\.wiring\.mjs did not load/);
    assert.equal(report.composition.ok,true,'the rest is still checked');
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});

checked('the check counts the page bindings reached by name',()=>{
  const {report,text}=runCheck({'src/workbench-host/more.host.mjs':capability({needs:"['workingScene','window']",writes:"['draft']",members:"{count:{kind:'snapshot',returns:'a count',pageOnly:false}}",install:'page=>({count:()=>page.workingScene.objects.length})'})},{json:false,both:true});
  assert.deepEqual(report.bridge,{count:3,names:['draft','window','workingScene']});
  assert.match(text,/^page bridge  3 distinct page bindings are reached by name through needs and writes$/m);
});

checked('a name the page only imports is a warning that names the file and where to import it from, and does not fail the check',()=>{
  const {status,report,text}=runCheck({'src/workbench-host/scene.host.mjs':capability({needs:"['working','window']"}).replace('page.workingScene','page.working'),
    'src/workbench-wiring/paint.wiring.mjs':"export const needs=['working','draft'];export const hooks=[];export const install=()=>{};"},{json:false,both:true});
  assert.equal(status,0);assert.equal(report.ok,true);assert.equal(report.warnings.length,1,JSON.stringify(report.warnings));
  assert.match(report.warnings[0],/^Workbench host: src\/workbench-host\/scene\.host\.mjs and src\/workbench-wiring\/paint\.wiring\.mjs names the page binding working, which the page itself imports from \.\/src\/working-scene\.mjs\. Remedy: import it /);
  assert.match(text,/^  Workbench host: .*the page itself imports from/m);assert.match(text,/^OK$/m);
  const forms=runCheck({'index.html':page("import whole from './src/whole.mjs';\nimport * as space from './src/space.mjs';\nimport {inner as outer} from './src/inner.mjs';\nconst workingScene={whole,space,outer};\n"+BINDER),
    'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','whole','space','outer']"})}).report;
  assert.equal(forms.ok,true);assert.deepEqual(forms.warnings.map(line=>/binding (\w+), .* imports from (\S+)\. Remedy/.exec(line)?.slice(1)),[['outer','./src/inner.mjs'],['space','./src/space.mjs'],['whole','./src/whole.mjs']]);
});

// Wiring files (src/workbench-wiring/*.wiring.mjs) are checked without being installed: what they
// declare is enough to say whether they compose and which page bindings they reach.
const wiringFile=({needs="['draft']",writes='[]',hooks="['changed']",install='()=>({changed(){}})'}={})=>
  `export const needs=${needs};export const writes=${writes};export const hooks=${hooks};export const install=${install};`;
const WIRING='src/workbench-wiring/';

checked('a checkout with no wiring files is sound, and the check says so',()=>{
  const {status,report,text}=runCheck({},{json:false,both:true});
  assert.equal(status,0);assert.deepEqual(report.wiring,{ok:true,files:[],hooks:{},firstOpen:null});
  assert.match(text,/^wiring  OK  no wiring files$/m);
  const empty=runCheck({[WIRING+'compose.mjs']:'export {};'}).report;
  assert.deepEqual(empty.wiring,{ok:true,files:[],hooks:{},firstOpen:null},'only *.wiring.mjs files are wiring files');
});

checked('wiring files are listed with the hooks they take, and their page bindings count toward the bridge',()=>{
  const {status,report,text}=runCheck({[WIRING+'paint.wiring.mjs']:wiringFile({writes:"['draft']",hooks:"['changed','firstOpen']",install:'()=>({changed(){},firstOpen(){}})'}),
    [WIRING+'library/materials.wiring.mjs']:wiringFile({needs:"['window']"})},{json:false,both:true});
  assert.equal(status,0,JSON.stringify(report.warnings));assert.equal(report.ok,true);
  assert.deepEqual(report.wiring,{ok:true,files:[WIRING+'library/materials.wiring.mjs',WIRING+'paint.wiring.mjs'],
    hooks:{changed:[WIRING+'library/materials.wiring.mjs',WIRING+'paint.wiring.mjs'],firstOpen:[WIRING+'paint.wiring.mjs']},firstOpen:WIRING+'paint.wiring.mjs'});
  assert.deepEqual(report.bridge,{count:3,names:['draft','window','workingScene']});assert.equal(report.bindings.probed,3);
  assert.match(text,/^wiring  OK  2 files: changed 2, firstOpen 1$/m);
  assert.match(runCheck({[WIRING+'step.wiring.mjs']:wiringFile({hooks:'[]',install:'()=>{}'})},{json:false}).text,/^wiring  OK  1 file, no hooks$/m);
});

checked('a wiring file’s page bindings are held to the page as a capability file’s are',()=>{
  const {status,report}=runCheck({[WIRING+'paint.wiring.mjs']:wiringFile({needs:"['draft','hidden']",writes:"['workingScene']"})});
  assert.equal(status,1);assert.equal(report.wiring.ok,true);assert.equal(report.bindings.ok,false);
  assert.deepEqual(report.bindings.problems.map(problem=>[problem.kind,problem.name,problem.sources]),
    [['undeclared','hidden',[WIRING+'paint.wiring.mjs']],['unwritable','workingScene',[WIRING+'paint.wiring.mjs']]]);
  assert.equal(report.warnings.length,2);
  assert.match(report.warnings[0],/^Workbench host: src\/workbench-wiring\/paint\.wiring\.mjs names the page binding hidden, which the page module does not declare at its top level\. Remedy: /);
});

checked('an entry of needs or writes that is not a binding name is the wiring file’s fault, and hides nothing else',()=>{
  for(const list of ['needs','writes'])for(const entry of ["'a.b'","'bad-name'","'class'",'123']){
    const names={needs:"['draft','alsoMissing']",writes:"['draft']"};names[list]=names[list].replace('[',`[${entry},`);
    const {status,report}=runCheck({[WIRING+'bad.wiring.mjs']:wiringFile(names)}),where=`${list} ${entry}`;
    assert.equal(status,1);assert.equal(report.wiring.ok,false,where);
    assert.equal(report.wiring.error,`Workbench wiring: src/workbench-wiring/bad.wiring.mjs names ${entry.replaceAll("'",'"')}, which is not a binding name`);
    assert.deepEqual(bindingProblems(report),[['undeclared','alsoMissing']],where+': the page is not blamed, and the name that is really missing is still found');
    assert.deepEqual(report.bridge.names,['alsoMissing','draft','workingScene'],where);assert.equal(report.warnings.length,2);
  }
});

checked('files that answer one hook are printed in the order they run, and a hook with one answer warns',()=>{
  const both=name=>({[WIRING+name+'.wiring.mjs']:wiringFile({hooks:"['changed','selectedAfter']",install:'()=>({changed(){},selectedAfter(){}})'})});
  const {status,report,text}=runCheck({...both('inspection'),...both('context')},{json:false,both:true});
  assert.equal(status,0);assert.equal(report.ok,true,'two files may answer one hook');
  assert.match(text,/^  changed runs src\/workbench-wiring\/context\.wiring\.mjs, then src\/workbench-wiring\/inspection\.wiring\.mjs$/m);
  assert.match(text,/^  selectedAfter runs src\/workbench-wiring\/context\.wiring\.mjs, then /m);
  assert.equal(report.warnings.length,1,'every file that hears a change is told; only one selected context is used');
  assert.match(report.warnings[0],/^Workbench wiring: src\/workbench-wiring\/context\.wiring\.mjs and src\/workbench-wiring\/inspection\.wiring\.mjs both answer selectedAfter, which uses the first answer that is set, so src\/workbench-wiring\/context\.wiring\.mjs is asked first because of its name\. Remedy: /);
  const alone=runCheck(both('context'),{json:false,both:true});
  assert.deepEqual(alone.report.warnings,[]);assert.doesNotMatch(alone.text,/ runs src/);
});

checked('window names assigned from wiring files are counted as the page’s own are',()=>{
  const {status,report,text}=runCheck({[WIRING+'paint.wiring.mjs']:wiringFile({needs:"['window']",hooks:'[]',install:'page=>{page.window.kaminosPaint={};page.window.kaminosPaint=page.window.other===1;window.kaminosStudies=2;}'}),
    [WIRING+'library.wiring.mjs']:wiringFile({needs:"['window']",hooks:'[]',install:'page=>{page.window.kaminosLibrary=1;page.window.kaminosPaint.open();}'})},{json:false,both:true});
  assert.equal(status,0,JSON.stringify(report.warnings));assert.deepEqual(report.windowNames,{count:3,names:['kaminosLibrary','kaminosPaint','kaminosStudies']});
  assert.match(text,/^window names  3 assigned from wiring and step files: kaminosLibrary, kaminosPaint, kaminosStudies$/m);
  const none=runCheck({},{json:false,both:true});assert.deepEqual(none.report.windowNames,{count:0,names:[]});assert.match(none.text,/^window names  0 assigned from wiring and step files$/m);
});

checked('wiring files that cannot be composed fail the check, each for its own reason',()=>{
  const failing=(change,warnings=1)=>{const {status,report}=runCheck(change);assert.equal(status,1);assert.equal(report.ok,false);assert.equal(report.wiring.ok,false);assert.equal(report.warnings.length,warnings,JSON.stringify(report.warnings));return report;};
  const claimed=failing({[WIRING+'a.wiring.mjs']:wiringFile({hooks:"['firstOpen']",install:'()=>({firstOpen(){}})'}),[WIRING+'b.wiring.mjs']:wiringFile({hooks:"['firstOpen']",install:'()=>({firstOpen(){}})'})});
  assert.match(claimed.warnings[0],/^Workbench wiring: the first open is claimed by both src\/workbench-wiring\/a\.wiring\.mjs and src\/workbench-wiring\/b\.wiring\.mjs; only one file may decide what it is\. Remedy: /);
  assert.equal(claimed.composition.ok,true);assert.equal(claimed.uses.ok,true,'the rest of the check still runs');
  assert.match(failing({[WIRING+'a.wiring.mjs']:wiringFile({hooks:"['onChange']"})}).wiring.error,/a\.wiring\.mjs names the hook onChange, which the entry does not have/);
  assert.match(failing({[WIRING+'a.wiring.mjs']:"export const hooks=[];export const install=()=>{};"}).wiring.error,/a\.wiring\.mjs must export needs/);
  // A file that is not JavaScript is two findings: it is not a wiring file that loads, and its uses of the host cannot be read.
  const broken=failing({[WIRING+'a.wiring.mjs']:'export const needs=[;'},2);
  assert.match(broken.wiring.error,/^Workbench wiring: src\/workbench-wiring\/a\.wiring\.mjs did not load: /);assert.deepEqual(broken.uses.unparsed.map(entry=>entry.file),[WIRING+'a.wiring.mjs']);
  const text=runCheck({[WIRING+'a.wiring.mjs']:wiringFile({hooks:"['onChange']"})},{json:false}).text;
  assert.match(text,/^wiring  FAILED  Workbench wiring: src\/workbench-wiring\/a\.wiring\.mjs names the hook onChange/m);assert.match(text,/^FAILED$/m);
});

// Step files (src/scene-steps/*.step.mjs) are checked the way wiring files are, each on its own.
const STEPS='src/scene-steps/';
const stepFile=({needs="['draft']",writes='[]',hooks="['built']",install='()=>({built(){}})'}={})=>wiringFile({needs,writes,hooks,install});

checked('step files are listed with the hooks they take and the order they run in, and their page bindings count toward the bridge',()=>{
  const both="['sceneHost','built']";
  const {status,report,text}=runCheck({[STEPS+'compose.mjs']:'export {};',[STEPS+'pick.step.mjs']:stepFile({hooks:both,writes:"['draft']"}),
    [STEPS+'library/axis.step.mjs']:stepFile({needs:"['window']",install:'page=>({built(){page.window.kaminosAxis={};}})'})},{json:false,both:true});
  assert.equal(status,0,JSON.stringify(report.warnings));assert.equal(report.ok,true);
  const axis=STEPS+'library/axis.step.mjs',pick=STEPS+'pick.step.mjs';
  assert.deepEqual(report.steps,{ok:true,files:[axis,pick],hooks:{built:[axis,pick],sceneHost:[pick]}});
  assert.deepEqual(report.bridge.names,['draft','window','workingScene']);assert.deepEqual(report.windowNames.names,['kaminosAxis']);
  assert.match(text,/^scene steps  OK  2 files: built 2, sceneHost 1$/m);
  assert.match(text,/^  built runs src\/scene-steps\/library\/axis\.step\.mjs, then src\/scene-steps\/pick\.step\.mjs$/m);
  const none=runCheck({},{json:false,both:true});
  assert.deepEqual(none.report.steps,{ok:true,files:[],hooks:{}});assert.match(none.text,/^scene steps  OK  no step files$/m);
});

checked('each step file that could not take part fails the check by name, and the others are still checked',()=>{
  const {status,report,text}=runCheck({[STEPS+'a.step.mjs']:stepFile({hooks:"['mounted']"}),[STEPS+'b.step.mjs']:"export const hooks=[];export const install=()=>{};",
    [STEPS+'c.step.mjs']:stepFile({needs:"['hidden','a.b']"}),[STEPS+'d.step.mjs']:stepFile()},{json:false,both:true});
  assert.equal(status,1);assert.equal(report.steps.ok,false);
  assert.deepEqual(report.steps.files,[STEPS+'d.step.mjs']);assert.equal(report.steps.errors.length,3);
  assert.match(report.steps.errors[0],/^Scene step: src\/scene-steps\/a\.step\.mjs names the hook mounted, which the scene start does not have; /);
  assert.match(report.steps.errors[1],/b\.step\.mjs must export needs/);assert.match(report.steps.errors[2],/c\.step\.mjs names "a\.b", which is not a binding name$/);
  assert.deepEqual(bindingProblems(report),[['undeclared','hidden']]);assert.equal(report.warnings.length,4);
  const own=report.warnings.filter(line=>line.startsWith('Scene step: '));assert.equal(own.length,3);
  for(const line of own)assert.match(line,/Remedy: correct the file the message names .*Until then the page starts without that file's steps\.$/);
  assert.match(text,/^scene steps  FAILED  3 files cannot take part$/m);
});

// What a branch adds to initScene itself is found by comparing it with main. These are checkouts with a main of their own.
const SCENE=`async function initScene(){
  const vp=document.getElementById('viewport');
  let objects=[];
  tools=installScenePlacementTools({vp,settled:event=>{
    refreshScene(event.id);
  }});
  search=installCommandSearch({commands:()=>{const command=(id,label,run)=>({id,label,run});return [
    command('view.all','Frame All',()=>frame()),
    ...['x','y'].map(axis=>command('view.'+axis,axis,()=>look(axis))),
  ];}});
  ${STEP_RUNNERS[0]}
  workbenchSceneHost=createWorkbenchSceneHost(sceneSteps.sceneHost({objects,
    removeObject:handle=>objects.splice(objects.indexOf(handle),1),
    redraw:()=>window._kaminosDirty?.(),
  }));
  vp.addEventListener('pointerdown',event=>console.log(event));
  ${STEP_RUNNERS[1]}
  animate();
}`;
const IMPORTS="import {working} from './src/working-scene.mjs';\nimport {publishStage,setDraft} from './src/workbench-state/stage.mjs';\n";
const withScene=scene=>bound['index.html'].replace("import {working} from './src/working-scene.mjs';\n",IMPORTS).replace('\n</script>','\n'+scene+'\n</script>');
const gitEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(name)));
const git=(directory,...args)=>{
  const run=spawnSync('git',['-c','user.name=Kaminos Test','-c','user.email=kaminos-test@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','-C',directory,...args],{encoding:'utf8',env:gitEnv});
  assert.equal(run.status,0,`git ${args.join(' ')}: ${run.stderr}`);return run.stdout.trim();
};
function onBranch(edits,{main=SCENE,change={}}={}){
  const directory=checkout({...bound,'index.html':withScene(main)});
  try{
    git(directory,'init','-q','-b','main');git(directory,'add','-A');git(directory,'commit','-q','-m','main');git(directory,'checkout','-q','-b','lane');
    let scene=main;for(const [from,to] of edits){assert.equal(scene.split(from).length,2,from);scene=scene.replace(from,()=>to);}
    fs.writeFileSync(path.join(directory,'index.html'),withScene(scene));
    for(const [name,text] of Object.entries(change)){fs.mkdirSync(path.dirname(path.join(directory,name)),{recursive:true});fs.writeFileSync(path.join(directory,name),text);}
    const command=(...flags)=>spawnSync(process.execPath,['--expose-internals',tool,'--repo-root',directory,...flags],{encoding:'utf8',env:gitEnv,maxBuffer:64*1024*1024});
    const run=command('--json'),report=JSON.parse(run.stdout);
    assert.equal(report.ok,true,'it reports and never refuses: '+report.warnings.join('\n'));assert.equal(run.status,0);
    return {report,scene:report.scene,line:report.warnings.find(line=>line.startsWith('Scene start: '))??null,text:()=>command().stdout};
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
}

checked('a branch that leaves initScene alone, respaces it, comments it or edits what is there adds no step',()=>{
  const same=onBranch([]);assert.equal(same.line,null);assert.deepEqual([same.scene.found,same.scene.missing,same.scene.added,same.scene.options],[true,[],[],[]]);
  assert.equal(onBranch([["let objects=[];","// What is in the scene.\n  let objects = [ ];"],['animate();','animate() ;']]).line,null);
  const edited=onBranch([["let objects=[];","let objects=[vp];"],["event=>console.log(event)","event=>console.warn(event)"],['refreshScene(event.id)','refreshScene(event.id,event)'],['()=>frame()','()=>frame(objects)']]);
  assert.equal(edited.line,null);assert.deepEqual(edited.scene.added,[]);
});

// What branches in flight do to the function, one case for each kind.
for(const [what,edits,added,options] of [
  ['a statement of its own',[['  animate();','  const ash=createAsh(vp);\n  animate();']],['const ash=createAsh(vp);'],[]],
  ['a listener beside one of the same kind',[['  animate();',"  vp.addEventListener('pointerup',()=>{});\n  animate();"]],["vp.addEventListener('pointerup',()=>{});"],[]],
  ['a second listener for the same event',[['  animate();',"  vp.addEventListener('pointerdown',()=>{});\n  animate();"]],["vp.addEventListener('pointerdown',()=>{});"],[]],
  ['the same statement once more',[['  animate();','  animate();\n  animate();']],['animate();'],[]],
  ['something more to do after each edit, undo and redo',[['    refreshScene(event.id);',"    refreshScene(event.id);\n    if(event.operation==='undo')setInfo('Undone');"]],["settled: if(event.operation==='undo')setInfo('Undone');"],[]],
  ['a command in the search',[["    command('view.all',","    command('add.mechanism','Mechanism',()=>addMechanism()),\n    command('view.all',"]],["command('add.mechanism','Mechanism',()=>addMechanism())"],[]],
  ['an option for the scene host',[['    redraw:','    canvas:vp.querySelector("canvas"),\n    redraw:']],[],['canvas:vp.querySelector("canvas")']],
  ['another answer for an option the scene host has',[['removeObject:handle=>objects.splice(objects.indexOf(handle),1)','removeObject:async handle=>{await settled();objects.splice(objects.indexOf(handle),1);}']],[],['removeObject:async handle=>{await settled();objects.splice(objects.indexOf(handle),1);}']],
])checked('a step added to initScene is reported: '+what,()=>{
  const {line,scene}=onBranch(edits);
  assert.deepEqual([scene.added,scene.options],[added,options]);assert.ok(line,'it is reported');
  for(const step of [...added,...options])assert.ok(line.includes(step),line);
  assert.match(line,/^Scene start: initScene in index\.html has a step this branch added since its merge-base with main [0-9a-f]{8}: /);
  assert.match(line,/Remedy: put it in a file in src\/scene-steps\//);
});

checked('several steps are one line',()=>{
  const {report}=onBranch([['  animate();','  const ash=createAsh(vp);\n  ash.start();\n  animate();'],['    redraw:','    ash:true,\n    redraw:']]);
  const lines=report.warnings.filter(line=>line.startsWith('Scene start: '));assert.equal(lines.length,1);
  assert.match(lines[0],/has 3 steps this branch added .*const ash=createAsh\(vp\); \| ash\.start\(\); \| ash:true\. Remedy/);
});

checked('handing a value over to a state module, and moving code out of the function, are not steps',()=>{
  const handed=onBranch([['  animate();',"  if(typeof publishStage==='function')publishStage({objects});\n  setDraft(vp);\n  draft??setDraft(createDraft(vp));\n  animate();"]]);
  assert.equal(handed.line,null);assert.deepEqual(handed.scene.added,[]);
  const moved=onBranch([["  let objects=[];\n",'  const objects=sceneObjects();\n'],["  vp.addEventListener('pointerdown',event=>console.log(event));\n",'  installPointer(vp);\n']]);
  assert.equal(moved.line,null);assert.equal(moved.scene.shorter,true);assert.ok(moved.scene.added.includes('installPointer(vp);'),'it is still listed');
  assert.ok(onBranch([['  animate();','  setDraft(vp).then(start);\n  animate();']]).line,'only the call that hands over is left out');
});

checked('a page that no longer runs the step files is reported, and so is one that runs only some of them',()=>{
  const whole=onBranch([[`  ${STEP_RUNNERS[0]}\n`,''],[`  ${STEP_RUNNERS[1]}\n`,''],['sceneSteps.sceneHost({','({']],{change:{[STEPS+'pick.step.mjs']:stepFile()}});
  assert.equal(whole.scene.missing.length,3);assert.match(whole.line,/^Scene start: initScene in index\.html does not run the step files in src\/scene-steps: it has no /);
  const built=onBranch([[`  ${STEP_RUNNERS[1]}\n`,'']]);assert.deepEqual(built.scene.missing,[STEP_RUNNERS[1]]);assert.ok(built.line.includes(STEP_RUNNERS[1]));
});

checked('the first branch to run step files is not told to put that in a step file',()=>{
  const before=SCENE.replace(`  ${STEP_RUNNERS[0]}\n`,'').replace(`  ${STEP_RUNNERS[1]}\n`,'').replace('sceneSteps.sceneHost({','({');
  const {line,scene}=onBranch([["  workbenchSceneHost=createWorkbenchSceneHost(({",`  ${STEP_RUNNERS[0]}\n  workbenchSceneHost=createWorkbenchSceneHost(sceneSteps.sceneHost({`],['  animate();',`  ${STEP_RUNNERS[1]}\n  animate();`]],{main:before});
  assert.equal(line,null);assert.deepEqual([scene.missing,scene.added,scene.options],[[],[],[]]);
});

checked('where there is nothing to compare with, the check says so and warns about nothing',()=>{
  const {status,report,text}=runCheck({'index.html':withScene(SCENE)},{json:false,both:true});
  assert.equal(status,0);assert.equal(report.scene.found,true);assert.equal(report.scene.added,undefined);assert.deepEqual(report.warnings,[]);
  assert.match(text,/^scene start  not compared: no merge-base with main \(/m);
  assert.match(runCheck({},{json:false}).text,/^scene start  not compared: index\.html has no initScene$/m);
  const fresh=onBranch([["async function initScene(){","async function initScene(){\n  first();"]],{main:SCENE});assert.match(fresh.report.scene.base,/^[0-9a-f]{40}$/);
});

// On this checkout the check reads files that other lanes own, so what it finds is
// printed as warnings and does not fail the run (docs/testing.md, "Warnings").
// What is asserted is that the check ran and looked at something.
checked('the check runs on this checkout and reports what it finds as warnings',()=>{
  const run=parser;
  let report;try{report=JSON.parse(run.stdout);}catch{assert.fail(`the check printed no report (exit ${run.status}): ${run.stderr||run.stdout}`);}
  assert.equal(report.schema,'kaminos.workbench-host-check.v1');assert.equal(run.status,report.ok?0:1);
  assert.ok(report.ok||report.warnings.length>0,'every problem the check has is one of its warnings');
  assert.equal(typeof report.wiring?.ok,'boolean','the wiring files were checked');
  for(const warning of report.warnings)console.log('kaminos-test-warning: '+warning);
  if(!report.composition.ok)return;
  assert.ok(report.composition.modules.length>0&&report.uses.checked>0&&report.uses.files>0,'the check found capability files and uses of the host');
  if(!report.bindings.binder?.found)return;
  assert.equal(report.bindings.probed,report.bridge.count,'the page’s own binder was run for every binding the capability files name');
  // The binder is this slice's own line in the page. Run as written, it reaches a binding of
  // any name, including the names an earlier form of it took for itself.
  for(const name of ['name','next','host','id','inputsText','value','workingScene'])
    assert.equal(binderReaches(report.bindings.binder.source,name,{read:true,write:true}),null,name);
});
