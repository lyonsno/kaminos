// kaminos-test: node
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { Color } from '../lib/three.core.js';
import { withKaminosGpu } from '../tools/shader-herder.mjs';
import { SurfaceTeacher } from '../surface-teacher.mjs';
import { cure, deposit, recipe, scoreSegment } from '../experiments/coating-peel/spray-cure.mjs';
import { materials, stripLights } from '../experiments/coating-peel/spray-display.mjs';
import { peelHistory } from '../experiments/coating-peel/source.mjs';

const solverUrl = new URL('../experiments/coating-peel/thermal-craze-solver.mjs', import.meta.url);
const couponUrl = new URL('../experiments/coating-peel/cracked-coupon.mjs', import.meta.url);
const panelUrl = new URL('../experiments/coating-peel/craquelure-panel.mjs', import.meta.url);

function blueFinishes() {
  const hex = ['bcc5c9', 'd7ad71', '173a81'];
  return materials.map((m, i) => ({ ...m, color: new Color('#' + hex[i]).toArray() }));
}

function makeSheet(seed = 34, history = 'long') {
  return cure(deposit(seed), history);
}

test('crazeConfig validates thin-film thermal options and rejects invalid inputs', async () => {
  assert.ok(existsSync(solverUrl), 'Missing GPU thermal craquelure solver module');
  const { crazeConfig, CRAZE_NX, CRAZE_NZ } = await import(solverUrl);
  const cfg = crazeConfig({ protocol: 'quench-wave', contraction: 0.085, adhesion: 0.05 });
  assert.equal(cfg.nx, CRAZE_NX);
  assert.equal(cfg.nz, CRAZE_NZ);
  assert.equal(cfg.count, CRAZE_NX * CRAZE_NZ);
  assert.equal(cfg.protocol, 'quench-wave');
  assert.throws(() => crazeConfig({ bogus: 1 }));
  assert.throws(() => crazeConfig({ protocol: 'magic-noise' }));
  assert.throws(() => crazeConfig({ contraction: 1.5 }));
  assert.throws(() => crazeConfig({ toughness: 0 }));
  assert.throws(() => crazeConfig({ adhesion: -0.1 }));
});

test('GPU thermal craquelure fractures irreversibly under contraction while unloaded control stays intact', async () => {
  assert.ok(existsSync(solverUrl), 'Missing GPU thermal craquelure solver module');
  const { createThermalCrazeSolver } = await import(solverUrl);
  const sheet = makeSheet(34, 'long');
  await withKaminosGpu(async ({ device }) => {
    const common = {
      protocol: 'quench-wave',
      toughness: 0.0022,
      adhesion: 0.045,
      variation: 0.24,
      frontSpeed: 0.40,
      relaxationSweeps: 80,
    };
    const loaded = await createThermalCrazeSolver({ device, surface: sheet, options: { ...common, contraction: 0.092 } });
    const unloaded = await createThermalCrazeSolver({ device, surface: sheet, options: { ...common, contraction: 0 } });
    try {
      const start = await loaded.snapshot();
      assert.equal(start.steps, 0);
      assert.equal(start.brokenBonds, 0);
      assert.ok(Math.abs(start.meanTemperature - 1) < 1e-5, 'starts hot at kiln firing temperature');

      await loaded.advance(14);
      await unloaded.advance(14);
      const mid = await loaded.snapshot();
      const control = await unloaded.snapshot();

      assert.equal(control.brokenBonds, 0, 'unloaded cooling must not fracture');
      assert.ok(control.meanTemperature < 0.8, 'cooling wave actually lowered temperature');
      assert.ok(mid.brokenBonds > 80, `expected emergent thermal cracks, got ${mid.brokenBonds}`);
      assert.ok(mid.maxOpeningUm > 1.0, `expected positive solved crack opening, got ${mid.maxOpeningUm}`);
      assert.ok(mid.points.every(Number.isFinite));

      await loaded.advance(10);
      const late = await loaded.snapshot();
      assert.ok(late.brokenBonds >= mid.brokenBonds, 'fracture must grow or hold monotonically');
      for (let i = 3; i < mid.points.length; i += 4) {
        assert.equal(late.points[i] & mid.points[i], mid.points[i], 'broken bonds must remain irreversible');
      }
      // Re-firing with changed protocol/parameters resets cleanly without tripping derived-field validation.
      const refired = await loaded.reset({ protocol: 'kiln-cool', adhesion: 0.06 });
      assert.equal(refired.steps, 0);
      assert.equal(refired.config.protocol, 'kiln-cool');
      assert.equal(refired.config.adhesion, 0.06);
    } finally {
      loaded.dispose();
      unloaded.dispose();
    }
  });
});

test('substrate adhesion shear-lag changes crack density and manual scores pre-sever lattice bonds', async () => {
  assert.ok(existsSync(solverUrl), 'Missing GPU thermal craquelure solver module');
  const { createThermalCrazeSolver } = await import(solverUrl);
  const sheet = makeSheet(34, 'long');
  const scored = makeSheet(34, 'long');
  scoreSegment(scored, [1.5, 2.6], [4.8, 2.6], 95);

  await withKaminosGpu(async ({ device }) => {
    const base = { protocol: 'kiln-cool', contraction: 0.092, toughness: 0.0022, variation: 0.24, coolingRate: 0.075, relaxationSweeps: 80 };
    const loose = await createThermalCrazeSolver({ device, surface: sheet, options: { ...base, adhesion: 0.02 } });
    const tight = await createThermalCrazeSolver({ device, surface: sheet, options: { ...base, adhesion: 0.22 } });
    const scratched = await createThermalCrazeSolver({ device, surface: scored, options: { ...base, adhesion: 0.05 } });
    try {
      const scratchStart = await scratched.snapshot();
      assert.ok(scratchStart.scoreBreaks > 20, `manual score should sever lattice bonds, got ${scratchStart.scoreBreaks}`);

      await loose.advance(20);
      await tight.advance(20);
      await scratched.advance(16);
      const looseSnap = await loose.snapshot();
      const tightSnap = await tight.snapshot();
      const scratchSnap = await scratched.snapshot();

      assert.ok(looseSnap.brokenBonds > 0 && tightSnap.brokenBonds > 0, 'both adhesion regimes should crack');
      assert.notEqual(looseSnap.brokenBonds, tightSnap.brokenBonds, 'substrate shear-lag adhesion must change fracture network');
      assert.ok(scratchSnap.thermalBreaks > 0, 'scored sheet must nucleate additional thermal breaks');
    } finally {
      loose.dispose();
      tight.dispose();
      scratched.dispose();
    }
  });
});

test('localized spot quench cools and fractures around the drop while leaving distant hot enamel intact', async () => {
  assert.ok(existsSync(solverUrl), 'Missing GPU thermal craquelure solver module');
  const { createThermalCrazeSolver } = await import(solverUrl);
  const sheet = makeSheet(34, 'long');

  await withKaminosGpu(async ({ device }) => {
    const solver = await createThermalCrazeSolver({
      device,
      surface: sheet,
      options: {
        protocol: 'quench-spots',
        contraction: 0.105,
        toughness: 0.0020,
        adhesion: 0.055,
        variation: 0.24,
        diffusivity: 0.09,
        relaxationSweeps: 80,
        quenchSpots: [{ x: 1.8, z: 2.6, radius: 0.78, strength: 1.1 }],
      },
    });
    try {
      await solver.advance(18);
      const snap = await solver.snapshot();
      let nearBreaks = 0;
      let farBreaks = 0;
      for (let k = 0; k < snap.config.count; k++) {
        const mask = snap.points[k * 4 + 3];
        if (!mask) continue;
        const dist = Math.hypot(snap.restPos[k * 2] - 1.8, snap.restPos[k * 2 + 1] - 2.6);
        if (dist < 1.8) nearBreaks++;
        if (dist > 3.4) farBreaks++;
      }
      assert.ok(nearBreaks > 15, `expected localized cracks near quench drop, got ${nearBreaks}`);
      assert.equal(farBreaks, 0, `distant hot enamel should stay intact, got ${farBreaks}`);
    } finally {
      solver.dispose();
    }
  });
});

test('solved GPU cracks carve multi-layer enamel/primer/steel geometry that measurably changes the 4-bounce SurfaceTeacher integral', async () => {
  assert.ok(existsSync(solverUrl) && existsSync(couponUrl), 'Missing thermal solver or cracked coupon module');
  const { createThermalCrazeSolver } = await import(solverUrl);
  const { crackReliefProfile, crackedReferenceSource } = await import(couponUrl);
  const sheet = makeSheet(34, 'long');
  const finishes = blueFinishes();
  const pose = peelHistory(0, 0);

  await withKaminosGpu(async ({ device }) => {
    const solver = await createThermalCrazeSolver({
      device,
      surface: sheet,
      options: {
        protocol: 'quench-wave',
        contraction: 0.095,
        toughness: 0.0020,
        adhesion: 0.045,
        variation: 0.24,
        frontSpeed: 0.42,
        relaxationSweeps: 80,
      },
    });
    try {
      const intactSnap = await solver.snapshot();
      await solver.advance(20);
      const crackedSnap = await solver.snapshot();

      const intactProfile = crackReliefProfile(sheet, intactSnap);
      const crackedProfile = crackReliefProfile(sheet, crackedSnap);
      assert.equal(intactProfile.exposure.steelFraction, 0);
      assert.ok(crackedProfile.exposure.primerFraction > 0.002, 'thermal cracks must expose ochre primer walls');
      assert.ok(crackedProfile.exposure.steelFraction > 0.0005, 'wide thermal cracks must cleave down to steel floor');

      const intactSource = crackedReferenceSource(intactProfile, finishes, pose);
      const crackedSource = crackedReferenceSource(crackedProfile, finishes, pose);
      const crackedLayers = new Set(crackedSource.triangles.map(t => t.materialIndex));
      assert.deepEqual([...crackedLayers].sort(), [0, 1, 2], 'clipped crack geometry must contain Steel, Primer, and Enamel triangles');

      const lights = stripLights(18, 42);
      const teacherIntact = new SurfaceTeacher(device, { ...intactSource, lights, bounces: 4, environment: 0.15 });
      const teacherCracked = new SurfaceTeacher(device, { ...crackedSource, lights, bounces: 4, environment: 0.15 });
      try {
        // Sample a grid of primary rays looking down onto the cracked central panel.
        const rays = [];
        for (let r = 0; r < 16; r++) {
          for (let c = 0; c < 16; c++) {
            const x = -0.45 + 0.9 * (c / 15);
            const z = -0.35 + 0.7 * (r / 15);
            const dir = [0.22, -1, 0.18];
            const len = Math.hypot(...dir);
            const d = dir.map(v => v / len);
            rays.push({ origin: [x - d[0] * 1.2, 0.02 - d[1] * 1.2, z - d[2] * 1.2], direction: d });
          }
        }
        const hitsIntact = await teacherIntact.firstHits(rays);
        const hitsCracked = await teacherCracked.firstHits(rays);
        const radIntact = await teacherIntact.evaluate(rays, { sample: 7 });
        const radCracked = await teacherCracked.evaluate(rays, { sample: 7 });

        assert.ok(hitsCracked.filter(Boolean).length > 200, 'rays must hit cracked enamel coupon');
        let diffSum = 0;
        let changedHits = 0;
        let exposedHits = 0;
        for (let i = 0; i < rays.length; i++) {
          if (!hitsIntact[i] || !hitsCracked[i]) continue;
          assert.ok(radCracked[i].every(Number.isFinite), '4-bounce teacher radiance must be finite');
          if (hitsCracked[i].materialIndex !== 2) exposedHits++;
          const delta = Math.abs(radCracked[i][0] - radIntact[i][0])
            + Math.abs(radCracked[i][1] - radIntact[i][1])
            + Math.abs(radCracked[i][2] - radIntact[i][2]);
          diffSum += delta;
          if (delta > 0.015) changedHits++;
        }
        assert.ok(changedHits >= 8, `4-bounce integral should visibly respond to thermal cracks (${changedHits} changed rays, ${exposedHits} non-enamel hits, diffSum=${diffSum.toFixed(3)})`);
      } finally {
        teacherIntact.dispose();
        teacherCracked.dispose();
      }
    } finally {
      solver.dispose();
    }
  });
});

test('craquelurePanel snapshots and validates thermal, quench, score, peel and response state cleanly', async () => {
  assert.ok(existsSync(panelUrl), 'Missing craquelure panel state module');
  const { craquelurePanel } = await import(panelUrl);
  const p = craquelurePanel({ protocol: 'quench-spots', contraction: 0.09, mode: 'teacher', compare: true });
  p.addQuenchSpot({ x: 2.2, z: 2.5, radius: 0.65, strength: 1.0 });
  p.configure({ load: 0.78, azimuth: 28, elevation: 38 });
  const snap = p.snapshot();
  assert.equal(snap.peak, 0.78);
  assert.equal(snap.compare, true);
  assert.equal(snap.quenchSpots.length, 1);
  const restored = craquelurePanel(snap);
  assert.deepEqual(restored.snapshot(), snap);
  assert.throws(() => p.configure({ mode: 'not-a-mode' }));
  assert.throws(() => p.configure({ protocol: 'not-a-protocol' }));
});
