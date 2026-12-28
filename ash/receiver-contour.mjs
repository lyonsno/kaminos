// A static metal outline shared by fallout, tool contact and the drawn coat.
// UVs stay in the bulk cell's coordinates so a scrape survives changes in stock.
import {clipFace, triangleHeight, coatingFaces, imprintSide} from './coating-contact.mjs';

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
    // Even a square already known to contain a rim can hide a second
    // crossing on a shared edge. A single bisection is valid only when
    // the cached eighth-pitch probes agree on at most one transition.
    function recrosses(a,b){
      let previous=a.inside;
      for(let k=1;k<steps;k++){
        const next=point(a.u+(b.u-a.u)*k/steps,a.v+(b.v-a.v)*k/steps).inside;
        // Moving away from the end state requires another crossing.
        if(previous===b.inside && next!==previous)return true;
        previous=next;
      }
      return false;
    }
    for(let j=0;j<side;j++)for(let i=0;i<side;i++){
      const k=i+(side+1)*j, centre=centres[i+j*side];
      const ring=[grid[k],grid[k+1],grid[k+side+1],grid[k+side+2]];
      if(!ring.every(p=>p.inside===centre.inside)){
        if((i===0 && recrosses(ring[0],ring[2])) || (i===side-1 && recrosses(ring[1],ring[3])) ||
           (j===0 && recrosses(ring[0],ring[1])) || (j===side-1 && recrosses(ring[2],ring[3])))return true;
        continue;
      }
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
      // Even a short chord can bridge a corner of a hole. Stop when
      // the chord is as short as the gap between the two probes, or
      // the triangle is thinner than the rim search precision.
      const offset=1/256;
      if(len>2*offset && Math.abs(signedArea(...face))>len/1024){
        const u=(a.u+b.u)/2,v=(a.v+b.v)/2,epsilon=offset/len;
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

// Quarter centres let a flat isolated deposit express either diagonal
// even when its entire boundary tapers to zero. Match the subdivisions
// already used by the coarsest measured contour.
function flatContour(bare){
  const point=(u,v)=>({u,v,base:triangleHeight(bare,u,v)});
  const grid=Array.from({length:9},(_,i)=>point((i%3)/2,Math.floor(i/3)/2));
  const triangles=[];
  for(const k of [0,1,3,4]){
    const mid=point(grid[k].u+.25,grid[k].v+.25);
    const ring=[grid[k],grid[k+3],grid[k+4],grid[k+1]];
    for(let i=0;i<4;i++)triangles.push([mid,ring[i],ring[(i+1)%4]]);
  }
  return {side:2,triangles};
}

// A coarse face sharing intact metal with a finer face needs the same
// physical edge samples. Split just the incident triangle, leaving the
// cached metal outline, integration area and interior probes unchanged.
export function matchedContour(cell,neighbors,bare,sampleGrid){
  const contour=cell.contour ?? flatContour(bare);
  let triangles=contour.triangles;
  for(const [i,j] of [[-1,0],[0,1],[1,0],[0,-1]]){
    const other=neighbors(cell.i+i,cell.j+j);
    const steps=other?.contour?.side;
    if(!steps || steps<=contour.side)continue;
    const next=[],axis=i ? 'u' : 'v',along=i ? 'v' : 'u',edge=(1+i+j)/2;
    for(const tri of triangles){
      const k=tri.findIndex((p,k)=>p[axis]===edge && tri[(k+1)%3][axis]===edge);
      if(k<0){next.push(tri);continue;}
      const a=tri[k],b=tri[(k+1)%3],c=tri[(k+2)%3],sign=Math.sign(b[along]-a[along]);
      let start=a;
      for(let n=1;n<steps;n++){
        const t=sign>0 ? n/steps : 1-n/steps;
        if((t-a[along])*sign<=0 || (b[along]-t)*sign<=0)continue;
        const u=i ? edge : t,v=i ? t : edge;
        const base=sampleGrid(8*(cell.i+u),8*(cell.j+v));
        if(!Number.isFinite(base))continue;
        const p={u,v,base};
        next.push([start,p,c]);start=p;
      }
      next.push([start,b,c]);
    }
    triangles=next;
  }
  return {triangles};
}

// A sole sample can straddle a narrow slot. Split the static receiver
// along actual triangle edges once, when the first tool touches it.
export function separateMetal(mesh) {
  if(mesh.parts)return;
  const edges=new Map(),parent=mesh.triangles.map((_,i)=>i);
  const root=i=>{
    while(parent[i]!==i)i=parent[i];
    return i;
  };
  // Two banks can meet around the end of a slot outside the sole
  // sample. Keep connectivity local to the actual area being clipped.
  const sample=tri=>{
    const x=tri[0].u+tri[1].u+tri[2].u,z=tri[0].v+tri[1].v+tri[2].v;
    return Math.floor(x*imprintSide/3)+imprintSide*Math.floor(z*imprintSide/3);
  };
  mesh.triangles.forEach((tri,i)=>{
    const keys=tri.map(p=>sample(tri)+','+p.u+','+p.v);
    for(let j=0;j<3;j++){
      const a=keys[j],b=keys[(j+1)%3],key=a<b ? a+'/'+b : b+'/'+a;
      if(edges.has(key))parent[root(i)]=root(edges.get(key));
      else edges.set(key,i);
    }
  });
  const groups=[];
  mesh.parts=1;
  mesh.triangles.forEach((tri,i)=>{
    const parts=groups[sample(tri)]??=new Map();
    const k=root(i);
    if(!parts.has(k))parts.set(k,parts.size);
    tri.part=parts.get(k);
    mesh.parts=Math.max(mesh.parts,parts.size);
  });
}

export function coatContour(contour,profile){
  const vertices=new Map();
  const vertex=p=>{
    if(!vertices.has(p)){
      // Keep the supported thickness before the optical response saturates.
      // The next packet and the drawn triangle share that height. A powder
      // fringe can remain visible where it reaches the bare perimeter.
      const {rise,fill=rise,coverage,loaded}=p.rim ? {rise:0,coverage:0,loaded:false} : profile(p);
      vertices.set(p,{u:p.u,v:p.v,base:p.base,top:p.base+rise,fill:p.base+fill,coverage,loaded});
    }
    return vertices.get(p);
  };
  return contour.triangles.map((tri,index)=>{
    const face=tri.map(vertex);
    face.index=index;
    return face;
  });
}

export function contourAt(triangles,u,v,i,j){
  const p={u,v};
  for(const tri of triangles){
    const [a,b,c]=tri;
    const area=signedArea(a,b,c), wa=signedArea(b,c,p)/area, wb=signedArea(c,a,p)/area, wc=1-wa-wb;
    if(Math.min(wa,wb,wc)>=-1e-9){
      if(i!==undefined && (Math.max(a.u,b.u,c.u)<=i/imprintSide || Math.min(a.u,b.u,c.u)>=(i+1)/imprintSide ||
        Math.max(a.v,b.v,c.v)<=j/imprintSide || Math.min(a.v,b.v,c.v)>=(j+1)/imprintSide))continue;
      return {part:tri.part,index:tri.index,u,v,base:a.base*wa+b.base*wb+c.base*wc,
        top:a.top*wa+b.top*wb+c.top*wc,fill:a.fill*wa+b.fill*wb+c.fill*wc};
    }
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
    if(poly.length>=3){
      poly.index=tri.index;
      out.push(poly);
    }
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
