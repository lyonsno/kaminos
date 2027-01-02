// Host reference for the next sparse stage. Ported from TRELLIS.3
// trellis3/pipelines/_shape_sampling.py (see LICENSE).
import { checkedF32 } from './voxel-ops.js';

const cells = 16 ** 3;

function distance(sine, cosine, truncation) {
  const a = Math.atanh(Math.min(Math.atan2(sine, cosine) / Math.PI, 0.999999));
  let d = Math.min(a, 3);
  for (let j = 0; j < 8; ++j) d -= (d + 2 * d ** 3 - a) / (1 + 6 * d ** 2);
  return d * truncation;
}

// Pooling is inside a single 16³ block, including at a shared block boundary.
function nearSurface(dist, i, x, y, z) {
  for (let a = Math.max(-1, -x); a <= Math.min(1, 15 - x); ++a) {
    for (let b = Math.max(-1, -y); b <= Math.min(1, 15 - y); ++b) {
      for (let c = Math.max(-1, -z); c <= Math.min(1, 15 - z); ++c) {
        if (dist[i + a * 256 + b * 16 + c] >= 2.7) return false;
      }
    }
  }
  return true;
}

export function refineVoxelCoords({ coords, field, from, to, band, normalization, truncVoxels }) {
  const side = to / 16;
  if (!Number.isSafeInteger(from) || from < 16 || from % 16 || !Number.isSafeInteger(to) ||
      to <= from || to % from || !Number.isInteger(Math.log2(to / from)) || !Number.isSafeInteger(side ** 3)) {
    throw new Error('expected increasing power-of-two resolution ratio');
  }
  if (!(coords instanceof Int32Array) || !coords.length || coords.length % 3 ||
      coords.some(v => v < 0 || v >= from / 16)) throw new Error('invalid XYZ coords');
  checkedF32('field', field, coords.length / 3 * cells * 4);
  if (!Number.isFinite(truncVoxels) || truncVoxels <= 0 || !Number.isSafeInteger(band) || band < 1) {
    throw new Error('expected positive truncVoxels and sparse band width');
  }
  const { mean, std } = normalization ?? {};
  const vector = v => (Array.isArray(v) || ArrayBuffer.isView(v)) && v.length === 4 &&
    [0, 1, 2, 3].every(i => Number.isFinite(v[i]));
  if (!vector(mean) || !vector(std) || std.some(v => v <= 0)) {
    throw new Error('expected four-channel normalization');
  }

  const selected = new Set();
  let closest, best = Infinity;
  const key = (x, y, z) => (x * side + y) * side + z;
  function project(p) {
    const [x, y, z] = p.map(Math.floor);
    const radius = Math.floor(band / 2);
    for (let a = Math.max(0, x - radius); a <= Math.min(side - 1, x + radius); ++a) {
      for (let b = Math.max(0, y - radius); b <= Math.min(side - 1, y + radius); ++b) {
        for (let c = Math.max(0, z - radius); c <= Math.min(side - 1, z + radius); ++c) {
          if (Math.max(Math.abs(a + 0.5 - p[0]), Math.abs(b + 0.5 - p[1]), Math.abs(c + 0.5 - p[2])) < band / 2) {
            selected.add(key(a, b, c));
          }
        }
      }
    }
    if (!selected.size) {
      const clamped = [x, y, z].map(v => Math.max(0, Math.min(side - 1, v)));
      const gap = Math.max(...clamped.map((v, k) => Math.abs(v + 0.5 - p[k])));
      if (gap < best) { closest = key(...clamped); best = gap; }
    }
  }

  const dist = new Float32Array(cells);
  const direction = new Float32Array(cells * 3);
  const nearest = [];
  let found = false;
  for (let token = 0; token < coords.length; token += 3) {
    for (let i = 0; i < cells; ++i) {
      const start = (token / 3 * cells + i) * 4;
      const value = k => Math.fround(field[start + k] * std[k] + mean[k]);
      const norm = Math.hypot(value(0), value(1), value(2));
      dist[i] = distance(norm, value(3), truncVoxels);
      for (let k = 0; k < 3; ++k) direction[3 * i + k] = value(k) / Math.max(norm, 1e-8);
    }
    for (let i = 0; i < cells; ++i) {
      const x = i >> 8, y = i >> 4 & 15, z = i & 15;
      const d = dist[i];
      const l1 = Math.abs(direction[i * 3]) + Math.abs(direction[i * 3 + 1]) + Math.abs(direction[i * 3 + 2]);
      const surface = d < Math.max(l1, 0.5) * 0.55 && nearSurface(dist, i, x, y, z);
      if (!surface && (found || (nearest.length === 64 && d >= nearest[63].d))) continue;
      const p = [x, y, z].map((v, k) => Math.fround(
        (coords[token + k] * 16 + v + 0.5 + direction[3 * i + k] * d) * side / from));
      if (surface) {
        found = true;
        project(p);
      } else {
        // Microsoft's empty-mask fallback is the 64 nearest voxels across all blocks.
        nearest.push({ d, p });
        nearest.sort((a, b) => a.d - b.d);
        if (nearest.length > 64) nearest.pop();
      }
    }
  }
  if (!found) for (const { p } of nearest) project(p);
  if (!selected.size) selected.add(closest);
  const result = new Int32Array(selected.size * 3);
  let off = 0;
  for (const index of [...selected].sort((a, b) => a - b)) {
    result[off++] = Math.floor(index / (side * side));
    result[off++] = Math.floor(index / side) % side;
    result[off++] = index % side;
  }
  return result;
}
