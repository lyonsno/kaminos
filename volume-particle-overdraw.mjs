// Overdraw-driven stochastic thinning and relative tight optical support bounds.
// Keeps true world-projected footprints (avoiding maxFootprint bead compression) while
// capping expected fragment overdraw to O(1) via temporally coherent C1-smooth thinning
// with exact E[weight] = 1 emission & extinction conservation, an exposure-calibrated
// per-survivor optical ceiling, and scale-invariant relative kernel-tail support trimming.

export const PARTICLE_OVERDRAW_DEFAULTS=Object.freeze({
 tightSupportCutoff:0,
 overdrawTargetPx:0,
 overdrawThinStrength:1,
 overdrawMinKeep:.05,
 overdrawMaxTau:.25,
});

export function validateParticleOverdrawSettings(s){
 if(!(Number.isFinite(s.tightSupportCutoff)&&s.tightSupportCutoff>=0&&s.tightSupportCutoff<=.5&&Number.isFinite(Math.fround(s.tightSupportCutoff))))throw Error('Particle tightSupportCutoff must be between 0 and 0.5');
 if(!(Number.isFinite(s.overdrawTargetPx)&&s.overdrawTargetPx>=0&&Number.isFinite(Math.fround(s.overdrawTargetPx))))throw Error('Invalid particle overdrawTargetPx');
 if(!(s.overdrawThinStrength>=0&&s.overdrawThinStrength<=1))throw Error('Particle overdrawThinStrength must be between zero and one');
 if(!(s.overdrawMinKeep>=1e-4&&s.overdrawMinKeep<=1&&Math.fround(s.overdrawMinKeep)>=1e-4))throw Error('Particle overdrawMinKeep must be in [0.0001, 1]');
 if(!(s.overdrawMaxTau>0&&Math.fround(s.overdrawMaxTau)>0))throw Error('Particle overdrawMaxTau must be positive');
 return s;
}

export const PARTICLE_OVERDRAW_MATH_WGSL=/* wgsl */`
fn particleOverdrawRank(slot:u32,generation:u32)->f32{
 // Independent hash salt from visiblePercent (slot + 747796405u * gen) and detailPhase
 // so thinning stays unbiased under visiblePercent < 100 and preserves uniform detail phase.
 let seed=slot*2891336453u+generation*747796405u+0x9e3779b9u;
 return (f32(hash32(seed)>>8u)+0.5)*(1.0/16777216.0);
}

fn particleOverdrawKeepProb(major:f32,minor:f32,peakOptical:f32,thin:vec4<f32>)->f32{
 if(thin.x<=0.0||thin.y<=0.0){return 1.0;}
 let effSigma=sqrt(max(major*minor,0.0));
 if(effSigma<=thin.x){return 1.0;}
 let ratio=thin.x/effSigma;
 let pRaw=pow(ratio,2.0*thin.y);
 // Optical ceiling keeps each survivor optically thin and below exposed highlight
 // saturation while preserving sparse hero carriers automatically.
 let tauFloor=clamp(peakOptical/max(thin.w,1e-6),0.0,1.0);
 let floorP=max(clamp(thin.z,1e-4,1.0),tauFloor);
 return clamp(pRaw,floorP,1.0);
}

// Expected-value-conserving survival weight (0 => cull in vertex shader, >0 => rescale).
// Symmetric C1 smoothstep band [p - h, p + h] subset [0, 1] integrates to exact E[weight] = 1
// while preventing hard binary popping during camera zoom or carrier expansion.
fn particleOverdrawThinWeight(slot:u32,generation:u32,major:f32,minor:f32,peakOptical:f32,thin:vec4<f32>)->f32{
 let p=particleOverdrawKeepProb(major,minor,peakOptical,thin);
 if(p>=0.999999){return 1.0;}
 let rank=particleOverdrawRank(slot,generation);
 let h=min(0.2*p,1.0-p);
 let hi=p+h;
 if(rank>=hi){return 0.0;}
 let lo=p-h;
 if(rank<=lo||h<=1e-6){return 1.0/p;}
 return (1.0-smoothstep(lo,hi,rank))/p;
}

// Scale-invariant relative kernel-tail support radius in [0, 2.5] sigma units where
// exp(-0.5 * r^(2*falloff)) = cutoffRel. Independent of carrier count, thinning weight
// and camera exposure, with overflow-safe guard for tiny generalized falloffs.
fn particleChannelSupportRadius(cutoffRel:f32,falloff:f32,mode:f32)->f32{
 if(cutoffRel<=0.0){return 2.5;}
 let c=clamp(cutoffRel,1e-6,0.999999);
 let d=2.0*log(1.0/c);
 if(d<=0.0){return 0.0;}
 if(mode<=0.5){
  if(d>=6.25){return 2.5;}
  return sqrt(d);
 }
 let f=max(falloff,1e-4);
 // r = d^(0.5/f) >= 2.5 iff 0.5*log(d) >= f*log(2.5) (avoids pow overflow for small f).
 if(0.5*log(d)>=f*0.91629073){return 2.5;}
 return min(2.5,pow(d,0.5/f));
}

// Exact zero-soot Pass-2 culling (depositOnly && tau <= 0 => 0) plus matching relative
// support radius across Pass 2 and Pass 4 for every smoky carrier (tau > 0).
fn particleTightSupportRadius(
 tau:f32,
 kernelE:vec4<f32>,
 kernelT:vec4<f32>,
 cutoffRel:f32,
 depositOnly:bool
)->f32{
 if(depositOnly&&tau<=0.0){return 0.0;}
 if(cutoffRel<=0.0){return 2.5;}
 let mode=kernelT.w;
 let rT=particleChannelSupportRadius(cutoffRel,kernelT.x,mode);
 if(mode<=0.5){return rT;}
 let rE=particleChannelSupportRadius(cutoffRel,kernelE.x,mode);
 return max(rT,rE);
}
`;

export const PARTICLE_OVERDRAW_BINDINGS_WGSL=/* wgsl */`
struct ParticleOverdrawParams {
 thin:vec4<f32>,   // x: targetSigmaPx, y: thinStrength, z: minKeep, w: maxTau
 bounds:vec4<f32>, // x: tightSupportCutoff (relative), y: detailBoostE, z: detailBoostT, w: exposureScale (exp2(ev))
}
@group(0) @binding(14) var<uniform> overdrawParams:ParticleOverdrawParams;
`;

export const PARTICLE_OVERDRAW_WGSL=PARTICLE_OVERDRAW_BINDINGS_WGSL+PARTICLE_OVERDRAW_MATH_WGSL;

export function particleOverdrawExposureScale(cameraValues){
 const ev=Number.isFinite(cameraValues?.[13])?Math.max(-20,Math.min(20,cameraValues[13])):0;
 return Math.pow(2,ev);
}

export function createParticleOverdrawResources(device){
 let params=null,bytes=0;
 const uniformData=new Float32Array(8);
 function ensure(){
  if(params)return;
  params=device.createBuffer({label:'particle overdraw thinning and support bounds',size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  bytes=32;
 }
 return {
  ensure,
  update(s,displayScale,detailActive,exposureScale=1){
   ensure();
   uniformData[0]=s.overdrawTargetPx>0?s.overdrawTargetPx*displayScale/5:0;
   uniformData[1]=s.overdrawThinStrength;
   uniformData[2]=s.overdrawMinKeep;
   uniformData[3]=s.overdrawMaxTau;
   uniformData[4]=s.tightSupportCutoff;
   uniformData[5]=detailActive?1+s.detailStrength*(1+.25*s.detailCoreShift):1;
   uniformData[6]=detailActive?1+s.detailStrength*s.detailSmokeCarve:1;
   uniformData[7]=exposureScale;
   device.queue.writeBuffer(params,0,uniformData);
  },
  entries(){
   ensure();
   return [{binding:14,resource:{buffer:params}}];
  },
  get bytes(){return bytes;},
  dispose(){
   const old=params;
   params=null;bytes=0;
   if(old)queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.destroy()));
  },
 };
}
