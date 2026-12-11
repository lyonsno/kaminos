// Optical coverage of a support-local deposit, sampled by every material that
// draws it. Keep thickness and the contact solver in their original units.
import {TSL} from '../lib/three.webgpu.js';

export function depthCoverage(depth) {
  const t = Math.max(0, Math.min(1, depth / .003));
  return Math.round(255 * t * (2 - t));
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
    If(data.x.lessThan(.999).or(data.w.greaterThan(0)), () => {
      const cover = data.x.toVar();
      If(data.w.greaterThan(0), () => {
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
