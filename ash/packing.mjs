// Bulk + closed is material amount at loose reference density. Compression
// reduces bulk while conserving that amount. Ejecta carry the mixture at the
// instant it leaves, so compressing then scooping differs from scooping first.
export function partitionCut(bulk,cut,ratio,poreFraction,rate) {
  const limit=poreFraction/(1-poreFraction);
  if (!cut || !rate || ratio>=limit) return {collapsed:0,carried:ratio*cut};
  const room=bulk*Math.max(0,poreFraction-(1-poreFraction)*ratio);
  if (rate===1) {
    const collapsed=Math.min(cut,room);
    return {collapsed,carried:(cut-collapsed)*limit};
  }

  // At each increment dx of intrusion, rate*dx compacts the bed and the
  // remainder leaves at its current density. Thus d(log(1+ratio)) =
  // -rate*d(log(bulk)). Integrate once up to saturation, then eject at limit.
  const untilFull=-bulk*Math.expm1(Math.log1p((ratio-limit)/(1+limit))/rate);
  const collapsed=rate*Math.min(cut,untilFull);
  const left=bulk-cut;
  const gainedRatio=cut>=untilFull ? limit-ratio
    : (1+ratio)*Math.expm1(-rate*Math.log1p(-cut/bulk));
  const carried=Math.max(0,ratio*cut+collapsed-left*gainedRatio);
  return {collapsed,carried};
}

// Determine the loading rate at a fixed receiver location on the stroke line.
// Cutting close to bare support lifts the material with little kneading.
// Extending a straight stroke through more input events preserves this rate.
export function strokePackingRate(from,to,soleOffsetAt=null) {
  const dx=to[0]-from[0],dy=to[1]-from[1],dz=to[2]-from[2];
  const span=Math.hypot(dx,dz), down=Math.max(0,-dy);
  if (!span && dy) return ()=>Number(down>0);
  const normal=span ? down/(down+span) : 0;
  const rise=span ? dy/(span*span) : 0;
  return (x,z,base,pitch)=>{
    const sole=soleOffsetAt ? soleOffsetAt(x,z) : 0;
    const clearance=from[1]+sole+((x-from[0])*dx+(z-from[2])*dz)*rise-base;
    const brush=Math.max(0,Math.min(1,clearance/pitch))*.25;
    return normal+(1-normal)*brush;
  };
}
