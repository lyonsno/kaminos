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
export function sourcePlanes(lot,g,dipDegrees){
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

export function looseBlock(lot,x,y,z,atSource=false){
 const shape=buildConvexRock(lot.planes),reference=rockMoments(shape,stoneDensity);
 const planes=shape.planes.map(([a,b,c,d])=>[a,b,c,d-a*reference.center[0]-b*reference.center[1]-c*reference.center[2]]);
 const solid=buildConvexRock(planes),moments=rockMoments(solid,stoneDensity);
 const bottom=Math.min(...solid.positions.filter((_,i)=>i%3===1));
 return {id:lot.id,source:lot.source,bed:1,solid,mass:moments.mass,volume:moments.volume,inertia:moments.inertia,
  position:atSource?[x+reference.center[0],y+reference.center[1],z+reference.center[2]]:[x,y-bottom,z],rotation:[0,0,0,1],velocity:[0,0,0],omega:[0,0,0],anchored:false};
}

// Removing a finite-volume column leaves a vertical break. The continuous
// terrain triangles bridge that break at cell edges. Trim intersecting faces
// to the basal contact and debit the cut mantle and rock to the fine load.
function clearReleaseScars(g,geology,bodies,fines,accounts){
 const bySource={mantle:0,weak:0,cap:0},area=g.dx*g.dz;
 function remove(i,unit,depth){
  const mass=depth*area*(unit==='mantle'?soilDensity:stoneDensity);
  fines[unit][i]+=mass;accounts[unit].eroded+=mass;bySource[unit]+=mass;
 }
 function cut(i,retain){
  const x=g.x0+i%g.n*g.dx,{top,bottom}=bedColumn(geology,x);
  const trim=(1-retain)*Math.max(0,g.bedrock[i]+g.cover[i]-bottom);
  const mantle=Math.min(g.cover[i],trim);
  remove(i,'mantle',mantle);g.cover[i]-=mantle;
  const depth=trim-mantle;
  const weak=Math.min(depth,Math.max(0,g.bedrock[i]-top));
  remove(i,'weak',weak);remove(i,'cap',depth-weak);g.bedrock[i]-=depth;
 }
 for(const body of bodies){
  const [cx,,cz]=body.position,base=body.solid.faces.find(f=>f.normal[1]<-.9);
  const xs=base.vertices.map(p=>(cx+p[0]-g.x0)/g.dx),zs=base.vertices.map(p=>(cz+p[2]-g.z0)/g.dz);
  const minX=Math.max(0,Math.floor(Math.min(...xs))),maxX=Math.min(g.n-2,Math.floor(Math.max(...xs)));
  const minZ=Math.max(0,Math.floor(Math.min(...zs))),maxZ=Math.min(g.n-2,Math.floor(Math.max(...zs)));
  const sides=body.solid.planes.filter(p=>Math.abs(p[1])<1e-8);
  for(let z=minZ;z<=maxZ;z++)for(let x=minX;x<=maxX;x++){
   const i=z*g.n+x;
   for(const ids of [[i,i+g.n,i+1],[i+1,i+g.n,i+g.n+1]]){
    let polygon=ids.map(j=>{
     const x=g.x0+j%g.n*g.dx,z=g.z0+Math.floor(j/g.n)*g.dz;
     const gap=g.bedrock[j]+g.cover[j]-bedColumn(geology,x).bottom;
     return [x,Math.min(0,gap),z,Math.max(0,gap)];
    });
    for(const [nx,,nz,d] of sides){
     const clipped=[];
     for(let k=0;k<polygon.length;k++){
      const a=polygon[k],b=polygon[(k+1)%polygon.length];
      const da=nx*(a[0]-cx)+nz*(a[2]-cz)-d,db=nx*(b[0]-cx)+nz*(b[2]-cz)-d;
      if(da<=0)clipped.push(a);
      if((da<=0)!==(db<=0))clipped.push(a.map((v,j)=>v+(b[j]-v)*da/(da-db)));
     }
     polygon=clipped;
     if(!polygon.length)break;
    }
    // Keep as much of the high side as all overlap vertices permit. Low
    // vertices stay fixed. Both pieces of the signed gap interpolate linearly.
    let retain=1;
    for(const [,below,,above] of polygon)if(above+below>1e-8)retain=Math.min(retain,-below/above);
    if(retain<1)for(const j of ids)cut(j,retain);
   }
  }
 }
 return {bySource,cutMass:Object.values(bySource).reduce((a,b)=>a+b,0)};
}

export function formDippingWatershed(formation,{dipDegrees,stage='deposit'}){
 const firstFailure=stage==='first-release';
 if(!firstFailure&&!['rockfall','deposit'].includes(stage))throw Error('Choose the live rockfall or the formed deposit');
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
 let elapsedEpochs=0;
 for(let epoch=0;epoch<episodes;epoch++){
  elapsedEpochs++;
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
  if(firstFailure && joints.size)break;
 }
 const lots=connectedLots(joints,n);
 for(const lot of lots)lot.planes=sourcePlanes(lot,g,dipDegrees);
 g.finesBySource=deposits;
 g.buriedCoarseDepth=new Float64Array(N);
 if(stage==='rockfall'||firstFailure){
  if(!lots.length)throw Error('No joint lost support during the prescribed cut');
  if(firstFailure)g.pendingFines=fines;
  // Freeze incision just before loose material is transported. The origin of
  // each polyhedron is the lower corner of its first contributing column.
  const bodies=lots.map(lot=>{
   const first=lot.sourceCells[0][0],x=xAt(first)-dx/2,z=zAt(first)-dz/2;
   const body=looseBlock(lot,x,bedColumn(geology,x).bottom,z,true);
   lot.live=true;lot.rest=lot.release;lot.path=[lot.release];lot.travel=0;
   lot.releaseCenterY=body.position[1];
   return body;
  });
  const releaseScar=clearReleaseScars(g,geology,bodies,fines,accounts);
  for(const unit of layers)accounts[unit].fineInTransit=fines[unit].reduce((a,b)=>a+b,0);
  accounts.cap.localBodies=accounts.cap.coarse;
  // Frame a cluster containing substantial neighbours for direct manipulation.
  const weights=bodies.map(b=>bodies.reduce((w,other)=>{
   const distance=Math.hypot(b.position[0]-other.position[0],b.position[2]-other.position[2]);
   return w+Math.min(b.mass,other.mass)*Math.max(0,1-distance/2);
  },0));
  const focus=lots[weights.indexOf(Math.max(...weights))];
  return finish(focus,bodies,lots,0,releaseScar);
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
 for(let i=0;i<N;i++){g.cover[i]+=g.fineDeposit[i];g.heights[i]=g.bedrock[i]+g.cover[i];}
 // In this staged episode fines reach the bank first. A waiting piece can
 // be buried in place. Its maximum gravitational potential comes from the
 // bed where it broke, even when newly arrived fines stand above that bed.
 const transport=flow(g,c),landed=[];
 const distance=(i,j)=>Math.hypot(xAt(i)-xAt(j),zAt(i)-zAt(j));
 const buriedDepth=g.buriedCoarseDepth;
 const footprints=new Map();
 for(const lot of lots){
  const shape=buildConvexRock(lot.planes),moments=rockMoments(shape,stoneDensity);
  const base=bedColumn(geology,xAt(lot.sourceCells[0][0])-.5*dx).bottom;
  lot.releaseCenterY=base+moments.center[1];
  lot.releaseBase=base+Math.min(...shape.faces.flatMap(f=>f.vertices.map(v=>v[1])));
  let i=lot.release,j=lot.toe,ceiling=lot.releaseBase;
  lot.path=[i];lot.travel=0;lot.buried=g.heights[i]>lot.releaseBase;
  while(!lot.buried && j>=0){
   const run=distance(i,j),next=ceiling-.63*run;
   if(next<g.heights[j])break;
   lot.travel+=run;lot.path.push(j);ceiling=next;i=j;j=transport.receiver[i];
   // The forced first reach can point back into the source's drainage path.
   if(j===lot.release)break;
  }
  lot.rest=i;lot.centerCeiling=lot.releaseCenterY-.63*lot.travel;
  if(transport.receiver[i]<0){accounts.cap.exported+=lot.mass;continue;}
  landed.push(lot);
  // Integrate a compact rubble footprint; reserve each parcel separately so
  // materialization debits exactly that parcel from the stored surface.
  const r=Math.max(Math.hypot(dx,dz),Math.cbrt(lot.mass/stoneDensity)),cells=[];
  const ix=i%n,iz=Math.floor(i/n);let weights=0;
  for(let z=Math.max(0,iz-Math.ceil(r/dz));z<=Math.min(n-1,iz+Math.ceil(r/dz));z++)for(let x=Math.max(0,ix-Math.ceil(r/dx));x<=Math.min(n-1,ix+Math.ceil(r/dx));x++){
   const w=1-(((x-ix)*dx)**2+((z-iz)*dz)**2)/r**2;
   if(w>0){cells.push([z*n+x,w]);weights+=w;}
  }
  for(const cell of cells){
   const idx=cell[0];cell[1]*=lot.mass/(weights*stoneDensity*area);
   g.coarseDepth[idx]+=cell[1];if(lot.buried)buriedDepth[idx]+=cell[1];
  }
  footprints.set(lot.id,cells);accounts.cap.coarseStored+=lot.mass;
 }
 const contactSurface={...g,heights:g.heights.map((h,i)=>h+g.coarseDepth[i])};
 function restBody(lot,others){
  const x=xAt(lot.rest),z=zAt(lot.rest),y=terrainHeight(contactSurface,x,z);
  const body=looseBlock(lot,x,y,z);
  for(const face of body.solid.faces)for(const [vx,vy,vz] of face.vertices){
   body.position[1]=Math.max(body.position[1],terrainHeight(contactSurface,x+vx,z+vz)-vy);
  }
  for(const other of others){
   try{body.position[1]=Math.max(body.position[1],verticalContactHeight(body,other));}
   catch(err){if(err.message!=='Source volumes have no vertical support intersection')throw err;}
  }
  return body;
 }
 // Try the most substantial journeys first. Never lift a body to fit it on
 // a higher bank or an occupied stack: leave it in the coarse deposit.
 const moving=landed.filter(l=>l.travel>0).sort((a,b)=>b.mass*b.travel-a.mass*a.travel);
 let focus=null;const liveLots=[],bodies=[];
 for(const lot of moving){
  if(focus && Math.max(Math.abs(xAt(lot.rest)-xAt(focus.rest)),Math.abs(zAt(lot.rest)-zAt(focus.rest)))>=1.45)continue;
  const cells=footprints.get(lot.id);
  for(const [i,d] of cells)contactSurface.heights[i]-=d;
  const body=restBody(lot,bodies);
  if(body.position[1]>lot.centerCeiling){
   for(const [i,d] of cells)contactSurface.heights[i]+=d;
   continue;
  }
  focus??=lot;lot.live=true;liveLots.push(lot);bodies.push(body);
  for(const [i,d] of cells)g.coarseDepth[i]-=d;
  accounts.cap.coarseStored-=lot.mass;accounts.cap.localBodies+=lot.mass;
 }
 if(!focus)throw Error('No exposed runout deposit for the live watershed comparison');
 return finish(focus,bodies,liveLots,landed.length-liveLots.length);

 function finish(focus,bodies,liveLots,storedLots,releaseScar){
  const fx=xAt(focus.rest),fz=zAt(focus.rest);
  const inPatch=i=>Math.max(Math.abs(xAt(i)-fx),Math.abs(zAt(i)-fz));
  const localDepth=new Float64Array(N);
  let low=Infinity,high=-Infinity;
  for(let i=0;i<N;i++){
   const surface=g.bedrock[i]+g.cover[i]+g.coarseDepth[i];
   const fraction=firstFailure?0:clamp((1.95-inPatch(i))/.5,0,1);
   localDepth[i]=g.cover[i]*fraction;
   g.heights[i]=surface-localDepth[i];
   if(fraction){low=Math.min(low,g.heights[i]);high=Math.max(high,surface);}
   const top=tops[i%n];g.exposed[i]=g.bedrock[i]<=top&&g.bedrock[i]>=top-thickness?1:0;
  }
  const looseSurface={...g,heights:localDepth};
  const topOfCover=(x,z)=>terrainHeight(g,x,z)+terrainHeight(looseSurface,x,z);

  if(stage==='deposit')for(const body of bodies)high=Math.max(high,body.position[1]+.5);
  if(firstFailure){low=Math.min(...g.heights);high=low+1;}
  const cell=.16,config=volumeConfig({cell,spacing:.10,dimensions:[34,Math.max(16,Math.ceil((high-low+2.4)/cell)),34],origin:[fx-17*cell,low-.8,fz-17*cell]});
  const particles=materializeSoil(g,localDepth,config);
  const account={stage,...(releaseScar?{releaseScar}:{}),dipDegrees,geology,jointSpacing,forcing:{seed:c.seed,episodes:elapsedEpochs,incision:c.incision,outlet:'pastoral south boundary'},
   sources:accounts,bodyIds:bodies.map(b=>b.id),liveLots,focusId:focus.id,releaseCount:lots.length,storedLots,
   exposedArea:g.exposed.reduce((a,v,i)=>a+(v&&g.cover[i]<.04?1:0),0)*area,focus:[fx,topOfCover(fx,fz),fz],valleyFineMass:0};
  for(let i=0;i<N;i++)if(Math.floor(i/n)/(n-1)>=1-c.apron)account.valleyFineMass+=g.fineDeposit[i]*soilDensity*area;
  g.lots=lots;
  return {ground:g,account,model:{config,bodies,particles,ground:g,weatheredMass:0,history:[],conditioning:{kind:stage!=='deposit'?'released at eroded source':'erosion and gravitational deposition'},source:'pastoral-dipping-watershed'}};
 }
}
