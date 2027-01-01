import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE,
  adaptGeneratedPoseTemporalToTrack,
  buildGeneratedPoseTemporalHarness,
  interpolateGeneratedPoseTemporalSample,
  sampleGeneratedPoseTemporalMotion,
  sampleMotionTrack,
} from '../src/motion-core.js';
import * as motionPanel from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const extractorPath = join(root, 'tools/generated-pose-features.mjs');
const indexPath = join(root, 'index.html');
const witnessPath = join(root, 'tools/motion-witness.mjs');

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

assert.ok(existsSync(extractorPath), 'tools/generated-pose-features.mjs must emit temporal samples');
assert.ok(existsSync(indexPath), 'index.html must host generated pose temporal route');
assert.ok(existsSync(witnessPath), 'tools/motion-witness.mjs must validate generated pose temporal route');

const extractor = readFileSync(extractorPath, 'utf8');
const index = readFileSync(indexPath, 'utf8');
const witness = readFileSync(witnessPath, 'utf8');

assert.match(extractor, /--temporal-samples/, 'feature extractor accepts a temporal sample budget');
assert.match(extractor, /temporalSamples/, 'feature report preserves bounded temporal samples');
assert.match(extractor, /phaseLabel/, 'temporal samples expose heuristic phase labels');
assert.match(extractor, /bowCompression/, 'temporal samples expose bow/compression evidence');
assert.match(extractor, /sourceFrameStride/, 'feature report records temporal downsample stride');

assert.equal(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.schema, 'kaminos.generated-pose-temporal.v0');
assert.equal(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.sourceFormat, 'kimodo-soma77-explicit-joints');
assert.match(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.sourceRoute, /03_a_person_performs_an_exaggerated_theatrical_bow_sw\.npz/);
assert.ok(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.temporalSamples.length >= 16, 'fixture preserves a useful temporal sample track');
assert.ok(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.temporalSamples.some(sample => sample.phaseLabel === 'compress'), 'fixture exposes bow compression phase');
assert.ok(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.temporalSamples.some(sample => sample.phaseLabel === 'release'), 'fixture exposes bow release phase');

const track = adaptGeneratedPoseTemporalToTrack(DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE);
assert.equal(track.schema, 'kaminos.motion-track.v0');
assert.equal(track.id, 'kimodo_theatrical_bow_temporal_v0');
assert.equal(track.sourceKind, 'generated-pose-temporal');
assert.equal(track.sourceModel, 'Kimodo');
assert.equal(track.sourceStatus, 'fixture');
assert.ok(track.duration > 5.8 && track.duration < 6.1, 'track preserves source duration');
assert.ok(track.rawFrameCount === 180, 'track preserves source frame count');
assert.ok(track.extractionAssumptions.some(line => line.includes('actual SOMA77 joints')), 'track names actual-joint temporal source');

const start = sampleMotionTrack(track, 0);
const compress = sampleMotionTrack(track, 2.7);
const release = sampleMotionTrack(track, 5.1);
assert.ok(compress.effort > start.effort, 'bow compression raises temporal effort');
assert.ok(release.phase === 'release' || release.phase === 'recover', 'release/recover phase survives sampling');
assert.ok(compress.headRootSeparation !== start.headRootSeparation, 'head/root relationship changes over time');

const firstTemporal = track.temporalSamples[0];
const secondTemporal = track.temporalSamples[1];
const midpointTime = (firstTemporal.time + secondTemporal.time) / 2;
const midpointTemporal = interpolateGeneratedPoseTemporalSample(track, midpointTime);
assert.equal(midpointTemporal.schema, 'kaminos.generated-pose-temporal-sample.v0');
assert.equal(midpointTemporal.bracket.fromFrame, firstTemporal.frame);
assert.equal(midpointTemporal.bracket.toFrame, secondTemporal.frame);
assert.ok(midpointTemporal.interpolation > 0 && midpointTemporal.interpolation < 1, 'midpoint temporal sample records between-frame interpolation');
assert.notEqual(midpointTemporal.sourceFrame, firstTemporal.frame, 'interpolated temporal sample must not snap to the previous source frame');
assert.notEqual(midpointTemporal.sourceFrame, secondTemporal.frame, 'interpolated temporal sample must not snap to the next source frame');
assert.ok(
  Math.abs(midpointTemporal.bowCompression - firstTemporal.bowCompression) > 1e-4
    && Math.abs(midpointTemporal.bowCompression - secondTemporal.bowCompression) > 1e-4,
  'bow compression is interpolated between temporal source samples instead of nearest-sample snapped',
);
assert.ok(
  Math.abs(midpointTemporal.chestRoot[0] - firstTemporal.chestRoot[0]) > 1e-4
    && Math.abs(midpointTemporal.chestRoot[0] - secondTemporal.chestRoot[0]) > 1e-4,
  'chest/root roll evidence is interpolated between temporal source samples',
);
assert.equal(midpointTemporal.sampler, 'catmull-rom-continuous-velocity', 'temporal interpolation must not ease to a stop at each source sample');

const interiorTemporal = track.temporalSamples.find(sample => sample.frame === 63);
const dt = 1 / 120;
const beforeInterior = interpolateGeneratedPoseTemporalSample(track, interiorTemporal.time - dt);
const atInterior = interpolateGeneratedPoseTemporalSample(track, interiorTemporal.time);
const afterInterior = interpolateGeneratedPoseTemporalSample(track, interiorTemporal.time + dt);
assert.ok(
  Math.abs(atInterior.sourceFrame - beforeInterior.sourceFrame) > 0.12
    && Math.abs(afterInterior.sourceFrame - atInterior.sourceFrame) > 0.12,
  'continuous temporal sampler keeps source-frame progress through interior sample times instead of pausing on them',
);
assert.ok(
  distance(beforeInterior.head, atInterior.head) > 0.001
    && distance(atInterior.head, afterInterior.head) > 0.001,
  'continuous temporal sampler keeps visible head/attention motion through interior sample times',
);
const visibleTemporalMotion = sampleGeneratedPoseTemporalMotion(track, interiorTemporal.time + dt);
assert.equal(visibleTemporalMotion.sampler, 'catmull-rom-continuous-velocity', 'route-facing temporal motion sample reports continuous sampler identity');
assert.equal(visibleTemporalMotion.temporalSample.schema, 'kaminos.generated-pose-temporal-sample.v0', 'route-facing temporal motion includes the source temporal interpolation evidence');

const harness = buildGeneratedPoseTemporalHarness({
  generatedInput: DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE,
  fps: 12,
  filmstripFrames: 7,
});
assert.equal(harness.schema, 'kaminos.generated-pose-temporal-harness.v0');
assert.equal(harness.route, 'procedural-orb-motion-grammar-v0');
assert.equal(harness.sourceRoute, DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.sourceRoute);
assert.ok(harness.metrics.maxBowCompression > 0.25, 'temporal harness preserves bow compression metric');
assert.ok(harness.metrics.phaseLabels.includes('compress'), 'temporal harness preserves compress phase label');
assert.ok(harness.metrics.phaseLabels.includes('release'), 'temporal harness preserves release phase label');
assert.ok(harness.filmstrip.length === 7, 'temporal harness exposes filmstrip frames');

assert.match(index, /kaminos_generated_pose_temporal=1/, 'browser declares generated pose temporal route');
assert.match(index, /motion-temporal-enable/, 'motion tab exposes temporal route button');
assert.match(index, /createGeneratedPoseTemporalScene/, 'browser creates temporal route scene');
assert.match(index, /updateGeneratedPoseTemporalFrame/, 'render loop advances temporal route');
// The Motion tab's module builds the route and draws it at a time halfway between two source samples. The stage holds a
// real scene; the info bar and the ground label's canvas are stood in for. With no panel inputs on the page the speed is
// 1, and with the route's clock started at zero, frame times are clip times.
const infoBar = {}, scene = new Scene(), labelContext = { clearRect() {}, fillRect() {}, strokeRect() {}, fillText() {} };
globalThis.document = { getElementById: id => id === 'info-bar' ? infoBar : null, createElement: () => ({ getContext: () => labelContext }) };
globalThis.window = globalThis;
globalThis.location = { search: '' };
publishStage({ scene });
motionPanel.installMotionPanelWindowNames();
const idle = window.kaminosGeneratedPoseTemporalDebugState();
assert.deepEqual([idle.active, idle.registryClipId, idle.maxBowCompression], [false, track.id, harness.metrics.maxBowCompression], 'before a route is built, the debug state describes the Kimodo bow fixture');
const route = await motionPanel.createGeneratedPoseTemporalScene({ generatedInput: DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE });
assert.deepEqual(route.harness, harness, 'the route is built by the temporal harness builder from the clip it is given');
assert.deepEqual(scene.children.map(child => child.name), [route.root.name], 'browser creates temporal route scene');
route.startedAt = 0;
assert.equal(motionPanel.updateGeneratedPoseTemporalFrame(midpointTime), true, 'the active temporal route draws a frame');
const close = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-5, `${what}: ${actual}, expected ${expected}`);
close(route.lastTemporalSample.bowCompression, midpointTemporal.bowCompression, 'browser temporal route must not nearest-sample runtime compression evidence');
close(route.lastActors[0].sourceFrame, midpointTemporal.sourceFrame, 'browser temporal route samples temporal evidence continuously');
assert.equal(route.lastActors[0].sampler, 'catmull-rom-continuous-velocity', 'and says which sampler it used');
// Just after an interior source sample the continuous and the smoothstep sampler differ.
const visibleTime = interiorTemporal.time + dt;
const smoothstepMotion = sampleMotionTrack(track, visibleTime);
assert.ok(distance(visibleTemporalMotion.root, smoothstepMotion.root) * route.horizontalDisplayScale > 1e-4, 'the continuous and the smoothstep sampler can be told apart at this time');
motionPanel.updateGeneratedPoseTemporalFrame(visibleTime);
const drawnRoot = route.visual.group.position.toArray();
[route.horizontalDisplayScale, route.verticalDisplayScale, route.horizontalDisplayScale].forEach((scale, axis) => close(drawnRoot[axis], visibleTemporalMotion.root[axis] * scale + (axis === 1 ? 0.24 : 0), 'browser temporal route drives root/head motion from the continuous temporal sampler'));
assert.ok(distance(drawnRoot, [smoothstepMotion.root[0] * route.horizontalDisplayScale, smoothstepMotion.root[1] * route.verticalDisplayScale + 0.24, smoothstepMotion.root[2] * route.horizontalDisplayScale]) > 1e-4, 'browser temporal route must not drive visible temporal motion through smoothstep track sampling');
assert.equal(route.frameCount, 3, 'each frame is counted, the one drawn while building included');
const live = window.kaminosGeneratedPoseTemporalDebugState();
assert.deepEqual([live.active, live.frameCount, live.lastTemporalSample, live.actors], [true, 3, route.lastTemporalSample, route.lastActors], 'browser exposes temporal route debug state');
motionPanel.disposeMotionTemporalScene();
assert.equal(scene.children.length, 0, 'disposing of the route takes it out of the scene');
assert.equal(motionPanel.updateGeneratedPoseTemporalFrame(3), false, 'with no temporal route there is nothing to draw');

assert.match(witness, /isGeneratedPoseTemporalRoute/, 'motion witness detects generated pose temporal route');
assert.match(witness, /buildGeneratedPoseTemporalHarness/, 'motion witness builds temporal filmstrip');
assert.match(witness, /window\.kaminosGeneratedPoseTemporalDebugState/, 'motion witness reads temporal browser debug state');
assert.match(witness, /generatedPoseTemporalHarness/, 'motion witness reports temporal harness evidence');
assert.match(witness, /maxBowCompression/, 'motion witness validates temporal bow compression');
assert.match(witness, /sourceInterpolation/, 'motion witness rejects temporal routes that do not expose between-source-frame interpolation');
assert.match(witness, /sourceBracket/, 'motion witness records the temporal source-frame bracket used by the live actor');
assert.match(witness, /catmull-rom-continuous-velocity/, 'motion witness validates continuous-velocity temporal sampler identity');
