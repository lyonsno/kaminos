// Optical coverage of a support-local deposit, sampled by every material that
// draws it. Keep thickness and the contact solver in their original units.
import {TSL} from '../lib/three.webgpu.js';

// Raised-receiver bits encode exposed sides and missing diagonal neighbors.
// A missing diagonal is flagged only between two present sides, so 255 is
// unavailable to a raised cell. Floor vertices use that byte to identify their
// receiver plane without another vertex attribute or a separate draw.
export const FLOOR_COVERAGE_TAG=255;
const opaqueDepth=.003;
export const floorDepthBias=.00005;

export function depthCoverage(depth) {
  const t = Math.max(0, Math.min(1, depth / opaqueDepth));
  return Math.round(255 * t * (2 - t));
}

// A single hit starts round. Add the measured spread to the squared
// radius, then invert the 2x2 matrix once for the whole footprint. Keep
// the longest radius within one pitch, the reach of the dirty stencil.
function landingLobe(cell,di,dj) {
  const radius2=.14+.14*Math.min(1,cell.thickness/opaqueDepth);
  const spread=Math.min(2.7,(1-radius2)/(cell.covUU+cell.covVV || 1e-12));
  const a=radius2+spread*cell.covUU, b=spread*cell.covUV, c=radius2+spread*cell.covVV;
  const det=a*c-b*b;
  return {u:di+.5+.6*cell.offsetU,v:dj+.5+.6*cell.offsetV,
    hitU:di+.5+cell.offsetU,hitV:dj+.5+cell.offsetV,
    xx:c/det,xz:-2*b/det,zz:a/det,depth:cell.thickness};
}

// A partial cell can be missing metal far from a landing. Test only the
// actual clipped outline crossed by a lobe, cached with the static chart.
const outlines=new WeakMap();
function outline(cell) {
  const contour=cell.contour;
  if(contour.fraction>=1-1e-8)return null;
  if(!outlines.has(contour)){
    const edges=[];
    for(const tri of contour.triangles)for(let i=0;i<3;i++){
      const a=tri[i],b=tri[(i+1)%3];
      if(a.rim && b.rim)edges.push([cell.i+a.u,cell.j+a.v,b.u-a.u,b.v-a.v]);
    }
    outlines.set(contour,edges);
  }
  return outlines.get(contour);
}

function crosses(edges,u,v,x,z) {
  if(!edges)return false;
  for(const [a,b,du,dv] of edges){
    // A contour endpoint itself carries the measured zero-depth taper,
    // even if the line to the impact runs parallel to that edge.
    if((u===a && v===b) || (u===a+du && v===b+dv))return true;
    const det=x*dv-z*du;
    if(det===0)continue;
    const t=((u-a)*dv-(v-b)*du)/det;
    if(t<0 || t>1)continue;
    const s=((v-b)*x-(u-a)*z)/det;
    if(s>=0 && s<=1)return true;
  }
  return false;
}

// A point on a shared edge has the same line to an impact from either
// triangle. For diagonal paths check the intermediate cell actually crossed.
// A corner alone never licenses a jump between disconnected deposits.
export function landingCoverage(surface,cell) {
  const loaded=n=>n?.thickness>0 && Math.abs(n.y-cell.y)<=.8*surface.pitch;
  const supported=n=>loaded(n) && !n.mark && n.contour;
  if(!supported(cell))return null;
  const local=outline(cell), lobes=[], transitions=[];
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    const other=surface.neighbors(cell.i+i,cell.j+j);
    if(!loaded(other) || !other.contour)continue;
    // Let the measured taper dominate on narrow ribs and physical cuts.
    const weight=other.mark ? 1 : 1-other.contour.fraction;
    if(weight>1e-8)transitions.push([i,j,weight]);
    if(other.mark)continue;
    const lobe=landingLobe(other,i,j);
    lobe.edges=other===cell ? null : outline(other);
    if(i && j){
      const across=surface.neighbors(cell.i+i,cell.j),along=surface.neighbors(cell.i,cell.j+j);
      // null is a clear sheet, false a missing or cut one. Skip path
      // selection entirely in the common case of two clear sheets.
      const sideX=supported(across) ? outline(across) : false;
      const sideZ=supported(along) ? outline(along) : false;
      if(sideX===false && sideZ===false)continue;
      if(sideX!==null || sideZ!==null)
        lobe.corner={u:i>0 ? 1 : 0,v:j>0 ? 1 : 0,across:sideX,along:sideZ};
    }
    lobes.push(lobe);
  }
  return (u,v,depth)=>{
    if(depth>=opaqueDepth)return 255;
    let dust=0;
    for(const lobe of lobes){
      const du=u-lobe.u,dv=v-lobe.v;
      const q=du*du*lobe.xx+du*dv*lobe.xz+dv*dv*lobe.zz;
      if(q>=1)continue;
      // Softening the footprint can put its centre across a bore.
      // Trace the support path to the retained mean, including at corners.
      const x=u-lobe.hitU,z=v-lobe.hitV;
      if(local && crosses(local,cell.i+u,cell.j+v,x,z))continue;
      if(lobe.edges && crosses(lobe.edges,cell.i+u,cell.j+v,x,z))continue;
      const corner=lobe.corner;
      if(corner && (u!==corner.u || v!==corner.v)){
        const tx=(u-corner.u)/x,tz=(v-corner.v)/z;
        if(tx===tz && (corner.across===false || corner.along===false))continue;
        const via=tx<tz ? corner.across : corner.along;
        if(via===false || (via && crosses(via,cell.i+u,cell.j+v,x,z)))continue;
      }
      dust+=lobe.depth*(1-q);
    }
    // Return to local depth as the loose dust becomes a continuous bed.
    let fill=Math.max(0,(depth/opaqueDepth-.6)/.4);
    for(const [i,j,weight] of transitions){
      const dx=i<0 ? u : i>0 ? 1-u : 0;
      const dz=j<0 ? v : j>0 ? 1-v : 0;
      fill=Math.max(fill,weight*(1-2*Math.max(dx,dz)));
    }
    return depthCoverage(dust+(depth-dust)*fill);
  };
}

// Smooth a stair-stepped outline over one cell in each axis. At an isolated
// deposit or a narrow cleared track the actual centre remains an extra sample.
export function footprintCoverage(raw, stride, index) {
  const left = raw[index - 1], right = raw[index + 1];
  const front = raw[index - stride], back = raw[index + stride];
  const center = raw[index];
  const diagonal = raw[index - stride - 1] + raw[index - stride + 1]
    + raw[index + stride - 1] + raw[index + stride + 1];
  return Math.round((4 * center + 2 * (left + right + front + back) + diagonal) / 16);
}

export function applyDepositFringe(material) {
  const {attribute,positionLocal,Fn,If,bool,float,smoothstep,fwidth,mx_noise_float} = TSL;
  const data = attribute('ashCoverage','vec4');
  // Resolve ties where grains meet the receiver without lifting the surface.
  material.polygonOffset = true;
  material.polygonOffsetUnits = -1;
  material.maskNode = Fn(() => {
    const keep = bool(true).toVar();
    const span = fwidth(positionLocal).length().toVar();
    const floor=data.w.greaterThan((FLOOR_COVERAGE_TAG-.5)/255);
    const raisedEdge=data.w.greaterThan(0).and(floor.not());
    If(data.x.lessThan(.999).or(raisedEdge), () => {
      const cover = data.x.toVar();
      If(floor, () => {
        // The blurred outline describes grains at the plate. Where the
        // reconstructed flank still has depth, it also covers the receiver.
        const t=positionLocal.y.sub(floorDepthBias).div(opaqueDepth).clamp(0,1);
        cover.assign(cover.max(t.mul(float(2).sub(t))));
      });
      If(raisedEdge, () => {
        // A coating ends inside its last supported cell. Fillet exposed
        // corners in the fragment; two adjacent deposits share an open edge.
        const flags = data.w.mul(255).round().toUint();
        const side = (bit, distance) => flags.bitAnd(bit).notEqual(0).select(distance,1);
        const x = side(1,data.y).min(side(2,data.y.oneMinus()));
        const z = side(4,data.z).min(side(8,data.z.oneMinus()));
        const inset = TSL.vec2(.46).sub(TSL.vec2(x,z)).max(0).length();
        const clearance = float(.46).sub(inset);
        // In an L bend the diagonally opposite empty cell also owns an
        // exposed corner. Its distance agrees with the two incident sides.
        const east=data.y.greaterThan(.5), north=data.z.greaterThan(.5);
        const quadrant=north.select(east.select(128,64),east.select(32,16)).toUint();
        const cornerDistance=TSL.vec2(.5).sub(data.yz.sub(.5).abs()).length();
        cover.mulAssign(smoothstep(0,.30,clearance.min(side(quadrant,cornerDistance))));
      });
      // Clumps set the lobes of the rim. Individual grains open small gaps.
      // Both bands are anchored to the support and filtered by pixel width.
      const clumps = mx_noise_float(positionLocal.mul(61)).mul(.43)
        .mul(smoothstep(.004,.020,span).oneMinus());
      const grains = mx_noise_float(positionLocal.mul(510)).mul(.65)
        .mul(smoothstep(.0007,.003,span).oneMinus());
      const resolved = float(.49).add(clumps).add(grains).clamp(.06,.94);
      // Once the grains are subpixel, distribute their mean coverage over
      // pixels. A constant cutoff here would erase a whole thin coat at once.
      const subpixel = TSL.interleavedGradientNoise(TSL.screenCoordinate.xy);
      const threshold = TSL.mix(resolved,subpixel,smoothstep(.003,.018,span));
      keep.assign(cover.greaterThan(threshold));
    });
    return keep;
  })();
  return material;
}
