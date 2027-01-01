// 2D isotropic jittered-triangular substrate-bonded thin-film thermal fracture solver on WebGPU.
// Adapts Kaminos's cooling-section cohesive spring-lattice fracture law
// (experiments/cooling-section/section-solver.mjs) to a 6-neighbor jittered equilateral
// triangular thin-film lattice coupled via Winkler substrate shear-lag springs to the
// sprayed enamel thickness & score cuts in experiments/coating-peel/spray-cure.mjs.
// The dual of the jittered triangular lattice is an organic polygonal Voronoi crack network
// free of Cartesian 0/90-degree staircase artifacts.
import { recipe, width as couponWidth, length as couponLength } from './spray-cure.mjs';

export const CRAZE_PROTOCOLS = Object.freeze({
  'quench-wave': 'Quench wave',
  'kiln-cool': 'Kiln cool',
  'quench-spots': 'Spot quench',
});

const PROTOCOL_INDEX = Object.freeze({
  'quench-wave': 0,
  'kiln-cool': 1,
  'quench-spots': 2,
});

// Equilateral triangular lattice spanning the 6.4 x 5.2 mm sprayed enamel coupon:
// dx = 0.05 mm (129 cols), dz = 0.04333 mm (121 rows, ratio = 0.8667 ~= sqrt(3)/2).
export const CRAZE_NX = recipe.nx; // 129
export const CRAZE_NZ = 121;

const DEFAULTS = Object.freeze({
  nx: CRAZE_NX,
  nz: CRAZE_NZ,
  width: couponWidth,
  length: couponLength,
  protocol: 'quench-wave',
  contraction: 0.088,
  toughness: 0.0036,
  adhesion: 0.032,
  variation: 0.24,
  diffusivity: 0.10,
  coolingRate: 0.068,
  frontSpeed: 0.36,
  frontWidth: 1.05,
  relaxationSweeps: 96,
  substeps: 4,
  seed: 34,
  quenchSpots: [],
});

const REFERENCE_FILM_UM = 55;
const JITTER_FRACTION = 0.22;

function hash2d(i, j, seed) {
  let h = Math.imul(i + 37, 374761393) + Math.imul(j + 91, 668265263) + Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function validateSpot(spot, width, length) {
  if (!spot || typeof spot !== 'object' || Array.isArray(spot)) {
    throw Error('Quench spot must be an object');
  }
  const { x, z, radius = 0.72, strength = 1.0 } = spot;
  if (!Number.isFinite(x) || !Number.isFinite(z) || x < 0 || x > width || z < 0 || z > length) {
    throw Error('Quench spot coordinates must lie inside the enamel coupon');
  }
  if (!Number.isFinite(radius) || radius <= 0 || radius > Math.max(width, length) * 2) {
    throw Error('Quench spot radius must be positive and finite');
  }
  if (!Number.isFinite(strength) || strength <= 0 || strength > 4) {
    throw Error('Quench spot strength must be in (0, 4]');
  }
  return { x, z, radius, strength };
}

export function crazeConfig(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw Error('Thermal craquelure options must be an object');
  }
  for (const key of Object.keys(options)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw Error('Unknown thermal craquelure option: ' + key);
  }
  const c = { ...DEFAULTS, ...options };
  if (!Object.hasOwn(CRAZE_PROTOCOLS, c.protocol)) {
    throw Error('Unknown thermal craquelure protocol: ' + c.protocol);
  }
  for (const key of ['nx', 'nz', 'relaxationSweeps', 'substeps', 'seed']) {
    if (!Number.isSafeInteger(c[key]) || c[key] < (key === 'seed' ? 0 : 1)) {
      throw Error('Invalid integer thermal craquelure option: ' + key);
    }
  }
  if (c.nx < 4 || c.nz < 4) throw Error('Enamel lattice requires at least 4x4 nodes');
  for (const key of ['width', 'length', 'toughness', 'frontSpeed', 'frontWidth']) {
    if (!Number.isFinite(c[key]) || c[key] <= 0) {
      throw Error('Positive thermal craquelure option required: ' + key);
    }
  }
  for (const key of ['contraction', 'adhesion', 'variation', 'diffusivity', 'coolingRate']) {
    if (!Number.isFinite(c[key]) || c[key] < 0) {
      throw Error('Nonnegative thermal craquelure option required: ' + key);
    }
  }
  if (c.contraction >= 0.95) throw Error('Contraction must be below 0.95');
  if (c.variation >= 0.9) throw Error('Toughness variation must be below 0.9');
  if (c.diffusivity > 0.14) throw Error('Thermal diffusivity exceeds explicit 6-neighbor CFL bound (0.14)');
  if (c.coolingRate > 0.22) throw Error('Cooling rate exceeds explicit CFL bound (0.22)');
  if (!Array.isArray(c.quenchSpots)) throw Error('quenchSpots must be an array');
  const quenchSpots = c.quenchSpots.map(s => validateSpot(s, c.width, c.length));
  const count = c.nx * c.nz;
  const dx = c.width / (c.nx - 1);
  const dz = c.length / (c.nz - 1);
  return { ...c, count, dx, dz, quenchSpots };
}

// Three owned forward bonds from node (i, j) on an odd-r staggered triangular lattice.
export function forwardBondNeighbor(i, j, k) {
  const p = j & 1;
  if (k === 0) return [i + 1, j];
  if (k === 1) return [i + p, j + 1];
  return [i + p - 1, j + 1];
}

// Two triangle apex neighbors flanking owned bond k of node (i, j) for dual Voronoi segments.
export function bondApexNeighbors(i, j, k) {
  const p = j & 1;
  if (k === 0) return [[i + p, j + 1], [i + p, j - 1]];
  if (k === 1) return [[i + p - 1, j + 1], [i + 1, j]];
  return [[i - 1, j], [i + p, j + 1]];
}

// Deterministic jittered equilateral rest coordinates in mm spanning [0, width] x [0, length].
export function buildRestPositions(c) {
  const pos = new Float32Array(c.count * 2);
  for (let j = 0, k = 0; j < c.nz; j++) {
    const odd = (j & 1) !== 0;
    const zBase = j * c.dz;
    for (let i = 0; i < c.nx; i++, k++) {
      let x = (i + (odd ? 0.5 : 0)) * c.dx;
      let z = zBase;
      if (i === 0) x = 0;
      else if (i === c.nx - 1) x = c.width;
      else {
        x += (hash2d(i, j, c.seed ^ 0x1357) * 2 - 1) * JITTER_FRACTION * c.dx;
      }
      if (j > 0 && j < c.nz - 1) {
        z += (hash2d(i, j, c.seed ^ 0x2468) * 2 - 1) * JITTER_FRACTION * c.dz;
      }
      pos[k * 2] = Math.max(0, Math.min(c.width, x));
      pos[k * 2 + 1] = Math.max(0, Math.min(c.length, z));
    }
  }
  return pos;
}

function sampleSurfaceField(arr, fallback, xMm, zMm) {
  if (!arr) return fallback;
  const fx = Math.max(0, Math.min(recipe.nx - 1, xMm / recipe.pitch));
  const fz = Math.max(0, Math.min(recipe.nz - 1, zMm / recipe.pitch));
  const i0 = Math.min(recipe.nx - 1, Math.floor(fx));
  const j0 = Math.min(recipe.nz - 1, Math.floor(fz));
  const i1 = Math.min(recipe.nx - 1, i0 + 1);
  const j1 = Math.min(recipe.nz - 1, j0 + 1);
  const tx = fx - i0;
  const tz = fz - j0;
  const v0 = arr[j0 * recipe.nx + i0] * (1 - tx) + arr[j0 * recipe.nx + i1] * tx;
  const v1 = arr[j1 * recipe.nx + i0] * (1 - tx) + arr[j1 * recipe.nx + i1] * tx;
  return v0 * (1 - tz) + v1 * tz;
}

function buildFilmData(surface, restPos, c) {
  if (!surface?.film || surface.film.length !== recipe.nx * recipe.nz || !surface.cut || surface.cut.length !== recipe.nx * recipe.nz) {
    throw Error('Thermal craquelure requires a sprayed enamel surface matching coupon dimensions');
  }
  const data = new Float32Array(c.count * 4);
  for (let j = 0, k = 0; j < c.nz; j++) {
    for (let i = 0; i < c.nx; i++, k++) {
      const x = restPos[k * 2];
      const z = restPos[k * 2 + 1];
      const filmUm = Math.max(0, sampleSurfaceField(surface.film, 0, x, z));
      const cutUm = Math.max(0, sampleSurfaceField(surface.cut, 0, x, z));
      const remaining = Math.max(0, filmUm - cutUm);
      // Effective film stiffness scales with local remaining enamel thickness.
      // Bare feathered primer (<1 um enamel) keeps a tiny compliant floor so it does not shatter artificially.
      const thicknessNorm = Math.max(0.08, Math.min(2.4, remaining / REFERENCE_FILM_UM));
      // Smooth spatial flaw field + fine micro-flaws so primary cracks nucleate sparsely at weak flaws
      // and propagate cleanly across intact islands instead of shattering everywhere simultaneously.
      const nFine = hash2d(i, j, c.seed);
      const nMed = hash2d(i >> 2, j >> 2, c.seed ^ 0x51a7);
      const nCoarse = hash2d(i >> 3, j >> 3, c.seed ^ 0x9e37);
      const grain = 0.45 * nFine + 0.35 * nMed + 0.20 * nCoarse;
      const toughnessMult = Math.max(0.2, 1 + c.variation * (2 * grain - 1));
      const intactRatio = filmUm > 1e-6 ? Math.max(0, Math.min(1, remaining / filmUm)) : 0;
      const scoreFactor = cutUm > 0.5 ? (0.12 + 0.88 * intactRatio * intactRatio) : 1.0;
      let sink = 0;
      for (const spot of c.quenchSpots) {
        const d2 = (x - spot.x) ** 2 + (z - spot.z) ** 2;
        const r2 = spot.radius * spot.radius;
        if (d2 < 6.25 * r2) {
          sink = Math.max(sink, spot.strength * Math.exp(-d2 / (0.65 * r2)));
        }
      }
      data[k * 4] = thicknessNorm;
      data[k * 4 + 1] = toughnessMult * scoreFactor;
      data[k * 4 + 2] = intactRatio;
      data[k * 4 + 3] = Math.min(2.5, sink);
    }
  }
  return data;
}

function buildScoreMask(surface, restPos, c) {
  const mask = new Uint32Array(c.count);
  for (let j = 0; j < c.nz; j++) {
    for (let i = 0; i < c.nx; i++) {
      const a = j * c.nx + i;
      const cutA = sampleSurfaceField(surface.cut, 0, restPos[a * 2], restPos[a * 2 + 1]);
      const remA = sampleSurfaceField(surface.film, 0, restPos[a * 2], restPos[a * 2 + 1]) - cutA;
      let bits = 0;
      for (let b = 0; b < 3; b++) {
        const [ni, nj] = forwardBondNeighbor(i, j, b);
        if (ni < 0 || ni >= c.nx || nj < 0 || nj >= c.nz) continue;
        const other = nj * c.nx + ni;
        const cutB = sampleSurfaceField(surface.cut, 0, restPos[other * 2], restPos[other * 2 + 1]);
        const remB = sampleSurfaceField(surface.film, 0, restPos[other * 2], restPos[other * 2 + 1]) - cutB;
        if ((cutA > 0.5 && remA <= 0.5) || (cutB > 0.5 && remB <= 0.5)) {
          bits |= 1 << b;
        }
      }
      mask[a] = bits;
    }
  }
  return mask;
}

function buildInitialPoints(scoreMask, c) {
  const values = new Float32Array(c.count * 4);
  for (let k = 0; k < c.count; k++) {
    values[k * 4 + 2] = 1.0; // Kiln-fired hot enamel starts at normalized T = 1.
    values[k * 4 + 3] = scoreMask[k];
  }
  return values;
}

export const THERMAL_CRAZE_WGSL = `
struct Params {
  shape: vec4u,    // nx, nz, count, protocol (0=wave, 1=kiln, 2=spots)
  mech: vec4f,     // contraction, toughness, adhesion, refSpacingMm
  thermal: vec4f,  // diffusivity, coolingRate, frontStep, frontWidth
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> points: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> nextPoints: array<vec4f>;
@group(0) @binding(3) var<storage, read> film: array<vec4f>;
@group(0) @binding(4) var<storage, read> restPos: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> clock: array<u32>;

fn inBounds(p: vec2i) -> bool {
  return p.x >= 0 && p.x < i32(params.shape.x) && p.y >= 0 && p.y < i32(params.shape.y);
}

fn idx(p: vec2i) -> u32 {
  return u32(p.x) + u32(p.y) * params.shape.x;
}

fn fwdNeighbor(p: vec2i, k: u32) -> vec2i {
  let odd = p.y & 1;
  if (k == 0u) { return vec2i(p.x + 1, p.y); }
  if (k == 1u) { return vec2i(p.x + odd, p.y + 1); }
  return vec2i(p.x + odd - 1, p.y + 1);
}

fn bwdNeighbor(p: vec2i, k: u32) -> vec2i {
  let odd = p.y & 1;
  if (k == 0u) { return vec2i(p.x - 1, p.y); }
  if (k == 1u) { return vec2i(p.x + odd - 1, p.y - 1); }
  return vec2i(p.x + odd, p.y - 1);
}

// Transverse-to-normal Born cohesive bond ratio (0.35 -> 2D isotropic vitreous ceramic nu ~= 0.194).
const SHEAR_RATIO = 0.35;

fn bondStrainNorm(a: vec4f, b: vec4f, ra: vec2f, rb: vec2f) -> vec3f {
  // Normalized to refSpacingMm so dimensionless mechanical parameters stay scale-invariant.
  // Returns vec3(extNormal, extShear, L).
  let dr = (rb - ra) / params.mech.w;
  let L = max(length(dr), 1e-4);
  let dir = dr / L;
  let perp = vec2f(-dir.y, dir.x);
  let du = b.xy - a.xy;
  let shrink = params.mech.x * (1. - .5 * (a.z + b.z));
  let extN = dot(du, dir) + shrink * L;
  let extT = dot(du, perp);
  return vec3f(extN, extT, L);
}

@compute @workgroup_size(1) fn tick() {
  clock[0] += 1u;
}

@compute @workgroup_size(128) fn cool(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.shape.z) { return; }
  let nx = i32(params.shape.x);
  let p = vec2i(i32(i) % nx, i32(i) / nx);
  let a = points[i];
  let f = film[i];
  let r = restPos[i];

  // Explicit 6-neighbor isotropic heat diffusion on the triangular reference lattice.
  var lap = 0.;
  for (var k = 0u; k < 3u; k++) {
    let nf = fwdNeighbor(p, k);
    if (inBounds(nf)) { lap += points[idx(nf)].z - a.z; }
    let nb = bwdNeighbor(p, k);
    if (inBounds(nb)) { lap += points[idx(nb)].z - a.z; }
  }

  var temp = a.z + (2. / 3.) * params.thermal.x * lap;
  let proto = params.shape.w;
  let tStep = f32(clock[0]);

  if (proto == 0u) {
    // Traveling thermal-shock quench wave sweeping from thick enamel toward the feathered edge.
    let front = tStep * params.thermal.z - .35;
    let waveBias = .22 * sin(r.y * 1.15);
    let waveWarmth = smoothstep(front - params.thermal.w, front, r.x + waveBias);
    let pull = (1. - waveWarmth) * max(params.thermal.y * 2.1, .12);
    temp = temp - pull * temp;
  } else if (proto == 1u) {
    // Uniform kiln cool-down: thinner feathered enamel cools slightly faster than thick pools.
    let thermalInertia = .65 + .50 * f.x;
    temp = temp - (params.thermal.y / thermalInertia) * temp;
  }

  // Localized quench drops (active in Spot quench and additive in all protocols).
  if (f.w > 0.) {
    let spotPull = min(.52, f.w * max(.15, params.thermal.y * 2.5));
    temp = temp - spotPull * temp;
  }

  nextPoints[i] = vec4f(a.xy, clamp(temp, 0., 1.), a.w);
}

@compute @workgroup_size(128) fn relax(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.shape.z) { return; }
  let nx = i32(params.shape.x);
  let p = vec2i(i32(i) % nx, i32(i) / nx);
  let a = points[i];
  let fa = film[i];
  let ra = restPos[i];

  // Winkler substrate shear-lag coupling to primer/steel underneath the thin enamel film.
  // Assemble exact 2x2 symmetric local Hessian block H = [[hxx, hxy], [hxy, hyy]] so
  // block-Jacobi with omega = 0.50 is unconditionally stable (rho < 1) across all angles,
  // isolated 1-bond diagonal shards, and all adhesion >= 0.
  let kSub = params.mech.z;
  var force = -kSub * a.xy;
  var hxx = kSub;
  var hyy = kSub;
  var hxy = 0.;

  for (var k = 0u; k < 3u; k++) {
    let nf = fwdNeighbor(p, k);
    if (inBounds(nf) && (u32(a.w) & (1u << k)) == 0u) {
      let j = idx(nf);
      let b = points[j];
      let rb = restPos[j];
      let st = bondStrainNorm(a, b, ra, rb);
      let dir = normalize(rb - ra);
      let perp = vec2f(-dir.y, dir.x);
      let hBar = .5 * (fa.x + film[j].x);
      let kn = hBar / st.z;
      let kt = SHEAR_RATIO * kn;
      force += kn * st.x * dir + kt * st.y * perp;
      hxx += kn * dir.x * dir.x + kt * perp.x * perp.x;
      hyy += kn * dir.y * dir.y + kt * perp.y * perp.y;
      hxy += (kn - kt) * dir.x * dir.y;
    }
    let nb = bwdNeighbor(p, k);
    if (inBounds(nb)) {
      let j = idx(nb);
      let b = points[j];
      if ((u32(b.w) & (1u << k)) == 0u) {
        let rb = restPos[j];
        let st = bondStrainNorm(a, b, ra, rb);
        let dir = normalize(rb - ra);
        let perp = vec2f(-dir.y, dir.x);
        let hBar = .5 * (fa.x + film[j].x);
        let kn = hBar / st.z;
        let kt = SHEAR_RATIO * kn;
        force += kn * st.x * dir + kt * st.y * perp;
        hxx += kn * dir.x * dir.x + kt * perp.x * perp.x;
        hyy += kn * dir.y * dir.y + kt * perp.y * perp.y;
        hxy += (kn - kt) * dir.x * dir.y;
      }
    }
  }

  let omega = .50;
  let det = hxx * hyy - hxy * hxy;
  let invF = select(
    vec2f(0., 0.),
    vec2f(hyy * force.x - hxy * force.y, hxx * force.y - hxy * force.x) / det,
    det > 1e-10,
  );
  nextPoints[i] = vec4f(a.xy + omega * invF, a.zw);
}

@compute @workgroup_size(128) fn fracture(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= params.shape.z) { return; }
  let nx = i32(params.shape.x);
  let p = vec2i(i32(i) % nx, i32(i) / nx);
  let a = points[i];
  let fa = film[i];
  let ra = restPos[i];
  var mask = u32(a.w);

  // Break at most the single most-overstressed intact bond owned by this node per substep.
  var bestBit = 0u;
  var bestRatio = 1.;

  for (var k = 0u; k < 3u; k++) {
    let bit = 1u << k;
    let nf = fwdNeighbor(p, k);
    if (!inBounds(nf) || (mask & bit) != 0u) { continue; }
    let j = idx(nf);
    let b = points[j];
    let fb = film[j];
    let rb = restPos[j];
    let st = bondStrainNorm(a, b, ra, rb);
    let posN = max(0., st.x);
    let hBar = .5 * (fa.x + fb.x);
    // Mixed-mode Griffith cohesive strain energy (Mode I normal tension + Mode II transverse shear).
    let energy = .5 * (hBar / st.z) * (posN * posN + SHEAR_RATIO * st.y * st.y);
    if (energy <= 0.) { continue; }
    let localToughness = params.mech.y * .5 * (fa.y + fb.y);
    let ratio = energy / max(localToughness, 1e-9);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestBit = bit;
    }
  }

  if (bestBit != 0u) {
    mask |= bestBit;
  }
  nextPoints[i] = vec4f(a.xyz, f32(mask));
}
`;

export async function createThermalCrazeSolver({ device, surface, options = {}, pointBuffer } = {}) {
  if (!device) throw Error('WebGPU device required for thermal craquelure solver');
  const config = crazeConfig(options);
  const bytes = config.count * 16;
  const posBytes = config.count * 8;
  const usage = GPUBufferUsage;
  const groups = Math.ceil(config.count / 128);
  if (bytes > Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize) ||
      groups > device.limits.maxComputeWorkgroupsPerDimension) {
    throw Error('Thermal craquelure lattice exceeds device allocation limits');
  }
  const flags = usage.STORAGE | usage.COPY_SRC | usage.COPY_DST;
  if (pointBuffer && (pointBuffer.size !== bytes || (pointBuffer.usage & flags) !== flags)) {
    throw Error('Thermal craquelure presentation buffer has invalid size or usage');
  }

  const owned = [];
  const allocate = (size, bufferUsage, label) => {
    const buffer = device.createBuffer({ size, usage: bufferUsage, label });
    owned.push(buffer);
    return buffer;
  };
  const states = [
    pointBuffer ?? allocate(bytes, flags, 'Enamel thermal craze points'),
    allocate(bytes, flags, 'Enamel thermal craze scratch'),
  ];
  const filmBuffer = allocate(bytes, usage.STORAGE | usage.COPY_DST, 'Enamel film properties');
  const restBuffer = allocate(posBytes, usage.STORAGE | usage.COPY_DST, 'Enamel jittered rest positions');
  const paramsBuffer = allocate(48, usage.UNIFORM | usage.COPY_DST, 'Enamel thermal craze params');
  const clockBuffer = allocate(4, usage.STORAGE | usage.COPY_DST, 'Enamel thermal craze clock');

  let currentConfig = config;
  let currentSurface = surface;
  let restPos = buildRestPositions(currentConfig);
  let scoreMask = buildScoreMask(currentSurface, restPos, currentConfig);
  let initialPoints = buildInitialPoints(scoreMask, currentConfig);
  let steps = 0;
  let disposed = false;
  let pending = null;
  let fault = null;

  function writeUniforms(c) {
    const uniform = new ArrayBuffer(48);
    new Uint32Array(uniform).set([c.nx, c.nz, c.count, PROTOCOL_INDEX[c.protocol]], 0);
    new Float32Array(uniform).set([
      c.contraction, c.toughness, c.adhesion, c.dx,
      c.diffusivity, c.coolingRate, c.frontSpeed, c.frontWidth,
    ], 4);
    device.queue.writeBuffer(paramsBuffer, 0, uniform);
  }

  function waitForSubmission(submit) {
    const scopes = ['internal', 'out-of-memory', 'validation'];
    for (const filter of scopes) device.pushErrorScope(filter);
    let thrown;
    try {
      submit();
    } catch (error) {
      thrown = error;
    }
    const errors = scopes.map(() => device.popErrorScope());
    return Promise.all([...errors, device.queue.onSubmittedWorkDone()]).then(results => {
      const error = thrown ?? results.find(Boolean);
      if (error) throw Error('Enamel thermal craze GPU: ' + error.message);
    });
  }

  const read = () => ({
    route: 'enamel-thermal-craze.webgpu.cohesive-lattice.v1',
    steps,
    fault,
    frontPosition: currentConfig.protocol === 'quench-wave' ? steps * currentConfig.frontSpeed : null,
    config: currentConfig,
  });

  async function reset(nextOptions, nextSurface) {
    if (disposed || pending) throw Error('Thermal craquelure solver is busy or disposed');
    const { count: _count, dx: _dx, dz: _dz, ...baseOptions } = currentConfig;
    const merged = nextOptions ? crazeConfig({ ...baseOptions, ...nextOptions }) : currentConfig;
    if (merged.nx !== config.nx || merged.nz !== config.nz) {
      throw Error('Lattice dimensions cannot change without recreating the thermal solver');
    }
    const surf = nextSurface ?? currentSurface;
    const nextRest = buildRestPositions(merged);
    const nextFilm = buildFilmData(surf, nextRest, merged);
    const nextScoreMask = buildScoreMask(surf, nextRest, merged);
    const nextInitial = buildInitialPoints(nextScoreMask, merged);
    pending = waitForSubmission(() => {
      writeUniforms(merged);
      device.queue.writeBuffer(restBuffer, 0, nextRest);
      device.queue.writeBuffer(filmBuffer, 0, nextFilm);
      device.queue.writeBuffer(clockBuffer, 0, new Uint32Array(1));
      device.queue.writeBuffer(states[0], 0, nextInitial);
    });
    try {
      await pending;
      currentConfig = merged;
      currentSurface = surf;
      restPos = nextRest;
      scoreMask = nextScoreMask;
      initialPoints = nextInitial;
      steps = 0;
      fault = null;
      return read();
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      pending = null;
    }
  }

  async function addQuenchSpot(spot) {
    if (disposed || pending) throw Error('Thermal craquelure solver is busy or disposed');
    if (fault) throw Error(fault);
    const valid = validateSpot(spot, currentConfig.width, currentConfig.length);
    const nextConfig = { ...currentConfig, quenchSpots: [...currentConfig.quenchSpots, valid] };
    const nextFilm = buildFilmData(currentSurface, restPos, nextConfig);
    pending = waitForSubmission(() => {
      device.queue.writeBuffer(filmBuffer, 0, nextFilm);
    });
    try {
      await pending;
      currentConfig = nextConfig;
      return read();
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      pending = null;
    }
  }

  async function syncScoreCuts(nextSurface) {
    if (disposed || pending) throw Error('Thermal craquelure solver is busy or disposed');
    if (fault) throw Error(fault);
    const nextScoreMask = buildScoreMask(nextSurface, restPos, currentConfig);
    const nextFilm = buildFilmData(nextSurface, restPos, currentConfig);
    const liveSnap = await snapshot();
    const mergedPoints = new Float32Array(liveSnap.points);
    for (let k = 0; k < currentConfig.count; k++) {
      mergedPoints[k * 4 + 3] = (mergedPoints[k * 4 + 3] | nextScoreMask[k]) >>> 0;
    }
    pending = waitForSubmission(() => {
      device.queue.writeBuffer(filmBuffer, 0, nextFilm);
      device.queue.writeBuffer(states[0], 0, mergedPoints);
    });
    try {
      await pending;
      currentSurface = nextSurface;
      scoreMask = nextScoreMask;
      return read();
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      pending = null;
    }
  }

  const kernels = {};
  try {
    const module = device.createShaderModule({ code: THERMAL_CRAZE_WGSL, label: 'Enamel thermal craze' });
    const errors = (await module.getCompilationInfo()).messages.filter(m => m.type === 'error');
    if (errors.length) throw Error(errors.map(m => m.message).join('\n'));
    const layouts = {
      tick: [5],
      cool: [0, 1, 2, 3, 4, 5],
      relax: [0, 1, 2, 3, 4],
      fracture: [0, 1, 2, 3, 4],
    };
    for (const [name, bindings] of Object.entries(layouts)) {
      const pipeline = await device.createComputePipelineAsync({
        layout: 'auto',
        compute: { module, entryPoint: name },
        label: 'enamel-craze-' + name,
      });
      const bindGroups = [0, 1].map(src => {
        const resources = [paramsBuffer, states[src], states[1 - src], filmBuffer, restBuffer, clockBuffer];
        const entries = bindings.map(b => ({ binding: b, resource: { buffer: resources[b] } }));
        return device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
      });
      kernels[name] = { pipeline, bindGroups };
    }
    await reset();
  } catch (error) {
    for (const buffer of owned) buffer.destroy();
    throw error;
  }

  async function advance(count = 1) {
    if (disposed || pending) throw Error('Thermal craquelure solver is busy or disposed');
    if (!Number.isSafeInteger(count) || count < 1 || steps + count > 0xffffffff) {
      throw Error('Positive integer step count required');
    }
    if (fault) throw Error(fault);
    const substeps = currentConfig.substeps;
    const sweepsPerSubstep = Math.max(8, Math.ceil(currentConfig.relaxationSweeps / substeps));
    pending = waitForSubmission(() => {
      const encoder = device.createCommandEncoder({ label: 'Enamel thermal craze advance' });
      const pass = encoder.beginComputePass();
      let source = 0;
      const dispatch = (name, workgroups) => {
        const kernel = kernels[name];
        pass.setPipeline(kernel.pipeline);
        pass.setBindGroup(0, kernel.bindGroups[source]);
        pass.dispatchWorkgroups(workgroups);
      };
      for (let step = 0; step < count; step++) {
        dispatch('tick', 1);
        dispatch('cool', groups);
        source = 1 - source;
        for (let sub = 0; sub < substeps; sub++) {
          for (let sweep = 0; sweep < sweepsPerSubstep; sweep++) {
            dispatch('relax', groups);
            source = 1 - source;
          }
          dispatch('fracture', groups);
          source = 1 - source;
        }
      }
      pass.end();
      if (source !== 0) encoder.copyBufferToBuffer(states[source], 0, states[0], 0, bytes);
      device.queue.submit([encoder.finish()]);
    });
    try {
      await pending;
      steps += count;
      return read();
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      pending = null;
    }
  }

  async function snapshot() {
    if (fault) throw Error(fault);
    if (disposed || pending) throw Error('Thermal craquelure solver is busy or disposed');
    const staging = device.createBuffer({ size: bytes, usage: usage.COPY_DST | usage.MAP_READ });
    const copy = waitForSubmission(() => {
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(states[0], 0, staging, 0, bytes);
      device.queue.submit([encoder.finish()]);
    });
    pending = copy.then(() => staging.mapAsync(GPUMapMode.READ));
    try {
      await pending;
      const points = new Float32Array(staging.getMappedRange().slice(0));
      let brokenBonds = 0;
      let scoreBreaks = 0;
      let thermalBreaks = 0;
      let tempSum = 0;
      let openingSumUm = 0;
      let maxOpeningUm = 0;
      const { nx, nz, dx, count } = currentConfig;
      for (let j = 0, k = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++, k++) {
          const base = k * 4;
          tempSum += points[base + 2];
          const mask = points[base + 3] | 0;
          const initMask = scoreMask[k];
          if (!mask) continue;
          const ax = restPos[k * 2];
          const az = restPos[k * 2 + 1];
          for (let b = 0; b < 3; b++) {
            if (!(mask & (1 << b))) continue;
            const [ni, nj] = forwardBondNeighbor(i, j, b);
            if (ni < 0 || ni >= nx || nj < 0 || nj >= nz) continue;
            const nk = nj * nx + ni;
            brokenBonds++;
            const isScore = (initMask & (1 << b)) !== 0;
            if (isScore) {
              scoreBreaks++;
              continue;
            }
            thermalBreaks++;
            const rx = restPos[nk * 2] - ax;
            const rz = restPos[nk * 2 + 1] - az;
            const invLen = 1 / Math.max(1e-6, Math.hypot(rx, rz));
            const otherBase = nk * 4;
            const sep = ((points[otherBase] - points[base]) * rx + (points[otherBase + 1] - points[base + 1]) * rz) * invLen;
            const openingUm = Math.max(0, sep) * dx * 1000;
            openingSumUm += openingUm;
            if (openingUm > maxOpeningUm) maxOpeningUm = openingUm;
          }
        }
      }
      const maxPossibleBonds = (nx - 1) * nz + 2 * (nx - 1) * (nz - 1) + (nz - 1);
      return {
        ...read(),
        points,
        restPos: new Float32Array(restPos),
        scoreMask: new Uint32Array(scoreMask),
        brokenBonds,
        scoreBreaks,
        thermalBreaks,
        meanTemperature: tempSum / count,
        meanOpeningUm: thermalBreaks ? openingSumUm / thermalBreaks : 0,
        maxOpeningUm,
        crackedFraction: thermalBreaks / maxPossibleBonds,
      };
    } catch (error) {
      fault = error.message;
      throw error;
    } finally {
      staging.destroy();
      pending = null;
    }
  }

  return {
    get config() { return currentConfig; },
    read,
    advance,
    reset,
    addQuenchSpot,
    syncScoreCuts,
    snapshot,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const buffer of owned) buffer.destroy();
    },
  };
}
