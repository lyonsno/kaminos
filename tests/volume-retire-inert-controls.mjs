// kaminos-test: node
// Operator 2026-10-21: retire the controls that do nothing under the Physics
// law and the single Flame simulator: Smoke, Absorption, Fire, Pyro carrier
// view and Detail Scale. Saved basins still load (their values are stripped).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VOLUME_CONTROL_DESCRIPTIONS } from '../src/volume-control-descriptions.mjs';
import { PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS } from '../src/volume-physics-appearance.mjs';
import { VOLUME_SCENE_PRESETS } from '../src/volume-builtin-presets.mjs';
import { applyVolumeScenePreset, updateVolumeControlLabels } from '../src/page/volume.mjs';
import { withVolumeCockpit } from './fixtures/volume-runtime-controls/cockpit.mjs';

const RETIRED = ['volume-smoke', 'volume-absorption', 'volume-fire', 'volume-pyro-carrier-view', 'volume-detail-scale'];
const schema = JSON.parse(readFileSync(new URL('../schemas/volume-settings-preset-schema-v2.json', import.meta.url), 'utf8'));
const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const inspector = readFileSync(new URL('../src/flame-authoring.mjs', import.meta.url), 'utf8');
const layout = readFileSync(new URL('../src/volume-cockpit-layout.mjs', import.meta.url), 'utf8');
const askedFor = use => withVolumeCockpit({}, find => { const asked = []; document.getElementById = id => { asked.push(id); return find(id); }; use(); return asked; });
const labelled = askedFor(updateVolumeControlLabels);
assert.ok(labelled.includes('volume-density'), 'the label pass reads the cockpit');
for (const id of RETIRED) {
  assert.ok(!schema.controls.some(control => control.key === id), `${id} is no longer a live control`);
  assert.ok(schema.retiredControls.some(control => control.key === id && control.axis === 'domControls'), `${id} is a declared retirement, so saved basins strip it`);
  assert.doesNotMatch(index, new RegExp(`id="${id}"`), `${id} has no cockpit row`);
  assert.doesNotMatch(index, new RegExp(`getElementById\\('${id}'\\)`), `nothing reads ${id} from the page`);
  assert.ok(!labelled.includes(id), `labelling the cockpit does not read ${id}`);
  assert.doesNotMatch(index, new RegExp(`'${id}'`), `no id list names ${id}`);
  assert.doesNotMatch(inspector, new RegExp(`'${id}'`), `the flame inspector has no ${id} row`);
  assert.equal(VOLUME_CONTROL_DESCRIPTIONS[id], undefined, `${id} has no description`);
  assert.ok(!PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS.some(control => control.id === id), `${id} is not listed as a carrier control`);
}
assert.doesNotMatch(inspector, /name:'Legacy appearance'/, 'the inspector group that only held Absorption is gone');
const presetIds = askedFor(() => { for (const scene of Object.keys(VOLUME_SCENE_PRESETS)) applyVolumeScenePreset(scene); });
assert.deepEqual(presetIds.filter(id => !/^volume-[a-z-]+$/.test(id)), [], 'a scene preset sets controls by id (a leftover radiance call passed a value as the id)');
assert.doesNotMatch(layout, /\['smoke', 'absorption'\]/, 'availability no longer manages the retired controls');
assert.equal(schema.controls.length, schema.controlCount);
console.log('inert control retirement contracts passed');
