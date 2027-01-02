// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as particleMod from '../src/volume-optical-particles.mjs';
import {PARTICLE_STATE_DEFAULTS} from '../src/volume-particle-state.mjs';
import * as boundaryMod from '../src/volume-ambient-boundary.mjs';
import definition from '../experiments/optical-particles.experiment.mjs';
import {createWorkerParticleExperiment} from '../experiments/worker-particle-controls.mjs';

function makeDom({sharedReaction=null,boundaryState=null,viewport=false}={}){
 const document=new EventTarget();document.activeElement=null;
 class Element extends EventTarget{
  constructor(tag){
   super();this.ownerDocument=document;this.tagName=tag.toUpperCase();
   this.children=[];this.dataset={};this.style={};this.value='';this.min='';this.max='';this.hidden=false;
   const classes=new Set();
   this.classList={add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)};
  }
  get firstChild(){return this.children[0]??null;}
  get parentElement(){return this.parentNode&&this.parentNode.tagName?this.parentNode:null;}
  get valueAsNumber(){return Number(this.value);}
  get selectedOptions(){return this.children.filter(c=>c.tagName==='OPTION'&&String(c.value)===String(this.value));}
  get options(){return this.children.filter(c=>c.tagName==='OPTION');}
  append(...els){
   for(let el of els){
    if(typeof el==='string'){const node=new Element('span');node.textContent=el;el=node;}
    el.parentNode=this;this.children.push(el);
   }
  }
  replaceChildren(...els){this.children=[];this.append(...els);}
  setAttribute(k,v){(this.attrs??={})[k]=String(v);}
  getAttribute(k){return this.attrs?.[k]??null;}
  closest(sel){
   const tags=sel.split(',').map(s=>s.trim().toUpperCase());
   for(let el=this;el;el=el.parentElement)if(tags.includes(el.tagName))return el;
   return null;
  }
  querySelector(sel){return this.querySelectorAll(sel)[0]??null;}
  querySelectorAll(sel){
   const want=sel.split(',').map(s=>s.trim());
   const match=el=>want.some(w=>{
    if(w==='svg[tabindex]')return el.tagName==='SVG'&&el.getAttribute('tabindex')!==null;
    return el.tagName===w.toUpperCase();
   });
   const out=[];
   const walk=el=>{for(const c of el.children){if(match(c))out.push(c);walk(c);}};
   walk(this);return out;
  }
  focus(){document.activeElement=this;}
  blur(){if(document.activeElement===this)document.activeElement=null;this.fire('blur');}
  scrollIntoView(){this.scrolled=true;}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(x=>x!==this);}
  fire(type,init={}){const event=new Event(type,{bubbles:true,cancelable:true});Object.assign(event,init);this.dispatchEvent(event);if(typeof this['on'+type]==='function')this['on'+type](event);}
 }
 document.createElement=t=>new Element(t);
 document.createElementNS=(_ns,t)=>new Element(t);
 document.head=new Element('head');
 document.body=new Element('body');
 const native=new Map();document.getElementById=id=>native.get(id)??null;
 let accepted=particleMod.opticalParticleSettings(),reaction=sharedReaction,boundary=boundaryState;
 const trace={settings:[],boundary:[],reset:[]};
 const runtime={
  ...(viewport?{opticalParticleViewport:()=>({getBoundingClientRect:()=>({left:0,top:0,right:800,bottom:600,width:800,height:600})})}:{}),
  opticalParticleSettings:()=>accepted,
  setOpticalParticles:s=>{trace.settings.push(s);accepted=particleMod.opticalParticleSettings({...accepted,...s});return accepted;},
  setControls(){},
  splitIntegralSettings:()=>({mode:'off'}),
  setSplitIntegral(){},
  setOpticalParticleLiveCohort:r=>({view:r.view,phase:'off',acquisition:null}),
  opticalParticleState:()=>({
   effective:'world-optical-particles',settings:accepted,simulationReaction:reaction,
   sourceRenderScale:1,sourceRaySteps:8,dims:[36,72,36],
  }),
  setParticleSimulationReaction:p=>{reaction={...reaction,...p};return reaction;},
  resetOpticalParticles(){trace.reset.push(true);},
  ...(boundary?{
   ambientBoundaryState:()=>boundaryMod.resolveAmbientBoundary(boundary.controls,{scale:boundary.scale,dims:boundary.dims,reactant:true}),
   setAmbientBoundary:patch=>{
    trace.boundary.push(patch);
    const cur=runtime.ambientBoundaryState().settings;
    const next=boundaryMod.ambientBoundarySettings({...cur,...patch});
    boundary={...boundary,controls:boundaryMod.ambientBoundaryControlPatch(next)};
    return runtime.ambientBoundaryState();
   },
  }:{}),
 };
 document.defaultView=Object.assign(new EventTarget(),{__kaminosVolumePrototype:runtime,Event,crypto:globalThis.crypto,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}});
 return {document,Element,runtime,trace,accepted:()=>accepted};
}

test('baked kernel defaults hover around 0.5 with bias and retire survival clocks by default',()=>{
 assert.equal(PARTICLE_STATE_DEFAULTS.stateLife,0,'duplicate survival clock starts off');
 assert.equal(PARTICLE_STATE_DEFAULTS.lifeFade,0,'survival fade starts off');
 assert.equal(PARTICLE_STATE_DEFAULTS.emissionFalloff,.55);
 assert.equal(PARTICLE_STATE_DEFAULTS.emissionEdgeSoftness,.5);
 assert.equal(PARTICLE_STATE_DEFAULTS.extinctionFalloff,.45);
 assert.equal(PARTICLE_STATE_DEFAULTS.extinctionEdgeSoftness,.6);

 const emitter=particleMod.opticalParticleSettings({acquisitionMode:2,capacity:4096});
 assert.equal(emitter.profileMode,1,'emitter-born carriers use the normalized soft kernel by default');
 assert.equal(emitter.extinctionEdgeSoftness,.6);
 assert.equal(emitter.emissionFalloff,.55);

 const legacyRay=particleMod.opticalParticleSettings({acquisitionMode:1,capacity:4096});
 assert.equal(legacyRay.profileMode,0,'legacy camera-ray setups keep Gaussian profile unless requested');

 assert.equal(typeof particleMod.canonicalParticleSettings,'function');
 const canonical=particleMod.canonicalParticleSettings();
 assert.equal(canonical.acquisitionMode,2);
 assert.equal(canonical.depthMode,1);
 assert.equal(canonical.projection,1);
 assert.equal(canonical.precomputeVisibility,true);
 assert.equal(canonical.apertureBirth,true);
 assert.equal(canonical.carryVelocity,true);
 assert.equal(canonical.exchangeWholeSheet,true);
 assert.equal(canonical.exchangeSpacing,0);
 assert.equal(canonical.exchangeCellSize,1);
 assert.equal(canonical.exchangeEmitterSubdivisions,2);
 assert.equal(canonical.airEnabled,true);
 assert.equal(canonical.parcelDensity,1);
 assert.equal(canonical.coverage.basis,'heat');
 assert.equal(canonical.coverage.gridTransfer?.enabled,true);

 // Explicit saved looks override canonical defaults verbatim without silent drift
 const saved=particleMod.canonicalParticleSettings({
  capacity:90000,emissionFalloff:.5826953125,extinctionFalloff:.25,extinctionEdgeSoftness:.6366666667,
  particleScale:.305,parcelDensity:0,coverage:{basis:'heat',heatMax:1.4},
 });
 assert.equal(saved.capacity,90000);
 assert.equal(saved.extinctionFalloff,.25);
 assert.equal(saved.particleScale,.305);
 assert.equal(saved.parcelDensity,0);
});

test('ambient boundary canonicalizes to Fine-cell widths invariant to 300-unit domain scale',()=>{
 const hugeBox={scale:149.4438,translate:[27.26,94.71,14.15],dims:[32,64,32],reactant:true};
 const unitBox={scale:1,translate:[0,0,0],dims:[32,64,32],reactant:true};
 const fineBox={scale:149.4438,translate:[27.26,94.71,14.15],dims:[64,128,64],reactant:true};

 const patch=boundaryMod.ambientBoundaryControlPatch(boundaryMod.ambientBoundarySettings({widthCells:.5}));
 const huge=boundaryMod.resolveAmbientBoundary(patch,hugeBox);
 const unit=boundaryMod.resolveAmbientBoundary(patch,unitBox);
 const fine=boundaryMod.resolveAmbientBoundary(patch,fineBox);

 assert.equal(huge.effective.widthCells,.5);
 assert.equal(huge.effective.widthLocal,.5*(2/32));
 assert.equal(unit.effective.widthLocal,huge.effective.widthLocal,'domain world scale cannot expand local sponge depth');
 assert.equal(fine.effective.widthCells,.5);
 assert.equal(fine.effective.widthLocal,.5*(2/64),'finer grids shrink physical sponge thickness with cell pitch');

 // Explicit widthCells clears a legacy widthWorld=15 trap
 const superseded=boundaryMod.ambientBoundarySettings({widthWorld:15,widthCells:.5});
 assert.equal(superseded.widthCells,.5);
 assert.equal(superseded.widthWorld,null);
});

test('coupled optical quality and residence-capacity governors respect Pareto invariants and never mutate flame physics',()=>{
 assert.equal(typeof particleMod.resolveOpticalParticleGovernor,'function');
 assert.equal(typeof particleMod.stepOpticalQualityGovernor,'function');

 const base=particleMod.canonicalParticleSettings({
  burnTime:4.5,cooling:38,sootYield:.31,nozzleBlend:.82,velocityMemory:.65,velocityDecay:.18,airVolume:.22,
  emitterBirthsPerStep:200,exchangeEmitterSubdivisions:2,
 });
 const fast=particleMod.resolveOpticalParticleGovernor(base,{quality:'fast',dims:[36,72,36]});
 const balanced=particleMod.resolveOpticalParticleGovernor(base,{quality:'balanced',dims:[36,72,36]});
 const high=particleMod.resolveOpticalParticleGovernor(base,{quality:'high',dims:[36,72,36]});

 for(const tier of [fast,balanced,high]){
  assert.equal(tier.settings.targetScale,1,'governor never blurs particle splat target resolution');
  assert.ok(tier.settings.depthScale<1,'governor keeps depthScale < 1 so variance prefiltering stays active');
  assert.equal(tier.settings.autoCull,true);
  // Physics / burner regime parameters are strictly untouched
  for(const k of ['burnTime','cooling','sootYield','nozzleBlend','velocityMemory','velocityDecay','airVolume']){
   assert.equal(tier.settings[k],base[k],'governor must never alter physical regime parameter '+k);
  }
 }
 assert.ok(fast.settings.depthScale<balanced.settings.depthScale&&balanced.settings.depthScale<high.settings.depthScale);
 assert.ok(fast.settings.depthSlices<=balanced.settings.depthSlices&&balanced.settings.depthSlices<=high.settings.depthSlices);
 assert.ok(fast.settings.smokeGridWidth<=balanced.settings.smokeGridWidth&&balanced.settings.smokeGridWidth<=high.settings.smokeGridWidth);

 // Residence capacity scales with birth rate and cooling residence time
 const lowBirths=particleMod.resolveOpticalParticleGovernor({...base,emitterBirthsPerStep:200},{quality:'balanced',dims:[36,72,36],autoCapacity:true});
 const moreBirths=particleMod.resolveOpticalParticleGovernor({...base,emitterBirthsPerStep:600},{quality:'balanced',dims:[36,72,36],autoCapacity:true});
 assert.ok(moreBirths.settings.capacity>lowBirths.settings.capacity,'higher birth rate expands steady-state slot pool');
 assert.equal(moreBirths.capacityStatus.saturated,false);

 // Closed-loop targetFrameMs stepping has hysteresis and never oscillates in-band
 let state={level:1,emaMs:16};
 const held=particleMod.stepOpticalQualityGovernor(state,{sampleMs:16.4,targetFrameMs:16.7});
 assert.equal(held.changed,false,'in-band frame time holds quality steady');
 for(let i=0;i<6;i++)state=particleMod.stepOpticalQualityGovernor(state,{sampleMs:28,targetFrameMs:16.7});
 assert.ok(state.level<1,'sustained frame-budget overrun steps optical quality down');
});

test('page cockpit collapses kernel, removes survival and ray clutter, quarantines legacy harnesses, and governs quality without pool reset',async()=>{
 const dom=makeDom({
  sharedReaction:{burnTime:4,cooling:32,heatRelease:5,sootYield:.2,smokeLife:80},
  boundaryState:{controls:{ambientBoundaryWidth:null,ambientBoundaryExchangeTime:1,ambientBoundaryVelocityDamping:1},scale:149.44,dims:[32,64,32]},
 });
 let frame;
 const writes=[];
 const owner=await definition.create({
  host:{controls:{document:dom.document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({onFrame:fn=>{frame=fn;return()=>{};},redraw(){},dispose(){}})}},
  inputs:{},record(){},updateInputs:v=>writes.push(v),
 });
 const root=new dom.Element('div');
 owner.mount({root,document:dom.document,invoke:async(op,v)=>owner.operations[op](v)});
 const all=el=>[el,...el.children.flatMap(all)];
 const field=key=>all(root).find(el=>el.dataset?.particle===key);

 try{
  // Fresh mount uses canonical emitter setup and 0.5 Fine-cell boundary sponge
  assert.equal(dom.accepted().acquisitionMode,2);
  assert.equal(dom.accepted().profileMode,1);
  assert.equal(dom.accepted().stateLife,0);
  assert.equal(dom.runtime.ambientBoundaryState().effective.widthCells,.5);
  assert.ok(field('ambientWidthCells'),'primary boundary uses Fine-cell contact width');
  assert.equal(field('ambientWidthWorld'),undefined,'deceptive world-unit sponge slider is gone from the cockpit');

  // Kernel controls exist inside a collapsed <details> summary "Kernel profile"
  const soft=field('extinctionEdgeSoftness');
  assert.ok(soft,'kernel softness remains reachable');
  const kernelDetails=soft.closest('details');
  assert.ok(kernelDetails,'kernel controls are inside a collapsible details block');
  assert.equal(!!kernelDetails.open,false,'kernel profile starts collapsed');
  assert.match(kernelDetails.firstChild.textContent,/kernel/i);

  // Retired survival clocks, threshold smoke gates, and camera-ray scaffolding are removed from DOM
  for(const retired of [
   'stateLife','lifeFuel','lifeHeat','lifeSmoke','lifeQuiet','lifeFade',
   'smokeHandoffAge','smokeHandoffSteps','smokeHandoffSupport','smokeHandoffHeat','smokeHandoffFuel','smokeHandoffGlow',
   'acquisitionMode','acquisitionSamples','refresh','filmJitter','fineCoverage','coarseCoverage','sourceBias','fineAcquisition','depthSupport',
   'followFraction','followJitter','followFuel','followHeat','followSmoke',
  ]){
   assert.equal(field(retired),undefined,retired+' must not clutter the canonical cockpit');
  }

  // Quarantined research harnesses are inside a collapsed <details>
  for(const qKey of ['detailStrength','shutterSteps','reactingFadeStrength','exchangeSpacing']){
   const qField=field(qKey);
   assert.ok(qField,qKey+' remains quarantined for legacy/diagnostic access');
   const qDetails=qField.closest('details');
   assert.ok(qDetails&&!qDetails.open,qKey+' must be collapsed inside quarantined disclosure');
  }

  // Optical quality governor changes resolution/culling tier live without resetting particles
  const qualitySelect=field('opticalQuality');
  assert.ok(qualitySelect,'optical quality governor select is mounted');
  qualitySelect.value='fast';qualitySelect.fire('change');await Promise.resolve();
  assert.equal(dom.accepted().depthSlices,24);
  assert.equal(dom.trace.reset.length,0,'quality governor never clears retained carriers');
 }finally{
  await owner.dispose();
 }
});

test('worker cockpit shares the canonical surface without exchangeSpacing or reactingFade traps',async()=>{
 const dom=makeDom();
 let workerSettings=particleMod.opticalParticleSettings();
 let workerBoundary=boundaryMod.resolveAmbientBoundary({ambientBoundaryWidth:null,ambientBoundaryExchangeTime:1,ambientBoundaryVelocityDamping:1},{scale:149.44,dims:[32,64,32],reactant:true});
 const patches=[];
 const host={
  flame:{
   read:()=>({active:true}),
   readLighting:async()=>({native:{gain:1},requested:null}),
   setLighting:async patch=>({native:{gain:1},requested:patch}),
   readOpticalParticles:async()=>({
    settings:workerSettings,ambientBoundary:workerBoundary,sceneOwnsSetup:false,effective:'world-optical-particles',
    reason:null,velocity:{},exchange:{},air:{enabled:true,reason:'active'},generation:1,
   }),
   setOpticalParticles:async patch=>{
    patches.push(patch);
    workerSettings=particleMod.opticalParticleSettings({...workerSettings,...patch});
    return workerSettings;
   },
   setAmbientBoundary:async patch=>{
    const next=boundaryMod.ambientBoundarySettings({...workerBoundary.settings,...patch});
    workerBoundary=boundaryMod.resolveAmbientBoundary(boundaryMod.ambientBoundaryControlPatch(next),{scale:149.44,dims:[32,64,32],reactant:true});
    return workerBoundary;
   },
   coverageGesture:async()=>({}),
   setPaused:async()=>{},
  },
 };
 const workerEx=await createWorkerParticleExperiment({host,inputs:{},updateInputs(){}});
 const root=new dom.Element('div');
 workerEx.mount({root,document:dom.document,invoke:async(op,v)=>workerEx.operations[op](v)});
 const all=el=>[el,...el.children.flatMap(all)];
 const field=key=>all(root).find(el=>el.dataset?.particle===key);
 try{
  assert.equal(workerSettings.acquisitionMode,2);
  assert.equal(workerSettings.exchangeWholeSheet,true);
  assert.equal(workerSettings.exchangeSpacing,0);
  assert.equal(workerSettings.parcelDensity,1);
  assert.equal(workerBoundary.effective.widthCells,.5,'worker fresh open clamps unauthored boundary to 0.5 Fine cells');
  // Footguns removed from worker cockpit
  for(const gone of ['exchangeSpacing','exchangeRefineEmitter','exchangeEmitterPadding','exchangeWholeSheet','reactingFadeStrength','reactingFadeStart']){
   assert.equal(field(gone),undefined,gone+' must not appear in worker particle cockpit');
  }
  // Canonical controls present in worker cockpit
  for(const present of ['emitterBirthsPerStep','exchangeEmitterSubdivisions','nozzleBlend','velocityMemory','airVolume','smokeHandoff','smokeGridWidth','particleScale','gain','opacity','extinctionEdgeSoftness','opticalQuality','ambientWidthCells']){
   assert.ok(field(present),'worker cockpit must expose canonical control '+present);
  }
  const kernelDetails=field('extinctionEdgeSoftness').closest('details');
  assert.ok(kernelDetails&&!kernelDetails.open,'worker kernel profile starts collapsed');
  assert.ok(all(dom.document.body).some(el=>el.getAttribute?.('aria-label')==='Smoke grid share curve'),'worker Alt-P popup mounts the Smoke grid share curve');
 }finally{
  await workerEx.dispose();
 }
});
