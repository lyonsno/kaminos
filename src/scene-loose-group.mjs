import { GROUP_TYPE, checkedGroupPose, identityGroupPose } from './scene-group.mjs';
import { checkedSelection, survivingSelection } from './scene-selection.mjs';

export const LOOSE_GROUP_TARGET = '@scene-loose-group';

export function isLooseObjectSelection(scene, ids = scene?.selection?.ids) {
  if (!scene || typeof scene.find !== 'function' || !Array.isArray(ids)) return false;
  if (ids.some(id => typeof id !== 'string' || !id)) return false;
  const candidates = [...new Set(ids)];
  if (!candidates.length) return false;
  return candidates.every(id => {
    const entry = scene.find(id);
    return Boolean(entry && !entry.groupId);
  });
}

export function looseGroupPivotPose(ids, readPosition) {
  const members = Array.isArray(ids) ? [...new Set(ids)] : [];
  const position = [0, 0, 0];
  if (members.length) {
    for (const id of members) {
      const point = readPosition(id);
      if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
        throw new Error(`Loose group member "${id}" requires a finite 3D position`);
      }
      position[0] += point[0];
      position[1] += point[1];
      position[2] += point[2];
    }
    position[0] /= members.length;
    position[1] /= members.length;
    position[2] /= members.length;
  }
  return checkedGroupPose({ ...identityGroupPose(), position });
}

export function sceneGroupPivotPose(scene, ids) {
  const present = Array.isArray(ids) ? ids.filter(id => scene?.find(id)) : [];
  return looseGroupPivotPose(present, id => scene.find(id).object.position.toArray());
}

export function planLooseObjectGroup({
  scene,
  ids = scene?.selection?.ids,
  selection = scene?.selection,
  groups = scene?.groups ?? [],
  id = `group:${crypto.randomUUID()}`,
  label = 'Group',
  createdAt = new Date().toISOString(),
  readPosition = memberId => scene?.find(memberId)?.object?.position?.toArray(),
} = {}) {
  if (!isLooseObjectSelection(scene, ids)) {
    throw new Error('Choose ungrouped objects first');
  }
  const memberIds = [...new Set(ids)];
  const groupId = String(id || '').trim();
  if (!groupId || scene.groups?.some(existing => existing.id === groupId)) {
    throw new Error('Loose object group requires a unique group ID');
  }
  const currentSelection = checkedSelection(selection?.ids ?? [], selection?.activeId ?? null);
  const cleanLabel = String(label ?? '').trim() || 'Group';
  const group = {
    id: groupId,
    type: GROUP_TYPE,
    label: cleanLabel,
    objectIds: memberIds,
    transform: looseGroupPivotPose(memberIds, readPosition),
    createdAt,
  };
  const selectedGroupId = `@group:${groupId}`;
  const priorGroups = structuredClone(groups);
  return {
    groupId,
    selectedGroupId,
    group,
    before: {
      groups: priorGroups,
      selection: currentSelection,
    },
    after: {
      groups: [...structuredClone(priorGroups), structuredClone(group)],
      selection: checkedSelection([selectedGroupId], selectedGroupId),
    },
  };
}

export function createLooseObjectGrouping({
  edits,
  scene,
  readGroups = () => structuredClone(scene.groups),
  checkGroups = groups => structuredClone(groups),
  readPosition,
  writeState,
  restoreState = prior => {
    scene.setGroups(prior.groups);
    const fields = ['flame-field', 'water-field'];
    const next = survivingSelection(prior.selection, scene.selectableIds(fields));
    scene.select(next.ids, next.activeId, fields);
  },
  runWrite = fn => fn(),
  target = LOOSE_GROUP_TARGET,
  historyLabel = 'Group objects',
}) {
  const snapshot = () => ({
    groups: readGroups(),
    selection: checkedSelection(scene.selection.ids, scene.selection.activeId),
  });
  let cancelingError = null;

  function attachRollbackFailure(targetError, restoreError) {
    if (targetError && typeof targetError === 'object' && restoreError && !targetError.rollbackError) {
      targetError.rollbackError = restoreError;
    }
  }

  function restoreSync(prior, ownerError = null) {
    try {
      restoreState(prior);
    } catch (canonicalError) {
      attachRollbackFailure(ownerError, canonicalError);
      return;
    }
    try {
      writeState(prior);
    } catch (presentationError) {
      attachRollbackFailure(ownerError, presentationError);
      try {
        restoreState(prior);
      } catch (canonicalRetryError) {
        attachRollbackFailure(ownerError, canonicalRetryError);
      }
    }
  }

  async function restoreAsync(prior, ownerError = null) {
    try {
      await restoreState(prior);
    } catch (canonicalError) {
      attachRollbackFailure(ownerError, canonicalError);
      return;
    }
    try {
      await writeState(prior);
    } catch (presentationError) {
      attachRollbackFailure(ownerError, presentationError);
      try {
        await restoreState(prior);
      } catch (canonicalRetryError) {
        attachRollbackFailure(ownerError, canonicalRetryError);
      }
    }
  }

  function atomicWrite(next) {
    if (cancelingError) {
      const ownerError = cancelingError;
      return runWrite(() => {
        restoreSync(next, ownerError);
      });
    }
    return runWrite(() => {
      const prior = snapshot();
      let result;
      try {
        result = writeState(next);
      } catch (error) {
        if (error?.mutationApplied !== true) {
          restoreSync(prior, error);
          if (error && typeof error === 'object' && !Object.hasOwn(error, 'mutationApplied')) {
            error.mutationApplied = false;
          }
        }
        throw error;
      }
      if (result && typeof result.then === 'function') {
        return result.catch(async error => {
          if (error?.mutationApplied !== true) {
            await restoreAsync(prior, error);
            if (error && typeof error === 'object' && !Object.hasOwn(error, 'mutationApplied')) {
              error.mutationApplied = false;
            }
          }
          throw error;
        });
      }
      return result;
    });
  }

  edits.register(target, {
    read: snapshot,
    check: value => ({
      groups: checkGroups(value.groups),
      selection: checkedSelection(value.selection?.ids, value.selection?.activeId),
    }),
    write: atomicWrite,
  });

  return Object.freeze({
    target,
    group(options = {}) {
      const plan = planLooseObjectGroup({
        scene,
        groups: readGroups(),
        ...(readPosition ? { readPosition } : {}),
        ...options,
      });
      const hadActive = Boolean(edits.state().active);
      try {
        edits.apply(target, plan.after, historyLabel);
      } catch (error) {
        if (!hadActive && edits.state().active?.id === target) {
          cancelingError = error;
          try {
            edits.cancel();
          } finally {
            cancelingError = null;
          }
        }
        throw error;
      }
      return plan;
    },
  });
}
