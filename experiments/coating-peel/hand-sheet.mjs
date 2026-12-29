// A displacement-controlled cohesive sheet. Each triangular facet keeps three
// material points. Adhesive tethers join facets to steel; breakable edge welds
// join facets to one another. Both failures persist in material coordinates.
// Lengths and rupture thresholds are specimen units, not calibrated steel data.
const nx=32, nz=20;
export const noise=(x,z)=>Math.sin(2.9*x+.8*Math.sin(3.4*z))*Math.cos(5.2*z-.7*x);
function hash(i,j) {
  const n=Math.sin(i*127.1+j*311.7)*43758.5453;
  return n-Math.floor(n);
}
const maxGap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
const center=points=>({x:points.reduce((s,p)=>s+p.x,0)/3,y:points.reduce((s,p)=>s+p.y,0)/3,z:points.reduce((s,p)=>s+p.z,0)/3});
export function lipEdge(x){return .54+.07*noise(x*2,1.1)+.015*Math.sin(x*24);}
export function bedHeight(x,z){return .006*noise(3*x,3*z)+.002*noise(13*x,10*z);}
function distanceConstraint(a,b,rest,stiffness) {
  const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
  const dist=Math.hypot(dx,dy,dz);
  if(dist<1e-9)return;
  const s=.5*stiffness*(dist-rest)/dist;
  a.x+=dx*s;a.y+=dy*s;a.z+=dz*s;b.x-=dx*s;b.y-=dy*s;b.z-=dz*s;
}
function weld(a,b,k){
  const x=k*(b.x-a.x),y=k*(b.y-a.y),z=k*(b.z-a.z);
  a.x+=x;a.y+=y;a.z+=z;b.x-=x;b.y-=y;b.z-=z;
}
export function weatheredBond(x,z,variation) {
  const inland=lipEdge(x)-z;
  const pin=Math.hypot((x-.025)/.119,(z-.27)/.094)<1;
  const weakWidth=.53+.13*noise(2*x,1)+.047*Math.cos(x*15);
  return {bonded:inland>.112,threshold:pin?.22:inland<weakWidth?.0016+.0013*variation:.115};
}
export function createSheet(bondAt=weatheredBond){
  const grid=[],cells=[],seams=[],pending=new Map();
  for(let j=0;j<=nz;j++)for(let i=0;i<=nx;i++){
    const u=(i+(i>0&&i<nx?.4*(hash(i,j)-.5):0))/nx;
    const v=(j+(j>0&&j<nz?.4*(hash(j+17,i)-.5):0))/nz;
    const x=1.88*(u-.5),z=-.67+(lipEdge(x)+.67)*v;
    const lip=Math.max(0,1-(lipEdge(x)-z)/.12);
    grid.push({x,y:bedHeight(x,z)+.011+.071*lip**2*(.75+.24*noise(3*x,0)),z});
  }
  function facet(ids){
    const rest=ids.map(i=>grid[i]),p=rest.map(q=>({...q})),c=center(rest);
    const bond=bondAt(c.x,c.z,hash(ids[0],ids[2]));
    const cell={id:cells.length,ids,rest,p,prev:p.map(q=>({...q})),c,...bond,removed:false,
      edges:[null,null,null],lengths:rest.map((q,i)=>maxGap(q,rest[(i+1)%3]))};
    cells.push(cell);
    for(let i=0;i<3;i++){
      const s=ids[i],t=ids[(i+1)%3],key=Math.min(s,t)+':'+Math.max(s,t);
      if(!pending.has(key)){pending.set(key,{cell,i});continue;}
      const {cell:other,i:j}=pending.get(key);pending.delete(key);
      const edge={a:other,b:cell,j,i,broken:false,
        limit:.027*(.82+.35*hash(s,t)),span:maxGap(other.rest[(j+2)%3],rest[(i+2)%3])};
      cell.edges[i]=other.edges[j]=edge;seams.push(edge);
    }
  }
  for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){
    const a=j*(nx+1)+i,b=a+1,c=a+nx+1,d=c+1;
    if(hash(i,j)>.5){facet([a,c,d]);facet([a,d,b]);}
    else{facet([a,c,b]);facet([b,c,d]);}
  }
  const adjacent=(c,e)=>e.a===c?e.b:e.a;
  const atEdge=c=>c.edges.some(e=>!e||e.broken);
  const canGrab=c=>c&&!c.removed&&atEdge(c)&&(!c.bonded||(c.threshold<.01&&c.edges.some(e=>e?.broken)));
  const pin=cells.reduce((a,b)=>Math.hypot(a.c.x-.025,a.c.z-.27)<Math.hypot(b.c.x-.025,b.c.z-.27)?a:b).id;
  let hand=null;
  const active=new Set();
  function nearestLip(x,z){
    let closest=-1,d=Infinity;
    for(const c of cells)if(canGrab(c)){
      const ds=Math.hypot(c.c.x-x,c.c.z-z);
      if(ds<d){closest=c.id;d=ds;}
    }
    return closest;
  }
  // The guide and the hand must agree on which paint the lip can carry.
  function gripPatch(start){
    if(!canGrab(start))return null;
    const group=new Set([start]);
    for(const c of group)for(const edge of c.edges){
      if(!edge||edge.broken)continue;
      const n=adjacent(c,edge);
      if(!n.removed&&!n.bonded&&Math.hypot(n.c.x-start.c.x,n.c.z-start.c.z)<.16)group.add(n);
    }
    return group;
  }
  function grab(id){
    if(hand)return false;
    const start=cells[id],group=gripPatch(start);
    if(!group)return false;
    for(const c of group)active.add(c);
    hand={start,delta:[0,0,0],carry:0,grips:[...group].map(c=>({c,origin:c.p.map(p=>({...p}))}))};
    return true;
  }
  function solve(dx,dy,dz){
    for(const c of active)for(let i=0;i<3;i++){
      const q=c.p[i], prev=c.prev[i],vx=q.x-prev.x,vy=q.y-prev.y,vz=q.z-prev.z;
      Object.assign(prev,q);
      if(!c.bonded){q.x+=.93*vx;q.y+=.93*vy;q.z+=.93*vz;}
    }
    for(let k=0;k<20;k++){
      for(const c of active){
        if(c.removed)continue;
        for(let i=0;i<3;i++)distanceConstraint(c.p[i],c.p[(i+1)%3],c.lengths[i],.96);
      }
      const visited=new Set();
      for(const cell of active)for(const e of cell.edges){
        if(!e||e.broken||visited.has(e))continue;
        visited.add(e);
        const {a,b,j,i}=e, a0=a.p[j],a1=a.p[(j+1)%3],b0=b.p[i],b1=b.p[(i+1)%3];
        if(Math.max(maxGap(a0,b1),maxGap(a1,b0))>e.limit){e.broken=true;continue;}
        if(maxGap(a0,b1)+maxGap(a1,b0)>.00015){active.add(a);active.add(b);}
        weld(a0,b1,.46);weld(a1,b0,.46);
        // Weak cross-hinge bending restraint, lost with the weld.
        distanceConstraint(a.p[(j+2)%3],b.p[(i+2)%3],e.span,.22);
      }
      for(const c of active){
        if(c.removed)continue;
        if(c.bonded){
          let opening=0;
          for(let i=0;i<3;i++)opening=Math.max(opening,maxGap(c.p[i],c.rest[i]));
          if(opening>c.threshold)c.bonded=false;
          else for(let i=0;i<3;i++){
            const p=c.p[i],q=c.rest[i];
            p.x+=(q.x-p.x)*.75;p.y+=(q.y-p.y)*.75;p.z+=(q.z-p.z)*.75;
          }
        }
        for(const p of c.p)p.y=Math.max(p.y,bedHeight(p.x,p.z)+.008);
      }
      for(const {c,origin} of hand.grips)for(let i=0;i<3;i++){
        const p=c.p[i],q=origin[i];p.x=q.x+dx;p.y=Math.max(bedHeight(q.x+dx,q.z+dz)+.008,q.y+dy);p.z=q.z+dz;
      }
    }
  }
  function pull(delta){
    if(!hand)throw Error('Catch a free enamel edge first');
    if(!Array.isArray(delta)||delta.length!==3||!delta.every(Number.isFinite))throw Error('Supply a finite local pull vector');
    const from=hand.delta,d=delta.map((v,i)=>v-from[i]);
    const length=Math.hypot(...d),step=.014;
    if(!length)return;
    let travelled=step-hand.carry;
    while(travelled<=length+1e-12){
      solve(...from.map((v,i)=>v+d[i]*travelled/length));
      travelled+=step;
    }
    hand.carry=Math.max(0,step-(travelled-length));
    hand.delta=[...delta];
  }
  function unload(){
    // A short length of unbonded enamel beside a tear relaxes toward its
    // intrinsic curvature. Carry the bend across intact welds only. Seated
    // weak paint has no tear to curl around until the hand makes one.
    for(const c of cells)if(!c.removed)for(let i=0;i<3;i++)Object.assign(c.p[i],c.rest[i]);
    for(const edge of seams)if(edge.broken)for(const [c,i] of [[edge.a,edge.j],[edge.b,edge.i]]){
      if(c.removed||c.bonded)continue;
      const a=c.rest[i],b=c.rest[(i+1)%3],length=c.lengths[i];
      const tx=(b.x-a.x)/length,tz=(b.z-a.z)/length,ox=-tz,oz=tx;
      const reach=.085,k=9,near=new Set([c]);
      for(const f of near){
        for(let v=0;v<3;v++){
          const q=f.rest[v],along=(q.x-a.x)*tx+(q.z-a.z)*tz;
          const inward=-((q.x-a.x)*ox+(q.z-a.z)*oz);
          const arc=reach-Math.hypot(Math.max(0,inward),Math.max(0,-along,along-length));
          if(inward<-.001||arc<=0)continue;
          const y=q.y+(1-Math.cos(k*arc))/k;
          if(y<=f.p[v].y)continue;
          const shrink=arc-Math.sin(k*arc)/k;
          Object.assign(f.p[v],{x:q.x-shrink*ox,y,z:q.z-shrink*oz});
        }
        for(const e of f.edges)if(e&&!e.broken){
          const n=adjacent(f,e);
          if(!n.removed&&!n.bonded&&Math.hypot(n.c.x-c.c.x,n.c.z-c.c.z)<reach+length)near.add(n);
        }
      }
    }
    for(const c of cells)if(!c.removed)for(let i=0;i<3;i++)Object.assign(c.prev[i],c.p[i]);
  }
  function release(){
    if(!hand)return [];
    const piece=new Set([hand.start]);
    for(const c of piece)for(const e of c.edges)if(e&&!e.broken)piece.add(adjacent(c,e));
    const removed=[];
    if(![...piece].some(c=>c.bonded))for(const c of piece){c.removed=true;removed.push(c.id);}
    hand=null;active.clear();
    unload();
    return removed;
  }
  return {cells,seams,pin,nearestLip,grab,pull,release,unload,canGrab,gripPatch,get held(){return hand?.start.id??null;}};
}
