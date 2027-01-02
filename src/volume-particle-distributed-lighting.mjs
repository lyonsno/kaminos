import { airSlots, AIR_MATERIAL_WGSL } from './volume-particle-air.mjs';

// Distributed lighting for the Lagrangian particle + persistent-smoke integrator:
// 1. Deposit emitted power q (4*pi * I_particle / V_cell, stored scaled by basePitch / 4*pi for f16 HDR headroom)
//    and soot concentration s into mip 0 of a world-space 3D pyramid.
// 2. Build power- and centroid-conserving mips down to 1x1x1.
// 3. Gather 12 icosahedron cones (+ analytic center tap + environment exit) into a half-res light volume (phi_raw, d)
//    and gained 2D surface tile atlases.
// 4. Evaluate phase-asymmetric scattering J on particles and smoke, and P1 irradiance on surfaces.

export const DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS = Object.freeze({
  distributedLightEnabled: false,
  distributedPyramidWidth: 0,
  phaseAsymmetry: 0,
  distributedMultiScatter: false,
  distributedSootMask: false,
  distributedLightSurfaces: false,
  distributedLightGain: 1,
  distributedEnvGain: 1,
  distributedSkyRadiance: 0,
  distributedConeScale: 0.85,
  distributedConstantFluence: 0,
});

export const DISTRIBUTED_PARTICLE_LIGHT_FLAGS = Object.freeze([
  'distributedLightEnabled',
  'distributedMultiScatter',
  'distributedSootMask',
  'distributedLightSurfaces',
]);

export const distributedLightProfilePasses = Object.freeze([
  'lightParticles',
  'lightDeposit',
  'lightMips',
  'lightGather',
]);

export function validateDistributedParticleLightSettings(s) {
  for (const flag of DISTRIBUTED_PARTICLE_LIGHT_FLAGS) {
    if (typeof s[flag] !== 'boolean') throw Error(`Particle ${flag} must be boolean`);
  }
  if (!Number.isSafeInteger(s.distributedPyramidWidth) || s.distributedPyramidWidth < 0 || s.distributedPyramidWidth > 0xffffffff) {
    throw Error('Invalid particle distributedPyramidWidth (must be a nonnegative integer)');
  }
  if (!Number.isFinite(s.phaseAsymmetry) || !Number.isFinite(Math.fround(s.phaseAsymmetry)) || Math.abs(s.phaseAsymmetry) > 1) {
    throw Error('Invalid particle phaseAsymmetry (must be in [-1, 1])');
  }
  for (const key of ['distributedLightGain', 'distributedEnvGain', 'distributedSkyRadiance', 'distributedConstantFluence']) {
    if (!Number.isFinite(s[key]) || s[key] < 0 || !Number.isFinite(Math.fround(s[key]))) {
      throw Error(`Invalid particle ${key}`);
    }
  }
  if (!Number.isFinite(s.distributedConeScale) || s.distributedConeScale <= 0 || !Number.isFinite(Math.fround(s.distributedConeScale))) {
    throw Error('Invalid particle distributedConeScale');
  }
  return s;
}

export function resolveDistributedPyramidWidth(s) {
  return s.distributedPyramidWidth > 0 ? s.distributedPyramidWidth : s.smokeGridWidth;
}

export const PARTICLE_DISTRIBUTED_SCATTER_WGSL = /* wgsl */`
const DIST_LIGHT_FOUR_PI: f32 = 12.566370614359172;
const DIST_LIGHT_INV_FOUR_PI: f32 = 0.07957747154594767;

struct DistributedLightSample {
  phi: vec3<f32>,
  d: vec3<f32>,
}

fn distributedAvgTransmittance(tau: f32) -> f32 {
  return select(1.0 - 0.5 * tau, (1.0 - exp(-tau)) / max(tau, 1e-6), tau > 1e-4);
}

fn distributedAvgTransmittanceVec(tau: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(
    distributedAvgTransmittance(tau.x),
    distributedAvgTransmittance(tau.y),
    distributedAvgTransmittance(tau.z)
  );
}

fn distributedScatteredJ(phi: vec3<f32>, d: vec3<f32>, omegaOut: vec3<f32>, g: f32) -> vec3<f32> {
  return phi * max(0.0, 1.0 + 3.0 * g * dot(d, omegaOut)) * DIST_LIGHT_INV_FOUR_PI;
}

fn distributedSurfaceIrradiance(phi: vec3<f32>, d: vec3<f32>, normal: vec3<f32>) -> vec3<f32> {
  return phi * max(0.0, 0.25 - 0.5 * dot(d, normal));
}
`;

export function particleDistributedVolumeLookupWgsl(groupIndex = 0, baseBinding = 25) {
  return /* wgsl */`
struct DistributedLightLookupParams {
  extentPhase: vec4<f32>,
  overrideFluence: vec4<f32>, // x: constantFluence override, y: consumer lightGain
}
@group(${groupIndex}) @binding(${baseBinding}) var distFluenceVolume: texture_3d<f32>;
@group(${groupIndex}) @binding(${baseBinding + 1}) var distFluxDirVolume: texture_3d<f32>;
@group(${groupIndex}) @binding(${baseBinding + 2}) var distLightSampler: sampler;
@group(${groupIndex}) @binding(${baseBinding + 3}) var<uniform> distLightLookup: DistributedLightLookupParams;

fn sampleDistributedLightVolume(p: vec3<f32>) -> DistributedLightSample {
  if (distLightLookup.overrideFluence.x > 0.0) {
    return DistributedLightSample(vec3<f32>(distLightLookup.overrideFluence.x), vec3<f32>(0.0));
  }
  let uvw = clamp((p + vec3<f32>(1.0)) / distLightLookup.extentPhase.xyz, vec3<f32>(0.0), vec3<f32>(1.0));
  let phi = textureSampleLevel(distFluenceVolume, distLightSampler, uvw, 0.0).rgb * distLightLookup.overrideFluence.y;
  let d = textureSampleLevel(distFluxDirVolume, distLightSampler, uvw, 0.0).xyz;
  return DistributedLightSample(max(vec3<f32>(0.0), phi), d);
}

fn distributedScatteredJAt(p: vec3<f32>, omegaOut: vec3<f32>) -> vec3<f32> {
  let s = sampleDistributedLightVolume(p);
  return distributedScatteredJ(s.phi, s.d, omegaOut, distLightLookup.extentPhase.w);
}
`;
}

const SURFACE_ATLAS_TILES_X = 8;
const DIST_INV_FOUR_PI = 1 / (4 * Math.PI);

export function distributedLightPlan(dims, pyramidWidth, limits) {
  if (!Array.isArray(dims) || dims.length !== 3 || dims.some(n => !Number.isSafeInteger(n) || n < 1)) {
    throw Error('Distributed lighting requires positive 3D Fine dimensions');
  }
  if (!Number.isSafeInteger(pyramidWidth) || pyramidWidth < 1) {
    throw Error('Distributed lighting requires a positive pyramid grid width');
  }
  const sourceDims = dims.map(n => Math.ceil(n * pyramidWidth / dims[0]));
  const lightDims = sourceDims.map(n => Math.max(1, Math.ceil(n / 2)));
  const maxSourceDim = Math.max(...sourceDims);
  if (limits && maxSourceDim > limits.maxTextureDimension3D) {
    throw Error('Distributed lighting source pyramid exceeds 3D texture limit');
  }
  const mipLevels = 1 + Math.floor(Math.log2(maxSourceDim));
  const mips = [];
  let pyramidTexels = 0;
  for (let level = 0; level < mipLevels; level++) {
    const m = sourceDims.map(d => Math.max(1, d >> level));
    mips.push(m);
    pyramidTexels += m[0] * m[1] * m[2];
  }
  const sourceCount = sourceDims[0] * sourceDims[1] * sourceDims[2];
  const lightCount = lightDims[0] * lightDims[1] * lightDims[2];
  const tilesX = Math.min(SURFACE_ATLAS_TILES_X, lightDims[2]);
  const tilesY = Math.ceil(lightDims[2] / tilesX);
  const atlasWidth = lightDims[0] * tilesX;
  const atlasHeight = lightDims[1] * tilesY;
  if (limits) {
    const limit = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
    if (sourceCount * 16 > limit) throw Error('Distributed lighting deposit buffer exceeds storage capacity');
    if (limits.maxTextureDimension2D && (atlasWidth > limits.maxTextureDimension2D || atlasHeight > limits.maxTextureDimension2D)) {
      throw Error('Distributed lighting surface 2D atlas exceeds device maxTextureDimension2D');
    }
    if (limits.maxComputeWorkgroupsPerDimension) {
      for (const d of sourceDims) {
        if (Math.ceil(d / 4) > limits.maxComputeWorkgroupsPerDimension) {
          throw Error('Distributed lighting 3D workgroups exceed device limit');
        }
      }
    }
  }
  const extent = [2, 2 * dims[1] / dims[0], 2];
  const basePitch = extent[0] / sourceDims[0];
  const cellVolume = extent.reduce((v, e, i) => v * (e / sourceDims[i]), 1);
  // Store q * (basePitch / 4*pi) in rgba16float so per-cell radiance*optical-depth stays O(1..1000) across all grid sizes.
  const qStorageScale = basePitch * DIST_INV_FOUR_PI;
  const bytes = sourceCount * 16 + pyramidTexels * 8 + lightCount * 16 + atlasWidth * atlasHeight * 16;
  return {
    sourceDims,
    sourceCount,
    lightDims,
    lightCount,
    mipLevels,
    mips,
    extent,
    basePitch,
    cellVolume,
    qStorageScale,
    tilesX,
    tilesY,
    atlasWidth,
    atlasHeight,
    bytes,
  };
}

const DEPOSIT_WGSL = /* wgsl */`
${AIR_MATERIAL_WGSL}
struct DistDepositParams {
  sourceDims: vec4<u32>,
  counts: vec4<u32>, // x: slots, y: airStart, z: fadeActive, w: hasSmokeGrid
  extent: vec4<f32>, // xyz: extent, w: invCellVolume
  kappaAlbedo: vec4<f32>,
  flags: vec4<u32>,
}
@group(0) @binding(0) var<storage, read> carriers: array<Particle>;
@group(0) @binding(1) var<uniform> u: Options;
@group(0) @binding(2) var<storage, read_write> additions: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> dep: DistDepositParams;
@group(0) @binding(4) var<storage, read> reactingPeerSupport: array<vec2<u32>>;
@group(0) @binding(5) var<storage, read> displayKeys: array<u32>;

fn atomicAddF32(at: u32, value: f32) {
  if (value <= 0.0) { return; }
  var old = atomicLoad(&additions[at]);
  loop {
    let result = atomicCompareExchangeWeak(&additions[at], old, bitcast<u32>(bitcast<f32>(old) + value));
    if (result.exchanged) { break; }
    old = result.old_value;
  }
}

@compute @workgroup_size(64)
fn depositParticles(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= dep.counts.x) { return; }
  let anchor = carriers[i].anchor;
  if (anchor.w <= 0.0) { return; }
  let p = carriers[i];
  if (p.shape.w <= 0.0) { return; }
  if (i >= dep.counts.y && !airHasMixed(p)) { return; }
  if (any(anchor.xyz < vec3<f32>(-1.0)) || any(anchor.xyz >= dep.extent.xyz - vec3<f32>(1.0))) { return; }

  let style = coverageStyle(p, u);
  if (style.x <= 0.0) { return; }
  var reactingVisibility = 1.0;
  if (dep.counts.z != 0u) {
    let evidence = reactingPeerSupport[i];
    if (evidence.y != 0u && evidence.y != 0xffffffffu && evidence.y == displayKeys[i]) {
      let peers = smoothstep(u.reactingFade.x, u.reactingFade.y, bitcast<f32>(evidence.x));
      var burning = 0.0;
      if (p.motion.x > 0.0) {
        burning = 1.0;
        let fullBurn = u.appearance.w * u.reactingFade.w;
        if (fullBurn > 0.0) { burning = smoothstep(0.0, fullBurn, p.motion.x); }
      } else if (p.motion.x < 0.0 && u.fadeAfterglow != 0u && any(p.emission.xyz > vec3<f32>(0.0))) {
        burning = 1.0;
      }
      reactingVisibility = mix(1.0, peers, u.reactingFade.z * burning);
    }
  }
  if (reactingVisibility <= 0.0) { return; }

  let radius = particleLightBaseRadius(p, u) * style.x;
  let fade = select(1.0, particleLifeFade(p.motion.w, u.lifeControl.y), u.lifeControl.x > 0.0);
  // Matches transferSmoke's exact optical-area volume measure so particle -> smoke handoff is invariant.
  let baseVolume = 6.1281 * radius.x * radius.y * p.shape.w * fade * reactingVisibility;
  let emitterScale = select(1.0, u.seed.y, u.acquisition.x == 2u);
  let intrinsic = max(vec3<f32>(0.0), particleLightIntrinsic(p) * u.gain.x * emitterScale);
  let power = (12.566370614359172 * baseVolume) * intrinsic;
  let sootVol = max(0.0, p.state.z) * baseVolume * style.y;

  if (all(power <= vec3<f32>(0.0)) && sootVol <= 0.0) { return; }

  let dims = dep.sourceDims.xyz;
  let q = (anchor.xyz + vec3<f32>(1.0)) / dep.extent.xyz * vec3<f32>(dims) - 0.5;
  let base = vec3<i32>(floor(q));
  let f = fract(q);
  for (var z = 0; z < 2; z++) {
    for (var y = 0; y < 2; y++) {
      for (var x = 0; x < 2; x++) {
        let c = clamp(base + vec3<i32>(x, y, z), vec3<i32>(0), vec3<i32>(dims) - 1);
        let w = select(vec3<f32>(1.0) - f, f, vec3<bool>(x == 1, y == 1, z == 1));
        let weight = w.x * w.y * w.z;
        if (weight <= 0.0) { continue; }
        let at = 4u * (u32(c.x) + dims.x * (u32(c.y) + dims.y * u32(c.z)));
        atomicAddF32(at, power.r * weight);
        atomicAddF32(at + 1u, power.g * weight);
        atomicAddF32(at + 2u, power.b * weight);
        atomicAddF32(at + 3u, sootVol * weight);
      }
    }
  }
}
`;

const FINALIZE_AND_MIP_WGSL = /* wgsl */`
struct FinalizeParams {
  sourceDims: vec4<u32>, // xyz: dims, w: count
  smokeDims: vec4<u32>, // xyz: smokeDims, w: 0
  extent: vec4<f32>, // xyz: extent, w: invCellVolume
  kappaAlbedo: vec4<f32>, // xyz: kappaRgb, w: albedo
  scales: vec4<f32>, // x: effectiveQStorageScale, y: fireLightGain, z: 0, w: 0
  flags: vec4<u32>, // x: hasSmokeGrid, y: multiScatter, z: directBufferInput, w: hasSolidPyramid
}
@group(0) @binding(0) var<storage, read> rawAdditions: array<u32>;
@group(0) @binding(1) var<storage, read> smokeCells: array<vec4<f32>>;
@group(0) @binding(2) var prevFluence: texture_3d<f32>;
@group(0) @binding(3) var linSampler: sampler;
@group(0) @binding(4) var mip0Out: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var<uniform> fin: FinalizeParams;
@group(0) @binding(6) var solidMip0Tex: texture_3d<f32>;

fn clampRgbPreservingChromaticity(v: vec3<f32>, limit: f32) -> vec3<f32> {
  let pos = max(vec3<f32>(0.0), v);
  let peak = max(pos.r, max(pos.g, pos.b));
  return select(pos, pos * (limit / peak), peak > limit);
}

fn sampleSmokeGridTrilinear(uvw: vec3<f32>, sDims: vec3<u32>) -> f32 {
  let q = uvw * vec3<f32>(sDims) - 0.5;
  let base = vec3<i32>(floor(q));
  let f = fract(q);
  var sum = 0.0;
  for (var z = 0; z < 2; z++) {
    for (var y = 0; y < 2; y++) {
      for (var x = 0; x < 2; x++) {
        let c = clamp(base + vec3<i32>(x, y, z), vec3<i32>(0), vec3<i32>(sDims) - 1);
        let w = select(vec3<f32>(1.0) - f, f, vec3<bool>(x == 1, y == 1, z == 1));
        let idx = u32(c.x) + sDims.x * (u32(c.y) + sDims.y * u32(c.z));
        sum += max(0.0, smokeCells[idx].x) * (w.x * w.y * w.z);
      }
    }
  }
  return sum;
}

@compute @workgroup_size(4, 4, 4)
fn finalizeMip0(@builtin(global_invocation_id) id: vec3<u32>) {
  let dims = fin.sourceDims.xyz;
  if (any(id >= dims)) { return; }
  let c = id;
  if (fin.flags.w != 0u && textureLoad(solidMip0Tex, vec3<i32>(c), 0).g > 0.5) {
    textureStore(mip0Out, vec3<i32>(c), vec4<f32>(0.0));
    return;
  }
  let i = c.x + dims.x * (c.y + dims.y * c.z);
  let at = 4u * i;
  var q = vec3<f32>(
    bitcast<f32>(rawAdditions[at]),
    bitcast<f32>(rawAdditions[at + 1u]),
    bitcast<f32>(rawAdditions[at + 2u])
  );
  var s = bitcast<f32>(rawAdditions[at + 3u]);
  if (fin.flags.z == 0u) {
    q *= fin.extent.w;
    s *= fin.extent.w;
  }
  // Scale direct fire emission by distributedLightGain once at deposit/finalize;
  // multi-scatter feedback reads prevFluence (= G * phi_fire + 1.0 * phi_env) without
  // re-multiplying by G, so feedback spectral radius <= albedo <= 1 for any G,
  // while ambient sky/HDRI is never inflated by fire gain.
  q *= fin.scales.y;
  let uvw = (vec3<f32>(c) + 0.5) / vec3<f32>(dims);
  if (fin.flags.x != 0u) {
    if (all(fin.smokeDims.xyz == dims)) {
      s += max(0.0, smokeCells[i].x);
    } else {
      s += sampleSmokeGridTrilinear(uvw, fin.smokeDims.xyz);
    }
  }
  s = max(0.0, s);
  if (fin.flags.y != 0u && s > 0.0) {
    let phiPrev = max(vec3<f32>(0.0), textureSampleLevel(prevFluence, linSampler, uvw, 0.0).rgb);
    q += fin.kappaAlbedo.w * fin.kappaAlbedo.xyz * s * phiPrev;
  }
  let qStored = clampRgbPreservingChromaticity(q * fin.scales.x, 65504.0);
  textureStore(mip0Out, vec3<i32>(c), vec4<f32>(qStored, clamp(s, 0.0, 65504.0)));
}

struct MipParams {
  parentDims: vec4<u32>,
  childDims: vec4<u32>,
}
@group(0) @binding(0) var parentMip: texture_3d<f32>;
@group(0) @binding(1) var childMip: texture_storage_3d<rgba16float, write>;
@group(0) @binding(2) var<uniform> mip: MipParams;

fn centeredTentWeight(p: i32, dz: i32, m: i32) -> f32 {
  if (p < 0 || p >= m) { return 0.0; }
  if (m == 2) { return 0.5; }
  var wt = select(0.375, 0.125, dz == -1 || dz == 2);
  if (p == 0 && dz == 0) { wt += 0.125; }
  if (p == m - 1 && dz == 1) { wt += 0.125; }
  return wt;
}

@compute @workgroup_size(4, 4, 4)
fn downsampleMip(@builtin(global_invocation_id) id: vec3<u32>) {
  if (any(id >= mip.childDims.xyz)) { return; }
  let m = mip.parentDims.xyz;
  let n = mip.childDims.xyz;
  let exactEven = (m == 2u * n) & (m > vec3<u32>(2u));

  let loX = select(i32((id.x * m.x) / n.x), 2 * i32(id.x) - 1, exactEven.x);
  let hiX = select(i32(((id.x + 1u) * m.x - 1u) / n.x), 2 * i32(id.x) + 2, exactEven.x);
  let loY = select(i32((id.y * m.y) / n.y), 2 * i32(id.y) - 1, exactEven.y);
  let hiY = select(i32(((id.y + 1u) * m.y - 1u) / n.y), 2 * i32(id.y) + 2, exactEven.y);
  let loZ = select(i32((id.z * m.z) / n.z), 2 * i32(id.z) - 1, exactEven.z);
  let hiZ = select(i32(((id.z + 1u) * m.z - 1u) / n.z), 2 * i32(id.z) + 2, exactEven.z);

  var acc = vec4<f32>(0.0);
  for (var pz = loZ; pz <= hiZ; pz++) {
    var wz = 0.0;
    if (exactEven.z) {
      wz = centeredTentWeight(pz, pz - 2 * i32(id.z), i32(m.z));
    } else if (pz >= 0 && pz < i32(m.z)) {
      let cLo = id.z * m.z; let cHi = cLo + m.z;
      let pLo = u32(pz) * n.z; let pHi = pLo + n.z;
      wz = f32(min(cHi, pHi) - max(cLo, pLo)) / f32(m.z);
    }
    if (wz <= 0.0) { continue; }
    for (var py = loY; py <= hiY; py++) {
      var wy = 0.0;
      if (exactEven.y) {
        wy = centeredTentWeight(py, py - 2 * i32(id.y), i32(m.y));
      } else if (py >= 0 && py < i32(m.y)) {
        let cLo = id.y * m.y; let cHi = cLo + m.y;
        let pLo = u32(py) * n.y; let pHi = pLo + n.y;
        wy = f32(min(cHi, pHi) - max(cLo, pLo)) / f32(m.y);
      }
      if (wy <= 0.0) { continue; }
      let wyz = wz * wy;
      for (var px = loX; px <= hiX; px++) {
        var wx = 0.0;
        if (exactEven.x) {
          wx = centeredTentWeight(px, px - 2 * i32(id.x), i32(m.x));
        } else if (px >= 0 && px < i32(m.x)) {
          let cLo = id.x * m.x; let cHi = cLo + m.x;
          let pLo = u32(px) * n.x; let pHi = pLo + n.x;
          wx = f32(min(cHi, pHi) - max(cLo, pLo)) / f32(m.x);
        }
        if (wx <= 0.0) { continue; }
        acc += textureLoad(parentMip, vec3<i32>(px, py, pz), 0) * (wyz * wx);
      }
    }
  }
  let qClamped = clampRgbPreservingChromaticity(acc.rgb, 65504.0);
  textureStore(childMip, vec3<i32>(id), vec4<f32>(qClamped, clamp(acc.a, 0.0, 65504.0)));
}
`;

const SOLID_PYRAMID_WGSL = /* wgsl */`
struct SolidMip0Params {
  mip0Dims: vec4<u32>,
}
@group(0) @binding(0) var srcSolidTex: texture_3d<u32>;
@group(0) @binding(1) var dstSolidMip0: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> sm0: SolidMip0Params;

@compute @workgroup_size(4, 4, 4)
fn buildSolidMip0(@builtin(global_invocation_id) id: vec3<u32>) {
  let m0 = sm0.mip0Dims.xyz;
  if (any(id >= m0)) { return; }
  let sDims = textureDimensions(srcSolidTex);
  if (!any(sDims > vec3<u32>(1u))) {
    textureStore(dstSolidMip0, vec3<i32>(id), vec4<f32>(0.0));
    return;
  }
  let lo = (id * sDims) / m0;
  let hi = min(sDims, max(lo + vec3<u32>(1u), ((id + vec3<u32>(1u)) * sDims + m0 - vec3<u32>(1u)) / m0));
  var occ = 0.0;
  for (var z = lo.z; z < hi.z && occ < 0.5; z++) {
    for (var y = lo.y; y < hi.y && occ < 0.5; y++) {
      for (var x = lo.x; x < hi.x; x++) {
        if (textureLoad(srcSolidTex, vec3<i32>(vec3<u32>(x, y, z)), 0).x != 0u) {
          occ = 1.0;
          break;
        }
      }
    }
  }
  let cCenter = clamp(
    vec3<i32>(((vec3<f32>(id) + 0.5) * vec3<f32>(sDims)) / vec3<f32>(m0)),
    vec3<i32>(0),
    vec3<i32>(sDims) - vec3<i32>(1)
  );
  let centerOcc = select(0.0, 1.0, textureLoad(srcSolidTex, cCenter, 0).x != 0u);
  textureStore(dstSolidMip0, vec3<i32>(id), vec4<f32>(occ, centerOcc, 0.0, 0.0));
}

struct SolidDownsampleParams {
  parentDims: vec4<u32>,
  childDims: vec4<u32>,
}
@group(0) @binding(0) var parentSolidMip: texture_3d<f32>;
@group(0) @binding(1) var childSolidMip: texture_storage_3d<rgba8unorm, write>;
@group(0) @binding(2) var<uniform> smip: SolidDownsampleParams;

@compute @workgroup_size(4, 4, 4)
fn downsampleSolidMip(@builtin(global_invocation_id) id: vec3<u32>) {
  if (any(id >= smip.childDims.xyz)) { return; }
  let m = smip.parentDims.xyz;
  let n = smip.childDims.xyz;
  let exactEven = (m == 2u * n) & (m > vec3<u32>(2u));

  let loX = max(0, select(i32((id.x * m.x) / n.x), 2 * i32(id.x) - 1, exactEven.x));
  let hiX = min(i32(m.x) - 1, select(i32(((id.x + 1u) * m.x - 1u) / n.x), 2 * i32(id.x) + 2, exactEven.x));
  let loY = max(0, select(i32((id.y * m.y) / n.y), 2 * i32(id.y) - 1, exactEven.y));
  let hiY = min(i32(m.y) - 1, select(i32(((id.y + 1u) * m.y - 1u) / n.y), 2 * i32(id.y) + 2, exactEven.y));
  let loZ = max(0, select(i32((id.z * m.z) / n.z), 2 * i32(id.z) - 1, exactEven.z));
  let hiZ = min(i32(m.z) - 1, select(i32(((id.z + 1u) * m.z - 1u) / n.z), 2 * i32(id.z) + 2, exactEven.z));

  var occ = 0.0;
  for (var pz = loZ; pz <= hiZ && occ < 0.5; pz++) {
    for (var py = loY; py <= hiY && occ < 0.5; py++) {
      for (var px = loX; px <= hiX; px++) {
        if (textureLoad(parentSolidMip, vec3<i32>(px, py, pz), 0).r > 0.0) {
          occ = 1.0;
          break;
        }
      }
    }
  }
  textureStore(childSolidMip, vec3<i32>(id), vec4<f32>(occ, 0.0, 0.0, 0.0));
}
`;

export const PARTICLE_DISTRIBUTED_GATHER_WGSL = /* wgsl */`
${PARTICLE_DISTRIBUTED_SCATTER_WGSL}

struct GatherParams {
  lightDims: vec4<u32>, // xyz: lightDims, w: tilesX
  flags: vec4<u32>, // x: useSootMask, y: hasEnvMap, z: writeSurfaceAtlas, w: maskMipLevel
  extentPitch: vec4<f32>, // xyz: extent, w: basePitch
  kappaGain: vec4<f32>, // xyz: kappaRgb, w: qUnscaleFactor (max(lightGain, 1.0))
  coneEnv: vec4<f32>, // x: coneScale, y: maxLod, z: envGain, w: skyRadiance
}

@group(0) @binding(0) var sourcePyramid: texture_3d<f32>;
@group(0) @binding(1) var pyrSampler: sampler;
@group(0) @binding(2) var envMap: texture_2d<f32>;
@group(0) @binding(3) var fluenceOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(4) var fluxDirOut: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var fluenceAtlasOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(6) var fluxDirAtlasOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(7) var<uniform> gat: GatherParams;
@group(0) @binding(8) var solidTex: texture_3d<u32>;
@group(0) @binding(9) var solidPyramid: texture_3d<f32>;

const ICOSAHEDRON_DIRS = array<vec3<f32>, 12>(
  vec3<f32>(0.0, 0.52573111, 0.85065081),
  vec3<f32>(0.0, -0.52573111, 0.85065081),
  vec3<f32>(0.0, 0.52573111, -0.85065081),
  vec3<f32>(0.0, -0.52573111, -0.85065081),
  vec3<f32>(0.52573111, 0.85065081, 0.0),
  vec3<f32>(-0.52573111, 0.85065081, 0.0),
  vec3<f32>(0.52573111, -0.85065081, 0.0),
  vec3<f32>(-0.52573111, -0.85065081, 0.0),
  vec3<f32>(0.85065081, 0.0, 0.52573111),
  vec3<f32>(-0.85065081, 0.0, 0.52573111),
  vec3<f32>(0.85065081, 0.0, -0.52573111),
  vec3<f32>(-0.85065081, 0.0, -0.52573111)
);

fn clampFluenceRgb(v: vec3<f32>, limit: f32) -> vec3<f32> {
  let pos = max(vec3<f32>(0.0), v);
  let peak = max(pos.r, max(pos.g, pos.b));
  return select(pos, pos * (limit / peak), peak > limit);
}

fn sampleEnvironmentRadiance(dir: vec3<f32>) -> vec3<f32> {
  var rad = vec3<f32>(gat.coneEnv.w);
  if (gat.flags.y != 0u && gat.coneEnv.z > 0.0) {
    let dims = vec2<f32>(textureDimensions(envMap));
    let u = fract(atan2(dir.z, dir.x) * 0.15915494309189535 + 0.5);
    let v = clamp(acos(clamp(dir.y, -1.0, 1.0)) * 0.3183098861837907, 0.0, 1.0);
    let xy = clamp(vec2<i32>(vec2<f32>(u, v) * dims), vec2<i32>(0), vec2<i32>(dims) - 1);
    rad += max(vec3<f32>(0.0), textureLoad(envMap, xy, 0).rgb) * gat.coneEnv.z;
  }
  return rad;
}

fn cellHasOrNeighborsSoot(c: vec3<i32>) -> bool {
  let maskLevel = i32(gat.flags.w);
  let dims = vec3<i32>(textureDimensions(sourcePyramid, maskLevel));
  let lo = max(vec3<i32>(0), c - vec3<i32>(1));
  let hi = min(dims - vec3<i32>(1), c + vec3<i32>(1));
  for (var z = lo.z; z <= hi.z; z++) {
    for (var y = lo.y; y <= hi.y; y++) {
      for (var x = lo.x; x <= hi.x; x++) {
        if (textureLoad(sourcePyramid, vec3<i32>(x, y, z), maskLevel).a > 0.0) {
          return true;
        }
      }
    }
  }
  return false;
}

@compute @workgroup_size(4, 4, 4)
fn gatherLightVolume(@builtin(global_invocation_id) id: vec3<u32>) {
  if (any(id >= gat.lightDims.xyz)) { return; }
  let c = vec3<i32>(id);
  let tilesX = i32(gat.lightDims.w);
  let atlasAt = vec2<i32>(
    c.x + (c.z % tilesX) * i32(gat.lightDims.x),
    c.y + (c.z / tilesX) * i32(gat.lightDims.y)
  );

  if (gat.flags.x != 0u && !cellHasOrNeighborsSoot(c)) {
    textureStore(fluenceOut, c, vec4<f32>(0.0));
    textureStore(fluxDirOut, c, vec4<f32>(0.0));
    if (gat.flags.z != 0u) {
      textureStore(fluenceAtlasOut, atlasAt, vec4<f32>(0.0));
      textureStore(fluxDirAtlasOut, atlasAt, vec4<f32>(0.0));
    }
    return;
  }

  let extent = gat.extentPitch.xyz;
  let basePitch = gat.extentPitch.w;
  let invBasePitch = 1.0 / max(basePitch, 1e-8);
  let qTapToFourPiInv = gat.kappaGain.w * invBasePitch;
  let lightPitch = extent / vec3<f32>(gat.lightDims.xyz);
  let p0 = -vec3<f32>(1.0) + (vec3<f32>(id) + 0.5) * lightPitch;
  let uvw0 = clamp((p0 + vec3<f32>(1.0)) / extent, vec3<f32>(0.0), vec3<f32>(1.0));
  let kappa = gat.kappaGain.xyz;
  let coneScale = gat.coneEnv.x;
  let maxLod = gat.coneEnv.y;

  // Analytic center tap covering [0, r0]; sourcePyramid.rgb stores q * (basePitch / (4*pi * max(G, 1)))
  let r0 = 0.5 * basePitch;
  let boxLo = vec3<f32>(-1.0);
  let boxHi = extent - vec3<f32>(1.0);
  let lumaWeights = vec3<f32>(0.2126, 0.7152, 0.0722);
  let mip0Dims = vec3<i32>(textureDimensions(sourcePyramid, 0));
  let solidDimsU = textureDimensions(solidTex);
  let hasSolids = any(solidDimsU > vec3<u32>(1u));
  let solidDims = vec3<i32>(solidDimsU);
  let solidScale = vec3<f32>(solidDimsU) / extent;
  let solidStep = select(1.0, max(0.25 * basePitch, 0.75 * extent.x / max(1.0, f32(solidDimsU.x))), hasSolids);
  let startSolidCell = clamp(vec3<i32>((p0 + vec3<f32>(1.0)) * solidScale), vec3<i32>(0), max(vec3<i32>(0), solidDims - 1));
  let startInSolid = hasSolids && textureLoad(solidTex, startSolidCell, 0).x != 0u;
  let centerCell0 = clamp(vec3<i32>(uvw0 * vec3<f32>(mip0Dims)), vec3<i32>(0), mip0Dims - 1);
  let centerTouchesSolid = hasSolids && textureSampleLevel(solidPyramid, pyrSampler, uvw0, 0.0).r > 0.0;
  let centerTap = select(
    textureSampleLevel(sourcePyramid, pyrSampler, uvw0, 0.0),
    textureLoad(sourcePyramid, centerCell0, 0),
    centerTouchesSolid
  );
  let qCenterStored = max(vec3<f32>(0.0), centerTap.rgb);
  let sCenter = max(0.0, centerTap.a);

  var sumVolL = vec3<f32>(0.0);
  var sumVolLuma = 0.0;
  var sumVolNegDir = vec3<f32>(0.0);
  var sumPyrL = vec3<f32>(0.0);
  var sumPyrLuma = 0.0;
  var sumPyrNegDir = vec3<f32>(0.0);

  for (var k = 0u; k < 12u; k++) {
    let dir = ICOSAHEDRON_DIRS[k];
    var tExit = 1e30;
    for (var axis = 0u; axis < 3u; axis++) {
      if (abs(dir[axis]) > 1e-12) {
        let t1 = (boxLo[axis] - p0[axis]) / dir[axis];
        let t2 = (boxHi[axis] - p0[axis]) / dir[axis];
        tExit = min(tExit, max(t1, t2));
      }
    }
    tExit = max(0.0, tExit);

    var exitedStartSolid = !startInSolid;
    let seg0 = min(r0, tExit);
    var hitSolid0 = false;
    if (hasSolids && seg0 > 1e-7) {
      let sCell0 = clamp(vec3<i32>((p0 + dir * seg0 + vec3<f32>(1.0)) * solidScale), vec3<i32>(0), solidDims - 1);
      let isSolid0 = textureLoad(solidTex, sCell0, 0).x != 0u;
      if (!isSolid0) {
        exitedStartSolid = true;
      } else if (exitedStartSolid) {
        hitSolid0 = true;
      }
    }
    let tau0 = kappa * sCenter * seg0;
    var Lpyr = qCenterStored * distributedAvgTransmittanceVec(tau0) * (seg0 * qTapToFourPiInv);
    var T = select(exp(-tau0), vec3<f32>(0.0), hitSolid0);

    var cur = r0;
    while (!hitSolid0 && cur < tExit) {
      let next = min(tExit, cur * 1.41421356237);
      let dr = next - cur;
      if (dr <= 1e-7) { break; }
      var effectiveNext = next;
      var hitSolid = false;
      if (hasSolids) {
        let nSub = clamp(u32(ceil(dr / solidStep)), 1u, 96u);
        let subDt = dr / f32(nSub);
        for (var sIdx = 0u; sIdx < nSub; sIdx++) {
          let tProbe = cur + (f32(sIdx) + 0.5) * subDt;
          let sCell = clamp(vec3<i32>((p0 + dir * tProbe + vec3<f32>(1.0)) * solidScale), vec3<i32>(0), solidDims - 1);
          let isSolid = textureLoad(solidTex, sCell, 0).x != 0u;
          if (!isSolid) {
            exitedStartSolid = true;
          } else if (exitedStartSolid) {
            effectiveNext = cur + f32(sIdx) * subDt;
            hitSolid = true;
            break;
          }
        }
      }
      let drEff = effectiveNext - cur;
      if (drEff > 1e-7) {
        let tMid = 0.5 * (cur + effectiveNext);
        let uvw = clamp((p0 + dir * tMid + vec3<f32>(1.0)) / extent, vec3<f32>(0.0), vec3<f32>(1.0));
        var lod = clamp(log2(max(1e-6, coneScale * tMid * invBasePitch)), 0.0, maxLod);
        var useNearestMip0 = false;
        if (hasSolids) {
          let hiLod = ceil(lod);
          if (textureSampleLevel(solidPyramid, pyrSampler, uvw, hiLod).r > 0.0) {
            var safeLod = -1;
            for (var cand = i32(hiLod) - 1; cand >= 0; cand--) {
              if (textureSampleLevel(solidPyramid, pyrSampler, uvw, f32(cand)).r == 0.0) {
                safeLod = cand;
                break;
              }
            }
            if (safeLod >= 0) {
              lod = f32(safeLod);
            } else {
              lod = 0.0;
              useNearestMip0 = true;
            }
          }
        }
        let cell0 = clamp(vec3<i32>(uvw * vec3<f32>(mip0Dims)), vec3<i32>(0), mip0Dims - 1);
        let tap = select(
          textureSampleLevel(sourcePyramid, pyrSampler, uvw, lod),
          textureLoad(sourcePyramid, cell0, 0),
          useNearestMip0
        );
        let qTapStored = max(vec3<f32>(0.0), tap.rgb);
        let sTap = max(0.0, tap.a);
        let dtau = kappa * sTap * drEff;
        Lpyr += T * qTapStored * distributedAvgTransmittanceVec(dtau) * (drEff * qTapToFourPiInv);
        T *= exp(-dtau);
      }
      if (hitSolid) {
        T = vec3<f32>(0.0);
        break;
      }
      cur = next;
    }

    // Track fire/medium radiance separately from un-gained domain-exit sky/HDRI:
    // PBR scene surfaces already receive scene.environment IBL from Three.js, so surface
    // atlases receive fire/medium light only (zero double-counted HDRI), while volume
    // soot/smoke receives G * fire + 1.0 * (T * L_env).
    sumPyrL += Lpyr;
    let pyrLuma = dot(Lpyr, lumaWeights);
    sumPyrLuma += pyrLuma;
    sumPyrNegDir -= pyrLuma * dir;

    let Lvol = Lpyr + T * sampleEnvironmentRadiance(dir);
    sumVolL += Lvol;
    let volLuma = dot(Lvol, lumaWeights);
    sumVolLuma += volLuma;
    sumVolNegDir -= volLuma * dir;
  }

  let phiVol = clampFluenceRgb((DIST_LIGHT_FOUR_PI / 12.0) * sumVolL, 65504.0);
  var dVol = vec3<f32>(0.0);
  var dVolLen = 0.0;
  if (sumVolLuma > 1e-12) {
    dVol = sumVolNegDir / sumVolLuma;
    dVolLen = length(dVol);
    if (dVolLen > 1.0) {
      dVol /= dVolLen;
      dVolLen = 1.0;
    }
  }

  textureStore(fluenceOut, c, vec4<f32>(phiVol, 1.0));
  textureStore(fluxDirOut, c, vec4<f32>(dVol, dVolLen));
  if (gat.flags.z != 0u) {
    let phiSurface = clampFluenceRgb((DIST_LIGHT_FOUR_PI / 12.0) * sumPyrL, 65504.0);
    var dSurf = vec3<f32>(0.0);
    var dSurfLen = 0.0;
    if (sumPyrLuma > 1e-12) {
      dSurf = sumPyrNegDir / sumPyrLuma;
      dSurfLen = length(dSurf);
      if (dSurfLen > 1.0) {
        dSurf /= dSurfLen;
        dSurfLen = 1.0;
      }
    }
    textureStore(fluenceAtlasOut, atlasAt, vec4<f32>(phiSurface, 1.0));
    textureStore(fluxDirAtlasOut, atlasAt, vec4<f32>(dSurf, dSurfLen));
  }
}
`;

function f16ToF32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * 2 ** (e - 15) * (1 + f / 1024);
}

async function readRgba16Float3D(device, texture, dims, mipLevel = 0) {
  const [w, h, d] = dims;
  const bytesPerPixel = 8;
  const bytesPerRow = Math.ceil((w * bytesPerPixel) / 256) * 256;
  const totalBytes = bytesPerRow * h * d;
  const read = device.createBuffer({
    size: Math.max(16, totalBytes),
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  try {
    const encoder = device.createCommandEncoder({ label: 'read distributed 3D rgba16float volume' });
    encoder.copyTextureToBuffer(
      { texture, mipLevel },
      { buffer: read, bytesPerRow, rowsPerImage: h },
      [w, h, d]
    );
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const u16 = new Uint16Array(read.getMappedRange().slice(0));
    const out = new Float32Array(w * h * d * 4);
    const rowShorts = bytesPerRow / 2;
    for (let z = 0; z < d; z++) {
      for (let y = 0; y < h; y++) {
        const srcBase = (z * h + y) * rowShorts;
        const dstBase = (z * h + y) * w * 4;
        for (let i = 0; i < w * 4; i++) {
          out[dstBase + i] = f16ToF32(u16[srcBase + i]);
        }
      }
    }
    return out;
  } finally {
    read.unmap();
    read.destroy();
  }
}

async function readRgba16Float2D(device, texture, dims) {
  const [w, h] = dims;
  return readRgba16Float3D(device, texture, [w, h, 1], 0);
}

function hasActiveSolidTexture(tex) {
  return Boolean(tex && ((tex.width ?? 1) > 1 || (tex.height ?? 1) > 1 || (tex.depthOrArrayLayers ?? 1) > 1));
}

export function createParticleDistributedLighting(device, particleDeclarations = '', retireCallback = null) {
  const sampler = device.createSampler({
    label: 'distributed lighting linear clamp sampler',
    minFilter: 'linear',
    magFilter: 'linear',
    mipmapFilter: 'linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    addressModeW: 'clamp-to-edge',
  });
  const blackEnv = device.createTexture({
    label: 'distributed lighting fallback dark environment',
    size: [1, 1],
    format: 'rgba16float',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  });
  const emptySolid = device.createTexture({
    label: 'distributed lighting fallback empty solid mask',
    size: [1, 1, 1],
    dimension: '3d',
    format: 'r8uint',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  });
  const emptySolidPyramid = device.createTexture({
    label: 'distributed lighting fallback empty solid pyramid',
    size: [1, 1, 1],
    dimension: '3d',
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING,
  });
  const emptySmoke = device.createBuffer({ label: 'empty persistent smoke fallback', size: 16, usage: GPUBufferUsage.STORAGE });
  const emptyPeer = device.createBuffer({ label: 'empty peer support fallback', size: 16, usage: GPUBufferUsage.STORAGE });
  const emptyKeys = device.createBuffer({ label: 'empty display keys fallback', size: 16, usage: GPUBufferUsage.STORAGE });
  const depositUniform = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const finalizeUniform = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const solidMip0Uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const gatherUniform = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lookupUniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  let depositPipeline = null;
  let solidMip0Pipeline = null;
  let solidDownsamplePipeline = null;
  const finalizeModule = device.createShaderModule({ label: 'distributed lighting mip builder', code: FINALIZE_AND_MIP_WGSL });
  const finalizePipeline = device.createComputePipeline({
    label: 'finalize distributed source pyramid mip 0',
    layout: 'auto',
    compute: { module: finalizeModule, entryPoint: 'finalizeMip0' },
  });
  const downsamplePipeline = device.createComputePipeline({
    label: 'downsample distributed source pyramid mip',
    layout: 'auto',
    compute: { module: finalizeModule, entryPoint: 'downsampleMip' },
  });
  const gatherModule = device.createShaderModule({ label: 'distributed lighting 12-cone gather', code: PARTICLE_DISTRIBUTED_GATHER_WGSL });
  const gatherPipeline = device.createComputePipeline({
    label: 'gather distributed fluence and flux direction',
    layout: 'auto',
    compute: { module: gatherModule, entryPoint: 'gatherLightVolume' },
  });

  let shapeKey = null;
  let plan = null;
  let additions = null;
  let sourcePyramid = null;
  let mipReadViews = [];
  let mipStorageViews = [];
  let mipParamBuffers = [];
  let solidPyramid = null;
  let solidMipReadViews = [];
  let solidMipStorageViews = [];
  let solidBuiltTexture = null;
  let solidBuiltGeneration = -1;
  let solidBuiltShapeKey = null;
  let solidPyramidBytes = 0;
  let fluenceTexture = null;
  let fluxDirTexture = null;
  let fluenceAtlas = null;
  let fluxDirAtlas = null;
  let hasPreviousLight = false;
  let lastLightGain = 1;
  let lastEffectiveQStorageScale = 1;
  let lastHeldSignature = null;
  let lastHeldEnvTexture = null;
  let lastHeldSolidTexture = null;
  let heldBounceCount = 0;
  let generation = 0;
  let lastReceipt = null;
  let lastSurfaceField = null;
  let disposed = false;

  function scheduleDestroy(items) {
    const valid = items.filter(Boolean);
    if (!valid.length) return;
    if (retireCallback) {
      retireCallback(valid);
    } else {
      queueMicrotask(() => device.queue.onSubmittedWorkDone().catch(() => {}).then(() => valid.forEach(x => x.destroy())));
    }
  }

  function releaseDynamic() {
    scheduleDestroy([additions, sourcePyramid, solidPyramid, fluenceTexture, fluxDirTexture, fluenceAtlas, fluxDirAtlas, ...mipParamBuffers]);
    additions = sourcePyramid = solidPyramid = fluenceTexture = fluxDirTexture = fluenceAtlas = fluxDirAtlas = null;
    mipReadViews = [];
    mipStorageViews = [];
    mipParamBuffers = [];
    solidMipReadViews = [];
    solidMipStorageViews = [];
    solidBuiltTexture = null;
    solidBuiltGeneration = -1;
    solidBuiltShapeKey = null;
    solidPyramidBytes = 0;
    shapeKey = null;
    plan = null;
    hasPreviousLight = false;
    lastHeldSignature = null;
    lastHeldEnvTexture = null;
    lastHeldSolidTexture = null;
    heldBounceCount = 0;
    lastReceipt = null;
    lastSurfaceField = null;
  }

  function ensureResources(dims, pyramidWidth) {
    const nextPlan = distributedLightPlan(dims, pyramidWidth, device.limits);
    const nextKey = nextPlan.sourceDims.join('x');
    if (shapeKey === nextKey && sourcePyramid) return nextPlan;
    releaseDynamic();
    plan = nextPlan;
    shapeKey = nextKey;
    generation++;

    additions = device.createBuffer({
      label: 'distributed source power and soot atomic sums',
      size: Math.max(16, plan.sourceCount * 16),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    sourcePyramid = device.createTexture({
      label: 'distributed lighting source pyramid (qScaled, s)',
      dimension: '3d',
      size: plan.sourceDims,
      mipLevelCount: plan.mipLevels,
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    for (let m = 0; m < plan.mipLevels; m++) {
      mipReadViews.push(sourcePyramid.createView({ dimension: '3d', baseMipLevel: m, mipLevelCount: 1 }));
      mipStorageViews.push(sourcePyramid.createView({ dimension: '3d', baseMipLevel: m, mipLevelCount: 1 }));
      if (m > 0) {
        const buf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
        const u = new Uint32Array(8);
        u.set([...plan.mips[m - 1], 0], 0);
        u.set([...plan.mips[m], 0], 4);
        device.queue.writeBuffer(buf, 0, u);
        mipParamBuffers.push(buf);
      }
    }
    const volUsage = GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST;
    fluenceTexture = device.createTexture({
      label: 'distributed light volume un-gained physical fluence phi',
      dimension: '3d',
      size: plan.lightDims,
      format: 'rgba16float',
      usage: volUsage,
    });
    fluxDirTexture = device.createTexture({
      label: 'distributed light volume flux direction d',
      dimension: '3d',
      size: plan.lightDims,
      format: 'rgba16float',
      usage: volUsage,
    });
    fluenceAtlas = device.createTexture({
      label: 'distributed surface fluence tile atlas',
      size: [plan.atlasWidth, plan.atlasHeight],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    fluxDirAtlas = device.createTexture({
      label: 'distributed surface flux direction tile atlas',
      size: [plan.atlasWidth, plan.atlasHeight],
      format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC,
    });
    hasPreviousLight = false;
    return plan;
  }

  function writeLookupAndState({
    phaseAsymmetry = 0,
    lightGain = 1,
    constantFluence = 0,
    multiScatter = false,
    multiScatterActive = false,
    effectiveSootMask = false,
    lightSurfaces = true,
    worldBounds = null,
    frameCount = 0,
    heldReused = false,
  }) {
    lastLightGain = lightGain;
    // fluenceTexture already stores (G * phi_fire + 1.0 * phi_env), so lookup multiplier is 1.0.
    const lookF = new Float32Array([
      ...plan.extent,
      phaseAsymmetry,
      constantFluence,
      1.0,
      0,
      0,
    ]);
    device.queue.writeBuffer(lookupUniform, 0, lookF);

    if (lightSurfaces && worldBounds) {
      lastSurfaceField = {
        status: 'effective',
        fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
        device,
        fluenceAtlas,
        fluxDirAtlas,
        grid: plan.lightDims[0],
        gridY: plan.lightDims[1],
        gridZ: plan.lightDims[2],
        tilesX: plan.tilesX,
        tilesY: plan.tilesY,
        atlasWidth: plan.atlasWidth,
        atlasHeight: plan.atlasHeight,
        worldMin: [...worldBounds.min],
        worldMax: [...worldBounds.max],
        generation,
        builtFrame: frameCount,
      };
    } else {
      lastSurfaceField = null;
    }

    lastReceipt = {
      effective: 'pyramid-12-cone-gather',
      sourceDims: [...plan.sourceDims],
      mipLevels: plan.mipLevels,
      lightDims: [...plan.lightDims],
      directions: 12,
      phaseAsymmetry,
      multiScatter: Boolean(multiScatter),
      multiScatterActive,
      sootMask: effectiveSootMask,
      lightSurfaces: Boolean(lightSurfaces),
      heldReused,
      bytes: plan.bytes + solidPyramidBytes,
    };
    return {
      receipt: lastReceipt,
      fluenceTexture,
      fluxDirTexture,
      sampler,
      lookupUniform,
      entries(baseBinding = 25) {
        return [
          { binding: baseBinding, resource: fluenceTexture.createView() },
          { binding: baseBinding + 1, resource: fluxDirTexture.createView() },
          { binding: baseBinding + 2, resource: sampler },
          { binding: baseBinding + 3, resource: { buffer: lookupUniform } },
        ];
      },
    };
  }

  function encodeGatherOnly(encoder, {
    kappaRgb,
    useSootMask,
    lightSurfaces,
    lightGain,
    envTexture,
    envGain,
    skyRadiance,
    coneScale,
    constantFluence,
    solidTexture = null,
    profileWrites = () => ({}),
  }) {
    const effectiveSootMask = Boolean(useSootMask && !lightSurfaces && constantFluence <= 0);
    const gatBuf = new ArrayBuffer(80);
    const gatU = new Uint32Array(gatBuf);
    const gatF = new Float32Array(gatBuf);
    gatU.set([...plan.lightDims, plan.tilesX], 0);
    gatU.set([
      effectiveSootMask ? 1 : 0,
      envTexture ? 1 : 0,
      lightSurfaces ? 1 : 0,
      Math.min(1, plan.mipLevels - 1),
    ], 4);
    const qUnscaleFactor = Math.max(1.0, Math.max(0, lightGain));
    gatF.set([...plan.extent, plan.basePitch], 8);
    gatF.set([...kappaRgb, qUnscaleFactor], 12);
    gatF.set([coneScale, Math.max(0, plan.mipLevels - 1), envGain, skyRadiance], 16);
    device.queue.writeBuffer(gatherUniform, 0, gatBuf);

    const gatPass = encoder.beginComputePass({ label: 'gather 12-cone distributed light volume', ...profileWrites('lightGather') });
    gatPass.setPipeline(gatherPipeline);
    gatPass.setBindGroup(0, device.createBindGroup({
      layout: gatherPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: sourcePyramid.createView() },
        { binding: 1, resource: sampler },
        { binding: 2, resource: (envTexture ?? blackEnv).createView() },
        { binding: 3, resource: fluenceTexture.createView() },
        { binding: 4, resource: fluxDirTexture.createView() },
        { binding: 5, resource: fluenceAtlas.createView() },
        { binding: 6, resource: fluxDirAtlas.createView() },
        { binding: 7, resource: { buffer: gatherUniform } },
        { binding: 8, resource: (hasActiveSolidTexture(solidTexture) ? solidTexture : emptySolid).createView() },
        { binding: 9, resource: (hasActiveSolidTexture(solidTexture) && solidPyramid ? solidPyramid : emptySolidPyramid).createView() },
      ],
    }));
    gatPass.dispatchWorkgroups(
      Math.ceil(plan.lightDims[0] / 4),
      Math.ceil(plan.lightDims[1] / 4),
      Math.ceil(plan.lightDims[2] / 4)
    );
    gatPass.end();
    return effectiveSootMask;
  }

  function ensureSolidPyramid(encoder, solidTexture, solidGeneration = 0) {
    if (!hasActiveSolidTexture(solidTexture)) {
      if (solidPyramid) {
        scheduleDestroy([solidPyramid]);
        solidPyramid = null;
        solidMipReadViews = [];
        solidMipStorageViews = [];
        solidBuiltTexture = null;
        solidBuiltGeneration = -1;
        solidBuiltShapeKey = null;
        solidPyramidBytes = 0;
      }
      return false;
    }
    if (!solidMip0Pipeline) {
      const mod = device.createShaderModule({ label: 'distributed lighting solid occupancy pyramid', code: SOLID_PYRAMID_WGSL });
      solidMip0Pipeline = device.createComputePipeline({ label: 'build solid occupancy mip 0', layout: 'auto', compute: { module: mod, entryPoint: 'buildSolidMip0' } });
      solidDownsamplePipeline = device.createComputePipeline({ label: 'downsample solid occupancy mip', layout: 'auto', compute: { module: mod, entryPoint: 'downsampleSolidMip' } });
    }
    if (!solidPyramid) {
      solidPyramid = device.createTexture({
        label: 'distributed lighting solid occupancy pyramid',
        dimension: '3d',
        size: plan.sourceDims,
        mipLevelCount: plan.mipLevels,
        format: 'rgba8unorm',
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      solidMipReadViews = [];
      solidMipStorageViews = [];
      solidPyramidBytes = 0;
      for (let m = 0; m < plan.mipLevels; m++) {
        solidMipReadViews.push(solidPyramid.createView({ dimension: '3d', baseMipLevel: m, mipLevelCount: 1 }));
        solidMipStorageViews.push(solidPyramid.createView({ dimension: '3d', baseMipLevel: m, mipLevelCount: 1 }));
        const md = plan.mips[m];
        solidPyramidBytes += md[0] * md[1] * md[2] * 4;
      }
      solidBuiltTexture = null;
      solidBuiltGeneration = -1;
      solidBuiltShapeKey = null;
    }
    if (solidBuiltTexture === solidTexture && solidBuiltGeneration === solidGeneration && solidBuiltShapeKey === shapeKey) {
      return true;
    }
    device.queue.writeBuffer(solidMip0Uniform, 0, new Uint32Array([...plan.sourceDims, 0]));
    const p0 = encoder.beginComputePass({ label: 'build distributed lighting solid mip 0' });
    p0.setPipeline(solidMip0Pipeline);
    p0.setBindGroup(0, device.createBindGroup({
      layout: solidMip0Pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: solidTexture.createView() },
        { binding: 1, resource: solidMipStorageViews[0] },
        { binding: 2, resource: { buffer: solidMip0Uniform } },
      ],
    }));
    p0.dispatchWorkgroups(Math.ceil(plan.sourceDims[0] / 4), Math.ceil(plan.sourceDims[1] / 4), Math.ceil(plan.sourceDims[2] / 4));
    p0.end();

    for (let m = 1; m < plan.mipLevels; m++) {
      const dimsM = plan.mips[m];
      const pm = encoder.beginComputePass({ label: `build distributed lighting solid mip ${m}` });
      pm.setPipeline(solidDownsamplePipeline);
      pm.setBindGroup(0, device.createBindGroup({
        layout: solidDownsamplePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: solidMipReadViews[m - 1] },
          { binding: 1, resource: solidMipStorageViews[m] },
          { binding: 2, resource: { buffer: mipParamBuffers[m - 1] } },
        ],
      }));
      pm.dispatchWorkgroups(Math.ceil(dimsM[0] / 4), Math.ceil(dimsM[1] / 4), Math.ceil(dimsM[2] / 4));
      pm.end();
    }
    solidBuiltTexture = solidTexture;
    solidBuiltGeneration = solidGeneration;
    solidBuiltShapeKey = shapeKey;
    return true;
  }

  function encodeMipsAndGather(encoder, {
    smokeBuffer = null,
    smokeDims = null,
    directBufferInput = false,
    kappaRgb = [2, 2, 2],
    albedo = 0.35,
    phaseAsymmetry = 0,
    multiScatter = false,
    useSootMask = false,
    lightSurfaces = true,
    lightGain = 1,
    envTexture = null,
    envGain = 1,
    skyRadiance = 0,
    coneScale = 0.85,
    constantFluence = 0,
    solidTexture = null,
    solidGeneration = 0,
    worldBounds = null,
    frameCount = 0,
    profileWrites = () => ({}),
  }) {
    const hasSolidPyramid = ensureSolidPyramid(encoder, solidTexture, solidGeneration);
    const clampedGain = Math.max(0, lightGain);
    const qUnscaleFactor = Math.max(1.0, clampedGain);
    const effectiveQStorageScale = plan.qStorageScale / qUnscaleFactor;
    lastEffectiveQStorageScale = effectiveQStorageScale;
    const multiScatterActive = Boolean(multiScatter && hasPreviousLight);
    const finBuf = new ArrayBuffer(96);
    const finU = new Uint32Array(finBuf);
    const finF = new Float32Array(finBuf);
    finU.set([...plan.sourceDims, plan.sourceCount], 0);
    finU.set([...(smokeDims ?? plan.sourceDims), 0], 4);
    finF.set([...plan.extent, 1 / plan.cellVolume], 8);
    finF.set([...kappaRgb, albedo], 12);
    finF.set([effectiveQStorageScale, clampedGain, 0, 0], 16);
    finU.set([
      smokeBuffer ? 1 : 0,
      multiScatterActive ? 1 : 0,
      directBufferInput ? 1 : 0,
      hasSolidPyramid ? 1 : 0,
    ], 20);
    device.queue.writeBuffer(finalizeUniform, 0, finBuf);

    const finPass = encoder.beginComputePass({ label: 'finalize distributed source pyramid mip 0', ...profileWrites('lightDeposit') });
    finPass.setPipeline(finalizePipeline);
    finPass.setBindGroup(0, device.createBindGroup({
      layout: finalizePipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: additions } },
        { binding: 1, resource: { buffer: smokeBuffer ?? emptySmoke } },
        { binding: 2, resource: fluenceTexture.createView() },
        { binding: 3, resource: sampler },
        { binding: 4, resource: mipStorageViews[0] },
        { binding: 5, resource: { buffer: finalizeUniform } },
        { binding: 6, resource: hasSolidPyramid ? solidMipReadViews[0] : emptySolidPyramid.createView() },
      ],
    }));
    finPass.dispatchWorkgroups(
      Math.ceil(plan.sourceDims[0] / 4),
      Math.ceil(plan.sourceDims[1] / 4),
      Math.ceil(plan.sourceDims[2] / 4)
    );
    finPass.end();

    // Build mips 1 .. L-1; span the single 'lightMips' timestamp pair across the full mip chain [mip 1 start .. mip L-1 end].
    const mipProfile = plan.mipLevels > 1 ? profileWrites('lightMips') : {};
    const mipTw = mipProfile?.timestampWrites;
    const lastMip = plan.mipLevels - 1;
    for (let m = 1; m < plan.mipLevels; m++) {
      const dimsM = plan.mips[m];
      let passTw = {};
      if (mipTw) {
        if (m === 1 && m === lastMip) {
          passTw = { timestampWrites: mipTw };
        } else if (m === 1) {
          passTw = { timestampWrites: { querySet: mipTw.querySet, beginningOfPassWriteIndex: mipTw.beginningOfPassWriteIndex } };
        } else if (m === lastMip) {
          passTw = { timestampWrites: { querySet: mipTw.querySet, endOfPassWriteIndex: mipTw.endOfPassWriteIndex } };
        }
      }
      const mipPass = encoder.beginComputePass({
        label: `build distributed source pyramid mip ${m}`,
        ...passTw,
      });
      mipPass.setPipeline(downsamplePipeline);
      mipPass.setBindGroup(0, device.createBindGroup({
        layout: downsamplePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: mipReadViews[m - 1] },
          { binding: 1, resource: mipStorageViews[m] },
          { binding: 2, resource: { buffer: mipParamBuffers[m - 1] } },
        ],
      }));
      mipPass.dispatchWorkgroups(
        Math.ceil(dimsM[0] / 4),
        Math.ceil(dimsM[1] / 4),
        Math.ceil(dimsM[2] / 4)
      );
      mipPass.end();
    }

    const effectiveSootMask = encodeGatherOnly(encoder, {
      kappaRgb,
      useSootMask,
      lightSurfaces,
      lightGain,
      envTexture,
      envGain,
      skyRadiance,
      coneScale,
      constantFluence,
      solidTexture,
      profileWrites,
    });
    hasPreviousLight = true;

    return writeLookupAndState({
      phaseAsymmetry,
      lightGain,
      constantFluence,
      multiScatter,
      multiScatterActive,
      effectiveSootMask,
      lightSurfaces,
      worldBounds,
      frameCount,
      heldReused: false,
    });
  }

  return {
    encode(encoder, {
      particles,
      options,
      coverageBuffer,
      smokeState = null,
      reactingPeerSupport = null,
      displayKeys = null,
      fadeActive = false,
      slots,
      dims,
      settings: s,
      material = {},
      envTexture = null,
      envGeneration = 0,
      solidTexture = null,
      solidGeneration = 0,
      worldBounds = null,
      frameCount = 0,
      step = 0,
      held = false,
      hasProfileWrites = false,
      reset = false,
      profileWrites = () => ({}),
    }) {
      if (disposed) throw Error('Distributed particle lighting is disposed');
      if (reset) {
        hasPreviousLight = false;
        lastHeldSignature = null;
        lastHeldEnvTexture = null;
        lastHeldSolidTexture = null;
        heldBounceCount = 0;
      }
      if (!s.distributedLightEnabled) {
        lastReceipt = { effective: 'off' };
        lastSurfaceField = null;
        lastHeldSignature = null;
        lastHeldEnvTexture = null;
        lastHeldSolidTexture = null;
        heldBounceCount = 0;
        return null;
      }
      const pyramidWidth = resolveDistributedPyramidWidth(s, Boolean(smokeState));
      ensureResources(dims, pyramidWidth);
      if (!depositPipeline) {
        const module = device.createShaderModule({
          label: 'deposit particles to distributed source pyramid',
          code: particleDeclarations + DEPOSIT_WGSL,
        });
        depositPipeline = device.createComputePipeline({
          label: 'deposit particle power and soot',
          layout: 'auto',
          compute: { module, entryPoint: 'depositParticles' },
        });
      }

      const kappaScalar = (material.density ?? 1) * (material.extinction ?? 2) * (material.smokeVisible ?? 1) * s.opacity;
      const kappaRgb = [kappaScalar, kappaScalar, kappaScalar];
      const albedo = material.albedo ?? 0.35;
      const effectiveSootMask = Boolean(s.distributedSootMask && !s.distributedLightSurfaces && s.distributedConstantFluence <= 0);

      // Camera-independent world-space lighting: on paused/held frames (when not actively profiling passes),
      // reuse the settled pyramid + light volume across camera orbits instead of re-depositing millions of slots
      // or letting frame-recursive multi-scatter drift while paused.
      const activeSolid = hasActiveSolidTexture(solidTexture) ? solidTexture : null;
      const heldSig = held ? JSON.stringify([
        step,
        pyramidWidth,
        dims,
        slots,
        airSlots(s),
        kappaScalar,
        albedo,
        material.kelvinPerHeat ?? null,
        material.thermalGain ?? null,
        material.cleanGain ?? null,
        material.sootBurnoutRate ?? null,
        material.sootBurnoutKelvin ?? null,
        s.acquisitionMode,
        s.radius,
        s.stretch,
        s.thicknessRadius,
        s.particleScale,
        s.emitterDepthScale,
        s.depthSupport,
        s.supportFloor,
        s.pixelFloor,
        s.maxFootprint,
        s.expansion,
        s.fitShape,
        s.gain,
        s.opacity,
        s.maxAge,
        s.stateLife,
        s.lifeFade,
        s.lifeFuel,
        s.lifeHeat,
        s.lifeSmoke,
        s.lifeQuiet,
        s.burnTime,
        s.sootYield,
        s.coverage ?? null,
        fadeActive,
        s.reactingFadeStart,
        s.reactingFadeFull,
        s.reactingFadeStrength,
        s.reactingFadeWeakBurn,
        s.reactingFadePeerBurn,
        s.reactingFadeAfterglow,
        s.distributedLightGain,
        s.distributedMultiScatter,
        effectiveSootMask,
        s.distributedLightSurfaces,
        s.distributedEnvGain,
        s.distributedSkyRadiance,
        s.distributedConeScale,
        s.distributedConstantFluence,
        Boolean(envTexture),
        envTexture ? envGeneration : 0,
        Boolean(activeSolid),
        activeSolid ? solidGeneration : 0,
        Boolean(smokeState),
        smokeState?.shape ?? null,
      ]) : null;

      const targetBounces = s.distributedMultiScatter ? 2 : 1;
      if (held && !reset && !hasProfileWrites && hasPreviousLight && heldSig === lastHeldSignature && envTexture === lastHeldEnvTexture && activeSolid === lastHeldSolidTexture && heldBounceCount >= targetBounces) {
        return writeLookupAndState({
          phaseAsymmetry: s.phaseAsymmetry,
          lightGain: s.distributedLightGain,
          constantFluence: s.distributedConstantFluence,
          multiScatter: s.distributedMultiScatter,
          multiScatterActive: Boolean(s.distributedMultiScatter),
          effectiveSootMask,
          lightSurfaces: s.distributedLightSurfaces,
          worldBounds,
          frameCount,
          heldReused: true,
        });
      }

      encoder.clearBuffer(additions);
      const depBuf = new ArrayBuffer(80);
      const depU = new Uint32Array(depBuf);
      const depF = new Float32Array(depBuf);
      depU.set([...plan.sourceDims, plan.sourceCount], 0);
      depU.set([slots, slots - airSlots(s), fadeActive && reactingPeerSupport ? 1 : 0, smokeState ? 1 : 0], 4);
      depF.set([...plan.extent, 1 / plan.cellVolume], 8);
      depF.set([...kappaRgb, albedo], 12);
      depU.set([s.distributedMultiScatter && hasPreviousLight ? 1 : 0, 0, 0, 0], 16);
      device.queue.writeBuffer(depositUniform, 0, depBuf);

      const depPass = encoder.beginComputePass({ label: 'deposit particles into distributed source buffer', ...profileWrites('lightParticles') });
      depPass.setPipeline(depositPipeline);
      depPass.setBindGroup(0, device.createBindGroup({
        layout: depositPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: particles } },
          { binding: 1, resource: { buffer: options } },
          { binding: 2, resource: { buffer: additions } },
          { binding: 3, resource: { buffer: depositUniform } },
          { binding: 4, resource: { buffer: reactingPeerSupport ?? emptyPeer } },
          { binding: 5, resource: { buffer: displayKeys ?? emptyKeys } },
          { binding: 10, resource: { buffer: coverageBuffer } },
        ],
      }));
      depPass.dispatchWorkgroups(Math.ceil(slots / 64));
      depPass.end();

      const result = encodeMipsAndGather(encoder, {
        smokeBuffer: smokeState?.buffer ?? null,
        smokeDims: smokeState?.shape ?? null,
        directBufferInput: false,
        kappaRgb,
        albedo,
        phaseAsymmetry: s.phaseAsymmetry,
        multiScatter: s.distributedMultiScatter,
        useSootMask: s.distributedSootMask,
        lightSurfaces: s.distributedLightSurfaces,
        lightGain: s.distributedLightGain,
        envTexture,
        envGain: s.distributedEnvGain,
        skyRadiance: s.distributedSkyRadiance,
        coneScale: s.distributedConeScale,
        constantFluence: s.distributedConstantFluence,
        solidTexture: activeSolid,
        solidGeneration,
        worldBounds,
        frameCount,
        profileWrites,
      });
      if (held) {
        if (heldSig === lastHeldSignature && envTexture === lastHeldEnvTexture && activeSolid === lastHeldSolidTexture) heldBounceCount++;
        else { lastHeldSignature = heldSig; lastHeldEnvTexture = envTexture; lastHeldSolidTexture = activeSolid; heldBounceCount = 1; }
      } else {
        lastHeldSignature = null;
        lastHeldEnvTexture = null;
        lastHeldSolidTexture = null;
        heldBounceCount = 0;
      }
      return result;
    },

    encodeFromSourceGrid(encoder, {
      dims,
      smokeGridWidth,
      sourceData,
      kappaRgb = [1, 1, 1],
      albedo = 0.5,
      phaseAsymmetry = 0,
      multiScatter = false,
      useSootMask = false,
      lightSurfaces = false,
      lightGain = 1,
      envTexture = null,
      envGain = 1,
      skyRadiance = 0,
      coneScale = 0.85,
      constantFluence = 0,
      solidTexture = null,
      solidGeneration = 0,
      profileWrites = () => ({}),
    }) {
      if (disposed) throw Error('Distributed particle lighting is disposed');
      ensureResources(dims, smokeGridWidth);
      if (!(sourceData instanceof Float32Array) || sourceData.length !== plan.sourceCount * 4) {
        throw Error(`Expected Float32Array of length ${plan.sourceCount * 4} for sourceData`);
      }
      device.queue.writeBuffer(additions, 0, sourceData);
      return encodeMipsAndGather(encoder, {
        smokeBuffer: null,
        directBufferInput: true,
        kappaRgb,
        albedo,
        phaseAsymmetry,
        multiScatter,
        useSootMask,
        lightSurfaces,
        lightGain,
        envTexture,
        envGain,
        skyRadiance,
        coneScale,
        constantFluence,
        solidTexture,
        solidGeneration,
        profileWrites,
      });
    },

    async readLightVolume() {
      if (!fluenceTexture || !fluxDirTexture || !plan) {
        return { available: false, fluence: new Float32Array(0), rawFluence: new Float32Array(0), fluxDir: new Float32Array(0), lightDims: [0, 0, 0] };
      }
      const [fluence, fluxDir] = await Promise.all([
        readRgba16Float3D(device, fluenceTexture, plan.lightDims, 0),
        readRgba16Float3D(device, fluxDirTexture, plan.lightDims, 0),
      ]);
      return { available: true, lightDims: [...plan.lightDims], fluence, rawFluence: fluence, fluxDir };
    },

    async readSurfaceAtlas() {
      if (!fluenceAtlas || !fluxDirAtlas || !plan) {
        return { available: false, fluence: new Float32Array(0), fluxDir: new Float32Array(0), atlasDims: [0, 0] };
      }
      const dims2d = [plan.atlasWidth, plan.atlasHeight];
      const [fluence, fluxDir] = await Promise.all([
        readRgba16Float2D(device, fluenceAtlas, dims2d),
        readRgba16Float2D(device, fluxDirAtlas, dims2d),
      ]);
      return { available: true, atlasDims: dims2d, fluence, fluxDir };
    },

    async readSourceMip(level = 0) {
      if (!sourcePyramid || !plan || level < 0 || level >= plan.mipLevels) {
        return { available: false, values: new Float32Array(0), dims: [0, 0, 0] };
      }
      const dims = plan.mips[level];
      const values = await readRgba16Float3D(device, sourcePyramid, dims, level);
      const gainDivisor = lastLightGain > 0 ? lastLightGain : 1;
      const invQScale = 1 / (lastEffectiveQStorageScale * gainDivisor);
      for (let i = 0; i < values.length; i += 4) {
        values[i] *= invQScale;
        values[i + 1] *= invQScale;
        values[i + 2] *= invQScale;
      }
      return { available: true, level, dims: [...dims], values };
    },

    get bytes() { return lastReceipt?.effective === 'pyramid-12-cone-gather' ? ((plan?.bytes ?? 0) + solidPyramidBytes) : 0; },
    get receipt() { return lastReceipt; },
    surfaceField() { return lastSurfaceField; },
    reset() { hasPreviousLight = false; lastHeldSignature = null; lastHeldEnvTexture = null; lastHeldSolidTexture = null; heldBounceCount = 0; lastSurfaceField = null; lastReceipt = null; },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseDynamic();
      scheduleDestroy([blackEnv, emptySolid, emptySolidPyramid, emptySmoke, emptyPeer, emptyKeys, depositUniform, finalizeUniform, solidMip0Uniform, gatherUniform, lookupUniform]);
    },
  };
}
