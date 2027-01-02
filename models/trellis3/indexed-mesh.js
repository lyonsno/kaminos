// CPU reference for TRELLIS.3's CuMesh sparse_marching_cubes_indexed.
// See extensions/CuMesh/src/remesh/sparse_marching_cubes.cu and LICENSE-CuMesh.
import { triangles } from './triangle-table.js';

const corners = [[0,0,0], [1,0,0], [1,1,0], [0,1,0], [0,0,1], [1,0,1], [1,1,1], [0,1,1]];
const offsets = corners.map(([x, y, z]) => x * 289 + y * 17 + z);
// Lower endpoint first along the varying axis, retaining CuMesh edge numbering.
const edges = [[0,1], [1,2], [3,2], [0,3], [4,5], [5,6], [7,6], [4,7], [0,4], [1,5], [2,6], [3,7]];
const axes = edges.map(([a, b]) => corners[a].findIndex((v, i) => v !== corners[b][i]));
const f = Math.fround;

export function indexedMesh(coords, resolution, level, decode) {
  const side = resolution / 16;
  const blockKey = (x, y, z) => (x * side + y) * side + z;
  const blocks = new Map();
  for (let i = 0; i < coords.length; i += 3) {
    const key = blockKey(coords[i], coords[i + 1], coords[i + 2]);
    if (blocks.has(key)) throw new Error('duplicate XYZ coords');
    blocks.set(key, i / 3 * 4096);
  }

  // A block owns cells by their lower corner. Its positive halo comes from
  // up to seven sparse neighbors. Absent corners invalidate the entire cell.
  const grid = new Float32Array(17 ** 3);
  function load(bx, by, bz) {
    grid.fill(NaN);
    for (const [dx, dy, dz] of corners) {
      if (bx + dx >= side || by + dy >= side || bz + dz >= side) continue;
      const base = blocks.get(blockKey(bx + dx, by + dy, bz + dz));
      if (base === undefined) continue;
      for (let x = 0; x < (dx ? 1 : 16); x++) {
        for (let y = 0; y < (dy ? 1 : 16); y++) {
          const row = (x + dx * 16) * 289 + (y + dy * 16) * 17 + dz * 16;
          for (let z = 0; z < (dz ? 1 : 16); z++) grid[row + z] = decode(base + x * 256 + y * 16 + z);
        }
      }
    }
  }

  const vertices = [], faces = [], ids = new Map();
  function vertex(x, y, z, origin, edge) {
    const [a, b] = edges[edge], axis = axes[edge];
    const lo = grid[origin + offsets[a]];
    const delta = f(grid[origin + offsets[b]] - lo);
    const t = Math.abs(delta) > 1e-12 ? Math.max(0, Math.min(1, f(f(level - lo) / delta))) : 0.5;
    const p = [x + corners[a][0], y + corners[a][1], z + corners[a][2]];
    const coordinate = f(p[axis] + t);
    // Edges hitting a lattice point exactly share that point across all axes.
    const kind = Number.isInteger(coordinate) ? 0 : axis + 1;
    if (!kind) p[axis] = coordinate;
    const key = ((p[0] * resolution + p[1]) * resolution + p[2]) * 4 + kind;
    const previous = ids.get(key);
    if (previous !== undefined) return previous;
    const id = vertices.length / 3;
    if (id >= 0x7fffffff) throw new Error('mesh exceeds int32 vertex capacity');
    ids.set(key, id);
    p[axis] = coordinate;
    for (const v of p) vertices.push(f(f(v + 0.5) / resolution) - 0.5);
    return id;
  }

  for (let i = 0; i < coords.length; i += 3) {
    const bx = coords[i], by = coords[i + 1], bz = coords[i + 2];
    load(bx, by, bz);
    for (let cell = 0; cell < 4096; ++cell) {
      const x = cell >> 8, y = cell >> 4 & 15, z = cell & 15;
      const origin = x * 289 + y * 17 + z;
      let mask = 0;
      for (let c = 0; c < 8; ++c) {
        const v = grid[origin + offsets[c]];
        if (Number.isNaN(v)) { mask = 0; break; }
        if (v < level) mask |= 1 << c;
      }
      for (let j = 16 * mask; triangles[j] >= 0; ++j) {
        faces.push(vertex(16 * bx + x, 16 * by + y, 16 * bz + z, origin, triangles[j]));
      }
    }
  }
  if (!faces.length) throw new Error('sampled field contains no surface at this level');
  return { vertices: Float32Array.from(vertices), faces: Int32Array.from(faces) };
}
