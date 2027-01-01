import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_DECISION_MOTION_PLAN, sampleMotionPlan } from '../src/motion-core.js';
import { makeMotionDecisionVisual, motionDecisionState, setMotionDecisionState, updateMotionDecisionFrame } from '../src/page/motion-panel.mjs';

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
assert.match(index, /DEFAULT_DECISION_MOTION_PLAN/, 'browser imports the authored decision phrase plan');
assert.match(index, /buildMotionDecisionComparison/, 'browser imports the comparison builder');
// One frame of the phrase-decision route is run from the Motion tab's module, on a state like the one the page builds.
globalThis.document = { getElementById: () => null };
globalThis.window = globalThis;
const plan = DEFAULT_DECISION_MOTION_PLAN, phraseTime = plan.duration * 0.6;
const visual = makeMotionDecisionVisual({ id: 'phrased', label: 'Phrased', color: '#f0b184', origin: [1.05, 0, 0.5], plan });
setMotionDecisionState({ active: true, comparison: { duration: plan.duration }, actorVisuals: [visual], startedAt: 10, frameCount: 0, maxEffort: 0, lastActors: [] });
assert.equal(updateMotionDecisionFrame(10 + phraseTime), true, 'the active phrase-decision route draws a frame');
const planSample = sampleMotionPlan(plan, phraseTime), [phraseActor] = motionDecisionState.lastActors;
[1.05, 0.2, 0.5].forEach((offset, axis) => assert.ok(Math.abs(phraseActor.root[axis] - (planSample.root[axis] + offset)) < 2e-5, 'browser samples phrase plans directly'));
assert.deepEqual([phraseActor.phase, phraseActor.planId, motionDecisionState.frameCount], [planSample.phase, plan.id, 1], 'and reports the phase and plan it drew');
assert.match(index, /kaminos_motion_phrase/, 'URL route can enable the phrase-decision scene');
assert.match(index, /createMotionDecisionComparisonScene/, 'browser route creates a naive-vs-phrased comparison scene');
assert.match(index, /updateMotionDecisionFrame/, 'render loop advances phrase-decision actors');
assert.match(index, /window\.kaminosMotionDecisionDebugState/, 'browser witnesses can inspect phrase-decision state');
assert.match(index, /motionDecisionActive/, 'render loop keeps rendering while the phrase-decision route is active');
