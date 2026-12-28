import {size,shape,sideNames} from './body.mjs';
import {vec,dot,add} from './links.mjs';

// Accumulate the lower triangle of J' k J for kinetic mass or an implicit
// spring. Solving in hinge coordinates keeps all link lengths exact.
export function outer(A,j,k) {
  for(let i=0;i<size;i++) {
    if (!j[i]) continue;
    const row=A[i],s=k*j[i];
    for(let l=0;l<=i;l++) row[l]+=s*j[l];
  }
}
export function inertia(g,v,h) {
  const A=Array.from({length:size},vec),f=vec(),com={x:0,y:0,vx:0,vy:0};
  for(const {p,mass:m,j,I} of g.masses) {
    outer(A,p.jx,m);outer(A,p.jy,m);outer(A,j,I);
    add(f,p.jx,-m*p.bx);add(f,p.jy,-m*(shape.gravity+p.by));
    com.x+=m*p.x;com.y+=m*p.y;com.vx+=m*dot(p.jx,v);com.vy+=m*dot(p.jy,v);
  }
  function force(j,amount,k=0,d=0) {
    add(f,j,amount-h*k*dot(j,v));
    if (k||d) outer(A,j,h*(h*k+d));
  }
  return {A,f,com,force};
}

function factor(A) {
  for(let i=0;i<size;i++) {
    const row=A[i];
    for(let j=0;j<=i;j++) {
      let x=row[j];
      for(let k=0;k<j;k++) x-=row[k]*A[j][k];
      if (i===j && !(x>0)) throw Error('Singular body inertia');
      row[j]=i===j?Math.sqrt(x):x/A[j][j];
    }
  }
  return b=>{
    const x=b.slice();
    for(let i=0;i<size;i++) {
      for(let j=0;j<i;j++) x[i]-=A[i][j]*x[j];
      x[i]/=A[i][i];
    }
    for(let i=size-1;i>=0;i--) {
      for(let j=i+1;j<size;j++) x[i]-=A[j][i]*x[j];
      x[i]/=A[i][i];
    }
    return x;
  };
}

// Non-neighbouring points in the same sagittal lane can collide. The two
// projected limbs do not collide with their mirrored counterparts.
function selfContacts(contacts) {
  const pairs=[];
  for(const side of sideNames) {
    const lane=contacts.filter(c=>c.name.startsWith(side));
    const parts=ids=>lane.filter(c=>ids.includes(c.name.slice(side.length)));
    const trunk=contacts.filter(c=>['P','D0','D2','D3','D4','D5','D6','F0','F1','F2','B','V','H'].includes(c.name));
    const hind=parts(['Knee','Ankle','Heel','Toe']),fore=parts(['Elbow','Wrist','Palm','Tip']);
    for(const a of [...hind,...fore]) {
      for(const b of hind.includes(a)?[...trunk,...fore]:trunk) {
        const dx=a.p.x-b.p.x,dy=a.p.y-b.p.y,r=a.radius+b.radius;
        if(dx*dx+dy*dy>=r*r) continue;
        const length=Math.hypot(dx,dy);
        if (length===0) throw Error('Coincident collision centers');
        const n=vec();
        add(n,a.p.jx,dx/length);add(n,b.p.jx,-dx/length);
        add(n,a.p.jy,dy/length);add(n,b.p.jy,-dy/length);
        pairs.push({n,gap:length-r});
      }
    }
  }
  return pairs;
}

export function integrate(s,g,system,h) {
  const {q,v}=s, {A,f}=system;
  const solve=factor(A),delta=solve(f);
  add(v,delta,h);
  const rows=[];
  const response=j=>{
    const dv=solve(j);
    return {j,dv,inverse:1/dot(j,dv),impulse:0};
  };
  for(const {name,pad,p,radius} of g.contacts) {
    const gap=p.y-radius;
    if (gap>0 && gap+h*dot(p.jy,v)>.001) continue;
    rows.push({name,pad,normal:response(p.jy),tangent:response(p.jx),gap});
  }
  for(const {n,gap} of selfContacts(g.contacts)) rows.push({normal:response(n),gap});
  function project(r,lower,upper,bias=0) {
    const old=r.impulse;
    r.impulse=Math.max(lower,Math.min(upper,old-(dot(r.j,v)+bias)*r.inverse));
    add(v,r.dv,r.impulse-old);
  }
  // Project normal and Coulomb impulses together. The local normal load
  // bounds friction, including on the trunk. No tangential target motion.
  for(let iteration=0;iteration<24;iteration++) for (const row of rows) {
    const {normal,tangent,gap}=row;
    project(normal,0,Infinity,gap*(gap<0?.25:1)/h);
    if(tangent) project(tangent,-shape.mu*normal.impulse,shape.mu*normal.impulse);
  }
  for(let i=0;i<size;i++) q[i]+=h*v[i];
  s.contacts=rows.filter(r=>r.tangent && r.normal.impulse>0).map(r=>({
    name:r.name,pad:r.pad,normal:r.normal.impulse,tangent:r.tangent.impulse,slip:dot(r.tangent.j,v),
  }));
}
