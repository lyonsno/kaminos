import {airControls,airKeys,airInactive} from './particle-air-controls.mjs';
import {velocityControls,velocityKeys,velocityInactive} from './particle-velocity-controls.mjs';
import {reactingFadeControls,reactingFadeStatus,reactingFadeStatusHelp} from './particle-reacting-fade-controls.mjs';
import {createLiveCohortCockpit} from './particle-live-cohort-cockpit.mjs';
import {createParticleLightSliceCockpit} from './particle-light-slice-cockpit.mjs';
import {createParticleIntegralDirection} from './particle-integral-direction.mjs';

import {createWorkerParticleExperiment} from './worker-particle-controls.mjs';
import {
 canonicalParticleSettings,
 opticalParticleSettings,
 GOVERNED_OPTICAL_KEYS,
 inferOpticalQualityMode,
 resolveOpticalParticleGovernor,
} from '../src/volume-optical-particles.mjs';
import {AMBIENT_BOUNDARY_DEFAULT_WIDTH_CELLS,mergeAmbientBoundaryPatch} from '../src/volume-ambient-boundary.mjs';
import {particleProposalShares} from '../src/volume-particle-acquisition.mjs';
import {PARTICLE_WORK_FLAGS} from '../src/volume-particle-work.mjs';
import {bindParticleNumber} from '../src/particle-number-control.mjs';
import {mountParticleLivePopups} from './particle-live-popups.mjs';
import {Group} from '../lib/three.core.js';
import {createParticlePacketLighting} from '../src/particle-packet-lighting.mjs';
import {createPacketSupportView,summarizePacketInspection} from '../src/particle-packet-support-view.mjs';
import {RESIDENT_VOLUME_ROUTE} from '../src/particle-resident-volume.mjs';
import {packetNetworkSettings} from '../src/volume-packet-network.mjs';

const SOURCE_FIELDS={renderScale:'volume-render-scale',raySteps:'volume-steps'};
const BOUNDARY_FIELDS={ambientWidthCells:'widthCells',ambientExchangeTime:'exchangeTime',ambientVelocityDamping:'velocityDamping'};
const REACTION_KEYS=['burnTime','cooling','heatRelease','sootYield','smokeLife'];
const GOVERNED_OPTICAL_SET=new Set(GOVERNED_OPTICAL_KEYS);

function inactiveControls(settings,inspectingNeighbors,cohortActive=false,renderedShutter,smokeActive=false){
 const mode=settings.acquisitionMode,emitter=mode===2,ray=mode!==2;
 const plannedShutter=settings.showParticles&&!settings.debugView&&!settings.lockIntegrationView&&!settings.showSeedNeighbors&&!cohortActive&&!settings.detailStrength&&settings.depthMode!==2&&
  (!settings.extinctionView||settings.visiblePercent<100||settings.phaseFilter>0);
 const shutter=settings.shutterSteps>0&&(renderedShutter??plannedShutter);
 return new Set([
  ...(!ray?['scatteredLife']:[]),
  ...(!emitter?['emitterDepthScale','emitterBirthsPerStep','exchangeWholeSheet','parcelDensity']:[]),
  ...(smokeActive?['depthMode','lockIntegrationView','debugView','visiblePercent','phaseFilter','fillExtinction','extinctionView','extinctionSlack']:[]),
  ...airKeys.filter(key=>airInactive(settings,key)),
  ...velocityKeys.filter(key=>velocityInactive(settings,key)),
  ...(emitter&&settings.exchangeWholeSheet?['exchangeRefineEmitter','exchangeEmitterPadding']:[]),
  ...(!settings.updateEnabled?['transportEnabled','reactionEnabled']:[]),
  ...(settings.depthMode!==1||settings.debugView?['precomputeVisibility']:[]),
  ...(!shutter?['shutterCutoffMicro','shutterFadeMicro']:!settings.shutterCutoffMicro?['shutterFadeMicro']:[]),
  ...(!settings.depthMode?['depthSlices','depthScale','fillExtinction','extinctionView']:[]),
  ...(!settings.depthMode||!settings.fillExtinction&&!settings.extinctionView?['extinctionSlack']:[]),
  ...(settings.enabled&&!settings.showRaymarch?['sourceRaySteps']:[]),
  ...(!settings.showRaymarch||!settings.showParticles?['referenceEmission']:[]),
  ...(settings.visiblePercent<100||settings.phaseFilter||settings.debugView===9||settings.lockIntegrationView?['showRaymarch','referenceEmission','fillExtinction','extinctionView','extinctionSlack']:[]),
  ...(inspectingNeighbors?['fillExtinction','extinctionView','extinctionSlack']:[]),
  ...(!settings.phaseFilter?['phaseBurnThreshold','phaseGlowThreshold']:[]),
  ...(!settings.projection?['flowAlignment']:[]),
  ...(!settings.profileMode?['emissionFalloff','extinctionFalloff']:[]),
  ...(!settings.maxFootprint?['largeSupportFade']:[]),
  ...(!settings.liveTimings?['timingEvery']:[]),
  ...(settings.exchangeSpacing>0?['exchangeCellSize']:[]),
  ...(settings.debugView>0?['detailStrength','detailSpace','detailTaps','detailScale','detailCoreShift','detailSmokeCarve','detailBurialFade','overdrawTargetPx','overdrawThinStrength','overdrawMinKeep','overdrawMaxTau','tightSupportCutoff']:[]),
  ...(settings.detailStrength<=0?['detailSpace','detailTaps','detailScale','detailCoreShift','detailSmokeCarve','detailBurialFade']:[]),
  ...(!settings.depthMode?['detailBurialFade']:[]),
  ...(inspectingNeighbors||cohortActive?['overdrawTargetPx','overdrawThinStrength','overdrawMinKeep','overdrawMaxTau']:[]),
  ...(settings.overdrawTargetPx<=0?['overdrawThinStrength','overdrawMinKeep','overdrawMaxTau']:[]),
  ...(settings.overdrawThinStrength<=0?['overdrawMinKeep','overdrawMaxTau']:[]),
 ]);
}

function particleSearch(root,fields,popups){
 const controls=new Map();
 for(const [key,{input}] of fields)controls.set(input,{key});
 for(const input of root.querySelectorAll?.('input,select')??[]){
  if(!controls.has(input))controls.set(input,{key:input.dataset.packetSetting||''});
 }
 for(const popup of popups?.searchPanels??[]){
  for(const input of popup.root.querySelectorAll('input,select,svg[tabindex]'))controls.set(input,{key:'',popup});
 }
 const entries=[];
 for(const [input,{key,popup}] of controls){
  const label=input.getAttribute('aria-label')||input.closest?.('label')?.firstChild?.textContent?.trim();
  if(!label||input.type==='hidden')continue;
  const category=popup?.panel.getAttribute('aria-label')||input.closest?.('fieldset')?.querySelector('legend')?.textContent||'Particles';
  const aliases=['particle settings',key,key.replace(/([a-z])([A-Z])/g,'$1 $2'),...Array.from(input.options??[],o=>o.textContent)];
  const command={
   id:'particle.setting.'+(key||label)+'.'+entries.length,category,label,aliases,
   disabled:()=>input.disabled||input.matches?.(':disabled')?'Unavailable with the current particle settings':null,
   run(){
    for(const other of popups?.searchPanels??[])if(other!==popup&&!other.panel.hidden)other.toggle();
    if(popup?.panel.hidden)popup.toggle();
    for(let el=input.parentElement;el;el=el.parentElement)if(el.tagName==='DETAILS')el.open=true;
    input.scrollIntoView({block:'center'});input.focus({preventScroll:true});
    if(input.type==='number')input.select?.();
   }
  };
  entries.push({input,command,popup});
 }
 return ()=>{
  if(root.isConnected===false||root.closest?.('[hidden]'))return [];
  popups?.sync(true,true);
  return entries.flatMap(({command,input,popup})=>{
   if(input.isConnected===false)return [];
   for(let el=input;el&&el!==popup?.panel;el=el.parentElement){
    if(el.hidden||el.style.display==='none')return [];
   }
   const value=input.tagName==='svg'?'Edit curve':input.type==='checkbox'?(input.checked?'On':'Off'):input.selectedOptions?.[0]?.textContent??input.value;
   return [{...command,value}];
  });
 };
}

export default {
 createWorker:createWorkerParticleExperiment,

 id:'optical-particles',title:'A Reactive Lagrangian Optical Integrator for Subgrid Flame Super-Resolution',
 async create({host,inputs={},record,updateInputs}){
  const hasSavedParticles=Boolean(inputs.particles&&Object.keys(inputs.particles).length);
  let settings=hasSavedParticles
   ?opticalParticleSettings({enabled:true,...inputs.particles,carrierView:0})
   :canonicalParticleSettings({enabled:true,carrierView:0}),carrierView=0;
  function liveSettings(s){return {...s,carrierView};}
  function setCarrierView(mode){
   const next=opticalParticleSettings({...settings,carrierView:mode});
   source().setOpticalParticles(next);
   carrierView=mode;
   session.redraw();sync(true);
   return mode;
  }
  const {particles:_particles,simulationReaction:_reaction,source:_source,ambientBoundary,sharedLighting,lighting,integralView:_integralView,packetLighting:_packetLighting,lightSlice:_lightSlice,governor:_governor,...forwarded}=inputs;
  const normalizeQuality=q=>q==='auto'?'balanced':q;
  let governorSettings={
   quality:normalizeQuality(inputs.governor?.quality??null),
   autoCapacity:Boolean(inputs.governor?.autoCapacity),
  };
  let packetSettings={enabled:false,...packetNetworkSettings(),...inputs.packetLighting},packetOwner=null,packetHelper=null,packetStatus=null,packetInspection=null,packetSupportView=null,packetInspecting=null;const packetFields=[];
  const legacyShared=lighting&&['intervalMs','environmentBlur','lightSurfaces','volumeGrid','sourceGrid'].some(key=>Object.hasOwn(lighting,key))
   &&!['width','transportWidth','filterLength','padding','supportSigmas','albedo','mode'].some(key=>Object.hasOwn(lighting,key));
  if(lighting&&!legacyShared)forwarded.lighting=lighting;
  let boundaryOverrides={...ambientBoundary};
  let sourceSettings={...inputs.source},lightingSettings=sharedLighting??(legacyShared?lighting:null),lightingOwner=null,lightingRestoreError=null,popups=null,removeSearch=null;
  let reactionOverrides={...Object.fromEntries(Object.entries(inputs.particles??{}).filter(([key])=>(inputs.particles?.materialStateVersion===1?REACTION_KEYS:['burnTime','cooling','heatRelease']).includes(key))),...inputs.simulationReaction};
  await host.volume?.ready;const session=await host.scene.open(),win=host.controls.document.defaultView;
  let current=null,previous=null,panel,notice,error=null,measurement=null,renewalLabel,population=null,reading=false,lastPopulationRead=0,disposed=false,workPopulation=null,workReading=false,lastWorkRead=0,hud=null,hudTop=null,hudBottom=null,lastHud=0,frameMs=null,hadTiming=false,pauseButton=null,direction=null,directionView=inputs.integralView??null,directionButton=null;const drags=[],fields=new Map(),stats=new Map();
  let residentOverride=null;
  function releaseResidentVolume(){
   const owner=residentOverride;residentOverride=null;
   if(owner)owner.runtime.setOpticalParticleResidentVolume(owner.previous);
  }
  function source(){
   const next=win.__kaminosVolumePrototype;if(!next?.opticalParticleState)throw Error('This revision does not supply the particle controls');
   if(next!==current){
    const firstMount=current===null;
    if(current)try{
     releaseResidentVolume();
     current.setOpticalParticles(previous.particles);
     current.setSplitIntegral(previous.split);
     current.setOpticalParticleView?.(previous.integralView??null);
     if(previous.boundary&&current.setAmbientBoundary)current.setAmbientBoundary(previous.boundary);
    }catch{}
    current=next;
    previous={
     particles:next.opticalParticleSettings(),
     split:next.splitIntegralSettings(),
     integralView:next.opticalParticleView?.()??null,
     boundary:next.ambientBoundaryState?.()?.settings??null,
    };
    const runtimeState=next.opticalParticleState();
    const liveDims=runtimeState.dims??next.ambientBoundaryState?.()?.domain?.dims??[36,72,36];
    if(!hasSavedParticles&&firstMount){
     const base=canonicalParticleSettings({enabled:true,carrierView:0},{dims:liveDims});
     settings=(governorSettings.quality&&governorSettings.quality!=='custom')||governorSettings.autoCapacity
      ?opticalParticleSettings({...resolveOpticalParticleGovernor(base,{quality:governorSettings.quality??'balanced',dims:liveDims,limits:runtimeState.deviceLimits??null,autoCapacity:governorSettings.autoCapacity}).settings,enabled:true,carrierView:0})
      :base;
    }
    if(firstMount)governorSettings.quality=hasSavedParticles?inferOpticalQualityMode(settings,liveDims):(governorSettings.quality??inferOpticalQualityMode(settings,liveDims));
    next.setOpticalParticles(liveSettings(settings));
    if(Object.keys(sourceSettings).length)applySource(next,sourceSettings);
    if(Object.keys(reactionOverrides).length){
     next.prepareParticleSimulationReaction?.();
     if(next.opticalParticleState().simulationReaction)next.setParticleSimulationReaction(reactionOverrides);
    }
    const shared=next.opticalParticleState().simulationReaction;
    if(shared){settings=opticalParticleSettings({...settings,...shared});next.setOpticalParticles(liveSettings(settings));}
    projectReaction(shared);
    if(Object.keys(boundaryOverrides).length)applyBoundary(next,boundaryOverrides);
    else if(!hasSavedParticles&&next.ambientBoundaryState){
     const b=next.ambientBoundaryState();
     if(b?.settings&&b.settings.widthCells===null&&b.settings.widthWorld===null){
      applyBoundary(next,{widthCells:AMBIENT_BOUNDARY_DEFAULT_WIDTH_CELLS});
     }
    }
   }
   return current;
  }
  function projectReaction(reaction){
   if(!reaction)return;const document=host.controls.document;
   for(const [key,id,digits] of [['burnTime','volume-reactant-mixing-time',1],['cooling','volume-reactant-cooling-time',0],['sootYield','volume-reactant-soot-yield',2]]){
    const v=reaction[key];if(!Number.isFinite(v))continue;const input=document.getElementById(id),label=document.getElementById(id+'-val');
    if(input&&document.activeElement!==input&&!input.classList?.contains('scrubbing')){if(input.min!==''&&v<Number(input.min))input.min=String(v);if(input.max!==''&&v>Number(input.max))input.max=String(v);input.value=String(v);}
    if(label)label.textContent=v.toFixed(digits);
   }
  }
  function applyBoundary(runtime,patch){
   const boundary=runtime.setAmbientBoundary(patch);
   for(const [key,id] of [['widthWorld','volume-ambient-boundary-width'],['exchangeTime','volume-ambient-exchange-time'],['velocityDamping','volume-boundary-velocity-damping']]){
    const input=host.controls.document.getElementById(id);
    if(input)input.value=boundary.settings[key]==null?'':String(boundary.settings[key]);
   }
   return boundary;
  }
  function applySource(runtime,patch){
   runtime.validateOpticalParticleBudget?.(settings,patch);
   const elements=[];
   for(const [key,id] of [['renderScale','volume-render-scale'],['raySteps','volume-steps']])if(key in patch){const el=host.controls.document.getElementById(id);if(el){el.value=String(patch[key]);elements.push(el);}}
   for(const el of elements)el.dispatchEvent(new win.Event('input',{bubbles:true}));
   runtime.setControls(patch);
  }
  try{source();}catch(error){await session.dispose();throw error;}
  let lightSliceSettings={...inputs.lightSlice};
  if(['held','advected'].includes(lightSliceSettings.view))lightSliceSettings.view='fine';
  const lightSlice=createParticleLightSliceCockpit({runtime:source,session,host,inputs:lightSliceSettings,
   select:id=>win.kaminosSelection?.set([id],id),refresh:asset=>win.kaminosWorkbenchRefreshPresentation?.(asset),record,onSettings:next=>{lightSliceSettings=next;persist();}});
  const edits=win.kaminosSceneEdits,coverageTarget=edits?'@particle-coverage:'+win.crypto.randomUUID():null;
  const coverageSlice=({coverage,pixelFloor,maxFootprint})=>({coverage,pixelFloor,maxFootprint});
  let ownCoverageGesture=false;
  if(edits)edits.register(coverageTarget,{
   read:()=>coverageSlice(settings),
   check:value=>coverageSlice(opticalParticleSettings({...settings,...value})),
   write:value=>applyCoverageSettings(value,{preview:ownCoverageGesture}),
  });
  const coverageHistory={
   begin(label){const before=coverageSlice(settings);edits?.begin(coverageTarget,label);ownCoverageGesture=true;return before;},
   preview(patch){
    if(edits){if(edits.state().active?.id!==coverageTarget)throw Error('The scene cancelled this coverage edit');edits.preview(patch);}
    else applyCoverageSettings(patch,{preview:true});
   },
   finish(accept,before){
    try{
     if(edits){if(edits.state().active?.id!==coverageTarget)return false;accept?edits.commit():edits.cancel();}
     else if(!accept)applyCoverageSettings(before,{preview:true});
     if(accept&&JSON.stringify(before)!==JSON.stringify(coverageSlice(settings)))saveCoverage();
     return true;
    }finally{ownCoverageGesture=false;}
   },
  };
  const playback=()=>win.kaminosScenePlayback?.read?.()??{paused:source().debugState?.().simulationPaused===true};
  const read=()=>({
   settings,governor:governorSettings,lightSlice:lightSlice.read(),packetInspection,
   packetLighting:packetOwner?.read()??{enabled:packetSettings.enabled,settings:packetSettings,phase:'off'},
   integralView:directionView,integralDirectionObject:direction?.asset.id??null,playback:playback(),
   ambientBoundary:source().ambientBoundaryState?.()??null,effective:source().opticalParticleState(),
   proposal:{...particleProposalShares(settings),conditionalOn:settings.acquisitionMode===2?null:'no-accepted-tracking',trackingAttemptFraction:settings.acquisitionMode===2?null:settings.followFraction,acceptedTrackingFraction:null},
   population,workPopulation,error,measurement,
  });
  function authoredSourceValue(key){
   const node=host.controls.document.getElementById(SOURCE_FIELDS[key]),value=Number(node?.value);
   return Number.isFinite(value)&&value>0?value:sourceSettings[key];
  }
  const value=(key,e,boundary)=>
   key==='opticalQuality'?governorSettings.quality:
   key==='autoCapacity'?governorSettings.autoCapacity:
   key in BOUNDARY_FIELDS?(key==='ambientWidthCells'?boundary?.effective.widthCells:boundary?.settings[BOUNDARY_FIELDS[key]]):
   key==='sourceRenderScale'?authoredSourceValue('renderScale')??e.sourceRenderScale:
   key==='sourceRaySteps'?authoredSourceValue('raySteps')??e.sourceRaySteps:
   key==='verticalRadius'?settings.radius*settings.stretch:
   key==='radius'?settings.radius:
   e.simulationReaction&&REACTION_KEYS.includes(key)?e.simulationReaction[key]:settings[key];
  const text=(el,next)=>{if(el.textContent!==next)el.textContent=next;};
  let transferNote,smokeInspectRow,smokeInspectNote,fadeStatus,governorStatus,controlPolicy,smokePolicy,manualPolicy,neighborhoodPolicy,cohortPolicy,shutterPolicy,unavailable,stretchLegend;
  function sync(force=false){
   if(!panel)return;let e;try{e=read().effective;}catch(err){error=err.message;e={};}
   if(packetStatus){const state=packetOwner?.read(),r=state?.receipt;const actual=packetInspection?.available?` · ${packetInspection.activePackets} occupied / ${r?.packetCapacity??'?'} · ${packetInspection.emittingPackets} emitting · supports at step ${packetInspection.identity.step}`:'';packetStatus.textContent=state?.error??`${state?.phase??'off'}${r?.available?(state.settings.mode==='material-packets'?` · ${r.packetDims.join(' × ')} packet capacity · ${r.settings.materialSubdivisions}³ material strata/packet`:' · '+r.settings.receivers+' material receivers · '+r.settings.sources+' source groups')+' · '+r.settings.width+'² transverse rays · '+r.settings.sections+' sections · step '+r.identity.step:''}${actual}`;}
   for(const {key,input,row,role} of packetFields){row.hidden=role==='common'&&packetSettings.mode!=='material-packets'||role==='reference'&&packetSettings.mode!=='fine-reference';row.style.display=row.hidden?'none':'grid';if(host.controls.document.activeElement===input||input.classList.contains('scrubbing'))continue;if(input.type==='checkbox')input.checked=packetSettings[key];else input.value=String(packetSettings[key]);}
   if(fadeStatus)text(fadeStatus,reactingFadeStatus(e.reactingFade));
   projectReaction(e.simulationReaction);
   if(pauseButton){const held=playback().paused;pauseButton.textContent=held?'Resume simulation and particles':'Pause simulation and particles';pauseButton.setAttribute('aria-pressed',String(held));}
   const smokeActive=Boolean(settings.smokeHandoff||e.smokeHandoff);
   if(directionButton){directionButton.textContent=directionView?'Select integral direction':'Edit integral direction';directionButton.disabled=smokeActive;}
   cohortCockpit.update();
   if(smokeInspectRow){
    smokeInspectRow.hidden=!smokeActive;
    smokeInspectRow.style.display=smokeActive?'block':'none';
    if(smokeInspectNote&&smokeActive)text(smokeInspectNote,'Persistent smoke grid requires the ordinary viewing camera; suspend spent smoke (keeping live flame carriers intact) to unlock optical view lock, cohorts and carried-material views.');
   }
   syncHud(e,force);
   if(stretchLegend){
    stretchLegend.hidden=settings.debugView!==9;
    const m=e.stretch;
    const src=m?.fieldStep==null?'No Fine field offered for this view. Advance carriers with flow enabled.':
     `${m.status==='held'?'Held · ':''}Fine field at step ${m.fieldStep} offered to carriers at step ${m.fromStep}. Only non-gray carriers were measured. Flow ${m.flow}, backtrace ${m.backtrace}, reference time scale ${m.referenceStepScale}.`;
    text(stretchLegend,`Gray: unmeasured · Blue: no widening · Warm: widening. ${src}`);
   }
   text(notice,error??e.shutter?.reason??(e.opticalView?.manual?'Manual integral direction: use the selected arrow’s native Rotate or Move tool. The viewing camera is independent; reference march and grid extinction assist are suspended.':settings.lockIntegrationView?'Optical view locked: orbit to inspect the fixed splat planes and attenuation direction. Scene solids clip the viewing camera; the reference march and extinction assist are suspended.':settings.debugView===8&&!e.exchange?.field?.valid?'Exchange field has not been built. Advance with connected exchange enabled to inspect its neighborhood heat.':e.gridAssist?.effective==='unavailable'?'Extinction assist unavailable: '+e.gridAssist.reason:e.effective==='world-optical-particles'?(e.simulationReaction?'':'This basin’s Reactant law is inactive; carried material uses the authored particle reaction values.'):e.reason??'Waiting for the fire volume.'));
   const rows={smoke:e.smokeHandoff?`${e.smokeHandoff.shape.join(' × ')} · ${e.smokeHandoff.transferring?'transferring':'retained'} · ${e.smokeHandoff.lighting}`:'Off',particleTarget:e.targetSize?e.targetSize.map(x=>x.toFixed(0)).join(' × '):'—',population:e.populationSize?e.populationSize.map(x=>x.toFixed(0)).join(' × '):'—',target:e.width?`${e.width.toFixed(0)} × ${e.height.toFixed(0)}`:'—',slots:e.slots?.toFixed(0)??'—',memory:e.totalBytes?`${(e.totalBytes/1048576).toFixed(1)} MiB`:'—',step:e.step?.toFixed(0)??'—',fresh:e.freshSamples?.toFixed(0)??'—',output:e.outputSize?e.outputSize.map(x=>x.toFixed(0)).join(' × '):'—',depth:e.depthField?[e.depthField.width,e.depthField.height,e.depthField.slices].map(x=>x.toFixed(0)).join(' × '):'Off'};
   rows.visibility=!e.drawn||!e.depthField?'Slice lookup inactive':e.depthField.precomputed?'Using precomputed visibility':
    'Using cumulative depth'+(e.depthField.mode==='fractional-source-depth'?' for source depth':e.smokeHandoff?' for particle-origin smoke':e.gridAssist?.effective==='current-single-grid-extinction'?' for extinction assist':e.detail?.effective==='active'?' for volumetric detail':'');
   rows.trailCutoff=e.shutter?.cutoffMicro>0?'Suppressing dim trails':settings.shutterCutoffMicro>0?'Trail suppression inactive':'Trail suppression off';
   const ceiling=settings.maxFootprint,scale=settings.particleScale,smoke=settings.coverage.smoke;
   const extendsLimit=settings.acquisitionMode===2&&smoke.radius>1&&smoke.maxEmission>0&&smoke.maxFootprint>ceiling;
   const scaleCurve=settings.coverage.scale;
   const variableScale=scaleCurve.some(([,y])=>y!==1);
   rows.shapeLimit=ceiling>0?`At ${scale}× · ${(ceiling*scale).toFixed(2)} px ceiling`+(extendsLimit?` · smoke up to ${(smoke.maxFootprint*scale).toFixed(2)} px`:''):'No footprint ceiling';
   if(variableScale&&ceiling>0)rows.shapeLimit+=' · curve scales this limit';
   for(const [key,el] of stats)text(el,rows[key]);
   if(governorStatus){
    const dims=e.dims??current?.ambientBoundaryState?.()?.domain?.dims??[36,72,36];
    const limits=e.deviceLimits??null;
    const gov=resolveOpticalParticleGovernor(settings,{quality:governorSettings.quality,dims,limits,autoCapacity:governorSettings.autoCapacity});
    text(governorStatus,`Depth ${(settings.depthScale*100).toFixed(0)}% × ${settings.depthSlices} slices · smoke ${settings.smokeGridWidth}³ · bin ${gov.parcelParity.binSizeCells.toFixed(2)} Fine cells · pool ${settings.capacity.toLocaleString()}${gov.capacityStatus.saturated?' (GPU limit reached)':''}`);
   }
   if(renewalLabel){const r=population;const count=v=>Number.isFinite(v)?v.toLocaleString():'—';text(renewalLabel,r?.available?`Read at step ${r.state.step}; renewal at step ${r.renewal?.step??'—'}: ${count(r.active)} active / ${count(r.state.slots)} slots · ${count(r.evaluated)} current anchored evaluations · ${count(r.valid)} valid · ${count(r.placed)} placed${r.air?' · last air update '+count(r.air.placed)+' placed, '+count(r.air.deferred)+' deferred at capacity':''} · ${r.droppedBirths==null?count(r.overwritten)+' overwritten':count(r.droppedBirths)+' dropped at capacity'} · ${count(r.expired)} expired · ${count(r.escaped)} outside. Age ${r.age.min.toFixed(2)}–${r.age.max.toFixed(2)}, mean ${r.age.mean.toFixed(2)} reaction steps. Last population update Δsim ${r.renewal?.stepDelta??'—'}, Δreaction ${r.reactionDelta.toFixed(3)}. ${r.renewal?.tracked?'':'Renewal detail was not tracked at that update.'} Pool turnover ${r.overwriteUpdates===null?'—':r.overwriteUpdates.toFixed(1)+' updates at this placed-birth rate'}.`:r?.reason??'Population has not been read. Read once or enable live renewal readouts.');}

   const boundary=current?.ambientBoundaryState?.();
   const cohortActive=!!(e.liveCohort?.view&&e.liveCohort.view!=='off');
   const renderedShutter=e.shutter?.active;
   if(controlPolicy!==settings||smokeActive!==smokePolicy||!!e.opticalView?.manual!==manualPolicy||e.seedNeighborhood!==neighborhoodPolicy||cohortActive!==cohortPolicy||renderedShutter!==shutterPolicy){
    neighborhoodPolicy=e.seedNeighborhood;cohortPolicy=cohortActive;controlPolicy=settings;smokePolicy=smokeActive;manualPolicy=!!e.opticalView?.manual;shutterPolicy=renderedShutter;
    for(const key of ['emitterDepthScale','parcelDensity']){
     const input=fields.get(key)?.input;
     if(input)input.parentNode.style.display=(settings.acquisitionMode===2)?'grid':'none';
    }
    if(transferNote)text(transferNote,settings.coverage.gridTransfer?.enabled?
     'Carried heat sets the smoke-grid transfer ramp (Alt-P).':'Enable the carried-heat grid transfer curve (Alt-P) for cooling-driven smoke handoff.');
    unavailable=inactiveControls({...settings,lockIntegrationView:settings.lockIntegrationView||manualPolicy},neighborhoodPolicy==='paused-gather',cohortActive,renderedShutter,smokeActive);
   }
   for(const [key,{input,digits}] of fields){
    const disabled=(key in BOUNDARY_FIELDS&&!boundary)||unavailable.has(key);
    if(input.disabled!==disabled){input.disabled=disabled;input.style.opacity=disabled?'.4':'1';}
    if(key==='targetScale'&&e.budgets)input.max=String(e.budgets.maxTargetScale);
    if(key==='capacity'&&e.budgets)input.max=String(e.budgets.maxCapacity);
    if(host.controls.document.activeElement===input||input.classList.contains('scrubbing'))continue;
    const v=value(key,e,boundary);
    if(input.type==='checkbox'){input.checked=!!v;continue;}
    if(typeof v==='string'){if(input.value!==v)input.value=v;continue;}
    const next=Number.isFinite(v)?((key==='fillExtinction'||key==='shutterCutoffMicro'||key==='shutterFadeMicro'||key==='radius'||key==='verticalRadius'||key==='thicknessRadius'||key==='particleScale'||key==='emitterDepthScale')&&v>0&&v<10**-digits?String(v):v.toFixed(digits)):'';
    if(input.value!==next)input.value=next;
   }
  }
  function snapshotInputs(){
   const runtime=source(),effective=runtime.opticalParticleState(),reaction=effective.simulationReaction??reactionOverrides;
   const sourceControls={...sourceSettings};
   for(const key of Object.keys(SOURCE_FIELDS)){const v=authoredSourceValue(key);if(v!==undefined)sourceControls[key]=v;}
   const boundary=runtime.ambientBoundaryState?.()?.settings??boundaryOverrides;
   return structuredClone({
    ...forwarded,
    governor:governorSettings,
    lightSlice:{...lightSliceSettings,view:['held','advected'].includes(lightSliceSettings.view)?'fine':lightSliceSettings.view},
    packetLighting:packetSettings,integralView:directionView,
    particles:opticalParticleSettings({...runtime.opticalParticleSettings(),...reaction,carrierView:0}),
    simulationReaction:reaction,source:sourceControls,
    ...(Object.keys(boundary).length?{ambientBoundary:boundary}:{}),
    ...(lightingSettings?{sharedLighting:lightingSettings}:{}),
   });
  }
  const persist=()=>updateInputs({
   ...forwarded,
   governor:governorSettings,
   lightSlice:{...lightSliceSettings,view:['held','advected'].includes(lightSliceSettings.view)?'fine':lightSliceSettings.view},
   packetLighting:packetSettings,integralView:directionView,
   particles:settings,simulationReaction:reactionOverrides,source:sourceSettings,
   ...(Object.keys(boundaryOverrides).length?{ambientBoundary:boundaryOverrides}:{}),
   ...(lightingSettings?{sharedLighting:lightingSettings}:{}),
  });
  async function setPacketLighting(patch){
   const {enabled=packetSettings.enabled,...quality}={...packetSettings,...patch};if(typeof enabled!=='boolean')throw Error('Packet lighting enabled must be boolean');
   const next={enabled,...packetNetworkSettings(quality)};
   if(!packetOwner&&enabled){packetHelper=new Group();packetHelper.name='Packet lighting scene connection';packetHelper.userData.kaminosDocumentTransient=true;await session.attach(packetHelper,{owned:true,presentation:true,metadata:{source:'optical-particles:packet-lighting'}});packetOwner=createParticlePacketLighting({runtime:source,scene:()=>packetHelper.parent,onChange:()=>{session.redraw();sync();}});packetSupportView=createPacketSupportView(packetHelper);}
   if(Object.keys(patch).some(k=>k!=='view')){packetInspection=null;packetSupportView?.set(null,'off');}packetSettings=next;if(next.view==='off')packetSupportView?.set(null,'off');packetOwner?.configure(next);persist();record({kind:'particle.packet-lighting',settings:next});session.redraw();sync(true);return read();
  }
  function inspectPackets(){
   if(packetInspecting)return packetInspecting;packetInspecting=(async()=>{
   try{const owner=packetOwner,snapshot=await owner?.inspect();if(disposed||owner!==packetOwner)return {available:false,reason:'Packet owner changed'};
    packetInspection=snapshot?summarizePacketInspection(snapshot):{available:false,reason:'Packet lighting is off'};
    if(snapshot?.available&&packetSettings.mode==='material-packets'&&Object.entries(snapshot.settings).every(([k,v])=>k==='view'||packetSettings[k]===v))packetSupportView?.set(snapshot,packetSettings.view);
    session.redraw();sync();return snapshot?.available?{...packetInspection,view:packetSupportView?.read(),packets:Array.from(snapshot.packets),kernels:Array.from(snapshot.kernels),stats:Array.from(snapshot.stats),bounds:Array.from(snapshot.bounds),transform:snapshot.transform}:packetInspection;
   }finally{packetInspecting=null;}})();return packetInspecting;
  }
  function lightingRoute(){
   const owner=win.__kaminosSceneRadiance;
   if(!owner?.configureLiveLighting)return null;
   if(owner!==lightingOwner){
    lightingOwner=owner;lightingRestoreError=null;
    if(lightingSettings)try{owner.configureLiveLighting(lightingSettings);}catch(error){lightingRestoreError=error.message;}
   }
   return owner;
  }
  function setLighting(patch){
   const owner=lightingRoute();if(!owner)throw Error('No active shared hybrid lighting route');
   lightingSettings=owner.configureLiveLighting(patch);lightingRestoreError=null;
   persist();record({kind:'particle.distributed-lighting',settings:lightingSettings});session.redraw();
   return owner.liveLightingState();
  }
  function applyCoverageSettings(patch,{preview=false}={}){
   const next=opticalParticleSettings({...settings,...patch});
   source().setOpticalParticles(liveSettings(next));settings=next;
   if(Object.keys(patch).some(k=>GOVERNED_OPTICAL_SET.has(k)))governorSettings={...governorSettings,quality:'custom'};
   if(!preview)saveCoverage();session.redraw();
   return settings.coverage;
  }
  function setCoverage(coverage){
   if(!edits)return applyCoverageSettings({coverage});
   const before=coverageHistory.begin('Edit particle coverage');
   try{coverageHistory.preview({coverage});coverageHistory.finish(true,before);}
   catch(e){coverageHistory.finish(false,before);throw e;}
   return settings.coverage;
  }
  function saveCoverage(){persist();record({kind:'particle.coverage',coverage:settings.coverage});sync();}
  function commitOptions(patch,reactionOnly=false,{fromGovernor=false,nextGovernor=null}={}){
   if(Object.hasOwn(patch,'carrierView'))throw Error('Use setCarrierView for temporary inspection');
   const runtime=source(),runtimeState=runtime.opticalParticleState();
   const dims=runtimeState.dims??runtime.ambientBoundaryState?.()?.domain?.dims??[36,72,36];
   const limits=runtimeState.deviceLimits??null;
   let baseNext=opticalParticleSettings({...settings,...patch});
   if(!fromGovernor&&governorSettings.autoCapacity&&['emitterBirthsPerStep','burnTime','cooling','exchangeEmitterSubdivisions','airEnabled','airBand'].some(k=>Object.hasOwn(patch,k))){
    const resolved=resolveOpticalParticleGovernor(baseNext,{quality:'custom',dims,limits,autoCapacity:true,preservePoolHysteresis:true});
    baseNext=opticalParticleSettings({...baseNext,...resolved.capacityPatch});
   }
   const next=baseNext,reaction=Object.fromEntries(Object.entries(patch).filter(([key])=>REACTION_KEYS.includes(key)));
   const coverageEdit=!fromGovernor&&edits&&['coverage','pixelFloor','maxFootprint'].some(key=>Object.hasOwn(patch,key)),before=coverageEdit?coverageSlice(settings):null;
   if(coverageEdit)edits.assertCanRecordApplied(coverageTarget);
   const shared=!!runtimeState.simulationReaction;
   runtime.validateOpticalParticleBudget?.(next);runtime.setOpticalParticles(liveSettings(next));
   if(patch.showSeedNeighbors===true)setPaused(true);
   if(shared&&Object.keys(reaction).length)runtime.setParticleSimulationReaction(reaction);
   settings=next;reactionOverrides={...reactionOverrides,...reaction};
   if(nextGovernor)governorSettings=nextGovernor;
   else if(!fromGovernor&&Object.keys(patch).some(k=>GOVERNED_OPTICAL_SET.has(k)))governorSettings={...governorSettings,quality:'custom'};
   if(coverageEdit)edits.recordApplied(coverageTarget,before,coverageSlice(settings),'Edit particle coverage');
   persist();
   record(reactionOnly?{kind:shared?'simulation.reaction':'particle.reaction-fallback',values:reaction}:{kind:'optical-particles.settings',settings,simulationReaction:reactionOverrides});session.redraw();sync(true);return read();
  }
  function setGovernor(patch){
   const nextGov={...governorSettings,...patch,quality:normalizeQuality(patch?.quality??governorSettings.quality)};
   if(typeof nextGov.autoCapacity!=='boolean')throw Error('Invalid autoCapacity setting');
   const runtime=source(),runtimeState=runtime.opticalParticleState();
   const dims=runtimeState.dims??runtime.ambientBoundaryState?.()?.domain?.dims??[36,72,36];
   const limits=runtimeState.deviceLimits??null;
   const resolved=resolveOpticalParticleGovernor(settings,{
    quality:nextGov.quality,
    dims,limits,
    autoCapacity:nextGov.autoCapacity,
   });
   const delta={...resolved.opticalPatch,...resolved.capacityPatch};
   if(Object.keys(delta).length)return commitOptions(delta,false,{fromGovernor:true,nextGovernor:nextGov});
   governorSettings=nextGov;
   persist();record({kind:'particle.governor',governor:governorSettings});session.redraw();sync(true);return read();
  }
  function setReaction(patch){for(const key of Object.keys(patch))if(!REACTION_KEYS.includes(key))throw Error('Unknown particle reaction control '+key);return commitOptions(patch,true);}
  function setOptions(patch){return commitOptions(patch);}
  function setSource(patch){
   for(const [key,v] of Object.entries(patch))if(!['renderScale','raySteps'].includes(key)||!Number.isFinite(v)||v<=0)throw Error('Invalid source control '+key);
   const runtime=source();
   runtime.validateOpticalParticleBudget?.(settings,patch);
   applySource(runtime,patch);sourceSettings={...sourceSettings,...patch};persist();record({kind:'particle.source-controls',values:patch});session.redraw();sync(true);return read();
  }
  async function samplePopulation(){if(reading)return population;reading=true;lastPopulationRead=Date.now();try{const next=await source().sampleOpticalParticleStatistics();if(!disposed){population=next;sync();}return next;}finally{reading=false;}}
  function setAmbientBoundary(patch){
   applyBoundary(source(),patch);boundaryOverrides=mergeAmbientBoundaryPatch(boundaryOverrides,patch);
   persist();record({kind:'simulation.ambient-boundary',values:patch});session.redraw();sync(true);return read();
  }
  function suspendSmokeForInspection(){
   const runtime=source(),retained=Boolean(runtime.opticalParticleState().smokeHandoff);
   if(retained){
    if(runtime.clearOpticalParticleSmoke)runtime.clearOpticalParticleSmoke();
    else runtime.resetOpticalParticles();
   }
   if(settings.smokeHandoff)commitOptions({smokeHandoff:0});
   session.redraw();sync(true);return read();
  }
  function setPaused(paused){
   if(typeof paused!=='boolean')throw Error('Particle playback pause must be boolean');
   const runtime=source();
   if(win.kaminosScenePlayback?.setPaused)win.kaminosScenePlayback.setPaused(paused);
   else if(runtime.setSimulationPaused)runtime.setSimulationPaused(paused);
   else throw Error('This renderer does not expose simulation playback');
   record({kind:'particle.playback',paused});session.redraw();sync(true);return read();
  }
  async function setIntegralDirection(enabled){
   if(typeof enabled!=='boolean')throw Error('Integral direction mode must be boolean');
   if(!enabled){direction?.disable();directionView=null;source().setOpticalParticleView(null);persist();sync(true);return read();}
   if(!source().setOpticalParticleView)throw Error('This renderer does not expose an independent integral view');
   if(!direction)direction=await createParticleIntegralDirection({session,runtime:source,view:directionView??session.readView(),select:id=>win.kaminosSelection?.set([id],id),onChange:view=>{directionView=view;persist();}});
   direction.enable();directionView=direction.view();persist();sync(true);return read();
  }
  function setResidentVolume(patch){
   const runtime=source();
   if(!runtime.setOpticalParticleResidentVolume)throw Error('Whole-volume light is unavailable on this renderer');
   const previous=runtime.opticalParticleResidentVolume();
   runtime.setOpticalParticleResidentVolume(patch);
   residentOverride??={runtime,previous};
   session.redraw();return read();
  }
  function reseedResidentVolume(){
   source().reseedOpticalParticleResidentVolume();session.redraw();return read();
  }
  let residentStatus=null;
  const residentFields=[];
  function syncResident(e){
   if(!residentStatus)return;
   const v=e.residentVolume??{},s=source().opticalParticleResidentVolume?.()??{};
   for(const [key,input] of residentFields)if(input!==input.ownerDocument.activeElement&&!input.classList.contains('scrubbing')&&s[key]!==undefined)input.value=String(s[key]);
   const w=v.work;
   text(residentStatus,s.mode==='off'?'Off':v.effective===RESIDENT_VOLUME_ROUTE&&v.requested===s.mode&&w?
    'Step '+v.identity.step+' · '+w.retainedSections+' retained sections · '+(w.seedRays?'seed '+w.seedRays+' rays':w.freshRays?w.freshRays+' fresh rays / one batch':'reuse only')+' · '+(v.coverage.kind==='emitter-born'?'Emitter-born':'Camera-acquired')+' material; unsampled unknown · solids excluded' : v.reason??'Waiting for a current native material frame');
  }
  const cohortCockpit=createLiveCohortCockpit({runtime:source,session,document:host.controls.document,record,playback,setPaused,isBlocked:()=>Boolean(settings.smokeHandoff||source().opticalParticleState().smokeHandoff)});
  const cohortOperations=Object.fromEntries(Object.entries(cohortCockpit.operations).map(([key,fn])=>[key,(...args)=>{const out=fn(...args);sync();return out;}]));
  const operations={
   ...cohortOperations,setCarrierView,setGovernor,suspendSmokeForInspection,setResidentVolume,reseedResidentVolume,
   setLightSlice:lightSlice.configure,pickLightSliceHandle:lightSlice.pick,holdLightSlice:lightSlice.hold,trackLightSliceSource:lightSlice.trackSource,inspectLightSlice:lightSlice.inspect,
   setPacketLighting,inspectPackets,setIntegralDirection,setPaused,setAmbientBoundary,setOptions,setReaction,setSource,setCoverage,setLighting,samplePopulation,
   sampleEmitterSupport:()=>source().sampleOpticalParticleWork({fineSupport:true}),
   async measure(options={}){measurement=await source().measureOpticalParticleFrame(options);sync();return measurement;},
   reset(){source().resetOpticalParticles();session.redraw();sync(true);return read();},
   setRadius({axis,value:v}){if(!['horizontal','vertical','thickness'].includes(axis))throw Error('Unknown radius axis');if(!Number.isFinite(v)||v<=0)throw Error('Radius must be positive');if(axis==='thickness')return setOptions({thicknessRadius:v});const vertical=settings.radius*settings.stretch;return axis==='vertical'?setOptions({stretch:v/settings.radius}):setOptions({radius:v,stretch:vertical/v});}
  };
  function syncHud(e,force=false){
   if(!hud)return;hud.style.display=settings.hud?'block':'none';if(!settings.hud)return;
   const firstTiming=e.timings?.ok&&!hadTiming;hadTiming=!!e.timings?.ok;if(!force&&!firstTiming&&Date.now()-lastHud<250)return;lastHud=Date.now();
   const rect=current?.opticalParticleViewport?.()?.getBoundingClientRect?.();
   if(rect){
    hud.style.left=rect.left+'px';hud.style.top=rect.top+'px';hud.style.width=rect.width+'px';hud.style.height=rect.height+'px';
    const bars=['authoring-viewport-tools','experiment-toolbar','transform-bar','info-bar'].map(id=>host.controls.document.getElementById(id)).map(el=>el?.getBoundingClientRect?.()).filter(b=>b&&b.width>0&&b.height>0&&b.left<rect.right&&b.right>rect.left);
    const top=bars.filter(b=>b.top<rect.top+rect.height/2).reduce((v,b)=>Math.max(v,b.bottom),rect.top),bottom=bars.filter(b=>b.top>=rect.top+rect.height/2).reduce((v,b)=>Math.min(v,b.top),rect.bottom);
    hudTop.style.top=Math.max(2,top-rect.top+4)+'px';hudBottom.style.bottom=Math.max(2,rect.bottom-bottom+4)+'px';
   }
   const w=e.work??{},count=n=>Number.isFinite(n)?Math.round(n).toLocaleString():'—',r=workPopulation;const live=r?.available?`~${count(r.active)} in-domain @step ${r.step}`:'live count awaits grouping';
   text(hudTop,`${frameMs?frameMs.toFixed(1)+' ms presentation · ':''}step ${count(e.step)} · ${live} / ${count(e.slots)} slots · births ${count(settings.emitterBirthsPerStep)}/step · quality ${governorSettings.quality}`);
   const ex=e.exchange?.work,t=e.timings;const timingNames={airRetire:'retire air',air:'air',acquisition:'acq',exchangeSelect:'select',exchangeField:'field',exchangeGather:'gather',follow:'follow',update:'update',births:'birth',depthDeposit:'depth',gridExtinction:'fill',raster:'draw',shutterHistory:'history',shutterRaster:'trails',smokeAdvect:'smoke flow',smokeTransfer:'handoff',smokeMerge:'smoke merge',smokeMarch:'smoke march',smokeDepth:'smoke depth',smokeRaster:'smoke draw',resolve:'resolve',present:'present',referenceMarch:'march'};const timings=t?.ok?Object.entries(t.passes).filter(([name])=>name in timingNames).map(([name,ms])=>`${timingNames[name]} ${ms.toFixed(2)}`).join(' · ')+` ms @frame ${t.identity.frame}`:t?.reason??'GPU intervals pending';
   const field=e.exchange?.field,planned=e.exchange?.planned,fieldText=field?`${field.wholeSheet?'whole sheet @ '+field.spacing.toPrecision(3)+' · ':''}${field.nodeDims.join('×')}${field.patch?' + emitter '+field.patch.nodeDims.join('×')+' @ '+field.patch.spacing.toPrecision(3):''} @step ${field.step}`:'off',planText=planned&&field&&planned.nodeDims.join('×')!==field.nodeDims.join('×')?` → ${planned.nodeDims.join('×')} next`:'';
   const od=e.overdraw,odText=od?.effective==='active'?` · overdraw ${od.thinning==='active'?`thin≤${od.targetPx}px`:''}${od.thinning==='active'&&od.tightSupport==='active'?'+':''}${od.tightSupport==='active'?`tail=${od.tightSupportCutoff}`:''}`:'';
   text(hudBottom,`${e.air?.enabled?'air '+e.air.reason+' · '+count(e.air.slots)+' extra slots · ':''}field ${fieldText}${planText}${field?.wholeSheet&&r?.reducedNodes!=null?' · '+count(r.reducedNodes)+' reduced @'+r.reductionStep:''} · grouping ${ex?.grouping?'on':'held/off'} · exchange ${ex?.fieldGather?'on':'held/off'} · target ${e.targetSize?.join('×')??'—'} · depth ${e.depthField?[e.depthField.width,e.depthField.height,e.depthField.slices].join('×'):'off'}${odText} · ${(e.totalBytes/1048576||0).toFixed(1)} MiB\n${timings} · particle GPU intervals exclude shared simulation/lighting`);
  }
  const stop=session.onFrame(({deltaSeconds}={})=>{
   if(Number.isFinite(deltaSeconds)&&deltaSeconds>0)frameMs=frameMs===null?deltaSeconds*1000:frameMs*.9+deltaSeconds*100;
   const runtime=source(),rtState=runtime.opticalParticleState();
   cohortCockpit.update();lightSlice.tick();const v=rtState.residentVolume,s=runtime.opticalParticleResidentVolume?.();
   if(v?.effective!==RESIDENT_VOLUME_ROUTE||v.requested!==s?.mode)packetOwner?.tick();if(packetSettings.view!=='off'&&!packetInspecting&&packetOwner?.read().receipt?.available)void inspectPackets().catch(e=>{error=e.message;sync();});
   if(lightingSettings&&win.__kaminosSceneRadiance!==lightingOwner)lightingRoute();popups?.sync();
   direction?.sync();sync();syncResident(source().opticalParticleState());
   if(settings.hud&&current?.sampleOpticalParticleWork&&!workReading&&Date.now()-lastWorkRead>=1000){lastWorkRead=Date.now();workReading=true;void current.sampleOpticalParticleWork().then(r=>{if(!disposed){workPopulation=r;sync(true);}}).catch(e=>{error=e.message;}).finally(()=>{workReading=false;});}
   if(settings.renewalDiagnostics&&!reading&&Date.now()-lastPopulationRead>=1000)void samplePopulation().catch(e=>{error=e.message;sync();});
  });
  if(directionView)try{await setIntegralDirection(true);}catch(error){stop();await session.dispose();throw error;}
  if(lightSliceSettings.enabled)try{await lightSlice.configure(lightSliceSettings);}catch(error){stop();lightSlice.dispose();await session.dispose();throw error;}
  if(packetSettings.enabled)try{await setPacketLighting(packetSettings);}catch(error){stop();packetOwner?.dispose();await session.dispose();throw error;}

  return {read,operations,snapshotInputs,mount({root,document,invoke}){
   panel=root;let controlRoot=root;
   function section(label,parent=root){const fieldset=document.createElement('fieldset'),legend=document.createElement('legend');legend.textContent=label;fieldset.style.cssText='min-width:0;border:1px solid #555;border-radius:6px;padding:8px;margin:12px 0';fieldset.append(legend);parent.append(fieldset);controlRoot=fieldset;return fieldset;}
   function disclosure(label,parent=root){const d=document.createElement('details'),s=document.createElement('summary');s.textContent=label;s.style.cssText='cursor:pointer;font-weight:600;padding:6px 0';d.append(s);parent.append(d);controlRoot=d;return d;}
   function opticalStatus(key){
    const el=document.createElement('div');el.dataset.particleStat=key;el.style.cssText='font-size:12px;opacity:.8;margin:0 0 8px';
    stats.set(key,el);controlRoot.append(el);
   }
   function control(label,key,tooltip,{step=.1,digits=3,min=0,max,operation='setOptions'}={}){
    const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');
    grip.textContent=label;input.className='transform-input';input.dataset.particle=key;input.setAttribute('aria-label',label);
    input.type=['autoCapacity','airEnabled','fitShape','precomputeVisibility','autoCull','smokeHandoff','parcelDensity','showSeedNeighbors','enabled','showParticles','showRaymarch','renewalDiagnostics',...PARTICLE_WORK_FLAGS].includes(key)?'checkbox':'number';
    const fractions=['flowAlignment','referenceEmission','fillExtinction','exchangeStrength','emissionEdgeSoftness','extinctionEdgeSoftness','largeSupportFade','detailStrength','detailCoreShift','detailSmokeCarve','detailBurialFade','overdrawThinStrength','overdrawMinKeep'];
    if(input.type==='number'){input.step='any';input.min=String(min);if(max!==undefined||fractions.includes(key))input.max=String(max??1);drags.push(host.controls.installNumberDrag({input,grip,step}));}
    input.title=input.type==='number'?tooltip+' · Drag to adjust; click to type; Shift for fine; Esc to cancel.':tooltip;grip.title=tooltip;row.title=tooltip;
    fields.set(key,{input,digits});
    const apply=v=>invoke(operation,
     operation==='setGovernor'?{[key]:v}:
     operation==='setAmbientBoundary'?{[BOUNDARY_FIELDS[key]]:v}:
     operation==='setSource'?{[key==='sourceRenderScale'?'renderScale':'raySteps']:v}:
     operation==='setRadius'?{axis:key==='verticalRadius'?'vertical':key==='thicknessRadius'?'thickness':'horizontal',value:v}:
     key==='exchangeEmitterSubdivisions'&&settings.acquisitionMode===2?{exchangeWholeSheet:true,exchangeSpacing:0,exchangeCellSize:1,exchangeEmitterSubdivisions:v}:
     {[key]:key==='smokeHandoff'||key==='parcelDensity'?Number(v):v}
    );
    const accepted=()=>{error=null;sync();},failed=e=>{error=e.message;sync();};
    if(input.type==='number')drags.push(bindParticleNumber({input,read:()=>value(key,read().effective,current?.ambientBoundaryState?.()),apply,onAccepted:accepted,onError:failed,...(key==='smokeGridWidth'?{scrubCommit:'release',typedCommit:'release'}:{})}));
    else input.addEventListener('change',()=>apply(input.checked).then(accepted).catch(e=>{input.checked=!!value(key,read().effective,current?.ambientBoundaryState?.());failed(e);}));
    row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';input.style.cssText='width:100%;min-width:0;font-variant-numeric:tabular-nums';row.append(grip,input);controlRoot.append(row);
   }

   // 0. Collapsible Lighting header at top
   const lighting=document.createElement('details'),lightingTitle=document.createElement('summary'),lightingHost=document.createElement('div');
   lightingTitle.textContent='Lighting';
   lightingTitle.style.cssText='cursor:pointer;font-weight:600;padding:8px 0';
   lighting.append(lightingTitle,lightingHost);root.append(lighting);
   section('Captured light',lighting);
   control('Refresh light every N steps','lightRefreshEvery','Look up the shared incident light at existing carrier positions. 0 holds existing cached light. New emitter births still get initial illumination.',{step:1,digits:0});
   control('Captured light gain','scatteredGain','Multiplier on scattered illumination captured at particle birth, independently from intrinsic emission and smoke extinction.');
   control('Captured light lifetime (reference steps)','scatteredLife','E-folding lifetime of captured scattered illumination in legacy ray modes.',{step:1});

   notice=document.createElement('p');notice.setAttribute('role','status');notice.style.cssText='font-size:.85em';root.append(notice);
   if(document.body&&current?.opticalParticleViewport){hud=document.createElement('div');hud.setAttribute('aria-label','Live particle work');hud.style.cssText='position:fixed;pointer-events:none;z-index:90;color:#fff;font:11px ui-monospace,monospace;text-shadow:0 1px 2px #000;overflow:hidden';hudTop=document.createElement('div');hudBottom=document.createElement('div');hudTop.style.cssText='position:absolute;top:2px;left:6px;right:6px;background:#101820aa;padding:3px 5px';hudBottom.style.cssText='position:absolute;bottom:2px;left:6px;right:6px;background:#101820aa;padding:3px 5px;white-space:pre-wrap';hud.append(hudTop,hudBottom);document.body.append(hud);}
   if(document.body&&document.createElementNS)popups=mountParticleLivePopups({document,root,lightingHost,controls:host.controls,readCoverage:()=>settings.coverage,coverageHistory,readCarrierView:()=>carrierView,setCarrierView,readSmokeGrid:()=>current?.opticalParticleState().smokeHandoff,readHandoff:()=>settings,readSupport:()=>({pixelFloor:settings.pixelFloor,maxFootprint:settings.maxFootprint}),readSmokeAvailable:()=>settings.acquisitionMode===2&&!settings.debugView,readLighting:()=>{const state=lightingRoute()?.liveLightingState();return state&&{...state,restoreError:lightingRestoreError};},setLighting});

   // 1. Burner & entrainment
   const burnerSection=section('Burner & entrainment');
   control('Emitter births / step','emitterBirthsPerStep','New carriers from the current admitted emitter supply. A larger count divides the same supply more finely.',{step:16,digits:0});
   control('Mixing splits per Fine cell','exchangeEmitterSubdivisions','Subdivide each Fine fluid cell across the whole reacting sheet so mixing stays locked to grid resolution.',{step:1,digits:0,min:1});
   const velByKey=new Map(velocityControls.map(c=>[c[0],c]));
   for(const k of ['nozzleBlend','velocityMemory','velocityDecay','velocityExchange']){
    const [,label,tip,step,max]=velByKey.get(k);
    control(label,k,tip,{step:step??.05,digits:4,max});
   }
   const airByKey=new Map(airControls.map(c=>[c[0],c]));
   for(const k of ['airEnabled','airVolume']){
    const [,label,tip,bounds]=airByKey.get(k);
    control(label,k,tip,bounds);
   }
   disclosure('Nozzle, air sheet & exchange details',burnerSection);
   for(const k of ['apertureBirth','carryVelocity','nozzleLength','nozzleRoughness']){
    const [,label,tip,step,max]=velByKey.get(k);
    control(label,k,tip,{step:step??1,digits:4,max});
   }
   for(const k of ['airCapacity','airBand','airOxygenMin','airFuelMin','airLifetime']){
    const [,label,tip,bounds]=airByKey.get(k);
    control(label,k,tip,bounds);
   }
   control('Connected exchange','exchangeEnabled','Enable the field for material and slip exchange.');
   control('Exchange strength','exchangeStrength','Strength of material exchange by matched trilinear deposit and gather.',{step:.05});
   control('Exchange time (reference steps)','exchangeTime','Material response time across the subgrid field.',{step:.5});
   control('Exchange rate multiplier','exchangeRate','Scales heat, fuel, oxygen and soot exchange.',{step:.25});
   control('Heat exchange rate','exchangeHeat','Independent thermal exchange multiplier.',{step:.25});
   control('Fuel / oxygen exchange rate','exchangeSpecies','Independent exchange multiplier for fuel and oxidizer.',{step:.25});
   control('Soot exchange rate','exchangeSoot','Independent soot exchange multiplier.',{step:.25});
   control('Exchange every N sim steps','exchangeEvery','Cadence for material and slip exchange.',{step:1,digits:0,min:1});
   const inspectSupport=document.createElement('button'),supportResult=document.createElement('output');
   inspectSupport.textContent='Read fine peer share';
   inspectSupport.title='Fraction of exchange weight on the fine lattice supplied by other carriers.';
   inspectSupport.onclick=async()=>{inspectSupport.disabled=true;try{
    const r=await invoke('sampleEmitterSupport');
    supportResult.textContent=r.finePeerShare==null?'No occupied fine field':(100*r.finePeerShare).toFixed(1)+'% from peers at step '+r.fineFieldStep+' · '+r.reducedNodes.toLocaleString()+' nodes reduced';
   }catch(e){supportResult.textContent=e.message;}finally{inspectSupport.disabled=false;}};
   controlRoot.append(inspectSupport,supportResult);

   // 2. Reaction & spent smoke
   section('Reaction & spent smoke');
   control('Chemical burn time (reference steps)','burnTime','Shared Reactant mixing time for simulation and carried reactants.',{step:1,min:.01,operation:'setReaction'});
   control('Cooling time (reference steps)','cooling','Shared cooling e-folding time.',{step:1,min:.001,operation:'setReaction'});
   control('Reaction heat (simulation units)','heatRelease','Shared simulation heat of combustion per consumed fuel unit.',{step:.1,operation:'setReaction'});
   control('Soot yield','sootYield','Shared soot production per consumed fuel unit.',{operation:'setReaction'});
   control('Soot retirement time (reference steps)','smokeLife','Shared e-folding retirement time for soot.',{step:1,min:.001,operation:'setReaction'});
   control('Transfer spent smoke','smokeHandoff','Move cooled soot and heat into the separately advected smoke grid via the carried-heat transfer curve.');
   control('Smoke grid width (cells)','smokeGridWidth','Resolution across the Fine domain width; height follows its aspect ratio.',{step:1,digits:0,min:1});
   const editGrid=document.createElement('button');editGrid.type='button';editGrid.textContent='Edit grid transfer curve';
   editGrid.addEventListener('click',()=>popups?.showGridTransfer());
   transferNote=document.createElement('p');transferNote.style.cssText='font-size:12px;line-height:1.4;margin:6px 0;color:#b4cddd';
   const reset=document.createElement('button');reset.textContent='Clear particles and transferred smoke';reset.title='Clear both optical representations and begin collecting fresh observations.';reset.addEventListener('click',()=>invoke('reset'));
   controlRoot.append(editGrid,transferNote,reset);

   // 3. Carrier shape & tone (+ collapsed Kernel profile)
   const shapeSection=section('Particle shape');
   control('Particle scale','particleScale','Scale all drawn dimensions after the 1× floor and ceiling.',{step:.01,min:.00001});
   control('Width · X','radius','One radius across the flow in source cells.',{step:.01,min:.00001,operation:'setRadius'});
   control('Length · Y','verticalRadius','One radius along the flow in source cells.',{step:.01,min:.00001,operation:'setRadius'});
   control('Thickness · Z','thicknessRadius','One radius through the ribbon in source cells.',{step:.01,min:.00001,operation:'setRadius'});
   control('Fit shape at ceiling','fitShape','Shrink both projected axes together so a thin particle keeps its proportions.');
   opticalStatus('shapeLimit');
   control('Flame and smoke by volume','parcelDensity','Weight the live flame, mixed air and stored smoke by the volume carried.');
   control('Emitter optical depth ×','emitterDepthScale','Scales particle glow, scattered light and extinction.',{step:.01});
   control('Emission gain','gain','Multiplier on particle self-emission.');
   control('Extinction gain','opacity','Multiplier on the optical thickness of carried soot.');
   control('Flow alignment','flowAlignment','0 keeps the vertical axis; 1 aligns with transported flow.',{step:.05});
   disclosure('Kernel profile',shapeSection);
   const profileRow=document.createElement('label'),profile=document.createElement('select');profileRow.textContent='Footprint evaluation ';profile.dataset.particle='profileMode';profile.setAttribute('aria-label','Footprint evaluation');for(const [v,label] of [[0,'Fast Gaussian + soft edge'],[1,'Generalized falloff + soft edge']]){const option=document.createElement('option');option.value=String(v);option.textContent=label;profile.append(option);}fields.set('profileMode',{input:profile,digits:0});profile.addEventListener('change',()=>invoke('setOptions',{profileMode:Number(profile.value)}));profileRow.append(profile);controlRoot.append(profileRow);
   control('Emission profile falloff','emissionFalloff','Normalized emission power falloff (~0.55 canonical).',{step:.05});
   control('Emission edge softness','emissionEdgeSoftness','Smooth outer taper fraction on emission footprint (~0.5 canonical).',{step:.05});
   control('Extinction profile falloff','extinctionFalloff','Normalized soot extinction power falloff (~0.45 canonical).',{step:.05});
   control('Extinction edge softness','extinctionEdgeSoftness','Smooth outer taper fraction on extinction footprint (~0.6 canonical).',{step:.05});
   control('Optical cutoff','opticalCutoff','Skip a billboard before projection when contribution is at or below this threshold.',{step:.0001,digits:5});
   control('Large support weakening','largeSupportFade','Weakens optical contribution near the pixel ceiling.',{step:.05});
   const projectionRow=document.createElement('label'),projection=document.createElement('select'),projectionLabel=document.createElement('span');projectionLabel.textContent='Footprint projection';projection.dataset.particle='projection';projection.setAttribute('aria-label','Footprint projection');for(const [v,label] of [[1,'Local perspective'],[0,'Previous offset']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;projection.append(o);}fields.set('projection',{input:projection,digits:0});projection.addEventListener('change',()=>invoke('setOptions',{projection:Number(projection.value)}));projectionRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';projectionRow.append(projectionLabel,projection);controlRoot.append(projectionRow);
   control('Minimum support width (domain units)','supportFloor','Floor on birth-cell width used for spatial radius.',{step:.01});

   // 4. Optical quality governor (+ collapsed budget, boundary & inspection)
   const govSection=section('Optical quality governor');
   const qualRow=document.createElement('label'),qualSelect=document.createElement('select'),qualLabel=document.createElement('span');
   qualLabel.textContent='Optical quality';qualSelect.dataset.particle='opticalQuality';qualSelect.setAttribute('aria-label','Optical quality');
   for(const [v,label] of [['fast','Fast'],['balanced','Balanced'],['high','High'],['custom','Custom']]){const o=document.createElement('option');o.value=v;o.textContent=label;qualSelect.append(o);}
   fields.set('opticalQuality',{input:qualSelect,digits:0});
   qualSelect.addEventListener('change',()=>invoke('setGovernor',{quality:qualSelect.value}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;sync();}));
   qualRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';qualRow.append(qualLabel,qualSelect);controlRoot.append(qualRow);
   control('Auto-size particle & air pools','autoCapacity','Size carrier and air slot pools automatically from emitter birth rate, residence time and GPU storage limits.',{operation:'setGovernor'});
   governorStatus=document.createElement('p');governorStatus.style.cssText='font-size:12px;color:#b4cddd;margin:6px 0';controlRoot.append(governorStatus);

   disclosure('Optical budget & GPU diagnostics',govSection);
   control('Total particle slots','capacity','Base particle budget excluding extra air slots.',{step:1000,digits:0});
   const depthRow=document.createElement('label'),depthMode=document.createElement('select'),depthLabel=document.createElement('span');depthLabel.textContent='Particle depth integration';depthMode.dataset.particle='depthMode';depthMode.setAttribute('aria-label','Particle depth integration');
   for(const [v,label] of [[0,'Previous mixture'],[1,'Sliced mixture'],[2,'Source depth']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;depthMode.append(o);}fields.set('depthMode',{input:depthMode,digits:0});depthMode.addEventListener('change',()=>invoke('setOptions',{depthMode:Number(depthMode.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;depthMode.value=String(settings.depthMode);sync();}));depthRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';depthRow.append(depthLabel,depthMode);controlRoot.append(depthRow);
   control('Depth slices','depthSlices','Number of camera-depth bins.',{step:1,digits:0,min:1});
   control('Precompute slice visibility','precomputeVisibility','Share one visibility value across all sources in a depth cell.');
   opticalStatus('visibility');
   control('Depth field scale','depthScale','Visibility field width/height relative to Particle target.',{step:.05,min:.01});
   control('Particle target scale','targetScale','Resolution of particle optical accumulation relative to Fire output.',{step:.05,min:.01});
   control('Fire output scale','sourceRenderScale','Final fire canvas resolution relative to the viewport.',{step:.01,min:.1,operation:'setSource'});
   control('Reference ray steps','sourceRaySteps','Authored ray budget for the separate reference image.',{step:1,digits:0,min:1,operation:'setSource'});
   control('Cull inactive draw slots','autoCull','Build one GPU live-slot list for ordinary source and depth draws.');
   control('Overdraw thinning target (px)','overdrawTargetPx','Display-pixel 5σ diameter above which overlapping large carriers are stochastically thinned.',{step:1,digits:1});
   control('Thinning strength','overdrawThinStrength','Thinning exponent above the target diameter.',{step:.05,digits:2});
   control('Minimum keep fraction','overdrawMinKeep','Lower floor on per-carrier survival probability.',{step:.01,digits:4,min:.0001});
   control('Max survivor optical depth','overdrawMaxTau','Per-survivor peak optical ceiling.',{step:.05,digits:2,min:.01});
   control('Tight support cutoff','tightSupportCutoff','Relative kernel-tail cutoff in [0, 0.5].',{step:.01,digits:3,min:0,max:.5});
   const status=document.createElement('div');status.setAttribute('aria-label','Particle allocation');status.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:4px 12px;font-variant-numeric:tabular-nums;margin:12px 0';
   for(const [key,label] of [['smoke','Particle-origin smoke'],['target','Acquisition batch (px)'],['fresh','Fresh sample budget'],['output','Fire output (px)'],['particleTarget','Particle target (px)'],['depth','Depth field (px × slices)'],['population','Population grid'],['slots','Particle slots'],['memory','Optical buffers'],['step','Simulation step']]){const name=document.createElement('span'),v=document.createElement('span');name.textContent=label;v.dataset.particleStat=key;v.style.cssText='white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;font-family:monospace;min-width:0';status.append(name,v);stats.set(key,v);}
   controlRoot.append(status);
   const measure=document.createElement('button'),timing=document.createElement('pre');measure.textContent='Measure particle passes';timing.style.cssText='font-size:.75em;white-space:pre;overflow:auto;min-height:1.2em';measure.addEventListener('click',async()=>{measure.disabled=true;try{const r=await invoke('measure');timing.textContent=r.ok?Object.entries(r.passes).map(([name,ms])=>name.padEnd(12)+ms.toFixed(3)+' ms').join('\n')+'\n'+(r.paused?'Held draw (no simulation advance)':'Advancing draw')+'; intervals may include waits':r.reason;}catch(e){timing.textContent=e.message;}finally{measure.disabled=false;}});
   controlRoot.append(measure,timing);

   // 5. Boundary, playback & inspection (collapsible)
   const inspectDetails=disclosure('Boundary, playback & inspection');
   section('Ambient boundary',inspectDetails);
   control('Contact width (Fine cells)','ambientWidthCells','Side and floor air contact distance in Fine fluid cells, invariant to world scene scale. Zero removes it; the top remains passive outflow.',{step:.05,digits:3,operation:'setAmbientBoundary'});
   control('Air exchange time','ambientExchangeTime','E-folding time in reference steps at full air contact.',{step:.05,digits:4,operation:'setAmbientBoundary'});
   control('Boundary velocity damping','ambientVelocityDamping','Multiplier on side and floor braking.',{step:.05,digits:3,operation:'setAmbientBoundary'});
   section('Hold and inspect',inspectDetails);
   smokeInspectRow=document.createElement('div');smokeInspectRow.style.cssText='margin:6px 0;padding:6px;border:1px solid #6b5230;border-radius:4px';
   smokeInspectNote=document.createElement('p');smokeInspectNote.style.cssText='font-size:12px;line-height:1.4;margin:0 0 6px;color:#ffc181';
   const suspendSmokeBtn=document.createElement('button');suspendSmokeBtn.type='button';suspendSmokeBtn.dataset.particleAction='suspendSmokeForInspection';suspendSmokeBtn.textContent='Suspend spent smoke for inspection';
   suspendSmokeBtn.addEventListener('click',()=>invoke('suspendSmokeForInspection').catch(e=>{error=e.message;sync();}));
   smokeInspectRow.append(smokeInspectNote,suspendSmokeBtn);controlRoot.append(smokeInspectRow);
   pauseButton=document.createElement('button');pauseButton.type='button';pauseButton.setAttribute('aria-label','Pause or resume simulation and particles');pauseButton.addEventListener('click',()=>invoke('setPaused',!playback().paused).catch(e=>{error=e.message;sync();}));controlRoot.append(pauseButton);
   control('Lock optical view','lockIntegrationView','Pin the current splat planes and attenuation direction while orbiting.');
   directionButton=document.createElement('button');directionButton.type='button';directionButton.textContent=directionView?'Select integral direction':'Edit integral direction';directionButton.setAttribute('aria-label','Edit integral direction');directionButton.addEventListener('click',()=>invoke('setIntegralDirection',true).catch(e=>{error=e.message;sync();}));controlRoot.append(directionButton);
   const follow=document.createElement('button');follow.type='button';follow.textContent='Use viewing camera';follow.addEventListener('click',()=>invoke('setIntegralDirection',false).catch(e=>{error=e.message;sync();}));controlRoot.append(follow);
   section('Live source cohort',inspectDetails);
   cohortCockpit.mount(controlRoot,invoke,()=>{
    control('Neighborhood radius (Fine cells)','cohortRadiusCells','Half-width of the fresh gather box in Fine-grid cell widths.',{step:.05,digits:3,min:.001});
    control('Cohort footprint scale','cohortFootprintScale','Scale displayed footprints of cohort members.',{step:.1,digits:2,min:.01});
    control('Live GPU timings','liveTimings','Sample GPU pass intervals from ordinary presented frames.');
   });
   section('Display and output',inspectDetails);
   control('Carriers shown (%)','visiblePercent','Display a stable fraction of live carriers.',{step:1,digits:2,min:0,max:100});
   control('Gather neighbors while paused','showSeedNeighbors','With sparse or phase-filtered seeds, pausing shows nearby carriers from all phases.');
   control('Gather radius (fine cells)','seedRadiusCells','3D distance from the seed center in fine-grid cell widths.',{min:.001,step:.25});
   const phaseRow=document.createElement('label'),phase=document.createElement('select'),phaseLabel=document.createElement('span');
   phaseLabel.textContent='Reaction phase';phase.dataset.particle='phaseFilter';phase.setAttribute('aria-label','Reaction phase');
   for(const [v,label] of [[0,'All phases'],[1,'Actively burning'],[2,'Afterglow'],[3,'Quiet soot'],[4,'Burn not measured']]){const option=document.createElement('option');option.value=String(v);option.textContent=label;phase.append(option);}
   fields.set('phaseFilter',{input:phase,digits:0});
   phase.addEventListener('change',()=>invoke('setOptions',{phaseFilter:Number(phase.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;phase.value=String(settings.phaseFilter);sync();}));
   phaseRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';phase.style.width='100%';phaseRow.append(phaseLabel,phase);controlRoot.append(phaseRow);
   control('Active burn threshold','phaseBurnThreshold','Measured fuel burned per reference step cutoff.',{step:.01,digits:3});
   control('Afterglow threshold','phaseGlowThreshold','Intrinsic emission luminance cutoff.',{step:.01,digits:3});
   control('Enable particle collection','enabled','Run the particle pool.');
   control('Accept new particles','birthsEnabled','Hard birth gate including ambient air.');
   control('Display particles','showParticles','Draw the retained population.');
   control('Display grid march','showRaymarch','Display grid march underlay or full reference.');
   control('Grid underlay emission','referenceEmission','Grid intrinsic emission under particles.',{step:.05});
   const viewRow=document.createElement('label'),materialView=document.createElement('select'),viewLabel=document.createElement('span');viewLabel.textContent='Carried material view';materialView.dataset.particle='debugView';materialView.setAttribute('aria-label','Carried material view');
   for(const [v,label] of [[0,'Normal optical'],[1,'Fuel'],[2,'Heat'],[3,'Oxygen'],[4,'Soot'],[5,'Age'],[6,'Survival'],[7,'Grouping bins'],[8,'Exchange-neighborhood heat'],[9,'Fine-flow stretch']]){const item=document.createElement('option');item.value=String(v);item.textContent=label;materialView.append(item);}fields.set('debugView',{input:materialView,digits:0});materialView.addEventListener('change',()=>invoke('setOptions',{debugView:Number(materialView.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;materialView.value=String(settings.debugView);sync();}));viewRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';viewRow.append(viewLabel,materialView);controlRoot.append(viewRow);
   stretchLegend=document.createElement('div');stretchLegend.hidden=settings.debugView!==9;stretchLegend.style.cssText='font-size:.8rem;margin:4px 0 10px;';controlRoot.append(stretchLegend);
   section('Retained state, transport & telemetry',inspectDetails);
   control('Advance retained state','updateEnabled','Master retained update gate.');
   control('Burn and cool carried state','reactionEnabled','Run carried combustion and cooling.');
   control('Move centers with flow','transportEnabled','Move centers by flow, carried slip and rise.');
   control('Spatial grouping','groupingEnabled','Hard count/prefix/scatter gate.');
   control('Viewport telemetry','hud','Thin top and bottom viewport readouts.');
   control('Time every N presented frames','timingEvery','Cadence of passive GPU timestamp readback.',{step:1,digits:0,min:1});
   control('Grid flow transport','flow','Scales displacement from grid flow and carried slip.');
   control('Additional rise','rise','Extra upward particle acceleration driven by remaining heat.',{step:.001,digits:5});
   control('Velocity relaxation (reference steps)','drag','Time for additional particle velocity to relax.',{step:1,min:.001});
   control('Reaction support expansion','expansion','Fractional growth of radii as fuel burns.');
   control('Advanced maximum age (reference steps)','maxAge','Optional hard retirement cap.',{step:1});
   control('Live renewal readouts','renewalDiagnostics','Track retired carriers once per second.');
   const readPopulation=document.createElement('button');readPopulation.textContent='Read population now';readPopulation.addEventListener('click',()=>invoke('samplePopulation').catch(e=>{error=e.message;sync();}));renewalLabel=document.createElement('p');renewalLabel.dataset.particleStat='renewal';controlRoot.append(readPopulation,renewalLabel);

   // 6. Quarantined research harnesses (collapsed at bottom)
   const quarantine=disclosure('Quarantined research harnesses');
   lightSlice.mount(quarantine,document,invoke);
   section('Whole-volume light history',quarantine);
   for(const [key,label,choices] of [['mode','History',[['off','Off'],['held','Held light'],['advected','Carried light']]],['presentation','Show',[['smoke','Lit smoke only'],['flame','Flame and lit smoke']]],['attenuation','Extinction',[['seed','Hold seed'],['fine','Culled particles'],['fixed-grid','Fixed particle grid']]]]){
    const row=document.createElement('label'),input=document.createElement('select');input.setAttribute('aria-label',label);
    for(const [v,name] of choices){const op=document.createElement('option');op.value=v;op.textContent=name;input.append(op);}
    row.append(label+' ',input);controlRoot.append(row);residentFields.push([key,input]);
    input.addEventListener('change',()=>void invoke('setResidentVolume',{[key]:input.value}).catch(e=>text(residentStatus,e.message)));
   }
   for(const [key,label,delta] of [['refreshEvery','Refresh every N updates (0 holds)',1],['width','Receiver samples per axis',3],['extinctionGridWidth','Extinction grid width (cells)',1],['gain','Volume light gain',.05]]){
    const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');
    row.style.cssText='display:grid;grid-template-columns:1fr 6em;gap:8px;margin:5px 0';grip.textContent=label;input.type='number';input.step=delta;input.setAttribute('aria-label',label);
    input.value=String(source().opticalParticleResidentVolume?.()?.[key]??'');
    row.append(grip,input);controlRoot.append(row);residentFields.push([key,input]);
    drags.push(host.controls.installNumberDrag({input,grip,step:delta,...(delta>=1?{snap:Math.round}:{})}));
    drags.push(bindParticleNumber({input,read:()=>source().opticalParticleResidentVolume?.()?.[key],apply:v=>invoke('setResidentVolume',{[key]:v}),onAccepted:()=>syncResident(source().opticalParticleState()),onError:e=>text(residentStatus,e.message)}));
   }
   const seedVolume=document.createElement('button');seedVolume.textContent='Reseed history';seedVolume.addEventListener('click',()=>void invoke('reseedResidentVolume',{}));
   residentStatus=document.createElement('p');residentStatus.style.cssText='font:12px monospace';
   controlRoot.append(seedVolume,residentStatus);syncResident(source().opticalParticleState());

   section('Packet illumination',quarantine);
   for(const [key,label,choices] of [['mode','Lighting representation',[['material-packets','Current material packets'],['fine-reference','Fine material reference']]],['view','Packet support view',[['off','Off'],['packets','Packet bounds'],['emission','Emission shapes'],['extinction','Extinction shapes']]]]){
    const row=document.createElement('label'),name=document.createElement('span'),input=document.createElement('select');name.textContent=label;input.dataset.packetSetting=key;input.setAttribute('aria-label',label);for(const [v,lbl]of choices){const option=document.createElement('option');option.value=v;option.textContent=lbl;input.append(option);}row.style.cssText='display:grid;grid-template-columns:1fr 1.2fr;gap:12px;margin:8px 0';row.append(name,input);controlRoot.append(row);packetFields.push({key,input,row,role:key==='view'?'common':null});input.addEventListener('change',()=>void invoke('setPacketLighting',{[key]:input.value}).catch(e=>{error=e.message;sync();}));
   }
   for(const [key,label,step,min,role] of [['enabled','Use packet illumination',null],['packetWidth','Packets across volume width',1,1,'common'],['materialSubdivisions','Material strata per packet axis',1,1,'common'],['packetSmoothing','Material shape scale',.05,.001,'common'],['receiverBlend','Receiving blend scale',.05,.001,'common'],['receiverPatch','Near receiving patch scale',.05,.001,'common'],['supportSigmas','Material support cutoff (σ)',.1,.001,'common'],['receivers','Material receivers',1,1,'reference'],['sources','Source groups',1,1,'reference'],['width','Transverse samples per axis',1,1],['sections','Depth sections',1,1],['nearDirections','Near directions',1,1],['receiverRadius','Receiver support (Fine units)',.05,.001,'reference'],['nearRatio','Near angular split threshold',.05,.001],['gain','Incident light gain',.05,0]]){
    const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');grip.textContent=label;input.type=step===null?'checkbox':'number';input.setAttribute('aria-label',label);input.dataset.packetSetting=key;row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) minmax(7em,10em);gap:12px;align-items:center;margin:8px 0';row.append(grip,input);controlRoot.append(row);packetFields.push({key,input,row,role});
    if(step===null)input.addEventListener('change',()=>void invoke('setPacketLighting',{[key]:input.checked}).catch(e=>{error=e.message;sync(true);}));
    else{input.min=String(min);input.step=step===1?'1':'any';drags.push(host.controls.installNumberDrag({input,grip,step,...(step===1?{snap:v=>Math.max(1,Math.round(v))}:{})}));drags.push(bindParticleNumber({input,read:()=>packetSettings[key],apply:v=>invoke('setPacketLighting',{[key]:v}),onAccepted:()=>{error=null;sync(true);},onError:e=>{error=e.message;sync(true);}}));}
   }
   const inspect=document.createElement('button');inspect.textContent='Read actual packet supports';inspect.addEventListener('click',()=>void invoke('inspectPackets').catch(e=>{error=e.message;sync();}));controlRoot.append(inspect);
   packetStatus=document.createElement('p');packetStatus.setAttribute('role','status');packetStatus.dataset.packetLightingStatus='';controlRoot.append(packetStatus);

   section('Volumetric detail (Play 2)',quarantine);
   control('Detail strength','detailStrength','Amplitude of 3D volumetric curl-billow modulation.',{step:.05});
   const detailSpaceRow=document.createElement('label'),detailSpace=document.createElement('select'),detailSpaceLabel=document.createElement('span');
   detailSpaceLabel.textContent='Detail coordinates';detailSpace.dataset.particle='detailSpace';detailSpace.setAttribute('aria-label','Detail coordinates');
   for(const [v,label] of [[0,'Material-locked (per-carrier)'],[1,'World-coherent (buoyant scroll)']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;detailSpace.append(o);}
   fields.set('detailSpace',{input:detailSpace,digits:0});
   detailSpace.addEventListener('change',()=>invoke('setOptions',{detailSpace:Number(detailSpace.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;detailSpace.value=String(settings.detailSpace);sync();}));
   detailSpaceRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';detailSpace.style.width='100%';detailSpaceRow.append(detailSpaceLabel,detailSpace);controlRoot.append(detailSpaceRow);
   const detailTapsRow=document.createElement('label'),detailTaps=document.createElement('select'),detailTapsLabel=document.createElement('span');
   detailTapsLabel.textContent='Detail 3D taps';detailTaps.dataset.particle='detailTaps';detailTaps.setAttribute('aria-label','Detail 3D taps');
   for(const [v,label] of [[0,'Auto (0 / 1 / 2)'],[1,'1-tap slice'],[2,'2-tap chord']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;detailTaps.append(o);}
   fields.set('detailTaps',{input:detailTaps,digits:0});
   detailTaps.addEventListener('change',()=>invoke('setOptions',{detailTaps:Number(detailTaps.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;detailTaps.value=String(settings.detailTaps);sync();}));
   detailTapsRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';detailTaps.style.width='100%';detailTapsRow.append(detailTapsLabel,detailTaps);controlRoot.append(detailTapsRow);
   control('Detail 3D scale','detailScale','Spatial frequency of 3D curl-billow volume.',{step:.1,min:.05});
   control('Hot-core / cool-rim shift','detailCoreShift','Planckian temperature shift on warm intrinsic flame emission.',{step:.05});
   control('Soot extinction carving','detailSmokeCarve','Contrast of wispy soot extinction carving.',{step:.05});
   control('Burial contrast fade','detailBurialFade','Attenuated-contrast LOD fade.',{step:.05});

   section('Camera emission shutter',quarantine);
   const shutterRow=document.createElement('label'),shutterStyle=document.createElement('select');
   shutterRow.textContent='Trail appearance ';shutterStyle.dataset.particle='shutterStyle';shutterStyle.setAttribute('aria-label','Trail appearance');
   for(const [v,label] of [[0,'Neutral exposure'],[1,'Authored spark']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;shutterStyle.append(o);}
   fields.set('shutterStyle',{input:shutterStyle,digits:0});shutterStyle.addEventListener('change',()=>invoke('setOptions',{shutterStyle:Number(shutterStyle.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;sync();}));shutterRow.append(shutterStyle);controlRoot.append(shutterRow);
   control('Shutter duration (reference steps)','shutterSteps','Integrate up to two retained observations.',{min:0,max:2,step:.05});
   control('Flame draw fraction','shutterFraction','Stable sample of intrinsic emission.',{min:.001,max:1,step:.01});
   control('Dim trail cutoff (millionths)','shutterCutoffMicro','Skip segments below cutoff.',{step:.1,digits:4});
   control('Trail fade width (millionths)','shutterFadeMicro','Fade width above cutoff.',{step:.05,digits:4});
   opticalStatus('trailCutoff');
   control('Travel limit (footprint widths)','shutterWidths','Maximum screen travel.',{min:0,step:.1});
   control('Spark core width','shutterCore','Core radius relative to neutral footprint.',{min:.001,max:1,step:.01});
   control('Spark halo fraction','shutterHalo','Fraction of spark emission in outer halo.',{min:0,max:1,step:.01});
   control('Spark head bias','shutterHead','Weighting toward current end.',{min:0,max:1,step:.01});
   control('Spark tail width','shutterTaper','Oldest core radius relative to current core.',{min:.001,max:1,step:.01});

   section('Quarantined peer fade & legacy exchange',quarantine);
   for(const [key,label,tip,step] of reactingFadeControls)control(label,key,tip,{step:step??1,digits:5,...(key==='reactingFadeStrength'?{max:1}:{})});
   fadeStatus=document.createElement('output');fadeStatus.dataset.reactingFadeStatus='';fadeStatus.title=reactingFadeStatusHelp;controlRoot.append(fadeStatus);
   control('Fine exchange over whole sheet','exchangeWholeSheet','Divide field spacing across the whole volume.');
   control('Refine exchange near emitter','exchangeRefineEmitter','Local emitter patch exchange (legacy when whole-sheet is off).');
   control('Emitter extent (padding in coarse cells)','exchangeEmitterPadding','Padding around source for local refinement.',{step:.25});
   control('Field spacing (domain units; 0 = cells)','exchangeSpacing','Legacy world-unit field spacing (0 locks to Fine cells).',{step:.01});
   control('Exchange cell size (Fine cells)','exchangeCellSize','Base field spacing in Fine-cell widths.',{step:.25});
   control('Fill missing extinction','fillExtinction','Add positive gap between single-grid foreground extinction and particle prefix.',{step:.05});
   control('Extinction slack','extinctionSlack','Allowed cumulative optical-depth difference before grid assist.',{step:.05});
   const assistRow=document.createElement('label'),assistView=document.createElement('select');assistView.dataset.particle='extinctionView';assistView.setAttribute('aria-label','Extinction view');for(const [v,label] of [[0,'Normal'],[1,'Missing extinction'],[2,'Suppressed light']]){const item=document.createElement('option');item.value=String(v);item.textContent=label;assistView.append(item);}fields.set('extinctionView',{input:assistView,digits:0});assistView.addEventListener('change',()=>invoke('setOptions',{extinctionView:Number(assistView.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;assistView.value=String(settings.extinctionView);sync();}));assistRow.append('Extinction view ',assistView);controlRoot.append(assistRow);

   sync();
   removeSearch=win.kaminosCommandSearch?.register?.(particleSearch(root,fields,popups));
  },async dispose(){
   disposed=true;removeSearch?.();stop();
   try{
    cohortCockpit.dispose();releaseResidentVolume();lightSlice.dispose();packetSupportView?.dispose();packetOwner?.dispose();popups?.dispose();
    if(edits){await edits.waitForReplay();if(edits.hasHistoryEntry(coverageTarget))edits.discard(entry=>entry.id===coverageTarget,{preserveUnrelatedActive:true});edits.unregister(coverageTarget);}
   }finally{
    if(lightingOwner===win.__kaminosSceneRadiance)lightingOwner?.configureLiveLighting(null);
    hud?.remove();drags.forEach(x=>x?.dispose?.());
    try{
     if(current){
      current.setOpticalParticles(previous.particles);
      current.setSplitIntegral(previous.split);
      current.setOpticalParticleView?.(previous.integralView??null);
      if(previous.boundary&&current.setAmbientBoundary)current.setAmbientBoundary(previous.boundary);
     }
    }finally{await session.dispose();}
   }
  }};
 }
};
