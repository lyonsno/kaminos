import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  buildGeneratedPoseTemporalBehaviorState,
  buildGeneratedPoseTemporalHarness,
  generatedPoseTemporalClipById,
  normalizeGeneratedPoseTemporalRegistry,
  sampleGeneratedPoseTemporalMotion,
} from '../src/motion-core.js';
import { createGeneratedPoseTemporalScene, createWorldSpaceBehaviorReadout, installMotionPanelWindowNames, updateGeneratedPoseTemporalFrame, updateWorldSpaceBehaviorReadout } from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const registryPath = join(root, 'fixtures/generated-pose-temporal/kimodo-matrix.v0.json');
const witnessPath = join(root, 'tools/motion-witness.mjs');

const registry = normalizeGeneratedPoseTemporalRegistry(JSON.parse(readFileSync(registryPath, 'utf8')));
const sneak = generatedPoseTemporalClipById('kimodo_cautious_sneak_temporal_v0', registry);
const harness = buildGeneratedPoseTemporalHarness({ generatedInput: sneak, fps: 12, filmstripFrames: 7 });

for (const t of [0.1, 1.2, 2.4, 4.8]) {
  const sample = sampleGeneratedPoseTemporalMotion(harness.track, t);
  const state = buildGeneratedPoseTemporalBehaviorState({
    track: harness.track,
    sample,
    temporalSample: sample.temporalSample,
    target: { id: 'target', kind: 'attention-anchor' },
    anchor: { id: 'anchor', kind: 'spawn-anchor' },
  });
  assert.notEqual(state.state, 'wandering', `cautious-sneak must not fall back to wandering at ${t}s`);
}

// The readout is built and driven from the Motion tab's module. The label's canvas is stood in for by an object
// that writes down the text drawn on it.
const labelText = [];
const labelContext = { clearRect() {}, fillRect() {}, strokeRect() {}, fillText: text => labelText.push(text) };
globalThis.document = { createElement: () => ({ getContext: () => labelContext }) };
const readout = createWorldSpaceBehaviorReadout();
assert.equal(readout.group.getObjectByName('generated-pose-temporal-behavior-ground-ring'), readout.ring, 'readout includes a named ground ring');
assert.equal(readout.group.getObjectByName('generated-pose-temporal-behavior-ground-label'), readout.label, 'readout includes a named ground label');
const readoutDebug = updateWorldSpaceBehaviorReadout(readout, { state: 'cautious-approach', phase: 'commit' }, { x: 0.4, y: 0.9, z: -0.2 }, { x: 1, z: -1 }, 0.5);
assert.equal(readoutDebug.orientation, 'floor-facing-world-space', 'readout debug exposes floor-facing world-space orientation');
assert.equal(readoutDebug.style, 'partial-ground-ring', 'readout debug exposes the partial ring style');
assert.equal(readoutDebug.label, 'cautious-approach', 'the readout names the behavior state it was given');
assert.deepEqual(labelText, ['CAUTIOUS APPROACH', 'COMMIT'], 'and draws the state and its phase on the ground label');
assert.deepEqual(readoutDebug.worldPosition, [0.4, 0.012, -0.2], 'the readout lies on the floor under the actor');
assert.equal(readoutDebug.yaw, Number((Math.PI * 0.75).toFixed(5)), 'and turns with the displayed facing');
assert.equal(updateWorldSpaceBehaviorReadout(readout, null, { x: 0, y: 0, z: 0 }), null, 'without a behavior state there is nothing to read out');
// The temporal route builds its own readout, and one frame of the route moves and relabels it. The stage holds a real
// scene, and with the route's clock started at zero, frame times are clip times.
const infoBar = {}, scene = new Scene();
globalThis.document.getElementById = id => id === 'info-bar' ? infoBar : null;
globalThis.window = globalThis;
globalThis.location = { search: '' };
publishStage({ scene });
const route = await createGeneratedPoseTemporalScene({ generatedInput: sneak });
const routeReadout = route.visual.behaviorReadout;
assert.equal(scene.getObjectByName('generated-pose-temporal-behavior-ground-ring'), routeReadout.ring, 'browser creates a world-space behavior readout visual');
route.startedAt = 0;
labelText.length = 0;
updateGeneratedPoseTemporalFrame(2.4);
assert.equal(route.lastBehaviorReadout.label, route.lastBehaviorState.state, 'temporal route updates readout from behavior state');
assert.equal(labelText[0], route.lastBehaviorState.state.replace(/-/g, ' ').toUpperCase(), 'and draws that state on the ground label');
assert.deepEqual([routeReadout.group.position.x, routeReadout.group.position.z], [route.visual.group.position.x, route.visual.group.position.z], 'and keeps it on the floor under the actor');
assert.equal(route.lastActors[0].behaviorReadout, route.lastBehaviorReadout, 'and reports it with the actor');
installMotionPanelWindowNames();
assert.deepEqual(window.kaminosGeneratedPoseTemporalDebugState().behaviorReadout, route.lastBehaviorReadout, 'browser debug reports the behavior readout payload');

const witness = readFileSync(witnessPath, 'utf8');
assert.match(witness, /behaviorReadout/, 'motion witness records the world-space behavior readout');
assert.match(witness, /floor-facing-world-space/, 'motion witness validates floor-facing readout orientation');
assert.match(witness, /partial-ground-ring/, 'motion witness validates readout ring style');
