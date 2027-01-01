// Floor appearance follows the translating triangles of the posed tool. At a
// given ash elevation their swept prisms project to convex contact polygons.
import {Box3, Matrix4} from '../lib/three.core.js';
import {printMask} from './floor-work.mjs';

export const skinSide=8;
const samples=4; // Subtexel area quadrature only along a partial footprint.
const full=0xffff;
const bits=new Uint8Array(256);
for(let i=1;i<bits.length;i++) bits[i]=bits[i>>1]+(i&1);
export const coveredFraction=mask=>(bits[mask&255]+bits[mask>>>8])/16;

const edges=[[0,1],[1,2],[2,0],[3,4],[4,5],[5,3],[0,3],[1,4],[2,5]];
const cross=(a,b,c)=>(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
function hull(points) {
  if(points.length<3)return [];
  points.sort((a,b)=>a.x-b.x || a.z-b.z);
  const chain=(begin,end,step)=>{
    const side=[];
    for(let i=begin;i!==end;i+=step){
      const p=points[i];
      while(side.length>=2 && cross(side.at(-2),side.at(-1),p)<=0)side.pop();
      side.push(p);
    }
    side.pop();
    return side;
  };
  return chain(0,points.length,1).concat(chain(points.length-1,-1,-1));
}

function below(face,top) {
  if(face.top===top)return face.polygon;
  const v=face.v, points=v.filter(p=>p.y<=top);
  for(const [i,j] of edges){
    const a=v[i],b=v[j];
    if((a.y<top && b.y>top)||(b.y<top && a.y>top)){
      const t=(top-a.y)/(b.y-a.y);
      points.push({x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t});
    }
  }
  face.top=top;
  return face.polygon=hull(points);
}

// Minimum of the triangle height along the portion of this point's relative
// trajectory inside its projection. Both height and barycentrics are affine.
function underside(face,x,z,top,intervals) {
  const {v,det,du,dv,dy}=face;
  if(Math.abs(det)<1e-16)return Infinity;
  const [a,b,c]=v;
  const rx=x-a.x,rz=z-a.z;
  const u=(rx*(c.z-a.z)-rz*(c.x-a.x))/det, w=((b.x-a.x)*rz-(b.z-a.z)*rx)/det;
  let lo=0,hi=1;
  for(let i=0;i<3;i++){
    const value=i===0?u:i===1?w:1-u-w,rate=i===0?du:i===1?dv:-du-dv;
    if(Math.abs(rate)<1e-14){if(value< -1e-10)return Infinity;}
    else if(rate>0)lo=Math.max(lo,-value/rate);
    else hi=Math.min(hi,-value/rate);
  }
  if(lo>hi+1e-10)return Infinity;
  const rate=dy+du*(b.y-a.y)+dv*(c.y-a.y);
  const y=a.y+u*(b.y-a.y)+w*(c.y-a.y);
  if(intervals){
    if(rate>0)hi=Math.min(hi,(top-y)/rate);
    else if(rate<0)lo=Math.max(lo,(top-y)/rate);
    else if(y>top)return y;
    if(hi>lo){
      // Union time intervals in place. Two triangles can touch the same
      // grain together, but the tool travels that distance only once.
      let i=0;
      while(i<intervals.length && intervals[i+1]<lo)i+=2;
      let end=i;
      while(end<intervals.length && intervals[end]<=hi){
        lo=Math.min(lo,intervals[end]);hi=Math.max(hi,intervals[end+1]);end+=2;
      }
      if(i===intervals.length)intervals.push(lo,hi);
      else intervals.splice(i,end-i,lo,hi);
    }
  }
  return y+rate*(rate>=0 ? lo : hi);
}

// A glancing translation leaves the bed height fixed. Integrate time in
// contact at the same receiver samples used for the pressure silhouette.
// Scratch is consumed by pressCell before the next cell is measured.
function measureTravel(list,top,x,z,sub,k,cover,travel){
  const {intervals,doses,mean,work}=travel;
  // One flat triangle containing both endpoints contains the entire
  // relative path. Most of a broad sole needs no subpixel traversal.
  if(cover===full)for(const f of list){
    if(!f.flat || f.minY>top || !f.det)continue;
    const start=f.start??=hull(f.v.slice(0,3));
    if(containsCell(start,x,z,sub*samples) &&
       containsCell(start,x+f.v[0].x-f.v[3].x,z+f.v[0].z-f.v[3].z,sub*samples)){
      mean[k]=work;
      return;
    }
  }
  let sum=0;
  for(let bits=cover;bits;bits&=bits-1){
    const j=31-Math.clz32(bits&-bits);
    const u=x+(j%samples+.5)*sub,v=z+((j>>2)+.5)*sub;
    intervals.length=0;
    for(const f of list){
      if(f.minY>top || u<f.minX || u>f.maxX || v<f.minZ || v>f.maxZ)continue;
      underside(f,u,v,top,intervals);
      if(intervals[0]===0 && intervals[1]===1)break;
    }
    let duration=0;
    for(let i=0;i<intervals.length;i+=2)duration+=intervals[i+1]-intervals[i];
    doses[16*k+j]=work*duration;
    sum+=doses[16*k+j];
  }
  mean[k]=sum/16;
}

function sweptFace(start,dx,dy,dz) {
  const [a,b,c]=start;
  const det=cross(a,b,c);
  const du=det ? (-dx*(c.z-a.z)+dz*(c.x-a.x))/det : 0;
  const dv=det ? (-(b.x-a.x)*dz+(b.z-a.z)*dx)/det : 0;
  const v=start.concat(start.map(p=>({x:p.x+dx,y:p.y+dy,z:p.z+dz})));
  const minY=Math.min(a.y,b.y,c.y)+Math.min(0,dy);
  return {v,det,du,dv,dy,minY,flat:dy===0 && a.y===b.y && b.y===c.y,
    minX:Math.min(a.x,b.x,c.x)+Math.min(0,dx),maxX:Math.max(a.x,b.x,c.x)+Math.max(0,dx),
    minZ:Math.min(a.z,b.z,c.z)+Math.min(0,dz),maxZ:Math.max(a.z,b.z,c.z)+Math.max(0,dz)};
}

// A convex counterclockwise polygon contains the cell if its least-inside
// corner passes every edge. Large flat soles share a single immutable skin.
function containsCell(polygon,left,near,size) {
  if(polygon.length<3)return false;
  for(let i=0;i<polygon.length;i++){
    const a=polygon[i],b=polygon[(i+1)%polygon.length];
    const x=b.z>a.z ? left+size : left, z=b.x<a.x ? near+size : near;
    if((b.x-a.x)*(z-a.z)-(b.z-a.z)*(x-a.x)<0)return false;
  }
  return true;
}

// Intersect the union of clipped contact polygons with the four sides of a
// texel. A single entering/leaving pair locates its contour below raster
// precision. More complicated topology keeps its sampled area.
function contourChord(polygons,x,z,size,mask) {
  const corners=[{x,z},{x:x+size,z},{x:x+size,z:z+size},{x,z:z+size}];
  let enter,exit;
  for(let i=0;i<4;i++){
    const a=corners[i],b=corners[(i+1)%4],intervals=[];
    for(const polygon of polygons){
      let lo=0,hi=1;
      for(let j=0;j<polygon.length && lo<hi;j++){
        const c=polygon[j],d=polygon[(j+1)%polygon.length];
        const start=cross(c,d,a),end=cross(c,d,b);
        if(start<0 && end<0){hi=0;break;}
        if(start<0)lo=Math.max(lo,start/(start-end));
        else if(end<0)hi=Math.min(hi,start/(start-end));
      }
      if(hi>lo)intervals.push([lo,hi]);
    }
    intervals.sort((p,q)=>p[0]-q[0]);
    const point=t=>[(a.x+(b.x-a.x)*t-x)/size,(a.z+(b.z-a.z)*t-z)/size];
    for(let j=0;j<intervals.length;j++){
      const lo=intervals[j][0];let hi=intervals[j][1];
      while(j+1<intervals.length && intervals[j+1][0]<hi+1e-8)hi=Math.max(hi,intervals[++j][1]);
      if(lo>1e-8){if(enter)return null;enter=point(lo);}
      if(hi<1-1e-8){if(exit)return null;exit=point(hi);}
    }
  }
  if(!enter || !exit)return null;
  const [ax,az]=exit,dx=enter[0]-ax,dz=enter[1]-az;
  for(let j=0;j<samples;j++)for(let i=0;i<samples;i++){
    const inside=dx*((j+.5)/samples-az)-dz*((i+.5)/samples-ax);
    if(Math.abs(inside)>1e-8 && (inside>0)!==Boolean(mask & (1<<(j*samples+i))))return null;
  }
  return [...exit,...enter].map(v=>Math.round(255*v));
}

function priorPolygon(bytes,x,z,size) {
  const [ax,az,bx,bz]=bytes,dx=bx-ax,dz=bz-az;
  if(!dx && !dz)return null;
  const square=[[0,0],[255,0],[255,255],[0,255]],p=[];
  const add=(u,v)=>p.push({x:x+u*size/255,z:z+v*size/255});
  for(let i=0;i<4;i++){
    const [u,v]=square[i],[w,h]=square[(i+1)%4];
    const a=dx*(v-az)-dz*(u-ax),b=dx*(h-az)-dz*(w-ax);
    if(a>=0)add(u,v);
    if(a*b<0){const t=a/(a-b);add(u+t*(w-u),v+t*(h-v));}
  }
  return p;
}

export function floorContourSweep(meshes,from,to,yaw,pitch) {
  const dx=to[0]-from[0],dy=to[1]-from[1],dz=to[2]-from[2];
  const pose=new Matrix4().makeRotationY(yaw).setPosition(...from);
  const parts=meshes.map(({tree,frame,geometry})=>{
    const world=pose.clone().multiply(frame), inverse=world.clone().invert();
    const bottom=geometry.boundingBox.clone().applyMatrix4(world).min.y;
    return {tree,world,inverse,bottom,faces:new Map()};
  });
  const blocks=new Map(),blockWidth=pitch*4,local=new Box3();
  function candidates(x,z,top) {
    const i=Math.floor(x/blockWidth),j=Math.floor(z/blockWidth),key=i+','+j;
    const cached=blocks.get(key);
    if(cached && top<=cached.roof)return cached.list;
    const roof=Math.ceil(top/blockWidth)*blockWidth;
    const list=[];
    for(const part of parts){
      // Back-project the swept receiver block into this part's existing BVH.
      // Only triangles touching the queried footprint and height enter the cache.
      if(part.bottom+Math.min(0,dy)>roof)continue;
      local.min.set(i*blockWidth-Math.max(0,dx),part.bottom,j*blockWidth-Math.max(0,dz));
      local.max.set((i+1)*blockWidth-Math.min(0,dx),roof-Math.min(0,dy),(j+1)*blockWidth-Math.min(0,dz));
      local.applyMatrix4(part.inverse);
      part.tree.shapecast({
        intersectsBounds:box=>box.intersectsBox(local),
        intersectsTriangle(triangle,index) {
          let face=part.faces.get(index);
          if(!face){
            face=sweptFace([triangle.a,triangle.b,triangle.c].map(p=>p.clone().applyMatrix4(part.world)),dx,dy,dz);
            part.faces.set(index,face);
          }
          list.push(face);
          return false;
        }
      });
    }
    blocks.set(key,{roof,list});
    return list;
  }
  let flatDepth,flatSkin;
  function uniform(depth){
    if(depth!==flatDepth){
      flatDepth=depth;
      flatSkin={mask:new Uint16Array(skinSide**2).fill(full),strength:new Uint8Array(skinSide**2).fill(255),
        cut:new Float32Array(skinSide**2).fill(depth)};
    }
    return flatSkin;
  }

  const mask=new Uint16Array(skinSide**2),cut=new Float32Array(mask.length);
  const carryMask=new Uint16Array(mask.length);
  // A floor cell has sixteen physical probes. Reuse their local exposed
  // heights for narrow-phase clipping, and keep the fine result cosmetic.
  return function measure(x,z,size,thickness,old,exposure,gain,contactMask,previous,travel) {
    const left=x-size/2,near=z-size/2, step=size/skinSide, sub=step/samples;
    const roof=thickness+(old?.peak??0)+1e-8;
    const list=candidates(x,z,roof).filter(f=>f.maxX>left && f.minX<left+size && f.maxZ>near && f.minZ<near+size &&
      f.minY<=thickness+(old?.peak??0)+1e-8);
    const prev=old?.skin;
    if(!list.length)return null;
    if(!old && !travel){
      let bottom=Infinity;
      for(const f of list)bottom=Math.min(bottom,f.minY);
      if(list.some(f=>f.flat && f.minY===bottom && containsCell(below(f,roof),left,near,size))) {
        contactMask?.fill(full);
        return uniform(Math.max(0,thickness-Math.max(0,bottom)));
      }
    }
    const priorMask=k=>previous?.surface?.samples
      ? printMask(previous.surface.samples[k],previous.cover)
      : prev?.mask[k] && Math.round(prev.strength[k]*exposure)>0 ? prev.mask[k] : 0;
    let any=false,line;
    const retainLine=(k,bytes)=>{line??=new Uint8Array(4*mask.length);line.set(bytes,4*k);};
    for(let j=0;j<skinSide;j++) for(let i=0;i<skinSide;i++){
      const k=j*skinSide+i, coarse=(j>>1)*4+(i>>1);
      const top=thickness+(old?.relief[coarse]??0)*gain+1e-8;
      const x0=left+i*step,z0=near+j*step;
      let cover=0,lowest=Infinity;
      for(const f of list){
        if(f.minY>top || f.minX>=x0+step || f.maxX<=x0 || f.minZ>=z0+step || f.maxZ<=z0)continue;
        // A fully covered texel at the minimum possible height cannot be
        // affected by a higher face of this closed mesh.
        if(cover===full && f.minY>=lowest)continue;
        const polygon=below(f,top);
        if(polygon.length<3)continue;
        lowest=Math.min(lowest,underside(f,x0+step*.5,z0+step*.5));
        if(cover===full)continue;
        // Convex polygon intersection at four receiver-anchored scanlines.
        for(let row=0;row<samples;row++){
          const h=z0+(row+.5)*sub;
          let lo=Infinity,hi=-Infinity;
          for(let a=polygon.at(-1),n=0;n<polygon.length;n++){
            const b=polygon[n];
            if((a.z<=h && b.z>h)||(b.z<=h && a.z>h)){
              const u=a.x+(b.x-a.x)*(h-a.z)/(b.z-a.z);
              lo=Math.min(lo,u);hi=Math.max(hi,u);
            }
            a=b;
          }
          const first=Math.max(0,Math.ceil((lo-x0)/sub-.5));
          const end=Math.min(samples,Math.ceil((hi-x0)/sub-.5));
          if(end>first)cover|=((1<<(end-first))-1)<<(row*4+first);
        }
      }
      if(travel && cover)measureTravel(list,top,x0,z0,sub,k,cover,travel);
      // Old exposure fades with burial. Keep the old coverage for surviving
      // skin; intensity is tracked separately so a new contact cannot revive it.
      const prior=priorMask(k);
      carryMask[k]=prior;
      const oldLine=prior===prev?.mask[k] ? prev?.line?.subarray(4*k,4*k+4) : null;
      if(!cover && prior && oldLine?.some(v=>v))retainLine(k,oldLine);
      if(cover && (cover|prior)!==full){
        const carried=prior && oldLine ? priorPolygon(oldLine,x0,z0,step) : null;
        if(!prior || carried){
          const polygons=[];
          for(const f of list) {
            if(f.minY>top || f.minX>=x0+step || f.maxX<=x0 || f.minZ>=z0+step || f.maxZ<=z0)continue;
            const shape=below(f,top);
            if(shape.length>=3)polygons.push(shape);
          }
          if(carried)polygons.push(carried);
          const chord=contourChord(polygons,x0,z0,step,cover|prior);
          if(chord)retainLine(k,chord);
        }
      }
      mask[k]=cover;
      cut[k]=cover ? Math.max(0,top-Math.max(0,lowest)-1e-8) : 0;
      any ||= cover!==0;
    }
    if(!any)return null;
    // Keep the present contact distinct from the union with older marks.
    contactMask?.set(mask);
    const strength=new Uint8Array(mask.length);
    for(let k=0;k<mask.length;k++){
      const prior=carryMask[k];
      const oldStrength=Math.round((prev?.strength[k]??0)*exposure);
      const carried=prior&~mask[k];
      const union=prior|mask[k];
      if(union){
        strength[k]=Math.round((255*coveredFraction(mask[k])+oldStrength*coveredFraction(carried))/coveredFraction(union));
        // Outside the new footprint oldStrength already carries the cover.
        if(prior)cut[k]=mask[k] ? Math.max(cut[k],prev.cut[k]*gain) : prev.cut[k];
      }
      mask[k]=union;
    }
    return {mask:mask.slice(),cut:cut.slice(),strength,line};
  };
}
