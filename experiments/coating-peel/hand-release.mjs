// Free motion uses the sheet's stretch and cross-hinge rest lengths. Welded
// corners are now one particle (the same average seen on the skin). Only the
// hand can break more bonds. Units and damping belong to this specimen.
export const step=1/60;
const gravity=5.5, drag=.96, thickness=.016;

export function connected(start){
  const piece=new Set([start]);
  for(const c of piece)for(const e of c.edges)if(e&&!e.broken){
    const n=e.a===c?e.b:e.a;
    if(!n.removed)piece.add(n);
  }
  return piece;
}

export function detached(cells){
  const attached=new Set(cells.filter(c=>c.bonded&&!c.removed));
  for(const c of attached)for(const e of c.edges)if(e&&!e.broken){
    const n=e.a===c?e.b:e.a;
    if(!n.removed)attached.add(n);
  }
  return cells.filter(c=>!c.removed&&!attached.has(c));
}

// Vertical contact against the top of other paint. A loose
// flake can land on the intact film or another flake. A flap still joined
// to the film flexes against the bed. This is a one-sided support model.
function support(cells,awake,islands){
  // Size bins to the widest supporting triangle, including restored panels.
  const bins=new Map(),radius=thickness/2;
  let width=.08;
  for(const c of cells)if(!c.removed&&!awake.has(c))for(const p of c.p){
    width=Math.max(width,Math.abs(p.x-c.p[0].x),Math.abs(p.z-c.p[0].z));
  }
  const bin=x=>Math.floor(x/width);
  for(const c of cells)if(!c.removed&&!awake.has(c)){
    const x=c.p.map(q=>q.x),z=c.p.map(q=>q.z);
    const i0=bin(Math.min(...x)-radius),j0=bin(Math.min(...z)-radius);
    const ni=bin(Math.max(...x)+radius)-i0,nj=bin(Math.max(...z)+radius)-j0;
    const rim=c.edges.flatMap((edge,i)=>edge&&!edge.broken?[]:[[c.p[i],c.p[(i+1)%3]]]);
    const face={points:c.p,rim,island:islands?.get(c)};
    for(let i=0;i<=ni;i++)for(let j=0;j<=nj;j++){
      const key=(i0+i)+','+(j0+j);
      if(!bins.has(key))bins.set(key,[]);
      bins.get(key).push(face);
    }
  }
  return (x,z,y,exclude,ceiling=Infinity)=>{
    for(const {points:[a,b,c],rim,island} of bins.get(bin(x)+','+bin(z))??[]){
      if(exclude&&island===exclude)continue;
      const u=b.x-a.x,v=b.z-a.z,w=c.x-a.x,t=c.z-a.z,det=u*t-v*w;
      if(Math.abs(det)<1e-10)continue;
      const m=((x-a.x)*t-(z-a.z)*w)/det,n=((z-a.z)*u-(x-a.x)*v)/det;
      if(m>=0&&n>=0&&m+n<=1){
        const h=a.y+m*(b.y-a.y)+n*(c.y-a.y);
        if(h<=ceiling)y=Math.max(y,h+thickness+.001);
        continue;
      }
      // A corner has a half-thickness footprint. It stays supported
      // alongside a cut until its rounded underside clears the rim.
      for(const [p,q] of rim){
        const dx=q.x-p.x,dz=q.z-p.z;
        const k=Math.min(1,Math.max(0,((x-p.x)*dx+(z-p.z)*dz)/(dx*dx+dz*dz||1)));
        const h2=radius*radius-(x-p.x-k*dx)**2-(z-p.z-k*dz)**2;
        const h=p.y+k*(q.y-p.y);
        if(h2>0&&h<=ceiling)y=Math.max(y,h+radius+Math.sqrt(h2)+.001);
      }
    }
    return y;
  };
}

export function otherFlakes(cells,load){
  const seen=new Set(load),flakes=[];
  for(const c of detached(cells))if(!seen.has(c)){
    const piece=connected(c);
    for(const f of piece)seen.add(f);
    flakes.push(piece);
  }
  return flakes;
}

// Follow loads up the stack while the supporting faces are still in
// place. A single corner on the mat cannot keep a strip asleep when
// its other contacts change. A chip resting on the strip follows it.
function supportedLoads(loose,base,onContact){
  let layer=[...base],remaining=loose;
  while(layer.length&&remaining.length){
    const below=support(layer,new Set());
    layer=[];
    remaining=remaining.filter(chip=>{
      let rise=-Infinity;
      for(const c of chip)for(const p of c.p)rise=Math.max(rise,below(p.x,p.z,-Infinity,null,p.y)-p.y);
      if(rise<-.0008)return true;
      onContact(chip,rise);
      layer.push(...chip);
      return false;
    });
  }
  return remaining;
}

export function wakeLoads(loose,base,awake){
  return supportedLoads(loose,base,chip=>{for(const c of chip)awake.add(c);});
}

// One pointer event can span several spatial solves. Project first
// contact before the supporting face can pass through a chip. Translate
// the whole chip to preserve its shape and leave velocity to the clock.
export function liftSupported(loose,base,awake){
  supportedLoads(loose,base,(chip,rise)=>{
    if(rise<=0)return;
    for(const c of chip){
      awake.add(c);
      for(let i=0;i<3;i++){
        c.prev[i].y+=rise;c.p[i].y+=rise;
      }
    }
  });
}

// Admit resting support from the bed up. Neither an overhang nor two
// unsupported flakes leaning on one another can hold a stack in the air.
export function wakeUnsupported(cells,awake,bedHeight,held=new Set()){
  const excluded=new Set([...awake,...held]);
  let pending=otherFlakes(cells,[]).filter(piece=>![...piece].some(c=>excluded.has(c)));
  pending=wakeLoads(pending,excluded,awake);
  for(const c of awake)excluded.add(c);
  for(const piece of pending)for(const c of piece)excluded.add(c);
  while(pending.length){
    const floor=support(cells,excluded);
    const floating=pending.filter(piece=>{
      const supported=[...piece].some(f=>f.p.some(q=>
        q.y<=floor(q.x,q.z,bedHeight(q.x,q.z)+thickness/2,null,q.y)+.0008));
      if(supported)for(const c of piece)excluded.delete(c);
      return !supported;
    });
    if(floating.length===pending.length)break;
    pending=floating;
  }
  for(const piece of pending)for(const c of piece)awake.add(c);
}

function constrain({a,b,length,k}){
  const x=b.x-a.x,y=b.y-a.y,z=b.z-a.z,d=Math.sqrt(x*x+y*y+z*z);
  if(d<1e-10)return;
  const s=k*(1-length/d)/(a.massInv+b.massInv);
  if(a.massInv){a.x+=x*s;a.y+=y*s;a.z+=z*s;}
  if(b.massInv){b.x-=x*s;b.y-=y*s;b.z-=z*s;}
  // A rooted overhang resists changes in its slope relative to the
  // substrate. Project a difference in rise, never an absolute height.
  if(a.rooted&&b.rooted){
    const bend=.18*((b.y-a.y)-(b.restY-a.restY))/(a.massInv+b.massInv);
    a.y+=bend*a.massInv;b.y-=bend*b.massInv;
  }
}

export function fallingSheet(cells,seams,awake,bedHeight,clock={},held=[]){
  const free=new Set(detached(cells)),floor=support(cells,new Set([...awake,...held]));
  // Moving faces can still support a different piece. Index them at the
  // beginning of each step and use their previous vertical order to decide
  // which one is above. Otherwise a moving support vanishes on contact.
  const islands=new Map(),mobile=[...awake,...held];
  for(const c of mobile)if(free.has(c)&&!islands.has(c)){
    for(const f of connected(c))islands.set(f,c);
  }
  const stacked=islands.size&&mobile.some(c=>islands.get(c)!==islands.get(mobile[0]));
  let moving;
  // Approximate the bonded edge as clamped across the short weathered
  // overhang. Lose that restraint wherever a tear or debonding cuts all
  // original shortest paths to adhesion. Long flaps still bend at hinges.
  const rooted=new Set(cells.filter(c=>c.bonded&&!c.removed));
  for(const c of rooted)for(const edge of c.edges)if(edge&&!edge.broken){
    const n=edge.a===c?edge.b:edge.a;
    if(!n.removed&&n.reach===c.reach+1)rooted.add(n);
  }
  const roots=weldedCorners(cells,seams),nodes=new Map(),links=[];
  function node(c,i){return nodes.get(roots[c.id*3+i]);}
  for(const c of cells)if(!c.removed)for(let i=0;i<3;i++){
    const id=roots[c.id*3+i];
    if(!nodes.has(id))nodes.set(id,{corners:[],massInv:1,free:free.has(c),island:islands.get(c)});
    const a=nodes.get(id);
    a.corners.push([c,i]);
    if(rooted.has(c)){a.rooted=true;a.restY=c.rest[i].y;}
    if(!awake.has(c))a.massInv=0;
  }
  const particles=[...nodes.values()].filter(a=>a.massInv);
  if(!particles.length)return null;
  for(const a of nodes.values()){
    // Initially a hand-loaded weld can still have finite strain. On a
    // resumed step the corners coincide, so use the exact stored value.
    const [[c,i]]=a.corners;
    for(const key of ['x','y','z']){
      const value=c.p[i][key];
      a[key]=a.corners.every(([b,j])=>b.p[j][key]===value)?value:
        a.corners.reduce((s,[b,j])=>s+b.p[j][key],0)/a.corners.length;
    }
  }
  const link=(a,b,length,k)=>{if(a.massInv||b.massInv)links.push({a,b,length,k});};
  for(const c of cells)if(awake.has(c)){
    for(let i=0;i<3;i++)link(node(c,i),node(c,(i+1)%3),c.lengths[i],.82);
  }
  for(const {a,b,i,j,span,broken} of seams)if(!broken&&!a.removed&&!b.removed){
    link(node(a,(j+2)%3),node(b,(i+2)%3),span,.23);
  }
  function surface(a,x,z){
    const bed=bedHeight(x,z)+thickness/2;
    if(!a.free)return bed;
    const fixed=floor(x,z,bed,null,a.y0);
    return moving?moving(x,z,fixed,a.island,a.y0):fixed;
  }
  const state={awake,remainder:clock.remainder??0,quiet:clock.quiet??0,tick};
  function tick(){
    if(stacked)moving=support(mobile,new Set(),islands);
    for(const a of particles){
      const [[c,i]]=a.corners,prev=c.prev[i];
      a.x0=a.x;a.y0=a.y;a.z0=a.z;
      a.x+=drag*(a.x-prev.x);a.y+=drag*(a.y-prev.y)-gravity*step*step;a.z+=drag*(a.z-prev.z);
    }
    for(let n=0;n<5;n++){
      for(const l of links)constrain(l);
      for(const a of particles){
        a.bottom=surface(a,a.x,a.z);
        if(a.y<a.bottom){
          // Below a steep rim, meet its side. Projecting onto its top
          // would pump energy into the sheet on every crossing.
          if(a.bottom>a.y0+.0004){
            const prior=surface(a,a.x0,a.z0);
            if(a.bottom>prior+.0004){
              a.x=a.x0;a.z=a.z0;a.bottom=prior;
              if(a.y>=prior)continue;
            }
          }
          // Use the normal correction to bound tangential friction. This
          // holds a resting fold without damping the arc through the air.
          const dx=a.x-a.x0,dz=a.z-a.z0;
          const friction=Math.min(1,.62*(a.bottom-a.y)/(Math.hypot(dx,dz)||1));
          a.x-=friction*dx;a.z-=friction*dz;
          a.bottom=surface(a,a.x,a.z);
          a.y=Math.max(a.y,a.bottom);
        }
      }
    }
    let motion=0;
    for(const a of particles){
      const dx=a.x-a.x0,dy=a.y-a.y0,dz=a.z-a.z0;
      motion=Math.max(motion,dx*dx+dy*dy+dz*dz);
      const ground=a.y===a.bottom;
      for(const [c,i] of a.corners){
        const p=c.p[i],prev=c.prev[i];
        p.x=a.x;p.y=a.y;p.z=a.z;
        prev.x=ground?a.x-.28*dx:a.x0;prev.y=ground?a.y:a.y0;prev.z=ground?a.z-.28*dz:a.z0;
      }
    }
    // Require sustained rest rather than stopping at a turning point.
    state.quiet=motion<.00038**2?state.quiet+1:0;
    return state.quiet>=10;
  }
  return state;
}

export function weldedCorners(cells,seams,parent=new Int32Array(3*cells.length)){
  for(let i=0;i<parent.length;i++)parent[i]=i;
  function find(i){while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}return i;}
  function join(a,b){parent[find(a)]=find(b);}
  for(const {a,b,i,j,broken} of seams)if(!broken&&!a.removed&&!b.removed){
    join(3*a.id+j,3*b.id+(i+1)%3);join(3*a.id+(j+1)%3,3*b.id+i);
  }
  for(let i=0;i<parent.length;i++)parent[i]=find(i);
  return parent;
}
