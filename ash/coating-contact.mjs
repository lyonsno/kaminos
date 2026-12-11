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

export function coatingHeight(quad,u,v,ceiling) {
  const top=coatingTop(quad,u,v);
  return top<=ceiling ? top : Math.max(triangleHeight(quad.bare,u,v),ceiling);
}

// Fresh bulk first replaces the missing part of the old envelope. The
// scrape's optical memory can disappear sooner than a deep cut fills.
export function unfilledCut(imprint,thickness) {
  if (!imprint?.envelopeOffset) return 0;
  const added=Math.max(0,thickness-imprint.referenceThickness);
  return Math.max(0,imprint.envelopeOffset-added);
}

export function remainingCeiling(mark,thickness,k,highestTop) {
  const imprint=mark?.imprint, cap=imprint?.ceilings?.[k]??Infinity;
  if (!Number.isFinite(cap)) return Infinity;
  const added=thickness-imprint.referenceThickness;
  if (added<=0) return cap+added;
  const missing=unfilledCut(imprint,thickness);
  if (missing===0) return Infinity;
  const fraction=added/imprint.envelopeOffset;
  return cap+fraction*Math.max(0,highestTop-cap);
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

export function meanCoating(points,triangles,ceiling) {
  let depth=0;
  for (const ids of triangles) {
    const a=points[ids[0]], b=points[ids[1]], c=points[ids[2]];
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
        base:a.base+t*(b.base-a.base),top:a.top+t*(b.top-a.top)});
    }
    if (db>=0) out.push(b);
    a=b;
  }
  return out;
}
