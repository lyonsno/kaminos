import {AIR_DEFAULTS} from '../src/volume-particle-air.mjs';
import {airControls,airKeys,airInactive} from './particle-air-controls.mjs';
import {velocityControls,velocityKeys,velocityInactive} from './particle-velocity-controls.mjs';
import {
 canonicalParticleSettings,
 opticalParticleSettings,
 GOVERNED_OPTICAL_KEYS,
 inferOpticalQualityMode,
 resolveOpticalParticleGovernor,
} from '../src/volume-optical-particles.mjs';
import {AMBIENT_BOUNDARY_DEFAULT_WIDTH_CELLS,mergeAmbientBoundaryPatch} from '../src/volume-ambient-boundary.mjs';
import {mountParticleLivePopups} from './particle-live-popups.mjs';
import {installRelativeNumberDrag} from '../src/scene-control-history.mjs';
import {particleCoverage} from '../src/volume-particle-coverage.mjs';

const WORKER_PARTICLE_KEYS=[
 'enabled','acquisitionMode','capacity','emitterBirthsPerStep',
 'coverage','pixelFloor','maxFootprint',
 'apertureBirth','carryVelocity','nozzleLength','nozzleRoughness','nozzleBlend','velocityDecay','velocityMemory','velocityExchange',
 'exchangeWholeSheet','exchangeCellSize','exchangeSpacing','exchangeRefineEmitter','exchangeEmitterPadding','exchangeEmitterSubdivisions',
 'smokeHandoff','smokeHandoffHeat','smokeGridWidth','parcelDensity','stateLife','lifeFade',
 'radius','stretch','thicknessRadius','particleScale','fitShape','emitterDepthScale','flowAlignment','projection','gain','opacity',
 'profileMode','emissionFalloff','emissionEdgeSoftness','extinctionFalloff','extinctionEdgeSoftness','opticalCutoff','largeSupportFade',
 'depthMode','depthSlices','depthScale','targetScale','precomputeVisibility','autoCull',
 'overdrawTargetPx','overdrawThinStrength','overdrawMinKeep','overdrawMaxTau','tightSupportCutoff',
 ...Object.keys(AIR_DEFAULTS),
];
const WORKER_ALLOWED=new Set(WORKER_PARTICLE_KEYS);
const GOVERNED_OPTICAL_SET=new Set(GOVERNED_OPTICAL_KEYS);

const workerSlice=settings=>Object.fromEntries(WORKER_PARTICLE_KEYS.filter(k=>settings[k]!==undefined).map(k=>[k,settings[k]]));
const support=({coverage,pixelFloor,maxFootprint})=>({coverage,pixelFloor,maxFootprint});

export async function createWorkerParticleExperiment({host,inputs={},updateInputs}){
 const flame=host.flame;
 if(Object.keys(inputs).some(key=>!['particles','sharedLighting','governor','ambientBoundary'].includes(key))||
   Object.keys(inputs.particles??{}).some(key=>!WORKER_ALLOWED.has(key)))throw Error('Unsupported worker particle controls');
 let before=await flame.readOpticalParticles(),priorLight=await flame.readLighting();
 let lighting=priorLight,settings=before.settings,boundary=before.ambientBoundary??null;
 let liveDims=before.dims??boundary?.domain?.dims??[36,72,36];
 let liveLimits=before.deviceLimits??null;
 let boundaryOverrides={...inputs.ambientBoundary};
 const hasSaved=Boolean(inputs.particles&&Object.keys(inputs.particles).length);
 const normalizeQuality=q=>q==='auto'?'balanced':q;
 let governor={
  quality:normalizeQuality(inputs.governor?.quality??null),
  autoCapacity:Boolean(inputs.governor?.autoCapacity),
 };
 try{
  if(!before.sceneOwnsSetup){
   const initial=hasSaved
    ?opticalParticleSettings({enabled:true,...inputs.particles})
    :canonicalParticleSettings({enabled:true},{dims:liveDims});
   // Never let a persisted governor.quality overwrite explicit saved inputs.particles fields on reopen
   const governed=!hasSaved&&((governor.quality&&governor.quality!=='custom')||governor.autoCapacity)
    ?resolveOpticalParticleGovernor(initial,{quality:governor.quality??'balanced',dims:liveDims,limits:liveLimits,autoCapacity:governor.autoCapacity}).settings
    :initial;
   settings=await flame.setOpticalParticles(workerSlice(governed),before.generation);
   if(flame.setAmbientBoundary){
    if(Object.keys(boundaryOverrides).length)boundary=await flame.setAmbientBoundary(boundaryOverrides,before.generation);
    else if(!hasSaved&&boundary?.settings&&boundary.settings.widthCells===null&&boundary.settings.widthWorld===null){
     boundary=await flame.setAmbientBoundary({widthCells:AMBIENT_BOUNDARY_DEFAULT_WIDTH_CELLS},before.generation);
    }
   }
  }
  if(!before.sceneOwnsSetup&&inputs.sharedLighting)lighting=await flame.setLighting(inputs.sharedLighting,before.generation);
 }catch(error){
  await flame.setOpticalParticles(workerSlice(before.settings),before.generation);
  if(before.ambientBoundary?.settings&&flame.setAmbientBoundary)await flame.setAmbientBoundary(before.ambientBoundary.settings,before.generation);
  throw error;
 }
 governor.quality=hasSaved?inferOpticalQualityMode(settings,liveDims):(governor.quality??inferOpticalQualityMode(settings,liveDims));
 let tail=Promise.resolve(),pending=0,gesture=null,stop=()=>{},popups,status,disposed=false;
 let generation=before.generation,revision=0,queuedPreview=null;
 const persist=()=>!disposed&&updateInputs({
  particles:workerSlice(settings),
  governor:{...governor},
  ...(Object.keys(boundaryOverrides).length?{ambientBoundary:boundaryOverrides}:{}),
  ...(lighting?.requested?{sharedLighting:lighting.requested}:{}),
 });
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
 const setOptions=rawPatch=>ordered(async()=>{
  if(!rawPatch||!Object.keys(rawPatch).length)throw Error('Unsupported worker particle patch');
  let patch={...rawPatch};
  if('verticalRadius' in patch){
   const v=patch.verticalRadius;
   if(!Number.isFinite(v)||v<=0)throw Error('Radius must be positive');
   delete patch.verticalRadius;
   patch.stretch=v/settings.radius;
  }else if('radius' in patch&&!('stretch' in patch)){
   const v=patch.radius;
   if(!Number.isFinite(v)||v<=0)throw Error('Radius must be positive');
   const vertical=settings.radius*settings.stretch;
   patch.stretch=vertical/v;
  }
  if('exchangeEmitterSubdivisions' in patch){
   patch={exchangeWholeSheet:true,exchangeSpacing:0,exchangeCellSize:1,...patch};
  }
  if(Object.keys(patch).some(k=>!WORKER_ALLOWED.has(k)))throw Error('Unsupported worker particle patch');
  const candidate=opticalParticleSettings({...settings,...patch});
  if(governor.autoCapacity&&['emitterBirthsPerStep','exchangeEmitterSubdivisions','airEnabled','airBand'].some(k=>Object.hasOwn(patch,k))){
   const resolved=resolveOpticalParticleGovernor(candidate,{quality:'custom',dims:liveDims,limits:liveLimits,autoCapacity:true,preservePoolHysteresis:true});
   Object.assign(patch,resolved.capacityPatch);
  }
  const nextSettings=await flame.setOpticalParticles(patch,generation);
  settings=nextSettings;
  if(Object.keys(rawPatch).some(k=>GOVERNED_OPTICAL_SET.has(k)))governor={...governor,quality:'custom'};
  persist();return settings;
 });
 const setGovernor=patch=>ordered(async()=>{
  if('autoCapacity' in (patch??{})&&typeof patch.autoCapacity!=='boolean')throw Error('Invalid autoCapacity setting');
  const next={...governor,...patch,quality:normalizeQuality(patch?.quality??governor.quality)};
  if(typeof next.autoCapacity!=='boolean')throw Error('Invalid autoCapacity setting');
  const resolved=resolveOpticalParticleGovernor(settings,{
   quality:next.quality,
   dims:liveDims,limits:liveLimits,
   autoCapacity:next.autoCapacity,
  });
  const delta=workerSlice({...resolved.opticalPatch,...resolved.capacityPatch});
  if(Object.keys(delta).length)settings=await flame.setOpticalParticles(delta,generation);
  governor=next;
  persist();return {governor,settings};
 });
 const setAmbientBoundary=patch=>ordered(async()=>{
  if(!flame.setAmbientBoundary)throw Error('Worker flame boundary controls are unavailable');
  boundary=await flame.setAmbientBoundary(patch,generation);
  boundaryOverrides=mergeAmbientBoundaryPatch(boundaryOverrides,patch);
  persist();return boundary;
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
  },
 };
 const replay=method=>ordered(async()=>{
  await flame.edits[method]();
  settings=(await flame.readOpticalParticles()).settings;persist();
 });
 return {
  read:()=>flame.readOpticalParticles(),
  operations:{
   setEnabled,setOptions,setGovernor,setAmbientBoundary,setLighting,setPaused:flame.setPaused,
   setEmitterNeighborhood:setOptions,
  },
  mount({root,document,invoke}){
   const lightingHost=document.createElement('div');root.append(lightingHost);
   const toggleLabel=document.createElement('label'),toggle=document.createElement('input');
   status=document.createElement('p');
   toggle.type='checkbox';toggle.checked=settings.enabled;toggle.dataset.particle='enabled';
   toggle.setAttribute('aria-label','Use particle integrator');
   toggleLabel.append(toggle,' Use particle integrator');
   root.append(toggleLabel,status);

   const bound=[];
   const section=(title,parent=root)=>{
    const fs=document.createElement('fieldset'),lg=document.createElement('legend');
    lg.textContent=title;fs.style.cssText='min-width:0;border:1px solid #555;border-radius:6px;padding:8px;margin:10px 0';
    fs.append(lg);parent.append(fs);return fs;
   };
   const details=(title,parent=root)=>{
    const d=document.createElement('details'),s=document.createElement('summary');
    s.textContent=title;s.style.cssText='cursor:pointer;font-weight:600;padding:4px 0';
    d.append(s);parent.append(d);return d;
   };
   const readValue=key=>key==='ambientWidthCells'?boundary?.effective?.widthCells??AMBIENT_BOUNDARY_DEFAULT_WIDTH_CELLS:key==='verticalRadius'?settings.radius*settings.stretch:key==='opticalQuality'?governor.quality:key==='autoCapacity'?governor.autoCapacity:settings[key];
   function addControl(hostEl,key,title,{step=.05,min=0,max,checkbox=false,numericFlag=false,tip='',op='setOptions'}={}){
    const label=document.createElement('label'),input=document.createElement('input');
    input.type=checkbox?'checkbox':'number';
    if(tip){label.title=tip;input.title=tip;}
    if(!checkbox){input.min=String(min);input.step=String(step);if(max!==undefined)input.max=String(max);}
    input.dataset.particle=key;input.setAttribute('aria-label',title);
    const initial=readValue(key);
    if(checkbox)input.checked=Boolean(initial);else input.value=String(initial);
    label.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 8.5rem;gap:10px;align-items:center;margin:6px 0';
    label.append(title,input);hostEl.append(label);
    bound.push({key,input,checkbox});
    input.onchange=async()=>{
     input.disabled=true;
     try{
      const val=checkbox?(numericFlag?Number(input.checked):input.checked):input.valueAsNumber;
      const fieldKey=key==='opticalQuality'?'quality':key==='ambientWidthCells'?'widthCells':key;
      await invoke(op,{[fieldKey]:val});
     }catch(error){fail(error);}
     finally{
      const cur=readValue(key);
      if(checkbox)input.checked=Boolean(cur);else input.value=String(cur);
      input.disabled=false;
     }
    };
    return input;
   }
   function addSelect(hostEl,key,title,choices,{op='setOptions',numeric=true}={}){
    const label=document.createElement('label'),select=document.createElement('select');
    select.dataset.particle=key;select.setAttribute('aria-label',title);
    for(const [v,text] of choices){const o=document.createElement('option');o.value=String(v);o.textContent=text;select.append(o);}
    select.value=String(readValue(key));
    label.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) 8.5rem;gap:10px;align-items:center;margin:6px 0';
    label.append(title,select);hostEl.append(label);
    bound.push({key,input:select,checkbox:false});
    select.onchange=async()=>{
     select.disabled=true;
     try{
      const val=numeric?Number(select.value):select.value;
      await invoke(op,{[key==='opticalQuality'?'quality':key]:val});
     }catch(error){fail(error);}
     finally{select.value=String(readValue(key));select.disabled=false;}
    };
    return select;
   }

   const burner=section('Burner & entrainment');
   addControl(burner,'emitterBirthsPerStep','Emitter births / step',{step:16,min:0,tip:'New carriers emitted per simulation step.'});
   addControl(burner,'exchangeEmitterSubdivisions','Mixing splits per Fine cell',{step:1,min:1,tip:'Subdivide each Fine fluid cell across the whole sheet for carrier mixing.'});
   const primaryVel=new Map(velocityControls.map(c=>[c[0],c]));
   for(const k of ['nozzleBlend','velocityMemory','velocityDecay','velocityExchange']){
    const [,title,tip,step,max]=primaryVel.get(k);
    addControl(burner,k,title,{step:step??.05,min:0,max,tip});
   }
   const primaryAir=new Map(airControls.map(c=>[c[0],c]));
   addControl(burner,'airEnabled',primaryAir.get('airEnabled')[1],{checkbox:true,tip:primaryAir.get('airEnabled')[2]});
   addControl(burner,'airVolume',primaryAir.get('airVolume')[1],{...primaryAir.get('airVolume')[3],tip:primaryAir.get('airVolume')[2]});
   const burnerDetails=details('Nozzle & air sheet details',burner);
   for(const k of ['apertureBirth','carryVelocity','nozzleLength','nozzleRoughness']){
    const [,title,tip,step,max]=primaryVel.get(k);
    addControl(burnerDetails,k,title,{checkbox:step===null,step:step??.05,min:0,max,tip});
   }
   for(const k of ['airCapacity','airBand','airOxygenMin','airFuelMin','airLifetime']){
    const [,title,tip,bounds]=primaryAir.get(k);
    addControl(burnerDetails,k,title,{...bounds,tip});
   }

   const smoke=section('Spent smoke');
   addControl(smoke,'smokeHandoff','Transfer spent smoke',{checkbox:true,numericFlag:true,tip:'Transfer cooled soot and heat to the advected smoke grid via the carried-heat transfer curve.'});
   addControl(smoke,'smokeGridWidth','Smoke grid width (cells)',{step:1,min:1});
   addControl(smoke,'parcelDensity','Flame and smoke by volume',{checkbox:true,numericFlag:true,tip:'Weight live carriers and transferred smoke consistently by carried parcel volume.'});
   const editGrid=document.createElement('button');editGrid.type='button';editGrid.textContent='Edit grid transfer curve';
   editGrid.addEventListener('click',()=>popups?.showGridTransfer());smoke.append(editGrid);

   const shape=section('Carrier shape & tone');
   addControl(shape,'particleScale','Particle scale',{step:.01,min:.00001});
   addControl(shape,'radius','Width · X',{step:.01,min:.00001});
   addControl(shape,'verticalRadius','Length · Y',{step:.01,min:.00001});
   addControl(shape,'thicknessRadius','Thickness · Z',{step:.01,min:.00001});
   addControl(shape,'emitterDepthScale','Emitter optical depth ×',{step:.01,min:0});
   addControl(shape,'gain','Emission gain',{step:.05,min:0});
   addControl(shape,'opacity','Extinction gain',{step:.05,min:0});
   addControl(shape,'flowAlignment','Flow alignment',{step:.05,min:0,max:1});
   addControl(shape,'fitShape','Fit shape at ceiling',{checkbox:true});
   const kernel=details('Kernel profile',shape);
   addSelect(kernel,'profileMode','Footprint evaluation',[[1,'Generalized falloff + soft edge'],[0,'Fast Gaussian + soft edge']]);
   addControl(kernel,'emissionFalloff','Emission profile falloff',{step:.05,min:.01});
   addControl(kernel,'emissionEdgeSoftness','Emission edge softness',{step:.05,min:0,max:1});
   addControl(kernel,'extinctionFalloff','Extinction profile falloff',{step:.05,min:.01});
   addControl(kernel,'extinctionEdgeSoftness','Extinction edge softness',{step:.05,min:0,max:1});
   addControl(kernel,'opticalCutoff','Optical cutoff',{step:.0001,min:0});
   addControl(kernel,'largeSupportFade','Large support weakening',{step:.05,min:0,max:1});

   const quality=section('Optical quality governor');
   addSelect(quality,'opticalQuality','Optical quality',[['fast','Fast'],['balanced','Balanced'],['high','High'],['custom','Custom']],{op:'setGovernor',numeric:false});
   addControl(quality,'autoCapacity','Auto-size particle & air pools',{checkbox:true,op:'setGovernor'});
   const budget=details('Optical budget details',quality);
   addControl(budget,'capacity','Total particle slots',{step:1024,min:1});
   addControl(budget,'depthSlices','Depth slices',{step:1,min:1});
   addControl(budget,'depthScale','Depth field scale',{step:.05,min:.05});
   addControl(budget,'overdrawTargetPx','Overdraw thinning target (px)',{step:1,min:0});
   addControl(budget,'tightSupportCutoff','Tight support cutoff',{step:.01,min:0,max:.5});
   if(flame.setAmbientBoundary)addControl(budget,'ambientWidthCells','Contact width (Fine cells)',{step:.05,min:0,op:'setAmbientBoundary',tip:'Side and floor air contact distance in Fine fluid cells.'});

   popups=mountParticleLivePopups({
    document,root,lightingHost,particleQualityHost:host.particleQualityHost,
    controls:{installNumberDrag:installRelativeNumberDrag},
    edits:flame.edits?{undo:()=>replay('undo'),redo:()=>replay('redo')}:null,
    readCoverage:()=>settings.coverage,coverageHistory:history,readHandoff:()=>settings,readSupport:()=>settings,
    readSmokeAvailable:()=>settings.acquisitionMode===2&&!settings.debugView,readLighting:()=>lighting,setLighting,
   });
   let timer;
   async function refresh(){
    try{
     if(!pending&&!gesture){
      const started=revision;
      const [state,light]=await Promise.all([flame.readOpticalParticles(),flame.readLighting()]);
      if(!disposed&&!pending&&!gesture&&started===revision){
       const replaced=state.generation!==generation;
       if(state.dims)liveDims=state.dims;
       if(state.deviceLimits)liveLimits=state.deviceLimits;
       if(replaced){before=state;priorLight=light;generation=state.generation;governor.quality=inferOpticalQualityMode(state.settings,liveDims);}
       const changed=JSON.stringify(support(settings))!==JSON.stringify(support(state.settings));
       settings=state.settings;if(state.ambientBoundary)boundary=state.ambientBoundary;lighting=light;toggle.checked=settings.enabled;if(changed||replaced)persist();
       for(const {key,input,checkbox} of bound){
        if(document.activeElement!==input){
         const cur=readValue(key);
         if(checkbox)input.checked=Boolean(cur);else input.value=String(cur);
        }
        if(airKeys.includes(key))input.disabled=airInactive(settings,key);
        else if(velocityKeys.includes(key))input.disabled=velocityInactive(settings,key);
        else if(key==='emissionFalloff'||key==='extinctionFalloff')input.disabled=!settings.profileMode;
       }
       popups.sync();
       const field=state.exchange?.field;
       const sheet=field?.wholeSheet&&field.valid?'Whole sheet · '+field.nodeDims.join('×')+' @ '+field.spacing.toPrecision(3):'Whole sheet · '+settings.exchangeEmitterSubdivisions+'× splits/cell';
       status.textContent=state.effective==='world-optical-particles'?sheet+(state.air?.enabled?' · air '+state.air.reason:'')+' · quality '+governor.quality:state.reason??state.effective;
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
   await flame.setOpticalParticles(workerSlice(before.settings),generation);
   if(before.ambientBoundary?.settings&&flame.setAmbientBoundary)await flame.setAmbientBoundary(before.ambientBoundary.settings,generation);
  },
 };
}
