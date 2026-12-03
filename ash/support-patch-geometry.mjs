export function supportPatchTile(field, support, i, j) {
  const tile = field.tileSize;
  const rail = support === 'rail' ? field.rail : null;
  const positions = [], indices = [];
  let minZ = Infinity, maxZ = -Infinity;
  const extent = rail ? [rail.length / 2, rail.radius * Math.PI / 2] : [Infinity, Infinity];
  const loU = Math.max(i * tile, -extent[0]), hiU = Math.min((i + 1) * tile, extent[0]);
  const loV = Math.max(j * tile, -extent[1]), hiV = Math.min((j + 1) * tile, extent[1]);
  if (loU >= hiU || loV >= hiV) return null;
  const nu = Math.ceil((hiU - loU) / field.pitch - 1e-8);
  const nv = Math.ceil((hiV - loV) / field.pitch - 1e-8);
  const stride = nu + 1, half = .49999 * field.pitch;
  const heights = [], packing=field.poreFraction ? [] : null;
  const sample=packing ? {closedDepth:0} : null;
  // Floor vertices all share the same four centre samples as their neighbors.
  // Fetch the patch tree once per cell, including the halo used by the visible rim.
  const halo = 2, sampleStride = nu + 2 * halo;
  const depths = rail ? null : new Float64Array(sampleStride * (nv + 2 * halo));
  const closedDepths = depths && packing ? new Float64Array(depths.length) : null;
  if (depths) {
    for (let z = -halo; z < nv + halo; z++) for (let x = -halo; x < nu + halo; x++) {
      const k = x + halo + (z + halo) * sampleStride;
      depths[k] = field.height(support, loU + (x+.5)*field.pitch, loV + (z+.5)*field.pitch, sample);
      if (closedDepths) closedDepths[k] = sample.closedDepth;
    }
  }
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = loU + (hiU - loU) * i / nu;
    const v = loV + (hiV - loV) * j / nv;
    let h=0, closed=0;
    if (depths) {
      const k = i + halo + (j + halo) * sampleStride;
      h = (depths[k] + depths[k-1] + depths[k-sampleStride] + depths[k-sampleStride-1]) / 4;
      if (closedDepths) closed = (closedDepths[k] + closedDepths[k-1] + closedDepths[k-sampleStride] + closedDepths[k-sampleStride-1]) / 4;
    } else for (const du of [-half,half]) for (const dv of [-half,half]) {
      h+=field.height(support,u+du,v+dv,sample)/4;
      if (sample) closed+=sample.closedDepth/4;
    }
    if (packing) packing.push(h ? (closed/h)*(1-field.poreFraction)/field.poreFraction : 0);
    heights.push(h);
    if (rail) {
      const angle = v / rail.radius, radius = rail.radius + h + .00015;
      const z = Math.fround(rail.z + radius * Math.sin(angle));
      positions.push(u + rail.x, rail.y + radius * Math.cos(angle), z);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    } else positions.push(u, h + .0002, v);
  }
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = i + j * stride, b = a + 1, c = a + stride, d = c + 1;
    const peak = Math.max(heights[a], heights[b], heights[c], heights[d]);
    if (peak > 0) indices.push(a, c, b, b, c, d);
  }
  if (!indices.length) return null;
  return {positions: Float32Array.from(positions), indices, heights, packing, depths, loU, hiU, loV, hiV, nu, nv, minZ, maxZ};
}

// Slice the same two triangles used by the renderer at the query's axial X.
// The slice intersects a vertical ray in at most two segments per quad.
export function intersectRailTile(tile, x, z, ceiling) {
  if (z < tile.minZ || z > tile.maxZ) return null;
  const {positions, heights, nu, nv, loU, hiU, loV, hiV} = tile;
  const stride = nu + 1;
  const leftX = positions[0], rightX = positions[nu * 3];
  if (x < leftX || x > rightX) return null;
  let col = Math.min(nu - 1, Math.floor(nu * (x - leftX) / (rightX - leftX)));
  if (col > 0 && x < positions[col * 3]) col--;
  if (col + 1 < nu && x > positions[(col + 1) * 3]) col++;
  const fraction = (x - positions[col * 3]) / (positions[(col + 1) * 3] - positions[col * 3]);
  const mix = (a, b, t) => a + (b - a) * t;
  const coordinate = (a, b, axis) => mix(positions[a * 3 + axis], positions[b * 3 + axis], fraction);
  let hit = null;
  for (let j = 0; j < nv; j++) {
    const a = col + j * stride, b = a + 1, c = a + stride, d = c + 1;
    if (Math.max(heights[a], heights[b], heights[c], heights[d]) <= 0) continue;
    const za = coordinate(a, b, 2), zb = coordinate(c, b, 2), zc = coordinate(c, d, 2);
    const v0 = mix(loV, hiV, j / nv), v1 = mix(loV, hiV, (j + 1) / nv);
    const vm = mix(v1, v0, fraction);
    const test = (left, right, vLeft, vRight, ya, yb) => {
      // A reversed segment faces away from downward fallout.
      if (z < left || z > right || right <= left) return;
      const t = (z - left) / (right - left);
      const y = mix(ya, yb, t);
      if (y <= ceiling && (!hit || y > hit.y)) {
        hit = {y, u: mix(loU, hiU, (col + fraction) / nu), v: mix(vLeft, vRight, t)};
      }
    };
    if (z >= za && z <= zb) test(za, zb, v0, vm, coordinate(a, b, 1), coordinate(c, b, 1));
    if (z >= zb && z <= zc) test(zb, zc, vm, v1, coordinate(c, b, 1), coordinate(c, d, 1));
  }
  return hit;
}
