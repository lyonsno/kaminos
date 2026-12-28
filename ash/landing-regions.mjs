// Each region is a convex part of a clipped cell in receiver UVs.
// A weighted mean of landings in it stays on metal, even at a slot
// where two points can each see the tip but cannot see one another.
const epsilon=1e-12;
function line(a,b){
  const x=b.v-a.v,z=a.u-b.u,len=Math.hypot(x,z);
  return {x:x/len,z:z/len,h:(x*a.u+z*a.v)/len};
}
const side=(l,p)=>l.x*p.u+l.z*p.v-l.h;
const covers=(l,tri)=>tri.every(p=>side(l,p)>epsilon || (p.rim && side(l,p)>=-epsilon));
const excludes=(l,a,b)=>side(l,a)<=epsilon && side(l,b)<=epsilon;

// Start with a supported triangle. Extend its sides as far as the
// rim allows. Prefer the rim's own tangent, so a straight edge can
// serve every triangle on that side. At a turn a separating axis
// is normal either to the rim segment or to one of the three sides.
function region(tri,rim){
  const planes=[],turns=[];
  for(const edge of rim){
    if(planes.some(l=>excludes(l,edge.a,edge.b)))continue;
    if(covers(edge.plane,tri))planes.push(edge.plane);
    else turns.push(edge);
  }
  for(const {a,b} of turns){
    if(planes.some(l=>excludes(l,a,b)))continue;
    const axes=[line(b,a),...tri.map((p,i)=>line(p,tri[(i+1)%3]))];
    const candidates=[];
    for(const {x,z} of axes){
      const l={x,z,h:Math.max(x*a.u+z*a.v,x*b.u+z*b.v)};
      if(tri.every(p=>side(l,p)>=-epsilon))candidates.push(l);
    }
    const preferred=candidates.find(l=>covers(l,tri));
    if(preferred)planes.push(preferred);
    else {
      // At a common endpoint, bisect the separating normals to keep
      // the other corners strictly inside the region.
      const {x,z}=candidates.reduce((sum,l)=>({x:sum.x+l.x,z:sum.z+l.z}),{x:0,z:0});
      const length=Math.hypot(x,z);
      if(!length)return tri.map((p,i)=>line(p,tri[(i+1)%3]));
      planes.push({x:x/length,z:z/length,h:Math.max(x*a.u+z*a.v,x*b.u+z*b.v)/length});
    }
  }
  return planes;
}

function area([a,b,c]){
  return Math.abs((b.u-a.u)*(c.v-a.v)-(c.u-a.u)*(b.v-a.v));
}

function build(contour){
  const rim=[],regions=[];
  for(const tri of contour.triangles)for(let i=0;i<3;i++){
    const a=tri[i],b=tri[(i+1)%3];
    if(a.rim && b.rim)rim.push({a,b,plane:line(a,b),length:Math.hypot(b.u-a.u,b.v-a.v)});
  }
  rim.sort((a,b)=>b.length-a.length);
  for(const tri of contour.triangles.slice().sort((a,b)=>area(b)-area(a))){
    if(regions.some(r=>r.planes.every(l=>covers(l,tri))))continue;
    const planes=region(tri,rim);
    const [a,b,c]=tri;
    regions.push({planes,u:(a.u+b.u+c.u)/3,v:(a.v+b.v+c.v)/3});
  }
  // Prefer regions with the most clearance at the middle of the cell.
  // This keeps the long banks of a slot ahead of tiny corner facets.
  const central=r=>margin(r,.5,.5);
  return regions.sort((a,b)=>central(b)-central(a));
}

function margin(region,u,v){
  let d=Infinity;
  for(const {x,z,h} of region.planes)d=Math.min(d,x*u+z*v-h);
  return d;
}

// Fade across internal boundaries in the overlap of the convex regions.
// Both shares are samples of the same impact. No previous stock or packet
// order participates in this decision.
export function distributeLanding(cell,u,v,add){
  const regions=cell.contour.regions??=build(cell.contour);
  let best=-Infinity,index=0;
  for(let i=0;i<regions.length;i++){
    const d=margin(regions[i],u,v);
    if(d>best){best=d;index=i;}
  }
  if(best<=epsilon){
    // Contact uses Float32 mesh corners. A grazing hit can round to
    // the rim or just through it in nominal UVs. Move only far enough
    // toward an interior witness to keep the support trace on metal.
    const r=regions[index];
    const t=(epsilon-best)/(margin(r,r.u,r.v)-best);
    return add(index,1,u+t*(r.u-u)-.5,v+t*(r.v-v)-.5);
  }
  // Nested clearances share one transition. A second, nearly
  // coincident rim facet gets only the extra width it covers.
  let covered=0;
  for(let i=0;i<regions.length;i++){
    const d=margin(regions[i],u,v);
    if(d<=0)continue;
    const t=Math.min(1,2*d/best);
    const next=t*t*(3-2*t);
    if(next<=covered)continue;
    add(i,next-covered,u-.5,v-.5);
    covered=next;
    if(covered===1)break;
  }
}
