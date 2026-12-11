// u follows the dip, z the strike. Each strike section has the same horizons;
// its outcrop shifts along the valley. Shape vertices are also the colliders.
import {rockMoments} from './volume-model.mjs';

export const stripWidth = 1.5;
const rows = 10;
const density = 2450;
const dip = -.095;
const baseY = u => 2.7 + dip * u;
const toe = (z, seed) => 1.15 * Math.sin(z * .29 + seed * .19) + .38 * Math.sin(z * .70 + seed * .07);

function prism(id, kind, row, profile, seed) {
  const z0 = (row - rows / 2) * stripWidth;
  const vertices = [z0, z0 + stripWidth].flatMap(z =>
    profile.map(([u, y]) => [u + toe(z, seed), baseY(u) + y + .025 * z, z]));
  const n = profile.length;
  const back = Array.from({length:n}, (_, i) => n - 1 - i);
  const faces = [back, back.map(i => 2 * n - 1 - i)];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push([i, j, n+j, n+i]);
  }
  const triangles = [];
  for (const face of faces) for (let k = 2; k < face.length; k++)
    triangles.push(...vertices[face[0]], ...vertices[face[k-1]], ...vertices[face[k]]);
  const {center, volume, mass} = rockMoments({positions:triangles}, density);
  return {id, kind, row, vertices, faces, center, volume, mass};
}

// A section through the inherited valley intersects each of the three units.
// Middle-bed excavation clips that same occupied volume from its exposed end.
export function middleBed(row, depth, seed) {
  const end = 1.8 - depth;
  const top = u => Math.min(0, -.98 * (u - .25));
  const profile = [[-10,-1.6],[end,-1.6],[end,top(end)]];
  if (end > .25) profile.push([.25,0]);
  profile.push([-10,0]);
  return prism('middle-'+row, 'middle', row, profile, seed);
}

export function hillside({seed = 47, jointOffset = 0} = {}) {
  const slabs = [], bench = [], soil = [], strips = [];
  const joints = [-10,-8.1,-6.5,-4.9,-3.3,-1.65 + jointOffset,0];
  for (let row = 0; row < rows; row++) {
    bench.push(prism('bench-'+row,'bench',row,[[-10,-3.45],[10,-3.45],[10,-1.6],[-10,-1.6]],seed));
    soil.push(prism('soil-'+row,'soil',row,[[-10,.78],[-6.7,.78],[-8.4,.96],[-10,1.1]],seed));
    const strip = [];
    for (let col = 0; col < joints.length-1; col++) {
      const a=joints[col], b=joints[col+1], lip=-.65;
      const top = u => .78 - .47 * Math.max(0,(u-lip)/-lip);
      const section=[[a,0],[b,0],[b,top(b)]];
      if (a<lip && b>lip) section.push([lip,top(lip)]);
      section.push([a,top(a)]);
      const slab=prism(slabs.length,'cap',row,section,seed);
      Object.assign(slab,{a,b,col,edges:[]});
      strip.push(slab); slabs.push(slab);
    }
    strips.push(strip);
  }
  const bonds=[];
  function join(a,b,length,point,thickness) {
    const e={id:bonds.length,a:a.id,b:b.id,point,length,thickness};
    a.edges.push(e);b.edges.push(e);bonds.push(e);
  }
  for (const strip of strips) for (const s of strip) {
    const z=s.center[2], zEdge=(s.row+1-rows/2)*stripWidth;
    if (s.col+1<strip.length) {
      const t=strip[s.col+1];
      join(s,t,stripWidth,[s.b+(toe(z-stripWidth/2,seed)+toe(z+stripWidth/2,seed))/2,z],.78);
    }
    if (s.row+1<rows) {
      const t=strips[s.row+1][s.col];
      join(s,t,s.b-s.a,[(s.a+s.b)/2+toe(zEdge,seed),zEdge],s.volume/(stripWidth*(s.b-s.a)));
    }
  }
  return {slabs,bonds,strips,bench,soil,seed};
}

export function cutRows(source, reach, location) {
  return source.strips.map((strip,row) => ({row,z:strip[0].center[2]}))
    .filter(({z}) => Math.abs(z-location)<=reach/2).map(({row})=>row);
}
