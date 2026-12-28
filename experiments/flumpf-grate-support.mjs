// The grate trial asks what one stationary stream can retain. Use the same
// repose envelope on the original metal and on reconstructed height layers.
import {BackSide,Vector3} from '../lib/three.core.js';
import {ashRepose} from '../ash/support-footprint.mjs';

const cross=(a,b,p)=>(b.x-a.x)*(p.z-a.z)-(b.z-a.z)*(p.x-a.x);
const key=p=>[p.x,p.y,p.z].join(',');
const sides=8;
const directions=Array.from({length:sides},(_,i)=>{
  const angle=2*Math.PI*i/sides;
  return {x:ashRepose*Math.cos(angle),z:ashRepose*Math.sin(angle)};
});
// Stay on faces on which every radial section of the cone slopes down
// faster than the base. Beyond there the packet slides down the bevel.
const stableY=1/Math.hypot(1,ashRepose*Math.cos(Math.PI/sides));

function collectFaces(grid,add) {
  grid.visitGeometry((geometry,matrixWorld,material)=>{
    if(Array.isArray(material) || material.side===BackSide || matrixWorld.determinant()<=0)
      throw Error('Grate trial requires a single front or double-sided material and positive scale');
    const points=geometry.getAttribute('position'),index=geometry.index;
    const vertices=Array.from({length:points.count},(_,i)=>
      new Vector3().fromBufferAttribute(points,i).applyMatrix4(matrixWorld));
    const point=i=>vertices[index ? index.getX(i) : i];
    for(let i=0;i<(index?.count??points.count);i+=3)add(point(i),point(i+1),point(i+2));
  });
}

// One column can contain any number of distinct surfaces. Match reciprocal
// nearest neighbours across an edge within one repose step. Weld their
// corners so the sampled reconstruction has no cracks between related cells.
function collectLayers(grid,n,stats,add) {
  const {width,depth,minX,minZ,pitch,heights}=grid;
  const cols=n*width,rows=n*depth,step=pitch/n;
  const columns=[];
  function parent(p) {
    if(p.parent)p.parent=parent(p.parent);
    return p.parent??p;
  }
  function weld(a,b) {
    a=parent(a);b=parent(b);
    if(a===b)return;
    a.y=(a.y*a.count+b.y*b.count)/(a.count+b.count);
    a.count+=b.count;b.parent=a;
  }
  function nearest(column,y) {
    let best=null,distance=step*ashRepose;
    for(const c of column)if(Math.abs(c.y-y)<=distance){best=c;distance=Math.abs(c.y-y);}
    return best;
  }
  function join(left,right,a,b,c,d) {
    for(const p of left) {
      const q=nearest(right,p.y);
      if(q && nearest(left,q.y)===p){weld(p.v[a],q.v[c]);weld(p.v[b],q.v[d]);}
    }
  }
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const samples=heights(minX+(i+.5)*step,minZ+(j+.5)*step);
    stats.columns++;stats.heights+=samples.length;
    const column=samples.map(y=>{
      const at=(u,v)=>({x:minX+u*step,y,z:minZ+v*step,count:1});
      return {y,v:[at(i,j),at(i,j+1),at(i+1,j+1),at(i+1,j)]};
    });
    const k=columns.length;
    if(i)join(columns[k-1],column,3,2,0,1);
    if(j)join(columns[k-cols],column,1,2,0,3);
    columns.push(column);
  }
  columns.forEach((column,k)=>{
    for(const {v} of column){
      const [a,b,c,d]=v.map(parent);
      add(a,b,c,k);add(c,d,a,k);
    }
  });
}

export function grateIndex(grid,method) {
  const subdivisions=method==='layers5'?5:1;
  const width=grid.width*subdivisions,depth=grid.depth*subdivisions;
  const {minX,minZ}=grid,pitch=grid.pitch/subdivisions;
  const bins=Array.from({length:width*depth},()=>[]);
  const col=x=>Math.floor((x-minX)/pitch),row=z=>Math.floor((z-minZ)/pitch);
  const edges=new Map(),vertices=new Map();
  const stats={method,columns:0,heights:0,bins:bins.length,faces:0,refs:0,tests:0};
  function vertex(p){
    const id=key(p);
    if(!vertices.has(id))vertices.set(id,vertices.size);
    return vertices.get(id);
  }
  const u=new Vector3(),v=new Vector3();
  function add(a,b,c,column){
    // The reverse side of a thin casting is not a second shelf.
    const normal=u.subVectors(b,a).cross(v.subVectors(c,a)).normalize();
    if(normal.y<=.08)return;
    const points=[a,b,c],ids=points.map(vertex);
    const face={points,next:[],stable:normal.y>=stableY};
    if(!face.stable)face.downhill={x:normal.x,z:normal.z};
    stats.faces++;
    for(let k=0;k<3;k++){
      const from=ids[k],to=ids[(k+1)%3];
      const opposite=edges.get(to+'/'+from);
      if(opposite){
        face.next[k]=opposite.face;
        opposite.face.next[opposite.k]=face;
      }else edges.set(from+'/'+to,{face,k});
    }
    if(column!==undefined){
      bins[column].push(face);stats.refs++;
      return;
    }
    const x0=col(Math.min(a.x,b.x,c.x)),x1=col(Math.max(a.x,b.x,c.x));
    const z0=row(Math.min(a.z,b.z,c.z)),z1=row(Math.max(a.z,b.z,c.z));
    for(let j=Math.max(0,z0);j<=Math.min(depth-1,z1);j++)
      for(let i=Math.max(0,x0);i<=Math.min(width-1,x1);i++){
        bins[j*width+i].push(face);stats.refs++;
      }
  }
  if(method==='faces')collectFaces(grid,add);
  else if(method==='layers' || method==='layers5')collectLayers(grid,subdivisions,stats,add);
  else throw Error('Unknown grate method');
  stats.vertices=vertices.size;
  function trace(x,z,visit) {
    const i=col(x),j=row(z);
    if(i<0 || i>=width || j<0 || j>=depth)return;
    const p={x,z};
    for(const face of bins[j*width+i]){
      stats.tests++;
      const [a,b,c]=face.points;
      const det=cross(a,b,c),s=cross(c,a,p)/det,t=cross(a,b,p)/det;
      if(s>=-1e-10 && t>=-1e-10 && s+t<=1+1e-10)visit(face,a.y+s*(b.y-a.y)+t*(c.y-a.y));
    }
  }
  return {trace,stats};
}

const dot=(d,c,p)=>d.x*(p.x-c.x)+d.z*(p.z-c.z);
function rise(c,p){
  let value=0;
  for(const d of directions)value=Math.max(value,dot(d,c,p));
  return value;
}
function lerp(a,b,t){
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t};
}

// First crest that can reach this edge. A piecewise linear cone has
// its minimum at an endpoint or where two adjacent facets meet.
function lip(c,a,b){
  let point=a,crest=a.y+rise(c,a);
  function check(p){
    const h=p.y+rise(c,p);
    if(h<crest-1e-14 || (Math.abs(h-crest)<=1e-14 &&
        Math.hypot(p.x-c.x,p.z-c.z)<Math.hypot(point.x-c.x,point.z-c.z))){point=p;crest=h;}
  }
  check(b);
  // On a level lip an entire facet may tie. Leave along the shortest path.
  const dx=b.x-a.x,dz=b.z-a.z;
  const projection=((c.x-a.x)*dx+(c.z-a.z)*dz)/(dx*dx+dz*dz);
  if(projection>0 && projection<1)check(lerp(a,b,projection));
  for(let i=0;i<sides/2;i++){
    const d=directions[i],e=directions[i+1],n={x:d.x-e.x,z:d.z-e.z};
    const s=dot(n,c,a),t=dot(n,c,b);
    if(s*t<0)check(lerp(a,b,s/(s-t)));
  }
  return {point,crest};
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

function exitEdge(a,b,p){
  const scale=1e-6/Math.hypot(a.x-b.x,a.z-b.z);
  return {x:p.x-(b.z-a.z)*scale,z:p.z+(b.x-a.x)*scale,y:p.y,shed:true};
}

// Keep moving down a bevel until the accumulated fall no longer pays for
// travel at the repose slope, or the metal really ends. Detaching at an
// internal diagonal would put the packet *inside* a hollow casting.
function runout(start,face,d){
  let p=start;
  const visited=new Set();
  while(face && !visited.has(face)){
    visited.add(face);
    let exit,distance=Infinity;
    for(let k=0;k<3;k++){
      const a=face.points[k],b=face.points[(k+1)%3];
      const speed=(b.x-a.x)*d.z-(b.z-a.z)*d.x;
      if(speed<=0)continue;
      const t=-cross(a,b,p)/speed;
      if(t>=distance)continue;
      distance=t;
      const u=((p.x-a.x)*d.z-(p.z-a.z)*d.x)/speed;
      exit={a,b,point:lerp(a,b,Math.max(0,Math.min(1,u))),other:face.next[k]};
    }
    const {a,b,point,other}=exit;
    const energy=q=>start.y-q.y-ashRepose*Math.hypot(q.x-start.x,q.z-start.z);
    const left=energy(p),right=energy(point);
    if(face.stable && left>0 && right<=0){
      const rest=lerp(p,point,left/(left-right));
      return {...rest,y:rest.y+1e-6,shed:true};
    }
    if(!other || visited.has(other))return exitEdge(a,b,point);
    p=point;face=other;
  }
}

// Walk across shared edges, in order of the crest needed to reach them.
// Spatial buckets only locate the first face. They never own the pile.
function prepare(c){
  if(c.pieces)return;
  const queue=[],seen=new Set(),pieces=c.pieces=[];
  function enter(face){
    seen.add(face);
    const tri=face.points;
    for(let k=0;k<3;k++){
      const a=tri[k],b=tri[(k+1)%3],other=face.next[k];
      if(!seen.has(other))queue.push({a,b,other,...lip(c,a,b)});
    }
    for(let k=0;k<sides;k++){
      const d=directions[k];
      let polygon=tri;
      for(const j of [(k+sides-1)%sides,(k+1)%sides]){
        polygon=clip(polygon,p=>dot(d,c,p)-dot(directions[j],c,p));
        if(polygon.length<3)break;
      }
      if(polygon.length>=3)pieces.push({face,d,polygon});
    }
  }
  if(c.face.stable){
    enter(c.face);
    while(queue.length){
      let i=0;
      for(let j=1;j<queue.length;j++)if(queue[j].crest<queue[i].crest)i=j;
      const {a,b,other,point,crest}=queue.splice(i,1)[0];
      if(seen.has(other))continue;
      if(other?.stable){enter(other);continue;}
      // Exit just outside the supporting edge, including at shared seams.
      c.next=other ? runout(point,other,{x:a.z-b.z,z:b.x-a.x}) : exitEdge(a,b,point);
      c.limit=Math.max(c.y,crest);
      break;
    }
  }else{
    // Follow the local gradient across a bevel, including internal diagonals.
    c.next=runout(c,c.face,c.face.downhill);
    c.limit=c.y;
  }
  if(!c.next)throw Error('Grate sheet has no open rim');
  c.capacity=integral(c,c.limit);
}

// Linear thickness integrates exactly on each clipped triangle. Use those
// very same triangles to display the coat and to check the next landing.
function integral(c,crest,emit) {
  let volume=0;
  for(const {face,d,polygon} of c.pieces){
    const depth=p=>crest-dot(d,c,p)-p.y;
    const shape=clip(polygon,depth);
    for(let i=2;i<shape.length;i++){
      const a=shape[0],b=shape[i-1],v=shape[i];
      const amount=-cross(a,b,v)*(depth(a)+depth(b)+depth(v))/6;
      if(amount<=0)continue;
      volume+=amount;
      if(emit)emit(face,[a,b,v].map(p=>({x:p.x,y:p.y+depth(p),z:p.z,base:p.y})));
    }
  }
  return volume;
}

export function grateSurface(grid,index,poreFraction){
  const stock=new Set(),coated=new Map(),last=new WeakMap();
  let changed=false;
  function contact(x,z,ceiling=Infinity,bottom=-Infinity){
    let hit=null;
    index.trace(x,z,(face,base)=>{
      let y=base,cell;
      for(const c of coated.get(face)??[]){
        const h=c.y+c.thickness-rise(c,{x,z});
        if(h>y){y=h;cell=c;}
      }
      if(y>ceiling || y<bottom || (hit && hit.y>=y))return;
      if(!cell){
        // A stationary stream can land several packets in one solver step.
        cell=last.get(face);
        if(cell?.x!==x || cell.z!==z){
          cell={face,x,z,y,thickness:0,volume:0,closed:0};
          last.set(face,cell);
        }
      }
      hit={y,cell};
    });
    return hit;
  }
  function landingRoom(cell){
    prepare(cell);
    return Math.max(0,cell.capacity-cell.volume);
  }
  function land(c,volume,closed=0,x,z,room=landingRoom(c)){
    const retained=Math.min(room,volume);
    if(retained<=0)return 0;
    c.volume+=retained;c.closed+=closed*(retained/volume);
    let lo=c.y+c.thickness,hi=c.limit;
    while(hi-lo>1e-12){
      const mid=(lo+hi)/2;
      if(integral(c,mid)<c.volume)lo=mid;
      else hi=mid;
    }
    c.thickness=hi-c.y;
    c.triangles=[];
    integral(c,hi,(face,tri)=>{
      if(!coated.has(face))coated.set(face,new Set());
      coated.get(face).add(c);
      c.triangles.push(tri);
    });
    stock.add(c);changed=true;
    return retained;
  }
  return {
    id:grid.id,pitch:grid.pitch,poreFraction,stats:index.stats,
    contact,landingRoom,land,transfer:c=>c.next,relax(){},pending:0,
    occupied:()=>[...stock],get count(){return stock.size;},
    get changed(){return changed;},
    takeDirtyBlocks(){changed=false;return stock.size ? [[0,null]]:[];},
    coating(){
      const positions=[],indices=[],coverage=[],packing=[];
      for(const c of stock)for(const triangle of c.triangles)for(const p of triangle){
        indices.push(indices.length);
        positions.push(p.x,p.y,p.z);
        coverage.push(255,0,0,0);
        packing.push(poreFraction ? (c.closed/c.volume)*(1-poreFraction)/poreFraction:0);
      }
      return {positions,indices,coverage,packing};
    },
  };
}
