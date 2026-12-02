// Four samples per side retain a cut narrower than one bulk ash cell.
// Relief is relative to mean thickness; it carries no additional bulk mass.
export const imprintSide = 4;
const depths=new Float64Array(imprintSide**2), worked=new Uint8Array(imprintSide**2);
export function pressCell(sweep,x,z,pitch,base,thickness,previous) {
  const n=imprintSide, count=n*n, old=previous?.imprint;
  let contact=false, removed=0;
  if (sweep.maxY<base || sweep.minY>base+thickness+(old?.peak ?? 0)+1e-8) return null;
  const exposure=previous?.strength ?? 0;
  // If a later erosion thinned this cell, keep the reconstructed floor nonnegative.
  const gain=old ? Math.min(exposure,old.depression>0 ? thickness/old.depression : 1) : 0;
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    const k=j*n+i;
    const depth=thickness+(old ? old.relief[k]*gain : 0);
    const bottom=sweep.height(x+((i+.5)/n-.5)*pitch,z+((j+.5)/n-.5)*pitch)-base;
    const touches=bottom<=depth+1e-8;
    contact ||= touches;
    const excess=depth-Math.max(0,bottom);
    const cut=excess>1e-8 ? excess : 0;
    removed+=cut;
    depths[k]=depth-cut;
    worked[k]=touches ? 255 : old ? Math.round(old.worked[k]*exposure) : 0;
  }
  if (!contact) return null;
  const mean=Math.max(0,thickness-removed/count);
  let depression=0,peak=0;
  for (let k=0;k<count;k++) {depths[k]-=mean; depression=Math.max(depression,-depths[k]); peak=Math.max(peak,depths[k]);}
  return {mean,removed:removed/count,imprint:{relief:Float32Array.from(depths),worked:worked.slice(),depression,peak}};
}
