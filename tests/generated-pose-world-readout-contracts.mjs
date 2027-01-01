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
import { createWorldSpaceBehaviorReadout, makeMotionDecisionVisual, motionTemporalState, setMotionTemporalState, updateGeneratedPoseTemporalFrame, updateWorldSpaceBehaviorReadout } from '../src/page/motion-panel.mjs';
import { Mesh, MeshBasicMaterial, TorusGeometry } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const registryPath = join(root, 'fixtures/generated-pose-temporal/kimodo-matrix.v0.json');
const indexPath = join(root, 'index.html');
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

const index = readFileSync(indexPath, 'utf8');
assert.match(index, /createWorldSpaceBehaviorReadout/, 'browser creates a world-space behavior readout visual');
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
// One frame of the temporal route, on a state like the one the page builds, moves and relabels the readout.
globalThis.document.getElementById = () => null;
globalThis.window = globalThis;
const visual = makeMotionDecisionVisual({ id: 'sneak', label: 'Sneak', color: '#f0b184', origin: [0, 0, 0], plan: null });
visual.compressionRing = new Mesh(new TorusGeometry(0.28, 0.01, 8, 72), new MeshBasicMaterial());
visual.behaviorReadout = readout;
setMotionTemporalState({ active: true, track: harness.track, visual, duration: harness.duration, startedAt: 0, frameCount: 0, maxEffort: 0, horizontalDisplayScale: 2, verticalDisplayScale: 5,
  targetContext: { id: 'target', kind: 'attention-anchor' }, anchorContext: { id: 'anchor', kind: 'spawn-anchor' } });
updateGeneratedPoseTemporalFrame(2.4);
assert.equal(motionTemporalState.lastBehaviorReadout.label, motionTemporalState.lastBehaviorState.state, 'temporal route updates readout from behavior state');
assert.deepEqual([readout.group.position.x, readout.group.position.z], [visual.group.position.x, visual.group.position.z], 'and keeps it on the floor under the actor');
assert.equal(motionTemporalState.lastActors[0].behaviorReadout, motionTemporalState.lastBehaviorReadout, 'and reports it with the actor');
assert.match(index, /behaviorReadout/, 'browser debug reports the behavior readout payload');

const witness = readFileSync(witnessPath, 'utf8');
assert.match(witness, /behaviorReadout/, 'motion witness records the world-space behavior readout');
assert.match(witness, /floor-facing-world-space/, 'motion witness validates floor-facing readout orientation');
assert.match(witness, /partial-ground-ring/, 'motion witness validates readout ring style');
