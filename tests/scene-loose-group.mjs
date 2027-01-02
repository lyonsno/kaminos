// kaminos-test: node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as THREE from '../lib/three.core.js';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import { createSceneSelectionHistory } from '../src/scene-selection.mjs';
import { createWorkingScene } from '../src/working-scene.mjs';
import { createSceneWorkerEditing } from '../src/scene-worker-editing.mjs';
import { mountSceneWorkerEditor } from '../src/scene-worker-editor-page.mjs';
import { moveGroupMembers } from '../src/scene-group.mjs';
import { applySceneObjectTransformState, sceneObjectTransformState } from '../src/scene-object-state.mjs';
import { composeSplatObjectPivotTransform } from '../src/page/splat-overlay.mjs';
import {
  LOOSE_GROUP_TARGET,
  createLooseObjectGrouping,
  isLooseObjectSelection,
  looseGroupPivotPose,
  planLooseObjectGroup,
  sceneGroupPivotPose,
} from '../src/scene-loose-group.mjs';

function makeObject(id, position = [0, 0, 0], label = id) {
  const object = new THREE.Group();
  object.position.fromArray(position);
  return {
    id,
    type: 'procedural-mesh',
    label,
    transform: { position: [...position], rotation: [0, 0, 0], scale: [1, 1, 1] },
    object,
  };
}

function buildEditorHarness() {
  const scene = createWorkingScene();
  const edits = createSceneEdits({ read: () => null, write: () => {} });
  const selectionHistory = createSceneSelectionHistory({
    scene,
    edits,
    fields: () => ['flame-field', 'water-field'],
    write: next => scene.select(next.ids, next.activeId, ['flame-field', 'water-field']),
  });
  let failWriteMode = null;
  const grouping = createLooseObjectGrouping({
    edits,
    scene,
    readGroups: () => structuredClone(scene.groups),
    checkGroups: groups => structuredClone(groups),
    writeState(value) {
      if (failWriteMode === 'before-mutate') {
        failWriteMode = null;
        throw new Error('simulated group write failure');
      }
      // Mirror ordinary-page multi-step publication (clearSelection -> setGroups -> select):
      scene.clearSelection();
      scene.setGroups(value.groups);
      if (failWriteMode === 'after-groups') {
        failWriteMode = null;
        throw new Error('simulated partial group write failure after setGroups');
      }
      scene.select(value.selection.ids, value.selection.activeId, ['flame-field', 'water-field']);
    },
  });
  return {
    scene,
    edits,
    selectionHistory,
    grouping,
    armWriteFailure(mode = 'before-mutate') {
      failWriteMode = mode;
    },
  };
}

test('scene-loose-group module stays pure and editor-agnostic', () => {
  const source = fs.readFileSync(new URL('../src/scene-loose-group.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /workbench-state\/stage\.mjs|\.\/page\/|\.\.\/page\/|\b(window|document)\b/);
  assert.equal(LOOSE_GROUP_TARGET, '@scene-loose-group');
});

test('Group -> Undo -> Redo preserves ordered selection, first-object-active member, recreated group ID, and @group selection', () => {
  // Ordering A: Add c1, Add c2, Shift-click c1 -> ids=['c2', 'c1'], activeId='c1'
  {
    const h = buildEditorHarness();
    h.scene.put(makeObject('c1', [-2, 1, 0], 'Cube 1'));
    h.scene.put(makeObject('c2', [4, 3, -2], 'Cube 2'));
    h.selectionHistory.set(['c2', 'c1'], 'c1');
    assert.equal(isLooseObjectSelection(h.scene), true);
    assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 0]);

    const created = h.grouping.group({ id: 'group-fixed-1', label: 'Pair' });
    assert.equal(created.groupId, 'group-fixed-1');
    assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [2, 0]);
    assert.deepEqual(h.scene.selection, { ids: ['@group:group-fixed-1'], activeId: '@group:group-fixed-1' });
    assert.equal(h.scene.activeGroupId, 'group-fixed-1');
    assert.equal(h.scene.activeObjectId, null);
    assert.deepEqual(h.scene.groups.map(g => ({ id: g.id, label: g.label, objectIds: [...g.objectIds], position: [...g.transform.position] })), [
      { id: 'group-fixed-1', label: 'Pair', objectIds: ['c2', 'c1'], position: [1, 2, -1] },
    ]);
    assert.equal(h.scene.find('c1').groupId, 'group-fixed-1');
    assert.equal(h.scene.find('c2').groupId, 'group-fixed-1');

    assert.equal(h.edits.undo(), true);
    assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 1]);
    assert.deepEqual(h.scene.groups, []);
    assert.equal(h.scene.find('c1').groupId, null);
    assert.equal(h.scene.find('c2').groupId, null);
    assert.deepEqual(h.scene.selection, { ids: ['c2', 'c1'], activeId: 'c1' });

    assert.equal(h.edits.redo(), true);
    assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [2, 0]);
    assert.equal(h.scene.groups[0].id, 'group-fixed-1');
    assert.deepEqual(h.scene.groups[0].objectIds, ['c2', 'c1']);
    assert.deepEqual(h.scene.selection, { ids: ['@group:group-fixed-1'], activeId: '@group:group-fixed-1' });
    assert.equal(h.scene.activeGroupId, 'group-fixed-1');
  }

  // Ordering B: First element of selection.ids is active (ids=['c1', 'c2'], activeId='c1', NOT ids.at(-1)!)
  {
    const h = buildEditorHarness();
    h.scene.put(makeObject('c1', [1, 0, 0], 'Cube 1'));
    h.scene.put(makeObject('c2', [2, 0, 0], 'Cube 2'));
    h.scene.put(makeObject('c3', [4, 0, 0], 'Cube 3'));
    // Verify exact 3-item mean (7 / 3) distinguishing single final division from repeated 1/3 addition:
    const threePose = looseGroupPivotPose(['c1', 'c2', 'c3'], id => h.scene.find(id).object.position.toArray());
    assert.equal(threePose.position[0], 7 / 3);
    assert.notEqual(threePose.position[0], 1 / 3 + 2 / 3 + 4 / 3);

    h.scene.select(['c1', 'c2'], 'c1');
    const created = h.grouping.group({ id: 'group-first-active' });
    assert.deepEqual(h.scene.selection, { ids: ['@group:group-first-active'], activeId: '@group:group-first-active' });
    assert.deepEqual(h.scene.groups[0].objectIds, ['c1', 'c2']);

    h.edits.undo();
    assert.deepEqual(h.scene.selection, { ids: ['c1', 'c2'], activeId: 'c1' }, 'Undo must not clobber first-element activeId to ids.at(-1)');

    h.edits.redo();
    assert.equal(h.scene.groups[0].id, created.groupId);
    assert.deepEqual(h.scene.selection, { ids: ['@group:group-first-active'], activeId: '@group:group-first-active' });
  }
});

test('intervening deliberate selection retires Redo, while non-mutating or refused picks preserve Redo and clear refusal', () => {
  const h = buildEditorHarness();
  h.scene.put(makeObject('c1', [0, 0, 0]));
  h.scene.put(makeObject('c2', [2, 0, 0]));
  h.selectionHistory.set(['c2', 'c1'], 'c1');
  const { groupId } = h.grouping.group({ id: 'group-intervene' });

  h.edits.undo();
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 1]);

  // Same-selection click does not consume Redo:
  h.selectionHistory.set(['c2', 'c1'], 'c1');
  assert.equal(h.edits.state().redoCount, 1);

  // Refused pick preserves Redo, and Redo clears the refused choice because selection changes to @group:
  h.selectionHistory.refuse();
  assert.equal(h.selectionHistory.refused, true);
  h.edits.redo();
  assert.equal(h.selectionHistory.refused, false);
  assert.deepEqual(h.scene.selection, { ids: [`@group:${groupId}`], activeId: `@group:${groupId}` });

  // Undo again, then make a deliberate intervening selection change to c2 alone -> retires Redo:
  h.edits.undo();
  assert.equal(h.edits.state().redoCount, 1);
  h.selectionHistory.set(['c2'], 'c2');
  assert.equal(h.edits.state().redoCount, 0);
  assert.deepEqual(h.scene.selection, { ids: ['c2'], activeId: 'c2' });
  h.edits.undo();
  assert.deepEqual(h.scene.selection, { ids: ['c2', 'c1'], activeId: 'c1' });
});

test('refuses non-loose targets and cancels active edit cleanly on writer failure', () => {
  const h = buildEditorHarness();
  h.scene.put(makeObject('c1', [0, 0, 0]));
  h.scene.put(makeObject('c2', [2, 0, 0]));

  // Empty selection refused:
  assert.equal(isLooseObjectSelection(h.scene), false);
  assert.throws(() => planLooseObjectGroup({ scene: h.scene }), /Choose ungrouped objects first/);

  // Field selection refused:
  h.scene.select(['flame-field'], 'flame-field', ['flame-field']);
  assert.equal(isLooseObjectSelection(h.scene), false);
  assert.throws(() => h.grouping.group(), /Choose ungrouped objects first/);

  // Writer failure cancels active transaction and leaves scene untouched:
  h.scene.select(['c1', 'c2'], 'c1');
  h.armWriteFailure();
  assert.throws(() => h.grouping.group({ id: 'group-fail' }), /simulated group write failure/);
  assert.equal(h.edits.state().active, null);
  assert.equal(h.edits.state().undoCount, 0);
  assert.deepEqual(h.scene.groups, []);
  assert.deepEqual(h.scene.selection, { ids: ['c1', 'c2'], activeId: 'c1' });

  // Subsequent group succeeds and grouping an already-grouped member is refused:
  h.grouping.group({ id: 'group-ok' });
  assert.equal(isLooseObjectSelection(h.scene), false);
  assert.equal(isLooseObjectSelection(h.scene, ['c1']), false);
  assert.throws(() => h.grouping.group(), /Choose ungrouped objects first/);
  assert.throws(() => h.grouping.group({ ids: ['c1'] }), /Choose ungrouped objects first/);
});

test('partial writer failures during initial Group, Undo, and Redo roll back topology, selection, and refused-choice state cleanly', () => {
  const h = buildEditorHarness();
  h.scene.put(makeObject('u1', [10, 0, 0], 'Unrelated'));
  h.scene.put(makeObject('c1', [-2, 0, 0], 'Cube 1'));
  h.scene.put(makeObject('c2', [4, 0, 0], 'Cube 2'));
  h.scene.setGroups([
    {
      id: 'g-existing',
      type: 'group',
      label: 'Existing',
      objectIds: ['u1'],
      transform: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      createdAt: '2027-01-02T00:00:00.000Z',
    },
  ]);
  h.selectionHistory.set(['c1', 'c2'], 'c1');
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 0]);

  // 1. Partial failure after setGroups during initial Group rolls back to [g-existing] and ['c1', 'c2'] active 'c1':
  h.armWriteFailure('after-groups');
  assert.throws(() => h.grouping.group({ id: 'group-partial-init' }), /partial group write failure/);
  assert.equal(h.edits.state().active, null);
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 0]);
  assert.deepEqual(h.scene.groups.map(g => g.id), ['g-existing']);
  assert.equal(h.scene.find('u1').groupId, 'g-existing');
  assert.equal(h.scene.find('c1').groupId, null);
  assert.equal(h.scene.find('c2').groupId, null);
  assert.deepEqual(h.scene.selection, { ids: ['c1', 'c2'], activeId: 'c1' });

  // Initial Group now succeeds:
  h.grouping.group({ id: 'group-replay' });
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [2, 0]);
  assert.deepEqual(h.scene.groups.map(g => g.id), ['g-existing', 'group-replay']);
  assert.deepEqual(h.scene.selection, { ids: ['@group:group-replay'], activeId: '@group:group-replay' });

  // 2. Partial failure during Undo restores [g-existing, group-replay], member groupIds, @group selection, history, and refused state:
  h.selectionHistory.refuse();
  assert.equal(h.selectionHistory.refused, true);
  h.armWriteFailure('after-groups');
  assert.throws(() => h.edits.undo(), /partial group write failure/);
  assert.equal(h.edits.state().active, null);
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [2, 0]);
  assert.deepEqual(h.scene.groups.map(g => g.id), ['g-existing', 'group-replay']);
  assert.equal(h.scene.find('u1').groupId, 'g-existing');
  assert.equal(h.scene.find('c1').groupId, 'group-replay');
  assert.equal(h.scene.find('c2').groupId, 'group-replay');
  assert.deepEqual(h.scene.selection, { ids: ['@group:group-replay'], activeId: '@group:group-replay' });
  assert.equal(h.selectionHistory.refused, true);

  // Retry Undo succeeds and clears refused choice because selection changed:
  assert.equal(h.edits.undo(), true);
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 1]);
  assert.deepEqual(h.scene.groups.map(g => g.id), ['g-existing']);
  assert.equal(h.scene.find('c1').groupId, null);
  assert.equal(h.scene.find('c2').groupId, null);
  assert.deepEqual(h.scene.selection, { ids: ['c1', 'c2'], activeId: 'c1' });
  assert.equal(h.selectionHistory.refused, false);

  // 3. Partial failure during Redo restores [g-existing], ungrouped members, ['c1', 'c2'] active 'c1', history, and refused state:
  h.selectionHistory.refuse();
  assert.equal(h.selectionHistory.refused, true);
  h.armWriteFailure('after-groups');
  assert.throws(() => h.edits.redo(), /partial group write failure/);
  assert.equal(h.edits.state().active, null);
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [1, 1]);
  assert.deepEqual(h.scene.groups.map(g => g.id), ['g-existing']);
  assert.equal(h.scene.find('u1').groupId, 'g-existing');
  assert.equal(h.scene.find('c1').groupId, null);
  assert.equal(h.scene.find('c2').groupId, null);
  assert.deepEqual(h.scene.selection, { ids: ['c1', 'c2'], activeId: 'c1' });
  assert.equal(h.selectionHistory.refused, true);

  // Retry Redo succeeds:
  assert.equal(h.edits.redo(), true);
  assert.deepEqual([h.edits.state().undoCount, h.edits.state().redoCount], [2, 0]);
  assert.deepEqual(h.scene.groups.map(g => g.id), ['g-existing', 'group-replay']);
  assert.equal(h.scene.find('c1').groupId, 'group-replay');
  assert.equal(h.scene.find('c2').groupId, 'group-replay');
  assert.deepEqual(h.scene.selection, { ids: ['@group:group-replay'], activeId: '@group:group-replay' });
  assert.equal(h.selectionHistory.refused, false);
});

test('corrected-splat live root pivot agrees with moveGroupMembers transform basis', () => {
  const h = buildEditorHarness();
  const splatPlacement = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const splatCorrection = { centroidOffset: [2, 0, 0] };
  const liveSplatPose = composeSplatObjectPivotTransform(splatPlacement, splatCorrection);
  const splatObject = new THREE.Group();
  applySceneObjectTransformState(splatObject, liveSplatPose);
  h.scene.put({
    id: 'splat-1',
    type: 'splat',
    label: 'Splat',
    sceneTransform: splatPlacement,
    splat: { correction: splatCorrection },
    object: splatObject,
  });
  h.scene.put(makeObject('mesh-1', [4, 0, 0], 'Mesh'));
  h.scene.select(['splat-1', 'mesh-1'], 'splat-1');

  const plan = h.grouping.group({ id: 'group-splat' });
  assert.deepEqual(plan.group.transform.position, [3, 0, 0]);
  assert.deepEqual(sceneGroupPivotPose(h.scene, ['splat-1', 'mesh-1', 'missing-id']).position, [3, 0, 0]);

  const members = {
    'splat-1': sceneObjectTransformState(h.scene.find('splat-1').object),
    'mesh-1': sceneObjectTransformState(h.scene.find('mesh-1').object),
  };
  const scaled = moveGroupMembers(plan.group.transform, { ...plan.group.transform, scale: [2, 2, 2] }, members);
  assert.equal(scaled['mesh-1'].position[0], 5);
  // Calculated intermediate member pose from moveGroupMembers (live splat root basis):
  assert.equal(scaled['splat-1'].position[0], 1);
});

test('persistent per-group presentation failure during Group, Undo, and Redo restores both unrelated groups, exact selection, null active edit, and original error', () => {
  const scene = createWorkingScene();
  const edits = createSceneEdits({ read: () => null, write: () => {} });
  const selectionHistory = createSceneSelectionHistory({
    scene,
    edits,
    fields: () => ['flame-field', 'water-field'],
    write: next => scene.select(next.ids, next.activeId, ['flame-field', 'water-field']),
  });
  scene.put(makeObject('u1', [10, 0, 0], 'Unrelated 1'));
  scene.put(makeObject('u2', [20, 0, 0], 'Unrelated 2'));
  scene.put(makeObject('a', [-2, 0, 0], 'Loose A'));
  scene.put(makeObject('b', [4, 0, 0], 'Loose B'));
  const existingGroups = [
    {
      id: 'existing',
      type: 'group',
      label: 'Existing',
      objectIds: ['u1'],
      transform: { position: [10, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      createdAt: '2027-01-02T00:00:00.000Z',
    },
    {
      id: 'second',
      type: 'group',
      label: 'Second',
      objectIds: ['u2'],
      transform: { position: [20, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      createdAt: '2027-01-02T00:00:01.000Z',
    },
  ];
  scene.setGroups(existingGroups);
  selectionHistory.set(['a', 'b'], 'a');

  let persistentOutlinerFault = false;
  let faultCalls = 0;
  function renderOutliner() {
    if (persistentOutlinerFault && scene.groups.length === 1 && scene.selection.ids.length === 0) {
      throw new Error(`persistent outliner fault #${++faultCalls}`);
    }
  }

  // Hostile ordinary-style incremental reconstructor that clears selection/groups and calls renderOutliner after each group:
  const grouping = createLooseObjectGrouping({
    edits,
    scene,
    readGroups: () => structuredClone(scene.groups),
    checkGroups: groups => structuredClone(groups),
    writeState(value) {
      scene.clearSelection();
      scene.setGroups([]);
      const built = [];
      for (const g of value.groups) {
        built.push(structuredClone(g));
        scene.setGroups(built);
        renderOutliner();
      }
      scene.select(value.selection.ids, value.selection.activeId, ['flame-field', 'water-field']);
      renderOutliner();
    },
  });

  // 1. Persistent fault throughout initial Group (and its rollback + cancel):
  selectionHistory.refuse();
  persistentOutlinerFault = true;
  faultCalls = 0;
  assert.throws(
    () => grouping.group({ id: 'g' }),
    err => err.message === 'persistent outliner fault #1' && err.mutationApplied === false && err.rollbackError?.message === 'persistent outliner fault #2',
  );
  assert.equal(edits.state().active, null, 'active edit must not stay stranded on @scene-loose-group');
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0]);
  assert.deepEqual(scene.groups.map(g => ({ id: g.id, objectIds: [...g.objectIds] })), [
    { id: 'existing', objectIds: ['u1'] },
    { id: 'second', objectIds: ['u2'] },
  ]);
  assert.equal(scene.find('u1').groupId, 'existing');
  assert.equal(scene.find('u2').groupId, 'second');
  assert.equal(scene.find('a').groupId, null);
  assert.equal(scene.find('b').groupId, null);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });
  assert.equal(selectionHistory.refused, true);

  // Disarm fault -> retry Group succeeds without 'Finish the current edit first':
  persistentOutlinerFault = false;
  grouping.group({ id: 'g' });
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [2, 0]);
  assert.deepEqual(scene.groups.map(g => g.id), ['existing', 'second', 'g']);
  assert.deepEqual(scene.selection, { ids: ['@group:g'], activeId: '@group:g' });

  // 2. Persistent fault throughout Undo:
  selectionHistory.refuse();
  persistentOutlinerFault = true;
  faultCalls = 0;
  assert.throws(
    () => edits.undo(),
    err => err.message === 'persistent outliner fault #1' && err.mutationApplied === false && err.rollbackError?.message === 'persistent outliner fault #2',
  );
  assert.equal(edits.state().active, null);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [2, 0]);
  assert.deepEqual(scene.groups.map(g => ({ id: g.id, objectIds: [...g.objectIds] })), [
    { id: 'existing', objectIds: ['u1'] },
    { id: 'second', objectIds: ['u2'] },
    { id: 'g', objectIds: ['a', 'b'] },
  ]);
  assert.equal(scene.find('u1').groupId, 'existing');
  assert.equal(scene.find('u2').groupId, 'second');
  assert.equal(scene.find('a').groupId, 'g');
  assert.equal(scene.find('b').groupId, 'g');
  assert.deepEqual(scene.selection, { ids: ['@group:g'], activeId: '@group:g' });
  assert.equal(selectionHistory.refused, true);

  // Disarm fault -> retry Undo succeeds:
  persistentOutlinerFault = false;
  assert.equal(edits.undo(), true);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 1]);
  assert.deepEqual(scene.groups.map(g => g.id), ['existing', 'second']);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });
  assert.equal(selectionHistory.refused, false);

  // 3. Persistent fault throughout Redo:
  selectionHistory.refuse();
  persistentOutlinerFault = true;
  faultCalls = 0;
  assert.throws(
    () => edits.redo(),
    err => err.message === 'persistent outliner fault #1' && err.mutationApplied === false && err.rollbackError?.message === 'persistent outliner fault #2',
  );
  assert.equal(edits.state().active, null);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 1]);
  assert.deepEqual(scene.groups.map(g => ({ id: g.id, objectIds: [...g.objectIds] })), [
    { id: 'existing', objectIds: ['u1'] },
    { id: 'second', objectIds: ['u2'] },
  ]);
  assert.equal(scene.find('u1').groupId, 'existing');
  assert.equal(scene.find('u2').groupId, 'second');
  assert.equal(scene.find('a').groupId, null);
  assert.equal(scene.find('b').groupId, null);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });
  assert.equal(selectionHistory.refused, true);

  // Disarm fault -> retry Redo succeeds:
  persistentOutlinerFault = false;
  assert.equal(edits.redo(), true);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [2, 0]);
  assert.deepEqual(scene.groups.map(g => g.id), ['existing', 'second', 'g']);
  assert.deepEqual(scene.selection, { ids: ['@group:g'], activeId: '@group:g' });
  assert.equal(selectionHistory.refused, false);

  // 4. Custom restoreState (mirroring ordinary-page { present: false } proxy cleanup) also retires transient group proxies under persistent presentation failure:
  const editsCustom = createSceneEdits({ read: () => null, write: () => {} });
  const proxies = new Map([['existing', { removed: false }], ['second', { removed: false }]]);
  scene.setGroups(existingGroups);
  scene.select(['a', 'b'], 'a');
  const writePageGroups = (value, { present = true } = {}) => {
    scene.clearSelection();
    scene.setGroups(value.groups);
    for (const group of scene.groups) {
      if (!proxies.has(group.id)) proxies.set(group.id, { removed: false });
    }
    for (const [id, proxy] of proxies) {
      if (!scene.groups.some(g => g.id === id)) {
        proxy.removed = true;
        proxies.delete(id);
      }
    }
    scene.select(value.selection.ids, value.selection.activeId, ['flame-field', 'water-field']);
    if (present) throw new Error('persistent setSceneSelection DOM fault');
  };
  const pageGrouping = createLooseObjectGrouping({
    edits: editsCustom,
    scene,
    readGroups: () => structuredClone(scene.groups),
    checkGroups: groups => structuredClone(groups),
    writeState: value => writePageGroups(value, { present: true }),
    restoreState: value => writePageGroups(value, { present: false }),
  });
  assert.throws(
    () => pageGrouping.group({ id: 'g-proxy' }),
    err => err.message === 'persistent setSceneSelection DOM fault' && err.mutationApplied === false && err.rollbackError?.message === 'persistent setSceneSelection DOM fault',
  );
  assert.equal(editsCustom.state().active, null);
  assert.deepEqual([...proxies.keys()], ['existing', 'second']);
  assert.deepEqual(scene.groups.map(g => g.id), ['existing', 'second']);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });
});

test('worker scene.group command and worker page inspector share exact Group -> Undo -> Redo semantics and replay failure contracts', async () => {
  const rawScene = createWorkingScene();
  let failWorkerSelectableOnce = false;
  const scene = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'selectableIds' && failWorkerSelectableOnce) {
        failWorkerSelectableOnce = false;
        throw new Error('simulated worker partial replay failure');
      }
      const value = rawScene[prop];
      return typeof value === 'function' ? value.bind(rawScene) : value;
    },
  });
  scene.put(makeObject('a', [-1, 0, 0], 'Cube A'));
  scene.put(makeObject('b', [3, 0, 0], 'Cube B'));
  scene.select(['a', 'b'], 'a');

  const edits = createSceneEdits({ read: () => null, write: () => {} });
  const editing = createSceneWorkerEditing({
    ordinary: {
      workingScene: scene,
      authored: {
        records: { normalize: r => r, serialize: ({ object, ...r }) => structuredClone(r) },
        assertLoadable() {},
        membership: { remove: () => true },
      },
      materials: {
        read: () => ({ recipes: [], bindings: [] }),
        check: v => v,
        prepare: async () => {},
        write() {},
        document: () => ({ recipes: [], bindings: [] }),
        slots: () => [],
      },
    },
    edits,
    projection: () => ({
      objects: scene.objects.map(({ id, type, label, groupId, transform }) => ({ id, type, label, groupId, transform })),
      groups: structuredClone(scene.groups),
      selection: structuredClone(scene.selection),
      history: edits.state(),
      sceneGeneration: scene.generation,
    }),
    beginPlacement() {},
    cancelPlacement() {},
  });

  const ctx = {
    assertCurrent() {},
    withFrames: fn => fn(),
    commitForeground: async fn => ({ value: fn(), ui: {} }),
    report() {},
  };

  const grouped = await editing.commands['scene.group']({ sceneGeneration: scene.generation }, ctx);
  const groupId = grouped.groupId;
  assert.deepEqual(scene.selection, { ids: [`@group:${groupId}`], activeId: `@group:${groupId}` });
  assert.deepEqual(scene.groups[0].objectIds, ['a', 'b']);
  assert.deepEqual(scene.groups[0].transform.position, [1, 0, 0]);

  // Verify worker page inspector dataset.selectedGroupId and empty state label for selected group:
  const inspectorNode = { hidden: false, dataset: {} };
  const fieldsNode = { hidden: false };
  const emptyNode = { hidden: false, textContent: '' };
  const nodes = new Map([
    ['transform-inspector', inspectorNode],
    ['transform-inspector-fields', fieldsNode],
    ['transform-inspector-empty', emptyNode],
  ]);
  const projectUi = () => ({
    objects: scene.objects.map(({ id, type, label, groupId: gid }) => ({ id, type, label, groupId: gid })),
    groups: structuredClone(scene.groups),
    fields: [],
    selection: structuredClone(scene.selection),
    history: edits.state(),
    sceneGeneration: scene.generation,
  });
  let ui = projectUi();
  const workerEditor = mountSceneWorkerEditor({
    document: { getElementById: id => nodes.get(id) ?? null, querySelectorAll: () => [] },
    window: { addEventListener() {}, removeEventListener() {} },
    page: { request: () => ({ completion: Promise.resolve({ output: {} }) }) },
    readCamera: () => ({}),
    readUi: () => ui,
  });
  workerEditor.render(ui);
  assert.equal(inspectorNode.dataset.selectedGroupId, groupId);
  assert.equal(inspectorNode.dataset.selectionCount, '1');
  assert.equal(emptyNode.hidden, false);
  assert.equal(emptyNode.textContent, 'Group selected: Group');
  assert.deepEqual(ui.objects.map(o => o.groupId), [groupId, groupId]);

  // 1. Simulate a failed worker foreground mutation partway through Undo (after setGroups, before select):
  const foregroundCtx = {
    assertCurrent() {},
    withFrames: fn => fn(),
    commitForeground: async fn => {
      let applied = false;
      try {
        const value = fn();
        applied = true;
        return { mutationApplied: true, value, ui: {} };
      } catch (err) {
        if (!Object.hasOwn(err, 'mutationApplied')) err.mutationApplied = applied ? true : null;
        throw err;
      }
    },
    report() {},
  };
  failWorkerSelectableOnce = true;
  await assert.rejects(
    () => editing.commands['scene.undo']({}, foregroundCtx),
    err => err.message === 'simulated worker partial replay failure' && err.mutationApplied === false,
  );
  assert.equal(scene.groups.length, 1);
  assert.equal(scene.groups[0].id, groupId);
  assert.deepEqual(scene.selection, { ids: [`@group:${groupId}`], activeId: `@group:${groupId}` });
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0]);

  // 2. Test post-mutation draw failure (mutationApplied: true) advances history chronology without rolling back applied Undo:
  const drawFailCtx = {
    assertCurrent() {},
    withFrames: fn => fn(),
    commitForeground: async fn => {
      const value = fn();
      throw Object.assign(new Error('simulated post-commit draw failure'), { mutationApplied: true, value });
    },
    report() {},
  };
  await assert.rejects(
    () => editing.commands['scene.undo']({}, drawFailCtx),
    err => err.message === 'simulated post-commit draw failure' && err.mutationApplied === true,
  );
  assert.deepEqual(scene.groups, []);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [0, 1]);

  ui = projectUi();
  workerEditor.render(ui);
  assert.equal(inspectorNode.dataset.selectedGroupId, '');
  assert.equal(inspectorNode.dataset.selectionCount, '2');
  assert.equal(emptyNode.textContent, 'Choose one source or mesh to edit its transform');
  assert.deepEqual(ui.objects.map(o => o.groupId), [null, null]);

  // 3. Simulate a failed worker foreground mutation partway through Redo (after setGroups, before select):
  failWorkerSelectableOnce = true;
  await assert.rejects(
    () => editing.commands['scene.redo']({}, foregroundCtx),
    err => err.message === 'simulated worker partial replay failure' && err.mutationApplied === false,
  );
  assert.deepEqual(scene.groups, []);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [0, 1]);

  // 4. Retry Redo succeeds:
  await editing.commands['scene.redo']({}, foregroundCtx);
  assert.equal(scene.groups[0].id, groupId);
  assert.deepEqual(scene.selection, { ids: [`@group:${groupId}`], activeId: `@group:${groupId}` });
  ui = projectUi();
  workerEditor.render(ui);
  assert.equal(inspectorNode.dataset.selectedGroupId, groupId);
  assert.equal(inspectorNode.dataset.selectionCount, '1');
  assert.equal(emptyNode.textContent, 'Group selected: Group');
  assert.deepEqual(ui.objects.map(o => o.groupId), [groupId, groupId]);
  workerEditor.dispose();
});
