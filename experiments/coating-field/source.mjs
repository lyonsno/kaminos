// Fracture layout and weathering are authored in a periodic material plane.
// Each pre-existing paint island is moment-loaded from its own chipped edge.
import { arrestLength, coatingFinish } from '../coating-peel/source.mjs';

const period = 2;
const tau = Math.PI * 2;
const {palette, enamel, under, primer, oxide} = coatingFinish;
const clamp = x => Math.max(0,Math.min(1,x));
const mix = (a,b,t) => a + (b-a)*t;
const sites = [
  [-.91,-.75],[-.34,-.83],[.47,-.83],[.91,-.27],
  [-.46,-.11],[.24,-.28],[-.86,.41],[-.35,.68],[.27,.42],[.8,.83],
  [-.065,-.44],[.09,-.56],[-.22,-.49],[.04,-.29],
];
const modulus = (x,n) => (x % n + n) % n;
function hash(x,z) {
  let h = Math.imul(x+57,374761393) + Math.imul(z+19,668265263);
  h = Math.imul(h ^ (h>>>13),1274126177);
  return ((h ^ (h>>>16))>>>0)/4294967296;
}
function noise(x,z,n) {
  x = (x+1)*n/period; z = (z+1)*n/period;
  const i=Math.floor(x), j=Math.floor(z), u=x-i, v=z-j;
  const a=u*u*(3-2*u), b=v*v*(3-2*v);
  const sample=(dx,dz)=>hash(modulus(i+dx,n),modulus(j+dz,n));
  return mix(mix(sample(0,0),sample(1,0),a),mix(sample(0,1),sample(1,1),a),b);
}
function ground(x,z) {
  const grain=noise(x,z,37), broad=noise(x+.12,z-.2,8);
  const vein=Math.exp(-((Math.sin(Math.PI*(z+.14*Math.sin(Math.PI*x)+.07*Math.sin(3*Math.PI*x)))/.072)**2));
  return .023*(broad-.5)+.009*(grain-.5)+.006*(noise(x-.08,z,17)-.5)+.009*vein;
}
function weather(x,z) {
  const vein=Math.exp(-((Math.sin(Math.PI*(z+.14*Math.sin(Math.PI*x)+.07*Math.sin(3*Math.PI*x)))/.09)**2));
  return clamp(.91*noise(x,z,13)+.36*noise(x+.1,z,43)+.22*noise(x,z,4)-.26+.27*vein);
}
function warp([x,z]) {
  return [x+.095*(noise(x,z,5)-.5)+.027*(noise(x,z,19)-.5),
    z+.093*(noise(x+.31,z-.27,5)-.5)+.028*(noise(x-.12,z+.45,17)-.5)];
}
function cellBoundary(index) {
  const [cx,cz]=sites[index];
  let ring=[[cx-2,cz-2],[cx+2,cz-2],[cx+2,cz+2],[cx-2,cz+2]];
  for(let tx=-1;tx<=1;tx++)for(let tz=-1;tz<=1;tz++)for(const [id,[sx,sz]] of sites.entries()) {
    if(id===index && tx===0 && tz===0)continue;
    const nx=sx+tx*period-cx,nz=sz+tz*period-cz;
    const offset=(nx*nx+nz*nz)*.5;
    const dist=([x,z])=>(x-cx)*nx+(z-cz)*nz-offset;
    const clipped=[];
    for(let i=0;i<ring.length;i++){
      const p=ring[i],q=ring[(i+1)%ring.length],a=dist(p),b=dist(q);
      if(a<=0)clipped.push(p);
      if((a<0&&b>0)||(a>0&&b<0))clipped.push([mix(p[0],q[0],a/(a-b)),mix(p[1],q[1],a/(a-b))]);
    }
    ring=clipped;
  }
  // Tiny edges at near-collinear bisector meetings have no separate crack front.
  return ring.filter((p,i)=>Math.hypot(p[0]-ring[(i+1)%ring.length][0],p[1]-ring[(i+1)%ring.length][1])>1e-9);
}
function freeEdge(index) {
  const [cx,cz]=sites[index], ring=cellBoundary(index), points=[], boundary=[];
  const erosion=[.033,.11,.025,.04,.048,.09,.045,.065,.028,.04,.13,.16,.09,.19][index];
  for(let i=0;i<ring.length;i++){
    const a=ring[i],b=ring[(i+1)%ring.length];
    const segments=Math.max(2,Math.ceil(Math.hypot(a[0]-b[0],a[1]-b[1])/.075));
    for(let j=0;j<segments;j++){
      const x=mix(a[0],b[0],j/segments),z=mix(a[1],b[1],j/segments);
      const chip=erosion*(.48+1.15*noise(x+.13*index,z,17));
      points.push(warp([mix(x,cx,chip),mix(z,cz,chip)]));
      boundary.push(warp([x,z]));
    }
  }
  return {edge:points,boundary};
}

const templates=sites.map((_,id)=>{
  const center=warp(sites[id]), {edge,boundary}=freeEdge(id),angle=tau*hash(id,7);
  const dx=Math.cos(angle),dz=Math.sin(angle);
  const axial=edge.map(([x,z])=>(x-center[0])*dx+(z-center[1])*dz);
  const tip=Math.max(...axial),span=tip-Math.min(...axial);
  // A weathered zone has weaker bonding and a larger applied edge moment.
  // Several enamel islands beyond it stay nearly seated at the same global load.
  const exposure=[.70,.35,.43,.86,.96,.85,1,.55,.35,.46,.82,.95,.99,.72][id];
  const moment=(.19+.075*hash(id,5))*exposure,rigidity=.038+.021*hash(id,8);
  return {id,center,edge,boundary,dx,dz,tip,span,moment,rigidity};
});
const rings=[.23,.43,.60,.72,.82,.90,.96,1];
const thickness=(x,z)=>.010+.006*noise(x,z,21);
const normal=(a,b)=> {
  const n=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const l=Math.hypot(...n);return n.map(c=>c/l);
};
const subtract=(a,b)=>a.map((v,i)=>v-b[i]);
const offset=(p,n,h)=>p.map((v,i)=>v+n[i]*h);
function surfaceNormal(sample,x,z) {
  const e=.001;
  return normal(subtract(sample(x,z+e),sample(x,z-e)),subtract(sample(x+e,z),sample(x-e,z)));
}
const base=(x,z)=>[x,ground(x,z),z];
function flakeState(t,cycle,peakLoad) {
  const load=peakLoad*(cycle<=1?cycle:2-cycle), peak=peakLoad*Math.min(cycle,1);
  const starter=.026+.015*hash(t.id,2);
  const frontAt=m=>Math.min(.76*t.span,arrestLength(m,t.rigidity,starter,.035,1.00+.66*hash(t.id,4)));
  const peelLength=frontAt(peak*t.moment);
  const shape=(x,z)=>{
    const u=x-t.center[0],v=z-t.center[1];
    const cross=(-u*t.dz+v*t.dx)/t.span;
    const local=clamp(1-.95*(cross-.08)**2);
    const s=Math.max(0,u*t.dx+v*t.dz-t.tip+frontAt(peak*t.moment*local));
    const k=load*t.moment*local/t.rigidity;
    const h=ground(x,z)+.0008;
    if(!s||k===0)return [x,h,z];
    const a=k*s,back=Math.sin(a)/k-s;
    return [x+back*t.dx,h+2*Math.sin(.5*a)**2/k,z+back*t.dz];
  };
  return {shape,peelLength};
}
function sheetVertex(t,state,x,z,r) {
  const p=state.shape(x,z),rest=[x,ground(x,z)+.0008,z];
  const n=surfaceNormal(state.shape,x,z),rn=surfaceNormal(base,x,z);
  const h=thickness(x,z);
  const wear=clamp(.72*noise(x,z,5)+.44*noise(x+.1,z,26)+.16*hash(t.id,4)-.13-.21*r**9);
  const tint=weather(x,z);
  return [0,.43,1].map(f=>({
    p:offset(p,n,h*f),rest:offset(rest,rn,h*f),
    n:f===0?n.map(k=>-k):n, uv:[x,z], paint:enamel(wear), oxide:oxide(tint),
    underside:under(.65*tint+.35*wear), primer:primer(tint)
  }));
}
function tri(out,id,surface,vertices,material,wall=false) {
  const [a,b,c]=vertices.map(v=>v.p);
  const face=wall?normal(subtract(b,a),subtract(c,a)):null;
  out.push({identity:id,surface,materialIndex:vertices[0][material],a,b,c,
    rest:vertices.map(v=>v.rest),finish:vertices.map(v=>({normal:face??v.n,uv:v.uv,color:palette[v[material]].color}))});
}
function layerPatch(out,t,cycle,peakLoad) {
  const state=flakeState(t,cycle,peakLoad), [cx,cz]=t.center, count=t.edge.length;
  let last=[sheetVertex(t,state,cx,cz,0)];
  for(const [ri,r] of rings.entries()){
    const next=t.edge.map(([x,z])=>sheetVertex(t,state,mix(cx,x,r),mix(cz,z,r),r));
    for(let i=0;i<count;i++){
      const j=(i+1)%count;
      const wedges=ri===0?[[last[0],next[i],next[j]]]:
        [[last[i],next[i],next[j]],[last[i],next[j],last[j]]];
      for(const [k,w] of wedges.entries()){
        const id='flake-'+t.id+'/'+ri+'/'+i+'/'+k;
        tri(out,id+'/paint','paint',[w[0][2],w[2][2],w[1][2]],'paint');
        tri(out,id+'/underside','underside',w.map(v=>v[0]),'underside');
      }
      if(ri===rings.length-1){
        for(const [layer,surface] of [[0,'primer'],[1,'enamel-edge']]){
          const a=next[i],b=next[j],key='flake-'+t.id+'/rim/'+i+'/'+surface;
          const mat=layer===0?'primer':'paint';
          tri(out,key+'/0',surface,[a[layer],a[layer+1],b[layer]],mat,true);
          tri(out,key+'/1',surface,[a[layer+1],b[layer+1],b[layer]],mat,true);
        }
      }
    }
    last=next;
  }
  return {flake:t.id,peelLength:state.peelLength};
}
// The baked oxide and seated underside share every triangle over a flake's
// footprint. A ring of exposed oxide closes the space to the shared fracture.
// This preserves contact over face interiors as well as at their vertices.
function bedVertex(x,z) {
  const p=base(x,z),a=Math.PI*x,b=Math.PI*z;
  return {p,rest:p,n:surfaceNormal(base,x,z),oxide:oxide(weather(x,z)),
    uv:[.46*Math.sin(a)+.18*Math.sin(a+b+.8),.48*Math.sin(b+.63)+.17*Math.cos(a-b)]};
}
function bedMesh(out,t) {
  const [cx,cz]=t.center, count=t.edge.length;
  let last=[bedVertex(cx,cz)];
  for(const [ri,r] of [...rings,null].entries()) {
    const next=r===null?t.boundary.map(([x,z])=>bedVertex(x,z)):
      t.edge.map(([x,z])=>bedVertex(mix(cx,x,r),mix(cz,z,r)));
    for(let i=0;i<count;i++){
      const j=(i+1)%count,id='bed/'+t.id+'/'+ri+'/'+i;
      if(ri===0)tri(out,id+'/0','oxide',[last[0],next[j],next[i]],'oxide');
      else{
        tri(out,id+'/0','oxide',[last[i],next[j],next[i]],'oxide');
        tri(out,id+'/1','oxide',[last[i],last[j],next[j]],'oxide');
      }
    }
    last=next;
  }
}
export function createCoatingField({cycle=1,repeat=true,peakLoad=1}={}) {
  if(!Number.isFinite(cycle)||cycle<0||cycle>2)throw Error('Load cycle must be in [0, 2]');
  if(!Number.isFinite(peakLoad)||peakLoad<0||peakLoad>1)throw Error('Peak load must be in [0, 1]');
  if(typeof repeat!=='boolean')throw Error('Repeated field must be true or false');
  const tile=[];
  for(const t of templates)bedMesh(tile,t);
  const flakes=templates.map(t=>layerPatch(tile,t,cycle,peakLoad));
  tile.sort((a,b)=>a.materialIndex-b.materialIndex);
  const offsets=repeat?[-1,0,1]:[0],triangles=[];
  for(const tx of offsets)for(const tz of offsets){
    const shift=([x,y,z])=>[x+period*tx,y,z+period*tz];
    for(const t of tile)triangles.push({...t,identity:tx+','+tz+'/'+t.identity,
      a:shift(t.a),b:shift(t.b),c:shift(t.c),rest:t.rest.map(shift)});
  }
  return {schema:'kaminos.periodic-coating-field.v1',period,config:peakLoad===1?{cycle,repeat}:{cycle,repeat,peakLoad},triangles,materials:palette,
    mechanics:{flakes,period,physicalTiles:offsets.length**2}};
}
