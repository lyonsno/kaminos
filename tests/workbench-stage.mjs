// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as stage from '../src/workbench-state/stage.mjs';
import { scene, camera, renderer, controls, transformControls, groundPlane, publishStage } from '../src/workbench-state/stage.mjs';

const NAMES = ['scene', 'camera', 'renderer', 'controls', 'transformControls', 'groundPlane'];

// One file, one module instance: the cases below run in order and each
// builds on what the one before it published.
test('every name is undefined until the page publishes', () => {
  assert.deepEqual([scene, camera, renderer, controls, transformControls, groundPlane], Array(6).fill(undefined));
  assert.deepEqual(Object.keys(stage).sort(), [...NAMES, 'publishStage'].sort());
});

test('a name that is not on the stage is refused and nothing is published with it', () => {
  assert.throws(() => publishStage({ scene: {}, viewport: {} }), { message: 'The stage holds no viewport.' });
  assert.equal(scene, undefined);
});

test('a name the page has not assigned yet is refused and nothing is published with it', () => {
  assert.throws(() => publishStage({ camera: {}, groundPlane: undefined }), { message: 'The stage was handed no groundPlane.' });
  assert.equal(camera, undefined);
});

test('an importer reads what was published, under the same name, without importing again', () => {
  const objects = Object.fromEntries(NAMES.map(name => [name, { name }]));
  publishStage(objects);
  assert.equal(scene, objects.scene);
  assert.equal(camera, objects.camera);
  assert.equal(renderer, objects.renderer);
  assert.equal(controls, objects.controls);
  assert.equal(transformControls, objects.transformControls);
  assert.equal(groundPlane, objects.groundPlane);
});

test('publishing one name again replaces it and leaves the others', () => {
  const kept = { scene, camera, controls, transformControls, groundPlane };
  const replacement = { name: 'the renderer after a device recovery' };
  publishStage({ renderer: replacement });
  assert.equal(renderer, replacement);
  assert.deepEqual({ scene, camera, controls, transformControls, groundPlane }, kept);
});
