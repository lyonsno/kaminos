// Live fallout on a fixed casting. Subdivide each projected metal triangle
// into six triangles using its corners, edge midpoints and centre. The linear depth
// integrates to the amount held, including on partially covered triangles.
import {ashRepose,coatingBlockSide} from './support-footprint.mjs';
import {depthCoverage} from './deposit-fringe.mjs';

const area=f=>{
  const [a,b,c]=f.points;
  return ((b.z-a.z)*(c.x-a.x)-(b.x-a.x)*(c.z-a.z))*.5;
};
const top=c=>c.y+c.thickness;
const run=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const wet=f=>f.some(c=>c.volume>0);

// Only share a knot through a common edge. Two banks touching at a single
// point, or two metal layers at the same XZ, must have independent stock.
function across(f,k){
  const other=f.next[k];
  return other?.next.includes(f) ? other : null;
}

export function meshCoating(grid,index,poreFraction) {
  const patches=new Map(),stock=new Set(),dirty=new Set(),blocks=new Map();
  const blockWidth=grid.pitch*coatingBlockSide,cols=Math.ceil(grid.width/coatingBlockSide);
  let highest=grid.bareMaxY;

  function slots(face) {
    if(!patches.has(face))patches.set(face,new Array(7));
    return patches.get(face);
  }
  function node(point){
    return {x:point.x,y:point.y,z:point.z,volume:0,closed:0,thickness:0,area:0,incident:[]};
  }
  function share(c,f,i){
    slots(f)[i]=c;
    c.incident.push({f,i});
  }
  function knot(face,i) {
    const cached=slots(face)[i];
    if(cached)return cached;
    const [a,b,c]=face.points;
    if(i===6){
      const centre=node(a.clone().add(b).add(c).multiplyScalar(1/3));
      share(centre,face,i);
      return centre;
    }
    const k=i>>1,p=face.points[k];
    if(i%2){
      const q=face.points[(k+1)%3],mid=node(p.clone().lerp(q,.5));
      share(mid,face,i);
      const other=across(face,k);
      if(other)share(mid,other,2*other.next.indexOf(face)+1);
      else mid.rim=mid.openEdge=true;
      return mid;
    }
    const corner=node(p);
    share(corner,face,i);
    for(const {f,i:j} of corner.incident) {
      for(const side of [j/2,(j/2+2)%3]){
        const other=across(f,side);
        if(!other){corner.rim=true;continue;}
        const at=other.points.findIndex(v=>v.equals(p));
        if(!slots(other)[at*2])share(corner,other,at*2);
      }
    }
    return corner;
  }

  // The largest barycentric coordinate picks the corner, the smallest
  // picks the opposite edge. These are the exact weights of the drawn fan.
  function sample(f,x,z){
    const [a,b,c]=f.points,det=2*area(f);
    const u=((c.z-b.z)*(x-b.x)-(c.x-b.x)*(z-b.z))/det;
    const v=((a.z-c.z)*(x-c.x)-(a.x-c.x)*(z-c.z))/det;
    const weights=[u,v,1-u-v];
    const [first,middle,last]=[0,1,2].sort((i,j)=>weights[j]-weights[i]);
    const shares=[
      {cell:knot(f,2*first),weight:weights[first]-weights[middle]},
      {cell:knot(f,2*((last+1)%3)+1),weight:2*(weights[middle]-weights[last])},
      {cell:knot(f,6),weight:3*Math.max(0,weights[last])},
    ];
    const j=(2*first+((first+1)%3===middle ? 0 : 5))%6;
    const el=slots(f).elements?.[j];
    const open=!el || contains(el,x,z);
    return {shares,j,open,face:f};
  }
  function contains(el,x,z){
    return el.whole || el.triangles.some(tri=>tri.every(({p:a},i)=>{
      const b=tri[(i+1)%3].p;
      return (b.x-a.x)*(z-a.z)-(b.z-a.z)*(x-a.x)<=1e-14;
    }));
  }
  function contact(x,z,ceiling=Infinity,bottom=-Infinity){
    if(bottom>highest)return null;
    let hit=null;
    index.trace(x,z,(face,base)=>{
      if(base>ceiling || (!patches.has(face) && base<bottom))return;
      const hitPoint=sample(face,x,z);
      const y=base+(hitPoint.open ? hitPoint.shares.reduce((h,s)=>h+s.weight*s.cell.thickness,0) : 0);
      // A falling packet can start the step inside new stock. The bare
      // metal is still below it. A point query keeps its strict ceiling.
      if((y>ceiling && bottom===-Infinity) || y<bottom || (hit && hit.y>=y))return;
      hit={cell:hitPoint,y};
    });
    return hit;
  }
  function impactShares({shares,face,j},x,z,{dir}={}){
    // Open rims only carry runoff. Start the deposit on the adjacent
    // interior metal and let the repose limit determine the excess.
    let live=shares.filter(({cell,weight})=>weight>0 && !cell.rim);
    if(!live.length)live.push({cell:shares[2].cell,weight:1});
    if(dir && live.length>1){
      // An already moving fragment keeps a single trajectory. Subdivide
      // the original impact only, never each leg of the same spill.
      live=[live.reduce((a,b)=>a.weight>=b.weight ? a:b)];
    }
    const open=contains(element(face,j),x,z);
    const total=live.reduce((n,s)=>n+s.weight,0);
    const edge=shares[1];
    return live.map(({cell,weight})=>({cell,weight:weight/total,
      // On the outer half of an exposed face, let excess run back out
      // along the landing triangle instead of crossing the bar first.
      region:{shares,face,dir,open,rim:edge.cell.rim && edge.weight>=weight ? edge.cell : undefined},
    }));
  }

  // Integrate the same linear basis on the clipped triangles we draw.
  function element(f,j){
    const fan=slots(f);
    fan.elements??=[];
    if(fan.elements[j])return fan.elements[j];
    const cells=[knot(f,j),knot(f,(j+1)%6),knot(f,6)];
    const [a,b,c]=cells;
    const det=(b.z-a.z)*(c.x-a.x)-(b.x-a.x)*(c.z-a.z);
    // A column needs room for a local pile. Clip tighter folds at the
    // projected scale of the element and keep true overhead clearance.
    const depth=Math.sqrt(det)*ashRepose;
    const {pieces,clearance}=index.freeBase(f,cells,depth);
    const triangles=[];
    function vertex(p){
      const v=((p.z-a.z)*(c.x-a.x)-(p.x-a.x)*(c.z-a.z))/det;
      const w=((b.z-a.z)*(p.x-a.x)-(b.x-a.x)*(p.z-a.z))/det;
      return {p,weights:[1-v-w,v,w]};
    }
    const areas=[0,0,0];
    for(const polygon of pieces){
      const vertices=polygon.map(vertex);
      for(let i=2;i<vertices.length;i++){
        const tri=[vertices[0],vertices[i-1],vertices[i]];
        const [a,b,c]=tri.map(v=>v.p);
        const part=((b.z-a.z)*(c.x-a.x)-(b.x-a.x)*(c.z-a.z))/6;
        if(part<=1e-18)continue;
        triangles.push(tri);
        for(const v of tri)for(let j=0;j<3;j++)areas[j]+=part*v.weights[j];
      }
    }
    return fan.elements[j]={triangles,areas,cells,depth:clearance,whole:pieces[0]===cells};
  }
  function prepare(cell){
    if(cell.clearance!==undefined)return;
    cell.clearance=Infinity;
    cell.area=0;
    for(const {f,i} of cell.incident){
      for(const j of (i===6 ? [0,1,2,3,4,5] : [i,(i+5)%6])){
        const el=element(f,j),a=el.areas[el.cells.indexOf(cell)];
        if(a>0){
          cell.area+=a;
          cell.clearance=Math.min(cell.clearance,el.depth);
        }
      }
    }
  }
  // The lowest neighbouring crest bounds the pile and picks the initial
  // direction. Actual runoff follows the casting through the contact point.
  function landingRoom(cell){
    let limit=Infinity;
    function consider(c){
      if(c.rim && !c.openEdge && c.y>=cell.y)return;
      const crest=top(c)+ashRepose*run(c,cell);
      if(crest<limit){limit=crest;cell.next=c;}
    }
    for(const {f,i} of cell.incident){
      if(i===6)for(let j=0;j<6;j++)consider(knot(f,j));
      else {
        consider(knot(f,6));
        consider(knot(f,(i+1)%6));
        consider(knot(f,(i+5)%6));
      }
    }
    prepare(cell);
    if(!cell.area)return 0;
    return Math.max(0,Math.min(limit-top(cell),cell.clearance-cell.thickness))*cell.area;
  }
  function land(cell,volume,closed=0,x,z,room=landingRoom(cell),region){
    if(region && !region.open)return 0;
    const amount=Math.min(room,volume);
    if(!amount)return 0;
    cell.volume+=amount;
    cell.closed+=closed*(amount/volume);
    cell.thickness=cell.volume/cell.area;
    stock.add(cell);
    highest=Math.max(highest,top(cell));
    for(const {f} of cell.incident){
      const p=knot(f,6);
      const id=Math.floor((p.x-grid.minX)/blockWidth)+cols*Math.floor((p.z-grid.minZ)/blockWidth);
      if(!blocks.has(id))blocks.set(id,new Set());
      blocks.get(id).add(f);
      dirty.add(id);
    }
    return amount;
  }
  function transfer(cell,next,x,z,fromY,region){
    const {face,shares}=region;
    // At a crossing, the incoming segment already supplies the height.
    // Snapping up to an unrelated fold's coating relaunches the same grain.
    const y=region.open && !region.dir ? shares.reduce((s,v)=>s+v.weight*top(v.cell),0) : fromY;
    const start={x,y,z};
    // Choose the escape direction once. Pushing excess into the next
    // triangle does not give it a fresh impulse back toward the source.
    let dir=region.dir;
    if(!dir){
      const low=region.rim || (top(cell)>y ? shares.map(s=>s.cell).sort((a,b)=>top(a)-top(b))[0] : next);
      let dx=low.x-x,dz=low.z-z;
      if(Math.hypot(dx,dz)<1e-10){
        dx=next.x-cell.x;dz=next.z-cell.z;
      }
      const length=Math.hypot(dx,dz);
      dir={x:dx/length,z:dz/length};
    }
    const {end,side}=index.exit(face,start,dir);
    const h=sample(face,end.x,end.z);
    if(h.open)end.y=h.shares.reduce((s,v)=>s+v.weight*top(v.cell),0);
    const crossing=index.crossing(start,end);
    const other=crossing?.face??across(face,side);
    if(!other)return {x:end.x+dir.x*1e-7,z:end.z+dir.z*1e-7,y:end.y,via:[end],startY:y,shed:true,dir};
    const q=crossing??end;
    const at=sample(other,q.x,q.z);
    const part=impactShares(at,q.x,q.z,{dir})[0];
    return {x:q.x,y:q.y,z:q.z,destination:part.cell,region:part.region,via:[],startY:y};
  }
  function coatingTriangles(block){
    const positions=[],indices=[],coverage=[],packing=[],vertices=new Map();
    for(const f of blocks.get(block)){
      for(let i=0;i<6;i++){
        if(!wet([knot(f,i),knot(f,(i+1)%6),knot(f,6)]))continue;
        const {triangles,cells}=element(f,i);
        for(const tri of triangles)for(const {p,weights} of tri){
          if(!vertices.has(p)){
            vertices.set(p,positions.length/3);
            let depth=0,ratio=0;
            for(let j=0;j<3;j++){
              const c=cells[j];
              depth+=weights[j]*c.thickness;
              if(c.volume)ratio+=weights[j]*(c.closed/c.volume);
            }
            positions.push(p.x,p.y+depth,p.z);
            coverage.push(depthCoverage(depth),0,0,0);
            packing.push(poreFraction ? ratio*(1-poreFraction)/poreFraction : 0);
          }
          indices.push(vertices.get(p));
        }
      }
    }
    return {positions,indices,coverage,packing};
  }
  return {
    kind:'casting',id:grid.id,pitch:grid.pitch,poreFraction,contact,impactShares,landingRoom,land,transfer,
    pending:0,relax(){},occupied:()=>[...stock],get count(){return stock.size;},
    get changed(){return dirty.size>0;},
    takeDirtyBlocks(all){
      const work=Array.from(all ? blocks.keys():dirty,k=>[k,null]);
      dirty.clear();
      return work;
    },
    coatingTriangles,
  };
}
