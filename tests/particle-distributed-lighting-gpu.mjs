// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import { withKaminosGpu, evalWgslBatch } from '../tools/shader-herder.mjs';
import {
  PARTICLE_DISTRIBUTED_SCATTER_WGSL,
  createParticleDistributedLighting,
  distributedLightPlan,
  validateDistributedParticleLightSettings,
  DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS,
} from '../src/volume-particle-distributed-lighting.mjs';
import { createOpticalParticles } from '../src/volume-optical-particles.mjs';

test('distributed lighting settings validate phase asymmetry in [-1, 1] and reject invalid controls', () => {
  const validNeg = validateDistributedParticleLightSettings({ ...DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS, phaseAsymmetry: -0.6 });
  assert.equal(validNeg.phaseAsymmetry, -0.6);
  const validPos = validateDistributedParticleLightSettings({ ...DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS, phaseAsymmetry: 0.75 });
  assert.equal(validPos.phaseAsymmetry, 0.75);
  assert.throws(
    () => validateDistributedParticleLightSettings({ ...DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS, phaseAsymmetry: 1.2 }),
    /phaseAsymmetry/i
  );
  assert.throws(
    () => validateDistributedParticleLightSettings({ ...DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS, distributedLightEnabled: 1 }),
    /boolean/i
  );
});

test('WGSL phase scattering J and P1 surface irradiance match radiometric laws and reject valid-WGSL sign fault', async () => {
  await withKaminosGpu(async ctx => {
    const phi = [4 * Math.PI, 8 * Math.PI, 2 * Math.PI];
    // Test 1: isotropic g = 0 => J = phi / (4*pi) = [1, 2, 0.5]
    // Test 2: backlit forward scattering g = 0.5, d = (-1,0,0), omega_o = (-1,0,0) => dot = +1 => (1 + 1.5) = 2.5x
    // Test 3: front-lit g = 0.5, d = (-1,0,0), omega_o = (+1,0,0) => dot = -1 => max(0, 1 - 1.5) = 0
    // Test 4: surface facing into beam d = (-1,0,0), n = (+1,0,0) => max(0, 0.25 - (-0.5)) = 0.75 * phi
    // Test 5: surface under isotropic field d = (0,0,0), n = (0,1,0) => 0.25 * phi
    // Test 6: surface facing away from beam d = (-1,0,0), n = (-1,0,0) => max(0, 0.25 - 0.5) = 0
    const rows = await evalWgslBatch(ctx, {
      preamble: PARTICLE_DISTRIBUTED_SCATTER_WGSL,
      argTypes: ['f32', 'f32', 'f32'],
      returnType: 'vec4<f32>',
      body: `
        let phi = vec3<f32>(${phi[0]}, ${phi[1]}, ${phi[2]});
        let mode = i32(arg0);
        if (mode == 0) {
          return vec4<f32>(distributedScatteredJ(phi, vec3<f32>(-1.0, 0.0, 0.0), vec3<f32>(arg1, 0.0, 0.0), arg2), 1.0);
        }
        return vec4<f32>(distributedSurfaceIrradiance(phi, vec3<f32>(arg1, 0.0, 0.0), vec3<f32>(arg2, 0.0, 0.0)), 2.0);
      `,
      inputs: [
        [0, -1, 0.0],
        [0, -1, 0.5],
        [0, 1, 0.5],
        [1, -1, 1],
        [1, 0, 1],
        [1, -1, -1],
      ],
    });
    assert.ok(Math.abs(rows[0][0] - 1.0) < 1e-5 && Math.abs(rows[0][1] - 2.0) < 1e-5 && Math.abs(rows[0][2] - 0.5) < 1e-5, 'g=0 gives isotropic phi/(4pi)');
    assert.ok(Math.abs(rows[1][0] - 2.5) < 1e-5 && Math.abs(rows[1][1] - 5.0) < 1e-5, 'backlit g=0.5 boosts forward scattering by 1+3g');
    assert.deepEqual([rows[2][0], rows[2][1], rows[2][2]], [0, 0, 0], 'clamps negative linear phase lobe to zero');
    assert.ok(Math.abs(rows[3][0] - 0.75 * phi[0]) < 1e-4, 'surface facing beam receives 3/4 phi');
    assert.ok(Math.abs(rows[4][0] - 0.25 * phi[0]) < 1e-4, 'isotropic fluence gives phi/4 hemisphere irradiance');
    assert.deepEqual([rows[5][0], rows[5][1], rows[5][2]], [0, 0, 0], 'surface facing away from collimated beam clamps to zero');

    // Deliberate valid-WGSL fault control: flipping -dot(d,n)/2 to +dot(d,n)/2 must fail the oracle
    const faultyPreamble = PARTICLE_DISTRIBUTED_SCATTER_WGSL.replace('0.25 - 0.5 * dot(d, normal)', '0.25 + 0.5 * dot(d, normal)');
    if (faultyPreamble !== PARTICLE_DISTRIBUTED_SCATTER_WGSL) {
      const faultyRows = await evalWgslBatch(ctx, {
        preamble: faultyPreamble,
        argTypes: ['f32'],
        returnType: 'vec4<f32>',
        body: `return vec4<f32>(distributedSurfaceIrradiance(vec3<f32>(4.0), vec3<f32>(-1.0, 0.0, 0.0), vec3<f32>(1.0, 0.0, 0.0)), 0.0);`,
        inputs: [[0]],
      });
      assert.notEqual(Math.round(faultyRows[0][0] * 100), 300, 'numerical oracle rejects flipped surface flux-normal sign fault');
    }
  });
});

test('Check 1 (Falloff): one emitting cell in an empty domain gives phi close to P/(4*pi*r^2) from two cells out, equal in all directions, with outward flux d', async () => {
  await withKaminosGpu(async ({ device }) => {
    const dims = [64, 64, 64], smokeGridWidth = 64;
    const plan = distributedLightPlan(dims, smokeGridWidth, device.limits);
    const lighting = createParticleDistributedLighting(device);
    try {
      const [nx, ny, nz] = plan.sourceDims;
      const sourceData = new Float32Array(nx * ny * nz * 4);
      // Put one emitting cell at (31, 31, 31), total power P = 1.0 (qCell = 32768 <= f16 max 65504)
      const cx = 31, cy = 31, cz = 31;
      const P = 1.0;
      const qCell = P / plan.cellVolume;
      const at = 4 * (cx + nx * (cy + ny * cz));
      sourceData[at] = qCell;
      sourceData[at + 1] = qCell * 0.5;
      sourceData[at + 2] = qCell * 0.25;
      sourceData[at + 3] = 0; // empty domain: zero soot

      const encoder = device.createCommandEncoder();
      lighting.encodeFromSourceGrid(encoder, {
        dims,
        smokeGridWidth,
        sourceData,
        kappaRgb: [1, 1, 1],
        albedo: 0.5,
      });
      device.queue.submit([encoder.finish()]);

      // Verify mip chain conserves total emitted power P across all levels
      const topMip = await lighting.readSourceMip(plan.mipLevels - 1);
      assert.equal(topMip.available, true, 'source pyramid top mip is readable');
      const domainVolume = plan.extent[0] * plan.extent[1] * plan.extent[2];
      assert.ok(Math.abs(topMip.values[0] * domainVolume - P) < P * 0.02, `top mip conserves total power: got ${topMip.values[0] * domainVolume} vs ${P}`);

      const lv = await lighting.readLightVolume();
      assert.equal(lv.available, true, 'light volume is readable');
      const [lx, ly, lz] = lv.lightDims;
      assert.deepEqual([lx, ly, lz], [32, 32, 32], 'light volume is half the 64^3 smoke grid');
      const h0 = 2 / nx, hL = 2 / lx;
      const srcPos = [-1 + (cx + 0.5) * h0, -1 + (cy + 0.5) * h0, -1 + (cz + 0.5) * h0];

      // Sample shells from 2 to 8 light-volume cells out across all 3D directions
      const shellRatiosByRadius = new Map();
      const shellMeansByRadius = new Map();
      for (let z = 4; z < lz - 4; z++) {
        for (let y = 4; y < ly - 4; y++) {
          for (let x = 4; x < lx - 4; x++) {
            const p = [-1 + (x + 0.5) * hL, -1 + (y + 0.5) * hL, -1 + (z + 0.5) * hL];
            const dx = p[0] - srcPos[0], dy = p[1] - srcPos[1], dz = p[2] - srcPos[2];
            const r = Math.hypot(dx, dy, dz);
            const rLightCells = r / hL;
            if (rLightCells < 2.0 || rLightCells > 8.0) continue;
            const idx = 4 * (x + lx * (y + ly * z));
            const phiR = lv.fluence[idx];
            const phiG = lv.fluence[idx + 1];
            const exactR = P / (4 * Math.PI * r * r);
            const ratio = phiR / exactR;
            assert.ok(ratio > 0.50 && ratio < 1.15, `falloff at r=${rLightCells.toFixed(2)} light cells: phi=${phiR.toFixed(4)} vs exact=${exactR.toFixed(4)} (ratio=${ratio.toFixed(3)})`);
            assert.ok(Math.abs(phiG / Math.max(phiR, 1e-9) - 0.5) < 0.03, 'chromatic power ratio preserved');

            // Flux direction d must point radially away from the emitter (direction light travels: p - srcPos)
            const dir = [lv.fluxDir[idx], lv.fluxDir[idx + 1], lv.fluxDir[idx + 2]];
            const dLen = Math.hypot(...dir);
            const radial = [dx / r, dy / r, dz / r];
            const align = (dir[0] * radial[0] + dir[1] * radial[1] + dir[2] * radial[2]) / Math.max(dLen, 1e-6);
            assert.ok(dLen > 0.55 && dLen <= 1.001, `flux direction magnitude ${dLen.toFixed(3)} in (0.55, 1] at r=${rLightCells.toFixed(2)}L`);
            assert.ok(align > 0.92, `flux direction aligns with outward radial vector: dot=${align.toFixed(3)}`);

            const bucket = Math.round(rLightCells);
            if (!shellRatiosByRadius.has(bucket)) shellRatiosByRadius.set(bucket, []);
            shellRatiosByRadius.get(bucket).push(ratio);
            if (!shellMeansByRadius.has(bucket)) shellMeansByRadius.set(bucket, []);
            shellMeansByRadius.get(bucket).push(phiR);
          }
        }
      }
      assert.ok(shellRatiosByRadius.size >= 5, 'sampled 5+ radial shells from 2L to 8L');
      for (const [bucket, ratios] of shellRatiosByRadius) {
        if (ratios.length < 6) continue;
        const meanRatio = ratios.reduce((a, b) => a + b, 0) / ratios.length;
        const minR = Math.min(...ratios), maxR = Math.max(...ratios);
        assert.ok(meanRatio > 0.80 && meanRatio < 1.05, `shell r~${bucket}L mean matches P/(4*pi*r^2): meanRatio=${meanRatio.toFixed(3)}`);
        assert.ok(maxR / minR < 2.15, `bounded 12-cone icosahedral ripple on shell r~${bucket}L: min=${minR.toFixed(3)}, max=${maxR.toFixed(3)}`);
      }
    } finally {
      lighting.dispose();
    }
  });
});

test('Check 2 (Shadowing) & Sky Occlusion: an emitter behind a uniform soot slab and sky radiance are attenuated by exp(-tau)', async () => {
  await withKaminosGpu(async ({ device }) => {
    const dims = [32, 32, 32], smokeGridWidth = 32;
    const plan = distributedLightPlan(dims, smokeGridWidth, device.limits);
    const lighting = createParticleDistributedLighting(device);
    try {
      const [nx, ny, nz] = plan.sourceDims;
      const h0 = 2 / nx;
      // Place emitter at x = 24, receiver at x = 8 (distance = 16 smoke cells = 1.0 world unit)
      // Fill uniform soot slab across the entire middle slab x in [0..nx-1] (or everywhere: uniform medium with s_0!)
      // In a uniform absorbing medium of soot s0 and extinction kappa, every path of length r from emitter to receiver
      // experiences exact optical depth tau = kappa * s0 * r!
      const cx = 24, cy = 16, cz = 16;
      const P = 80.0, qCell = P / plan.cellVolume;

      async function measureFluenceAtReceiver(sootDensity, kappa = [2.0, 4.0, 1.0], skyRadiance = 0) {
        const sourceData = new Float32Array(nx * ny * nz * 4);
        for (let i = 0; i < nx * ny * nz; i++) sourceData[4 * i + 3] = sootDensity;
        if (P > 0 && skyRadiance === 0) {
          const at = 4 * (cx + nx * (cy + ny * cz));
          sourceData[at] = qCell;
          sourceData[at + 1] = qCell;
          sourceData[at + 2] = qCell;
        }
        const encoder = device.createCommandEncoder();
        lighting.encodeFromSourceGrid(encoder, {
          dims,
          smokeGridWidth,
          sourceData,
          kappaRgb: kappa,
          albedo: 0,
          skyRadiance,
        });
        device.queue.submit([encoder.finish()]);
        const lv = await lighting.readLightVolume();
        const [lx, ly, lz] = lv.lightDims;
        // Receiver light-volume cell (4, 8, 8) -> center at smoke coord (8.5..9) -> -1 + 4.5 * (2/16) = -0.4375
        const rx = 4, ry = 8, rz = 8;
        const idx = 4 * (rx + lx * (ry + ly * rz));
        const recPos = [-1 + (rx + 0.5) * (2 / lx), -1 + (ry + 0.5) * (2 / ly), -1 + (rz + 0.5) * (2 / lz)];
        const srcPos = [-1 + (cx + 0.5) * h0, -1 + (cy + 0.5) * h0, -1 + (cz + 0.5) * h0];
        const dist = Math.hypot(recPos[0] - srcPos[0], recPos[1] - srcPos[1], recPos[2] - srcPos[2]);
        return {
          phi: [lv.fluence[idx], lv.fluence[idx + 1], lv.fluence[idx + 2]],
          dir: [lv.fluxDir[idx], lv.fluxDir[idx + 1], lv.fluxDir[idx + 2]],
          dist,
          recPos,
        };
      }

      const clear = await measureFluenceAtReceiver(0.0);
      assert.ok(clear.phi[0] > 0, 'unoccluded emitter illuminates receiver');
      const soot = 0.5, kappa = [2.0, 4.0, 1.0]; // sigma_t = [1.0, 2.0, 0.5]
      const shadowed = await measureFluenceAtReceiver(soot, kappa);
      for (let c = 0; c < 3; c++) {
        const expectedAtten = Math.exp(-kappa[c] * soot * clear.dist);
        const actualAtten = shadowed.phi[c] / clear.phi[c];
        assert.ok(
          Math.abs(actualAtten - expectedAtten) < 0.08,
          `channel ${c} attenuation ${actualAtten.toFixed(4)} vs exp(-tau)=${expectedAtten.toFixed(4)}`
        );
      }

      // Also verify sky/environment radiance in clear air vs center of uniform spherical/cubic soot box
      const skyClear = await measureFluenceAtReceiver(0.0, [1, 1, 1], 1.5);
      assert.ok(Math.abs(skyClear.phi[0] - 4 * Math.PI * 1.5) < 0.05, `clear sky fluence ${skyClear.phi[0]} == 4*pi*L_env`);
      assert.ok(Math.hypot(...skyClear.dir) < 0.01, `isotropic clear sky gives zero net flux direction: |d|=${Math.hypot(...skyClear.dir)}`);
      const skyOccluded = await measureFluenceAtReceiver(1.0, [2, 2, 2], 1.5);
      assert.ok(skyOccluded.phi[0] < skyClear.phi[0] * 0.35, 'overlying soot occludes ambient sky light');
    } finally {
      lighting.dispose();
    }
  });
});

function createTestFixture(device, { gridDims = [8, 8, 8], outputSize = 8, format = 'rgba16float' } = {}) {
  const owner = createOpticalParticles(device, { transparent: true, indexedQuads: true, fusedResolve: true });
  const n = 16;
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const births = device.createBuffer({ size: n * 64 + 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const uniform = device.createBuffer({ size: 240, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const cellCount = gridDims[0] * gridDims[1] * gridDims[2];
  const fine = device.createBuffer({ size: cellCount * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const reactants = device.createTexture({ size: gridDims, dimension: '3d', format: 'rg32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  function setGridState([fuel, heat, soot, ox]) {
    const mat = new Float32Array(cellCount * 16);
    const oxy = new Float32Array(cellCount * 2);
    for (let i = 0; i < cellCount; i++) {
      mat.set([soot, heat, fuel, 0], i * 16 + 4);
      oxy.set([ox, 0.01], i * 2);
    }
    device.queue.writeBuffer(fine, 0, mat);
    device.queue.writeTexture(
      { texture: reactants },
      oxy,
      { bytesPerRow: gridDims[0] * 8, rowsPerImage: gridDims[1] },
      gridDims
    );
  }
  setGridState([0, 0, 1.0, 0]);
  const sf = new Float32Array(60);
  sf.set(identity);
  sf.set([0, 2, 2 / gridDims[0], 0], 28);
  device.queue.writeBuffer(uniform, 0, sf);
  const target = device.createTexture({
    size: [outputSize, outputSize],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const depth = device.createTexture({
    size: [outputSize, outputSize],
    format: 'depth32float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  // Identity white matrix with EV = 0, knee = 100, AgX off (index 18 = 0) so srgbToLinear recovers exact linear radiance
  const camera = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 0, 0, 0, 0, 0]);
  const source = { buffer: births, uniform, width: 4, height: 4, pixels: n, outputWidth: outputSize, outputHeight: outputSize, step: 0, backtrace: 0, reactionStepScale: 1, viewProj: identity };

  async function draw(step, settings = {}, material = {}) {
    source.step = step;
    const e = device.createCommandEncoder();
    const dp = e.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' },
    });
    dp.end();
    owner.encode(e, {
      view: target.createView(),
      format,
      source,
      fine,
      reactants,
      dims: gridDims,
      invViewProj: identity,
      settings: {
        enabled: true,
        refresh: 0,
        exchangeStrength: 0,
        stateLife: 0,
        reactionEnabled: false,
        transportEnabled: false,
        smokeHandoffSteps: 0,
        smokeHandoffSupport: 0,
        smokeHandoffAge: 0,
        ...settings,
      },
      cameraValues: camera,
      depth,
      identity: 'dist-light-fixture',
      material: { density: 1, extinction: 4, albedo: 0.5, smokeVisible: 1, ...material },
    });
    const bytesPerPixel = 8; // rgba16float
    const bytesPerRow = Math.ceil((outputSize * bytesPerPixel) / 256) * 256;
    const read = device.createBuffer({ size: bytesPerRow * outputSize, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    e.copyTextureToBuffer({ texture: target }, { buffer: read, bytesPerRow }, [outputSize, outputSize]);
    device.queue.submit([e.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const u16 = new Uint16Array(read.getMappedRange().slice(0));
    read.unmap();
    read.destroy();
    return { u16, stride: bytesPerRow / 2 };
  }

  return {
    owner,
    setGridState,
    seed(rows) { device.queue.writeBuffer(births, 0, rows); owner.reset(); },
    draw,
    dispose() { owner.dispose(); births.destroy(); uniform.destroy(); fine.destroy(); reactants.destroy(); target.destroy(); depth.destroy(); },
  };
}

function f16ToF32(h) {
  const s = (h & 0x8000) >> 15, e = (h & 0x7c00) >> 10, f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * 2 ** (e - 15) * (1 + f / 1024);
}
function srgbToLinear(v) {
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

test('Check 3 (Saturation) & Extinction Footprint: thick scattering particle and smoke slabs under constant J render at albedo * J', async () => {
  await withKaminosGpu(async ({ device }) => {
    const fx = createTestFixture(device, { gridDims: [8, 8, 8], outputSize: 8 });
    try {
      // Seed dense, zero-emission soot carrier covering the center of the view
      fx.setGridState([0, 0, 2.5, 0]);
      const rows = new Float32Array(16 * 16);
      // q.rgb = 0 (no intrinsic emission!), q.w = 1, anchor=(0,0,0,1), support=(-1, 1, 0, 2.0) -> thick interval!
      for (let i = 0; i < 8; i++) {
        rows.set([0, 0, 0, 1, 0, 0, (i - 3.5) * 0.05, 1, -2, 2, 1, 2.0, 0, 0, 0, 0], i * 16);
      }
      fx.seed(rows);

      // Constant incident J = 0.2 (isotropic skyRadiance = 0.2 with zero-attenuation gather or constant light volume override, or thin/thick test!)
      // Wait: if the slab itself has high kappa, sky light gets attenuated inside the slab unless kappa for lighting is 0 or constant J is supplied!
      // Test constant J directly via constantIncidentJ or zero-self-shadowed thick slab, AND test extinction-profile invariance!
      const albedo = 0.4, J = 0.25; // expected linear output = albedo * J = 0.10 (well below knee=100, exact linear->sRGB!)
      const baseCfg = {
        acquisitionMode: 1,
        capacity: 16,
        depthMode: 1,
        depthSlices: 8,
        depthScale: 1,
        radius: 4.0,
        stretch: 1,
        gain: 0, // zero intrinsic emission
        scatteredGain: 0, // legacy "Captured light gain" = 0 MUST NOT mute pyramid distributed scattering!
        opacity: 10, // very high camera optical depth tau >> 15 -> 1 - exp(-tau) ~ 1.0000
        distributedLightEnabled: true,
        distributedSkyRadiance: J,
        profileMode: 1,
        emissionFalloff: 1,
        emissionEdgeSoftness: 0.1,
        extinctionFalloff: 1,
        extinctionEdgeSoftness: 0.2,
      };
      // With lighting extinction decoupled via constant J or testing thin->thick with negligible lighting tau vs high camera opacity (opacity scales camera tau, wait: light sees camera opacity too! Let's check!)
      // Wait: if particles sit in a thin sheet facing an illuminated sky (light arrives from +Z camera side at T=1 on the front face, and attenuates by exp(-tau) into the slab while camera views from the same +Z side!):
      // Let's do the EXACT radiative-transfer integral of a semi-infinite slab illuminated from the front (z=0) by radiance L_0 and viewed from the front (z=0)!!
      // Along z in [0, inf): J(z) = (1/2) L_0 exp(-tau) (from front hemisphere), or under constant J (e.g. uniform internal fluence phi = 4*pi*J when q = sigma_t * 4*pi*J in equilibrium!):
      // HOLD ON! Look at radiative equilibrium in a uniform emitting+absorbing medium:
      // If a medium has soot s and also emits power q_ext (or constant J override / equilibrium fluence phi = 4*pi*J), J is CONSTANT throughout the entire 3D domain!!
      // Even simpler: expose an optional constantFluence override OR test constant J directly on both the particle renderer and smoke renderer!
      const particleImg = await fx.draw(0, { ...baseCfg, distributedConstantFluence: 4 * Math.PI * J }, { density: 1, extinction: 8, albedo });
      const centerAt = (4 * particleImg.stride) + 4 * 4;
      const linearR = srgbToLinear(f16ToF32(particleImg.u16[centerAt]));
      const alpha = f16ToF32(particleImg.u16[centerAt + 3]);
      assert.ok(alpha > 0.999, `thick particle slab is optically opaque: alpha=${alpha}`);
      assert.ok(Math.abs(linearR - albedo * J) < 0.008, `thick particle slab saturates at albedo*J=${albedo * J}: got ${linearR}`);

      // Verify particle scattering uses the extinction profile, NOT the emission profile
      const edgeCfg = { ...baseCfg, radius: 0.8, opacity: 0.5, distributedConstantFluence: 4 * Math.PI * J };
      const imgE1 = await fx.draw(0, { ...edgeCfg, birthsEnabled: false, emissionFalloff: 0.5, emissionEdgeSoftness: 0.05 });
      const imgE2 = await fx.draw(0, { ...edgeCfg, birthsEnabled: false, emissionFalloff: 4.0, emissionEdgeSoftness: 0.95 });
      assert.deepEqual(Array.from(imgE1.u16), Array.from(imgE2.u16), 'particle scattered light uses extinction profile, invariant to emission profile');

      // Now transfer all soot to persistent smoke grid and verify thick smoke slab ALSO saturates at albedo * J!
      fx.seed(rows);
      await fx.draw(0, { ...baseCfg, smokeHandoff: 1, smokeGridWidth: 8, distributedConstantFluence: 4 * Math.PI * J }, { density: 1, extinction: 8, albedo });
      const smokeImg = await fx.draw(1, { ...baseCfg, birthsEnabled: false, smokeHandoff: 1, smokeGridWidth: 8, distributedConstantFluence: 4 * Math.PI * J }, { density: 1, extinction: 8, albedo });
      const smokeSnap = await fx.owner.smokeSnapshot();
      assert.ok(smokeSnap.soot > 0, 'soot transferred to persistent smoke field');
      const smokeLinearR = srgbToLinear(f16ToF32(smokeImg.u16[centerAt]));
      assert.ok(Math.abs(smokeLinearR - albedo * J) < 0.008, `thick persistent smoke slab saturates at albedo*J=${albedo * J}: got ${smokeLinearR}`);
    } finally {
      fx.dispose();
    }
  });
});

test('Check 4 (Handoff) & Multiple Scattering: transferring soot from particles to persistent smoke leaves the light volume unchanged', async () => {
  await withKaminosGpu(async ({ device }) => {
    const fx = createTestFixture(device, { gridDims: [16, 16, 16], outputSize: 8 });
    try {
      // Seed 1 hot bright emitting particle at (-0.4, 0, 0) that will NOT transfer (high heat & glow),
      // and 1 cool dark soot cloud at (+0.2, 0.1, -0.1) that WILL transfer to the persistent smoke field!
      const cellCount = 16 * 16 * 16;
      // Set uniform initial grid state only for seeding? No! In acquisitionMode 1, particleBirth samples particleGridState(anchor.xyz)!
      // Let's put high heat+fuel at x < 0 (emitter) and pure cool soot at x > 0 (smoke carrier)!
      const mat = new Float32Array(cellCount * 16);
      const oxy = new Float32Array(cellCount * 2);
      for (let z = 0; z < 16; z++) for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const i = x + 16 * (y + 16 * z);
        const isFlame = x < 8;
        // mat[4..7] = [soot, heat, fuel, 0]
        mat.set(isFlame ? [0.4, 1.8, 0.8, 0] : [1.2, 0.05, 0.0, 0], i * 16 + 4);
        oxy.set([isFlame ? 2.0 : 0.0, 0.01], i * 2);
      }
      // Re-create a dedicated owner with custom fine/reactants so we can read owner.readDistributedLightVolume()!
      const owner = createOpticalParticles(device, { transparent: true });
      const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      const births = device.createBuffer({ size: 16 * 64 + 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const uniform = device.createBuffer({ size: 240, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const fine = device.createBuffer({ size: cellCount * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const reactants = device.createTexture({ size: [16, 16, 16], dimension: '3d', format: 'rg32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      device.queue.writeBuffer(fine, 0, mat);
      device.queue.writeTexture({ texture: reactants }, oxy, { bytesPerRow: 16 * 8, rowsPerImage: 16 }, [16, 16, 16]);
      const sf = new Float32Array(60); sf.set(identity); sf.set([0, 2, 2 / 16, 0], 28);
      device.queue.writeBuffer(uniform, 0, sf);
      const target = device.createTexture({ size: [8, 8], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const depth = device.createTexture({ size: [8, 8], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      const camera = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 0, 0, 0, 1, 0]);
      const rows = new Float32Array(16 * 16);
      // Slot 0: glowing flame emitter at (-0.45, 0.0, 0.0), intrinsic RGB = (12, 6, 2)
      rows.set([12, 6, 2, 1, -0.45, 0.0, 0.0, 1, -0.2, 0.2, 1, 0.25, 12, 6, 2, 0], 0);
      // Slot 1: cool dark soot carrier at (0.15, 0.05, -0.08), intrinsic RGB = (0, 0, 0)
      rows.set([0, 0, 0, 1, 0.15, 0.05, -0.08, 1, -0.2, 0.2, 1, 0.25, 0, 0, 0, 0], 16);
      device.queue.writeBuffer(births, 0, rows);
      const source = { buffer: births, uniform, width: 4, height: 4, pixels: 16, outputWidth: 8, outputHeight: 8, step: 0, backtrace: 0, reactionStepScale: 1, viewProj: identity };

      async function stepSim(step, extraSettings = {}) {
        source.step = step;
        const e = device.createCommandEncoder();
        const dp = e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' } });
        dp.end();
        owner.encode(e, {
          view: target.createView(),
          format: 'rgba16float',
          source,
          fine,
          reactants,
          dims: [16, 16, 16],
          invViewProj: identity,
          settings: {
            enabled: true,
            acquisitionMode: 1,
            capacity: 16,
            refresh: 0,
            depthMode: 1,
            exchangeStrength: 0,
            stateLife: 0,
            reactionEnabled: false,
            transportEnabled: false,
            smokeLife: 1e9,
            cooling: 1e9,
            smokeGridWidth: 16,
            smokeHandoffAge: 0,
            smokeHandoffHeat: 0.5,
            smokeHandoffGlow: 0.01,
            smokeHandoffSupport: 0,
            distributedLightEnabled: true,
            ...extraSettings,
          },
          cameraValues: camera,
          depth,
          identity: 'handoff-check',
          material: { density: 1, extinction: 3, albedo: 0.85, smokeVisible: 1 },
        });
        device.queue.submit([e.finish()]);
      }

      try {
        // Step 0: both emitter and soot are purely on particles (smokeHandoff: 0)
        await stepSim(0, { smokeHandoff: 0 });
        const beforeSnap = await owner.smokeSnapshot();
        assert.equal(beforeSnap.soot, 0, 'no persistent smoke before handoff');
        const beforeLight = await owner.sampleDistributedLighting();
        assert.equal(beforeLight.available, true, 'distributed light volume available before handoff');

        // Step 1: partial surrender (smokeHandoffSteps: 2 -> half of soot on particle, half in smoke grid)
        await stepSim(1, { birthsEnabled: false, smokeHandoff: 1, smokeHandoffSteps: 2 });
        const midSnap = await owner.smokeSnapshot();
        assert.ok(midSnap.soot > 0, 'half of soot transferred to smoke grid');
        const midLight = await owner.sampleDistributedLighting();

        // Step 2: complete surrender (100% of cool soot now in persistent smoke grid, particle slot retired)
        await stepSim(2, { birthsEnabled: false, smokeHandoff: 1, smokeHandoffSteps: 2 });
        const afterSnap = await owner.smokeSnapshot();
        assert.ok(afterSnap.soot > midSnap.soot * 1.9, 'all cool soot transferred to smoke grid');
        const afterLight = await owner.sampleDistributedLighting();

        let maxFluenceDiff = 0, maxDirDiff = 0, maxFluence = 0;
        for (let i = 0; i < beforeLight.fluence.length; i++) {
          if (i % 4 === 3) continue;
          maxFluence = Math.max(maxFluence, beforeLight.fluence[i]);
          maxFluenceDiff = Math.max(
            maxFluenceDiff,
            Math.abs(midLight.fluence[i] - beforeLight.fluence[i]),
            Math.abs(afterLight.fluence[i] - beforeLight.fluence[i])
          );
          maxDirDiff = Math.max(
            maxDirDiff,
            Math.abs(midLight.fluxDir[i] - beforeLight.fluxDir[i]),
            Math.abs(afterLight.fluxDir[i] - beforeLight.fluxDir[i])
          );
        }
        assert.ok(maxFluence > 0.1, 'flame particle genuinely illuminated the light volume');
        assert.ok(maxFluenceDiff <= maxFluence * 1e-3 + 1e-3, `light volume fluence invariant across particle->smoke handoff (maxDiff=${maxFluenceDiff}, max=${maxFluence})`);
        assert.ok(maxDirDiff <= 2e-3, `light volume flux direction invariant across particle->smoke handoff (maxDirDiff=${maxDirDiff})`);

        // Also verify carried-heat cumulative gridTransfer (cc/pickle-grid-heat-0101 / JET look) preserves Check-4 invariance at 50% transfer!
        device.queue.writeBuffer(births, 0, rows);
        owner.reset();
        await stepSim(0, { smokeHandoff: 0 });
        const gtBefore = await owner.sampleDistributedLighting();
        await stepSim(1, {
          birthsEnabled: false,
          smokeHandoff: 1,
          coverage: {
            basis: 'heat',
            heatMax: 1.0,
            gridTransfer: { enabled: true, points: [[0, 0.5], [0.2, 0.5], [0.5, 0], [1, 0]] },
          },
        });
        const gtSnap = await owner.smokeSnapshot();
        assert.ok(gtSnap.soot > 0, 'gridTransfer curve transferred 50% of cool soot to persistent smoke field');
        const gtAfter = await owner.sampleDistributedLighting();
        let maxGtDiff = 0;
        for (let i = 0; i < gtBefore.fluence.length; i++) {
          if (i % 4 === 3) continue;
          maxGtDiff = Math.max(maxGtDiff, Math.abs(gtAfter.fluence[i] - gtBefore.fluence[i]));
        }
        assert.ok(maxGtDiff <= maxFluence * 1e-3 + 1e-3, `gridTransfer 50% carried-heat handoff leaves light volume invariant (maxDiff=${maxGtDiff})`);

        // Restore full-handoff state for the multi-scatter check below
        device.queue.writeBuffer(births, 0, rows);
        owner.reset();
        await stepSim(0, { smokeHandoff: 0 });
        await stepSim(1, { birthsEnabled: false, smokeHandoff: 1, smokeHandoffSteps: 1 });

        // Also check Step 4 (Optional multiple scattering): second frame with distributedMultiScatter=true boosts fluence in high-albedo (0.85) smoke!
        await stepSim(2, { birthsEnabled: false, smokeHandoff: 0, distributedMultiScatter: true });
        await stepSim(2, { birthsEnabled: false, smokeHandoff: 0, distributedMultiScatter: true });
        const multiLight = await owner.sampleDistributedLighting();
        let sumSingle = 0, sumMulti = 0;
        for (let i = 0; i < afterLight.fluence.length; i += 4) {
          sumSingle += afterLight.fluence[i];
          sumMulti += multiLight.fluence[i];
        }
        assert.ok(sumMulti > sumSingle * 1.01, `multiple scattering adds one bounce in pale smoke (${sumMulti} > ${sumSingle})`);
      } finally {
        owner.dispose(); births.destroy(); uniform.destroy(); fine.destroy(); reactants.destroy(); target.destroy(); depth.destroy();
      }
    } finally {
      fx.dispose();
    }
  });
});

test('Soot mask equivalence at occupied cells and coarse-mip clumpy-smoke Jensen over-darkening measurement', async () => {
  await withKaminosGpu(async ({ device }) => {
    const dims = [32, 32, 32], smokeGridWidth = 32;
    const plan = distributedLightPlan(dims, smokeGridWidth, device.limits);
    const lighting = createParticleDistributedLighting(device);
    try {
      const [nx, ny, nz] = plan.sourceDims;
      // Emitter at x = 26, y = 16, z = 16; receiver soot puff at (4, 8, 8) in light volume -> smoke cells (8..9, 16..17, 16..17)
      const cx = 26, cy = 16, cz = 16;
      const P = 8.0, qCell = P / plan.cellVolume;
      const rx = 4, ry = 8, rz = 8;
      const [lx, ly] = plan.lightDims;
      const recIdx = 4 * (rx + lx * (ry + ly * rz));
      const emptyCornerIdx = 0; // (0, 0, 0) has zero soot and no neighboring soot

      const makeBase = () => {
        const d = new Float32Array(nx * ny * nz * 4);
        const at = 4 * (cx + nx * (cy + ny * cz));
        d[at] = qCell; d[at + 1] = qCell; d[at + 2] = qCell;
        // Put tiny witness soot at receiver (8, 16, 16) so soot mask activates there
        d[4 * (8 + nx * (16 + ny * 16)) + 3] = 1e-4;
        return d;
      };

      const run = async (sourceData, useSootMask = false, kappa = [8, 8, 8]) => {
        const e = device.createCommandEncoder();
        lighting.encodeFromSourceGrid(e, { dims, smokeGridWidth, sourceData, kappaRgb: kappa, useSootMask, lightSurfaces: false });
        device.queue.submit([e.finish()]);
        return lighting.readLightVolume();
      };

      const clearData = makeBase();
      const unmasked = await run(clearData, false);
      const masked = await run(clearData, true);
      assert.ok(Math.abs(masked.fluence[recIdx] - unmasked.fluence[recIdx]) < 1e-3, 'soot mask preserves exact fluence at soot-bearing cell');
      assert.equal(masked.fluence[emptyCornerIdx], 0, 'soot mask skips far empty-air cell');
      assert.ok(unmasked.fluence[emptyCornerIdx] > 0, 'unmasked gather populates far empty-air cell');

      // Clumpy vs uniform slab in x in [14..21] (thickness = 8 smoke cells = 0.5 world units) with identical total soot mass:
      // Uniform: s = 1.0 everywhere in slab -> tau_mean = 8 * 1.0 * 0.5 = 4.0 -> exp(-4) = 0.0183
      // Clumpy checkerboard: s = 2.0 on 50% of (y,z) columns, 0 on 50% -> true fine-ray average transmittance = 0.5 * 1 + 0.5 * exp(-8) = 0.5002,
      // whereas coarse mip averages s -> 1.0 before exp(-tau), over-darkening toward exp(-4) ~ 0.0183!
      const uniformSlab = makeBase();
      const clumpySlab = makeBase();
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 14; x <= 21; x++) {
        const i = 4 * (x + nx * (y + ny * z));
        uniformSlab[i + 3] = 1.0;
        clumpySlab[i + 3] = ((y + z) % 2 === 0) ? 2.0 : 0.0;
      }
      const lvUniform = await run(uniformSlab, false, [8, 8, 8]);
      const lvClumpy = await run(clumpySlab, false, [8, 8, 8]);
      const tUniform = lvUniform.fluence[recIdx] / unmasked.fluence[recIdx];
      const tClumpy = lvClumpy.fluence[recIdx] / unmasked.fluence[recIdx];
      const trueHeterogeneousT = 0.5 * 1.0 + 0.5 * Math.exp(-8.0 * 2.0 * 0.5);
      // Coarse mip averages alternating (y,z) columns at mip >= 1, so tClumpy collapses close to tUniform and well below trueHeterogeneousT (~0.50)
      assert.ok(
        Math.abs(tClumpy - tUniform) < 0.05 && tClumpy < trueHeterogeneousT * 0.35,
        `coarse-mip soot averaging exhibits expected Jensen over-darkening behind clumpy smoke (measured=${tClumpy.toFixed(4)} vs fine-limit=${trueHeterogeneousT.toFixed(4)}, uniform=${tUniform.toFixed(4)})`
      );
    } finally {
      lighting.dispose();
    }
  });
});

test('R1 regressions: high-gain multi-scatter stability & held reuse (F1), overdraw-thinning Pass-2/Pass-4 parity (F2), high-power f16 headroom & chromaticity (F3), full mip timing span (F5), and 2D atlas / 3D finalize limits (F6)', async () => {
  // F6: 2D atlas limit validation
  assert.throws(
    () => distributedLightPlan([128, 256, 128], 128, {
      maxTextureDimension3D: 512,
      maxTextureDimension2D: 256,
      maxBufferSize: 1e9,
      maxStorageBufferBindingSize: 1e9,
    }),
    /2D|atlas|dimension/i
  );

  await withKaminosGpu(async ({ device }) => {
    // F3 & F5: High-power warm orange emitter P = [400, 120, 20] at 64^3 (unscaled q = 400 / (8/262144) = 1.31e7 >> f16 65504!)
    const dims = [64, 64, 64], smokeGridWidth = 64;
    const plan = distributedLightPlan(dims, smokeGridWidth, device.limits);
    const lighting = createParticleDistributedLighting(device);
    try {
      const [nx, ny, nz] = plan.sourceDims;
      const src = new Float32Array(nx * ny * nz * 4);
      const P = [400.0, 120.0, 20.0];
      const at = 4 * (31 + nx * (31 + ny * 31));
      src[at] = P[0] / plan.cellVolume;
      src[at + 1] = P[1] / plan.cellVolume;
      src[at + 2] = P[2] / plan.cellVolume;
      for (let i = 0; i < nx * ny * nz; i++) src[4 * i + 3] = 0.8;

      const profileCalls = [];
      const mockQuerySet = { label: 'mock-qs' };
      const profileWrites = label => {
        const idx = profileCalls.length * 2;
        const entry = { label, beginIdx: idx, endIdx: idx + 1 };
        profileCalls.push(entry);
        return { timestampWrites: { querySet: mockQuerySet, beginningOfPassWriteIndex: idx, endOfPassWriteIndex: idx + 1 } };
      };

      // Verify encodeMipsAndGather spans lightMips across all mip passes without duplicate profileWrites('lightMips') calls
      const enc0 = device.createCommandEncoder();
      const origBegin = enc0.beginComputePass.bind(enc0);
      const recordedPassTw = [];
      enc0.beginComputePass = desc => {
        if (desc?.timestampWrites) recordedPassTw.push({ label: desc.label, tw: desc.timestampWrites });
        return origBegin({ label: desc?.label });
      };
      lighting.encodeFromSourceGrid(enc0, {
        dims,
        smokeGridWidth,
        sourceData: src,
        kappaRgb: [2, 2, 2],
        albedo: 0.85,
        multiScatter: true,
        lightGain: 4.0,
        profileWrites,
      });
      device.queue.submit([enc0.finish()]);

      const mipLabelCalls = profileCalls.filter(c => c.label === 'lightMips');
      assert.equal(mipLabelCalls.length, 1, 'profileWrites("lightMips") called once for entire mip chain');
      const mipStartPass = recordedPassTw.find(p => p.label.includes('mip 1'));
      const mipEndPass = recordedPassTw.find(p => p.label.includes(`mip ${plan.mipLevels - 1}`));
      assert.ok(mipStartPass?.tw?.beginningOfPassWriteIndex !== undefined, 'mip 1 records beginning timestamp');
      assert.equal(mipStartPass?.tw?.endOfPassWriteIndex, undefined, 'mip 1 omits end timestamp when mipLevels > 2');
      assert.ok(mipEndPass?.tw?.endOfPassWriteIndex !== undefined, 'final mip records end timestamp');

      // F3: Top mip conserves high power P = 400 (no clipping at 65504 * V_cell = 2.0!) and preserves 400:120:20 chromaticity
      const topMip = await lighting.readSourceMip(plan.mipLevels - 1);
      const domainVol = 8.0;
      const measuredPowerR = topMip.values[0] * domainVol;
      const measuredPowerG = topMip.values[1] * domainVol;
      const measuredPowerB = topMip.values[2] * domainVol;
      assert.ok(Math.abs(measuredPowerR - 400.0) < 12.0, `high-power emitter conserved without f16 clipping: got ${measuredPowerR} vs 400`);
      assert.ok(Math.abs(measuredPowerG / measuredPowerR - 0.30) < 0.015, `R:G chromaticity preserved (${measuredPowerG / measuredPowerR} vs 0.30)`);
      assert.ok(Math.abs(measuredPowerB / measuredPowerR - 0.05) < 0.008, `R:B chromaticity preserved (${measuredPowerB / measuredPowerR} vs 0.05)`);

      // F1: Iterate multiScatter=true with albedo=0.85 and high lightGain=4.0 (albedo * gain = 3.4 >> 1!) for 12 frames:
      // un-gained physical fluence feedback must converge cleanly instead of diverging exponentially to 65504!
      const lv0 = await lighting.readLightVolume();
      const recIdx = 4 * (12 + 32 * (16 + 32 * 16));
      const baseFluence = lv0.fluence[recIdx];
      let prevFluence = baseFluence;
      for (let iter = 0; iter < 12; iter++) {
        const e = device.createCommandEncoder();
        lighting.encodeFromSourceGrid(e, {
          dims,
          smokeGridWidth,
          sourceData: src,
          kappaRgb: [2, 2, 2],
          albedo: 0.85,
          multiScatter: true,
          lightGain: 4.0,
        });
        device.queue.submit([e.finish()]);
        const lv = await lighting.readLightVolume();
        prevFluence = lv.fluence[recIdx];
      }
      assert.ok(prevFluence > baseFluence * 1.05 && prevFluence < baseFluence * 4.0, `multi-scatter converges physically under gain=4.0 (got ${prevFluence} vs single=${baseFluence})`);
    } finally {
      lighting.dispose();
    }

    // F2: Overdraw thinning Pass-2 / Pass-4 parity on brightly lit zero-intrinsic soot carriers
    const fx = createTestFixture(device, { gridDims: [8, 8, 8], outputSize: 16 });
    try {
      fx.setGridState([0, 0, 2.5, 0]);
      const rows = new Float32Array(16 * 16);
      for (let i = 0; i < 12; i++) {
        rows.set([0, 0, 0, 1, 0, 0, (i - 5.5) * 0.04, 1, -2, 2, 1, 2.0, 0, 0, 0, 0], i * 16);
      }
      fx.seed(rows);
      const albedo = 0.5, J = 0.8; // bright scattered radiance albedo * J = 0.4 triggers overdrawMaxTau=0.05 emission cap!
      const thinnedImg = await fx.draw(0, {
        acquisitionMode: 1,
        capacity: 16,
        depthMode: 1,
        depthSlices: 8,
        depthScale: 1,
        radius: 4.0,
        stretch: 1,
        gain: 0,
        opacity: 6,
        overdrawTargetPx: 2,
        overdrawThinStrength: 1,
        overdrawMinKeep: 0.05,
        overdrawMaxTau: 0.05,
        distributedLightEnabled: true,
        distributedConstantFluence: 4 * Math.PI * J,
      }, { density: 1, extinction: 6, albedo });
      const centerAt = 8 * thinnedImg.stride + 8 * 4;
      const linearR = srgbToLinear(f16ToF32(thinnedImg.u16[centerAt]));
      assert.ok(Math.abs(linearR - albedo * J) < 0.03, `overdraw-thinned lit soot preserves Pass-2/Pass-4 parity at albedo*J=${albedo * J}: got ${linearR}`);

      // Also exercise shutterActive (shutterSteps: 2) + overdraw thinning + pyramid distributed lighting
      const shutterImg = await fx.draw(1, {
        acquisitionMode: 1,
        capacity: 16,
        depthMode: 1,
        depthSlices: 8,
        depthScale: 1,
        shutterSteps: 2,
        shutterFraction: 1,
        radius: 3.0,
        stretch: 1,
        gain: 0.5,
        opacity: 4,
        overdrawTargetPx: 2,
        overdrawThinStrength: 1,
        overdrawMinKeep: 0.05,
        overdrawMaxTau: 0.05,
        distributedLightEnabled: true,
        distributedConstantFluence: 4 * Math.PI * J,
      }, { density: 1, extinction: 4, albedo });
      const shutterLinearR = srgbToLinear(f16ToF32(shutterImg.u16[centerAt]));
      assert.ok(Number.isFinite(shutterLinearR) && shutterLinearR > 0.05, `shutterActive + overdraw thinning + pyramid lighting renders finite radiance (${shutterLinearR})`);
    } finally {
      fx.dispose();
    }
  });
});

test('R2 regressions: fire-only surface atlas & un-gained ambient sky (WO #1), complete heldReused invalidation on paused support/env edits (R2-F1), and 128x256x128 3D plan admission (R2-N1)', async () => {
  // R2-N1: 128x256x128 tall domain passes workgroup & 2D-atlas checks on standard 8192/65535 device limits
  const tallPlan = distributedLightPlan([128, 256, 128], 128, {
    maxTextureDimension3D: 512,
    maxTextureDimension2D: 8192,
    maxComputeWorkgroupsPerDimension: 65535,
    maxBufferSize: 1e9,
    maxStorageBufferBindingSize: 1e9,
  });
  assert.deepEqual(tallPlan.sourceDims, [128, 256, 128]);
  assert.deepEqual(tallPlan.lightDims, [64, 128, 64]);

  await withKaminosGpu(async ({ device }) => {
    // 1. WO #1: Ambient sky / HDRI is NOT multiplied by distributedLightGain in volume fluence,
    // and surface fluenceAtlas excludes direct ambient sky / HDRI so PBR surfaces do not double-count IBL!
    const dims = [16, 16, 16], smokeGridWidth = 16;
    const plan = distributedLightPlan(dims, smokeGridWidth, device.limits);
    const lighting = createParticleDistributedLighting(device);
    try {
      const emptySrc = new Float32Array(plan.sourceCount * 4);
      const skyL = 0.25;
      const eSky = device.createCommandEncoder();
      lighting.encodeFromSourceGrid(eSky, {
        dims,
        smokeGridWidth,
        sourceData: emptySrc,
        kappaRgb: [1, 1, 1],
        lightSurfaces: true,
        lightGain: 4.0,
        skyRadiance: skyL,
      });
      device.queue.submit([eSky.finish()]);
      const skyVol = await lighting.readLightVolume();
      const skySurf = await lighting.readSurfaceAtlas();
      const centerCell = 4 * (4 + 8 * (4 + 8 * 4));
      const expectedSkyPhi = 4 * Math.PI * skyL;
      assert.ok(
        Math.abs(skyVol.fluence[centerCell] - expectedSkyPhi) < 0.08,
        `volume sky fluence must NOT be scaled by distributedLightGain=4.0: got ${skyVol.fluence[centerCell]} vs ${expectedSkyPhi}`
      );
      let maxSkySurf = 0;
      for (let i = 0; i < skySurf.fluence.length; i += 4) {
        maxSkySurf = Math.max(maxSkySurf, skySurf.fluence[i], skySurf.fluence[i + 1], skySurf.fluence[i + 2]);
      }
      assert.equal(maxSkySurf, 0, 'surface fluenceAtlas must be strictly 0 under pure sky/HDRI with zero fire');

      // Now add a fire emitter P = 6.0 at cell (8, 8, 8): surface atlas receives 4.0 * phiFire (no sky),
      // while volume receives 4.0 * phiFire + expectedSkyPhi!
      const fireSrc = new Float32Array(plan.sourceCount * 4);
      const emitterAt = 4 * (8 + 16 * (8 + 16 * 8));
      const qFire = 6.0 / plan.cellVolume;
      fireSrc[emitterAt] = qFire; fireSrc[emitterAt + 1] = qFire * 0.5; fireSrc[emitterAt + 2] = qFire * 0.2;

      const eFireOnly = device.createCommandEncoder();
      lighting.encodeFromSourceGrid(eFireOnly, {
        dims,
        smokeGridWidth,
        sourceData: fireSrc,
        kappaRgb: [1, 1, 1],
        lightSurfaces: true,
        lightGain: 1.0,
        skyRadiance: 0.0,
      });
      device.queue.submit([eFireOnly.finish()]);
      const fireOnlyVol = await lighting.readLightVolume();

      const eCombined = device.createCommandEncoder();
      lighting.encodeFromSourceGrid(eCombined, {
        dims,
        smokeGridWidth,
        sourceData: fireSrc,
        kappaRgb: [1, 1, 1],
        lightSurfaces: true,
        lightGain: 4.0,
        skyRadiance: skyL,
      });
      device.queue.submit([eCombined.finish()]);
      const combVol = await lighting.readLightVolume();
      const combSurf = await lighting.readSurfaceAtlas();

      const rec = 4 * (2 + 8 * (4 + 8 * 4));
      const phiFire1x = fireOnlyVol.fluence[rec];
      assert.ok(phiFire1x > 0.05, 'receiver sees positive fire fluence');
      assert.ok(
        Math.abs(combVol.fluence[rec] - (4.0 * phiFire1x + expectedSkyPhi)) < 0.15,
        `volume fluence combines 4x fire + 1x sky: got ${combVol.fluence[rec]} vs ${4.0 * phiFire1x + expectedSkyPhi}`
      );
      // Tile (z=4) in 8x8x8 light volume with tilesX=8 is at atlas pixel (x=2 + 4*8 = 34, y=4)
      const atlasIdx = 4 * ((2 + 4 * 8) + plan.atlasWidth * 4);
      assert.ok(
        Math.abs(combSurf.fluence[atlasIdx] - 4.0 * phiFire1x) < 0.12,
        `surface atlas holds 4x fire-only fluence without sky double-count: got ${combSurf.fluence[atlasIdx]} vs ${4.0 * phiFire1x}`
      );
      assert.ok(
        Math.abs(combSurf.fluxDir[atlasIdx] - fireOnlyVol.fluxDir[rec]) < 0.02,
        `surface flux direction tracks fire direction without sky dilution: got ${combSurf.fluxDir[atlasIdx]} vs ${fireOnlyVol.fluxDir[rec]}`
      );
    } finally {
      lighting.dispose();
    }

    // 2. R2-F1: heldReused cache invalidates when particle support/radius or envGeneration changes while paused,
    // while staying heldReused=true across pure paused camera/phaseAsymmetry redraws!
    const owner = createOpticalParticles(device, { transparent: true });
    const cellCount = 8 * 8 * 8;
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const births = device.createBuffer({ size: 16 * 64 + 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const uniform = device.createBuffer({ size: 240, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const fine = device.createBuffer({ size: cellCount * 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const reactants = device.createTexture({ size: [8, 8, 8], dimension: '3d', format: 'rg32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const target = device.createTexture({ size: [8, 8], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const depth = device.createTexture({ size: [8, 8], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const envTex = device.createTexture({ size: [4, 2], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    const sf = new Float32Array(60); sf.set(identity); sf.set([0, 2, 2 / 8, 0], 28);
    device.queue.writeBuffer(uniform, 0, sf);
    const rows = new Float32Array(16 * 16);
    rows.set([10, 5, 2, 1, 0.0, 0.0, 0.0, 1, -0.2, 0.2, 1, 0.3, 10, 5, 2, 0], 0);
    device.queue.writeBuffer(births, 0, rows);
    const camera = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 0, 0, 0, 1, 0]);
    try {
      const encodeHeld = (held, settingsPatch = {}, envGen = 1, envOverride = envTex) => {
        const e = device.createCommandEncoder();
        const dp = e.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' } });
        dp.end();
        const state = owner.encode(e, {
          view: target.createView(),
          format: 'rgba16float',
          source: { buffer: births, uniform, width: 4, height: 4, pixels: 16, outputWidth: 8, outputHeight: 8, step: 1, held, backtrace: 0, reactionStepScale: 1, viewProj: identity },
          fine,
          reactants,
          dims: [8, 8, 8],
          invViewProj: identity,
          environmentTexture: envOverride,
          environmentGeneration: envGen,
          settings: {
            enabled: true,
            acquisitionMode: 1,
            capacity: 16,
            depthMode: 1,
            reactionEnabled: false,
            transportEnabled: false,
            smokeGridWidth: 8,
            distributedLightEnabled: true,
            radius: 0.5,
            ...settingsPatch,
          },
          cameraValues: camera,
          depth,
          identity: 'held-cache-check',
          material: { density: 1, extinction: 2, albedo: 0.5, smokeVisible: 1 },
        });
        device.queue.submit([e.finish()]);
        return state;
      };

      encodeHeld(false, { radius: 0.5 }, 1);
      const held1 = encodeHeld(true, { radius: 0.5 }, 1);
      assert.equal(held1.distributedLighting.heldReused, false, 'first held settle frame builds cache');
      const held2 = encodeHeld(true, { radius: 0.5, phaseAsymmetry: 0.6 }, 1);
      assert.equal(held2.distributedLighting.heldReused, true, 'pure camera/phaseAsymmetry change reuses cached light volume');
      const lightSmallRadius = await owner.sampleDistributedLighting();

      // Editing particle radius while paused MUST invalidate heldReused and double^2 the deposited power!
      const heldRadiusEdit = encodeHeld(true, { radius: 1.0, phaseAsymmetry: 0.6 }, 1);
      assert.equal(heldRadiusEdit.distributedLighting.heldReused, false, 'paused particle radius edit invalidates heldReused cache');
      const lightLargeRadius = await owner.sampleDistributedLighting();
      assert.ok(lightLargeRadius.fluence[0] > lightSmallRadius.fluence[0] * 2.5, 'recomputed paused light volume reflects larger particle radius');

      const heldRadiusSettled = encodeHeld(true, { radius: 1.0, phaseAsymmetry: 0.6 }, 1);
      assert.equal(heldRadiusSettled.distributedLighting.heldReused, true, 'next paused frame re-enters heldReused');

      // Updating Studio Look HDRI generation on the same GPUTexture while paused MUST also invalidate heldReused!
      const heldEnvEdit = encodeHeld(true, { radius: 1.0, phaseAsymmetry: 0.6 }, 2);
      assert.equal(heldEnvEdit.distributedLighting.heldReused, false, 'paused Studio Look environmentGeneration edit invalidates heldReused cache');
      const heldEnvSettled = encodeHeld(true, { radius: 1.0, phaseAsymmetry: 0.6 }, 2);
      assert.equal(heldEnvSettled.distributedLighting.heldReused, true, 'settled after envGeneration=2');

      // R4-F2: Swapping to a distinct GPUTexture with the SAME numeric generation (= 2) while paused MUST also invalidate heldReused!
      const envTex2 = device.createTexture({ size: [4, 2], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      try {
        const heldEnvTextureSwap = encodeHeld(true, { radius: 1.0, phaseAsymmetry: 0.6 }, 2, envTex2);
        assert.equal(heldEnvTextureSwap.distributedLighting.heldReused, false, 'R4-F2: swapping envTexture identity at identical numeric generation invalidates heldReused cache');
        assert.equal(DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS.distributedLightSurfaces, false, 'R4 WO#2: distributedLightSurfaces defaults to false so saved scenes do not unexpectedly replace shadowed surfaces');
      } finally {
        envTex2.destroy();
      }
    } finally {
      owner.dispose(); births.destroy(); uniform.destroy(); fine.destroy(); reactants.destroy(); target.destroy(); depth.destroy(); envTex.destroy();
    }

    // 3. R4 WO #2: Solid-voxel occlusion (sceneSolidTexture r8uint) blocks both firelight wall-bleed and interior 360-deg sky leak!
    const solidLighting = createParticleDistributedLighting(device);
    const solidTex = device.createTexture({
      size: [16, 16, 16],
      dimension: '3d',
      format: 'r8uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    try {
      // Build a closed 1-voxel-thick solid wall plane at x = 11 separating fire at (8,8,8) from exterior x >= 12
      const wallMask = new Uint8Array(16 * 16 * 16);
      for (let z = 0; z < 16; z++) {
        for (let y = 0; y < 16; y++) {
          wallMask[11 + 16 * (y + 16 * z)] = 1;
        }
      }
      device.queue.writeTexture({ texture: solidTex }, wallMask, { bytesPerRow: 16, rowsPerImage: 16 }, [16, 16, 16]);

      const src = new Float32Array(16 * 16 * 16 * 4);
      const cellVol = (2 / 16) ** 3;
      const centerIdx = (8 + 16 * (8 + 16 * 8)) * 4;
      src[centerIdx] = 8.0 / cellVol;
      src[centerIdx + 1] = 8.0 / cellVol;
      src[centerIdx + 2] = 8.0 / cellVol;

      const enc = device.createCommandEncoder();
      solidLighting.encodeFromSourceGrid(enc, {
        dims: [16, 16, 16],
        smokeGridWidth: 16,
        sourceData: src,
        kappaRgb: [1, 1, 1],
        albedo: 0.5,
        lightSurfaces: true,
        solidTexture: solidTex,
      });
      device.queue.submit([enc.finish()]);
      const wallVol = await solidLighting.readLightVolume();
      const openLeftIdx = (1 + 8 * (4 + 8 * 4)) * 4;   // x=2..3 (unoccluded air side)
      const walledRightIdx = (7 + 8 * (4 + 8 * 4)) * 4; // x=14..15 (behind solid wall at x=11)
      assert.ok(wallVol.fluence[openLeftIdx] > 0.25, `unoccluded side receives firelight: ${wallVol.fluence[openLeftIdx]}`);
      assert.ok(
        wallVol.fluence[walledRightIdx] < wallVol.fluence[openLeftIdx] * 0.01,
        `solid wall at x=11 blocks exterior firelight bleed: occluded=${wallVol.fluence[walledRightIdx]} vs open=${wallVol.fluence[openLeftIdx]}`
      );

      // Also verify 360-deg sealed hollow solid box occludes exterior skyRadiance inside the chamber
      const boxMask = new Uint8Array(16 * 16 * 16);
      for (let z = 0; z < 16; z++) {
        for (let y = 0; y < 16; y++) {
          for (let x = 0; x < 16; x++) {
            const onShell = (x >= 2 && x <= 13 && y >= 2 && y <= 13 && z >= 2 && z <= 13)
              && (x === 2 || x === 13 || y === 2 || y === 13 || z === 2 || z === 13);
            if (onShell) boxMask[x + 16 * (y + 16 * z)] = 1;
          }
        }
      }
      device.queue.writeTexture({ texture: solidTex }, boxMask, { bytesPerRow: 16, rowsPerImage: 16 }, [16, 16, 16]);
      const emptySrc = new Float32Array(16 * 16 * 16 * 4);
      const encBox = device.createCommandEncoder();
      solidLighting.encodeFromSourceGrid(encBox, {
        dims: [16, 16, 16],
        smokeGridWidth: 16,
        sourceData: emptySrc,
        kappaRgb: [1, 1, 1],
        albedo: 0.5,
        skyRadiance: 1.0,
        solidTexture: solidTex,
        solidGeneration: 2,
      });
      device.queue.submit([encBox.finish()]);
      const boxVol = await solidLighting.readLightVolume();
      const insideBoxIdx = (4 + 8 * (4 + 8 * 4)) * 4;  // (8..9)^3 inside sealed box
      const outsideBoxIdx = (0 + 8 * (0 + 8 * 0)) * 4; // (0..1)^3 outside box exposed to sky
      assert.ok(boxVol.fluence[outsideBoxIdx] > 4.0, `exterior receives ambient skyRadiance: ${boxVol.fluence[outsideBoxIdx]}`);
      assert.equal(boxVol.fluence[insideBoxIdx], 0, `interior of sealed solid box receives 0 sky leak: ${boxVol.fluence[insideBoxIdx]}`);
      const activeSolidBytes = solidLighting.bytes;

      // R5 Note #1: Passing a 1x1x1 disabled solidTexture (as volume-core does when volume_collision=off on open scenes like JET)
      // must NOT allocate or charge solidPyramid bytes!
      const disabledSolid1x1 = device.createTexture({
        size: [1, 1, 1],
        dimension: '3d',
        format: 'r8uint',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      try {
        const encOpen = device.createCommandEncoder();
        solidLighting.encodeFromSourceGrid(encOpen, {
          dims: [16, 16, 16],
          smokeGridWidth: 16,
          sourceData: emptySrc,
          kappaRgb: [1, 1, 1],
          albedo: 0.5,
          skyRadiance: 1.0,
          solidTexture: disabledSolid1x1,
          solidGeneration: 3,
        });
        device.queue.submit([encOpen.finish()]);
        assert.ok(solidLighting.bytes < activeSolidBytes, `1x1x1 disabled solidTexture releases/skips solidPyramid VRAM (${solidLighting.bytes} < ${activeSolidBytes})`);
      } finally {
        disabledSolid1x1.destroy();
      }
    } finally {
      solidTex.destroy();
      solidLighting.dispose();
    }
  });
});
