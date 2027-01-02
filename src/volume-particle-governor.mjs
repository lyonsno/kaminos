// Canonical emitter-born particle defaults and coupled runtime governors.
// Governors adjust only optical resolution/culling and steady-state pool sizes;
// they never touch physical combustion, cooling, soot yield, nozzle slip, air dose
// or Alt-P pixelFloor / maxFootprint support authoring.

const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
const lerp=(a,b,t)=>a+(b-a)*t;
const roundGroup=n=>Math.max(64,Math.ceil(n/64)*64);

export const CANONICAL_GRID_TRANSFER=Object.freeze({
 enabled:true,
 points:Object.freeze([[0,1],[.1,1],[.2,0],[1,0]].map(p=>Object.freeze(p))),
});

export const CANONICAL_PARTICLE_DEFAULTS=Object.freeze({
 acquisitionMode:2,
 capacity:131072,
 emitterBirthsPerStep:192,
 apertureBirth:true,
 carryVelocity:true,
 exchangeWholeSheet:true,
 exchangeSpacing:0,
 exchangeCellSize:1,
 exchangeEmitterSubdivisions:2,
 airEnabled:true,
 airCapacity:32768,
 airVolume:.2,
 depthMode:1,
 depthSlices:32,
 depthScale:.4,
 targetScale:1,
 precomputeVisibility:true,
 projection:1,
 fitShape:true,
 profileMode:1,
 emissionFalloff:.55,
 emissionEdgeSoftness:.5,
 extinctionFalloff:.45,
 extinctionEdgeSoftness:.6,
 stateLife:0,
 lifeFade:0,
 smokeHandoff:1,
 smokeHandoffHeat:.2,
 smokeGridWidth:48,
 parcelDensity:1,
 autoCull:true,
 tightSupportCutoff:.1,
 pixelFloor:.5,
 maxFootprint:21,
 overdrawTargetPx:20,
 overdrawThinStrength:.8,
 overdrawMinKeep:.1,
 overdrawMaxTau:.25,
});

export const GOVERNED_OPTICAL_KEYS=Object.freeze([
 'targetScale','depthScale','depthSlices','smokeGridWidth','autoCull',
 'tightSupportCutoff','overdrawTargetPx','overdrawThinStrength','overdrawMinKeep','overdrawMaxTau',
]);

export const OPTICAL_QUALITY_MODES=Object.freeze(['fast','balanced','high','custom']);

const QUALITY_LEVELS=Object.freeze({fast:0,balanced:1,high:2});

function interpolateTier(level,fineWidth=36){
 const u=clamp(level,0,2);
 const t=u<=1?u:u-1;
 const seg=(a,b,c)=>u<=1?lerp(a,b,t):lerp(b,c,t);
 const gridRatio=seg(1,4/3,1.55);
 return {
  targetScale:1,
  depthScale:Number(seg(.3,.4,.55).toFixed(3)),
  depthSlices:Math.round(seg(24,32,48)),
  smokeGridWidth:Math.round(clamp(fineWidth*gridRatio,24,64)),
  autoCull:true,
  tightSupportCutoff:.1,
  overdrawTargetPx:Math.round(seg(14,20,28)),
  overdrawThinStrength:.8,
  overdrawMinKeep:.1,
  overdrawMaxTau:.25,
 };
}

export function inferOpticalQualityMode(settings,dims=[36,72,36]){
 const fineWidth=Math.max(8,Number(dims?.[0])||36);
 for(const mode of ['fast','balanced','high']){
  const tier=interpolateTier(QUALITY_LEVELS[mode],fineWidth);
  if(settings.targetScale===tier.targetScale&&
     Math.abs(settings.depthScale-tier.depthScale)<1e-3&&
     settings.depthSlices===tier.depthSlices&&
     settings.smokeGridWidth===tier.smokeGridWidth&&
     settings.autoCull===tier.autoCull&&
     Math.abs(settings.tightSupportCutoff-tier.tightSupportCutoff)<1e-3&&
     Math.abs(settings.overdrawTargetPx-tier.overdrawTargetPx)<=1&&
     Math.abs(settings.overdrawThinStrength-tier.overdrawThinStrength)<1e-3&&
     Math.abs(settings.overdrawMinKeep-tier.overdrawMinKeep)<1e-3&&
     Math.abs(settings.overdrawMaxTau-tier.overdrawMaxTau)<1e-3)return mode;
 }
 return 'custom';
}

export function resolveOpticalParticleGovernor(settings,{quality='balanced',level=null,dims=[36,72,36],autoCapacity=false,limits=null,autoOnly=false,preservePoolHysteresis=false}={}){
 const normalizedQuality=quality==='auto'?'balanced':quality;
 if(!OPTICAL_QUALITY_MODES.includes(normalizedQuality))throw Error('Unknown optical quality mode '+quality);
 const fineWidth=Math.max(8,Number(dims?.[0])||36);
 const splits=Math.max(1,Number(settings.exchangeEmitterSubdivisions)||2);
 const binSizeCells=(settings.exchangeSpacing>0?settings.exchangeSpacing/(2/fineWidth):(settings.exchangeCellSize||1))/splits;
 const airParcelFineCells=(binSizeCells**3)*(settings.airVolume??.2);
 const effectiveLevel=normalizedQuality==='custom'?null:Number.isFinite(level)?clamp(level,0,2):(QUALITY_LEVELS[normalizedQuality]??1);
 const fullOptical=effectiveLevel===null?{}:interpolateTier(effectiveLevel,fineWidth);
 const opticalPatch=effectiveLevel===null?{}:autoOnly?{depthScale:fullOptical.depthScale,depthSlices:fullOptical.depthSlices}:fullOptical;

 const residenceSteps=Math.max(48,(settings.burnTime||8)+1.75*(settings.cooling||10));
 const desiredSlots=roundGroup(Math.max(16384,(settings.emitterBirthsPerStep||128)*residenceSteps*2.25));
 const desiredAirSlots=roundGroup(Math.max(8192,((fineWidth*splits)**2)*Math.max(1,settings.airBand||1)*1.5));
 const maxBytes=limits?Math.min(limits.maxBufferSize??2**28,limits.maxStorageBufferBindingSize??2**28):2**28;
 const maxDispatchSlots=limits?.maxComputeWorkgroupsPerDimension?limits.maxComputeWorkgroupsPerDimension*64:4194240;
 const maxTotalSlots=Math.max(1024,Math.min(Math.floor(maxBytes/96),maxDispatchSlots));
 const airBudget=settings.airEnabled?Math.max(512,Math.min(desiredAirSlots,Math.floor(maxTotalSlots*.35))):settings.airCapacity;
 const emitterBudget=Math.min(desiredSlots,Math.max(512,maxTotalSlots-(settings.airEnabled?airBudget:0)));
 const saturated=desiredSlots+(settings.airEnabled?desiredAirSlots:0)>maxTotalSlots;

 const capacityPatch={};
 if(autoCapacity){
  const totalLimit=settings.airEnabled?maxTotalSlots:Infinity;
  let needAir=settings.airEnabled&&(!preservePoolHysteresis||airBudget>settings.airCapacity*1.25||airBudget<settings.airCapacity*.45||
   (settings.capacity+settings.airCapacity>totalLimit));
  let nextAir=settings.airEnabled?(needAir?airBudget:settings.airCapacity):0;
  const needCap=!preservePoolHysteresis||emitterBudget>settings.capacity*1.25||emitterBudget<settings.capacity*.45||
   (settings.capacity+nextAir>maxTotalSlots);
  const nextCap=needCap?emitterBudget:settings.capacity;
  if(settings.airEnabled&&nextCap+nextAir>totalLimit){needAir=true;nextAir=airBudget;}
  if(needCap&&nextCap!==settings.capacity)capacityPatch.capacity=nextCap;
  if(needAir&&nextAir!==settings.airCapacity)capacityPatch.airCapacity=nextAir;
 }

 return {
  quality:normalizedQuality,
  level:effectiveLevel,
  opticalPatch,
  capacityPatch,
  settings:{...settings,...opticalPatch,...capacityPatch},
  parcelParity:{binSizeCells,airParcelFineCells},
  capacityStatus:{
   desiredSlots,desiredAirSlots,
   appliedSlots:capacityPatch.capacity??settings.capacity,
   appliedAirSlots:capacityPatch.airCapacity??settings.airCapacity,
   maxTotalSlots,saturated,
  },
 };
}

export function stepOpticalQualityGovernor(state={},{sampleMs,targetFrameMs=16.7}={}){
 const level=clamp(Number.isFinite(state.level)?state.level:1,0,2);
 if(!(Number.isFinite(sampleMs)&&sampleMs>0)||!(Number.isFinite(targetFrameMs)&&targetFrameMs>0)){
  return {level,emaMs:state.emaMs??null,cooldown:state.cooldown??0,changed:false};
 }
 const emaMs=Number.isFinite(state.emaMs)?state.emaMs*.75+sampleMs*.25:sampleMs;
 const cooldown=Math.max(0,(state.cooldown??0)-1);
 if(cooldown>0)return {level,emaMs,cooldown,changed:false};
 let next=level;
 if(emaMs>targetFrameMs*1.12&&level>0)next=Math.max(0,Number((level-.25).toFixed(2)));
 else if(emaMs<targetFrameMs*.72&&level<2)next=Math.min(2,Number((level+.25).toFixed(2)));
 const changed=next!==level;
 return {level:next,emaMs,cooldown:changed?2:0,changed};
}
