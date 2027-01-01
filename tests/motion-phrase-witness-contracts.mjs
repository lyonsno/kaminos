import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_DECISION_MOTION_PLAN, buildMotionDecisionComparison, sampleMotionPlan } from '../src/motion-core.js';
import { createMotionDecisionComparisonScene, installMotionPanelWindowNames, updateMotionDecisionFrame } from '../src/page/motion-panel.mjs';
import { publishStage } from '../src/workbench-state/stage.mjs';
import { Scene } from '../lib/three.webgpu.js';

const root = new URL('..', import.meta.url).pathname;
const indexPath = join(root, 'index.html');
const witnessPath = join(root, 'tools/motion-witness.mjs');

assert.ok(existsSync(witnessPath), 'tools/motion-witness.mjs must remain the reusable motion witness');

const witness = readFileSync(witnessPath, 'utf8');
assert.match(witness, /kaminos_motion_phrase=1/, 'motion witness can target the phrase-decision route');
assert.match(witness, /buildMotionDecisionComparison/, 'motion witness builds deterministic decision-comparison filmstrip evidence');
assert.match(witness, /window\.kaminosMotionDecisionDebugState/, 'motion witness reads explicit phrase-decision browser state');
assert.match(witness, /decisionComparison/, 'motion witness report records decision-comparison metrics');
assert.match(witness, /anticipationDepth/, 'motion witness preserves anticipation evidence');
assert.match(witness, /overshootDistance/, 'motion witness preserves overshoot evidence');

const index = readFileSync(indexPath, 'utf8');
// The phrase-decision route is built by the Motion tab's module on a real scene, and one frame of it is drawn. Only the
// info bar is stood in for. With the route's clock started at zero, frame times are plan times.
const infoBar = {}, scene = new Scene();
globalThis.document = { getElementById: id => id === 'info-bar' ? infoBar : null };
globalThis.window = globalThis;
publishStage({ scene });
const plan = DEFAULT_DECISION_MOTION_PLAN, phraseTime = plan.duration * 0.6;
const route = createMotionDecisionComparisonScene();
assert.deepEqual(route.comparison, buildMotionDecisionComparison({ duration: plan.duration, fps: 12 }), 'browser compares the authored decision phrase plan through the comparison builder');
assert.deepEqual(scene.children.map(child => child.name), [route.root.name], 'and puts the comparison in the scene');
route.startedAt = 0;
assert.equal(updateMotionDecisionFrame(phraseTime), true, 'the active phrase-decision route draws a frame');
const planSample = sampleMotionPlan(plan, phraseTime), phraseActor = route.lastActors.find(actor => actor.id === route.comparison.phrased.actor.id);
[1.05, 0.2, 0].forEach((offset, axis) => assert.ok(Math.abs(phraseActor.root[axis] - (planSample.root[axis] + offset)) < 2e-5, 'browser samples phrase plans directly'));
assert.deepEqual([phraseActor.phase, phraseActor.planId, route.frameCount], [planSample.phase, plan.id, 2], 'and reports the phase and plan it drew');
assert.match(index, /kaminos_motion_phrase/, 'URL route can enable the phrase-decision scene');
assert.match(index, /createMotionDecisionComparisonScene/, 'browser route creates a naive-vs-phrased comparison scene');
assert.match(index, /updateMotionDecisionFrame/, 'render loop advances phrase-decision actors');
installMotionPanelWindowNames();
const debug = window.kaminosMotionDecisionDebugState();
assert.deepEqual([debug.active, debug.planId, debug.frameCount, debug.decisionComparison.phrased.metrics, debug.actors], [true, plan.id, 2, route.comparison.phrased.metrics, route.lastActors], 'browser witnesses can inspect phrase-decision state');
assert.match(index, /motionDecisionActive/, 'render loop keeps rendering while the phrase-decision route is active');
