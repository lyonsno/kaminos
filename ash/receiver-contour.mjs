// A static metal outline shared by fallout, tool contact and the drawn coat.
// UVs stay in the bulk cell's coordinates so a scrape survives changes in stock.
import {clipFace, coatingTop, triangleHeight, coatingFaces} from './coating-contact.mjs';

const signedArea=(a,b,c)=>(b.u-a.u)*(c.v-a.v)-(b.v-a.v)*(c.u-a.u);

export function sampleReceiverContour(cell,pitch,sample,sampleGrid,corners) {
  const localSamples=new Map();
  function metal(u,v) {
    if(Number.isInteger(8*u) && Number.isInteger(8*v))
      return sampleGrid(8*cell.i+8*u,8*cell.j+8*v);
    let row=localSamples.get(v);
    if(!row){row=new Map();localSamples.set(v,row);}
    if(!row.has(u))row.set(u,sample(cell.x+(u-.5)*pitch,cell.z+(v-.5)*pitch));
    return row.get(u);
  }
  const anchor={u:cell.anchorU,v:cell.anchorV,base:cell.y};
  function onSheet(a,b){
    if(!Number.isFinite(b.base))return false;
    if(Math.abs(a.base-b.base)<=.8*pitch)return true;
    // Large height changes can be a continuous slope. Follow intermediate
    // metal down to the same lateral precision used for the outline. An
    // abrupt jump or a gap in the ray hits belongs to a different sheet.
    if(Math.max(Math.abs(a.u-b.u),Math.abs(a.v-b.v))<=1/1024)return false;
    const u=(a.u+b.u)/2,v=(a.v+b.v)/2,mid={u,v,base:metal(u,v)};
    return onSheet(a,mid) && onSheet(mid,b);
  }
  function point(u,v){
    const p={u,v,base:metal(u,v)};
    p.inside=onSheet(anchor,p);
    return p;
  }
  // Quarter centres also recover a sliver whose nominal cell centre missed.
  let side=2;
  const lattice=n=>Array.from({length:(n+1)**2},(_,k)=>point((k%(n+1))/n,Math.floor(k/(n+1))/n));
  const centresOf=n=>Array.from({length:n*n},(_,k)=>point((k%n+.5)/n,(Math.floor(k/n)+.5)/n));
  let grid=lattice(side), centres=centresOf(side);
  const probes=[...grid,...centres];
  // A planar, fully supported cell needs just its original two triangles.
  // A crease or fitting can cross a cell even when all four neighbours exist.
  const curved=probes.some(p=>p.inside && Math.abs(p.base-triangleHeight(corners,p.u,p.v))>=pitch/1024);
  if(curved) {
    side=4;grid=lattice(side);centres=centresOf(side);
  }
  // An opening can lie wholly inside a seemingly solid planar face. Check
  // uniform coarse squares on an eighth-pitch lattice before accepting them.
  // The largest unsampled disk there has radius pitch*sqrt(2)/16. Only cells
  // with contradictory samples pay for the finer coating triangles.
  function missedFeature(){
    const steps=8/side;
    for(let j=0;j<side;j++)for(let i=0;i<side;i++){
      const k=i+(side+1)*j, centre=centres[i+j*side];
      const ring=[grid[k],grid[k+1],grid[k+side+1],grid[k+side+2]];
      if(!ring.every(p=>p.inside===centre.inside))continue;
      for(let v=0;v<=steps;v++)for(let u=0;u<=steps;u++){
        const p=point((i*steps+u)/8,(j*steps+v)/8);
        if(p.inside!==centre.inside)return true;
        if(!curved && p.inside && Math.abs(p.base-triangleHeight(corners,p.u,p.v))>=pitch/1024)return true;
      }
    }
    return false;
  }
  if(missedFeature()){
    side=8;grid=lattice(side);centres=centresOf(side);
  } else if(!curved && probes.every(p=>p.inside)){
    return null;
  }
  const triangles=[];
  const crossings=new Map();
  function crossing(a,b){
    const lo=a.inside ? a : b, hi=a.inside ? b : a;
    const key=[lo.u,lo.v,hi.u,hi.v].join('/');
    if (!crossings.has(key)){
      let inner=lo,outer=hi;
      // Locate the supported side to within one thousandth of a bulk cell.
      while(Math.max(Math.abs(inner.u-outer.u),Math.abs(inner.v-outer.v))>1/1024) {
        const mid=point((inner.u+outer.u)/2,(inner.v+outer.v)/2);
        if(mid.inside) inner=mid; else outer=mid;
      }
      crossings.set(key,{...inner,rim:true});
    }
    return crossings.get(key);
  }
  let fraction=0;
  function clipTriangle(face) {
    const poly=[],rim=[];
    for(let j=0;j<3;j++){
      const a=face[(j+2)%3], b=face[j];
      if(a.inside!==b.inside){
        const p=crossing(a,b);rim.push(p);poly.push(p);
      }
      if(b.inside)poly.push(b);
    }
    if(rim.length===2){
      // A chord cuts across the actual curved lip when metal occupies both
      // sides of its midpoint (or neither). Refine only that boundary face.
      const [a,b]=rim, du=b.u-a.u,dv=b.v-a.v,len=Math.hypot(du,dv);
      if(len>1/16 && Math.abs(signedArea(...face))>len/1024){
        const u=(a.u+b.u)/2,v=(a.v+b.v)/2,epsilon=1/(256*len);
        if(point(u-dv*epsilon,v+du*epsilon).inside===point(u+dv*epsilon,v-du*epsilon).inside){
          // Split from inside the face. Splitting its outside edges would
          // introduce height samples that the adjacent face does not share.
          const centre=point((face[0].u+face[1].u+face[2].u)/3,(face[0].v+face[1].v+face[2].v)/3);
          for(let i=0;i<3;i++)clipTriangle([face[i],face[(i+1)%3],centre]);
          return;
        }
      }
    }
    for(let j=2;j<poly.length;j++){
      const tri=[poly[0],poly[j-1],poly[j]];
      const area=Math.abs(signedArea(...tri))*.5;
      if(area>0){triangles.push(tri);fraction+=area;}
    }
  }
  for(let k=0;k<side*side;k++){
    const stride=side+1,a=k%side+stride*Math.floor(k/side),mid=centres[k];
    const ring=[grid[a],grid[a+stride],grid[a+stride+1],grid[a+1]];
    for(let i=0;i<4;i++)clipTriangle([mid,ring[i],ring[(i+1)%4]]);
  }
  return {triangles,fraction,side};
}

// An ordinary flat cell needs the same impact profile as a curved or
// clipped neighbour. Split its shared edge at the neighbour's knots, keeping
// just a centre fan in the interior. Dry metal still uses two triangles.
export function planarFan(cell,neighbors,bare){
  const point=(u,v)=>({u,v,base:triangleHeight(bare,u,v)});
  const ring=[],centre=point(.5,.5);
  for(const [i,j] of [[-1,0],[0,1],[1,0],[0,-1]]){
    const other=neighbors(cell.i+i,cell.j+j);
    const steps=other?.thickness>0 ? other.contour?.side ?? 2 : 2;
    for(let k=0;k<steps;k++){
      const t=k/steps-.5;
      ring.push(point(.5+i*.5+j*t,.5+j*.5-i*t));
    }
  }
  return {triangles:ring.map((p,i)=>[centre,p,ring[(i+1)%ring.length]])};
}

export function coatContour(contour,quad,profile){
  const vertices=new Map();
  const vertex=p=>{
    if(!vertices.has(p)){
      const depth=p.rim ? 0 : coatingTop(quad,p.u,p.v)-triangleHeight(quad.bare,p.u,p.v);
      // Evaluate once per physical vertex. A thin coat may stay visible
      // where the envelope meets bare metal, but a clean bank cannot
      // arrest a falling packet. Cuts supply their own contact ceiling.
      const coverage=profile ? (p.rim ? 0 : profile(p.u,p.v,depth)) : undefined;
      const rise=Math.max(0,depth)*(coverage ?? 1);
      vertices.set(p,{u:p.u,v:p.v,base:p.base,top:p.base+rise,coverage,loaded:depth>0});
    }
    return vertices.get(p);
  };
  return contour.triangles.map(tri=>tri.map(vertex));
}

export function contourAt(triangles,u,v){
  const p={u,v};
  for(const [a,b,c] of triangles){
    const area=signedArea(a,b,c), wa=signedArea(b,c,p)/area, wb=signedArea(c,a,p)/area, wc=1-wa-wb;
    if(Math.min(wa,wb,wc)>=-1e-9)
      return {base:a.base*wa+b.base*wb+c.base*wc,top:a.top*wa+b.top*wb+c.top*wc};
  }
  return null;
}

export function contourSubcell(triangles,i,j,n){
  if(n===1)return triangles;
  const out=[];
  for(const tri of triangles){
    let poly=tri;
    for(const distance of [p=>p.u-i/n,p=>(i+1)/n-p.u,p=>p.v-j/n,p=>(j+1)/n-p.v]){
      poly=clipFace(poly,distance);
      if(poly.length<3)break;
    }
    if(poly.length>=3)out.push(poly);
  }
  return out;
}

// Integrate just the intersected pieces of a teeth/sole sample. The measure
// is per whole UV subcell, so a narrow lip debits only its share of material.
export function contourVolume(polygons,ceiling,n){
  const cuts=Array.isArray(ceiling)?ceiling:[{cap:ceiling,remaining:1}];
  let depth=0,peak=-Infinity,low=Infinity;
  for(const polygon of polygons)for(const face of coatingFaces(polygon,cuts)){
    for(let j=2;j<face.length;j++){
      const a=face[0],b=face[j-1],c=face[j];
      const area=Math.abs(signedArea(a,b,c))*.5;
      if(!area)continue;
      depth+=area*((a.h-a.base)+(b.h-b.base)+(c.h-c.base))/3;
      peak=Math.max(peak,a.h,b.h,c.h);
      low=Math.min(low,a.base,b.base,c.base);
    }
  }
  return {depth:depth*n*n,peak,low};
}
