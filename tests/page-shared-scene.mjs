// kaminos-test: node
// The shared page module's reads of the scene: what is hidden in the viewport, which object is selected, and the scene
// transform a record keeps. Each case has a stage of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageModules } from './helpers/page-modules.mjs';

const transform = (x = 0) => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
function page({ hiddenIds = [], objects = [], groups = [], standIns = [], ...state } = {}) {
  const { load, stage } = pageModules({ workingScene: { objects, groups, activeObjectId: null }, waterFeature: { setup: null },
    activeSceneStandIns: new Map(standIns.map(record => [record.id, { id: record.id, record }])), viewportDisplay: { hiddenIds }, ...state });
  return { ...load('src/page/shared.mjs'), stage };
}
const shown = (shared, ids) => ids.filter(shared.isSceneItemVisible);

test('an object is hidden by its own id, by its group, and with the field that its emitter feeds', () => {
  const objects = [{ id: 'cup', type: 'glb' }, { id: 'bowl', type: 'glb' }, { id: 'burner', type: 'flame-emitter' }, { id: 'tap', type: 'local-liquid-emitter' }];
  const groups = [{ id: 'shelf', objectIds: ['bowl'] }], ids = objects.map(o => o.id);
  assert.deepEqual(shown(page({ objects, groups }), ids), ids);
  assert.deepEqual(shown(page({ objects, groups, hiddenIds: ['cup'] }), ids), ['bowl', 'burner', 'tap']);
  assert.deepEqual(shown(page({ objects, groups, hiddenIds: ['@group:shelf'] }), ids), ['cup', 'burner', 'tap']);
  assert.deepEqual(shown(page({ objects, groups, hiddenIds: ['flame-field'] }), ids), ['cup', 'bowl', 'tap']);
  assert.deepEqual(shown(page({ objects, groups, hiddenIds: ['water-field'] }), ids), ['cup', 'bowl', 'burner']);
});

test('a stand-in and the groups of a scene still loading count like the scene they stand for', () => {
  const shared = page({ hiddenIds: ['flame-field', '@group:arriving'], standIns: [{ id: 'burner', type: 'flame-emitter' }, { id: 'cup', type: 'glb' }] });
  assert.deepEqual(shown(shared, ['burner', 'cup']), ['cup'], 'the stand-in of an emitter is hidden with its field');
  shared.stage.setCoarseSceneGroups([{ id: 'arriving', objectIds: ['cup'] }]);
  assert.deepEqual(shown(shared, ['burner', 'cup']), [], 'and the group is known before the scene is');
});

test('hiding something takes effect at the next question', () => {
  const shared = page({ objects: [{ id: 'cup', type: 'glb' }] });
  assert.equal(shared.isSceneItemVisible('cup'), true);
  shared.stage.setViewportDisplay({ hiddenIds: ['cup'] });
  assert.equal(shared.isSceneItemVisible('cup'), false);
});

test('the visibility list names a fire or water field only when the scene has one', () => {
  const waterFeature = { setup: null }, shared = page({ waterFeature });
  assert.deepEqual(shared.sceneVisibilityContext(), { objects: [], groups: [], fields: [] });
  shared.stage.setActiveSceneComposition({ flame: {} }); waterFeature.setup = { domain: {} };
  assert.deepEqual(shared.sceneVisibilityContext().fields, [{ id: 'flame-field' }, { id: 'water-field' }]);
});

test('the selected object is the scene\'s own record, or null', () => {
  const objects = [{ id: 'cup' }, { id: 'bowl' }], workingScene = { objects, groups: [], activeObjectId: 'bowl' }, shared = page({ workingScene });
  assert.equal(shared.selectedSceneObjectEntry(), objects[1]);
  workingScene.activeObjectId = 'gone'; assert.equal(shared.selectedSceneObjectEntry(), null);
});

test('a record keeps copies of the scene transform it is given, on itself and on its object', () => {
  const shared = page(), given = transform(3), record = { object: { userData: { kaminosSceneObject: {} } } };
  shared.setSceneObjectSceneTransform(record, given); given.position[0] = 9;
  const kept = record.object.userData.kaminosSceneObject.sceneTransform;
  assert.deepEqual(record.sceneTransform, transform(3)); assert.deepEqual(kept, transform(3)); assert.notEqual(kept.position, record.sceneTransform.position);
  const bare = {}; shared.setSceneObjectSceneTransform(bare, transform(1)); assert.deepEqual(bare.sceneTransform, transform(1), 'a record without an object keeps it too');
  assert.doesNotThrow(() => shared.setSceneObjectSceneTransform(null, given));
});
