// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { withKaminosGpu } from '../tools/shader-herder.mjs';
import { createCoolingSection, sectionConfig } from '../experiments/cooling-section/section-solver.mjs';

test('refinement retains physical section dimensions and starter geometry', () => {
  const coarse = sectionConfig({ width: 8, depth: 4, cellsPerUnit: 4 });
  const fine = sectionConfig({ width: 8, depth: 4, cellsPerUnit: 8 });
  assert.equal(fine.columns, 2 * coarse.columns);
  assert.equal(fine.rows - 1, 2 * (coarse.rows - 1));
  assert.deepEqual(fine.starters, coarse.starters);
  assert.equal(fine.spacing, coarse.spacing / 2);
  assert.equal(fine.relaxationSweeps, 4 * coarse.relaxationSweeps);
});

test('decimal section dimensions resolve to whole cells and survive reconstruction', () => {
  const section = sectionConfig({ width: 12.1, depth: 5.24, cellsPerUnit: 6 });
  assert.equal(section.columns, 73);
  assert.equal(section.rows, 32);
  assert.equal(section.width, 73 / 6);
  assert.equal(section.depth, 31 / 6);

  const reopened = sectionConfig({ width: section.width, depth: section.depth, cellsPerUnit: 6 });
  assert.deepEqual(reopened, section);
});

test('the smallest requested section can still hold the grid and starter cuts', () => {
  const section = sectionConfig({ width: 1, depth: .5, cellsPerUnit: 2 });
  assert.equal(section.columns, 4);
  assert.equal(section.rows, 3);
  assert.equal(section.width, 2);
  assert.equal(section.depth, 1);
});

test('the GPU front travels at the requested speed and relaxes a restrained body', async () => {
  await withKaminosGpu(async ({ device }) => {
    const config = { width: 6, depth: 3, cellsPerUnit: 6, frontSpeed: 1.5, toughness: 5, gravity: 0 };
    const solver = await createCoolingSection({ device, options: config });
    try {
      const initial = await solver.snapshot();
      assert.ok(initial.points.every((n, i) => i % 4 !== 2 || n === 1));
      assert.ok(initial.brokenBonds > 0, 'the section must retain its starter cracks');
      await solver.advance(20);
      const after = await solver.snapshot();
      assert.ok(Math.abs(after.frontDepth - 1.5) < 1e-6);
      assert.equal(after.steps, 20);
      assert.equal(after.brokenBonds, initial.brokenBonds);
      assert.ok(after.points[2] < .01);
      assert.equal(after.points.at(-2), 1);
      assert.ok(after.points.some((n, i) => i % 4 < 2 && Math.abs(n) > .0005));
      assert.ok(after.points.every(Number.isFinite));
    } finally {
      solver.dispose();
    }
  });
});

test('tensile loading can break additional bonds, while an unloaded section retains its starter cuts', async () => {
  await withKaminosGpu(async ({ device }) => {
    const common = { width: 6, depth: 3, cellsPerUnit: 6, frontSpeed: 1.5, toughness: .001, gravity: 0 };
    const loaded = await createCoolingSection({ device, options: { ...common, contraction: .09 } });
    const unloaded = await createCoolingSection({ device, options: { ...common, contraction: 0 } });
    try {
      const initial = await loaded.snapshot();
      await loaded.advance(28);
      await unloaded.advance(28);
      const cracked = await loaded.snapshot();
      const control = await unloaded.snapshot();
      assert.equal(control.brokenBonds, initial.brokenBonds);
      assert.ok(cracked.brokenBonds > control.brokenBonds);
      assert.ok(cracked.deepestNewBreak > initial.starterDepth);
      for (let i = 3; i < initial.points.length; i += 4) {
        assert.equal(cracked.points[i] & initial.points[i], initial.points[i]);
      }
    } finally {
      loaded.dispose();
      unloaded.dispose();
    }
  });
});

test('a starter across the periodic seam breaks the wrapping bonds', async () => {
  await withKaminosGpu(async ({ device }) => {
    const options = { width: 6.5, depth: 3, cellsPerUnit: 4 };
    const solver = await createCoolingSection({ device, options });
    try {
      const { config, points } = await solver.snapshot();
      assert.ok(config.starters.some(starter => starter.x > options.width / 2 - config.spacing));
      const last = (config.columns - 1) * 4;
      assert.equal(points[last + 3] & 5, 5);
      assert.equal(points[3] & 8, 8);
    } finally {
      solver.dispose();
    }
  });
});

test('a rejected GPU submission leaves completed steps unchanged', async () => {
  await withKaminosGpu(async ({ device }) => {
    const options = { width: 6, depth: 3, cellsPerUnit: 4 };
    const pointBuffer = device.createBuffer({ size: sectionConfig(options).count * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    const solver = await createCoolingSection({ device, options, pointBuffer });
    try {
      pointBuffer.destroy();
      await assert.rejects(solver.advance(), /Cooling section GPU/);
      assert.equal(solver.read().steps, 0);
      assert.ok(solver.read().fault);
    } finally {
      solver.dispose();
    }
  });
});
