import {Quaternion, Vector3} from './lib/three.core.js';

const RELEASE_MS = 110;
const TRACKING_GRACE_MS = 350;
const TURN_TIME_MS = 85;

// One pending piece. Input ownership changes without replacing its geometry or pose.
export function createHandProposal(initial, {canPark = () => true} = {}) {
  let pose = structuredClone(initial);
  let accepted = pose;
  const history = [];
  const open = new Map();
  let pointer = false;
  let held = null;
  let armed = null;
  let nominated = false;

  const pending = () => pose.width !== accepted.width ||
    pose.position.some((value, i) => value !== accepted.position[i]) ||
    pose.rotation.some((value, i) => value !== accepted.rotation[i]);
  const read = () => ({
    mode: pointer ? 'pointer' : held ? 'held' : 'parked',
    pose: structuredClone(pose),
    armed,
    holding: held?.side ?? null,
    waitingForHand: held?.missing ?? false,
    nominated,
    pending: pending(),
  });

  function park() {
    held = null;
    armed = null;
    open.clear();
  }

  function loseTracking() {
    const keepNomination = held.nominated;
    park();
    nominated = keepNomination;
  }

  function anchor(hand) {
    held.base = {point: hand.point.clone(), inverse: hand.frame.clone().invert(),
      position: pose.position, rotation: pose.rotation};
  }

  function advance(now) {
    if (!held) return;
    if (now - held.lastSeen >= TRACKING_GRACE_MS) {
      loseTracking();
      return;
    }
    const dt = now - held.lastTurn;
    held.lastTurn = now;
    if (!held.turn || dt <= 0) return;
    const current = new Quaternion().fromArray(pose.rotation);
    if (current.angleTo(held.turn) < .001) {
      pose = {...pose, rotation: held.turn.toArray()};
      held.turn = null;
    } else {
      const weight = 1 - Math.exp(-dt / TURN_TIME_MS);
      pose = {...pose, rotation: current.slerp(held.turn, weight).toArray()};
    }
  }

  function observe(hands, now = performance.now()) {
    if (pointer) return;
    if (held && now - held.lastSeen >= TRACKING_GRACE_MS) loseTracking();
    if (held) {
      const hand = hands.find(h => h.side === held.side);
      if (!hand) {
        held.missing = true;
        held.base = held.turn = held.openedAt = null;
        return;
      }
      held.lastSeen = now;
      held.missing = false;
      if (hand.gap >= .7) {
        held.openedAt ??= now;
        held.base = held.turn = null;
        if (now - held.openedAt >= RELEASE_MS) park();
        return;
      }
      held.openedAt = null;
      if (!held.base) {
        anchor(hand);
        return;
      }
      const base = held.base;
      const movement = hand.point.clone().sub(base.point);
      const position = new Vector3().fromArray(base.position).add(movement).toArray();
      const moved = position.some((value, i) => value !== pose.position[i]);
      // A hand carry must leave a piece that can still be picked up in this view.
      if (moved && !canPark({...pose, position})) {
        base.point.copy(hand.point);
        base.position = pose.position;
      } else if (moved) {
        pose = {...pose, position};
      }
      // Extract the twist around world up; ease between tracked angles on the render clock.
      const delta = hand.frame.clone().multiply(base.inverse);
      const twist = new Quaternion(0, delta.y, 0, delta.w);
      if (twist.lengthSq() > 1e-8) {
        held.turn = twist.normalize().multiply(new Quaternion().fromArray(base.rotation)).normalize();
      }
      return;
    }

    for (const [side, seenAt] of open) {
      if (now - seenAt >= TRACKING_GRACE_MS) open.delete(side);
    }
    armed = null;
    for (const hand of hands) {
      const eligible = hand.eligible || nominated;
      if (!eligible) {
        open.delete(hand.side);
        continue;
      }
      if (hand.gap < .7 && !open.has(hand.side)) continue;
      open.set(hand.side, now);
      armed ??= hand.side;
      if (hand.gap > .42) continue;
      held = {side: hand.side, nominated, base: null, turn: null, openedAt: null,
        missing: false, lastSeen: now, lastTurn: now};
      anchor(hand);
      armed = null;
      nominated = false;
      open.clear();
      return;
    }
  }

  return {
    read, observe, advance,
    suspend(now = performance.now()) {
      armed = null;
      open.clear();
      if (held) {
        held.base = held.turn = held.openedAt = null;
        held.lastSeen = held.lastTurn = now;
      }
    },
    beginPointer() {
      park();
      nominated = false;
      pointer = true;
    },
    refine(change) {
      if (!pointer) return;
      pose = {...pose, ...structuredClone(change)};
    },
    endPointer() {pointer = false;},
    nominate() {nominated = true;},
    accept() {
      if (pending()) history.push(accepted);
      accepted = pose;
      pointer = false;
      nominated = false;
      park();
    },
    back() {
      if (!pending() && history.length) accepted = history.pop();
      pose = accepted;
      pointer = false;
      nominated = false;
      park();
    },
  };
}
