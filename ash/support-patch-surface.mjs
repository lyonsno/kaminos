import {BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial} from '../lib/three.core.js';

function makeSurface(field, support, i, j) {
  const tile = field.tileSize;
  const rail = support === 'rail' ? field.rail : null;
  const positions = [], indices = [];
  const extent = rail ? [rail.length / 2, rail.radius * Math.PI / 2] : [Infinity, Infinity];
  const loU = Math.max(i * tile, -extent[0]), hiU = Math.min((i + 1) * tile, extent[0]);
  const loV = Math.max(j * tile, -extent[1]), hiV = Math.min((j + 1) * tile, extent[1]);
  if (loU >= hiU || loV >= hiV) return null;
  const nu = Math.ceil((hiU - loU) / field.pitch - 1e-8);
  const nv = Math.ceil((hiV - loV) / field.pitch - 1e-8);
  const stride = nu + 1, half = .49999 * field.pitch;
  const heights = [];
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = loU + (hiU - loU) * i / nu;
    const v = loV + (hiV - loV) * j / nv;
    let h = 0;
    for (const du of [-half, half]) for (const dv of [-half, half]) h += field.height(support, u + du, v + dv) / 4;
    heights.push(h);
    if (rail) {
      const angle = v / rail.radius, radius = rail.radius + h + .00015;
      positions.push(u + rail.x, rail.y + radius * Math.cos(angle), rail.z + radius * Math.sin(angle));
    } else positions.push(u, h + .0002, v);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = i + j * stride, b = a + 1, c = a + stride, d = c + 1;
    if (Math.max(heights[a], heights[b], heights[c], heights[d]) >= .0008) indices.push(a, c, b, b, c, d);
  }
  if (!indices.length) return null;
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

export function createSupportPatchSurface() {
  const root = new Group();
  root.name = 'Accumulated ash';
  const material = new MeshStandardMaterial({color: 0xb4a99a, roughness: .95});
  const tiles = new Map();
  let rebuilds = 0;
  return {
    root,
    clear() {
      for (const mesh of tiles.values()) {root.remove(mesh);mesh.geometry.dispose();}
      tiles.clear();
    },
    update(field) {
      const work = new Map();
      for (const {support, i, j} of field.takeDirty()) {
        // The surface stencil shares border samples between neighboring tiles.
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
          work.set(`${support}/${i + dx},${j + dz}`, [support, i + dx, j + dz]);
        }
      }
      for (const [key, [support, i, j]] of work) {
        const old = tiles.get(key);
        if (old) {root.remove(old);old.geometry.dispose();tiles.delete(key);}
        const adjacent = [-1, 0, 1];
        if (!adjacent.some(dz => adjacent.some(dx => field.hasTile(support, i + dx, j + dz)))) continue;
        const geometry = makeSurface(field, support, i, j);
        if (!geometry) continue;
        const mesh = new Mesh(geometry, material);
        mesh.receiveShadow = true;
        root.add(mesh);
        tiles.set(key, mesh);
        rebuilds++;
      }
      return work.size;
    },
    read() {return {surfaceTiles: tiles.size, surfaceRebuilds: rebuilds};},
    dispose() {this.clear();material.dispose();},
  };
}
