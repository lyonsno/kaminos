// Positive X faces the stream. through-going joints across dip divide the
// bed into courses; along-strike joints have different extents in each course.
import {prescribeHeadland} from './headland.mjs';
import {bedColumn,sourcePlanes,looseBlock} from './watershed-dip.mjs';
import {bankSurface} from './bank-surface.mjs';
import {volumeConfig} from './volume-model.mjs';
import {runPulse} from './headland-pulse.mjs';

const geology={hingeY:3.25,dipDegrees:12,verticalThickness:.52/Math.cos(Math.PI/15)};
const stone=2400,soil=1600;
// A cross-joint can die at a course boundary. The deterministic spatial
// sample decides which traces persist. Runs may continue to the basin edge.
function crossJoint(course,bay,seed){
 let h=Math.imul(course,0x45d9f3b)^Math.imul(bay,0x27d4eb2d)^Math.imul(seed,0x85ebca6b);
 h=Math.imul(h^(h>>>16),0x7feb352d);h=Math.imul(h^(h>>>15),0x846ca68b);
 return ((h^(h>>>16))>>>0)/4294967296<.54;
}
function joint(x,z,z0,seed){
 const course=Math.floor((x+.37)/1.15),offset=.48*Math.sin(2.7*course);
 let bay=Math.floor((z+offset)/1.4);
 const boundary=Math.floor((z0+offset)/1.4);
 while(bay>boundary&&!crossJoint(course,bay,seed))bay--;
 return course+':'+bay;
}

export function createBank(resolution=97){
 const {state,config:forcing}=prescribeHeadland({resolution});
 const n=resolution,N=n*n,dx=12/(n-1),dz=14.4/(n-1),x0=-6,z0=-7.2;
 const ground={n,dx,dz,x0,z0,scar:new Uint8Array(N),heights:new Float32Array(N),cover:new Float64Array(N),
  pendingFines:{weak:new Float64Array(N),mantle:new Float64Array(N)}};
 const plateAt=new Array(N),plates=new Map(),cavity=new Float64Array(N);
 const foot=new Float64Array(n),lip=new Int32Array(n).fill(-1),floor=new Float64Array(N);
 const seams=new Array(N);
 for(let z=0;z<n;z++){
  for(let x=0;x<n;x++){
   const i=z*n+x,wx=x0+x*dx,wz=z0+z*dz,h=4*state[4*i],cover=4*state[4*i+1];
   const {bottom}=bedColumn(geology,wx);
   ground.cover[i]=cover;ground.heights[i]=h+cover;floor[i]=Math.min(h,bottom);
   if(h<=bottom)continue;
   seams[i]=joint(wx,wz,z0,forcing.seed);
   if(lip[z]===x-1)lip[z]=x;
  }
  foot[z]=x0+(lip[z]+.5)*dx;
 }
 // Trace the actual connected outcrop. Equal joint intervals on opposite
 // banks do not glue two islands of bedrock together.
 for(let i=0;i<N;i++){
  if(!seams[i]||plateAt[i])continue;
  const plate={id:seams[i]+'@'+i,runs:[],cells:[],mass:0,load:0,xMoment:0,zMoment:0};
  plates.set(plate.id,plate);const stack=[i];plateAt[i]=plate;
  while(stack.length){
   const j=stack.pop(),x=j%n,z=Math.floor(j/n),wx=x0+x*dx,wz=z0+z*dz;
   const h=4*state[4*j],{bottom,top}=bedColumn(geology,wx);
   const mass=(Math.min(h,top)-bottom)*dx*dz*stone;
   const load=mass+(Math.max(h-top,0)*stone+ground.cover[j]*soil)*dx*dz;
   plate.mass+=mass;plate.load+=load;plate.xMoment+=load*wx;plate.zMoment+=load*wz;
   plate.cells.push([j,mass]);
   for(const k of [j-1,j+1,j-n,j+n]){
    if(k<0||k>=N||Math.abs(k%n-x)>1||plateAt[k]||seams[k]!==seams[i])continue;
    plateAt[k]=plate;stack.push(k);
   }
  }
 }
 for(let z=0;z<n;z++){
  let run=null,last;
  for(let x=0;x<n;x++){
   const plate=plateAt[z*n+x];
   if(plate&&plate!==last){run={z,left:x0+(x-.5)*dx,right:0};plate.runs.push(run);}
   if(plate)run.right=x0+(x+.5)*dx;last=plate;
  }
 }
 return {ground,forcing,plates,plateAt,lip,foot,cavity,floor,initial:ground.heights.slice(),
  model:{ground,bodies:[],particles:new Float32Array(),config:volumeConfig({dimensions:[8,8,8]})}};
}

function held(plate,bank){
 // The gravity line must intersect the convex hull of the remaining basal
 // supports. Each row contributes a rectangle ending at its eroded foot.
 const {dz,z0}=bank.ground,cx=plate.xMoment/plate.load,cz=plate.zMoment/plate.load;
 const points=[];
 for(const run of plate.runs){
  const right=Math.min(run.right,bank.foot[run.z]);
  if(right<=run.left)continue;
  const z=z0+run.z*dz;
  for(const x of [run.left,right])for(const y of [z-dz/2,z+dz/2])points.push(Math.atan2(y-cz,x-cx));
 }
 if(!points.length)return false;
 points.sort((a,b)=>a-b);
 let gap=points[0]+2*Math.PI-points.at(-1);
 for(let i=1;i<points.length;i++)gap=Math.max(gap,points[i]-points[i-1]);
 return gap<=Math.PI+1e-12;
}

function water(bank){
 const bodies=bank.model.bodies;
 return runPulse(bank,bodies.map(b=>[...b.position,...b.rotation]),bodies.map(()=>false),true,bank.lip);
}

export function cutBank(bank,reach){
 const g=bank.ground,{n,dx,dz,x0,z0}=g,area=dx*dz;
 if(!Number.isFinite(reach)||reach<0||reach>14.4)throw Error('Undercut reach outside headland');
 const flow=water(bank),changed=new Set(),released=[];
 let weakKg=0,capKg=0,checkedCells=0,checkedRuns=0,cutRows=0;
 for(let z=0;z<n;z++){
  const wz=z0+z*dz,lip=bank.lip[z];
  if(lip<0||lip+1>=n||Math.abs(wz)>reach/2||reach===0)continue;
  const toe=z*n+lip+1,base=bedColumn(geology,x0+lip*dx).bottom;
  // Incise the exposed weak foot as the cap retreats. Remove cover before
  // charging any rock to the fine load. Downstream head bounds this step.
  const discharge=Math.max(0,flow.sections[Math.min(z,n-2)].bankDischargeArea);
  const j=flow.receiver[toe];
  if(j>=0){
   const run=Math.hypot((j%n-toe%n)*dx,(Math.floor(j/n)-z)*dz);
   const head=Math.max(0,g.heights[toe]+flow.obstruction[toe]-g.heights[j]-flow.obstruction[j]);
   const scour=Math.min(.7*head,bank.forcing.incision*4*Math.sqrt(discharge)*head/run)*Math.exp(-flow.obstruction[toe]/.25);
   const cover=Math.min(scour,g.cover[toe]),weak=scour-cover;
   g.cover[toe]-=cover;g.heights[toe]-=scour;
   g.pendingFines.mantle[toe]+=cover*soil*area;
   g.pendingFines.weak[toe]+=weak*stone*area;weakKg+=weak*stone*area;
  }
  const aperture=Math.min(.55,base-g.heights[toe]-flow.obstruction[toe]);
  if(aperture<=0)continue;
  // One storm's lateral stream work scales with local contributing area;
  // the settled bank, overburden and carried fines can shield the opening.
  const advance=bank.forcing.incision*Math.sqrt(discharge);
  let front=bank.foot[z],end=Math.max(x0-dx/2,front-advance);
  if(front<=end)continue;
  cutRows++;
  while(front>end+1e-10){
   const x=Math.min(n-1,Math.ceil((front-x0)/dx-.5-1e-9));
   if(x<0)break;
   const i=z*n+x,left=x0+(x-.5)*dx,stop=Math.max(end,left);
   const depth=(front-stop)/dx*aperture,kg=depth*area*stone;
   bank.cavity[i]+=depth;g.pendingFines.weak[toe]+=kg;weakKg+=kg;
   if(bank.plateAt[i])changed.add(bank.plateAt[i]);
   else g.heights[i]-=depth;
   front=stop;
  }
  bank.foot[z]=front;
 }
 for(const plate of changed){
  checkedCells+=plate.cells.length;checkedRuns+=plate.runs.length;
  if(held(plate,bank))continue;
  const lot={id:'bed-'+plate.id,source:'cap',sourceCells:plate.cells,mass:plate.mass};
  lot.planes=sourcePlanes(lot,g,geology.dipDegrees);
  const first=plate.cells[0][0],wx=x0+(first%n-.5)*dx,wz=z0+(Math.floor(first/n)-.5)*dz;
  const body=looseBlock(lot,wx,bedColumn(geology,wx).bottom,wz,true);
  released.push(body);capKg+=plate.mass;
  for(const [i,mass] of plate.cells){
   const over=Math.max(0,g.heights[i]-g.cover[i]-bank.floor[i]-mass/(stone*area));
   g.pendingFines.weak[i]+=over*area*stone;weakKg+=over*area*stone;
   g.pendingFines.mantle[i]+=g.cover[i]*area*soil;g.cover[i]=0;
   g.heights[i]=bank.floor[i]-bank.cavity[i];g.scar[i]=1;bank.plateAt[i]=null;
  }
  for(const {z} of plate.runs)while(bank.lip[z]>=0&&!bank.plateAt[z*n+bank.lip[z]])bank.lip[z]--;
 }
 bank.model.ground=bankSurface(g,g.scar);
 return {released,weakKg,capKg,checkedCells,checkedRuns,checkedPlates:changed.size,cutRows};
}

// Only sediment delivered by this storm can avalanche here. A rock face
// can sustain a steeper grade than the loose material resting on it.
function relaxFreshFill(g,base,fill,pulse,friction){
 const {n,dx,dz}=g;
 const neighbors=[[-1,0,dx],[1,0,dx],[0,-1,dz],[0,1,dz],
  [-1,-1,Math.hypot(dx,dz)],[-1,1,Math.hypot(dx,dz)],[1,-1,Math.hypot(dx,dz)],[1,1,Math.hypot(dx,dz)]];
 const floor=base.map((v,i)=>v+pulse.obstruction[i]);
 // Stop at ten micrometres of excess relief, above the float terrain's
 // rounding error. Each transfer moves equal volume between equal-area cells.
 let unsettled=true,reverse=false;
 while(unsettled){
  unsettled=false;reverse=!reverse;
  for(let k=0;k<fill.length;k++){
   const i=reverse?fill.length-1-k:k;
   if(fill[i]<=0)continue;
   const x=i%n,z=Math.floor(i/n);
   for(const [ox,oz,run] of neighbors){
    const xx=x+ox,zz=z+oz;
    if(xx<0||xx>=n||zz<0||zz>=n)continue;
    const j=zz*n+xx;
    if(pulse.blocked[j]===1)continue;
    const excess=floor[i]+fill[i]-floor[j]-fill[j]-friction*run;
    if(excess<=.00001)continue;
    const transfer=Math.min(fill[i],excess*.5);
    fill[i]-=transfer;fill[j]+=transfer;unsettled=true;
    if(fill[i]===0)break;
   }
  }
 }
}

export function depositLoad(bank){
 const g=bank.ground,base=g.heights.slice(),fill=new Float64Array(base.length);
 const total={available:0,stored:0,exported:0};
 const friction=bank.model.config.friction;
 const increment=Math.min(g.dx,g.dz)*friction;
 let remaining=1,pulse;
 while(remaining>0){
  pulse=water(bank);
  let peak=0;
  for(const d of pulse.deposit)peak=Math.max(peak,d);
  // Route a fraction of the original load on this bed. Recompute drainage
  // when new material can reverse a one-cell friction slope.
  const fraction=peak>0?Math.min(remaining,increment/peak):remaining;
  for(const source of Object.values(pulse.sources)){
   for(const key of Object.keys(total))total[key]+=fraction*source[key];
  }
  for(let i=0;i<fill.length;i++)fill[i]+=fraction*pulse.deposit[i];
  if(peak>0)relaxFreshFill(g,base,fill,pulse,friction);
  for(let i=0;i<fill.length;i++)g.heights[i]=base[i]+fill[i];
  if(bank.model.bodies.length)bank.model.ground=bankSurface(g,g.scar);
  remaining-=fraction;
 }
 for(let i=0;i<fill.length;i++)g.cover[i]+=fill[i];
 if(!bank.model.bodies.length)bank.model.ground=bankSurface(g,g.scar);
 for(const inventory of Object.values(g.pendingFines))inventory.fill(0);
 return {...total,flow:water(bank).area};
}
