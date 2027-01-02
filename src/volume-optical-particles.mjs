import {AIR_DEFAULTS,airSlots,createParticleAir,validateAir} from './volume-particle-air.mjs';
import {createLiveParticleCohort} from './volume-particle-live-cohort.mjs';
import {createPacketCandidateIndex} from './volume-packet-candidates.mjs';
import {createSeedNeighborhood} from './volume-particle-seed-neighborhood.mjs';
import {createParticleLightSliceView,PARTICLE_LIGHT_SLICE_VIEW_WGSL} from './volume-particle-light-slice-view.mjs';
// A Reactive Lagrangian Optical Integrator for Subgrid Flame Super-Resolution.
// Method and continuation plan: docs/reactive-lagrangian-optical-integrator.md.
import {particleDepthLayout,createParticleDepthField,PARTICLE_DEPTH_RENDER_WGSL} from './volume-particle-depth.mjs';
import {createParticleGridExtinction,validateParticleGridExtinction,PARTICLE_EXTINCTION_QUERY_WGSL} from './volume-particle-extinction.mjs';
import {INTEGRAL_PRESENT_WGSL} from './volume-integral-reconstruction.mjs';
import {PARTICLE_STATE_DEFAULTS,PARTICLE_STATE_WGSL,PARTICLE_KERNEL_WGSL,validateParticleStateSettings,particleKernelNormalization} from './volume-particle-state.mjs';
import {createParticleField,particleFieldPlan} from './volume-particle-field.mjs';
import {PARTICLE_WORK_DEFAULTS,PARTICLE_WORK_FLAGS,validateParticleWorkSettings} from './volume-particle-work.mjs';
import {createParticleFollow} from './volume-particle-follow.mjs';
import {THERMAL_LUT,THERMAL_LUT_COUNT} from './volume-physical-color.mjs';
import {REACTION_RGB} from './volume-emissive-transport.mjs';
import {DISTRIBUTED_SMOKE_WGSL} from './scene-smoke-reconstruction.mjs';
import {PARTICLE_EMITTER_WGSL,emitterBirthDispatch} from './volume-particle-emitter.mjs';
import {REACTANT_MODEL} from './volume-reactant-combustion.mjs';

import {particleCoverage,coverageBufferData,PARTICLE_COVERAGE_WGSL} from './volume-particle-coverage.mjs';
import {createParticleViewFrame} from './volume-particle-view.mjs';
import {createPacketIncidentGather,PACKET_SCATTER_WGSL} from './volume-particle-packet-incident.mjs';
import {PARTICLE_DETAIL_DEFAULTS,PARTICLE_DETAIL_WGSL,validateParticleDetailSettings,createParticleDetailResources} from './volume-particle-detail.mjs';
import {createEmissionHistory,SHUTTER_DECL,SHUTTER_FIELDS,SHUTTER_SAMPLES,SHUTTER_GEOMETRY,SHUTTER_INTEGRATE} from './volume-emission-shutter.mjs';
import {PARTICLE_OVERDRAW_DEFAULTS,PARTICLE_OVERDRAW_MATH_WGSL,PARTICLE_OVERDRAW_WGSL,validateParticleOverdrawSettings,particleOverdrawExposureScale,createParticleOverdrawResources} from './volume-particle-overdraw.mjs';
import {SMOKE_HANDOFF_DEFAULTS,validateSmokeHandoff,validateSmokeHandoffRoute,createSmokeHandoff} from './volume-particle-smoke-handoff.mjs';
import {createCarrierInspector} from './volume-particle-inspector.mjs';
import {createSmokeRenderer} from './volume-particle-smoke-render.mjs';
import {createParticleDrawList} from './volume-particle-draw-list.mjs';
import {LAMP_DEFAULTS,validateLampSettings,createLampIntegrator} from './volume-lamp.mjs';
import {createParticleNozzles} from './volume-particle-nozzles.mjs';
export {checkedOpticalPacketIncident} from './volume-particle-packet-incident.mjs';
export {PARTICLE_OVERDRAW_MATH_WGSL};

export function showingSeedNeighbors(settings,simulationPaused){
 // At full visibility across all phases, every carrier is already a seed. Entering the gather
 // would only change the optical presentation of the frozen frame.
 return simulationPaused && settings.showParticles && settings.showSeedNeighbors && (settings.visiblePercent<100 || settings.phaseFilter>0);
}
export function opticalParticleSettings(input={}) {
 const s={enabled:false,carrierView:0,refresh:.18,depthSupport:2,radius:.4,stretch:2,gain:1,opacity:1,
  thicknessRadius:input.radius??.4,particleScale:1,emitterDepthScale:1,fitShape:input.thicknessRadius!==undefined,
  shutterStyle:0,shutterCore:.35,shutterHalo:.12,shutterHead:1,shutterTaper:.6,shutterSteps:0,shutterFraction:1,shutterWidths:2,shutterCutoffMicro:0,shutterFadeMicro:.25,visiblePercent:100,showSeedNeighbors:false,seedRadiusCells:1,cohortRadiusCells:.25,cohortFootprintScale:1,phaseFilter:0,phaseBurnThreshold:.1,phaseGlowThreshold:.05,
  burnTime:8,cooling:10,heatRelease:.35,sootYield:.25,smokeLife:24,reactionSeedLength:1,reactionSupportCoupling:1,renewalDiagnostics:false,
  flow:1,rise:0,drag:4,expansion:0,spacing:1,maxAge:0,
  populationWidth:0,populationHeight:0,targetScale:1,fineAcquisition:0,flowAlignment:0,pixelFloor:.5,supportFloor:0,projection:1,
  capacity:0,acquisitionMode:0,acquisitionSamples:8192,emitterBirthsPerStep:128,lightRefreshEvery:0,filmJitter:1,fineCoverage:1,coarseCoverage:0,sourceBias:.75,sourceHistory:4,sourceMargin:1,
  autoCull:false,precomputeVisibility:true,depthMode:0,depthSlices:16,depthScale:.25,fillExtinction:0,extinctionSlack:0,extinctionView:0,scatteredGain:input.scatteredGain??input.carriedSmokeGain??1,scatteredLife:0,carriedSmokeGain:1,generatedSmokeGain:1,showParticles:true,showRaymarch:false,referenceEmission:0,sourceColorOutput:false,...PARTICLE_STATE_DEFAULTS,...PARTICLE_WORK_DEFAULTS,...PARTICLE_DETAIL_DEFAULTS,...PARTICLE_OVERDRAW_DEFAULTS,...SMOKE_HANDOFF_DEFAULTS,...AIR_DEFAULTS,...LAMP_DEFAULTS,profileMode:input.profileMode??([input.emissionFalloff,input.extinctionFalloff].some(v=>v!==undefined&&v!==1)?1:0),...input};
 if(!Number.isInteger(s.carrierView)||s.carrierView<0||s.carrierView>7)throw Error('Invalid particle carrier view');
 if(![0,1,2].includes(s.depthMode)||!Number.isSafeInteger(s.depthSlices)||s.depthSlices<1||s.depthSlices>0xffffffff||s.depthScale<=0)throw Error('Invalid particle depth settings');
 const flags=['lampEnabled','airEnabled','fitShape','precomputeVisibility','autoCull','showSeedNeighbors','enabled','showParticles','showRaymarch','sourceColorOutput','renewalDiagnostics',...PARTICLE_WORK_FLAGS];for(const key of flags)if(typeof s[key]!=='boolean')throw Error('Particle '+key+' must be boolean');
 for(const [k,v] of Object.entries(s))if(k!=='coverage'&&!flags.includes(k)&&(!Number.isFinite(v)||v<0||!Number.isFinite(Math.fround(v))))throw Error(`Invalid particle ${k}`);
 validateAir(s);
 if(!Number.isSafeInteger(s.spacing)||s.spacing<1)throw Error('Particle spacing must be a positive whole number of source pixels');
 for(const key of ['populationWidth','populationHeight'])if(!Number.isSafeInteger(s[key])||s[key]>0xffffffff)throw Error('Particle population dimensions must be nonnegative whole numbers within u32');
 for(const key of ['capacity','acquisitionSamples'])if(!Number.isSafeInteger(s[key])||s[key]>0xffffffff)throw Error('Particle capacity and acquisition samples must be u32 counts');
 if(s.acquisitionMode===2&&s.capacity<1)throw Error('Emitter births require a positive explicit particle capacity');
 for(const key of ['emitterBirthsPerStep','lightRefreshEvery'])if(!Number.isSafeInteger(s[key])||s[key]>0xffffffff)throw Error('Invalid particle '+key);
 if(s.acquisitionSamples<1||![0,1,2].includes(s.acquisitionMode)||s.filmJitter>1||s.sourceBias>1||s.fineCoverage>1||s.coarseCoverage>1)throw Error('Invalid particle acquisition policy');
 if(![0,1].includes(s.projection)||s.flowAlignment>1||s.fineAcquisition>1||s.targetScale<=0)throw Error('Invalid particle projection, alignment or target scale');
 if(!(Math.fround(s.thicknessRadius)>0&&Math.fround(s.radius)>0&&Math.fround(s.stretch)>0))throw Error('Particle radii must be positive on the GPU');
 if(s.referenceEmission>1)throw Error('Reference march emission must be between zero and one');
 if(Math.fround(s.cohortRadiusCells)<=0)throw Error('Source cohort radius must be positive');
 const footprintAreaScale=Math.fround(s.cohortFootprintScale**2);
 if(!(footprintAreaScale>0&&Number.isFinite(footprintAreaScale)&&Number.isFinite(Math.fround(1/footprintAreaScale))))
  throw Error('Source cohort footprint requires a finite positive area and inverse');
 if(Math.fround(s.seedRadiusCells)<=0)throw Error('Seed neighborhood radius must be positive');
 if(![0,1].includes(s.shutterStyle)||s.shutterCore<=0||s.shutterCore>1||s.shutterHalo>1||s.shutterHead>1||s.shutterTaper<=0||s.shutterTaper>1)throw Error('Invalid spark shutter profile');
 for(const v of [s.shutterCutoffMicro,s.shutterFadeMicro])if(v>0&&Math.fround(v*1e-6)===0)throw Error('Emission trail threshold is too small for the GPU');
 if(s.shutterSteps>2||s.shutterFraction<=0||s.shutterFraction>1)throw Error('Invalid emission shutter duration or fraction');
 if(s.visiblePercent>100)throw Error('Visible carrier percentage must be between 0 and 100');
 if(![0,1,2,3,4].includes(s.phaseFilter))throw Error('Unknown particle reaction phase filter');
 if(s.reactionSupportCoupling>1||s.fillExtinction>1||![0,1,2].includes(s.extinctionView))throw Error('Invalid particle reaction coupling or extinction assist');
 if((s.fillExtinction>0||s.extinctionView>0)&&!s.depthMode)throw Error('Extinction assist requires depth-sliced integration');
 if(s.refresh>1||s.radius<=0||s.stretch<=0||s.burnTime<=0||s.cooling<=0||s.smokeLife<=0||s.drag<=0)throw Error('Particle fractions must be at most one and scales/lifetimes positive');
 s.coverage=particleCoverage(s.coverage);
 for(const [,multiplier] of s.coverage.thickness){
  const z=Math.fround(Math.fround(s.thicknessRadius)*multiplier);
  if(!(z>0&&Number.isFinite(z)))throw Error('Particle thickness must stay positive and representable');
 }
 for(const [,multiplier] of s.coverage.scale){
  const area=Math.fround(Math.fround(Math.fround(s.particleScale)*multiplier)**2);
  if(!Number.isFinite(area)||!Number.isFinite(Math.fround(1/area))||!Number.isFinite(Math.fround(s.emitterDepthScale/area)))throw Error('Particle scale must have a positive representable area and optical weight');
 }
 validateSmokeHandoffRoute(s);
 return validateLampSettings(validateSmokeHandoff(validateParticleOverdrawSettings(validateParticleDetailSettings(validateParticleWorkSettings(validateParticleStateSettings(s))))));
}
const CARRIER_HASH=`fn hash32(x:u32)->u32{var h=x;h=(h^(h>>16u))*0x7feb352du;h=(h^(h>>15u))*0x846ca68bu;return h^(h>>16u);}`;
export const PARTICLE_REACTION_WGSL=/* wgsl */`
// Finite visual reaction proxy: remaining potential, heat, soot production, burned.
// This is not inferred chemistry: intrinsic source emission initializes the proxy.
fn particleSeedPotential(emission:vec3<f32>,supportLength:f32,referenceLength:f32,coupling:f32,heatRelease:f32)->f32{
 var length=supportLength;if(coupling<1.0){length=mix(referenceLength,supportLength,coupling);}
 let energy=max(0.0,dot(emission,vec3<f32>(.2126,.7152,.0722)))*length;
 return (1.0-exp(-energy))/max(1.0,heatRelease);
}
fn particleReact(state:vec4<f32>,dt:f32,burnTime:f32,cooling:f32,heatRelease:f32,sootYield:f32)->vec4<f32>{
 let burn=state.x*smoothstep(.15,.75,state.y)*(1.0-exp(-dt/burnTime));
 return vec4<f32>(max(0.0,state.x-burn),(state.y+heatRelease*burn)*exp(-dt/cooling),state.z+sootYield*burn,burn);
}
`;
const particleMaterialCoverage=acquisitionMode=>({kind:acquisitionMode===2?'emitter-born':'camera-acquired',unsampled:'unknown'});
function particlePoolIdentity(s,width,height,identity){const columns=s.populationWidth||Math.ceil(width/s.spacing),rows=s.populationHeight||Math.ceil(height/s.spacing),slots=s.capacity||columns*rows;const air=airSlots(s);
 return JSON.stringify([slots,s.acquisitionMode,s.capacity?null:[columns,rows],identity,
  air?[air,s.exchangeSpacing,s.exchangeSpacing?null:s.exchangeCellSize,s.exchangeEmitterSubdivisions]:null]);
}
export function fieldSettings(s,dims){
 const carryVelocity=s.acquisitionMode===2&&s.carryVelocity;
 const velocityExchange=carryVelocity&&s.transportEnabled&&s.updateEnabled&&s.groupingEnabled&&s.exchangeEnabled?s.velocityExchange:0;
 return {carryVelocity,velocityExchange,exchangeWholeSheet:s.exchangeWholeSheet&&s.acquisitionMode===2,exchangeEmitterPadding:s.exchangeEmitterPadding,exchangeEmitterSubdivisions:s.exchangeEmitterSubdivisions,strength:s.exchangeStrength,time:s.exchangeTime,cellSize:s.exchangeSpacing>0?s.exchangeSpacing/(2/dims[0]):s.exchangeCellSize,heatRate:s.exchangeHeat,speciesRate:s.exchangeSpecies,sootRate:s.exchangeSoot,rate:s.exchangeRate,interval:s.exchangeEvery,enabled:s.exchangeEnabled,groupingEnabled:s.groupingEnabled};}
export function particleReactionFromSimulation(config){
 const e=config?.effective;if(!e?.admitted)return null;
 return {burnTime:e.mixingTimeSteps,cooling:e.coolingTimeSteps,heatRelease:e.model.heatOfCombustion,sootYield:e.model.sootYield,smokeLife:e.model.sootRetirementSteps};
}
const particleBufferAbi=(extraOptions="")=>/* wgsl */`
// Motion: measured fuel burn per reference step (0 unmeasured, -1 measured zero), vertical rise, optional Fine stretch rate (0 unmeasured, -1 measured no stretch), survival.
struct Particle {anchor:vec4<f32>, source:vec4<f32>, emission:vec4<f32>, motion:vec4<f32>, shape:vec4<f32>, state:vec4<f32>}
struct Options {vp:mat4x4<f32>, inverse:mat4x4<f32>, size:vec4<u32>, time:vec4<f32>, reaction:vec4<f32>, shape:vec4<f32>, transport:vec4<f32>, fine:vec4<f32>, gain:vec4<f32>, raster:vec4<f32>, support:vec4<f32>, acquisition:vec4<u32>, lighting:vec4<f32>, seed:vec4<f32>, visibility:vec4<f32>,chemistry:vec4<f32>,material:vec4<f32>,appearance:vec4<f32>,lives:vec4<f32>,lifeControl:vec4<f32>,kernelE:vec4<f32>,kernelT:vec4<f32>,oxidation:vec4<f32>,work:vec4<f32>,workExtra:vec4<f32>,reservedWork:vec4<f32>,viewProj:mat4x4<f32>,viewRaster:vec4<f32>${extraOptions}}
struct SourceOptions {vp:mat4x4<f32>,size:vec4<u32>,policy:vec4<f32>,life:vec4<f32>,flow:vec4<f32>,worldLo:vec4<f32>,worldDims:vec4<f32>,worldMap:vec4<f32>,middleLo:vec4<f32>,middleDims:vec4<f32>,middleMap:vec4<f32>,arenaOffsets:vec4<u32>}
`;
export const PARTICLE_BUFFER_ABI_WGSL=particleBufferAbi();
const OPTIONS=PARTICLE_BUFFER_ABI_WGSL;
const PARTICLE_LIGHT_TERMS_WGSL=/* wgsl */`
fn particleLightIsActive(p:Particle)->bool{return p.anchor.w>0.0;}
fn particleLightIntrinsic(p:Particle)->vec3<f32>{return select(vec3<f32>(0),p.emission.xyz,particleLightIsActive(p));}
fn particleLightExtinction(p:Particle,u:Options)->f32{return select(0.0,max(0.0,p.state.z)*u.material.x*u.material.y,particleLightIsActive(p));}
fn particleLightBaseRadius(p:Particle,u:Options)->vec3<f32>{
 let growth=1.0+u.transport.w*select(0.0,max(0.0,1.0-p.state.x/max(p.emission.w,1e-20)),p.emission.w>0);
 // The optical shape is independent of the interval used in material exchange.
 let pitch=max(p.shape.x,u.support.x);
 var r=vec3<f32>(pitch)*u.shape.x*vec3<f32>(1,u.shape.y,1)*growth;
 if(u.support.y>0.0){r.z=pitch*u.support.y*growth;}
 return r;
}
`;
const PARTICLE_MATERIAL_WGSL=/* wgsl */`${PARTICLE_LIGHT_TERMS_WGSL}
fn particleMaterialScatter(p:Particle,u:Options)->vec3<f32>{
 let age=max(0.0,p.anchor.w-1.0);
 let lightLife=select(u.time.w,u.lighting.y,u.lighting.y>0);
 var scattered=p.source.xyz*exp(-age/lightLife)*u.lighting.x;
 // Refreshed carriers cache incident light, then scatter by current soot.
 // -.5 marks camera-captured distributed scatter; refreshed irradiance has w <= -1.
 if(p.source.w==-.5){scattered*=u.lighting.z;}
 if(u.acquisition.x==2u||p.source.w<=-1.0){
  let sigmaS=max(0.0,p.state.z)*u.material.x*u.material.y*u.material.z*u.material.w;
  scattered=p.source.xyz*sigmaS*u.lighting.x*u.lighting.z;
 }
 let fade=select(1.0,particleLifeFade(p.motion.w,u.lifeControl.y),u.lifeControl.x>0);
 return scattered*p.shape.w*fade;
}
fn particleMaterialIntrinsic(p:Particle,u:Options)->vec3<f32>{
 let fade=select(1.0,particleLifeFade(p.motion.w,u.lifeControl.y),u.lifeControl.x>0);
 return particleLightIntrinsic(p)*u.gain.x*p.shape.w*fade;
}
fn particleMaterial(p:Particle,u:Options)->vec4<f32>{
 let fade=select(1.0,particleLifeFade(p.motion.w,u.lifeControl.y),u.lifeControl.x>0);
 return vec4<f32>(particleMaterialIntrinsic(p,u)+particleMaterialScatter(p,u),particleLightExtinction(p,u)*u.material.w*p.shape.w*u.gain.y*fade);
}
`;
export const PARTICLE_PROJECTION_WGSL=/* wgsl */`
fn particleProjectedCovariance(vp:mat4x4<f32>,point:vec3<f32>,radius:vec3<f32>,axisY:vec3<f32>,size:vec2<f32>)->vec3<f32>{
 let axes=particleFrame(particleDirectionEncode(axisY),1.0,radius.x!=radius.z);
 return particleFrameCovariance(vp,point,radius,axes,size);
}
fn particleFrameCovariance(vp:mat4x4<f32>,point:vec3<f32>,radius:vec3<f32>,basis:mat3x3<f32>,size:vec2<f32>)->vec3<f32>{
 let center=vp*vec4<f32>(point,1);var sum=vec3<f32>(0);
 for(var a=0u;a<3u;a++){
  let delta=vp*vec4<f32>(basis[a]*radius[a],0);
  let v=(delta.xy*center.w-center.xy*delta.w)/(center.w*center.w)*size*.5;
  sum+=vec3<f32>(v.x*v.x,v.y*v.y,v.x*v.y);
 }return sum;
}
fn particleLegacyCovariance(vp:mat4x4<f32>,point:vec3<f32>,radius:vec3<f32>,size:vec2<f32>)->vec3<f32>{
 let center=vp*vec4<f32>(point,1);var sum=vec3<f32>(0);
 for(var a=0u;a<3u;a++){var delta=vec3<f32>(0);delta[a]=radius[a];let clip=vp*vec4<f32>(point+delta,1);let v=(clip.xy/clip.w-center.xy/center.w)*size*.5;sum+=vec3<f32>(v.x*v.x,v.y*v.y,v.x*v.y);}return sum;
}
fn particleDirectionEncode(v:vec3<f32>)->vec2<f32>{
 let n=v/(abs(v.x)+abs(v.y)+abs(v.z));if(n.z>=0){return n.xy;}
 return (vec2<f32>(1)-abs(n.yx))*select(vec2<f32>(-1),vec2<f32>(1),n.xy>=vec2<f32>(0));
}
// A round cross section needs only the historical octahedral direction.
// For ribbons, pack Y into one exact f32 integer (two 12-bit coordinates)
// and use the second float for the accumulated roll. Values above 1 mark
// packed Y, distinct from a round carrier or a fresh birth, even on pause.
fn particlePackAxis(axis:vec3<f32>)->f32{
 let uv=round(clamp(particleDirectionEncode(axis),vec2<f32>(-1),vec2<f32>(1))*2047.0)+2047.0;
 return 2.0+uv.x+4096.0*uv.y;
}
fn particleUnpackAxis(value:f32)->vec3<f32>{
 let bits=u32(value-2.0);
 return particleDirectionDecode((vec2<f32>(f32(bits&4095u),f32(bits>>12u))-2047.0)/2047.0);
}
// Parallel transport along the short arc. At a complete reversal retain X.
// Re-orthogonalize to remove the quantization error of the packed pair.
fn particleTurnX(x:vec3<f32>,fromY:vec3<f32>,toY:vec3<f32>)->vec3<f32>{
 let n=fromY+toY;let d=dot(n,n);var next=x;
 if(d>1e-8){next-=n*(2.0*dot(x,n)/d);}
 return normalize(next-toY*dot(next,toY));
}
fn particleFrame(encoded:vec2<f32>,alignment:f32,ribbon:bool)->mat3x3<f32>{
 let up=vec3<f32>(0,1,0);let right=vec3<f32>(1,0,0);
 if(alignment==0.0){return mat3x3<f32>(right,up,vec3<f32>(0,0,1));}
 let packed=encoded.x>1.0;
 var dir=up;
 if(packed){dir=particleUnpackAxis(encoded.x);}else{dir=particleDirectionDecode(encoded);}
 let mixed=mix(up,dir,alignment);
 var y=up;if(dot(mixed,mixed)>1e-10){y=normalize(mixed);}
 var x=right;
 if(!ribbon&&!packed){
  x=normalize(cross(y,select(vec3<f32>(0,0,1),vec3<f32>(1,0,0),abs(y.z)>.99)));
 }else{
  let base=particleTurnX(right,up,y);
  let roll=select(0.0,encoded.y*alignment,packed);
  x=base*cos(roll)+cross(base,y)*sin(roll);
 }
 return mat3x3<f32>(x,y,cross(x,y));
}
fn particleTurn(encoded:vec2<f32>,direction:vec3<f32>)->vec2<f32>{
 let packedY=particlePackAxis(direction);
 if(packedY==encoded.x){return encoded;}
 // Measure the transported width in the same quantized frame as the draw.
 // Unwrap before applying partial alignment. Picking the nearest unsigned
 // axis every frame would flip a thin sheet at a quarter turn.
 let frame=particleFrame(encoded,1.0,true);
 let y=particleUnpackAxis(packedY);
 let width=particleTurnX(frame[0],frame[1],y);
 let base=particleTurnX(vec3<f32>(1,0,0),vec3<f32>(0,1,0),y);
 let angle=atan2(dot(width,cross(base,y)),dot(width,base));
 let previous=select(0.0,encoded.y,encoded.x>1.0);
 let tau=6.28318530718;
 return vec2<f32>(packedY,angle+tau*round((previous-angle)/tau));
}
fn particleDirectionDecode(v:vec2<f32>)->vec3<f32>{
 var n=vec3<f32>(v,1.0-abs(v.x)-abs(v.y));let t=clamp(-n.z,0.0,1.0);n.x+=select(t,-t,n.x>=0);n.y+=select(t,-t,n.y>=0);return normalize(n);
}
`;
// Read-only shader ABI for the live material query. The base radius is a
// support proposal; shape.w remains the acquired/assigned interval, not volume.
export const PARTICLE_LIGHT_MATERIAL_WGSL=OPTIONS+PARTICLE_LIGHT_TERMS_WGSL+PARTICLE_PROJECTION_WGSL;
// Parameters used by the current world-facing optical query. Keep image-space
// sampling and display controls out of this identity (camera orbit is free).
export function particleLightMaterialStamp(s,material={}){
 return JSON.stringify([
  material.density??1,material.extinction??2,material.albedo??.35,material.smokeVisible??1,
  s.radius,s.stretch,s.thicknessRadius,s.supportFloor,s.expansion,s.flowAlignment,s.gain,
  s.profileMode?s.emissionFalloff:1,s.emissionEdgeSoftness,
  s.profileMode?s.extinctionFalloff:1,s.extinctionEdgeSoftness,s.profileMode,s.stateLife,s.lifeFade,
 ].map(Math.fround));
}
let nextMaterialEpoch=0;
let nextCohortAcquisition=0;
export function createParticleMaterialHandoff(device){
 let active=null,epoch,sourceIsCurrent=null;
 let revision=0;
 const reserveEpoch=()=>epoch??=++nextMaterialEpoch;
 return {
  reserveEpoch,
  get epoch(){return epoch;},
  current(){return sourceIsCurrent?.()===false?null:active?.identity??null;},
  invalidate(){active=null;return ++revision;},
  reset(){active=null;epoch=undefined;return ++revision;},
  publish({step,frame,slots,dims,transform,particles,birthGenerations,options,fine,sourceOptions,acquisitionMode,materialStamp,isCurrent},encodedRevision=revision){
   if(encodedRevision!==revision)return;
   if(!transform){active=null;return;}
   sourceIsCurrent=isCurrent??null;
   reserveEpoch();
   // Borrow for this submission. A slot key requires a live particle, a
   // generation in [1, 0xfffffffe], and this epoch. Copy selected keys to retain them.
   active=Object.freeze({particles,birthGenerations,options,fine,sourceOptions,slots,
    identity:Object.freeze({epoch,step,frame,materialStamp}),
    domain:Object.freeze({origin:Object.freeze([-1,-1,-1]),pitch:2/dims[0],dims:Object.freeze([...dims]),
     worldFromFine:Object.freeze({scale:transform.scale,translate:Object.freeze([...transform.translate])})}),
    coverage:Object.freeze(particleMaterialCoverage(acquisitionMode)),
    measure:'raw-coefficients-and-support-proposal',
   });
  },
  submit(step,encode){
   if(!active||active.identity.step!==step||sourceIsCurrent?.()===false)return {available:false,reason:'No current particle material for this simulation step'};
   if(typeof encode!=='function'||encode.constructor?.name==='AsyncFunction')throw new TypeError('Particle material query must encode synchronously');
   const frame=active,encoder=device.createCommandEncoder({label:'query current optical particle material'});
   const result=encode(encoder,frame,device);
   if(result!=null&&typeof result.then==='function'){void Promise.resolve(result).catch(()=>{});throw new TypeError('Particle material query must encode synchronously');}
   if(frame!==active||sourceIsCurrent?.()===false)return {available:false,reason:'Particle material changed during query encoding'};
   device.queue.submit([encoder.finish()]);
   return {available:true,identity:frame.identity};
  },
 };
}
export const PARTICLE_FINE_VELOCITY_WGSL=/* wgsl */`fn particleInsideFine(p:vec3<f32>)->bool{return all(p>=vec3<f32>(-1))&&all(p<=vec3<f32>(1,2.0*u.fine.y/u.fine.x-1.0,1));}
fn particleFineVelocity(p:vec3<f32>)->vec3<f32>{
 let dims=vec3<i32>(u.fine.xyz);let pitch=source.flow.z;
  var result=vec3<f32>(0);
  for(var a=0u;a<3u;a++){
   var offset=vec3<f32>(.5);if(source.flow.w>.5){offset[a]=1;}
   let cell=clamp((p+vec3<f32>(1))/pitch-offset,vec3<f32>(0),vec3<f32>(dims)-1.001);let base=vec3<i32>(floor(cell));let f=fract(cell);
   for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
    let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),dims-1);let i=u32(c.x+dims.x*(c.y+dims.y*c.z));let w=select(1.0-f,f,vec3<bool>(x==1,y==1,z==1));result[a]+=fine[4u*i][a]*w.x*w.y*w.z;
   }}}
  }return result*pitch;
}
`;
// Packet and cohort consumers bind only the shared 592-byte prefix.
const liveParticleAbi=particleBufferAbi(',patchStart:vec4<f32>,patchDims:vec4<u32>,patchLo:vec4<f32>,patchHi:vec4<f32>,reactingFade:vec4<f32>,fadeAfterglow:u32,carryVelocity:u32,velocityDecay:f32,velocityMemory:f32,groupingDims:vec3<u32>,carryFrame:u32');
const liveOptionsBytes=176*4;
export const PARTICLE_COMPUTE_WGSL=/* wgsl */`${liveParticleAbi}
@group(0) @binding(0) var<storage,read_write> particles:array<Particle>;
@group(0) @binding(1) var<storage,read> births:array<vec4<f32>>;
@group(0) @binding(2) var<storage,read> fine:array<vec4<f32>>;
@group(0) @binding(3) var<uniform> source:SourceOptions;
@group(0) @binding(4) var<uniform> u:Options;
struct ParticlePool {next:atomic<u32>,frameBirths:atomic<u32>,overwritten:atomic<u32>,expired:atomic<u32>,escaped:atomic<u32>,legacyBirths:atomic<u32>}
@group(0) @binding(5) var<storage,read_write> pool:ParticlePool;
@group(0) @binding(7) var reactants:texture_3d<f32>;
struct ParticleThermalTable {values:array<vec4<f32>,${THERMAL_LUT_COUNT}>}
@group(0) @binding(8) var<uniform> thermal:ParticleThermalTable;
@group(0) @binding(16) var<storage,read_write> birthGenerations:array<u32>;
@group(0) @binding(17) var<storage,read_write> velocities:array<vec4<f32>>;
@group(0) @binding(18) var<storage,read> slotStreamMeta:array<vec4<u32>>;
fn recordParticleBirth(slot:u32){
 // Each successful birth dispatch writes any one slot at most once.
 // Zero means unwritten; saturation marks the slot untrackable until reset.
 birthGenerations[slot]=min(birthGenerations[slot],0xfffffffeu)+1u;
}
${PARTICLE_STATE_WGSL}
${PARTICLE_MATERIAL_WGSL}
${PARTICLE_PROJECTION_WGSL}
${CARRIER_HASH}
fn particleGridState(p:vec3<f32>)->vec4<f32>{
 let dims=vec3<i32>(u.fine.xyz);let cell=clamp((p+vec3<f32>(1))/source.flow.z-vec3<f32>(.5),vec3<f32>(0),vec3<f32>(dims)-1.001);let base=vec3<i32>(floor(cell));let f=fract(cell);var state=vec4<f32>(0);
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),dims-1);let i=u32(c.x+dims.x*(c.y+dims.y*c.z));let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));let m=fine[4u*i+1u];let oxygen=textureLoad(reactants,c,0).x;state+=vec4<f32>(m.z,m.y,m.x,oxygen)*w.x*w.y*w.z;
 }}}return max(state,vec4<f32>(0));
}
fn particleIntrinsic(state:vec4<f32>,freshBurn:f32)->vec3<f32>{
 let extinction=state.z*u.material.x*u.material.y;let absorbing=extinction*(1.0-u.material.z);
 let t=(clamp(300.0+state.y*u.appearance.x,800.0,6000.0)-800.0)/10.0;let lo=min(u32(floor(t)),${THERMAL_LUT_COUNT-2}u);let a=thermal.values[lo];let b=thermal.values[lo+1u];let planck=mix(a.rgb*a.w,b.rgb*b.w,t-f32(lo));
 let clean=(1.0-exp(-max(0.0,freshBurn)/max(1e-6,u.appearance.w)))*exp(-extinction*2.0);
 return absorbing*planck*u.appearance.y+vec3<f32>(${REACTION_RGB.join(',')})*clean*u.appearance.z;
}
fn particleBirth(anchor:vec4<f32>,q:vec4<f32>,support:vec4<f32>,intrinsic:vec3<f32>,state:vec4<f32>)->Particle{
 return Particle(anchor,vec4<f32>(max(vec3<f32>(0),q.xyz-intrinsic),select(state.z,-.5,u.lighting.w>0)),vec4<f32>(intrinsic,state.x),vec4<f32>(0),vec4<f32>(max(support.w,.00001),0,1,max(.00001,support.y-support.x)),state);
}
fn coarseVelocity(p:vec3<f32>,middle:bool)->vec3<f32>{
 let lo=select(source.worldLo,source.middleLo,middle);let dims=select(source.worldDims,source.middleDims,middle);let map=select(source.worldMap,source.middleMap,middle);
 if(dims.w<=0){return vec3<f32>(0);}
 let q=p*map.w+map.xyz;if(any(q<lo.xyz)||any(q>=lo.xyz+dims.xyz*lo.w)){return vec3<f32>(0);}
 var result=vec3<f32>(0);
 for(var a=0u;a<3u;a++){
  var offset=vec3<f32>(.5);offset[a]=1;let cell=(q-lo.xyz)/lo.w-offset;let base=vec3<i32>(floor(cell));let f=fract(cell);
  for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
   let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),vec3<i32>(dims.xyz)-1);let i=u32(c.x)+u32(dims.x)*(u32(c.y)+u32(dims.y)*u32(c.z));let w=select(1.0-f,f,vec3<bool>(x==1,y==1,z==1));
   result[a]+=births[select(source.arenaOffsets.z,source.arenaOffsets.w,middle)+i][a]*w.x*w.y*w.z;
  }}}
 }return result/map.w;
}
${PARTICLE_FINE_VELOCITY_WGSL}
fn particleOutsideSingleGrid(p:vec3<f32>)->bool{return source.worldDims.w<.5&&!particleInsideFine(p);}
fn particleVelocity(p:vec3<f32>)->vec3<f32>{
 if(particleInsideFine(p)){return particleFineVelocity(p);}
 let q=p*source.middleMap.w+source.middleMap.xyz;
 let middle=source.middleDims.w>.5&&all(q>=source.middleLo.xyz)&&all(q<source.middleLo.xyz+source.middleDims.xyz*source.middleLo.w);
 return coarseVelocity(p,middle);
}
// Differentiate the same trilinear Fine velocity interpolant as center transport.
fn particleFineVelocityGradient(p:vec3<f32>)->mat3x3<f32>{
 let dims=vec3<i32>(u.fine.xyz);
 var gradient=mat3x3<f32>();
 for(var component=0u;component<3u;component++){
  var offset=vec3<f32>(.5);if(source.flow.w>.5){offset[component]=1.0;}
  let raw=(p+vec3<f32>(1))/source.flow.z-offset;
  let lo=vec3<f32>(0);let hi=vec3<f32>(dims)-1.001;
  let cell=clamp(raw,lo,hi);let base=vec3<i32>(floor(cell));let f=fract(cell);
  var row=vec3<f32>(0);
  for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
   let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),dims-1);
   let index=u32(c.x+dims.x*(c.y+dims.y*c.z));
   let upper=vec3<bool>(x==1,y==1,z==1);
   let w=select(1.0-f,f,upper);let dw=select(vec3<f32>(-1),vec3<f32>(1),upper);
   row+=fine[4u*index][component]*dw*vec3<f32>(w.y*w.z,w.x*w.z,w.x*w.y);
  }}}
  // World velocity multiplies by pitch and the spatial derivative divides by it.
  row=select(vec3<f32>(0),row,(raw>=lo)&(raw<=hi));
  gradient[0][component]=row.x;gradient[1][component]=row.y;gradient[2][component]=row.z;
 }
 return gradient;
}
// A clamped derivative can turn a rigid spin into apparent strain at a wall.
fn particleHasInteriorGradient(p:vec3<f32>)->bool{
 let cell=(p+vec3<f32>(1))/source.flow.z;
 let lower=select(.5,1.0,source.flow.w>.5);
 return all(cell>vec3<f32>(lower))&&all(cell< u.fine.xyz-.501);
}
fn particleLargestStretch(g:mat3x3<f32>)->f32{
 // d(log length)/dt = n^T sym(grad(v)) n. Only the maximum is shown here;
 // neither rigid spin nor translation contributes.
 let a=(g+transpose(g))*.5;
 let mean=(a[0].x+a[1].y+a[2].z)/3.0;
 let diagonal=vec3<f32>(a[0].x,a[1].y,a[2].z)-mean;
 let off=vec3<f32>(a[0].y,a[0].z,a[1].z);
 let scale=sqrt((dot(diagonal,diagonal)+2.0*dot(off,off))/6.0);
 if(scale<1e-15){return mean;}
 let centered=mat3x3<f32>(vec3<f32>(diagonal.x,off.x,off.y),vec3<f32>(off.x,diagonal.y,off.z),vec3<f32>(off.y,off.z,diagonal.z))*(1.0/scale);
 let angle=acos(clamp(determinant(centered)*.5,-1.0,1.0))/3.0;
 return mean+2.0*scale*cos(angle);
}
@compute @workgroup_size(64) fn update(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=u.size.z){return;}var p=particles[i];let steps=u.time.x;let dt=steps*u.fine.w;
 if(p.anchor.w>0&&dt>0&&particleOutsideSingleGrid(p.anchor.xyz)){p.anchor.w=0;if(u.seed.z>.5){atomicAdd(&pool.escaped,1u);}}
 if(p.anchor.w>0&&dt>0){
  p.motion.x=0.0;p.motion.z=0.0;
  if(u.work.x>.5){let sMeta=slotStreamMeta[i];let sScale=select(1.0,max(0.0,1.0+bitcast<f32>(sMeta.x)),sMeta.z!=0u&&sMeta.z==birthGenerations[i]);let sootYieldEff=u.reaction.w*sScale;let s=particleCompositionBurn(p.state,dt,u.chemistry,vec4<f32>(u.reaction.xy,sootYieldEff,u.time.w));let rate=s.burned/dt;
  p.motion.x=select(-1.0,rate,rate>0.0);
  p.state=s.state;p.state.z=particleSootBurnout(p.state,dt,u.oxidation.x,u.appearance.x,u.oxidation.y);p.emission=vec4<f32>(particleIntrinsic(p.state,rate),p.emission.w);}
  let life=particleLifeAdvance(p.state,p.emission.w,p.motion.w,dt,u.lives,u.chemistry.zw,u.lifeControl.z,u.lifeControl.x,u.lifeControl.y);
  if(u.work.y>.5){let damping=exp(-dt/u.transport.z);
  p.motion.y=p.motion.y*damping+u.transport.y*p.state.y*u.transport.z*(1.0-damping);p.motion.w=life.x;
  // Flow gain scales displacement. Transport owns the velocity clock,
  // including slip sharing, relaxation and the previous sample at zero gain.
  var flow=vec3<f32>(0);if(u.transport.x>0||u.raster.z>0||u.carryVelocity!=0u){flow=particleVelocity(p.anchor.xyz);}
  if(u.carryVelocity!=0u){
   // Preserve a fraction of the previous velocity when the grid changes.
   // Integrate exponentially relaxing slip over the same interval we decay it.
   let previous=velocities[u.size.z+i];
   let slip=velocities[i].xyz+(previous.xyz-flow)*previous.w*u.velocityMemory;
   velocities[u.size.z+i]=vec4<f32>(flow,1);
   let x=dt*u.velocityDecay;
   let keep=exp(-x);
   var average=1.0-0.5*x;
   if(x>0.001){average=(1.0-keep)/x;}
   velocities[i]=vec4<f32>(slip*keep,0);
   flow+=slip*average;
  }
  if(u.lifeControl.w==9.0&&u.transport.x>0.0&&particleHasInteriorGradient(p.anchor.xyz)){
   let rate=particleLargestStretch(particleFineVelocityGradient(p.anchor.xyz))*u.transport.x*u.time.z/u.fine.w;
   p.motion.z=select(-1.0,rate,rate>1e-7);
  }
  if(u.raster.z>0&&dot(flow,flow)>1e-12){
   let direction=normalize(flow);
   // Once a carrier has a roll, keep it across circular shape edits.
   var encoded:vec2<f32>;
   if(u.carryFrame!=0u||p.shape.y>1.0){encoded=particleTurn(p.shape.yz,direction);}
   else{encoded=particleDirectionEncode(direction);}
   p.shape=vec4<f32>(p.shape.x,encoded,p.shape.w);
  }
  p.anchor=vec4<f32>(p.anchor.xyz+flow*steps*u.time.z*u.transport.x+vec3<f32>(0,p.motion.y*dt,0),p.anchor.w+dt);}else{p.motion.w=life.x;p.anchor.w+=dt;}
  if(particleOutsideSingleGrid(p.anchor.xyz)){p.anchor.w=0;if(u.seed.z>.5){atomicAdd(&pool.escaped,1u);}}
  if(life.w>0){p.anchor.w=0;if(u.seed.z>.5){atomicAdd(&pool.expired,1u);}}
 }
 if(dt>0&&p.anchor.w>0&&u.gain.z>0&&p.anchor.w-1.0>=u.gain.z){p.anchor.w=0;if(u.seed.z>.5){atomicAdd(&pool.expired,1u);}}
 if(u.acquisition.x>0u||u.workExtra.z<.5){particles[i]=p;return;}
 // Explicit spacing selects one source within each source-pixel block per update.
 // All source pixels participate. Refresh probability is an exposed policy, not
 // a hidden truncation of the source set. Weak source evaluations can replace slots.
 let columns=u32(u.shape.z);let rows=u32(u.shape.w);
 let noise=hash32(i+u.size.w*747796405u);let jitter=vec2<f32>(f32(noise&65535u),f32(noise>>16u))/65536.0;
 let pixel=min(u.size.xy-vec2<u32>(1),vec2<u32>((vec2<f32>(vec2<u32>(i%columns,i/columns))+jitter)*vec2<f32>(u.size.xy)/vec2<f32>(f32(columns),f32(rows))));
 let at=4u*(pixel.x+pixel.y*u.size.x);let q=births[at];let anchor=births[at+1u];
 let random=f32(hash32(i+u.size.w*1664525u))/4294967296.0;
 if((u.workExtra.y>0||u.size.w==1u)&&anchor.w>0&&(p.anchor.w<=0||random<u.time.y)){
  let state=particleGridState(anchor.xyz);if(max(max(state.x,state.y),max(state.z,length(q.xyz)))<=0){particles[i]=p;return;}
  if(u.seed.z>.5){atomicAdd(&pool.legacyBirths,1u);if(p.anchor.w>0){atomicAdd(&pool.overwritten,1u);}}
  p=particleBirth(anchor,q,births[at+2u],births[at+3u].xyz,state);recordParticleBirth(i);
 }
 particles[i]=p;
}
@compute @workgroup_size(64) fn acquire(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=u.acquisition.y||(u.workExtra.y<=0&&u.size.w!=1u)){return;}
 let at=i*4u;let q=births[at];let anchor=births[at+1u];
 if(anchor.w<=0){return;}
 let state=particleGridState(anchor.xyz);if(max(max(state.x,state.y),max(state.z,length(q.xyz)))<=0){return;}
 if(u.size.w>1u&&f32(hash32(i+u.size.w*1664525u))/4294967296.0>=u.time.y){return;}
 let ordinal=atomicAdd(&pool.frameBirths,1u);if(ordinal>=u.size.z){return;}
 let slot=(atomicLoad(&pool.next)+ordinal)%u.size.z;let support=births[at+2u];let emission=min(q.xyz,births[at+3u].xyz);
 if(u.seed.z>.5&&particles[slot].anchor.w>0){atomicAdd(&pool.overwritten,1u);}
 particles[slot]=particleBirth(anchor,q,support,emission,state);recordParticleBirth(slot);
}
@compute @workgroup_size(1) fn finishBirths(){if(u.workExtra.y<=0&&u.size.w!=1u){return;}atomicStore(&pool.next,(atomicLoad(&pool.next)+min(atomicLoad(&pool.frameBirths),u.size.z))%u.size.z);}
@group(0) @binding(6) var<storage,read_write> statsOutput:array<vec4<u32>>;
var<workgroup> statsCounts:array<vec4<u32>,64>;
var<workgroup> statsExtinction:array<vec2<u32>,64>;
var<workgroup> statsAges:array<vec4<f32>,64>;
@compute @workgroup_size(64) fn populationStatistics(@builtin(local_invocation_index) tid:u32){
 var counts=vec4<u32>(0);var extinctive=0u;var followed=0u;var ages=vec4<f32>(3.402823e38,0,0,0);
 for(var i=tid;i<u.size.z;i+=64u){let p=particles[i];if(p.anchor.w>0){counts.x++;let age=max(0.0,p.anchor.w-1.0);ages.x=min(ages.x,age);ages.y=max(ages.y,age);ages.z+=age;if(particleMaterial(p,u).w>0){extinctive++;}}}
 for(var i=tid;i<u.acquisition.y;i+=64u){let at=4u*i;let q=births[at];if(births[at+1u].w>0){counts.y++;if(max(length(q.xyz),q.w)>0){counts.z++;}if(any(births[at+3u].xyz>vec3<f32>(0))){counts.w++;}if(births[at+3u].w>0){followed++;}}}
 statsCounts[tid]=counts;statsExtinction[tid]=vec2<u32>(extinctive,followed);statsAges[tid]=ages;workgroupBarrier();
 for(var stride=32u;stride>0u;stride/=2u){if(tid<stride){statsCounts[tid]+=statsCounts[tid+stride];statsExtinction[tid]+=statsExtinction[tid+stride];let a=statsAges[tid];let b=statsAges[tid+stride];statsAges[tid]=vec4<f32>(min(a.x,b.x),max(a.y,b.y),a.z+b.z,0);}workgroupBarrier();}
 if(tid==0u){let c=statsCounts[0];let accepted=select(atomicLoad(&pool.legacyBirths),atomicLoad(&pool.frameBirths),u.acquisition.x>0u);let placed=select(accepted,min(accepted,u.size.z),u.acquisition.x>0u);let age=statsAges[0];
  statsOutput[0]=c;statsOutput[1]=vec4<u32>(statsExtinction[0].x,accepted,placed,atomicLoad(&pool.overwritten));statsOutput[2]=vec4<u32>(atomicLoad(&pool.expired),atomicLoad(&pool.escaped),statsExtinction[0].y,u.size.w);statsOutput[3]=bitcast<vec4<u32>>(vec4<f32>(select(0.0,age.x,c.x>0u),age.y,age.z,u.time.x*u.fine.w));
  if(u.acquisition.x==2u){statsOutput[3].w=atomicLoad(&pool.legacyBirths);}
 }
}

`;
const EMITTER_COMPUTE=PARTICLE_COMPUTE_WGSL+PARTICLE_EMITTER_WGSL;
const REFRESH_COMPUTE=OPTIONS+DISTRIBUTED_SMOKE_WGSL+/* wgsl */`
override NEWBORNS_ONLY:bool=false;
override LIST_START:u32=0u;
@group(0) @binding(0) var<storage,read_write> particles:array<Particle>;
@group(0) @binding(1) var<storage,read> newbornSlots:array<u32>;
@compute @workgroup_size(64) fn refreshIncident(@builtin(global_invocation_id) id:vec3<u32>){
 var i=id.x;
 if(NEWBORNS_ONLY){
  if(i>=newbornSlots[LIST_START]){return;}
  i=newbornSlots[LIST_START+1u+i];
 }
 if(i>=arrayLength(&particles)||particles[i].anchor.w<=0.0){return;}
 let p=particles[i];
 if(NEWBORNS_ONLY&&p.source.w!=0.0){return;}
 // Negative marks incident irradiance rather than the original captured q-E.
 particles[i].source=vec4<f32>(distributedMeanIncident(p.anchor.xyz),-p.anchor.w);
}
`;
export const PARTICLE_SEED_SELECTION_WGSL=CARRIER_HASH+`
fn particleSelected(slot:u32,generation:u32,fraction:f32)->bool{
 return f32(hash32(slot+747796405u*generation)>>8u)<fraction*16777216.0;
}
fn particleMatchesPhase(p:Particle,u:Options)->bool {
 let phase=u32(u.visibility.w);
 if(phase==0u){return true;}
 if(p.motion.x==0.0){return phase==4u;}
 let burning=p.motion.x>u.seed.w*u.appearance.w;
 if(burning){return phase==1u;}
 let glowing=dot(p.emission.xyz,vec3<f32>(.2126,.7152,.0722))>u.oxidation.w;
 if(glowing){return phase==2u;}
 return phase==3u&&p.state.z>0.0;
}
`;
const renderSource=(trail,smokeOnly)=>/* wgsl */`${liveParticleAbi}
${PARTICLE_STATE_WGSL}
${PARTICLE_KERNEL_WGSL}
${PARTICLE_MATERIAL_WGSL}
override PARTICLE_INDEXED_QUADS:bool=false;
DEPTH_DECLARATIONS
FIELD_DECLARATIONS
PACKET_INCIDENT_DECLARATIONS
${PARTICLE_COVERAGE_WGSL}
${PARTICLE_PROJECTION_WGSL}
@group(0) @binding(0) var<storage,read> particles:array<Particle>;
@group(0) @binding(1) var<uniform> u:Options;
@group(0) @binding(2) var sceneDepth:DEPTH_TYPE;
${PARTICLE_SEED_SELECTION_WGSL}
REACTING_SUPPORT_DECLARATION
BIRTH_GENERATION_DECLARATION
OVERDRAW_DECLARATIONS
DETAIL_DECLARATIONS
${trail?SHUTTER_DECL:""}
override DISPLAY_NEIGHBORS:bool=false;
override COHORT_VIEW:u32=0u;
@group(0) @binding(16) var<storage,read> displayKeys:array<u32>;
@group(0) @binding(17) var<uniform> cohortFootprint:f32;
struct Vertex {@builtin(position) clip:vec4<f32>,@location(0) local:vec2<f32>,@location(1) @interpolate(flat) light:vec3<f32>,@location(2) @interpolate(flat) tau:f32, @location(5) @interpolate(flat) scatter:vec3<f32> ${trail?SHUTTER_FIELDS:""} DEPTH_VERTEX_FIELD DETAIL_VERTEX_FIELD OVERDRAW_VERTEX_FIELD}
@vertex fn vs(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->Vertex{
 ${trail?`let group=instance/2u;let groups=bitcast<u32>(shutter[0].w);
 let base=u.size.z/groups;let extra=u.size.z%groups;
 let members=base+select(0u,1u,group<extra);
 let i=group*base+min(group,extra)+hash32(group^0xb695ae19u)%members;`:'let i=instance;'}var out:Vertex;
 if(COHORT_VIEW!=0u){
  if((displayKeys[i]&COHORT_VIEW)==0u){out.clip=vec4<f32>(2,2,2,1);return out;}
 }else if(DISPLAY_NEIGHBORS){
  if(displayKeys[i]==0u){out.clip=vec4<f32>(2,2,2,1);return out;}
 }else if(u.viewRaster.w<1.0 && !particleSelected(i,displayKeys[i],u.viewRaster.w)){
  out.clip=vec4<f32>(2,2,2,1);return out;
 }
 let p=particles[i];FIELD_VIEW_ADMISSION
 if(p.anchor.w<=0){out.clip=vec4<f32>(2,2,2,1);return out;}
 if(COHORT_VIEW==0u && !DISPLAY_NEIGHBORS && !particleMatchesPhase(p,u)){out.clip=vec4<f32>(2,2,2,1);return out;}
 ${trail?SHUTTER_SAMPLES:""}
 let style=coverageStyle(p,u);
 var optical=particleMaterial(p,u);optical.w*=style.y;
 var incidentScatter=vec3<f32>(0);
 PACKET_INCIDENT_MATERIAL
 ${smokeOnly}
 var reactingVisibility=1.0;
 APPLY_REACTING_FADE

 if(style.x<=0||(${!trail} && u.lifeControl.w==0&&max(max(optical.x+incidentScatter.x,optical.y+incidentScatter.y),max(optical.z+incidentScatter.z,optical.w))<=u.work.w)){out.clip=vec4<f32>(2,2,2,1);return out;}
 ${trail?"var shutterGain=reactingVisibility;":""}
 let radius=particleLightBaseRadius(p,u)*style.x*vec3<f32>(1,1,style.z);
 var center=u.vp*vec4<f32>(p.anchor.xyz,1);var cxx=0.0;var cyy=0.0;var cxy=0.0;
 if(center.w<=.0001){out.clip=vec4<f32>(2,2,2,1);return out;}
 let frame=particleFrame(p.shape.yz,select(0.0,u.raster.z,u.support.w>=.5),u.carryFrame!=0u);
 var covariance:vec3<f32>;if(u.support.w<.5){covariance=particleLegacyCovariance(u.vp,p.anchor.xyz,radius,u.raster.xy);}else{covariance=particleFrameCovariance(u.vp,p.anchor.xyz,radius,frame,u.raster.xy);}cxx=covariance.x;cyy=covariance.y;cxy=covariance.z;
 var angle=0.0;if(abs(cxy)+abs(cxx-cyy)>1e-20){angle=.5*atan2(2.0*cxy,cxx-cyy);}let axis=vec2<f32>(cos(angle),sin(angle));let disc=sqrt((cxx-cyy)*(cxx-cyy)+4.0*cxy*cxy);
 let rawMajor=sqrt(max(0.0,(cxx+cyy+disc)*.5));let rawMinor=sqrt(max(0.0,(cxx+cyy-disc)*.5));
 var major=max(u.raster.w,rawMajor);var minor=max(u.raster.w,rawMinor);
 let baseMajor=major;let baseMinor=minor;var ceiling=u.work.z;
 let smokeWeight=select(smokeFootprintWeight(p,u),0.0,u.lifeControl.w>0.0);
 var detailSpread=1.0;
 if(smokeWeight>0.0){
  let spread=mix(1.0,coverage.smokeOptics.x,smokeWeight);detailSpread=spread;
  major=max(u.raster.w,rawMajor*spread);minor=max(u.raster.w,rawMinor*spread);
  // The usual footprint is already in target pixels. This is the same
  // display-diameter convention as the ordinary ceiling.
  if(ceiling>0.0){ceiling=mix(ceiling,max(ceiling,coverage.smokeOptics.w*u.oxidation.z),smokeWeight);}
 }
 var thinWeightScale=reactingVisibility;
 if(u.work.z>0.0){
  let attenuation=1.0-u.workExtra.x*smoothstep(u.work.z*.5,u.work.z,baseMajor);
  ${trail?"shutterGain*=attenuation;":""}optical*=attenuation;incidentScatter*=attenuation;thinWeightScale*=attenuation;
 }
 if(ceiling>0.0){
  if(u.seed.x>0.5&&major>ceiling){minor*=ceiling/major;major=ceiling;}
  else{major=min(major,ceiling);minor=min(minor,ceiling);}
 }
 // The floor and ceiling define 1x. Scale the *visible* ellipse, including
 // a clipped one. The same parcel weight goes to the depth and colour draws.
 let scale=u.support.z*style.w;
 major*=scale;minor*=scale;
 // Preserve the base projected weight while changing the area on which it
 // is distributed; the same weight goes to depth deposition and the draw.
 var areaScale=1.0/(scale*scale);
 if(u.acquisition.x==2u&&major>0.0&&minor>0.0){areaScale=(baseMajor/major)*(baseMinor/minor)*u.seed.y;}
 else if(u.seed.x>0.5&&ceiling>0.0&&baseMajor>ceiling){areaScale*=(baseMajor/ceiling)*(baseMajor/ceiling);}
 ${trail?"shutterGain*=areaScale;":""}optical*=areaScale;incidentScatter*=areaScale;thinWeightScale*=areaScale;
 if(${!trail} && (ceiling>0.0||smokeWeight>0.0)&&u.lifeControl.w==0&&max(max(optical.x+incidentScatter.x,optical.y+incidentScatter.y),max(optical.z+incidentScatter.z,optical.w))<=u.work.w){out.clip=vec4<f32>(2,2,2,1);return out;}
 if(COHORT_VIEW!=0u&&cohortFootprint!=1.0){
  // Scale only the projected inspection splat. Keep its integrated
  // emission and extinction measures before clipping and pixel sampling.
  major*=cohortFootprint;minor*=cohortFootprint;
  let weight=1.0/(cohortFootprint*cohortFootprint);
  optical*=weight;incidentScatter*=weight;thinWeightScale*=weight;
 }
 var supportRadius=2.5;
 var thinInvScale=1.0;
 OVERDRAW_VERTEX_WORK
 var xy:vec2<f32>;
 if(PARTICLE_INDEXED_QUADS){let corners=array<vec2<f32>,4>(vec2<f32>(-1,-1),vec2<f32>(1,-1),vec2<f32>(1,1),vec2<f32>(-1,1));xy=corners[vertex]*supportRadius;}
 else{let corners=array<vec2<f32>,6>(vec2<f32>(-1,-1),vec2<f32>(1,-1),vec2<f32>(1,1),vec2<f32>(-1,-1),vec2<f32>(1,1),vec2<f32>(-1,1));xy=corners[vertex]*supportRadius;}
 var detailTargetEffPx=sqrt(max(major*minor,0.0));
 var detailLodRawMinorPx=max(rawMinor*detailSpread*scale,0.5);
 var offset=axis*xy.x*major+vec2<f32>(-axis.y,axis.x)*xy.y*minor;var footprintGain=1.0;DEPTH_FOOTPRINT_FILTER
${trail?SHUTTER_GEOMETRY:"center.x+=offset.x*2.0/u.raster.x*center.w;center.y+=offset.y*2.0/u.raster.y*center.w;"}
 DETAIL_VERTEX_TRANSFORM
 DEPTH_VERTEX_TRANSFORM
 VIEW_VERTEX_TRANSFORM
 if(u.gain.w<.5){center.z=(center.z+center.w)*.5;}
 out.clip=center;${trail?"":"out.local=xy;"}
 if(u.lifeControl.w>0){
  let viewMode=u32(u.lifeControl.w);var color=vec3<f32>(0);
  if(viewMode==1u){color=vec3<f32>(1,.25,.02)*p.state.x;}
  else if(viewMode==2u){color=vec3<f32>(1,.4,.05)*p.state.y;}
  else if(viewMode==3u){color=vec3<f32>(.05,.4,1)*p.state.w;}
  else if(viewMode==4u){color=vec3<f32>(.65,.8,1)*p.state.z;}
  else if(viewMode==5u){let t=clamp((p.anchor.w-1.0)/max(1.0,u.lives.y),0.0,1.0);color=vec3<f32>(t,.2,1.0-t);}
  else if(viewMode==6u){color=vec3<f32>(p.motion.w,1.0-p.motion.w,.1);}
  else if(viewMode==9u){
   let strength=1.0-exp(-max(0.0,p.motion.z));
   color=mix(vec3<f32>(.05,.22,.55),vec3<f32>(1,.6,.07),strength);
   if(p.motion.z==0.0){color=vec3<f32>(.08);}
  }
  FIELD_VIEW_COLOR
  else{
   let pos=p.anchor.xyz+vec3<f32>(1);
   let extent=2.0*u.fine.xyz/u.fine.x;
   color=vec3<f32>(.25);
   if(u.kernelE.w>0&&all(pos>=vec3<f32>(0))&&all(pos<=extent)){
    let cell=min(vec3<u32>(floor(pos/u.kernelE.w)),u.groupingDims-vec3<u32>(1));
    let c=vec3<f32>(cell);
    color=.3+.7*fract(sin(c*vec3<f32>(12.9898,78.233,39.425))*43758.5453);
   }
  }
  optical=vec4<f32>(max(color,vec3<f32>(.02))*.2,.08);
 }
 ${trail?"":"out.light=optical.xyz;out.scatter=incidentScatter;out.tau=optical.w*footprintGain;"}return out;
}
@fragment fn fs(v:Vertex)->@location(0) vec4<f32>{
 DEPTH_FRAGMENT_COORDINATES
 let pixel=clamp(vec2<i32>(sceneUv*vec2<f32>(textureDimensions(sceneDepth))),vec2<i32>(0),vec2<i32>(textureDimensions(sceneDepth))-1);var depth=DEPTH_LOAD;DEPTH_REDUCE
 if(v.clip.z>depth+.00001){discard;}
 ${trail?SHUTTER_INTEGRATE:""}
 let weight=particleFootprint(v.local,u.kernelT.xyz,u.kernelT.w);var lightWeight=weight;if(any(u.kernelE.xyz!=u.kernelT.xyz)){lightWeight=particleFootprint(v.local,u.kernelE.xyz,u.kernelT.w);}DEPTH_FRAGMENT_OUTPUT
}
`;
const OPTICAL_TRANSFER=/* wgsl */`
fn particleOpticalTransfer(v:vec4<f32>)->vec4<f32>{
 let trans=exp(-v.w);let scale=select(1.0,(1.0-trans)/max(v.w,1e-6),v.w>.00001);return vec4<f32>(v.xyz*scale,trans);
}
`;
const DEPTH_TRANSFER='fn particleOpticalTransfer(v:vec4<f32>)->vec4<f32>{return vec4<f32>(v.xyz,exp(-v.w));}';
const RESOLVE=/* wgsl */`${OPTICAL_TRANSFER}
@group(0) @binding(0) var optics:texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i:u32)->@builtin(position)vec4<f32>{let p=array<vec2<f32>,3>(vec2<f32>(-1,-1),vec2<f32>(3,-1),vec2<f32>(-1,3));return vec4<f32>(p[i],0,1);}
@fragment fn fs(@builtin(position) p:vec4<f32>)->@location(0)vec4<f32>{
 let at=vec2<i32>(p.xy);let v=textureLoad(optics,at,0);
 return particleOpticalTransfer(v);
}
`;

const ASSIST_TRANSFER=/* wgsl */`${OPTIONS}
@group(0) @binding(2) var gridBase:texture_2d<f32>;
@group(0) @binding(3) var<uniform> assist:Options;
fn particleAssistTransfer(v:vec4<f32>,uv:vec2<f32>)->vec4<f32>{
 if(assist.visibility.z>1.5){return vec4<f32>(v.xyz,0);}
 let dims=vec2<i32>(textureDimensions(gridBase));
 let at=clamp(vec2<i32>(uv*vec2<f32>(dims)),vec2<i32>(0),dims-1);
 let total=textureLoad(gridBase,at,0).y;let gap=max(0.0,total-v.w-assist.visibility.y);
 if(assist.visibility.z>.5){let heat=1.0-exp(-gap);return vec4<f32>(heat,heat*.25,heat*.02,0);}
 return vec4<f32>(v.xyz,exp(-v.w-assist.visibility.x*gap));
}
`;
const ASSIST_RESOLVE=ASSIST_TRANSFER+RESOLVE.replace(OPTICAL_TRANSFER,'')
 .replace('return particleOpticalTransfer(v);','return particleAssistTransfer(v,p.xy/vec2<f32>(textureDimensions(optics)));');

export function createOpticalParticles(device,{transparent=false,indexedQuads=true,fusedResolve=true}={}) {
 if(typeof indexedQuads!=='boolean'||typeof fusedResolve!=='boolean')throw Error('Particle geometry and transfer options must be boolean');
 const quadIndices=indexedQuads?device.createBuffer({label:'particle quad topology',size:12,usage:GPUBufferUsage.INDEX|GPUBufferUsage.COPY_DST}):null;
 if(quadIndices)device.queue.writeBuffer(quadIndices,0,new Uint16Array([0,1,2,0,2,3]));
 const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST;
 let coverageBuffer=null,coverageKey=null;
 const opticalView=createParticleViewFrame();
 const options=device.createBuffer({size:liveOptionsBytes,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const cohortFootprintBuffer=device.createBuffer({label:'source cohort display scale',size:4,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const thermal=device.createBuffer({size:THERMAL_LUT.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});device.queue.writeBuffer(thermal,0,THERMAL_LUT);
 const exchange=createParticleField(device,{particleWgsl:'struct Particle {anchor:vec4<f32>,source:vec4<f32>,emission:vec4<f32>,motion:vec4<f32>,shape:vec4<f32>,state:vec4<f32>}'});
 const follow=createParticleFollow(device),materialHandoff=createParticleMaterialHandoff(device);
 const packetIncident=createPacketIncidentGather(device,OPTIONS,retire);
 const sliceView=createParticleLightSliceView(device,retire),volumeView=createParticleLightSliceView(device,retire);
 const ambient=createParticleAir(device,PARTICLE_COMPUTE_WGSL,retire);
 const history=createEmissionHistory(device,retire);
 const smokeHandoff=createSmokeHandoff(device,OPTIONS+PARTICLE_STATE_WGSL+PARTICLE_MATERIAL_WGSL+PARTICLE_COVERAGE_WGSL);
 const drawList=createParticleDrawList(device,OPTIONS);
 const inspector=createCarrierInspector(device,OPTIONS,retire);
 const smokeRenderer=createSmokeRenderer(device,OPTIONS);
 const lamp=createLampIntegrator(device,{declarations:OPTIONS+PARTICLE_STATE_WGSL+PARTICLE_MATERIAL_WGSL+PARTICLE_COVERAGE_WGSL,particleProjectionWgsl:PARTICLE_PROJECTION_WGSL});
 const nozzles=createParticleNozzles(device,PARTICLE_COMPUTE_WGSL,retire);
 let validationContext=null;
 function validateSettings(input,{inspectionView=false}={}){
  const next=opticalParticleSettings(input),ctx=validationContext;
  if(!next.enabled)return next;
  const reset=key===null||!!ctx&&key!==particlePoolIdentity(next,ctx.width,ctx.height,ctx.identity);
  validateSmokeHandoffRoute(next,{retained:!!smokeHandoff.current&&!reset,inspectionView,cohort:cohortView!=='off'});
  if(ctx)smokeHandoff.validate({dims:ctx.dims,settings:next,reset});
  return next;
 }
 const shutterParams=device.createBuffer({size:48,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const detailResources=createParticleDetailResources(device);
 const overdrawResources=createParticleOverdrawResources(device);
 let detailAdvectY=0;
 let residentOwner=null,residentKey=null,installedVolume=null;
 function clearVolume(){
  volumeView.set(null);installedVolume=null;
  residentOwner?.dispose();residentOwner=null;residentKey=null;
 }
 const unusedVelocity=device.createBuffer({label:'inactive particle velocity',size:16,usage:storage});
 let velocities=null;
 // Preserve both slot arrays when the exchange pitch changes. The node
 // scratch at the tail is regenerated on demand by the weighted reduction.
 function prepareVelocity(encoder,bytes,slots,reset){
  if((velocities?.size??0)!==bytes){
   const old=velocities;
   velocities=bytes?device.createBuffer({label:'particle slip, grid samples and exchange',size:bytes,usage:storage}):null;
   if(old&&velocities&&!reset)encoder.copyBufferToBuffer(old,0,velocities,0,slots*32);
   if(old)retire([old]);
  }else if(reset&&velocities)encoder.clearBuffer(velocities,0,slots*32);
 }
 let exchangeState=null,stagedAcquisition=null,followState=null;
 let emitterPipelines=null,emitterOptions=null,emitterCdf=null,emitterFree=null,refreshModule=null,refreshLayout=null,refreshEmptyGroup=null,refreshParticleLayout=null,refreshIncidentLayout=null,lastLightStep=null,lastLightGeneration=null,lastLightAppearanceEdit=null;const refreshPipelines=new Map();
 function prepareEmitterGpu(plan,slots){
  if(!emitterPipelines){
   const module=device.createShaderModule({label:'native emitter carrier birth',code:EMITTER_COMPUTE});
   emitterPipelines=Object.fromEntries(['measureEmitter','findFreeEmitterSlots','birthFromEmitter'].map(entryPoint=>[entryPoint,device.createComputePipeline({layout:'auto',compute:{module,entryPoint}})]));
   emitterOptions=device.createBuffer({size:160,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  }
  if(!emitterCdf||emitterCdf.size<plan.cells*4){retire(emitterCdf?[emitterCdf]:[]);emitterCdf=device.createBuffer({size:plan.cells*4,usage:storage});}
  if(!emitterFree||emitterFree.size!==4*(slots+1)){retire(emitterFree?[emitterFree]:[]);emitterFree=device.createBuffer({size:4*(slots+1),usage:storage});}
  device.queue.writeBuffer(emitterOptions,0,plan.data);
 }
 const emptyField=device.createBuffer({label:'unavailable exchange diagnostic',size:32,usage:GPUBufferUsage.STORAGE});
 const pool=device.createBuffer({label:'particle rotating birth cursor',size:24,usage:storage});
 const camera=device.createBuffer({size:80,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const compute=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code:PARTICLE_COMPUTE_WGSL}),entryPoint:'update'}});
 const acquire=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code:PARTICLE_COMPUTE_WGSL}),entryPoint:'acquire'}});
 const finishBirths=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code:PARTICLE_COMPUTE_WGSL}),entryPoint:'finishBirths'}});
 let statisticsPipeline=null,statisticsResources=null,lastRenewal=null,lastStretch=null;
 let gridField=null;
 let depthField=null,depthPlan=null;const resolvePipelines=new Map();
 const present=new Map(),render=new Map();let particles=null,birthGenerations=null,slotStreamMeta=null,textures=[],key=null,frame=0,lastStep=null,info={effective:'off'};
 const retired=[];
 function retire(items){if(items.length)retired.push(...items);}
 const candidateIndex=createPacketCandidateIndex(device);
 let liveCohort=null, cohortView='off', cohortPick=null, cohortMask=null, cohortAcquisition=null;
 function setLiveCohort({view=cohortView,pick}){
  if(!['off','original','fresh'].includes(view))throw Error('Unknown source cohort view');
  if(view!=='off'&&smokeHandoff.current)throw Error('Reset persistent smoke before entering a source cohort view');
  if(pick && (![...pick.point,...pick.pixelScale,pick.radiusPixels].every(Number.isFinite) ||
    pick.point.length!==2||pick.pixelScale.length!==2||pick.pixelScale.some(v=>v<=0)||pick.radiusPixels<=0))
   throw Error('Source cohort pick requires a viewport point');
  cohortView=view;
  if(pick){cohortPick=pick;cohortAcquisition=++nextCohortAcquisition;}
  if(view==='off'){liveCohort?.dispose();liveCohort=null;cohortMask=null;cohortPick=null;cohortAcquisition=null;}
 }
 function liveCohortState(){
  return {view:cohortView,acquisition:cohortAcquisition,...(cohortView==='off'?{phase:'off'}:cohortPick?{phase:'pending'}:
    liveCohort?.read()??{phase:cohortMask?'pending':'expired'})};
 }
 let neighborhood=null;
 function clearNeighborhood(){neighborhood?.dispose();neighborhood=null;}
 function reset(){lamp.invalidate();nozzles.reset();inspector.release();drawList.dispose();smokeRenderer.dispose();smokeHandoff.reset();candidateIndex.dispose();liveCohort?.dispose();liveCohort=null;cohortMask=null;cohortView='off';cohortPick=null;cohortAcquisition=null;clearNeighborhood();clearVolume();materialHandoff.reset();exchange.reset();ambient.reset();key=null;frame=0;lastRenewal=null;lastStretch=null;stagedAcquisition=null;followState=null;info={effective:'off',reason:'reset'};}
 function prepareAcquisition(encoder,{source,fine,dims,settings,identity,model=REACTANT_MODEL,staggered=false,profileWrites=()=>({})}){
  const s=opticalParticleSettings(settings),columns=s.populationWidth||Math.ceil(source.width/s.spacing),rows=s.populationHeight||Math.ceil(source.height/s.spacing),slots=s.capacity||columns*rows;
  const expected=particlePoolIdentity(s,source.width,source.height,identity);
  if(source.held===true||s.acquisitionMode!==1||!particles||expected!==key||source.step<lastStep||s.followFraction<=0||!s.groupingEnabled||!(source.samples>0)||source.step<=lastStep){followState={effective:'analytic-bootstrap-or-disabled'};return followState;}
  const stepDelta=source.step-lastStep,reactionDelta=stepDelta*(source.reactionStepScale??1);
  exchangeState=exchange.encode(encoder,{particles,slots,dims,pitch:2/dims[0],stepDelta:reactionDelta,step:source.step,frame:frame+1,...fieldSettings(s,dims),peerGenerations:s.reactingFadeStrength>0?birthGenerations:null,burnReference:model.appearanceBurnReference,peerBurnScale:s.reactingFadePeerBurn,requireGrouping:true,profileWrites});
  followState=follow.encode(encoder,{particles,source,fine,grouping:exchangeState,dims,settings:s,model,stepDelta,reactionDelta,staggered,profileWrites});
  stagedAcquisition={key,step:source.step};return followState;
 }
 function encode(encoder,{view,format,source,fine,reactants,model=REACTANT_MODEL,material={},dims,invViewProj,settings,cameraValues,depth,identity,depthZeroToOne=false,profileWrites=()=>({}),gridExtinction=null,allowUnavailableGridExtinction=false,emitter=null,solid=emitter?.solid,incident=null,opticalView:inspectionView=null,inspectionPaused=false,materialTransform=null,afterMaterialSubmit=null,materialSourceIsCurrent=null,residentVolume=null}){
  let materialRevision=materialHandoff.invalidate();
  if(!reactants)throw Error('Actual particle composition requires the current grid oxidizer texture');
  if(source.world||source.middle)throw Error('Carried-composition candidate currently requires a single Fine grid');
  const requested=opticalParticleSettings(settings),{width,height,pixels,step}=source;let s=requested;
  // Material diagnostics show every live carrier, including clear fuel/air,
  // without optical occlusion hiding the state being inspected.
  if(s.debugView>0)s={...s,depthMode:0,fillExtinction:0,extinctionView:0};
  const inspectNeighbors=showingSeedNeighbors(s,inspectionPaused);
  const comparingCohorts=cohortView!=='off';
  if(comparingCohorts||s.visiblePercent<100||s.phaseFilter>0||s.debugView===9||s.lockIntegrationView)s={...s,showRaymarch:false,fillExtinction:0,extinctionView:0};
  if(inspectNeighbors)s={...s,fillExtinction:0,extinctionView:0};
  if(inspectionView)s={...s,showRaymarch:false,fillExtinction:0,extinctionView:0,lockIntegrationView:true};
  const gridRequested=requested.fillExtinction>0||requested.extinctionView>0;let gridActive=gridRequested&&!comparingCohorts&&!inspectNeighbors&&s.visiblePercent===100&&s.debugView===0&&s.phaseFilter===0&&!s.lockIntegrationView,gridUnavailable=s.lockIntegrationView&&gridRequested?"Unlock the optical view to use the camera-aligned extinction assist":null;
  if(gridActive)try{validateParticleGridExtinction(gridExtinction,{viewProj:source.viewProj,dims});}catch(error){if(!allowUnavailableGridExtinction)throw error;gridUnavailable=error.message;gridActive=false;s={...s,fillExtinction:0,extinctionView:0};}
  const columns=s.populationWidth||Math.ceil(width/s.spacing),rows=s.populationHeight||Math.ceil(height/s.spacing),primarySlots=s.capacity||columns*rows;
  const slots=primarySlots+airSlots(s);
  const outputWidth=source.outputWidth??width,outputHeight=source.outputHeight??height;
  if(!Number.isSafeInteger(slots)||slots>0xffffffff)throw Error('Particle population exceeds u32 indexing');
  const targetWidth=Math.max(1,Math.ceil(outputWidth*s.targetScale)),targetHeight=Math.max(1,Math.ceil(outputHeight*s.targetScale));
  const plannedDepth=particleDepthLayout(s,{width:targetWidth,height:targetHeight,limit:device.limits});

  if(Math.max(targetWidth,targetHeight)>device.limits.maxTextureDimension2D)throw Error('Particle target exceeds device texture dimensions');
  if(slots*96>Math.min(device.limits.maxBufferSize,device.limits.maxStorageBufferBindingSize))throw Error(`Particle population requires ${slots*96} bytes; exceeds effective device binding capacity`);
  if(Math.ceil(slots/64)>device.limits.maxComputeWorkgroupsPerDimension)throw Error('Particle population exceeds effective device compute dispatch capacity');
  if(s.acquisitionMode===1&&Math.ceil((source.samples??pixels)/64)>device.limits.maxComputeWorkgroupsPerDimension)throw Error('Fresh particle observations exceed effective device compute dispatch capacity');
  const velocityPlan=particleFieldPlan(device.limits,{slots,dims,pitch:2/dims[0],...fieldSettings(s,dims),refineEmitter:s.exchangeRefineEmitter&&s.acquisitionMode===2?emitter:null});
  const nextKey=particlePoolIdentity(s,width,height,identity);
  const resetNeeded=key!==nextKey||lastStep===null||step<lastStep;const held=source.held===true;const requestedDt=resetNeeded?0:step-lastStep,dt=!held&&s.updateEnabled?requestedDt:0;
  smokeHandoff.validate({dims,settings:s,reset:resetNeeded});
  validateSmokeHandoffRoute(s,{retained:!!smokeHandoff.current&&!resetNeeded,inspectionView:!!inspectionView,cohort:comparingCohorts});
  validationContext={width,height,identity,dims};
  const emitterMode=s.acquisitionMode===2;
  const emitterPlan=emitterMode&&!held?emitterBirthDispatch(device,s,emitter,dims,step,requestedDt,source.backtrace):null;
  if(resetNeeded){lastStretch=null;lastLightStep=null;lastLightGeneration=null;lastLightAppearanceEdit=null;detailAdvectY=0;}
  if(dt>0&&s.transportEnabled)detailAdvectY+=dt*(source.reactionStepScale??1)*s.flow*.02;
  const refreshDue=requestedDt>0&&s.lightRefreshEvery>0&&(lastLightStep===null||step-lastLightStep>=s.lightRefreshEvery);
  const refreshAppearance=incident?.appearanceEdit!=null&&incident.appearanceEdit!==lastLightAppearanceEdit;
  // A deliberate lighting edit also relights stationary carriers in a held frame.
  const refreshThisDraw=!!incident&&(refreshAppearance||(!held&&refreshDue));
  const initializeAirLight=!!airSlots(s)&&dt>0&&!!solid&&!!incident&&!refreshThisDraw;
  const initializeBirthLight=(!!emitterPlan&&!!incident&&!refreshThisDraw)||initializeAirLight;
  if((refreshThisDraw||initializeBirthLight)&&!refreshModule){
   refreshModule=device.createShaderModule({code:REFRESH_COMPUTE,label:'same-carrier shared incident light'});
   const visibility=GPUShaderStage.COMPUTE,emptyLayout=device.createBindGroupLayout({entries:[]});
   refreshEmptyGroup=device.createBindGroup({layout:emptyLayout,entries:[]});
   refreshParticleLayout=device.createBindGroupLayout({entries:[
    {binding:0,visibility,buffer:{type:'storage'}},{binding:1,visibility,buffer:{type:'read-only-storage'}},
   ]});
   refreshIncidentLayout=device.createBindGroupLayout({entries:[
    {binding:0,visibility,texture:{sampleType:'unfilterable-float',viewDimension:'3d'}},
    {binding:1,visibility,buffer:{type:'read-only-storage'}},{binding:2,visibility,buffer:{type:'read-only-storage'}},
   ]});
   refreshLayout=device.createPipelineLayout({bindGroupLayouts:[refreshParticleLayout,emptyLayout,refreshIncidentLayout]});
  }
  if(!particles||particles.size!==slots*96){
   retire(particles?[particles,birthGenerations,slotStreamMeta]:[]);
   particles=device.createBuffer({label:'shared world optical material carriers',size:slots*96,usage:storage});
   birthGenerations=device.createBuffer({label:'optical material birth generations',size:slots*4,usage:storage});
   slotStreamMeta=device.createBuffer({label:'per-slot stream, soot-yield and generation metadata',size:slots*16,usage:storage});
   encoder.clearBuffer(slotStreamMeta);
  }
  const directTransfer=fusedResolve&&targetWidth===outputWidth&&targetHeight===outputHeight;
  const formats=directTransfer?['rgba16float']:['rgba16float','rgba32float'],textureBytes=targetWidth*targetHeight*(directTransfer?8:24);
  if(textures.length!==formats.length||textures[0].width!==targetWidth||textures[0].height!==targetHeight){retire(textures);textures=formats.map(f=>device.createTexture({size:[targetWidth,targetHeight],format:f,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING}));}
  prepareVelocity(encoder,velocityPlan.velocityBytes,slots,resetNeeded);
  if(resetNeeded){materialRevision=materialHandoff.reset();exchange.reset();ambient.reset();encoder.clearBuffer(particles);encoder.clearBuffer(birthGenerations);encoder.clearBuffer(slotStreamMeta);encoder.clearBuffer(pool);frame=0;}frame++;lastStep=step;key=nextKey;
  if(resetNeeded)opticalView.reset();
  const opticalFrame=opticalView.select({viewProj:source.viewProj,inverse:invViewProj,size:[targetWidth,targetHeight]},s.lockIntegrationView,inspectionView?{...inspectionView,size:[targetWidth,targetHeight]}:null);
  const data=new ArrayBuffer(liveOptionsBytes),f=new Float32Array(data),u=new Uint32Array(data);f.set(opticalFrame.viewProj);f.set(opticalFrame.inverse,16);f.set(source.viewProj,128);f.set([targetWidth,targetHeight,Number(opticalFrame.locked),s.visiblePercent/100],144);u.set([width,height,slots,frame],32);
  const floorWidth=s.acquisitionMode?(source.displayWidth??outputWidth):width,floorHeight=s.acquisitionMode?(source.displayHeight??outputHeight):height,displayScale=Math.min(targetWidth/floorWidth,targetHeight/floorHeight);
  // Reuse retired smoke and proxy-seed slots. support.yz = Z radius and final size,
  // seed.xy = proportional fitting and camera weight. No change to the buffer layout.
  f.set([dt,s.refresh,source.backtrace,s.smokeLife],36);f.set([s.burnTime,s.cooling,s.heatRelease,s.sootYield],40);f.set([s.radius,s.stretch,columns,rows],44);f.set([s.flow,s.rise,s.drag,s.expansion],48);f.set([...dims,source.reactionStepScale??1],52);f.set([s.gain,s.opacity,s.maxAge,depthZeroToOne?1:0],56);f.set([...opticalFrame.size,s.flowAlignment,s.pixelFloor*Math.min(targetWidth/floorWidth,targetHeight/floorHeight)],60);f.set([s.supportFloor,s.thicknessRadius,s.particleScale,s.projection],64);u.set([s.acquisitionMode,source.samples??pixels,outputWidth,outputHeight],68);f.set([s.scatteredGain,s.scatteredLife,material.sharedIncidentEnabled===false?0:1,Number(material.captureDistributedScatter===true)],72);f.set([Number(s.fitShape),emitterMode?s.emitterDepthScale:1,s.renewalDiagnostics?1:0,0],76);f.set([s.fillExtinction,s.extinctionSlack,s.extinctionView,0],80);
  f.set([model.oxidizerRequirement,s.heatRelease,...model.ignitionBand],84);f.set([material.density??1,material.extinction??2,material.albedo??.35,material.smokeVisible??1],88);f.set([material.kelvinPerHeat??1600,material.thermalGain??1,material.cleanGain??.08,model.appearanceBurnReference??.01],92);f.set([s.lifeFuel,s.lifeHeat,s.lifeSmoke,s.lifeQuiet],96);f.set([s.stateLife,s.lifeFade,material.sootReference??1,s.debugView],100);f.set([s.profileMode?s.emissionFalloff:1,s.emissionEdgeSoftness,particleKernelNormalization(s.profileMode?s.emissionFalloff:1,s.emissionEdgeSoftness),0],104);f.set([s.profileMode?s.extinctionFalloff:1,s.extinctionEdgeSoftness,particleKernelNormalization(s.profileMode?s.extinctionFalloff:1,s.extinctionEdgeSoftness),s.profileMode],108);f.set([material.sootBurnoutRate??0,material.sootBurnoutKelvin??1300,Math.min(targetWidth/floorWidth,targetHeight/floorHeight)/5,0],112);f.set([Number(s.reactionEnabled),Number(s.transportEnabled),s.maxFootprint>0?s.maxFootprint/5*Math.min(targetWidth/floorWidth,targetHeight/floorHeight):0,s.opticalCutoff],116);f.set([s.largeSupportFade,requestedDt,Number(s.birthsEnabled&&s.acquisitionEnabled&&(source.samples??pixels)>0),0],120);
  const advancing=s.updateEnabled&&dt>0,birthsThisDraw=!held&&!emitterMode&&s.birthsEnabled&&s.acquisitionEnabled&&(source.samples??pixels)>0&&(requestedDt>0||frame===1),updatePass=advancing||(!s.acquisitionMode&&birthsThisDraw);
  const shutterRequested=s.shutterSteps>0||s.shutterFraction<1;
  const shutterActive=shutterRequested&&s.showParticles&&!s.debugView&&!s.extinctionView&&!s.lockIntegrationView&&!inspectionView&&!s.showSeedNeighbors&&cohortView==='off'&&!s.detailStrength&&s.depthMode!==2;
  const shutterBuffer=history.prepare(encoder,shutterActive,slots,resetNeeded,advancing);
  const shutterSlots=Math.max(1,Math.round(s.shutterFraction*slots));
  const cutoffMicro=shutterActive&&s.shutterSteps>0?s.shutterCutoffMicro:0;
  if(shutterActive){const controls=new Float32Array([s.shutterSteps,s.shutterFraction,s.shutterWidths,0,s.shutterStyle,s.shutterCore,s.shutterHalo,s.shutterHead,s.shutterTaper,cutoffMicro*1e-6,s.shutterFadeMicro*1e-6,0]);new Uint32Array(controls.buffer)[3]=shutterSlots;device.queue.writeBuffer(shutterParams,0,controls);}
  statisticsResources={source,fine};
  // A cold site past its unmixed limit must leave before it can donate
  // oxygen or pick up fuel, including advances with the emitter offline.
  ambient.prepare(encoder,{s,stepping:!held&&requestedDt>0,particles,options,cellCount:velocityPlan.cellCount,profileWrites});
  if(!stagedAcquisition||stagedAcquisition.key!==key||stagedAcquisition.step!==step)exchangeState=exchange.encode(encoder,{particles,velocities,slots,dims,pitch:2/dims[0],stepDelta:(held?0:requestedDt)*(source.reactionStepScale??1),step,frame,...fieldSettings(s,dims),mixFuelReference:!!airSlots(s),peerGenerations:s.reactingFadeStrength>0?birthGenerations:null,burnReference:model.appearanceBurnReference,peerBurnScale:s.reactingFadePeerBurn,refineEmitter:s.exchangeRefineEmitter&&emitterMode?emitter:null,requireGrouping:false,profileWrites});
  stagedAcquisition=null;
  // Paint current anchors against the resident bins, even during held edits.
  // The host chooses bin counts before the shader pitch rounds to f32.
  const grouping=exchangeState?.residentGrouping;
  f[107]=grouping?.spacing??0;
  if(grouping)u.set(grouping.cellDims,172);
  // A Z curve can expose roll later on an initially circular section.
  // Carry the frame through its neutral intervals as well as its bends.
  const shapedZ=s.coverage.thickness.some(([,multiplier])=>multiplier!==1);
  u[175]=Number(s.projection!==0&&(f[44]!==f[65]||shapedZ||s.detailStrength>0));
  const fieldPatch=exchangeState?.field?.patch;
  if(fieldPatch){f.set([...fieldPatch.start,fieldPatch.subdivisions],148);u.set([...fieldPatch.nodeDims,fieldPatch.nodeCount],152);f.set(fieldPatch.coreLo,156);f.set(fieldPatch.coreHi,160);}
  f.set([...(exchangeState?.field?.nodeDims??[0,0,0]),Number(exchangeState?.field?.valid??false)],124);f[123]=exchangeState?.field?.spacing??0;
  u[169]=Number(!!velocities);f[170]=s.velocityDecay;f[171]=s.velocityMemory;
  f.set([s.reactingFadeStart,s.reactingFadeFull,s.reactingFadeStrength,s.reactingFadeWeakBurn],164);u[168]=Number(s.reactingFadeAfterglow);f[79]=s.phaseBurnThreshold;f[83]=s.phaseFilter;f[115]=s.phaseGlowThreshold;
  device.queue.writeBuffer(options,0,data);
  const curveKey=JSON.stringify(s.coverage);
  if(curveKey!==coverageKey){
   const data=coverageBufferData(s.coverage),bytes=data.byteLength;
   if(bytes>device.limits.maxStorageBufferBindingSize||bytes>device.limits.maxBufferSize)throw Error('Coverage curve exceeds the device storage limit');
   if(!coverageBuffer||coverageBuffer.size<bytes){
    if(coverageBuffer)retire([coverageBuffer]);
    coverageBuffer=device.createBuffer({label:'particle coverage curves',size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   }
   device.queue.writeBuffer(coverageBuffer,0,data);coverageKey=curveKey;
  }
  const smokeState=smokeHandoff.encode(encoder,{particles,generations:birthGenerations,options,fine,coverageBuffer,slots,dims,settings:s,dt:dt*(source.reactionStepScale??1),flowStep:s.transportEnabled?dt*source.backtrace*s.flow:0,staggered:source.staggered===true,reset:resetNeeded,profileWrites});
  if(emitterMode)followState={effective:'off',reason:'carriers-born-from-emitter'};else if(!s.groupingEnabled)followState={effective:"off",reason:"grouping-disabled"};else if(!s.acquisitionMode||s.followFraction<=0||!(source.samples>0))followState={effective:"off",reason:"no-tracking-acquisition-this-step"};
  if(resetNeeded||!held&&requestedDt>0||frame===1){encoder.clearBuffer(pool,4,20);lastRenewal={frame,step,stepDelta:dt,reactionDelta:dt*(source.reactionStepScale??1),tracked:s.renewalDiagnostics};}
  if(shutterActive&&advancing)history.capture(encoder,particles,birthGenerations,options,OPTIONS+PARTICLE_STATE_WGSL+PARTICLE_MATERIAL_WGSL,slots,profileWrites);
  // Claim after the current reduction and before advection. New parcels
  // first exchange on the next reduction, just like new emitter material.
  const air=ambient.encode(encoder,{s,step,advancing,exchange:exchangeState,particles,options,source:source.uniform,
   fine,reactants,solid,profileWrites,generations:birthGenerations,velocities:velocities??unusedVelocity});
  if(updatePass){const c=encoder.beginComputePass({label:'particle carried reaction, survival and native grid flow',...profileWrites('update')});c.setPipeline(compute);c.setBindGroup(0,device.createBindGroup({layout:compute.getBindGroupLayout(0),entries:[... [particles,source.buffer,fine,source.uniform,options,pool].map((buffer,binding)=>({binding,resource:{buffer}})),{binding:7,resource:reactants.createView()},{binding:8,resource:{buffer:thermal}},{binding:16,resource:{buffer:birthGenerations}},{binding:17,resource:{buffer:velocities??unusedVelocity}},{binding:18,resource:{buffer:slotStreamMeta}}]}));c.dispatchWorkgroups(Math.ceil(slots/64));c.end();}
  const stretchInputs={flow:s.flow,backtrace:source.backtrace,referenceStepScale:source.reactionStepScale??1};
  if(advancing){
   lastStretch=s.debugView===9&&s.transportEnabled&&s.flow>0
    ?{fieldStep:step,fromStep:step-dt,...stretchInputs}:null;
  }
  const stretch=s.debugView!==9?null:!lastStretch?{status:'unmeasured'}
   :{...lastStretch,status:step===lastStretch.fieldStep&&s.updateEnabled&&s.transportEnabled&&
    Object.keys(stretchInputs).every(k=>stretchInputs[k]===lastStretch[k])?'latest-update':'held'};
  if(s.acquisitionMode&&birthsThisDraw){const p=encoder.beginComputePass({label:'particle fresh observations to rotating pool',...profileWrites('births')});p.setPipeline(acquire);p.setBindGroup(0,device.createBindGroup({layout:acquire.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:particles}},{binding:1,resource:{buffer:source.buffer}},{binding:2,resource:{buffer:fine}},{binding:3,resource:{buffer:source.uniform}},{binding:4,resource:{buffer:options}},{binding:5,resource:{buffer:pool}},{binding:7,resource:reactants.createView()},{binding:16,resource:{buffer:birthGenerations}}]}));p.dispatchWorkgroups(Math.ceil((source.samples??pixels)/64));p.setPipeline(finishBirths);p.setBindGroup(0,device.createBindGroup({layout:finishBirths.getBindGroupLayout(0),entries:[{binding:4,resource:{buffer:options}},{binding:5,resource:{buffer:pool}}]}));p.dispatchWorkgroups(1);p.end();}
  if(!emitterMode&&(emitterCdf||emitterFree)){retire([emitterCdf,emitterFree].filter(Boolean));emitterCdf=null;emitterFree=null;}
  if(emitterPlan){
   prepareEmitterGpu(emitterPlan,primarySlots);encoder.clearBuffer(emitterFree,0,4);
   const p=encoder.beginComputePass({label:'admitted emitter supply to free carrier slots',...profileWrites('births')});
   const buf=buffer=>({buffer}),entries={
    0:buf(particles),2:buf(fine),3:buf(source.uniform),4:buf(options),5:buf(pool),7:reactants.createView(),8:buf(thermal),
    9:buf(emitterOptions),10:buf(emitterCdf),11:buf(emitterFree),12:emitter.aperture.createView(),13:emitter.noise.createView(),
    14:emitter.solid.createView(),15:emitter.collection.createView({dimension:'2d-array'}),16:buf(birthGenerations),17:buf(velocities??unusedVelocity),
   };
   for(const [name,bindings,groups] of [
    ['measureEmitter',[9,10,12,13,14,15],1],
    ['findFreeEmitterSlots',[0,11],Math.ceil(primarySlots/64)],
    ['birthFromEmitter',[0,2,3,4,5,7,8,9,10,11,16,17],Math.ceil(Math.min(emitterPlan.count,primarySlots)/64)],
   ]){
    const pipeline=emitterPipelines[name];p.setPipeline(pipeline);p.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:bindings.map(binding=>({binding,resource:entries[binding]}))}));p.dispatchWorkgroups(groups);
   }
   p.end();
  }
  const nozzleReceipt=nozzles.active?nozzles.encode(encoder,{primarySlots,step,dt:held?0:requestedDt,birthsEnabled:s.birthsEnabled,dims,nozzleBlend:s.nozzleBlend??1,particles,fine,sourceUniform:source.uniform,options,pool,reactants,thermal,birthGenerations,velocities:velocities??unusedVelocity,slotStreamMeta,profileWrites}):null;
  if(!s.lampEnabled&&(refreshThisDraw||initializeBirthLight)){
   const p=encoder.beginComputePass({label:initializeBirthLight?'initialize newborn light':'refresh carrier incident illumination',...profileWrites('lightRefresh')});
   const light=device.createBindGroup({layout:refreshIncidentLayout,entries:[
    {binding:0,resource:incident.texture.createView()},{binding:1,resource:{buffer:incident.masks}},{binding:2,resource:{buffer:incident.planes}},
   ]});
   function relight(list,count,start=0){
    const key=list?start:-1;
    if(!refreshPipelines.has(key))refreshPipelines.set(key,device.createComputePipeline({label:'current incident field at retained carrier positions',layout:refreshLayout,compute:{module:refreshModule,entryPoint:'refreshIncident',constants:{NEWBORNS_ONLY:!!list,LIST_START:start}}}));
    p.setPipeline(refreshPipelines.get(key));
    p.setBindGroup(0,device.createBindGroup({layout:refreshParticleLayout,entries:[
     {binding:0,resource:{buffer:particles}},{binding:1,resource:{buffer:list??emptyField}},
    ]}));p.setBindGroup(1,refreshEmptyGroup);p.setBindGroup(2,light);p.dispatchWorkgroups(Math.ceil(count/64));
   }
   if(refreshThisDraw)relight(null,slots);
   else{
    if(emitterPlan)relight(emitterFree,Math.min(emitterPlan.count,primarySlots));
    // The air allocation has [free, eligible, placed, ...slot IDs].
    if(initializeAirLight&&air.reason==='sampling')relight(ambient.counters,air.slots,2);
   }
   p.end();
   if(refreshThisDraw){lastLightStep=step;lastLightGeneration=incident.generation;lastLightAppearanceEdit=incident.appearanceEdit??null;}
  }
  if(resetNeeded||!held&&requestedDt>0)exchange.invalidate();
  if(!gridActive)gridField?.dispose();
  const assistEntries=()=>[{binding:2,resource:gridField.base.createView()},{binding:3,resource:{buffer:options}}];
  if(!s.depthMode&&depthField){depthField.dispose();depthField=null;}depthPlan=depthField?.layout??null;
  const emitterScratchBytes=(emitterOptions?.size??0)+(emitterCdf?.size??0)+(emitterFree?.size??0);
  const lightState={effective:material.sharedIncidentOff===true?'disabled-by-lighting-switch':material.sharedIncidentEnabled===false?'awaiting-compatible-light-field':!incident&&(emitterMode||s.lightRefreshEvery>0)?'unavailable':s.lightRefreshEvery===0?'frozen':'prepared-distributed-field',
   refreshed:refreshThisDraw,initializesNewborns:initializeBirthLight||refreshThisDraw&&!!emitterPlan,lastStep:lastLightStep,generation:lastLightGeneration,appearanceEdit:lastLightAppearanceEdit};
  const materialStamp=afterMaterialSubmit||materialHandoff.epoch!==undefined?particleLightMaterialStamp(s,material):undefined;
  const materialDomain={origin:[-1,-1,-1],pitch:2/dims[0],dims:[...dims],worldFromFine:materialTransform};
  const volumeSettings=residentVolume?.settings;
  let volumeState={requested:volumeSettings?.mode??'off',effective:'off'},activeLightView=sliceView;
  if(!volumeSettings||volumeSettings.mode==='off'){if(residentOwner||installedVolume)clearVolume();}
  else if(!materialTransform||!afterMaterialSubmit||!s.showParticles||s.debugView!==0){
   volumeView.set(null);installedVolume=null;
   volumeState={...volumeState,reason:'Whole-volume history requires the native optical particle view'};
  }else{
   try{
    const epoch=materialHandoff.reserveEpoch(),domain=materialDomain;
    const fieldKey=JSON.stringify([epoch,materialStamp,domain.dims,materialTransform,residentVolume.revision,volumeSettings.width,volumeSettings.stride,volumeSettings.gain,volumeSettings.attenuation,volumeSettings.extinctionGridWidth]);
    if(!residentOwner||residentKey!==fieldKey){clearVolume();residentOwner=residentVolume.create(device,volumeSettings,dims);residentKey=fieldKey;}
    const field=residentOwner.encode(encoder,{particles,slots,options,fine,sourceOptions:source.uniform,domain,candidateIndex,identity:{epoch,step,frame,materialStamp}},{refreshEvery:volumeSettings.refreshEvery,cullFresh:volumeSettings.cullFresh,profileWrites});
    const next=field.views[volumeSettings.mode],includeIntrinsic=volumeSettings.presentation==='flame';
    if(installedVolume?.next!==next||installedVolume.includeIntrinsic!==includeIntrinsic){
     volumeView.set({...next,includeIntrinsic});installedVolume={next,includeIntrinsic};
    }
    activeLightView=volumeView;
    volumeState={requested:volumeSettings.mode,effective:field.route,identity:field.identity,settings:{...volumeSettings},coverage:particleMaterialCoverage(s.acquisitionMode),solidVisibility:'not-sampled',work:field.work};
   }catch(e){clearVolume();volumeState={...volumeState,reason:String(e.message??e)};}
  }
  const sliceViewRoute=activeLightView.route(materialHandoff.epoch,step,materialStamp),sliceViewActive=sliceViewRoute!=='off';
  const lampDirty=resetNeeded||updatePass||birthsThisDraw||!!emitterPlan||(nozzleReceipt?.mutated===true)||(dt>0)||(air.reason==='sampling');
  const lampCacheKey=s.lampEnabled&&s.showParticles&&s.debugView===0&&!sliceViewActive?JSON.stringify([step,particleLightMaterialStamp(s,material),coverageKey,s.acquisitionMode,Math.fround(s.opacity),Math.fround(s.maxAge),s.projection,Math.fround(s.emitterDepthScale),Math.fround(material.kelvinPerHeat??1600),Math.fround(material.thermalGain??1),dims,slots,primarySlots,smokeState?.count??0,smokeState?.shape??null,u[175],f[104],f[105],f[106],f[111],f[108],f[109],f[110],s.lampGridWidth,s.lampTransport,s.lampSubdivision,s.lampBlocksPerLevel,s.lampOrders,Math.fround(s.lampDomainScale),Math.fround(s.scatteredGain)]):null;
  const lampReceipt=lampCacheKey?lamp.encode(encoder,{particles,options,coverageBuffer,slots,airStart:primarySlots,dims,settings:s,kernelE:[f[104],f[105],f[106],f[111]],kernelT:[f[108],f[109],f[110],f[111]],carryFrame:u[175],smokeState,cacheKey:lampDirty?null:lampCacheKey,nextCacheKey:lampCacheKey,profileWrites}):lamp.markInactive(!s.lampEnabled?'off':sliceViewActive?'selected-volume-or-beam':'hidden-or-diagnostic');
  const {particleBuffer:lampParticleBuffer,smokeBuffer:lampSmokeBuffer,...lampInfo}=lampReceipt;
  const packet=s.showParticles&&s.debugView===0&&!sliceViewActive&&!lampParticleBuffer?packetIncident.encode(encoder,{identity:materialHandoff.epoch,step,materialStamp,particles,slots}):
   {effective:'legacy-light',reason:lampParticleBuffer?'lamp-world-optical-integrator':sliceViewActive?'selected-volume-or-beam':'hidden-or-diagnostic'};
  const {buffer:packetBuffer,...packetReceipt}=packet;
  const sliceIntrinsic=sliceViewRoute==='resident-volume-flame';
  const trailDrawActive=shutterActive&&(!activeLightView.entries(materialHandoff.epoch,step,materialStamp).length||sliceIntrinsic);
  if(sliceViewActive)s={...s,showRaymarch:false};
  let displayKeys=birthGenerations;
  if(neighborhood&&(!inspectionPaused||resetNeeded||updatePass||birthsThisDraw||emitterPlan))clearNeighborhood();
  if(inspectNeighbors){
   neighborhood??=createSeedNeighborhood(device,OPTIONS+PARTICLE_SEED_SELECTION_WGSL,retire);
   const radius=s.seedRadiusCells*2/dims[0];
   const selectionKey=JSON.stringify([step,radius,s.visiblePercent,s.phaseFilter,s.phaseBurnThreshold,s.phaseGlowThreshold,model.appearanceBurnReference]);
   displayKeys=neighborhood.encode(encoder,{particles,generations:birthGenerations,options,slots,radius,key:selectionKey});
  }
  let cohortFilter=0;
  if(cohortView!=='off'){
   liveCohort??=createLiveParticleCohort(device,retire);
   const epoch=materialHandoff.reserveEpoch();
   const encoded=liveCohort.encode(encoder,{material:{
    particles,birthGenerations,options,slots,domain:materialDomain,candidateIndex,
    identity:{epoch,step,frame,materialStamp},
   },pick:cohortPick,step,radiusCells:s.cohortRadiusCells,profileWrites,afterSubmit:afterMaterialSubmit});
   cohortMask=encoded.mask;
   cohortPick=null;
   displayKeys=cohortMask??emptyField;
   cohortFilter=cohortView==='original'?1:2;
   device.queue.writeBuffer(cohortFootprintBuffer,0,new Float32Array([s.cohortFootprintScale]));
  }
  const neighborhoodBytes=neighborhood?.bytes??0;
  const detailActive=s.showParticles&&s.debugView===0&&s.detailStrength>0;
  if(detailActive)detailResources.update(s,detailAdvectY);
  const detailBytes=detailResources.bytes;
  // The ordinary grid underlay is independent. Extinction assist, detail
  // burial and even a retained smoke grid still sample the raw prefix.
  const precomputed=s.showParticles&&s.precomputeVisibility&&s.depthMode===1&&!gridActive&&!detailActive&&!smokeState;
  const overdrawEligible=s.showParticles&&s.debugView===0;
  const thinningActive=overdrawEligible&&!inspectNeighbors&&cohortFilter===0&&s.overdrawTargetPx>0&&s.overdrawThinStrength>0;
  const tightActive=overdrawEligible&&s.tightSupportCutoff>0;
  const overdrawActive=thinningActive||tightActive;
  const fadeActive=s.reactingFadeStrength>0&&!!exchangeState?.peerSupport&&!s.debugView&&!inspectNeighbors&&cohortFilter===0;
  const useBirthGenerations=detailActive||thinningActive;
  const overdrawExposureScale=particleOverdrawExposureScale(cameraValues);
  const overdrawBypassReason=s.debugView>0?'debug-view':inspectNeighbors?'seed-neighbors':cohortFilter!==0?'live-cohort':null;
  if(overdrawActive)overdrawResources.update(s,displayScale,detailActive,overdrawExposureScale);
  const overdrawBytes=overdrawResources.bytes;
  const compactActive=s.autoCull&&!inspectNeighbors&&cohortFilter===0;
  if(!compactActive)drawList.dispose();if(!smokeState)smokeRenderer.dispose();
  let drawState=null;
  const velocity={enabled:!!velocities,aperture:emitterMode&&s.apertureBirth,bytes:velocities?.size??0,sharingFraction:exchangeState?.velocityFraction??0,advancing:!!velocities&&advancing&&s.transportEnabled};
  const readState=()=>({lamp:lampInfo,nozzles:nozzleReceipt,velocity,air,reactingFade:{peerWeightPending:fadeActive&&exchangeState.measuredPeerBurnScale!==s.reactingFadePeerBurn,status:s.reactingFadeStrength===0?'off':fadeActive?'active':exchangeState?.peerSupport?'inspection-bypass':'waiting-for-exchange'},neighborhoodBytes,seedNeighborhood:inspectNeighbors?'paused-gather':'off',lightSliceView:sliceViewRoute,residentVolume:volumeState,packetIncident:packetReceipt,materialHeld:held,opticalView:{locked:opticalFrame.locked,manual:!!opticalFrame.manual,viewProj:[...opticalFrame.viewProj],size:[...opticalFrame.size],solidClipping:opticalFrame.locked?'viewing-camera-only':'viewing-and-optical-camera'},stretch,lightRefresh:lightState,emitter:emitterMode?{effective:emitter?'admitted-immersed-source':'unavailable',reason:emitter?null:source.emitterUnavailable??'no-admitted-immersed-source',birthStep:emitterPlan?.sourceStep??null,birthsRequested:emitterPlan?.count??0,uncapturedSteps:Math.max(0,requestedDt-(emitterPlan?1:0)),light:lightState,scratchBytes:emitterScratchBytes}:null,requested:true,effective:'world-optical-particles',width,height,slots,spacing:s.spacing,populationSize:s.capacity?[slots,1]:[columns,rows],sourcePixels:pixels,targetSize:[targetWidth,targetHeight],bytes:(lampInfo.bytes??0)+(shutterBuffer?.size??0)+neighborhoodBytes+detailBytes+overdrawBytes+(smokeState?.bytes??0)+smokeRenderer.bytes+drawList.bytes+emitterScratchBytes+air.bytes+particles.size+birthGenerations.size+slotStreamMeta.size+textureBytes+(depthPlan?.bytes??0)+(quadIndices?.size??0)+(exchangeState?.bytes??0)+options.size+thermal.size+camera.size+pool.size+emptyField.size+(coverageBuffer?.size??0),sourceBytes:source.buffer.size,totalBytes:(lampInfo.bytes??0)+(shutterBuffer?.size??0)+neighborhoodBytes+detailBytes+overdrawBytes+(smokeState?.bytes??0)+smokeRenderer.bytes+drawList.bytes+emitterScratchBytes+air.bytes+particles.size+birthGenerations.size+slotStreamMeta.size+textureBytes+source.buffer.size+(depthPlan?.bytes??0)+(quadIndices?.size??0)+(exchangeState?.bytes??0)+options.size+thermal.size+camera.size+pool.size+emptyField.size+(coverageBuffer?.size??0),memoryScope:"current pool, targets, grouping and uniforms; excludes in-flight retired resources and external fields",frames:frame,step,stepDelta:dt,requestedStepDelta:requestedDt,reactionStepDelta:dt*(source.reactionStepScale??1),renewal:lastRenewal?{...lastRenewal}:null,settings:requested,effectiveDepthMode:s.depthMode,
   smokeHandoff:smokeState?{effective:'persistent-particle-origin-smoke',shape:smokeState.shape,bytes:smokeState.bytes,transferring:smokeState.transferring,measure:smokeState.measure,advection:smokeState.advection,lighting:lampSmokeBuffer?'lamp-world-optical-integrator':incident?'current-shared-incident':'unavailable-dark'}:null,
   shutter:{active:trailDrawActive,cutoffMicro:trailDrawActive?cutoffMicro:0,historyActive:shutterActive,requested:shutterRequested,reason:shutterRequested&&!shutterActive?'Use the ordinary particle camera, detail off, and depth off or mixed-slab.':null,submittedSlots:trailDrawActive?shutterSlots:0,submittedLegInstances:trailDrawActive?2*shutterSlots:0,bytes:shutterBuffer?.size??0},
   detail:{effective:detailActive?'active':'off',strength:s.detailStrength,space:s.detailSpace,taps:s.detailTaps,scale:s.detailScale,coreShift:s.detailCoreShift,smokeCarve:s.detailSmokeCarve,burialFade:s.detailBurialFade,bytes:detailBytes},
   overdraw:{effective:overdrawActive?'active':'off',thinning:thinningActive?'active':'off',tightSupport:tightActive?'active':'off',targetPx:s.overdrawTargetPx,thinStrength:s.overdrawThinStrength,minKeep:s.overdrawMinKeep,maxTau:s.overdrawMaxTau,tightSupportCutoff:s.tightSupportCutoff,exposureScale:overdrawExposureScale,bypassReason:overdrawBypassReason,bytes:overdrawBytes},
   presentation:s.carrierView===2?(smokeState?'smoke-arrivals':'no-smoke-grid'):s.carrierView?'carried-heat':directTransfer?'direct-optical-transfer':'resolved-image',resolvePass:!directTransfer,geometry:indexedQuads?'indexed-quad':'expanded-quad',geometryBytes:quadIndices?.size??0,uniqueVertexReferences:indexedQuads?4:6,outputSize:[outputWidth,outputHeight],freshSamples:source.samples??pixels,work:{updateSlots:advancing?slots:0,updatePassSlots:updatePass?slots:0,reactionEnabled:advancing&&s.reactionEnabled,transportEnabled:advancing&&s.transportEnabled,birthCapacityPerFrame:birthsThisDraw?Math.min(source.samples??pixels,slots):0,drawInstances:s.showParticles?(compactActive?null:slots+(trailDrawActive?2*shutterSlots:0)):0,sourceInstances:s.showParticles?(compactActive?null:slots):0,depthInstances:s.showParticles&&s.depthMode?(compactActive?null:slots):0,trailInstances:trailDrawActive?2*shutterSlots:0,historyUpdateSlots:shutterActive&&advancing?slots:0,drawSubmission:compactActive?'gpu-indirect-live-slots':'capacity-wide',particlePixels:s.showParticles?targetWidth*targetHeight:0,exchange:exchangeState?.work,maxFootprint:s.maxFootprint,profileMode:s.profileMode,opticalCutoff:s.opticalCutoff},follow:followState,collection:s.acquisitionMode?'rotating world-space pool':'camera-stratified slots',screenSupportUnits:s.acquisitionMode?'display pixels':'source pixels',drawn:s.showParticles,raymarchVisible:s.showRaymarch,recordFloats:24,shapeEncoding:'shape.x birth pitch, shape.yz octahedral flow or packed direction and unwrapped roll in radians when shape.y > 1, shape.w optical interval',footprintTransfer:emitterMode?'emitter optical weight retained at footprint ceiling':'ray observation footprint',
   clipDepth:depthZeroToOne?'zero-to-one':'minus-one-to-one',source:'native optical observation plus actual interpolated Fine fuel/heat/soot/oxidizer',flow:velocities?'sampled flow plus carried slip and thermal rise':'current sampled Fine velocity plus authored heat-driven residual',reaction:'carried reactants; stoichiometric burn, thermal release, cooling and soot retirement',exchange:exchangeState?{bytes:exchangeState.bytes,cellDims:exchangeState.cellDims,cellCount:exchangeState.cellCount,planned:exchangeState.planned,residentGrouping:exchangeState.residentGrouping,fraction:exchangeState.effectiveFraction,fractions:exchangeState.fractions,grouping:exchangeState.grouping,mixing:exchangeState.mixing,field:exchangeState.field?{wholeSheet:exchangeState.field.wholeSheet,patch:exchangeState.field.patch,valid:exchangeState.field.valid,step:exchangeState.lastFieldStep,nodeDims:exchangeState.field.nodeDims,nodeCount:exchangeState.field.nodeCount,spacing:exchangeState.field.spacing,bytes:exchangeState.field.bytes}:null,work:exchangeState.work,counts:'pending explicit readback'}:null,lifetime:'state-weighted representation clock; independent advanced maximum age',view:s.debugView===9?'fine-flow-stretch':s.debugView?'carried-material-diagnostic':'optical' ,gridAssist:{requested:gridRequested,effective:gridActive?'current-single-grid-extinction':gridUnavailable?'unavailable':'off',reason:gridUnavailable,strength:requested.fillExtinction,effectiveStrength:s.fillExtinction,slack:s.extinctionSlack,view:requested.extinctionView,frame:gridActive?gridExtinction.frame:null,generation:gridActive?gridExtinction.generation:null,dimensions:gridActive?gridExtinction.dimensions:null,coefficientSampling:gridActive?'prepared cell coefficients, exact cell traversal':'none'},depthField:depthPlan?{...depthPlan,precomputed,mode:s.depthMode===1?'uniform-slice-mixture':'fractional-source-depth',range:'GPU retained positive camera-depth min/max',support:'one billboard center slice; piecewise-constant XY',cost:'bounds + one deposition + prefix + source raster'}:null,composition:s.depthMode?'depth-sliced particle extinction; ordered slices':'additive optical moments; approximate mixed-depth attenuation',generatedSmoke:'actual carried soot, updated by reaction and exchange; total visibility controlled by extinction gain',reset:resetNeeded});
  if(afterMaterialSubmit&&materialTransform){
   const snapshot={step,frame,slots,dims:[...dims],transform:{scale:materialTransform.scale,translate:[...materialTransform.translate]},particles,birthGenerations,options,fine,sourceOptions:source.uniform,acquisitionMode:s.acquisitionMode,materialStamp,isCurrent:materialSourceIsCurrent};
   afterMaterialSubmit(()=>materialHandoff.publish(snapshot,materialRevision));
  }
  if(!s.showParticles){if(!s.showRaymarch){const clear=encoder.beginRenderPass({label:'hidden particle display clear',...profileWrites('present'),colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:0}}]});clear.end();}if(retired.length){const old=retired.splice(0);queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(x=>x.destroy())));}info=readState();return info;}
  const ms=depth.sampleCount>1;
  const depthCode=(deposit,scatterWeight='weight',useThinOwn=false)=>s.depthMode?{declarations:`override PARTICLE_DEPTH_MODE:u32=${s.depthMode}u;${PARTICLE_DEPTH_RENDER_WGSL}${gridActive&&!deposit?PARTICLE_EXTINCTION_QUERY_WGSL:""}`,
   filter:deposit?`let ratio=vec2<f32>(particleDepth.size.xy)/u.raster.xy;
    detailLodRawMinorPx=max(detailLodRawMinorPx*min(ratio.x,ratio.y),0.5);
    if(any(ratio<vec2<f32>(1))){
     let ax=axis*major*ratio;let ay=vec2<f32>(-axis.y,axis.x)*minor*ratio;
     let a=ax.x*ax.x+ay.x*ay.x;let b=ax.y*ax.y+ay.y*ay.y;let c=ax.x*ax.y+ay.x*ay.y;
     let filtered=vec2<f32>(a,b)+vec2<f32>(1.0/12.0);let det=max(a*b-c*c,1e-20);let detFiltered=max(filtered.x*filtered.y-c*c,1e-20);
     footprintGain=sqrt(det/detFiltered);var theta=0.0;if(abs(c)+abs(a-b)>1e-20){theta=.5*atan2(2*c,a-b);}
     let faxis=vec2<f32>(cos(theta),sin(theta));let disc=sqrt((a-b)*(a-b)+4*c*c);let sig=sqrt(max(vec2<f32>(1e-20),(vec2<f32>(filtered.x+filtered.y)+vec2<f32>(disc,-disc))*.5));
     offset=(faxis*xy.x*sig.x+vec2<f32>(-faxis.y,faxis.x)*xy.y*sig.y)/ratio;
    }`:'',
   field:', @location(3) @interpolate(flat) depthInfo:vec2<f32>, @location(4) opticalUv:vec2<f32>',
   vertex:`out.depthInfo=particleDepthCoordinate(center);out.opticalUv=center.xy/center.w*vec2<f32>(.5,-.5)+.5;${deposit?`let tile=particleDepthTile(u32(out.depthInfo.x));let size=vec2<f32>(particleDepth.size.xy);let dims=vec2<f32>(f32(particleDepth.size.z)*size.x,f32((particleDepth.size.w+particleDepth.size.z-1u)/particleDepth.size.z)*size.y);let at=(center.xy/center.w*vec2<f32>(.5,-.5)+.5)*size+vec2<f32>(tile)*size;center=vec4<f32>((at/dims*vec2<f32>(2,-2)+vec2<f32>(-1,1))*center.w,center.zw);`:''}`,
   coords:deposit?'let local=v.clip.xy-vec2<f32>(particleDepthTile(u32(v.depthInfo.x))*particleDepth.size.xy);if(any(local<vec2<f32>(0))||any(local>=vec2<f32>(particleDepth.size.xy))){discard;}let sceneUv=local/vec2<f32>(particleDepth.size.xy);':'let sceneUv=v.clip.xy/u.viewRaster.xy;',
   output:deposit?(detailActive?'let baseTau=v.tau*weight;let du=particleDetailSample(v.detailUvw,v.detailStep,v.detailState,v.local,1.0);let wispTau=max(0.0,1.0+du*detailParams.controls.w);return vec4<f32>(min(baseTau*wispTau,65504.0),0,0,0);':'return vec4<f32>(min(v.tau*weight,65504.0),0,0,0);')
    :gridActive?(detailActive?`let baseTau=v.tau*weight;let pPrefix=particleAssistedPrefixSample(v.clip.xy,v.depthInfo);let burialKeep=particleDetailBurialKeep(pPrefix.x,v.light+v.scatter,v.tau,v.detailState.z);let du=particleDetailSample(v.detailUvw,v.detailStep,v.detailState,v.local,burialKeep);let wispTau=max(0.0,1.0+du*detailParams.controls.w);let modTau=baseTau*wispTau;let ownTau=${useThinOwn?'modTau*v.thinInvScale':'modTau'};let modLight=particleDetailEmission(v.light*lightWeight,du)+v.scatter*${scatterWeight}*wispTau;var visibility=particleDepthApplyOwn(pPrefix.x,pPrefix.y,v.depthInfo.y,modTau,ownTau);if(u.visibility.z>1.5){let bPrefix=particleDepthPrefixSample(v.opticalUv*u.raster.xy,v.depthInfo);visibility=max(0.0,particleDepthApplyOwn(bPrefix.x,bPrefix.y,v.depthInfo.y,modTau,ownTau)-visibility);}return vec4<f32>(modLight*visibility,modTau);`:useThinOwn?`let baseTau=v.tau*weight;let ownTau=baseTau*v.thinInvScale;let pPrefix=particleAssistedPrefixSample(v.clip.xy,v.depthInfo);var visibility=particleDepthApplyOwn(pPrefix.x,pPrefix.y,v.depthInfo.y,baseTau,ownTau);if(u.visibility.z>1.5){let bPrefix=particleDepthPrefixSample(v.opticalUv*u.raster.xy,v.depthInfo);visibility=max(0.0,particleDepthApplyOwn(bPrefix.x,bPrefix.y,v.depthInfo.y,baseTau,ownTau)-visibility);}return vec4<f32>((v.light*lightWeight+v.scatter*weight)*visibility,baseTau);`:'var visibility=particleAssistedWeight(v.clip.xy,v.depthInfo,v.tau*weight);if(u.visibility.z>1.5){visibility=max(0.0,particleDepthWeight(v.opticalUv*u.raster.xy,v.depthInfo,v.tau*weight)-visibility);}return vec4<f32>((v.light*lightWeight+v.scatter*weight)*visibility,v.tau*weight);')
    :(detailActive?`let baseTau=v.tau*weight;let pPrefix=particleDepthPrefixSample(v.opticalUv*u.raster.xy,v.depthInfo);let burialKeep=particleDetailBurialKeep(pPrefix.x,v.light+v.scatter,v.tau,v.detailState.z);let du=particleDetailSample(v.detailUvw,v.detailStep,v.detailState,v.local,burialKeep);let wispTau=max(0.0,1.0+du*detailParams.controls.w);let modTau=baseTau*wispTau;let ownTau=${useThinOwn?'modTau*v.thinInvScale':'modTau'};let modLight=particleDetailEmission(v.light*lightWeight,du)+v.scatter*${scatterWeight}*wispTau;let visibility=particleDepthApplyOwn(pPrefix.x,pPrefix.y,v.depthInfo.y,modTau,ownTau);return vec4<f32>(modLight*visibility,modTau);`:useThinOwn?'let baseTau=v.tau*weight;let pPrefix=particleDepthPrefixSample(v.opticalUv*u.raster.xy,v.depthInfo);return vec4<f32>((v.light*lightWeight+v.scatter*weight)*particleDepthApplyOwn(pPrefix.x,pPrefix.y,v.depthInfo.y,baseTau,baseTau*v.thinInvScale),baseTau);':'return vec4<f32>((v.light*lightWeight+v.scatter*weight)*particleDepthWeight(v.opticalUv*u.raster.xy,v.depthInfo,v.tau*weight),v.tau*weight);')}:
   {declarations:'',filter:'',field:'',vertex:'',coords:'let sceneUv=v.clip.xy/u.viewRaster.xy;',output:detailActive?`let baseTau=v.tau*weight;let du=particleDetailSample(v.detailUvw,v.detailStep,v.detailState,v.local,1.0);let wispTau=max(0.0,1.0+du*detailParams.controls.w);let modLight=particleDetailEmission(v.light*lightWeight,du)+v.scatter*${scatterWeight}*wispTau;return vec4<f32>(modLight,baseTau*wispTau);`:'return vec4<f32>(v.light*lightWeight+v.scatter*weight,v.tau*weight);'};
  if(compactActive)drawState=drawList.encode(encoder,{particles,count:slots,indexed:indexedQuads,profileWrites});
  function raster(deposit=false,trail=false){
   const sliceEntries=deposit?[]:activeLightView.entries(materialHandoff.epoch,step,materialStamp),useSlice=sliceEntries.length>0,useLamp=!deposit&&!trail&&!!lampParticleBuffer&&!useSlice,usePacket=!deposit&&!trail&&!!packetBuffer&&!useSlice&&!useLamp;
   const useThinOwn=thinningActive&&!deposit&&s.depthMode===2;
   const useOverdraw=thinningActive||(tightActive&&!trail);
   const lookup=precomputed&&!deposit;
   const key=`lookup=${lookup}:${inspectNeighbors}:${ms}:${s.depthMode}:${deposit}:${gridActive&&!deposit}:${s.debugView===8}:${useLamp}:${usePacket}:${useSlice}:${sliceViewActive}:${sliceIntrinsic}:cohort=${cohortFilter}:detail=${detailActive}:thin=${thinningActive}:tight=${tightActive}:reactingFade=${fadeActive}:compact=${compactActive&&!trail}:shutter=${shutterActive}:${trail}`;let rp=render.get(key);
   if(!rp){const scatterWeight=useLamp||usePacket||useSlice?'weight':'lightWeight';const dc=depthCode(deposit,scatterWeight,useThinOwn);const smokeOnly=shutterActive&&!deposit&&!trail;
    const thinEmitExpr=trail?'max(particleMaterialIntrinsic(p,u),shutterHistoryPeak(history[i],displayKeys[i],p.anchor.w)*u.gain.x)*shutterGain*u.kernelE.z':shutterActive&&!sliceViewActive?(useLamp?'(particleMaterialIntrinsic(p,u)*thinWeightScale*u.kernelE.z+incidentScatter*u.kernelT.z)':usePacket?'(packetIntrinsic(p,u)+packetScatter(p,u,currentPacketLight[i].xyz))*thinWeightScale*u.kernelE.z':'(particleMaterialIntrinsic(p,u)+particleMaterialScatter(p,u))*thinWeightScale*u.kernelE.z'):!sliceViewActive
     ?`optical.xyz*u.kernelE.z+incidentScatter*${useLamp||usePacket?'u.kernelT.z':'u.kernelE.z'}`
     :sliceIntrinsic?'particleMaterialIntrinsic(p,u)*thinWeightScale*u.kernelE.z':'vec3<f32>(0.0)';
    const overdrawVertexWork=[
     thinningActive?`let thinEmitRgb=${thinEmitExpr};let thinPeakOptical=max(optical.w*u.kernelT.z*overdrawParams.bounds.z,max(thinEmitRgb.r,max(thinEmitRgb.g,thinEmitRgb.b))*overdrawParams.bounds.w*0.25);let overdrawWeight=particleOverdrawThinWeight(i,particleBirthGenerations[i],major,minor,thinPeakOptical,overdrawParams.thin);if(overdrawWeight<=0.0){out.clip=vec4<f32>(2,2,2,1);return out;}optical*=overdrawWeight;incidentScatter*=overdrawWeight;${trail?'shutterGain*=overdrawWeight;':''}thinInvScale=min(1.0,1.0/max(overdrawWeight,1e-6));`:'',
     tightActive&&!trail?`supportRadius=particleTightSupportRadius(optical.w,u.kernelE,u.kernelT,overdrawParams.bounds.x,${deposit});if(supportRadius<=0.0){out.clip=vec4<f32>(2,2,2,1);return out;}`:(thinningActive&&deposit?'if(optical.w<=0.0){out.clip=vec4<f32>(2,2,2,1);return out;}':''),
     useThinOwn?'out.thinInvScale=thinInvScale;':'',
    ].filter(Boolean).join('\n ');
    const code=renderSource(trail,!smokeOnly?'':useLamp||usePacket||useSlice?'optical=vec4<f32>(vec3<f32>(0),optical.w);':'optical=vec4<f32>(incidentScatter,optical.w);incidentScatter=vec3<f32>(0);').replace('PACKET_INCIDENT_DECLARATIONS',useSlice?PACKET_SCATTER_WGSL+PARTICLE_LIGHT_SLICE_VIEW_WGSL:useLamp?'@group(0) @binding(11) var<storage,read> currentLampScatter:array<vec4<f32>>;':usePacket?PACKET_SCATTER_WGSL+'@group(0) @binding(11) var<storage,read> currentPacketLight:array<vec4<f32>>;':'')
    .replace('PACKET_INCIDENT_MATERIAL',useSlice?`optical=vec4<f32>(${sliceIntrinsic?'packetIntrinsic(p,u)':'vec3<f32>(0)'},optical.w);incidentScatter=packetScatter(p,u,sliceIncident(p.anchor.xyz));`:useLamp?'optical=vec4<f32>(particleMaterialIntrinsic(p,u),optical.w);incidentScatter=optical.w*currentLampScatter[i].xyz*u.lighting.x;':usePacket?'optical=vec4<f32>(packetIntrinsic(p,u),optical.w);incidentScatter=packetScatter(p,u,currentPacketLight[i].xyz);':(detailActive||smokeOnly)?'optical=vec4<f32>(particleMaterialIntrinsic(p,u),optical.w);incidentScatter=particleMaterialScatter(p,u);':'')
    .replace('BIRTH_GENERATION_DECLARATION',(compactActive&&!trail?'@group(0) @binding(22) var<storage,read> drawSlots:array<u32>;':'')+(useBirthGenerations?'@group(0) @binding(15) var<storage,read> particleBirthGenerations:array<u32>;':''))
    .replace('let i=instance;',compactActive&&!trail?'let i=drawSlots[instance];':'let i=instance;')
    .replace('APPLY_REACTING_FADE',fadeActive?`let evidence=reactingPeerSupport[i];
     if(evidence.y!=0u && evidence.y!=0xffffffffu && evidence.y==displayKeys[i]){
      let peers=smoothstep(u.reactingFade.x,u.reactingFade.y,bitcast<f32>(evidence.x));
      // Ease the fade out as a carrier becomes quiet soot, preserving its smoke silhouette.
      var burning=0.0;
      if(p.motion.x>0.0){
       burning=1.0;let fullBurn=u.appearance.w*u.reactingFade.w;
       if(fullBurn>0.0){burning=smoothstep(0.0,fullBurn,p.motion.x);}
      }else if(p.motion.x<0.0 && u.fadeAfterglow!=0u && any(p.emission.xyz>vec3<f32>(0))){
       burning=1.0;
      }
      reactingVisibility=mix(1.0,peers,u.reactingFade.z*burning);
      optical*=reactingVisibility;incidentScatter*=reactingVisibility;
     }`:'')
    .replace('REACTING_SUPPORT_DECLARATION',fadeActive?'@group(0) @binding(24) var<storage,read> reactingPeerSupport:array<vec2<u32>>;':'')
    .replace('OVERDRAW_DECLARATIONS',useOverdraw?PARTICLE_OVERDRAW_WGSL:'')
    .replace('OVERDRAW_VERTEX_FIELD',useThinOwn?', @location(9) @interpolate(flat) thinInvScale:f32':'')
    .replace('OVERDRAW_VERTEX_WORK',overdrawVertexWork)
    .replace('DETAIL_DECLARATIONS',detailActive?PARTICLE_DETAIL_WGSL:'')
    .replace('DETAIL_VERTEX_FIELD',detailActive?', @location(6) detailUvw:vec3<f32>, @location(7) detailStep:vec3<f32>, @location(8) @interpolate(flat) detailState:vec4<f32>':'')
    .replace('DETAIL_VERTEX_TRANSFORM',detailActive?'let dv=particleDetailVertex(i,particleBirthGenerations[i],p.anchor.xyz,center,u.inverse,radius*detailSpread,frame,detailTargetEffPx,detailLodRawMinorPx);out.detailUvw=dv.uvwMid;out.detailStep=dv.uvwStep;out.detailState=vec4<f32>(dv.state.xy,thinInvScale,dv.state.w);':'')
    .replace('FIELD_DECLARATIONS',s.debugView===8?`struct ExchangeNode {state:vec4<f32>,mass:vec4<f32>}
@group(0) @binding(9) var<storage,read> exchangeNodes:array<ExchangeNode>;
fn exchangeHeatAt(q:vec3<f32>,dims:vec3<u32>,offset:u32)->f32{
 let base=min(vec3<u32>(floor(q)),dims-vec3<u32>(2));let f=clamp(q-vec3<f32>(base),vec3<f32>(0),vec3<f32>(1));var heat=0.0;
 for(var z=0u;z<2u;z++){for(var y=0u;y<2u;y++){for(var x=0u;x<2u;x++){let at=base+vec3<u32>(x,y,z);let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1u,y==1u,z==1u));heat+=exchangeNodes[offset+at.x+dims.x*(at.y+dims.y*at.z)].state.y*w.x*w.y*w.z;}}}return heat;}
fn exchangeNeighborhoodHeat(point:vec3<f32>)->f32{
 let q=max(vec3<f32>(0),(point+vec3<f32>(1))/u.workExtra.w);let dims=vec3<u32>(u.reservedWork.xyz);
 var share=0.0;if(u.patchDims.w>0u){let d=max(u.patchLo.xyz-q,q-u.patchHi.xyz);share=1.0-smoothstep(0.0,1.0,max(d.x,max(d.y,d.z)));}
 var heat=0.0;if(share<1){heat=(1.0-share)*exchangeHeatAt(q,dims,0u);}
 if(share>0){heat+=share*exchangeHeatAt(max(vec3<f32>(0),u.patchStart.w*q-u.patchStart.xyz),u.patchDims.xyz,dims.x*dims.y*dims.z);}
 return heat;}
`:'').replace('FIELD_VIEW_ADMISSION',s.debugView===8?'if(u.reservedWork.w<.5){out.clip=vec4<f32>(2,2,2,1);return out;}':'').replace('FIELD_VIEW_COLOR',s.debugView===8?'else if(viewMode==8u){color=vec3<f32>(1,.4,.05)*exchangeNeighborhoodHeat(p.anchor.xyz);}':'').replace('DEPTH_DECLARATIONS',dc.declarations).replace('DEPTH_FOOTPRINT_FILTER',dc.filter).replace('DEPTH_VERTEX_FIELD',trail?dc.field.replace('@interpolate(flat) depthInfo','depthInfo'):dc.field).replace('DEPTH_VERTEX_TRANSFORM',dc.vertex).replace('VIEW_VERTEX_TRANSFORM',deposit?'':'if(u.viewRaster.z>.5){center=u.viewProj*(u.inverse*center);}').replace('DEPTH_FRAGMENT_COORDINATES',dc.coords).replace('if(v.clip.z>depth+.00001)',deposit?'if(u.viewRaster.z<.5&&v.clip.z>depth+.00001)':'if(v.clip.z>depth+.00001)').replace('DEPTH_FRAGMENT_OUTPUT',trail?dc.output.replace('v.light*lightWeight+v.scatter*weight','trailLight').replaceAll('v.opticalUv*u.raster.xy','v.clip.xy').replaceAll('v.depthInfo','particleDepthCoordinate(vec4<f32>(0,0,0,1.0/v.clip.w))'):dc.output).replace('DEPTH_TYPE',ms?'texture_depth_multisampled_2d':'texture_depth_2d').replace('DEPTH_LOAD','textureLoad(sceneDepth,pixel,0)').replace('DEPTH_REDUCE',ms?'for(var sample=1u;sample<textureNumSamples(sceneDepth);sample++){depth=min(depth,textureLoad(sceneDepth,pixel,sample));}':'');
    const module=device.createShaderModule({code});
    const blend={color:{srcFactor:'one',dstFactor:'one',operation:'add'},alpha:{srcFactor:'one',dstFactor:'one',operation:'add'}};
    rp=device.createRenderPipeline({label:deposit?'particle extinction slice deposition':'particle depth-weighted source',layout:'auto',vertex:{module,entryPoint:'vs',constants:{PARTICLE_INDEXED_QUADS:indexedQuads,DISPLAY_NEIGHBORS:inspectNeighbors,COHORT_VIEW:cohortFilter}},fragment:{module,entryPoint:'fs',constants:lookup?{PRECOMPUTED_VISIBILITY:true}:{},targets:[{format:deposit?'r16float':'rgba16float',blend}]},primitive:{topology:'triangle-list'}});render.set(key,rp);}
   const r=encoder.beginRenderPass({label:deposit?'particle extinction deposition':'spatial material support',...profileWrites(trail?'shutterRaster':deposit?'depthDeposit':'raster'),colorAttachments:[{view:(deposit?depthField.target:textures[0]).createView(),loadOp:trail?'load':'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:0}}]});r.setPipeline(rp);r.setBindGroup(0,device.createBindGroup({layout:rp.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:particles}},{binding:1,resource:{buffer:options}},{binding:2,resource:depth.createView()},{binding:10,resource:{buffer:coverageBuffer}},...(useLamp?[{binding:11,resource:{buffer:lampParticleBuffer}}]:usePacket?[{binding:11,resource:{buffer:packetBuffer}}]:[]),{binding:16,resource:{buffer:displayKeys}},...(detailActive?detailResources.entries():[]),...(useOverdraw?overdrawResources.entries():[]),...(useBirthGenerations?[{binding:15,resource:{buffer:birthGenerations}}]:[]),{binding:17,resource:{buffer:cohortFootprintBuffer}},...(trail?[{binding:20,resource:{buffer:shutterBuffer}},{binding:21,resource:{buffer:shutterParams}}]:[]),...(compactActive&&!trail?[{binding:22,resource:{buffer:drawState.slots}}]:[]),...(fadeActive?[{binding:24,resource:{buffer:exchangeState.peerSupport}}]:[]),...sliceEntries,...(s.depthMode?depthField.entries(!deposit):[]),...(gridActive&&!deposit?gridField.entries():[]),...(s.debugView===8?[{binding:9,resource:{buffer:exchangeState?.field?.buffer??emptyField}}]:[])]}));if(quadIndices){r.setIndexBuffer(quadIndices,'uint16');if(compactActive&&!trail)r.drawIndexedIndirect(drawState.args,0);else r.drawIndexed(6,trail?2*shutterSlots:slots);}else if(compactActive&&!trail)r.drawIndirect(drawState.args,0);else r.draw(6,trail?2*shutterSlots:slots);r.end();
  }
  if(s.depthMode){depthField??=createParticleDepthField(device,{optionsWgsl:OPTIONS+PARTICLE_STATE_WGSL+PARTICLE_MATERIAL_WGSL+PARTICLE_COVERAGE_WGSL,options});depthPlan=depthField.prepare(encoder,s,{width:targetWidth,height:targetHeight,limit:device.limits},particles,slots,profileWrites,coverageBuffer);if(smokeState)smokeRenderer.includeBounds(encoder,{state:smokeState,options,depthField,profileWrites});raster(true);if(smokeState){smokeRenderer.prepare(encoder,{state:smokeState,options,depthField,layout:depthPlan,depth,incident,lampSmoke:lampSmokeBuffer??null,profileWrites});smokeRenderer.deposit(encoder,depthField,profileWrites);}depthField.prefix(encoder,profileWrites,precomputed);if(gridActive){gridField??=createParticleGridExtinction(device,{optionsWgsl:OPTIONS,options});gridField.encode(encoder,{field:gridExtinction,depthField,layout:depthPlan,sceneDepth:depth,profileWrites});}}
  raster();if(trailDrawActive)raster(false,true);
  if(smokeState)smokeRenderer.render(encoder,{target:textures[0],options,depthField,profileWrites});
  if(!directTransfer){let resolvePipeline=resolvePipelines.get(gridActive?"assist":!!s.depthMode);if(!resolvePipeline){const module=device.createShaderModule({code:gridActive?ASSIST_RESOLVE:s.depthMode?RESOLVE.replace(OPTICAL_TRANSFER,DEPTH_TRANSFER):RESOLVE});
  resolvePipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},fragment:{module,entryPoint:'fs',targets:[{format:'rgba32float'}]}});resolvePipelines.set(gridActive?"assist":!!s.depthMode,resolvePipeline);}
  const resolve=encoder.beginRenderPass({label:'material optical moment transfer',...profileWrites('resolve'),colorAttachments:[{view:textures[1].createView(),loadOp:'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:1}}]});resolve.setPipeline(resolvePipeline);resolve.setBindGroup(0,device.createBindGroup({layout:resolvePipeline.getBindGroupLayout(0),entries:[{binding:0,resource:textures[0].createView()},...(gridActive?assistEntries():[])]}));resolve.draw(3);resolve.end();}
  const presentKey=format+':overlay='+s.showRaymarch+':direct='+directTransfer+':depth='+!!s.depthMode+':assist='+(directTransfer&&gridActive);
  let pp=present.get(presentKey);if(!pp){let code=INTEGRAL_PRESENT_WGSL.replace('let v=textureLoad(image,vec2<i32>(p.xy),0);',`let dims=vec2<i32>(textureDimensions(image));let uv=p.xy/u.reserved_render_controls.xy;let q=uv*vec2<f32>(dims)-.5;let base=vec2<i32>(floor(q));let f=fract(q);let hi=dims-vec2<i32>(1);var v:vec4<f32>;if(all(vec2<f32>(dims)==u.reserved_render_controls.xy)){v=textureLoad(image,vec2<i32>(p.xy),0);}else{v=mix(mix(textureLoad(image,clamp(base,vec2<i32>(0),hi),0),textureLoad(image,clamp(base+vec2<i32>(1,0),vec2<i32>(0),hi),0),f.x),mix(textureLoad(image,clamp(base+vec2<i32>(0,1),vec2<i32>(0),hi),0),textureLoad(image,clamp(base+vec2<i32>(1,1),vec2<i32>(0),hi),0),f.x),f.y);}`);
   if(directTransfer)code=(gridActive?ASSIST_TRANSFER:s.depthMode?DEPTH_TRANSFER:OPTICAL_TRANSFER)+INTEGRAL_PRESENT_WGSL.replace('let v=textureLoad(image,vec2<i32>(p.xy),0);',gridActive
    ?'let v=particleAssistTransfer(textureLoad(image,vec2<i32>(p.xy),0),p.xy/u.reserved_render_controls.xy);'
    :'let v=particleOpticalTransfer(textureLoad(image,vec2<i32>(p.xy),0));');
   const m=device.createShaderModule({code});pp=device.createRenderPipeline({layout:'auto',vertex:{module:m,entryPoint:'vs'},fragment:{module:m,entryPoint:'present',constants:{TRANSPARENT_CANVAS:transparent||s.showRaymarch},targets:[{format,...(s.showRaymarch?{blend:{color:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha',operation:'add'}}}:{})}]}});present.set(presentKey,pp);}
  const displayCamera=new Float32Array(cameraValues);displayCamera.set([outputWidth,outputHeight],16);device.queue.writeBuffer(camera,0,displayCamera);
  const output=encoder.beginRenderPass({label:'native optical particle presentation',...profileWrites('present'),colorAttachments:[{view,loadOp:s.showRaymarch?'load':'clear',storeOp:'store',clearValue:{r:0,g:0,b:0,a:0}}]});output.setPipeline(pp);output.setBindGroup(0,device.createBindGroup({layout:pp.getBindGroupLayout(0),entries:[{binding:0,resource:textures[directTransfer?0:1].createView()},{binding:1,resource:{buffer:camera}},...(directTransfer&&gridActive?assistEntries():[])]}));output.draw(3);output.end();
  inspector.draw(encoder,{view,format,width:outputWidth,height:outputHeight,mode:s.carrierView,options,particles,slots,airStart:slots-airSlots(s),heatMax:s.coverage.heatMax,grid:smokeState});
  if(retired.length){const old=retired.splice(0);queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(x=>x.destroy())));}
  info=readState();return info;
 }
 async function sample(){if(!particles||!frame||key===null)return {available:false,state:info};const epoch=frame,sourceKey=key,snapshot=structuredClone(info),p=particles,read=device.createBuffer({size:p.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});try{const e=device.createCommandEncoder();e.copyBufferToBuffer(p,0,read,0,p.size);device.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);if(frame!==epoch||key!==sourceKey||particles!==p)throw Error('Particle readback became stale');return {available:true,state:snapshot,records:new Float32Array(read.getMappedRange().slice(0))};}finally{read.unmap();read.destroy();}}
 async function statistics(){
  if(!particles||!statisticsResources||!frame||key===null)return {available:false,reason:'No current particle population'};
  const snapshot=structuredClone(info),src=statisticsResources.source;
  statisticsPipeline??=device.createComputePipeline({label:'compact particle population statistics',layout:'auto',compute:{module:device.createShaderModule({code:PARTICLE_COMPUTE_WGSL}),entryPoint:'populationStatistics'}});
  const output=device.createBuffer({size:64,usage:storage}),read=device.createBuffer({size:76,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{const e=device.createCommandEncoder(),p=e.beginComputePass({label:'snapshot optical population and source counts'});p.setPipeline(statisticsPipeline);p.setBindGroup(0,device.createBindGroup({layout:statisticsPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:particles}},{binding:1,resource:{buffer:src.buffer}},{binding:4,resource:{buffer:options}},{binding:5,resource:{buffer:pool}},{binding:6,resource:{buffer:output}}]}));p.dispatchWorkgroups(1);p.end();e.copyBufferToBuffer(output,0,read,0,64);if(ambient.counters)e.copyBufferToBuffer(ambient.counters,0,read,64,12);device.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);const data=read.getMappedRange().slice(0),u=new Uint32Array(data),f=new Float32Array(data),tracked=snapshot.renewal?.tracked===true,placed=snapshot.settings.acquisitionMode||tracked?u[6]:null;
   return {available:true,state:snapshot,air:snapshot.air?.enabled?{freeBefore:u[16],eligible:u[17],placed:u[18],deferred:u[17]-u[18]}:null,droppedBirths:snapshot.settings.acquisitionMode===2?u[15]:null,active:u[0],evaluated:u[1],valid:u[2],emissive:u[3],extinctive:u[4],accepted:snapshot.settings.acquisitionMode||tracked?u[5]:null,placed,overwritten:tracked?u[7]:null,expired:tracked?u[8]:null,escaped:tracked?u[9]:null,followed:u[10],age:{min:f[12],max:f[13],mean:u[0]?f[14]/u[0]:0},renewal:snapshot.renewal,reactionDelta:snapshot.renewal?.reactionDelta??0,overwriteUpdates:placed&&snapshot.settings.acquisitionMode!==2?snapshot.slots/placed:null,identity:{frame:u[11],step:snapshot.step},definition:'evaluated/valid rows describe the current anchored source batch; renewal counters and reactionDelta describe the last population update, retained across paused draws; diagnostic counters require tracking during that update'};
  }finally{read.unmap();read.destroy();output.destroy();}
 }
 return {validateSettings,validateView(settings){if(smokeHandoff.current||settings?.enabled&&settings.smokeHandoff)throw Error('Reset and disable persistent smoke before entering a separate inspection view');},setNozzles:nozzles.set,readNozzles:nozzles.read,quenchStream:nozzles.quench,sampleLampIllumination:lamp.sampleIllumination,drawListSnapshot:drawList.snapshot,smokeSnapshot:smokeHandoff.snapshot,encode,prepareAcquisition,reset,submitMaterialQuery:materialHandoff.submit,setSliceView:sliceView.set,setPacketIncident:field=>packetIncident.set(field,materialHandoff.current()),needsReset({width,height,step,settings,identity}){return key===null||lastStep===null||step<lastStep||key!==particlePoolIdentity(opticalParticleSettings(settings),width,height,identity);},workStatistics:options=>exchange.statistics(options),read:()=>info,sample,statistics,setLiveCohort,liveCohortState,dispose(){nozzles.dispose();lamp.dispose();liveCohort?.dispose();candidateIndex.dispose();clearNeighborhood();clearVolume();volumeView.dispose();materialHandoff.reset();sliceView.dispose();packetIncident.dispose();exchange.dispose();ambient.reset();inspector.release();drawList.dispose();smokeHandoff.dispose();smokeRenderer.dispose();detailResources.dispose();overdrawResources.dispose();history.dispose();retire([shutterParams]);gridField?.dispose();gridField=null;depthField?.dispose();retire([options,thermal,camera,pool,emptyField,cohortFootprintBuffer,...(coverageBuffer?[coverageBuffer]:[]),unusedVelocity,...[velocities,emitterOptions,emitterCdf,emitterFree].filter(Boolean),...(quadIndices?[quadIndices]:[]),...textures,...(particles?[particles,birthGenerations,slotStreamMeta]:[])]);const old=retired.splice(0);queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(x=>x.destroy())));particles=null;birthGenerations=null;slotStreamMeta=null;textures=[];}};
}
