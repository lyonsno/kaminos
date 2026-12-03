// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {captureSpheres, gritWindows, validateGritCaptures, windowSurfaceHeight} from '../experiments/grit-surface-captures.mjs';
import {PerspectiveCamera, Scene, Vector3} from '../lib/three.core.js';
import {createWorkbenchSceneHost} from '../workbench-scene-host.mjs';
import {openExperiment} from '../workbench-experiments.mjs';
import {createInvestigationRecording} from '../investigation-recording.mjs';
import definition from '../experiments/itty-bitty-gritty.experiment.mjs';

const data = JSON.parse(readFileSync(new URL('../experiments/fixtures/grit-surface-captures.json', import.meta.url)));

test('the packaged states retain the full observed population and matched press age', () => {
  validateGritCaptures(data);
  assert.equal(data.source.commit, '735ef13b0463dc7219e26b66aaeae02ab012a5b6');
  assert.equal(data.matrixCount, 3072);
  assert.equal(data.mineralCount, 6);
  assert.equal(data.states.control.physicalSteps, 108);
  assert.equal(data.states.unloaded.physicalSteps, 108);
  assert.equal(data.states.dragged.physicalSteps, 284);
  assert.equal(captureSpheres(data, 'unloaded').length, 3084);
  assert.equal(captureSpheres(data, 'unloaded', false).length, 3072);
  const id = 71, grain = captureSpheres(data, 'unloaded', false).find(s => s.id === id);
  assert.deepEqual([grain.x, grain.y, grain.z, grain.radius],
    [...data.states.unloaded.poses[id].slice(0, 3), data.shapes[id][3]]);
});

test('missing states, unobserved sources and different press ages fail visibly', () => {
  const copy = structuredClone(data);
  copy.states.control.physicalSteps++;
  assert.throws(() => validateGritCaptures(copy), /equal elapsed steps/);
  copy.states.control = data.states.control;
  copy.states.dragged.poses.pop();
  assert.throws(() => validateGritCaptures(copy), /Incomplete physical state dragged/);
  assert.throws(() => validateGritCaptures({...data, source: {...data.source, dirty: true}}), /source-identified/);
  assert.throws(() => captureSpheres(data, 'missing'), /Unknown captured state/);
});

test('mineral lobes rotate around their captured body and preserve separate radii', () => {
  const half = Math.sqrt(0.5);
  const fixture = {mineralCount: 1, shapes: [[0, -2, 3, 0.3, 0.4, 1]],
    states: {test: {poses: [[1, 5, 7, 1, 0, 0, half, half]]}}};
  const lobes = captureSpheres(fixture, 'test');
  assert.ok(Math.abs(lobes[0].x - 1) < 1e-12);
  assert.ok(Math.abs(lobes[0].y - 3) < 1e-12);
  assert.ok(Math.abs(lobes[1].y - 8) < 1e-12);
  assert.deepEqual(lobes.map(s => s.radius), [0.3, 0.4]);
});

test('camera alignment follows the observed local surface without changing any grains', () => {
  const loose = captureSpheres(data, 'control', false);
  const pressed = captureSpheres(data, 'unloaded', false);
  const before = structuredClone(pressed);
  const change = key => windowSurfaceHeight(pressed, gritWindows[key]) - windowSurfaceHeight(loose, gritWindows[key]);
  assert.ok(change('worked') < -0.0001);
  assert.ok(Math.abs(change('neighbor')) < 0.00003);
  assert.deepEqual(pressed, before);
});

test('surface controls survive the actual shared investigation recorder', async () => {
  const scene = new Scene(), camera = new PerspectiveCamera(), rows = new Map();
  camera.position.set(1, 2, 3);
  let nextId = 0;
  const sceneHost = createWorkbenchSceneHost({scene, camera,
    controls: {target: new Vector3(), update() {}}, loadAsset() {throw Error('No asset loading in this fixture');},
    registerObject(root, metadata) {
      const row = {id: 'captured-' + ++nextId, root, ...metadata}; rows.set(root, row); return row;
    },
    findObject: root => rows.get(root),
    removeObject(handle) {rows.delete(handle.root); handle.root.removeFromParent();},
    redraw() {}, onFrame: () => () => {},
  });
  const previousFetch = globalThis.fetch;
  let experiment, recording;
  try {
    globalThis.fetch = async url => {
      assert.equal(new URL(url).pathname, new URL('../experiments/fixtures/grit-surface-captures.json', import.meta.url).pathname);
      return new Response(JSON.stringify(data));
    };
    experiment = await openExperiment(definition, {host: {scene: sceneHost}});
    const initial = await experiment.read();
    recording = createInvestigationRecording({id: 'grit-controls', source: data.source, initial,
      startingConditions: {kind: 'saved-physical-capture'}});
    await experiment.invoke('configure', {state: 'control', azimuth: 130});
    await experiment.invoke('frame');
    const result = recording.snapshot();
    assert.equal(result.complete, true, JSON.stringify(result.issues));
    assert.equal(result.operations.length, 2);
    assert.ok(result.operations.every(op => op.phase === 'applied' && op.target === initial.objectId));
    assert.equal(result.operations[0].effective.state, 'control');
    assert.equal(result.operations[0].effective.azimuth, 130);
    assert.equal(result.operations[0].effective.captureSha256, data.states.control.sha256);
    assert.deepEqual(result.operations[1].effective.view, (await experiment.read()).view);
  } finally {
    recording?.finish();
    await experiment?.dispose();
    globalThis.fetch = previousFetch;
  }
  assert.equal(rows.size, 0);
});
