// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import { scene as importedScene, publishStage as importedPublish } from '../src/workbench-state/stage.mjs';

// The stage is one module instance per page. Each case that hands something
// over loads its own instance, so no case depends on another's hand-overs.
let instance = 0;
const freshStage = () => import(`../src/workbench-state/stage.mjs?instance=${instance += 1}`);

test('a name holds its starting value until the page hands it over', async () => {
  const stage = await freshStage();
  assert.equal(stage.scene, undefined);
  assert.equal(stage.workingScene, undefined);
  // The page declares groundPlane and scenePlacementTools as null, and code compares them with null.
  assert.equal(stage.groundPlane, null);
  assert.equal(stage.scenePlacementTools, null);
});

test('a replaced name starts at the value the page used to declare it with', async () => {
  const stage = await freshStage();
  const replaced = Object.keys(stage).filter(name => typeof stage[setterOf(name)] === 'function');
  const starts = { selectionCaptureSuspended: false, renderingMode: 'all', glbFileName: 'model.glb', flameDomainScale: 1, currentAngularCount: 24 };
  for (const name of Object.keys(starts)) assert.ok(replaced.includes(name), name);
  // Every other one started at null, or at something the page builds and sets while it loads.
  for (const name of replaced) assert.equal(stage[name], starts[name] ?? null, name);
});

test('a setter stores the value and returns it, whatever the value is', async () => {
  const stage = await freshStage();
  for (const name of Object.keys(stage).filter(name => typeof stage[setterOf(name)] === 'function')) {
    for (const value of [{ of: name }, undefined, null, false, 0]) {
      assert.equal(stage[setterOf(name)](value), value, name);
      assert.equal(stage[name], value, name);
    }
  }
});

// The setter of `name` is set + the name with its first letter capitalised.
const setterOf = name => `set${name[0].toUpperCase()}${name.slice(1)}`;

test('every exported name is created-once state, replaced state with its setter, or the hand-over itself', async () => {
  const stage = await freshStage();
  const exported = Object.keys(stage).filter(name => name !== 'publishStage' && name !== 'stageNames');
  const setters = exported.filter(name => typeof stage[name] === 'function' && name.startsWith('set'));
  const replaced = exported.filter(name => !setters.includes(name) && !stage.stageNames.includes(name));
  assert.deepEqual(replaced.map(setterOf).sort(), setters.sort());
  assert.ok(replaced.includes('volumePrototype'));
  assert.deepEqual(exported.filter(name => !setters.includes(name) && !replaced.includes(name)).sort(), [...stage.stageNames].sort());
  assert.equal(new Set(stage.stageNames).size, stage.stageNames.length);
  assert.ok(Object.isFrozen(stage.stageNames));
  for (const name of ['scene', 'camera', 'controls', 'workingScene']) assert.ok(stage.stageNames.includes(name), name);
});

test('a module that imported a name before the hand-over reads the object after it', () => {
  // This file's own import of `scene` was bound before anything was handed over.
  assert.equal(importedScene, undefined);
  const object = { isScene: true };
  importedPublish({ scene: object });
  assert.equal(importedScene, object);
});

test('several names can be handed over in one call', async () => {
  const stage = await freshStage();
  const scene = {}, camera = {};
  stage.publishStage({ scene, camera });
  assert.equal(stage.scene, scene);
  assert.equal(stage.camera, camera);
  assert.equal(stage.controls, undefined);
});

test('handing a name over again with the same value changes nothing', async () => {
  const stage = await freshStage();
  const controls = {};
  stage.publishStage({ controls });
  stage.publishStage({ controls });
  assert.equal(stage.controls, controls);
});

test('handing a name over again with a different value throws and keeps the first', async () => {
  const stage = await freshStage();
  const first = {}, second = {};
  stage.publishStage({ workingScene: first });
  assert.throws(() => stage.publishStage({ workingScene: second }), { message: /^workingScene was already handed to the stage as a different value\./ });
  assert.equal(stage.workingScene, first);
});

test('a value that is false or null still counts as handed over', async () => {
  const stage = await freshStage();
  stage.publishStage({ sceneWorkerRequested: false, groundPlane: null });
  stage.publishStage({ sceneWorkerRequested: false, groundPlane: null });
  assert.throws(() => stage.publishStage({ sceneWorkerRequested: true }), { message: /^sceneWorkerRequested was already handed/ });
  assert.throws(() => stage.publishStage({ groundPlane: {} }), { message: /^groundPlane was already handed/ });
  assert.equal(stage.sceneWorkerRequested, false);
  assert.equal(stage.groundPlane, null);
});

test('a name the stage does not hold is refused', async () => {
  const stage = await freshStage();
  assert.throws(() => stage.publishStage({ renderer: {} }), { message: 'The stage holds no renderer.' });
  assert.throws(() => stage.publishStage({ toString: {} }), { message: 'The stage holds no toString.' });
});

test('a call with one refused name hands over none of its names', async () => {
  const stage = await freshStage();
  assert.throws(() => stage.publishStage({ scene: {}, viewport: {} }), { message: 'The stage holds no viewport.' });
  assert.equal(stage.scene, undefined);
  const camera = {};
  stage.publishStage({ camera });
  assert.throws(() => stage.publishStage({ controls: {}, camera: {} }), { message: /^camera was already handed/ });
  assert.equal(stage.controls, undefined);
  assert.equal(stage.camera, camera);
});

test('state the page replaces is written through its setter, any number of times', async () => {
  const stage = await freshStage();
  assert.equal(stage.volumePrototype, null);
  const first = {}, second = {};
  stage.setVolumePrototype(first);
  assert.equal(stage.volumePrototype, first);
  stage.setVolumePrototype(second);
  assert.equal(stage.volumePrototype, second);
  stage.setVolumePrototype(null);
  assert.equal(stage.volumePrototype, null);
});

test('state the page replaces cannot be handed over as if it were created once', async () => {
  const stage = await freshStage();
  assert.throws(() => stage.publishStage({ volumePrototype: {} }), { message: 'The stage holds no volumePrototype.' });
  assert.equal(stage.volumePrototype, null);
});
