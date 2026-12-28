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

const cross=(a,b,c)=>(b.u-a.u)*(c.v-a.v)-(c.u-a.u)*(b.v-a.v);
const area=tri=>Math.abs(cross(...tri));

// Where two margins vanish together, their ratio has no unique
// limit. Hand that part of the hit to the shared triangle vertices.
// Retain the true incoming moments. Trace support from the vertex,
// just inside its largest incident face. A lattice corner may
// coincide with a rim on one of the other faces.
export function triangleShares(contour,u,v,add){
  const p={u,v};
  let face,shares,best=-Infinity;
  for(const tri of contour.triangles){
    const [a,b,c]=tri,det=cross(a,b,c);
    const x=cross(b,c,p)/det,y=cross(c,a,p)/det,z=1-x-y;
    const score=Math.min(x,y,z);
    if(score<=best)continue;
    best=score;
    face=tri;
    shares=[Math.max(0,x),Math.max(0,y),Math.max(0,z)];
    if(score>=0)break;
  }
  const sum=shares[0]+shares[1]+shares[2];
  for(let i=0;i<3;i++)if(shares[i]){
    add(face[i],shares[i]/sum);
  }
}

function rimShares(contour,u,v,weight,add){
  triangleShares(contour,u,v,(vertex,share)=>{
    if(!vertex.anchor){
      const tri=contour.triangles.filter(t=>t.includes(vertex)).reduce((a,b)=>area(a)>=area(b)?a:b);
      const inside=axis=>vertex[axis]+1e-6*
        (tri[0][axis]+tri[1][axis]+tri[2][axis]-3*vertex[axis]);
      vertex.anchor={u:inside('u'),v:inside('v')};
    }
    add(vertex,weight*share,u-.5,v-.5);
  });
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
  let best=-Infinity,second=-Infinity,index=0;
  for(let i=0;i<regions.length;i++){
    const d=margin(regions[i],u,v);
    if(d>best){second=best;best=d;index=i;}
    else second=Math.max(second,d);
  }
  let interior=1;
  // A straight lip with just one possible region needs no split.
  const clearance=Math.max(best,-second);
  if(clearance<1/32){
    const t=32*clearance;
    interior=t*t*(3-2*t);
    rimShares(cell.contour,u,v,1-interior,add);
    if(!interior)return;
  }
  if(best<=epsilon){
    // Contact uses Float32 mesh corners. A grazing hit can round to
    // the rim or just through it in nominal UVs. Move only far enough
    // toward an interior witness to keep the support trace on metal.
    const r=regions[index];
    const t=(epsilon-best)/(margin(r,r.u,r.v)-best);
    return add(index,interior,u+t*(r.u-u)-.5,v+t*(r.v-v)-.5);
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
    add(i,interior*(next-covered),u-.5,v-.5);
    covered=next;
    if(covered===1)break;
  }
}
