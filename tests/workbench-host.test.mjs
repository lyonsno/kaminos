// kaminos-test: node
// The Workbench host: how capability modules compose, what each of today's
// groups does with the page it is given, and whether the host still answers
// every use of it in experiments. The modules are imported and run; nothing
// here reads the page for wording.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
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
import {checkWorkbenchHost,composeFromCheckout,checkUses,resolveChain,findHostChains,listHostModules,formatReport} from '../tools/workbench-host-check.mjs';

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
  const mountObject=()=>{},drag=()=>{},document={},registered=[];
  const page={document,installRelativeNumberDrag:drag,sceneOwnerControls:{mount:mountObject},transformPreferences:{orientation:'world',pivot:'median'},sceneComponents:{register:(...args)=>registered.push(args)}};
  const group=one(controls,page);
  assert.equal(group.document,document);assert.equal(group.installNumberDrag,drag);assert.equal(group.mountObject,mountObject);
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
  const camera={},orbit={},ground={position:{x:1,y:.5,z:-2},visible:true},objects=[{id:'a'}],session={};
  const page={workbenchViewerReady:Promise.resolve(),workbenchSceneHost:{open:()=>session,rendering:()=>'context'},setActiveTab:record('tab'),
    refreshWorkbenchAssetPresentation(){},isSceneItemVisible:id=>id==='a',renderer:'renderer',workingScene:{objects},
    window:{selectSceneObject:id=>'selected '+id,kaminosSetSceneObjectTransform:(id,pose)=>[id,pose],_kaminosDirty:record('dirty')},
    materialInspector:{create:options=>['create',options],edit:(id,patch)=>['edit',id,patch]},sceneMaterials:{read:()=>'materials'},
    scenePlacementTools:{edits:{subscribe:fn=>['subscribed',fn]}},groundPlane:ground,frameObjects:record('frame'),camera,controls:orbit,authoringWorkspace:{setMode:record('mode')}};
  const group=one(scene,page);
  assert.equal(await group.open(),session);assert.deepEqual(log,[['tab','assets']]);
  assert.equal(group.refreshPresentation,page.refreshWorkbenchAssetPresentation);
  assert.equal(group.rendering(),'context');assert.equal(group.isVisible('a'),true);assert.equal(group.isVisible('b'),false);
  assert.equal(group.renderer(),'renderer');assert.equal(group.objects(),objects);assert.equal(group.select('a'),'selected a');
  assert.deepEqual(group.materials.create({kind:'glaze'}),['create',{kind:'glaze'}]);assert.deepEqual(group.materials.edit('m',{name:'n'}),['edit','m',{name:'n'}]);
  assert.equal(group.materials.read(),'materials');const listener=()=>{};assert.deepEqual(group.materials.subscribe(listener),['subscribed',listener]);
  assert.deepEqual(group.ground(),{center:[1,.5,-2],height:.5,radius:5,visible:true});
  log.length=0;const roots=[{}];group.frame(roots);assert.deepEqual(log,[['frame',roots,camera,orbit],['dirty']]);
  assert.deepEqual(group.setTransform('a',{position:[0,1,0]}),['a',{position:[0,1,0]}]);
  log.length=0;group.enterWorkbench();assert.deepEqual(log,[['mode','workbench'],['tab','assets',{reveal:false}]]);
  page.workbenchSceneHost=null;await assert.rejects(group.open(),/Shared scene host unavailable/);
});

test('volume.followObject moves the flame domain with the object it follows',()=>{
  class Vector3{toArray(){return [4,5,6];}}
  const {log,record}=calls();let binding;
  const page={ownerVolumeReady:'loading',volumePrototype:{bindFollowingDomain(options){binding=options;return 'bound';}},THREE:{Vector3},
    writeAuthoredFlameEmitterPose:record('pose'),flameEmitterPose:{scale:[1,1,1]},refreshFlameDomainPreview:record('preview'),volumePrimitivesInFlameDomain:()=>'primitives',
    flameDomainTranslation:[0,0,0],flameDomainFollowSource:true,flameDomainDraft:{}};
  const group=one(volume,page);
  assert.equal(group.ready,'loading');page.ownerVolumeReady='loaded';assert.equal(group.ready,'loaded');assert.equal(group.get(),page.volumePrototype);
  assert.equal(group.followObject({getWorldPosition:target=>target}),'bound');assert.deepEqual(binding.getPosition(),[4,5,6]);
  const translation=[1,2,3];assert.equal(binding.onTranslation(translation),'primitives');
  assert.deepEqual(page.flameDomainTranslation,[1,2,3]);assert.notEqual(page.flameDomainTranslation,translation);
  assert.equal(page.flameDomainFollowSource,false);assert.equal(page.flameDomainDraft,null);
  assert.deepEqual(log,[['pose',page.flameEmitterPose],['preview']]);
});

test('fire places an owned unit with an explicit handle and disposal',async()=>{
  const {log,record}=calls();const unitRoot={},style={};
  const page={addFireUnitFromBasin:async(preset,options)=>{log.push(['basin',preset,options]);return 'unit-1';},authoredFireUnits:new Map([['unit-1',{owner:{root:unitRoot}}]]),
    workingScene:{find:id=>id==='unit-1'?{object:unitRoot}:null},sceneMembership:{removeOwned:record('removeOwned')},
    window:{kaminosSceneAuthoring:{addFlameEmitter:(id,options)=>['added',id,options]},kaminosFlameEmitterState:()=>'emitter',kaminosFlameAuthoring:{read:()=>'settings'},selectSceneObject:id=>'selected '+id,_kaminosDirty:record('dirty')},
    fireLightFieldRouteParams:()=>new URLSearchParams('volume_light_field=1&volume_collision=1&other=2'),scenePlacementTools:{edits:{apply:(...args)=>args}},
    readFineCoverageState(){},setFineCoverageSettings(){},readAdaptiveMaterialSettings(){},setAdaptiveMaterialSettings(){},adoptAdaptiveMaterialExperiment(){},
    primaryAuthoredFlameSource:()=>({id:'flame-source'}),volumePrototype:{canvasElement:()=>({style})}};
  const group=one(fire,page);
  const placed=await group.placeBasin('vsp-1',{scale:2});
  assert.deepEqual(log,[['basin','vsp-1',{scale:2}]]);assert.equal(placed.id,'unit-1');assert.equal(placed.active(),true);
  page.workingScene.find=()=>({object:{}});assert.equal(placed.active(),false,'another object under the same id is not this unit');
  placed.dispose();assert.deepEqual(log.at(-1),['removeOwned',{id:'unit-1',root:unitRoot}]);
  assert.deepEqual(group.add('vsp-2'),['added','vsp-2',{lightingRoute:{volume_light_field:'1',volume_collision:'1'}}]);
  assert.deepEqual(group.setEnabled(false),['@flame-source-enabled',{enabled:false},'Disable fire source']);
  assert.deepEqual(group.setEnabled(true),['@flame-source-enabled',{enabled:true},'Enable fire source']);
  assert.equal(group.read(),'emitter');assert.equal(group.settings(),'settings');
  assert.equal(group.coverage.read,page.readFineCoverageState);assert.equal(group.coverage.set,page.setFineCoverageSettings);
  assert.equal(group.adaptiveMaterial.read,page.readAdaptiveMaterialSettings);assert.equal(group.adaptiveMaterial.set,page.setAdaptiveMaterialSettings);assert.equal(group.adaptiveMaterial.adopt,page.adoptAdaptiveMaterialExperiment);
  assert.equal(group.select(),'selected flame-source');
  group.setVisible(false);assert.equal(style.opacity,'0');group.setVisible(true);assert.equal(style.opacity,'1');
});

test('atmosphere.open shares ash settings with the volume through the page',async()=>{
  let created;const shared=[];
  const page={workbenchViewerReady:Promise.resolve(),ownerVolumeReady:Promise.resolve(),scene:'scene',camera:'camera',renderer:'renderer',
    volumePrototype:{setSharedAshAtmosphere:next=>shared.push(next)},groundPlane:{position:{y:.25}},sceneAshAtmosphereSettings:{density:0,color:[0,0,0]}};
  const group=composeWorkbenchHost({contributions:[{source:'atmosphere.host.mjs',module:{...atmosphere,install:p=>atmosphere.install(p,{loadAtmosphere:async()=>({createAshAtmosphere:options=>{created=options;return 'atmosphere';}})})}}],bind:bindingsFrom(page)}).atmosphere;
  assert.equal(await group.open({density:.3}),'atmosphere');
  assert.deepEqual([created.scene,created.camera,created.renderer,created.groundY,created.settings],['scene','camera','renderer',.25,{density:.3}]);
  const read=created.volume.sharedAshAtmosphere();assert.deepEqual(read,{density:0,color:[0,0,0]});assert.notEqual(read,page.sceneAshAtmosphereSettings);
  const next={density:1,color:[1,1,1]};created.volume.setSharedAshAtmosphere(next);
  assert.deepEqual(page.sceneAshAtmosphereSettings,next);assert.notEqual(page.sceneAshAtmosphereSettings,next);assert.deepEqual(shared,[next]);
  page.volumePrototype=null;created.volume.setSharedAshAtmosphere({density:2,color:[0,0,0]});assert.equal(page.sceneAshAtmosphereSettings.density,2,'ash settings are kept before the volume exists');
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

// Whether the page declares the bindings these modules name is checked where the
// page is already read, in tests/owner-experiment-recovery.test.mjs.
test('every use of the host in this checkout resolves against the composed host',async()=>{
  const {members}=await composeFromCheckout(root);
  const paths=new Set(Object.keys(members));
  assert.deepEqual([...new Set([...paths].map(member=>member.split('.')[0]))].sort(),['atmosphere','controls','fire','flame','fluid','rendering','scene','volume']);
  const uses=checkUses(root,paths);
  assert.deepEqual(uses.unresolved,[],uses.unresolved.map(use=>`${use.file}:${use.line} ${use.chain}: ${use.reason}`).join('\n'));
  assert.ok(uses.checked>200,'the scan found the experiments’ uses: '+uses.checked);
  assert.ok(listHostModules(root).includes('src/workbench-host/scene.host.mjs'));
  for(const [member,declaration] of Object.entries(members))assert.equal(typeof declaration.source,'string',member);
});

// The check has to be able to fail. Each case below is a checkout with one fault.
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
async function faulty(change){
  const directory=checkout({...sound,...change});
  try{return await checkWorkbenchHost({root:directory});}finally{fs.rmSync(directory,{recursive:true,force:true});}
}

test('the check passes a sound checkout and fails each faulty one for its own reason',async()=>{
  const ok=await faulty({});assert.equal(ok.ok,true,formatReport(ok));assert.equal(ok.uses.checked,2);

  const renamed=await faulty({'experiments/study.experiment.mjs':"export default {create({host}){return host.scene.visible('a')+host.scene.objects().length;}};"});
  assert.equal(renamed.ok,false);assert.deepEqual(renamed.uses.unresolved.map(use=>[use.file,use.line,use.chain,use.reason]),[['experiments/study.experiment.mjs',1,'host.scene.visible','the host has no scene.visible']]);
  assert.match(formatReport(renamed),/uses  FAILED  1 of 2 host chains do not resolve/);

  const group=await faulty({'experiments/study.experiment.mjs':"export default {create({host}){return host.lighting.read();}};"});
  assert.equal(group.ok,false);assert.equal(group.uses.unresolved[0].reason,'lighting is not a host group');

  const elsewhere=await faulty({'src/feature.mjs':"export const run=host=>host.scene.missing()+host.append(1);"});
  assert.equal(elsewhere.ok,false);assert.deepEqual(elsewhere.uses.unresolved.map(use=>use.chain),['host.scene.missing'],'outside experiments only chains that start with a host group are held to it');

  const removed=await faulty({'src/workbench-host/scene.host.mjs':capability({members:"{objects:{kind:'live',pageOnly:'live records'}}",install:'page=>({objects:()=>page.workingScene.objects})'})});
  assert.equal(removed.ok,false);assert.deepEqual(removed.uses.unresolved.map(use=>use.chain),['host.scene.isVisible']);

  const undeclared=await faulty({'src/workbench-host/scene.host.mjs':capability({needs:"['workingScene','hidden','sceneSelectionHistory']"})});
  assert.equal(undeclared.ok,false);assert.equal(undeclared.uses.ok,true);
  assert.deepEqual(undeclared.bindings.problems.map(problem=>[problem.kind,problem.name]),[['undeclared','hidden'],['undeclared','sceneSelectionHistory']],'a name inside a function is not a page binding');

  const constant=await faulty({'src/workbench-host/scene.host.mjs':capability({writes:"['workingScene','draft']"})});
  assert.equal(constant.ok,false);assert.deepEqual(constant.bindings.problems.map(problem=>[problem.kind,problem.name]),[['unwritable','workingScene']]);

  const imported=await faulty({'src/workbench-host/scene.host.mjs':capability({needs:"['working','window']"}).replace('page.workingScene','page.working')});
  assert.equal(imported.ok,true,formatReport(imported));

  const twice=await faulty({'src/workbench-host/scene.more.host.mjs':capability()});
  assert.equal(twice.ok,false);assert.match(twice.composition.error,/scene\.objects is provided by both src\/workbench-host\/scene\.host\.mjs and src\/workbench-host\/scene\.more\.host\.mjs/);

  const none=await faulty({'src/workbench-host/scene.host.mjs':undefined});
  assert.equal(none.ok,false);assert.match(none.composition.error,/holds no \*\.host\.mjs modules/);
});

test('chains are read from code as written',()=>{
  assert.deepEqual(findHostChains("a=host?.scene?.open();b=this.host.scene.x;c=host\n  .fire.coverage.read();import './scene-host.mjs';").map(chain=>chain.segments.join('.')),['scene.open','fire.coverage.read']);
  const members=new Set(['scene.open','fire.coverage.read']);
  assert.equal(resolveChain(['fire','coverage'],members).state,'passed-along');
  assert.equal(resolveChain(['fire','coverage','write'],members).state,'unresolved');
  assert.equal(resolveChain(['scene','open','then'],members).state,'resolved');
  assert.equal(resolveChain(['particleQualityHost','read'],members,{strict:true}).state,'not-host');
  assert.equal(checkUses(root,new Set(['scene.open'])).unresolved.length>100,true,'a host with one member leaves the experiments’ other uses unresolved');
});
