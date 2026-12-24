// The receiving mesh is piecewise planar. Its diagonal and (at a dry rim)
// its four crown faces are also the integration domains for a tool contact.
export const imprintSide=4;

export function triangleHeight(corners,u,v) {
  return u+v<=1
    ? (1-u-v)*corners[0]+u*corners[1]+v*corners[2]
    : (u+v-1)*corners[3]+(1-v)*corners[1]+(1-u)*corners[2];
}

export function coatingTop(quad,u,v) {
  const top=triangleHeight(quad.top,u,v);
  return top+quad.crown*(1-2*Math.max(Math.abs(u-.5),Math.abs(v-.5)));
}

// A sole only removes ash which existed above it at contact time.
// Sample the same pre-press plane inside the static receiver triangle for
// both point contact and clipping. Later growth can cover a grazed edge.
export function pressPlanes(faces) {
  const planes=new Float64Array(3*faces.length);
  for(const face of faces){
    const [a,b,c]=face;
    const x=b.u-a.u,y=b.v-a.v,u=c.u-a.u,v=c.v-a.v;
    const det=x*v-y*u,db=b.top-a.top,dc=c.top-a.top;
    const du=(v*db-y*dc)/det,dv=(x*dc-u*db)/det;
    const k=3*face.index;
    planes[k]=a.top-du*a.u-dv*a.v;
    planes[k+1]=du;
    planes[k+2]=dv;
  }
  return planes;
}

function priorTop(planes,k,p){
  return planes[k]+planes[k+1]*p.u+planes[k+2]*p.v;
}

function filledHeight(top,base,{cap,remaining,planes},point) {
  const prior=planes ? Math.min(top,priorTop(planes,3*point.index,point)) : top;
  return top-remaining*Math.max(0,prior-Math.max(base,cap));
}

export function coatingHeight(quad,u,v,ceiling) {
  const top=coatingTop(quad,u,v);
  return cutHeight(top,triangleHeight(quad.bare,u,v),ceiling);
}

export function cutHeight(top,base,ceiling,point) {
  if (Array.isArray(ceiling)) {
    let height=top;
    for (const cut of ceiling) height=Math.min(height,filledHeight(top,base,cut,point));
    return height;
  }
  return top<=ceiling ? top : Math.max(base,ceiling);
}

// Each pressed sample remembers only its own share of displaced material.
function deficit(cut) {
  if(!cut)return 0;
  let missing=0;
  for(const [bank,amount] of cut.paid)if(bank.weight>0)missing+=amount;
  return missing;
}

export function savedCeiling(imprint,k) {
  return imprint?.refilledCuts?.[k] ?? imprint?.ceilings?.[k] ?? Infinity;
}

// Fresh bulk first replaces the missing part of the old envelope. The
// scrape's optical memory can disappear sooner than a deep cut fills.
export function unfilledCut(imprint,thickness) {
  if(imprint?.cuts){
    let deepest=0;
    for(const cut of imprint.cuts)deepest=Math.max(deepest,deficit(cut));
    return deepest;
  }
  if (!imprint?.envelopeOffset) return 0;
  const added=Math.max(0,thickness-imprint.referenceThickness);
  return Math.max(0,imprint.envelopeOffset-added);
}

// An untouched or newly cut sample uses a single plane. Partly filled cuts
// interpolate from the surviving coating (or metal) toward the uncut shell.
export function remainingCeiling(mark,thickness,k) {
  const imprint=mark?.imprint;
  const saved=savedCeiling(imprint,k);
  if (saved===Infinity) return Infinity;
  if(imprint.cuts){
    const cut=imprint.cuts[k],left=deficit(cut);
    if(!left)return Infinity;
    if(left>=cut.depth)return saved;
    const fraction=left/cut.depth;
    return Array.isArray(saved) ? saved.map(c=>({...c,remaining:c.remaining*fraction}))
      : [{cap:saved,remaining:fraction}];
  }
  const added=thickness-imprint.referenceThickness;
  if (added===0) return saved;
  if (added<0 && !Array.isArray(saved)) return saved+added;
  const remaining=added<0 ? 1 : unfilledCut(imprint,thickness)/imprint.envelopeOffset;
  if (!(remaining>0)) return Infinity;
  const cuts=Array.isArray(saved) ? saved : [{cap:saved,remaining:1}];
  return cuts.map(cut=>({cap:cut.cap+Math.min(0,added),remaining:remaining*cut.remaining}));
}

export function cutAtHeight(prior,bottom) {
  if (!Array.isArray(prior)) return Math.min(prior,bottom);
  // A deeper fresh press subsumes higher cuts, however far they have refilled.
  const retained=prior.filter(cut=>cut.cap<bottom);
  return retained.length ? [...retained,{cap:bottom,remaining:1}] : bottom;
}

export function coatingCorners(quad,i,j) {
  const point=(u,v)=>({u,v,base:triangleHeight(quad.bare,u,v),top:coatingTop(quad,u,v)});
  const n=imprintSide;
  return [point(i/n,j/n),point((i+1)/n,j/n),point(i/n,(j+1)/n),point((i+1)/n,(j+1)/n)];
}

const diagonal=[[0,2,3],[0,3,1]], opposite=[[0,2,1],[1,2,3]];
export const coatingTriangles=(i,j)=>i===j ? diagonal : opposite;

// Integral of a linear function above zero, divided by the triangle area.
// A zero crossing cuts off a similar triangle; its volume scales cubically.
function positiveMean(a,b,c) {
  const hi=Math.max(a,b,c), lo=Math.min(a,b,c), mean=(a+b+c)/3;
  if (hi<=0) return 0;
  if (lo>=0) return mean;
  const mid=a+b+c-lo-hi;
  return mid<=0 ? hi**3/(3*(hi-mid)*(hi-lo))
    : mean-lo**3/(3*(mid-lo)*(hi-lo));
}

export function meanCoating(points,triangles,ceiling,extent=null) {
  let depth=0;
  for (const ids of triangles) {
    const a=points[ids[0]], b=points[ids[1]], c=points[ids[2]];
    if (Array.isArray(ceiling)) {
      // The two input triangles have equal area. Each clipped polygon is
      // planar, so its fan integrates exactly using its vertex mean.
      let integral=0;
      for (const polygon of coatingFaces([a,b,c],ceiling)) {
        if (extent && polygon.some(p=>p.h>p.base)) {
          for (const p of polygon) extent.peak=Math.max(extent.peak,p.h);
        }
        const first=polygon[0];
        for (let j=2;j<polygon.length;j++) {
          const p=polygon[j-1],q=polygon[j];
          const doubleArea=Math.abs((p.u-first.u)*(q.v-first.v)-(p.v-first.v)*(q.u-first.u));
          integral+=doubleArea*((first.h-first.base)+(p.h-p.base)+(q.h-q.base))/3;
        }
      }
      depth+=integral*imprintSide**2;
      continue;
    }
    const full=((a.top-a.base)+(b.top-b.base)+(c.top-c.base))/3;
    if (ceiling>=Math.max(a.top,b.top,c.top)) depth+=full;
    else if (ceiling>Math.min(a.base,b.base,c.base)) {
      depth+=Math.max(0,full-positiveMean(a.top-ceiling,b.top-ceiling,c.top-ceiling)
        +positiveMean(a.base-ceiling,b.base-ceiling,c.base-ceiling));
    }
  }
  return depth*.5;
}

// Clip a face against an affine height plane in receiver coordinates.
export function clipFace(points,distance) {
  const out=[];
  for (let a=points.at(-1),j=0;j<points.length;j++) {
    const b=points[j], da=distance(a), db=distance(b);
    if ((da>0 && db<0)||(da<0 && db>0)) {
      const t=da/(da-db);
      out.push({u:a.u+t*(b.u-a.u),v:a.v+t*(b.v-a.v),
        coverage:a.coverage===undefined ? undefined : a.coverage+t*(b.coverage-a.coverage),
        base:a.base+t*(b.base-a.base),top:a.top+t*(b.top-a.top),h:a.h===undefined ? undefined : a.h+t*(b.h-a.h)});
    }
    if (db>=0) out.push(b);
    a=b;
  }
  return out;
}

function splitAt(polygon,distance) {
  if (polygon.some(p=>distance(p)>0) && polygon.some(p=>distance(p)<0))
    return [clipFace(polygon,distance),clipFace(polygon,p=>-distance(p))];
  return [polygon];
}

// Split at the metal/sole intersection first. Within each half the
// refilling surface is a plane, including where a later press crosses it.
export function coatingFaces(triangle,cuts) {
  let polygons=[triangle.map(p=>({...p,h:p.top}))];
  for (const {cap,remaining,planes} of cuts) {
    const k=3*triangle.index;
    const limit=p=>p.top+remaining*(Math.max(p.base,cap)-(planes ? Math.min(p.top,priorTop(planes,k,p)) : p.top));
    const next=[];
    for (const polygon of polygons) for (const half of splitAt(polygon,p=>p.base-cap)) {
      // Ignore roundoff on an unchanged plane when deciding to subdivide.
      const pieces=planes ? splitAt(half,p=>{
        const gap=p.top-priorTop(planes,k,p);
        return Math.abs(gap)<1e-13 ? 0 : gap;
      }) : [half];
      for(const piece of pieces)for (const face of splitAt(piece,p=>p.h-limit(p)))
        next.push(face.map(p=>({...p,h:Math.min(p.h,limit(p))})));
    }
    polygons=next;
  }
  return polygons;
}
