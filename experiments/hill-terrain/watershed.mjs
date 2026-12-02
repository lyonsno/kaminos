import {drainage, formationKey, FORMATION_PRESETS} from './formation.mjs';
import {buildConvexRock} from './rock-geometry.mjs';
import {PARTICLE_WORDS, rockMoments, volumeConfig} from './volume-model.mjs';

// One authored resistant course over a weak toe in the prepared pastoral catchment.
// Distances below are metres in the interaction solver. The cache is enlarged
// uniformly so its slopes and drainage directions survive the unit conversion.
const scale=4, siteX=73, siteZ=117;
const halfWidth=.9, back=-.8, front=.4, rowDepth=.6;
const weakThickness=.38, capThickness=.24;
const basalDip=.8;
const bedding=(x,z)=>4.28-.12*x-.35*z;
const saturate=x=>Math.max(0,Math.min(1,x));
const liveFraction=(x,z)=>saturate(Math.min(2.08-Math.abs(x),z+1.94,4.93-z)/.48);
const preset=FORMATION_PRESETS.find(p=>p.id==='pastoral-hill-tors');

function bedPiece(id,x0,x1,z0,z1,bottom,thickness,anchored,density){
 const planes=[[1,0,0,x1],[-1,0,0,-x0],[0,0,1,z1],[0,0,-1,-z0],
  [.12,1,.35,bedding(0,0)+bottom+thickness],[-.12,-1,-.35,-bedding(0,0)-bottom]];
 // The outer daylight face and the weathered shoulders are shared by the
 // entire course. Interior joints partition that same solid at either spacing.
 if(bottom===0){
  planes[5]=[-.12,-1,-(.35+basalDip),-bedding(0,0)-basalDip*back];
 }else{
  const high=bedding(0,0)+bottom+thickness;
  planes.push([.12+.32,1,.35,high+.32*.56],[.12-.20,1,.35,high+.20*.48],[.12,1,.35+.48,high+.48*.16]);
  if(x1<halfWidth-1e-8)planes[0]=[1,0,-.13,x1+.13*.2];
  if(x0>-halfWidth+1e-8)planes[1]=[-1,0,.13,-x0-.13*.2];
 }
 const world=buildConvexRock(planes), m=rockMoments(world,density);
 const solid=buildConvexRock(planes.map(([x,y,z,d])=>[x,y,z,d-x*m.center[0]-y*m.center[1]-z*m.center[2]]));
 return {id,solid,position:m.center,rotation:[0,0,0,1],velocity:[0,0,0],omega:[0,0,0],mass:m.mass,volume:m.volume,inertia:m.inertia,anchored,bed:bottom===0?0:1};
}

export function terrainHeight(g,x,z){
 const u=Math.max(0,Math.min(g.n-1,(x-g.x0)/g.dx)),v=Math.max(0,Math.min(g.n-1,(z-g.z0)/g.dz));
 const ix=Math.min(g.n-2,Math.floor(u)),iz=Math.min(g.n-2,Math.floor(v)),i=iz*g.n+ix;
 const fx=u-ix,fz=v-iz,h=g.heights;
 if(fx+fz<=1)return h[i]+fx*(h[i+1]-h[i])+fz*(h[i+g.n]-h[i]);
 return h[i+g.n+1]+(1-fx)*(h[i+g.n]-h[i+g.n+1])+(1-fz)*(h[i+1]-h[i+g.n+1]);
}

export function makeWatershed(formation,{jointSpacing=.8,exposure=.7}={}){
 if(formationKey(formation.config)!==formationKey(preset.patch))throw Error('The watershed section requires the prepared pastoral formation');
 if(!Number.isFinite(jointSpacing)||jointSpacing<.2||jointSpacing>1.8)throw Error('Joint spacing must be 0.2–1.8 m');
 if(!Number.isFinite(exposure)||exposure<0||exposure>1)throw Error('Erosion exposure must be between 0 and 1');
 const c=formation.config,n=c.resolution,dx=c.width*scale/(n-1),dz=c.length*scale/(n-1);
 const x0=-siteX*dx,z0=-siteZ*dz,N=n*n,area=dx*dz;
 const config=volumeConfig({cell:.16,spacing:.10,dimensions:[33,47,52],origin:[-2.64,-.48,-2.56],fixture:'outcrop'});
 const density=config.rockDensity,soilDensity=config.density;
 const heights=new Float32Array(N),cover=new Float32Array(N),localDepth=new Float32Array(N);
 const ground={n,dx,dz,x0,z0,heights,cover};
 // Merge the bedding surface into the existing bank. Keep the course footprint
 // clear of the initial mantle. The loose mantle inside the physical section
 // becomes APIC material; the complementary portion stays in the static surface.
 for(let z=0;z<n;z++)for(let x=0;x<n;x++){
  const i=z*n+x,wx=x0+x*dx,wz=z0+z*dz;
  const outside=Math.max(Math.abs(wx)-halfWidth,back-wz,wz-front);
  const blend=saturate((outside-.26)/.64);
  const basalSurface=bedding(wx,wz)-basalDip*(wz-back);
  const bed=formation.state[i*4]*scale*blend+basalSurface*(1-blend);
  cover[i]=formation.state[i*4+1]*scale*blend;
  const live=liveFraction(wx,wz);
  localDepth[i]=cover[i]*live;
  heights[i]=bed+cover[i]-localDepth[i];
 }
 const route=drainage(formation.state,c);
 const toe=(siteZ+Math.ceil(front/dz))*n+siteX;
 const downstream=route.receiver[toe];
 if(downstream<0)throw Error('Ledge toe must drain into the watershed');
 const elevation=i=>formation.state[4*i]+formation.state[4*i+1];
 const slope=Math.max(0,(elevation(toe)-elevation(downstream))/route.distance[toe]);
 // A bounded formation episode undercuts only the exposed weak unit. The
 // resistance contrast treats the cap as competent on this episode's timescale.
 const scour=c.incision*Math.sqrt(route.area[toe]/(area/(scale*scale)))*slope*scale;
 const retreat=Math.min(front-back,scour*exposure*2);
 const supportEnd=front-retreat,bodies=[];
 if(supportEnd>back+1e-7)bodies.push(bedPiece('weak-bed',-halfWidth,halfWidth,back,supportEnd,0,weakThickness,true,density));
 const columns=Math.ceil(2*halfWidth/jointSpacing),width=2*halfWidth/columns;
 for(let row=0;row<2;row++)for(let col=0;col<columns;col++){
  const z=back+row*rowDepth,x=-halfWidth+col*width;
  // Gravity can tip the block when the vertical through its mass centre
  // leaves the surviving support footprint. The rigid solver handles motion.
  const slab=bedPiece('cap-'+row+'-'+col,x,x+width,z,z+rowDepth,weakThickness,capThickness,true,density);
  slab.anchored=slab.position[2]<=supportEnd;bodies.push(slab);
 }
 // For this dipping basal contact, integrate the thickness of the weak
 // wedge over the excavated length; the surviving mesh independently measures it.
 const weakMassTo=z=>2*halfWidth*density*(z-back)*(weakThickness+.5*basalDip*(z-back));
 const weakSourceMass=weakMassTo(front);
 const weakRemainingMass=bodies.find(b=>b.bed===0)?.mass??0;
 const fineMass=weakSourceMass-weakMassTo(supportEnd);
 let load=fineMass,localFineMass=0,valleyFineMass=0;
 // Route fines over the cached drainage receiver network. An exponential
 // settling length (metres) integrates a constant deposition probability per
 // unit distance. Unsettled mass reaching the open outlet leaves the scene.
 let pathLength=0;
 for(let i=toe;route.receiver[i]>=0;i=route.receiver[i]){
  const j=route.receiver[i],distance=route.distance[i]*scale;
  const landed=load*(-Math.expm1(-distance/5));load-=landed;
  pathLength+=distance;
  const cx=j%n,cz=Math.floor(j/n),radius=.58+.065*pathLength;
  const footprint=[];let weightSum=0;
  for(let z=Math.max(0,cz-Math.ceil(radius/dz));z<=Math.min(n-1,cz+Math.ceil(radius/dz));z++){
   for(let x=Math.max(0,cx-Math.ceil(radius/dx));x<=Math.min(n-1,cx+Math.ceil(radius/dx));x++){
    const idx=z*n+x,wx=x0+x*dx,wz=z0+z*dz;
    if(Math.abs(wx)<=halfWidth&&wz>=back&&wz<=front)continue;
    const r2=(((x-cx)*dx)**2+((z-cz)*dz)**2)/radius**2;
    if(r2>=1)continue;
    const rise=Math.max(0,scale*(elevation(idx)-elevation(j)));
    const weight=(1-r2)**2*Math.exp(-rise/.22);
    footprint.push([idx,liveFraction(wx,wz),weight]);weightSum+=weight;
   }
  }
  if(!weightSum){load+=landed;continue;}
  for(const [idx,live,weight] of footprint){
   const mass=landed*weight/weightSum,d=mass/(soilDensity*area);
   cover[idx]+=d;localDepth[idx]+=live*d;heights[idx]+=(1-live)*d;
   localFineMass+=live*mass;valleyFineMass+=(1-live)*mass;
  }
 }
 // Sample each node's dual cell by subcolumns. Their masses partition the
 // column volume exactly, including partial layers and sub-grain deposits.
 const particles=[],h=config.spacing,sx=Math.ceil(dx/h),sz=Math.ceil(dz/h);
 for(let i=0;i<N;i++){
  const depth=localDepth[i];if(depth<=0)continue;
  const layers=Math.ceil(depth/h),vol=area*depth/(sx*sz*layers);
  for(let a=0;a<sx;a++)for(let b=0;b<sz;b++){
   const x=x0+(i%n+((a+.5)/sx-.5))*dx,z=z0+(Math.floor(i/n)+((b+.5)/sz-.5))*dz;
   const bottom=terrainHeight(ground,x,z);
   for(let l=0;l<layers;l++){
    const p=Array(PARTICLE_WORDS).fill(0);p[0]=x;p[1]=bottom+(l+.5)*depth/layers;p[2]=z;p[3]=vol*soilDensity;p[7]=vol;particles.push(...p);
   }
  }
 }
 const free=bodies.filter(b=>!b.anchored);
 const account={bodyIds:bodies.map(b=>b.id),jointSpacing,effectiveSpacing:width,exposure,retreat,freeSlabs:free.length,releasedMass:free.reduce((v,b)=>v+b.mass,0),weakSourceMass,weakRemainingMass,fineMass,localFineMass,valleyFineMass,outletMass:load};
 return {ground,account,model:{config,bodies,particles:new Float32Array(particles),ground,weatheredMass:0,history:[],conditioning:{kind:'jointed bed on eroded support'},source:'pastoral-watershed-section'}};
}
