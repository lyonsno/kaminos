// The grate trial asks what one stationary stream can retain. Use the same
// repose envelope on the original metal and on reconstructed height layers.
import {BackSide,DoubleSide,Vector3} from '../lib/three.core.js';
import {meshCoating} from '../ash/mesh-coating.mjs';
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

function collectFaces(grid,add,casting) {
  grid.visitGeometry((geometry,matrixWorld,material)=>{
    if(Array.isArray(material) || material.side===BackSide || matrixWorld.determinant()<=0)
      throw Error('Grate trial requires a single front or double-sided material and positive scale');
    const points=geometry.getAttribute('position'),index=geometry.index;
    const vertices=Array.from({length:points.count},(_,i)=>
      new Vector3().fromBufferAttribute(points,i).applyMatrix4(matrixWorld));
    const point=i=>vertices[index ? index.getX(i) : i];
    for(let i=0;i<(index?.count??points.count);i+=3){
      const a=point(i),b=point(i+1),c=point(i+2);
      const shell=casting && material.side===DoubleSide;
      if(material.side===DoubleSide && cross(a,b,c)>0)add(a,c,b,undefined,shell);
      else add(a,b,c,undefined,shell);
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
  function add(a,b,c,column,shell=false){
    // Even a near-vertical bevel can intercept a packet. Only a surface
    // with no projected area can be omitted from the vertical lookup.
    const normal=u.subVectors(b,a).cross(v.subVectors(c,a)).normalize();
    if(normal.y<=0)return;
    const points=[a,b,c],ids=points.map(vertex);
    const face={points,next:[],stable:normal.y>=stableY};
    if(!face.stable)face.downhill={x:normal.x,z:normal.z};
    if(shell)face.shell=true;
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
  if(method==='faces' || method==='casting')collectFaces(grid,add,method==='casting');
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
  return {trace,stats,near,inMetal,sampled:method==='layers'||method==='layers5'};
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

function planeY(face,p){
  const [a,b,c]=face.points;
  return a.y+(cross(c,a,p)*(b.y-a.y)+cross(a,b,p)*(c.y-a.y))/cross(a,b,c);
}

// Partition the base where a second skin protrudes through the support.
// Keep the larger Y only within the overlap. Empty space under an actual
// overhang remains available for lower landings.
function exposedBase(piece,cover,retained){
  const {polygon}=piece;
  if(cover===piece.face || !polygon.some(p=>planeY(cover,p)>p.y+1e-10))return [piece];
  const [a,b,c]=cover.points;
  const planes=[p=>-cross(a,b,p),p=>-cross(b,c,p),p=>-cross(c,a,p),p=>planeY(cover,p)-p.y];
  const outside=[];
  let inside=polygon;
  for(const dist of planes){
    if(!inside.some(p=>dist(p)>0))return [piece];
    if(inside.every(p=>dist(p)>=0))continue;
    outside.push({...piece,polygon:clip(inside,p=>-dist(p))});
    inside=clip(inside,dist);
    if(inside.length<3)return [piece];
  }
  // An entered shoulder contributes its own pieces on the higher sheet.
  if(!retained)outside.push({...piece,polygon:inside.map(p=>({...p,y:planeY(cover,p)}))});
  return outside;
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

// The crest needed to reach an edge includes higher metal on the
// approach. A separate sheet wholly above the pile is a ceiling.
function exposedCrest(c,index,point,crest){
  if(!c.sky)return crest;
  let required=crest;
  along(index,c,point,(face,lo,hi)=>{
    for(const t of [lo,hi]){
      const p=lerp(c,point,t);
      const y=planeY(face,p);
      if(y<=crest+1e-9)required=Math.max(required,y+rise(c,p));
    }
  });
  return required;
}

function exposeTop(c,index,seen){
  if(!c.sky || !c.pieces.length)return;
  c.pieces=c.pieces.flatMap(piece=>{
    let parts=[piece];
    for(const cover of index.near(piece.polygon)){
      // A separate bank wholly above the crest is a ceiling, not the bed.
      if(cover.points.every(p=>p.y>c.limit))continue;
      parts=parts.flatMap(p=>exposedBase(p,cover,seen.has(cover)));
    }
    return parts;
  });
}

// A waypoint on a folded strip can sit under a second skin even if no
// segment enters that skin transversely (e.g. at a common edge). Keep
// the exposed route above each face at both ends of its clipped span.
// The chord then clears that plane everywhere between those ends.
function overMetal(index,source,start,target){
  target.startY=start.y;
  if(!source.sky)return target;
  const route=[start,...target.via],points=[];
  // The last micron across an open edge selects the air column. Projecting
  // it onto the bank behind that edge can send a release back to its source.
  if(!target.detached)route.push(target);
  for(let i=1;i<route.length;i++){
    const a=route[i-1],b=route[i];
    const knots=[{...a,t:0},{...b,t:1}];
    along(index,a,b,(face,lo,hi)=>{
      for(const t of [lo,hi]){
        const p=lerp(a,b,t),y=planeY(face,p);
        if(y>p.y+1e-12 && y<=start.y)knots.push({...p,y,t});
      }
    });
    knots.sort((a,b)=>a.t-b.t);
    // Use the upper hull. A low knot from a different triangle must
    // never pull the chord down through a longer span.
    const hull=[];
    for(const p of knots){
      const q=hull.at(-1);
      if(q && q.t===p.t){
        if(q.y>=p.y)continue;
        hull.pop();
      }
      while(hull.length>=2){
        const a=hull.at(-2),b=hull.at(-1);
        if((p.y-b.y)*(b.t-a.t)<(b.y-a.y)*(p.t-b.t))break;
        hull.pop();
      }
      hull.push(p);
    }
    for(const p of hull){
      const prev=points.at(-1);
      if(prev && p.t===0)prev.y=Math.max(p.y,prev.y);
      else points.push({x:p.x,y:p.y,z:p.z});
    }
  }
  // Don't dip down and back up between exposed ridges.
  for(let i=points.length-2;i>=0;i--)points[i].y=Math.max(points[i].y,points[i+1].y);
  if(target.detached)return {...target,y:Math.max(target.y,points.at(-1).y),via:points.slice(1)};
  const end=points.at(-1);
  return {...target,y:end.y>target.y+1e-10 ? end.y+1e-6 : target.y,via:points.slice(1,-1)};
}

function exitEdge(a,b,p){
  const scale=1e-6/Math.hypot(a.x-b.x,a.z-b.z);
  return {x:p.x-(b.z-a.z)*scale,z:p.z+(b.x-a.x)*scale,y:p.y,shed:true,detached:true};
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
function prepare(c,index){
  if(c.pieces)return;
  const queue=[],seen=new Set(),pieces=c.pieces=[];
  c.sky=true;
  index.trace(c.x,c.z,(_,y)=>{if(y>c.y+1e-8)c.sky=false;});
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
      for(let j=1;j<queue.length;j++){
        const diff=queue[j].crest-queue[i].crest;
        if(diff<0 || (diff===0 && queue[i].outlet && !queue[j].outlet))i=j;
      }
      const {a,b,other,point,crest,outlet}=queue.splice(i,1)[0];
      if(outlet){
        // A step between two sampled cells may end inside the same
        // pile via a different edge. Check after reaching the whole
        // footprint up to this crest.
        let returns=false;
        if(outlet.detached)index.trace(outlet.x,outlet.z,(face,y)=>{
          if(seen.has(face) && y<=crest-rise(c,outlet))returns=true;
        });
        if(returns)continue;
        c.next=outlet;c.limit=crest;break;
      }
      if(seen.has(other))continue;
      // A steep face rising away from the seam retains the pile.
      const direction={x:a.z-b.z,z:b.x-a.x};
      if(other && (other.stable || other.downhill.x*direction.x+other.downhill.z*direction.z<=0)){
        enter(other);continue;
      }
      // A covering sheet reached from underneath can have a back edge
      // facing the source. That edge is not an outward spill.
      if(cross(a,b,c)>1e-14)continue;
      // Two sampled faces can share only one welded corner across
      // the same projected seam. Treat that wedge as a continuation
      // of the sampled sheet. Detachment here can send the packet
      // back and forth at the zero-width end of the step.
      if(!other && index.sampled){
        let continuation;
        const mid=exitEdge(a,b,lerp(a,b,.5));
        index.trace(mid.x,mid.z,face=>{
          if(!face.points.includes(a) && !face.points.includes(b))return;
          continuation=face;
        });
        if(continuation){
          if(!seen.has(continuation))enter(continuation);
          continue;
        }
      }
      // A stable sheet may run across the buried bevel. If it extends
      // past this edge the powder must fill that shoulder first.
      const limit=exposedCrest(c,index,point,Math.max(c.y,crest));
      if(c.sky){
        let shoulder,highest=point.y+1e-10;
        const step=1e-8/Math.hypot(direction.x,direction.z);
        const out={x:point.x+step*direction.x,z:point.z+step*direction.z};
        index.trace(point.x,point.z,(face,y)=>{
          if(!face.stable || y<=highest || y>limit)return;
          if(face.points.some((p,i)=>cross(p,face.points[(i+1)%3],out)>0))return;
          shoulder=face;highest=y;
        });
        if(shoulder){
          if(!seen.has(shoulder))enter(shoulder);
          continue;
        }
      }
      const via=[point];
      const next=other ? runout(point,other,direction,via) : exitEdge(a,b,point);
      if(!next){enter(other);continue;}
      via[0]={...point,y:limit-rise(c,point)};
      next.via=via;
      // The bare threshold was only a lower bound. Compete again with
      // unexplored metal and other outlets at the exposed crest.
      queue.push({outlet:next,crest:limit});
    }
  }
  if(!c.next)throw Error('Grate sheet has no open rim');
  exposeTop(c,index,seen);
  c.faces=new Set(c.pieces.map(p=>p.face));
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
  function transfer(source,next,x=source.x,z=source.z){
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
    const outlet=exposed(source.next),via=source.next.via.map(exposed);
    // Interrupt the glide at the first transverse hit. The ordinary
    // vertical contact query then starts just above the intervening shelf.
    const start={x,y:source.y+source.thickness-rise(source,{x,z}),z};
    let a=start;
    for(let j=0;j<=via.length;j++){
      const b=via[j]??outlet;
      let first=1,shelf;
      along(index,a,b,(face,lo,hi)=>{
        // An exposed incline on the way out of a pile is part of the
        // profile below. Restarting there can slide straight back into
        // the same full pile. Only an actual shelf can arrest this leg.
        if(source.sky && source.thickness>0 && !face.stable)return;
        const s=a.y-planeY(face,a),t=b.y-planeY(face,b);
        if(Math.abs(s)<=1e-10 || Math.abs(t)<=1e-10 || s*t>=0)return;
        const u=s/(s-t);
        // At a common ridge the path can just graze both triangles.
        // Require a sign change inside this face, not on its extension.
        if(s+(t-s)*lo<=1e-10 || s+(t-s)*hi>=-1e-10 || u>=first)return;
        const p=exposed(lerp(a,b,u)),hit=contact(p.x,p.z,p.y+1e-6);
        if(hit && hit.cell!==source && Math.abs(hit.y-p.y)<=1e-6+1e-10){first=u;shelf=face;}
      });
      if(first<1){
        // Resolve the tie at the intersection on the forward side.
        const p=lerp(a,b,shelf.stable ? Math.min(1,first+1e-7/Math.hypot(b.x-a.x,b.z-a.z)) : first);
        const catchPoint=exposed({...p,y:planeY(shelf,p)+1e-6});
        return overMetal(index,source,start,{...catchPoint,shed:true,via:via.slice(0,j)});
      }
      a=b;
    }
    return overMetal(index,source,start,{...outlet,via});
  }
  function landingRoom(c){
    prepare(c,index);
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
    const index=grateIndex(receiver,'casting');
    index.freeBase=(face,tri,depth)=>freeBase(index,face,tri,depth);
    index.exit=triangleExit;
    index.crossing=(a,b)=>firstCrossing(index,a,b);
    yardIndices.set(receiver,index);
  }
  return meshCoating(receiver,yardIndices.get(receiver),poreFraction);
}
