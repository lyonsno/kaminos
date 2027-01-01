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

// Record the unbounded fill before a press. A rim limits the final top,
// not the increment over a groove that has reopened room below that rim.
export function pressPlanes(faces) {
  const planes=new Float64Array(3*faces.length);
  for(const face of faces){
    const [a,b,c]=face;
    const x=b.u-a.u,y=b.v-a.v,u=c.u-a.u,v=c.v-a.v;
    const det=x*v-y*u,db=b.fill-a.fill,dc=c.fill-a.fill;
    const du=(v*db-y*dc)/det,dv=(x*dc-u*db)/det;
    const k=3*face.index;
    planes[k]=a.fill-du*a.u-dv*a.v;
    planes[k+1]=du;
    planes[k+2]=dv;
  }
  return planes;
}

function growth(planes,k,p){
  const a=planes[k],b=planes[k+1]*p.u,c=planes[k+2]*p.v;
  const gap=p.fill-(a+b+c);
  // Interpolating the same facet through vertices and through its stored
  // plane can differ by a few ulps. Counting this as growth keeps a
  // cleared bed alive. Bound only the subtraction error at this point.
  const error=8*Number.EPSILON*(Math.abs(p.fill)+Math.abs(a)+Math.abs(b)+Math.abs(c));
  return Math.abs(gap)<=error ? 0 : gap;
}

function filledHeight(top,base,{cap,remaining,planes},point) {
  if(planes)return Math.max(base,cap)+Math.max(0,growth(planes,3*point.index,point));
  return top-remaining*Math.max(0,top-Math.max(base,cap));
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

function hasStock(owners){
  if(owners)for(const bank of owners)if(bank.weight>0)return true;
  return false;
}

export function savedCeiling(imprint,k) {
  return imprint?.refilledCuts?.[k] ?? imprint?.ceilings?.[k] ?? Infinity;
}

// On a measured receiver the cut stays at its local depth even when
// the visible scrape is buried. Analytic receivers use bulk refill.
export function unfilledCut(imprint,thickness) {
  if(imprint?.support)return imprint.support.some(hasStock) ? 1 : 0;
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
  if(imprint.support)return hasStock(imprint.support[k]) ? saved : Infinity;
  const added=thickness-imprint.referenceThickness;
  if (added===0) return saved;
  if (added<0 && !Array.isArray(saved)) return saved+added;
  const remaining=added<0 ? 1 : unfilledCut(imprint,thickness)/imprint.envelopeOffset;
  if (!(remaining>0)) return Infinity;
  const cuts=Array.isArray(saved) ? saved : [{cap:saved,remaining:1}];
  return cuts.map(cut=>({cap:cut.cap+Math.min(0,added),remaining:remaining*cut.remaining}));
}

export function cutAtHeight(prior,bottom,facets) {
  if (!Array.isArray(prior)) return Math.min(prior,bottom);
  // On each clipped polygon growth is affine. If even the least fill
  // covers the rise of the sole, the old plane can no longer bind here.
  const retained=prior.filter(cut=>cut.cap<bottom && (!cut.planes ||
    facets.some(face=>face.some(p=>growth(cut.planes,3*face.index,p)<bottom-cut.cap))));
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
        fill:a.fill===undefined ? undefined : a.fill+t*(b.fill-a.fill),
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
    const limit=planes ? p=>Math.max(p.base,cap)+Math.max(0,growth(planes,k,p))
      : p=>p.top+remaining*(Math.max(p.base,cap)-p.top);
    const next=[];
    for (const polygon of polygons) for (const half of splitAt(polygon,p=>p.base-cap)) {
      const pieces=planes ? splitAt(half,p=>growth(planes,k,p)) : [half];
      for(const piece of pieces)for (const face of splitAt(piece,p=>p.h-limit(p)))
        next.push(face.map(p=>({...p,h:Math.min(p.h,limit(p))})));
    }
    polygons=next;
  }
  return polygons;
}
