// Live fallout on a fixed casting. Subdivide each projected metal triangle
// into six triangles using its corners, edge midpoints and centre. The linear depth
// integrates to the amount held, including on partially covered triangles.
import {ashRepose} from './support-footprint.mjs';
import {depthCoverage} from './deposit-fringe.mjs';

const area=f=>{
  const [a,b,c]=f.points;
  return ((b.z-a.z)*(c.x-a.x)-(b.x-a.x)*(c.z-a.z))*.5;
};
const top=c=>c.y+c.thickness;
const run=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
// A clipped edge can match only part of another one. A single common
// point cannot carry a deposit across a rib. Work in the support plane.
function joined(a,b){
  for(let i=0;i<3;i++){
    const p=a[i].p,q=a[(i+1)%3].p;
    const dx=q.x-p.x,dz=q.z-p.z,len=Math.hypot(dx,dz);
    const onLine=r=>Math.abs(dx*(r.z-p.z)-dz*(r.x-p.x))<=1e-10*len;
    const along=r=>((r.x-p.x)*dx+(r.z-p.z)*dz)/len;
    for(let j=0;j<3;j++){
      const r=b[j].p,s=b[(j+1)%3].p;
      if(onLine(r) && onLine(s) && Math.min(len,along(r))-Math.max(0,along(s))>1e-10)return true;
    }
  }
  return false;
}

// Only share a knot through a common edge. Two banks touching at a single
// point, or two metal layers at the same XZ, must have independent stock.
function across(f,k){
  const other=f.next[k];
  return other?.next.includes(f) ? other : null;
}

export function meshCoating(grid,index,poreFraction) {
  const patches=new Map(),stock=new Set(),dirty=new Set(),blocks=new Map();
  // A cast face already emits six triangles before clipping. Group their
  // centres two bins across so a hit doesn't rebuild the neighbouring bars.
  // All groups still share one draw and every incident face is invalidated.
  const blockWidth=2*grid.pitch,cols=Math.ceil(grid.width/2);
  let highest=grid.bareMaxY,bulkVolume=0;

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
      if(other?.bearing)share(mid,other,2*other.next.indexOf(face)+1);
      else mid.rim=mid.openEdge=true;
      return mid;
    }
    const corner=node(p);
    share(corner,face,i);
    for(const {f,i:j} of corner.incident) {
      for(const side of [j/2,(j/2+2)%3]){
        const other=across(f,side);
        if(!other?.bearing){corner.rim=true;continue;}
        const at=other.points.findIndex(v=>v.equals(p));
        if(!slots(other)[at*2])share(corner,other,at*2);
      }
    }
    return corner;
  }

  // The largest barycentric coordinate picks the corner, the smallest
  // picks the opposite edge. These are the exact weights of the drawn fan.
  function sample(f,x,z){
    if(!f.bearing)return {face:f,open:false,shares:[]};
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
    const open=!el || localize(el,shares,x,z);
    return {shares,j,open,face:f};
  }
  function localize(el,shares,x,z){
    const tri=el.whole ? el.triangles[0] : el.triangles.find(tri=>tri.every(({p:a},i)=>{
      const b=tri[(i+1)%3].p;
      return (b.x-a.x)*(z-a.z)-(b.z-a.z)*(x-a.x)<=1e-14;
    }));
    if(!tri)return false;
    if(tri.local)for(const share of shares)share.cell=tri.local.get(share.cell)??share.cell;
    return true;
  }
  function contact(x,z,ceiling=Infinity,bottom=-Infinity){
    if(bottom>highest)return null;
    let hit=null;
    index.trace(x,z,(face,base)=>{
      if(base>ceiling || (!patches.has(face) && base<bottom))return;
      if(face.shell && index.inMetal(x,base+1e-10,z))return;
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
    // A slide still starts at the exact first hit. A steep face has
    // no resting basis and never inherits stock from a shared corner.
    if(!face.bearing)return [{cell:{area:0},weight:1,region:{face,shares,dir,open:false}}];
    // Open rims only carry runoff. Start the deposit on the adjacent
    // interior metal and let the repose limit determine the excess.
    for(const {cell} of shares)if(!cell.rim)prepare(cell);
    const open=localize(element(face,j),shares,x,z);
    let live=shares.filter(({cell,weight})=>weight>0 && !cell.rim);
    if(!live.length)live.push({cell:shares[2].cell,weight:1});
    if(dir && live.length>1){
      // An already moving fragment keeps a single trajectory. Subdivide
      // the original impact only, never each leg of the same spill.
      live=[live.reduce((a,b)=>a.weight>=b.weight ? a:b)];
    }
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

    for(const polygon of pieces){
      const vertices=polygon.map(vertex);
      for(let i=2;i<vertices.length;i++){
        const tri=[vertices[0],vertices[i-1],vertices[i]];
        const [a,b,c]=tri.map(v=>v.p);
        const part=((b.z-a.z)*(c.x-a.x)-(b.x-a.x)*(c.z-a.z))/6;
        if(part<=1e-18)continue;
        tri.part=part;
        triangles.push(tri);
      }
    }
    return fan.elements[j]={triangles,cells,depth:clearance,whole:pieces[0]===cells};
  }
  function prepare(cell){
    if(cell.clearance!==undefined)return;
    cell.clearance=Infinity;
    const pieces=[];
    let cut=false;
    for(const {f,i} of cell.incident){
      for(const j of (i===6 ? [0,1,2,3,4,5] : [i,(i+5)%6])){
        const el=element(f,j),k=el.cells.indexOf(cell);
        if(!el.whole)cut=true;
        for(const tri of el.triangles)pieces.push({tri,k,depth:el.depth,cells:el.cells});
      }
    }
    // Only a cut can disconnect the fan. Split the basis before the
    // first hit so the drawn thickness and the next catch stay local.
    let local=cell;
    while(pieces.length){
      const group=cut ? [pieces.pop()] : pieces.splice(0);
      if(cut)for(const a of group)for(let j=pieces.length-1;j>=0;j--){
        if(joined(a.tri,pieces[j].tri))group.push(pieces.splice(j,1)[0]);
      }
      local.faces=group;
      for(const {tri,k,depth} of group){
        if(local!==cell)(tri.local??=new Map()).set(cell,local);
        for(const v of tri)local.area+=tri.part*v.weights[k];
        local.clearance=Math.min(local.clearance,depth);
      }
      if(pieces.length)local={...node(cell),incident:cell.incident,clearance:Infinity};
    }
  }
  // Projected support is the integral of the linear hat times three
  // on an uncut fan. Never count more than the connected polygon area.
  function neighbours(cell){
    if(cell.ring)return cell.ring;
    prepare(cell);
    const ring=[];
    let area=0;
    if(cell.area)for(const {tri,cells} of cell.faces){
      area+=tri.part*3;
      for(const root of cells){
        // Empty neighbours have zero thickness. Don't clip a second
        // ring of metal just to read that zero. A future first hit can
        // split the neighbour, so resolve its bank on this triangle.
        const c=tri.local?.get(root)??root;
        if(c!==cell)ring.push({root,tri,rise:ashRepose*run(c,cell)});
      }
    }
    cell.depth=Math.min(cell.clearance,ashRepose*Math.sqrt(Math.min(area,3*cell.area)));
    return cell.ring=ring;
  }

  function landingRoom(cell){
    if(!cell.incident)return 0;
    let limit=Infinity;
    for(const {root,tri,rise} of neighbours(cell)){
      const c=tri.local?.get(root)??root;
      if(c.rim && !c.openEdge && c.y>=cell.y)continue;
      const crest=top(c)+rise;
      if(crest<limit){limit=crest;cell.next=c;}
    }
    return Math.max(0,Math.min(limit-top(cell),cell.depth-cell.thickness))*cell.area;
  }
  function land(cell,volume,closed=0,x,z,room=landingRoom(cell),region){
    // The search made no reservation. Only on arrival may the packet
    // use the remaining headroom, with its own proportion of closed space.
    if(region?.pressed)return pocket(region,volume,closed,false,true);
    if(!cell.area || (region && !region.open))return 0;
    // Another arrival can have built pressure against this wall since
    // the simultaneous intake was apportioned.
    const depth=Math.min(cell.depth,(region?.dir?.head??Infinity)-cell.y);
    const amount=Math.max(0,Math.min(room,volume,(depth-cell.thickness)*cell.area));
    if(!amount)return 0;
    cell.volume+=amount;
    bulkVolume+=amount;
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
  // A jam can support more than the lowest open edge would. Only
  // the connected footprint under this contact can take that pressure.
  // The skin's projected area and its actual headroom bound the depth.
  function pocket(region,volume,closed,probe=false,partial=false){
    if(!region.open)return 0;
    let room=0;
    const cells=[],seen=new Set();
    function include(c){
      if(c.rim || !c.area || seen.has(c))return;
      seen.add(c);
      neighbours(c);
      const depth=Math.min(c.depth,(region.dir?.head??Infinity)-c.y);
      const spare=(depth-c.thickness)*c.area;
      if(spare>Number.EPSILON*c.depth*c.area){room+=spare;cells.push({c,spare});}
    }
    for(const {cell:c} of region.shares)include(c);
    if(room<volume)for(const {cell:c} of region.shares){
      if(!c.area)continue;
      for(const {root,tri,rise} of neighbours(c)){
        if(root.rim || root.y>top(c)+rise)continue;
        prepare(root);
        include(tri.local?.get(root)??root);
      }
    }
    if(!room || (!partial && room<volume))return 0;
    const held=Math.min(volume,room);
    if(probe)return held;
    closed*=held/volume;
    volume=held;
    for(const item of cells){
      const {c,spare}=item;
      const amount=item===cells.at(-1) ? volume : Math.min(volume,spare*(volume/room));
      if(!amount)continue;
      const space=closed*(amount/volume);
      land(c,amount,space,c.x,c.z,amount);
      volume-=amount;closed-=space;room-=spare;
    }
    return held;
  }

  // A free lip can be a vertex where several folds end. Test the short
  // step into air and the start of the fall against the entire casting.
  function freeLip(a,dir,shell=true){
    const touching=new Set();
    if(!shell)index.trace(a.x,a.z,(f,y)=>{if(Math.abs(a.y-y)<1e-8)touching.add(f);});
    for(const [u,v] of [[0,0],[1,0],[0,1],[0,-1],[-1,0]]){
      const dx=(u*dir.x-v*dir.z)*1e-7,dz=(u*dir.z+v*dir.x)*1e-7;
      const below={x:a.x+dx,y:a.y-1e-7,z:a.z+dz};
      // Don't slip under a steep sheet meeting this lip. A separate
      // roof overhead leaves the same gap open.
      if(!shell){
        let covered=false;
        index.trace(below.x,below.z,(f,y)=>{if(y>=below.y && touching.has(f))covered=true;});
        if(covered)continue;
      }
      if(contact(below.x,below.z,a.y+ashRepose*run(a,below)+1e-10,below.y) || index.inMetal(below.x,below.y,below.z) ||
         index.inMetal(a.x+dx/2,a.y-5e-8,a.z+dz/2) || index.crossing(a,below) || index.blocked(a,below))continue;
      return {x:below.x,z:below.z,y:a.y,via:[],startY:a.y,shed:true,dir};
    }
  }

  // Intersecting pieces of a casting also make creases, even where
  // their source triangles share no vertex. Keep these points on the
  // immutable metal, so revisiting a fold cannot grow the search graph.
  const seams=new WeakMap();
  function foldPoints(f){
    if(seams.has(f))return seams.get(f);
    const points=[...f.points];
    for(let i=0;i<3;i++){
      const a=f.points[i],b=f.points[(i+1)%3];
      for(const [p,q] of [[a,b],[b,a]]){
        const joint=index.crossing(p,q);
        if(joint && joint.u>1e-8 && joint.u<1-1e-8)points.push(joint);
      }
    }
    seams.set(f,points);
    return points;
  }
  // Pressure travels along connected creases to the first available
  // pocket or open lip. Capacity is checked again at actual arrival.
  function alongFold(start,dir,volume,region){
    const queue=[{p:start,head:dir.head}],seen=new Map();
    const lift=ashRepose*Math.cbrt(volume);
    for(const entry of queue){
      const {p:a,head}=entry;
      let goal;
      index.trace(a.x,a.z,(f,h)=>{
        if(goal)return;
        // The incoming leg can stop inside a coating. Its own bearing
        // triangle still leads to the crease. At later vertices, only
        // coincident metal is connected, even under a thick deposit.
        if(Math.abs(h-a.y)>1e-8){
          if(entry.prev || f!==region.face || !region.open || h>a.y)return;
          const coat=region.shares.reduce((v,s)=>v+s.weight*s.cell.thickness,0);
          if(h+coat<a.y-1e-8)return;
        }
        if(entry.prev && f.bearing){
          const at=impactShares(sample(f,a.x,a.z),a.x,a.z,{dir:{...dir,head}})[0];
          const room=pocket(at.region,volume,0,true,true);
          if(room){
            const via=[];
            for(let e=entry.prev;e.prev;e=e.prev)via.push(e.p);
            goal={x:a.x,y:h,z:a.z,via:via.reverse(),startY:start.y,
              destination:at.cell,region:{...at.region,pressed:true}};
            return;
          }
        }
        const points=f.shell ? foldPoints(f) : f.points;
        for(const b of points){
          const nextHead=Math.min(head,b.y+lift);
          if(seen.get(b)>=nextHead || b.y>head || b.y>a.y+ashRepose*run(a,b)+1e-9 ||
             index.blocked(a,b) || index.crossing(a,b))continue;
          if(f.shell && (index.inMetal((a.x+b.x)/2,(a.y+b.y)/2+1e-10,(a.z+b.z)/2) ||
             index.inMetal(b.x,b.y+1e-10,b.z)))continue;
          seen.set(b,nextHead);
          queue.push({p:b,prev:entry,head:nextHead});
        }
      });
      if(goal)return goal;
      // Once the local fold is full, an actual drain is preferable to
      // crossing the entire bar to find another place to press ash into.
      if(entry.prev && a.y<=start.y){
        const drop=freeLip(a,{x:dir.x,z:dir.z,turns:dir.turns,trail:dir.trail},region.face.shell);
        if(drop){
          for(let e=entry;e.prev;e=e.prev)drop.via.push(e.p);
          drop.via.reverse();
          drop.startY=start.y;
          return drop;
        }
      }
    }
  }

  function transfer(cell,next,x,z,fromY,region,volume,closed){
    const {face,shares}=region;
    // At a crossing, the incoming segment already supplies the height.
    // Snapping up to an unrelated fold's coating relaunches the same grain.
    const y=region.open && !region.dir ? shares.reduce((s,v)=>s+v.weight*top(v.cell),0) : fromY;
    const start={x,y,z};
    next??=shares.map(s=>s.cell).filter(c=>c!==cell).sort((a,b)=>top(a)-top(b))[0];
    // Choose the escape direction once. Pushing excess into the next
    // triangle does not give it a fresh impulse back toward the source.
    let dir=region.dir;
    if(!dir && !face.bearing)dir=face.downhill;
    if(!dir){
      const low=region.rim || (top(cell)>y ? shares.map(s=>s.cell).sort((a,b)=>top(a)-top(b))[0] : next);
      let dx=low.x-x,dz=low.z-z;
      if(Math.hypot(dx,dz)<1e-10){
        dx=next.x-cell.x;dz=next.z-cell.z;
      }
      const length=Math.hypot(dx,dz);
      dir={x:dx/length,z:dz/length};
    }
    // A continuous glide has the same pressure limit as a jammed fold.
    // Descending lowers that ceiling. Traversing another triangle or
    // unloading part of the parcel cannot raise it again.
    const lift=ashRepose*Math.cbrt(volume);
    dir={...dir,head:Math.min(dir.head??Infinity,y+lift)};
    // Revisiting a face at another point is ordinary runoff. Detect
    // return to the same directed contact, even after a partial unload.
    // Brent's doubling intervals use one anchor per moving fragment.
    const last=dir.trail;
    const returning=last && last.face===face && run(last,start)<1e-8 && Math.abs(last.y-y)<1e-8 &&
      Math.abs(last.dx-dir.x)+Math.abs(last.dz-dir.z)<1e-8;
    const trail=last && !returning && ++last.steps<last.span ? last :
      {x,y,z,face,dx:dir.x,dz:dir.z,span:last && !returning ? last.span*2 : 1,steps:0};
    function outlet(bearing,face=region.face){
      bearing={...bearing,trail,head:dir.head};
      const {end,side}=index.exit(face,start,bearing);
      const h=sample(face,end.x,end.z);
      if(h.open){
        const crest=h.shares.reduce((s,v)=>s+v.weight*top(v.cell),0);
        // A full coat resists a glide but cannot force it through the
        // metal or lift it higher than the repose slope.
        end.y=Math.max(end.y,Math.min(crest,y+ashRepose*run(start,end)));
      }
      const crossing=index.crossing(start,end);
      const q=crossing??end;
      const limit=Math.min(dir.head,start.y+ashRepose*run(q,start));
      if(q.y>limit+1e-9 || index.blocked(start,q))return null;
      // No crossing lies strictly between start and q. Check the open
      // interval too, since contact at both ends can hide an entire glide
      // inside a thin fold. A glide on an exposed face belongs to the air.
      if(face.shell && index.inMetal((x+q.x)/2,(y+q.y)/2+1e-10,(z+q.z)/2))return null;
      bearing.head=Math.min(dir.head,q.y+lift);
      const other=crossing?.face??across(face,side);
      if(!other){
        const x=end.x+bearing.x*1e-7,z=end.z+bearing.z*1e-7;
        // An unmatched edge can still abut another ledge. Starting free
        // fall one epsilon below the seam would skip that ledge entirely.
        // Trace the actual fall offset. The plate may slope down, or
        // already be carrying ash above the outgoing grain. In the
        // latter case catch it at entry height without lifting it.
        // A shallow uphill face rises across the step too. Permit only
        // a climb the metal itself makes from this seam. The coating
        // above that metal cannot give the packet a second impulse.
        const ledge=contact(x,z,end.y+ashRepose*1e-7+1e-10,end.y-1e-7);
        if(ledge && ledge.cell.face!==face && ledge.cell.face.bearing){
          const base=ledge.cell.shares.reduce((h,s)=>h+s.cell.y*s.weight,0);
          const at=impactShares(ledge.cell,x,z,{dir:bearing})[0];
          return {x,z,y:Math.max(base,Math.min(end.y,ledge.y)),via:[end],startY:y,destination:at.cell,region:at.region};
        }
        if(face.shell && index.inMetal(x,end.y-1e-7,z))return null;
        // Keep the outgoing heading for the next collision. Air breaks
        // the pressure connection to every knot on this ledge.
        return {x,z,y:end.y,via:[end],startY:y,shed:true,dir:{x:bearing.x,z:bearing.z,turns:bearing.turns,trail}};
      }
      const at=sample(other,q.x,q.z);
      const part=impactShares(at,q.x,q.z,{dir:bearing})[0];
      return {x:q.x,y:q.y,z:q.z,destination:part.cell,region:part.region,via:[],startY:y};
    }
    const straight=!returning && outlet(dir);
    if(straight)return straight;
    if(pocket({...region,dir},volume,closed))return {retained:true};
    // Preserve the blocked faces across short detachments. A second
    // reversal at the same wall needs a different path out of the fold.
    const turns=dir.turns??new Set();
    const reversing=returning || turns.has(face) || (!face.bearing && dir.turned);
    if(reversing){
      const turn=alongFold(start,{...dir,trail},volume,region);
      if(turn)return turn;
    }
    turns.add(face);
    if(!dir.turned){
      const options=[];
      for(const [u,v] of [[0,1],[0,-1],[-1,0]]){
        const target=outlet({x:u*dir.x-v*dir.z,z:u*dir.z+v*dir.x,turned:true,turns});
        if(target)options.push(target);
      }
      if(options.length)return options.sort((a,b)=>a.y-b.y)[0];
    }
    // At a seam the face pointing uphill may share only a vertex
    // with a supporting ledge. Pressure acts at that same point.
    const contacted=[region];
    let caught=false;
    index.trace(x,z,(other,h)=>{
      if(caught || !other.bearing || other===face || Math.abs(h-y)>1e-8)return;
      const at=sample(other,x,z);
      const hit=impactShares(at,x,z,{dir})[0];
      contacted.push(hit.region);
      caught=pocket(hit.region,volume,closed);
    });
    if(caught)return {retained:true};
    if(!face.bearing){
      const lower=outlet({...face.downhill,turned:true,turns});
      if(lower && lower.y<y-1e-8)return lower;
    }
    // A fold can turn the fall several times. If gravity points out
    // of this edge into free space, leave along the downhill normal at
    // the current level. Check the entire short step before detaching.
    if(!face.bearing){
      const heading=face.downhill;
      const step=Math.cbrt(volume);
      const end={x:x+step*heading.x,z:z+step*heading.z,y};
      if(!index.blocked(start,end) && !index.crossing(start,end) &&
         !index.inMetal((x+end.x)/2,y,(z+end.z)/2) &&
         !index.inMetal(end.x,y-1e-7,end.z) &&
         !contact(end.x,end.z,y-1e-7,y-1e-7)){
        return {...end,via:[],startY:y,shed:true,dir:{...heading,turns,trail}};
      }
    }
    if(face.shell){
      const drop=freeLip(start,{x:dir.x,z:dir.z,turns,trail});
      if(drop)return drop;
    }
    // A clipped shelf may have no room where it meets the wall.
    // Turn onto its free side along the metal instead of asking
    // the wall to carry the packet past the end of its own face.
    let escape;
    for(const seat of contacted){
      const f=seat.face;
      if(!f.bearing)continue;
      const centre=knot(f,6);
      const dx=centre.x-x,dz=centre.z-z,d=Math.hypot(dx,dz);
      if(d<=1e-9)continue;
      const exit=outlet({x:dx/d,z:dz/d,turned:true,turns},f);
      if(exit && run(start,exit)>1e-8 && (!escape || exit.y<escape.y))escape=exit;
    }
    if(escape)return escape;
    const turn=!reversing && alongFold(start,{...dir,trail},volume,region);
    return turn || {blocked:true,startY:y};
  }
  function coatingTriangles(block){
    const positions=[],indices=[],coverage=[],packing=[],vertices=new Map();
    for(const f of blocks.get(block)){
      for(let i=0;i<6;i++){
        const el=slots(f).elements?.[i];
        if(!el)continue;
        for(const tri of el.triangles){
          const cells=tri.local ? el.cells.map(c=>tri.local.get(c)??c) : el.cells;
          if(!cells.some(c=>c.volume>0))continue;
          for(const v of tri){
            const {p,weights}=v,key=tri.local ? v : p;
            if(!vertices.has(key)){
              vertices.set(key,positions.length/3);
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
            indices.push(vertices.get(key));
          }
        }
      }
    }
    return {positions,indices,coverage,packing};
  }
  return {
    kind:'casting',id:grid.id,pitch:grid.pitch,poreFraction,contact,impactShares,landingRoom,land,transfer,
    get bulkVolume(){return bulkVolume;},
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
