// The LAMP — World-Space Optical Integrator ("Make every extinction footprint a light meter").
// Sweeps the optical population (particles + persistent smoke) along antipodal sky axes,
// recovers missing slice light D = (1 - T) L_in + (1 - F) E = tau * L_bar,
// supports both straight-sweep control and conservative 3D optical-transfer widening,
// and gathers extinction-weighted incident radiance J_i onto particles and smoke voxels.

import {THERMAL_LUT,THERMAL_LUT_COUNT} from './volume-physical-color.mjs';
import {PARTICLE_STATE_WGSL,PARTICLE_KERNEL_WGSL} from './volume-particle-state.mjs';
import {PARTICLE_COVERAGE_WGSL} from './volume-particle-coverage.mjs';
import {AIR_MATERIAL_WGSL} from './volume-particle-air.mjs';

export const LAMP_DEFAULTS=Object.freeze({
 lampEnabled:false,
 lampGridWidth:32,
 lampTransport:1,      // 0 = straight-sweep control, 1 = 3D optical-transfer widening hierarchy
 lampSubdivision:2,    // 1 = 6 icosahedral axes (12 dirs), 2 = 21 geodesic axes (42 dirs), 3 = 46 axes (92 dirs)
 lampBlocksPerLevel:1, // 1 or 2 aligned blocks traversed at each level before coarsening
 lampOrders:1,         // 1 = single scattering, 2 = two-pass second-order scattering (§8)
 lampDomainScale:1,    // scale of world-space lighting box around the active interaction zone (0.25..2)
});

export function validateLampSettings(s){
 if(typeof s.lampEnabled!=='boolean')throw Error('Particle lampEnabled must be boolean');
 if(![16,32,64].includes(s.lampGridWidth))throw Error('Invalid lampGridWidth (expected 16, 32, or 64)');
 if(![0,1].includes(s.lampTransport))throw Error('Invalid lampTransport (expected 0 for straight or 1 for widening)');
 if(![1,2,3].includes(s.lampSubdivision))throw Error('Invalid lampSubdivision (expected 1, 2, or 3)');
 if(![1,2].includes(s.lampBlocksPerLevel))throw Error('Invalid lampBlocksPerLevel (expected 1 or 2)');
 if(![1,2].includes(s.lampOrders))throw Error('Invalid lampOrders (expected 1 or 2)');
 if(!Number.isFinite(s.lampDomainScale)||s.lampDomainScale<0.25||s.lampDomainScale>2||!Number.isFinite(Math.fround(s.lampDomainScale)))throw Error('Invalid lampDomainScale (expected 0.25..2)');
 return s;
}

const vecNorm=([x,y,z])=>{const l=Math.hypot(x,y,z);return [x/l,y/l,z/l];};
const vecCross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const vecDot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const vecAdd=(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const vecSub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];

// Exact spherical triangle solid angle on S^2 (van Oosterom & Strackee 1983).
function sphericalTriangleArea(a,b,c){
 const det=Math.abs(vecDot(a,vecCross(b,c)));
 const den=1+vecDot(a,b)+vecDot(b,c)+vecDot(c,a);
 return 2*Math.atan2(det,den);
}

const skyAxesCache=new Map();

export function lampSkyAxes(subdivision=1){
 if(![1,2,3].includes(subdivision))throw Error('Unsupported LAMP sky subdivision '+subdivision);
 if(skyAxesCache.has(subdivision))return skyAxesCache.get(subdivision);

 const phi=(1+Math.sqrt(5))/2;
 const baseVerts=[
  [0,1,phi],[0,-1,phi],[0,1,-phi],[0,-1,-phi],
  [1,phi,0],[-1,phi,0],[1,-phi,0],[-1,-phi,0],
  [phi,0,1],[-phi,0,1],[phi,0,-1],[-phi,0,-1],
 ].map(vecNorm);

 // Build the 20 outward-oriented icosahedron faces.
 const baseFaces=[];
 for(let i=0;i<12;i++)for(let j=i+1;j<12;j++)for(let k=j+1;k<12;k++){
  if(vecDot(baseVerts[i],baseVerts[j])>0.4&&vecDot(baseVerts[j],baseVerts[k])>0.4&&vecDot(baseVerts[i],baseVerts[k])>0.4){
   const n=vecCross(vecSub(baseVerts[j],baseVerts[i]),vecSub(baseVerts[k],baseVerts[i]));
   baseFaces.push(vecDot(n,baseVerts[i])>0?[baseVerts[i],baseVerts[j],baseVerts[k]]:[baseVerts[i],baseVerts[k],baseVerts[j]]);
  }
 }

 // Subdivide each triangular face into frequency^2 sub-triangles on S^2 and compute exact dual Voronoi areas.
 const f=subdivision;
 const vertices=[];
 const findOrAdd=p=>{
  const u=vecNorm(p);
  for(let idx=0;idx<vertices.length;idx++){
   if(vecDot(u,vertices[idx])>0.999999)return idx;
  }
  vertices.push(u);
  return vertices.length-1;
 };

 const subTris=[];
 for(const [A,B,C] of baseFaces){
  const grid=[];
  for(let i=0;i<=f;i++){
   const row=[];
   for(let j=0;j<=f-i;j++){
    const k=f-i-j;
    row.push(findOrAdd([
     (i*A[0]+j*B[0]+k*C[0])/f,
     (i*A[1]+j*B[1]+k*C[1])/f,
     (i*A[2]+j*B[2]+k*C[2])/f,
    ]));
   }
   grid.push(row);
  }
  for(let i=0;i<f;i++){
   for(let j=0;j<f-i;j++){
    subTris.push([grid[i][j],grid[i+1][j],grid[i][j+1]]);
    if(j+1<f-i)subTris.push([grid[i+1][j],grid[i+1][j+1],grid[i][j+1]]);
   }
  }
 }

 const areas=new Float64Array(vertices.length);
 for(const [ia,ib,ic] of subTris){
  const a=vertices[ia],b=vertices[ib],c=vertices[ic];
  let center=vecCross(vecSub(b,a),vecSub(c,a));
  if(vecDot(center,a)<0)center=[-center[0],-center[1],-center[2]];
  center=vecNorm(center);
  const mab=vecNorm(vecAdd(a,b)),mbc=vecNorm(vecAdd(b,c)),mca=vecNorm(vecAdd(c,a));
  areas[ia]+=sphericalTriangleArea(a,mab,center)+sphericalTriangleArea(a,center,mca);
  areas[ib]+=sphericalTriangleArea(b,mbc,center)+sphericalTriangleArea(b,center,mab);
  areas[ic]+=sphericalTriangleArea(c,mca,center)+sphericalTriangleArea(c,center,mbc);
 }

 // Group into antipodal pairs {+d, -d}.
 const used=new Uint8Array(vertices.length);
 const axes=[];
 for(let i=0;i<vertices.length;i++){
  if(used[i])continue;
  used[i]=1;
  let mate=-1;
  for(let j=i+1;j<vertices.length;j++){
   if(!used[j]&&vecDot(vertices[i],vertices[j])<-0.999999){mate=j;break;}
  }
  if(mate>=0)used[mate]=1;
  const d=vertices[i];
  const ref=Math.abs(d[1])<0.9?[0,1,0]:[1,0,0];
  const u=vecNorm(vecCross(ref,d));
  const v=vecNorm(vecCross(d,u));
  const solidAngle=mate>=0?0.5*(areas[i]+areas[mate]):areas[i];
  axes.push(Object.freeze({
   u:Object.freeze(u),
   v:Object.freeze(v),
   d:Object.freeze(d),
   solidAngle,
  }));
 }
 const result=Object.freeze({axes:Object.freeze(axes),directions:axes.length*2});
 skyAxesCache.set(subdivision,result);
 return result;
}

function pyramidPlan(N){
 const levels=[];
 let offset=0,n=N;
 while(n>=1){
  const count=n*n*n;
  levels.push({level:levels.length,n,count,offset});
  offset+=count;
  if(n===1)break;
  n>>=1;
 }
 return {gridWidth:N,levels,totalCells:offset,fineCells:N*N*N};
}

// Shared optical transfer and analytic small-tau WGSL helpers (§2).
// Below tau = 0.05, 5-term Horner expansion of G(tau) = (1 - F)/tau with F = 1 - tau*G
// and T = 1 - tau*F guarantees T + tau*F == 1 and F + tau*G == 1 to 1 ULP of f32.
const LAMP_TRANSFER_WGSL=/* wgsl */`
struct LampSliceFactors { T:f32, F:f32, G:f32 }
fn lampSliceFactors(tauRaw:f32)->LampSliceFactors{
 let tau=max(0.0,tauRaw);
 if(tau<0.05){
  let G=0.5+tau*(-1.0/6.0+tau*(1.0/24.0+tau*(-1.0/120.0+tau*(1.0/720.0))));
  let F=1.0-tau*G;
  let T=1.0-tau*F;
  return LampSliceFactors(T,F,G);
 }
 let T=exp(-min(tau,88.0));
 let F=(1.0-T)/tau;
 let G=(1.0-F)/tau;
 return LampSliceFactors(T,F,G);
}
`;

// Compact 96-byte world-space optical participant record:
//   posM:    (pos.x, pos.y, pos.z, M_i)
//   Qomega:  (Q_i.r, Q_i.g, Q_i.b, omega_i)
//   radiiE:  (rE.x, rE.y, rE.z, sourceTagBits) — bit 31 = 0 particle slot, 1 persistent smoke voxel
//   radiiT:  (rT.x, rT.y, rT.z, smokeSigmaEff)
//   orient:  (encodedY, encodedRoll, align, isSmokeOrIsotropic)
//   extra:   (jThermal.r, jThermal.g, jThermal.b, orderFlag)
const LAMP_PARTICIPANT_STRUCT_WGSL=/* wgsl */`
struct LampParticipant {
 posM:vec4<f32>,
 Qomega:vec4<f32>,
 radiiE:vec4<f32>,
 radiiT:vec4<f32>,
 orient:vec4<f32>,
 extra:vec4<f32>,
}
struct LampProjCache {
 center:vec4<f32>,     // (pu, pv, ps, activeFlag)
 ellipseE:vec4<f32>,   // (majTexE, minTexE, cosE, sinE)
 ellipseT:vec4<f32>,   // (majTexT, minTexT, cosT, sinT)
 norms:vec4<f32>,      // (invSumUVE, invSumUVT, invSumS, rDepthTex)
 boundsUV:vec4<u32>,   // (u0, u1, v0, v1) union stencil
 boundsT:vec4<u32>,    // (tu0, tu1, tv0, tv1) extinction stencil
 boundsS:vec4<u32>,    // (s0, s1, kernelFlag, 0)
}
struct LampGlobal {
 center:vec4<f32>,     // (c0.x, c0.y, c0.z, h0)
 sizes:vec4<u32>,      // (N, fineCells, maxParticipants, maxRefs)
 counts:vec4<u32>,     // (particleSlots, airStart, smokeCount, carryFrame)
 kernelE:vec4<f32>,    // (falloff, softness, norm, mode)
 kernelT:vec4<f32>,    // (falloff, softness, norm, mode)
 flags:vec4<u32>,      // (transportMode, blocksPerLevel, orderIndex, accountingEnabled)
 scales:vec4<f32>,     // (invCellArea = 1/h0^2, cellArea = h0^2, scatteredGain, syntheticMode)
}
struct LampAxis {
 uAxis:vec4<f32>,      // (ux, uy, uz, dOmega)
 vAxis:vec4<f32>,      // (vx, vy, vz, dOmegaOver4Pi)
 dAxis:vec4<f32>,      // (dx, dy, dz, 0)
}
`;

const buildSnapshotShader=declarations=>/* wgsl */`
${declarations}
${AIR_MATERIAL_WGSL}
${LAMP_PARTICIPANT_STRUCT_WGSL}
struct SmokeParams {dims:vec4<u32>,extent:vec4<f32>,time:vec2<f32>,airStart:u32,pad:u32,threshold:vec4<f32>,glow:vec4<f32>}
struct ParticleThermalTable {values:array<vec4<f32>,${THERMAL_LUT_COUNT}>}

@group(0) @binding(0) var<storage,read> carriers:array<Particle>;
@group(0) @binding(1) var<uniform> u:Options;
@group(0) @binding(2) var<uniform> lamp:LampGlobal;
@group(0) @binding(3) var<storage,read> smokeCells:array<vec4<f32>>;
@group(0) @binding(4) var<uniform> smoke:SmokeParams;
@group(0) @binding(5) var<uniform> thermal:ParticleThermalTable;
@group(0) @binding(6) var<storage,read_write> activeCounter:array<atomic<u32>>;
@group(0) @binding(7) var<storage,read_write> participants:array<LampParticipant>;
@group(0) @binding(8) var<storage,read_write> accumJ:array<vec4<f32>>;
@group(0) @binding(9) var<storage,read_write> smokeBaseline:array<vec4<f32>>;

@compute @workgroup_size(64) fn snapshotParticles(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=lamp.counts.x){return;}
 let p=carriers[i];
 if(p.anchor.w<=0.0||p.shape.w<=0.0){return;}
 if(i>=lamp.counts.y&&!airHasMixed(p)){return;}
 let style=coverageStyle(p,u);
 if(style.x<=0.0){return;}
 let fade=select(1.0,particleLifeFade(p.motion.w,u.lifeControl.y),u.lifeControl.x>0.0);
 if(fade<=0.0){return;}
 let baseR=particleLightBaseRadius(p,u)*style.x;
 let rE=baseR*vec3<f32>(1.0,1.0,style.z);
 let smokeW=smokeFootprintWeight(p,u);
 let spread=select(1.0,mix(1.0,coverage.smokeOptics.x,smokeW),smokeW>0.0);
 let rT=rE*spread;
 let emitterScale=select(1.0,u.seed.y,u.acquisition.x==2u);
 // Match the exact reference XY optical area 6.1281 * baseR.x * baseR.y used by smokeHandoff.
 let areaRef=6.1281*baseR.x*baseR.y;
 let Q=max(vec3<f32>(0.0),particleLightIntrinsic(p))*u.gain.x*p.shape.w*fade*emitterScale*areaRef;
 let M=particleLightExtinction(p,u)*u.material.w*u.gain.y*p.shape.w*fade*style.y*emitterScale*areaRef;
 if(!(M>0.0||any(Q>vec3<f32>(0.0)))){return;}
 let idx=atomicAdd(&activeCounter[0],1u);
 if(idx>=lamp.sizes.z){return;}
 let align=select(0.0,u.raster.z,u.support.w>=0.5);
 let iso=select(0.0,1.0,rE.x==rE.y&&rE.y==rE.z&&rT.x==rT.y&&rT.y==rT.z);
 let shapeYZ=select(vec2<f32>(0.0,1.0),vec2<f32>(p.shape.y,p.shape.z),align>0.0);
 participants[idx]=LampParticipant(
  vec4<f32>(p.anchor.xyz,M),
  vec4<f32>(Q,clamp(u.material.z,0.0,1.0)),
  vec4<f32>(rE,bitcast<f32>(i)),
  vec4<f32>(rT,0.0),
  vec4<f32>(shapeYZ.x,shapeYZ.y,align,iso),
  vec4<f32>(0.0)
 );
 accumJ[idx]=vec4<f32>(0.0);
}

@compute @workgroup_size(64) fn snapshotSmoke(@builtin(global_invocation_id) id:vec3<u32>){
 let k=id.x;if(k>=lamp.counts.z){return;}
 let cell=smokeCells[k];
 let soot=max(0.0,cell.x);
 if(soot<=0.0){smokeBaseline[k]=vec4<f32>(0.0);return;}
 let V=smoke.extent.w;
 let sigmaRaw=soot*u.material.x*u.material.y;
 let sigmaEff=sigmaRaw*u.material.w*u.gain.y;
 let albedo=clamp(u.material.z,0.0,1.0);
 // Pre-aggregated incandescent soot moments (.z = hotSootDensity, .w = hotSootHeatDensity):
 // cool surrendered smoke (<650 K) has .z == 0 (never fabricates blackbody emission regardless of V),
 // while genuinely incandescent parcels retain their intensive temperature without cold-soot dilution (§1).
 let hotSoot=max(0.0,cell.z);
 var jThermal=vec3<f32>(0.0);
 if(hotSoot>1e-12){
  let hotHeat=max(0.0,cell.w)/hotSoot;
  let kelvin=300.0+hotHeat*u.appearance.x;
  if(kelvin>650.0){
   let sigmaHot=hotSoot*u.material.x*u.material.y;
   let gate=smoothstep(650.0,800.0,kelvin);
   let t=(clamp(kelvin,800.0,6000.0)-800.0)/10.0;
   let lo=min(u32(floor(t)),${THERMAL_LUT_COUNT-2}u);
   let a=thermal.values[lo];let b=thermal.values[lo+1u];
   let planck=mix(a.rgb*a.w,b.rgb*b.w,t-f32(lo));
   jThermal=max(vec3<f32>(0.0),sigmaHot*(1.0-albedo)*planck*u.appearance.y*u.gain.x*gate);
  }
 }
 smokeBaseline[k]=vec4<f32>(jThermal,sigmaEff);
 let Q=jThermal*V;
 let M=sigmaEff*V;
 if(!(M>0.0||any(Q>vec3<f32>(0.0)))){return;}
 let idx=atomicAdd(&activeCounter[0],1u);
 if(idx>=lamp.sizes.z){return;}
 let dims=smoke.dims.xyz;
 let c=vec3<u32>(k%dims.x,(k/dims.x)%dims.y,k/(dims.x*dims.y));
 let pitch=smoke.extent.xyz/vec3<f32>(dims);
 let pos=-vec3<f32>(1.0)+(vec3<f32>(c)+0.5)*pitch;
 let rSmoke=0.55*pitch;
 participants[idx]=LampParticipant(
  vec4<f32>(pos,M),
  vec4<f32>(Q,albedo),
  vec4<f32>(rSmoke,bitcast<f32>(0x80000000u|k)),
  vec4<f32>(rSmoke,sigmaEff),
  vec4<f32>(0.0,1.0,0.0,2.0),
  vec4<f32>(jThermal,0.0)
 );
 accumJ[idx]=vec4<f32>(0.0);
}
`;

// Projection, binning, prefix-sum, reduction, transport hierarchy, and reception shaders.
const buildTransportShader=particleProjectionWgsl=>/* wgsl */`
${PARTICLE_KERNEL_WGSL}
${particleProjectionWgsl}
${LAMP_TRANSFER_WGSL}
${LAMP_PARTICIPANT_STRUCT_WGSL}

@group(0) @binding(0) var<uniform> lamp:LampGlobal;
@group(0) @binding(1) var<uniform> axis:LampAxis;
@group(0) @binding(2) var<storage,read_write> activeCounter:array<atomic<u32>>;
@group(0) @binding(3) var<storage,read_write> participants:array<LampParticipant>;
@group(0) @binding(4) var<storage,read_write> projCache:array<LampProjCache>;
@group(0) @binding(5) var<storage,read_write> texelCounts:array<atomic<u32>>;
@group(0) @binding(6) var<storage,read_write> texelOffsets:array<u32>;
@group(0) @binding(7) var<storage,read_write> texelCursors:array<atomic<u32>>;
@group(0) @binding(8) var<storage,read_write> blockSums:array<u32>;
@group(0) @binding(9) var<storage,read_write> blockOffsets:array<u32>;
@group(0) @binding(10) var<storage,read_write> refs:array<u32>;
@group(0) @binding(11) var<storage,read_write> projETau:array<vec4<f32>>;
@group(0) @binding(12) var<storage,read_write> accumJ:array<vec4<f32>>;
@group(0) @binding(13) var<storage,read_write> dispatchArgs:array<u32>;

@compute @workgroup_size(1) fn prepareParticipantDispatch(){
 let count=min(atomicLoad(&activeCounter[0]),lamp.sizes.z);
 dispatchArgs[0]=(count+63u)/64u;
 dispatchArgs[1]=1u;
 dispatchArgs[2]=1u;
}

fn lampFootprintWeight(du:f32,dv:f32,ellipse:vec4<f32>,profile:vec4<f32>,isSmoke:bool)->f32{
 let rx= (du*ellipse.z+dv*ellipse.w)/ellipse.x;
 let ry=(-du*ellipse.w+dv*ellipse.z)/ellipse.y;
 let local=vec2<f32>(rx,ry);
 if(any(abs(local)>=vec2<f32>(2.5))){return 0.0;}
 if(isSmoke){
  let edge=vec2<f32>(1.0)-smoothstep(vec2<f32>(2.0),vec2<f32>(2.5),abs(local));
  return exp(-0.5*dot(local,local))*edge.x*edge.y;
 }
 return particleFootprint(local,profile.xyz,profile.w);
}

fn lampDepthWeight(ds:f32,rDepthTex:f32)->f32{
 return max(0.0,1.0-abs(ds)/rDepthTex);
}

fn lampOrthoEllipse(radii:vec3<f32>,orient:vec4<f32>,h0:f32)->vec4<f32>{
 // Filter sub-texel footprints with a 0.45-texel variance floor so tiny footprints
 // never fall between texel centers; discrete normalization still preserves Q_i and M_i exactly.
 let boxVar=0.45*0.45;
 if(orient.w>0.5){
  let rMean=(radii.x+radii.y+radii.z)*(1.0/3.0)/h0;
  let sig=sqrt(rMean*rMean+boxVar);
  return vec4<f32>(sig,sig,1.0,0.0);
 }
 let ribbon=(lamp.counts.w!=0u)||(radii.x!=radii.z);
 let basis=particleFrame(orient.xy,orient.z,ribbon);
 var cuu=boxVar;var cvv=boxVar;var cuv=0.0;
 for(var a=0u;a<3u;a++){
  let axisVec=basis[a]*(radii[a]/h0);
  let pu=dot(axisVec,axis.uAxis.xyz);
  let pv=dot(axisVec,axis.vAxis.xyz);
  cuu+=pu*pu;cvv+=pv*pv;cuv+=pu*pv;
 }
 var angle=0.0;
 if(abs(cuv)+abs(cuu-cvv)>1e-16){angle=0.5*atan2(2.0*cuv,cuu-cvv);}
 let disc=sqrt((cuu-cvv)*(cuu-cvv)+4.0*cuv*cuv);
 let maj=sqrt(max(boxVar,(cuu+cvv+disc)*0.5));
 let minR=sqrt(max(boxVar,(cuu+cvv-disc)*0.5));
 return vec4<f32>(maj,minR,cos(angle),sin(angle));
}

fn lampDepthRadiusTex(radii:vec3<f32>,orient:vec4<f32>,h0:f32)->f32{
 if(orient.w>1.5){
  // Persistent smoke voxel: trilinear depth tent half-width (~1 smoke cell pitch).
  let rMean=(radii.x+radii.y+radii.z)*(1.0/3.0)/0.55;
  return max(1.0,rMean/h0);
 }
 // Particles stay at 1-texel linear depth tent (2 adjacent slices, 1 slice when centered),
 // preserving exact single-slab transfer and avoiding slice-boundary steps.
 return 1.0;
}

fn lampEllipseReachUV(ell:vec4<f32>)->vec2<f32>{
 let ru=sqrt(ell.x*ell.x*ell.z*ell.z+ell.y*ell.y*ell.w*ell.w);
 let rv=sqrt(ell.x*ell.x*ell.w*ell.w+ell.y*ell.y*ell.z*ell.z);
 return 2.5*vec2<f32>(ru,rv);
}

@compute @workgroup_size(64) fn countOverlaps(@builtin(global_invocation_id) id:vec3<u32>){
 let count=min(atomicLoad(&activeCounter[0]),lamp.sizes.z);
 let pIdx=id.x;
 if(pIdx>=count){return;}
 let part=participants[pIdx];
 let N=lamp.sizes.x;let Nf=f32(N);let h0=lamp.center.w;
 let rel=(part.posM.xyz-lamp.center.xyz)/h0;
 let pu=dot(rel,axis.uAxis.xyz)+0.5*Nf;
 let pv=dot(rel,axis.vAxis.xyz)+0.5*Nf;
 let ps=dot(rel,axis.dAxis.xyz)+0.5*Nf;

 let isSmoke=part.orient.w>1.5;
 let useOrder1=lamp.flags.z>0u;
 let ellE=select(lampOrthoEllipse(part.radiiE.xyz,part.orient,h0),lampOrthoEllipse(part.radiiT.xyz,part.orient,h0),useOrder1);
 let ellT=lampOrthoEllipse(part.radiiT.xyz,part.orient,h0);
 let rDepth=lampDepthRadiusTex(part.radiiT.xyz,part.orient,h0);

 let reachE=lampEllipseReachUV(ellE);
 let reachT=lampEllipseReachUV(ellT);
 let reachMax=max(reachE,reachT);

 let u0=u32(clamp(i32(floor(pu-reachMax.x)),0,i32(N)-1));
 let u1=u32(clamp(i32(floor(pu+reachMax.x)),0,i32(N)-1));
 let v0=u32(clamp(i32(floor(pv-reachMax.y)),0,i32(N)-1));
 let v1=u32(clamp(i32(floor(pv+reachMax.y)),0,i32(N)-1));

 let tu0=u32(clamp(i32(floor(pu-reachT.x)),0,i32(N)-1));
 let tu1=u32(clamp(i32(floor(pu+reachT.x)),0,i32(N)-1));
 let tv0=u32(clamp(i32(floor(pv-reachT.y)),0,i32(N)-1));
 let tv1=u32(clamp(i32(floor(pv+reachT.y)),0,i32(N)-1));

 let s0=u32(clamp(i32(floor(ps-rDepth)),0,i32(N)-1));
 let s1=u32(clamp(i32(floor(ps+rDepth)),0,i32(N)-1));

 let profE=select(lamp.kernelE,lamp.kernelT,useOrder1);
 let hasQ=any(part.Qomega.xyz>vec3<f32>(0.0));
 let hasM=part.posM.w>0.0;

 var sumUVE=0.0;var sumUVT=0.0;var sumS=0.0;
 for(var is=s0;is<=s1;is++){
  sumS+=lampDepthWeight(f32(is)+0.5-ps,rDepth);
 }
 for(var iv=v0;iv<=v1;iv++){
  let dv=f32(iv)+0.5-pv;
  for(var iu=u0;iu<=u1;iu++){
   let du=f32(iu)+0.5-pu;
   if(hasQ){sumUVE+=lampFootprintWeight(du,dv,ellE,profE,isSmoke);}
   if(hasM){sumUVT+=lampFootprintWeight(du,dv,ellT,lamp.kernelT,isSmoke);}
  }
 }
 if(sumS<=0.0||((!hasQ||sumUVE<=0.0)&&(!hasM||sumUVT<=0.0))){
  projCache[pIdx].center=vec4<f32>(pu,pv,ps,0.0);
  return;
 }
 let invE=select(0.0,1.0/sumUVE,hasQ&&sumUVE>0.0);
 let invT=select(0.0,1.0/sumUVT,hasM&&sumUVT>0.0);
 let invS=1.0/sumS;
 let kFlag=select(0u,1u,isSmoke)|select(0u,2u,useOrder1);

 projCache[pIdx]=LampProjCache(
  vec4<f32>(pu,pv,ps,1.0),
  ellE,ellT,
  vec4<f32>(invE,invT,invS,rDepth),
  vec4<u32>(u0,u1,v0,v1),
  vec4<u32>(tu0,tu1,tv0,tv1),
  vec4<u32>(s0,s1,kFlag,0u)
 );

 for(var is=s0;is<=s1;is++){
  if(lampDepthWeight(f32(is)+0.5-ps,rDepth)<=0.0){continue;}
  for(var iv=v0;iv<=v1;iv++){
   let dv=f32(iv)+0.5-pv;
   for(var iu=u0;iu<=u1;iu++){
    let du=f32(iu)+0.5-pu;
    let wE=select(0.0,lampFootprintWeight(du,dv,ellE,profE,isSmoke),hasQ);
    let wT=select(0.0,lampFootprintWeight(du,dv,ellT,lamp.kernelT,isSmoke),hasM);
    if(wE<=0.0&&wT<=0.0){continue;}
    let texel=(is*N+iv)*N+iu;
    atomicAdd(&texelCounts[texel],1u);
   }
  }
 }
}

var<workgroup> scanShared:array<u32,256>;

@compute @workgroup_size(256) fn scanTexelBlocks(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let idx=wg.x*256u+tid;
 let valid=idx<lamp.sizes.y;
 let val=select(0u,atomicLoad(&texelCounts[idx]),valid);
 scanShared[tid]=val;
 workgroupBarrier();
 for(var offset=1u;offset<256u;offset<<=1u){
  var add=0u;
  if(tid>=offset){add=scanShared[tid-offset];}
  workgroupBarrier();
  scanShared[tid]+=add;
  workgroupBarrier();
 }
 let inclusive=scanShared[tid];
 let exclusive=inclusive-val;
 if(valid){texelOffsets[idx]=exclusive;}
 if(tid==255u){blockSums[wg.x]=inclusive;}
}

@compute @workgroup_size(256) fn scanBlockSums(@builtin(local_invocation_index) tid:u32){
 let numBlocks=(lamp.sizes.y+255u)/256u;
 let base=tid*4u;
 let s0=select(0u,blockSums[base],base<numBlocks);
 let s1=select(0u,blockSums[base+1u],base+1u<numBlocks);
 let s2=select(0u,blockSums[base+2u],base+2u<numBlocks);
 let s3=select(0u,blockSums[base+3u],base+3u<numBlocks);
 let total4=s0+s1+s2+s3;
 scanShared[tid]=total4;
 workgroupBarrier();
 for(var offset=1u;offset<256u;offset<<=1u){
  var add=0u;
  if(tid>=offset){add=scanShared[tid-offset];}
  workgroupBarrier();
  scanShared[tid]+=add;
  workgroupBarrier();
 }
 let prefix=scanShared[tid]-total4;
 if(base<numBlocks){blockOffsets[base]=prefix;}
 if(base+1u<numBlocks){blockOffsets[base+1u]=prefix+s0;}
 if(base+2u<numBlocks){blockOffsets[base+2u]=prefix+s0+s1;}
 if(base+3u<numBlocks){blockOffsets[base+3u]=prefix+s0+s1+s2;}
 if(tid==255u){texelOffsets[lamp.sizes.y]=scanShared[255u];}
}

@compute @workgroup_size(256) fn addBlockOffsets(@builtin(workgroup_id) wg:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let idx=wg.x*256u+tid;
 if(idx>=lamp.sizes.y){return;}
 let off=texelOffsets[idx]+blockOffsets[wg.x];
 texelOffsets[idx]=off;
 atomicStore(&texelCursors[idx],off);
}

@compute @workgroup_size(64) fn scatterRefs(@builtin(global_invocation_id) id:vec3<u32>){
 let count=min(atomicLoad(&activeCounter[0]),lamp.sizes.z);
 let pIdx=id.x;
 if(pIdx>=count){return;}
 let c=projCache[pIdx];
 if(c.center.w<=0.0){return;}
 let N=lamp.sizes.x;
 let isSmoke=(c.boundsS.z&1u)!=0u;
 let useOrder1=(c.boundsS.z&2u)!=0u;
 let profE=select(lamp.kernelE,lamp.kernelT,useOrder1);
 let hasE=c.norms.x>0.0;
 let hasT=c.norms.y>0.0;
 for(var is=c.boundsS.x;is<=c.boundsS.y;is++){
  if(lampDepthWeight(f32(is)+0.5-c.center.z,c.norms.w)<=0.0){continue;}
  for(var iv=c.boundsUV.z;iv<=c.boundsUV.w;iv++){
   let dv=f32(iv)+0.5-c.center.y;
   for(var iu=c.boundsUV.x;iu<=c.boundsUV.y;iu++){
    let du=f32(iu)+0.5-c.center.x;
    let wE=select(0.0,lampFootprintWeight(du,dv,c.ellipseE,profE,isSmoke),hasE);
    let wT=select(0.0,lampFootprintWeight(du,dv,c.ellipseT,lamp.kernelT,isSmoke),hasT);
    if(wE<=0.0&&wT<=0.0){continue;}
    let texel=(is*N+iv)*N+iu;
    let slot=atomicAdd(&texelCursors[texel],1u);
    if(slot<lamp.sizes.w){refs[slot]=pIdx;}
    else{atomicAdd(&activeCounter[1],1u);}
   }
  }
 }
}

@compute @workgroup_size(64) fn reduceTexels(@builtin(global_invocation_id) id:vec3<u32>){
 let texel=id.x;
 if(texel>=lamp.sizes.y){return;}
 let start=texelOffsets[texel];
 let end=min(texelOffsets[texel+1u],lamp.sizes.w);
 if(start>=end){projETau[texel]=vec4<f32>(0.0);return;}
 let N=lamp.sizes.x;
 let iu=texel%N;let iv=(texel/N)%N;let is=texel/(N*N);
 let cx=f32(iu)+0.5;let cy=f32(iv)+0.5;let cz=f32(is)+0.5;
 let invA=lamp.scales.x;

 var E=vec3<f32>(0.0);var tau=0.0;
 for(var k=start;k<end;k++){
  let pIdx=refs[k];
  let part=participants[pIdx];
  let c=projCache[pIdx];
  let ws=lampDepthWeight(cz-c.center.z,c.norms.w)*c.norms.z;
  if(ws<=0.0){continue;}
  let du=cx-c.center.x;let dv=cy-c.center.y;
  let isSmoke=(c.boundsS.z&1u)!=0u;
  let useOrder1=(c.boundsS.z&2u)!=0u;
  if(c.norms.x>0.0){
   let profE=select(lamp.kernelE,lamp.kernelT,useOrder1);
   let wE=lampFootprintWeight(du,dv,c.ellipseE,profE,isSmoke)*c.norms.x*ws;
   E+=part.Qomega.xyz*(wE*invA);
  }
  if(c.norms.y>0.0){
   let wT=lampFootprintWeight(du,dv,c.ellipseT,lamp.kernelT,isSmoke)*c.norms.y*ws;
   tau+=part.posM.w*(wT*invA);
  }
 }
 projETau[texel]=vec4<f32>(E,tau);
}
`;

// Pyramid transmittance, upward sweep, downward prolongation, fine radiance, reception, and finalization.
const LAMP_PYRAMID_WGSL=/* wgsl */`
${PARTICLE_KERNEL_WGSL}
${LAMP_TRANSFER_WGSL}
${LAMP_PARTICIPANT_STRUCT_WGSL}

struct LampLevelParams {
 dims:vec4<u32>,    // (nl, np, curOffset, nextOffset)
 prev:vec4<u32>,    // (prevOffset, dirSign: 0=+s 1=-s, isMaxLevel, isLevelZero)
 weights:vec4<f32>, // (levelArea, dOmega, 0, 0)
}

@group(0) @binding(0) var<uniform> lamp:LampGlobal;
@group(0) @binding(1) var<uniform> lvl:LampLevelParams;
@group(0) @binding(2) var<storage,read> projETau:array<vec4<f32>>;
@group(0) @binding(3) var<storage,read_write> pyrT:array<f32>;
@group(0) @binding(4) var<storage,read_write> pyrSurv:array<vec4<f32>>;
@group(0) @binding(5) var<storage,read_write> pyrLinLocal:array<vec4<f32>>;
@group(0) @binding(6) var<storage,read_write> pyrLinDown:array<vec4<f32>>;
@group(0) @binding(7) var<storage,read_write> projLbarOut:array<vec4<f32>>;
@group(0) @binding(8) var<storage,read_write> escapedAccum:array<vec4<f32>>;

fn mapFineZ(N:u32,z:u32,reverse:u32)->u32{
 return select(z,N-1u-z,reverse!=0u);
}

@compute @workgroup_size(64) fn initFineTransmittance(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let N=lvl.dims.x;
 if(i>=N*N*N){return;}
 let x=i%N;let y=(i/N)%N;let z=i/(N*N);
 let fineIdx=(mapFineZ(N,z,lvl.prev.y)*N+y)*N+x;
 let f=lampSliceFactors(projETau[fineIdx].w);
 pyrT[lvl.dims.z+i]=f.T;
}

@compute @workgroup_size(64) fn coarsenTransmittance(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let np=lvl.dims.y;let nl=lvl.dims.x;
 if(i>=np*np*np){return;}
 let X=i%np;let Y=(i/np)%np;let Z=i/(np*np);
 var sum=0.0;
 for(var dy=0u;dy<2u;dy++){
  for(var dx=0u;dx<2u;dx++){
   let cx=2u*X+dx;let cy=2u*Y+dy;
   let tf=pyrT[lvl.dims.z+(2u*Z*nl+cy)*nl+cx];
   let tr=pyrT[lvl.dims.z+((2u*Z+1u)*nl+cy)*nl+cx];
   sum+=tf*tr;
  }
 }
 pyrT[lvl.dims.w+i]=0.25*sum;
}

fn readLevelUexit(x:u32,y:u32,z:u32,nl:u32)->vec3<f32>{
 if(lvl.prev.w!=0u){
  let fineIdx=(mapFineZ(nl,z,lvl.prev.y)*nl+y)*nl+x;
  let et=projETau[fineIdx];
  if(all(et.xyz<=vec3<f32>(0.0))){return vec3<f32>(0.0);}
  let f=lampSliceFactors(et.w);
  return f.F*et.xyz;
 }
 // Center-preserving bilinear [1/4, 3/4, 3/4, 1/4] restriction from 2*nl children:
 // eliminates coarse block-boundary jumps for off-center emitters while conserving 100% power.
 let prevNl=i32(nl*2u);
 let weights=array<f32,4>(0.25,0.75,0.75,0.25);
 var sum=vec3<f32>(0.0);
 for(var ky=0;ky<4;ky++){
  let cy=2*i32(y)-1+ky;
  if(cy<0||cy>=prevNl){continue;}
  let wy=weights[ky];
  for(var kx=0;kx<4;kx++){
   let cx=2*i32(x)-1+kx;
   if(cx<0||cx>=prevNl){continue;}
   let idxPrev=lvl.prev.x+(z*u32(prevNl)+u32(cy))*u32(prevNl)+u32(cx);
   sum+=pyrSurv[idxPrev].xyz*(wy*weights[kx]);
  }
 }
 return 0.25*sum;
}

@compute @workgroup_size(8,8) fn upwardSweep(@builtin(global_invocation_id) id:vec3<u32>){
 let nl=lvl.dims.x;let np=lvl.dims.y;
 if(id.x>=nl||id.y>=nl){return;}
 let x=id.x;let y=id.y;
 var R1=vec3<f32>(0.0);var R2=vec3<f32>(0.0);

 if(lvl.prev.z!=0u){
  for(var z=0u;z<nl;z++){
   let cell=lvl.dims.z+(z*nl+y)*nl+x;
   pyrLinLocal[cell]=vec4<f32>(R1,0.0);
   pyrLinDown[cell]=vec4<f32>(0.0);
   let uExit=readLevelUexit(x,y,z,nl);
   R1=pyrT[cell]*R1+uExit;
  }
  if(lamp.flags.w!=0u){
   escapedAccum[y*nl+x]+=vec4<f32>(R1*lvl.weights.x*lvl.weights.y,0.0);
  }
  return;
 }

 let twoBlocks=lamp.flags.y>=2u;
 for(var B=0u;B<np;B++){
  let zf=2u*B;let zr=2u*B+1u;
  let cf=lvl.dims.z+(zf*nl+y)*nl+x;
  let cr=lvl.dims.z+(zr*nl+y)*nl+x;
  let incoming=R1+R2;
  pyrLinLocal[cf]=vec4<f32>(incoming,0.0);
  pyrLinDown[cf]=vec4<f32>(0.0);

  let tf=pyrT[cf];let tr=pyrT[cr];
  let midR1=tf*R1;let midR2=tf*R2;
  let u0=readLevelUexit(x,y,zf,nl);

  pyrLinLocal[cr]=vec4<f32>(midR1+midR2+u0,0.0);
  pyrLinDown[cr]=vec4<f32>(0.0);

  let survR1=tr*midR1;let survR2=tr*midR2;
  let u1=readLevelUexit(x,y,zr,nl);
  let born=tr*u0+u1;
  let survSlot=lvl.dims.z+(B*nl+y)*nl+x;

  if(B+1u<np){
   let promoted=select(survR1,survR2,twoBlocks);
   pyrSurv[survSlot]=vec4<f32>(promoted,0.0);
   if(lamp.flags.w!=0u&&(x==0u||x+1u==nl||y==0u||y+1u==nl)){
    let keepX=select(1.0,0.75,x==0u||x+1u==nl);
    let keepY=select(1.0,0.75,y==0u||y+1u==nl);
    escapedAccum[y*nl+x]+=vec4<f32>(promoted*(1.0-keepX*keepY)*lvl.weights.x*lvl.weights.y,0.0);
   }
   if(twoBlocks){R2=survR1;R1=born;}else{R1=born;}
  }else{
   pyrSurv[survSlot]=vec4<f32>(0.0);
   let esc=select(survR1+born,survR2+survR1+born,twoBlocks);
   if(lamp.flags.w!=0u){
    escapedAccum[y*nl+x]+=vec4<f32>(esc*lvl.weights.x*lvl.weights.y,0.0);
   }
  }
 }
}

@compute @workgroup_size(64) fn downwardProlong(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let np=lvl.dims.y;let nl=lvl.dims.x;
 if(i>=np*np*np){return;}
 let X=i%np;let Y=(i/np)%np;let Z=i/(np*np);
 let pCell=lvl.dims.w+i;
 let Lp=pyrLinLocal[pCell].xyz+pyrLinDown[pCell].xyz;
 for(var dy=0u;dy<2u;dy++){
  for(var dx=0u;dx<2u;dx++){
   let cx=2u*X+dx;let cy=2u*Y+dy;
   let cf=lvl.dims.z+(2u*Z*nl+cy)*nl+cx;
   let cr=lvl.dims.z+((2u*Z+1u)*nl+cy)*nl+cx;
   pyrLinDown[cf]=vec4<f32>(Lp,0.0);
   pyrLinDown[cr]=vec4<f32>(Lp*pyrT[cf],0.0);
  }
 }
}

@compute @workgroup_size(64) fn resolveFineRadiance(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let N=lvl.dims.x;
 if(i>=N*N*N){return;}
 let x=i%N;let y=(i/N)%N;let z=i/(N*N);
 let fineIdx=(mapFineZ(N,z,lvl.prev.y)*N+y)*N+x;
 let cell=lvl.dims.z+i;
 let et=projETau[fineIdx];
 let f=lampSliceFactors(et.w);
 let Lin=pyrLinLocal[cell].xyz+pyrLinDown[cell].xyz;
 let Lbar=f.F*Lin+f.G*et.xyz;
 projLbarOut[fineIdx]+=vec4<f32>(Lbar,0.0);
}
`;

const LAMP_RECEPTION_WGSL=/* wgsl */`
${PARTICLE_KERNEL_WGSL}
${LAMP_PARTICIPANT_STRUCT_WGSL}

@group(0) @binding(0) var<uniform> lamp:LampGlobal;
@group(0) @binding(1) var<uniform> axis:LampAxis;
@group(0) @binding(2) var<storage,read> activeCounter:array<u32>;
@group(0) @binding(3) var<storage,read_write> participants:array<LampParticipant>;
@group(0) @binding(4) var<storage,read> projCache:array<LampProjCache>;
@group(0) @binding(5) var<storage,read> projLbarSum:array<vec4<f32>>;
@group(0) @binding(6) var<storage,read_write> accumJ:array<vec4<f32>>;
@group(0) @binding(7) var<storage,read_write> particleScattered:array<vec4<f32>>;
@group(0) @binding(8) var<storage,read> smokeBaseline:array<vec4<f32>>;
@group(0) @binding(9) var<storage,read_write> smokeOptical:array<vec4<f32>>;
@group(0) @binding(10) var<storage,read_write> particleIncidentJ:array<vec4<f32>>;

fn lampFootprintWeightR(du:f32,dv:f32,ellipse:vec4<f32>,profile:vec4<f32>,isSmoke:bool)->f32{
 let rx= (du*ellipse.z+dv*ellipse.w)/ellipse.x;
 let ry=(-du*ellipse.w+dv*ellipse.z)/ellipse.y;
 let local=vec2<f32>(rx,ry);
 if(any(abs(local)>=vec2<f32>(2.5))){return 0.0;}
 if(isSmoke){
  let edge=vec2<f32>(1.0)-smoothstep(vec2<f32>(2.0),vec2<f32>(2.5),abs(local));
  return exp(-0.5*dot(local,local))*edge.x*edge.y;
 }
 return particleFootprint(local,profile.xyz,profile.w);
}

@compute @workgroup_size(64) fn gatherAxis(@builtin(global_invocation_id) id:vec3<u32>){
 let count=min(activeCounter[0],lamp.sizes.z);
 let pIdx=id.x;
 if(pIdx>=count){return;}
 let part=participants[pIdx];
 // Zero-extinction emitters need no scattering result (§3).
 if(part.posM.w<=0.0){return;}
 let c=projCache[pIdx];
 if(c.center.w<=0.0||c.norms.y<=0.0){return;}
 let N=lamp.sizes.x;
 let isSmoke=(c.boundsS.z&1u)!=0u;
 var sumL=vec3<f32>(0.0);
 for(var is=c.boundsS.x;is<=c.boundsS.y;is++){
  let ws=max(0.0,1.0-abs(f32(is)+0.5-c.center.z)/c.norms.w)*c.norms.z;
  if(ws<=0.0){continue;}
  for(var iv=c.boundsT.z;iv<=c.boundsT.w;iv++){
   let dv=f32(iv)+0.5-c.center.y;
   for(var iu=c.boundsT.x;iu<=c.boundsT.y;iu++){
    let du=f32(iu)+0.5-c.center.x;
    let wT=lampFootprintWeightR(du,dv,c.ellipseT,lamp.kernelT,isSmoke)*c.norms.y*ws;
    if(wT>0.0){
     sumL+=wT*projLbarSum[(is*N+iv)*N+iu].xyz;
    }
   }
  }
 }
 accumJ[pIdx]+=vec4<f32>(sumL*axis.vAxis.w,0.0);
}

// Prepare next scattering order (§8): Q_i^{(1)} = M_i * omega_i * J_i^{(0)}, accumTotalJ += accumJ, accumJ = 0.
@compute @workgroup_size(64) fn promoteScatteringOrder(@builtin(global_invocation_id) id:vec3<u32>,@builtin(num_workgroups) nwg:vec3<u32>){
 let count=min(activeCounter[0],lamp.sizes.z);
 let pIdx=id.x;
 if(pIdx>=count){return;}
 var part=participants[pIdx];
 let J0=accumJ[pIdx].xyz;
 // Save first-order J in extra.xyz for particles (smoke keeps thermal in smokeBaseline)
 // Actually accumulate total J across orders in particleIncidentJ[pIdx] scratch!
 particleIncidentJ[pIdx]+=vec4<f32>(J0,0.0);
 part.Qomega=vec4<f32>(part.posM.w*part.Qomega.w*J0,part.Qomega.w);
 participants[pIdx]=part;
 accumJ[pIdx]=vec4<f32>(0.0);
}

@compute @workgroup_size(64) fn initSmokeOptical(@builtin(global_invocation_id) id:vec3<u32>){
 let k=id.x;if(k>=lamp.counts.z){return;}
 smokeOptical[k]=smokeBaseline[k];
}

@compute @workgroup_size(64) fn finalizeParticipants(@builtin(global_invocation_id) id:vec3<u32>){
 let count=min(activeCounter[0],lamp.sizes.z);
 let pIdx=id.x;
 if(pIdx>=count){return;}
 let part=participants[pIdx];
 let J=particleIncidentJ[pIdx].xyz+accumJ[pIdx].xyz;
 particleIncidentJ[pIdx]=vec4<f32>(J,part.posM.w);
 let S=part.Qomega.w*J;
 let tag=bitcast<u32>(part.radiiE.w);
 if((tag&0x80000000u)==0u){
  if(tag<lamp.counts.x){
   particleScattered[tag]=vec4<f32>(S,1.0);
   // Store slot-indexed J after tag scatter? No: keep separate slot-indexed J write below!
  }
 }else{
  let voxel=tag&0x7fffffffu;
  if(voxel<lamp.counts.z){
   let base=smokeBaseline[voxel];
   smokeOptical[voxel]=vec4<f32>(base.xyz+base.w*S*lamp.scales.z,base.w);
  }
 }
}

@compute @workgroup_size(64) fn scatterSlotIncidentJ(@builtin(global_invocation_id) id:vec3<u32>){
 let count=min(activeCounter[0],lamp.sizes.z);
 let pIdx=id.x;
 if(pIdx>=count){return;}
 let part=participants[pIdx];
 let tag=bitcast<u32>(part.radiiE.w);
 if((tag&0x80000000u)==0u&&tag<lamp.counts.x){
  // Write J_i into accumJ-derived slot output buffer bound at binding 7 when sampling
  particleScattered[tag]=vec4<f32>(particleIncidentJ[pIdx].xyz,part.posM.w);
 }
}
`;

const SINGLE_SLAB_TEST_WGSL=/* wgsl */`
${LAMP_TRANSFER_WGSL}
@group(0) @binding(0) var<uniform> params:array<vec4<f32>,2>;
@group(0) @binding(1) var<storage,read_write> out:array<vec4<f32>,4>;
@compute @workgroup_size(1) fn run(){
 let E=params[0].xyz;let tau=params[0].w;
 let Lin=params[1].xyz;let albedo=params[1].w;
 let f=lampSliceFactors(tau);
 let Lout=f.T*Lin+f.F*E;
 let Lbar=f.F*Lin+f.G*E;
 let D=tau*Lbar;
 out[0]=vec4<f32>(Lout,f.T);
 out[1]=vec4<f32>(albedo*D,f.F);
 out[2]=vec4<f32>((1.0-albedo)*D,f.G);
 out[3]=vec4<f32>(Lbar,tau);
}
`;

export function createLampIntegrator(device,{declarations='',particleProjectionWgsl=''}={}){
 const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST;
 const uniformUsage=GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST;

 const globalUniform=device.createBuffer({label:'LAMP global parameters',size:112,usage:uniformUsage});
 const thermalUniform=device.createBuffer({label:'LAMP thermal table',size:THERMAL_LUT.byteLength,usage:uniformUsage});
 device.queue.writeBuffer(thermalUniform,0,THERMAL_LUT);
 const activeCounter=device.createBuffer({label:'LAMP active participant and overflow counters',size:16,usage:storage});
 const participantDispatchBuf=device.createBuffer({label:'LAMP indirect participant workgroups',size:16,usage:storage|GPUBufferUsage.INDIRECT});
 const dummySmokeCells=device.createBuffer({label:'LAMP inactive smoke cells',size:16,usage:storage});
 const dummySmokeParams=device.createBuffer({label:'LAMP inactive smoke params',size:80,usage:uniformUsage});

 let snapshotPipelines=null,transportPipelines=null,pyramidPipelines=null,receptionPipelines=null,singleSlabPipeline=null;
 const axisUniforms=new Map(); // key: `${subdivision}:${index}` -> GPUBuffer
 const levelUniforms=new Map(); // key: `${N}:${level}:${dirSign}:${isMax}` -> GPUBuffer

 let gridPlan=null,projETau=null,projLbarSum=null,texelCounts=null,texelOffsets=null,texelCursors=null,blockSums=null,blockOffsets=null,pyrT=null,pyrSurv=null,pyrLinLocal=null,pyrLinDown=null,escapedAccum=null;
 let maxParticipants=0,participantsBuf=null,projCacheBuf=null,accumJBuf=null,participantTotalJBuf=null;
 let maxRefs=0,refsBuf=null;
 let particleCap=0,particleScatteredBuf=null;
 let smokeCap=0,smokeBaselineBuf=null,smokeOpticalBuf=null;
 let lastReceipt={effective:'off'},lastCacheKey=null;
 const retired=[];
 const drain=()=>{if(retired.length){const old=retired.splice(0);queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(b=>b.destroy())));}};

 const fallbackProjWgsl=particleProjectionWgsl||`
fn particleFrame(encoded:vec2<f32>,alignment:f32,ribbon:bool)->mat3x3<f32>{
 return mat3x3<f32>(vec3<f32>(1,0,0),vec3<f32>(0,1,0),vec3<f32>(0,0,1));
}`;

 function ensureTransportPipelines(){
  if(transportPipelines)return;
  const tMod=device.createShaderModule({label:'LAMP projection and binning',code:buildTransportShader(fallbackProjWgsl)});
  transportPipelines=Object.fromEntries(['prepareParticipantDispatch','countOverlaps','scanTexelBlocks','scanBlockSums','addBlockOffsets','scatterRefs','reduceTexels'].map(ep=>[ep,device.createComputePipeline({label:'LAMP '+ep,layout:'auto',compute:{module:tMod,entryPoint:ep}})]));

  const pMod=device.createShaderModule({label:'LAMP 3D optical transfer hierarchy',code:LAMP_PYRAMID_WGSL});
  pyramidPipelines=Object.fromEntries(['initFineTransmittance','coarsenTransmittance','upwardSweep','downwardProlong','resolveFineRadiance'].map(ep=>[ep,device.createComputePipeline({label:'LAMP '+ep,layout:'auto',compute:{module:pMod,entryPoint:ep}})]));

  const rMod=device.createShaderModule({label:'LAMP reception and scattering',code:LAMP_RECEPTION_WGSL});
  receptionPipelines=Object.fromEntries(['gatherAxis','promoteScatteringOrder','initSmokeOptical','finalizeParticipants','scatterSlotIncidentJ'].map(ep=>[ep,device.createComputePipeline({label:'LAMP '+ep,layout:'auto',compute:{module:rMod,entryPoint:ep}})]));
 }

 function ensureSnapshotPipelines(){
  if(snapshotPipelines)return;
  if(!declarations)throw Error('LAMP particle snapshot requires optical declarations');
  const sMod=device.createShaderModule({label:'LAMP optical population snapshot',code:buildSnapshotShader(declarations)});
  snapshotPipelines=Object.fromEntries(['snapshotParticles','snapshotSmoke'].map(ep=>[ep,device.createComputePipeline({label:'LAMP '+ep,layout:'auto',compute:{module:sMod,entryPoint:ep}})]));
 }

 function ensureGridBuffers(N){
  if(gridPlan?.gridWidth===N)return gridPlan;
  if(projETau)retired.push(projETau,projLbarSum,texelCounts,texelOffsets,texelCursors,blockSums,blockOffsets,pyrT,pyrSurv,pyrLinLocal,pyrLinDown,escapedAccum);
  const plan=pyramidPlan(N);
  const fc=plan.fineCells,tc=plan.totalCells,nb=Math.ceil(fc/256);
  projETau=device.createBuffer({label:'LAMP projected E and tau',size:fc*16,usage:storage});
  projLbarSum=device.createBuffer({label:'LAMP fine bilateral mean radiance',size:fc*16,usage:storage});
  texelCounts=device.createBuffer({label:'LAMP texel contributor counts',size:fc*4,usage:storage});
  texelOffsets=device.createBuffer({label:'LAMP texel exclusive prefix offsets',size:(fc+1)*4,usage:storage});
  texelCursors=device.createBuffer({label:'LAMP texel write cursors',size:fc*4,usage:storage});
  blockSums=device.createBuffer({label:'LAMP scan block sums',size:Math.max(4,nb*4),usage:storage});
  blockOffsets=device.createBuffer({label:'LAMP scan block offsets',size:Math.max(4,nb*4),usage:storage});
  pyrT=device.createBuffer({label:'LAMP pyramid transmittance',size:tc*4,usage:storage});
  pyrSurv=device.createBuffer({label:'LAMP pyramid promoted beams',size:tc*16,usage:storage});
  pyrLinLocal=device.createBuffer({label:'LAMP pyramid local incoming radiance',size:tc*16,usage:storage});
  pyrLinDown=device.createBuffer({label:'LAMP pyramid downward incoming radiance',size:tc*16,usage:storage});
  escapedAccum=device.createBuffer({label:'LAMP escaped power accumulator',size:N*N*16,usage:storage});
  gridPlan=plan;
  drain();
  return plan;
 }

 function ensureCapacity({totalParticipants,slots,smokeCount,N}){
  const limit=Math.min(device.limits.maxBufferSize,device.limits.maxStorageBufferBindingSize);
  const neededPart=Math.max(64,totalParticipants);
  if(neededPart>maxParticipants){
   if(participantsBuf)retired.push(participantsBuf,projCacheBuf,accumJBuf,participantTotalJBuf);
   maxParticipants=Math.ceil(neededPart*1.25);
   participantsBuf=device.createBuffer({label:'LAMP compact participants',size:maxParticipants*96,usage:storage});
   projCacheBuf=device.createBuffer({label:'LAMP projected footprint cache',size:maxParticipants*112,usage:storage});
   accumJBuf=device.createBuffer({label:'LAMP directional J accumulator',size:maxParticipants*16,usage:storage});
   participantTotalJBuf=device.createBuffer({label:'LAMP multi-order J accumulator',size:maxParticipants*16,usage:storage});
  }
  // Size footprint-texel reference workspace generously without exceeding GPU binding capacity.
  const maxAllowedRefs=Math.floor(Math.min(limit,268435456)/4); // up to 256 MiB = 67.1M u32 refs
  const targetRefs=Math.min(maxAllowedRefs,Math.max(N*N*N*16,neededPart*192));
  if(targetRefs>maxRefs){
   if(refsBuf)retired.push(refsBuf);
   maxRefs=targetRefs;
   refsBuf=device.createBuffer({label:'LAMP texel-participant references',size:maxRefs*4,usage:storage});
  }
  const neededSlots=Math.max(1,slots);
  if(neededSlots>particleCap){
   if(particleScatteredBuf)retired.push(particleScatteredBuf);
   particleCap=neededSlots;
   particleScatteredBuf=device.createBuffer({label:'LAMP per-particle scattered RGB S_i',size:particleCap*16,usage:storage});
  }
  const neededSmoke=Math.max(1,smokeCount);
  if(neededSmoke>smokeCap){
   if(smokeBaselineBuf)retired.push(smokeBaselineBuf,smokeOpticalBuf);
   smokeCap=neededSmoke;
   smokeBaselineBuf=device.createBuffer({label:'LAMP persistent smoke thermal and sigma_t',size:smokeCap*16,usage:storage});
   smokeOpticalBuf=device.createBuffer({label:'LAMP persistent smoke emission + scatter',size:smokeCap*16,usage:storage});
  }
  drain();
 }

 function getAxisUniform(subdivision,index,ax){
  const key=`${subdivision}:${index}`;
  let buf=axisUniforms.get(key);
  if(!buf){
   buf=device.createBuffer({label:`LAMP axis ${key}`,size:48,usage:uniformUsage});
   const d=new Float32Array([
    ...ax.u,ax.solidAngle,
    ...ax.v,ax.solidAngle/(4*Math.PI),
    ...ax.d,0,
   ]);
   device.queue.writeBuffer(buf,0,d);
   axisUniforms.set(key,buf);
  }
  return buf;
 }

 function getLevelUniform(plan,level,dirSign,maxLevel,h0,solidAngle){
  const isMax=Number(level===maxLevel);
  const key=`${plan.gridWidth}:${level}:${dirSign}:${isMax}:${Math.fround(h0)}:${Math.fround(solidAngle)}`;
  let buf=levelUniforms.get(key);
  if(!buf){
   buf=device.createBuffer({label:`LAMP level ${key}`,size:48,usage:uniformUsage});
   const cur=plan.levels[level];
   const next=plan.levels[Math.min(level+1,plan.levels.length-1)];
   const prev=plan.levels[Math.max(0,level-1)];
   const raw=new ArrayBuffer(48);
   new Uint32Array(raw,0,8).set([
    cur.n,next.n,cur.offset,next.offset,
    prev.offset,dirSign,isMax,Number(level===0),
   ]);
   const levelArea=(h0*(1<<level))**2;
   new Float32Array(raw,32,4).set([levelArea,solidAngle,0,0]);
   device.queue.writeBuffer(buf,0,raw);
   levelUniforms.set(key,buf);
  }
  return buf;
 }

 const bind=(pipeline,entries)=>device.createBindGroup({
  layout:pipeline.getBindGroupLayout(0),
  entries:entries.map(([binding,buffer])=>({binding,resource:{buffer}})),
 });

 function encodeTransportOrders(encoder,{plan,h0,subdivision,transportMode,blocksPerLevel,orders,dispatchParticipants,globalUniformsByOrder,accounting=false,profileWrites=()=>({})}){
  ensureTransportPipelines();
  const sky=lampSkyAxes(subdivision);
  const fc=plan.fineCells;
  const maxLevel=transportMode===0?0:plan.levels.length-2; // stop at 2x2x2 level (K-1)
  if(accounting)encoder.clearBuffer(escapedAccum);
  encoder.clearBuffer(participantTotalJBuf,0,dispatchParticipants*16);

  // Span the single 'lampTransport' GPU timestamp pair across ALL orders x axes passes so
  // passive HUD and measureOpticalParticleFrame report 100% of multi-axis sweep GPU time.
  const sweepTw=profileWrites('lampTransport')?.timestampWrites??null;

  {
   const prep=encoder.beginComputePass({label:'LAMP prepare active participant dispatch'});
   prep.setPipeline(transportPipelines.prepareParticipantDispatch);
   prep.setBindGroup(0,bind(transportPipelines.prepareParticipantDispatch,[[0,globalUniformsByOrder[0]],[2,activeCounter],[13,participantDispatchBuf]]));
   prep.dispatchWorkgroups(1);
   prep.end();
  }

  for(let order=0;order<orders;order++){
   const gBuf=globalUniformsByOrder[order];
   if(order>0){
    const p=encoder.beginComputePass({label:'LAMP promote scattering order'});
    p.setPipeline(receptionPipelines.promoteScatteringOrder);
    p.setBindGroup(0,bind(receptionPipelines.promoteScatteringOrder,[[0,gBuf],[2,activeCounter],[3,participantsBuf],[6,accumJBuf],[10,participantTotalJBuf]]));
    p.dispatchWorkgroupsIndirect(participantDispatchBuf,0);
    p.end();
   }
   for(let ai=0;ai<sky.axes.length;ai++){
    const ax=sky.axes[ai];
    const axBuf=getAxisUniform(subdivision,ai,ax);
    const isFirstAxis=order===0&&ai===0;
    const isLastAxis=order===orders-1&&ai===sky.axes.length-1;
    encoder.clearBuffer(texelCounts);
    encoder.clearBuffer(projLbarSum);

    // 1. Project & bin footprint overlaps + prefix sum + scatter + texel-owned local reduction.
    {
     const p=encoder.beginComputePass({
      label:`LAMP project axis ${ai}`,
      ...(isFirstAxis&&sweepTw?{timestampWrites:{querySet:sweepTw.querySet,beginningOfPassWriteIndex:sweepTw.beginningOfPassWriteIndex}}:{}),
     });
     p.setPipeline(transportPipelines.countOverlaps);
     p.setBindGroup(0,bind(transportPipelines.countOverlaps,[[0,gBuf],[1,axBuf],[2,activeCounter],[3,participantsBuf],[4,projCacheBuf],[5,texelCounts]]));
     p.dispatchWorkgroupsIndirect(participantDispatchBuf,0);

     const numBlocks=Math.ceil(fc/256);
     p.setPipeline(transportPipelines.scanTexelBlocks);
     p.setBindGroup(0,bind(transportPipelines.scanTexelBlocks,[[0,gBuf],[5,texelCounts],[6,texelOffsets],[8,blockSums]]));
     p.dispatchWorkgroups(numBlocks);

     p.setPipeline(transportPipelines.scanBlockSums);
     p.setBindGroup(0,bind(transportPipelines.scanBlockSums,[[0,gBuf],[6,texelOffsets],[8,blockSums],[9,blockOffsets]]));
     p.dispatchWorkgroups(1);

     p.setPipeline(transportPipelines.addBlockOffsets);
     p.setBindGroup(0,bind(transportPipelines.addBlockOffsets,[[0,gBuf],[6,texelOffsets],[7,texelCursors],[9,blockOffsets]]));
     p.dispatchWorkgroups(numBlocks);

     p.setPipeline(transportPipelines.scatterRefs);
     p.setBindGroup(0,bind(transportPipelines.scatterRefs,[[0,gBuf],[2,activeCounter],[4,projCacheBuf],[7,texelCursors],[10,refsBuf]]));
     p.dispatchWorkgroupsIndirect(participantDispatchBuf,0);

     p.setPipeline(transportPipelines.reduceTexels);
     p.setBindGroup(0,bind(transportPipelines.reduceTexels,[[0,gBuf],[3,participantsBuf],[4,projCacheBuf],[6,texelOffsets],[10,refsBuf],[11,projETau]]));
     p.dispatchWorkgroups(Math.ceil(fc/64));
     p.end();
    }

    // 2. Sweep both directions (+d and -d) along this axis, reusing projETau!
    {
     const p=encoder.beginComputePass({label:`LAMP transport axis ${ai}`});
     for(const dirSign of [0,1]){
      // Build transmittance pyramid for this direction ordering.
      const l0Buf=getLevelUniform(plan,0,dirSign,maxLevel,h0,ax.solidAngle);
      p.setPipeline(pyramidPipelines.initFineTransmittance);
      p.setBindGroup(0,bind(pyramidPipelines.initFineTransmittance,[[1,l0Buf],[2,projETau],[3,pyrT]]));
      p.dispatchWorkgroups(Math.ceil(fc/64));

      for(let l=0;l<maxLevel;l++){
       const lBuf=getLevelUniform(plan,l,dirSign,maxLevel,h0,ax.solidAngle);
       p.setPipeline(pyramidPipelines.coarsenTransmittance);
       p.setBindGroup(0,bind(pyramidPipelines.coarsenTransmittance,[[1,lBuf],[3,pyrT]]));
       p.dispatchWorkgroups(Math.ceil(plan.levels[l+1].count/64));
      }

      // Upward launch & local block propagation from l = 0 up to maxLevel.
      for(let l=0;l<=maxLevel;l++){
       const lBuf=getLevelUniform(plan,l,dirSign,maxLevel,h0,ax.solidAngle);
       const nl=plan.levels[l].n;
       p.setPipeline(pyramidPipelines.upwardSweep);
       p.setBindGroup(0,bind(pyramidPipelines.upwardSweep,[[0,gBuf],[1,lBuf],[2,projETau],[3,pyrT],[4,pyrSurv],[5,pyrLinLocal],[6,pyrLinDown],[8,escapedAccum]]));
       p.dispatchWorkgroups(Math.ceil(nl/8),Math.ceil(nl/8));
      }

      // Downward coarse-to-fine optical attribution from l = maxLevel-1 down to 0.
      for(let l=maxLevel-1;l>=0;l--){
       const lBuf=getLevelUniform(plan,l,dirSign,maxLevel,h0,ax.solidAngle);
       p.setPipeline(pyramidPipelines.downwardProlong);
       p.setBindGroup(0,bind(pyramidPipelines.downwardProlong,[[1,lBuf],[3,pyrT],[5,pyrLinLocal],[6,pyrLinDown]]));
       p.dispatchWorkgroups(Math.ceil(plan.levels[l+1].count/64));
      }

      // Resolve fine-slice average radiance L_bar and accumulate (+d) + (-d) into projLbarSum!
      p.setPipeline(pyramidPipelines.resolveFineRadiance);
      p.setBindGroup(0,bind(pyramidPipelines.resolveFineRadiance,[[1,l0Buf],[2,projETau],[5,pyrLinLocal],[6,pyrLinDown],[7,projLbarSum]]));
      p.dispatchWorkgroups(Math.ceil(fc/64));
     }
     p.end();
    }

    // 3. Particle & persistent smoke reception over matching extinction footprints.
    {
     const p=encoder.beginComputePass({
      label:`LAMP gather axis ${ai}`,
      ...(isLastAxis&&sweepTw?{timestampWrites:{querySet:sweepTw.querySet,endOfPassWriteIndex:sweepTw.endOfPassWriteIndex}}:{}),
     });
     p.setPipeline(receptionPipelines.gatherAxis);
     p.setBindGroup(0,bind(receptionPipelines.gatherAxis,[[0,gBuf],[1,axBuf],[2,activeCounter],[3,participantsBuf],[4,projCacheBuf],[5,projLbarSum],[6,accumJBuf]]));
     p.dispatchWorkgroupsIndirect(participantDispatchBuf,0);
     p.end();
    }
   }
  }
 }

 const order1Uniform=device.createBuffer({label:'LAMP order-1 parameters',size:112,usage:uniformUsage});

 function writeLampGlobal(targetBuffer,{center,h0,N,fineCells,slots,airStart,smokeCount,carryFrame,kernelE,kernelT,transportMode,blocksPerLevel,orderIndex,accounting,scatteredGain,syntheticMode=0}){
  const raw=new ArrayBuffer(112);
  new Float32Array(raw,0,4).set([...center,h0]);
  new Uint32Array(raw,16,8).set([N,fineCells,maxParticipants,maxRefs,slots,airStart,smokeCount,carryFrame]);
  new Float32Array(raw,48,8).set([...kernelE,...kernelT]);
  new Uint32Array(raw,80,4).set([transportMode,blocksPerLevel,orderIndex,Number(accounting)]);
  new Float32Array(raw,96,4).set([1/(h0*h0),h0*h0,scatteredGain,syntheticMode]);
  device.queue.writeBuffer(targetBuffer,0,raw);
 }

 return {
  invalidate(){lastCacheKey=null;},
  markInactive(reason='off'){lastCacheKey=null;lastReceipt={effective:'off',reason};return lastReceipt;},
  encode(encoder,{particles,options,coverageBuffer,slots,airStart=slots,dims,settings:s,kernelE,kernelT,carryFrame=0,smokeState=null,cacheKey=null,nextCacheKey=null,profileWrites=()=>({})}){
   validateLampSettings(s);
   if(!s.lampEnabled){lastCacheKey=null;lastReceipt={effective:'off'};return lastReceipt;}
   if(cacheKey!==null&&cacheKey===lastCacheKey&&lastReceipt.effective==='lamp-world-optical-integrator'){
    return {...lastReceipt,reused:true};
   }
   ensureSnapshotPipelines();
   ensureTransportPipelines();

   const N=s.lampGridWidth;
   const plan=ensureGridBuffers(N);
   const smokeCount=smokeState?.count??0;
   const totalCap=slots+smokeCount;
   ensureCapacity({totalParticipants:totalCap,slots,smokeCount,N});

   // Isotropic world-space lighting box around the active interaction region (§6: spend spatial
   // resolution where flame and smoke interpenetrate; lampDomainScale = 1 covers full Fine corners).
   const dScale=s.lampDomainScale??1;
   const halfY=dims[1]/dims[0];
   const effHalfY=Math.min(halfY,Math.max(0.5,halfY*dScale));
   const center=[0,effHalfY-1,0];
   const margin=0.35;
   const radiusDomain=(Math.hypot(1,halfY,1)+margin)*dScale;
   const Lproj=2*radiusDomain;
   const h0=Lproj/N;

   const baseCfg={
    center,h0,N,fineCells:plan.fineCells,slots,airStart,smokeCount,carryFrame,
    kernelE,kernelT,transportMode:s.lampTransport,blocksPerLevel:s.lampBlocksPerLevel,
    accounting:false,scatteredGain:s.scatteredGain??1,
   };
   writeLampGlobal(globalUniform,{...baseCfg,orderIndex:0});
   if(s.lampOrders>1)writeLampGlobal(order1Uniform,{...baseCfg,orderIndex:1});

   encoder.clearBuffer(activeCounter);
   encoder.clearBuffer(particleScatteredBuf,0,slots*16);

   // Stage 0: Snapshot live optical population (particles + persistent smoke).
   {
    const p=encoder.beginComputePass({label:'LAMP optical snapshot',...profileWrites('lampSnapshot')});
    p.setPipeline(snapshotPipelines.snapshotParticles);
    p.setBindGroup(0,device.createBindGroup({
     layout:snapshotPipelines.snapshotParticles.getBindGroupLayout(0),
     entries:[
      {binding:0,resource:{buffer:particles}},
      {binding:1,resource:{buffer:options}},
      {binding:2,resource:{buffer:globalUniform}},
      {binding:6,resource:{buffer:activeCounter}},
      {binding:7,resource:{buffer:participantsBuf}},
      {binding:8,resource:{buffer:accumJBuf}},
      {binding:10,resource:{buffer:coverageBuffer}},
     ],
    }));
    p.dispatchWorkgroups(Math.ceil(slots/64));

    if(smokeState){
     p.setPipeline(snapshotPipelines.snapshotSmoke);
     p.setBindGroup(0,device.createBindGroup({
      layout:snapshotPipelines.snapshotSmoke.getBindGroupLayout(0),
      entries:[
       {binding:1,resource:{buffer:options}},
       {binding:2,resource:{buffer:globalUniform}},
       {binding:3,resource:{buffer:smokeState.buffer}},
       {binding:4,resource:{buffer:smokeState.params}},
       {binding:5,resource:{buffer:thermalUniform}},
       {binding:6,resource:{buffer:activeCounter}},
       {binding:7,resource:{buffer:participantsBuf}},
       {binding:8,resource:{buffer:accumJBuf}},
       {binding:9,resource:{buffer:smokeBaselineBuf}},
      ],
     }));
     p.dispatchWorkgroups(Math.ceil(smokeCount/64));
    }
    p.end();
   }

   // Stages 1–4: Projection, Transport, Reception, Angular integration.
   encodeTransportOrders(encoder,{
    plan,h0,subdivision:s.lampSubdivision,transportMode:s.lampTransport,
    blocksPerLevel:s.lampBlocksPerLevel,orders:s.lampOrders,
    dispatchParticipants:totalCap,
    globalUniformsByOrder:[globalUniform,order1Uniform],
    accounting:false,profileWrites,
   });

   // Finalize S_i = omega_i * J_i for particles and j_thermal + sigma_t * S for persistent smoke.
   {
    const p=encoder.beginComputePass({label:'LAMP finalize scattering',...profileWrites('lampFinalize')});
    if(smokeState){
     p.setPipeline(receptionPipelines.initSmokeOptical);
     p.setBindGroup(0,bind(receptionPipelines.initSmokeOptical,[[0,globalUniform],[8,smokeBaselineBuf],[9,smokeOpticalBuf]]));
     p.dispatchWorkgroups(Math.ceil(smokeCount/64));
    }
    p.setPipeline(receptionPipelines.finalizeParticipants);
    p.setBindGroup(0,bind(receptionPipelines.finalizeParticipants,[
     [0,globalUniform],[2,activeCounter],[3,participantsBuf],[6,accumJBuf],
     [7,particleScatteredBuf],[8,smokeBaselineBuf],[9,smokeOpticalBuf],[10,participantTotalJBuf],
    ]));
    p.dispatchWorkgroupsIndirect(participantDispatchBuf,0);
    p.end();
   }

   const sky=lampSkyAxes(s.lampSubdivision);
   lastCacheKey=nextCacheKey;
   lastReceipt={
    effective:'lamp-world-optical-integrator',
    transport:s.lampTransport===1?'3d-optical-transfer-widening':'straight-sweeps',
    gridWidth:N,
    axes:sky.axes.length,
    directions:sky.directions,
    blocksPerLevel:s.lampBlocksPerLevel,
    orders:s.lampOrders,
    domainScale:dScale,
    cellPitch:h0,
    reused:false,
    particleBuffer:particleScatteredBuf,
    smokeBuffer:smokeState?smokeOpticalBuf:null,
    slots,
    smokeCount,
    totalCap,
    bytes:projETau.size+projLbarSum.size+texelCounts.size+texelOffsets.size+texelCursors.size+pyrT.size+pyrSurv.size+pyrLinLocal.size+pyrLinDown.size+participantsBuf.size+projCacheBuf.size+accumJBuf.size+participantTotalJBuf.size+refsBuf.size+particleScatteredBuf.size+(smokeState?smokeBaselineBuf.size+smokeOpticalBuf.size:0),
   };
   return lastReceipt;
  },

  get current(){return lastReceipt;},

  async sampleIllumination(){
   if(lastReceipt.effective!=='lamp-world-optical-integrator')return {available:false,reason:'LAMP integrator is off'};
   ensureTransportPipelines();
   const slots=lastReceipt.slots,totalCap=lastReceipt.totalCap;
   const slotJ=device.createBuffer({size:slots*16,usage:storage});
   const readParticles=device.createBuffer({size:slots*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   const readCounter=device.createBuffer({size:16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   try{
    const e=device.createCommandEncoder();
    e.clearBuffer(slotJ);
    const p=e.beginComputePass({label:'LAMP sample slot incident J'});
    p.setPipeline(receptionPipelines.scatterSlotIncidentJ);
    p.setBindGroup(0,bind(receptionPipelines.scatterSlotIncidentJ,[[0,globalUniform],[2,activeCounter],[3,participantsBuf],[7,slotJ],[10,participantTotalJBuf]]));
    p.dispatchWorkgroups(Math.ceil(totalCap/64));
    p.end();
    e.copyBufferToBuffer(slotJ,0,readParticles,0,slots*16);
    e.copyBufferToBuffer(activeCounter,0,readCounter,0,16);
    device.queue.submit([e.finish()]);
    await Promise.all([readParticles.mapAsync(GPUMapMode.READ),readCounter.mapAsync(GPUMapMode.READ)]);
    const particles=new Float32Array(readParticles.getMappedRange().slice(0));
    const counters=new Uint32Array(readCounter.getMappedRange());
    return {available:true,activeParticipants:counters[0],refOverflow:counters[1],slots,particles,receipt:{...lastReceipt,particleBuffer:undefined,smokeBuffer:undefined}};
   }finally{
    readParticles.unmap();readCounter.unmap();
    readParticles.destroy();readCounter.destroy();slotJ.destroy();
   }
  },

  async evaluateSingleSlabTest({emission=[1,1,1],tau=1,albedo=0.5,incoming=[0,0,0]}={}){
   if(!singleSlabPipeline){
    const m=device.createShaderModule({label:'LAMP single-slab energy test',code:SINGLE_SLAB_TEST_WGSL});
    singleSlabPipeline=device.createComputePipeline({layout:'auto',compute:{module:m,entryPoint:'run'}});
   }
   const uBuf=device.createBuffer({size:32,usage:uniformUsage});
   const outBuf=device.createBuffer({size:64,usage:storage});
   const readBuf=device.createBuffer({size:64,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   try{
    device.queue.writeBuffer(uBuf,0,new Float32Array([...emission,tau,...incoming,albedo]));
    const e=device.createCommandEncoder();
    const p=e.beginComputePass();
    p.setPipeline(singleSlabPipeline);
    p.setBindGroup(0,bind(singleSlabPipeline,[[0,uBuf],[1,outBuf]]));
    p.dispatchWorkgroups(1);p.end();
    e.copyBufferToBuffer(outBuf,0,readBuf,0,64);
    device.queue.submit([e.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const v=new Float32Array(readBuf.getMappedRange().slice(0));
    return {
     escaped:[v[0],v[1],v[2]],
     scattered:[v[4],v[5],v[6]],
     absorbed:[v[8],v[9],v[10]],
     meanRadiance:[v[12],v[13],v[14]],
     factors:{T:v[3],F:v[7],G:v[11]},
    };
   }finally{
    readBuf.unmap();readBuf.destroy();outBuf.destroy();uBuf.destroy();
   }
  },

  async evaluateSyntheticAccounting({gridWidth=32,transport=1,subdivision=1,blocksPerLevel=1,albedo=0.5,participants=[]}={}){
   ensureTransportPipelines();
   const N=gridWidth,plan=ensureGridBuffers(N);
   const count=participants.length;
   ensureCapacity({totalParticipants:Math.max(1,count),slots:Math.max(1,count),smokeCount:1,N});
   const center=[0,0,0],Lproj=4.0,h0=Lproj/N;

   const pData=new Float32Array(Math.max(1,count)*24);
   const uView=new Uint32Array(pData.buffer);
   participants.forEach((item,i)=>{
    const base=i*24;
    const pos=item.pos??[0,0,0],Q=item.Q??[0,0,0],M=item.M??0,r=item.radius??0.08,om=item.albedo??albedo;
    pData.set([...pos,M],base);
    pData.set([...Q,om],base+4);
    pData.set([r,r,r,0],base+8);uView[base+11]=i;
    pData.set([r,r,r,0],base+12);
    pData.set([0,1,0,1],base+16);
   });
   device.queue.writeBuffer(participantsBuf,0,pData);
   device.queue.writeBuffer(activeCounter,0,new Uint32Array([count,0,0,0]));

   writeLampGlobal(globalUniform,{
    center,h0,N,fineCells:plan.fineCells,slots:Math.max(1,count),airStart:Math.max(1,count),smokeCount:0,carryFrame:0,
    kernelE:[1,0,1,0],kernelT:[1,0,1,0],transportMode:transport,blocksPerLevel,orderIndex:0,
    accounting:true,scatteredGain:1,syntheticMode:1,
   });

   const e=device.createCommandEncoder();
   e.clearBuffer(accumJBuf,0,Math.max(1,count)*16);
   encodeTransportOrders(encoderOr(e),{
    plan,h0,subdivision,transportMode:transport,blocksPerLevel,orders:1,
    dispatchParticipants:Math.max(1,count),
    globalUniformsByOrder:[globalUniform,order1Uniform],
    accounting:true,
   });
   const readJ=device.createBuffer({size:Math.max(1,count)*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   const readEsc=device.createBuffer({size:N*N*16,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   e.copyBufferToBuffer(accumJBuf,0,readJ,0,Math.max(1,count)*16);
   e.copyBufferToBuffer(escapedAccum,0,readEsc,0,N*N*16);
   device.queue.submit([e.finish()]);
   await Promise.all([readJ.mapAsync(GPUMapMode.READ),readEsc.mapAsync(GPUMapMode.READ)]);
   try{
    const jArr=new Float32Array(readJ.getMappedRange().slice(0));
    const escArr=new Float32Array(readEsc.getMappedRange().slice(0));
    const sky=lampSkyAxes(subdivision);
    const totalOmega=sky.axes.reduce((s,a)=>s+2*a.solidAngle,0);
    const generated=[0,0,0],escaped=[0,0,0],scattered=[0,0,0],absorbed=[0,0,0];
    for(let k=0;k<N*N;k++){
     escaped[0]+=escArr[k*4];escaped[1]+=escArr[k*4+1];escaped[2]+=escArr[k*4+2];
    }
    const participantJ=[];
    participants.forEach((item,i)=>{
     const Q=item.Q??[0,0,0],M=item.M??0,om=item.albedo??albedo;
     const J=[jArr[i*4],jArr[i*4+1],jArr[i*4+2]];
     participantJ.push(J);
     for(let c=0;c<3;c++){
      generated[c]+=totalOmega*Q[c];
      // Total intercepted power by participant i across 4π is 4π * M_i * J_i!
      const intercepted=4*Math.PI*M*J[c];
      scattered[c]+=om*intercepted;
      absorbed[c]+=(1-om)*intercepted;
     }
    });
    return {generated,escaped,scattered,absorbed,participantJ};
   }finally{
    readJ.unmap();readEsc.unmap();
    readJ.destroy();readEsc.destroy();
   }
  },

  async measureSyntheticTiming({gridWidth=32,transport=1,subdivision=1,blocksPerLevel=1,orders=1,timing,participants=[]}={}){
   ensureTransportPipelines();
   const N=gridWidth,plan=ensureGridBuffers(N),count=Math.max(1,participants.length);
   ensureCapacity({totalParticipants:count,slots:count,smokeCount:1,N});
   const center=[0,0,0],h0=4.0/N;
   const pData=new Float32Array(count*24),uView=new Uint32Array(pData.buffer);
   participants.forEach((item,i)=>{
    const base=i*24,pos=item.pos??[0,0,0],Q=item.Q??[0,0,0],M=item.M??0,r=item.radius??0.08,om=item.albedo??0.5;
    pData.set([...pos,M],base);pData.set([...Q,om],base+4);pData.set([r,r,r,0],base+8);uView[base+11]=i;pData.set([r,r,r,0],base+12);pData.set([0,1,0,1],base+16);
   });
   device.queue.writeBuffer(participantsBuf,0,pData);
   device.queue.writeBuffer(activeCounter,0,new Uint32Array([participants.length,0,0,0]));
   const baseCfg={center,h0,N,fineCells:plan.fineCells,slots:count,airStart:count,smokeCount:0,carryFrame:0,kernelE:[1,0,1,0],kernelT:[1,0,1,0],transportMode:transport,blocksPerLevel,accounting:false,scatteredGain:1,syntheticMode:1};
   writeLampGlobal(globalUniform,{...baseCfg,orderIndex:0});
   if(orders>1)writeLampGlobal(order1Uniform,{...baseCfg,orderIndex:1});
   const run=timing.begin({enabled:true,every:1,frame:0,step:0,route:'lamp-synthetic',passNames:['lampTransport']});
   const e=device.createCommandEncoder();
   e.clearBuffer(accumJBuf,0,count*16);
   encodeTransportOrders(e,{plan,h0,subdivision,transportMode:transport,blocksPerLevel,orders,dispatchParticipants:count,globalUniformsByOrder:[globalUniform,order1Uniform],accounting:false,profileWrites:run.writes});
   run.finish(e);
   device.queue.submit([e.finish()]);
   await run.submitted();
   return timing.read();
  },

  dispose(){
   retired.push(
    globalUniform,order1Uniform,thermalUniform,activeCounter,participantDispatchBuf,dummySmokeCells,dummySmokeParams,
    ...axisUniforms.values(),...levelUniforms.values(),
    ...[projETau,projLbarSum,texelCounts,texelOffsets,texelCursors,blockSums,blockOffsets,pyrT,pyrSurv,pyrLinLocal,pyrLinDown,escapedAccum,participantsBuf,projCacheBuf,accumJBuf,participantTotalJBuf,refsBuf,particleScatteredBuf,smokeBaselineBuf,smokeOpticalBuf].filter(Boolean),
   );
   axisUniforms.clear();levelUniforms.clear();
   gridPlan=null;projETau=null;participantsBuf=null;refsBuf=null;particleScatteredBuf=null;smokeBaselineBuf=null;
   drain();
  },
 };
}

function encoderOr(e){return e;}
