import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE, DEFAULT_MOTION_TRACK_FIXTURE, buildGeneratedMotionTrackHarness, buildMotionTrackHarness, sampleMotionTrack } from '../src/motion-core.js';
import { createGeneratedMotionTrackHarnessScene, createMotionTrackHarnessScene, installMotionPanelWindowNames, updateMotionTrackFrame } from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene, Vector3 } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const index = readFileSync(join(root, 'index.html'), 'utf8');
const witness = readFileSync(join(root, 'tools/motion-witness.mjs'), 'utf8');

assert.match(index, /kaminos_motion_tracks/, 'URL route can enable the motion-track harness');
assert.match(index, /kaminos_generated_motion_track/, 'URL route can enable the generated motion-track harness');
// Both track routes are built by the Motion tab's module on a real scene, and one frame of each is drawn. Only the info
// bar is stood in for. With a route's clock started at zero, frame times are track times.
const infoBar = {}, scene = new Scene();
globalThis.document = { getElementById: id => id === 'info-bar' ? infoBar : null };
globalThis.window = globalThis;
publishStage({ scene });
const trackRoute = createMotionTrackHarnessScene();
assert.deepEqual(trackRoute.harness, buildMotionTrackHarness({ duration: DEFAULT_MOTION_TRACK_FIXTURE.duration, fps: 12 }), 'browser can expose motion-track harness evidence');
assert.deepEqual(scene.children.map(child => child.name), [trackRoute.root.name], 'browser route creates the motion-track harness scene');
trackRoute.startedAt = 0;
const trackTime = trackRoute.duration * 0.4;
assert.equal(updateMotionTrackFrame(trackTime), true, 'the active motion-track route draws a frame');
const trackSample = sampleMotionTrack(trackRoute.track, trackTime, { mode: 'mass-attention' }), trackActor = trackRoute.lastActors.find(actor => actor.id === 'track_mass_attention');
trackActor.rawRoot.forEach((value, axis) => assert.ok(Math.abs(value - trackSample.root[axis]) < 1e-5, 'browser samples motion tracks directly'));
installMotionPanelWindowNames();
const trackDebug = window.kaminosMotionTrackDebugState();
assert.deepEqual([trackDebug.active, trackDebug.trackId, trackDebug.actors], [true, trackRoute.track.id, trackRoute.lastActors], 'browser exposes motion-track debug state');
assert.equal(window.kaminosGeneratedMotionTrackDebugState().active, false, 'and does not pass the fixture track off as a generated one');
const generatedRoute = createGeneratedMotionTrackHarnessScene();
assert.deepEqual(generatedRoute.harness, buildGeneratedMotionTrackHarness({ generatedInput: DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE, fps: 12 }), 'browser can expose generated motion-track harness evidence');
assert.deepEqual(scene.children.map(child => child.name), [generatedRoute.root.name], 'browser route creates the generated motion-track harness scene, in place of the other');
generatedRoute.startedAt = 0;
updateMotionTrackFrame(trackTime);
const waveVisual = generatedRoute.actorVisuals.find(visual => visual.variant.id === 'generated_dip_wave'), waveActor = generatedRoute.lastActors.find(actor => actor.id === 'generated_dip_wave');
assert.ok(waveVisual.variant.verticalDisplayScale > 1, 'the generated wave is drawn taller than it is');
assert.ok(Math.abs(waveActor.root[1] - (waveActor.rawRoot[1] * waveVisual.variant.verticalDisplayScale + 0.2)) < 1e-4, 'and its height is scaled for display only');
assert.match(index, /createMotionTrackHarnessScene/, 'browser route creates the motion-track harness scene');
assert.match(index, /createGeneratedMotionTrackHarnessScene/, 'browser route creates the generated motion-track harness scene');
assert.match(index, /updateMotionTrackFrame/, 'render loop advances motion-track actors');
const generatedDebug = window.kaminosGeneratedMotionTrackDebugState(), { metrics, ...waveDebug } = generatedDebug.generatedMotionTrackHarness.variants.find(variant => variant.id === 'generated_dip_wave');
assert.deepEqual([generatedDebug.active, generatedDebug.trackId, generatedDebug.actors], [true, generatedRoute.track.id, generatedRoute.lastActors], 'browser exposes generated motion-track debug state');
assert.ok(metrics.attentionLeadDistance > 0, 'the wave has its attention ahead of its root');
assert.equal(waveDebug.attentionLeadDistance, metrics.attentionLeadDistance, 'browser debug state records root/head attention separation metrics');
assert.equal(generatedDebug.sourceStatus, DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE.sourceStatus, 'browser debug state records fixture/live source status');
assert.equal(waveDebug.verticalDisplayScale, waveVisual.variant.verticalDisplayScale, 'browser debug state records visual-only vertical display scale');
waveVisual.group.updateMatrixWorld(true);
const faceCue = waveVisual.group.localToWorld(waveVisual.eye.position.clone()).sub(waveVisual.group.position).normalize();
assert.ok(faceCue.distanceTo(new Vector3(...waveActor.displayFacing)) < 1e-4, 'browser places the face cue from display-space facing instead of raw local-space facing');
assert.ok(faceCue.distanceTo(new Vector3(...waveActor.facing).normalize()) > 1e-3, 'and the two facings differ at this time, so the check can tell');
assert.match(index, /motionTrackActive/, 'render loop keeps rendering while motion tracks are active');

assert.match(witness, /kaminos_motion_tracks=1/, 'motion witness can target the motion-track route');
assert.match(witness, /kaminos_generated_motion_track=1/, 'motion witness can target the generated motion-track route');
assert.match(witness, /buildMotionTrackHarness/, 'motion witness builds deterministic motion-track filmstrip');
assert.match(witness, /buildGeneratedMotionTrackHarness/, 'motion witness builds deterministic generated motion-track filmstrip');
assert.match(witness, /window\.kaminosMotionTrackDebugState/, 'motion witness reads motion-track browser state');
assert.match(witness, /window\.kaminosGeneratedMotionTrackDebugState/, 'motion witness reads generated motion-track browser state');
assert.match(witness, /motionTrackHarness/, 'motion witness reports motion-track harness evidence');
assert.match(witness, /generatedMotionTrackHarness/, 'motion witness reports generated motion-track harness evidence');
assert.match(witness, /rootVerticalRange/, 'motion witness preserves raw vertical range evidence');
assert.match(witness, /track_mass_only/, 'motion witness preserves mass-only variant identity');
assert.match(witness, /track_mass_attention/, 'motion witness preserves mass+attention variant identity');
assert.match(witness, /generated_dip_wave/, 'motion witness preserves generated DiP wave variant identity');
assert.match(witness, /attentionMassContrast/, 'motion witness preserves mass/attention contrast evidence');
