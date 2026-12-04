// The 4 × 4 samples retain tooth-width cuts inside one bulk ash cell.
// Their mean is carried by the bulk solver. Relief adds no mass.
import {skinSide} from './mesh-contact-contour.mjs';
const clearFloorSkin={mask:new Uint16Array(skinSide**2),strength:new Uint8Array(skinSide**2),cut:new Float32Array(skinSide**2)};
export const imprintSide = 4;
const depths = new Float64Array(imprintSide ** 2);
const worked = new Uint8Array(depths.length);

export function triangleHeight(corners,u,v) {
  return u+v<=1
    ? (1-u-v)*corners[0]+u*corners[1]+v*corners[2]
    : (u+v-1)*corners[3]+(1-v)*corners[1]+(1-u)*corners[2];
}

export function remainingCeiling(mark,thickness,k) {
  const imprint=mark?.imprint;
  return mark?.strength>0 && imprint?.ceilings
    ? imprint.ceilings[k]+thickness-imprint.referenceThickness : Infinity;
}

// Apply one retained thickness fraction to both triangles of a marked
// subsample. The cut follows the support slope, including between probes.
export function coatingFraction(quad,k,ceiling) {
  if (ceiling===Infinity) return 1;
  const u=(k%imprintSide+.5)/imprintSide, v=(Math.floor(k/imprintSide)+.5)/imprintSide;
  const base=triangleHeight(quad.bare,u,v), top=coatingTop(quad,u,v);
  return top>base ? Math.max(0,Math.min(1,(ceiling-base)/(top-base))) : 0;
}

function coatingTop(quad,u,v) {
  const top=triangleHeight(quad.top,u,v);
  return quad.crown ? top+quad.crown*(1-2*Math.max(Math.abs(u-.5),Math.abs(v-.5))) : top;
}

// A worked crown may peak between the contact probes. Limit the remaining
// thickness against the support plane through each probe, even at that peak.
export function pressedCrownDepth(quad,k,ceiling) {
  if (!quad.crown || ceiling===Infinity) return Infinity;
  const u=(k%imprintSide+.5)/imprintSide, v=(Math.floor(k/imprintSide)+.5)/imprintSide;
  return Math.max(0,ceiling-triangleHeight(quad.bare,u,v));
}

export function coatingHeight(quad,u,v,fraction,maxDepth=Infinity) {
  const top=coatingTop(quad,u,v);
  if (fraction===1 && maxDepth===Infinity) return top;
  const base=triangleHeight(quad.bare,u,v);
  return base+Math.min(maxDepth,(top-base)*fraction);
}

export function pressCell(sweep,x,z,pitch,base,thickness,previous,quad=null,detailFloor=true) {
  const n=imprintSide, count=n*n, old=previous?.imprint;
  const low=quad ? Math.min(...quad.bare) : base;
  const high=quad ? Math.max(...quad.top,coatingTop(quad,.5,.5)) : base+thickness+(old?.peak ?? 0);
  if (sweep.maxY<low || sweep.minY>high+1e-8) return null;
  let contact=false, removed=0, cutTop=-Infinity, shear=null;
  const slip={dx:0,dz:0,keep:1,weight:0};
  const exposure=previous?.strength ?? 0;
  const gain=old ? Math.min(exposure,old.depression>0 ? thickness/old.depression : 1) : 0;
  // A raised receiver shares its four vertices with neighboring cells. Keep
  // each touched sample's cut elevation until more ash covers the mark.
  const ceilings=quad ? new Float64Array(count).fill(Infinity) : null;
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    const k=j*n+i, u=(i+.5)/n, v=(j+.5)/n;
    const depth=Math.max(0,thickness+(old ? old.relief[k]*gain : 0));
    const localBase=quad ? triangleHeight(quad.bare,u,v) : base;
    let top=localBase+depth;
    if (quad) {
      ceilings[k]=remainingCeiling(previous,thickness,k);
      top=coatingHeight(quad,u,v,coatingFraction(quad,k,ceilings[k]),pressedCrownDepth(quad,k,ceilings[k]));
    }
    slip.keep=1; slip.weight=0;
    const bottom=sweep.maxY<localBase ? Infinity : sweep.height(x+(u-.5)*pitch,z+(v-.5)*pitch,slip,top);
    const touches=bottom<=top+1e-8;
    contact ||= touches;
    const excess=top-Math.max(localBase,bottom);
    // The tapered top describes the visible proportion of a raised column.
    // Clearing it to bare support must debit all material held by that probe.
    const cut=excess>1e-8
      ? (quad ? depth*Math.min(1,excess/(top-localBase)) : Math.min(depth,excess)) : 0;
    if (depth-cut>1e-8 && (slip.weight>0 || old?.shear)) {
      // Two doubled-angle moments carry both axial direction and strength.
      // Crossing work blends by rubbing distance; fresh excavation erases
      // the previous working skin while a resting press adds no direction.
      const carry=slip.keep*exposure;
      const distance2=slip.dx*slip.dx+slip.dz*slip.dz;
      const gain=distance2>0 ? slip.weight/distance2 : 0;
      const a=(old?.shear?.[2*k]??0)*carry+gain*(slip.dx**2-slip.dz**2);
      const b=(old?.shear?.[2*k+1]??0)*carry+gain*2*slip.dx*slip.dz;
      if (a!==0 || b!==0) {
        shear??=new Float32Array(2*count);
        shear[2*k]=a;shear[2*k+1]=b;
      }
    }
    if (ceilings && touches) ceilings[k]=Math.min(ceilings[k],Math.max(localBase,bottom));
    if (cut>0) cutTop=Math.max(cutTop,top);
    removed+=cut;
    depths[k]=depth-cut;
    worked[k]=touches ? 255 : old ? Math.round(old.worked[k]*exposure) : 0;
  }
  const detailed=detailFloor && !quad && sweep.floorSkin;
  let skin=detailed && detailed(x,z,pitch,thickness,old,exposure,gain);
  if (!contact && !skin) return null;
  if(detailed && !skin){
    skin=old?.skin??clearFloorSkin;
    if(exposure<1 && old?.skin) skin={...skin,strength:Uint8Array.from(skin.strength,v=>Math.round(v*exposure))};
  }
  const mean=Math.max(0,thickness-removed/count);
  let depression=0,peak=0;
  for (let k=0;k<count;k++) {
    depths[k]-=mean;
    depression=Math.max(depression,-depths[k]);
    peak=Math.max(peak,depths[k]);
  }
  const imprint={relief:Float32Array.from(depths),worked:worked.slice(),depression,peak};
  if (skin) imprint.skin=skin;
  if (shear) imprint.shear=shear;
  if (ceilings) Object.assign(imprint,{ceilings,referenceThickness:mean});
  return {mean,removed:removed/count,cutTop,imprint};
}
