// A partial cell can be missing metal far from a landing. Test only the
// actual clipped outline crossed by a lobe, cached with the static chart.
const outlines=new WeakMap();
function outline(cell) {
  const contour=cell.contour;
  if(!contour || contour.fraction>=1-1e-8)return null;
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

// Online, volume-weighted central moments in cell widths.
function include(m,u,v,share){
  const x=m.offsetU??0,z=m.offsetV??0,du=u-x,dv=v-z;
  m.offsetU=x+share*du;
  m.offsetV=z+share*dv;
  m.covUU=(1-share)*((m.covUU??0)+share*du*du);
  m.covUV=(1-share)*((m.covUV??0)+share*du*dv);
  m.covVV=(1-share)*((m.covVV??0)+share*dv*dv);
}

// Keep the ordinary cell summary for the silhouette. Only split landing
// history when averaging a hit with the old centre would cross missing
// metal. Fractions survive a well-mixed cut without rewriting the groups.
export function rememberLanding(cell,u,v,layer,cut){
  const share=layer/(cell.thickness+layer);
  const edges=cell.thickness>0 && cell.contour && outline(cell);
  if(edges){
    const x=cell.i+.5+u,z=cell.j+.5+v;
    const reachable=m=>(u===m.offsetU && v===m.offsetV) ||
      !crosses(edges,x,z,u-m.offsetU,v-m.offsetV);
    if(!cell.banks && !reachable(cell)){
      const {offsetU,offsetV,covUU,covUV,covVV}=cell;
      cell.banks=[{offsetU,offsetV,covUU,covUV,covVV,fraction:1}];
    }
    if(cell.banks){
      let target=cell.banks.find(reachable);
      if(!target){
        target={fraction:0};cell.banks.push(target);
        if(cut>0)(cell.mark.newBanks??=new Set()).add(target);
      }
      // Fractions partition the pre-cut surface. A bank first occupied
      // after the press can neither inherit nor refill that old cavity.
      let growth=layer;
      if(cut>0){
        if(cell.mark.newBanks?.has(target)){
          cell.mark.imprint.referenceThickness+=layer;
          cell.mark.elevation+=layer;
          cell.mark.bottom+=layer;
        }else growth=Math.max(0,layer-cut);
      }
      include(target,u,v,layer/(target.fraction*cell.thickness+layer));
      const added=growth/(cell.thickness+cut+growth);
      for(const bank of cell.banks)bank.fraction*=1-added;
      target.fraction+=added;
    }
  }
  include(cell,u,v,share);
}

export const opaqueDepth=.003;
export function coverageFraction(depth) {
  const t=Math.max(0,Math.min(1,depth/opaqueDepth));
  return t*(2-t);
}

// A single hit starts round. Add the measured spread to the squared
// radius, then invert the 2x2 matrix once for the whole footprint. Keep
// the longest radius within one pitch, the reach of the dirty stencil.
function landingLobe(cell,di,dj,depth,edges,corner) {
  // Continue growing beyond a first opaque centre. The shoulder approaches
  // one pitch gradually, leaving room for the measured axis of spread.
  const t=depth/opaqueDepth;
  const radius2=.14+.14*Math.min(1,t)+.54*Math.max(0,(t-1)/(t+1));
  const spread=Math.min(2.7,(1-radius2)/(cell.covUU+cell.covVV || 1e-12));
  const a=radius2+spread*cell.covUU, b=spread*cell.covUV, c=radius2+spread*cell.covVV;
  const det=a*c-b*b;
  return {u:di+.5+.6*cell.offsetU,v:dj+.5+.6*cell.offsetV,
    hitU:di+.5+cell.offsetU,hitV:dj+.5+cell.offsetV,
    centreU:di+.5,centreV:dj+.5,radius2,
    xx:c/det,xz:-2*b/det,zz:a/det,depth,edges,corner};
}

// A point on a shared edge has the same line to an impact from either
// triangle. For diagonal paths check the intermediate cell actually crossed.
// A corner alone never licenses a jump between disconnected deposits.
export function landingProfile(neighbors,pitch,cell,envelopeDepth,repose) {
  const loaded=n=>n?.thickness>0 && Math.abs(n.y-cell.y)<=.8*pitch;
  const supported=n=>loaded(n) && n.contour!==undefined;
  if(!supported(cell))return null;
  const local=outline(cell), lobes=[];
  let nearCut=Boolean(local);
  // Only a real perimeter tapers to metal. An internal edge can carry
  // a joined ridge even when both ends of the edge are exposed.
  const wet=(i,j)=>supported(neighbors(cell.i+i,cell.j+j));
  const west=wet(-1,0),east=wet(1,0),south=wet(0,-1),north=wet(0,1);
  for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
    const other=neighbors(cell.i+i,cell.j+j);
    if(!loaded(other) || other.contour===undefined)continue;
    // A cut clips the reconstructed surface. Its untouched samples must
    // retain the same pre-cut lobes, even on a grazing press.
    const depth=envelopeDepth(other);
    const edges=other===cell ? null : outline(other);
    if(edges)nearCut=true;
    let corner=null;
    if(i && j){
      const across=neighbors(cell.i+i,cell.j),along=neighbors(cell.i,cell.j+j);
      // null is a clear sheet, false a missing one. Skip path
      // selection entirely in the common case of two clear sheets.
      const sideX=supported(across) ? outline(across) : false;
      const sideZ=supported(along) ? outline(along) : false;
      if(sideX===false && sideZ===false)continue;
      if(sideX!==null || sideZ!==null)
        corner={u:i>0 ? 1 : 0,v:j>0 ? 1 : 0,across:sideX,along:sideZ};
    }
    if(other.banks){
      for(const bank of other.banks)
        lobes.push(landingLobe(bank,i,j,depth*bank.fraction,edges,corner));
    }else lobes.push(landingLobe(other,i,j,depth,edges,corner));
  }
  function margin(u,v){
    if(u===0 && !west || u===1 && !east || v===0 && !south || v===1 && !north)return true;
    return (u===0 || u===1) && (v===0 || v===1) && !wet(2*u-1,2*v-1);
  }
  // At a real cut, bound the rise by the run back to the closest rim.
  // Both copies of a seam use the incident contours. Most samples are
  // on an unbroken sheet and need no distance query.
  function rimLimit(u,v){
    let best=Infinity;
    function visit(edges){
      if(!edges)return;
      for(const [a,b,du,dv] of edges){
        const x=cell.i+u-a,z=cell.j+v-b;
        const t=Math.max(0,Math.min(1,(x*du+z*dv)/(du*du+dv*dv)));
        const dx=x-du*t,dz=z-dv*t;
        best=Math.min(best,dx*dx+dz*dz);
      }
    }
    visit(local);
    const i=u===0 ? -1 : u===1 ? 1 : 0,j=v===0 ? -1 : v===1 ? 1 : 0;
    if(i)visit(outline(neighbors(cell.i+i,cell.j)));
    if(j)visit(outline(neighbors(cell.i,cell.j+j)));
    if(i && j)visit(outline(neighbors(cell.i+i,cell.j+j)));
    return Math.sqrt(best)*repose*pitch;
  }
  function depthAt(u,v){
    let dust=0,overlap=0;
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
        // For travel exactly along a seam, start on the landing's
        // side of that axis. Both copies then trace the same metal.
        const tx=x===0 ? 0 : (u-corner.u)/x,tz=z===0 ? 0 : (v-corner.v)/z;
        if(tx===tz && (corner.across===false || corner.along===false))continue;
        const via=tx<tz ? corner.across : corner.along;
        if(via===false || (via && crosses(via,cell.i+u,cell.j+v,x,z)))continue;
      }
      // Divide out the overlap of a uniform bed with centred landings.
      // Actual off-centre hits can still build a ridge along the seam.
      dust+=lobe.depth*(1-q);
      const a=u-lobe.centreU,b=v-lobe.centreV;
      overlap+=Math.max(0,1-Math.max(q,(a*a+b*b)/lobe.radius2));
    }
    return dust/Math.max(1,overlap);
  }
  return {depthAt,margin,rimLimit:nearCut ? rimLimit : null};
}
