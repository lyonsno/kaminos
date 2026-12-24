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
// metal. The fraction partitions the uncut envelope. Weight measures
// the stock that survived the press, in layer depths on this cell.
export function rememberLanding(cell,u,v,layer,cut){
  const share=layer/(cell.thickness+layer);
  const edges=cell.thickness>0 && cell.contour && outline(cell);
  if(edges){
    const x=cell.i+.5+u,z=cell.j+.5+v;
    const reachable=m=>(u===m.offsetU && v===m.offsetV) ||
      !crosses(edges,x,z,u-m.offsetU,v-m.offsetV);
    if(!cell.banks && !reachable(cell)){
      const {offsetU,offsetV,covUU,covUV,covVV}=cell;
      cell.banks=[{offsetU,offsetV,covUU,covUV,covVV,fraction:1,weight:cell.thickness}];
    }
    if(cell.banks){
      let target=cell.banks.find(reachable);
      if(!target){
        target={fraction:0,weight:0};cell.banks.push(target);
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
      target.weight+=layer;
      include(target,u,v,layer/target.weight);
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
function landingLobe(cell,i,j,depth) {
  // Continue growing beyond a first opaque centre. The shoulder approaches
  // one pitch gradually, leaving room for the measured axis of spread.
  const t=depth/opaqueDepth;
  const radius2=.14+.14*Math.min(1,t)+.54*Math.max(0,(t-1)/(t+1));
  const spread=Math.min(2.7,(1-radius2)/(cell.covUU+cell.covVV || 1e-12));
  const a=radius2+spread*cell.covUU, b=spread*cell.covUV, c=radius2+spread*cell.covVV;
  const det=a*c-b*b;
  return {i,j,u:i+.5+.6*cell.offsetU,v:j+.5+.6*cell.offsetV,
    hitU:i+.5+cell.offsetU,hitV:j+.5+cell.offsetV,
    radius2,xx:c/det,xz:-2*b/det,zz:a/det,depth,
    extentU:Math.sqrt(a),extentV:Math.sqrt(c)};
}

// Cache the ellipses at the cells that own stock. A receiver cell can
// carry the shoulder of an adjacent landing without acquiring any mass.
export function landingSources(neighbors,cell,envelopeDepth){
  const sources=[];
  for(let j=cell.j-1;j<=cell.j+1;j++)for(let i=cell.i-1;i<=cell.i+1;i++){
    const donor=neighbors(i,j);
    if(!donor?.thickness)continue;
    if(!donor.lobes){
      const depth=envelopeDepth(donor);
      donor.lobes=donor.banks ? donor.banks.map(b=>landingLobe(b,i,j,depth*b.fraction))
        : [landingLobe(donor,i,j,depth)];
    }
    for(const l of donor.lobes){
      if(l.u+l.extentU<=cell.i || l.u-l.extentU>=cell.i+1 ||
         l.v+l.extentV<=cell.j || l.v-l.extentV>=cell.j+1)continue;
      sources.push(l);
    }
  }
  return sources;
}

export function landingProfile(neighbors,pitch,cell,sources,repose) {
  const local=outline(cell), lobes=[];
  let nearCut=Boolean(local);
  const sheet=(i,j)=>neighbors(cell.i+i,cell.j+j);
  // Trace each path across the actual metal. A continuous slope can
  // change height by more than a pitch over a diagonal.
  for(const lobe of sources){
    const i=lobe.i-cell.i,j=lobe.j-cell.j;
    const edges=i || j ? outline(sheet(i,j)) : null;
    let corner=null;
    if(i && j){
      const across=sheet(i,0),along=sheet(0,j);
      const sideX=across ? outline(across) : false;
      const sideZ=along ? outline(along) : false;
      if(sideX===false && sideZ===false)continue;
      if(sideX!==null || sideZ!==null)
        corner={u:i>0 ? 1 : 0,v:j>0 ? 1 : 0,across:sideX,along:sideZ};
    }
    lobes.push({lobe,edges,corner});
  }
  for(let j=-1;j<=1 && !nearCut;j++)for(let i=-1;i<=1;i++){
    const n=sheet(i,j);
    if(n && outline(n)){nearCut=true;break;}
  }
  function margin(u,v){
    const i=u===0 ? -1 : u===1 ? 1 : 0,j=v===0 ? -1 : v===1 ? 1 : 0;
    return !sheet(i,0) || !sheet(0,j) || !sheet(i,j);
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
    const U=cell.i+u,V=cell.j+v;
    for(const {lobe,edges,corner} of lobes){
      const du=U-lobe.u,dv=V-lobe.v;
      const q=du*du*lobe.xx+du*dv*lobe.xz+dv*dv*lobe.zz;
      if(q>=1)continue;
      // Softening the footprint can put its centre across a bore.
      // Trace the support path to the retained mean, including at corners.
      const x=U-lobe.hitU,z=V-lobe.hitV;
      if(local && crosses(local,cell.i+u,cell.j+v,x,z))continue;
      if(edges && crosses(edges,U,V,x,z))continue;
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
      const a=U-lobe.i-.5,b=V-lobe.j-.5;
      overlap+=Math.max(0,1-Math.max(q,(a*a+b*b)/lobe.radius2));
    }
    return dust/Math.max(1,overlap);
  }
  // Each intact boundary knot has one owner in receiver coordinates.
  // Only incident cells can reach it, so a donor's one-ring invalidation
  // also releases all the shared samples to which it could contribute.
  return function sample(u,v){
    const edge=u===0 || u===1 || v===0 || v===1;
    const loaded=!edge || !margin(u,v);
    let cache,key;
    if(edge && loaded){
      const owner=sheet(u===1 ? 1 : 0,v===1 ? 1 : 0);
      cache=owner.samples??=new Map();
      key=(u%1)*8+(v%1)*64;
      if(cache.has(key))return cache.get(key);
    }
    const depth=depthAt(u,v);
    const rise=!loaded ? 0 : nearCut && depth ? Math.min(depth,rimLimit(u,v)) : depth;
    const result={rise,coverage:coverageFraction(depth),loaded};
    if(cache)cache.set(key,result);
    return result;
  };
}
