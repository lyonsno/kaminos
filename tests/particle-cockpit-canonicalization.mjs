// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as particleMod from '../src/volume-optical-particles.mjs';
import {PARTICLE_STATE_DEFAULTS} from '../src/volume-particle-state.mjs';
import * as boundaryMod from '../src/volume-ambient-boundary.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import definition from '../experiments/optical-particles.experiment.mjs';
import {createWorkerParticleExperiment} from '../experiments/worker-particle-controls.mjs';

function makeDom({sharedReaction=null,boundaryState=null,viewport=false,dims=[36,72,36],deviceLimits=null,rejectTargetBelow=0}={}){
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
 let accepted=particleMod.opticalParticleSettings(),reaction=sharedReaction,boundary=boundaryState,timings=null,retainedSmoke={shape:[48,96,48],transferring:true,lighting:'none'};
 const trace={settings:[],boundary:[],reset:[],clearSmoke:[]};
 const runtime={
  ...(viewport?{opticalParticleViewport:()=>({getBoundingClientRect:()=>({left:0,top:0,right:800,bottom:600,width:800,height:600})})}:{}),
  opticalParticleSettings:()=>accepted,
  validateOpticalParticleBudget:s=>{if(rejectTargetBelow>0&&s.depthSlices<=rejectTargetBelow)throw Error('Simulated budget rejection');},
  setOpticalParticles:s=>{
   if(rejectTargetBelow>0&&s.depthSlices<=rejectTargetBelow)throw Error('Simulated budget rejection');
   trace.settings.push(s);accepted=particleMod.opticalParticleSettings({...accepted,...s});return accepted;
  },
  setControls(){},
  splitIntegralSettings:()=>({mode:'off'}),
  setSplitIntegral(){},
  setOpticalParticleLiveCohort:r=>({view:r.view,phase:'off',acquisition:null}),
  opticalParticleState:()=>({
   effective:'world-optical-particles',settings:accepted,simulationReaction:reaction,
   smokeHandoff:retainedSmoke,
   sourceRenderScale:1,sourceRaySteps:8,dims,deviceLimits,timings,
  }),
  setParticleSimulationReaction:p=>{reaction={...reaction,...p};return reaction;},
  clearOpticalParticleSmoke(){trace.clearSmoke.push(true);retainedSmoke=null;},
  resetOpticalParticles(){trace.reset.push(true);retainedSmoke=null;},
  ...(boundary?{
   ambientBoundaryState:()=>boundaryMod.resolveAmbientBoundary(boundary.controls,{scale:boundary.scale,dims:boundary.dims,reactant:true}),
   setAmbientBoundary:patch=>{
    trace.boundary.push(patch);
    const cur=runtime.ambientBoundaryState().settings;
    const next=boundaryMod.mergeAmbientBoundaryPatch(cur,patch);
    boundary={...boundary,controls:boundaryMod.ambientBoundaryControlPatch(next)};
    return runtime.ambientBoundaryState();
   },
  }:{}),
 };
 document.defaultView=Object.assign(new EventTarget(),{__kaminosVolumePrototype:runtime,Event,crypto:globalThis.crypto,requestAnimationFrame:()=>1,cancelAnimationFrame:()=>{}});
 return {document,Element,runtime,trace,accepted:()=>accepted,setTimings:t=>{timings=t;}};
}

test('historical PARTICLE_STATE_DEFAULTS stay intact while canonicalParticleSettings bakes ~0.5+bias kernel, retired survival clocks, and active smoke handoff',()=>{
 // F2 + W3a: historical partial saves keep exact pre-change defaults
 assert.equal(PARTICLE_STATE_DEFAULTS.stateLife,1);
 assert.equal(PARTICLE_STATE_DEFAULTS.lifeFade,.2);
 assert.equal(PARTICLE_STATE_DEFAULTS.emissionFalloff,1);
 assert.equal(PARTICLE_STATE_DEFAULTS.extinctionFalloff,1);
 assert.equal(PARTICLE_STATE_DEFAULTS.emissionEdgeSoftness,.2);
 assert.equal(PARTICLE_STATE_DEFAULTS.extinctionEdgeSoftness,.3);

 const historicalPartial=particleMod.opticalParticleSettings({acquisitionMode:2,capacity:4096});
 assert.equal(historicalPartial.profileMode,0,'partial historical emitter save keeps original profileMode=0');
 assert.equal(historicalPartial.stateLife,1,'partial historical save keeps original survival clock');
 assert.equal(historicalPartial.emissionFalloff,1);

 // Fresh canonical sessions get baked ~0.5+bias kernel, survival off, and smokeHandoff=1 (W2 + F3.2)
 const canonical=particleMod.canonicalParticleSettings();
 assert.equal(canonical.acquisitionMode,2);
 assert.equal(canonical.profileMode,1);
 assert.equal(canonical.emissionFalloff,.55);
 assert.equal(canonical.emissionEdgeSoftness,.5);
 assert.equal(canonical.extinctionFalloff,.45);
 assert.equal(canonical.extinctionEdgeSoftness,.6);
 assert.equal(canonical.stateLife,0);
 assert.equal(canonical.lifeFade,0);
 assert.equal(canonical.smokeHandoff,1,'fresh canonical open activates spent-smoke transfer so cooled carriers exit the pool');
 assert.equal(canonical.smokeGridWidth,48);
 assert.equal(canonical.parcelDensity,1);
 assert.equal(canonical.coverage.basis,'heat');
 assert.equal(canonical.coverage.gridTransfer?.enabled,true);
 assert.equal(canonical.smokeHandoffHeat,.2);
 assert.deepEqual(canonical.coverage.gridTransfer?.points,[[0,1],[Math.fround(.1),1],[Math.fround(.2),0],[1,0]]);
 assert.deepEqual(particleMod.OPTICAL_QUALITY_MODES,['fast','balanced','high','custom']);
 assert.equal(particleMod.inferOpticalQualityMode(canonical,[36,72,36]),'balanced');
 assert.equal(particleMod.inferOpticalQualityMode({...canonical,smokeGridWidth:24},[36,72,36]),'custom','manual smokeGridWidth flips quality to custom');
});

test('ambient boundary Fine-cell widths stay scale-invariant and preserve round-trip transitions back to widthWorld',()=>{
 const hugeBox={scale:149.4438,translate:[27.26,94.71,14.15],dims:[32,64,32],reactant:true};
 const unitBox={scale:1,translate:[0,0,0],dims:[32,64,32],reactant:true};
 const fineBox={scale:149.4438,translate:[27.26,94.71,14.15],dims:[64,128,64],reactant:true};

 assert.equal(typeof boundaryMod.mergeAmbientBoundaryPatch,'function');
 assert.equal(typeof boundaryMod.mergeAmbientBoundaryControls,'function');

 const cellsSettings=boundaryMod.ambientBoundarySettings({widthCells:.5});
 const huge=boundaryMod.resolveAmbientBoundary(boundaryMod.ambientBoundaryControlPatch(cellsSettings),hugeBox);
 const unit=boundaryMod.resolveAmbientBoundary(boundaryMod.ambientBoundaryControlPatch(cellsSettings),unitBox);
 const fine=boundaryMod.resolveAmbientBoundary(boundaryMod.ambientBoundaryControlPatch(cellsSettings),fineBox);

 assert.equal(huge.effective.widthCells,.5);
 assert.equal(huge.effective.widthLocal,.5*(2/32));
 assert.equal(unit.effective.widthLocal,huge.effective.widthLocal);
 assert.equal(fine.effective.widthLocal,.5*(2/64));

 // F1.1: applying a legacy widthWorld patch after widthCells=0.5 clears widthCells and honors widthWorld
 const backToWorld=boundaryMod.mergeAmbientBoundaryPatch(cellsSettings,{widthWorld:15,exchangeTime:1,velocityDamping:0});
 assert.equal(backToWorld.widthCells,null);
 assert.equal(backToWorld.widthWorld,15);
 const backToCells=boundaryMod.mergeAmbientBoundaryPatch(backToWorld,{widthCells:.5});
 assert.equal(backToCells.widthCells,.5);
 assert.equal(backToCells.widthWorld,null);

 // F1.1 + R2-F1.1 preset/DOM setControls path: full DOM/inspector snapshots with ambientBoundaryWidth: null preserve cells override, while explicit non-null width clears it
 const controlsWithCells=boundaryMod.ambientBoundaryControlPatch(cellsSettings);
 const snapshotWithEmptyWorld=boundaryMod.mergeAmbientBoundaryControls(controlsWithCells,{resolution:48,ambientBoundaryWidth:null});
 assert.equal(snapshotWithEmptyWorld.ambientBoundaryWidthCells,.5,'full control snapshot with null world width preserves 0.5-cell sponge');
 assert.equal(boundaryMod.resolveAmbientBoundary(snapshotWithEmptyWorld,hugeBox).effective.widthCells,.5);
 const mergedControls=boundaryMod.mergeAmbientBoundaryControls(controlsWithCells,{ambientBoundaryWidth:15});
 assert.equal(mergedControls.ambientBoundaryWidthCells,null);
 assert.equal(boundaryMod.resolveAmbientBoundary(mergedControls,hugeBox).effective.widthWorld,15);
});

test('coupled governors honor live dims and GPU limits, preserve maxFootprint/physics, and use capacity hysteresis',()=>{
 const base=particleMod.canonicalParticleSettings({
  burnTime:4.5,cooling:38,sootYield:.31,nozzleBlend:.82,velocityMemory:.65,velocityDecay:.18,airVolume:.22,
  emitterBirthsPerStep:200,exchangeEmitterSubdivisions:2,maxFootprint:23.5,pixelFloor:.65,
 });
 const smallGrid=particleMod.resolveOpticalParticleGovernor(base,{quality:'balanced',dims:[18,36,18]});
 const largeGrid=particleMod.resolveOpticalParticleGovernor(base,{quality:'balanced',dims:[48,96,48]});
 assert.equal(smallGrid.settings.smokeGridWidth,24,'18-wide Fine grid scales balanced smoke grid to 24');
 assert.equal(largeGrid.settings.smokeGridWidth,64,'48-wide Fine grid scales balanced smoke grid to 64');
 assert.equal(smallGrid.settings.maxFootprint,23.5,'governor never mutates authored maxFootprint');
 assert.equal(smallGrid.settings.pixelFloor,.65,'governor never mutates authored pixelFloor');

 // autoOnly option still supported for callers, while static quality tiers are ['fast','balanced','high','custom']
 const autoStep=particleMod.resolveOpticalParticleGovernor(base,{quality:'balanced',level:.5,dims:[36,72,36],autoOnly:true});
 assert.deepEqual(Object.keys(autoStep.opticalPatch).sort(),['depthScale','depthSlices']);

 // Constrained GPU storage limits clamp autoCapacity cleanly and report saturation
 const tightLimits={maxBufferSize:4*1024*1024,maxStorageBufferBindingSize:4*1024*1024,maxComputeWorkgroupsPerDimension:65535};
 const clamped=particleMod.resolveOpticalParticleGovernor({...base,emitterBirthsPerStep:800},{quality:'balanced',dims:[36,72,36],autoCapacity:true,limits:tightLimits});
 assert.ok((clamped.settings.capacity+clamped.settings.airCapacity)*96<=4*1024*1024,'clamps total pool bytes within GPU binding limit');
 assert.equal(clamped.capacityStatus.saturated,true);

 // Capacity hysteresis: small +2% birth/cooling nudges keep current capacity without wiping the pool
 const seeded=particleMod.resolveOpticalParticleGovernor(base,{quality:'balanced',dims:[36,72,36],autoCapacity:true});
 const tinyNudge=particleMod.resolveOpticalParticleGovernor({...seeded.settings,cooling:38.5},{quality:'custom',dims:[36,72,36],autoCapacity:true,preservePoolHysteresis:true});
 assert.deepEqual(tinyNudge.capacityPatch,{},'small scrub within headroom does not reallocate or wipe carrier pool');
 const bigJump=particleMod.resolveOpticalParticleGovernor({...seeded.settings,emitterBirthsPerStep:900},{quality:'custom',dims:[36,72,36],autoCapacity:true,preservePoolHysteresis:true});
 assert.ok(bigJump.capacityPatch.capacity>seeded.settings.capacity,'large birth increase expands capacity');
});

test('page cockpit preserves historical boundaries, uses real dims, suspends smoke without wiping carriers, and rejects invalid edits atomically',async()=>{
 const edits=createSceneEdits({read:()=>null,write:()=>{}});
 let dummy=0;edits.register('@scene',{read:()=>({dummy}),check:v=>v,write:v=>{dummy=v.dummy;}});

 // F1.2: Historical saved emitter scene without ambientBoundary keeps legacy 0.14 boundary
 const savedDom=makeDom({
  boundaryState:{controls:{ambientBoundaryWidth:null,ambientBoundaryExchangeTime:1,ambientBoundaryVelocityDamping:1},scale:149.44,dims:[32,64,32]},
 });
 const savedOwner=await definition.create({
  host:{controls:{document:savedDom.document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({onFrame:()=>()=>{},redraw(){},dispose(){}})}},
  inputs:{particles:{acquisitionMode:2,capacity:4096},governor:{quality:'balanced'}},record(){},updateInputs(){},
 });
 try{
  assert.equal(savedDom.runtime.ambientBoundaryState().effective.widthLocal,.14,'saved emitter scene without ambientBoundary keeps historical 0.14 sponge');
  assert.equal(savedOwner.read().governor.quality,'custom','saved particles infer actual quality mode rather than trusting stale governor input');
 }finally{await savedOwner.dispose();}

 // R2-F2: Fresh page open with inputs.governor (and legacy 'auto' normalization) resolves governor on initial mount
 const govInitDom=makeDom({dims:[48,96,48]});
 const govInitOwner=await definition.create({
  host:{controls:{document:govInitDom.document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({onFrame:()=>()=>{},redraw(){},dispose(){}})}},
  inputs:{governor:{quality:'high',autoCapacity:true}},record(){},updateInputs(){},
 });
 try{
  assert.equal(govInitDom.accepted().depthSlices,48,'fresh mount applies inputs.governor quality');
  assert.equal(govInitDom.accepted().smokeGridWidth,64,'fresh mount sizes high smokeGridWidth from 48-wide dims');
 }finally{await govInitOwner.dispose();}

 // Fresh session with 48-wide Fine grid, real edits session, and budget-rejection threshold
 const dom=makeDom({
  dims:[48,96,48],
  rejectTargetBelow:12,
  sharedReaction:{burnTime:4,cooling:32,heatRelease:5,sootYield:.2,smokeLife:80},
  boundaryState:{controls:{ambientBoundaryWidth:null,ambientBoundaryExchangeTime:1,ambientBoundaryVelocityDamping:1},scale:149.44,dims:[48,96,48]},
 });
 dom.document.defaultView.kaminosSceneEdits=edits;
 let frame;
 const owner=await definition.create({
  host:{controls:{document:dom.document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({onFrame:fn=>{frame=fn;return()=>{};},redraw(){},dispose(){}})}},
  inputs:{},record(){},updateInputs(){},
 });
 const root=new dom.Element('div');
 owner.mount({root,document:dom.document,invoke:async(op,v)=>owner.operations[op](v)});
 const all=el=>[el,...el.children.flatMap(all)];
 const field=key=>all(root).find(el=>el.dataset?.particle===key);

 try{
  assert.equal(dom.accepted().acquisitionMode,2);
  assert.equal(dom.accepted().smokeHandoff,1);
  assert.equal(dom.runtime.ambientBoundaryState().effective.widthCells,.5);
  assert.ok(field('extinctionEdgeSoftness').closest('details')&&!field('extinctionEdgeSoftness').closest('details').open);

  // F3.1: Governor uses live 48-wide dims (balanced -> smokeGridWidth 64)
  owner.operations.setGovernor({quality:'high'});
  assert.equal(dom.accepted().smokeGridWidth,64);
  assert.equal(owner.read().governor.quality,'high');

  // F4.2: Rejected edit and rejected governor transition do NOT corrupt governor.quality
  assert.throws(()=>owner.operations.setOptions({targetScale:-1}));
  assert.equal(owner.read().governor.quality,'high','rejected setOptions leaves governor quality intact');
  assert.throws(()=>owner.operations.setOptions({depthSlices:8}),/budget rejection/);
  assert.equal(owner.read().governor.quality,'high','budget-rejected governed key edit leaves governor quality intact');

  // R2-F1.2: boundaryOverrides clears widthCells when transitioning to widthWorld
  owner.operations.setAmbientBoundary({widthCells:.75});
  owner.operations.setAmbientBoundary({widthWorld:15});
  assert.equal(owner.snapshotInputs().ambientBoundary.widthCells,null);
  assert.equal(owner.snapshotInputs().ambientBoundary.widthWorld,15);
  assert.ok(Math.abs(dom.runtime.ambientBoundaryState().effective.widthWorld-15)<1e-12);

  // R2-W2 + R3-F2: Diagnostic & cohort controls are disabled while persistent smoke is active/retained, and 1-click suspend clears ONLY retained smoke without wiping live carriers
  const pickBtn=all(root).find(el=>el.tagName==='BUTTON'&&el.textContent==='Pick a seed');
  assert.equal(field('lockIntegrationView').disabled,true,'lockIntegrationView disabled while smokeHandoff=1');
  assert.equal(field('debugView').disabled,true,'debugView disabled while smokeHandoff=1');
  assert.equal(pickBtn.disabled,true,'Pick a seed disabled while smokeHandoff=1');
  owner.operations.suspendSmokeForInspection();
  assert.equal(dom.accepted().smokeHandoff,0);
  assert.equal(dom.trace.clearSmoke.length,1,'clears only retained passive smoke grid');
  assert.equal(dom.trace.reset.length,0,'suspendSmokeForInspection must NOT wipe live carrier pool');
  assert.equal(field('lockIntegrationView').disabled,false,'suspendSmokeForInspection unlocks lockIntegrationView');
  assert.equal(field('debugView').disabled,false,'suspendSmokeForInspection unlocks debugView');
  assert.equal(pickBtn.disabled,false,'suspendSmokeForInspection unlocks Pick a seed');
  owner.operations.setOptions({lockIntegrationView:true});
  assert.equal(dom.accepted().lockIntegrationView,true);
  owner.operations.setOptions({lockIntegrationView:false,smokeHandoff:1});

  // R2-F2: Runtime replacement in a fresh session preserves live user edits instead of resetting to canonical defaults
  owner.operations.setOptions({emitterBirthsPerStep:500,gain:2.5});
  const replacementDom=makeDom({
   dims:[48,96,48],
   sharedReaction:{burnTime:4,cooling:32,heatRelease:5,sootYield:.2,smokeLife:80},
   boundaryState:{controls:{ambientBoundaryWidth:null,ambientBoundaryExchangeTime:1,ambientBoundaryVelocityDamping:1},scale:149.44,dims:[48,96,48]},
  });
  dom.document.defaultView.__kaminosVolumePrototype=replacementDom.runtime;
  frame({deltaSeconds:.016});
  assert.equal(replacementDom.accepted().emitterBirthsPerStep,500,'runtime replacement preserves live births edit');
  assert.equal(replacementDom.accepted().gain,2.5,'runtime replacement preserves live gain edit');
  assert.ok(Math.abs(replacementDom.runtime.ambientBoundaryState().effective.widthWorld-15)<1e-12,'runtime replacement preserves widthWorld transition');
 }finally{
  await owner.dispose();
 }
});

test('worker cockpit preserves Width/Length independently, respects saved inputs on reopen, and shares dims/limits/autoCapacity',async()=>{
 const dom=makeDom();
 let workerSettings=particleMod.opticalParticleSettings();
 let workerBoundary=boundaryMod.resolveAmbientBoundary({ambientBoundaryWidth:null,ambientBoundaryExchangeTime:1,ambientBoundaryVelocityDamping:1},{scale:149.44,dims:[18,36,18],reactant:true});
 const makeHost=({rejectBelow=0}={})=>({
  flame:{
   read:()=>({active:true}),
   readLighting:async()=>({native:{gain:1},requested:null}),
   setLighting:async patch=>({native:{gain:1},requested:patch}),
   readOpticalParticles:async()=>({
    settings:workerSettings,ambientBoundary:workerBoundary,dims:[18,36,18],
    deviceLimits:{maxBufferSize:64*1024*1024,maxStorageBufferBindingSize:64*1024*1024,maxComputeWorkgroupsPerDimension:65535},
    sceneOwnsSetup:false,effective:'world-optical-particles',
    reason:null,velocity:{},exchange:{},air:{enabled:true,reason:'active'},generation:1,
   }),
   setOpticalParticles:async patch=>{
    if(rejectBelow>0&&patch.depthSlices<=rejectBelow)throw Error('Worker budget rejection');
    workerSettings=particleMod.opticalParticleSettings({...workerSettings,...patch});
    return workerSettings;
   },
   setAmbientBoundary:async patch=>{
    const next=boundaryMod.mergeAmbientBoundaryPatch(workerBoundary.settings,patch);
    workerBoundary=boundaryMod.resolveAmbientBoundary(boundaryMod.ambientBoundaryControlPatch(next),{scale:149.44,dims:[18,36,18],reactant:true});
    return workerBoundary;
   },
   coverageGesture:async()=>({}),
   setPaused:async()=>{},
  },
 });

 // F1.2 + F3.2: Reopening worker with saved inputs.particles preserves explicit smokeGridWidth and unauthored boundary
 const savedWorker=await createWorkerParticleExperiment({
  host:makeHost(),
  inputs:{particles:{acquisitionMode:2,capacity:8192,smokeGridWidth:20},governor:{quality:'balanced'}},
  updateInputs(){},
 });
 try{
  assert.equal(workerSettings.smokeGridWidth,20,'persisted governor.quality cannot overwrite explicit saved smokeGridWidth');
  assert.equal(workerBoundary.effective.widthLocal,.14,'saved worker particles without ambientBoundary preserve 0.14 boundary');
 }finally{await savedWorker.dispose();}

 // Fresh worker mount uses live 18-wide dims (smokeGridWidth 24), clamps boundary to 0.5 cells, preserves Y when editing X, and expands autoCapacity
 let persisted=null;
 const workerEx=await createWorkerParticleExperiment({host:makeHost({rejectBelow:12}),inputs:{},updateInputs:v=>{persisted=v;}});
 const root=new dom.Element('div');
 workerEx.mount({root,document:dom.document,invoke:async(op,v)=>workerEx.operations[op](v)});
 try{
  assert.equal(workerSettings.smokeHandoff,1);
  assert.equal(workerSettings.smokeGridWidth,24,'fresh worker open sizes smokeGridWidth from live 18-wide dims');
  assert.equal(workerSettings.stateLife,0,'R3-F1: fresh worker retires legacy survival clock');
  assert.equal(workerSettings.lifeFade,0,'R3-F1: fresh worker retires legacy lifeFade');
  assert.equal(workerSettings.smokeHandoffHeat,.2,'R3-F1: fresh worker preserves 0.20->0.10 Alt-P Reset edge');
  for(const [k,v] of Object.entries(particleMod.CANONICAL_PARTICLE_DEFAULTS)){
   if(k==='smokeGridWidth')continue;
   assert.deepEqual(workerSettings[k],v,'worker canonical parity for '+k);
  }
  assert.equal(workerBoundary.effective.widthCells,.5);
  await assert.rejects(()=>workerEx.operations.setGovernor({autoCapacity:'yes'}),/autoCapacity/,'R3-F3.2: worker validates boolean autoCapacity');

  // F5.1: Editing Width · X preserves Length · Y (radius * stretch)
  const verticalBefore=workerSettings.radius*workerSettings.stretch;
  await workerEx.operations.setOptions({radius:.2});
  assert.equal(workerSettings.radius,.2);
  assert.ok(Math.abs(workerSettings.radius*workerSettings.stretch-verticalBefore)<1e-12,'changing Width · X preserves Length · Y');

  // F4.2: Rejected worker governor/options patch preserves governor state
  await workerEx.operations.setGovernor({quality:'high'});
  assert.equal(persisted.governor.quality,'high');
  await assert.rejects(()=>workerEx.operations.setOptions({depthSlices:8}),/budget rejection/);
  assert.equal(persisted.governor.quality,'high');

  // F5.2: Enabling autoCapacity and raising births 4x expands capacity on worker too
  await workerEx.operations.setGovernor({autoCapacity:true});
  const capBefore=workerSettings.capacity;
  await workerEx.operations.setOptions({emitterBirthsPerStep:1200});
  assert.ok(workerSettings.capacity>capBefore,'worker autoCapacity expands when births outgrow current pool');

  // R2-F1.2 on worker: boundaryOverrides clears widthCells when transitioning to widthWorld
  await workerEx.operations.setAmbientBoundary({widthCells:.75});
  await workerEx.operations.setAmbientBoundary({widthWorld:15});
  assert.equal(persisted.ambientBoundary.widthCells,null);
  assert.equal(persisted.ambientBoundary.widthWorld,15);
 }finally{
  await workerEx.dispose();
 }
});
