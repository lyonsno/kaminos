import { Vector3, Quaternion, Euler, Matrix4 } from '../lib/three.core.js';
import { scenePoseEuler } from './scene-object-state.mjs';

const clone = value => structuredClone(value);

// Replay still owns the two stacks until it moves the entry. An owner can
// release its scene objects now and retire their history at the first idle
// notification, without waiting on another owner's async edit.
export function whenSceneHistoryAvailable(edits, release) {
  const busy = () => edits.state().replaying || edits.isSettling?.();
  if (!busy()) return release();
  const stop = edits.subscribe(() => {
    if (busy()) return;
    stop();
    release();
  });
}

export function checkedPose(pose) {
  const result = {};
  for (const key of ['position', 'rotation', 'scale']) {
    if (!Array.isArray(pose?.[key]) || pose[key].length !== 3 || !pose[key].every(Number.isFinite)) {
      throw new Error(`Pose ${key} requires three finite numbers`);
    }
    result[key] = [...pose[key]];
  }
  return result;
}

// A placement inside an insertion contributes its final pose to that edit.
// Release the gesture before the owner updates selection or removes a copy.
export function settleScenePlacement(edits, commit, complete, release) {
  let accepted = false;
  try {
    if (commit) {
      edits.commit({record: !complete});
      accepted = true;
    }
  } finally {
    if (!accepted) edits.cancel();
    release();
    complete?.({commit: accepted});
  }
}

export function createSceneEdits({ read, write, changed = () => {}, settled = () => {},
  captureContext = () => null, admit = () => {}, history = () => null }) {
  let active = null;
  let past = [];
  let future = [];
  let replaying = false;
  let settling = null;
  const targets = new Map();
  const captureHistory=(id,value)=>clone(history(id)?.capture(clone(value))??value);
  const restoreHistory=(id,value)=>clone(history(id)?.restore(clone(value))??value);
  const listeners = new Set();
  const check = (id, value) => {
    const target = targets.get(id);
    if (target?.check) return target.check(clone(value));
    if (value == null && target?.allowMissing) return value;
    return checkedPose(value);
  };
  const put = (id, value) => targets.has(id) ? targets.get(id).write(clone(value)) : write(id, value);
  const state = () => ({ active: active ? clone(active) : null, undoCount: past.length, redoCount: future.length, replaying });
  const hasHistoryEntry = id => past.some(entry => entry.id === id) || future.some(entry => entry.id === id);
  const waitForReplay = () => {
    if (!replaying) return Promise.resolve();
    return new Promise(resolve => {
      let unsubscribe = () => {};
      unsubscribe = subscribe(current => {
        if (current.replaying) return;
        unsubscribe();
        resolve();
      });
    });
  };
  const assertAvailable = () => {
    if (replaying) throw new Error('Wait for the current scene history action to finish');
    if (settling && active !== settling) throw new Error('Wait for the cancelled scene operation to settle');
  };
  const get = (id, replayValue = null) => {
    const target=targets.get(id);
    const pose = target ? replayValue!==null&&target.readForReplay ? target.readForReplay(clone(replayValue)) : target.read() : read(id);
    if (pose == null && !targets.get(id)?.allowMissing) throw new Error(`Scene object "${id}" was not found`);
    return check(id, pose);
  };
  const notify = () => {
    changed(state());
    for (const listener of listeners) listener(state());
  };
  const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };

  function begin(id, label = 'Transform') {
    admit();
    assertAvailable();
    if (active) throw new Error('A scene edit is already active');
    const before=get(id);
    active = { id, label, before, historyBefore:captureHistory(id,before), beforeContext: clone(captureContext(id)) };
    notify();
    return state();
  }

  function preview(patch) {
    admit(active?.id);
    assertAvailable();
    if (!active) throw new Error('No scene edit is active');
    const pose = check(active.id, { ...get(active.id), ...patch });
    // Absolute previews share the gesture's original coordinates. Some live
    // roots update their presentation between two inputs of that gesture.
    const owner = history(active.id);
    put(active.id, owner?.preview ? check(active.id, owner.preview(pose, active.historyBefore, patch)) : pose);
    notify();
    return clone(pose);
  }

  function commit({record = true} = {}) {
    if (!active) return false;
    if (active === settling) throw new Error('Wait for the scene operation to settle');
    admit(active.id);
    assertAvailable();
    const after = get(active.id);
    const entry = { ...active, after, historyAfter:captureHistory(active.id,after) };
    const same = history(entry.id)?.same?.(entry.historyBefore,entry.historyAfter)
      ?? (JSON.stringify(entry.historyBefore) === JSON.stringify(entry.historyAfter));
    if (!same) {
      settled({ operation: 'commit', id: entry.id, before: clone(entry.before), after: clone(after),
        beforeContext: clone(entry.beforeContext) });
      entry.afterContext = clone(captureContext(entry.id));
      if (record) {
        past.push(entry);
        future = [];
      }
    }
    active = null;
    notify();
    return true;
  }

  function cancel() {
    if (!active) return false;
    assertAvailable();
    // Live control handlers can leave a value that commit cannot validate.
    // Restore the accepted history without admitting that rejected value again.
    put(active.id, restoreHistory(active.id,active.historyBefore??active.before));
    active = null;
    notify();
    return true;
  }

  function apply(id, patch, label = 'Transform') {
    admit();
    assertAvailable();
    if (active) throw new Error('Finish the active scene edit first');
    const pose = check(id, { ...get(id), ...patch });
    begin(id, label);
    preview(pose);
    commit();
    return clone(pose);
  }

  // Async construction commits only after its live consumer has settled.
  // Undo may cancel it; the cancelled operation retains no completed entry.
  async function applySettled(id, patch, label = 'Change') {
    admit();assertAvailable();
    if(active)throw new Error('Finish the active scene edit first');
    const pose=check(id,{...get(id),...patch});
    begin(id,label);
    const operation=active;settling=operation;
    try {
      const pending=put(id,pose);notify();await pending;
      if(active!==operation)throw new Error('Scene operation was cancelled during settlement');
      settling=null;commit();return clone(pose);
    } catch(error) {
      if(active===operation) {
        await put(id,clone(operation.before));active=null;
      }
      throw error;
    } finally {
      if(settling===operation)settling=null;
      notify();
    }
  }

  function replay(from, to, key) {
    admit();
    assertAvailable();
    if(active===settling && active && key==='before')return cancel();
    if (active) throw new Error('Finish the active scene edit first');
    const entry = from.at(-1);
    if (!entry) return false;
    const previous = get(entry.id,entry[key]);
    const next=restoreHistory(entry.id,entry[key==='before'?'historyBefore':'historyAfter']??entry[key]);
    const result = put(entry.id, next);
    const finish = () => {
      try {
        settled({ operation: key === 'before' ? 'undo' : 'redo', id: entry.id,
          before: clone(previous), after: clone(next),
          beforeContext: clone(entry[key === 'before' ? 'afterContext' : 'beforeContext']),
          afterContext: clone(entry[`${key}Context`]) });
      } catch (error) {
        const rollback = put(entry.id, previous);
        if (rollback && typeof rollback.then === 'function') {
          return Promise.resolve(rollback).then(() => { throw error; });
        }
        throw error;
      }
      from.pop();
      to.push(entry);
      return true;
    };
    if (!result || typeof result.then !== 'function') {
      finish();
      notify();
      return true;
    }
    replaying = true;
    notify();
    return Promise.resolve(result)
      .then(finish, async error => {
        // A foreground writer can finish the authored change and then fail
        // while drawing/acknowledging it. Keep chronology with the applied
        // state; the caller still receives that presentation failure.
        if (error.mutationApplied === true) await finish();
        throw error;
      })
      .finally(() => {
        replaying = false;
        notify();
      });
  }

  function recordApplied(id, before, after, label = 'Change') {
    assertCanRecordApplied(id, 'record');
    const checkedBefore = check(id, before);
    const checkedAfter = check(id, after);
    if (JSON.stringify(get(id)) !== JSON.stringify(checkedAfter)) {
      throw new Error(`Applied scene edit "${label}" does not match target "${id}"`);
    }
    if (JSON.stringify(checkedBefore) === JSON.stringify(checkedAfter)) return false;
    past.push({ id, label, before: checkedBefore, after: checkedAfter,historyBefore:captureHistory(id,checkedBefore),historyAfter:captureHistory(id,checkedAfter),
      beforeContext: null, afterContext: clone(captureContext(id)) });
    future = [];
    notify();
    return true;
  }

  function recordAppliedWhenAvailable(id, before, after, label = 'Change') {
    if (!replaying) return recordApplied(id, before, after, label);
    return waitForReplay().then(() => recordApplied(id, before, after, label));
  }

  function assertCanRecordApplied(id, phase = 'preflight') {
    admit(id, phase);
    assertAvailable();
    if (active?.id === id) throw new Error('Finish the active edit on this target first');
    if (!targets.has(id)) throw new Error(`Scene edit target "${id}" is not registered`);
  }

  function discard(predicate, { preserveUnrelatedActive = false } = {}) {
    assertAvailable();
    if (typeof predicate !== 'function') throw new Error('History discard requires an entry predicate');
    if (active && (!preserveUnrelatedActive || predicate(clone(active)))) cancel();
    return reviseHistory(entry => predicate(entry) ? null : entry);
  }

  // Keep the two stacks in sync even if revising a snapshot fails.
  function reviseHistory(project) {
    assertAvailable();
    // Start each side at the current state. A replacement can then follow
    // the same sequence of frames that Undo and Redo will visit.
    const revise = (stack, step) => stack.slice().reverse()
      .map(entry => project(clone(entry), step)).filter(Boolean).reverse();
    const undo = revise(past, 'before'), redo = revise(future, 'after');
    past = undo;
    future = redo;
    notify();
    return state();
  }

  function unregister(id) {
    assertAvailable();
    if (active?.id === id || past.some(entry => entry.id === id) || future.some(entry => entry.id === id)) {
      throw new Error(`Scene edit target "${id}" is still retained by scene history`);
    }
    return targets.delete(id);
  }

  return {
    begin, preview, commit, cancel, apply, applySettled, state, isSettling:()=>Boolean(settling), waitForReplay, hasHistoryEntry, subscribe,
    // Only single-member controls can opt in to surviving a peer's disposal.
    activeOwnerId: () => targets.get(active?.id)?.ownerId ?? null,
    // Owners that retain live references must follow the same change as
    // their snapshots, without recording a new edit or consuming Redo.
    retireMember(id, retarget) {
      for (const target of targets.values()) target.retireMember?.(id, retarget);
    },
    register(id, target) {
      if (!id.startsWith('@') || targets.has(id)) throw new Error('Duplicate or invalid edit target');
      if (!target || typeof target.read !== 'function' || typeof target.write !== 'function') {
        throw new Error('Scene edit targets require read and write functions');
      }
      targets.set(id, target);
    },
    undo: () => replay(past, future, 'before'),
    redo: () => replay(future, past, 'after'),
    recordApplied, recordAppliedWhenAvailable,
    assertCanRecordApplied,
    discard, reviseHistory,
    unregister,
    clear() { assertAvailable(); if (active) cancel(); past = []; future = []; notify(); },
  };
}

export function axisVector(axis, frame = 'world', frameRotation = [0, 0, 0]) {
  const vector = new Vector3(...({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[axis] || [0, 0, 1]));
  if (frame === 'local') vector.applyQuaternion(new Quaternion().setFromEuler(new Euler(...frameRotation)));
  return vector;
}

export function transformPose(base, {
  operation, axis = null, plane = false, frame = 'world', frameRotation = base.rotation,
  amount = 0, delta = [0, 0, 0], viewAxis = [0, 0, 1], snap = 0,
}) {
  const pose = checkedPose(base);
  if (!Number.isFinite(amount)) throw new Error('Transform amount must be finite');
  if (snap) amount = Math.round(amount / snap) * snap;
  // Axis choice and a return to neutral must also keep authored windings.
  if ((operation === 'rotate' && amount === 0) || (operation === 'scale' && amount === 1)) return pose;
  const direction = axisVector(axis, frame, frameRotation);
  if (operation === 'translate') {
    let move = new Vector3(...delta);
    if (axis && !plane) move = direction.multiplyScalar(amount);
    else if (axis && plane) move.addScaledVector(direction, -move.dot(direction));
    if (snap && (!axis || plane)) {
      const rotation = new Quaternion().setFromEuler(new Euler(...frameRotation));
      if (frame === 'local') move.applyQuaternion(rotation.clone().invert());
      move.set(...move.toArray().map(value => Math.round(value / snap) * snap));
      if (axis && plane) move[axis] = 0;
      if (frame === 'local') move.applyQuaternion(rotation);
    }
    pose.position = new Vector3(...base.position).add(move).toArray();
  } else if (operation === 'rotate') {
    const around = axis ? direction : new Vector3(...viewAxis).normalize();
    const rotation = new Quaternion().setFromAxisAngle(around, amount)
      .multiply(new Quaternion().setFromEuler(new Euler(...base.rotation)));
    const euler = scenePoseEuler(rotation);
    pose.rotation = [euler.x, euler.y, euler.z];
  } else if (operation === 'scale') {
    const index = { x: 0, y: 1, z: 2 }[axis];
    const factors=[0,1,2].map(i=>!axis||(plane?i!==index:i===index)?amount:1);
    // Matching axes need no decomposition. A zero scale is a legitimate input
    // for the target's own clamp; decomposing its singular matrix invents shear.
    const scaleFrameRotation=frame==='world'?[0,0,0]:frameRotation;
    if(axis&&JSON.stringify(scaleFrameRotation)!==JSON.stringify(base.rotation)){
      const basis=new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromEuler(new Euler(...(frame==='local'?frameRotation:[0,0,0]))));
      const target=basis.clone().multiply(new Matrix4().makeScale(...factors)).multiply(basis.clone().invert()).multiply(new Matrix4().compose(new Vector3(),new Quaternion().setFromEuler(new Euler(...base.rotation)),new Vector3(...base.scale)));
      const position=new Vector3(),rotation=new Quaternion(),scale=new Vector3();target.decompose(position,rotation,scale);
      const reconstructed=new Matrix4().compose(position,rotation,scale),extent=Math.max(1,...target.elements.map(Math.abs));
      if(![...rotation.toArray(),...scale.toArray()].every(Number.isFinite)||target.elements.some((v,i)=>Math.abs(v-reconstructed.elements[i])>1e-7*extent))throw Error('This World-axis scale introduces shear; use Local axes or uniform scale');
      const euler=scenePoseEuler(rotation);pose.rotation=[euler.x,euler.y,euler.z];pose.scale=scale.toArray();
    }else pose.scale=base.scale.map((value,i)=>value*factors[i]);
  } else {
    throw new Error(`Unknown transform operation: ${operation}`);
  }
  return checkedPose(pose);
}
