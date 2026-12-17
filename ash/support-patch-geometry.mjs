import {pipeFootprintDepth} from './support-footprint.mjs';

// Workbench cylinders start at +Z before their axis is rotated onto X.
export function pipeMetalHeight(rail,z) {
  const a=Math.asin(Math.max(-1,Math.min(1,z/rail.radius)));
  if(!rail.segments)return rail.radius*Math.cos(a);
  const step=2*Math.PI/rail.segments;
  const lo=Math.PI/2+Math.floor((a-Math.PI/2)/step)*step;
  const t=(z/rail.radius-Math.sin(lo))/(Math.sin(lo+step)-Math.sin(lo));
  return rail.radius*((1-t)*Math.cos(lo)+t*Math.cos(lo+step));
}

function facetedRailTile(field,loU,hiU,loV,hiV) {
  const {rail,pitch}=field;
  const angles=new Set([loV,hiV]);
  // Include the actual material cell boundaries and centres, even when an
  // end tile is truncated. Also keep every metal crease under the powder.
  function samples(lo,hi) {
    const values=new Set([lo,hi]);
    for(let i=Math.floor(lo/pitch);i<Math.ceil(hi/pitch);i++) {
      const a=Math.max(lo,i*pitch), b=Math.min(hi,(i+1)*pitch);
      if(b-a>1e-12) {values.add(a);values.add((a+b)/2);}
    }
    return [...values].sort((a,b)=>a-b);
  }
  for(const v of samples(loV,hiV))angles.add(v);
  const step=2*Math.PI/rail.segments;
  for(let i=1;i<rail.segments/2;i++){
    const v=rail.radius*(Math.PI/2-i*step);
    if(v>loV && v<hiV)angles.add(v);
  }
  const uAxis=samples(loU,hiU),vAxis=[...angles].sort((a,b)=>a-b);
  const positions=[],heights=[],packing=field.poreFraction?[]:null,indices=[];
  let minZ=Infinity,maxZ=-Infinity;
  const read={closedDepth:0};
  const ends=(i,span)=>[Math.max(i*pitch,-span),Math.min((i+1)*pitch,span)];
  const cellSamples=new Map();
  function probe(i,j) {
    let row=cellSamples.get(j);
    if(!row){row=new Map();cellSamples.set(j,row);}
    if(!row.has(i)){
      const [a,b]=ends(i,rail.length/2),[c,d]=ends(j,rail.radius*Math.PI/2);
      if(a>=b || c>=d) row.set(i,[0,0]);
      else {
        const h=field.height('rail',(a+b)/2,(c+d)/2,read);
        row.set(i,[h,read.closedDepth]);
      }
    }
    return row.get(i);
  }
  // Interpolate within the cell from its loaded centre to its four sides.
  // On a wet/dry boundary the two adjacent cells meet on the barrel.
  function sample(u,v) {
    const ix=Math.floor(u/pitch),iz=Math.floor(v/pitch);
    const [a,b]=ends(ix,rail.length/2),[c,d]=ends(iz,rail.radius*Math.PI/2);
    if(b<=a || d<=c)return [0,0];
    const x=(a+b)/2,z=(c+d)/2;
    const du=u<x?-1:1,dv=v<z?-1:1;
    const tx=Math.min(1,Math.abs(u-x)*2/(b-a)),tz=Math.min(1,Math.abs(v-z)*2/(d-c));
    const [h,closed]=probe(ix,iz);
    if(!h)return [0,0];
    const nearX=probe(ix+du,iz),nearZ=probe(ix,iz+dv),diagonal=probe(ix+du,iz+dv);
    const mix=(v,x,z,d)=>v*(1-tx)*(1-tz)+(x?(v+x)/2:0)*tx*(1-tz)
      +(z?(v+z)/2:0)*(1-tx)*tz+(x && z && d ? (v+x+z+d)/4 : 0)*tx*tz;
    const depth=mix(h,nearX[0],nearZ[0],diagonal[0]);
    // Packing shares the wet geometry weights even beside loose material.
    const cx=nearX[0]?(closed+nearX[1])/2:0,cz=nearZ[0]?(closed+nearZ[1])/2:0;
    const cc=nearX[0]&&nearZ[0]&&diagonal[0]?(closed+nearX[1]+nearZ[1]+diagonal[1])/4:0;
    const packed=closed*(1-tx)*(1-tz)+cx*tx*(1-tz)+cz*(1-tx)*tz+cc*tx*tz;
    return [depth,depth?packed/depth:0];
  }
  for(const v of vAxis)for(const u of uAxis){
    const angle=v/rail.radius;
    const [h,ratio]=sample(u,v);
    const depth=Math.min(h,pipeFootprintDepth(rail.length/2-Math.abs(u),rail.radius,angle));
    const z=rail.radius*Math.sin(angle);
    const pz=Math.fround(rail.z+z+depth*Math.sin(angle));
    positions.push(rail.x+u,rail.y+pipeMetalHeight(rail,z)+depth*Math.cos(angle),pz);
    heights.push(depth);
    if(packing)packing.push(ratio*(1-field.poreFraction)/field.poreFraction);
    minZ=Math.min(minZ,pz);maxZ=Math.max(maxZ,pz);
  }
  const nu=uAxis.length-1,nv=vAxis.length-1;
  for(let j=0;j<nv;j++)for(let i=0;i<nu;i++){
    const a=i+j*(nu+1),b=a+1,c=a+nu+1,d=c+1;
    if(Math.max(heights[a],heights[b],heights[c],heights[d])>0)indices.push(a,c,b,b,c,d);
  }
  return indices.length?{positions:Float32Array.from(positions),indices,heights,packing,uAxis,vAxis,nu,nv,loU,hiU,loV,hiV,minZ,maxZ}:null;
}

export function supportPatchTile(field, support, i, j, region=null) {
  const tile = field.tileSize;
  const rail = support === 'rail' ? field.rail : null;
  const positions = [], indices = [];
  let minZ = Infinity, maxZ = -Infinity;
  const extent = rail ? [rail.length / 2, rail.radius * Math.PI / 2] : [Infinity, Infinity];
  const loU = Math.max(i * tile, -extent[0]), hiU = Math.min((i + 1) * tile, extent[0]);
  const loV = Math.max(j * tile, -extent[1]), hiV = Math.min((j + 1) * tile, extent[1]);
  if (loU >= hiU || loV >= hiV) return null;
  if(rail?.segments)return facetedRailTile(field,loU,hiU,loV,hiV);
  const fullU=Math.ceil((hiU-loU)/field.pitch-1e-8), fullV=Math.ceil((hiV-loV)/field.pitch-1e-8);
  const x0=region?.x0??0, z0=region?.z0??0;
  const nu=region ? region.x1-x0 : fullU, nv=region ? region.z1-z0 : fullV;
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
      depths[k] = field.height(support, loU + (x0+x+.5)*field.pitch, loV + (z0+z+.5)*field.pitch, sample);
      if (closedDepths) closedDepths[k] = sample.closedDepth;
    }
  }
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const u = loU + (hiU - loU) * (x0+i) / fullU;
    const v = loV + (hiV - loV) * (z0+j) / fullV;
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
    } else positions.push(u, h, v);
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
  while (col > 0 && x < positions[col * 3]) col--;
  while (col + 1 < nu && x > positions[(col + 1) * 3]) col++;
  const fraction = (x - positions[col * 3]) / (positions[(col + 1) * 3] - positions[col * 3]);
  const mix = (a, b, t) => a + (b - a) * t;
  const coordinate = (a, b, axis) => mix(positions[a * 3 + axis], positions[b * 3 + axis], fraction);
  let hit = null;
  for (let j = 0; j < nv; j++) {
    const a = col + j * stride, b = a + 1, c = a + stride, d = c + 1;
    if (Math.max(heights[a], heights[b], heights[c], heights[d]) <= 0) continue;
    const za = coordinate(a, b, 2), zb = coordinate(c, b, 2), zc = coordinate(c, d, 2);
    const v0 = tile.vAxis?.[j] ?? mix(loV, hiV, j / nv), v1 = tile.vAxis?.[j+1] ?? mix(loV, hiV, (j + 1) / nv);
    const vm = mix(v1, v0, fraction);
    const test = (left, right, vLeft, vRight, ya, yb) => {
      // A reversed segment faces away from downward fallout.
      if (z < left || z > right || right <= left) return;
      const t = (z - left) / (right - left);
      const y = mix(ya, yb, t);
      if (y <= ceiling && (!hit || y > hit.y)) {
        hit = {y, u: tile.uAxis ? mix(tile.uAxis[col],tile.uAxis[col+1],fraction) : mix(loU, hiU, (col + fraction) / nu), v: mix(vLeft, vRight, t)};
      }
    };
    if (z >= za && z <= zb) test(za, zb, v0, vm, coordinate(a, b, 1), coordinate(c, b, 1));
    if (z >= zb && z <= zc) test(zb, zc, vm, v1, coordinate(c, b, 1), coordinate(c, d, 1));
  }
  return hit;
}
