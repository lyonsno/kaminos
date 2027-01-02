import {AIR_DEFAULTS} from '../src/volume-particle-air.mjs';
import {DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS} from '../src/volume-particle-distributed-lighting.mjs';
import {airControls,airKeys,airInactive} from './particle-air-controls.mjs';
import {distributedLightControls,distributedLightKeys,distributedLightInactive,distributedLightStatus} from './particle-distributed-lighting-controls.mjs';
import {velocityControls,velocityKeys,velocityInactive} from './particle-velocity-controls.mjs';
import {reactingFadeControls,reactingFadeKeys,reactingFadeStatus,reactingFadeStatusHelp} from './particle-reacting-fade-controls.mjs';
import {PARTICLE_WORK_DEFAULTS} from '../src/volume-particle-work.mjs';
import {mountParticleLivePopups} from './particle-live-popups.mjs';
import {installRelativeNumberDrag} from '../src/scene-control-history.mjs';
import {particleCoverage} from '../src/volume-particle-coverage.mjs';

const refinement=settings=>({
 ...Object.fromEntries(airKeys.map(key=>[key,settings[key]??AIR_DEFAULTS[key]])),
 ...Object.fromEntries(distributedLightKeys.map(key=>[key,settings[key]??DISTRIBUTED_PARTICLE_LIGHT_DEFAULTS[key]])),
 exchangeWholeSheet:settings.exchangeWholeSheet??false,
 exchangeSpacing:settings.exchangeSpacing??0,
 exchangeRefineEmitter:settings.exchangeRefineEmitter??false,
 ...Object.fromEntries([...velocityKeys,...reactingFadeKeys].map(key=>[key,settings[key]??PARTICLE_WORK_DEFAULTS[key]])),
 exchangeEmitterPadding:settings.exchangeEmitterPadding??1,
 exchangeEmitterSubdivisions:settings.exchangeEmitterSubdivisions??2,
});
const support=({coverage,pixelFloor,maxFootprint})=>({coverage,pixelFloor,maxFootprint});

export async function createWorkerParticleExperiment({host,inputs={},updateInputs}){
 const flame=host.flame;
 if(Object.keys(inputs).some(key=>!['particles','sharedLighting'].includes(key))||
   Object.keys(inputs.particles??{}).some(key=>!['enabled','coverage','pixelFloor','maxFootprint','exchangeRefineEmitter','exchangeWholeSheet','exchangeSpacing','exchangeEmitterPadding','exchangeEmitterSubdivisions',...velocityKeys,...reactingFadeKeys,...airKeys,...distributedLightKeys].includes(key)))throw Error('Unsupported worker particle controls');
 let before=await flame.readOpticalParticles(),priorLight=await flame.readLighting();
 let lighting=priorLight,settings=before.settings;
 try{
  if(!before.sceneOwnsSetup)settings=await flame.setOpticalParticles({enabled:true,...inputs.particles},before.generation);
  if(!before.sceneOwnsSetup&&inputs.sharedLighting)lighting=await flame.setLighting(inputs.sharedLighting,before.generation);
 }catch(error){await flame.setOpticalParticles({enabled:before.settings.enabled,...refinement(before.settings),...support(before.settings)},before.generation);throw error;}
 let tail=Promise.resolve(),pending=0,gesture=null,stop=()=>{},popups,status,disposed=false;
 let generation=before.generation,revision=0,queuedPreview=null;
 const persist=()=>!disposed&&updateInputs({particles:{enabled:settings.enabled,...refinement(settings),...support(settings)},...(lighting?.requested?{sharedLighting:lighting.requested}:{})});
 const fail=error=>{if(status&&!disposed)status.textContent=error.message;};
 function ordered(fn){
  pending++;revision++;
  const result=tail.then(fn).finally(()=>{pending--;});
  tail=result.catch(fail);
  return result;
 }
 const setLighting=patch=>ordered(async()=>{
  lighting=await flame.setLighting(patch,generation);persist();popups?.sync(true);return lighting;
 });
 const setEnabled=value=>ordered(async()=>{
  settings=await flame.setOpticalParticles({enabled:value},generation);persist();return settings.enabled;
 });
 const setRefinement=value=>ordered(async()=>{
  settings=await flame.setOpticalParticles({exchangeRefineEmitter:value},generation);persist();return settings.exchangeRefineEmitter;
 });
 const setEmitterNeighborhood=patch=>ordered(async()=>{
  if(!patch||!Object.keys(patch).length||Object.keys(patch).some(k=>!['exchangeWholeSheet','exchangeSpacing','exchangeEmitterPadding','exchangeEmitterSubdivisions',...velocityKeys,...reactingFadeKeys,...airKeys,...distributedLightKeys].includes(k)))throw Error('Expected emitter neighborhood, air, velocity, reacting fade or distributed lighting settings');
  settings=await flame.setOpticalParticles(patch,generation);persist();return refinement(settings);
 });
 const send=(phase,token,extra={})=>flame.coverageGesture({phase,token,generation,...extra});
 const history={
  begin(label){
   if(gesture)throw Error('Finish the active coverage edit');
   const token=crypto.randomUUID();gesture=token;
   void ordered(()=>send('begin',token,{label}));return support(settings);
  },
  preview(patch){
   if(!gesture)throw Error('Start a coverage edit first');
   const token=gesture;
   if(patch.coverage)patch={...patch,coverage:particleCoverage(patch.coverage)};
   settings={...settings,...patch};
   if(queuedPreview?.token===token){Object.assign(queuedPreview.patch,patch);return;}
   const next={token,patch:{...patch}};queuedPreview=next;
   void ordered(()=>{
    if(queuedPreview===next)queuedPreview=null;
    return send('preview',token,{patch:next.patch});
   });
  },
  finish(accept,original){
   const token=gesture;if(!token)return;
   gesture=null;queuedPreview=null;if(!accept)settings={...settings,...original};
   void ordered(async()=>{await send(accept?'commit':'cancel',token);persist();});
  }
 };
 const replay=method=>ordered(async()=>{
  await flame.edits[method]();
  settings=(await flame.readOpticalParticles()).settings;persist();
 });
 return {read:()=>flame.readOpticalParticles(),operations:{setEnabled,setRefinement,setEmitterNeighborhood,setLighting,setPaused:flame.setPaused},
  mount({root,document,invoke}){
   let lastDistributedReceipt=before.distributedLighting??null;
   const lightingHost=document.createElement('div');root.append(lightingHost);
   const label=document.createElement('label'),toggle=document.createElement('input');
   status=document.createElement('p');status.title=reactingFadeStatusHelp;toggle.type='checkbox';toggle.checked=settings.enabled;
   label.append(toggle,' Use particle integrator');
   const patchLabel=document.createElement('label'),patch=document.createElement('input');
   patch.title='Use the finer pitch locally. Whole sheet overrides this region.';patch.type='checkbox';patch.checked=!!settings.exchangeRefineEmitter;
   patchLabel.append(patch,' Refine exchange near emitter');root.append(label,patchLabel,status);
   patch.onchange=async()=>{patch.disabled=true;try{await invoke('setRefinement',patch.checked);}
    catch(error){patch.checked=!!settings.exchangeRefineEmitter;fail(error);}finally{patch.disabled=false;}};
   const neighborhood=[];
   for(const [key,title,min,step,tip,max] of [
    ...distributedLightControls.map(([key,title,tip,{step=null,min=0,max}])=>[key,title,min,step,tip,max]),
    ['exchangeWholeSheet','Fine exchange over whole sheet',0,null,'Emitter births only. Divide the field spacing throughout the volume and skip empty reductions. Overrides local refinement and padding. Finer spacing uses more storage everywhere. Changes on the next exchange.'],
    ['exchangeSpacing','Base field spacing',0,.01,'Domain width is 2. Zero uses the saved cell-scaled spacing.'],
    ['exchangeEmitterPadding','Emitter extent (padding in coarse cells)',0,.25,'Padding around the source. Ignored with whole sheet on.'],
    ['exchangeEmitterSubdivisions','Exchange granularity (subdivisions per cell)',1,1,'Divide base spacing by this number over the whole sheet or the emitter region.'],
    ...airControls.map(([key,title,tip,{step=null,min=0,max}])=>[key,title,min,step,tip,max]),
    ...velocityControls.map(([key,title,tip,step,max])=>[key,title,0,step,tip,max]),
    ...reactingFadeControls.map(([key,title,tip,step])=>[key,title,0,step,tip])
   ]){
    const label=document.createElement('label'),input=document.createElement('input');
    input.type=step===null?'checkbox':'number';if(tip){label.title=tip;input.title=tip;}input.min=String(min);input.step=String(step);if(max!==undefined)input.max=String(max);if(key==='reactingFadeStrength')input.max='1';input.value=String(refinement(settings)[key]);
    if(step===null)input.checked=!!refinement(settings)[key];
    input.setAttribute('aria-label',title);input.dataset.particle=key;label.append(title,input);root.append(label);
    neighborhood.push([key,input]);
    input.onchange=async()=>{
     input.disabled=true;
     try{await invoke('setEmitterNeighborhood',{[key]:step===null?input.checked:input.valueAsNumber});}
     catch(error){fail(error);}finally{if(step===null)input.checked=!!refinement(settings)[key];else input.value=String(refinement(settings)[key]);input.disabled=false;}
    };
   }
   popups=mountParticleLivePopups({document,root,lightingHost,particleQualityHost:host.particleQualityHost,controls:{installNumberDrag:installRelativeNumberDrag},edits:flame.edits?{undo:()=>replay('undo'),redo:()=>replay('redo')}:null,
    readCoverage:()=>settings.coverage,coverageHistory:history,readHandoff:()=>settings,readSupport:()=>settings,
    readSmokeAvailable:()=>settings.acquisitionMode===2&&!settings.debugView,readLighting:()=>lighting,setLighting,
    readPyramidLight:()=>({settings:refinement(settings),receipt:lastDistributedReceipt}),setPyramidLight:patch=>invoke('setEmitterNeighborhood',patch)});
   let timer;
   async function refresh(){
    try{
     if(!pending&&!gesture){
      const started=revision;
      const [state,light]=await Promise.all([flame.readOpticalParticles(),flame.readLighting()]);
      if(!disposed&&!pending&&!gesture&&started===revision){
       const replaced=state.generation!==generation;
       if(replaced){before=state;priorLight=light;generation=state.generation;}
       const changed=JSON.stringify(support(settings))!==JSON.stringify(support(state.settings));
       settings=state.settings;lighting=light;lastDistributedReceipt=state.distributedLighting??null;toggle.checked=settings.enabled;patch.checked=!!settings.exchangeRefineEmitter;if(changed||replaced)persist();
       for(const [key,input] of neighborhood)if(document.activeElement!==input){if(input.type==='checkbox')input.checked=!!refinement(settings)[key];else input.value=String(refinement(settings)[key]);}
       const whole=settings.acquisitionMode===2&&settings.exchangeWholeSheet;
       patch.disabled=!!whole;
       for(const [key,input] of neighborhood){
        if(airKeys.includes(key))input.disabled=airInactive(settings,key);
        if(distributedLightKeys.includes(key))input.disabled=distributedLightInactive(settings,key);
        if(velocityKeys.includes(key))input.disabled=velocityInactive(settings,key);
        if(key==='exchangeEmitterPadding')input.disabled=!!whole;
        if(key==='exchangeWholeSheet')input.disabled=settings.acquisitionMode!==2;
       }
       popups.sync();
       const field=state.exchange?.field;
       const sheet=field?.wholeSheet&&field.valid?'Whole sheet · '+field.nodeDims.join('×')+' @ '+field.spacing.toPrecision(3)+' · ':'';
       const distText=state.distributedLighting?.effective==='pyramid-12-cone-gather'?distributedLightStatus(state.distributedLighting)+' · ':'';
       status.textContent=state.effective==='world-optical-particles'?distText+sheet+(state.air?.enabled?'air '+state.air.reason+' · ':'')+reactingFadeStatus(state.reactingFade):state.reason??state.effective;
      }
     }
    }catch(error){fail(error);}
    if(!disposed)timer=setTimeout(refresh,500);
   }
   toggle.onchange=async()=>{toggle.disabled=true;try{await invoke('setEnabled',toggle.checked);}
    catch(error){toggle.checked=settings.enabled;fail(error);}finally{toggle.disabled=false;}};
   void refresh();stop=()=>{clearTimeout(timer);popups.dispose();};
  },
  async dispose(){
   disposed=true;stop();if(gesture)history.finish(false,support(before.settings));await tail;
   if(!flame.read().active||(await flame.readOpticalParticles()).generation!==generation)return;
   await send('release',null);
   if(before.sceneOwnsSetup)return;
   if(lighting?.requested||priorLight?.requested)await flame.setLighting(priorLight?.requested??null,generation);
   await flame.setOpticalParticles({enabled:before.settings.enabled,...refinement(before.settings),...support(before.settings)},generation);
  }
 };
}
