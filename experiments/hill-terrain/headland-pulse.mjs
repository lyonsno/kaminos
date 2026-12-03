import {drainage} from './formation.mjs';
import {terrainHeight} from './watershed-ground.mjs';
import {rotate} from './volume-model.mjs';

// Each ray intersects the actual rotated half spaces. A connected stack can
// block shallow runoff. Water can pass under a slab with a clear basal opening.
export function bedObstruction(g,bodies,poses,exported,contact){
 const columns=new Map(),N=g.n*g.n,obstruction=new Float64Array(N),blocked=new Float64Array(N);
 for(const [b,body] of bodies.entries()){
  if(exported[b])continue;
  const [cx,cy,cz,...q]=poses[b];
  const planes=body.solid.planes.map(([x,y,z,d])=>[...rotate(q,[x,y,z]),d]);
  const radius=Math.max(...body.solid.faces.flatMap(f=>f.vertices.map(p=>Math.hypot(...p))));
  const x0=Math.max(0,Math.floor((cx-radius-g.x0)/g.dx)),x1=Math.min(g.n-1,Math.ceil((cx+radius-g.x0)/g.dx));
  const z0=Math.max(0,Math.floor((cz-radius-g.z0)/g.dz)),z1=Math.min(g.n-1,Math.ceil((cz+radius-g.z0)/g.dz));
  for(let z=z0;z<=z1;z++)for(let x=x0;x<=x1;x++)for(let ray=0;ray<4;ray++){
   const wx=g.x0+(x+(ray%2-.5)*.5)*g.dx,wz=g.z0+(z+((ray>>1)-.5)*.5)*g.dz;
   let lo=-Infinity,hi=Infinity;
   for(const [a,b,c,d] of planes){
    const h=d-a*(wx-cx)-c*(wz-cz);
    if(Math.abs(b)<1e-9){if(h<0){hi=-Infinity;break;}}
    else if(b>0)hi=Math.min(hi,cy+h/b);
    else lo=Math.max(lo,cy+h/b);
   }
   if(hi<=lo)continue;
   const key=(z*g.n+x)*4+ray;
   if(!columns.has(key))columns.set(key,{bed:terrainHeight(contact,wx,wz),spans:[]});
   columns.get(key).spans.push([lo,hi]);
  }
 }
 for(const [key,{bed,spans}] of columns){
  let head=bed;
  for(const [lo,hi] of spans.sort((a,b)=>a[0]-b[0])){
   if(lo>head+.025)break; // 2.5 cm shallow-flow clearance
   head=Math.max(head,hi);
  }
  const i=Math.floor(key/4);
  if(head>bed){obstruction[i]+=(head-bed)/4;blocked[i]+=.25;}
 }
 return {obstruction,blocked};
}

// Net flux crossing each west–east transect, per unit uniform rainfall.
// A northbound reach subtracts from its transect; the flux centroid gives a
// physical distance for diversion and for downstream reconvergence.
function crossings(g,route,bankLip){
 const sections=Array.from({length:g.n-1},()=>({area:0,centerX:0,bankDischargeArea:0}));
 for(let i=0;i<route.area.length;i++){
  const z=Math.floor(i/g.n);
  for(let k=0;k<4;k++){
   const edge=4*i+k,j=route.targets[edge];
   if(j<0)continue;
   const nextZ=Math.floor(j/g.n);
   if(nextZ===z)continue;
   const row=sections[Math.min(z,nextZ)],flux=16*route.area[i]*route.weights[edge]*(nextZ-z);
   const x=g.x0+.5*g.dx*((i%g.n)+(j%g.n));
   row.area+=flux;row.centerX+=flux*x;
   if(bankLip){
    const near=Math.min(z,nextZ);
    const mouth=g.x0+(.5+.5*(bankLip[near]+bankLip[near+1]))*g.dx;
    // Integrate unit-rain discharge through a metre-wide wetted bank reach.
    row.bankDischargeArea+=flux*Math.max(0,1-Math.abs(x-mouth));
   }
  }
 }
 for(const row of sections)row.centerX/=row.area;
 return sections;
}

export function runPulse(section,poses,exported,includePile,bankLip){
 const {ground:g,forcing,model}=section,N=g.n*g.n;
 if(poses.length!==model.bodies.length||exported.length!==poses.length||poses.some(p=>p.length!==7||!p.every(Number.isFinite)||Math.abs(Math.hypot(...p.slice(3))-1)>.001))throw Error('Incomplete or invalid rock poses for runoff');
 const {obstruction,blocked}=bedObstruction(g,includePile?model.bodies:[],poses,exported,model.ground??g);
 const surface=new Float64Array(N*4);
 for(let i=0;i<N;i++)surface[4*i]=(g.heights[i]+obstruction[i])/4;
 const route=drainage(surface,forcing),deposit=new Float64Array(N),sources={},cellArea=g.dx*g.dz;
 for(const [unit,inventory] of Object.entries(g.pendingFines)){
  const load=inventory.slice(),account={available:0,stored:0,exported:0};
  sources[unit]=account;
  for(let rank=N-1;rank>=0;rank--){
   const i=route.order[rank],mass=load[i];account.available+=inventory[i];
   if(route.receiver[i]<0){account.exported+=mass;continue;}
   for(let k=0;k<4;k++){
    const edge=4*i+k,j=route.targets[edge];if(j<0)continue;
    const run=4*route.dists[edge],slope=Math.max(0,4*(route.filled[i]-route.filled[j])/run);
    const share=mass*route.weights[edge],stored=share*(-Math.expm1(-run/(2+10*slope)))*(1-blocked[i]);
    account.stored+=stored;deposit[i]+=stored/(1600*cellArea);load[j]+=share-stored;
   }
  }
 }
 return {obstruction,blocked,area:route.area.map(a=>16*a),receiver:route.receiver,sections:crossings(g,route,bankLip),deposit,sources};
}

export function comparePulses(g,pile,control){
 let redistributed=0,more=0,less=0,flow=0,changed=0;
 const kg=g.dx*g.dz*1600;
 for(let i=0;i<pile.area.length;i++){
  const delta=pile.deposit[i]-control.deposit[i];
  if(delta>0)redistributed+=delta*kg;
  if(delta>pile.deposit[more]-control.deposit[more])more=i;
  if(delta<pile.deposit[less]-control.deposit[less])less=i;
  if(Math.abs(pile.area[i]-control.area[i])>Math.abs(pile.area[flow]-control.area[flow]))flow=i;
  if(pile.receiver[i]!==control.receiver[i])changed++;
 }
 const shifts=pile.sections.map((r,z)=>r.centerX-control.sections[z].centerX);
 const peak=shifts.reduce((best,v,z)=>Math.abs(v)>Math.abs(shifts[best])?z:best,0);
 return {peakTransectRow:peak,peakTransectShiftM:shifts[peak],outletApproachShiftM:shifts.at(-1),extraStoredAtReceivingCellsKg:redistributed,more,less,flow,changedReceivers:changed};
}
