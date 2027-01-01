// Crack-conforming vitreous enamel shard geometry bridge from the 2D GPU jittered-triangular
// thermal fracture lattice into the 4-bounce SurfaceTeacher and live WebGPU enamel shaders.
//
// Physical layer contract:
//   - Thermal shock fractures ONLY the brittle enamel shards cleanly down to the intact
//     primer interface, with vertical vitreous cleavage walls and exact solver-computed
//     in-plane opening (no Cartesian grid heightfield proxy, no fabricated steel gouging,
//     and no procedural out-of-plane lip-curl bulges).
//   - Manual mechanical Score strokes (`surface.cut`) carve continuously through enamel,
//     primer, and steel on the underlying substrate coupon.
import * as T from '../../lib/three.webgpu.js';
import { posedCoatingPoint, peelHistory } from './source.mjs';
import { recipe, width, length } from './spray-cure.mjs';
import { materials as defaultMaterials } from './spray-display.mjs';

const { nx: COARSE_NX, nz: COARSE_NZ, pitch, primer: defaultPrimer, stock } = recipe;
const COARSE_COUNT = COARSE_NX * COARSE_NZ;
const UNIT = 0.22; // scene units / mm, matching spray-display.mjs
const ENAMEL_EPS_UM = 0.2;
const LAYER_NAMES = ['Steel', 'Primer', 'Enamel'];

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

const coarseIndex = [];
for (let j = 0; j < COARSE_NZ - 1; j++) {
  for (let i = 0; i < COARSE_NX - 1; i++) {
    const a = j * COARSE_NX + i;
    coarseIndex.push(a, a + COARSE_NX, a + 1, a + 1, a + COARSE_NX, a + COARSE_NX + 1);
  }
}

const coarseBorder = [];
for (let i = 0; i < COARSE_NX; i++) coarseBorder.push(i);
for (let j = 1; j < COARSE_NZ; j++) coarseBorder.push(j * COARSE_NX + COARSE_NX - 1);
for (let i = COARSE_NX - 2; i >= 0; i--) coarseBorder.push((COARSE_NZ - 1) * COARSE_NX + i);
for (let j = COARSE_NZ - 2; j > 0; j--) coarseBorder.push(j * COARSE_NX);

function makeSupportGrid(state) {
  const pos = new Float32Array(COARSE_COUNT * 3);
  const norm = new Float32Array(COARSE_COUNT * 3);
  const tx = new Float32Array(COARSE_COUNT * 3);
  const tz = new Float32Array(COARSE_COUNT * 3);
  const at = (x, z) => posedCoatingPoint(state, (x / width - 0.5) * 0.85 - 0.015, (z - length / 2) * 0.85 / width);
  const scenePerBeam = width * UNIT / 0.85;
  const eps = 0.002;
  const inv2Eps = scenePerBeam / (2 * eps);
  const tX = new T.Vector3();
  const tZ = new T.Vector3();
  const n = new T.Vector3();

  for (let j = 0, k = 0; j < COARSE_NZ; j++) {
    const z = j * pitch;
    for (let i = 0; i < COARSE_NX; i++, k++) {
      const x = i * pitch;
      const p = at(x, z);
      const px1 = at(x + eps, z);
      const px0 = at(x - eps, z);
      const pz1 = at(x, z + eps);
      const pz0 = at(x, z - eps);
      tX.set((px1[0] - px0[0]) * inv2Eps, (px1[1] - px0[1]) * inv2Eps, (px1[2] - px0[2]) * inv2Eps);
      tZ.set((pz1[0] - pz0[0]) * inv2Eps, (pz1[1] - pz0[1]) * inv2Eps, (pz1[2] - pz0[2]) * inv2Eps);
      n.copy(tZ).cross(tX).normalize();
      const b = k * 3;
      pos[b] = p[0] * scenePerBeam;
      pos[b + 1] = p[1] * scenePerBeam;
      pos[b + 2] = p[2] * scenePerBeam;
      norm[b] = n.x;
      norm[b + 1] = n.y;
      norm[b + 2] = n.z;
      tx[b] = tX.x;
      tx[b + 1] = tX.y;
      tx[b + 2] = tX.z;
      tz[b] = tZ.x;
      tz[b + 1] = tZ.y;
      tz[b + 2] = tZ.z;
    }
  }
  return { pos, norm, tx, tz };
}

const defaultSupport = makeSupportGrid(peelHistory(0, 0));

function sampleSupport(grid, xMm, zMm, heightUm, dhDx, dhDz, outPos, outNorm) {
  const fx = clamp(xMm / pitch, 0, COARSE_NX - 1);
  const fz = clamp(zMm / pitch, 0, COARSE_NZ - 1);
  const i0 = Math.min(COARSE_NX - 2, Math.floor(fx));
  const j0 = Math.min(COARSE_NZ - 2, Math.floor(fz));
  const u = fx - i0;
  const v = fz - j0;
  const w00 = (1 - u) * (1 - v);
  const w10 = u * (1 - v);
  const w01 = (1 - u) * v;
  const w11 = u * v;
  const b00 = (j0 * COARSE_NX + i0) * 3;
  const b10 = b00 + 3;
  const b01 = b00 + COARSE_NX * 3;
  const b11 = b01 + 3;

  const { pos, norm, tx, tz } = grid;
  const sx = pos[b00] * w00 + pos[b10] * w10 + pos[b01] * w01 + pos[b11] * w11;
  const sy = pos[b00 + 1] * w00 + pos[b10 + 1] * w10 + pos[b01 + 1] * w01 + pos[b11 + 1] * w11;
  const sz = pos[b00 + 2] * w00 + pos[b10 + 2] * w10 + pos[b01 + 2] * w01 + pos[b11 + 2] * w11;

  let nx = norm[b00] * w00 + norm[b10] * w10 + norm[b01] * w01 + norm[b11] * w11;
  let ny = norm[b00 + 1] * w00 + norm[b10 + 1] * w10 + norm[b01 + 1] * w01 + norm[b11 + 1] * w11;
  let nz = norm[b00 + 2] * w00 + norm[b10 + 2] * w10 + norm[b01 + 2] * w01 + norm[b11 + 2] * w11;
  const nLen = Math.hypot(nx, ny, nz) || 1;
  nx /= nLen;
  ny /= nLen;
  nz /= nLen;

  const hScene = heightUm * 0.001 * UNIT;
  outPos[0] = sx + nx * hScene;
  outPos[1] = sy + ny * hScene;
  outPos[2] = sz + nz * hScene;

  if (outNorm) {
    if (dhDx === 0 && dhDz === 0) {
      outNorm[0] = nx;
      outNorm[1] = ny;
      outNorm[2] = nz;
    } else {
      const gx = dhDx * 0.001 * UNIT;
      const gz = dhDz * 0.001 * UNIT;
      const txx = tx[b00] * w00 + tx[b10] * w10 + tx[b01] * w01 + tx[b11] * w11 + nx * gx;
      const txy = tx[b00 + 1] * w00 + tx[b10 + 1] * w10 + tx[b01 + 1] * w01 + tx[b11 + 1] * w11 + ny * gx;
      const txz = tx[b00 + 2] * w00 + tx[b10 + 2] * w10 + tx[b01 + 2] * w01 + tx[b11 + 2] * w11 + nz * gx;
      const tzx = tz[b00] * w00 + tz[b10] * w10 + tz[b01] * w01 + tz[b11] * w11 + nx * gz;
      const tzy = tz[b00 + 1] * w00 + tz[b10 + 1] * w10 + tz[b01 + 1] * w01 + tz[b11 + 1] * w11 + ny * gz;
      const tzz = tz[b00 + 2] * w00 + tz[b10 + 2] * w10 + tz[b01 + 2] * w01 + tz[b11 + 2] * w11 + nz * gz;
      // Normal = normalize(dSz x dSx) matching makeSupportGrid.
      let rx = tzy * txz - tzz * txy;
      let ry = tzz * txx - tzx * txz;
      let rz = tzx * txy - tzy * txx;
      const rLen = Math.hypot(rx, ry, rz) || 1;
      outNorm[0] = rx / rLen;
      outNorm[1] = ry / rLen;
      outNorm[2] = rz / rLen;
    }
  }
}

function sampleCoarse(arr, fallback, xMm, zMm) {
  if (!arr) return fallback;
  const fx = clamp(xMm / pitch, 0, COARSE_NX - 1);
  const fz = clamp(zMm / pitch, 0, COARSE_NZ - 1);
  const i0 = Math.min(COARSE_NX - 2, Math.floor(fx));
  const j0 = Math.min(COARSE_NZ - 2, Math.floor(fz));
  const tx = fx - i0;
  const tz = fz - j0;
  const base = j0 * COARSE_NX + i0;
  const v0 = arr[base] * (1 - tx) + arr[base + 1] * tx;
  const v1 = arr[base + COARSE_NX] * (1 - tx) + arr[base + COARSE_NX + 1] * tx;
  return v0 * (1 - tz) + v1 * tz;
}

function sampleCoarseGrad(arr, fallback, xMm, zMm) {
  if (!arr) return [0, 0];
  const h = pitch * 0.5;
  const dx = (sampleCoarse(arr, fallback, xMm + h, zMm) - sampleCoarse(arr, fallback, xMm - h, zMm)) / (2 * h);
  const dz = (sampleCoarse(arr, fallback, xMm, zMm + h) - sampleCoarse(arr, fallback, xMm, zMm - h)) / (2 * h);
  return [dx, dz];
}

function lerpVert(a, b, t) {
  return {
    px: a.px + t * (b.px - a.px),
    pz: a.pz + t * (b.pz - a.pz),
    rx: a.rx + t * (b.rx - a.rx),
    rz: a.rz + t * (b.rz - a.rz),
    temp: a.temp + t * (b.temp - a.temp),
    opUm: a.opUm + t * (b.opUm - a.opUm),
    rem: a.rem + t * (b.rem - a.rem),
    primer: a.primer + t * (b.primer - a.primer),
    dhDx: a.dhDx + t * (b.dhDx - a.dhDx),
    dhDz: a.dhDz + t * (b.dhDz - a.dhDz),
  };
}

function clipEnamelPoly(poly, threshold) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = a.rem - threshold;
    const fb = b.rem - threshold;
    const keepA = fa >= 0;
    const keepB = fb >= 0;
    if (keepA) out.push(a);
    if (keepA !== keepB) out.push(lerpVert(a, b, fa / (fa - fb)));
  }
  return out;
}

export function crackReliefProfile(surface, crazeSnap) {
  if (!surface?.film || surface.film.length !== COARSE_COUNT || !surface.cut || surface.cut.length !== COARSE_COUNT) {
    throw Error('Invalid sprayed enamel surface for crack-conforming relief');
  }
  const { points, restPos, scoreMask, config } = crazeSnap ?? {};
  const lnx = config?.nx;
  const lnz = config?.nz;
  if (!points || !restPos || !scoreMask || !Number.isSafeInteger(lnx) || !Number.isSafeInteger(lnz) ||
      lnx < 4 || lnz < 4 || !Number.isFinite(config.dx) || config.dx <= 0 ||
      !Number.isFinite(config.dz) || config.dz <= 0 ||
      points.length !== lnx * lnz * 4 || restPos.length !== lnx * lnz * 2 || scoreMask.length !== lnx * lnz) {
    throw Error('Invalid GPU thermal craquelure snapshot for crack-conforming geometry');
  }

  const count = lnx * lnz;
  const dx = config.dx;
  const dz = config.dz;
  const contraction = config.contraction ?? 0.088;

  // Exclude pre-severed manual score bonds from thermal fracture separation so
  // surface.cut exclusively owns manual scratch depth and thermal cracks only cleave enamel.
  const thermalMask = new Uint8Array(count);
  const defX = new Float32Array(count);
  const defZ = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    thermalMask[k] = ((points[k * 4 + 3] | 0) & ~(scoreMask[k] | 0)) & 0x7;
    defX[k] = clamp(restPos[k * 2] + points[k * 4] * dx, 0, width);
    defZ[k] = clamp(restPos[k * 2 + 1] + points[k * 4 + 1] * dx, 0, length);
  }

  // Bilinear temperature & substrate state on the 129x105 coarse coupon grid.
  const subFilm = new Float32Array(surface.film);
  const subPrimer = new Float32Array(COARSE_COUNT);
  const subManualCut = new Float32Array(surface.cut);
  const subHeight = new Float32Array(COARSE_COUNT);
  const subTemp = new Float32Array(COARSE_COUNT);
  const subOpeningUm = new Float32Array(COARSE_COUNT);
  const coarseOpenArea = new Float32Array(COARSE_COUNT);

  for (let j = 0, k = 0; j < COARSE_NZ; j++) {
    const zLat = clamp((j * pitch) / dz, 0, lnz - 1);
    const j0 = Math.min(lnz - 2, Math.floor(zLat));
    const tz = zLat - j0;
    for (let i = 0; i < COARSE_NX; i++, k++) {
      const pH = surface.primer ? surface.primer[k] : defaultPrimer;
      subPrimer[k] = pH;
      // Substrate is untouched by thermal cracks; manual scores cut past enamel into primer/steel.
      subHeight[k] = pH + Math.min(0, subFilm[k] - subManualCut[k]);
      const xLat = clamp((i * pitch) / dx, 0, lnx - 1);
      const i0 = Math.min(lnx - 2, Math.floor(xLat));
      const tx = xLat - i0;
      const t00 = points[(j0 * lnx + i0) * 4 + 2];
      const t10 = points[(j0 * lnx + i0 + 1) * 4 + 2];
      const t01 = points[((j0 + 1) * lnx + i0) * 4 + 2];
      const t11 = points[((j0 + 1) * lnx + i0 + 1) * 4 + 2];
      subTemp[k] = (t00 * (1 - tx) + t10 * tx) * (1 - tz) + (t01 * (1 - tx) + t11 * tx) * tz;
    }
  }

  function makeVertex(px, pz, rx, rz, temp, opUm) {
    const f = sampleCoarse(surface.film, 0, rx, rz);
    const c = sampleCoarse(surface.cut, 0, px, pz);
    const p = sampleCoarse(surface.primer, defaultPrimer, px, pz);
    const [fx, fz] = sampleCoarseGrad(surface.film, 0, rx, rz);
    const [cx, cz] = sampleCoarseGrad(surface.cut, 0, px, pz);
    const [pxg, pzg] = sampleCoarseGrad(surface.primer, defaultPrimer, px, pz);
    return {
      px, pz, rx, rz, temp, opUm,
      rem: f - c,
      primer: p,
      dhDx: pxg + fx - cx,
      dhDz: pzg + fz - cz,
    };
  }

  // Prebuild node vertices once.
  const nodeVerts = new Array(count);
  for (let k = 0; k < count; k++) {
    nodeVerts[k] = makeVertex(defX[k], defZ[k], restPos[k * 2], restPos[k * 2 + 1], points[k * 4 + 2], 0);
  }

  function bondOpeningMm(u, v) {
    const rx = restPos[v * 2] - restPos[u * 2];
    const rz = restPos[v * 2 + 1] - restPos[u * 2 + 1];
    const L = Math.hypot(rx, rz);
    if (L < 1e-6) return 0;
    const ux = (points[v * 4] - points[u * 4]) * dx;
    const uz = (points[v * 4 + 1] - points[u * 4 + 1]) * dx;
    const sep = (ux * rx + uz * rz) / L;
    const meanT = 0.5 * (points[u * 4 + 2] + points[v * 4 + 2]);
    const freeShrink = contraction * (1 - meanT) * L;
    return Math.max(0, sep + freeShrink);
  }

  function splitBrokenEdge(u, v) {
    const ux = defX[u], uz = defZ[u];
    const vx = defX[v], vz = defZ[v];
    const ex = vx - ux, ez = vz - uz;
    const lenDef = Math.hypot(ex, ez);
    const opMm = bondOpeningMm(u, v);
    const halfGap = lenDef > 1e-7 ? Math.min(0.42 * lenDef, 0.5 * opMm) : 0;
    const inv = lenDef > 1e-7 ? 1 / lenDef : 0;
    const midX = 0.5 * (ux + vx);
    const midZ = 0.5 * (uz + vz);
    const rmx = 0.5 * (restPos[u * 2] + restPos[v * 2]);
    const rmz = 0.5 * (restPos[u * 2 + 1] + restPos[v * 2 + 1]);
    const temp = 0.5 * (points[u * 4 + 2] + points[v * 4 + 2]);
    const opUm = opMm * 1000;
    const eu = makeVertex(clamp(midX - halfGap * ex * inv, 0, width), clamp(midZ - halfGap * ez * inv, 0, length), rmx, rmz, temp, opUm);
    const ev = makeVertex(clamp(midX + halfGap * ex * inv, 0, width), clamp(midZ + halfGap * ez * inv, 0, length), rmx, rmz, temp, opUm);
    return { eu, ev, halfGap, opUm };
  }

  const enamelTris = [];
  const wallQuads = []; // Each entry: [s0, s1, isThermalCrack]
  let enamelAreaMm2 = 0;
  let crackWalls = 0;

  function pushEnamelTri(v0, v1, v2) {
    if (v0.rem <= ENAMEL_EPS_UM && v1.rem <= ENAMEL_EPS_UM && v2.rem <= ENAMEL_EPS_UM) return;
    if (v0.rem >= ENAMEL_EPS_UM && v1.rem >= ENAMEL_EPS_UM && v2.rem >= ENAMEL_EPS_UM) {
      const area2 = Math.abs((v1.pz - v0.pz) * (v2.px - v0.px) - (v1.px - v0.px) * (v2.pz - v0.pz));
      if (area2 < 1e-12) return;
      enamelAreaMm2 += 0.5 * area2;
      enamelTris.push(v0, v1, v2);
      return;
    }
    const clipped = clipEnamelPoly([v0, v1, v2], ENAMEL_EPS_UM);
    for (let k = 1; k + 1 < clipped.length; k++) {
      const a = clipped[0], b = clipped[k], c = clipped[k + 1];
      const area2 = Math.abs((b.pz - a.pz) * (c.px - a.px) - (b.px - a.px) * (c.pz - a.pz));
      if (area2 < 1e-12) continue;
      enamelAreaMm2 += 0.5 * area2;
      enamelTris.push(a, b, c);
    }
  }

  function pushWall(a, b, isThermalCrack) {
    let s0 = a;
    let s1 = b;
    if (s0.rem <= ENAMEL_EPS_UM && s1.rem <= ENAMEL_EPS_UM) return;
    if (s0.rem < ENAMEL_EPS_UM) {
      s0 = lerpVert(s0, s1, (ENAMEL_EPS_UM - s0.rem) / (s1.rem - s0.rem));
    } else if (s1.rem < ENAMEL_EPS_UM) {
      s1 = lerpVert(s1, s0, (ENAMEL_EPS_UM - s1.rem) / (s0.rem - s1.rem));
    }
    if (Math.hypot(s1.px - s0.px, s1.pz - s0.pz) < 1e-6) return;
    wallQuads.push([s0, s1, isThermalCrack]);
    if (isThermalCrack) {
      crackWalls++;
      const mx = 0.5 * (s0.px + s1.px);
      const mz = 0.5 * (s0.pz + s1.pz);
      const ci = clamp(Math.round(mx / pitch), 0, COARSE_NX - 1);
      const cj = clamp(Math.round(mz / pitch), 0, COARSE_NZ - 1);
      const ck = cj * COARSE_NX + ci;
      const op = Math.max(s0.opUm, s1.opUm);
      if (op > subOpeningUm[ck]) subOpeningUm[ck] = op;
      // Exact half-slot open area contributed by this wall segment (wall length * half aperture).
      const segLen = Math.hypot(s1.px - s0.px, s1.pz - s0.pz);
      coarseOpenArea[ck] += segLen * (0.5 * op * 0.001);
    }
  }

  function processTriangle(a, b, c, brkAB, brkBC, brkCA, borderAB, borderBC, borderCA) {
    let vs = [a, b, c];
    let brks = [brkAB, brkBC, brkCA];
    let borders = [borderAB, borderBC, borderCA];

    // Guard against degenerate/inverted triangles under extreme parameters by skipping them
    // instead of emitting a downward-normal inverted face.
    const area2 = (defZ[b] - defZ[a]) * (defX[c] - defX[a]) - (defX[b] - defX[a]) * (defZ[c] - defZ[a]);
    if (area2 <= 1e-10) {
      return;
    }

    const brokenCount = (brkAB ? 1 : 0) + (brkBC ? 1 : 0) + (brkCA ? 1 : 0);

    if (brokenCount === 0) {
      pushEnamelTri(nodeVerts[a], nodeVerts[b], nodeVerts[c]);
      if (borderAB) pushWall(nodeVerts[a], nodeVerts[b], false);
      if (borderBC) pushWall(nodeVerts[b], nodeVerts[c], false);
      if (borderCA) pushWall(nodeVerts[c], nodeVerts[a], false);
      return;
    }

    // Cyclically rotate so edge indices match canonical patterns while preserving CCW winding.
    if (brokenCount === 1) {
      const rot = brks[0] ? 0 : (brks[1] ? 1 : 2);
      const va = vs[rot], vb = vs[(rot + 1) % 3], vc = vs[(rot + 2) % 3];
      const bdAB = borders[rot], bdBC = borders[(rot + 1) % 3], bdCA = borders[(rot + 2) % 3];
      const Pa = nodeVerts[va], Pb = nodeVerts[vb], Pc = nodeVerts[vc];
      const { eu: Ea, ev: Eb, opUm } = splitBrokenEdge(va, vb);
      const mx = (Pa.px + Pb.px + Pc.px) / 3;
      const mz = (Pa.pz + Pb.pz + Pc.pz) / 3;
      const rmx = (Pa.rx + Pb.rx + Pc.rx) / 3;
      const rmz = (Pa.rz + Pb.rz + Pc.rz) / 3;
      const mt = (Pa.temp + Pb.temp + Pc.temp) / 3;
      const M = makeVertex(mx, mz, rmx, rmz, mt, opUm * 0.45);
      pushEnamelTri(Pa, Ea, M);
      pushEnamelTri(Pa, M, Pc);
      pushEnamelTri(Pc, M, Pb);
      pushEnamelTri(M, Eb, Pb);
      pushWall(Ea, M, true);
      pushWall(M, Eb, true);
      if (bdAB) { pushWall(Pa, Ea, false); pushWall(Eb, Pb, false); }
      if (bdBC) pushWall(Pb, Pc, false);
      if (bdCA) pushWall(Pc, Pa, false);
      return;
    }

    if (brokenCount === 2) {
      // Rotate so intact edge is CA (index 2); broken edges are AB (0) and BC (1).
      const intact = !brks[0] ? 0 : (!brks[1] ? 1 : 2);
      const rot = (intact + 1) % 3;
      const va = vs[rot], vb = vs[(rot + 1) % 3], vc = vs[(rot + 2) % 3];
      const bdAB = borders[rot], bdBC = borders[(rot + 1) % 3], bdCA = borders[(rot + 2) % 3];
      const Pa = nodeVerts[va], Pb = nodeVerts[vb], Pc = nodeVerts[vc];
      const ab = splitBrokenEdge(va, vb);
      const bc = splitBrokenEdge(vb, vc);
      // Chord midpoint between the two broken-edge midpoints: barycentric (0.25, 0.50, 0.25)
      // stays strictly inside every triangle while eliminating the alternating triangular centroid zigzag.
      const mx = 0.25 * Pa.px + 0.50 * Pb.px + 0.25 * Pc.px;
      const mz = 0.25 * Pa.pz + 0.50 * Pb.pz + 0.25 * Pc.pz;
      const rmx = 0.25 * Pa.rx + 0.50 * Pb.rx + 0.25 * Pc.rx;
      const rmz = 0.25 * Pa.rz + 0.50 * Pb.rz + 0.25 * Pc.rz;
      const mt = 0.25 * Pa.temp + 0.50 * Pb.temp + 0.25 * Pc.temp;
      const avgGap = 0.5 * (ab.halfGap + bc.halfGap);
      const opUm = 0.5 * (ab.opUm + bc.opUm);

      const toBx = Pb.px - mx, toBz = Pb.pz - mz;
      const toBLen = Math.hypot(toBx, toBz);
      const tB = toBLen > 1e-7 ? Math.min(0.65, avgGap / toBLen) : 0;
      const Mb = makeVertex(mx + tB * toBx, mz + tB * toBz, rmx, rmz, mt, opUm);

      const midCAx = 0.5 * (Pc.px + Pa.px), midCAz = 0.5 * (Pc.pz + Pa.pz);
      const toCAx = midCAx - mx, toCAz = midCAz - mz;
      const toCALen = Math.hypot(toCAx, toCAz);
      const tCA = toCALen > 1e-7 ? Math.min(0.65, avgGap / toCALen) : 0;
      const Mca = makeVertex(mx + tCA * toCAx, mz + tCA * toCAz, rmx, rmz, mt, opUm);

      // Shard {b}
      pushEnamelTri(Pb, bc.eu, Mb);
      pushEnamelTri(Pb, Mb, ab.ev);
      pushWall(bc.eu, Mb, true);
      pushWall(Mb, ab.ev, true);

      // Shard {c, a}
      pushEnamelTri(Pc, Pa, Mca);
      pushEnamelTri(Pa, ab.eu, Mca);
      pushEnamelTri(Pc, Mca, bc.ev);
      pushWall(ab.eu, Mca, true);
      pushWall(Mca, bc.ev, true);

      if (bdAB) { pushWall(Pa, ab.eu, false); pushWall(ab.ev, Pb, false); }
      if (bdBC) { pushWall(Pb, bc.eu, false); pushWall(bc.ev, Pc, false); }
      if (bdCA) pushWall(Pc, Pa, false);
      return;
    }

    // Triple junction: all 3 bonds broken -> 3 disjoint vitreous corners meeting around open primer pocket.
    const Pa = nodeVerts[a], Pb = nodeVerts[b], Pc = nodeVerts[c];
    const ab = splitBrokenEdge(a, b);
    const bc = splitBrokenEdge(b, c);
    const ca = splitBrokenEdge(c, a);
    const mx = (Pa.px + Pb.px + Pc.px) / 3;
    const mz = (Pa.pz + Pb.pz + Pc.pz) / 3;
    const rmx = (Pa.rx + Pb.rx + Pc.rx) / 3;
    const rmz = (Pa.rz + Pb.rz + Pc.rz) / 3;
    const mt = (Pa.temp + Pb.temp + Pc.temp) / 3;
    const avgGap = (ab.halfGap + bc.halfGap + ca.halfGap) / 3;
    const opUm = (ab.opUm + bc.opUm + ca.opUm) / 3;

    const pullToward = P => {
      const dxp = P.px - mx, dzp = P.pz - mz;
      const len = Math.hypot(dxp, dzp);
      const t = len > 1e-7 ? Math.min(0.65, avgGap / len) : 0;
      return makeVertex(mx + t * dxp, mz + t * dzp, rmx, rmz, mt, opUm);
    };
    const Ma = pullToward(Pa);
    const Mb = pullToward(Pb);
    const Mc = pullToward(Pc);

    pushEnamelTri(Pa, ab.eu, Ma);
    pushEnamelTri(Pa, Ma, ca.ev);
    pushWall(ab.eu, Ma, true);
    pushWall(Ma, ca.ev, true);

    pushEnamelTri(Pb, bc.eu, Mb);
    pushEnamelTri(Pb, Mb, ab.ev);
    pushWall(bc.eu, Mb, true);
    pushWall(Mb, ab.ev, true);

    pushEnamelTri(Pc, ca.eu, Mc);
    pushEnamelTri(Pc, Mc, bc.ev);
    pushWall(ca.eu, Mc, true);
    pushWall(Mc, bc.ev, true);

    if (borderAB) { pushWall(Pa, ab.eu, false); pushWall(ab.ev, Pb, false); }
    if (borderBC) { pushWall(Pb, bc.eu, false); pushWall(bc.ev, Pc, false); }
    if (borderCA) { pushWall(Pc, ca.eu, false); pushWall(ca.ev, Pa, false); }
  }

  // Exact triangulation of the odd-r staggered equilateral lattice covering [0, width] x [0, length].
  const brk = (k, bit) => (thermalMask[k] & (1 << bit)) !== 0;
  for (let j = 0; j < lnz - 1; j++) {
    const odd = (j & 1) !== 0;
    const row0 = j * lnx;
    const row1 = (j + 1) * lnx;
    for (let i = 0; i < lnx - 1; i++) {
      const n00 = row0 + i;
      const n10 = row0 + i + 1;
      const n01 = row1 + i;
      const n11 = row1 + i + 1;
      if (!odd) {
        // Down triangle: (n00, n01, n10) -> bonds: n00.b1, n10.b2, n00.b0
        processTriangle(
          n00, n01, n10,
          brk(n00, 1), brk(n10, 2), brk(n00, 0),
          i === 0, false, j === 0,
        );
        // Up triangle: (n10, n01, n11) -> bonds: n10.b2, n01.b0, n10.b1
        processTriangle(
          n10, n01, n11,
          brk(n10, 2), brk(n01, 0), brk(n10, 1),
          false, j === lnz - 2, i === lnx - 2,
        );
      } else {
        // Up triangle: (n00, n01, n11) -> bonds: n00.b2, n01.b0, n00.b1
        processTriangle(
          n00, n01, n11,
          brk(n00, 2), brk(n01, 0), brk(n00, 1),
          i === 0, j === lnz - 2, false,
        );
        // Down triangle: (n00, n11, n10) -> bonds: n00.b1, n10.b2, n00.b0
        processTriangle(
          n00, n11, n10,
          brk(n00, 1), brk(n10, 2), brk(n00, 0),
          false, i === lnx - 2, j === 0,
        );
      }
    }
  }

  // Exact area-conserving coarse surface summary for sheetField (no 3x3 max-pooling dilation)
  // and exact geometric steel exposure from manual cuts on the substrate.
  const cellArea = pitch * pitch;
  const coarseCrackCut = new Float32Array(COARSE_COUNT);
  let steelAreaMm2 = 0;
  for (let j = 0, k = 0; j < COARSE_NZ; j++) {
    for (let i = 0; i < COARSE_NX; i++, k++) {
      const openFrac = clamp(coarseOpenArea[k] / cellArea, 0, 1);
      coarseCrackCut[k] = Math.max(subManualCut[k], openFrac * subFilm[k]);
    }
  }
  for (let j = 0; j < COARSE_NZ - 1; j++) {
    for (let i = 0; i < COARSE_NX - 1; i++) {
      const a = j * COARSE_NX + i;
      const h00 = subHeight[a], h10 = subHeight[a + 1];
      const h01 = subHeight[a + COARSE_NX], h11 = subHeight[a + COARSE_NX + 1];
      const steelCorners = (h00 <= 0 ? 1 : 0) + (h10 <= 0 ? 1 : 0) + (h01 <= 0 ? 1 : 0) + (h11 <= 0 ? 1 : 0);
      if (steelCorners > 0) steelAreaMm2 += cellArea * (steelCorners / 4);
    }
  }

  const totalArea = width * length;
  const enamelFraction = clamp(enamelAreaMm2 / totalArea, 0, 1);
  const steelFraction = clamp(steelAreaMm2 / totalArea, 0, 1 - enamelFraction);
  const primerFraction = clamp(1 - enamelFraction - steelFraction, 0, 1);

  return {
    nx: COARSE_NX,
    nz: COARSE_NZ,
    enamelTris,
    wallQuads,
    crackWalls,
    subFilm,
    subPrimer,
    subManualCut,
    subHeight,
    subTemp,
    subOpeningUm,
    coarseSurface: {
      film: surface.film,
      cut: coarseCrackCut,
      ...(surface.primer ? { primer: surface.primer } : {}),
    },
    exposure: {
      enamelFraction,
      primerFraction,
      steelFraction,
      crackWalls,
    },
  };
}

export function buildCrackedCouponData(profile, history) {
  const grid = history ? makeSupportGrid(history) : defaultSupport;
  const posTmp = [0, 0, 0];
  const normTmp = [0, 0, 0];

  // 1. Enamel shard top faces (translucent blue enamel over primer)
  const eVertCount = profile.enamelTris.length;
  const ePos = new Float32Array(eVertCount * 3);
  const eNorm = new Float32Array(eVertCount * 3);
  const eUv = new Float32Array(eVertCount * 2);
  const eCoat = new Float32Array(eVertCount);
  const eSteel = new Float32Array(eVertCount);
  const eThermal = new Float32Array(eVertCount * 2);

  for (let i = 0; i < eVertCount; i++) {
    const v = profile.enamelTris[i];
    const h = v.primer + v.rem;
    sampleSupport(grid, v.px, v.pz, h, v.dhDx, v.dhDz, posTmp, normTmp);
    ePos[i * 3] = posTmp[0];
    ePos[i * 3 + 1] = posTmp[1];
    ePos[i * 3 + 2] = posTmp[2];
    eNorm[i * 3] = normTmp[0];
    eNorm[i * 3 + 1] = normTmp[1];
    eNorm[i * 3 + 2] = normTmp[2];
    eUv[i * 2] = clamp(v.px / width, 0, 1);
    eUv[i * 2 + 1] = clamp(v.pz / length, 0, 1);
    eCoat[i] = v.rem;
    eSteel[i] = h;
    eThermal[i * 2] = v.temp;
    eThermal[i * 2 + 1] = v.opUm;
  }

  // 2. Vertical vitreous enamel cleavage walls & outer enamel skirt
  const wQuadCount = profile.wallQuads.length;
  const wVertCount = wQuadCount * 4;
  const wPos = new Float32Array(wVertCount * 3);
  const wNorm = new Float32Array(wVertCount * 3);
  const wUv = new Float32Array(wVertCount * 2);
  const wThermal = new Float32Array(wVertCount * 2);
  const wIdx = new Uint32Array(wQuadCount * 6);
  const p0t = [0, 0, 0], p0b = [0, 0, 0], p1b = [0, 0, 0], p1t = [0, 0, 0];

  for (let q = 0; q < wQuadCount; q++) {
    const [s0, s1] = profile.wallQuads[q];
    sampleSupport(grid, s0.px, s0.pz, s0.primer + s0.rem, 0, 0, p0t, null);
    sampleSupport(grid, s0.px, s0.pz, s0.primer, 0, 0, p0b, null);
    sampleSupport(grid, s1.px, s1.pz, s1.primer, 0, 0, p1b, null);
    sampleSupport(grid, s1.px, s1.pz, s1.primer + s1.rem, 0, 0, p1t, null);

    // Outward normal: (p0b - p0t) x (p1t - p0t) points directly into the open crack gap.
    const d1x = p0b[0] - p0t[0], d1y = p0b[1] - p0t[1], d1z = p0b[2] - p0t[2];
    const d2x = p1t[0] - p0t[0], d2y = p1t[1] - p0t[1], d2z = p1t[2] - p0t[2];
    let nx = d1y * d2z - d1z * d2y;
    let ny = d1z * d2x - d1x * d2z;
    let nz = d1x * d2y - d1y * d2x;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;

    const vBase = q * 4;
    const pts = [p0t, p0b, p1b, p1t];
    const uvs = [
      [clamp(s0.px / width, 0, 1), clamp(s0.pz / length, 0, 1)],
      [clamp(s0.px / width, 0, 1), clamp(s0.pz / length, 0, 1)],
      [clamp(s1.px / width, 0, 1), clamp(s1.pz / length, 0, 1)],
      [clamp(s1.px / width, 0, 1), clamp(s1.pz / length, 0, 1)],
    ];
    const ths = [
      [s0.temp, s0.opUm], [s0.temp, s0.opUm],
      [s1.temp, s1.opUm], [s1.temp, s1.opUm],
    ];
    for (let m = 0; m < 4; m++) {
      const vi = vBase + m;
      wPos[vi * 3] = pts[m][0];
      wPos[vi * 3 + 1] = pts[m][1];
      wPos[vi * 3 + 2] = pts[m][2];
      wNorm[vi * 3] = nx;
      wNorm[vi * 3 + 1] = ny;
      wNorm[vi * 3 + 2] = nz;
      wUv[vi * 2] = uvs[m][0];
      wUv[vi * 2 + 1] = uvs[m][1];
      wThermal[vi * 2] = ths[m][0];
      wThermal[vi * 2 + 1] = ths[m][1];
    }
    const iBase = q * 6;
    wIdx[iBase] = vBase;
    wIdx[iBase + 1] = vBase + 1;
    wIdx[iBase + 2] = vBase + 2;
    wIdx[iBase + 3] = vBase;
    wIdx[iBase + 4] = vBase + 2;
    wIdx[iBase + 5] = vBase + 3;
  }

  // 3. Intact Primer / Steel substrate mesh (cut ONLY by manual mechanical Score strokes)
  const sPos = new Float32Array(COARSE_COUNT * 3);
  const sUv = new Float32Array(COARSE_COUNT * 2);
  const sCoat = new Float32Array(COARSE_COUNT);
  const sSteel = new Float32Array(COARSE_COUNT);
  const sThermal = new Float32Array(COARSE_COUNT * 2);
  for (let j = 0, k = 0; j < COARSE_NZ; j++) {
    for (let i = 0; i < COARSE_NX; i++, k++) {
      const h = profile.subHeight[k] * 0.001 * UNIT;
      const b = k * 3;
      sPos[b] = grid.pos[b] + grid.norm[b] * h;
      sPos[b + 1] = grid.pos[b + 1] + grid.norm[b + 1] * h;
      sPos[b + 2] = grid.pos[b + 2] + grid.norm[b + 2] * h;
      sUv[k * 2] = i / (COARSE_NX - 1);
      sUv[k * 2 + 1] = j / (COARSE_NZ - 1);
      sCoat[k] = 0;
      sSteel[k] = profile.subHeight[k];
      sThermal[k * 2] = profile.subTemp[k];
      sThermal[k * 2 + 1] = profile.subOpeningUm[k];
    }
  }
  const subGeom = new T.BufferGeometry();
  subGeom.setIndex(coarseIndex);
  subGeom.setAttribute('position', new T.Float32BufferAttribute(sPos, 3));
  subGeom.setAttribute('uv', new T.Float32BufferAttribute(sUv, 2));
  subGeom.setAttribute('coatBalance', new T.Float32BufferAttribute(sCoat, 1));
  subGeom.setAttribute('steelBalance', new T.Float32BufferAttribute(sSteel, 1));
  subGeom.setAttribute('crackThermal', new T.Float32BufferAttribute(sThermal, 2));
  subGeom.computeVertexNormals();

  // 4. Outer substrate border walls (Steel = 0, Primer = 1)
  const borderN = coarseBorder.length;
  const sideIdx = [];
  for (let i = 0; i < borderN; i++) {
    const a = i * 2;
    const b = ((i + 1) % borderN) * 2;
    sideIdx.push(a, b + 1, b, a, a + 1, b + 1);
  }
  const sideGeoms = [0, 1].map(layer => {
    const g = new T.BufferGeometry();
    const arr = new Float32Array(borderN * 2 * 3);
    const uvArr = new Float32Array(borderN * 4);
    for (let i = 0; i < borderN; i++) {
      const k = coarseBorder[i];
      const topH = profile.subHeight[k];
      const lo = layer === 0 ? -stock : Math.min(0, topH);
      const hi = layer === 0 ? Math.min(0, topH) : topH;
      const b = k * 3;
      const hLo = lo * 0.001 * UNIT;
      const hHi = hi * 0.001 * UNIT;
      arr[i * 6] = grid.pos[b] + grid.norm[b] * hLo;
      arr[i * 6 + 1] = grid.pos[b + 1] + grid.norm[b + 1] * hLo;
      arr[i * 6 + 2] = grid.pos[b + 2] + grid.norm[b + 2] * hLo;
      arr[i * 6 + 3] = grid.pos[b] + grid.norm[b] * hHi;
      arr[i * 6 + 4] = grid.pos[b + 1] + grid.norm[b + 1] * hHi;
      arr[i * 6 + 5] = grid.pos[b + 2] + grid.norm[b + 2] * hHi;
      uvArr[i * 4] = sUv[k * 2];
      uvArr[i * 4 + 1] = sUv[k * 2 + 1];
      uvArr[i * 4 + 2] = sUv[k * 2];
      uvArr[i * 4 + 3] = sUv[k * 2 + 1];
    }
    g.setIndex(sideIdx);
    g.setAttribute('position', new T.Float32BufferAttribute(arr, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(uvArr, 2));
    g.computeVertexNormals();
    return g;
  });

  // 5. Steel backing face (-stock)
  const backPos = new Float32Array(COARSE_COUNT * 3);
  const backH = -stock * 0.001 * UNIT;
  for (let k = 0; k < COARSE_COUNT; k++) {
    const b = k * 3;
    backPos[b] = grid.pos[b] + grid.norm[b] * backH;
    backPos[b + 1] = grid.pos[b + 1] + grid.norm[b + 1] * backH;
    backPos[b + 2] = grid.pos[b + 2] + grid.norm[b + 2] * backH;
  }
  const backGeom = new T.BufferGeometry();
  backGeom.setIndex([...coarseIndex].reverse());
  backGeom.setAttribute('position', new T.Float32BufferAttribute(backPos, 3));
  backGeom.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(sUv), 2));
  backGeom.computeVertexNormals();

  const enamelGeom = new T.BufferGeometry();
  const eIdx = new Uint32Array(eVertCount);
  for (let i = 0; i < eVertCount; i++) eIdx[i] = i;
  enamelGeom.setIndex(new T.Uint32BufferAttribute(eIdx, 1));
  enamelGeom.setAttribute('position', new T.Float32BufferAttribute(ePos, 3));
  enamelGeom.setAttribute('normal', new T.Float32BufferAttribute(eNorm, 3));
  enamelGeom.setAttribute('uv', new T.Float32BufferAttribute(eUv, 2));
  enamelGeom.setAttribute('coatBalance', new T.Float32BufferAttribute(eCoat, 1));
  enamelGeom.setAttribute('steelBalance', new T.Float32BufferAttribute(eSteel, 1));
  enamelGeom.setAttribute('crackThermal', new T.Float32BufferAttribute(eThermal, 2));

  const wallGeom = new T.BufferGeometry();
  wallGeom.setIndex(new T.Uint32BufferAttribute(wIdx, 1));
  wallGeom.setAttribute('position', new T.Float32BufferAttribute(wPos, 3));
  wallGeom.setAttribute('normal', new T.Float32BufferAttribute(wNorm, 3));
  wallGeom.setAttribute('uv', new T.Float32BufferAttribute(wUv, 2));
  wallGeom.setAttribute('crackThermal', new T.Float32BufferAttribute(wThermal, 2));

  return {
    enamelGeom,
    wallGeom,
    subGeom,
    sideGeoms,
    backGeom,
    dispose() {
      enamelGeom.dispose();
      wallGeom.dispose();
      subGeom.dispose();
      for (const g of sideGeoms) g.dispose();
      backGeom.dispose();
    },
  };
}

function crossVertex(p, q, t) {
  const mix = (a, b) => a.map((v, i) => v + t * (b[i] - v));
  return {
    p: mix(p.p, q.p),
    n: mix(p.n, q.n),
    uv: mix(p.uv, q.uv),
    steel: p.steel + t * (q.steel - p.steel),
  };
}

function clipSteelPoly(face, above) {
  const out = [];
  for (let i = 0; i < face.length; i++) {
    const a = face[i];
    const b = face[(i + 1) % face.length];
    const keepA = (a.steel > 0) === above;
    const keepB = (b.steel > 0) === above;
    if (keepA) out.push(a);
    if (keepA !== keepB) out.push(crossVertex(a, b, -a.steel / (b.steel - a.steel)));
  }
  return out;
}

export function crackedReferenceSource(profile, finishes = defaultMaterials, history) {
  const data = buildCrackedCouponData(profile, history);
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

  function extractFixed(g, layer, translucent = false) {
    const attrs = g.attributes;
    const posArr = attrs.position.array;
    const normArr = attrs.normal.array;
    const uvArr = attrs.uv.array;
    const coatArr = attrs.coatBalance?.array;
    const idxArr = g.index.array;
    for (let i = 0; i < idxArr.length; i += 3) {
      const vs = [idxArr[i], idxArr[i + 1], idxArr[i + 2]].map(k => ({
        p: [posArr[k * 3], posArr[k * 3 + 1], posArr[k * 3 + 2]],
        n: [normArr[k * 3], normArr[k * 3 + 1], normArr[k * 3 + 2]],
        uv: [uvArr[k * 2], uvArr[k * 2 + 1]],
        balance: coatArr ? coatArr[k] : 0,
      }));
      emit(vs, layer, translucent);
    }
  }

  function extractSubstrate(g) {
    const attrs = g.attributes;
    const posArr = attrs.position.array;
    const normArr = attrs.normal.array;
    const uvArr = attrs.uv.array;
    const steelArr = attrs.steelBalance.array;
    const count = attrs.position.count;
    const corners = new Array(count);
    for (let k = 0; k < count; k++) {
      corners[k] = {
        p: [posArr[k * 3], posArr[k * 3 + 1], posArr[k * 3 + 2]],
        n: [normArr[k * 3], normArr[k * 3 + 1], normArr[k * 3 + 2]],
        uv: [uvArr[k * 2], uvArr[k * 2 + 1]],
        steel: steelArr[k],
      };
    }
    const idxArr = g.index.array;
    for (let i = 0; i < idxArr.length; i += 3) {
      const vs = [corners[idxArr[i]], corners[idxArr[i + 1]], corners[idxArr[i + 2]]];
      if (vs[0].steel > 0 && vs[1].steel > 0 && vs[2].steel > 0) {
        emit(vs, 1);
      } else if (vs[0].steel <= 0 && vs[1].steel <= 0 && vs[2].steel <= 0) {
        emit(vs, 0);
      } else {
        emit(clipSteelPoly(vs, true), 1);
        emit(clipSteelPoly(vs, false), 0);
      }
    }
  }

  try {
    extractFixed(data.enamelGeom, 2, true);
    extractFixed(data.wallGeom, 2, false);
    extractSubstrate(data.subGeom);
    extractFixed(data.sideGeoms[0], 0, false);
    extractFixed(data.sideGeoms[1], 1, false);
    extractFixed(data.backGeom, 0, false);
    return {
      schema: 'kaminos.cracked-enamel-reference.v2',
      materials: finishes,
      config: { crackConformingShards: true, exposure: profile.exposure },
      triangles: layers.flat(),
    };
  } finally {
    data.dispose();
  }
}
