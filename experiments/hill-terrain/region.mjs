import {rainHour,surfaceRouting} from './region-water.mjs';
import {jointBlock,obstruction,settleBlocks} from './region-fall.mjs';

export const geologies={ledge:{name:'Jointed sandstone',thickness:.84,resistance:6,soilYield:.23,intake:.008,spacing:2.5},
 friable:{name:'Weathered shale',thickness:.32,resistance:1.75,soilYield:.44,intake:.0045,spacing:1.6}};
export const climates={burst:{name:'One-hour downpour',duration:1},steady:{name:'Twelve-hour rain',duration:12}};
const sum=a=>a.reduce((s,x)=>s+x,0);
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
function rand(seed){
 let s=seed>>>0;
 return ()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/4294967296;};
}
// Anchored blocks keep their source pose while soil moves. Limit the rise of
// each supporting triangle to its minimum clearance under the clipped base.
// Sediment that cannot fit under it can still accumulate at the perimeter.
function attachedSupport(g,blocks,sourceHeights){
 const limit=new Float64Array(g.n*g.n).fill(Infinity);
 for(const block of blocks)for(const {ids,gap} of block.contactCeilings)for(const i of ids)
  limit[i]=Math.min(limit[i],sourceHeights[i]+gap);
 const edge=new Int32Array(limit.length).fill(-1),queue=[];
 for(let i=0;i<limit.length;i++)if(limit[i]===Infinity){edge[i]=i;queue.push(i);}
 // Closest available perimeter with lower ground taking equal-distance ties.
 queue.sort((a,b)=>g.heights[a]-g.heights[b]);
 for(let k=0;k<queue.length;k++){
  const i=queue[k],x=i%g.n;
  for(const j of [x>0?i-1:-1,x+1<g.n?i+1:-1,i-g.n,i+g.n]){
   if(j>=0&&j<edge.length&&edge[j]<0){edge[j]=edge[i];queue.push(j);}
  }
 }
 return {limit,edge};
}
// Equal-area cells exchange only loose mantle. A cliff can remain steep once
// its upper cell is bare. Opposed sweep directions avoid a persistent grid bias.
function settleMantle(g,support){
 const {n,heights,cover,bed,dx}=g,face=.9*dx,diagonal=face*Math.SQRT2;
 if(support)for(let i=0;i<cover.length;i++){
  const excess=Math.max(0,bed[i]+cover[i]-support.limit[i]);
  if(excess>0){cover[i]-=excess;cover[support.edge[i]]+=excess;}
 }
 for(let i=0;i<cover.length;i++)heights[i]=bed[i]+cover[i];
 function transfer(a,b,limit){
  if(heights[a]<heights[b])[a,b]=[b,a];
  const excess=heights[a]-heights[b]-limit;
  if(excess<=.001||cover[a]<=1e-10)return false;
  const room=support?support.limit[b]-heights[b]:Infinity;
  const move=Math.min(cover[a],.5*excess,room);
  if(move<1e-10)return false;
  cover[a]-=move;cover[b]+=move;heights[a]=bed[a]+cover[a];heights[b]=bed[b]+cover[b];return true;
 }
 let changed=true,reverse=false;
 while(changed){
  changed=false;
  for(let k=0;k<cover.length;k++){
   const i=reverse?cover.length-1-k:k,x=i%n,below=i+n<cover.length;
   if(x+1<n&&transfer(i,i+1,face))changed=true;
   if(below&&transfer(i,i+n,face))changed=true;
   if(below&&x+1<n&&transfer(i,i+n+1,diagonal))changed=true;
   if(below&&x>0&&transfer(i,i+n-1,diagonal))changed=true;
  }
  reverse=!reverse;
 }
}
function makeRegion(seed,material){
 const L=32,n=65,dx=L/n,area=dx*dx,N=n*n,r=rand(seed),ph=Array.from({length:8},()=>r()*Math.PI*2);
 const g={n,dx,dz:dx,x0:(dx-L)/2,z0:(dx-L)/2,area,bed:new Float64Array(N),cover:new Float64Array(N),
  heights:new Float64Array(N),basal:new Float64Array(N),capacity:new Float64Array(N),intake:new Float64Array(N),deepRate:new Float64Array(N),outlets:[]};
 const inherited=new Float64Array(N),exposure=new Float64Array(N);
 const strike=.35+.5*Math.sin(ph[0]),c=Math.cos(strike),s=Math.sin(strike);
 for(let i=0;i<N;i++){
  const x=g.x0+i%n*dx,z=g.z0+Math.floor(i/n)*dx;
  const a=x*c+z*s,b=z*c-x*s;
  // Smooth uplift and bedding continue across the whole region. No channel
  // location, land-cover class or rockfall position is supplied.
  const relief=3.5*Math.cos(a*.21+ph[1])+.98*Math.cos(.31*b-.09*a+ph[2])+
   .68*Math.sin(.34*b+.19*a+ph[3])+.32*Math.cos(.51*x+.25*z+ph[4]);
  // The closed sides represent drainage divides and the downstream centre
  // is the open boundary. Taper the inherited relief into those boundaries
  // so a low corner cannot acquire an artificial retaining wall.
  const ease=t=>{t=clamp(t,0,1);return t*t*(3-2*t);};
  const interior=ease((L/2-Math.abs(x))/4)*ease((L/2-z)/5);
  inherited[i]=6-.20*z+2.3*(x/(L/2))**2+relief*interior;
  const horizon=1.5+.19*a+.62*Math.sin(.17*b+ph[5]);
  const period=2.4;
  let h=inherited[i],work=1.4;
  while(work>1e-10){
   const course=Math.floor((h-horizon-1e-10)/period),base=horizon+course*period,top=base+material.thickness;
   const hard=h<=top+1e-10,contact=hard?base:top,strength=hard?material.resistance:1;
   const cut=Math.min(h-contact,work/strength);
   h-=cut;work-=cut*strength;
  }
  g.bed[i]=h;
  const lower=horizon+period*Math.floor((h-horizon)/period);
  g.basal[i]=lower;exposure[i]=h-lower<=material.thickness?1:0;
  if(Math.floor(i/n)===n-1&&Math.abs(x)<=8)g.outlets.push(i);
 }
 // Initial mantle comes from weathering the inherited surface, with loose
 // material moving downslope to lower ground before the storm history starts.
 const prep=surfaceRouting({...g,heights:g.bed}),load=new Float64Array(N);
 for(const i of prep.order){
  const made=(inherited[i]-g.bed[i])*material.soilYield;
  const loose=load[i]+made,j=prep.down[i];
  const mobile=j>=0?loose*(1-Math.exp(-1.9*prep.grade[i])):0;
  g.cover[i]=loose-mobile;if(j>=0)load[j]+=mobile;
  g.heights[i]=g.bed[i]+g.cover[i];
 }
 settleMantle(g);
 const blocks=[];
 // The joint spacing defines a fabric over the whole bed. Exposed remnants
 // of its competent courses enter as explicit rock above the weathered matrix.
 for(let z=g.z0+material.spacing;z<L/2-material.spacing;z+=material.spacing){
  for(let x=g.x0+material.spacing;x<L/2-material.spacing;x+=material.spacing){
   const ox=(r()-.5)*.65*material.spacing,oz=(r()-.5)*.65*material.spacing;
   const i=Math.round((z+oz-g.z0)/dx)*n+Math.round((x+ox-g.x0)/dx);
   const size=.34+.22*r();
   if(!exposure[i]||g.cover[i]>.68*material.thickness||prep.grade[i]<.18)continue;
   const half=[size*material.spacing*.64,material.thickness*(.30+.18*r()),size*material.spacing*.39];
   const wx=g.x0+i%n*dx,wz=g.z0+Math.floor(i/n)*dx;
   const warp=.62*.17*Math.cos(.17*(wz*c-wx*s)+ph[5]);
   const block=jointBlock(g,i,half,strike+(r()-.5)*.38,{top:g.basal[i]+material.thickness,thickness:material.thickness,
    sx:.19*c-warp*s,sz:.19*s+warp*c});
   if(block)blocks.push(block);
  }
 }
 return {g,blocks};
}
function hydraulics(g,blocked,material){
 for(let i=0;i<g.cover.length;i++){
  const bare=1-blocked[i];
  g.capacity[i]=Math.max(.002,g.cover[i]*.30);
  g.intake[i]=material.intake*(.35+.65*(1-Math.exp(-g.cover[i]*5)))*bare;
  g.deepRate[i]=(.00006+.00020*(1-Math.exp(-g.cover[i]*4)))*bare;
 }
}
function transport(g,routing,through,material,support){
 const load=new Float64Array(through.length),deposits=new Float64Array(through.length);
 let exported=0,eroded=0;
 const outlets=new Set(g.outlets);
 for(const i of routing.order){
  const demand=.032*through[i]*routing.grade[i];
  const soil=Math.min(g.cover[i],demand);
  const rock=Math.min(Math.max(0,g.bed[i]-g.basal[i]),(demand-soil)/material.resistance);
  g.cover[i]-=soil;g.bed[i]-=rock;eroded+=(soil+rock)*g.area;
  const loose=load[i]+soil+rock,j=routing.down[i];
  if(outlets.has(i))exported+=loose*g.area;
  else if(j<0)deposits[i]+=loose;
  else{
   const carry=Math.min(loose,.075*through[i]*Math.sqrt(routing.grade[i]));
   deposits[i]+=loose-carry;load[j]+=carry;
  }
 }
 for(let i=0;i<load.length;i++)g.cover[i]+=deposits[i];
 settleMantle(g,support);
 return {eroded,exported,deposited:sum(deposits)*g.area};
}
export function regionHistory({geology='ledge',climate='burst',seed=47,pile='retained'}={},notify){
 if(!Object.hasOwn(geologies,geology)||!Object.hasOwn(climates,climate)||!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff||!['retained','removed'].includes(pile))throw Error('Invalid region recipe');
 const material=geologies[geology],duration=climates[climate].duration,{g,blocks}=makeRegion(seed,material);
 const N=g.n*g.n,frames=[],initial=blocks.map(b=>b.pose),budget={rain:0,exported:0,evaporation:0,deep:0};
 const water={soil:new Float64Array(N),pond:new Float64Array(N),budget};
 const sourceHeights=g.heights.slice();
 let support=attachedSupport(g,blocks,sourceHeights);
 let poses=initial,routing,barrier,clock=0;
 function rebuild(){
  const {obstruction:height,blocked}=obstruction(g,blocks,poses);
  barrier=height;hydraulics(g,blocked,material);
  for(let i=0;i<N;i++){
   const spill=Math.max(0,water.soil[i]-g.capacity[i]);water.soil[i]-=spill;water.pond[i]+=spill;
  }
  routing=surfaceRouting({...g,heights:g.heights.map((v,i)=>v+height[i])});
  const result=routing.route(water.pond);
  water.pond=result.pond;budget.exported+=result.exported;
 }
 let sediment=null;
 function save(stage){
  const soilM3=sum(water.soil)*g.area,pondM3=sum(water.pond)*g.area;
  frames.push({stage,hours:clock,heights:g.heights.slice(),cover:g.cover.slice(),soil:water.soil.slice(),pond:water.pond.slice(),
   barrier:barrier.slice(),capacity:g.capacity.slice(),poses,budget:{...budget,soilM3,pondM3,
    residual:budget.rain-budget.exported-budget.evaporation-budget.deep-soilM3-pondM3},sediment});
 }
 function hours(count,rate){
  const total=new Float64Array(N);
  for(let t=0;t<count;t++){
   const flux=rainHour(g,water,routing,rate);
   for(let i=0;i<N;i++)total[i]+=flux[i];clock++;
  }
  return total;
 }
 function storm(){
  hours(12-duration,0);const flow=hours(duration,48/duration);
  sediment=transport(g,routing,flow,material,support);rebuild();return flow;
 }
 rebuild();save(0);
 const firstFlow=storm();save(1);
 // Local slope stability on a weakened joint. Seepage and concentrated runoff
 // reduce effective support for this first release episode; initial slopes and
 // actual storm flux select the sites. All released units share one physical world.
 hours(36,0);save(2);
 const released=blocks.map(b=>{
  const i=b.i;
  const slope=Math.hypot((g.bed[i+1]-g.bed[i-1])/(2*g.dx),(g.bed[i+g.n]-g.bed[i-g.n])/(2*g.dz));
  const nearby=[i,i-1,i+1,i-g.n,i+g.n];
  const wet=Math.max(...nearby.map(k=>water.soil[k]/Math.max(.001,g.capacity[k])));
  const flow=Math.max(...nearby.map(k=>firstFlow[k]));
  return flow>0&&slope>.86*(1-.45*wet)/(1+2.4*flow);
 });
 const fall=settleBlocks(g,blocks,released,notify);
 support=attachedSupport(g,blocks.filter((_,i)=>!released[i]),sourceHeights);
 poses=fall.final.map((p,i)=>pile==='removed'&&released[i]?null:p);
 rebuild();save(3);storm();save(4);hours(36,0);save(5);
 return {recipe:{geology,climate,seed,pile},grid:{n:g.n,dx:g.dx,dz:g.dz,x0:g.x0,z0:g.z0,outlets:g.outlets,basal:g.basal,bedThickness:material.thickness},
  blocks:blocks.map(({id,i,solid,mass})=>({id,i,vertices:solid.positions,mass})),released,fall,frames};
}
