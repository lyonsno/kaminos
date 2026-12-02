import {Quaternion, Vector3} from './lib/three.core.js';

const RELEASE_MS = 110;
const TRACKING_GRACE_MS = 350;
const TURN_TIME_MS = 85;
const isOpen = hand => hand.fist ? hand.fist.reach >= .85 : hand.gap >= .7;
const isClosed = hand => hand.fist ? hand.fist.reach <= .38 : hand.gap <= .42;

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
    aim: open.get(armed)?.contact?.toArray() ?? null,
    grip: held?.gripLocal?.clone().applyQuaternion(new Quaternion().fromArray(pose.rotation))
      .add(new Vector3().fromArray(pose.position)).toArray() ?? null,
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
    if (held.gripLocal) held.palm = hand.point.clone();
  }

  function advance(now) {
    if (!held) return;
    if (now - held.lastSeen >= TRACKING_GRACE_MS) {
      loseTracking();
      return;
    }
    const dt = now - held.lastTurn;
    held.lastTurn = now;
    if (!held.base || dt <= 0) return;
    const palmMoved = held.palm && !held.palm.equals(held.base.point);
    if (!held.turn && !palmMoved) return;
    const current = new Quaternion().fromArray(pose.rotation);
    const settled = held.turn && current.angleTo(held.turn) < .001;
    const next = !held.turn ? current : settled ? held.turn
      : current.clone().slerp(held.turn, 1 - Math.exp(-dt / TURN_TIME_MS));
    const rotation = next.toArray();
    let position = pose.position;
    if (held.palm) {
      // Palm motion carries the grip, while yaw pivots around the point on
      // the wood. A distant projected palm must not become a long lever.
      const grip = held.gripLocal;
      const turnInPlace = new Vector3().fromArray(position)
        .add(grip.clone().applyQuaternion(current))
        .sub(grip.clone().applyQuaternion(next));
      const moved = turnInPlace.clone().add(held.palm).sub(held.base.point);
      moved.y = position[1];
      turnInPlace.y = position[1];
      held.base.point.copy(held.palm);
      const proposed = moved.toArray();
      const turned = turnInPlace.toArray();
      if (canPark({...pose, position: proposed, rotation})) position = proposed;
      else if (canPark({...pose, position: turned, rotation})) position = turned;
      else return;
    }
    if (settled) held.turn = null;
    pose = {...pose, position, rotation};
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
      if (Boolean(held.gripLocal) !== Boolean(hand.fist)) {
        loseTracking();
        return;
      }
      held.lastSeen = now;
      held.missing = false;
      if (isOpen(hand)) {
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
      if (held.palm) {
        held.palm.copy(hand.point);
      } else {
        const movement = hand.point.clone().sub(base.point);
        const position = new Vector3().fromArray(base.position).add(movement).toArray();
        const moved = position.some((value, i) => value !== pose.position[i]);
        if (moved && !canPark({...pose, position})) {
          base.point.copy(hand.point);
          base.position = pose.position;
        } else if (moved) {
          pose = {...pose, position};
        }
      }
      // Extract the twist around world up; ease between tracked angles on the render clock.
      const delta = hand.frame.clone().multiply(base.inverse);
      const twist = new Quaternion(0, delta.y, 0, delta.w);
      if (twist.lengthSq() > 1e-8) {
        held.turn = twist.normalize().multiply(new Quaternion().fromArray(base.rotation)).normalize();
      }
      return;
    }

    for (const [side, entry] of open) {
      if (now - entry.seenAt >= TRACKING_GRACE_MS) open.delete(side);
    }
    armed = null;
    for (const hand of hands) {
      const eligible = hand.eligible || nominated;
      if (!eligible && (!hand.fist || isOpen(hand))) {
        open.delete(hand.side);
        continue;
      }
      if (isOpen(hand)) {
        open.set(hand.side, {seenAt: now, fist: !!hand.fist, contact: hand.fist?.contact?.clone() ?? null});
      }
      const entry = open.get(hand.side);
      if (!entry || entry.fist !== Boolean(hand.fist)) continue;
      entry.seenAt = now;
      armed ??= hand.side;
      if (!isClosed(hand)) continue;
      const gripLocal = hand.fist
        ? (entry.contact ?? new Vector3().fromArray(pose.position)).clone()
          .sub(new Vector3().fromArray(pose.position))
          .applyQuaternion(new Quaternion().fromArray(pose.rotation).invert())
        : null;
      held = {side: hand.side, nominated, base: null, turn: null, openedAt: null,
        gripLocal, missing: false, lastSeen: now, lastTurn: now};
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
