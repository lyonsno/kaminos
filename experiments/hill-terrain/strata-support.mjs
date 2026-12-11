// Small-displacement bonded rigid panels. Each has vertical translation and
// two slopes. An intact, fully bedded panel is clamped by the bonded substrate.
// Partially bedded panels retain finite area-weighted cohesive support.
// Fracture follows the maximum interface traction in static equilibrium.
import {stripWidth} from './strata-source.mjs';
const jointShear=45e6, jointBend=21e6, foundation=180e6;
const shearStrength=95000, bendingStrength=165000;

function solveSPD(K, rhs) {
  const n=rhs.length, L=K.map(row=>row.slice()), x=rhs.slice();
  for(let i=0;i<n;i++){
    for(let j=0;j<=i;j++){
      let v=L[i][j];
      for(let k=0;k<j;k++)v-=L[i][k]*L[j][k];
      if(i===j && !(v>0))throw Error('Unrestrained ledge degree of freedom');
      L[i][j]=i===j?Math.sqrt(v):v/L[j][j];
    }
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
function footingCanHold(ids,slabs,front) {
  const toes=[],points=[];
  let weight=0,mx=0,mz=0;
  for(const id of ids){
    const s=slabs[id],load=s.mass*9.81,w=Math.max(0,front[s.row]-s.a);
    weight+=load;mx+=s.center[0]*load;mz+=s.center[2]*load;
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
    const overturn=weight*arm(mx/weight,mz/weight);
    const resistance=toes.reduce((m,t)=>m-weakBedTension*t.area*arm(t.x,t.z),0);
    return overturn<=resistance;
  });
}

export function resolveCut(source,state,dirty,mode) {
  const {slabs}=source, {front,broken,gone}=state;
  const free=id=>front[slabs[id].row]<slabs[id].b;
  const seeds=mode==='whole'?slabs.map(s=>s.id):sorted(dirty);
  const checked=new Set(), solved=new Set(), freed=[], failures=[];
  let maxDemand=0;
  // Re-evaluate each unsupported connected patch and its actual bedded edge.
  // After a seam breaks this traversal can split it into new components.
  for(;;){
    const seen=new Set(), loose=[];
    let worst=null;
    for(const seed of seeds){
      if(gone.has(seed)||seen.has(seed))continue;
      checked.add(seed);
      if(!free(seed))continue;
      const ids=[], queue=[seed], edges=new Set();seen.add(seed);
      let fixedNeighbour=false;
      for(let q=0;q<queue.length;q++){
        const id=queue[q],s=slabs[id];ids.push(id);checked.add(id);solved.add(id);
        for(const e of s.edges){
          const j=other(e,id);
          if(broken.has(e.id)||gone.has(j))continue;
          edges.add(e);checked.add(j);
          if(!free(j)){fixedNeighbour=true;continue;}
          if(!seen.has(j)){seen.add(j);queue.push(j);}
        }
      }
      ids.sort((a,b)=>a-b);
      if(!fixedNeighbour && !footingCanHold(ids,slabs,front)){loose.push(ids);continue;}
      const index=new Map(ids.map((id,i)=>[id,3*i])),n=3*ids.length;
      const K=Array.from({length:n},()=>new Float64Array(n)),f=new Float64Array(n);
      const springs=[];
      function term(id, coefficients) {
        if(!index.has(id))return [];
        return coefficients.map((v,i)=>[index.get(id)+i,v]);
      }
      function spring(terms,k){
        for(const [i,a] of terms)for(const [j,b] of terms)K[i][j]+=k*a*b;
      }
      for(const id of ids){
        const s=slabs[id], width=Math.max(0,front[s.row]-s.a);
        f[index.get(id)]=s.mass*9.81;
        if(!width)continue;
        // Four Gauss points integrate the cemented rectangular footing.
        for(const signX of [-1,1])for(const signZ of [-1,1]){
          const z=signZ*stripWidth/Math.sqrt(12);
          const left=(s.vertices[0][0]+s.vertices[s.vertices.length/2][0])/2;
          const skew=(s.vertices[s.vertices.length/2][0]-s.vertices[0][0])/stripWidth;
          const x=left+width*(.5+signX/Math.sqrt(12))+skew*z;
          spring(term(id,[1,x-s.center[0],z]),foundation*width*stripWidth/4);
        }
      }
      for(const e of [...edges].sort((a,b)=>a.id-b.id)){
        const terms=(coeff)=>[...term(e.a,coeff(slabs[e.a])),...term(e.b,coeff(slabs[e.b]).map(x=>-x))];
        const v=terms(s=>[1,e.point[0]-s.center[0],e.point[1]-s.center[2]]);
        const rx=terms(()=>[0,1,0]),rz=terms(()=>[0,0,1]);
        const area=e.length*e.thickness,I=e.length*e.thickness**3/12;
        spring(v,jointShear*area);spring(rx,jointBend*I);spring(rz,jointBend*I);
        springs.push({e,v,rx,rz});
      }
      const x=solveSPD(K,f), elong=t=>t.reduce((sum,[i,a])=>sum+a*x[i],0);
      for(const {e,v,rx,rz} of springs){
        const shear=Math.abs(jointShear*elong(v));
        const bend=jointBend*e.thickness*.5*Math.hypot(elong(rx),elong(rz));
        const demand=Math.hypot(shear/shearStrength,bend/bendingStrength);
        maxDemand=Math.max(maxDemand,demand);
        if(demand>1&&(!worst||demand>worst.demand||(demand===worst.demand&&e.id<worst.id)))worst={id:e.id,demand};
      }
    }
    for(const group of loose){group.forEach(id=>gone.add(id));freed.push(group);}
    if(!worst)break;
    broken.add(worst.id);failures.push(worst.id);
    // A released connection can change loads on both of its former sides.
    const e=source.bonds[worst.id];seeds.push(e.a,e.b);
  }
  return {checked:sorted(checked),solved:sorted(solved),freed,failures,maxDemand};
}
