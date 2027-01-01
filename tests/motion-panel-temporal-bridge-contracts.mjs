import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  adaptMotionServerResultToGeneratedPoseTemporalClip,
  buildGeneratedPoseTemporalHarness,
} from '../src/motion-core.js';
import {
  createMotionSourceGhostVisual,
  inferMotionSourceGhostAxes,
  installMotionPanelWindowNames,
  motionPromptValueForPreview,
  motionSourceGhostReadableBones,
  targetSourceGhostHeight,
  updateMotionSourceGhostFrame,
} from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const indexPath = join(root, 'index.html');
const witnessPath = join(root, 'tools/motion-witness.mjs');

function somaFrame(frameIndex) {
  const t = frameIndex / 29;
  return Array.from({ length: 77 }, (_, jointIndex) => {
    const side = jointIndex % 2 === 0 ? -1 : 1;
    const height = jointIndex === 6 ? 1.62 : jointIndex === 3 ? 1.18 : jointIndex >= 69 ? 0.08 : 0.82;
    return [
      t * 0.55 + side * 0.015 * Math.sin(t * Math.PI * 2 + jointIndex),
      height + 0.08 * Math.sin(t * Math.PI * 3 + jointIndex * 0.13),
      0.18 * Math.sin(t * Math.PI * 1.5) + side * 0.04,
    ];
  });
}

const serverResult = {
  prompt: 'a little lerm creeps uphill and waves',
  model: 'kimodo',
  skeleton_type: 'soma77',
  fps: 30,
  duration: 1,
  num_frames: 30,
  num_joints: 77,
  gen_time: 7.3,
  parents: Array.from({ length: 77 }, (_, i) => (i === 0 ? -1 : Math.max(0, i - 1))),
  joints: Array.from({ length: 30 }, (_, frameIndex) => somaFrame(frameIndex)),
  root_positions: Array.from({ length: 30 }, (_, frameIndex) => [frameIndex / 29 * 0.55, 0, 0]),
};

const clip = adaptMotionServerResultToGeneratedPoseTemporalClip(serverResult, {
  id: 'panel_lerm_creep_temporal_v0',
  label: 'Panel Lerm Creep',
  sourceRoute: 'motion-server:http://localhost:8098/generate',
});

assert.equal(clip.schema, 'kaminos.generated-pose-temporal.v0');
assert.equal(clip.id, 'panel_lerm_creep_temporal_v0');
assert.equal(clip.intent, serverResult.prompt);
assert.equal(clip.sourceKind, 'motion-panel-generated-pose-temporal');
assert.equal(clip.sourceStatus, 'live-generated');
assert.equal(clip.sourceModel, 'kimodo');
assert.equal(clip.sourceFormat, 'motion-server-soma77-json');
assert.equal(clip.sourceRoute, 'motion-server:http://localhost:8098/generate');
assert.equal(clip.rawFrameCount, 30);
assert.equal(clip.fps, 30);
assert.equal(clip.temporalSamples.length, 30, 'adapter must not silently cap panel-generated frame evidence');
assert.deepEqual(clip.jointMapping, { Hips: 0, Chest: 3, Head: 6, LeftHand: 14, RightHand: 42, LeftFoot: 69, RightFoot: 74 });
assert.ok(clip.temporalSamples.every(sample => sample.sourceFrame === sample.frame), 'samples preserve source frame identity');
assert.ok(clip.temporalSamples.some(sample => sample.phaseLabel === 'enter'), 'adapter assigns early phase labels');
assert.ok(clip.temporalSamples.some(sample => sample.phaseLabel === 'commit'), 'adapter assigns commit phase labels');
assert.ok(clip.temporalSamples.some(sample => sample.phaseLabel === 'recover'), 'adapter assigns recover phase labels');
assert.ok(clip.temporalSamples.some(sample => sample.handSpan > 0), 'adapter preserves limb envelope signal');
assert.ok(clip.temporalSamples.some(sample => sample.bboxVolume > 0), 'adapter preserves body-envelope signal');
assert.ok(clip.extractionAssumptions.some(line => line.includes('motion server JSON')), 'adapter names the live panel JSON source');

const harness = buildGeneratedPoseTemporalHarness({ generatedInput: clip, fps: 12, filmstripFrames: 5 });
assert.equal(harness.track.id, 'panel_lerm_creep_temporal_v0');
assert.equal(harness.sourceStatus, 'live-generated');
assert.equal(harness.sourceFormat, 'motion-server-soma77-json');
assert.equal(harness.registrySource, 'motion-panel-memory');
assert.equal(harness.sampleCount, 30);
assert.notEqual(harness.registryClipId, 'kimodo_theatrical_bow_temporal_v0', 'panel bridge must not fall back to the bundled bow fixture');

const index = readFileSync(indexPath, 'utf8');
assert.match(index, /motion-panel-orb-preview/, 'Motion tab exposes a panel-generated orb preview command');
assert.match(index, /kaminos_motion_panel_temporal_fixture/, 'browser has a deterministic panel-result fixture route for smoke');
assert.match(index, /motion-panel-source-ghost-mode/, 'Motion tab exposes source skeleton ghost mode control');
assert.match(index, /motion-panel-source-opacity/, 'Motion tab exposes source skeleton ghost opacity control');
assert.match(index, /motion-panel-speed/, 'Motion tab exposes temporal preview speed control');
assert.match(index, /motion-gen-btn/, 'Motion tab exposes the plain Generate Motion button on the source-ghost preview path');
// The prompt reader and the source skeleton are run from the Motion tab's module. `panelInputs` stands in for the
// tab's inputs, by id; an input that is absent reads as its default.
const panelInputs = {};
globalThis.document = { getElementById: id => panelInputs[id] || null };
assert.equal(motionPromptValueForPreview(), '', 'with neither prompt filled the preview has no prompt');
panelInputs['motion-prompt'] = { value: '  a lerm waves  ' };
assert.equal(motionPromptValueForPreview(), 'a lerm waves', 'the text-to-motion prompt is read when the motion-panel prompt is empty');
panelInputs['motion-panel-prompt'] = { value: 'a lerm creeps uphill' };
assert.equal(motionPromptValueForPreview(), 'a lerm creeps uphill', 'preview bridge reads both motion-panel and text-to-motion prompt controls');

const sourceGhost = createMotionSourceGhostVisual(serverResult);
assert.equal(sourceGhost.group.name, 'motion-source-ghost-root', 'browser builds a phase-locked generated source skeleton visual');
assert.equal(sourceGhost.group.getObjectByName('motion-source-ghost-soma77-bones'), sourceGhost.lines, 'the skeleton has its bones as line segments');
assert.equal(sourceGhost.group.getObjectByName('motion-source-ghost-soma77-joints'), sourceGhost.points, 'and its joints as points');
assert.equal(sourceGhost.lastDebug.sourceFrame, 0, 'a new skeleton stands at the first source frame');
assert.equal(sourceGhost.mode, 'sidecar', 'and beside the orb unless the panel says otherwise');

const ghostDebug = updateMotionSourceGhostFrame(sourceGhost, serverResult, 12.5, { orbSourceFrame: 12.5 });
assert.equal(ghostDebug.sourceFrame, 12.5, 'browser updates source skeleton from the temporal source frame clock');
assert.equal(ghostDebug.sourceTime, Number((12.5 / 30).toFixed(5)), 'the source frame is reported as source time at the result\'s frame rate');
assert.equal(ghostDebug.sourceFrameSharedWithOrb, true, 'a skeleton given the orb\'s source frame says it shares it');
assert.equal(updateMotionSourceGhostFrame(sourceGhost, serverResult, 12.5, { orbSourceFrame: 14 }).sourceFrameSharedWithOrb, false, 'and says so when the orb is on another frame');
const midFrameHead = sourceGhost.points.geometry.getAttribute('position').getY(6);
updateMotionSourceGhostFrame(sourceGhost, serverResult, 0);
assert.notEqual(sourceGhost.points.geometry.getAttribute('position').getY(6), midFrameHead, 'the drawn joints move with the source frame');

const zUpResult = { ...serverResult, joints: serverResult.joints.map(frame => frame.map(([x, y, z]) => [x, z, y])) };
assert.equal(inferMotionSourceGhostAxes(serverResult).upAxisName, 'y', 'a y-up result is read as y-up');
assert.equal(inferMotionSourceGhostAxes(zUpResult).upAxisName, 'z', 'browser infers source skeleton display axes instead of assuming y-up');
assert.equal(inferMotionSourceGhostAxes(zUpResult).sourceConvention, 'z-up-inferred');

assert.equal(motionSourceGhostReadableBones(serverResult).length, 22, 'browser renders a readable source skeleton subset instead of dense SOMA finger clutter');
assert.ok(sourceGhost.rawBoneCount > sourceGhost.bones.length, 'the readable subset is smaller than the raw SOMA77 bone list');

assert.equal(targetSourceGhostHeight({ upAxis: 1 }, { min: [0, 0, 0], max: [9, 2, 9] }), 0.46, 'browser scales the source ghost from inferred body height');
assert.equal(targetSourceGhostHeight({ upAxis: 2 }, { min: [0, 0, 0], max: [9, 9, 2] }), 0.46, 'along whichever axis was inferred as up');
assert.ok(targetSourceGhostHeight({ upAxis: 1 }, { min: [0, 0, 0], max: [0, 4, 0] }) < 0.46, 'a taller body is drawn at a smaller scale');

assert.equal(ghostDebug.upAxis, 1, 'source ghost debug exposes the inferred up axis');
assert.equal(ghostDebug.displayBasis.schema, 'kaminos.motion-source-ghost-display-basis.v0', 'source ghost debug exposes the raw-to-display basis');
assert.deepEqual(ghostDebug.displayBasis.displayMapping, { x: 'x', y: 'y', z: 'z' });
assert.equal(ghostDebug.renderedBoneCount, 22, 'source ghost debug exposes readable rendered bone count separately from raw joints');
assert.equal(ghostDebug.jointCount, 77);
assert.equal(ghostDebug.rawBoneCount, sourceGhost.rawBoneCount);

// The two window names that preview a server result are installed and called. The stage holds a real scene, the ground
// label's canvas is stood in for, and fetch stands in for the motion server.
const labelContext = { clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} };
globalThis.window = globalThis;
globalThis.location = { search: '' };
globalThis.document.createElement = () => ({ getContext: () => labelContext });
panelInputs['info-bar'] = {};
publishStage({ scene: new Scene() });
installMotionPanelWindowNames();
const preview = await window.kaminosPreviewMotionServerResult(serverResult, { id: clip.id, label: clip.label, sourceRoute: clip.sourceRoute });
assert.equal(preview.schema, 'kaminos.motion-panel-temporal-preview.v0', 'browser exposes a callable motion server result preview bridge');
assert.deepEqual(preview.clip, clip, 'browser adapts the result with the motion server temporal adapter');
const previewDebug = window.kaminosGeneratedPoseTemporalDebugState();
assert.deepEqual([previewDebug.active, previewDebug.registryClipId], [true, clip.id], 'and plays the adapted clip');
assert.deepEqual([previewDebug.sourceGhost.available, previewDebug.sourceGhost.renderedBoneCount], [true, 22], 'browser temporal debug exposes source skeleton ghost evidence');
assert.equal(previewDebug.sourceGhost.sourceFrameSharedWithOrb, true, 'debug evidence states whether source skeleton and orb share the same source frame');
const asked = [];
globalThis.fetch = async (url, options) => { asked.push([url, JSON.parse(options.body).prompt]); return { ok: true, status: 200, json: async () => serverResult }; };
const generated = await window.generateMotion();
assert.deepEqual(asked, [['http://localhost:8098/generate', 'a lerm creeps uphill']], 'plain Generate Motion sends the panel prompt to the motion server');
assert.equal(generated.clip.label, 'a lerm creeps uphill');
assert.equal(window.kaminosGeneratedPoseTemporalDebugState().sourceGhost.available, true, 'plain Generate Motion path uses the source-ghost preview bridge');

const witness = readFileSync(witnessPath, 'utf8');
assert.match(witness, /kaminos_motion_panel_temporal_fixture/, 'motion witness can smoke the panel temporal fixture route');
assert.match(witness, /motion-server-soma77-json/, 'motion witness validates panel-generated source format');
assert.match(witness, /sourceGhost/, 'motion witness validates source skeleton ghost evidence');
assert.match(witness, /sourceFrameSharedWithOrb/, 'motion witness rejects unpaired skeleton/orb phase clocks');
