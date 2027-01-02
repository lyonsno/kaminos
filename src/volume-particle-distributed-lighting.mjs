import { airSlots, AIR_MATERIAL_WGSL } from './volume-particle-air.mjs';

// Distributed lighting for the Lagrangian particle + persistent-smoke integrator:
// 1. Deposit emitted power q (4*pi * I_particle / V_cell) and soot concentration s into mip 0 of a smoke-grid 3D pyramid.
// 2. Build power- and centroid-conserving mips down to 1x1x1.
// 3. Gather 12 icosahedron cones (+ analytic center tap + environment exit) into a half-res light volume (phi, d).
// 4. Evaluate phase-asymmetric scattering J on particles and smoke, and P1 irradiance on surfaces.

export const DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS = Object.freeze({
  distributedLightEnabled: false,
  phaseAsymmetry: 0,
  distributedMultiScatter: false,
  distributedSootMask: false,
  distributedLightSurfaces: true,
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
  overrideFluence: vec4<f32>,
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
  let phi = textureSampleLevel(distFluenceVolume, distLightSampler, uvw, 0.0).rgb;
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

export function distributedLightPlan(dims, smokeGridWidth, limits) {
  if (!Array.isArray(dims) || dims.length !== 3 || dims.some(n => !Number.isSafeInteger(n) || n < 1)) {
    throw Error('Distributed lighting requires positive 3D Fine dimensions');
  }
  if (!Number.isSafeInteger(smokeGridWidth) || smokeGridWidth < 1) {
    throw Error('Distributed lighting requires a positive smoke grid width');
  }
  const sourceDims = dims.map(n => Math.ceil(n * smokeGridWidth / dims[0]));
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
  if (limits) {
    const limit = Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize);
    if (sourceCount * 16 > limit) throw Error('Distributed lighting deposit buffer exceeds storage capacity');
  }
  const extent = [2, 2 * dims[1] / dims[0], 2];
  const cellVolume = extent.reduce((v, e, i) => v * (e / sourceDims[i]), 1);
  const tilesX = Math.min(SURFACE_ATLAS_TILES_X, lightDims[2]);
  const tilesY = Math.ceil(lightDims[2] / tilesX);
  const atlasWidth = lightDims[0] * tilesX;
  const atlasHeight = lightDims[1] * tilesY;
  const bytes = sourceCount * 16 + pyramidTexels * 8 + lightCount * 16 + atlasWidth * atlasHeight * 16;
  return {
    sourceDims,
    sourceCount,
    lightDims,
    lightCount,
    mipLevels,
    mips,
    extent,
    cellVolume,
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
  kappaAlbedo: vec4<f32>, // xyz: kappaRgb, w: albedo
  flags: vec4<u32>, // x: multiScatter, y: 0, z: 0, w: 0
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
  let p = carriers[i];
  if (p.anchor.w <= 0.0 || p.shape.w <= 0.0) { return; }
  if (i >= dep.counts.y && !airHasMixed(p)) { return; }
  if (any(p.anchor.xyz < vec3<f32>(-1.0)) || any(p.anchor.xyz >= dep.extent.xyz - vec3<f32>(1.0))) { return; }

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
  let q = (p.anchor.xyz + vec3<f32>(1.0)) / dep.extent.xyz * vec3<f32>(dims) - 0.5;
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
  extent: vec4<f32>, // xyz: extent, w: invCellVolume
  kappaAlbedo: vec4<f32>, // xyz: kappaRgb, w: albedo
  flags: vec4<u32>, // x: hasSmokeGrid, y: multiScatter, z: directBufferInput, w: 0
}
@group(0) @binding(0) var<storage, read> rawAdditions: array<u32>;
@group(0) @binding(1) var<storage, read> smokeCells: array<vec4<f32>>;
@group(0) @binding(2) var prevFluence: texture_3d<f32>;
@group(0) @binding(3) var linSampler: sampler;
@group(0) @binding(4) var mip0Out: texture_storage_3d<rgba16float, write>;
@group(0) @binding(5) var<uniform> fin: FinalizeParams;

@compute @workgroup_size(64)
fn finalizeMip0(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= fin.sourceDims.w) { return; }
  let dims = fin.sourceDims.xyz;
  let c = vec3<u32>(i % dims.x, (i / dims.x) % dims.y, i / (dims.x * dims.y));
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
  if (fin.flags.x != 0u) {
    s += max(0.0, smokeCells[i].x);
  }
  s = max(0.0, s);
  if (fin.flags.y != 0u && s > 0.0) {
    let uvw = (vec3<f32>(c) + 0.5) / vec3<f32>(dims);
    let phiPrev = max(vec3<f32>(0.0), textureSampleLevel(prevFluence, linSampler, uvw, 0.0).rgb);
    q += fin.kappaAlbedo.w * fin.kappaAlbedo.xyz * s * phiPrev;
  }
  let clamped = clamp(vec4<f32>(max(vec3<f32>(0.0), q), s), vec4<f32>(0.0), vec4<f32>(65504.0));
  textureStore(mip0Out, vec3<i32>(c), clamped);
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
  textureStore(childMip, vec3<i32>(id), clamp(acc, vec4<f32>(0.0), vec4<f32>(65504.0)));
}
`;

export const PARTICLE_DISTRIBUTED_GATHER_WGSL = /* wgsl */`
${PARTICLE_DISTRIBUTED_SCATTER_WGSL}

struct GatherParams {
  lightDims: vec4<u32>, // xyz: lightDims, w: tilesX
  flags: vec4<u32>, // x: useSootMask, y: hasEnvMap, z: writeSurfaceAtlas, w: maskMipLevel
  extentPitch: vec4<f32>, // xyz: extent, w: basePitch
  kappaGain: vec4<f32>, // xyz: kappaRgb, w: lightGain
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

// 12 unit vertices of a regular icosahedron: phi = (1 + sqrt(5))/2, inv = 1/sqrt(1 + phi^2)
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
  let lightPitch = extent / vec3<f32>(gat.lightDims.xyz);
  let p0 = -vec3<f32>(1.0) + (vec3<f32>(id) + 0.5) * lightPitch;
  let uvw0 = clamp((p0 + vec3<f32>(1.0)) / extent, vec3<f32>(0.0), vec3<f32>(1.0));
  let kappa = gat.kappaGain.xyz;
  let coneScale = gat.coneEnv.x;
  let maxLod = gat.coneEnv.y;

  // Analytic center tap covering [0, r0]
  let r0 = 0.5 * basePitch;
  let centerTap = textureSampleLevel(sourcePyramid, pyrSampler, uvw0, 0.0);
  let qCenter = max(vec3<f32>(0.0), centerTap.rgb);
  let sCenter = max(0.0, centerTap.a);

  let boxLo = vec3<f32>(-1.0);
  let boxHi = extent - vec3<f32>(1.0);
  let lumaWeights = vec3<f32>(0.2126, 0.7152, 0.0722);

  var sumL = vec3<f32>(0.0);
  var sumLuma = 0.0;
  var sumNegDir = vec3<f32>(0.0);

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

    let seg0 = min(r0, tExit);
    let tau0 = kappa * sCenter * seg0;
    var Lk = (qCenter * DIST_LIGHT_INV_FOUR_PI) * distributedAvgTransmittanceVec(tau0) * seg0;
    var T = exp(-tau0);

    var cur = r0;
    while (cur < tExit) {
      let next = min(tExit, cur * 1.41421356237);
      let dr = next - cur;
      if (dr <= 1e-7) { break; }
      let tMid = 0.5 * (cur + next);
      let uvw = clamp((p0 + dir * tMid + vec3<f32>(1.0)) / extent, vec3<f32>(0.0), vec3<f32>(1.0));
      let lod = clamp(log2(max(1e-6, coneScale * tMid / basePitch)), 0.0, maxLod);
      let tap = textureSampleLevel(sourcePyramid, pyrSampler, uvw, lod);
      let qTap = max(vec3<f32>(0.0), tap.rgb);
      let sTap = max(0.0, tap.a);
      let dtau = kappa * sTap * dr;
      Lk += T * (qTap * DIST_LIGHT_INV_FOUR_PI) * distributedAvgTransmittanceVec(dtau) * dr;
      T *= exp(-dtau);
      cur = next;
    }

    Lk += T * sampleEnvironmentRadiance(dir);
    sumL += Lk;
    let luma = dot(Lk, lumaWeights);
    sumLuma += luma;
    sumNegDir -= luma * dir;
  }

  let phi = clamp((DIST_LIGHT_FOUR_PI / 12.0) * sumL * gat.kappaGain.w, vec3<f32>(0.0), vec3<f32>(65504.0));
  var d = vec3<f32>(0.0);
  var dLen = 0.0;
  if (sumLuma > 1e-12) {
    d = sumNegDir / sumLuma;
    dLen = length(d);
    if (dLen > 1.0) {
      d /= dLen;
      dLen = 1.0;
    }
  }

  let outFluence = vec4<f32>(phi, 1.0);
  let outDir = vec4<f32>(d, dLen);
  textureStore(fluenceOut, c, outFluence);
  textureStore(fluxDirOut, c, outDir);
  if (gat.flags.z != 0u) {
    textureStore(fluenceAtlasOut, atlasAt, outFluence);
    textureStore(fluxDirAtlasOut, atlasAt, outDir);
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
  const emptySmoke = device.createBuffer({ label: 'empty persistent smoke fallback', size: 16, usage: GPUBufferUsage.STORAGE });
  const emptyPeer = device.createBuffer({ label: 'empty peer support fallback', size: 16, usage: GPUBufferUsage.STORAGE });
  const emptyKeys = device.createBuffer({ label: 'empty display keys fallback', size: 16, usage: GPUBufferUsage.STORAGE });
  const depositUniform = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const finalizeUniform = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const gatherUniform = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const lookupUniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  let depositPipeline = null;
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
  let fluenceTexture = null;
  let fluxDirTexture = null;
  let fluenceAtlas = null;
  let fluxDirAtlas = null;
  let hasPreviousLight = false;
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
    scheduleDestroy([additions, sourcePyramid, fluenceTexture, fluxDirTexture, fluenceAtlas, fluxDirAtlas, ...mipParamBuffers]);
    additions = sourcePyramid = fluenceTexture = fluxDirTexture = fluenceAtlas = fluxDirAtlas = null;
    mipReadViews = [];
    mipStorageViews = [];
    mipParamBuffers = [];
    shapeKey = null;
    plan = null;
    hasPreviousLight = false;
    lastReceipt = null;
    lastSurfaceField = null;
  }

  function ensureResources(encoder, dims, smokeGridWidth) {
    const nextPlan = distributedLightPlan(dims, smokeGridWidth, device.limits);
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
      label: 'distributed lighting source pyramid (q, s)',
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
      label: 'distributed light volume fluence phi',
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

  function encodeMipsAndGather(encoder, {
    smokeBuffer = null,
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
    worldBounds = null,
    frameCount = 0,
    profileWrites = () => ({}),
  }) {
    // Pass 2a: Finalize mip 0 (convert atomic sums -> power/soot densities + persistent smoke + optional multi-scatter)
    const finBuf = new ArrayBuffer(64);
    const finU = new Uint32Array(finBuf);
    const finF = new Float32Array(finBuf);
    finU.set([...plan.sourceDims, plan.sourceCount], 0);
    finF.set([...plan.extent, 1 / plan.cellVolume], 4);
    finF.set([...kappaRgb, albedo], 8);
    finU.set([
      smokeBuffer ? 1 : 0,
      multiScatter && hasPreviousLight ? 1 : 0,
      directBufferInput ? 1 : 0,
      0,
    ], 12);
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
      ],
    }));
    finPass.dispatchWorkgroups(Math.ceil(plan.sourceCount / 64));
    finPass.end();

    // Pass 2b: Build mips 1 .. L-1 (one pass per level so WebGPU enforces storage->texture barriers across subresources)
    for (let m = 1; m < plan.mipLevels; m++) {
      const dimsM = plan.mips[m];
      const mipPass = encoder.beginComputePass({
        label: `build distributed source pyramid mip ${m}`,
        ...(m === 1 ? profileWrites('lightMips') : {}),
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

    // Pass 3: Gather 12 icosahedron directions into half-res light volume (+ optional 2D surface atlas)
    const effectiveSootMask = Boolean(useSootMask && !lightSurfaces && constantFluence <= 0);
    const basePitch = plan.extent[0] / plan.sourceDims[0];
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
    gatF.set([...plan.extent, basePitch], 8);
    gatF.set([...kappaRgb, lightGain], 12);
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
      ],
    }));
    gatPass.dispatchWorkgroups(
      Math.ceil(plan.lightDims[0] / 4),
      Math.ceil(plan.lightDims[1] / 4),
      Math.ceil(plan.lightDims[2] / 4)
    );
    gatPass.end();

    const lookF = new Float32Array([
      ...plan.extent,
      phaseAsymmetry,
      constantFluence,
      1,
      0,
      0,
    ]);
    device.queue.writeBuffer(lookupUniform, 0, lookF);
    const multiScatterActive = Boolean(multiScatter && hasPreviousLight);
    hasPreviousLight = true;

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
      bytes: plan.bytes,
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
      worldBounds = null,
      frameCount = 0,
      reset = false,
      profileWrites = () => ({}),
    }) {
      if (disposed) throw Error('Distributed particle lighting is disposed');
      if (reset) hasPreviousLight = false;
      if (!s.distributedLightEnabled) {
        lastReceipt = { effective: 'off' };
        lastSurfaceField = null;
        return null;
      }
      ensureResources(encoder, dims, s.smokeGridWidth);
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

      return encodeMipsAndGather(encoder, {
        smokeBuffer: smokeState?.buffer ?? null,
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
        worldBounds,
        frameCount,
        profileWrites,
      });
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
    }) {
      if (disposed) throw Error('Distributed particle lighting is disposed');
      ensureResources(encoder, dims, smokeGridWidth);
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
      });
    },

    async readLightVolume() {
      if (!fluenceTexture || !fluxDirTexture || !plan) {
        return { available: false, fluence: new Float32Array(0), fluxDir: new Float32Array(0), lightDims: [0, 0, 0] };
      }
      const [fluence, fluxDir] = await Promise.all([
        readRgba16Float3D(device, fluenceTexture, plan.lightDims, 0),
        readRgba16Float3D(device, fluxDirTexture, plan.lightDims, 0),
      ]);
      return { available: true, lightDims: [...plan.lightDims], fluence, fluxDir };
    },

    async readSourceMip(level = 0) {
      if (!sourcePyramid || !plan || level < 0 || level >= plan.mipLevels) {
        return { available: false, values: new Float32Array(0), dims: [0, 0, 0] };
      }
      const dims = plan.mips[level];
      const values = await readRgba16Float3D(device, sourcePyramid, dims, level);
      return { available: true, level, dims: [...dims], values };
    },

    get bytes() { return lastReceipt?.effective === 'pyramid-12-cone-gather' ? (plan?.bytes ?? 0) : 0; },
    get receipt() { return lastReceipt; },
    surfaceField() { return lastSurfaceField; },
    reset() { hasPreviousLight = false; lastSurfaceField = null; lastReceipt = null; },
    dispose() {
      if (disposed) return;
      disposed = true;
      releaseDynamic();
      scheduleDestroy([blackEnv, emptySmoke, emptyPeer, emptyKeys, depositUniform, finalizeUniform, gatherUniform, lookupUniform]);
    },
  };
}
