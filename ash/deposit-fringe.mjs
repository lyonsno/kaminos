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
    xx:c/det,xz:-2*b/det,zz:a/det,depth:cell.thickness};
}

// Only pool light on contiguous, loaded, intact sheets. Narrow lips
// and tool cuts already carry an explicit taper in their measured faces.
export function landingCoverage(surface,cell) {
  const loaded=n=>n?.thickness>0 && Math.abs(n.y-cell.y)<=.8*surface.pitch;
  const intact=n=>loaded(n) && !n.mark && n.contour?.fraction>=1-1e-8;
  if(!intact(cell))return null;
  const lobes=[landingLobe(cell,0,0)], transitions=[];
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    if(!i && !j)continue;
    const other=surface.neighbors(cell.i+i,cell.j+j);
    if(!intact(other)){
      // The clipped or pressed side already draws its measured depth.
      // Approach that same law from this side, including at corners.
      if(loaded(other) && other.contour)transitions.push([i,j]);
      continue;
    }
    if(i && j && (!intact(surface.neighbors(cell.i+i,cell.j)) ||
                  !intact(surface.neighbors(cell.i,cell.j+j))))continue;
    lobes.push(landingLobe(other,i,j));
  }
  return (u,v,depth)=>{
    if(depth>=opaqueDepth)return 255;
    let dust=0;
    for(const lobe of lobes){
      const x=u-lobe.u,z=v-lobe.v;
      const q=x*x*lobe.xx+x*z*lobe.xz+z*z*lobe.zz;
      if(q<1)dust+=lobe.depth*(1-q);
    }
    // As the loose dust disappears into a continuous bed, let the
    // actual local depth take over. Keep mass and tool height unchanged.
    let fill=Math.max(0,(depth/opaqueDepth-.6)/.4);
    for(const [i,j] of transitions){
      const dx=i<0 ? u : i>0 ? 1-u : 0;
      const dz=j<0 ? v : j>0 ? 1-v : 0;
      fill=Math.max(fill,1-2*Math.max(dx,dz));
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
