// The formation grid holds volumes per unit horizontal area. Bed contacts, in
// contrast, are defined in metres in the same 3D coordinates at every site.
import {drainage} from './formation.mjs';
import {materializeSoil,terrainHeight} from './watershed-ground.mjs';
import {buildConvexRock} from './rock-geometry.mjs';
import {verticalContactHeight} from './convex-contact.mjs';
import {rockMoments,volumeConfig} from './volume-model.mjs';

const scale=4, episodes=8, jointSpacing=.8;
const stoneDensity=2400, soilDensity=1600;
const layers=['mantle','weak','cap'];
const clamp=(value,lo,hi)=>Math.max(lo,Math.min(hi,value));

export function bedColumn(geology,x){
 const top=geology.hingeY-Math.tan(geology.dipDegrees*Math.PI/180)*x;
 return {top,bottom:top-geology.verticalThickness};
}

function freshAccount(){
 return {eroded:0,coarse:0,coarseStored:0,localBodies:0,fineStored:0,exported:0};
}

// Spend a finite incision budget crossing contacts from the top down. The
// same work cuts much less resistant rock, even when it enters mid-step.
function incise(i,work,g,top,thickness,fines,accounts){
 const area=g.dx*g.dz;
 const soil=Math.min(g.cover[i],work);
 g.cover[i]-=soil;work-=soil;
 const soilMass=soil*soilDensity*area;
 fines.mantle[i]+=soilMass;accounts.mantle.eroded+=soilMass;
 const bottom=top-thickness;
 for(const [unit,base,resistance] of [['weak',top,1],['cap',bottom,7],['weak',-Infinity,1]]){
  const depth=Math.min(Math.max(0,g.bedrock[i]-base),work/resistance);
  g.bedrock[i]-=depth;work-=depth*resistance;
  const mass=area*depth*stoneDensity;
  accounts[unit].eroded+=mass;fines[unit][i]+=mass;
 }
}

function flow(g,c){
 const state=new Float64Array(g.n*g.n*4);
 for(let i=0;i<g.bedrock.length;i++)state[4*i]=(g.bedrock[i]+g.cover[i])/scale;
 return drainage(state,c);
}

// Dry granular settling of the delivered fines. Exchange only deposited
// material and advect its source fractions. Stop at a grid-relative slope
// tolerance (sub-millimetre head at the supported resolution).
function spreadFines(g,depths,repose){
 const n=g.n,base=g.bedrock.map((h,i)=>h+g.cover[i]),d=g.fineDeposit;
 const grade=Math.tan(repose*Math.PI/180),tolerance=Math.min(g.dx,g.dz)*.002;
 let largest;
 function exchange(i,j,run){
  if(base[i]+d[i]<base[j]+d[j]){const t=i;i=j;j=t;}
  const move=Math.min(d[i],(base[i]+d[i]-base[j]-d[j]-grade*run)/2);
  if(move<=tolerance)return;
  const fraction=move/d[i];
  for(const a of depths){const part=a[i]*fraction;a[i]-=part;a[j]+=part;}
  d[i]-=move;d[j]+=move;largest=Math.max(largest,move);
 }
 do{
  largest=0;
  for(let i=0;i<n*n;i++){
   if(i%n<n-1)exchange(i,i+1,g.dx);
   if(i<n*(n-1))exchange(i,i+n,g.dz);
  }
 }while(largest>tolerance);
}

// Disconnected remnants of the same joint never become a single rock.
function connectedLots(joints,n){
 const lots=[];
 for(const [key,cells] of joints){
  const remaining=new Map(cells.map(cell=>[cell.i,cell]));
  while(remaining.size){
   const first=remaining.values().next().value,stack=[first];remaining.delete(first.i);
   let largest=first,mass=0;const sourceCells=[];
   while(stack.length){
    const cell=stack.pop();sourceCells.push([cell.i,cell.mass]);mass+=cell.mass;
    if(cell.mass>largest.mass)largest=cell;
    for(const j of [cell.i-1,cell.i+1,cell.i-n,cell.i+n]){
     if(!remaining.has(j)||Math.abs(j%n-cell.i%n)>1)continue;
     stack.push(remaining.get(j));remaining.delete(j);
    }
   }
   lots.push({id:'cap-'+key+'-'+first.i,source:'cap',release:largest.i,toe:largest.toe,mass,sourceCells});
  }
 }
 return lots;
}

// Convex horizontal footprint of the failed columns. The basal face follows
// their geological contact. Its parallel upper face preserves the volume
// remaining after incision, including where the footprint envelops a recess.
function sourcePlanes(lot,g,dipDegrees){
 const cells=lot.sourceCells.map(([i])=>[i%g.n,Math.floor(i/g.n)]);
 const points=new Map();
 for(const [x,z] of cells)for(const u of [x,x+1])for(const v of [z,z+1])points.set(u+','+v,[u,v]);
 const ordered=[...points.values()].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
 function half(points){
  const out=[];for(const p of points){
   while(out.length>1&&cross(out.at(-2),out.at(-1),p)<=0)out.pop();
   out.push(p);
  }out.pop();return out;
 }
 const hull=[...half(ordered),...half([...ordered].reverse())].map(([x,z])=>[(x-cells[0][0])*g.dx,(z-cells[0][1])*g.dz]);
 let area=0;const planes=[];
 for(let i=0;i<hull.length;i++){
  const [x,z]=hull[i],[u,v]=hull[(i+1)%hull.length];
  planes.push([v-z,0,x-u,(v-z)*x+(x-u)*z]);area+=(x*v-z*u)/2;
 }
 const slope=Math.tan(dipDegrees*Math.PI/180);
 planes.push([-slope,-1,0,0],[slope,1,0,lot.mass/(stoneDensity*area)]);
 return planes;
}

function looseBlock(lot,x,y,z){
 const shape=buildConvexRock(lot.planes),reference=rockMoments(shape,stoneDensity);
 const planes=shape.planes.map(([a,b,c,d])=>[a,b,c,d-a*reference.center[0]-b*reference.center[1]-c*reference.center[2]]);
 const solid=buildConvexRock(planes),moments=rockMoments(solid,stoneDensity);
 const bottom=Math.min(...solid.positions.filter((_,i)=>i%3===1));
 return {id:lot.id,source:lot.source,bed:1,solid,mass:moments.mass,volume:moments.volume,inertia:moments.inertia,
  position:[x,y-bottom,z],rotation:[0,0,0,1],velocity:[0,0,0],omega:[0,0,0],anchored:false};
}

export function formDippingWatershed(formation,{dipDegrees}){
 if(![-12,12].includes(dipDegrees))throw Error('Choose east or west dip (12 degrees)');
 const c=formation.config,n=c.resolution,N=n*n,dx=c.width*scale/(n-1),dz=c.length*scale/(n-1),area=dx*dz;
 const x0=-c.width*scale/2,z0=-c.length*scale/2;
 const xAt=i=>x0+i%n*dx,zAt=i=>z0+Math.floor(i/n)*dz;
 const g={n,dx,dz,x0,z0,initial:new Float32Array(N),bedrock:new Float64Array(N),cover:new Float64Array(N),
  heights:new Float32Array(N),exposed:new Uint8Array(N),fineDeposit:new Float64Array(N),coarseDepth:new Float64Array(N)};
 const geology={dipDegrees,hingeY:3.25,verticalThickness:.52/Math.cos(dipDegrees*Math.PI/180)};
 const tops=Float64Array.from({length:n},(_,x)=>bedColumn(geology,x0+x*dx).top);
 const thickness=geology.verticalThickness;
 const accounts=Object.fromEntries(layers.map(unit=>[unit,freshAccount()]));
 const deposits=Object.fromEntries(layers.map(unit=>[unit,new Float64Array(N)]));
 const fines=Object.fromEntries(layers.map(unit=>[unit,new Float64Array(N)]));
 const undercut=new Float64Array(N),joints=new Map();
 for(let i=0;i<N;i++){
  g.bedrock[i]=formation.state[4*i]*scale;g.cover[i]=formation.state[4*i+1]*scale;
  g.initial[i]=g.bedrock[i]+g.cover[i];
 }
 for(let epoch=0;epoch<episodes;epoch++){
  const route=flow(g,c),weakCut=new Float64Array(N);
  for(let i=0;i<N;i++){
   const j=route.receiver[i];if(j<0)continue;
   const slope=Math.max(0,(route.filled[i]-route.filled[j])/route.distance[i]);
   const contributing=route.area[i]*scale*scale;
   const work=c.incision*scale*Math.sqrt(contributing)*slope;
   // An explicit lowering step cannot incise through the downstream water level.
   const depth=Math.min(work,.7*slope*route.distance[i]*scale);
   const before=g.bedrock[i],top=tops[i%n];
   incise(i,depth,g,top,thickness,fines,accounts);
   weakCut[i]=Math.max(0,Math.min(before,top-thickness)-g.bedrock[i]);
  }
  // A daylight face exposes its weak foot to lateral erosion. Integrate the
  // recession, then remove the remaining cap when its centre loses support.
  // Each failed column belongs to a joint-bounded block in bed coordinates.
  for(let i=0;i<N;i++){
   const top=tops[i%n],base=top-thickness,cap=g.bedrock[i]-base;
   if(cap<=0||cap>thickness||g.cover[i]>.00001)continue;
   let retreat=0,toe=-1;
   for(const j of [i-1,i+1,i-n,i+n]){
    if(j<0||j>=N||Math.abs(i%n-j%n)>1||g.bedrock[j]+g.cover[j]>=base)continue;
    if(weakCut[j]>retreat){retreat=weakCut[j];toe=j;}
   }
   if(toe<0)continue;
   undercut[i]+=retreat;
   if(undercut[i]<.5*Math.min(dx,dz))continue;
   const scour=Math.min(undercut[i],base-g.bedrock[toe]-g.cover[toe]);
   const weakMass=scour*area*stoneDensity,capMass=cap*area*stoneDensity;
   fines.weak[i]+=weakMass;accounts.weak.eroded+=weakMass;
   g.bedrock[i]=base-scour;accounts.cap.eroded+=capMass;accounts.cap.coarse+=capMass;
   const key=Math.floor((xAt(i)-x0)/jointSpacing)+'.'+Math.floor((zAt(i)-z0)/jointSpacing);
   if(!joints.has(key))joints.set(key,[]);
   joints.get(key).push({i,toe,mass:capMass});
  }
 }
 const route=flow(g,c);
 // Route a finite load by source over the eroded surface. Fines split at
 // drainage branches and settle over a longer distance on steeper reaches.
 for(const unit of layers){
  const load=fines[unit],s=accounts[unit];
  for(let rank=N-1;rank>=0;rank--){
   const i=route.order[rank],mass=load[i];if(!mass)continue;
   if(route.receiver[i]<0){s.exported+=mass;continue;}
   for(let k=0;k<4;k++){
    const edge=4*i+k,j=route.targets[edge];if(j<0)continue;
    const distance=scale*route.dists[edge],slope=Math.max(0,(route.filled[i]-route.filled[j])*scale/distance);
    const part=mass*route.weights[edge],landed=part*(-Math.expm1(-distance/(2+10*slope)));
    load[j]+=part-landed;const depth=landed/(soilDensity*area);
    g.fineDeposit[j]+=depth;deposits[unit][j]+=depth;s.fineStored+=landed;
   }
  }
 }
 spreadFines(g,Object.values(deposits),c.repose);
 g.finesBySource=deposits;
 for(let i=0;i<N;i++){g.cover[i]+=g.fineDeposit[i];g.heights[i]=g.bedrock[i]+g.cover[i];}
 // Coarse runout spends gravitational head against sliding friction. It
 // stops when it cannot cross the next reach. Every parcel keeps its ID.
 const lots=connectedLots(joints,n);
 for(const lot of lots){
  lot.planes=sourcePlanes(lot,g,dipDegrees);
  let i=lot.toe,head=Math.max(0,g.heights[lot.release]-g.heights[i]);
  lot.path=[lot.release,i];
  while(route.receiver[i]>=0){
   const j=route.receiver[i],next=head+g.heights[i]-g.heights[j]-.63*scale*route.distance[i];
   if(next<=0)break;
   head=next;i=j;lot.path.push(i);
  }
  lot.rest=i;
 }
 const landed=lots.filter(l=>route.receiver[l.rest]>=0);
 const focus=landed.reduce((best,lot)=>!best||lot.mass>best.mass?lot:best,null);
 if(!focus)throw Error('No deposited block for the live watershed comparison');
 const fx=xAt(focus.rest),fz=zAt(focus.rest);
 const inPatch=i=>Math.max(Math.abs(xAt(i)-fx),Math.abs(zAt(i)-fz));
 const liveLots=[];
 // Away from the local soil volume each parcel occupies its footprint as
 // coarse deposit. In the window those same masses become individual bodies.
 for(const lot of lots){
  if(route.receiver[lot.rest]<0){accounts.cap.exported+=lot.mass;continue;}
  if(inPatch(lot.rest)<1.45){lot.live=true;liveLots.push(lot);accounts.cap.localBodies+=lot.mass;continue;}
  const r=Math.max(Math.hypot(dx,dz),Math.cbrt(lot.mass/stoneDensity)),cells=[];
  const ix=lot.rest%n,iz=Math.floor(lot.rest/n);
  let weights=0;
  for(let z=Math.max(0,iz-Math.ceil(r/dz));z<=Math.min(n-1,iz+Math.ceil(r/dz));z++)for(let x=Math.max(0,ix-Math.ceil(r/dx));x<=Math.min(n-1,ix+Math.ceil(r/dx));x++){
   const w=1-(((x-ix)*dx)**2+((z-iz)*dz)**2)/r**2;
   if(w>0){cells.push([z*n+x,w]);weights+=w;}
  }
  for(const [i,w] of cells)g.coarseDepth[i]+=lot.mass*w/(weights*stoneDensity*area);
  accounts.cap.coarseStored+=lot.mass;
 }
 const localDepth=new Float64Array(N);
 let low=Infinity,high=-Infinity;
 for(let i=0;i<N;i++){
  const surface=g.bedrock[i]+g.cover[i]+g.coarseDepth[i];
  const fraction=clamp((1.95-inPatch(i))/.5,0,1);
  localDepth[i]=g.cover[i]*fraction;
  g.heights[i]=surface-localDepth[i];
  if(fraction){low=Math.min(low,g.heights[i]);high=Math.max(high,surface);}
  const top=tops[i%n];g.exposed[i]=g.bedrock[i]<=top&&g.bedrock[i]>=top-thickness?1:0;
 }
 const looseSurface={...g,heights:localDepth};
 const topOfCover=(x,z)=>terrainHeight(g,x,z)+terrainHeight(looseSurface,x,z);
 const bodies=liveLots.map(lot=>looseBlock(lot,xAt(lot.rest),topOfCover(xAt(lot.rest),zAt(lot.rest)),zAt(lot.rest)));
 // Rest each convex footprint on its actual bank and previously placed lots.
 // Accounting determines identical positions for some arrivals at a confluence.
 for(let i=0;i<bodies.length;i++){
  const body=bodies[i],[x,,z]=body.position;
  for(const face of body.solid.faces)for(const [vx,vy,vz] of face.vertices){
   body.position[1]=Math.max(body.position[1],topOfCover(x+vx,z+vz)-vy);
  }
  for(const other of bodies.slice(0,i)){
   try{body.position[1]=Math.max(body.position[1],verticalContactHeight(body,other));}
   catch(err){if(err.message!=='Source volumes have no vertical support intersection')throw err;}
  }
  high=Math.max(high,body.position[1]+.5);
 }
 const cell=.16,config=volumeConfig({cell,spacing:.10,dimensions:[34,Math.max(16,Math.ceil((high-low+2.4)/cell)),34],origin:[fx-17*cell,low-.8,fz-17*cell]});
 const particles=materializeSoil(g,localDepth,config);
 const account={dipDegrees,geology,jointSpacing,forcing:{seed:c.seed,episodes,incision:c.incision,outlet:'pastoral south boundary'},
  sources:accounts,bodyIds:bodies.map(b=>b.id),liveLots,releaseCount:lots.length,storedLots:landed.length-liveLots.length,
  exposedArea:g.exposed.reduce((a,v,i)=>a+(v&&g.cover[i]<.04?1:0),0)*area,focus:[fx,topOfCover(fx,fz),fz],valleyFineMass:0};
 for(let i=0;i<N;i++)if(Math.floor(i/n)/(n-1)>=1-c.apron)account.valleyFineMass+=g.fineDeposit[i]*soilDensity*area;
 g.lots=lots;
 return {ground:g,account,model:{config,bodies,particles,ground:g,weatheredMass:0,history:[],conditioning:{kind:'erosion and gravitational deposition'},source:'pastoral-dipping-watershed'}};
}
