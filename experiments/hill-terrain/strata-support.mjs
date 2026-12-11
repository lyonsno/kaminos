// Small-displacement bonded rigid panels. Each has vertical translation and
// two slopes. The cemented substrate has finite stiffness across the entire bed.
// Partially bedded panels retain finite area-weighted cohesive support.
// Fracture follows the maximum interface traction in static equilibrium.
import {stripWidth} from './strata-source.mjs';
const jointShear=45e6, jointBend=21e6, foundation=180e6;
const shearStrength=95000, bendingStrength=165000;

function factorSPD(L) {
  const n=L.length;
  for(let i=0;i<n;i++){
    for(let j=0;j<=i;j++){
      let v=L[i][j];
      for(let k=0;k<j;k++)v-=L[i][k]*L[j][k];
      if(i===j && !(v>0))throw Error('Unrestrained ledge degree of freedom');
      L[i][j]=i===j?Math.sqrt(v):v/L[j][j];
    }
  }
  return L;
}

function solveFactor(L,x) {
  const n=x.length;
  for(let i=0;i<n;i++){
    for(let j=0;j<i;j++)x[i]-=L[i][j]*x[j];
    x[i]/=L[i][i];
  }
  for(let i=n-1;i>=0;i--){
    for(let j=i+1;j<n;j++)x[i]-=L[j][i]*x[j];
    x[i]/=L[i][i];
  }
  return x;
}
const other=(e,id)=>e.a===id?e.b:e.a;
const sorted=ids=>[...ids].sort((a,b)=>a-b);

// Once an island has lost all joints to firmly bedded neighbours, bound the
// overturning moment its remaining cohesive footing can actually supply.
// For each hull edge compression has a resisting arm of at most zero beyond
// that edge. Integrate the maximum tensile traction over the remaining toes.
const zeroLoad=[0,0,0];
function footingCanHold(ids,slabs,state) {
  const {front}=state;
  const toes=[],points=[];
  let weight=0,mx=0,mz=0;
  for(const id of ids){
    const s=slabs[id],extra=state.contactLoads?.get(id)??zeroLoad;
    const load=s.mass*9.81+extra[0],w=Math.max(0,Math.min(s.b,front[s.row])-s.a);
    weight+=load;mx+=s.center[0]*load+extra[1];mz+=s.center[2]*load+extra[2];
    if(w===0)continue;
    const left=s.vertices[0],right=s.vertices[s.vertices.length/2];
    points.push([left[0],left[2]],[left[0]+w,left[2]],[right[0],right[2]],[right[0]+w,right[2]]);
    toes.push({x:(left[0]+right[0]+w)/2,z:s.center[2],area:w*stripWidth});
  }
  if(!points.length)return false;
  points.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  function half(sequence){
    const h=[];
    for(const p of sequence){
      while(h.length>1){
        const a=h.at(-2),b=h.at(-1);
        if((b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0])>0)break;
        h.pop();
      }
      h.push(p);
    }
    return h.slice(0,-1);
  }
  const hull=[...half(points),...half([...points].reverse())];
  const weakBedTension=45000; // Pa, provisional rock/weak-bed adhesion
  return hull.every(([x,z],i)=>{
    const next=hull[(i+1)%hull.length],dx=next[0]-x,dz=next[1]-z;
    const arm=(px,pz)=>dz*(px-x)-dx*(pz-z); // common edge length cancels
    const overturn=dz*(mx-weight*x)-dx*(mz-weight*z);
    const resistance=toes.reduce((m,t)=>m-weakBedTension*t.area*arm(t.x,t.z),0);
    return overturn<=resistance;
  });
}

// Precompute interface stiffness once. Each spring carries a generalized force
// (vertical force and its two moments). World-space translation cancels.
function prepare(source) {
  for(const e of source.bonds){
    const arms=[e.a,e.b].map(id=>{
      const p=source.slabs[id].center;
      return [1,e.point[0]-p[0],e.point[1]-p[2]];
    });
    const area=e.length*e.thickness,I=e.length*e.thickness**3/12;
    e.springs=[[jointShear*area,arms[0],arms[1]],
      [jointBend*I,[0,1,0],[0,1,0]],[jointBend*I,[0,0,1],[0,0,1]]];
  }
}
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function bedSprings(s,front) {
  const width=Math.max(0,Math.min(s.b,front)-s.a);
  if(!width)return [];
  const left=(s.vertices[0][0]+s.vertices[s.vertices.length/2][0])/2;
  const skew=(s.vertices[s.vertices.length/2][0]-s.vertices[0][0])/stripWidth;
  const springs=[];
  for(const signX of [-1,1])for(const signZ of [-1,1]){
    const z=signZ*stripWidth/Math.sqrt(12);
    const x=left+width*(.5+signX/Math.sqrt(12))+skew*z;
    springs.push([foundation*width*stripWidth/4,[1,x-s.center[0],z]]);
  }
  return springs;
}

function equilibrium(source,state,active) {
  const ids=sorted(active),index=new Map(ids.map((id,i)=>[id,3*i])),n=3*ids.length;
  // Contact loads change every physics tick. The stiffness for a given set
  // of attached panels lasts until the cut, a bond, or the occupancy changes.
  const version=state.front.join(',')+'|'+state.broken.size+'|'+state.gone.size;
  if(state.factorVersion!==version){state.factors=new Map();state.factorVersion=version;}
  const key=ids.join(','),prior=state.factors.get(key);
  const K=prior?null:Array.from({length:n},()=>new Float64Array(n)),f=new Float64Array(n);
  const edges=new Set();
  function spring(k,terms,known=0){
    for(const [i,a] of terms){
      f[i]-=k*a*known;
      if(K)for(const [j,b] of terms)K[i][j]+=k*a*b;
    }
  }
  for(const id of ids){
    const s=source.slabs[id],i=index.get(id);
    const load=state.contactLoads?.get(id)??zeroLoad;
    f.set(load,i);f[i]+=s.mass*9.81;
    for(const [k,v] of bedSprings(s,state.front[s.row]))spring(k,v.map((a,j)=>[i+j,a]));
    for(const e of s.edges)if(!state.broken.has(e.id)&&!state.gone.has(other(e,id)))edges.add(e);
  }
  for(const e of [...edges].sort((a,b)=>a.id-b.id)){
    for(const [k,a,b] of e.springs){
      const terms=[];let known=0;
      for(const [id,arm,sign] of [[e.a,a,1],[e.b,b,-1]]){
        if(index.has(id))arm.forEach((v,j)=>terms.push([index.get(id)+j,sign*v]));
        else known+=sign*dot(arm,state.displacement[id]);
      }
      spring(k,terms,known);
    }
  }
  const factor=prior??factorSPD(K);
  if(!prior)state.factors.set(key,factor);
  const x=solveFactor(factor,f);
  for(const id of ids)state.displacement[id]=x.slice(index.get(id),index.get(id)+3);
  return edges;
}

function residual(source,state,id,checked) {
  const s=source.slabs[id],u=state.displacement[id],r=[...(state.contactLoads?.get(id)??zeroLoad)];
  r[0]+=s.mass*9.81;
  for(const [k,v] of bedSprings(s,state.front[s.row])){
    const force=k*dot(v,u);
    for(let j=0;j<3;j++)r[j]-=force*v[j];
  }
  for(const e of s.edges){
    if(state.broken.has(e.id)||state.gone.has(other(e,id)))continue;
    checked.add(other(e,id));
    for(const [k,a,b] of e.springs){
      const force=k*(dot(a,state.displacement[e.a])-dot(b,state.displacement[e.b]));
      for(let j=0;j<3;j++)r[j]+=force*(e.a===id?-a[j]:b[j]);
    }
  }
  const width=Math.min(s.b-s.a,stripWidth);
  return Math.max(Math.abs(r[0]),Math.hypot(r[1],r[2])/width)/(s.mass*9.81);
}

// An intact contact to a fully bedded slab prevents rigid-body overturning
// of this island; its finite mechanical response is still solved below.
function floating(source,state,seeds,checked) {
  const loose=[],seen=new Set(),{slabs}=source;
  for(const seed of seeds){
    if(seen.has(seed)||state.gone.has(seed))continue;
    const queue=[seed],island=new Set([seed]);
    let bedded=false;
    for(let i=0;i<queue.length&&!bedded;i++){
      const id=queue[i],s=slabs[id];checked.add(id);
      if(state.front[s.row]>=s.b||seen.has(id)){bedded=true;break;}
      for(const e of s.edges){
        const j=other(e,id);
        if(state.broken.has(e.id)||state.gone.has(j)||island.has(j))continue;
        island.add(j);queue.push(j);
      }
    }
    if(bedded){for(const id of island)seen.add(id);continue;}
    const ids=sorted(island);
    if(!footingCanHold(ids,slabs,state)){loose.push(ids);ids.forEach(id=>state.gone.add(id));}
    ids.forEach(id=>seen.add(id));
  }
  return loose;
}

export function seatLedge(source,state) {
  prepare(source);
  state.displacement=source.slabs.map(()=>new Float64Array(3));
  equilibrium(source,state,new Set(source.slabs.map(s=>s.id)));
  state.baseline=state.displacement.map(u=>u.slice());
}

export function resolveCut(source,state,dirty,mode) {
  const {slabs}=source,{broken,gone}=state;
  if(!state.displacement)seatLedge(source,state);
  const seeds=new Set(mode==='whole'?slabs.map(s=>s.id):dirty);
  const active=new Set([...seeds].filter(id=>!gone.has(id)));
  const checked=new Set(active),solved=new Set(),freed=[],failures=[];
  let maxDemand=0,beddedResponseM=0;
  for(;;){
    freed.push(...floating(source,state,active,checked));
    for(const id of gone)active.delete(id);
    if(!active.size)break;
    active.forEach(id=>solved.add(id));
    const edges=equilibrium(source,state,active),collar=new Set();
    for(const e of edges)for(const id of [e.a,e.b])if(!active.has(id))collar.add(id);
    let expanded=false;
    for(const id of collar){
      checked.add(id);
      // Compare unbalanced force and moment with this slab's weight and span.
      // The whole-ledge reference ignores this experimental tolerance entirely.
      if(residual(source,state,id,checked)>.003){active.add(id);expanded=true;}
    }
    if(expanded)continue;
    let worst=null;
    for(const e of edges){
      const delta=e.springs.map(([,a,b])=>dot(a,state.displacement[e.a])-dot(b,state.displacement[e.b]));
      const demand=Math.hypot(jointShear*delta[0]/shearStrength,
        jointBend*e.thickness*.5*Math.hypot(delta[1],delta[2])/bendingStrength);
      maxDemand=Math.max(maxDemand,demand);
      if(demand>1&&(!worst||demand>worst.demand||(demand===worst.demand&&e.id<worst.id)))worst={id:e.id,demand};
    }
    if(!worst)break;
    broken.add(worst.id);failures.push(worst.id);
    const e=source.bonds[worst.id];active.add(e.a);active.add(e.b);
  }
  for(const id of solved)if(state.front[slabs[id].row]>=slabs[id].b)
    beddedResponseM=Math.max(beddedResponseM,Math.abs(state.displacement[id][0]-state.baseline[id][0]));
  return {checked:sorted(checked),solved:sorted(solved),freed,failures,maxDemand,beddedResponseM};
}
