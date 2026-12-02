// Positive X faces the stream. through-going joints across dip divide the
// bed into courses; along-strike joints have different extents in each course.
import {prescribeHeadland} from './headland.mjs';
import {bedColumn,sourcePlanes,looseBlock} from './watershed-dip.mjs';
import {volumeConfig} from './volume-model.mjs';
import {runPulse} from './headland-pulse.mjs';

const geology={hingeY:3.25,dipDegrees:12,verticalThickness:.52/Math.cos(Math.PI/15)};
const stone=2400,soil=1600;
function joint(x,z){
 const course=Math.floor((x+.37)/1.15);
 const along=z+.48*Math.sin(2.7*course);
 const bay=Math.floor(along/1.4);
 // Some cross joints terminate at the bedding course. Adjacent bays then
 // belong to the same plate. Joint positions are independent of grid size.
 const paired=((bay%3)+3)%3===1;
 return course+':'+(paired?bay-1:bay);
}

export function createBank(resolution=97){
 const {state,config:forcing}=prescribeHeadland({resolution});
 const n=resolution,N=n*n,dx=12/(n-1),dz=14.4/(n-1),x0=-6,z0=-7.2;
 const ground={n,dx,dz,x0,z0,heights:new Float32Array(N),cover:new Float64Array(N),
  pendingFines:{weak:new Float64Array(N),mantle:new Float64Array(N)}};
 const plateAt=new Array(N),plates=new Map(),cavity=new Float64Array(N);
 const foot=new Float64Array(n),lip=new Int32Array(n).fill(-1),floor=new Float64Array(N);
 // The headland is single-sided. Index each continuous run of source bed once.
 for(let z=0;z<n;z++){
  let run=null;
  for(let x=0;x<n;x++){
   const i=z*n+x,wx=x0+x*dx,wz=z0+z*dz,h=4*state[4*i],cover=4*state[4*i+1];
   const {bottom,top}=bedColumn(geology,wx);
   ground.cover[i]=cover;ground.heights[i]=h+cover;floor[i]=Math.min(h,bottom);
   if(h<=bottom){run=null;continue;}
   const id=joint(wx,wz);
   let plate=plates.get(id);
   if(!plate){plate={id,runs:[],cells:[],mass:0,load:0,xMoment:0,zMoment:0};plates.set(id,plate);}
   if(!run||run.id!==id){run={id,z,left:wx-dx/2,right:wx+dx/2};plate.runs.push(run);}
   run.right=wx+dx/2;plateAt[i]=plate;if(lip[z]===x-1)lip[z]=x;
   const mass=(Math.min(h,top)-bottom)*dx*dz*stone;
   const load=mass+(Math.max(0,h-top)*stone+cover*soil)*dx*dz;
   plate.mass+=mass;plate.load+=load;plate.xMoment+=load*wx;plate.zMoment+=load*wz;
   plate.cells.push([i,mass]);
  }
  foot[z]=x0+(lip[z]+.5)*dx;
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
   g.heights[i]=bank.floor[i]-bank.cavity[i];bank.plateAt[i]=null;
  }
  for(const {z} of plate.runs)while(bank.lip[z]>=0&&!bank.plateAt[z*n+bank.lip[z]])bank.lip[z]--;
 }
 return {released,weakKg,capKg,checkedCells,checkedRuns,checkedPlates:changed.size,cutRows};
}

export function depositLoad(bank){
 const pulse=water(bank),g=bank.ground;
 for(let i=0;i<pulse.deposit.length;i++){g.cover[i]+=pulse.deposit[i];g.heights[i]+=pulse.deposit[i];}
 for(const a of Object.values(g.pendingFines))a.fill(0);
 const total={available:0,stored:0,exported:0};
 for(const a of Object.values(pulse.sources))for(const key of Object.keys(total))total[key]+=a[key];
 return {...total,flow:pulse.area};
}
