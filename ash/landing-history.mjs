import {distributeLanding} from './landing-regions.mjs';

// A partial cell can be missing metal far from a landing. Test only the
// actual clipped outline crossed by a lobe, cached with the static chart.
const outlines=new WeakMap();
function outline(cell) {
  const contour=cell?.contour;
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

// A slide stops at the first cut in the measured metal. Coordinates
// run forward from a supported starting point, in chart pitches.
export function firstRim(cell,u,v,x,z){
  const edges=outline(cell);
  let first=Infinity;
  if(edges)for(const [a,b,du,dv] of edges){
    const det=x*dv-z*du;
    if(!det)continue;
    const t=((a-u)*dv-(b-v)*du)/det;
    if(t<0 || t>1 || t>=first || (t===0 && det>0))continue;
    const s=((a-u)*z-(b-v)*x)/det;
    if(s>=0 && s<=1)first=t;
  }
  return first;
}

// A direct crossing admits no load. Near a tangent, pinch the shoulder
// smoothly as its path squeezes past a rim vertex. The path has zero
// width at both ends and at most 1/32 pitch halfway along it.
function transmission(edges,u,v,x,z){
  const length2=x*x+z*z;
  let weight=1;
  function graze(dx,dz){
    const along=dx*x+dz*z;
    if(along<=0 || along>=length2)return;
    const t=along/length2,width=.125*t*(1-t);
    const cross=dx*z-dz*x;
    if(cross*cross<length2*width*width){
      const f=Math.abs(cross)/(Math.sqrt(length2)*width);
      weight=Math.min(weight,f*f*(3-2*f));
    }
  }
  for(const [a,b,du,dv] of edges){
    const dx=u-a,dz=v-b;
    if((dx===0 && dz===0) || (u===a+du && v===b+dv))return 0;
    const det=x*dv-z*du;
    if(det!==0){
      const t=(dx*dv-dz*du)/det,s=(dz*x-dx*z)/det;
      if(t>=0 && t<=1 && s>=0 && s<=1)return 0;
    }
    graze(dx,dz);
    graze(dx-du,dz-dv);
  }
  return weight;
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

// Weight is the bank's share of the cell stock. Only the live fraction
// has a moving mean. A cut fixes its surviving shape on the receiver,
// so even the smallest subsequent dose starts its own distribution.
export function rememberLanding(cell,u,v,layer,measured,closed){
  include(cell,u,v,layer/(cell.thickness+layer));
  if(!measured)return;
  const banks=cell.banks??=[];
  function add(region,share,u,v){
    let bank=banks.find(b=>b.region===region);
    if(!bank){
      bank={i:cell.i,j:cell.j,region,weight:0,fixed:0,live:0,liveClosed:0,bedClosed:0};
      banks.push(bank);
    }
    const depth=layer*share;
    bank.live+=depth;
    bank.weight=bank.fixed+bank.live;
    bank.liveClosed+=closed*share;
    if(bank.live===depth){
      bank.offsetU=u;
      bank.offsetV=v;
      bank.covUU=bank.covUV=bank.covVV=0;
    }else include(bank,u,v,depth/bank.live);
  }
  if(outline(cell))distributeLanding(cell,u+.5,v+.5,add);
  else add(0,1,u,v);
}

export const opaqueDepth=.003;
export function coverageFraction(depth) {
  const t=Math.max(0,Math.min(1,depth/opaqueDepth));
  return t*(2-t);
}

// Across a chart boundary the same impact can be owned by either
// cell. Ease out the pull to the cell centre on the crossing axis and
// use the common nominal area there, even if one cell has a distant cut.
function seam(offset){
  const t=Math.max(0,1-32*(.5-Math.abs(offset)));
  return t*t*(3-2*t);
}

// A single hit starts round. Add the measured spread to the squared
// radius, then invert the 2x2 matrix once for the whole footprint. Keep
// the longest radius within one pitch, the reach of the dirty stencil.
function landingLobe(cell,i,j,depth,clipped,fraction) {
  const su=seam(cell.offsetU),sv=seam(cell.offsetV);
  depth*=1-Math.max(su,sv)*(1-fraction);
  // Continue growing beyond a first opaque centre. The shoulder approaches
  // one pitch gradually, leaving room for the measured axis of spread.
  const t=depth/opaqueDepth;
  // On a pressed intact sheet start with the half-diagonal of a chart
  // quadrant. Clipped sheets have finer samples along the actual rim.
  // Their trace must be independent of which old bank holds its stock.
  const trace=cell.bed && !clipped ? Math.max(0,1-t) : 0;
  const radius2=.14+trace*(.125-.14)+.14*Math.min(1,t)+.54*Math.max(0,(t-1)/(t+1));
  const spread=Math.min(2.7,(1-radius2)/(cell.covUU+cell.covVV || 1e-12));
  const a=radius2+spread*cell.covUU, b=spread*cell.covUV, c=radius2+spread*cell.covVV;
  const det=a*c-b*b;
  return {i,j,bank:cell,u:i+.5+(1-.4*(1-trace)*(1-su))*cell.offsetU,
    v:j+.5+(1-.4*(1-trace)*(1-sv))*cell.offsetV,
    hitU:i+(cell.region.anchor?.u??.5+cell.offsetU),
    hitV:j+(cell.region.anchor?.v??.5+cell.offsetV),
    // A thin share at an internal join must tend to zero in the
    // overlap divisor too, or simply appearing can lower the surface.
    overlap:clipped ? coverageFraction(depth) : 1,
    radius2,xx:c/det,xz:-2*b/det,zz:a/det,depth,
    extentU:Math.sqrt(a),extentV:Math.sqrt(c)};
}

// Cache the ellipses at the cells that own stock. A receiver cell can
// carry the shoulder of an adjacent landing without acquiring any mass.
export function landingSources(neighbors,cell){
  const sources=[];
  for(let j=cell.j-1;j<=cell.j+1;j++)for(let i=cell.i-1;i<=cell.i+1;i++){
    const donor=neighbors(i,j);
    if(!donor?.thickness)continue;
    donor.lobes??=donor.banks.map(b=>b.live ? landingLobe(b,i,j,b.live,outline(donor),donor.contour?.fraction??1) : {bank:b,i,j});
    for(const l of donor.lobes){
      if(!l.bank.bed && (l.u+l.extentU<=cell.i || l.u-l.extentU>=cell.i+1 ||
         l.v+l.extentV<=cell.j || l.v-l.extentV>=cell.j+1))continue;
      sources.push(l);
    }
  }
  return sources;
}

export function landingProfile(neighbors,pitch,cell,sources,repose) {
  const local=outline(cell), lobes=[],beds=[];
  let nearCut=Boolean(local);
  const sheet=(i,j)=>neighbors(cell.i+i,cell.j+j);
  // Trace each path across the actual metal. A continuous slope can
  // change height by more than a pitch over a diagonal.
  for(const lobe of sources){
    if(lobe.bank.bed)beds.push(lobe.bank);
    if(!lobe.depth)continue;
    const i=lobe.i-cell.i,j=lobe.j-cell.j;
    const edges=outline(sheet(i,j));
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
  function depthAt(p,shares,exclude){
    const {u,v}=p;
    let dust=0,overlap=0;
    const U=cell.i+u,V=cell.j+v;
    for(const {lobe,edges,corner} of lobes){
      if(exclude?.has(lobe.bank))continue;
      const du=U-lobe.u,dv=V-lobe.v;
      const q=du*du*lobe.xx+du*dv*lobe.xz+dv*dv*lobe.zz;
      if(q>=1)continue;
      // Softening the footprint can put its centre across a bore.
      // Trace the support path to the retained mean, including at corners.
      const x=U-lobe.hitU,z=V-lobe.hitV;
      // A knot on the boundary is shared. A path ending there never
      // enters the cell on the other side. Only trace the cells between
      // the landing and the knot, regardless of who fills the cache.
      let pass=edges ? transmission(edges,U,V,x,z) : 1;
      const crossU=U<lobe.i || U>lobe.i+1,crossV=V<lobe.j || V>lobe.j+1;
      if(local && (lobe.i===cell.i || crossU) && (lobe.j===cell.j || crossV) && local!==edges)
        pass=Math.min(pass,transmission(local,U,V,x,z));
      if(!pass)continue;
      if(corner && (crossU || crossV)){
        // For travel exactly along a seam, start on the landing's
        // side of that axis. Both copies then trace the same metal.
        const tx=x===0 ? 0 : (u-corner.u)/x,tz=z===0 ? 0 : (v-corner.v)/z;
        if(tx===tz && (corner.across===false || corner.along===false))continue;
        const via=tx<tz ? corner.across : corner.along;
        if(via===false)continue;
        if(via)pass=Math.min(pass,transmission(via,U,V,x,z));
        if(!pass)continue;
      }
      // Divide out the overlap of a uniform bed with centred landings.
      // Actual off-centre hits can still build a ridge along the seam.
      const amount=pass*lobe.depth*(1-q)*(lobe.bank.gain?.get(p)??1);
      dust+=amount;
      if(shares)shares.set(lobe.bank,amount);
      const a=U-lobe.i-.5,b=V-lobe.j-.5;
      overlap+=pass*lobe.overlap*Math.max(0,1-Math.max(q,(a*a+b*b)/lobe.radius2));
    }
    const scale=1/Math.max(1,overlap);
    if(shares)for(const [bank,h] of shares)shares.set(bank,h*scale);
    return shares ? scale : dust*scale;
  }
  // Each intact boundary knot has one owner in receiver coordinates.
  // Only incident cells can reach it, so a donor's one-ring invalidation
  // also releases all the shared samples to which it could contribute.
  function sample(p){
    const {u,v}=p;
    const edge=u===0 || u===1 || v===0 || v===1;
    const loaded=!edge || !margin(u,v);
    let cache,key;
    if(edge && loaded){
      const owner=sheet(u===1 ? 1 : 0,v===1 ? 1 : 0);
      cache=owner.samples??=new Map();
      key=(u%1)*8+(v%1)*64;
      if(cache.has(key))return cache.get(key);
    }
    let depth=depthAt(p);
    for(const bank of beds)depth+=bank.bed.get(p)??0;
    const rise=!loaded ? 0 : nearCut && depth ? Math.min(depth,rimLimit(u,v)) : depth;
    const result={rise,fill:loaded ? depth : 0,coverage:coverageFraction(depth),loaded};
    if(cache)cache.set(key,result);
    return result;
  }
  // Presses need the relative contribution at a knot. Reuse the same
  // support tracing only on demand, without storing per-vertex lists.
  sample.liveShares=p=>{
    const weights=new Map();
    if(!p.rim)depthAt(p,weights);
    return weights;
  };
  // Project only the lobes involved in the cut. The other lobes keep
  // growing. Account for their overlap before removing these sources
  // from the live interpolation, including on both copies of a seam.
  sample.fix=(p,pressed)=>{
    if(p.rim)return;
    const weights=new Map();
    const scale=depthAt(p,weights);
    if(![...weights.keys()].some(bank=>pressed.has(bank)))return;
    const next=scale===1 ? 1 : depthAt(p,new Map(),pressed);
    for(const [bank,h] of weights)if(pressed.has(bank)){
      const bed=bank.bed??=new Map();
      bed.set(p,(bed.get(p)??0)+h);
    }else if(scale!==next){
      // Retain the other donor's share of this knot too. Otherwise a
      // stroke split here changes attribution on its very next step.
      const gain=bank.gain??=new Map();
      gain.set(p,(gain.get(p)??1)*scale/next);
    }
  };
  return sample;
}
