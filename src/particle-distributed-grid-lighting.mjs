import {PARTICLE_LIGHT_MATERIAL_WGSL} from './volume-optical-particles.mjs';
import {PARTICLE_STATE_WGSL} from './volume-particle-state.mjs';
import {PARTICLE_COVERAGE_WGSL} from './volume-particle-coverage.mjs';
import {buildTriangleVisibility} from './scene-light-visibility.mjs';
import {createPreparedSmoke,preparedSmokePlan} from './scene-prepared-smoke.mjs';
import {lightingDirections,receiverDispatch} from './scene-volume-gather.mjs';
import {packSceneSmokeLights} from './scene-smoke-lights.mjs';
import {sceneSourceLocalPoint} from './scene-volume-source.mjs';

const u32=(v,min=0)=>Number.isSafeInteger(v)&&v>=min&&v<=0xffffffff;

export function distributedGridPlan(limits,{dims,slots,receiverGrid=12,extinctionGrid=24,sources=6,width=2,directions=24,smokeRefinement=2,sceneLightCount=0}){
 if(!Array.isArray(dims)||dims.length!==3||!dims.every(n=>u32(n,1)))throw Error('Invalid particle lighting domain dimensions');
 for(const [name,v] of Object.entries({slots,receiverGrid,extinctionGrid,sources,width,smokeRefinement}))if(!u32(v,1))throw Error('Invalid distributed grid '+name);
 if(!u32(directions,2)||directions%2!==0)throw Error('Distributed grid directions must be a positive even integer');
 if(!u32(sceneLightCount,0))throw Error('Invalid distributed grid scene light count');
 const gridShape=dims.map(n=>Math.max(1,Math.ceil(n*receiverGrid/dims[0])));
 const extShape=dims.map(n=>Math.max(1,Math.ceil(n*extinctionGrid/dims[0])));
 const receiverCount=gridShape.reduce((a,b)=>a*b,1);
 const extCount=extShape.reduce((a,b)=>a*b,1);
 if(gridShape.some(n=>n>limits.maxTextureDimension3D))throw Error('Distributed receiver grid exceeds 3D texture capacity');
 const prepared=preparedSmokePlan(gridShape,smokeRefinement,limits);
 const maxBinding=Math.min(limits.maxBufferSize,limits.maxStorageBufferBindingSize);
 const bufferSizes={
  seeds:sources*16,
  sourceKeys:sources*8,
  membership:slots*4,
  groups:sources*80,
  extinction:extCount*4,
  envDirections:directions*16,
  envHits:receiverCount*directions*4,
  sceneLights:Math.max(1,sceneLightCount)*64,
  sceneLightHits:Math.max(1,receiverCount*sceneLightCount)*4,
 };
 for(const [name,bytes] of Object.entries(bufferSizes)){
  if(!Number.isSafeInteger(bytes)||Math.max(16,bytes)>maxBinding)throw Error(`Distributed grid ${name} requires ${bytes} bytes; exceeds device binding limit`);
 }
 const maxWg=limits.maxComputeWorkgroupsPerDimension;
 if(sources>maxWg||Math.ceil(slots/64)>maxWg||Math.ceil(extCount/64)>maxWg)throw Error('Distributed grid particle dispatch exceeds device workgroup limit');
 receiverDispatch(receiverCount,maxWg);
 receiverDispatch(receiverCount*directions,maxWg);
 if(sceneLightCount>0)receiverDispatch(receiverCount*sceneLightCount,maxWg);
 receiverDispatch(prepared.sampleCount,maxWg);
 const receiverTextureBytes=receiverCount*16;
 const totalBytes=receiverTextureBytes+prepared.weightBytes+prepared.maskBytes+prepared.planeBytes+prepared.sampleCount*16+
  Object.values(bufferSizes).reduce((a,b)=>a+Math.max(16,b),0);
 return {gridShape,extShape,receiverCount,extCount,coarsePitch:2/receiverGrid,prepared,bufferSizes,totalBytes};
}

export const PARTICLE_DISTRIBUTED_GRID_WGSL=/* wgsl */`${PARTICLE_LIGHT_MATERIAL_WGSL}${PARTICLE_STATE_WGSL}${PARTICLE_COVERAGE_WGSL}
struct SpawnedEmitterGroup {
 center:vec4<f32>,
 spread:vec4<f32>,
 flux:vec4<f32>,
 areaDiag:vec4<f32>,
 lo:vec4<f32>,
}
struct GridSolveParams {
 counts:vec4<u32>,      // x:slots, y:sources, z:width, w:receiverCount
 gridDims:vec4<u32>,    // xyz:receiverGridShape, w:directions
 extDims:vec4<u32>,     // xyz:extShape, w:nodeCount
 lightCounts:vec4<u32>, // x:sceneLightCount, y:envEnabled, z:smokeActive, w:dispatchWidth
 domainBox:vec4<f32>,   // xyz:origin (-1,-1,-1), w:domainPitch
 extCell:vec4<f32>,     // xyz:extCellSize, w:6.1281 / extCellVolume
 gains:vec4<f32>,       // x:fireGain, y:envGain, z:sceneLightGain, w:coarsePitch
 scales:vec4<f32>,      // x:worldScale, yzw:extHi
}
struct BvhNode {lo:vec4<f32>,hi:vec4<f32>,range:vec4<u32>}
struct BvhTriangle {a:vec4<f32>,e1:vec4<f32>,e2:vec4<f32>}
struct SmokeGridParams {dims:vec4<u32>,extent:vec4<f32>,time:vec4<f32>,threshold:vec4<f32>,glow:vec4<f32>}
struct SceneLight {positionType:vec4<f32>,colorDecay:vec4<f32>,directionCutoff:vec4<f32>,spot:vec4<f32>}

@group(0) @binding(0) var<storage,read> particles:array<Particle>;
@group(0) @binding(1) var<uniform> optical:Options;
@group(0) @binding(2) var<uniform> solve:GridSolveParams;
@group(0) @binding(3) var<storage,read> birthGenerations:array<u32>;
@group(0) @binding(4) var<storage,read_write> sourceKeys:array<vec2<u32>>;
@group(0) @binding(5) var<storage,read_write> seeds:array<vec4<f32>>;
@group(0) @binding(6) var<storage,read_write> membership:array<u32>;
@group(0) @binding(7) var<storage,read_write> groups:array<SpawnedEmitterGroup>;
@group(0) @binding(8) var<storage,read_write> extBits:array<atomic<u32>>;
@group(0) @binding(9) var<storage,read> extDensity:array<f32>;
@group(0) @binding(11) var<uniform> smokeParams:SmokeGridParams;
@group(0) @binding(12) var<storage,read> nodes:array<BvhNode>;
@group(0) @binding(13) var<storage,read> triangles:array<BvhTriangle>;
@group(0) @binding(14) var<storage,read> envDirections:array<vec4<f32>>;
@group(0) @binding(15) var<storage,read_write> envHitsRw:array<f32>;
@group(0) @binding(16) var<storage,read> envHits:array<f32>;
@group(0) @binding(17) var environment:texture_2d<f32>;
@group(0) @binding(18) var<storage,read> sceneLights:array<SceneLight>;
@group(0) @binding(19) var<storage,read_write> sceneLightHitsRw:array<f32>;
@group(0) @binding(20) var<storage,read> sceneLightHits:array<f32>;
@group(0) @binding(21) var receiverOut:texture_storage_3d<rgba32float,write>;
@group(0) @binding(22) var<storage,read> smokeCells:array<vec4<f32>>;

var<workgroup> wgCenter:array<vec4<f32>,64>;
var<workgroup> wgFlux:array<vec4<f32>,64>;
var<workgroup> wgArea:array<vec4<f32>,64>;
var<workgroup> wgPos2:array<vec3<f32>,64>;
var<workgroup> wgRad2:array<vec3<f32>,64>;
var<workgroup> wgSlot:array<u32,64>;
var<workgroup> wgFlag:u32;

fn gridPacketKeyLive(key:vec2<u32>)->bool{
 return key.x<solve.counts.x&&key.y>0u&&key.y<0xffffffffu&&birthGenerations[key.x]==key.y&&particles[key.x].anchor.w>0.0;
}
fn gridEmitterActive(p:Particle)->bool{
 if(p.anchor.w<=0.0||p.shape.w<=0.0){return false;}
 if(optical.appearance.x>0.0&&p.motion.x<=0.0&&300.0+p.state.y*optical.appearance.x<=820.0){return false;}
 let cutoff=max(optical.work.w,select(0.0,optical.oxidation.w,optical.appearance.x>0.0&&p.motion.x<=0.0));
 return dot(particleLightIntrinsic(p),vec3<f32>(.2126,.7152,.0722))>cutoff;
}
fn gridPacketPower(p:Particle)->f32{
 if(!gridEmitterActive(p)){return 0.0;}
 let style=coverageStyle(p,optical);
 if(style.x<=0.0){return 0.0;}
 let r=particleLightBaseRadius(p,optical)*style.x;
 let fade=select(1.0,particleLifeFade(p.motion.w,optical.lifeControl.y),optical.lifeControl.x>0.0);
 return max(0.0,dot(particleLightIntrinsic(p),vec3<f32>(.2126,.7152,.0722)))*p.shape.w*r.x*r.y*fade;
}

@compute @workgroup_size(64) fn sourceSeeds(@builtin(local_invocation_index) tid:u32){
 let groupCount=solve.counts.y;
 for(var group=0u;group<groupCount;group++){
  if(tid==0u){
   let old=sourceKeys[group];
   let keep=gridPacketKeyLive(old)&&gridPacketPower(particles[old.x])>0.0;
   if(keep){seeds[group]=vec4<f32>(particles[old.x].anchor.xyz,1.0);}
   else{sourceKeys[group]=vec2<u32>(0u);seeds[group]=vec4<f32>(0.0);}
  }
 }
 storageBarrier();workgroupBarrier();
 for(var group=0u;group<groupCount;group++){
  if(tid==0u){wgFlag=select(0u,1u,seeds[group].w>0.0);}
  workgroupBarrier();
  let skipGroup=wgFlag!=0u;
  let first=group*solve.counts.x/groupCount;
  let end=(group+1u)*solve.counts.x/groupCount;
  var chosen=vec4<f32>(0.0);var slot=0u;
  if(!skipGroup){
   for(var i=first+tid;i<end;i+=64u){
    let p=particles[i];let w=gridPacketPower(p);let gen=birthGenerations[i];
    if(w<=0.0||gen==0u||gen==0xffffffffu){continue;}
    var taken=false;
    for(var o=0u;o<groupCount;o++){if(seeds[o].w>0.0&&sourceKeys[o].x==i){taken=true;}}
    if(!taken&&w>chosen.w){chosen=vec4<f32>(p.anchor.xyz,w);slot=i;}
   }
  }
  wgCenter[tid]=chosen;wgSlot[tid]=slot;workgroupBarrier();
  for(var stride=32u;stride>0u;stride/=2u){
   if(tid<stride&&wgCenter[tid+stride].w>wgCenter[tid].w){wgCenter[tid]=wgCenter[tid+stride];wgSlot[tid]=wgSlot[tid+stride];}
   workgroupBarrier();
  }
  if(tid==0u){wgFlag=select(0u,1u,!skipGroup&&wgCenter[0].w<=0.0);}
  workgroupBarrier();
  let runFallback=wgFlag!=0u;
  if(runFallback){
   chosen=vec4<f32>(0.0);slot=0u;
   for(var i=tid;i<solve.counts.x;i+=64u){
    let p=particles[i];let w=gridPacketPower(p);let gen=birthGenerations[i];
    if(w<=0.0||gen==0u||gen==0xffffffffu){continue;}
    var taken=false;var minDist2=3.402823e38;var anyActive=false;
    for(var o=0u;o<groupCount;o++){
     if(seeds[o].w>0.0){
      anyActive=true;
      if(sourceKeys[o].x==i){taken=true;}
      let diff=p.anchor.xyz-seeds[o].xyz;minDist2=min(minDist2,dot(diff,diff));
     }
    }
    if(taken){continue;}
    let score=w*select(1.0,max(minDist2,1e-8),anyActive);
    if(score>chosen.w){chosen=vec4<f32>(p.anchor.xyz,score);slot=i;}
   }
   wgCenter[tid]=chosen;wgSlot[tid]=slot;
  }
  workgroupBarrier();
  for(var stride=32u;stride>0u;stride/=2u){
   if(runFallback&&tid<stride&&wgCenter[tid+stride].w>wgCenter[tid].w){wgCenter[tid]=wgCenter[tid+stride];wgSlot[tid]=wgSlot[tid+stride];}
   workgroupBarrier();
  }
  if(tid==0u&&!skipGroup){
   var key=vec2<u32>(0u);
   if(wgCenter[0].w>0.0){key=vec2<u32>(wgSlot[0],birthGenerations[wgSlot[0]]);}
   sourceKeys[group]=key;
   seeds[group]=vec4<f32>(wgCenter[0].xyz,select(0.0,1.0,key.y>0u));
  }
  storageBarrier();workgroupBarrier();
 }
}

@compute @workgroup_size(64) fn assignSources(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=solve.counts.x){return;}
 let p=particles[i];var selected=0xffffffffu;var nearest=3.402823e38;
 if(gridPacketPower(p)>0.0){
  for(var g=0u;g<solve.counts.y;g++){
   if(seeds[g].w<=0.0){continue;}
   let delta=p.anchor.xyz-seeds[g].xyz;let d=dot(delta,delta);
   if(d<nearest){nearest=d;selected=g;}
  }
 }
 membership[i]=selected;
}

@compute @workgroup_size(64) fn refitSources(@builtin(workgroup_id) id:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let group=id.x;
 var sumCenter=vec4<f32>(0.0);
 var sumFlux=vec4<f32>(0.0);
 var sumArea=vec4<f32>(0.0);
 var sumPos2=vec3<f32>(0.0);
 var sumRad2=vec3<f32>(0.0);
 for(var i=tid;i<solve.counts.x;i+=64u){
  if(membership[i]!=group){continue;}
  let p=particles[i];let w=gridPacketPower(p);
  if(w<=0.0){continue;}
  let style=coverageStyle(p,optical);
  let fade=select(1.0,particleLifeFade(p.motion.w,optical.lifeControl.y),optical.lifeControl.x>0.0);
  let r=particleLightBaseRadius(p,optical)*style.x*vec3<f32>(1.0,1.0,style.z);
  let baseArea=max(r.x*r.y,1e-12);
  let vol=6.1281*baseArea*p.shape.w;
  let emitRgb=particleLightIntrinsic(p)*optical.gain.x*fade*vol;
  let axes=particleFrame(p.shape.yz,select(0.0,optical.raster.z,optical.support.w>=0.5),r.x!=r.z);
  let a0=axes[0]*(r.y*r.z);let a1=axes[1]*(r.z*r.x);let a2=axes[2]*(r.x*r.y);
  let diag=(a0*a0+a1*a1+a2*a2)/(baseArea*baseArea);
  sumCenter+=vec4<f32>(p.anchor.xyz*w,w);
  sumFlux+=vec4<f32>(emitRgb,1.0);
  sumArea+=vec4<f32>(diag*w,r.x+r.y+r.z);
  sumPos2+=p.anchor.xyz*p.anchor.xyz*w;
  sumRad2+=r*r*w;
 }
 wgCenter[tid]=sumCenter;wgFlux[tid]=sumFlux;wgArea[tid]=sumArea;wgPos2[tid]=sumPos2;wgRad2[tid]=sumRad2;workgroupBarrier();
 for(var stride=32u;stride>0u;stride/=2u){
  if(tid<stride){
   wgCenter[tid]+=wgCenter[tid+stride];
   wgFlux[tid]+=wgFlux[tid+stride];
   wgArea[tid]+=wgArea[tid+stride];
   wgPos2[tid]+=wgPos2[tid+stride];
   wgRad2[tid]+=wgRad2[tid+stride];
  }
  workgroupBarrier();
 }
 if(tid==0u){
  var g:SpawnedEmitterGroup;
  if(wgCenter[0].w>0.0){
   let invW=1.0/wgCenter[0].w;
   let c=wgCenter[0].xyz*invW;
   let var3=max(vec3<f32>(0.0),wgPos2[0]*invW-c*c)+wgRad2[0]*invW;
   let halfSpan=max(vec3<f32>(solve.domainBox.w*0.5),sqrt(3.0*var3));
   g.center=vec4<f32>(c,wgCenter[0].w);
   g.spread=vec4<f32>(halfSpan,wgFlux[0].w);
   g.flux=vec4<f32>(wgFlux[0].xyz,1.0);
   g.areaDiag=vec4<f32>(max(vec3<f32>(1e-4),wgArea[0].xyz*invW),0.0);
   g.lo=vec4<f32>(c-halfSpan,1.0);
  }
  groups[group]=g;
 }
}

fn extCellId(c:vec3<i32>)->u32{return u32(c.x)+solve.extDims.x*(u32(c.y)+solve.extDims.y*u32(c.z));}
fn atomicAddExt(cell:u32,delta:f32){
 if(delta<=0.0){return;}
 var old=atomicLoad(&extBits[cell]);
 loop{
  let res=atomicCompareExchangeWeak(&extBits[cell],old,bitcast<u32>(bitcast<f32>(old)+delta));
  if(res.exchanged){break;}
  old=res.old_value;
 }
}

@compute @workgroup_size(64) fn depositParticleExtinction(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=solve.counts.x){return;}
 let p=particles[i];
 if(p.anchor.w<=0.0||p.shape.w<=0.0){return;}
 let sigma=particleLightExtinction(p,optical)*optical.material.w*optical.gain.y;
 if(sigma<=0.0){return;}
 let q=(p.anchor.xyz-solve.domainBox.xyz)/solve.extCell.xyz-vec3<f32>(0.5);
 if(any(q < -vec3<f32>(1.0))||any(q>vec3<f32>(solve.extDims.xyz))){return;}
 let style=coverageStyle(p,optical);
 if(style.x<=0.0||style.y<=0.0){return;}
 let r=particleLightBaseRadius(p,optical)*style.x;
 let fade=select(1.0,particleLifeFade(p.motion.w,optical.lifeControl.y),optical.lifeControl.x>0.0);
 let amount=sigma*fade*style.y*p.shape.w*r.x*r.y*solve.extCell.w;
 if(amount<=0.0){return;}
 let base=vec3<i32>(floor(q));let f=fract(q);
 let hi=vec3<i32>(solve.extDims.xyz)-vec3<i32>(1);
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),hi);
  let w=select(vec3<f32>(1.0)-f,f,vec3<bool>(x==1,y==1,z==1));
  atomicAddExt(extCellId(c),amount*w.x*w.y*w.z);
 }}}
}

fn persistentSmokeSigma(p:vec3<f32>)->f32{
 if(solve.lightCounts.z==0u||smokeParams.dims.w==0u){return 0.0;}
 let q=(p-solve.domainBox.xyz)/smokeParams.extent.xyz*vec3<f32>(smokeParams.dims.xyz)-vec3<f32>(0.5);
 let base=vec3<i32>(floor(q));let f=fract(q);
 let hi=vec3<i32>(smokeParams.dims.xyz)-vec3<i32>(1);
 var density=0.0;
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),hi);
  let w=select(vec3<f32>(1.0)-f,f,vec3<bool>(x==1,y==1,z==1));
  let idx=u32(c.x)+smokeParams.dims.x*(u32(c.y)+smokeParams.dims.y*u32(c.z));
  density+=smokeCells[idx].x*w.x*w.y*w.z;
 }}}
 return max(0.0,density)*optical.material.x*optical.material.y*optical.material.w*optical.gain.y;
}

@compute @workgroup_size(64) fn mergePersistentSmokeExtinction(@builtin(global_invocation_id) id:vec3<u32>){
 let total=solve.extDims.x*solve.extDims.y*solve.extDims.z;
 let i=id.x;if(i>=total||solve.lightCounts.z==0u){return;}
 let c=vec3<u32>(i%solve.extDims.x,(i/solve.extDims.x)%solve.extDims.y,i/(solve.extDims.x*solve.extDims.y));
 let center=solve.domainBox.xyz+(vec3<f32>(c)+vec3<f32>(0.5))*solve.extCell.xyz;
 let sigma=persistentSmokeSigma(center);
 if(sigma>0.0){atomicAddExt(i,sigma);}
}

fn receiverCoord(index:u32)->vec3<u32>{
 return vec3<u32>(index%solve.gridDims.x,(index/solve.gridDims.x)%solve.gridDims.y,index/(solve.gridDims.x*solve.gridDims.y));
}
fn receiverCenter(index:u32)->vec3<f32>{
 return solve.domainBox.xyz+(vec3<f32>(receiverCoord(index))+vec3<f32>(0.5))*solve.gains.w;
}
fn boxInterval(p:vec3<f32>,d:vec3<f32>,lo:vec3<f32>,hi:vec3<f32>,limit:f32)->vec2<f32>{
 var near=0.0;var far=limit;
 for(var a=0u;a<3u;a++){
  if(abs(d[a])<1e-20){if(p[a]<lo[a]||p[a]>hi[a]){return vec2<f32>(1.0,-1.0);}}
  else{let t0=(lo[a]-p[a])/d[a];let t1=(hi[a]-p[a])/d[a];near=max(near,min(t0,t1));far=min(far,max(t0,t1));}
 }
 return vec2<f32>(near,far);
}
fn firstSolid(p:vec3<f32>,d:vec3<f32>)->f32{
 var closest=1e20;var n=0u;let nodeCount=solve.extDims.w;
 loop{
  if(n>=nodeCount){break;}
  let node=nodes[n];let span=boxInterval(p,d,node.lo.xyz,node.hi.xyz,closest);
  if(span.y<span.x){n=node.range.x;continue;}
  if(node.range.z==0u){n++;continue;}
  for(var t=node.range.y;t<node.range.y+node.range.z;t++){
   let tri=triangles[t];let h=cross(d,tri.e2.xyz);let det=dot(tri.e1.xyz,h);
   if(abs(det)<1e-12*length(tri.e1.xyz)*length(tri.e2.xyz)){continue;}
   let s=p-tri.a.xyz;let u=dot(s,h)/det;let q=cross(s,tri.e1.xyz);let v=dot(d,q)/det;
   let distance=dot(tri.e2.xyz,q)/det;
   if(u>=0.0&&v>=0.0&&u+v<=1.0&&distance>0.00001&&distance<closest){closest=distance;}
  }
  n=node.range.x;
 }
 return closest;
}

fn mediumTransmission(p:vec3<f32>,d:vec3<f32>,limit:f32)->f32{
 let span=boxInterval(p,d,solve.domainBox.xyz,solve.scales.yzw,limit);
 if(span.y<=span.x){return 1.0;}
 let o=(p-solve.domainBox.xyz)/solve.extCell.xyz;
 let v=d/solve.extCell.xyz;
 let dims=vec3<i32>(solve.extDims.xyz);
 var t=span.x;let end=span.y;
 let pos=o+t*v;
 let step=vec3<i32>(sign(v));
 var c=clamp(vec3<i32>(select(floor(pos),ceil(pos)-vec3<f32>(1.0),v<vec3<f32>(0.0))),vec3<i32>(0),dims-vec3<i32>(1));
 var tau=0.0;
 let maxSteps=solve.extDims.x+solve.extDims.y+solve.extDims.z+4u;
 for(var iter=0u;iter<maxSteps;iter++){
  var next=vec3<f32>(3.402823e38);
  for(var a=0u;a<3u;a++){if(step[a]!=0){next[a]=(f32(c[a]+select(0,1,step[a]>0))-o[a])/v[a];}}
  let edge=min(min(next.x,next.y),next.z);
  tau+=max(0.0,extDensity[extCellId(c)])*max(0.0,min(edge,end)-t);
  if(edge>=end){break;}
  c+=select(vec3<i32>(0),step,next<=vec3<f32>(edge));
  t=max(t,edge);
  if(any(c<vec3<i32>(0))||any(c>=dims)){break;}
 }
 return exp(-min(tau,80.0));
}

fn emitterSlab(tau:f32)->f32{
 if(tau<1e-4){return 1.0-tau*0.5+tau*tau*0.16666667;}
 return (1.0-exp(-tau))/tau;
}
fn emitterMediumTransfer(p:vec3<f32>,d:vec3<f32>,tEnter:f32,tExit:f32)->f32{
 let span=boxInterval(p,d,solve.domainBox.xyz,solve.scales.yzw,tExit);
 if(span.y<=span.x){return 1.0;}
 let o=(p-solve.domainBox.xyz)/solve.extCell.xyz;
 let v=d/solve.extCell.xyz;
 let dims=vec3<i32>(solve.extDims.xyz);
 var t=span.x;let end=span.y;
 let pos=o+t*v;
 let step=vec3<i32>(sign(v));
 var c=clamp(vec3<i32>(select(floor(pos),ceil(pos)-vec3<f32>(1.0),v<vec3<f32>(0.0))),vec3<i32>(0),dims-vec3<i32>(1));
 var tauExt=0.0;var tauInt=0.0;
 let maxSteps=solve.extDims.x+solve.extDims.y+solve.extDims.z+4u;
 for(var iter=0u;iter<maxSteps;iter++){
  var next=vec3<f32>(3.402823e38);
  for(var a=0u;a<3u;a++){if(step[a]!=0){next[a]=(f32(c[a]+select(0,1,step[a]>0))-o[a])/v[a];}}
  let edge=min(min(next.x,next.y),next.z);
  let segEnd=min(edge,end);
  let sigma=max(0.0,extDensity[extCellId(c)]);
  if(sigma>0.0&&segEnd>t){
   tauExt+=sigma*max(0.0,min(segEnd,tEnter)-t);
   tauInt+=sigma*max(0.0,segEnd-max(t,tEnter));
  }
  if(edge>=end){break;}
  c+=select(vec3<i32>(0),step,next<=vec3<f32>(edge));
  t=max(t,edge);
  if(any(c<vec3<i32>(0))||any(c>=dims)){break;}
 }
 return exp(-min(tauExt,80.0))*emitterSlab(min(tauInt,80.0));
}

fn sceneLightRay(light:SceneLight,p:vec3<f32>)->vec4<f32>{
 if(light.positionType.w>2.5){return vec4<f32>(-light.directionCutoff.xyz,1e20);}
 let delta=light.positionType.xyz-p;let distance=length(delta);
 return vec4<f32>(delta/max(distance,1e-20),distance);
}

@compute @workgroup_size(64) fn cacheEnvironment(@builtin(global_invocation_id) global:vec3<u32>){
 let id=global.x+global.y*solve.lightCounts.w;
 let count=solve.gridDims.w;
 if(id>=solve.counts.w*count){return;}
 let r=id/count;let a=id%count;
 envHitsRw[id]=firstSolid(receiverCenter(r),envDirections[a].xyz);
}

@compute @workgroup_size(64) fn cacheSceneLights(@builtin(global_invocation_id) global:vec3<u32>){
 let id=global.x+global.y*solve.lightCounts.w;
 let count=solve.lightCounts.x;
 if(id>=solve.counts.w*count){return;}
 let r=id/count;let i=id%count;
 let p=receiverCenter(r);let light=sceneLights[i];let ray=sceneLightRay(light,p);
 var hit=1e20;if(light.spot.z>0.5&&ray.w>0.00001){hit=firstSolid(p,ray.xyz);}
 sceneLightHitsRw[id]=hit;
}

fn environmentAt(d:vec3<f32>)->vec3<f32>{
 let dims=textureDimensions(environment);
 let uv=vec2<f32>(fract(atan2(d.z,d.x)/6.28318530718+0.5),acos(clamp(d.y,-1.0,1.0))/3.14159265359);
 let pixel=clamp(vec2<i32>(floor(uv*vec2<f32>(dims))),vec2<i32>(0),vec2<i32>(dims)-vec2<i32>(1));
 return textureLoad(environment,pixel,0).rgb;
}

@compute @workgroup_size(64) fn gatherGridReceivers(@builtin(global_invocation_id) global:vec3<u32>){
 let r=global.x+global.y*solve.lightCounts.w;
 if(r>=solve.counts.w){return;}
 let p=receiverCenter(r);
 var fireSum=vec3<f32>(0.0);
 if(solve.gains.x>0.0){
  let wCount=solve.counts.z;
  let invSamples=1.0/f32(wCount*wCount);
  let minHalf=solve.domainBox.w*0.5;
  for(var g=0u;g<solve.counts.y;g++){
   let grp=groups[g];
   if(grp.center.w<=0.0){continue;}
   let delta=grp.center.xyz-p;let dist=length(delta);
   let forward=select(vec3<f32>(0.0,1.0,0.0),delta/max(dist,1e-6),dist>1e-6);
   let axisSeed=select(vec3<f32>(0.0,1.0,0.0),vec3<f32>(1.0,0.0,0.0),abs(forward.y)>0.9);
   let right=normalize(cross(axisSeed,forward));
   let up=cross(forward,right);
   let hx=max(minHalf,dot(grp.spread.xyz,abs(right)));
   let hy=max(minHalf,dot(grp.spread.xyz,abs(up)));
   let subHx=hx/f32(wCount);let subHy=hy/f32(wCount);
   let aniso=sqrt(max(1e-4,dot(grp.areaDiag.xyz,forward*forward)));
   let subFlux=grp.flux.xyz*(aniso*invSamples);
   for(var uy=0u;uy<wCount;uy++){for(var ux=0u;ux<wCount;ux++){
    let uv=(vec2<f32>(f32(ux),f32(uy))+vec2<f32>(0.5))/f32(wCount)*2.0-vec2<f32>(1.0);
    let samplePoint=grp.center.xyz+right*(uv.x*hx)+up*(uv.y*hy);
    let rayVec=samplePoint-p;let rayLen=length(rayVec);
    let rayDir=select(forward,rayVec/max(rayLen,1e-6),rayLen>1e-6);
    let hz=max(minHalf,dot(grp.spread.xyz,abs(rayDir)));
    let tEnter=max(0.0,rayLen-hz);
    var tExit=rayLen+hz;
    var visibleShare=1.0;
    if(solve.extDims.w>0u){
     let solidHit=firstSolid(p,rayDir);
     if(solidHit<=max(0.00001,tEnter)){continue;}
     if(solidHit<tExit){
      visibleShare=clamp((solidHit-tEnter)/max(tExit-tEnter,1e-6),0.0,1.0);
      tExit=solidHit;
     }
    }
    let trans=visibleShare*emitterMediumTransfer(p,rayDir,tEnter,tExit);
    let denom=max(rayLen,1e-6)*sqrt(rayLen*rayLen+subHx*subHx+subHy*subHy);
    let geom=select(1.0/(8.0*subHx*subHy),atan2(subHx*subHy,denom)/(12.566370614359172*subHx*subHy),rayLen>1e-6);
    fireSum+=subFlux*(geom*trans);
   }}
  }
  fireSum*=solve.gains.x;
 }

 var envSum=vec3<f32>(0.0);
 if(solve.gains.y>0.0&&solve.lightCounts.y!=0u){
  let envCount=solve.gridDims.w;
  for(var a=0u;a<envCount;a++){
   if(envHits[r*envCount+a]<1e19){continue;}
   let d=envDirections[a].xyz;
   envSum+=environmentAt(d)*mediumTransmission(p,d,1e20);
  }
  envSum*=solve.gains.y/f32(envCount);
 }

 var lightSum=vec3<f32>(0.0);
 if(solve.gains.z>0.0&&solve.lightCounts.x>0u){
  let lCount=solve.lightCounts.x;
  for(var i=0u;i<lCount;i++){
   let light=sceneLights[i];let ray=sceneLightRay(light,p);
   if(ray.w<=0.00001||sceneLightHits[r*lCount+i]<ray.w-0.00001){continue;}
   var attenuation=1.0;
   if(light.positionType.w<2.5){
    let worldDist=ray.w*solve.scales.x;
    attenuation=1.0/max(pow(worldDist,light.colorDecay.w),0.01);
    let cutoff=light.directionCutoff.w;
    if(cutoff>0.0){let window=clamp(1.0-pow(worldDist/cutoff,4.0),0.0,1.0);attenuation*=window*window;}
    if(light.positionType.w>1.5){
     let cosine=dot(-ray.xyz,light.directionCutoff.xyz);
     if(light.spot.y-light.spot.x<1e-7){attenuation*=select(0.0,1.0,cosine>=light.spot.x);}
     else{attenuation*=smoothstep(light.spot.x,light.spot.y,cosine);}
    }
   }
   if(attenuation<=0.0){continue;}
   lightSum+=light.colorDecay.xyz*(attenuation/12.566370614359172)*mediumTransmission(p,ray.xyz,ray.w);
  }
  lightSum*=solve.gains.z;
 }

 textureStore(receiverOut,vec3<i32>(receiverCoord(r)),vec4<f32>(max(vec3<f32>(0.0),fireSum+envSum+lightSum),1.0));
}
`;

export function createDistributedGridLighting(device){
 const module=device.createShaderModule({label:'particle distributed receiver grid lighting',code:PARTICLE_DISTRIBUTED_GRID_WGSL});
 const pipelines={};
 const darkEnvironment=device.createTexture({label:'disabled distributed-grid smoke environment',size:[1,1],format:'rgba16float',usage:GPUTextureUsage.TEXTURE_BINDING});
 const emptyCoverage=device.createBuffer({label:'flat particle coverage curves',size:80,usage:GPUBufferUsage.STORAGE});
 const emptySmokeCells=device.createBuffer({label:'inactive persistent smoke cells',size:16,usage:GPUBufferUsage.STORAGE});
 const emptySmokeParams=device.createBuffer({label:'inactive persistent smoke params',size:80,usage:GPUBufferUsage.UNIFORM});
 const params=device.createBuffer({label:'particle distributed grid parameters',size:128,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 let resources=null,resourceKey=null,receiverTexture=null,receiverTextureKey=null,epoch=null;
 let bvhKey=null,bvhNodes=null,bvhTriangles=null,bvhNodeCount=0,bvhTriangleCount=0;
 let preparedSmoke=null,preparedKey=null;
 let envKey=null,envDirections=null,envHits=null,envCacheKey=null;
 let lightBuffer=null,lightHits=null,lightCapacity=0,lightCacheKey=null;
 let latest=null,lastGroups=null,lastIdentity=null,lastTransform=null,lastSettings=null;
 let preparing=null;
 const retired=[];
 const retire=items=>{
  const valid=items.filter(Boolean);
  if(!valid.length)return;
  retired.push(...valid);
  queueMicrotask(()=>{
   const old=retired.splice(0);
   if(old.length)device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(r=>r.destroy()));
  });
 };
 const pipeline=entry=>pipelines[entry]??=device.createComputePipeline({label:'distributed grid '+entry,layout:'auto',compute:{module,entryPoint:entry}});
 const bind=(p,entries)=>device.createBindGroup({
  layout:p.getBindGroupLayout(0),
  entries:entries.map(([binding,resource])=>({binding,resource:resource?.createView?resource.createView():{buffer:resource}})),
 });

 function updateBvh(geometry,geometryRevision,worldFromFine){
  const transform=worldFromFine??{scale:1,translate:[0,0,0]};
  const nextKey=JSON.stringify([geometryRevision??'empty',geometry?.triangles?.length??0,transform]);
  if(nextKey===bvhKey&&bvhNodes&&bvhTriangles)return false;
  const localTris=(geometry?.triangles??[]).map(tri=>({
   a:sceneSourceLocalPoint(tri.a,transform),
   b:sceneSourceLocalPoint(tri.b,transform),
   c:sceneSourceLocalPoint(tri.c,transform),
   identity:tri.identity,
   materialIndex:tri.materialIndex,
  }));
  const packed=buildTriangleVisibility(localTris).packGpu();
  const nodes=device.createBuffer({label:'particle grid lighting BVH nodes',size:Math.max(16,packed.nodes.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  const tris=device.createBuffer({label:'particle grid lighting BVH triangles',size:Math.max(16,packed.triangles.byteLength),usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
  device.queue.writeBuffer(nodes,0,packed.nodes);
  device.queue.writeBuffer(tris,0,packed.triangles);
  retire([bvhNodes,bvhTriangles]);
  bvhNodes=nodes;bvhTriangles=tris;bvhNodeCount=packed.nodeCount;bvhTriangleCount=packed.triangleCount;bvhKey=nextKey;
  return true;
 }

 return {
  preparationKey:s=>[s.mode,s.smokeRefinement].join(':'),
  prepare(){
   return preparing??=Promise.all(
    ['sourceSeeds','assignSources','refitSources','depositParticleExtinction','mergePersistentSmokeExtinction','cacheEnvironment','cacheSceneLights','gatherGridReceivers']
     .map(async entry=>{pipelines[entry]=await device.createComputePipelineAsync({label:'distributed grid '+entry,layout:'auto',compute:{module,entryPoint:entry}});})
   );
  },
  encode(encoder,{material,settings:s,geometry=null,geometryRevision='empty',environment=null,sceneLights={lights:[],worldScale:material?.domain?.worldFromFine?.scale??1,unsupported:[]},profileWrites=()=>({})}){
   if(!material?.particles||!material.options||!material.birthGenerations||material.birthGenerations.size<material.slots*4)
    throw Error('Distributed grid lighting requires current particles, options and birthGenerations');
   const punctual=packSceneSmokeLights(sceneLights);
   const plan=distributedGridPlan(device.limits,{
    dims:material.domain.dims,
    slots:material.slots,
    receiverGrid:s.receiverGrid,
    extinctionGrid:s.extinctionGrid,
    sources:s.sources,
    width:s.width,
    directions:s.directions,
    smokeRefinement:s.smokeRefinement,
    sceneLightCount:punctual.count,
   });
   const geometryChanged=updateBvh(geometry,geometryRevision,material.domain.worldFromFine);
   const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC;
   const nextReceiverTextureKey=JSON.stringify(plan.gridShape);
   if(!receiverTexture||nextReceiverTextureKey!==receiverTextureKey){
    retire([receiverTexture]);
    receiverTexture=device.createTexture({label:'distributed receiver grid incident radiance',dimension:'3d',size:plan.gridShape,format:'rgba32float',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC});
    receiverTextureKey=nextReceiverTextureKey;
    envCacheKey=null;
    lightCacheKey=null;
   }
   const nextResourceKey=JSON.stringify([material.slots,s.sources,plan.extShape]);
   if(nextResourceKey!==resourceKey){
    if(resources)retire([resources.seeds,resources.sourceKeys,resources.membership,resources.groups,resources.extinction]);
    resources={
     seeds:device.createBuffer({label:'spawned emitter seeds',size:plan.bufferSizes.seeds,usage:storage}),
     sourceKeys:device.createBuffer({label:'spawned emitter birth keys',size:plan.bufferSizes.sourceKeys,usage:storage}),
     membership:device.createBuffer({label:'spawned emitter carrier membership',size:plan.bufferSizes.membership,usage:storage}),
     groups:device.createBuffer({label:'spawned emitter groups',size:plan.bufferSizes.groups,usage:storage}),
     extinction:device.createBuffer({label:'particle + smoke 3D extinction grid',size:plan.bufferSizes.extinction,usage:storage}),
    };
    resourceKey=nextResourceKey;
    epoch=null;
   }
   if(epoch!==material.identity.epoch){
    encoder.clearBuffer(resources.sourceKeys);
    epoch=material.identity.epoch;
   }

   const nextPreparedKey=JSON.stringify([bvhKey,nextReceiverTextureKey,s.smokeRefinement]);
   if(!preparedSmoke||nextPreparedKey!==preparedKey){
    if(preparedSmoke){
     const oldPrepared=preparedSmoke;
     queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>oldPrepared.destroy()));
    }
    preparedSmoke=createPreparedSmoke(device,{
     nodes:bvhNodes,triangles:bvhTriangles,nodeCount:bvhNodeCount,
     source:receiverTexture,coarseDimensions:plan.gridShape,
     factor:s.smokeRefinement,localMin:material.domain.origin,pitch:plan.coarsePitch,
    });
    preparedKey=nextPreparedKey;
   }else if(geometryChanged){
    preparedSmoke.invalidateGeometry();
   }

   const nextEnvKey=JSON.stringify([plan.receiverCount,s.directions]);
   if(nextEnvKey!==envKey||!envDirections||!envHits){
    const dirData=new Float32Array(lightingDirections(s.directions,0).flatMap(d=>[...d,0]));
    const nextDirs=device.createBuffer({label:'distributed grid environment directions',size:dirData.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    device.queue.writeBuffer(nextDirs,0,dirData);
    const nextHits=device.createBuffer({label:'distributed grid cached environment solid hits',size:plan.bufferSizes.envHits,usage:GPUBufferUsage.STORAGE});
    retire([envDirections,envHits]);
    envDirections=nextDirs;envHits=nextHits;envKey=nextEnvKey;envCacheKey=null;
   }

   const neededLights=Math.max(1,punctual.count);
   if(!lightBuffer||!lightHits||lightCapacity<neededLights||lightHits.size<plan.receiverCount*neededLights*4){
    const nextLightBuf=device.createBuffer({label:'distributed grid punctual scene lights',size:neededLights*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
    const nextLightHits=device.createBuffer({label:'distributed grid cached scene-light solid hits',size:Math.max(16,plan.receiverCount*neededLights*4),usage:GPUBufferUsage.STORAGE});
    retire([lightBuffer,lightHits]);
    lightBuffer=nextLightBuf;lightHits=nextLightHits;lightCapacity=neededLights;lightCacheKey=null;
   }
   device.queue.writeBuffer(lightBuffer,0,punctual.data);

   const {dims,pitch,origin}=material.domain;
   const domainHi=dims.map((n,i)=>origin[i]+n*pitch);
   const extCell=dims.map((n,i)=>n*pitch/plan.extShape[i]);
   const extCellVolume=extCell[0]*extCell[1]*extCell[2];
   const dispatchLimit=device.limits.maxComputeWorkgroupsPerDimension;
   const envActive=!!(environment?.texture&&s.environmentGain>0);
   const smokeField=material.smoke;
   const smokeActive=!!(smokeField?.buffer&&smokeField?.params);

   const paramBuf=new ArrayBuffer(128),u=new Uint32Array(paramBuf),f=new Float32Array(paramBuf);
   u.set([material.slots,s.sources,s.width,plan.receiverCount],0);
   u.set([...plan.gridShape,s.directions],4);
   u.set([...plan.extShape,bvhNodeCount],8);
   u.set([punctual.count,Number(envActive),Number(smokeActive),dispatchLimit*64],12);
   f.set([...origin,pitch],16);
   f.set([...extCell,6.1281/extCellVolume],20);
   f.set([s.gain,s.environmentGain,s.sceneLightGain,plan.coarsePitch],24);
   f.set([punctual.worldScale,...domainHi],28);
   device.queue.writeBuffer(params,0,paramBuf);

   const r=resources;
   const run1D=(entry,entries,groups,phase)=>{
    const p=pipeline(entry),pass=encoder.beginComputePass({label:'distributed grid '+entry,...(phase?profileWrites(phase):{})});
    pass.setPipeline(p);pass.setBindGroup(0,bind(p,entries));pass.dispatchWorkgroups(groups);pass.end();
   };
   const run2D=(entry,entries,count,phase)=>{
    const p=pipeline(entry),pass=encoder.beginComputePass({label:'distributed grid '+entry,...(phase?profileWrites(phase):{})});
    pass.setPipeline(p);pass.setBindGroup(0,bind(p,entries));pass.dispatchWorkgroups(...receiverDispatch(count,dispatchLimit));pass.end();
   };

   const covBuf=material.coverageCurves??emptyCoverage;
   // 1. Spawned emitters (partition active emitter-born burning particles & refit moving source groups)
   run1D('sourceSeeds',[[0,material.particles],[1,material.options],[2,params],[3,material.birthGenerations],[4,r.sourceKeys],[5,r.seeds],[10,covBuf]],1);
   run1D('assignSources',[[0,material.particles],[1,material.options],[2,params],[5,r.seeds],[6,r.membership],[10,covBuf]],Math.ceil(material.slots/64));
   run1D('refitSources',[[0,material.particles],[1,material.options],[2,params],[6,r.membership],[7,r.groups],[10,covBuf]],s.sources);

   // 2. Particle + persistent-smoke 3D extinction grid
   encoder.clearBuffer(r.extinction);
   run1D('depositParticleExtinction',[[0,material.particles],[1,material.options],[2,params],[8,r.extinction],[10,covBuf]],Math.ceil(material.slots/64),'gridExtinctionDeposit');
   if(smokeActive){
    run1D('mergePersistentSmokeExtinction',[[1,material.options],[2,params],[8,r.extinction],[11,smokeField.params],[22,smokeField.buffer]],Math.ceil(plan.extCount/64));
   }

   // 3. Cached solid BVH visibility for environment sky & punctual Three.js scene lights
   const currentEnvCacheKey=JSON.stringify([bvhKey,plan.gridShape,s.directions]);
   if(envActive&&envCacheKey!==currentEnvCacheKey){
    run2D('cacheEnvironment',[[2,params],[12,bvhNodes],[13,bvhTriangles],[14,envDirections],[15,envHits]],plan.receiverCount*s.directions);
    envCacheKey=currentEnvCacheKey;
   }
   const currentLightCacheKey=JSON.stringify([bvhKey,plan.gridShape,punctual.visibilityKey]);
   if(punctual.count>0&&lightCacheKey!==currentLightCacheKey){
    run2D('cacheSceneLights',[[2,params],[12,bvhNodes],[13,bvhTriangles],[18,lightBuffer],[19,lightHits]],plan.receiverCount*punctual.count);
    lightCacheKey=currentLightCacheKey;
   }

   // 4. Gather Spawned Emitters + Distributed Environment + Scene Lights onto 3D Receiver Grid
   const envTexture=envActive?environment.texture:darkEnvironment;
   run2D('gatherGridReceivers',[
    [2,params],[7,r.groups],[9,r.extinction],[12,bvhNodes],[13,bvhTriangles],
    [14,envDirections],[16,envHits],[17,envTexture],[18,lightBuffer],[20,lightHits],[21,receiverTexture],
   ],plan.receiverCount,'gridGather');

   // 5. Reconstruct geometry-aware planar-safe 3D smoke incident field
   preparedSmoke.encode(encoder);

   lastGroups=r.groups;
   lastIdentity={...material.identity};
   lastTransform=material.domain.worldFromFine;
   lastSettings={...s};
   latest={
    identity:{...material.identity},
    settings:{...s},
    route:'particle-distributed-grid-receivers-with-spawned-emitters-and-world-lighting',
    gridShape:plan.gridShape,
    extinctionShape:plan.extShape,
    receiverCount:plan.receiverCount,
    packetDims:plan.gridShape,
    packetCapacity:s.sources,
    sources:s.sources,
    receivers:'distributed-3d-grid-without-spawned-receiver-seeds',
    sourcePartition:'spawned-emitter-voronoi-groups-reseeding-on-cooled-carriers',
    persistentSmokeExtinction:smokeActive,
    solidTriangles:bvhTriangleCount,
    environment:envActive?{enabled:true,gain:s.environmentGain,...(environment.metadata??{})}:{enabled:false,gain:s.environmentGain},
    sceneLights:{...punctual.metadata,gain:s.sceneLightGain},
    smokeReconstruction:preparedSmoke.metadata,
    temporalReuse:false,
    bytes:plan.totalBytes+(bvhNodes?.size??0)+(bvhTriangles?.size??0),
   };
   return {
    identity:{...material.identity},
    smokeReconstruction:preparedSmoke.metadata,
    receiverCount:plan.receiverCount,
    maxAgeSteps:1,
    receipt:latest,
   };
  },
  async inspect(){
   if(!lastGroups||!latest)return {available:false,reason:'Distributed grid lighting has not encoded a current frame'};
   const groupBuf=lastGroups,snapIdentity={...lastIdentity},snapSettings={...lastSettings},snapTransform=lastTransform;
   const staging=device.createBuffer({size:groupBuf.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   try{
    const e=device.createCommandEncoder();
    e.copyBufferToBuffer(groupBuf,0,staging,0,groupBuf.size);
    device.queue.submit([e.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const raw=new Float32Array(staging.getMappedRange().slice(0));
    let activeSources=0;
    const emitterGroups=[];
    for(let g=0;g<snapSettings.sources;g++){
     const at=g*20;
     if(raw[at+3]>0){
      activeSources++;
      emitterGroups.push({
       group:g,
       center:Array.from(raw.subarray(at,at+3)),
       importance:raw[at+3],
       halfExtent:Array.from(raw.subarray(at+4,at+7)),
       members:raw[at+7],
       flux:Array.from(raw.subarray(at+8,at+11)),
      });
     }
    }
    return {
     available:true,
     mode:'distributed-grid',
     identity:snapIdentity,
     settings:snapSettings,
     transform:snapTransform,
     gridShape:latest.gridShape,
     extinctionShape:latest.extinctionShape,
     receiverCount:latest.receiverCount,
     activePackets:activeSources,
     emittingPackets:activeSources,
     emitterGroups,
     packets:new Float32Array(0),
     kernels:new Float32Array(0),
     stats:new Float32Array(0),
     bounds:new Float32Array(0),
    };
   }finally{staging.unmap();staging.destroy();}
  },
  read:()=>latest,
  get buffers(){return {...resources,receiverTexture,params,envDirections,envHits,lightBuffer,lightHits,bvhNodes,bvhTriangles};},
  dispose(){
   if(resources)retire([resources.seeds,resources.sourceKeys,resources.membership,resources.groups,resources.extinction]);
   retire([receiverTexture]);
   if(preparedSmoke){
    const oldPrepared=preparedSmoke;preparedSmoke=null;
    queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>oldPrepared.destroy()));
   }
   retire([params,darkEnvironment,emptyCoverage,emptySmokeCells,emptySmokeParams,bvhNodes,bvhTriangles,envDirections,envHits,lightBuffer,lightHits]);
   resources=null;resourceKey=null;receiverTexture=null;receiverTextureKey=null;bvhNodes=bvhTriangles=envDirections=envHits=lightBuffer=lightHits=null;
   latest=lastGroups=null;
  },
 };
}
