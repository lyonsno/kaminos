import {createLiveCohortCockpit} from './particle-live-cohort-cockpit.mjs';
import {createParticleLightSliceCockpit} from './particle-light-slice-cockpit.mjs';
import {createParticleIntegralDirection} from './particle-integral-direction.mjs';

import {createWorkerParticleExperiment} from './worker-particle-controls.mjs';
import {opticalParticleSettings} from '../volume-optical-particles.mjs';
import {particleProposalShares} from '../volume-particle-acquisition.mjs';
import {PARTICLE_WORK_FLAGS} from '../volume-particle-work.mjs';
import {bindParticleNumber} from '../particle-number-control.mjs';
import {mountParticleLivePopups} from './particle-live-popups.mjs';
import {Group} from '../lib/three.core.js';
import {createParticlePacketLighting} from '../particle-packet-lighting.mjs';
import {createPacketSupportView,summarizePacketInspection} from '../particle-packet-support-view.mjs';
import {RESIDENT_VOLUME_ROUTE} from '../particle-resident-volume.mjs';
import {packetNetworkSettings,isOblique} from '../volume-packet-network.mjs';
import {obliqueHistoryBudget} from '../volume-oblique-receiver-reuse.mjs';
const SOURCE_FIELDS={renderScale:'volume-render-scale',raySteps:'volume-steps'};
const BOUNDARY_FIELDS={ambientWidthWorld:'widthWorld',ambientExchangeTime:'exchangeTime',ambientVelocityDamping:'velocityDamping'};
const REACTION_KEYS=['burnTime','cooling','heatRelease','sootYield','smokeLife'];
function inactiveControls(settings,inspectingNeighbors,cohortActive=false){
   const mode=settings.acquisitionMode,emitter=mode===2,focused=mode===1,ray=mode!==2;
   const acquiring=ray&&settings.acquisitionEnabled,following=focused&&acquiring&&settings.groupingEnabled;
   return new Set([
    ...(!ray?['acquisitionEnabled','scatteredLife','depthSupport']:[]),
    ...(!acquiring?['acquisitionEvery','acquisitionSamples','refresh','fineAcquisition','filmJitter','fineCoverage','coarseCoverage','sourceBias','sourceHistory','sourceMargin']:[]),
    ...(!focused?['acquisitionSamples','filmJitter','fineCoverage','coarseCoverage','sourceBias','sourceHistory','sourceMargin']:[]),
    ...(mode!==0?['fineAcquisition']:[]),
    ...(!following?['followFraction','followJitter','followFuel','followHeat','followSmoke']:!settings.followFraction?['followJitter','followFuel','followHeat','followSmoke']:[]),
    ...(!emitter?['emitterBirthsPerStep']:[]),
    ...(settings.capacity?['populationWidth','populationHeight']:[]),
    ...(settings.capacity||settings.populationWidth&&settings.populationHeight?['spacing']:[]),
    ...(!settings.updateEnabled?['transportEnabled','reactionEnabled']:[]),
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
function renderedParticleLight(frame){
 if(frame.effective!=='world-optical-particles')return 'No particle draw reported';
 if(frame.settings?.showParticles===false||frame.settings?.debugView>0||frame.packetIncident?.reason==='hidden-or-diagnostic')return 'Hidden or diagnostic particle view';
 const route=frame.lightSliceView;
 if(route==='resident-volume-flame'||route==='resident-volume-smoke'){
  const mode=frame.residentVolume?.requested;
  return 'Whole-volume history'+(mode==='advected'?' (carried)':mode==='held'?' (held)':'');
 }
 if(route==='selected-beam-scattering-only'||route==='selected-resident-beam-scattering-only')return 'Moving light slice';
 if(frame.packetIncident?.effective==='packet-incident-only')return 'Packet field';
 if(frame.packetIncident?.effective==='legacy-light'&&(!route||route==='off'))return frame.packetIncident.reason==='packet-source-expired'?'Carried particle light (packet field expired)':'Carried particle light';
 return 'Unreported';
}
export default {
 createWorker:createWorkerParticleExperiment,

 id:'optical-particles',title:'A Reactive Lagrangian Optical Integrator for Subgrid Flame Super-Resolution',
 async create({host,inputs={},record,updateInputs,createPacketLighting=createParticlePacketLighting}){
  let settings=opticalParticleSettings({enabled:true,...inputs.particles});
  // Beaming's worker settings travel with its scene address, but are not a
  // recipe for the shared field. Preserve them for a round trip to that branch.
  const {particles:_particles,simulationReaction:_reaction,source:_source,ambientBoundary,sharedLighting,lighting,integralView:_integralView,packetLighting:_packetLighting,lightSlice:_lightSlice,...forwarded}=inputs;
  const {enabled:packetEnabled=false,...packetQuality}=inputs.packetLighting??{};
  let measurementText=null,reuseMeasurements=null,readingMeasurements=false,lastMeasurementTime=-Infinity;
  let packetSettings={enabled:packetEnabled,...packetNetworkSettings(packetQuality)},packetOwner=null,packetHelper=null,packetStatus=null,packetInspection=null,reuseInspection=null,reuseText=null,reuseButton=null,packetSupportView=null,packetInspecting=null;const packetFields=[];
  const legacyShared=lighting&&['intervalMs','environmentBlur','lightSurfaces','volumeGrid','sourceGrid'].some(key=>Object.hasOwn(lighting,key))
   &&!['width','transportWidth','filterLength','padding','supportSigmas','albedo','mode'].some(key=>Object.hasOwn(lighting,key));
  if(lighting&&!legacyShared)forwarded.lighting=lighting;
  let boundaryOverrides={...ambientBoundary};
  let sourceSettings={...inputs.source},lightingSettings=sharedLighting??(legacyShared?lighting:null),lightingOwner=null,lightingRestoreError=null,popups=null;
  let reactionOverrides={...Object.fromEntries(Object.entries(inputs.particles??{}).filter(([key])=>(inputs.particles?.materialStateVersion===1?REACTION_KEYS:["burnTime","cooling","heatRelease"]).includes(key))),...inputs.simulationReaction};
  await host.volume?.ready;const session=await host.scene.open(),win=host.controls.document.defaultView;
  let current=null,previous=null,panel,notice,error=null,measurement=null,proposalLabel,renewalLabel,population=null,reading=false,lastPopulationRead=0,disposed=false,workPopulation=null,workReading=false,lastWorkRead=0,hud=null,hudTop=null,hudBottom=null,lastHud=0,frameMs=null,hadTiming=false,pauseButton=null,direction=null,directionView=inputs.integralView??null,directionButton=null;const drags=[],fields=new Map(),stats=new Map();
  let residentOverride=null;
  function releaseResidentVolume(){
   const owner=residentOverride;residentOverride=null;
   if(owner)owner.runtime.setOpticalParticleResidentVolume(owner.previous);
  }
  function source(){const next=win.__kaminosVolumePrototype;if(!next?.opticalParticleState)throw Error('This revision does not supply the particle controls');
   if(next!==current){if(current)try{releaseResidentVolume();current.setOpticalParticles(previous.particles);current.setSplitIntegral(previous.split);current.setOpticalParticleView?.(previous.integralView??null);}catch{}current=next;previous={particles:next.opticalParticleSettings(),split:next.splitIntegralSettings(),integralView:next.opticalParticleView?.()??null};next.setOpticalParticles(settings);if(Object.keys(sourceSettings).length)applySource(next,sourceSettings);if(Object.keys(reactionOverrides).length&&next.opticalParticleState().simulationReaction)next.setParticleSimulationReaction(reactionOverrides);const shared=next.opticalParticleState().simulationReaction;if(shared){settings=opticalParticleSettings({...settings,...shared});next.setOpticalParticles(settings);}projectReaction(shared);if(Object.keys(boundaryOverrides).length)applyBoundary(next,boundaryOverrides);}return current;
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
    if(input)input.value=boundary.settings[key]===null?'':String(boundary.settings[key]);
   }
   return boundary;
  }
  function applySource(runtime,patch){
   runtime.validateOpticalParticleBudget?.(settings,patch);
   const elements=[];
   // Native events reread the whole cockpit: seat every restored value first.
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
  const read=()=>({settings,lightSlice:lightSlice.read(),packetInspection,reuseInspection,reuseMeasurements,packetLighting:packetOwner?.read()??{enabled:packetSettings.enabled,settings:packetSettings,phase:'off'},integralView:directionView,integralDirectionObject:direction?.asset.id??null,playback:playback(),ambientBoundary:source().ambientBoundaryState?.()??null,effective:source().opticalParticleState(),proposal:{...particleProposalShares(settings),conditionalOn:settings.acquisitionMode===2?null:'no-accepted-tracking',trackingAttemptFraction:settings.acquisitionMode===2?null:settings.followFraction,acceptedTrackingFraction:null},population,workPopulation,error,measurement});
  function authoredSourceValue(key){
   const node=host.controls.document.getElementById(SOURCE_FIELDS[key]),value=Number(node?.value);
   return Number.isFinite(value)&&value>0?value:sourceSettings[key];
  }
  const value=(key,e,boundary)=>key in BOUNDARY_FIELDS?(key==='ambientWidthWorld'?boundary?.effective.widthWorld:boundary?.settings[BOUNDARY_FIELDS[key]]):key==='sourceRenderScale'?authoredSourceValue('renderScale')??e.sourceRenderScale:key==='sourceRaySteps'?authoredSourceValue('raySteps')??e.sourceRaySteps:key==='verticalRadius'?settings.radius*settings.stretch:key==='radius'?settings.radius:e.simulationReaction&&REACTION_KEYS.includes(key)?e.simulationReaction[key]:settings[key];
  const text=(el,next)=>{if(el.textContent!==next)el.textContent=next;};
  let controlPolicy,manualPolicy,neighborhoodPolicy,cohortPolicy,unavailable,stretchLegend,packetBudget,budgetSettings;
  function sync(force=false){if(!panel)return;let e;try{e=read().effective;}catch(err){error=err.message;e={};}
   if(packetStatus){const state=packetOwner?.read(),r=state?.receipt;const actual=packetInspection?.available?` · ${packetInspection.activePackets} occupied / ${r?.packetCapacity??'?'} · ${packetInspection.emittingPackets} emitting · supports at step ${packetInspection.identity.step}`:'';packetStatus.textContent=state?.error??`${state?.phase??'off'}${r?.available?(state.settings.mode==='material-packets'?` · ${r.packetDims.join(' × ')} packet capacity · ${r.settings.materialSubdivisions}³ material strata/packet`:' · '+r.settings.receivers+(isOblique(r.settings.mode)&&r.settings.receiverPlacement==='spatial'?' spatial':' moving')+' receivers · '+r.settings.sources+' source groups')+' · '+r.settings.width+'² transverse rays · '+r.settings.sections+' sections · step '+r.identity.step:''}${actual}`;}
   const oblique=isOblique(packetSettings.mode),history=packetSettings.mode==='oblique-history';
   if(packetBudget&&budgetSettings!==packetSettings){
    budgetSettings=packetSettings;packetBudget.hidden=!history;
    if(history){
     const {paths,raysPerPath}=obliqueHistoryBudget(packetSettings);
     const cost=raysPerPath.toLocaleString('en-US')+(raysPerPath===1?' ray':' rays');
     packetBudget.textContent=!packetSettings.freshRays?'Refresh held (zero budget)':paths===0?
      '0 fresh paths: '+cost+' required for one':'Up to '+paths+' fresh '+(paths===1?'path':'paths')+' per step · '+cost+' per path';
     packetBudget.style.color=!paths&&packetSettings.freshRays?'#ffc878':'';
    }
   }
   if(oblique&&packetStatus){
    const work=packetOwner?.read().receipt?.work;
    if(work?.historySlots){
     const rays=packetSettings.width**2;
     packetStatus.textContent+=' · '+work.acquisitionBundles+' acquisition slots ('+work.acquisitionBundles*rays+' rays) · '+work.auditBundles*rays+' extra audit rays';
     if(history)packetStatus.textContent+=' · '+work.historySlots+' source slots per receiver';
     else if(work.awaitingMatchedStep)packetStatus.textContent+=' · Waiting for a previous simulation step with matching sampling';
    }
   }
   if(measurementText){
    measurementText.hidden=!oblique;
    measurementText.style.display=oblique?'block':'none';
    const active=packetOwner?.read().receipt,stamp=reuseMeasurements?.identity;
    const sample=active?.available&&stamp?.epoch===active.identity.epoch?reuseMeasurements?.measurements:null;
    const waiting=history&&sample?.connections===0&&playback().paused?' · Paused':'';
    text(measurementText,!packetSettings.enabled?'Packet lighting off':!sample?(reuseMeasurements?.reason??'Awaiting measurements'):
     'Step '+stamp.step+' · '+sample.distinct+' distinct paths\n'+sample.connections+'/'+sample.slots+' connections\nPeak reuse '+sample.maxReuse+(waiting||' · Borrowed field'));
   }
   if(reuseText){
    reuseButton.hidden=!oblique;reuseText.hidden=!oblique;
    const rows=reuseInspection?.rows?.filter(r=>r.valid)??[];
    const difference=r=>r.fresh?Math.abs(r.borrowed[0]-r.fresh[0]):-1;
    const sample=rows.reduce((best,r)=>!best||(packetSettings.freshAudit?difference(r)>difference(best):r.age>best.age)?r:best,null);
    reuseText.textContent=!reuseInspection?'':!sample?(reuseInspection.reason??'No measured paths at inspected step '+reuseInspection.identity?.step):
     'Step '+reuseInspection.identity.step+' · '+rows.length+'/'+reuseInspection.rows.length+' connections · '+reuseInspection.measurements.distinct+' distinct paths · '+(sample.fresh?'largest red difference':packetSettings.freshAudit?'audit unavailable':'oldest')+': receiver '+sample.receiver+' ← donor '+sample.donor+' · source '+sample.source+' · age '+sample.age+' steps · direction ('+sample.direction.map(x=>x.toFixed(2)).join(', ')+') · retained'+(sample.fresh?' / fresh':'')+' RGB '+[sample.borrowed,sample.fresh].filter(Boolean).map(v=>v.map(x=>x.toPrecision(3)).join(', ')).join(' / ');
    if(reuseInspection?.acquisitions){
     const accepted=reuseInspection.acquisitions.length,rejected=reuseInspection.rejected.length;
     const previous=rows.filter(v=>v.priorSampling).length;
     if(previous)reuseText.textContent+=' · '+previous+' from earlier sampling settings';
     reuseText.textContent+=' · '+(accepted+rejected)+' requested · '+accepted+' accepted · '+rejected+' rejected';
    }
    const draw=reuseInspection?.draw;if(draw)reuseText.textContent+=' · '+draw.submitted.toLocaleString()+' particle–beam instances submitted across all beams ('+(draw.fallback?'capacity fallback':'compacted')+')';
   }
   for(const {key,input,row,role} of packetFields){
    row.hidden=role==='common'&&packetSettings.mode!=='material-packets'||role==='reference'&&packetSettings.mode==='material-packets'||
     role==='reuse'&&!oblique||role==='angular'&&oblique||role==='history'&&!history||role==='audit'&&(!oblique||!packetSettings.freshAudit);
    row.style.display=row.hidden?'none':'grid';
    if(key==='receivers')text(row.children[0],oblique?'Receivers':'Material receivers');
    if(key==='receiverRadius'){
     const label=oblique?'Reconstruction radius (Fine units)':'Receiver support (Fine units)';
     if(row.children[0].textContent!==label||!input.title){
      text(row.children[0],label);input.setAttribute('aria-label',label);
      row.title=input.title=oblique?'Distance over which the receiver contributes incident light to surrounding smoke.':
       'Support for reconstruction and the transverse half-size of near-source queries.';
     }
    }
    if(key==='reuseEvery')text(row.children[0],history?'Age priority scale (sim steps)':'Donor refresh (sim steps)');
    if(key==='reuseDisplay')text(input.children[0],history?'Retained sum':'Borrowed from neighbor');
    if(host.controls.document.activeElement===input||input.classList.contains('scrubbing'))continue;
    if(input.type==='checkbox')input.checked=packetSettings[key];else input.value=String(packetSettings[key]);
   }
   if(renderedLightStatus){
    text(renderedLightStatus,'Particle scattering (last draw): '+renderedParticleLight(e));
    const receipt=packetOwner?.read().receipt,canInspect=packetSettings.enabled&&receipt?.available&&receipt.settings?.mode===packetSettings.mode;
    supportButton.hidden=packetSettings.mode!=='material-packets';supportButton.disabled=!canInspect;
    reuseButton.disabled=!canInspect;
   }
   projectReaction(e.simulationReaction);
   if(pauseButton){const held=playback().paused;pauseButton.textContent=held?'Resume simulation and particles':'Pause simulation and particles';pauseButton.setAttribute('aria-pressed',String(held));}
   if(directionButton)directionButton.textContent=directionView?'Select integral direction':'Edit integral direction';
   syncHud(e,force);
   if(stretchLegend){
    stretchLegend.hidden=settings.debugView!==9;
    const m=e.stretch;
    const source=m?.fieldStep==null?'No Fine field offered for this view. Advance carriers with flow enabled.':
     `${m.status==='held'?'Held · ':''}Fine field at step ${m.fieldStep} offered to carriers at step ${m.fromStep}. Only non-gray carriers were measured. Flow ${m.flow}, backtrace ${m.backtrace}, reference time scale ${m.referenceStepScale}.`;
    text(stretchLegend,`Gray: unmeasured · Blue: no widening · Warm: widening. ${source}`);
   }
   text(notice,error??e.shutter?.reason??(e.opticalView?.manual?'Manual integral direction: use the selected arrow’s native Rotate or Move tool. The viewing camera is independent; reference march and grid extinction assist are suspended.':settings.lockIntegrationView?'Optical view locked: orbit to inspect the fixed splat planes and attenuation direction. Scene solids clip the viewing camera; the reference march and extinction assist are suspended.':settings.debugView===8&&!e.exchange?.field?.valid?'Exchange field has not been built. Advance with connected exchange enabled to inspect its neighborhood heat.':e.gridAssist?.effective==='unavailable'?'Extinction assist unavailable: '+e.gridAssist.reason:e.effective==='world-optical-particles'?(e.simulationReaction?'':'This basin’s Reactant law is inactive; carried material uses the authored particle reaction values.'):e.reason??'Waiting for the fire volume.'));
   const rows={smoke:e.smokeHandoff?`${e.smokeHandoff.shape.join(' × ')} · ${e.smokeHandoff.transferring?'transferring':'retained'} · ${e.smokeHandoff.lighting}`:'Off',particleTarget:e.targetSize?e.targetSize.map(x=>x.toFixed(0)).join(' × '):'—',population:e.populationSize?e.populationSize.map(x=>x.toFixed(0)).join(' × '):'—',target:e.width?`${e.width.toFixed(0)} × ${e.height.toFixed(0)}`:'—',slots:e.slots?.toFixed(0)??'—',memory:e.totalBytes?`${(e.totalBytes/1048576).toFixed(1)} MiB`:'—',step:e.step?.toFixed(0)??'—',fresh:e.freshSamples?.toFixed(0)??'—',output:e.outputSize?e.outputSize.map(x=>x.toFixed(0)).join(' × '):'—',depth:e.depthField?[e.depthField.width,e.depthField.height,e.depthField.slices].map(x=>x.toFixed(0)).join(' × '):'Off'};
   for(const [key,el] of stats)text(el,rows[key]);
   if(proposalLabel){if(settings.acquisitionMode===2){
    const m=e.emitter,l=m?.light;
    text(proposalLabel,m?.effective==='admitted-immersed-source'? `From current emitter supply · ${m.birthsRequested} births requested on this draw · Incident light: ${l?.effective??'unavailable'}${l?.lastStep==null?'':' (last sampled at step '+l.lastStep+')'}`:
     'Advance one Fine grid with one admitted immersed emitter to emit carriers. Existing carriers can continue when the source is off.');
   }else{if(!settings.acquisitionEnabled){text(proposalLabel,'Fresh ray evaluations are off. Enable Evaluate fresh observations to resume new ray births.');}else{const p=particleProposalShares(settings),follow=`Tracking attempts ${(100*settings.followFraction).toFixed(1)}% of fresh rays; accepted tracking depends on material activity, camera view and scene depth. `;text(proposalLabel,follow+(p.source===null?'Otherwise use camera-stratified placement.':`When tracking is not accepted, camera proposals: Source ${(100*p.source).toFixed(1)}% · Fine ${(100*p.fine).toFixed(1)}% · Broad ${(100*p.broad).toFixed(1)}% · Unassigned ${(100*p.unassigned).toFixed(1)}%. Domains overlap; these are conditional proposal shares, not birth counts.`));}}}
   if(renewalLabel){const r=population;const count=v=>Number.isFinite(v)?v.toLocaleString():'—';text(renewalLabel,r?.available?`Read at step ${r.state.step}; renewal at step ${r.renewal?.step??"—"}: ${count(r.active)} active / ${count(r.state.slots)} slots · ${count(r.evaluated)} current anchored evaluations · ${count(r.valid)} valid · ${count(r.placed)} placed · ${r.droppedBirths==null?count(r.overwritten)+' overwritten':count(r.droppedBirths)+' dropped at capacity'} · ${count(r.expired)} expired · ${count(r.escaped)} outside. Age ${r.age.min.toFixed(2)}–${r.age.max.toFixed(2)}, mean ${r.age.mean.toFixed(2)} reaction steps. Last population update Δsim ${r.renewal?.stepDelta??"—"}, Δreaction ${r.reactionDelta.toFixed(3)}. ${r.renewal?.tracked?"":"Renewal detail was not tracked at that update."} Pool turnover ${r.overwriteUpdates===null?'—':r.overwriteUpdates.toFixed(1)+' updates at this placed-birth rate'}.`:r?.reason??'Population has not been read. Read once or enable live renewal readouts.');}

   const boundary=current?.ambientBoundaryState?.();
   const cohortActive=!!(e.liveCohort?.view&&e.liveCohort.view!=='off');
   if(controlPolicy!==settings||!!e.opticalView?.manual!==manualPolicy||e.seedNeighborhood!==neighborhoodPolicy||cohortActive!==cohortPolicy){neighborhoodPolicy=e.seedNeighborhood;cohortPolicy=cohortActive;controlPolicy=settings;manualPolicy=!!e.opticalView?.manual;unavailable=inactiveControls({...settings,lockIntegrationView:settings.lockIntegrationView||!!e.opticalView?.manual},neighborhoodPolicy==='paused-gather',cohortActive);}
   for(const [key,{input,digits}] of fields){const disabled=(key in BOUNDARY_FIELDS&&!boundary)||unavailable.has(key);if(input.disabled!==disabled){input.disabled=disabled;input.style.opacity=disabled?'.4':'1';}if(key==='targetScale'&&e.budgets)input.max=String(e.budgets.maxTargetScale);if(key==='capacity'&&e.budgets)input.max=String(e.budgets.maxCapacity);if(host.controls.document.activeElement===input||input.classList.contains('scrubbing'))continue;const v=value(key,e,boundary);if(input.type==='checkbox'){input.checked=!!v;continue;}const next=Number.isFinite(v)?(key==='fillExtinction'&&v>0&&v<10**-digits?String(v):v.toFixed(digits)):'';if(input.value!==next)input.value=next;}
  }
  function snapshotInputs(){
   const runtime=source(),effective=runtime.opticalParticleState(),reaction=effective.simulationReaction??reactionOverrides;
   const sourceControls={...sourceSettings};
   for(const key of Object.keys(SOURCE_FIELDS)){const value=authoredSourceValue(key);if(value!==undefined)sourceControls[key]=value;}
   const boundary=runtime.ambientBoundaryState?.()?.settings??boundaryOverrides;
   return structuredClone({...forwarded,lightSlice:{...lightSliceSettings,view:['held','advected'].includes(lightSliceSettings.view)?'fine':lightSliceSettings.view},packetLighting:packetSettings,integralView:directionView,particles:opticalParticleSettings({...runtime.opticalParticleSettings(),...reaction}),simulationReaction:reaction,source:sourceControls,
    ...(Object.keys(boundary).length?{ambientBoundary:boundary}:{}),...(lightingSettings?{sharedLighting:lightingSettings}:{})});
  }
  const persist=()=>updateInputs({...forwarded,lightSlice:{...lightSliceSettings,view:['held','advected'].includes(lightSliceSettings.view)?'fine':lightSliceSettings.view},packetLighting:packetSettings,integralView:directionView,particles:settings,simulationReaction:reactionOverrides,source:sourceSettings,...(Object.keys(boundaryOverrides).length?{ambientBoundary:boundaryOverrides}:{}),...(lightingSettings?{sharedLighting:lightingSettings}:{})});
  async function setPacketLighting(patch){
   const {enabled=packetSettings.enabled,...quality}={...packetSettings,...patch};if(typeof enabled!=='boolean')throw Error('Packet lighting enabled must be boolean');
   const next={enabled,...packetNetworkSettings(quality)};
   if(!packetOwner&&enabled){packetHelper=new Group();packetHelper.name='Packet lighting scene connection';packetHelper.userData.kaminosDocumentTransient=true;await session.attach(packetHelper,{owned:true,presentation:true,metadata:{source:'optical-particles:packet-lighting'}});packetOwner=createPacketLighting({runtime:source,scene:()=>packetHelper.parent,onChange:()=>{session.redraw();sync();}});packetSupportView=createPacketSupportView(packetHelper);}
   if(Object.keys(patch).some(k=>k!=='view')){reuseInspection=null;reuseMeasurements=null;lastMeasurementTime=-Infinity;packetInspection=null;packetSupportView?.set(null,'off');}packetSettings=next;if(next.view==='off')packetSupportView?.set(null,'off');packetOwner?.configure(next);persist();record({kind:'particle.packet-lighting',settings:next});session.redraw();sync(true);return read();
  }
  // One asynchronous sample in flight. Never map on the render path or
  // present a previous layout's count under newly edited controls.
  async function sampleMeasurements(){
   const owner=packetOwner,requested=packetSettings,receipt=owner?.read().receipt;
   if(!receipt?.available||receipt.identity===reuseMeasurements?.identity)return;
   const now=performance.now();
   if(now-lastMeasurementTime<500)return;
   lastMeasurementTime=now;readingMeasurements=true;
   try{
    const sample=await owner.inspectReuse({summaryOnly:true});
    if(!disposed&&owner===packetOwner&&requested===packetSettings&&sample.available){
     reuseMeasurements={identity:receipt.identity,measurements:sample.measurements};
    }
   }catch(e){
    if(!disposed&&owner===packetOwner&&requested===packetSettings)reuseMeasurements={reason:'Readback failed: '+e.message};
   }finally{readingMeasurements=false;if(!disposed)sync();}
  }
  async function inspectReuse(){
   const owner=packetOwner,requested=packetSettings;
   if(!requested.enabled||!isOblique(requested.mode))return {available:false,reason:'Oblique lighting is not enabled'};
   const snapshot=await owner?.inspectReuse();
   if(disposed||owner!==packetOwner||requested!==packetSettings)return {available:false,reason:'Packet settings changed'};
   reuseInspection=snapshot??{available:false,reason:'Packet lighting is off'};sync();return reuseInspection;
  }
  function inspectPackets(){
   const requested=packetSettings;if(!requested.enabled||requested.mode!=='material-packets')return Promise.resolve({available:false,reason:'Material packet lighting is not enabled'});
   if(packetInspecting)return packetInspecting;packetInspecting=(async()=>{
   try{const owner=packetOwner,snapshot=await owner?.inspect();if(disposed||owner!==packetOwner||requested!==packetSettings)return {available:false,reason:'Packet settings changed'};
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
   source().setOpticalParticles(next);settings=next;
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
  function saveCoverage(){persist();record({kind:'particle.coverage',coverage:settings.coverage});}
  function commitOptions(patch,reactionOnly=false){
   const next=opticalParticleSettings({...settings,...patch}),reaction=Object.fromEntries(Object.entries(patch).filter(([key])=>REACTION_KEYS.includes(key)));
   const coverageEdit=edits&&['coverage','pixelFloor','maxFootprint'].some(key=>Object.hasOwn(patch,key)),before=coverageEdit?coverageSlice(settings):null;
   if(coverageEdit)edits.assertCanRecordApplied(coverageTarget);
   const runtime=source(),shared=!!runtime.opticalParticleState().simulationReaction;
   runtime.validateOpticalParticleBudget?.(next);runtime.setOpticalParticles(next);
   if(patch.showSeedNeighbors===true)setPaused(true);
   if(shared&&Object.keys(reaction).length)runtime.setParticleSimulationReaction(reaction);
   settings=next;reactionOverrides={...reactionOverrides,...reaction};
   if(coverageEdit)edits.recordApplied(coverageTarget,before,coverageSlice(settings),'Edit particle coverage');
   persist();
   record(reactionOnly?{kind:shared?'simulation.reaction':'particle.reaction-fallback',values:reaction}:{kind:'optical-particles.settings',settings,simulationReaction:reactionOverrides});session.redraw();sync(true);return read();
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
   applyBoundary(source(),patch);boundaryOverrides={...boundaryOverrides,...patch};
   persist();record({kind:'simulation.ambient-boundary',values:patch});session.redraw();sync(true);return read();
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
  let residentStatus=null,renderedLightStatus=null,supportButton=null;
  const residentFields=[];
  function syncResident(e){
   if(!residentStatus)return;
   const v=e.residentVolume??{},s=source().opticalParticleResidentVolume?.()??{};
   for(const [key,input] of residentFields)if(input!==input.ownerDocument.activeElement&&!input.classList.contains('scrubbing')&&s[key]!==undefined)input.value=String(s[key]);
   const w=v.work;
   text(residentStatus,s.mode==='off'?'Off':v.effective===RESIDENT_VOLUME_ROUTE&&v.requested===s.mode&&w?
    'Step '+v.identity.step+' · '+w.retainedSections+' retained sections · '+(w.seedRays?'seed '+w.seedRays+' rays':w.freshRays?w.freshRays+' fresh rays / one batch':'reuse only')+' · '+(v.coverage.kind==='emitter-born'?'Emitter-born':'Camera-acquired')+' material; unsampled unknown · solids excluded' : v.reason??'Waiting for a current native material frame');
  }
  const cohortCockpit=createLiveCohortCockpit({runtime:source,session,document:host.controls.document,record,playback,setPaused});
  const cohortOperations=Object.fromEntries(Object.entries(cohortCockpit.operations).map(([key,fn])=>[key,(...args)=>{const out=fn(...args);sync();return out;}]));
  const operations={...cohortOperations,setResidentVolume,reseedResidentVolume,setLightSlice:lightSlice.configure,pickLightSliceHandle:lightSlice.pick,holdLightSlice:lightSlice.hold,trackLightSliceSource:lightSlice.trackSource,inspectLightSlice:lightSlice.inspect,setPacketLighting,inspectPackets,inspectReuse,setIntegralDirection,setPaused,setAmbientBoundary,setOptions,setReaction,setSource,setCoverage,setLighting,samplePopulation,async measure(options={}){measurement=await source().measureOpticalParticleFrame(options);sync();return measurement;},reset(){source().resetOpticalParticles();session.redraw();sync(true);return read();},
   setRadius({axis,value:v}){if(!['horizontal','vertical'].includes(axis))throw Error('Unknown radius axis');if(!Number.isFinite(v)||v<=0)throw Error('Radius must be positive');const vertical=settings.radius*settings.stretch;return axis==='vertical'?setOptions({stretch:v/settings.radius}):setOptions({radius:v,stretch:vertical/v});}
  };
  function syncHud(e,force=false){if(!hud)return;hud.style.display=settings.hud?'block':'none';if(!settings.hud)return;const firstTiming=e.timings?.ok&&!hadTiming;hadTiming=!!e.timings?.ok;if(!force&&!firstTiming&&Date.now()-lastHud<250)return;lastHud=Date.now();const rect=current?.opticalParticleViewport?.()?.getBoundingClientRect?.();if(rect){hud.style.left=rect.left+'px';hud.style.top=rect.top+'px';hud.style.width=rect.width+'px';hud.style.height=rect.height+'px';const bars=['authoring-viewport-tools','experiment-toolbar','transform-bar','info-bar'].map(id=>host.controls.document.getElementById(id)).map(el=>el?.getBoundingClientRect?.()).filter(b=>b&&b.width>0&&b.height>0&&b.left<rect.right&&b.right>rect.left);const top=bars.filter(b=>b.top<rect.top+rect.height/2).reduce((v,b)=>Math.max(v,b.bottom),rect.top),bottom=bars.filter(b=>b.top>=rect.top+rect.height/2).reduce((v,b)=>Math.min(v,b.top),rect.bottom);hudTop.style.top=Math.max(2,top-rect.top+4)+'px';hudBottom.style.bottom=Math.max(2,rect.bottom-bottom+4)+'px';}
   const w=e.work??{},count=n=>Number.isFinite(n)?Math.round(n).toLocaleString():'—',r=workPopulation;const live=r?.available?`~${count(r.active)} in-domain @step ${r.step}`:'live count awaits grouping';
   text(hudTop,`${frameMs?frameMs.toFixed(1)+' ms presentation · ':''}step ${count(e.step)} · ${live} / ${count(e.slots)} slots · fresh ${count(w.freshEvaluationBudget)} / ${count(w.configuredFreshBudget)}`);
   const ex=e.exchange?.work,t=e.timings;const timingNames={acquisition:'acq',exchangeField:'field',exchangeGather:'gather',follow:'follow',update:'update',births:'birth',depthDeposit:'depth',gridExtinction:'fill',raster:'draw',shutterHistory:'history',shutterRaster:'trails',smokeAdvect:'smoke flow',smokeTransfer:'handoff',smokeMerge:'smoke merge',smokeMarch:'smoke march',smokeDepth:'smoke depth',smokeRaster:'smoke draw',resolve:'resolve',present:'present',referenceMarch:'march'};const timings=t?.ok?Object.entries(t.passes).filter(([name])=>name in timingNames).map(([name,ms])=>`${timingNames[name]} ${ms.toFixed(2)}`).join(' · ')+` ms @frame ${t.identity.frame}`:t?.reason??'GPU intervals pending';
   const field=e.exchange?.field,planned=e.exchange?.planned,fieldText=field?`${field.nodeDims.join('×')} @step ${field.step}`:'off',planText=planned&&field&&planned.nodeDims.join('×')!==field.nodeDims.join('×')?` → ${planned.nodeDims.join('×')} next`:'';
   const od=e.overdraw,odText=od?.effective==='active'?` · overdraw ${od.thinning==='active'?`thin≤${od.targetPx}px`:''}${od.thinning==='active'&&od.tightSupport==='active'?'+':''}${od.tightSupport==='active'?`tail=${od.tightSupportCutoff}`:''}`:'';
   text(hudBottom,`field ${fieldText}${planText} · grouping ${ex?.grouping?'on':'held/off'} · exchange ${ex?.fieldGather?'on':'held/off'} · target ${e.targetSize?.join('×')??'—'} · depth ${e.depthField?[e.depthField.width,e.depthField.height,e.depthField.slices].join('×'):'off'}${odText} · ${(e.totalBytes/1048576||0).toFixed(1)} MiB\n${timings} · particle GPU intervals exclude shared simulation/lighting`);
  }
  const stop=session.onFrame(({deltaSeconds}={})=>{if(Number.isFinite(deltaSeconds)&&deltaSeconds>0)frameMs=frameMs===null?deltaSeconds*1000:frameMs*.9+deltaSeconds*100;
   cohortCockpit.update();lightSlice.tick();const runtime=source(),v=runtime.opticalParticleState().residentVolume,s=runtime.opticalParticleResidentVolume?.();
   if(v?.effective!==RESIDENT_VOLUME_ROUTE||v.requested!==s?.mode){
    packetOwner?.tick();
    if(measurementText&&packetSettings.enabled&&isOblique(packetSettings.mode)&&!readingMeasurements)void sampleMeasurements();
   }
   if(packetSettings.mode==='material-packets'&&packetSettings.view!=='off'&&!packetInspecting&&packetOwner?.read().receipt?.available)void inspectPackets().catch(e=>{error=e.message;sync();});
   if(lightingSettings&&win.__kaminosSceneRadiance!==lightingOwner)lightingRoute();popups?.sync();
   direction?.sync();sync();syncResident(source().opticalParticleState());if(settings.hud&&current?.sampleOpticalParticleWork&&!workReading&&Date.now()-lastWorkRead>=1000){lastWorkRead=Date.now();workReading=true;void current.sampleOpticalParticleWork().then(r=>{if(!disposed){workPopulation=r;sync(true);}}).catch(e=>{error=e.message;}).finally(()=>{workReading=false;});}if(settings.renewalDiagnostics&&!reading&&Date.now()-lastPopulationRead>=1000)void samplePopulation().catch(e=>{error=e.message;sync();});});
  if(directionView)try{await setIntegralDirection(true);}catch(error){stop();await session.dispose();throw error;}
  if(lightSliceSettings.enabled)try{await lightSlice.configure(lightSliceSettings);}catch(error){stop();lightSlice.dispose();await session.dispose();throw error;}
  if(packetSettings.enabled)try{await setPacketLighting(packetSettings);}catch(error){stop();packetOwner?.dispose();await session.dispose();throw error;}
  return {read,operations,snapshotInputs,mount({root,document,invoke}){panel=root;let controlRoot=root;
   function section(label){const fieldset=document.createElement('fieldset'),legend=document.createElement('legend');legend.textContent=label;fieldset.style.cssText='min-width:0;border:1px solid #555;border-radius:6px;padding:8px;margin:12px 0';fieldset.append(legend);root.append(fieldset);controlRoot=fieldset;}
   section('Persistent spent smoke');
   control('Transfer spent smoke','smokeHandoff','Move cool, fuel-depleted, non-glowing carriers into a separately advected smoke field. Off stops new transfers; existing grid smoke persists. Reset clears both representations. Requires the ordinary full-population sliced mixture view.');
   control('Smoke grid width (cells)','smokeGridWidth','Resolution across the Fine domain width; height follows its aspect ratio. Change only with a reset, because existing transferred material cannot be silently discarded.',{step:1,digits:0,min:1});
   control('Minimum transfer age','smokeHandoffAge','Minimum carrier age in reaction reference steps before transfer.',{step:1,digits:1});
   control('Transfer duration (steps)','smokeHandoffSteps','Surrender the represented optical interval over this many reaction reference steps. 0 is an immediate transfer. Each deposited fraction leaves the carrier; pause holds both.',{step:1,digits:1});
   control('Minimum support (smoke cells)','smokeHandoffSupport','Require the narrowest one-sigma material support to span this fraction of a smoke cell before surrender. Keeps narrow carriers out of the coarse representation; 0 disables the size test.',{step:.1,digits:2});
   control('Maximum transfer heat','smokeHandoffHeat','Maximum intrinsic carried heat eligible for passive smoke transport.',{step:.01,digits:4});
   control('Maximum remaining fuel fraction','smokeHandoffFuel','Maximum current fuel divided by birth fuel. Fuel-rich and actively reacting carriers remain particles.',{step:.01,digits:4,max:1});
   control('Maximum intrinsic glow','smokeHandoffGlow','Maximum intrinsic RGB emission before gains. Bright carriers remain in the trajectory integral; extinction alone does not prevent transfer.',{step:.0001,digits:5});
   const reset=document.createElement('button');reset.textContent='Clear particles and transferred smoke';reset.title='Clear both optical representations and begin collecting fresh observations. The underlying simulation and saved settings are preserved.';reset.addEventListener('click',()=>invoke('reset'));controlRoot.append(reset);
   section('Overdraw and support bounds');
   control('Cull inactive draw slots','autoCull','Skip released or expired slots in the ordinary source and depth draws. Does not enable or disable thinning of live carriers or kernel-tail trimming.');
   control('Overdraw thinning target (px)','overdrawTargetPx','Display-pixel 5σ diameter above which overlapping large carriers are stochastically thinned instead of clamping their footprint into beads. Surviving carriers are smoothly compensated so expected emission and extinction stay conserved across both depth deposition and shading. 0 disables thinning; set Footprint ceiling to 0 to let large carriers keep their true world size.',{step:1,digits:1});
   control('Thinning strength','overdrawThinStrength','Thinning exponent above the target diameter: 1 keeps expected fragment overdraw constant (1 / area) regardless of footprint size or zoom; 0.5 thins more gently (1 / diameter); 0 disables thinning.',{step:.05,digits:2});
   control('Minimum keep fraction','overdrawMinKeep','Lower floor on per-carrier survival probability (e.g. 0.05 caps thinning at 20×). Bounds Monte Carlo variance on very large close-up footprints.',{step:.01,digits:4,min:.0001});
   control('Max survivor optical depth','overdrawMaxTau','Only affects active thinning. A smaller value keeps more bright or optically thick carriers instead of compensating a few survivors. Does not clamp the original particle or turn thinning on.',{step:.05,digits:2,min:.01});
   control('Tight support cutoff','tightSupportCutoff','Relative kernel-tail cutoff in [0, 0.5]: trims each carrier quad in the vertex shader from ±2.5σ down to the contour where exp(-0.5 * r^(2*falloff)) equals this fraction of peak, and skips zero-soot flame quads in depth deposition. Scale-invariant across carrier count, thinning and exposure. 0 keeps the full ±2.5σ square.',{step:.01,digits:3,min:0,max:.5});
   section('Material-dependent representation survival');
   control('Survival clock strength','stateLife','Strength of the representation clock. 0 freezes this clock and its fade; 1 advances it using the fuel, hot, smoke and quiet lifetimes below. It does not stop reaction, exchange or grid transport.',{step:.05});
   control('Fuel-rich lifetime (reference steps)','lifeFuel','Representation lifetime contributed by remaining fuel relative to fuel at birth. Blends with hot, smoky and quiet activity; it does not change fuel consumption.',{step:1});
   control('Hot lifetime (reference steps)','lifeHeat','Representation lifetime contributed by ignition-gated heat. It changes how long a hot carrier is retained, separately from cooling and reaction heat.',{step:1});
   control('Smoky lifetime (reference steps)','lifeSmoke','Representation lifetime contributed by carried soot relative to the material soot reference. It controls carrier retention, separately from the physical soot retirement time.',{step:1});
   control('Quiet lifetime (reference steps)','lifeQuiet','Representation lifetime for material with little fuel, ignition-level heat or soot. Shorter values retire inactive carriers sooner without clearing active ones.',{step:1});
   control('Final fade fraction','lifeFade','Final fraction of the representation clock over which emission and extinction fade smoothly to zero. 0 retains the full contribution until retirement; 1 fades across the whole clock.',{step:.05});
   section('Live source cohort');cohortCockpit.mount(controlRoot,invoke,()=>{
    control('Neighborhood radius (Fine cells)','cohortRadiusCells','Half-width of the fresh gather box and of the next seed acquisition, in Fine-grid cell widths. Original membership keeps the radius it was acquired with. Supports can overlap this box from outside it.',{step:.05,digits:3,min:.001});
    control('Cohort footprint scale','cohortFootprintScale','Scale the displayed footprints of cohort members about their centers. Spreads the same projected emission and extinction over a different area. Gather support and membership are unchanged.',{step:.1,digits:2,min:.01});
    control('Live GPU timings','liveTimings','Sample GPU pass intervals from ordinary presented frames. Read the sampled step, settings and whether the scene was held. Individual intervals include waits.');
   });
   lightSlice.mount(root,document,invoke);
   section('Whole-volume light history');
   for(const [key,label,choices] of [['mode','History',[['off','Off'],['held','Held light'],['advected','Carried light']]],['presentation','Show',[['smoke','Lit smoke only'],['flame','Flame and lit smoke']]],['attenuation','Extinction',[['seed','Hold seed'],['fine','Culled particles'],['fixed-grid','Fixed particle grid']]]]){
    const row=document.createElement('label'),input=document.createElement('select');input.setAttribute('aria-label',label);
    for(const [value,name] of choices){const op=document.createElement('option');op.value=value;op.textContent=name;input.append(op);}
    row.append(label+' ',input);controlRoot.append(row);residentFields.push([key,input]);
    input.addEventListener('change',()=>void invoke('setResidentVolume',{[key]:input.value}).catch(e=>text(residentStatus,e.message)));
   }
   for(const [key,label,delta] of [['refreshEvery','Refresh every N updates (0 holds)',1],['width','Receiver samples per axis',3],['extinctionGridWidth','Extinction grid width (cells)',1],['gain','Volume light gain',.05]]){
    const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');
    row.style.cssText='display:grid;grid-template-columns:1fr 6em;gap:8px;margin:5px 0';grip.textContent=label;input.type='number';input.step=delta;input.setAttribute('aria-label',label);
    input.value=String(source().opticalParticleResidentVolume?.()?.[key]??'');
    row.append(grip,input);controlRoot.append(row);residentFields.push([key,input]);
    drags.push(host.controls.installNumberDrag({input,grip,step:delta,...(delta>=1?{snap:Math.round}:{})}));
    drags.push(bindParticleNumber({input,read:()=>source().opticalParticleResidentVolume?.()?.[key],apply:value=>invoke('setResidentVolume',{[key]:value}),onAccepted:()=>syncResident(source().opticalParticleState()),onError:e=>text(residentStatus,e.message)}));
   }
   const seedVolume=document.createElement('button');seedVolume.textContent='Reseed history';seedVolume.addEventListener('click',()=>void invoke('reseedResidentVolume',{}));
   residentStatus=document.createElement('p');residentStatus.style.cssText='font:12px monospace';
   controlRoot.append(seedVolume,residentStatus);syncResident(source().opticalParticleState());
   section('Packet illumination');
   if(isOblique(packetSettings.mode))root.prepend(controlRoot);
   measurementText=document.createElement('output');measurementText.dataset.packetMeasurements='';
   measurementText.style.cssText='font:12px/1.5 monospace;font-variant-numeric:tabular-nums;white-space:pre-line;min-height:4.5em;overflow-wrap:anywhere';
   measurementText.title='Distinct measurements used by the borrowed field, including black paths. Peak reuse counts connections using the same measurement. Fresh audits are separate.';
   controlRoot.append(measurementText);
   for(const [key,label,choices] of [['mode','Lighting representation',[['material-packets','Current material packets'],['fine-reference','Fine material reference'],['oblique-reuse','Oblique neighbor comparison'],['oblique-history','Oblique source history']]],['receiverPlacement','Receiver placement',[['moving','Moving particles'],['spatial','Spatial (fixed)']]],['reuseDisplay','Light on smoke',[['borrowed','Borrowed from neighbor'],['fresh','Fresh on the same connection'],['difference','Absolute difference']]],['view','Packet support view',[['off','Off'],['packets','Packet bounds'],['emission','Emission shapes'],['extinction','Extinction shapes']]]]){
    const row=document.createElement('label'),name=document.createElement('span'),input=document.createElement('select');name.textContent=label;input.dataset.packetSetting=key;input.setAttribute('aria-label',label);for(const [value,label]of choices){const option=document.createElement('option');option.value=value;option.textContent=label;input.append(option);}row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr);gap:4px;margin:8px 0';input.style.width='100%';row.append(name,input);controlRoot.append(row);packetFields.push({key,input,row,role:key==='view'?'common':key==='reuseDisplay'?'audit':key==='receiverPlacement'?'reuse':null});input.addEventListener('change',()=>void invoke('setPacketLighting',{[key]:input.value}).catch(e=>{error=e.message;sync();}));
    if(key==='receiverPlacement')row.title=input.title='Changing placement starts a new history. Measurements accumulate as the simulation advances.'
   }
   for(const [key,label,step,min,role] of [['enabled','Use packet illumination',null],
    ['freshAudit','Fresh audit (extra rays)',null,null,'reuse'],['rememberedSources','Sources remembered per receiver',1,1,'history'],['freshRays','Fresh rays per sim step',1,0,'history'],
    ['packetWidth','Packets across volume width',1,1,'common'],['materialSubdivisions','Material strata per packet axis',1,1,'common'],['packetSmoothing','Material shape scale',.05,.001,'common'],['receiverBlend','Receiving blend scale',.05,.001,'common'],['receiverPatch','Near receiving patch scale',.05,.001,'common'],['supportSigmas','Material support cutoff (σ)',.1,.001,'common'],['receivers','Material receivers',1,1,'reference'],['donorRadius','Borrow radius (Fine units)',.05,0,'reuse'],['receiverRadius','Reconstruction radius (Fine units)',.05,.001,'reference'],['sources','Source groups',1,1,'reference'],['emitterStride','Emitter carriers (1 in N)',1,1,'reuse'],['rayStride','Particles per beam (1 in N)',1,1,'reuse'],['width','Transverse samples per axis',1,1],['sections','Depth sections',1,1],['reuseEvery','Donor refresh (sim steps)',1,1,'reuse'],['nearDirections','Near directions',1,1,'angular'],['nearRatio','Near angular split threshold',.05,.001,'angular'],['gain','Incident light gain',.05,0]]){
    const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');grip.textContent=label;input.type=step===null?'checkbox':'number';input.setAttribute('aria-label',label);input.dataset.packetSetting=key;row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) minmax(7em,10em);gap:12px;align-items:center;margin:8px 0';row.append(grip,input);controlRoot.append(row);packetFields.push({key,input,row,role});
    if(key==='donorRadius')row.title=input.title='Maximum distance to a neighboring receiver. Zero allows only local history; comparison requires a neighbor.';
    if(key==='freshAudit')row.title=input.title='Spend a separate path per slot for comparison only. Off keeps retained light without auditing.';
    if(key==='rememberedSources')row.title=input.title='At most the number of source groups. Changing the effective size starts a new history.';
    if(key==='freshRays'){
     row.title=input.title='Global acquisition budget. Each path takes a whole square of transverse rays. Unused rays do not carry over. Zero holds existing observations.';
     packetBudget=document.createElement('output');packetBudget.dataset.packetBudget='';controlRoot.append(packetBudget);
    }
    if(key==='emitterStride')row.title=input.title='Sample source carriers independently of extinction. 1 uses all carriers.';
    if(key==='rayStride')row.title=input.title='Sample particle slots before the beam raster. The transverse rays share this draw. 1 uses all spatial candidates.';
    if(step===null)input.addEventListener('change',()=>void invoke('setPacketLighting',{[key]:input.checked}).catch(e=>{error=e.message;sync(true);}));
    else{input.min=String(min);input.step=step===1?'1':'any';drags.push(host.controls.installNumberDrag({input,grip,step,...(step===1?{snap:value=>Math.max(min,Math.round(value))}:{})}));drags.push(bindParticleNumber({input,read:()=>packetSettings[key],apply:value=>invoke('setPacketLighting',{[key]:value}),onAccepted:()=>{error=null;sync(true);},onError:e=>{error=e.message;sync(true);}}));}
   }
   reuseButton=document.createElement('button');reuseButton.textContent='Read matched connections';reuseButton.addEventListener('click',()=>void invoke('inspectReuse').catch(e=>{error=e.message;sync();}));reuseText=document.createElement('output');controlRoot.append(reuseButton,reuseText);
   supportButton=document.createElement('button');supportButton.textContent='Read actual packet supports';supportButton.addEventListener('click',()=>void invoke('inspectPackets').catch(e=>{error=e.message;sync();}));controlRoot.append(supportButton);
   renderedLightStatus=document.createElement('output');renderedLightStatus.dataset.particleLightSource='';controlRoot.append(renderedLightStatus);
   packetStatus=document.createElement('p');packetStatus.setAttribute('role','status');packetStatus.dataset.packetLightingStatus='';controlRoot.append(packetStatus);controlRoot=root;

   if(document.body&&current?.opticalParticleViewport){hud=document.createElement('div');hud.setAttribute('aria-label','Live particle work');hud.style.cssText='position:fixed;pointer-events:none;z-index:90;color:#fff;font:11px ui-monospace,monospace;text-shadow:0 1px 2px #000;overflow:hidden';hudTop=document.createElement('div');hudBottom=document.createElement('div');hudTop.style.cssText='position:absolute;top:2px;left:6px;right:6px;background:#101820aa;padding:3px 5px';hudBottom.style.cssText='position:absolute;bottom:2px;left:6px;right:6px;background:#101820aa;padding:3px 5px;white-space:pre-wrap';hud.append(hudTop,hudBottom);document.body.append(hud);}
   if(document.body&&document.createElementNS)popups=mountParticleLivePopups({document,root,controls:host.controls,readCoverage:()=>settings.coverage,coverageHistory,readSupport:()=>({pixelFloor:settings.pixelFloor,maxFootprint:settings.maxFootprint}),readSmokeAvailable:()=>settings.acquisitionMode===2&&!settings.debugView,readLighting:()=>{const state=lightingRoute()?.liveLightingState();return state&&{...state,restoreError:lightingRestoreError};},setLighting});
   const diagnostics=document.createElement('details'),diagnosticsTitle=document.createElement('summary');diagnosticsTitle.textContent='Allocation and GPU diagnostics';diagnostics.append(diagnosticsTitle);
   const status=document.createElement('div');status.setAttribute('aria-label','Particle allocation');status.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr);gap:4px 12px;font-variant-numeric:tabular-nums;margin:12px 0';
   for(const [key,label] of [['smoke','Particle-origin smoke'],['target','Acquisition batch (px)'],['fresh','Fresh sample budget'],['output','Fire output (px)'],['particleTarget','Particle target (px)'],['depth','Depth field (px × slices)'],['population','Population grid'],['slots','Particle slots'],['memory','Optical buffers'],['step','Simulation step']]){const name=document.createElement('span'),v=document.createElement('span');name.textContent=label;v.dataset.particleStat=key;v.style.cssText='white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;font-family:monospace;min-width:0';status.append(name,v);stats.set(key,v);}diagnostics.append(status);
   const measure=document.createElement('button'),timing=document.createElement('pre');measure.textContent='Measure particle passes';measure.title='GPU timestamps for one native frame. Includes acquisition, update, births, raster, resolve and presentation. These are GPU intervals and may overlap or include waits for inputs; they are not additive exclusive costs. A running simulation advances one real step; a paused one stays paused.';timing.style.cssText='font-size:.75em;white-space:pre;overflow:auto;min-height:1.2em';measure.addEventListener('click',async()=>{measure.disabled=true;try{const r=await invoke('measure');timing.textContent=r.ok?Object.entries(r.passes).map(([name,ms])=>name.padEnd(12)+ms.toFixed(3)+' ms').join('\n')+'\n'+(r.paused?'Held draw (no simulation advance)':'Advancing draw')+'; intervals may include waits':r.reason;}catch(e){timing.textContent=e.message;}finally{measure.disabled=false;}});
   notice=document.createElement('p');notice.setAttribute('role','status');notice.style.cssText='font-size:.85em';root.append(notice);
   function control(label,key,tooltip,{step=.1,digits=3,min=0,max,operation='setOptions'}={}){const row=document.createElement('label'),grip=document.createElement('span'),input=document.createElement('input');grip.textContent=label;input.className='transform-input';input.dataset.particle=key;input.setAttribute('aria-label',label);input.type=['autoCull','smokeHandoff','showSeedNeighbors','enabled','showParticles','showRaymarch','renewalDiagnostics',...PARTICLE_WORK_FLAGS].includes(key)?'checkbox':'number';
    const fractions=['refresh','filmJitter','fineCoverage','coarseCoverage','sourceBias','fineAcquisition','flowAlignment','referenceEmission','fillExtinction','exchangeStrength','stateLife','lifeFade','followFraction','emissionEdgeSoftness','extinctionEdgeSoftness','largeSupportFade','detailStrength','detailCoreShift','detailSmokeCarve','detailBurialFade','overdrawThinStrength','overdrawMinKeep'];
    if(input.type==='number'){input.step='any';input.min=String(min);if(max!==undefined||fractions.includes(key))input.max=String(max??1);drags.push(host.controls.installNumberDrag({input,grip,step}));}input.title=tooltip+' · Drag to adjust; click to type; Shift for fine; Esc to cancel.';grip.title=tooltip;row.title=tooltip;
    fields.set(key,{input,digits});
    const apply=v=>invoke(operation,operation==='setAmbientBoundary'?{[BOUNDARY_FIELDS[key]]:v}:operation==='setSource'?{[key==='sourceRenderScale'?'renderScale':'raySteps']:v}:operation==='setRadius'?{axis:key==='verticalRadius'?'vertical':'horizontal',value:v}:{[key]:key==='smokeHandoff'?Number(v):v});
    const accepted=()=>{error=null;sync();},failed=e=>{error=e.message;sync();};
    if(input.type==='number')drags.push(bindParticleNumber({input,read:()=>value(key,read().effective),apply,onAccepted:accepted,onError:failed}));
    else input.addEventListener('change',()=>apply(input.checked).then(accepted).catch(e=>{input.checked=!!value(key,read().effective);failed(e);}));
    row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';input.style.cssText='width:100%;min-width:0;font-variant-numeric:tabular-nums';row.append(grip,input);controlRoot.append(row);}
   section('Hold and inspect');
   pauseButton=document.createElement('button');pauseButton.type='button';pauseButton.setAttribute('aria-label','Pause or resume simulation and particles');pauseButton.title='Hold simulation, carried composition, motion, births, survival and light refresh while keeping camera navigation and rendering live.';pauseButton.addEventListener('click',()=>invoke('setPaused',!playback().paused).catch(e=>{error=e.message;sync();}));controlRoot.append(pauseButton);
   control('Lock optical view','lockIntegrationView','Pin the current splat planes and particle attenuation direction in world space while the viewing camera moves. Unlock to integrate from the viewing camera again. This inspection mode suspends the reference march and grid extinction assist.');
   directionButton=document.createElement('button');directionButton.type='button';directionButton.textContent=directionView?'Select integral direction':'Edit integral direction';directionButton.setAttribute('aria-label','Edit integral direction');directionButton.title='Select the common optical-frame arrow. Use native Rotate (R) or Move (G); every particle follows it while the viewing camera remains independent.';directionButton.addEventListener('click',()=>invoke('setIntegralDirection',true).catch(e=>{error=e.message;sync();}));controlRoot.append(directionButton);
   const follow=document.createElement('button');follow.type='button';follow.textContent='Use viewing camera';follow.title='Leave the manual optical frame and restore the viewing camera or the separate optical-view lock.';follow.addEventListener('click',()=>invoke('setIntegralDirection',false).catch(e=>{error=e.message;sync();}));controlRoot.append(follow);
   const directionHelp=document.createElement('p');directionHelp.textContent='Integral direction uses one shared perspective frame. Rotate or move its arrow with the native editor; pause and viewing navigation stay independent.';directionHelp.style.fontSize='.8em';controlRoot.append(directionHelp);
   section('Particle and ray budget');
   const modeRow=document.createElement('label'),mode=document.createElement('select'),modeLabel=document.createElement('span');modeLabel.textContent='Particle births';mode.dataset.particle='acquisitionMode';mode.setAttribute('aria-label','Particle births');mode.title='Legacy image preserves the earlier camera-stratified collector. Source-focused uses an independent fresh sample batch, moving film-plane samples and a rotating world-space pool. From emitter uses the simulator’s admitted supply and refreshes incident light separately. Changing mode clears retained observations.';modeLabel.title=mode.title;for(const [v,label] of [[0,'Legacy image'],[1,'Source-focused rays'],[2,'From emitter']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;mode.append(o);}fields.set('acquisitionMode',{input:mode,digits:0});mode.addEventListener('change',()=>{
    const next=Number(mode.value);
    return invoke('setOptions',{acquisitionMode:next,...(settings.acquisitionMode===2&&next!==2?{acquisitionEnabled:true}:{}),...(next&&!settings.capacity?{capacity:100000}:{})}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;mode.value=String(settings.acquisitionMode);sync();});
   });modeRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';modeRow.append(modeLabel,mode);controlRoot.append(modeRow);
   control('Total particle slots','capacity','Number of retained world-space observations. Independent from the fresh sample batch and draw target. In source-focused mode, accepted births fill a rotating pool; each slot receives at most one birth per update. 0 follows the legacy dimension controls. Changing capacity clears the pool.',{step:1000,digits:0});
   control('Ray evaluations / update','acquisitionSamples','Maximum new material evaluations in a source-focused acquisition update, independent from retained capacity and fire output resolution. Padding pixels issue no observations; rays missing the selected region or scene-depth interval issue none. All source observations remain available in the batch.',{step:256,digits:0,min:1});
   control('Particle replacement fraction','refresh','Source-focused: chance to accept each fresh material observation as a birth; the first update accepts all valid observations, then 0 accepts none and 1 accepts all. Accepted births rotate through the pool. Legacy: occupied-slot replacement chance; empty slots can fill at any value. This affects subsequent simulation updates and persistence, not the fresh evaluation budget.',{step:.01});
   control('Emitter births / step','emitterBirthsPerStep','New carriers from the current admitted emitter supply. A larger count divides the same supply more finely. 0 stops births; a full pool drops births rather than replacing live carriers.',{step:16,digits:0});
   control('Evaluate fresh observations','acquisitionEnabled','Hard acquisition gate. Off skips the source observation render and tracking proposals while retained carriers continue. It preserves the configured sample budget and does not reset the pool.');
   control('Acquire every N simulation steps','acquisitionEvery','Space fresh evaluations over simulation steps. A disabled interval is not caught up later. Carrier reaction and motion continue on their own schedule.',{step:1,digits:0,min:1});
   control('Accept new particles','birthsEnabled','Hard birth gate independent of fresh evaluations. Off prevents both source-focused and legacy births while keeping the retained material and configured birth acceptance.');
   control('Fire output scale','sourceRenderScale','Final fire canvas resolution relative to the viewport. Source-focused acquisition has a separate Ray evaluations budget and preserves its retained pool when this changes. Legacy acquisition also uses this resolution for its source image. Uses the native Render scale control. Viewport Preview may render below the requested scale.',{step:.01,min:.1,operation:'setSource'});
   control('Particle target scale','targetScale','Resolution of particle optical accumulation relative to Fire output. 0.5 gives one quarter as many accumulation pixels while keeping the particle population. The result is linearly upsampled. A paused target-size edit preserves the retained records.',{step:.05,min:.01});
   control('Reference ray steps','sourceRaySteps','Authored ray budget for the separate reference image. Particle acquisition still uses one fresh local material evaluation per source pixel. Increasing this affects reference cost when Display reference march is enabled. The value here is the authored request; Viewport Preview may use fewer steps.',{step:1,digits:0,min:1,operation:'setSource'});
   control('Population width (slots)','populationWidth','Allocated particle-grid width. 0 follows source width divided by Particle spacing. A positive value is independent of source and particle render resolution. Changing either population dimension clears the pool. More slots reuse observations; they do not add material evaluations.',{step:1,digits:0});
   control('Population height (slots)','populationHeight','Allocated particle-grid height. 0 follows source height divided by Particle spacing. Together width × height is the retained record count. Actual device storage capacity is enforced; no hidden population cap.',{step:1,digits:0});
   control('Particle spacing (source px)','spacing','1 keeps one particle slot per fire-target pixel. 2 keeps one per 2 × 2 block: about one quarter of the particle storage/update/draw work. Each update selects a source within its block. The one-evaluation source image stays full size. This affects automatic population dimensions; changing their size clears the pool. Explicit dimensions override spacing. Lower density can change brightness.',{step:1,digits:0,min:1});
   diagnostics.append(measure,timing);root.append(diagnostics);
   section('Display and output');
   control('Carriers shown (%)','visiblePercent','Display a stable fraction of live carriers at their original optical weights and footprints. The full population continues to evolve. Set to 100 to see all carriers.',{step:1,digits:2,min:0,max:100});
   control('Gather neighbors while paused','showSeedNeighbors','With sparse or phase-filtered seeds, pausing shows nearby carriers from all phases. At 100% visibility with all phases shown, pause keeps the full optical image.');
   control('Gather radius (fine cells)','seedRadiusCells','3D distance from the seed center in fine-grid cell widths. Reaction phase selects seeds. Gathered neighbors include all phases.',{min:.001,step:.25});
   const phaseRow=document.createElement('label'),phase=document.createElement('select'),phaseLabel=document.createElement('span');
   phaseLabel.textContent='Reaction phase';phase.dataset.particle='phaseFilter';phase.setAttribute('aria-label','Reaction phase');
   phase.title='Solo particles by their last measured burn rate and their own emission. Changes display only; the grid underlay and grid extinction fill are suspended during a solo.';
   phaseLabel.title=phase.title;
   for(const [v,label] of [[0,'All phases'],[1,'Actively burning'],[2,'Afterglow'],[3,'Quiet soot'],[4,'Burn not measured']]){const option=document.createElement('option');option.value=String(v);option.textContent=label;phase.append(option);}
   fields.set('phaseFilter',{input:phase,digits:0});
   phase.addEventListener('change',()=>invoke('setOptions',{phaseFilter:Number(phase.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;phase.value=String(settings.phaseFilter);sync();}));
   phaseRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';phase.style.width='100%';phaseRow.append(phaseLabel,phase);controlRoot.append(phaseRow);
   control('Active burn threshold','phaseBurnThreshold','Measured fuel burned per reference step, as a multiple of the reaction’s reference burn rate. Below this cutoff, intrinsic emission distinguishes Afterglow from Quiet soot.',{step:.01,digits:3});
   control('Afterglow threshold','phaseGlowThreshold','Intrinsic emission luminance before Exposure and Emission gain. Excludes captured and distributed illumination. Raise it to put more weakly glowing particles into Quiet soot.',{step:.01,digits:3});
   control('Enable particle collection','enabled','Run observation acquisition and the particle pool. Turning this off clears the population and restores the ordinary marcher. Use the display toggles to compare while keeping the pool.');
   control('Display particles','showParticles','Draw the retained population. Turning display off keeps collection, reaction and motion running so the same population can be compared again. This removes particle draw/resolve/presentation work, not update work.');
   control('Display grid march','showRaymarch','With particles visible, the grid march is an underlay with independent intrinsic emission. With particles hidden it becomes the full reference. Uses Reference ray steps.');
   control('Grid underlay emission','referenceEmission','0 shows grid scattering and extinction while leaving direct flame light to particles. Raise it to let the grid emit under the particles. The full grid-only comparison always uses full emission.',{step:.05});
   const viewRow=document.createElement('label'),materialView=document.createElement('select'),viewLabel=document.createElement('span');viewLabel.textContent='Carried material view';materialView.dataset.particle='debugView';materialView.setAttribute('aria-label','Carried material view');materialView.title='Inspect the carried state and representation clock through the particle display. Grouping bins show the ID organization; Exchange-neighborhood heat samples the last actual overlapping field before carrier advance/reaction. Fine-flow stretch shows the maximum local widening rate in Fine flow, sampled at the start of the last carrier update, per reference step: gray unmeasured (including clamped boundaries), blue no widening, warmer for greater widening. Advance with transport enabled to collect measurements. Use Reaction phase to isolate quiet soot or active flame. The grid underlay is hidden while you inspect stretch. Switching views preserves material and simulation time.';
   for(const [v,label] of [[0,'Normal optical'],[1,'Fuel'],[2,'Heat'],[3,'Oxygen'],[4,'Soot'],[5,'Age'],[6,'Survival'],[7,'Grouping bins'],[8,'Exchange-neighborhood heat'],[9,'Fine-flow stretch']]){const item=document.createElement('option');item.value=String(v);item.textContent=label;materialView.append(item);}fields.set('debugView',{input:materialView,digits:0});materialView.addEventListener('change',()=>invoke('setOptions',{debugView:Number(materialView.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;materialView.value=String(settings.debugView);sync();}));viewRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';viewRow.append(viewLabel,materialView);controlRoot.append(viewRow);
   stretchLegend=document.createElement('div');stretchLegend.hidden=settings.debugView!==9;stretchLegend.style.cssText='font-size:.8rem;margin:4px 0 10px;';
   controlRoot.append(stretchLegend);
   section('Retained state and telemetry');
   control('Advance retained state','updateEnabled','Master retained update: move, react, age, and retire existing carriers. Off holds those updates; exchange and new births remain independent.');
   control('Burn and cool carried state','reactionEnabled','Run carried combustion and cooling inside population updates. Off preserves those updates’ incoming composition and intrinsic emission. Exchange can still change composition independently.');
   control('Move centers with flow','transportEnabled','With retained updates enabled, move centers by grid flow and additional rise. Off holds centers while age, reaction and survival still advance.');
   control('Spatial grouping','groupingEnabled','Hard count/prefix/scatter gate. Both connected exchange and tracking proposals need grouped IDs. Off suppresses both dependencies; analytic acquisition, reaction and drawing remain available.');
   control('Viewport telemetry','hud','Thin top and bottom viewport readouts. Live count comes from compact grouping counters and names its sample step; turning grouping off leaves that count visibly aged.');
   control('Time every N presented frames','timingEvery','Cadence of passive GPU timestamp readback. Only one readback is in flight. Timing does not cause another frame or advance simulation.',{step:1,digits:0,min:1});
   section('Ambient boundary');
   control('Contact width (world units)','ambientWidthWorld','Side and floor air contact distance. Zero removes it; the top remains passive outflow.',{step:.01,digits:4,operation:'setAmbientBoundary'});
   control('Air exchange time','ambientExchangeTime','E-folding time in reference steps at full air contact. Zero exchanges immediately.',{step:.05,digits:4,operation:'setAmbientBoundary'});
   control('Boundary velocity damping','ambientVelocityDamping','Multiplier on side and floor braking. Zero removes braking without disabling ambient exchange.',{step:.05,digits:3,operation:'setAmbientBoundary'});
   const placement=document.createElement('details'),placementTitle=document.createElement('summary');placementTitle.textContent='Advanced ray placement and tracking';placement.append(placementTitle);root.append(placement);controlRoot=placement;
   proposalLabel=document.createElement('p');proposalLabel.dataset.particleStat='proposal';controlRoot.append(proposalLabel);
   control('Fine acquisition fraction','fineAcquisition','For rays crossing Fine, propose this fraction of fresh observations inside the Fine box rather than across the whole joined interval. 0 keeps the original placement; 1 prioritizes Fine on every such ray. This spends the same one-evaluation budget and reduces new outer observations on those rays; older outer particles can continue.',{step:.05});
   control('Film coverage jitter','filmJitter','Source-focused mode only: 0 fixes each projected stratum at its center; 1 moves the film sample throughout its footprint each simulation step. This changes actual camera rays as well as the separately jittered depth, without moving the camera.',{step:.05});
   control('Fine coverage','fineCoverage','Relative acquisition weight for projected Fine-volume coverage when samples are not assigned to the source region. Independent from coarse coverage. This is placement within the fresh sample budget, not additional evaluations or a promise of integration convergence.',{step:.05});
   control('Coarse coverage','coarseCoverage','Relative acquisition weight for the projected outer-volume envelope. 0 allocates no broad coarse component; 1 has equal weight to Fine coverage at 1. The outer envelope can include Fine. Source-region bias overrides this allocation; retained outer particles can continue.',{step:.05});
   control('Source-region bias','sourceBias','Fraction of fresh samples directed at the projected recent-source envelope and clipped to its ray interval. At 1 every acquisition targets that envelope; no broad fallback occurs for missing/offscreen sources. Existing particles keep evolving outside it.',{step:.05});
   control('Source history (steps)','sourceHistory','Travel window used to expand admitted emitter support along its inlet velocity, in simulation reference steps. This is an inexpensive inlet-momentum estimate, not measured turbulent support. Source margin adds an explicit allowance for ignition and lateral flow.',{step:.5});
   control('Source margin (cells)','sourceMargin','Additional Fine-cell margin around admitted source support and estimated inlet travel. Larger margins include early reaction and uncertain flow, while spending samples over a broader projected region. Multiple admitted emitters currently share a conservative union box.',{step:.1});

   control('Tracking attempt fraction','followFraction','Fraction of fresh rays that attempt to follow a live carrier at its current grid-advected position. A uniformly selected carrier is accepted by weighted fuel/heat/soot activity, camera view and scene depth. Failed attempts use the existing source/Fine/broad sampler. This is an attempt share, not a measured birth fraction.',{step:.05});
   control('Tracking jitter (Fine cells)','followJitter','Spatial jitter around the selected live carrier, measured in Fine-cell widths. 0 samples its center; larger values explore the neighboring material without enlarging the exchange cells.',{step:.05});
   control('Follow fuel weight','followFuel','Relative contribution of carried fuel activity to accepting a tracking proposal. Combined with the heat and soot weights; 0 removes fuel preference.',{step:.1});
   control('Follow heat weight','followHeat','Relative contribution of carried heat activity to accepting a tracking proposal. Combined with the fuel and soot weights; 0 removes heat preference.',{step:.1});
   control('Follow soot weight','followSmoke','Relative contribution of carried soot activity to accepting a tracking proposal. Combined with the fuel and heat weights; 0 removes smoke preference.',{step:.1});
   section('Depth and visibility');
   const depthRow=document.createElement('label'),depthMode=document.createElement('select'),depthLabel=document.createElement('span');depthLabel.textContent='Particle depth integration';depthMode.dataset.particle='depthMode';depthMode.setAttribute('aria-label','Particle depth integration');depthMode.title='Previous mixture collapses all depths. Sliced mixture orders depth slices with uniform source/extinction inside each slice. Source depth retains the fractional position inside other slice extinction and applies its own finite-slab attenuation independently. Camera changes rebuild visibility while material remains held. Each billboard uses its center depth; the range excludes fully dark/transparent and depth-clipped carriers.';depthLabel.title=depthMode.title;
   for(const [v,label] of [[0,'Previous mixture'],[1,'Sliced mixture'],[2,'Source depth']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;depthMode.append(o);}fields.set('depthMode',{input:depthMode,digits:0});depthMode.addEventListener('change',()=>invoke('setOptions',{depthMode:Number(depthMode.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;depthMode.value=String(settings.depthMode);sync();}));depthRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';depthRow.append(depthLabel,depthMode);controlRoot.append(depthRow);
   control('Depth slices','depthSlices','Number of camera-depth bins over the retained population’s positive depth range. Compare 8, 16 and 32. More bins preserve more occlusion ordering; they do not add source evaluations. Changing this while paused preserves the population.',{step:1,digits:0,min:1});
   control('Depth field scale','depthScale','Visibility field width/height relative to Particle target. 0.25 gives one sixteenth as many XY cells. Coarse deposition filters tiny footprints while preserving their integral; nearest-cell queries can still show visible blocks. Atlas storage includes all depth slices. Device texture limits reject an oversized draft and preserve accepted settings.',{step:.05,min:.01});
   control('Fill missing extinction','fillExtinction','Add only the positive gap between current single-grid foreground extinction and the particle prefix. At 0 in Normal view the fill pass is off. Missing extinction and Suppressed light still evaluate the grid for diagnosis. This changes visibility without changing births, reaction, support or age. Requires depth slices and a current single-grid extinction field.',{step:.05});
   control('Extinction slack','extinctionSlack','Allowed cumulative optical-depth difference before the grid assist intervenes. Larger slack permits more independent fine optical history.',{step:.05});
   const assistRow=document.createElement('label'),assistView=document.createElement('select');assistView.dataset.particle='extinctionView';assistView.setAttribute('aria-label','Extinction view');for(const [v,label] of [[0,'Normal'],[1,'Missing extinction'],[2,'Suppressed light']]){const item=document.createElement('option');item.value=String(v);item.textContent=label;assistView.append(item);}fields.set('extinctionView',{input:assistView,digits:0});assistView.addEventListener('change',()=>invoke('setOptions',{extinctionView:Number(assistView.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;assistView.value=String(settings.extinctionView);sync();}));assistRow.append('Extinction view ',assistView);controlRoot.append(assistRow);
   section('Population and renewal');
   control('Advanced maximum age (reference steps)','maxAge','Separate hard retirement cap in simulation reference time. 0 leaves retirement to the material-dependent representation clock below. This cap does not change the fuel, heat or soot reaction lifetimes or allocated memory.',{step:1});
   control('Live renewal readouts','renewalDiagnostics','Track overwritten and retired carriers, and read compact population statistics once per second. This diagnostic adds counter/readback work; turn it off when judging rendering cost.');
   const readPopulation=document.createElement('button');readPopulation.textContent='Read population now';readPopulation.addEventListener('click',()=>invoke('samplePopulation').catch(e=>{error=e.message;sync();}));renewalLabel=document.createElement('p');renewalLabel.dataset.particleStat='renewal';controlRoot.append(readPopulation,renewalLabel);
   section('Connected material exchange');
   control('Connected exchange','exchangeEnabled','Hard exchange-field gate. Off removes field reduction and gather. Grouping still runs when tracking needs it; set Tracking attempt fraction to 0 to remove that dependency.');
   control('Exchange strength','exchangeStrength','Strength of the overlapping weighted field. All local contributors participate; matching trilinear deposit/gather preserves declared weighted composition totals. 0 removes field passes.',{step:.05});
   control('Exchange rate multiplier','exchangeRate','Multiplier on all exchange rates. Values above 1 accelerate material exchange; 0 removes field passes. This changes material dynamics, not grid time.',{step:.25});
   control('Heat exchange rate','exchangeHeat','Independent thermal exchange multiplier. Values above 1 strengthen heat transfer through the connected field. 0 preserves heat through this exchange.',{step:.25});
   control('Fuel / oxygen exchange rate','exchangeSpecies','Independent exchange multiplier for fuel and oxidizer. It shares the neighborhood with heat but has its own time response.',{step:.25});
   control('Soot exchange rate','exchangeSoot','Independent soot exchange multiplier. 0 leaves carried soot with its carrier during exchange.',{step:.25});
   control('Exchange time (reference steps)','exchangeTime','Exchange response time. Per component the fraction is strength × (1 − exp(−accumulated reaction time × overall rate × component rate / time)).',{step:.5});
   control('Exchange every N sim steps','exchangeEvery','Hard field-pass cadence. Accumulates reaction time between due exchanges; following can still require grouping on acquisition steps. Paused draws do not exchange.',{step:1,digits:0,min:1});
   control('Field spacing (domain units; 0 = cells)','exchangeSpacing','World distance between field nodes in the Fine-normalized domain, whose width is 2. Positive values decouple locality from Fine resolution. 0 uses the cell-scaled setting below. Smaller spacing means more nodes and shorter exchange reach.',{step:.01});
   control('Exchange cell size (Fine cells)','exchangeCellSize','Field spacing in Fine-cell widths, used only when Field spacing is 0. Nodes overlap neighboring bins; no hard exchange wall remains at a bin face.',{step:.25});
   section('Camera emission shutter');
   const shutterRow=document.createElement('label'),shutterStyle=document.createElement('select');
   shutterRow.textContent='Trail appearance ';shutterStyle.dataset.particle='shutterStyle';shutterStyle.setAttribute('aria-label','Trail appearance');
   for(const [value,label] of [[0,'Neutral exposure'],[1,'Authored spark']]){const o=document.createElement('option');o.value=String(value);o.textContent=label;shutterStyle.append(o);}
   fields.set('shutterStyle',{input:shutterStyle,digits:0});shutterStyle.addEventListener('change',()=>invoke('setOptions',{shutterStyle:Number(shutterStyle.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;sync();}));shutterRow.append(shutterStyle);controlRoot.append(shutterRow);
   control('Shutter duration (reference steps)','shutterSteps','Integrate up to two retained observations. Zero disables trails. Camera only; smoke remains current.',{min:0,max:2,step:.05});
   control('Flame draw fraction','shutterFraction','Stable sample of intrinsic emission; smoke and simulation keep every carrier.',{min:.001,max:1,step:.01});
   control('Travel limit (footprint widths)','shutterWidths','Maximum screen travel for the exposed path, in particle widths.',{min:0,step:.1});
   control('Spark core width','shutterCore','Core radius relative to the neutral footprint.',{min:.001,max:1,step:.01});
   control('Spark halo fraction','shutterHalo','Fraction of spark emission assigned to its soft outer support.',{min:0,max:1,step:.01});
   control('Spark head bias','shutterHead','Authored shutter weighting toward the current end. Zero uses uniform exposure.',{min:0,max:1,step:.01});
   control('Spark tail width','shutterTaper','Oldest core radius relative to the current core.',{min:.001,max:1,step:.01});
   section('Optical support');
   control('Source depth support (cells)','depthSupport','Ray interval represented by a source observation, in the local material grid’s cell units. It controls optical path length, separately from the particle’s spatial radius.',{step:.25});
   control('Horizontal radius (source cells)','radius','World X/Z Gaussian radius in the material-cell units recorded at birth. Fine and coarse observations use their own cell size. One radius is one standard deviation; the drawn footprint extends to 2.5 radii. Editing this preserves the vertical radius.',{step:.01,min:.00001,operation:'setRadius'});
   control('Vertical radius (source cells)','verticalRadius','World Y Gaussian radius in the same source-cell units as Horizontal radius. This is the old radius × vertical stretch, exposed in matching units. Editing it preserves the horizontal radius.',{step:.01,min:.00001,operation:'setRadius'});
   control('Flow alignment','flowAlignment','0 keeps the vertical axis; 1 points it along the current sampled grid velocity. Reuses the velocity already fetched for particle advection, with no extra grid queries or neighbor kernel. Direction updates with simulation steps. Use Vertical radius to elongate along it.',{step:.05});
   control('Minimum support width (domain units)','supportFloor','Floor on the birth-cell width used for spatial radius, in the Fine-normalized domain coordinate where the Fine width is 2. 0 keeps source-cell scaling. This can enlarge Fine particles toward coarse support without changing their represented ray length.',{step:.01});
   const projectionRow=document.createElement('label'),projection=document.createElement('select'),projectionLabel=document.createElement('span');projectionLabel.textContent='Footprint projection';projection.title='Local perspective uses the analytic perspective derivative. Previous offset projection preserves the earlier finite-offset appearance and ignores flow orientation. Neither changes the population.';projectionLabel.title=projection.title;projection.dataset.particle='projection';projection.setAttribute('aria-label','Footprint projection');for(const [v,label] of [[1,'Local perspective'],[0,'Previous offset']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;projection.append(o);}fields.set('projection',{input:projection,digits:0});projection.addEventListener('change',()=>invoke('setOptions',{projection:Number(projection.value)}));projectionRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';projectionRow.append(projectionLabel,projection);controlRoot.append(projectionRow);
   control('Emission gain','gain','Multiplier on particle self-emission. It does not add heat or alter the grid simulation.');
   control('Extinction gain','opacity','Multiplier on the optical thickness of all carried soot, including soot sampled from the grid and produced by later burning. This changes visibility without changing soot amount.');
   const profileRow=document.createElement('label'),profile=document.createElement('select');profileRow.textContent='Footprint evaluation ';profile.dataset.particle='profileMode';profile.setAttribute('aria-label','Footprint evaluation');for(const [v,label] of [[0,'Fast Gaussian + soft edge'],[1,'Generalized falloff + soft edge']]){const option=document.createElement('option');option.value=String(v);option.textContent=label;profile.append(option);}fields.set('profileMode',{input:profile,digits:0});profile.addEventListener('change',()=>invoke('setOptions',{profileMode:Number(profile.value)}));profileRow.append(profile);controlRoot.append(profileRow);
   control('Large support weakening','largeSupportFade','Weakens optical contribution as unclamped projected diameter grows from half the ceiling to the ceiling. Requires a positive footprint ceiling. 1 can cull oversized supports completely; 0 leaves their strength alone.',{step:.05});
   control('Optical cutoff','opticalCutoff','Skip a billboard before projection when all of its local optical contribution is at or below this threshold. 0 skips only empty carriers. This preserves carried state and exchange; it changes drawing coverage.',{step:.0001,digits:5});
   control('Emission profile falloff','emissionFalloff','Shape of the finite emission footprint. 1 is Gaussian; larger values flatten the center and steepen the outer decay. The profile is normalized to preserve its integrated optical contribution.',{step:.05});
   control('Emission edge softness','emissionEdgeSoftness','Fraction of the finite emission footprint tapered smoothly at its edge. 0 uses the hard support boundary; 1 tapers across the full support. Normalization preserves the integrated contribution.',{step:.05});
   control('Extinction profile falloff','extinctionFalloff','Shape of the soot extinction footprint, independently from emission. 1 is Gaussian. The same normalized profile is used by particle visibility deposition and optical transfer.',{step:.05});
   control('Extinction edge softness','extinctionEdgeSoftness','Fraction of the finite extinction footprint tapered smoothly to its boundary. Normalization preserves the integrated optical thickness while changing its spatial distribution.',{step:.05});
   section('Volumetric detail (Play 2)');
   control('Detail strength','detailStrength','Amplitude of 3D volumetric curl-billow sub-primitive modulation inside each carrier ellipsoid. 0 preserves the exact smooth Gaussian baseline with zero extra shader cost.',{step:.05});
   const detailSpaceRow=document.createElement('label'),detailSpace=document.createElement('select'),detailSpaceLabel=document.createElement('span');
   detailSpaceLabel.textContent='Detail coordinates';detailSpace.dataset.particle='detailSpace';detailSpace.setAttribute('aria-label','Detail coordinates');
   detailSpace.title='Material-locked (Stage-1 default) rides rigidly in each carrier’s flow-oriented 3D ellipsoid with per-(slot, birthGen) phase (no scrolling in motion, may soften when many carriers overlap). World-coherent samples one shared world 3D field with approximate upward buoyant scroll for A/B testing overlap coherence (coherent in paused stills, can slip in shear/cross-flow).';
   detailSpaceLabel.title=detailSpace.title;
   for(const [v,label] of [[0,'Material-locked (per-carrier)'],[1,'World-coherent (buoyant scroll)']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;detailSpace.append(o);}
   fields.set('detailSpace',{input:detailSpace,digits:0});
   detailSpace.addEventListener('change',()=>invoke('setOptions',{detailSpace:Number(detailSpace.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;detailSpace.value=String(settings.detailSpace);sync();}));
   detailSpaceRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';detailSpace.style.width='100%';detailSpaceRow.append(detailSpaceLabel,detailSpace);controlRoot.append(detailSpaceRow);
   const detailTapsRow=document.createElement('label'),detailTaps=document.createElement('select'),detailTapsLabel=document.createElement('span');
   detailTapsLabel.textContent='Detail 3D taps';detailTaps.dataset.particle='detailTaps';detailTaps.setAttribute('aria-label','Detail 3D taps');
   detailTaps.title='Auto skips tiny carriers (< ~3 px 1σ), uses 1 3D slice tap on ordinary carriers and 2 symmetric front/back chord taps on large foreground carriers (>= 8 px 1σ). 1-tap and 2-tap force those modes for A/B inspection.';
   detailTapsLabel.title=detailTaps.title;
   for(const [v,label] of [[0,'Auto (0 / 1 / 2)'],[1,'1-tap slice'],[2,'2-tap chord']]){const o=document.createElement('option');o.value=String(v);o.textContent=label;detailTaps.append(o);}
   fields.set('detailTaps',{input:detailTaps,digits:0});
   detailTaps.addEventListener('change',()=>invoke('setOptions',{detailTaps:Number(detailTaps.value)}).then(()=>{error=null;sync();}).catch(e=>{error=e.message;detailTaps.value=String(settings.detailTaps);sync();}));
   detailTapsRow.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 9rem;gap:10px;align-items:center;margin:8px 0';detailTaps.style.width='100%';detailTapsRow.append(detailTapsLabel,detailTaps);controlRoot.append(detailTapsRow);
   control('Detail 3D scale','detailScale','Spatial frequency of the tileable 3D curl-billow volume. Higher values pack finer tongues and wisps inside large carriers.',{step:.1,min:.05});
   control('Hot-core / cool-rim shift','detailCoreShift','Luminance-conserving Planckian temperature shift on warm intrinsic flame emission: dense cores shift hotter toward yellow-white while thin rims cool toward red-orange. Leaves cool blue reaction flame and neutral scattered smoke untinted.',{step:.05});
   control('Soot extinction carving','detailSmokeCarve','Contrast of wispy soot extinction and scattered-smoke carving, evaluated in both Pass 2 depth deposition (at depth-field mip) and Pass 4 shading so carved gaps transmit backlit flame.',{step:.05});
   control('Burial contrast fade','detailBurialFade','Attenuated-contrast LOD fade: scales the contrast cutoff so dim smoke buried behind thick foreground extinction drops to 0-tap smooth Gaussians while bright HDR flame stays crisp.',{step:.05});
   section('Reaction and material history');
   control('Chemical burn time (reference steps)','burnTime','The simulation’s Reactant mixing time, shared with carried fuel and oxygen. Lower values consume available reactants faster when heat permits ignition. This is separate from spatial carrier exchange.',{step:1,min:.01,operation:'setReaction'});
   control('Cooling time (reference steps)','cooling','The simulation’s cooling e-folding time, shared with the particles. A parcel retains exp(-dt / time) of its heat. Editing changes the simulation control too.',{step:1,min:.001,operation:'setReaction'});
   control('Reaction heat (simulation units)','heatRelease','The shared simulation heat of combustion per consumed fuel unit. Carried composition uses the same heat release. This edits the thermal reaction, separately from pressure/divergence expansion.',{step:.1,operation:'setReaction'});
   control('Soot yield','sootYield','Shared soot production per consumed fuel unit. It affects future burning in the simulation and carried composition. Existing soot visibility uses Extinction gain.',{operation:'setReaction'});
   control('Refresh light every N steps','lightRefreshEvery','Look up the shared incident light at existing carrier positions. 0 holds existing cached light. New emitter births still get initial illumination. Does not change carrier age, motion, reaction, or births.',{step:1,digits:0});
   control('Captured light gain','scatteredGain','Multiplier on scattered illumination captured at particle birth, independently from intrinsic emission and smoke extinction. 0 removes captured light while preserving the material. Older settings inherit their former carried-smoke gain when this value is absent.');
   control('Captured light lifetime (reference steps)','scatteredLife','E-folding lifetime of captured scattered illumination, using particle age in simulation reference steps. 0 follows Soot retirement time. Short values quench stale lighting without shortening reaction or soot persistence. It does not recompute current illumination.',{step:1});
   control('Soot retirement time (reference steps)','smokeLife','Shared e-folding retirement time for actual soot in the simulation and carried composition. Captured light follows this time only when its own lifetime is 0. Material-dependent Smoky lifetime controls representation survival separately.',{step:1,min:.001,operation:'setReaction'});
   section('Transport');
   control('Grid flow transport','flow','Multiplier on current grid velocity used to move particles. 1 follows that flow; 0 leaves centers still except for Additional rise.');
   control('Additional rise','rise','Extra upward particle acceleration driven by its remaining heat, in Fine-normalized distance per reference-step squared. 0 adds no motion beyond the grid.',{step:.001,digits:5});
   control('Velocity relaxation (reference steps)','drag','Time for additional particle velocity to relax. This affects Additional rise, not the sampled grid velocity.',{step:1,min:.001});
   control('Reaction support expansion','expansion','Fractional growth of both radii as a carrier consumes its initial fuel. 0 holds size; 1 permits doubling after that fuel is spent. It changes the footprint without pushing the grid.');
   const note=document.createElement('p');note.textContent='Carried reaction, exchange, transport and survival use simulation reference time and hold while paused. Radius, normalized profile and visibility edits can be compared on that held material. Camera movement preserves particles. Source-focused collection also preserves them through output and batch resizing; capacity and acquisition-mode changes clear the pool. Tracking and sampling edits affect subsequent updates. Soot follows its carried composition; captured illumination retains its birth lighting and fades separately. Internal depth ordering remains approximate.';root.append(note);sync();
  },async dispose(){disposed=true;stop();try{cohortCockpit.dispose();releaseResidentVolume();lightSlice.dispose();packetSupportView?.dispose();packetOwner?.dispose();popups?.dispose();if(edits){await edits.waitForReplay();if(edits.hasHistoryEntry(coverageTarget))edits.discard(entry=>entry.id===coverageTarget,{preserveUnrelatedActive:true});edits.unregister(coverageTarget);}}finally{if(lightingOwner===win.__kaminosSceneRadiance)lightingOwner?.configureLiveLighting(null);hud?.remove();drags.forEach(x=>x?.dispose?.());try{if(current){current.setOpticalParticles(previous.particles);current.setSplitIntegral(previous.split);current.setOpticalParticleView?.(previous.integralView??null);}}finally{await session.dispose();}}}};
 }
};
