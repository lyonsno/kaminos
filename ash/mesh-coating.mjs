// Live fallout on a fixed casting. Subdivide each projected metal triangle
// into six triangles using its corners, edge midpoints and centre. A knot
// holds material over one third of each incident triangle's projected area.
// The resulting linear depth integrates to the amount held at the knots.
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
    c.area+=area(f)/(i===6?3:9);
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
      else {
        // A free edge has zero depth. Resume the vertical fall a micron
        // outside it, so the next query can find a lower piece of metal.
        const s=1e-6/run(p,q);
        mid.exit={x:mid.x-(q.z-p.z)*s,y:mid.y,z:mid.z+(q.x-p.x)*s};
      }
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
    return [
      {cell:knot(f,2*first),weight:weights[first]-weights[middle]},
      {cell:knot(f,2*((last+1)%3)+1),weight:2*(weights[middle]-weights[last])},
      {cell:knot(f,6),weight:3*Math.max(0,weights[last])},
    ];
  }
  function contact(x,z,ceiling=Infinity,bottom=-Infinity){
    if(bottom>highest)return null;
    let hit=null;
    index.trace(x,z,(face,base)=>{
      if(base>ceiling || (!patches.has(face) && base<bottom))return;
      const shares=sample(face,x,z);
      const y=base+shares.reduce((h,s)=>h+s.weight*s.cell.thickness,0);
      // A falling packet can start the step inside new stock. The bare
      // metal is still below it. A point query keeps its strict ceiling.
      if((y>ceiling && bottom===-Infinity) || y<bottom || (hit && hit.y>=y))return;
      hit={cell:{x,y,z,shares},y};
    });
    return hit;
  }
  function impactShares({shares}){
    // Open rims only carry runoff. Start the deposit on the adjacent
    // interior metal and let the repose limit determine the excess.
    const live=shares.filter(({cell,weight})=>weight>0 && !cell.exit && !cell.rim);
    if(!live.length)return [{cell:shares[2].cell,weight:1}];
    const total=live.reduce((n,s)=>n+s.weight,0);
    const edge=shares[1];
    return live.map(({cell,weight})=>({cell,weight:weight/total,
      // On the outer half of an exposed face, let excess run back out
      // along the landing triangle instead of crossing the bar first.
      region:edge.cell.exit && edge.weight>=weight ? edge.cell : undefined,
    }));
  }

  // Every outgoing step is an edge of the same fan. A full knot sends
  // excess to the lowest reachable neighbour, one glide at a time. Rising
  // neighbours can support a subsequent dose. No search to a distant rim.
  function landingRoom(cell){
    let limit=Infinity;
    function consider(c){
      if(c.rim)return;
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
    return Math.max(0,limit-top(cell))*cell.area;
  }
  function land(cell,volume,closed=0,x,z,room=landingRoom(cell)){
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
  function transfer(cell,next,x,z,fromY,rim){
    if(rim && rim.y<=fromY)return {...rim.exit,via:[{x:rim.x,y:rim.y,z:rim.z}],startY:fromY,shed:true};
    const via=[{x:cell.x,y:top(cell),z:cell.z}];
    if(next.exit){
      via.push({x:next.x,y:next.y,z:next.z});
      return {...next.exit,via,startY:fromY,shed:true};
    }
    return {x:next.x,y:top(next),z:next.z,via,startY:fromY,destination:next};
  }
  function coatingTriangles(block){
    const positions=[],indices=[],coverage=[],packing=[];
    const vertices=new Map();
    function vertex(c){
      if(!vertices.has(c)){
        vertices.set(c,positions.length/3);
        positions.push(c.x,top(c),c.z);
        coverage.push(depthCoverage(c.thickness),0,0,0);
        packing.push(poreFraction && c.volume ? c.closed/c.volume*(1-poreFraction)/poreFraction : 0);
      }
      return vertices.get(c);
    }
    for(const f of blocks.get(block)){
      const centre=knot(f,6);
      for(let i=0;i<6;i++){
        const tri=[knot(f,i),knot(f,(i+1)%6),centre];
        if(wet(tri))indices.push(...tri.map(vertex));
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
