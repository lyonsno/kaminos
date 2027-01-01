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
import { createGeneratedPoseTemporalScene, installMotionPanelWindowNames, updateGeneratedPoseTemporalFrame } from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const registryPath = join(root, 'fixtures/generated-pose-temporal/kimodo-matrix.v0.json');
const witnessPath = join(root, 'tools/motion-witness.mjs');

const registry = normalizeGeneratedPoseTemporalRegistry(JSON.parse(readFileSync(registryPath, 'utf8')));
const sneak = generatedPoseTemporalClipById('kimodo_cautious_sneak_temporal_v0', registry);
const harness = buildGeneratedPoseTemporalHarness({ generatedInput: sneak, fps: 12, filmstripFrames: 7 });
const sample = sampleGeneratedPoseTemporalMotion(harness.track, 2.4);
const state = buildGeneratedPoseTemporalBehaviorState({
  track: harness.track,
  sample,
  temporalSample: sample.temporalSample,
  target: { id: 'stage-attention-target', kind: 'attention-anchor' },
  anchor: { id: 'stage-home-anchor', kind: 'spawn-anchor' },
});

assert.equal(state.schema, 'kaminos.generated-motion-behavior-state.v0');
assert.equal(state.clipId, 'kimodo_cautious_sneak_temporal_v0');
assert.equal(state.sourceKind, 'generated-pose-temporal');
assert.equal(state.sourceModel, 'Kimodo');
assert.match(state.sourceRoute, /01_a_person_sneaks_forward_very_cautiously_crouching_\.npz/);
assert.ok(['approaching', 'hesitating', 'performing-flourish', 'returning-to-anchor', 'noticed-target'].includes(state.state), 'state uses the visible behavior grammar');
assert.ok(state.target?.id, 'behavior state preserves target context for inspection');
assert.ok(state.anchor?.id, 'behavior state preserves anchor context for inspection');
assert.ok(state.reason && state.reason.includes(state.phase), 'behavior state carries a compact reason tied to phase evidence');
assert.ok(state.evidence?.sourceFrame >= 0, 'behavior state exposes source-frame evidence');
assert.ok(state.evidence?.sampler === 'catmull-rom-continuous-velocity', 'behavior state preserves temporal sampler evidence');
assert.ok(state.evidence?.effort >= 0, 'behavior state exposes effort evidence');
assert.equal(state.visibility, 'inspectable-not-canvas-label', 'state labels are inspection/debug scaffolding, not mandatory canvas text');

// The Motion tab's module builds the temporal route and draws one frame of it. The stage holds a real scene; the info
// bar and the ground label's canvas are stood in for. With its clock started at zero, frame times are clip times.
const infoBar = {}, labelContext = { clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} };
globalThis.window = globalThis;
globalThis.location = { search: '' };
globalThis.document = { getElementById: id => id === 'info-bar' ? infoBar : null, createElement: () => ({ getContext: () => labelContext }) };
publishStage({ scene: new Scene() });
const route = await createGeneratedPoseTemporalScene({ generatedInput: sneak });
route.startedAt = 0;
updateGeneratedPoseTemporalFrame(2.4);
assert.deepEqual(route.lastBehaviorState,
  buildGeneratedPoseTemporalBehaviorState({ track: harness.track, sample, temporalSample: sample.temporalSample, target: route.targetContext, anchor: route.anchorContext }),
  'the browser route takes its behavior state from the generated temporal builder');
installMotionPanelWindowNames();
const debug = window.kaminosGeneratedPoseTemporalDebugState();
assert.deepEqual([debug.behaviorState, debug.actors[0].behaviorState], [route.lastBehaviorState, route.lastBehaviorState], 'browser temporal actor debug exposes behavior state');
assert.equal(debug.behaviorVisibility, 'inspectable-not-canvas-label', 'browser preserves the no-main-canvas-label visibility contract');

const witness = readFileSync(witnessPath, 'utf8');
assert.match(witness, /behaviorState/, 'motion witness records generated temporal behavior state');
assert.match(witness, /kaminos.generated-motion-behavior-state.v0/, 'motion witness validates behavior-state schema');
assert.match(witness, /inspectable-not-canvas-label/, 'motion witness rejects label-as-primary-surface drift');
