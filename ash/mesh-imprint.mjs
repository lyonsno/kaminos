// The 4 × 4 samples retain tooth-width cuts inside one bulk ash cell.
// Their mean is carried by the bulk solver. Relief adds no mass.
import {skinSide,coveredFraction} from './mesh-contact-contour.mjs';
import {printExposure} from './floor-surface-history.mjs';
import {imprintSide,cutAtHeight,remainingCeiling,coatingCorners,coatingTriangles,meanCoating} from './coating-contact.mjs';
const clearFloorSkin={mask:new Uint16Array(skinSide**2),strength:new Uint8Array(skinSide**2),cut:new Float32Array(skinSide**2)};
const depths = new Float64Array(imprintSide ** 2);
const worked = new Uint8Array(depths.length);
const retained = new Float32Array(depths.length);
const contactMask = new Uint16Array(skinSide**2);

export function pressCell(sweep,x,z,pitch,base,thickness,previous,quad=null,detailFloor=true) {
  const n=imprintSide, count=n*n, old=previous?.imprint;
  const low=quad ? Math.min(...quad.bare) : base;
  const high=quad ? quad.highestTop : base+thickness+(old?.peak ?? 0);
  if (sweep.maxY<low || sweep.minY>high+1e-8) return null;
  let contact=false, removed=0, cutTop=-Infinity, shear=null;
  const slip={dx:0,dz:0,keep:1,weight:0};
  const visible=previous?.strength ?? 0;
  const exposure=previous?.printStrength??visible;
  const axis=previous?.direction;
  const hasLip=(previous?.backgroundStrength??visible)>0 && (axis || old?.background);
  const gain=old ? Math.min(exposure,old.depression>0 ? thickness/old.depression : 1) : 0;
  // A raised receiver shares its four vertices with neighboring cells. Keep
  // each touched sample's cut elevation until more ash covers the mark.
  const ceilings=quad ? new Float64Array(count).fill(Infinity) : null;
  let refilledCuts;
  let representedDepth=0;
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    const k=j*n+i, u=(i+.5)/n, v=(j+.5)/n;
    let depth=Math.max(0,thickness+(old ? old.relief[k]*gain : 0));
    let top=base+depth, cut=0, touches;
    slip.keep=1; slip.weight=0;
    const sx=x+(u-.5)*pitch, sz=z+(v-.5)*pitch;
    if (quad) {
      const prior=remainingCeiling(previous,thickness,k);
      let ceiling=prior;
      const points=coatingCorners(quad,i,j), triangles=coatingTriangles(i,j);
      const extent=Array.isArray(prior) ? {peak:-Infinity} : null;
      depth=meanCoating(points,triangles,prior,extent);
      representedDepth+=depth;
      top=extent ? extent.peak : Math.min(prior,Math.max(...points.map(p=>p.top)));
      const bottom=sweep.maxY<Math.min(...points.map(p=>p.base)) ? Infinity : sweep.height(sx,sz,slip,top);
      touches=depth>0 && bottom<=top+1e-8;
      if (touches && (Array.isArray(prior) || bottom<prior)) {
        const clipped=cutAtHeight(prior,bottom);
        const left=meanCoating(points,triangles,clipped);
        cut=Math.max(0,depth-left);
        if (cut>1e-15) ceiling=clipped;
        else cut=0;
      }
      if (Array.isArray(ceiling)) {
        refilledCuts??=[];
        refilledCuts[k]=ceiling;
      } else ceilings[k]=ceiling;
    } else {
      const bottom=sweep.height(sx,sz,slip,top);
      touches=bottom<=top+1e-8;
      cut=top-Math.max(base,bottom)>1e-8 ? Math.min(depth,top-Math.max(base,bottom)) : 0;
    }
    contact ||= touches;
    if (hasLip || old?.skin) retained[k]=depth-cut>1e-8 ? slip.keep : 0;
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
    if (cut>0) cutTop=Math.max(cutTop,top);
    removed+=cut;
    depths[k]=depth-cut;
    worked[k]=touches ? 255 : old ? Math.round(old.worked[k]*exposure) : 0;
  }
  const detailed=detailFloor && !quad && sweep.floorSkin;
  const mask=hasLip || old?.skin ? contactMask : null;
  mask?.fill(0);
  let skin=detailed && detailed(x,z,pitch,thickness,old,exposure,gain,mask,previous);
  if (!contact && !skin) return null;
  if(detailed && !skin){
    skin=old?.skin??clearFloorSkin;
    if(old?.skin) skin={...skin,strength:Uint8Array.from(skin.strength,(v,k)=>Math.round(v*printExposure(previous,k)))};
  }
  // The tapered display shell represents all the bulk held by the cell.
  // Debit the fraction actually intersected, including between probe centres.
  const scale=quad && representedDepth>0 ? count*thickness/representedDepth : 1;
  removed=Math.min(count*thickness,removed*scale);
  const mean=Math.max(0,thickness-removed/count);
  let depression=0,peak=0;
  for (let k=0;k<count;k++) {
    depths[k]=depths[k]*scale-mean;
    depression=Math.max(depression,-depths[k]);
    peak=Math.max(peak,depths[k]);
  }
  const imprint={relief:Float32Array.from(depths),worked:worked.slice(),depression,peak};
  if (skin) imprint.skin=skin;
  if (skin && old?.skin) {
    // A new print dates only the samples touched this time. Keep a flat
    // record where the older print would otherwise change age or direction.
    const prior=old.earlier, weight=previous.printWeight??1;
    for(let sk=0;sk<mask.length;sk++) {
      if (!skin.strength[sk]) continue;
      const j=3*sk, local=prior?.[j];
      if (mask[sk] && !local && (old.skin.mask[sk] || !old.shear)) continue;
      const row=Math.floor(sk/skinSide), col=sk%skinSide;
      const probe=Math.floor(row*n/skinSide)*n+Math.floor(col*n/skinSide);
      const k=2*probe, nextX=shear?.[k]??0, nextZ=shear?.[k+1]??0;
      const oldX=old.shear?.[k]??0, oldZ=old.shear?.[k+1]??0;
      let at=mean,sx,sz;
      if (mask[sk]) {
        // Keep the new rub, replacing only the probe's carried term with
        // this sample's own previous direction (zero on virgin ash).
        const keep=retained[probe], gain=local ? keep*printExposure(previous,sk) : 0;
        sx=nextX-keep*exposure*oldX+(gain ? gain*prior[j+1] : 0);
        sz=nextZ-keep*exposure*oldZ+(gain ? gain*prior[j+2] : 0);
      } else {
        at=local || (old.printElevation??previous.elevation??mean);
        sx=weight*(local ? prior[j+1] : oldX);
        sz=weight*(local ? prior[j+2] : oldZ);
        skin.strength[sk]=Math.round(old.skin.strength[sk]*weight);
      }
      if (at>=mean && sx===nextX && sz===nextZ) continue;
      const earlier=imprint.earlier??=new Float32Array(3*mask.length);
      earlier[j]=Math.min(at,mean);
      earlier[j+1]=sx;
      earlier[j+2]=sz;
    }
  }
  if (hasLip) {
    // A disk can touch only part of a physical probe. Only that part
    // loses the old landing direction to excavation or sliding.
    const bg=old?.background;
    const background=new Float32Array(2*contactMask.length);
    for(let j=0;j<skinSide;j++)for(let i=0;i<skinSide;i++){
      const sk=j*skinSide+i, k=Math.floor(j*n/skinSide)*n+Math.floor(i*n/skinSide);
      const coverage=detailed ? coveredFraction(contactMask[sk]) : 1;
      const carry=(previous.uncoveredStrength??visible)*(1-coverage*(1-retained[k]));
      const from=bg?.length===2 ? 0 : 2*sk;
      background[2*sk]=carry*(axis ? axis[0]**2-axis[1]**2 : bg[from]);
      background[2*sk+1]=carry*(axis ? 2*axis[0]*axis[1] : bg[from+1]);
    }
    imprint.background=background;
    imprint.backgroundElevation=Math.min(mean,old?.backgroundElevation??previous.elevation??mean);
  }
  if (shear) imprint.shear=shear;
  if (refilledCuts) imprint.refilledCuts=refilledCuts;
  if (ceilings) Object.assign(imprint,{ceilings,referenceThickness:mean,
    envelopeOffset:Math.max(0,quad.envelope-mean)});
  return {mean,removed:removed/count,cutTop,imprint};
}
