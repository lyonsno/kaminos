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
import { readOwnerExperimentAddress, writeOwnerExperimentAddress } from '../owner-experiment-entry.mjs';
import { comparisonCrops, nativePixelX } from '../viewport-comparison.mjs';
import { pointerToNdc } from '../experiments/enamel-craquelure.experiment.mjs';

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
      assert.ok(crackedProfile.exposure.primerFraction > intactProfile.exposure.primerFraction + 0.005,
        `thermal cracks must expose intact primer floor (${crackedProfile.exposure.primerFraction} vs ${intactProfile.exposure.primerFraction})`);
      assert.equal(crackedProfile.exposure.steelFraction, 0,
        'thin-film enamel thermal cracks must stop at the primer interface and never gouge steel');
      assert.ok(crackedProfile.crackWalls > 0, 'crack-conforming shards must emit vertical vitreous cleavage walls');
      // Verify continuous crack propagation (2-broken-bond through-triangles exceed 1-broken-bond tips, guarding against floppy V-hinge bridges).
      const { nx: lnx, nz: lnz } = crackedSnap.config;
      const isBrk = (k, b) => ((crackedSnap.points[k * 4 + 3] | 0) & (1 << b)) !== 0;
      let tipTris = 0;
      let throughTris = 0;
      for (let j = 0; j < lnz - 1; j++) {
        const odd = (j & 1) !== 0;
        for (let i = 0; i < lnx - 1; i++) {
          const n00 = j * lnx + i, n10 = n00 + 1, n01 = (j + 1) * lnx + i, n11 = n01 + 1;
          const pair = !odd
            ? [[isBrk(n00, 1), isBrk(n10, 2), isBrk(n00, 0)], [isBrk(n10, 2), isBrk(n01, 0), isBrk(n10, 1)]]
            : [[isBrk(n00, 2), isBrk(n01, 0), isBrk(n00, 1)], [isBrk(n00, 1), isBrk(n10, 2), isBrk(n00, 0)]];
          for (const t of pair) {
            const c = t.filter(Boolean).length;
            if (c === 1) tipTris++;
            else if (c >= 2) throughTris++;
          }
        }
      }
      assert.ok(throughTris > tipTris, `Born shear stiffness must form continuous cracks (through=${throughTris}, tips=${tipTris})`);

      const intactSource = crackedReferenceSource(intactProfile, finishes, pose);
      const crackedSource = crackedReferenceSource(crackedProfile, finishes, pose);
      const crackedLayers = new Set(crackedSource.triangles.map(t => t.materialIndex));
      assert.deepEqual([...crackedLayers].sort(), [0, 1, 2], 'coupon with steel backing/rim, primer, and enamel must carry all three material layers');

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
  assert.throws(() => craquelurePanel(null), /must be an object/i);
  assert.throws(() => craquelurePanel([]), /must be an object/i);
  assert.throws(() => p.configure(null), /must be an object/i);
  assert.throws(() => p.configure([]), /must be an object/i);
});

test('shallow manual score is not deepened into steel by thermal cracking while deep manual score exposes steel', async () => {
  const { createThermalCrazeSolver } = await import(solverUrl);
  const { crackReliefProfile } = await import(couponUrl);
  const shallowScored = makeSheet(34, 'long');
  // Choose a score depth that cuts cleanly through enamel into primer along x=2.4 without reaching steel anywhere.
  const ci = Math.round(2.4 / recipe.pitch);
  let maxFilm = 0;
  let minTotal = Infinity;
  for (let cj = Math.round(1.6 / recipe.pitch); cj <= Math.round(3.6 / recipe.pitch); cj++) {
    for (let di = -4; di <= 4; di++) {
      const k = cj * recipe.nx + ci + di;
      const f = shallowScored.film[k];
      const p = shallowScored.primer ? shallowScored.primer[k] : recipe.primer;
      if (f > maxFilm) maxFilm = f;
      if (f + p < minTotal) minTotal = f + p;
    }
  }
  const shallowDepth = Math.min(minTotal - 2, maxFilm + 3);
  scoreSegment(shallowScored, [2.4, 2.0], [2.4, 3.2], shallowDepth);
  // Ensure the manual score itself exposes primer and zero steel before thermal cooling.
  let prePrimer = 0;
  let preSteel = 0;
  for (let k = 0; k < shallowScored.film.length; k++) {
    if (shallowScored.cut[k] <= 0.5) continue;
    const pH = shallowScored.primer ? shallowScored.primer[k] : recipe.primer;
    const rem = shallowScored.film[k] - shallowScored.cut[k];
    if (rem <= 0 && pH + rem > 0) prePrimer++;
    if (pH + rem <= 0) preSteel++;
  }
  assert.ok(prePrimer > 10, `shallow score fixture must expose primer, got ${prePrimer}`);
  assert.equal(preSteel, 0, 'shallow score fixture must expose primer only, not steel');

  const deepScored = makeSheet(34, 'long');
  // 110 um cut penetrates enamel and primer cleanly into the steel substrate.
  scoreSegment(deepScored, [2.2, 1.2], [2.2, 4.0], 110);

  await withKaminosGpu(async ({ device }) => {
    const opts = { protocol: 'kiln-cool', contraction: 0.09, toughness: 0.0024, adhesion: 0.032, relaxationSweeps: 80 };
    const sShallow = await createThermalCrazeSolver({ device, surface: shallowScored, options: opts });
    const sDeep = await createThermalCrazeSolver({ device, surface: deepScored, options: opts });
    try {
      await sShallow.advance(18);
      await sDeep.advance(18);
      const snapShallow = await sShallow.snapshot();
      const snapDeep = await sDeep.snapshot();
      assert.ok(snapShallow.scoreMask instanceof Uint32Array, 'snapshot must expose scoreMask to keep manual scores distinct from thermal cracks');
      assert.ok(snapShallow.scoreBreaks > 5, `shallow score through enamel must pre-sever lattice bonds, got ${snapShallow.scoreBreaks}`);
      const profShallow = crackReliefProfile(shallowScored, snapShallow);
      const profDeep = crackReliefProfile(deepScored, snapDeep);
      assert.equal(profShallow.exposure.steelFraction, 0, 'shallow primer-only manual score must not be deepened into steel by thermal cooling');
      assert.ok(profDeep.exposure.steelFraction > 0.001, 'deep manual mechanical score must still expose steel');
    } finally {
      sShallow.dispose();
      sDeep.dispose();
    }
  });
});

test('Compare-mode pointer mapping composes cleanly with viewport-comparison center-crop without double-mapping', () => {
  const box = { left: 100, top: 40, width: 1000, height: 600 };
  const crops = comparisonCrops(box.width, 2);
  // Left pane center (raw x = 250) and right pane center (raw x = 750) both translate to native x = 500 -> NDC 0.0.
  for (const rawX of [250, 750]) {
    const translatedClientX = box.left + nativePixelX(crops, rawX);
    const [ndcX, ndcY] = pointerToNdc(translatedClientX, box.top + 300, box);
    assert.ok(Math.abs(ndcX) < 1e-6, `pane center rawX=${rawX} must map to NDC 0, got ${ndcX}`);
    assert.ok(Math.abs(ndcY) < 1e-6, `vertical center must map to NDC 0, got ${ndcY}`);
  }
  // 1px left of pane center must stay ~-0.002 NDC, never jumping to +0.996.
  const leftOfCenterClientX = box.left + nativePixelX(crops, 249);
  const [nearCenterNdcX] = pointerToNdc(leftOfCenterClientX, box.top + 300, box);
  assert.ok(Math.abs(nearCenterNdcX - (-0.002)) < 1e-6, `1px left of center must map to -0.002, got ${nearCenterNdcX}`);
});

test('enamel-craquelure owner URL address preserves unbounded strokes and quenchSpots in the fragment route', () => {
  const largeStroke = {
    depth: 65,
    atStep: 6,
    points: Array.from({ length: 300 }, (_, i) => [0.5 + (i / 299) * 5.0, 2.6 + 0.4 * Math.sin(i * 0.1)]),
  };
  const href = writeOwnerExperimentAddress(
    'http://127.0.0.1:8480/?workspace=workbench&notes=0&experiment=enamel-craquelure',
    { id: 'enamel-craquelure', inputs: { strokes: [largeStroke], quenchSpots: [{ x: 2.0, z: 2.5, radius: 0.72, strength: 1.1, atStep: 4 }] } },
  );
  const url = new URL(href);
  assert.equal(url.searchParams.has('experiment'), false, 'enamel-craquelure state must leave query string');
  assert.equal(url.searchParams.has('experiment_inputs'), false, 'freehand strokes must not inflate HTTP query line');
  assert.ok(url.hash.includes('experiment=enamel-craquelure'), 'experiment must live in URL fragment');
  const parsed = readOwnerExperimentAddress({ search: url.search, hash: url.hash });
  assert.equal(parsed.id, 'enamel-craquelure');
  const inputs = JSON.parse(parsed.inputsText);
  assert.equal(inputs.strokes[0].points.length, 300);
  assert.equal(inputs.quenchSpots[0].atStep, 4);
});

test('Born-shear 2x2 block Jacobi stays unconditionally stable at minimum adhesion (0.008) without spurious fracture', async () => {
  const { createThermalCrazeSolver } = await import(solverUrl);
  const sheet = makeSheet(34, 'long');
  // Pre-score a tight diagonal band so isolated low-degree diagonal bond pairs exist at minimum UI adhesion.
  scoreSegment(sheet, [1.5, 2.0], [3.5, 3.0], 95);
  await withKaminosGpu(async ({ device }) => {
    const solver = await createThermalCrazeSolver({
      device,
      surface: sheet,
      options: {
        protocol: 'kiln-cool',
        contraction: 0.04,
        toughness: 0.01,
        adhesion: 0.008,
        variation: 0,
        relaxationSweeps: 96,
      },
    });
    try {
      await solver.advance(16);
      const snap = await solver.snapshot();
      assert.equal(snap.thermalBreaks, 0, `low-adhesion Born-shear relaxation must not oscillate into spurious fracture, got ${snap.thermalBreaks}`);
      assert.ok(snap.points.every(Number.isFinite), 'all node displacements must remain finite');
    } finally {
      solver.dispose();
    }
  });
});

test('refire normalizes mid-run Score strokes to step 0 and panel preview validates without mutating', async () => {
  const { craquelurePanel } = await import(panelUrl);
  const { normalizeRefirePatch } = await import('../experiments/enamel-craquelure.experiment.mjs');
  const p = craquelurePanel({ steps: 24 });
  p.addStroke({ points: [[1.2, 2.0], [3.8, 2.0]], depth: 95, atStep: 24 });
  p.addQuenchSpot({ x: 2.0, z: 2.5, radius: 0.72, strength: 1.1, atStep: 12 });

  const patchDropSpots = normalizeRefirePatch(p.state, false);
  assert.equal(patchDropSpots.steps, 0);
  assert.equal(patchDropSpots.quenchSpots.length, 0);
  assert.equal(patchDropSpots.strokes.length, 1);
  assert.equal(patchDropSpots.strokes[0].atStep, 0, 'refire must retain manual score strokes normalized to step 0');

  const patchKeepSpots = normalizeRefirePatch(p.state, true);
  assert.equal(patchKeepSpots.quenchSpots.length, 1);
  assert.equal(patchKeepSpots.quenchSpots[0].atStep, 0);
  assert.equal(patchKeepSpots.strokes[0].atStep, 0);

  // validatePatch must reject invalid non-solver & solver patches without mutating state.
  const before = p.snapshot();
  assert.throws(() => p.validatePatch({ mode: 'bogus' }), /Unknown craquelure response mode/);
  assert.throws(() => p.validatePatch({ unknownKey: 1 }), /Unknown craquelure control/);
  assert.throws(() => p.validatePatch({ load: 2.5 }), /Invalid peel load/);
  assert.deepEqual(p.snapshot(), before, 'failed validatePatch must not mutate panel state');
});

test('dynamic crack-conforming geometry stays aligned for three-mesh-bvh indirect navigation indexing', async () => {
  const { BufferGeometry, BufferAttribute } = await import('../lib/three.core.js');
  const { MeshBVH } = await import('../node_modules/three-mesh-bvh/build/index.module.js');
  const { createThermalCrazeSolver } = await import(solverUrl);
  const { crackReliefProfile, buildCrackedCouponData } = await import(couponUrl);
  const sheet = makeSheet(34, 'long');
  await withKaminosGpu(async ({ device }) => {
    const solver = await createThermalCrazeSolver({ device, surface: sheet, options: {} });
    try {
      await solver.advance(24);
      const snap = await solver.snapshot();
      const prof = crackReliefProfile(sheet, snap);
      const data = buildCrackedCouponData(prof);
      try {
        const parts = [data.enamelGeom, data.wallGeom, data.subGeom, data.sideGeoms[0], data.sideGeoms[1], data.backGeom];
        const totalVerts = parts.reduce((n, g) => n + g.attributes.position.count, 0);
        const totalIdx = parts.reduce((n, g) => n + g.index.count, 0);
        assert.equal(totalIdx % 3, 0, 'combined shard index count must be a multiple of 3');
        const capV = Math.max(240000, Math.ceil(totalVerts * 1.4));
        const capI = Math.ceil(Math.max(480000, totalIdx * 1.4) / 12) * 12;
        assert.equal(capI % 3, 0);
        const pos = new Float32Array(capV * 3);
        const idx = new Uint32Array(capI);
        let vOff = 0, iOff = 0;
        for (const g of parts) {
          pos.set(g.attributes.position.array, vOff * 3);
          for (let m = 0; m < g.index.array.length; m++) idx[iOff + m] = g.index.array[m] + vOff;
          vOff += g.attributes.position.count;
          iOff += g.index.array.length;
        }
        const geo = new BufferGeometry();
        geo.setAttribute('position', new BufferAttribute(pos, 3));
        geo.setIndex(new BufferAttribute(idx, 1));
        geo.addGroup(0, totalIdx, 0);
        const bvh = new MeshBVH(geo, { indirect: true });
        assert.ok(bvh.indirect, 'indirect navigation BVH must build without Uint32Array alignment error');
      } finally {
        data.dispose();
      }
    } finally {
      solver.dispose();
    }
  });
});
