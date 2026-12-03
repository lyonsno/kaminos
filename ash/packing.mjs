// All amounts may be depths or volumes, provided the caller uses one unit.
// Bulk is the occupied volume. Bulk + closed is the conserved amount measured
// at loose reference density. A free packet keeps its packing until contact.
export function partitionCut(bulk,cut,closedRatio,poreFraction,normalShare) {
  const room=bulk*Math.max(0,poreFraction-(1-poreFraction)*closedRatio);
  const normal=Math.min(cut,room);
  // A shallow drag kneads some ash into the bed. A full-depth sideways lift
  // picks it up intact. Interpolate on the direction of the stroke.
  const lateral=Math.min(.25*cut,room*Math.max(0,1-cut/bulk));
  const collapsed=normalShare*normal+(1-normalShare)*lateral;
  const ejected=cut-collapsed;
  const carried=ejected>0 ? ejected*(bulk*closedRatio+collapsed)/(bulk-collapsed) : 0;
  return {collapsed,carried};
}

export function pressDirection(from,to) {
  const down=Math.max(0,from[1]-to[1]);
  return down>0 ? down/(down+Math.hypot(to[0]-from[0],to[2]-from[2])) : 0;
}
