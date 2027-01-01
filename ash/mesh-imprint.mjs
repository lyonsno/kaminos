// The 4 × 4 samples retain tooth-width cuts inside one bulk ash cell.
// Their mean is carried by the bulk solver. Relief adds no mass.
import {contourSubcell,contourVolume} from './receiver-contour.mjs';
import {skinSide} from './mesh-contact-contour.mjs';
import {cutFootprint} from './scrape-transfer.mjs';
import {pressWork} from './floor-work.mjs';
import {imprintSide,cutAtHeight,remainingCeiling,coatingCorners,coatingTriangles,meanCoating} from './coating-contact.mjs';
const clearFloorSkin={mask:new Uint16Array(skinSide**2),strength:new Uint8Array(skinSide**2),cut:new Float32Array(skinSide**2)};
const depths = new Float64Array(imprintSide ** 2);
const cuts=new Float64Array(depths.length);
const worked = new Uint8Array(depths.length);
const retained = new Float64Array(depths.length);
const fresh = new Float64Array(depths.length*3);
const rubbed = new Float64Array(depths.length);
const contactMask = new Uint16Array(skinSide**2);
const travelScratch={doses:new Float64Array(16*skinSide**2),mean:new Float64Array(skinSide**2),intervals:[]};

export function pressCell(sweep,x,z,pitch,base,thickness,previous,quad=null,detailFloor=true,partition,packingRate) {
  const n=imprintSide, count=n*n, old=previous?.imprint;
  const low=quad?.faces ? Math.min(...quad.faces.flat().map(p=>p.base)) : quad ? Math.min(...quad.bare) : base;
  const high=quad ? quad.highestTop : base+thickness+(old?.peak ?? 0);
  if (sweep.maxY<low || sweep.minY>high+1e-8) return null;
  let contact=false, cutMask=0, removed=0, cutTop=-Infinity, shear=null;
  const slip={dx:0,dz:0,keep:1,weight:0,work:0};
  const exposure=previous?.strength??0;
  const floor=detailFloor && !quad;
  const gain=old ? Math.min(exposure,old.depression>0 ? thickness/old.depression : 1) : 0;
  // A raised receiver shares its four vertices with neighboring cells. Keep
  // each touched sample's cut elevation until more ash covers the mark.
  const ceilings=quad ? new Float64Array(count).fill(Infinity) : null;
  let refilledCuts;
  let representedDepth=0,loading=0;
  const rates=packingRate && quad?.faces ? new Float64Array(count) : null;
  for (let j=0;j<n;j++) for (let i=0;i<n;i++) {
    const k=j*n+i, u=(i+.5)/n, v=(j+.5)/n;
    let depth=Math.max(0,thickness+(old ? old.relief[k]*gain : 0));
    let top=base+depth, cut=0, touches;
    slip.keep=1; slip.weight=0; slip.work=0;
    const sx=x+(u-.5)*pitch, sz=z+(v-.5)*pitch;
    if (quad) {
      const prior=remainingCeiling(previous,thickness,k);
      let ceiling=prior;
      const points=quad.faces ? null : coatingCorners(quad,i,j), triangles=coatingTriangles(i,j);
      const extent=Array.isArray(prior) ? {peak:-Infinity} : null;
      const facets=quad.faces && contourSubcell(quad.faces,i,j,n);
      const stock=facets && contourVolume(facets,prior,n);
      depth=stock ? stock.depth : meanCoating(points,triangles,prior,extent);
      representedDepth+=depth;
      top=stock ? stock.peak : extent ? extent.peak : Math.min(prior,Math.max(...points.map(p=>p.top)));
      const bottom=sweep.maxY<(stock ? stock.low : Math.min(...points.map(p=>p.base))) ? Infinity : sweep.height(sx,sz,slip,top);
      touches=depth>0 && bottom<=top+1e-8;
      if (touches && (Array.isArray(prior) || bottom<prior)) {
        const clipped=cutAtHeight(prior,bottom,facets);
        const left=facets ? contourVolume(facets,clipped,n).depth : meanCoating(points,triangles,clipped);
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
    if(floor){
      cuts[k]=cut;
      const remains=depth-cut>1e-8;
      retained[k]=remains ? slip.keep : 0;
      rubbed[k]=remains ? slip.work : 0;
      fresh[3*k]=fresh[3*k+1]=fresh[3*k+2]=0;
      if(!sweep.floorSkin){
        // A sampled sole supplies only the footprint of a physical probe.
        const step=skinSide/n, start=(j*skinSide+i)*step;
        for(let row=start;row<start+step*skinSide;row+=skinSide)
          contactMask.fill(touches ? 0xffff : 0,row,row+step);
      }
    }
    if (depth-cut>1e-8 && (slip.weight>0 || old?.shear)) {
      // Two doubled-angle moments carry both axial direction and strength.
      // Crossing work blends by rubbing distance; fresh excavation erases
      // the previous working skin while a resting press adds no direction.
      const carry=slip.keep*exposure;
      const distance2=slip.dx*slip.dx+slip.dz*slip.dz;
      const gain=distance2>0 ? slip.weight/distance2 : 0;
      const mx=gain*(slip.dx**2-slip.dz**2),mz=gain*2*slip.dx*slip.dz;
      if(floor){
        fresh[3*k]=slip.weight;
        fresh[3*k+1]=mx;
        fresh[3*k+2]=mz;
      }
      const a=(old?.shear?.[2*k]??0)*carry+mx;
      const b=(old?.shear?.[2*k+1]??0)*carry+mz;
      if (a!==0 || b!==0) {
        shear??=new Float32Array(2*count);
        shear[2*k]=a;shear[2*k+1]=b;
      }
    }
    if (cut>0) {
      // A bridge above a gap applies no load. Weight each intersected
      // part of the sole by the volume it actually cuts.
      if(packingRate){
        const rate=packingRate(sx,sz,base,pitch);
        loading+=rate*cut;
        if(rates)rates[k]=rate;
      }
      cutTop=Math.max(cutTop,top);
      cutMask|=1<<k;
    }
    removed+=cut;
    depths[k]=depth-cut;
    worked[k]=touches ? 255 : old ? Math.round(old.worked[k]*exposure) : 0;
  }
  const detailed=floor && sweep.floorSkin;
  if(detailed)contactMask.fill(0);
  const travel=detailed && !removed && sweep.level ? Object.assign(travelScratch,sweep.level) : null;
  if(travel)travel.mean.fill(0);
  let skin=detailed && detailed(x,z,pitch,thickness,old,exposure,gain,contactMask,previous,travel);
  if (!contact && !skin) return null;
  if(floor && !skin)skin=old?.skin??clearFloorSkin;
  // The tapered display shell represents all the bulk held by the cell.
  // Debit the fraction actually intersected, including between probe centres.
  const rate=removed ? Math.min(1,loading/removed) : 0;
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
  const surface=skin ? pressWork(previous?.surface,previous?.cover??mean,contactMask,skinSide,n,retained,fresh,travel) : null;
  if (shear) imprint.shear=shear;
  if (refilledCuts) imprint.refilledCuts=refilledCuts;
  if (ceilings) Object.assign(imprint,{ceilings,referenceThickness:mean,
    envelopeOffset:Math.max(0,quad.envelope-mean)});
  const split=floor && removed>0 ? partition?.(removed/count*(pitch*pitch),rate)??{removed:1,material:1}
    : {removed:0,material:0};
  const footprint=floor ? cutFootprint(cuts,x,z,previous,contactMask,depths,mean,rubbed,surface,split,travel) : undefined;
  return {mean,removed:removed/count,rate,rates,cutTop,imprint,cutMask,surface,footprint};
}
