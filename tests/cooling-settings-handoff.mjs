// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { sectionThermalHandoff } from '../experiments/cooling-section/thermal-handoff.mjs';

test('the handoff preserves thermal loading and small-strain material ratios across model dimensions', () => {
  const source = { width: 6.25, depth: 2.75, cellsPerUnit: 4, frontSpeed: 1.5,
    thermalDiffusivity: .75, contraction: .12, toughness: .003, gravity: .004 };
  const plan = sectionThermalHandoff({ version: 1, material: source, steps: 27 });
  assert.equal(plan.target.particlesPerAxis, 13);
  assert.equal(plan.target.thicknessPoints, 6);
  assert.equal(plan.target.frontSpeed, 1.5);
  assert.equal(plan.target.frontThickness, .5);
  assert.equal(plan.target.contraction, .12);
  assert.equal(plan.target.toughness / plan.target.mu, .003 / .5);
  assert.equal(plan.target.gravity / plan.target.mu, .004 / .5);
  assert.ok(Math.abs((plan.target.bulk - (2 / 3) * plan.target.mu) / plan.target.mu - 1) < 1e-12);
  assert.equal(plan.target.damage, true);
  assert.equal(plan.target.preparedSplit, false);
  assert.equal(plan.target.boxWalls, false);
  assert.equal(plan.sourceTime, 27 * .05);
  for (const [key, value] of Object.entries(source)) assert.equal(plan.input.material[key], value);
  assert.equal(plan.input.material.starterDepth, .8);
  assert.equal(plan.input.material.relaxationSweeps, 16);
  assert.equal(plan.input.material.starters, undefined);
  assert.equal(plan.input.steps, 27);
});

test('section refinement preserves the 3D recipe at fixed physical geometry', () => {
  const plan = cellsPerUnit => sectionThermalHandoff({
    version: 1, material: { width: 8, depth: 4, cellsPerUnit }, steps: 0,
  });
  assert.deepEqual(plan(4).target, plan(8).target);
});

test('invalid handoff inputs fail at the route boundary', () => {
  for (const input of [null, [], { version: 2, material: {}, steps: 0 },
    { version: 1, material: {}, steps: -1 }, { version: 1, steps: 0 },
    { version: 1, material: {}, steps: 0, unrelated: true }]) {
    assert.throws(() => sectionThermalHandoff(input), /Cooling section handoff/);
  }
});
