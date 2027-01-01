import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const index = readFileSync(join(root, 'index.html'), 'utf8');
const witness = readFileSync(join(root, 'tools/motion-witness.mjs'), 'utf8');

import { DEFAULT_DECISION_MOTION_PLAN, DEFAULT_MOTION_PHRASE_CONTROLS, DEFAULT_MOTION_PHRASE_CONTROL_PRESETS, applyMotionPhraseControls, buildMotionPhraseControlHarness, normalizeMotionPhraseControls } from '../src/motion-core.js';
import { MOTION_PHRASE_CONTROL_KEYS, currentMotionPhraseControlledPlan, installMotionPanelWindowNames, motionPhraseControlState, motionPhraseControlsFromInputs, renderMotionPhraseControlPresets } from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene } from '../lib/three.webgpu.js';

assert.match(index, /kaminos_motion_phrase_controls/, 'URL route can enable the phrase-control harness');
// The controlled plan is computed by the Motion tab's module. `sliders` stands in for the tab's sliders, by id; a
// slider that is absent reads as its default.
const sliders = {};
globalThis.document = { getElementById: id => sliders[id] || null };
assert.deepEqual(motionPhraseControlsFromInputs(), normalizeMotionPhraseControls({ ...DEFAULT_MOTION_PHRASE_CONTROLS, source: 'ui' }), 'untouched sliders read as the default controls');
const restingPlan = currentMotionPhraseControlledPlan();
sliders['motion-control-mass'] = { value: '1.6' };
sliders['motion-control-tempo'] = { value: '0.7' };
const liveControls = motionPhraseControlsFromInputs();
assert.equal(liveControls.mass, 1.6, 'a moved slider is read');
assert.deepEqual(currentMotionPhraseControlledPlan(), applyMotionPhraseControls(DEFAULT_DECISION_MOTION_PLAN, liveControls), 'browser applies live phrase controls');
assert.notDeepEqual(currentMotionPhraseControlledPlan(), restingPlan, 'and moving a slider changes the plan');
// The preset buttons are made by the module and pressed here. A press sets every slider and builds the harness scene.
const buttons = [], scene = new Scene();
globalThis.window = globalThis;
globalThis.document.createElement = () => ({ addEventListener(type, press) { this[type] = press; } });
sliders['info-bar'] = {};
sliders['motion-control-presets'] = { appendChild: button => buttons.push(button) };
for (const key of MOTION_PHRASE_CONTROL_KEYS) sliders[`motion-control-${key}`] = { value: '1' };
publishStage({ scene });
renderMotionPhraseControlPresets();
assert.deepEqual(buttons.map(button => button.textContent), DEFAULT_MOTION_PHRASE_CONTROL_PRESETS.map(preset => preset.label), 'browser offers the phrase-control presets');
const [preset] = DEFAULT_MOTION_PHRASE_CONTROL_PRESETS;
buttons[0].click();
for (const key of MOTION_PHRASE_CONTROL_KEYS) assert.equal(Number(sliders[`motion-control-${key}`].value), preset.controls[key], `the preset sets the ${key} slider`);
assert.deepEqual(scene.children.map(child => child.name), [motionPhraseControlState.root.name], 'and puts the harness scene on the stage');
assert.deepEqual(motionPhraseControlState.controlled, applyMotionPhraseControls(DEFAULT_DECISION_MOTION_PLAN, motionPhraseControlsFromInputs()), 'which plays the plan under the preset');
assert.deepEqual(motionPhraseControlState.harness, buildMotionPhraseControlHarness({ duration: 7.2, fps: 12 }), 'browser can expose phrase-control harness evidence');
assert.match(index, /motion-control-mass/, 'browser exposes mass control');
assert.match(index, /motion-control-commitment/, 'browser exposes commitment control');
assert.match(index, /motion-control-anticipation/, 'browser exposes anticipation control');
assert.match(index, /motion-control-hold/, 'browser exposes hold/read-time control');
assert.match(index, /motion-control-effort/, 'browser exposes effort control');
assert.match(index, /motion-control-overshoot/, 'browser exposes overshoot control');
assert.match(index, /motion-control-recovery/, 'browser exposes recovery control');
assert.match(index, /motion-control-tempo/, 'browser exposes tempo control');
assert.match(index, /createMotionPhraseControlHarnessScene/, 'browser route creates the phrase-control harness scene');
assert.match(index, /updateMotionPhraseControlFrame/, 'render loop advances phrase-control actors');
installMotionPanelWindowNames();
const debug = window.kaminosMotionPhraseControlDebugState();
assert.deepEqual([debug.active, debug.planId, debug.phraseControlHarness.variants.map(variant => variant.id)], [true, motionPhraseControlState.controlled.plan.id, motionPhraseControlState.harness.variants.map(variant => variant.id)], 'browser exposes phrase-control debug state');
assert.deepEqual(debug.effectiveControls, motionPhraseControlsFromInputs(), 'browser debug state records effective controls');
assert.match(index, /motionPhraseControlActive/, 'render loop keeps rendering while phrase controls are active');

assert.match(witness, /kaminos_motion_phrase_controls=1/, 'motion witness can target the phrase-control harness route');
assert.match(witness, /buildMotionPhraseControlHarness/, 'motion witness builds deterministic phrase-control harness filmstrip');
assert.match(witness, /window\.kaminosMotionPhraseControlDebugState/, 'motion witness reads phrase-control browser state');
assert.match(witness, /phraseControlHarness/, 'motion witness reports phrase-control harness evidence');
assert.match(witness, /effectiveControls/, 'motion witness records effective controls');
