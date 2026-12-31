import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {createSceneRecordOperations} from '../src/scene-record-operations.mjs';
import {isReloadableSceneObjectRecord} from '../src/scene-persistence-core.js';
import {LOCAL_LIQUID_EMITTER_TYPE,LOCAL_LIQUID_EMITTER_SOURCE} from '../src/local-liquid-setup.mjs';
import { readPageSource } from './helpers/page-source.mjs';

const html = readPageSource();
const lighting = readFileSync(new URL('../src/scene-lighting-graph.mjs', import.meta.url), 'utf8');
const editTools = readFileSync(new URL('../src/scene-placement-tools.mjs', import.meta.url), 'utf8');
const persistence = readFileSync(new URL('../src/scene-persistence-core.js', import.meta.url), 'utf8');

test('viewport modal edits read and write the same scene-object pose that save serializes', () => {
  assert.match(html, /import \{ installScenePlacementTools \} from '\.\/src\/scene-placement-tools\.mjs'/);
  assert.match(html, /read: id => \{[\s\S]*splatSceneTransformState\(entry\) : sceneObjectTransformState\(entry\.object\)/);
  assert.match(html, /write: applyAuthoredScenePose/);
  const pose={position:[1,2,3],rotation:[.1,.2,.3],scale:[2,2,2]},splatPose={...pose,position:[4,5,6]};
  const records=createSceneRecordOperations({readers:{transform:()=>pose,splatTransform:()=>splatPose,materials:()=>null}});
  assert.deepEqual(records.serialize({id:'mesh',type:'glb',object:{userData:{}}}).transform,pose);
  assert.deepEqual(records.serialize({id:'splat',type:'splat',object:{userData:{}}}).transform,splatPose);
  assert.match(editTools, /Enter \/ LMB confirm · Esc \/ RMB cancel/);
  assert.match(editTools, /if \(gizmoEditing && event\.key === 'Escape'\).*finish\(false\)/);
  assert.match(editTools, /event\.metaKey\) && key === 'z'[\s\S]*edits\.redo\(\) : edits\.undo\(\)/);
});

test('F frames the selected authored object through generic geometry bounds', () => {
  assert.match(html, /import \{[^}]*frameSceneObjectRecord[^}]*\} from '\.\/src\/scene-frame-selected\.mjs'/);
  assert.match(html, /frameSelected: window\.kaminosFrameSelected/);
  assert.match(html, /const entry = sceneObjects\.find\(item => item\.id === activeSceneObjectId\);\s*const changed = frameSceneObjectRecord\(entry, camera, controls\)/);
  const framing = readFileSync(new URL('../src/scene-frame-selected.mjs', import.meta.url), 'utf8');
  assert.match(framing, /return frameObjects\(record\?\.object\?\[record\.object\]:\[\],camera,controls\)/);
  assert.doesNotMatch(framing, /record\?\.type\s*===?\s*['"]splat['"]/);
});

test('clearing resets scene history while typed water objects join chronological membership history', async () => {
  assert.match(html, /window\.removeSceneObject = function\(id\) \{\s*return removeSceneObjectInternal\(id\);/);
  assert.doesNotMatch(html, /record\.type !== 'glb' \|\| !isReloadableSceneObjectRecord\(record\)/);
  const water={id:'water',type:LOCAL_LIQUID_EMITTER_TYPE,source:LOCAL_LIQUID_EMITTER_SOURCE};
  assert.equal(isReloadableSceneObjectRecord(water),true);
  assert.equal(isReloadableSceneObjectRecord({...water,source:'unknown'}),false);
  const mounted=[];const records=createSceneRecordOperations({loaders:{water:(record,options)=>{mounted.push({record,options});return 'water-root';}}});
  assert.equal(await records.load(water,{activate:false}),'water-root');
  assert.equal(mounted[0].record,water);assert.equal(mounted[0].options.activate,false);
  assert.match(html, /mergeAndValidateLocalLiquidEmitterPose\(entry\.localLiquidEmitter, sceneObjectTransformState\(entry\.object\), transform\)/,
    'partial scene transform patches are checked against the full accepted emitter pose');
  // Membership admission, retention, selection and restoration run as imported
  // behavior in src/scene-membership-operations.mjs and consumer-regressions.mjs.
  // Clear ordering is exercised by src/scene-lifecycle.mjs with the real owner.
  assert.match(html, /if \(id !== activeSceneObjectId\) scenePlacementTools\?\.selectionChanged\(\);/);
  assert.match(html, /historyScope: document\.getElementById\('scene-object-list'\)/);
  assert.match(editTools, /const neutralPageFocus = document\.activeElement === document\.body/);
  assert.match(editTools, /modal\.awaitViewportEntry = !pointerInViewport\(lastPointer\)/);
  assert.match(editTools, /if \(modal\.awaitViewportEntry\)[\s\S]*pointerInViewport\(lastPointer\)/);
});

test('the same authored history records SF3D insertion and restores its retained GLB source', () => {
  assert.match(html, /async presentGlb\(glb, \{runId, sha256\}\)[\s\S]*showGLB\(saved\.source[\s\S]*recordSceneObjectInsertion\(entry\.id\)/);
  assert.match(html, /window\.kaminosRecordSceneObjectInsertion = recordSceneObjectInsertion/);
  assert.match(html, /window\.kaminosSceneEdits = scenePlacementTools\.edits/);
});

test('scene load and save wait for an asynchronous history replay to finish', () => {
  assert.match(html, /async function loadSceneFile\([\s\S]*?scenePlacementTools\?\.edits\.state\(\)\.replaying[\s\S]*?Wait for the current scene history action to finish/);
  assert.match(html, /function sceneSaveIsBlocked\(\) \{[\s\S]*?scenePlacementTools\?\.edits\.state\(\)\.replaying[\s\S]*?Wait for the current scene history action to finish/);
});

test('Burner control commits share scene undo and restore through the live flame setters', () => {
  assert.match(html, /import \{ installSceneControlHistory, installRelativeNumberDrag \} from '\.\/src\/scene-control-history\.mjs'/);
  assert.match(editTools, /historyScopes = \[\]/);
  assert.match(editTools, /inHistoryScope\(event\.target\)/);
  assert.match(html, /edits\.register\('@burner-controls'/);
  assert.match(html, /controls: document\.querySelectorAll\('#burner-enabled, #burner-controls input, #volume-input-radius, #volume-flow-rate/);
  assert.match(html, /function restoreBurnerControlHistoryState\(value\) \{[\s\S]*?setAnnularBurner\(next\.recipe\);[\s\S]*?dispatchEvent\(new Event\('input', \{ bubbles: true \}\)\)/);
  assert.match(html, /historyScopes: \[document\.getElementById\('tab-assets'\), document\.getElementById\('tab-volume'\)/);
  const composition = html.slice(html.indexOf('async function collectSceneComposition()'), html.indexOf('async function withAuthoringAction('));
  const settings = html.slice(html.indexOf('function buildVolumeSettingsPreset('), html.indexOf('function isCompositionAuthoring('));
  assert.match(settings, /inputRadius: parseFloat\(document\.getElementById\('volume-input-radius'\)\.value\)/);
  assert.match(settings, /flowRate: parseFloat\(document\.getElementById\('volume-flow-rate'\)\.value\)/);
  assert.match(composition, /burnerRecipe/);
});

test('selection feedback hides untrustworthy offscreen pivots and names the recovery cue', () => {
  assert.match(html, /\.scene-object-row\.active \{ background: #29251f; border-color: #a97837; color: #fff; \}/);
  assert.match(editTools, /export function getPivotViewState/);
  assert.match(editTools, /pivotState\?\.state === 'visible'/);
  assert.match(editTools, /finish.*Enter.*Esc.*then F to frame pivot and object/i);
  assert.match(editTools, /F to frame pivot and object/);
  assert.match(editTools, /viewportRect\.bottom - statusRect\.top/);
  assert.match(editTools, /new ResizeObserver\(\(\) => draw\(\)\)/);
  assert.match(html, /#info-bar \{[^}]*max-width:min\(560px,calc\(100% - 32px\)\)[^}]*overflow-wrap:anywhere/);
  assert.match(html, /#scene-edit-hud\[data-alert="true"\] \{[^}]*overflow-wrap:anywhere/);
  // Selection feedback stays out of the lit output: AO is applied as indirect-only
  // scene context and the output is that scene (or the fire light-field receiver over it).
  assert.match(lighting, /scenePass\.contextNode = builtinAOContext\(aoOutput\)/);
  assert.match(html, /const baseSceneOutput = scenePass;[\s\S]*?renderPipeline\.outputNode = baseSceneOutput;/);
  assert.doesNotMatch(html, /createSelectionFeedback|selectionFeedback\.output/);
});
