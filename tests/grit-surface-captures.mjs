// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {captureSpheres, gritWindows, validateGritCaptures, windowSurfaceHeight} from '../experiments/grit-surface-captures.mjs';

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
