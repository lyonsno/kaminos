import {contourAt} from './receiver-contour.mjs';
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
    // Reconstructing a lip from world coordinates may put the
    // starting point a few ulps on the far side of that edge.
    if(t< -1e-12 || t>1 || t>=first || (t<=1e-12 && det>0))continue;
    const s=((a-u)*z-(b-v)*x)/det;
    if(s>=-1e-12 && s<=1+1e-12)first=Math.max(0,t);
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
export function rememberLanding(cell,u,v,layer,measured,closed,at,assigned){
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
  function assign(region,share){
    if(region){cell.hasJoint=true;add(region,share,u,v);}
    else if(outline(cell))distributeLanding(cell,u+.5,v+.5,(r,w,x,z)=>add(r,w*share,x,z));
    else add(0,share,u,v);
  }
  if(assigned!==undefined)assign(assigned,1);
  else eachRegion(cell,u,v,at,assign);
}

// Near the end of a span return its weight to the continuous local
// surface as the projected point approaches the lip. If a corner is
// missing, keep either surviving edge. Favor the closer one at a tie
// between the two strips.
function eachRegion(cell,u,v,at,add){
  const su=seam(u),sv=seam(v);
  if(!su && !sv)return add(null,1);
  const di=Math.sign(u),dj=Math.sign(v);
  const a=su && sharedRegion(cell,u,v,di,0,at);
  const b=sv && sharedRegion(cell,u,v,0,dj,at);
  const c=su && sv && sharedRegion(cell,u,v,di,dj,at);
  const x=a ? su*a.weight : 0,z=b ? sv*b.weight : 0;
  const corner=c ? su*sv*c.weight : 0;
  const joint=Math.min(x*z,corner);
  const scale=joint<1 ? (1-corner)/(1-joint) : 0;
  const dx=.5-Math.abs(u),dz=.5-Math.abs(v);
  const sum=dx*dx+dz*dz;
  const alongU=sum ? dz*dz/sum : .5;
  if(corner)add(c.region,corner);
  const wx=scale*(x*(1-z)+(x*z-joint)*alongU);
  const wz=scale*(z*(1-x)+(x*z-joint)*(1-alongU));
  if(wx)add(a.region,wx);
  if(wz)add(b.region,wz);
  if(scale && x<1 && z<1)add(null,scale*(1-x)*(1-z));
}

// Split the actual volume before reserving clearance. In the inner
// half of a strip the stock approaches equal shares on the incident
// metal. The fractions follow the same regions as the visible crest.
export function impactShares(cell,x,z,pitch,at){
  const u=(x-cell.x)/pitch,v=(z-cell.z)/pitch;
  if(Math.max(Math.abs(u),Math.abs(v))<=.5-1/128)return;
  const across=d=>{
    const t=Math.min(1,128*Math.max(0,.5-Math.abs(d)));
    return .5*(1-t)*(1-t)*(1+2*t);
  };
  const a=across(u),b=across(v),parts=[];
  eachRegion(cell,u,v,at,(region,share)=>{
    if(!region){parts.push({cell,weight:share,region});return;}
    let sum=0;
    const first=parts.length;
    for(const [i,j] of region.members){
      const di=i-cell.i,dj=j-cell.j;
      const weight=(di ? a : 1-a)*(dj ? b : 1-b);
      if(!weight)continue;
      sum+=weight;
      parts.push({cell:at(i,j),weight,region});
    }
    for(let k=first;k<parts.length;k++)parts[k].weight*=share/sum;
  });
  if(parts.length>1)return parts;
}

export const opaqueDepth=.003;
export function coverageFraction(depth) {
  const t=Math.max(0,Math.min(1,depth/opaqueDepth));
  return t*(2-t);
}

// A strip one grazing width across the two cells. Use the common
// edge in its inner half and ease into each adjacent interior.
function seam(offset){
  const t=Math.min(1,Math.max(0,2-128*(.5-Math.abs(offset))));
  return t*t*(3-2*t);
}

// Within the transition strip, contributors on either side
// share a shape. The key names the same edge or corner from every
// incident cell and separates the spans between rim crossings.
function sharedRegion(cell,u,v,di,dj,at){
  const U=cell.i+.5+u,V=cell.j+.5+v;
  const x=cell.i+.5+di*.5,z=cell.j+.5+dj*.5;
  const X=di ? x : U,Z=dj ? z : V;
  if(firstRim(cell,U,V,X-U,Z-V)<=1)return;
  const members=[];
  let start=0,clearance=1/32;
  for(let j=Math.ceil(z)-1;j<=z;j++)for(let i=Math.ceil(x)-1;i<=x;i++){
    const other=at(i,j);
    if(!other)continue;
    if(other.contour && !contourAt(other.contour.triangles,X-i,Z-j))return;
    members.push([i,j]);
    const edges=outline(other);
    if(!edges)continue;
    for(const [a,b,du,dv] of edges){
      const t=Math.min(1,Math.max(0,((X-a)*du+(Z-b)*dv)/(du*du+dv*dv)));
      clearance=Math.min(clearance,Math.hypot(X-a-t*du,Z-b-t*dv));
      for(let k=0;k<2;k++){
        const r=a+du*k,s=b+dv*k;
        if((di && r!==x) || (dj && s!==z))continue;
        if(r===X && s===Z)return;
        if(di ? s<Z : r<X)start=Math.max(start,di ? s : r);
      }
    }
  }
  if(members.length<(di && dj ? 3 : 2))return;
  const owner=at(...members[0]);
  const regions=owner.joints??=new Map();
  const key=x+'/'+z+'/'+start;
  if(!regions.has(key))regions.set(key,{members,x,z,edgeU:!!di,edgeV:!!dj});
  const t=32*clearance;
  return {region:regions.get(key),weight:t*t*(3-2*t)};
}

// Pool central moments in the common frame. Depth and pore stock are
// still debited to their actual owners when a sole cuts the deposit.
function jointLobe(bank,neighbors){
  const joint=bank.region,m={};
  let total=0,depth=0;
  for(const [i,j] of joint.members){
    const cell=neighbors(i,j);
    const b=cell.banks?.find(b=>b.region===joint);
    if(!b?.live)continue;
    const d=b.live*(cell.contour?.fraction??1);
    if(b===bank)depth=d;
    total+=d;
    const share=d/total;
    include(m,i+.5+b.offsetU-joint.x,j+.5+b.offsetV-joint.z,share);
    m.covUU+=b.covUU*share;
    m.covUV+=b.covUV*share;
    m.covVV+=b.covVV*share;
  }
  if(joint.edgeU)m.offsetU=0;
  if(joint.edgeV)m.offsetV=0;
  m.region=joint;
  const shape=landingLobe(m,joint.x-.5,joint.z-.5,total,false);
  // Keep a near-corner impact close to the vertex on both axes.
  // Otherwise a slender share on an edge can reach a distant cut
  // even though the main corner deposit is entirely out of reach.
  function along(offset){
    const t=Math.max(0,8*(Math.abs(offset)-.375));
    return offset*(.6+.4*t*t*(3-2*t));
  }
  return {...shape,i:bank.i,j:bank.j,depth,bank,overlap:0,
    u:joint.x+along(m.offsetU),v:joint.z+along(m.offsetV)};
}

// A single hit starts round. Add the measured spread to the squared
// radius, then invert the 2x2 matrix once for the whole footprint. Keep
// the longest radius within one pitch, the reach of the dirty stencil.
function landingLobe(cell,i,j,depth,clipped) {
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
  return {i,j,bank:cell,u:i+.5+(.6+.4*trace)*cell.offsetU,
    v:j+.5+(.6+.4*trace)*cell.offsetV,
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
    donor.lobes??=donor.banks.map(b=>{
      if(!b.live)return {bank:b,i,j};
      if(b.region.members)return jointLobe(b,neighbors);
      return landingLobe(b,i,j,b.live,outline(donor));
    });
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
    const joint=lobe.bank.region;
    const i=joint.edgeU ? 0 : lobe.i-cell.i,j=joint.edgeV ? 0 : lobe.j-cell.j;
    const source=sheet(i,j),edges=outline(source);
    let corner=null;
    if(i && j){
      const across=sheet(i,0),along=sheet(0,j);
      const sideX=across ? outline(across) : false;
      const sideZ=along ? outline(along) : false;
      if(sideX===false && sideZ===false)continue;
      if(sideX!==null || sideZ!==null)
        corner={u:i>0 ? 1 : 0,v:j>0 ? 1 : 0,across:sideX,along:sideZ};
    }
    lobes.push({lobe,source,edges,corner});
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
    for(const {lobe,source,edges,corner} of lobes){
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
      const joint=lobe.bank.region;
      const crossU=U<source.i || U>source.i+1,crossV=V<source.j || V>source.j+1;
      let pass=1;
      if((joint.edgeU && !x) || (joint.edgeV && !z)){
        // Along a join neither adjacent chart owns the ray. Check
        // both sides for an actual break in the line of metal.
        function clear(c){
          const a=joint.edgeU && !x ? U-1 : c.i,b=joint.edgeV && !z ? V-1 : c.j;
          const endI=joint.edgeU && !x ? U : a,endJ=joint.edgeV && !z ? V : b;
          for(let j=b;j<=endJ;j++)for(let i=a;i<=endI;i++)
            if(firstRim(neighbors(i,j),U,V,-x,-z)<=1)return false;
          return true;
        }
        if(!clear(source) || ((crossU || crossV) && !clear(cell)))continue;
      }else{
        if(edges)pass=transmission(edges,U,V,x,z);
        if(local && (source.i===cell.i || crossU) && (source.j===cell.j || crossV) && local!==edges)
          pass=Math.min(pass,transmission(local,U,V,x,z));
      }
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
