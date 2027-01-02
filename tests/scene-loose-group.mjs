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
import {
  LOOSE_GROUP_TARGET,
  createLooseObjectGrouping,
  isLooseObjectSelection,
  looseGroupPivotPose,
  planLooseObjectGroup,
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
  let failWriteOnce = false;
  const grouping = createLooseObjectGrouping({
    edits,
    scene,
    readGroups: () => structuredClone(scene.groups),
    checkGroups: groups => structuredClone(groups),
    writeState(value) {
      if (failWriteOnce) {
        failWriteOnce = false;
        throw new Error('simulated group write failure');
      }
      scene.setGroups(value.groups);
      scene.select(value.selection.ids, value.selection.activeId, ['flame-field', 'water-field']);
    },
  });
  return {
    scene,
    edits,
    selectionHistory,
    grouping,
    armWriteFailure() {
      failWriteOnce = true;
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
    h.scene.put(makeObject('c2', [1, 0, 0], 'Cube 2'));
    h.scene.put(makeObject('c3', [1, 0, 0], 'Cube 3'));
    // Verify exact 3-item mean without repeated 1/3 drift:
    assert.deepEqual(looseGroupPivotPose(['c1', 'c2', 'c3'], id => h.scene.find(id).object.position.toArray()).position, [1, 0, 0]);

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

test('worker scene.group command and worker page inspector share exact Group -> Undo -> Redo semantics', async () => {
  const scene = createWorkingScene();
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
  let ui = {
    objects: scene.objects.map(({ id, type, label, groupId: gid }) => ({ id, type, label, groupId: gid })),
    groups: structuredClone(scene.groups),
    fields: [],
    selection: structuredClone(scene.selection),
    history: edits.state(),
    sceneGeneration: scene.generation,
  };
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

  await editing.commands['scene.undo']({}, ctx);
  assert.deepEqual(scene.groups, []);
  assert.deepEqual(scene.selection, { ids: ['a', 'b'], activeId: 'a' });

  await editing.commands['scene.redo']({}, ctx);
  assert.equal(scene.groups[0].id, groupId);
  assert.deepEqual(scene.selection, { ids: [`@group:${groupId}`], activeId: `@group:${groupId}` });
  ui = {
    ...ui,
    groups: structuredClone(scene.groups),
    selection: structuredClone(scene.selection),
    history: edits.state(),
  };
  workerEditor.render(ui);
  assert.equal(inspectorNode.dataset.selectedGroupId, groupId);
  assert.equal(emptyNode.textContent, 'Group selected: Group');
  workerEditor.dispose();
});
