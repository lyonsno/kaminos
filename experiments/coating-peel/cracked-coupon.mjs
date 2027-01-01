// Dual-resolution (257x209, 25 um pitch) multi-layer crack-channel geometry bridge
// rasterizing exact dual Voronoi crack segments from the 2D GPU jittered-triangular
// thermal fracture lattice into the SurfaceTeacher 4-bounce path tracer and live
// neural enamel shaders.
import * as T from '../../lib/three.webgpu.js';
import { posedCoatingPoint, peelHistory } from './source.mjs';
import { recipe, width, length } from './spray-cure.mjs';
import { materials as defaultMaterials } from './spray-display.mjs';
import { forwardBondNeighbor, bondApexNeighbors } from './thermal-craze-solver.mjs';

const { nx: COARSE_NX, nz: COARSE_NZ, pitch, primer: defaultPrimer, stock } = recipe;
const UNIT = 0.22; // scene units / mm, matching spray-display.mjs
export const DUAL_NX = 2 * COARSE_NX - 1; // 257
export const DUAL_NZ = 2 * COARSE_NZ - 1; // 209
const DUAL_COUNT = DUAL_NX * DUAL_NZ;
const DUAL_PITCH = pitch * 0.5; // 0.025 mm = 25 um
const LAYER_NAMES = ['Steel', 'Primer', 'Enamel'];

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

const dualIndex = [];
for (let j = 0; j < DUAL_NZ - 1; j++) {
  for (let i = 0; i < DUAL_NX - 1; i++) {
    const a = j * DUAL_NX + i;
    dualIndex.push(a, a + DUAL_NX, a + 1, a + 1, a + DUAL_NX, a + DUAL_NX + 1);
  }
}

const dualBorder = [];
for (let i = 0; i < DUAL_NX; i++) dualBorder.push(i);
for (let j = 1; j < DUAL_NZ; j++) dualBorder.push(j * DUAL_NX + DUAL_NX - 1);
for (let i = DUAL_NX - 2; i >= 0; i--) dualBorder.push((DUAL_NZ - 1) * DUAL_NX + i);
for (let j = DUAL_NZ - 2; j > 0; j--) dualBorder.push(j * DUAL_NX);

function makeDualSupport(state) {
  const support = [];
  const normal = [];
  const at = (x, z) => posedCoatingPoint(state, (x / width - 0.5) * 0.85 - 0.015, (z - length / 2) * 0.85 / width);
  const scenePerBeam = width * UNIT / 0.85;
  const eps = 0.001;
  for (let j = 0; j < DUAL_NZ; j++) {
    const z = j * DUAL_PITCH;
    for (let i = 0; i < DUAL_NX; i++) {
      const x = i * DUAL_PITCH;
      const p = at(x, z);
      const tZ = new T.Vector3(...at(x, z + eps)).sub(new T.Vector3(...at(x, z - eps)));
      const tX = new T.Vector3(...at(x + eps, z)).sub(new T.Vector3(...at(x - eps, z)));
      support.push(new T.Vector3(...p).multiplyScalar(scenePerBeam));
      normal.push(tZ.cross(tX).normalize());
    }
  }
  return { support, normal };
}

const defaultSupport = makeDualSupport(peelHistory(0, 0));

function crackCutFromOpening(openingUm, localFilmUm, localPrimerUm, depthGain) {
  if (openingUm <= 0) return 0;
  // Continuous physical mapping from solved crack aperture (um) through the enamel -> primer -> steel laminate:
  // fine tips & secondary crazing (2-11 um) thin the translucent blue enamel, moderate cracks (11-24 um)
  // cleave cleanly into matte ochre primer, and the widest primary channels (>24 um) expose gleaming steel.
  const severity = clamp((openingUm * depthGain) / 24.0, 0, 1.5);
  if (severity < 0.42) {
    const t = severity / 0.42;
    return localFilmUm * (0.45 + 0.55 * t);
  }
  if (severity < 0.84) {
    const t = (severity - 0.42) / 0.42;
    return localFilmUm + localPrimerUm * t;
  }
  const t = clamp((severity - 0.84) / 0.66, 0, 1);
  return localFilmUm + localPrimerUm + 16 * t;
}

export function crackReliefProfile(surface, crazeSnap, { crackDepthGain = 1.0, lipCurl = 0.12 } = {}) {
  const { points, restPos, config } = crazeSnap;
  const lnx = config?.nx;
  const lnz = config?.nz;
  if (!points || !restPos || !lnx || !lnz || points.length !== lnx * lnz * 4) {
    throw Error('Invalid GPU thermal craquelure snapshot for relief profile');
  }
  const contraction = config.contraction ?? 0.088;
  const refDx = config.dx ?? pitch;
  const film = new Float32Array(DUAL_COUNT);
  const primer = new Float32Array(DUAL_COUNT);
  const manualCut = new Float32Array(DUAL_COUNT);
  const cut = new Float32Array(DUAL_COUNT);
  const lipLift = new Float32Array(DUAL_COUNT);
  const temperature = new Float32Array(DUAL_COUNT);
  const openingUm = new Float32Array(DUAL_COUNT);

  const sampleCoarse = (arr, fallback, fx, fz) => {
    const i0 = Math.min(COARSE_NX - 1, Math.floor(fx));
    const j0 = Math.min(COARSE_NZ - 1, Math.floor(fz));
    const i1 = Math.min(COARSE_NX - 1, i0 + 1);
    const j1 = Math.min(COARSE_NZ - 1, j0 + 1);
    const tx = fx - i0;
    const tz = fz - j0;
    const val = (i, j) => (arr ? arr[j * COARSE_NX + i] : fallback);
    const v0 = val(i0, j0) * (1 - tx) + val(i1, j0) * tx;
    const v1 = val(i0, j1) * (1 - tx) + val(i1, j1) * tx;
    return v0 * (1 - tz) + v1 * tz;
  };

  for (let dj = 0, dk = 0; dj < DUAL_NZ; dj++) {
    const fz = dj * 0.5;
    const zMm = dj * DUAL_PITCH;
    const lj = Math.min(lnz - 1, Math.max(0, Math.round(zMm / config.dz)));
    for (let di = 0; di < DUAL_NX; di++, dk++) {
      const fx = di * 0.5;
      const xMm = di * DUAL_PITCH;
      film[dk] = sampleCoarse(surface.film, 0, fx, fz);
      primer[dk] = sampleCoarse(surface.primer, defaultPrimer, fx, fz);
      manualCut[dk] = sampleCoarse(surface.cut, 0, fx, fz);
      cut[dk] = manualCut[dk];
      const li = Math.min(lnx - 1, Math.max(0, Math.round(xMm / config.dx)));
      temperature[dk] = points[(lj * lnx + li) * 4 + 2];
    }
  }

  // Smooth bilinear temperature projection from lattice nodes onto the dual grid.
  for (let dj = 0, dk = 0; dj < DUAL_NZ; dj++) {
    const zLat = clamp((dj * DUAL_PITCH) / config.dz, 0, lnz - 1);
    const j0 = Math.min(lnz - 2, Math.floor(zLat));
    const tz = zLat - j0;
    for (let di = 0; di < DUAL_NX; di++, dk++) {
      const xLat = clamp((di * DUAL_PITCH) / config.dx, 0, lnx - 1);
      const i0 = Math.min(lnx - 2, Math.floor(xLat));
      const tx = xLat - i0;
      const t00 = points[(j0 * lnx + i0) * 4 + 2];
      const t10 = points[(j0 * lnx + i0 + 1) * 4 + 2];
      const t01 = points[((j0 + 1) * lnx + i0) * 4 + 2];
      const t11 = points[((j0 + 1) * lnx + i0 + 1) * 4 + 2];
      temperature[dk] = (t00 * (1 - tx) + t10 * tx) * (1 - tz) + (t01 * (1 - tx) + t11 * tx) * tz;
    }
  }

  // Rasterize each broken bond's exact dual Voronoi segment (centroid1 -> centroid2) onto
  // the 257x209 multi-layer heightfield with crisp beveled channel width + subtle flanking lip curl.
  const inLat = (i, j) => i >= 0 && i < lnx && j >= 0 && j < lnz;
  const centroidOf = (ax, az, bx, bz, ci, cj) => {
    if (!inLat(ci, cj)) return [0.5 * (ax + bx), 0.5 * (az + bz)];
    const ck = cj * lnx + ci;
    return [(ax + bx + restPos[ck * 2]) / 3, (az + bz + restPos[ck * 2 + 1]) / 3];
  };

  let crackSegments = 0;
  for (let j = 0; j < lnz; j++) {
    for (let i = 0; i < lnx; i++) {
      const a = j * lnx + i;
      const base = a * 4;
      const mask = points[base + 3] | 0;
      if (!mask) continue;
      const ax = restPos[a * 2];
      const az = restPos[a * 2 + 1];
      for (let b = 0; b < 3; b++) {
        if (!(mask & (1 << b))) continue;
        const [ni, nj] = forwardBondNeighbor(i, j, b);
        if (!inLat(ni, nj)) continue;
        const nk = nj * lnx + ni;
        const bx = restPos[nk * 2];
        const bz = restPos[nk * 2 + 1];
        const rx = bx - ax;
        const rz = bz - az;
        const lenMm = Math.hypot(rx, rz);
        if (lenMm < 1e-6) continue;
        const otherBase = nk * 4;
        const sep = ((points[otherBase] - points[base]) * rx + (points[otherBase + 1] - points[base + 1]) * rz) / lenMm;
        const meanT = 0.5 * (points[base + 2] + points[otherBase + 2]);
        // Solved mechanical opening plus small baseline hairline width for freshly snapped thermal bonds.
        const hairline = 0.08 * contraction * (1 - meanT) * (lenMm / refDx);
        const opUm = (Math.max(0, sep) + hairline) * refDx * 1000;
        if (opUm <= 0.15) continue;

        const [[c1i, c1j], [c2i, c2j]] = bondApexNeighbors(i, j, b);
        const [p1x, p1z] = centroidOf(ax, az, bx, bz, c1i, c1j);
        const [p2x, p2z] = centroidOf(ax, az, bx, bz, c2i, c2j);
        crackSegments++;

        // Crisp vitreous ceramic enamel channel half-width (mm): 15 um hairline up to 28 um primary canyon.
        const halfWidth = clamp(0.015 + 0.00042 * opUm, 0.015, 0.028);
        const lipOuter = halfWidth + 0.055;
        const pad = lipCurl > 0 ? lipOuter : halfWidth;
        const iMin = Math.max(0, Math.floor((Math.min(p1x, p2x) - pad) / DUAL_PITCH));
        const iMax = Math.min(DUAL_NX - 1, Math.ceil((Math.max(p1x, p2x) + pad) / DUAL_PITCH));
        const jMin = Math.max(0, Math.floor((Math.min(p1z, p2z) - pad) / DUAL_PITCH));
        const jMax = Math.min(DUAL_NZ - 1, Math.ceil((Math.max(p1z, p2z) + pad) / DUAL_PITCH));
        const sdx = p2x - p1x;
        const sdz = p2z - p1z;
        const segLen2 = sdx * sdx + sdz * sdz;

        for (let dj = jMin; dj <= jMax; dj++) {
          const pz = dj * DUAL_PITCH;
          for (let di = iMin; di <= iMax; di++) {
            const px = di * DUAL_PITCH;
            const t = segLen2 > 1e-12 ? clamp(((px - p1x) * sdx + (pz - p1z) * sdz) / segLen2, 0, 1) : 0;
            const dist = Math.hypot(px - (p1x + t * sdx), pz - (p1z + t * sdz));
            const dk = dj * DUAL_NX + di;
            if (dist < halfWidth) {
              // Smooth beveled U/V groove profile so angled strip light catches the crack walls cleanly.
              const u = dist / halfWidth;
              const profileWeight = 1 - u * u * (3 - 2 * u);
              const localOp = opUm * (0.25 + 0.75 * profileWeight);
              if (localOp > openingUm[dk]) openingUm[dk] = localOp;
            } else if (lipCurl > 0 && dist < lipOuter) {
              const u = (dist - halfWidth) / (lipOuter - halfWidth);
              const arch = Math.sin(Math.PI * u);
              const lift = Math.min(8, opUm * 0.65 * lipCurl * arch);
              if (lift > lipLift[dk]) lipLift[dk] = lift;
            }
          }
        }
      }
    }
  }

  let enamelVertices = 0;
  let primerVertices = 0;
  let steelVertices = 0;
  let crackedVertices = 0;

  for (let dk = 0; dk < DUAL_COUNT; dk++) {
    const op = openingUm[dk];
    if (op > 0) {
      const thermalCut = crackCutFromOpening(op, film[dk], primer[dk], crackDepthGain);
      if (thermalCut > cut[dk]) cut[dk] = thermalCut;
      lipLift[dk] = 0; // Interior crack valley never lifts.
      crackedVertices++;
    }
    const remEnamel = film[dk] - cut[dk];
    if (remEnamel > 1e-6) enamelVertices++;
    else if (remEnamel + primer[dk] > 1e-6) primerVertices++;
    else steelVertices++;
  }

  // Coarse 129x105 cut summary so the sheetField 64-channel integral image sees exposed crack walls.
  const coarseCrackCut = new Float32Array(COARSE_NX * COARSE_NZ);
  for (let j = 0, k = 0; j < COARSE_NZ; j++) {
    for (let i = 0; i < COARSE_NX; i++, k++) {
      let localMax = surface.cut[k];
      const dj = 2 * j;
      const di = 2 * i;
      for (let oz = -1; oz <= 1; oz++) {
        const y = dj + oz;
        if (y < 0 || y >= DUAL_NZ) continue;
        for (let ox = -1; ox <= 1; ox++) {
          const x = di + ox;
          if (x < 0 || x >= DUAL_NX) continue;
          const cVal = cut[y * DUAL_NX + x];
          if (cVal > localMax) localMax = cVal;
        }
      }
      coarseCrackCut[k] = localMax;
    }
  }

  return {
    nx: DUAL_NX,
    nz: DUAL_NZ,
    film,
    primer,
    cut,
    manualCut,
    lipLift,
    temperature,
    openingUm,
    crackSegments,
    coarseSurface: {
      film: surface.film,
      cut: coarseCrackCut,
      ...(surface.primer ? { primer: surface.primer } : {}),
    },
    exposure: {
      enamelFraction: enamelVertices / DUAL_COUNT,
      primerFraction: primerVertices / DUAL_COUNT,
      steelFraction: steelVertices / DUAL_COUNT,
      crackedVertices,
    },
  };
}

export function makeCrackedCoupon(profile, lighting, history) {
  const { support, normal } = history ? makeDualSupport(history) : defaultSupport;
  function put(attr, idx, k, um) {
    const p = support[k];
    const n = normal[k];
    const h = um * 0.001 * UNIT;
    attr.setXYZ(idx, p.x + n.x * h, p.y + n.y * h, p.z + n.z * h);
  }

  const meshRoot = new T.Group();
  const g = new T.BufferGeometry();
  const pos = new T.Float32BufferAttribute(new Float32Array(DUAL_COUNT * 3), 3);
  const coatBalance = new T.Float32BufferAttribute(new Float32Array(DUAL_COUNT), 1);
  const steelBalance = new T.Float32BufferAttribute(new Float32Array(DUAL_COUNT), 1);
  const crackThermal = new T.Float32BufferAttribute(new Float32Array(DUAL_COUNT * 2), 2);
  const uv = new T.Float32BufferAttribute(new Float32Array(DUAL_COUNT * 2), 2);
  for (let j = 0, k = 0; j < DUAL_NZ; j++) {
    for (let i = 0; i < DUAL_NX; i++, k++) {
      uv.setXY(k, i / (DUAL_NX - 1), j / (DUAL_NZ - 1));
    }
  }
  g.setIndex(dualIndex);
  g.setAttribute('position', pos);
  g.setAttribute('coatBalance', coatBalance);
  g.setAttribute('steelBalance', steelBalance);
  g.setAttribute('crackThermal', crackThermal);
  g.setAttribute('uv', uv);

  const topMat = new T.MeshStandardNodeMaterial({ side: T.FrontSide });
  if (lighting?.lights) topMat.lightsNode = lighting.lights;
  const top = new T.Mesh(g, topMat);
  top.name = 'Crazed blue enamel face';
  meshRoot.add(top);

  const layerHex = [0xbcc5c9, 0xd7ad71, 0x173a81];
  const sides = layerHex.map((hex, layer) => {
    const geom = new T.BufferGeometry();
    const n = dualBorder.length;
    const ids = [];
    const attr = new T.Float32BufferAttribute(new Float32Array(n * 2 * 3), 3);
    for (let i = 0; i < n; i++) {
      const a = i * 2;
      const b = ((i + 1) % n) * 2;
      ids.push(a, b + 1, b, a, a + 1, b + 1);
    }
    const rimUv = new T.Float32BufferAttribute(new Float32Array(n * 4), 2);
    for (let i = 0; i < n; i++) {
      for (const k of [2 * i, 2 * i + 1]) {
        rimUv.setXY(k, uv.getX(dualBorder[i]), uv.getY(dualBorder[i]));
      }
    }
    geom.setAttribute('uv', rimUv);
    geom.setIndex(ids);
    geom.setAttribute('position', attr);
    const mat = new T.MeshStandardNodeMaterial({
      color: hex,
      roughness: defaultMaterials[layer].roughness,
      metalness: layer === 0 ? 0.91 : 0,
      side: T.DoubleSide,
    });
    if (lighting?.lights) mat.lightsNode = lighting.lights;
    const mesh = new T.Mesh(geom, mat);
    meshRoot.add(mesh);
    return mesh;
  });

  const backing = new T.BufferGeometry();
  const backPos = new T.Float32BufferAttribute(new Float32Array(DUAL_COUNT * 3), 3);
  for (let k = 0; k < DUAL_COUNT; k++) put(backPos, k, k, -stock);
  backing.setAttribute('uv', uv);
  backing.setIndex([...dualIndex].reverse());
  backing.setAttribute('position', backPos);
  backing.computeVertexNormals();
  const bottom = new T.Mesh(backing, sides[0].material);
  meshRoot.add(bottom);

  let currentProfile = profile;
  function refresh(nextProfile = currentProfile) {
    currentProfile = nextProfile;
    for (let k = 0; k < DUAL_COUNT; k++) {
      const b = currentProfile.film[k] - currentProfile.cut[k];
      const height = currentProfile.primer[k] + b + currentProfile.lipLift[k];
      put(pos, k, k, height);
      coatBalance.setX(k, b);
      steelBalance.setX(k, currentProfile.primer[k] + b);
      crackThermal.setXY(k, currentProfile.temperature[k], currentProfile.openingUm[k]);
    }
    pos.needsUpdate = true;
    coatBalance.needsUpdate = true;
    steelBalance.needsUpdate = true;
    crackThermal.needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingBox();
    g.computeBoundingSphere();

    for (let layer = 0; layer < 3; layer++) {
      const geom = sides[layer].geometry;
      const attr = geom.attributes.position;
      for (let i = 0; i < dualBorder.length; i++) {
        const k = dualBorder[i];
        const pH = currentProfile.primer[k];
        const topH = pH + currentProfile.film[k] - currentProfile.cut[k] + currentProfile.lipLift[k];
        const levels = [-stock, Math.min(0, topH), Math.min(pH, topH), topH];
        put(attr, 2 * i, k, levels[layer]);
        put(attr, 2 * i + 1, k, levels[layer + 1]);
      }
      attr.needsUpdate = true;
      geom.computeVertexNormals();
      geom.computeBoundingSphere();
    }
  }

  refresh(profile);
  return { root: meshRoot, top, sides, bottom, refresh };
}

function crossVertex(p, q, t) {
  const mix = (a, b) => a.map((v, i) => v + t * (b[i] - v));
  return {
    p: mix(p.p, q.p),
    n: mix(p.n, q.n),
    uv: mix(p.uv, q.uv),
    balance: p.balance + t * (q.balance - p.balance),
    steel: p.steel + t * (q.steel - p.steel),
  };
}

function clipPoly(face, field, above) {
  const out = [];
  for (let i = 0; i < face.length; i++) {
    const a = face[i];
    const b = face[(i + 1) % face.length];
    const keepA = (a[field] > 0) === above;
    const keepB = (b[field] > 0) === above;
    if (keepA) out.push(a);
    if (keepA !== keepB) out.push(crossVertex(a, b, -a[field] / (b[field] - a[field])));
  }
  return out;
}

export function crackedReferenceSource(profile, finishes = defaultMaterials, history) {
  const drawn = makeCrackedCoupon(profile, null, history);
  const layers = [[], [], []];
  const e = new T.Vector3();
  const f = new T.Vector3();
  const tmpN = new T.Vector3();

  function emit(poly, layer, translucent = false) {
    for (let j = 1; j + 1 < poly.length; j++) {
      const corners = [poly[0], poly[j], poly[j + 1]];
      const vertices = corners.map(v => v.p);
      e.set(vertices[1][0] - vertices[0][0], vertices[1][1] - vertices[0][1], vertices[1][2] - vertices[0][2]);
      f.set(vertices[2][0] - vertices[0][0], vertices[2][1] - vertices[0][1], vertices[2][2] - vertices[0][2]);
      if (e.cross(f).lengthSq() < 1e-24) continue;
      const finish = corners.map(v => {
        tmpN.set(v.n[0], v.n[1], v.n[2]);
        if (tmpN.lengthSq() === 0) tmpN.copy(e);
        tmpN.normalize();
        return { color: finishes[layer].color, uv: v.uv, normal: [tmpN.x, tmpN.y, tmpN.z] };
      });
      layers[layer].push({
        a: vertices[0],
        b: vertices[1],
        c: vertices[2],
        materialIndex: layer,
        ...(translucent ? { coating: { substrate: 1, opticalDepth: corners.map(v => Math.max(0, v.balance) / recipe.pigmentLength) } } : {}),
        identity: 'thermal-craquelure',
        surface: LAYER_NAMES[layer],
        finish,
        rest: corners.map(v => [v.uv[0] * width, 0, v.uv[1] * length]),
      });
    }
  }

  function extractFaces(mesh, fixedLayer) {
    const g = mesh.geometry;
    const attrs = g.attributes;
    const posArr = attrs.position.array;
    const normArr = attrs.normal.array;
    const uvArr = attrs.uv?.array;
    const coatArr = attrs.coatBalance?.array;
    const steelArr = attrs.steelBalance?.array;
    const count = attrs.position.count;
    const corners = new Array(count);
    for (let k = 0; k < count; k++) {
      corners[k] = {
        p: [posArr[k * 3], posArr[k * 3 + 1], posArr[k * 3 + 2]],
        n: [normArr[k * 3], normArr[k * 3 + 1], normArr[k * 3 + 2]],
        uv: uvArr ? [uvArr[k * 2], uvArr[k * 2 + 1]] : [0, 0],
        balance: coatArr ? coatArr[k] : 0,
        steel: steelArr ? steelArr[k] : 0,
      };
    }
    const idxArr = g.index.array;
    for (let i = 0; i < idxArr.length; i += 3) {
      const vs = [corners[idxArr[i]], corners[idxArr[i + 1]], corners[idxArr[i + 2]]];
      if (fixedLayer !== undefined) {
        emit(vs, fixedLayer);
        continue;
      }
      const b0 = vs[0].balance;
      const b1 = vs[1].balance;
      const b2 = vs[2].balance;
      if (b0 > 0 && b1 > 0 && b2 > 0) {
        emit(vs, 2, true);
      } else if (vs[0].steel <= 0 && vs[1].steel <= 0 && vs[2].steel <= 0) {
        emit(vs, 0);
      } else if (b0 <= 0 && b1 <= 0 && b2 <= 0 && vs[0].steel > 0 && vs[1].steel > 0 && vs[2].steel > 0) {
        emit(vs, 1);
      } else {
        emit(clipPoly(vs, 'balance', true), 2, true);
        emit(clipPoly(clipPoly(vs, 'balance', false), 'steel', true), 1);
        emit(clipPoly(vs, 'steel', false), 0);
      }
    }
  }

  try {
    extractFaces(drawn.top);
    drawn.sides.forEach((mesh, layer) => extractFaces(mesh, layer));
    extractFaces(drawn.bottom, 0);
    return {
      schema: 'kaminos.cracked-enamel-reference.v1',
      materials: finishes,
      config: { dualGrid: [DUAL_NX, DUAL_NZ], exposure: profile.exposure },
      triangles: layers.flat(),
    };
  } finally {
    const mats = new Set();
    drawn.root.traverse(o => {
      o.geometry?.dispose();
      if (o.material) mats.add(o.material);
    });
    for (const m of mats) m.dispose();
  }
}
