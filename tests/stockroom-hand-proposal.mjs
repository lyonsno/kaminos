// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Quaternion, Vector3} from '../lib/three.core.js';
import {createHandProposal} from '../stockroom-hand-proposal.mjs';

const initial = {position: [0, 1, 0], rotation: [0, 0, 0, 1], width: .6};
function hand({side = 'left', eligible = true, closed = false, x = 0, yaw = 0} = {}) {
  return {side, eligible, gap: closed ? .2 : .9, point: new Vector3(x, 1, 0),
    frame: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw)};
}

test('hand initiates, pointer refines the parked proposal, and hand regrips without a jump', () => {
  const p = createHandProposal(initial);
  p.observe([hand({closed: true})]);
  assert.equal(p.read().mode, 'parked', 'arrival already closed cannot take up the piece');
  p.observe([hand()], 0);
  assert.equal(p.read().armed, 'left');
  p.observe([hand({closed: true})], 50);
  assert.equal(p.read().mode, 'held');
  p.observe([hand({closed: true, eligible: false, x: 2, yaw: .5})], 100);
  p.advance(220);
  assert.equal(p.read().pose.position[0], 2);
  assert.ok(p.read().pose.rotation[1] > .2);
  p.observe([hand({x: 2})], 230);
  p.observe([hand({x: 2})], 350);
  assert.equal(p.read().mode, 'parked');
  p.beginPointer();
  p.refine({width: .85});
  p.endPointer();
  const refined = p.read().pose;
  p.observe([hand({x: 4, yaw: -.8})]);
  p.observe([hand({closed: true, x: 4, yaw: -.8})]);
  assert.deepEqual(p.read().pose, refined);
  p.observe([hand({closed: true, x: 5, yaw: -.8})]);
  assert.deepEqual(p.read().pose.position, [3, 1, 0]);
  assert.equal(p.read().pose.width, .85);
});

test('loss requires a fresh open/close, navigation rebases, and another hand cannot steal a grasp', () => {
  const p = createHandProposal(initial);
  p.observe([hand()]);
  p.observe([hand({closed: true})]);
  p.observe([hand({side: 'right', closed: true, x: 90}), hand({closed: true, x: 1})]);
  p.suspend();
  p.observe([hand({closed: true, x: 10})]);
  assert.deepEqual(p.read().pose.position, [1, 1, 0]);
  p.observe([hand({closed: true, x: 11})]);
  assert.deepEqual(p.read().pose.position, [2, 1, 0]);
  const missingAt = performance.now();
  p.observe([], missingAt);
  p.advance(missingAt + 351);
  assert.equal(p.read().mode, 'parked');
  p.observe([hand({closed: true, x: 99})]);
  assert.equal(p.read().mode, 'parked');
  assert.deepEqual(p.read().pose.position, [2, 1, 0]);
});

test('the pointer deliberately takes over and can accept or back out', () => {
  const p = createHandProposal(initial);
  p.observe([hand()]);
  p.observe([hand({closed: true})]);
  p.beginPointer();
  p.refine({position: [2, 1, 1], width: .9});
  p.observe([hand({closed: true, x: 30})]);
  assert.equal(p.read().mode, 'pointer');
  assert.deepEqual(p.read().pose.position, [2, 1, 1]);
  p.endPointer();
  p.accept();
  p.beginPointer();
  p.refine({width: .4});
  p.endPointer();
  p.back();
  assert.equal(p.read().pose.width, .9);
  p.back();
  assert.deepEqual(p.read().pose, initial);
});

test('nomination is explicit and is consumed by the next grasp', () => {
  const p = createHandProposal(initial);
  p.observe([hand({eligible: false})]);
  p.observe([hand({eligible: false, closed: true})]);
  assert.equal(p.read().mode, 'parked');
  p.nominate();
  p.observe([hand({eligible: false})]);
  p.observe([hand({eligible: false, closed: true})]);
  assert.equal(p.read().mode, 'held');
  assert.equal(p.read().nominated, false);
});

test('turning preserves the working plane even when an oblique palm frame tilts', () => {
  const p = createHandProposal(initial);
  p.observe([hand()]);
  p.observe([hand({closed: true})]);
  const angled = hand({closed: true, yaw: .55});
  angled.frame.premultiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), .62));
  const now = performance.now();
  p.observe([angled], now);
  p.advance(now + 150);
  const {rotation, position} = p.read().pose;
  assert.equal(position[1], 1);
  assert.equal(rotation[0], 0);
  assert.equal(rotation[2], 0);
  assert.ok(rotation[1] > .2);
});

test('returning to the accepted dimensions does not add an undo step', () => {
  const p = createHandProposal(initial);
  p.beginPointer();
  p.refine({width: .8});
  p.endPointer();
  p.accept();
  p.beginPointer();
  p.refine({width: .95});
  p.refine({width: .8});
  p.endPointer();
  assert.equal(p.read().pending, false);
  p.accept();
  p.back();
  assert.deepEqual(p.read().pose, initial);
});

test('a missed hand or a brief apparent opening freezes the nominated piece and resumes without a jump', () => {
  const p = createHandProposal(initial);
  p.nominate();
  p.observe([hand({eligible: false})], 0);
  p.observe([hand({eligible: false, closed: true})], 60);
  p.observe([hand({closed: true, x: 1})], 120);
  const carried = p.read().pose;
  p.observe([], 180);
  assert.equal(p.read().mode, 'held');
  assert.deepEqual(p.read().pose, carried);
  p.observe([hand({closed: true, x: 9, yaw: 1})], 247);
  assert.deepEqual(p.read().pose, carried);
  p.observe([hand({x: 12})], 314);
  assert.equal(p.read().mode, 'held');
  p.observe([hand({closed: true, x: 10})], 381);
  assert.deepEqual(p.read().pose, carried);
  p.observe([hand({closed: true, x: 11})], 448);
  assert.equal(p.read().pose.position[0], 2);
  p.observe([], 515);
  p.advance(798);
  assert.equal(p.read().mode, 'parked');
  assert.equal(p.read().nominated, true);
  assert.equal(p.read().pose.position[0], 2);
  p.observe([hand({eligible: false, closed: true, x: 50})], 865);
  assert.equal(p.read().mode, 'parked');
});

test('palm turning eases through intermediate planar orientations and never drifts after park', () => {
  const p = createHandProposal(initial);
  p.observe([hand()], 0);
  p.observe([hand({closed: true})], 50);
  p.observe([hand({closed: true, yaw: 1})], 100);
  assert.deepEqual(p.read().pose.rotation, initial.rotation);
  p.advance(116);
  const first = p.read().pose.rotation;
  p.advance(170);
  const later = p.read().pose.rotation;
  assert.ok(0 < first[1] && first[1] < later[1] && later[1] < Math.sin(.5));
  assert.equal(later[0], 0);
  assert.equal(later[2], 0);
  p.observe([hand({yaw: 2})], 200);
  p.advance(220);
  assert.deepEqual(p.read().pose.rotation, later);
  p.observe([hand({yaw: 2})], 320);
  assert.equal(p.read().mode, 'parked');
  p.advance(700);
  assert.deepEqual(p.read().pose.rotation, later);
});

test('hand movement cannot park the piece beyond where it can be picked up', () => {
  const p = createHandProposal(initial, {canPark: ({position}) => position[0] <= 2});
  p.observe([hand()], 0);
  p.observe([hand({closed: true})], 60);
  p.observe([hand({closed: true, x: 1})], 120);
  p.observe([hand({closed: true, x: 50})], 180);
  assert.equal(p.read().pose.position[0], 1);
  p.observe([hand({closed: true, x: 49})], 240);
  assert.equal(p.read().pose.position[0], 0);
});

test('a brief missed detection between opening and pinching does not disarm a click nomination', () => {
  const p = createHandProposal(initial);
  p.nominate();
  p.observe([hand({eligible: false})], 0);
  p.observe([], 67);
  p.observe([hand({eligible: false, closed: true})], 134);
  assert.equal(p.read().mode, 'held');
});
