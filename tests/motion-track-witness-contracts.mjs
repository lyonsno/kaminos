import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_MOTION_TRACK_FIXTURE, buildMotionTrackHarness, sampleMotionTrack } from '../src/motion-core.js';
import { makeMotionDecisionVisual, motionTrackState, setMotionTrackState, updateMotionTrackFrame } from '../src/page/motion-panel.mjs';
import { Vector3 } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const index = readFileSync(join(root, 'index.html'), 'utf8');
const witness = readFileSync(join(root, 'tools/motion-witness.mjs'), 'utf8');

assert.match(index, /kaminos_motion_tracks/, 'URL route can enable the motion-track harness');
assert.match(index, /kaminos_generated_motion_track/, 'URL route can enable the generated motion-track harness');
assert.match(index, /DEFAULT_MOTION_TRACK_FIXTURE/, 'browser imports the default motion-track fixture');
assert.match(index, /DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE/, 'browser imports the default generated DiP wave fixture');
assert.match(index, /buildMotionTrackHarness/, 'browser can expose motion-track harness evidence');
assert.match(index, /buildGeneratedMotionTrackHarness/, 'browser can expose generated motion-track harness evidence');
// One frame of the motion-track route is run from the Motion tab's module, on a state like the one the page builds.
globalThis.document = { getElementById: () => null };
globalThis.window = globalThis;
const harness = buildMotionTrackHarness({ duration: DEFAULT_MOTION_TRACK_FIXTURE.duration, fps: 12 });
const variant = harness.variants.find(entry => entry.id === 'track_mass_attention'), trackTime = harness.duration * 0.4;
const visual = Object.assign(makeMotionDecisionVisual({ id: variant.id, label: variant.label, color: variant.color, origin: [1.55, 0, 0], plan: null }), { variant: { ...variant, verticalDisplayScale: 3 }, mode: 'mass-attention' });
setMotionTrackState({ active: true, harness, track: harness.track, actorVisuals: [visual], duration: harness.duration, startedAt: 10, frameCount: 0, maxEffort: 0, lastActors: [] });
assert.equal(updateMotionTrackFrame(10 + trackTime), true, 'the active motion-track route draws a frame');
const trackSample = sampleMotionTrack(variant.track || harness.track, trackTime, { mode: 'mass-attention' }), [trackActor] = motionTrackState.lastActors;
trackActor.rawRoot.forEach((value, axis) => assert.ok(Math.abs(value - trackSample.root[axis]) < 1e-5, 'browser samples motion tracks directly'));
assert.ok(Math.abs(trackActor.root[1] - (trackSample.root[1] * 3 + 0.2)) < 2e-5, 'and scales height for display only');
assert.match(index, /createMotionTrackHarnessScene/, 'browser route creates the motion-track harness scene');
assert.match(index, /createGeneratedMotionTrackHarnessScene/, 'browser route creates the generated motion-track harness scene');
assert.match(index, /updateMotionTrackFrame/, 'render loop advances motion-track actors');
assert.match(index, /window\.kaminosMotionTrackDebugState/, 'browser exposes motion-track debug state');
assert.match(index, /window\.kaminosGeneratedMotionTrackDebugState/, 'browser exposes generated motion-track debug state');
assert.match(index, /attentionLeadDistance/, 'browser debug state records root/head attention separation metrics');
assert.match(index, /sourceStatus/, 'browser debug state records fixture/live source status');
assert.match(index, /verticalDisplayScale/, 'browser debug state records visual-only vertical display scale');
visual.group.updateMatrixWorld(true);
const faceCue = visual.group.localToWorld(visual.eye.position.clone()).sub(visual.group.position).normalize();
assert.ok(faceCue.distanceTo(new Vector3(...trackActor.displayFacing)) < 1e-4, 'browser places the face cue from display-space facing instead of raw local-space facing');
assert.ok(faceCue.distanceTo(new Vector3(...trackActor.facing).normalize()) > 1e-3, 'and the two facings differ at this time, so the check can tell');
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
