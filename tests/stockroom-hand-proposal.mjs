// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Quaternion, Vector3} from '../lib/three.core.js';
import {createHandProposal} from '../stockroom-hand-proposal.mjs';
import {mobReconGrip} from '../stockroom-hand-grip.mjs';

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

function fist({reach = 1.1, eligible = true, x = 0, aimX = 0, yaw = 0} = {}) {
  const sample = hand({eligible, x, yaw});
  delete sample.gap;
  return {...sample, fist: {reach, contact: new Vector3(aimX, 1, 0)}};
}

test('an open retreat stays armed, and a fist picks up the last aimed contact without jumping', () => {
  const p = createHandProposal(initial);
  p.observe([fist({aimX: .25})], 0);
  p.observe([fist({x: 1.5, aimX: .25})], 70);
  assert.equal(p.read().mode, 'parked');
  assert.deepEqual(p.read().aim, [.25, 1, 0]);
  p.observe([fist({reach: .6, eligible: false, x: 1.5, aimX: 6})], 120);
  assert.equal(p.read().mode, 'parked');
  assert.deepEqual(p.read().aim, [.25, 1, 0]);
  p.observe([fist({reach: .2, eligible: false, x: 1.5, aimX: 6})], 180);
  assert.equal(p.read().mode, 'held');
  assert.deepEqual(p.read().pose, initial);
  assert.deepEqual(p.read().grip, [.25, 1, 0]);
});

test('aim moving away while open clears eligibility, and an arriving fist never picks up', () => {
  const p = createHandProposal(initial);
  p.observe([fist({reach: .2})], 0);
  assert.equal(p.read().mode, 'parked');
  p.observe([fist({aimX: .25})], 60);
  p.observe([fist({eligible: false, aimX: 2})], 120);
  p.observe([fist({reach: .2})], 180);
  assert.equal(p.read().mode, 'parked');
});

test('the latched fingertip grip moves with the palm and rotates with the board', () => {
  const p = createHandProposal(initial);
  p.observe([fist({aimX: .25, x: -.5})], 0);
  p.observe([fist({reach: .1, x: -.5})], 60);
  assert.deepEqual(p.read().grip, [.25, 1, 0]);
  p.observe([fist({reach: .32, aimX: 8, x: .5, yaw: Math.PI / 2})], 100);
  p.advance(250);
  const turn = p.read().pose.rotation;
  assert.ok(turn[1] > .5);
  assert.ok(new Vector3().fromArray(p.read().grip).distanceTo(new Vector3(1.25, 1, 0)) < 1e-9);
  p.observe([fist({reach: .3, x: .5, yaw: Math.PI})], 270);
  p.advance(350);
  assert.ok(p.read().pose.rotation[1] > turn[1]);
  assert.ok(new Vector3().fromArray(p.read().grip).distanceTo(new Vector3(1.25, 1, 0)) < 1e-9,
    'a stationary wrist turn must leave the grabbed spot in place');
});

test('crop landmarks target the five digits, and rigid camera retreat cannot contract the mesh', () => {
  const cropUV = new Float32Array(42).fill(.5);
  for (const i of [4, 8, 12, 16, 20]) {
    cropUV[2 * i] = .75;
    cropUV[2 * i + 1] = .25;
  }
  const verticesMeters = new Float32Array(2334);
  for (const i of [333, 444, 555, 672]) verticesMeters[3 * i + 1] = -1.25;
  const hand = {cropUV, cropBox: [200, 100, 600, 500], verticesMeters};
  const palm = {width: 1, quaternion: new Quaternion()};
  const before = mobReconGrip(hand, palm, [1000, 800]);
  assert.deepEqual(before.aim.toArray(), [0, .5]);
  assert.deepEqual(before.palm.toArray(), [1 - 800 / 1000, .25]);
  for (let i = 2; i < verticesMeters.length; i += 3) verticesMeters[i] += 4;
  const retreat = mobReconGrip(hand, palm, [1000, 800]);
  assert.equal(retreat.reach, before.reach);
  for (const i of [333, 444, 555, 672]) verticesMeters[3 * i + 1] = -.25;
  assert.equal(mobReconGrip(hand, palm, [1000, 800]).reach, .25);
});

test('a different model cannot close an earlier open gesture or move a held fist', () => {
  const p = createHandProposal(initial);
  p.observe([hand()], 0);
  p.observe([fist({reach: .2})], 60);
  assert.equal(p.read().mode, 'parked');
  p.observe([fist()], 120);
  p.observe([fist({reach: .2})], 180);
  assert.equal(p.read().mode, 'held');
  p.observe([hand({closed: true, x: 80, yaw: 1})], 240);
  p.advance(290);
  assert.equal(p.read().mode, 'parked');
  assert.deepEqual(p.read().pose, initial);
});
