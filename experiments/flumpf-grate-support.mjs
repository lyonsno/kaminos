// The grate trial asks what one stationary stream can retain. Use the same
// repose envelope on the original metal and on reconstructed height layers.
import {BackSide,DoubleSide,Vector3} from '../lib/three.core.js';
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
    for(let i=0;i<(index?.count??points.count);i+=3){
      const a=point(i),b=point(i+1),c=point(i+2);
      if(material.side===DoubleSide && cross(a,b,c)>0)add(a,c,b);
      else add(a,b,c);
    }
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
  function nearest(column,{y,front}) {
    let best=null,distance=step*ashRepose;
    for(const c of column)if(c.front===front && Math.abs(c.y-y)<=distance){best=c;distance=Math.abs(c.y-y);}
    return best;
  }
  function join(left,right,a,b,c,d) {
    for(const p of left) {
      const q=nearest(right,p);
      if(q && nearest(left,q)===p){weld(p.v[a],q.v[c]);weld(p.v[b],q.v[d]);}
    }
  }
  for(let j=0;j<rows;j++)for(let i=0;i<cols;i++){
    const samples=heights(minX+(i+.5)*step,minZ+(j+.5)*step,true);
    stats.columns++;stats.heights+=samples.length;
    const column=samples.map(({y,front})=>{
      const at=(u,v)=>({x:minX+u*step,y,z:minZ+v*step,count:1});
      return {y,front,v:[at(i,j),at(i,j+1),at(i+1,j+1),at(i+1,j)]};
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
    // Even a near-vertical bevel can intercept a packet. Only a surface
    // with no projected area can be omitted from the vertical lookup.
    const normal=u.subVectors(b,a).cross(v.subVectors(c,a)).normalize();
    if(normal.y<=0)return;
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
function runout(start,face,d,via){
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
    if(left<=0 && right<0)return null; // No descent along this edge.
    if(left>0 && right<=0){
      const rest=lerp(p,point,left/(left-right));
      return {...rest,y:rest.y+1e-6,shed:true};
    }
    via.push(point);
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
  if(!c.face.stable){
    const via=[];
    c.next=runout(c,c.face,c.face.downhill,via);
    if(c.next){
      c.next.via=via;
      c.limit=c.y;
    }
  }
  // A barely unstable facet can still be shallow enough in the actual
  // travel direction for a direct hit to stop and form a pile.
  if(!c.next){
    enter(c.face);
    while(queue.length){
      let i=0;
      for(let j=1;j<queue.length;j++)if(queue[j].crest<queue[i].crest)i=j;
      const {a,b,other,point,crest}=queue.splice(i,1)[0];
      if(seen.has(other))continue;
      // A steep face rising away from the seam retains the pile.
      const direction={x:a.z-b.z,z:b.x-a.x};
      if(other && (other.stable || other.downhill.x*direction.x+other.downhill.z*direction.z<=0)){
        enter(other);continue;
      }
      // Exit just outside the supporting edge, including at shared seams.
      const via=[point];
      c.next=other ? runout(point,other,direction,via) : exitEdge(a,b,point);
      if(!c.next){enter(other);continue;}
      c.next.via=via;
      c.limit=Math.max(c.y,crest);
      break;
    }
  }
  if(!c.next)throw Error('Grate sheet has no open rim');
  c.faces=new Set(pieces.map(p=>p.face));
}

// Keep the part of a linear facet above another cone on this same face.
// The cone is the minimum of eight planes. Split off each exposed part
// once, leaving the intersection (covered by all eight planes) behind.
function visible(polygon,top,other,crest,winsTie){
  const exposed=[];
  for(const d of directions){
    const gap=p=>top(p)-(crest-dot(d,other,p));
    if(polygon.every(p=>gap(p)===0)){
      if(winsTie)exposed.push(polygon);
      break;
    }
    if(!polygon.some(p=>gap(p)>0))continue;
    if(polygon.every(p=>gap(p)>=0)){exposed.push(polygon);break;}
    exposed.push(clip(polygon,gap));
    polygon=clip(polygon,p=>-gap(p));
  }
  return exposed;
}

// A spill can come back to the same face. Integrate the upper envelope
// once over the original metal, using the same triangles for display.
function integral(piles,changing,height,emit){
  let volume=0;
  const crest=c=>c===changing ? height : c.y+c.thickness;
  for(const c of piles)for(const {face,d,polygon} of c.pieces){
    const top=p=>crest(c)-dot(d,c,p);
    const depth=p=>top(p)-p.y;
    const region=clip(polygon,depth);
    if(region.length<3)continue;
    let shapes=[region];
    for(const other of piles){
      if(c===other || !other.faces.has(face))continue;
      shapes=shapes.flatMap(shape=>visible(shape,top,other,crest(other),piles.indexOf(c)<piles.indexOf(other)));
    }
    for(const shape of shapes)for(let i=2;i<shape.length;i++){
      const a=shape[0],b=shape[i-1],v=shape[i];
      const amount=-cross(a,b,v)*(depth(a)+depth(b)+depth(v))/6;
      if(amount<=0)continue;
      volume+=amount;
      if(emit)emit(c,face,[a,b,v].map(p=>({x:p.x,y:top(p),z:p.z,base:p.y})));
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
  // The rim stays fixed but a downstream shelf can already carry ash.
  // Start the next free fall above that coat, respecting intervening air.
  function transfer(source){
    function exposed(point){
      let y=point.y;
      index.trace(point.x,point.z,(face,base)=>{
        if(base>point.y+1e-7)return;
        for(const c of coated.get(face)??[]){
          if(c===source)continue;
          const top=c.y+c.thickness-rise(c,point);
          if(top>=point.y-1e-7)y=Math.max(y,top+1e-6);
        }
      });
      return y===point.y ? point : {...point,y};
    }
    const outlet=source.next;
    return {...exposed(outlet),via:outlet.via.map(exposed)};
  }
  function landingRoom(c){
    prepare(c);
    if(c.y+c.thickness>=c.limit-1e-12)return 0;
    const piles=stock.has(c) ? [...stock] : [...stock,c];
    return Math.max(0,integral(piles,c,c.limit)-piles.reduce((n,q)=>n+q.volume,0));
  }
  function land(c,volume,closed=0,x,z,room=landingRoom(c)){
    const retained=Math.min(room,volume);
    if(retained<=0)return 0;
    c.volume+=retained;c.closed+=closed*(retained/volume);
    stock.add(c);
    const piles=[...stock],total=piles.reduce((n,q)=>n+q.volume,0);
    let lo=c.y+c.thickness,hi=c.limit;
    while(hi-lo>1e-12){
      const mid=(lo+hi)/2;
      if(integral(piles,c,mid)<total)lo=mid;
      else hi=mid;
    }
    c.thickness=hi-c.y;
    for(const pile of piles)pile.triangles=[];
    coated.clear();
    integral(piles,c,hi,(pile,face,tri)=>{
      if(!coated.has(face))coated.set(face,new Set());
      coated.get(face).add(pile);
      pile.triangles.push(tri);
    });
    changed=true;
    return retained;
  }
  return {
    id:grid.id,pitch:grid.pitch,poreFraction,stats:index.stats,
    contact,landingRoom,land,transfer,relax(){},pending:0,
    occupied:()=>[...stock],get count(){return stock.size;},
    get changed(){return changed;},
    takeDirtyBlocks(){changed=false;return stock.size ? [[0,null]]:[];},
    coatingTriangles(){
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
