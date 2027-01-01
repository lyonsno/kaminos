// kaminos-test: node
import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {volumeSettingsPresetControlValuesEqual} from '../src/volume-settings-preset-contract.mjs';
import {flamePresetForLocalControls} from '../src/flame-authoring.mjs';
import {flamePoseToDomain} from '../src/scene-flame-emitter.mjs';
import {DEFAULT_VOLUME_SCENE} from '../src/volume-scene-ontology.mjs';
import {flameSettingsState} from '../src/page/flame.mjs';
import {setActiveVolumeSettingsPresetReceipt} from '../src/page/volume.mjs';
import {cockpitControl,cockpitDocument} from './fixtures/cockpit-document.mjs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const values={domControls:{a:{value:1}},rendererControls:{},presentationControls:{}};
function context(){return sceneContext({structuredClone,DEFAULT_VOLUME_SCENE,document:{getElementById:()=>({dataset:{}})},activeVolumeSettingsPresetReceipt:{label:'Accepted',preset:structuredClone(values)},readVolumeSettingsValues:()=>structuredClone(values),volumeSettingsPresetControlValuesEqual,flamePresetForLocalControls,flamePoseToDomain,flameDomainTranslation:[0,0,0],flameDomainScale:1,buildVolumeSettingsPreset(){throw Error('capture URL constructed during live authoring read');},flameEmitterPose:{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}});}
// The cockpit as flameSettingsState reads it. Building a capture route starts from the page's address, so reading that fails here.
function livePage({scene={dataset:{}},receipt}){
 globalThis.window={get location(){throw Error('capture URL constructed during live authoring read');}};
 globalThis.document=cockpitDocument([cockpitControl('a',1)],{others:{'volume-scene':scene}});
 setActiveVolumeSettingsPresetReceipt(receipt);
}
test('inspector modified state compares current values without building a capture route',()=>{
 const source=html.slice(html.indexOf('function createFlameQuickFields()'));const expr=source.slice(source.indexOf('readSource:')+11,source.indexOf('readPressureRuntime:')).trim().replace(/,$/,'');
 const ctx=context();const read=vm.runInContext('('+expr+')',ctx);assert.equal(read().modified,false);ctx.activeVolumeSettingsPresetReceipt.preset.domControls.a.value=2;assert.equal(read().modified,true);
});
test('history reads retain exact editable values without creating an unused capture route',()=>{
 livePage({receipt:{label:'Accepted',preset:structuredClone(values)}});
 const state=flameSettingsState();assert.deepEqual(Object.entries(state.domControls).map(([id,d])=>[id,d.value]),[['a',1]]);assert.equal(state.source.label,'Accepted');
});
test('history snapshots retain migration provenance independently of editable state',()=>{
 const projection={sceneMigration:{requested:'canonical_plume',effective:'flame',migrated:true,migrationNote:'Canonical retired; Flame dynamics'}};
 livePage({receipt:{label:'Accepted',preset:structuredClone(values),serverProjection:projection}});
 const state=flameSettingsState();
 assert.deepEqual(state.source.serverProjection,projection);
 assert.notStrictEqual(state.source.serverProjection,projection);
 state.source.serverProjection.sceneMigration.requested='changed';
 assert.equal(projection.sceneMigration.requested,'canonical_plume');
});
test('interactive pose writes do not scan precise bounds for every object in the scene',()=>{
 const start=html.indexOf('function applyAuthoredScenePose('),code=html.slice(start,html.indexOf('\n}\n',start)+3);let applied;
 const ctx=sceneContext({sceneObjects:[{id:'source',type:'flame'}],CAMERA_TYPE:'camera',FLAME_EMITTER_TYPE:'flame',LOCAL_LIQUID_EMITTER_TYPE:'water',
  writeAuthoredFlameEmitterPose:value=>{applied=value;},updateTransformInspector(){},updateSelectionFeedback(){},window:{_kaminosDirty(){},kaminosSceneObjectDebugState(){throw Error('scanned whole scene bounds during pose preview');}}});
 vm.runInContext(code,ctx);ctx.applyAuthoredScenePose('source',{position:[1,2,3]});assert.deepEqual(applied.position,[1,2,3]);
});
test('non-basin history preserves a legacy request while native basin application clears it',()=>{
 livePage({scene:{dataset:{volumeSceneRequest:'canonical_plume'}},receipt:null});
 const held=flameSettingsState();
 assert.equal(held.volumeSceneRequested,'canonical_plume');
 const expression=html.match(/setVolumeControlValue\('volume-scene', ([^;]+)\);\n  for\(const axis/)[1];
 assert.equal(runInSceneContext(expression,{state:held,DEFAULT_VOLUME_SCENE}),'canonical_plume');
 const applied=flameSettingsState(values,{label:'Native',preset:values});
 assert.equal(runInSceneContext(expression,{state:applied,DEFAULT_VOLUME_SCENE}),'flame');
});
