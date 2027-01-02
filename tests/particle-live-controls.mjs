// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import definition from '../experiments/optical-particles.experiment.mjs';
import {bindParticleNumber} from "../src/particle-number-control.mjs";
import {opticalParticleSettings,showingSeedNeighbors} from '../src/volume-optical-particles.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';

test('held shutter cutoff follows the rendered diagnostic across sparse and unavailable-grid inspections',async()=>{
 const x=await mounted({inputs:{particles:{depthMode:1,shutterSteps:2,shutterCutoffMicro:1,extinctionView:1}}});
 try{
  const cut=x.field('shutterCutoffMicro'),fade=x.field('shutterFadeMicro');
  const rendered=(active,grid)=>x.setOptics({shutter:{active,cutoffMicro:active?x.accepted().shutterCutoffMicro:0},gridAssist:{requested:true,effective:grid}});
  const diagnostic=()=>rendered(false,'current-single-grid-extinction');
  diagnostic();assert.ok(cut.disabled&&fade.disabled);
  for(const [key,inspect,all] of [['visiblePercent',50,100],['phaseFilter',1,0]]){
   x.owner.operations.setOptions({[key]:inspect});
   rendered(true,'off');
   assert.equal(cut.disabled,false,key+' suspended the diagnostic, the active cutoff must be editable');
   assert.equal(fade.disabled,false);
   cut.value='0';cut.fire('input');cut.fire('change');await Promise.resolve();
   assert.equal(x.accepted().shutterCutoffMicro,0);assert.equal(fade.disabled,true);assert.equal(cut.disabled,false);
   x.owner.operations.setOptions({[key]:all,shutterCutoffMicro:1});
   diagnostic();assert.ok(cut.disabled&&fade.disabled);
   assert.equal(x.accepted().extinctionView,1);
  }
  rendered(true,'unavailable');
  assert.ok(!cut.disabled&&!fade.disabled,'the receipt can change without editing the settings');
  diagnostic();assert.ok(cut.disabled&&fade.disabled);
  assert.equal(x.owner.snapshotInputs().particles.extinctionView,1);
  assert.equal(x.trace.reset.length,0);
 }finally{x.dispose();}
});

test('slice visibility and dim trail controls are live, reversible and persist with the flame',async()=>{
 const x=await mounted({inputs:{particles:{depthMode:1,shutterSteps:2}}});
 try{
  const toggle=x.field('precomputeVisibility'),cut=x.field('shutterCutoffMicro'),fade=x.field('shutterFadeMicro');
  assert.ok(toggle&&cut&&fade,'missing optical controls');
  assert.equal(toggle.checked,true);
  assert.equal(Number(cut.value),0);
  assert.equal(fade.disabled,true);
  toggle.checked=false;toggle.fire('change');await Promise.resolve();
  cut.value='0.25';cut.fire('input');cut.fire('change');await Promise.resolve();
  assert.equal(fade.disabled,false);
  fade.value='0.125';fade.fire('input');fade.fire('change');await Promise.resolve();
  const saved=x.owner.snapshotInputs().particles;
  assert.equal(saved.precomputeVisibility,false);
  assert.equal(saved.shutterCutoffMicro,.25);
  assert.equal(saved.shutterFadeMicro,.125);
  assert.deepEqual(opticalParticleSettings(saved),saved);
  x.owner.operations.setOptions({depthMode:2});
  assert.ok(toggle.disabled&&cut.disabled&&fade.disabled);
  x.owner.operations.setOptions({depthMode:1,shutterSteps:0,shutterFraction:.5});
  assert.equal(toggle.disabled,false);assert.equal(cut.disabled,true);
  assert.equal(x.trace.reset.length,0);
  for(const invalid of [{precomputeVisibility:1},{shutterCutoffMicro:-1},{shutterFadeMicro:Infinity}]){
   assert.throws(()=>opticalParticleSettings(invalid));
  }
 }finally{x.dispose();}
});

test('lighting folds above spent smoke without interrupting edits or resetting particles',async()=>{
 assert.equal(opticalParticleSettings().smokeHandoffSupport,0);
 const x=await mounted();
 try{
  const [root]=x.nodes(),light=root.children[0];
  assert.equal(light.tagName,'DETAILS');
  assert.equal(light.children[0].tagName,'SUMMARY');
  assert.equal(light.children[0].textContent,'Lighting');
  assert.equal(!!light.open,false);
  const groups=parent=>parent.children.filter(el=>el.tagName==='FIELDSET').map(el=>el.children[0].textContent);
  assert.deepEqual(groups(light),['The LAMP (world-space optical integrator)','Captured light','Moving light slice','Whole-volume light history','Packet illumination']);
  assert.deepEqual(groups(root).slice(0,3),['Persistent spent smoke','Overdraw and support bounds','Material-dependent representation survival']);
  for(const key of ['lightRefreshEvery','scatteredGain','scatteredLife'])assert.equal(x.field(key).parentNode.parentNode.parentNode,light,key);
  assert.equal(x.field('smokeLife').parentNode.parentNode.parentNode,root);
  light.open=true;
  const gain=x.field('scatteredGain');gain.value='2';gain.fire('input');gain.fire('change');
  await Promise.resolve();
  light.open=false;
  assert.equal(x.accepted().scatteredGain,2);
  assert.equal(x.owner.snapshotInputs().particles.scatteredGain,2);
  assert.equal(x.trace.reset.length,0);
  // LAMP world-lighting controls gate when lampEnabled is false and gate lampBlocksPerLevel on straight-sweep control
  assert.equal(x.field('lampEnabled').checked,false);
  assert.equal(x.field('lampGridWidth').disabled,true);
  assert.equal(x.field('lampTransport').disabled,true);
  assert.equal(x.field('lampDomainScale').disabled,true);
  x.owner.operations.setOptions({lampEnabled:true,lampTransport:0,lampGridWidth:64,lampOrders:2,lampDomainScale:0.6});
  assert.equal(x.field('lampEnabled').checked,true);
  assert.equal(x.field('lampGridWidth').disabled,false);
  assert.equal(x.field('lampDomainScale').disabled,false);
  assert.equal(x.field('lampBlocksPerLevel').disabled,true,'straight-sweep control disables blocks-before-widening');
  x.owner.operations.setOptions({lampTransport:1});
  assert.equal(x.field('lampBlocksPerLevel').disabled,false);
  assert.equal(x.owner.snapshotInputs().particles.lampGridWidth,64);
  assert.equal(x.owner.snapshotInputs().particles.lampOrders,2);
  assert.equal(x.owner.snapshotInputs().particles.lampDomainScale,0.6);
 }finally{await x.dispose();}
});

test('grid transfer curve edits persist and undo without losing the threshold settings',async()=>{
 const edits=createSceneEdits({read:()=>null,write:()=>{}});
 const x=await mounted({edits,inputs:{particles:{acquisitionMode:2,capacity:16,depthMode:1,smokeHandoff:1,smokeHandoffAge:40}}});
 try{
  const gridTransfer={enabled:true,points:[[0,1],[.25,.75],[1,0]]};
  x.owner.operations.setCoverage({...x.accepted().coverage,gridTransfer});
  assert.deepEqual(x.owner.snapshotInputs().particles.coverage.gridTransfer,gridTransfer);
  const group=x.field('smokeGridWidth').parentNode.parentNode;
  assert.ok(group.children.some(n=>n.tagName==='BUTTON'&&n.textContent==='Edit grid transfer curve'),'open the curve directly from the thresholds');
  for(const key of ['Age','Steps','Heat','Fuel','Glow','Support'])assert.equal(x.field('smokeHandoff'+key).disabled,true);
  assert.equal(x.field('smokeHandoff').disabled,false);
  assert.equal(x.field('smokeGridWidth').disabled,false);
  edits.undo();assert.equal(x.accepted().coverage.gridTransfer,undefined);
  assert.equal(x.field('smokeHandoffAge').disabled,false);assert.equal(x.accepted().smokeHandoffAge,40);
  edits.redo();assert.deepEqual(x.writes.at(-1).particles.coverage.gridTransfer,gridTransfer);
  assert.equal(x.trace.reset.length,0);
 }finally{await x.dispose();}
});

test('persistent smoke controls preserve the transfer thresholds and expose a stop-new-transfers switch',async()=>{
 const x=await mounted({inputs:{particles:{acquisitionMode:2,capacity:16,depthMode:1,smokeGridWidth:12,smokeHandoffAge:40}}});
 try{
  assert.equal(x.field('smokeHandoff').type,'checkbox');
  assert.equal(Number(x.field('smokeGridWidth').value),12);
  assert.equal(Number(x.field('smokeHandoffAge').value),40);
  await x.owner.operations.setOptions({smokeHandoff:1});
  assert.equal(x.accepted().smokeHandoff,1);
  await x.owner.operations.setOptions({smokeHandoff:0});
  assert.equal(x.accepted().smokeHandoff,0);
 }finally{x.owner.dispose();}
});

test('invalid persistent smoke options reject before changing accepted Workbench settings',async()=>{
 const x=await mounted();
 try{
  assert.throws(()=>x.owner.operations.setOptions({smokeHandoff:1}),/mixed-slice depth/);
  assert.equal(x.accepted().smokeHandoff,0);
  assert.throws(()=>x.owner.operations.setOptions({smokeHandoff:1,depthMode:1}),/camera-acquired observations/);
  assert.equal(x.accepted().depthMode,0);
  assert.equal(x.trace.settings.length,0,'runtime never receives an invalid persisted setting');
 }finally{x.owner.dispose();}
});

async function mounted({commandSearch,shared=false,inputs={},viewport=false,popups=false,edits,preview=false,cohort=false,neighbors=false}={}){
 const document=new EventTarget();document.activeElement=null;
 class Element extends EventTarget{
  constructor(tag){super();this.ownerDocument=document;this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.style={};this.value='';this.min='';this.max='';this.hidden=false;const classes=new Set();this.classList={add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)};}
  append(...els){for(let el of els){if(typeof el==='string'){const node=new Element('span');node.textContent=el;el=node;}el.parentNode=this;this.children.push(el);}}
  setAttribute(k,v){(this.attrs??={})[k]=v;}
  getAttribute(k){return this.attrs?.[k]??null;}
  focus(){document.activeElement=this;}
  scrollIntoView(){this.scrolled=true;}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(x=>x!==this);}
  replaceChildren(...els){this.children=[];this.append(...els);}
  closest(){return null;}
  querySelectorAll(){return [];}
  fire(type,init={}){const event=new Event(type,{bubbles:true,cancelable:true});Object.assign(event,init);this.dispatchEvent(event);}
 }
 document.createElement=t=>new Element(t);if(viewport)document.body=new Element('body');if(popups){document.head=new Element('head');document.body??=new Element('body');document.createElementNS=(_ns,t)=>new Element(t);}const native=new Map();document.getElementById=id=>native.get(id)??null;
 let accepted=opticalParticleSettings(),reaction=shared?{burnTime:3,cooling:50,heatRelease:6,sootYield:.1,smokeLife:90}:null,writes=[];
 if(cohort){
  const el=new Element('div');el.getBoundingClientRect=()=>({left:0,top:0,width:800,height:600});native.set('viewport',el);
 }
 let sourceControls={renderScale:1,raySteps:8};
 let liveCohort={view:'off',phase:'off',acquisition:null},serial=0,timing=null,optics={};
 const trace={cohort:[],settings:[],reaction:[],records:[],redraw:[],nativeEvents:[],reset:[]};
 const runtime={...(viewport?{opticalParticleViewport:()=>({getBoundingClientRect:()=>({left:0,top:0,right:800,bottom:600,width:800,height:600})})}:{}),opticalParticleSettings:()=>accepted,setOpticalParticles:s=>{trace.settings.push(s);accepted=opticalParticleSettings(s);},setControls:patch=>{sourceControls={...sourceControls,...patch};},splitIntegralSettings:()=>({mode:'off'}),setSplitIntegral(){},setOpticalParticleLiveCohort:r=>{trace.cohort.push(r);liveCohort={view:r.view,phase:r.view==='off'?'off':'tracking',acquisition:r.view==='off'?null:r.pick?++serial:liveCohort.acquisition};return liveCohort;},opticalParticleState:()=>({...optics,liveCohort,timings:timing,seedNeighborhood:showingSeedNeighbors(accepted,document.defaultView?.kaminosScenePlayback?.read?.()?.paused)?'paused-gather':'off',effective:'world-optical-particles',settings:accepted,simulationReaction:reaction,sourceRenderScale:preview?.5:sourceControls.renderScale,sourceRaySteps:preview?12:sourceControls.raySteps}),setParticleSimulationReaction:p=>{trace.reaction.push(p);reaction={...reaction,...p};return reaction;},resetOpticalParticles(){trace.reset.push(true);}};
 for(const [key,id] of [['burnTime','volume-reactant-mixing-time'],['cooling','volume-reactant-cooling-time'],['sootYield','volume-reactant-soot-yield']]){
  const input=new Element('input'),label=new Element('span');input.value=String(reaction?.[key]??accepted[key]);input.addEventListener('input',()=>{trace.nativeEvents.push(key);runtime.setParticleSimulationReaction({[key]:Number(input.value)});});native.set(id,input);native.set(id+'-val',label);
 }
 document.defaultView=Object.assign(new EventTarget(),{kaminosCommandSearch:commandSearch,__kaminosVolumePrototype:runtime,Event,crypto:globalThis.crypto,kaminosSceneEdits:edits});
 let frame;
 const owner=await definition.create({host:{controls:{document,installNumberDrag:()=>({dispose(){}})},scene:{open:async()=>({onFrame:fn=>{frame=fn;return()=>{};},redraw(){trace.redraw.push(true);},dispose(){}})}},inputs:{...inputs,particles:{acquisitionMode:1,...inputs.particles}},record:r=>trace.records.push(r),updateInputs:s=>writes.push(s)});
 const root=new Element('div');owner.mount({root,document,invoke:async(op,v)=>owner.operations[op](v)});
 const all=el=>[el,...el.children.flatMap(all)];const nodes=()=>all(root);const field=key=>all(root).find(el=>el.dataset.particle===key);
 Object.values(trace).forEach(rows=>{rows.length=0;});
 return {owner,document,field,nodes,writes,trace,native,setOptics(value){optics=value;frame();},setTiming(value){timing=value;frame();},accepted:()=>accepted,dispose:()=>owner.dispose()};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,220));
test('three independent particle axes, visible scale and emitter optical weight survive live edits and saves',async()=>{
 const x=await mounted({inputs:{particles:{acquisitionMode:2,capacity:1024,radius:.6,stretch:.5,carryVelocity:true}}});
 try{
  const edit=async(key,v)=>{
   const field=x.field(key);assert.ok(field&&!field.disabled,key+' must be editable');
   field.value=String(v);field.fire('input');field.fire('change');await Promise.resolve();
  };
  const shape=()=>['radius','verticalRadius','thicknessRadius','particleScale','emitterDepthScale'].map(k=>Number(x.field(k)?.value));
  assert.deepEqual(shape(),[.6,.3,.6,1,1],'old horizontal radius supplies both transverse axes');
  assert.equal(x.field('fitShape').checked,false,'first open preserves the saved separate-axis ceiling');
  x.field('fitShape').checked=true;x.field('fitShape').fire('change');await Promise.resolve();
  assert.equal(x.accepted().fitShape,true);
  await edit('radius',.8);assert.deepEqual(shape(),[.8,.3,.6,1,1]);
  await edit('verticalRadius',.4);await edit('thicknessRadius',.07);
  await edit('particleScale',.55);await edit('emitterDepthScale',1.5);
  assert.deepEqual(shape(),[.8,.4,.07,.55,1.5]);
  const saved=x.owner.snapshotInputs().particles;
  assert.equal(saved.carryVelocity,true);assert.equal(saved.stretch,.5);
  assert.deepEqual(opticalParticleSettings(saved),saved);assert.equal(x.trace.reset.length,0);
  const restored=await mounted({inputs:{particles:saved}});
  try{assert.deepEqual(restored.accepted(),saved);}finally{await restored.dispose();}
  x.owner.operations.setOptions({acquisitionMode:1});
  assert.ok(x.field('emitterDepthScale').disabled&&!x.field('depthSupport').disabled);
  for(const patch of [{thicknessRadius:0},{particleScale:0},{particleScale:1e-35},{emitterDepthScale:-1},{emitterDepthScale:Infinity}])
   assert.throws(()=>opticalParticleSettings(patch));
 }finally{await x.dispose();}
});
test('enabling the neighborhood view requests a real simulation pause even with Look Freeze already displayed',async()=>{
 const x=await mounted();
 const calls=[];
 x.document.defaultView.kaminosScenePlayback={read:()=>({paused:true}),setPaused:value=>calls.push(value)};
 try{
  const toggle=x.field('showSeedNeighbors');toggle.checked=true;toggle.fire('change');await Promise.resolve();
  assert.deepEqual(calls,[true]);assert.equal(x.accepted().showSeedNeighbors,true);
  toggle.checked=false;toggle.fire('change');await Promise.resolve();
  assert.deepEqual(calls,[true]);assert.equal(x.accepted().showSeedNeighbors,false);
 }finally{await x.dispose();}
});
test('the seed tool holds on pick, consumes the complete gesture, and can reseed the same spot',async()=>{
 const x=await mounted({cohort:true});
 let paused=false;
 const holds=[];
 x.document.defaultView.kaminosScenePlayback={read:()=>({paused}),setPaused:value=>{paused=value;holds.push(value);}};
 const viewport=x.native.get('viewport');
 function pointer(type,pointerId=1){
  const e=new Event(type,{cancelable:true});
  Object.assign(e,{button:0,pointerId,clientX:300,clientY:240,isPrimary:true});
  viewport.dispatchEvent(e);
  return e;
 }
 try{
  x.nodes().find(el=>el.textContent==='Pick a seed').fire('click');
  assert.equal(paused,true,'arming holds the visible target before the pointer arrives');
  assert.equal(pointer('pointerdown').defaultPrevented,true,'camera does not acquire the pick pointer');
  assert.equal(pointer('pointerup').defaultPrevented,true,'camera does not receive an unmatched release');
  assert.equal(paused,true);
  assert.equal(x.trace.cohort.length,1);
  const first=x.trace.cohort[0];
  assert.deepEqual(first.pick.point,[-.25,1-480/600]);
  assert.equal(pointer('pointerdown',2).defaultPrevented,false,'next pointer can navigate normally');
  assert.equal(pointer('pointerup',2).defaultPrevented,false);
  x.owner.operations.setPaused(false);
  x.owner.operations.setLiveCohortView({view:'fresh'});
  x.owner.operations.reseedLiveCohort();
  assert.deepEqual(holds,[true,false,true]);
  assert.deepEqual(x.trace.cohort.at(-1),{...first,view:'fresh'});
 }finally{await x.dispose();}
});

test('abandoning an armed pick restores only the playback hold it acquired',async()=>{
 const x=await mounted({cohort:true});
 let paused=false;
 const calls=[];
 x.document.defaultView.kaminosScenePlayback={read:()=>({paused}),setPaused:value=>{paused=value;calls.push(value);}};
 const button=()=>x.nodes().find(el=>['Pick a seed','Cancel seed pick'].includes(el.textContent));
 try{
  button().fire('click');
  x.owner.operations.setLiveCohortView({view:'off'});
  assert.deepEqual(calls,[true,false]);
  button().fire('click');
  button().fire('click');
  assert.deepEqual(calls,[true,false,true,false]);
  paused=true;
  button().fire('click');
  button().fire('click');
  assert.equal(paused,true,'cancellation preserves an existing pause');
  assert.deepEqual(calls,[true,false,true,false]);
  paused=false;
  button().fire('click');
  await x.dispose();
  assert.equal(paused,false,'leaving the experiment releases its unconsumed hold');
 }finally{await x.dispose();}
});

test('GPU timings distinguish two picks on the same held simulation step',async()=>{
 const x=await mounted({cohort:true,inputs:{particles:{liveTimings:true}}});
 x.document.defaultView.kaminosScenePlayback={read:()=>({paused:true}),setPaused(){}};
 const timing=acquisition=>({ok:true,identity:{step:24,cohort:{view:'original',acquisition,radiusCells:.25,footprint:1,held:true}},passes:{'cohort-choose':.12,raster:.3}});
 const status=()=>x.nodes().find(element=>'sourceCohortTiming' in element.dataset).textContent;
 try{
  const pick={point:[0,0],pixelScale:[400,300]};
  x.owner.operations.pickLiveCohort(pick);
  x.setTiming(timing(1));
  assert.match(status(),/seed acquisition/);
  x.owner.operations.pickLiveCohort({...pick,point:[.2,0]});
  assert.match(status(),/Waiting/,'the old pick does not supply timing for this one');
  x.setTiming(timing(2));
  assert.match(status(),/Seed pick 0.120 ms/);
 }finally{await x.dispose();}
});

test('legacy proxy soot settings cannot silently rewrite the shared simulation on reopening',async()=>{
 const old=await mounted({shared:true,inputs:{particles:{sootYield:5,smokeLife:7}}});try{assert.equal(old.owner.read().effective.simulationReaction.sootYield,.1);assert.equal(old.owner.read().effective.simulationReaction.smokeLife,90);assert.equal(old.owner.read().settings.sootYield,.1,'versioned persistence captures the effective shared law');assert.equal(old.owner.read().settings.smokeLife,90);old.owner.operations.setReaction({sootYield:.3,smokeLife:70});assert.equal(old.owner.read().effective.simulationReaction.sootYield,.3);}finally{await old.dispose();}
 const current=await mounted({shared:true,inputs:{particles:{materialStateVersion:1,sootYield:.6,smokeLife:80}}});try{assert.equal(current.owner.read().effective.simulationReaction.sootYield,.6);assert.equal(current.owner.read().effective.simulationReaction.smokeLife,80);}finally{await current.dispose();}
});

test('typed acquisition edits debounce complete values, retain invalid drafts and preserve accepted policy',async()=>{
 const x=await mounted();try{
  const input=x.field('sourceBias');x.document.activeElement=input;
  input.value='0.05';input.fire('input');await Promise.resolve();
  assert.equal(x.accepted().sourceBias,.75,'a typed prefix must not immediately redefine accepted placement');
  await settle();assert.equal(x.accepted().sourceBias,.05,'complete valid tuning applies automatically');
  input.value='2';input.fire('input');await settle();
  assert.equal(x.accepted().sourceBias,.05,'invalid placement leaves accepted runtime state intact');
  assert.equal(input.value,'2','an active invalid draft remains editable');
  x.document.activeElement=null;input.fire('blur');await Promise.resolve();
  assert.equal(Number(input.value),.05,'leaving an invalid draft restores the accepted value');
 }finally{await x.dispose();}
});
test('one shared reaction scrub updates native projection and publishes exactly one accepted operation',async()=>{
 const x=await mounted({shared:true});try{
  const input=x.field('cooling');input.classList.add('scrubbing');input.value='27.25';input.fire('input');await Promise.resolve();
  assert.equal(x.trace.reaction.length,1,'native UI projection may not send a second runtime reaction command');assert.equal(x.trace.settings.length,1);assert.equal(x.writes.length,1);assert.equal(x.trace.records.length,1);assert.equal(x.trace.redraw.length,1);assert.equal(x.trace.nativeEvents.length,0);assert.equal(x.trace.reset.length,0);
  assert.equal(x.owner.read().effective.simulationReaction.cooling,27.25);assert.equal(x.native.get('volume-reactant-cooling-time').value,'27.25');assert.equal(x.native.get('volume-reactant-cooling-time-val').textContent,'27');
  x.owner.operations.setReaction({sootYield:.4,smokeLife:70});assert.equal(x.owner.read().effective.simulationReaction.sootYield,.4);assert.equal(x.owner.read().effective.simulationReaction.smokeLife,70);assert.equal(Number(x.field('sootYield').value),.4);assert.equal(Number(x.field('smokeLife').value),70);
 }finally{await x.dispose();}
});
test('mixed reaction/options edits publish once and invalid mixed edits do not partially change the shared law',async()=>{
 const x=await mounted({shared:true});try{
  x.owner.operations.setOptions({cooling:23,exchangeStrength:.4,lifeQuiet:4});assert.equal(x.trace.reaction.length,1);assert.equal(x.trace.settings.length,1);assert.equal(x.writes.length,1);assert.equal(x.trace.records.length,1);assert.equal(x.trace.redraw.length,1);
  const accepted=x.owner.read(),counts=Object.fromEntries(Object.entries(x.trace).map(([key,rows])=>[key,rows.length])),n=x.writes.length;
  assert.throws(()=>x.owner.operations.setOptions({cooling:17,exchangeStrength:2}),/exchangeStrength/);assert.equal(x.owner.read().effective.simulationReaction.cooling,accepted.effective.simulationReaction.cooling);assert.equal(x.owner.read().settings.exchangeStrength,.4);assert.equal(x.writes.length,n);for(const [key,length] of Object.entries(counts))assert.equal(x.trace[key].length,length,'invalid settings may not reach '+key);
 }finally{await x.dispose();}
});
test('material controls expose exchange, survival, follow acquisition and normalized support through live operations',async()=>{
 const x=await mounted();try{
  const keys=['exchangeStrength','exchangeTime','exchangeCellSize','stateLife','lifeFuel','lifeHeat','lifeSmoke','lifeQuiet','lifeFade','followFraction','followJitter','followFuel','followHeat','followSmoke','debugView','emissionFalloff','extinctionFalloff','emissionEdgeSoftness','extinctionEdgeSoftness'];
  for(const key of keys)assert.ok(x.field(key),'missing usable material control '+key);
  for(const key of ['reactionSeedLength','reactionSupportCoupling','carriedSmokeGain','generatedSmokeGain'])assert.equal(x.field(key),undefined,'obsolete proxy/split control must not be exposed');
  for(const key of ['exchangeStrength','stateLife','lifeFade','followFraction','emissionEdgeSoftness','extinctionEdgeSoftness'])assert.equal(x.field(key).max,'1');
  for(const [key,value] of [['exchangeStrength',.25],['stateLife',.5],['followFraction',.8],['emissionFalloff',1.4]]){const input=x.field(key);input.classList.add('scrubbing');input.value=String(value);input.fire('input');await Promise.resolve();assert.equal(x.accepted()[key],value);input.classList.remove('scrubbing');}
  const view=x.field('debugView');assert.ok(view.children.some(option=>option.value==='7'),'keep the grouping view available');assert.ok(view.children.some(option=>option.value==='9'&&option.textContent==='Fine-flow stretch'));view.value='9';view.fire('change');await Promise.resolve();assert.equal(x.accepted().debugView,9);assert.equal(x.field('showRaymarch').disabled,true);assert.equal(x.field('phaseFilter').disabled,false);assert.equal(x.trace.reset.length,0);
 }finally{await x.dispose();}
});
test('effective proposal shares expose normalized weights and an unassigned remainder',async()=>{
 const x=await mounted();try{
  x.owner.operations.setOptions({sourceBias:.9,fineCoverage:1,coarseCoverage:1});
  const p=x.owner.read().proposal;assert.ok(p,'effective placement is part of the agent and UI readout');
  assert.equal(p.conditionalOn,'no-accepted-tracking');assert.equal(p.trackingAttemptFraction,.75);assert.equal(p.acceptedTrackingFraction,null,'authored attempt share cannot impersonate a measured tracking success rate');
  assert.equal(p.source,.9);assert.ok(Math.abs(p.fine-.05)<1e-12);assert.ok(Math.abs(p.broad-.05)<1e-12);assert.equal(p.unassigned,0);
  x.owner.operations.setOptions({fineCoverage:0,coarseCoverage:0});assert.ok(Math.abs(x.owner.read().proposal.unassigned-.1)<1e-12);
  assert.equal(x.field('sourceBias').max,'1','scrubbing uses the same fraction bound as typed validation');
 }finally{await x.dispose();}
});
test('scrubbed values apply immediately and disposal cancels pending typed writes',async()=>{
 const x=await mounted();const input=x.field('sourceBias');
 input.classList.add('scrubbing');input.value='.4';input.fire('input');await Promise.resolve();assert.equal(x.accepted().sourceBias,.4);
 input.classList.remove('scrubbing');x.document.activeElement=input;input.value='.2';input.fire('input');const n=x.writes.length;await x.dispose();await settle();assert.equal(x.writes.length,n,'closed controls cannot publish an old delayed edit');
});

test('untouched numeric controls preserve accepted precision and one edit publishes once',async()=>{
 const x=await mounted();try{
  x.owner.operations.setOptions({cooling:30.4472070312505});const input=x.field('cooling'),before=x.writes.length;x.document.activeElement=input;input.fire('blur');await Promise.resolve();assert.equal(x.accepted().cooling,30.4472070312505,'tab navigation cannot write rounded display values');assert.equal(x.writes.length,before);
  input.value='27.25';input.fire('input');await settle();input.fire('change');input.fire('blur');await Promise.resolve();assert.equal(x.accepted().cooling,27.25);assert.equal(x.writes.length,before+1,'debounce/change/blur apply one draft once');
  const bias=x.field('sourceBias');x.document.activeElement=bias;bias.value='2';bias.fire('input');await settle();assert.ok(x.owner.read().error);bias.fire('keydown',{key:'Escape'});assert.equal(x.owner.read().error,null,'discarding an invalid draft clears its error');
 }finally{await x.dispose();}
});

test('connected-field and cost gates share the live authoring path and preserve the population',async()=>{const x=await mounted();try{for(const key of ['exchangeEnabled','groupingEnabled','acquisitionEnabled','birthsEnabled','updateEnabled','reactionEnabled','transportEnabled','liveTimings','hud']){const input=x.field(key);assert.ok(input,key);assert.equal(input.type,'checkbox');input.checked=false;input.fire('change');await Promise.resolve();assert.equal(x.accepted()[key],false,key);}for(const [key,v] of [['exchangeHeat',20],['exchangeRate',100],['exchangeEvery',4],['acquisitionEvery',3],['exchangeSpacing',.125],['opticalCutoff',.001]]){const input=x.field(key);assert.ok(input,key);input.classList.add('scrubbing');input.value=String(v);input.fire('input');await Promise.resolve();assert.equal(x.accepted()[key],v,key);}assert.equal(x.trace.reset.length,0,'live work controls cannot clear material');}finally{await x.dispose();}});

test('HUD visibility responds immediately to explicit controls inside the frame throttle window',async t=>{let clock=1000;t.mock.method(Date,'now',()=>clock);const x=await mounted({viewport:true});try{const hud=x.document.body.children[0];assert.equal(hud.style.display,'block');clock++;x.owner.operations.setOptions({hud:false});assert.equal(hud.style.display,'none');clock++;x.owner.operations.setOptions({hud:true});assert.equal(hud.style.display,'block');}finally{await x.dispose();}});

test('Fill exposes a small active strength and accepts an exact typed zero',async()=>{
 const x=await mounted({inputs:{particles:{depthMode:1,fillExtinction:.0001}}});
 try{
  const fill=x.field('fillExtinction');assert.equal(Number(fill.value),.0001,'a positive strength must never display as off');
  x.document.activeElement=fill;fill.value='0';fill.fire('input');fill.fire('keydown',{key:'Enter'});await Promise.resolve();
  assert.equal(x.accepted().fillExtinction,0);
  assert.equal(x.trace.reset.length,0);
 }finally{await x.dispose();}
});

test('full-visibility neighbor toggle preserves reference and fill controls',async()=>{
 const x=await mounted({neighbors:true,inputs:{particles:{showRaymarch:true,showParticles:true,showSeedNeighbors:true,depthMode:1,fillExtinction:1}}});
 try{
  assert.equal(x.field('showRaymarch').disabled,false);
  assert.equal(x.field('showRaymarch').checked,true);
  assert.equal(x.field('referenceEmission').disabled,false);
  assert.equal(x.field('fillExtinction').disabled,false);
 }finally{await x.dispose();}
});
test('hybrid march emission is independently editable and full reference ignores it',async()=>{
 const x=await mounted({inputs:{particles:{showRaymarch:true,showParticles:true}}});
 try{
  const input=x.field('referenceEmission');assert.ok(input,'hybrid march emission control is missing');
  assert.equal(Number(input.value),0);assert.equal(input.disabled,false);
  input.classList.add('scrubbing');input.value='0.25';input.fire('input');await Promise.resolve();
  assert.equal(x.accepted().referenceEmission,.25);
  x.owner.operations.setOptions({showParticles:false});
  assert.equal(input.disabled,true);assert.equal(x.accepted().referenceEmission,.25);
 }finally{await x.dispose();}
});

test('the transport toggle is unavailable when the entire retained update is held',async()=>{
 const x=await mounted();try{
  assert.equal(x.field('transportEnabled').disabled,false);
  x.owner.operations.setOptions({updateEnabled:false});
  assert.equal(x.field('transportEnabled').disabled,true);
  assert.equal(x.field('reactionEnabled').disabled,true);
  assert.equal(x.accepted().transportEnabled,true,'holding the parent preserves the authored motion setting');
  x.owner.operations.setOptions({updateEnabled:true});
  assert.equal(x.field('transportEnabled').disabled,false);
 }finally{await x.dispose();}
});

test('budget controls are adjacent and distinguish legacy, focused and emitter acquisition',async()=>{
 const x=await mounted();try{
  const fresh=x.field('acquisitionSamples'),slots=x.field('capacity'),replacement=x.field('refresh');
  const rows=slots.parentNode.parentNode.children;
  const position=input=>rows.indexOf(input.parentNode);
  assert.equal(position(fresh),position(slots)+1);
  assert.equal(position(replacement),position(fresh)+1);
  assert.equal(fresh.disabled,false);assert.equal(replacement.disabled,false);
  assert.equal(x.field('fineAcquisition').disabled,true);
  x.owner.operations.setOptions({acquisitionMode:0,capacity:0});
  assert.equal(fresh.disabled,true);assert.equal(replacement.disabled,false);
  assert.equal(x.field('fineAcquisition').disabled,false);
  assert.equal(x.field('followFraction').disabled,true,'legacy does not dispatch tracking');
  x.owner.operations.setOptions({acquisitionMode:2,capacity:1024});
  assert.equal(replacement.disabled,true);assert.equal(x.field('depthSupport').disabled,true);
  assert.equal(x.field('emitterBirthsPerStep').disabled,false);
  x.owner.operations.setOptions({projection:0,depthMode:0});
  assert.equal(x.field('flowAlignment').disabled,true);assert.equal(x.field('depthSlices').disabled,true);
 }finally{await x.dispose();}
});

test('inspection follows live curve changes and stays out of saved settings',async()=>{
 const x=await mounted({});
 try{
  const writes=x.writes.length;
  x.owner.operations.setCarrierView(1);
  assert.equal(x.accepted().carrierView,1);
  assert.equal(x.owner.snapshotInputs().particles.carrierView,0,'Save As stays optical during inspection');
  assert.equal(x.writes.length,writes);
  x.owner.operations.setCoverage({...x.accepted().coverage,basis:'heat',heatMax:2});
  assert.equal(x.accepted().carrierView,1);
  assert.equal(x.writes.at(-1).particles.carrierView??0,0);
  assert.throws(()=>x.owner.operations.setCarrierView(8),/carrier view/i);
  x.owner.operations.setCarrierView(2);
  x.owner.operations.setOptions({gain:.5});
  assert.equal(x.accepted().carrierView,2);
  assert.equal(x.writes.at(-1).particles.carrierView??0,0);
  x.owner.operations.setCarrierView(0);
  assert.equal(x.accepted().carrierView,0);
 }finally{await x.dispose();}
});

test('programmatic coverage, pixel support and scene edits share chronological undo',async()=>{
 const edits=createSceneEdits({read:()=>null,write:()=>{}});
 const x=await mounted({edits});
 let sceneValue=0;
 edits.register('@other',{read:()=>({v:sceneValue}),check:v=>v,write:v=>{sceneValue=v.v;}});
 try{
  const first=x.accepted().coverage;
  x.owner.operations.setCoverage({...first,footprint:[[0,1],[1,2]]});
  const curve=x.accepted().coverage;
  edits.apply('@other',{v:1},'Scene edit');
  x.owner.operations.setOptions({coverage:{...curve,smoke:{...curve.smoke,radius:3}},pixelFloor:.25,gain:3});
  assert.equal(edits.state().undoCount,3);
  edits.undo();
  assert.deepEqual(x.accepted().coverage,curve);assert.equal(x.accepted().pixelFloor,.5);assert.equal(x.accepted().gain,3);
  assert.deepEqual(x.writes.at(-1).particles.coverage,curve,'undo persists the accepted settings');
  edits.undo();assert.equal(sceneValue,0);
  edits.undo();assert.deepEqual(x.accepted().coverage,first);
  edits.redo();assert.deepEqual(x.accepted().coverage,curve);
  edits.begin('@other','In-progress scene edit');edits.preview({v:2});
 }finally{await x.dispose();}
 assert.equal(edits.state().active?.id,'@other','closing Workbench cannot cancel an unrelated scene gesture');
 assert.equal(sceneValue,2);edits.cancel();
});

test('keeps Beaming lighting settings opaque across shared lighting edits and scene restoration',async()=>{
 const foreign={enabled:false,width:20,transportWidth:32,directions:12,gain:2};
 const x=await mounted({inputs:{lighting:foreign}});
 const win=x.document.defaultView, calls=[];
 const makeOwner=()=>({configureLiveLighting(patch){calls.push(patch);if(patch&&('width' in patch||'transportWidth' in patch))throw Error('foreign lighting options');return patch&&{enabled:true,intervalMs:250,...patch};},liveLightingState:()=>({})});
 try{
  win.__kaminosSceneRadiance=makeOwner();
  x.owner.operations.setLighting({gain:3});
  assert.deepEqual(calls,[{gain:3}]);
  assert.deepEqual(x.writes.at(-1).lighting,foreign);
  assert.equal(x.writes.at(-1).sharedLighting.gain,3);
  x.owner.operations.setLighting(null);
  assert.deepEqual(x.writes.at(-1).lighting,foreign);
  assert.equal(Object.hasOwn(x.writes.at(-1),'sharedLighting'),false);
 }finally{await x.dispose();}
});

test('keeps the rejection visible after committing an invalid lighting edit',async()=>{
 const input=new EventTarget();input.value='3';input.classList={contains:()=>false};
 let failure;
 const binding=bindParticleNumber({input,read:()=>4,apply:()=>{throw Error('even widths only');},onError:e=>{failure=e.message;},onAccepted:()=>{failure=null;}});
 try{
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('change'));
  await Promise.resolve();
  assert.equal(input.value,'4');
  assert.equal(failure,'even widths only');
 }finally{binding.dispose();}
});

test('transactional numeric entry keeps typed drafts out of history until committed',async()=>{
 const input=new EventTarget();input.value='4';input.classList={contains:()=>false};
 let value=4;const commits=[];
 const binding=bindParticleNumber({input,read:()=>value,apply:v=>{value=v;commits.push(v);},onError:assert.fail,onAccepted:()=>{},typedCommit:'finish',delay:1});
 try{
  input.value='2';input.dispatchEvent(new Event('input'));await new Promise(resolve=>setTimeout(resolve,15));
  assert.deepEqual(commits,[]);
  input.value='2.5';input.dispatchEvent(new Event('input'));
  assert.equal(binding.discardPending(),true);assert.equal(input.value,'4');assert.equal(binding.discardPending(),false);
  input.value='2.5';input.dispatchEvent(new Event('input'));input.dispatchEvent(new Event('change'));
  assert.deepEqual(commits,[2.5]);assert.equal(binding.discardPending(),false);
 }finally{binding.dispose();}
});

test('scene snapshot includes accepted optical settings and the shared reaction even without another edit',async()=>{
 const x=await mounted({shared:true,preview:true,inputs:{particles:{capacity:62000,expansion:1.7,phaseFilter:3,lightRefreshEvery:7},source:{renderScale:.6,raySteps:11},sharedLighting:{mode:'paced',intervalMs:90}}});
 try {
  x.owner.operations.setOptions({maxFootprint:44,coverage:{basis:'mixing',footprint:[[0,1],[.61,.75],[1,1.3]]}});
  x.native.get('volume-reactant-cooling-time').value='17.25';
  x.native.get('volume-reactant-cooling-time').fire('input');
  const saved=JSON.parse(JSON.stringify(x.owner.snapshotInputs()));
  assert.equal(saved.simulationReaction.cooling,17.25);
  assert.equal(saved.particles.expansion,1.7);assert.equal(saved.particles.lightRefreshEvery,7);
  assert.equal(saved.particles.maxFootprint,44);assert.equal(saved.particles.phaseFilter,3);
  assert.deepEqual(saved.particles.coverage.footprint,x.accepted().coverage.footprint,'save the accepted curve points at their actual precision');
  assert.deepEqual(saved.source,{renderScale:.6,raySteps:11},'do not save temporary viewport Preview limits over authored source controls');
  assert.deepEqual(saved.sharedLighting,{mode:'paced',intervalMs:90},'unavailable lighting still preserves authored choices');
  const y=await mounted({shared:true,inputs:saved});
  try{assert.deepEqual(y.accepted().coverage,saved.particles.coverage);assert.equal(y.owner.read().effective.simulationReaction.cooling,17.25);assert.equal(y.accepted().capacity,62000);}
  finally{await y.dispose();}
 }finally{await x.dispose();}
});

test('typed reference steps remain visible even when the live viewport caps the march',async()=>{
 const x=await mounted({preview:true,inputs:{particles:{showRaymarch:true},source:{raySteps:60}}});try{
  const input=x.field('sourceRaySteps');
  assert.equal(Number(input.value),60);
  input.value='42';input.fire('input');input.fire('change');
  await Promise.resolve();await Promise.resolve();
  assert.equal(x.owner.snapshotInputs().source.raySteps,42);
  assert.equal(Number(input.value),42);
  assert.equal(x.owner.read().effective.sourceRaySteps,12);
 }finally{await x.dispose();}

});

test('Escape cancels a typed particle number before the drag helper blurs the input',async()=>{
 const {bindParticleNumber}=await import('../src/particle-number-control.mjs');
 const {installRelativeNumberDrag}=await import('../src/scene-control-history.mjs');
 const document=new EventTarget(),input=new EventTarget(),accepted=[];
 document.defaultView=new EventTarget();document.activeElement=input;
 Object.assign(input,{ownerDocument:document,value:'1',style:{},classList:{contains:()=>false,add(){},remove(){}},
  blur(){this.dispatchEvent(new Event('blur'));}});
 const binding=bindParticleNumber({input,read:()=>1,typedCommit:'finish',apply:v=>accepted.push(v),onError:assert.fail,onAccepted(){}});
 const drag=installRelativeNumberDrag({input,grip:input,step:.05});
 try{
  input.value='3.25';input.dispatchEvent(new Event('input'));
  document.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape'}));
  assert.deepEqual(accepted,[]);assert.equal(input.value,'1');
  input.value='2.25';input.dispatchEvent(new Event('input'));input.blur();assert.deepEqual(accepted,[2.25]);
 }finally{drag.dispose();binding.dispose();}
});

test('volumetric detail controls stay gated at zero, scrub live without pool reset and snapshot cleanly',async()=>{
 const x=await mounted();
 try{
  const keys=['detailStrength','detailSpace','detailTaps','detailScale','detailCoreShift','detailSmokeCarve','detailBurialFade'];
  for(const key of keys)assert.ok(x.field(key),'missing Play-2 volumetric detail control '+key);
  assert.equal(x.field('detailStrength').disabled,false);
  for(const key of ['detailSpace','detailTaps','detailScale','detailCoreShift','detailSmokeCarve','detailBurialFade'])assert.equal(x.field(key).disabled,true,key+' starts inactive when detailStrength is 0');
  x.owner.operations.setOptions({detailStrength:.75,depthMode:0});
  assert.equal(x.field('detailSpace').disabled,false);
  assert.equal(x.field('detailTaps').disabled,false);
  assert.equal(x.field('detailScale').disabled,false);
  assert.equal(x.field('detailCoreShift').disabled,false);
  assert.equal(x.field('detailSmokeCarve').disabled,false);
  assert.equal(x.field('detailBurialFade').disabled,true,'burial fade requires depth slices');
  x.owner.operations.setOptions({depthMode:1,detailBurialFade:.6,detailSpace:1,detailTaps:2,detailScale:2.2});
  assert.equal(x.field('detailBurialFade').disabled,false);
  assert.equal(x.accepted().detailSpace,1);
  assert.equal(x.accepted().detailTaps,2);
  assert.equal(x.accepted().detailScale,2.2);
  assert.equal(x.accepted().detailBurialFade,.6);
  assert.equal(x.trace.reset.length,0,'live Play-2 detail edits must never clear retained carriers');
  const saved=x.owner.snapshotInputs();
  assert.equal(saved.particles.detailStrength,.75);
  assert.equal(saved.particles.detailSpace,1);
  assert.equal(saved.particles.detailTaps,2);
  assert.equal(saved.particles.detailScale,2.2);
 }finally{await x.dispose();}
});

test('overdraw thinning and tight support controls stay gated when off, during debug/neighbor/cohort views, scrub live without pool reset and snapshot cleanly',async()=>{
 const x=await mounted({cohort:true});
 try{
  const keys=['overdrawTargetPx','overdrawThinStrength','overdrawMinKeep','overdrawMaxTau','tightSupportCutoff'];
  const thinKeys=['overdrawTargetPx','overdrawThinStrength','overdrawMinKeep','overdrawMaxTau'];
  for(const key of keys)assert.ok(x.field(key),'missing overdraw control '+key);
  assert.equal(x.field('overdrawTargetPx').disabled,false);
  assert.equal(x.field('tightSupportCutoff').disabled,false);
  for(const key of ['overdrawThinStrength','overdrawMinKeep','overdrawMaxTau'])assert.equal(x.field(key).disabled,true,key+' starts inactive when overdrawTargetPx is 0');
  x.owner.operations.setOptions({overdrawTargetPx:16,tightSupportCutoff:.15});
  for(const key of ['overdrawThinStrength','overdrawMinKeep','overdrawMaxTau'])assert.equal(x.field(key).disabled,false,key+' activates when overdrawTargetPx > 0');
  x.owner.operations.setOptions({overdrawThinStrength:0});
  assert.equal(x.field('overdrawMinKeep').disabled,true,'minKeep gates when thinning strength is 0');
  assert.equal(x.field('overdrawMaxTau').disabled,true,'maxTau gates when thinning strength is 0');
  x.owner.operations.setOptions({overdrawThinStrength:.85,overdrawMinKeep:.08,overdrawMaxTau:.3});
  assert.equal(x.accepted().overdrawTargetPx,16);
  assert.equal(x.accepted().overdrawThinStrength,.85);
  assert.equal(x.accepted().overdrawMinKeep,.08);
  assert.equal(x.accepted().overdrawMaxTau,.3);
  assert.equal(x.accepted().tightSupportCutoff,.15);
  assert.equal(x.trace.reset.length,0,'live overdraw edits must never clear retained carriers');
  x.owner.operations.setOptions({debugView:2});
  for(const key of keys)assert.equal(x.field(key).disabled,true,key+' disables in diagnostic material views');
  x.owner.operations.setOptions({debugView:0});
  // Live source cohort disables stochastic thinning controls while keeping tightSupportCutoff active
  let paused=false;
  x.document.defaultView.kaminosScenePlayback={read:()=>({paused}),setPaused:v=>{paused=v;}};
  x.owner.operations.pickLiveCohort({point:[0,0],pixelScale:[1/400,1/300]});
  for(const key of thinKeys)assert.equal(x.field(key).disabled,true,key+' disables while inspecting a live source cohort');
  assert.equal(x.field('tightSupportCutoff').disabled,false);
  x.owner.operations.setLiveCohortView({view:'off'});
  for(const key of thinKeys)assert.equal(x.field(key).disabled,false,key+' re-enables when leaving live source cohort');
  // Paused seed-neighborhood gather also gates thinning controls while keeping tightSupportCutoff active
  x.owner.operations.setOptions({visiblePercent:5,showSeedNeighbors:true});
  assert.equal(x.accepted().showSeedNeighbors,true);
  for(const key of thinKeys)assert.equal(x.field(key).disabled,true,key+' disables during paused seed-neighborhood gather');
  assert.equal(x.field('tightSupportCutoff').disabled,false);
  x.owner.operations.setOptions({showSeedNeighbors:false});
  for(const key of thinKeys)assert.equal(x.field(key).disabled,false,key+' re-enables when leaving seed-neighborhood gather');
  const saved=x.owner.snapshotInputs();
  assert.equal(saved.particles.overdrawTargetPx,16);
  assert.equal(saved.particles.overdrawThinStrength,.85);
  assert.equal(saved.particles.overdrawMinKeep,.08);
  assert.equal(saved.particles.overdrawMaxTau,.3);
  assert.equal(saved.particles.tightSupportCutoff,.15);
 }finally{await x.dispose();}
});

test('whole-sheet control overrides local extent and retains the chosen subdivisions for switching back',async()=>{
 const x=await mounted({inputs:{particles:{acquisitionMode:2,capacity:256,exchangeRefineEmitter:true,exchangeEmitterSubdivisions:5}}});
 try{
  const sheet=x.field('exchangeWholeSheet');assert.ok(sheet,'whole-sheet switch');
  sheet.checked=true;sheet.fire('change');await Promise.resolve();
  assert.equal(x.accepted().exchangeWholeSheet,true);
  assert.equal(x.field('exchangeEmitterPadding').disabled,true);
  assert.equal(x.accepted().exchangeEmitterSubdivisions,5);
  x.owner.operations.setOptions({exchangeWholeSheet:false});
  assert.equal(x.accepted().exchangeRefineEmitter,true);
  assert.equal(x.field('exchangeEmitterPadding').disabled,false);
 }finally{x.owner.dispose();}
});

test('carried emitter velocity exposes independent launch, wall, memory and neighbor settings',async()=>{
 const x=await mounted({inputs:{particles:{acquisitionMode:2,capacity:256}}});
 try{
  const aperture=x.field('apertureBirth');assert.ok(aperture?.title&&!aperture.disabled,'aperture-only control');
  aperture.checked=true;aperture.fire('change');await Promise.resolve();
  assert.equal(x.accepted().apertureBirth,true);assert.equal(x.accepted().carryVelocity,false);
  const toggle=x.field('carryVelocity');assert.ok(toggle,'velocity switch');
  toggle.checked=true;toggle.fire('change');await Promise.resolve();
  assert.equal(x.accepted().carryVelocity,true);
  for(const [key,value] of Object.entries({nozzleLength:3,nozzleRoughness:.2,nozzleBlend:.7,velocityDecay:0,velocityMemory:1,velocityExchange:.4})){
   const input=x.field(key);assert.ok(input?.title,key);assert.ok(!input.disabled);
   input.value=String(value);input.fire('input');input.fire('change');await Promise.resolve();assert.equal(x.accepted()[key],value,key);
  }
  x.owner.operations.setOptions({carryVelocity:false});assert.equal(x.accepted().nozzleLength,3);
 }finally{x.owner.dispose();}
});

test('finite air controls expose separate allocation, gas limits and persistence in the saved experiment',async()=>{
 const opts={acquisitionMode:2,capacity:200000,exchangeWholeSheet:true};
 assert.equal(opticalParticleSettings(opts).airEnabled,false);
 const x=await mounted({inputs:{particles:opts}});
 try{
  const air=x.field('airEnabled');
  assert.ok(!air.disabled&&!air.checked);
  air.checked=true;air.fire('change');await Promise.resolve();
  const values={airCapacity:4096,airBand:1,airOxygenMin:.15,airFuelMin:.012,airVolume:.07,airLifetime:32};
  for(const [k,v] of Object.entries(values)){
   const f=x.field(k);assert.ok(!f.disabled,k);
   f.value=String(v);f.fire('input');f.fire('change');await Promise.resolve();
  }
  const saved=x.owner.snapshotInputs().particles;
  for(const [k,v] of Object.entries({...opts,airEnabled:true,...values}))assert.equal(saved[k],v,k);
  assert.deepEqual(opticalParticleSettings(saved),saved);
  x.owner.operations.setOptions({exchangeWholeSheet:false});
  assert.ok(x.field('airEnabled').disabled&&x.field('airCapacity').disabled);
  for(const bad of [{airEnabled:1},{airVolume:1.01},{airBand:.5},{airLifetime:0},{airOxygenMin:1.1},{airCapacity:0},{airCapacity:4.5}])assert.throws(()=>opticalParticleSettings({...opts,...bad}));
 }finally{x.dispose();}
});

test('mounted particle settings expose current values in search and focus the actual editor without an edit',async()=>{
 let catalogue;
 const commandSearch={register(provider){catalogue=provider;return ()=>{catalogue=null;};}};
 const x=await mounted({commandSearch,inputs:{particles:{smokeGridWidth:16}}});
 try{
  assert.equal(typeof catalogue,'function','mounted experiment registers the settings');
  const grid=()=>catalogue().find(c=>c.label==='Smoke grid width (cells)');
  const input=x.field('smokeGridWidth');
  assert.equal(Number(grid().value),16);
  grid().run();
  assert.equal(x.document.activeElement,input);
  assert.ok(input.scrolled);
  assert.equal(x.trace.settings.length,0);
  x.document.activeElement=null;
  x.owner.operations.setOptions({smokeGridWidth:21});
  assert.equal(Number(grid().value),21);
  input.disabled=true;
  assert.ok(grid().disabled());
 }finally{await x.dispose();}
 assert.equal(catalogue,null);
});

test('smoke grid drag commits once on release and can be cancelled before resampling',async()=>{
 const x=await mounted();
 try{
  const input=x.field('smokeGridWidth');
  input.classList.add('scrubbing');
  input.value='5';input.fire('input');
  input.value='6';input.fire('input');
  assert.equal(x.trace.settings.length,0);
  input.fire('pointercancel');assert.equal(Number(input.value),16);
  input.value='19';input.fire('input');input.fire('change');await Promise.resolve();
  assert.deepEqual(x.trace.settings.map(s=>s.smokeGridWidth),[19]);
 }finally{await x.dispose();}
});

test('Alt-F Distributed lighting popup and scene-worker particle controls actuate The LAMP live',async()=>{
 // 1. Main-thread authoring popup (#particle-live-lighting via Alt-F)
 const x=await mounted({viewport:true,popups:true});
 try{
  const all=el=>[el,...(el.children??[]).flatMap(all)];
  const launcher=x.nodes().find(el=>el.getAttribute?.('aria-controls')==='particle-live-lighting');
  assert.ok(launcher,'Distributed lighting Alt-F launcher button mounted');
  const popup=all(x.document.body).find(el=>el.id==='particle-live-lighting');
  assert.ok(popup&&popup.hidden===true,'Distributed lighting Alt-F popup starts closed');
  launcher.fire('click');
  assert.equal(popup.hidden,false,'clicking launcher opens Alt-F popup');
  const lampCheck=all(popup).find(el=>el.dataset?.lampPopup==='lampEnabled');
  const lampSub=all(popup).find(el=>el.dataset?.lampPopup==='lampSubdivision');
  const lampGain=all(popup).find(el=>el.dataset?.lampPopup==='scatteredGain');
  assert.ok(lampCheck&&lampSub&&lampGain,'Alt-F popup exposes LAMP toggle, sky directions, and scattered gain');
  assert.equal(lampCheck.checked,false);
  assert.equal(lampSub.disabled,true);
  const tick=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
  lampCheck.checked=true;lampCheck.fire('change');await tick();
  assert.equal(x.accepted().lampEnabled,true);
  assert.equal(lampSub.disabled,false);
  lampSub.value='1';lampSub.fire('change');await tick();
  assert.equal(x.accepted().lampSubdivision,1);
  lampGain.value='1.75';lampGain.fire('input');lampGain.fire('change');await tick();
  assert.equal(x.accepted().scatteredGain,1.75);
 }finally{await x.dispose();}

 // 2. Scene-worker authoring controls (definition.createWorker)
 let workerSettings=opticalParticleSettings({enabled:true,acquisitionMode:2,capacity:1024,depthMode:1});
 const document=new EventTarget();document.activeElement=null;
 class WEl extends EventTarget{
  constructor(tag){super();this.ownerDocument=document;this.tagName=tag.toUpperCase();this.children=[];this.dataset={};this.style={};this.value='';this.min='';this.max='';this.hidden=false;const classes=new Set();this.classList={add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)};}
  append(...els){for(let el of els){if(typeof el==='string'){const n=new WEl('span');n.textContent=el;el=n;}el.parentNode=this;this.children.push(el);}}
  setAttribute(k,v){(this.attrs??={})[k]=v;}
  getAttribute(k){return this.attrs?.[k]??null;}
  focus(){document.activeElement=this;}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(x=>x!==this);}
  querySelectorAll(){return [];}
  fire(type,init={}){const e=new Event(type,{bubbles:true,cancelable:true});Object.assign(e,init);this.dispatchEvent(e);this.onchange?.(e);}
 }
 document.createElement=t=>new WEl(t);
 document.createElementNS=(_ns,t)=>{const el=new WEl(t);el.replaceChildren=(...c)=>{el.children=c;};return el;};
 document.head=new WEl('head');document.body=new WEl('body');document.defaultView=new EventTarget();
 const persisted=[];
 const flame={
  read:()=>({active:true}),
  readOpticalParticles:async()=>({settings:workerSettings,sceneOwnsSetup:true,effective:'world-optical-particles',lamp:workerSettings.lampEnabled?{effective:'lamp-world-optical-integrator',gridWidth:workerSettings.lampGridWidth,directions:workerSettings.lampSubdivision===1?12:42,transport:'3d-optical-transfer-widening'}:{effective:'off'},generation:1}),
  setOpticalParticles:async patch=>{workerSettings=opticalParticleSettings({...workerSettings,...patch});return workerSettings;},
  readLighting:async()=>null,
  setLighting:async()=>null,
  coverageGesture:async()=>({}),
  setPaused:async()=>{},
 };
 const wOwner=await definition.createWorker({host:{flame},inputs:{},updateInputs:v=>persisted.push(v)});
 const wRoot=new WEl('div');
 wOwner.mount({root:wRoot,document,invoke:(op,v)=>wOwner.operations[op](v)});
 try{
  const all=el=>[el,...(el.children??[]).flatMap(all)];
  const wLampToggle=all(wRoot).find(el=>el.dataset?.particle==='lampEnabled');
  const wLampSub=all(wRoot).find(el=>el.dataset?.particle==='lampSubdivision');
  const wGain=all(wRoot).find(el=>el.dataset?.particle==='scatteredGain');
  assert.ok(wLampToggle&&wLampSub&&wGain,'worker particle controls mount LAMP toggle, sky directions, and scattered gain');
  wLampToggle.checked=true;await wLampToggle.onchange();
  assert.equal(workerSettings.lampEnabled,true);
  wLampSub.value='1';await wLampSub.onchange();
  assert.equal(workerSettings.lampSubdivision,1);
  assert.equal(persisted.at(-1).particles.lampEnabled,true);
  assert.equal(persisted.at(-1).particles.lampSubdivision,1);
 }finally{await wOwner.dispose();}
});
