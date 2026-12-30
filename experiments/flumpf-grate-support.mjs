// Only the yard drain grate uses this index. Trace the frozen casting in
// receiver space and share its geometry between successive showers.
import {BackSide,DoubleSide,Vector3} from '../lib/three.core.js';
import {meshCoating} from '../ash/mesh-coating.mjs';
import {ashRepose} from '../ash/support-footprint.mjs';

const cross=(a,b,p)=>(b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x);
const key=p=>[p.x,p.y,p.z].join(',');

function collectFaces(grid,add) {
  grid.visitGeometry((geometry,matrixWorld,material)=>{
    if(Array.isArray(material) || material.side===BackSide || matrixWorld.determinant()<=0)
      throw Error('The yard grate requires a single front or double-sided material and positive scale');
    const points=geometry.getAttribute('position'),index=geometry.index;
    const vertices=Array.from({length:points.count},(_,i)=>
      new Vector3().fromBufferAttribute(points,i).applyMatrix4(matrixWorld));
    const point=i=>vertices[index ? index.getX(i) : i];
    for(let i=0;i<(index?.count??points.count);i+=3){
      const a=point(i),b=point(i+1),c=point(i+2);
      const shell=material.side===DoubleSide;
      if(shell && cross(a,b,c)>0)add(a,c,b,shell);
      else add(a,b,c,shell);
    }
  });
}


function grateIndex(grid) {
  const {width,depth,minX,minZ,pitch}=grid;
  const bins=Array.from({length:width*depth},()=>[]);
  const col=x=>Math.floor((x-minX)/pitch),row=z=>Math.floor((z-minZ)/pitch);
  const edges=new Map(),vertices=new Map();
  function vertex(p){
    const id=key(p);
    if(!vertices.has(id))vertices.set(id,vertices.size);
    return vertices.get(id);
  }
  function add(a,b,c,shell){
    if(cross(a,b,c)>=0)return;
    const points=[a,b,c],ids=points.map(vertex);
    const face={points,next:[],shell};
    for(let k=0;k<3;k++){
      const from=ids[k],to=ids[(k+1)%3];
      const opposite=edges.get(to+'/'+from);
      if(opposite){
        face.next[k]=opposite.face;
        opposite.face.next[opposite.k]=face;
      }else edges.set(from+'/'+to,{face,k});
    }
    const x0=col(Math.min(a.x,b.x,c.x)),x1=col(Math.max(a.x,b.x,c.x));
    const z0=row(Math.min(a.z,b.z,c.z)),z1=row(Math.max(a.z,b.z,c.z));
    for(let j=Math.max(0,z0);j<=Math.min(depth-1,z1);j++)
      for(let i=Math.max(0,x0);i<=Math.min(width-1,x1);i++){
        bins[j*width+i].push(face);
      }
  }
  collectFaces(grid,add);
  function trace(x,z,visit) {
    const i=col(x),j=row(z);
    if(i<0 || i>=width || j<0 || j>=depth)return;
    const p={x,z};
    for(const face of bins[j*width+i]){
      const [a,b,c]=face.points;
      const det=cross(a,b,c),s=cross(c,a,p)/det,t=cross(a,b,p)/det;
      if(s>=-1e-10 && t>=-1e-10 && s+t<=1+1e-10)visit(face,a.y+s*(b.y-a.y)+t*(c.y-a.y));
    }
  }
  function near(points){
    const xs=points.map(p=>col(p.x)),zs=points.map(p=>row(p.z));
    const x1=Math.min(width-1,Math.max(...xs)),z1=Math.min(depth-1,Math.max(...zs));
    const faces=new Set();
    for(let j=Math.max(0,Math.min(...zs));j<=z1;j++)
      for(let i=Math.max(0,Math.min(...xs));i<=x1;i++)
        for(const face of bins[j*width+i])faces.add(face);
    return faces;
  }
  function inMetal(x,y,z){
    let inside=false;
    // Count a shared edge on just one triangle. The inclusive hit test
    // for landing deliberately visits both sides of the same diagonal.
    trace(x,z,(face,h)=>{
      if(!face.shell || h<=y)return;
      for(let i=0;i<3;i++){
        const a=face.points[i],b=face.points[(i+1)%3];
        const side=(a.x-x)*(b.z-z)-(b.x-x)*(a.z-z);
        if(side>0 || (side===0 && (a.z>b.z || (a.z===b.z && a.x>b.x))))return;
      }
      inside=!inside;
    });
    return inside;
  }
  return {trace,near,inMetal};
}

const dot=(d,c,p)=>d.x*(p.x-c.x)+d.z*(p.z-c.z);
function lerp(a,b,t){
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t};
}

function clip(points,distance) {
  const out=[];
  let a=points.at(-1),s=distance(a);
  for(const b of points){
    const t=distance(b);
    if(s*t<0)out.push(lerp(a,b,s/(s-t)));
    if(t>=0)out.push(b);
    a=b;s=t;
  }
  return out;
}

function planeY(face,p){
  const [a,b,c]=face.points;
  return a.y+(cross(c,a,p)*(b.y-a.y)+cross(a,b,p)*(c.y-a.y))/cross(a,b,c);
}

// Clip a horizontal segment to one projected face. Along that interval
// the face height and the parcel trajectory are both linear.
function along(index,a,b,visit){
  for(const face of index.near([a,b])){
    let lo=0,hi=1;
    for(let k=0;k<3;k++){
      const p=face.points[k],q=face.points[(k+1)%3];
      const s=cross(p,q,a),t=cross(p,q,b);
      if(s>0 && t>0){lo=1;hi=0;break;}
      if(s>0)lo=Math.max(lo,s/(s-t));
      if(t>0)hi=Math.min(hi,s/(s-t));
    }
    if(lo<=hi)visit(face,lo,hi);
  }
}

// Clip away just the part of a receiving triangle that grows into another
// skin. Real overhangs with clearance for the local layer remain available.
function freeBase(index,f,tri,depth) {
  let pieces=[tri],clearance=Infinity;
  for(const cover of index.near(tri)){
    if(cover===f)continue;
    const gap=p=>planeY(cover,p)-p.y;
    if(!tri.some(v=>gap(v)>1e-9))continue;
    const [a,b,c]=cover.points;
    const planes=[p=>-cross(a,b,p),p=>-cross(b,c,p),p=>-cross(c,a,p),gap];
    if(planes.some(d=>!tri.some(p=>d(p)>0)))continue;
    const next=[];
    for(const polygon of pieces){
      let inside=polygon;
      const outside=[];
      for(const dist of planes){
        if(!inside.some(p=>dist(p)>0)){inside=null;break;}
        if(inside.every(p=>dist(p)>=0))continue;
        outside.push(clip(inside,p=>-dist(p)));
        inside=clip(inside,dist);
        if(inside.length<3){inside=null;break;}
      }
      if(inside){
        const h=Math.min(...inside.map(gap));
        if(h<depth){next.push(...outside);continue;}
        clearance=Math.min(clearance,h);
      }
      next.push(polygon);
    }
    pieces=next;
    if(!pieces.length)break;
  }
  // A closed casting can have crossed skins. Clipping has separated
  // intersections with the supporting plane. Crossing a projected edge
  // of an unrelated cover changes the count above by zero or two, so one
  // interior point per surviving convex piece determines its side.
  if(f.shell)pieces=pieces.filter(poly=>{
    let x=0,y=0,z=0;
    for(const p of poly){x+=p.x;y+=p.y;z+=p.z;}
    return !index.inMetal(x/poly.length,y/poly.length+1e-10,z/poly.length);
  });
  return {pieces,clearance};
}

// When momentum points into a rising wall, run along its contour instead
// of driving up the wall when a forward exit exists. Keep the original
// bearing through seams so successive folds cannot turn into a loop.
function contourExit(face,p,dir){
  let best=1e-9,result;
  for(let k=0;k<3;k++){
    const a=face.points[k],b=face.points[(k+1)%3];
    if((a.y-p.y)*(b.y-p.y)>0 || a.y===b.y || (b.x-a.x)*dir.z<=(b.z-a.z)*dir.x)continue;
    const level=lerp(a,b,(p.y-a.y)/(b.y-a.y));
    const low=a.y<b.y ? a:b;
    const run=Math.hypot(level.x-p.x,level.z-p.z);
    // On a nearly vertical face, moving downhill from the contour can
    // put the exit behind the incoming grain. Keep the level exit in that
    // case. Rejecting both would send the grain straight up the wall.
    const lower=lerp(level,low,Math.min(1,ashRepose*run/Math.max(1e-10,p.y-low.y)));
    const end=dot(dir,p,lower)>1e-9 ? lower : level;
    const d=dot(dir,p,end);
    if(d>best){
      best=d;
      result={end,side:k};
    }
  }
  return result;
}

function triangleExit(face,p,dir){
  let distance=Infinity,side;
  for(let k=0;k<3;k++){
    const a=face.points[k],b=face.points[(k+1)%3];
    const speed=(b.x-a.x)*dir.z-(b.z-a.z)*dir.x;
    if(speed<=0)continue;
    const d=-cross(a,b,p)/speed;
    if(d<distance){side=k;distance=Math.max(0,d);}
  }
  const end={x:p.x+dir.x*distance,z:p.z+dir.z*distance};
  end.y=planeY(face,end);
  if(end.y>p.y+ashRepose*distance+1e-9)return contourExit(face,p,dir)??{end,side};
  return {end,side};
}

function firstCrossing(index,a,b){
  let first=null;
  along(index,a,b,(face,lo,hi)=>{
    const s=a.y-planeY(face,a),t=b.y-planeY(face,b);
    if(Math.abs(s)<=1e-10 || Math.abs(t)<=1e-10 || s*t>=0)return;
    const u=s/(s-t);
    if(u<lo-1e-10 || u>hi+1e-10 || (first && u>=first.u))return;
    first={...lerp(a,b,u),face,u};
  });
  return first;
}

// A reset drops the live coat and keeps the immutable casting in receiver space.
const yardIndices=new WeakMap();
export function yardGrateSurface(receiver,poreFraction){
  if(!yardIndices.has(receiver)){
    const index=grateIndex(receiver);
    index.freeBase=(face,tri,depth)=>freeBase(index,face,tri,depth);
    index.exit=triangleExit;
    index.crossing=(a,b)=>firstCrossing(index,a,b);
    yardIndices.set(receiver,index);
  }
  return meshCoating(receiver,yardIndices.get(receiver),poreFraction);
}
