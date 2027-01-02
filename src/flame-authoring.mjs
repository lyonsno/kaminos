import {FINE_COVERAGE_FIELDS} from './volume-fine-coverage-controls.mjs';
import {ADAPTIVE_MATERIAL_FIELDS} from './volume-adaptive-material-controls.mjs';
import {createGridTuningInspector} from './volume-grid-tuning-ui.mjs';
import {GRID_TUNING_FIELDS} from './volume-grid-tuning.mjs';
import {PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS} from './volume-physics-appearance.mjs';
import {volumeControlTooltip} from './volume-control-descriptions.mjs';
import {assertExplicitFlameBasinReceipt,describeVolumeSettingsSaveOutcome} from './volume-settings-preset-contract.mjs';

const PERSISTED_PRESET_EXCLUSIONS = Object.freeze({
  fluidField: true,
  frontField: true,
  boundarySidecar: true,
  splatInstances: true,
  historyBuffers: true,
  pressureState: true,
  replayState: true,
});

export function normalizePersistedFlamePresetControls(snapshot) {
  const { source: _source, ...preset } = structuredClone(snapshot);
  for (const axis of ['domControls', 'rendererControls', 'presentationControls']) {
    const entries = preset[axis] ?? {};
    const normalized = {};
    for (const [id, descriptor] of Object.entries(entries)) {
      if (!descriptor || typeof descriptor !== 'object') continue;
      const copy = { ...descriptor };
      const raw = Object.hasOwn(copy, 'value') && copy.value !== undefined ? copy.value : copy.rawValue;
      const type = String(copy.type || '').toLowerCase();
      let value;
      if (type === 'checkbox') {
        value = raw === true || raw === 'true' || raw === '1';
      } else if (['color', 'text', 'select-one', 'button-state'].includes(type)) {
        value = String(raw ?? '');
      } else if (['range', 'number'].includes(type)) {
        const num = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
        value = Number.isFinite(num) ? num : String(raw ?? '');
      } else {
        value = raw === null || raw === undefined ? '' : (typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw));
      }
      delete copy.rawValue;
      copy.value = value;
      normalized[id] = copy;
    }
    preset[axis] = normalized;
  }
  preset.identity ??= 'kaminos-volume-settings-preset-v2';
  preset.kind ??= 'settings-preset';
  preset.schemaIdentity ??= 'kaminos-volume-settings-preset-schema-v2';
  preset.controlCount = Object.keys(preset.domControls).length;
  preset.rendererControlCount = Object.keys(preset.rendererControls).length;
  preset.presentationControlCount = Object.keys(preset.presentationControls).length;
  preset.stateExclusions ??= { ...PERSISTED_PRESET_EXCLUSIONS };
  return preset;
}

// Standalone presets do not contain the emitter pose. Store its effective
// aperture, not a raw slider value whose meaning depends on that missing pose.
export function portableFlamePreset(preset, localScale) {
  const result=structuredClone(preset);
  if((result.domControls?.['volume-emitter-source-law']?.rawValue??result.domControls?.['volume-emitter-source-law']?.value)!=='immersed-source')return result;
  if(localScale<0||!Number.isFinite(localScale))throw Error('Invalid emitter scale for preset aperture');
  const d=result.domControls['volume-immersed-radius'];
  const radius=Number(d.rawValue??d.value)*localScale;
  if(!Number.isFinite(radius)||radius<0)throw Error('Effective preset aperture must be finite and nonnegative');
  if(Object.hasOwn(d,'rawValue'))d.rawValue=String(radius);
  if(Object.hasOwn(d,'value'))d.value=radius;
  const route=new URL(result.route);route.searchParams.set('volume_immersed_radius',String(radius));
  result.route=route.toString();result.sourceRadiusSpace='simulation-v1';return result;
}
export function flamePresetRadius(preset,localScale) {
  const d=preset.domControls['volume-immersed-radius'];const radius=Number(d.rawValue??d.value);
  if(preset.sourceRadiusSpace===undefined)return radius;
  if(preset.sourceRadiusSpace!=='simulation-v1')throw Error('Unknown preset source radius space');
  if(localScale<0||!Number.isFinite(localScale))throw Error('Invalid destination emitter scale');
  // A collapsed source has no invertible aperture space. Keep the coefficient
  // editable while its zero pose continues to suppress injection.
  return localScale===0?radius:radius/localScale;
}
// Compare a portable receipt with local controls without changing its saved
// identity. Scene snapshots retain their own raw radius plus authored pose.
export function flamePresetForLocalControls(preset,localScale) {
  if(!preset.sourceRadiusSpace || (preset.domControls?.['volume-emitter-source-law']?.rawValue??preset.domControls?.['volume-emitter-source-law']?.value)!=='immersed-source')return preset;
  const result=structuredClone(preset),radius=flamePresetRadius(preset,localScale);
  const d=result.domControls['volume-immersed-radius'];
  if(Object.hasOwn(d,'value'))d.value=radius;
  if(Object.hasOwn(d,'rawValue'))d.rawValue=String(radius);
  delete result.sourceRadiusSpace;
  return result;
}

// One whole-settings operation over the existing runtime and chronological ledger.
// Presets contain authored coefficients, never a checkpoint of the evolving fluid.
export function createFlameAuthoring({ edits, read, write, check, load, canApply = () => {}, changed = () => {} }) {
  const id = '@flame-settings';
  function restore(next, alreadyChecked = false, notifyChanged = true) {
    const checked = alreadyChecked ? next : check(structuredClone(next));
    const previous = read();
    try { write(checked); }
    catch (error) {
      try { write(previous); }
      catch (rollback) { throw new AggregateError([error, rollback], 'Flame settings failed and could not be restored'); }
      throw error;
    }
    if (notifyChanged) changed();
  }
  edits.register(id, { read, write: next => restore(next), check });
  function edit(change, label = 'Edit flame settings') {
    canApply();
    if (edits.state().active || edits.state().replaying) throw Error('Finish the current edit before applying a basin');
    edits.begin(id, label);
    try { change(); check(read()); edits.commit(); changed(); }
    catch (error) { edits.cancel(); throw error; }
    return read();
  }
  function apply(next, label = 'Apply flame settings') {
    const checked = check(structuredClone(next));
    return edit(() => restore(checked, true, false), label);
  }
  let loading = false;
  return {
    read: () => structuredClone(read()), apply, edit,
    preview(next) {
      canApply();
      if(edits.state().active?.id!==id || edits.state().replaying)throw Error('A flame edit gesture must own the live preview');
      restore(next);
      return structuredClone(read());
    },
    async applyBasin(presetId, options = {}) {
      if (loading) throw Error('A basin is already loading');
      canApply();
      const before = JSON.stringify(read());
      const history = JSON.stringify(edits.state());
      loading = true;
      try {
        const next = await load(presetId, options);
        assertExplicitFlameBasinReceipt(next?.source, presetId, {
          expectPreview: options.expectPreview,
          reopenPrompt: 'Refresh Basins',
          allowSyntheticAliasId: options.expectPreview === undefined && !String(presetId ?? '').startsWith('vsp-'),
        });
        if (JSON.stringify(read()) !== before || JSON.stringify(edits.state()) !== history) {
          throw Error('The scene changed while the basin loaded; apply it again');
        }
        return apply(next, `Apply basin: ${next.source?.label || presetId}`);
      } finally { loading = false; }
    },
  };
}

// UI grouping describes the current singleton flame and its shared domain. It
// does not assign simulator-wide coefficients to independent scene emitters.
export function flameControlDisplayValue(id,value) {return id==='volume-render-scale'?Number(value)*100:value;}
export function flameControlSourceValue(id,value) {return id==='volume-render-scale'?Number(value)/100:value;}
export function flamePropertyInputType(source) {
  return source.type==='range'?(source.min==='0'&&source.max==='1'&&source.step==='1'?'checkbox':'number'):source.type;
}
const reflectedRangeBounds=new WeakMap();
export function syncFlameRangeBounds(source,bounds) {
  if(bounds.max===null) {
    const value=source.value;
    syncFlameRangeBounds(source,{min:bounds.min,max:Math.max(Number(source.max)||0,Number(value)||0,bounds.min)});
    source.value=value;
    return;
  }
  const requested={min:String(bounds.min),max:String(bounds.max)},previous=reflectedRangeBounds.get(source);
  if(previous && previous.requested.min===requested.min && previous.requested.max===requested.max && source.min===previous.min && source.max===previous.max)return;
  // A browser range input can serialize a derived endpoint with fewer digits.
  // Use that same native representation for the limits: a legal endpoint must
  // not be rejected as out of range after the alias passes it to the source.
  const probe=source.cloneNode();probe.step='any';probe.min=requested.min;probe.max=requested.max;
  probe.value=requested.min;const min=probe.value;
  probe.value=requested.max;const max=probe.value;
  source.min=min;source.max=max;
  reflectedRangeBounds.set(source,{requested,min,max});
}
export const FLAME_INSPECTOR_VIEWS = [
  {id:'look',label:'Material'},{id:'motion',label:'Flow'},{id:'quality',label:'Quality'},
];
export function createFlameViewTabs(document,prefix,activate){
  const tabs=document.createElement('div');tabs.className='flame-inspector-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Flame properties');
  const panels=new Map(),tabButtons=new Map();
  for(const view of FLAME_INSPECTOR_VIEWS){
    const button=document.createElement('button');button.type='button';button.id=`${prefix}-view-${view.id}`;button.textContent=view.label;
    button.setAttribute('role','tab');button.setAttribute('aria-controls',`${prefix}-properties-${view.id}`);
    button.addEventListener('click',()=>{activate(view.id);});
    button.addEventListener('keydown',event=>{
      const index=FLAME_INSPECTOR_VIEWS.indexOf(view),length=FLAME_INSPECTOR_VIEWS.length;
      const next=event.key==='ArrowRight'?(index+1)%length:event.key==='ArrowLeft'?(index+length-1)%length:event.key==='Home'?0:event.key==='End'?length-1:null;
      if(next===null)return;event.preventDefault();const id=FLAME_INSPECTOR_VIEWS[next].id;activate(id);tabButtons.get(id).focus();
    });
    tabs.append(button);tabButtons.set(view.id,button);
    const panel=document.createElement('div');panel.id=`${prefix}-properties-${view.id}`;panel.className='flame-inspector-view';
    panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',button.id);panels.set(view.id,panel);
  }
  return {tabs,panels,tabButtons};
}
export const FLAME_PROPERTY_GROUPS = [
  {name:'Fine coverage',view:'quality',scope:'Move fixed-size Fine coverage around sources and evolving fire. World bounds stay fixed. Manual box edits hold following until a source or policy changes.',fields:FINE_COVERAGE_FIELDS.map(field=>[field.id,field.label])},
  {name:'Adaptive material',view:'quality',scope:'Allocation follows fire throughout the world field. Settings are saved with scenes and basins.',fields:ADAPTIVE_MATERIAL_FIELDS.map(field=>[field.id,field.label])},
  { name:'Ray marching', view:'quality', open:true, fields:[
    ['volume-raymarch-mode','Ray marcher'], ['volume-history-influence','History influence'], ['volume-history-window','Importance memory (draws)'], ['volume-integral-reconstruction','Image reconstruction'], ['volume-reconstruction-spatial','Spatial smoothing'], ['volume-reconstruction-radius','Blur radius (px)'], ['volume-reconstruction-window','Image memory (draws)'], ['volume-reconstruction-response','History rejection'], ['volume-reconstruction-edges','Edge guide'], ['volume-reconstruction-image-edge','Image edge protection'], ['volume-reconstruction-edge','Raw-sample edge gain'], ['integral-guide-view','Guide inspection'], ['integral-guide-gain','Guide display gain'], ['volume-reconstruction-fresh','Animate samples while paused'], ['volume-optical-tolerance','Tolerance'], ['volume-ray-step-telemetry','Ray statistics'],
    ['volume-steps','Ray count'],
    ['volume-occupancy-skip','Ray interval culling'], ['volume-occupancy-threshold','Material cutoff (lossy)'],
    ['volume-ray-start-noise','Blue noise'], ['volume-ray-noise-animated','Animate noise'], ['volume-quadrature-jitter','Interior jitter'],
    ['volume-flame-priority','Flame priority'], ['volume-render-scale','Screen resolution (%)'],
    ['volume-pressure-resolution','Pressure grid (experimental)'],
  ] },
  { name:'World smoke', view:'quality', open:true, scope:'World-anchored field with one-way outward coupling. Material, velocity and pressure detail are independent.', fields:[
    ['volume-world-smoke','World smoke'], ['volume-world-emissive','World emissive material'], ['volume-world-smoke-flow','Flow width'], ['volume-world-smoke-material','Material width'], ['volume-world-smoke-extent','Extent / fine width'],
    ['volume-world-smoke-pressure','Pressure width (0 = flow)'], ['volume-world-smoke-iterations','Pressure iterations'],
    ['volume-world-smoke-transition','Momentum collar (experimental)'],
  ] },
  { name:'Intermediate region', view:'quality', open:true, scope:'Independent material and velocity mode uses its own material field. Width changes preserve the physical extent. Material, velocity and pressure detail are independent.', fields:[
    ['volume-world-smoke-intermediate','Mode'],
    ['volume-intermediate-flow','Velocity width'], ['volume-intermediate-material','Material width'],
    ['volume-intermediate-pressure','Pressure width'], ['volume-intermediate-iterations','Pressure iterations'],
    ['volume-intermediate-extent','Extent / fine width'],
  ] },
  // Group by the material or mechanism being authored, not by implementation layer.
  { name:'Emission & image', view:'look', open:true, fields:[
    ['volume-physical-thermal','Glow gain'], ['volume-physical-clean','Clean reaction emission'],
    ['volume-tone-mapping','Tone mapping'], ['volume-physical-exposure','Exposure (EV)'],
    ['volume-physical-white','White balance (K)'], ['volume-physical-knee','Highlight knee'],
    ['volume-physical-ambient','Ambient fill'],
    ] },
  { name:'Combustion', view:'look', open:true, fields:[
    ['volume-reactant-mixing-time','Reaction time'], ['volume-heat-release-expansion','Combustion expansion'],
    ['volume-physical-kelvin-per-heat','Kelvin per heat'], ['volume-reactant-cooling-time','Cooling time'],
  ] },
  { name:'Soot', view:'look', open:true, fields:[
    ['volume-reactant-soot-yield','Yield per fuel burned'],
    ['volume-physical-soot-burnout-rate','Burnout rate'], ['volume-physical-soot-burnout-kelvin','Burnout temperature (K)'],
    ['volume-density','Display gain'], ['volume-physical-smoke-extinction','Extinction'],
    ['volume-physical-smoke-albedo','Scattering albedo'],
  ] },
  { name:'Subgrid turbulence', view:'motion', fields:[
    ['volume-wavelet-turbulence','Wavelet turbulence'], ['volume-wavelet-octaves','Octaves'],
    ['volume-wavelet-strength','Detail strength'],
    ['volume-wavelet-octave1-weight','Four-cell octave weight'], ['volume-wavelet-octave2-weight','Two-cell octave weight'],
    ['volume-velocity-wavelet','Separated velocity wavelet'],
  ] },
  { name:'Display reconstruction', view:'look', open:true, fields:[
    ['volume-display-reconstruction','Reconstruction'], ['volume-display-grid-scale','Display grid scale'],
    ['volume-display-alignment','Sample alignment'],
    ['volume-emission-interpolation','Emission kernel'], ['volume-emission-smoothing','Emission cubic blend'],
    ['volume-smoke-interpolation','Smoke kernel'], ['volume-smoke-smoothing','Smoke cubic blend'],
  ] },
  { name:'Carriers & added forces', view:'motion', fields:[
    ['volume-interface-shred','Shred'],
  ] },
  { name:'Emitter & feed', scope:'emitter', open:true, fields:[
    ['volume-emitter-source-law','Source law'],
    ['volume-immersed-radius','Radius'], ['volume-immersed-speed','Inlet speed'],
    ['volume-immersed-fuel','Fuel concentration'], ['volume-immersed-temperature','Inlet heat'],
    ['volume-immersed-cap-fraction','Rate cap'], ['volume-immersed-momentum-gain','Momentum coupling'],
    ['volume-immersed-thickness','Source thickness (cells)'], ['volume-immersed-back-wall','Backing wall'],
    ['emitter-assay-family','Shape'], ['volume-flow-rate','Flow'], ['volume-input-radius','Radius'],
    ['volume-emitter-source-depth','Source depth'],
    ['volume-emitter-inlet-profile','Inlet profile'], ['volume-emitter-momentum-linked','Link momentum'],
    ['volume-emitter-inlet-velocity','Inlet velocity'], ['volume-emitter-shear-width','Shear width'],
    ['volume-emitter-edge-entrainment','Edge entrainment'], ['volume-emitter-fuel-fraction','Fuel fraction'],
    ['volume-emitter-inlet-temperature','Inlet heat'], ['volume-emitter-aperture-pattern','Aperture'],
    ['volume-emitter-aperture-count','Aperture count'], ['volume-emitter-aperture-seed','Seed'],
    ['volume-emitter-swirl','Swirl'], ['volume-emitter-line-weight','Line weight'],
    ['volume-emitter-jet-jitter','Jet jitter'], ['volume-emitter-inlet-turbulence','Inlet turbulence'],
    ['volume-emitter-inlet-turbulence-scale','Turbulence scale'], ['volume-emitter-puff','Puff strength'],
    ['volume-emitter-puff-period','Puff correlation time'], ['volume-fixed-source-dephase','Source dephasing'],
  ] },
  { name:'Flow response', view:'motion', open:true, fields:[
    ['volume-plume-height','Plume rise shaping'], ['volume-confinement','Confinement'],
    ['volume-curl','Curl gain'], ['volume-artistic-swirl','Artistic swirl'], ['volume-phased-sway','Lateral excitation'],
  ] },
  { name:'Wind', view:'motion', open:true, fields:[
    ['volume-wind-model','Wind model'], ['volume-wind-strength','Wind strength'],
    ['volume-wind-angle','Wind direction'], ['volume-wind-height','Wind height'],
    ['volume-wind-gust','Gust strength'], ['volume-wind-gust-period','Gust period'], ['volume-wind-gust-veer','Gust veer'],
  ] },
  { name:'Domain & simulation', view:'quality', open:true, fields:[
    ['volume-resolution','Grid width (cells)'], ['volume-grid-height-ratio','Height / width'],
    ['volume-speed','Simulation speed'], ['volume-time-step','Time stepping'],
    ['volume-pressure-solver-iterations','Solver sweeps'],
    ['volume-pressure-solver','Pressure solver'], ['volume-projection','Projection'],
    ['volume-advection-scheme','Advection'],
    ['volume-common-gas-transport','Common gas transport'], ['volume-velocity-staggering','Velocity sampling'],
    ['volume-fast-bypass','Skip empty Fine updates'],
  ] },
  { name:'Diagnostics', view:'quality', fields:[
    ['volume-reaction-live-view','Field view'], ['volume-boundary-sidecar-view','Structure view'],
    ['volume-grid-overlay','Grid overlay'], ['volume-flow-debug','Flow display'],
  ] },
  { name:'Support diagnostics', view:'quality', fields:[
    ['volume-boundary-sidecar-source','Structure source'], ['volume-boundary-sidecar-width','Step width'],
    ['volume-boundary-sidecar-blur','Blur'], ['volume-boundary-sidecar-ridge','Baked ridge gain'],
  ] },
];

const physicsUnused=new Set(PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS.filter(control=>control.reason==='unused').map(control=>control.id));
// These are aliases of the singleton simulation, not per-emitter coefficients.
export const FLAME_EMITTER_QUICK_GROUPS = [
  {name:'Flame appearance',quick:true,open:true,fields:[
    ['volume-physical-exposure','Exposure (EV)'],['volume-physical-kelvin-per-heat','Kelvin per heat'],
    ['volume-physical-white','White balance (K)'],
    ['volume-density','Display gain'],['volume-physical-smoke-extinction','Smoke extinction'],['volume-physical-smoke-albedo','Smoke albedo'],
    ['volume-physical-clean','Blue / clean emission'],
  ]},
  {name:'Reaction & cooling',quick:true,open:true,fields:[
    ['volume-reactant-mixing-time','Burn / mixing time'],['volume-reactant-cooling-time','Cooling time'],
    ['volume-physical-soot-burnout-rate','Soot burnout rate'],['volume-physical-soot-burnout-kelvin','Burnout temperature (K)'],
    ['volume-heat-release-expansion','Heat release expansion'],
  ]},
  {name:'Turbulence & wind',quick:true,open:false,fields:[
    ['volume-emitter-inlet-turbulence','Inlet turbulence'],['volume-emitter-inlet-turbulence-scale','Turbulence scale'],
    ['volume-emitter-puff','Turbulent puffing'],['volume-emitter-puff-period','Puff period'],
    ['volume-wind-model','Wind model'],['volume-wind-strength','Wind amount'],
  ]},
];
// Physics (soot x blackbody) is the material law (2026-10-18; the law select
// is retired), so its calibration controls always apply.
export function flamePropertyApplies(id,{toneMapping,physicsActive=false,sceneLighting=false,supportActive=false,intermediateMode}) {
  if(['volume-boundary-sidecar-source','volume-boundary-sidecar-width','volume-boundary-sidecar-blur','volume-boundary-sidecar-ridge'].includes(id))return supportActive;
  if(id==='volume-physical-ambient'&&sceneLighting)return false;
  if(id.startsWith('volume-intermediate-')&&intermediateMode!==undefined)return intermediateMode==='fields';
  if(id==='volume-physical-knee')return toneMapping==='custom';
  if(['volume-physical-kelvin-per-heat','volume-physical-soot-burnout-rate','volume-physical-soot-burnout-kelvin'].includes(id))return true;
  return !physicsActive||!physicsUnused.has(id);
}
export function flameAppearanceStatus(physics) {
  if(physics?.requested!==true)return {state:'pending',text:'Physics material: awaiting runtime'};
  if(physics.effective?.render===true)return {state:'active',text:'Physics material active'};
  return {state:'inactive',text:'Physics material inactive: '+String(physics.reason||'unavailable').replace(/^physics-appearance-/,'').replaceAll('-',' ')};
}

export function flameEmissionControlApplies(id, law) {
  if (id === 'volume-emitter-source-law') return true;
  if (['volume-emitter-inlet-turbulence','volume-emitter-inlet-turbulence-scale',
    'volume-emitter-puff','volume-emitter-puff-period','volume-emitter-aperture-pattern',
    'volume-emitter-aperture-count','volume-emitter-aperture-seed','volume-emitter-line-weight',
    'volume-emitter-jet-jitter'].includes(id)) return law==='immersed-source'||law==='inflow-boundary';
  return id.startsWith('volume-immersed-') === (law === 'immersed-source');
}

export function authoredFlameShapeOptions(options) {
  return [...options].filter(option=>option.value!=='cluster');
}

export function createFlameInspector({ document, host, gridTuning, scopeDescription='Flame appearance, reaction and motion below edit the shared fire simulation.', sharedHost = host, listBasins, applyBasin, saveBasin, readSource, readSourceRuntime = () => null, readPressureRuntime = () => null, readWorldRuntime = () => null, readWorldOverlay = () => ({mode:'off',summary:''}), setWorldOverlay = () => {}, readAppearanceRuntime = () => null, readRaymarchRuntime = () => null, readSceneLighting = () => false, readControlBounds = () => null, readSourceControl = () => null, writeSourceControl = () => false, writeValue = (source,value) => {source.value=String(value);}, onError }) {
  sharedHost.classList.add('flame-control-inspector');host.classList.add('flame-control-inspector');
  const navigation=document.createElement('div');navigation.className='flame-inspector-navigation';
  const search=document.createElement('input');search.type='search';search.placeholder='Find a flame setting';search.setAttribute('aria-label','Find a flame setting');
  const {tabs,panels,tabButtons}=createFlameViewTabs(document,'flame',id=>{activeView=id;syncVisibility();});
  navigation.append(search,tabs);sharedHost.insertBefore(navigation,sharedHost.querySelector('.flame-domain-controls'));
  const sections=[],rows=[];
  let activeView='look',searching=false;
  const empty=document.createElement('p');empty.className='flame-inspector-empty';empty.textContent='No matching settings';empty.hidden=true;
  for(const panel of panels.values())sharedHost.append(panel);
  sharedHost.append(empty);
  const basin = document.createElement('details'); basin.id='flame-basin-browser';basin.className='flame-inspector-section';
  basin.open=false;
  basin.innerHTML='<summary>Basins</summary><p id="flame-basin-current" class="flame-scope"></p><label for="flame-basin-label">Basin name</label><input id="flame-basin-label" type="text" placeholder="New basin name" autocomplete="off"><button type="button" class="btn" id="flame-basin-save">Save basin</button><input id="flame-basin-search" type="search" placeholder="Find a basin" aria-label="Find a basin"><select id="flame-basin-select" aria-label="Fire basin"></select><div class="flame-basin-actions"><button type="button" class="btn" id="flame-basin-apply">Apply</button><button type="button" class="btn" id="flame-basin-refresh">Refresh</button></div><p id="flame-basin-status" role="status" class="flame-scope"></p>';
  sharedHost.insertBefore(basin,navigation);
  const byId=id=>document.getElementById(id);
  let entries=[],retiredCount=0,retiredCombustionCount=0,librarySummary='',basinApplying=false,basinChoices=new Map();
  const status=message=>byId('flame-basin-status').textContent=message;
  const hiddenLabel=()=>!retiredCount?'':retiredCombustionCount===retiredCount?`${retiredCount} retired`:retiredCombustionCount===0?`${retiredCount} incompatible`:`${retiredCount} incompatible/retired`;
  function syncBasinChoice(announce=false) {
    const select=byId('flame-basin-select'),applyButton=byId('flame-basin-apply'),query=byId('flame-basin-search').value.trim();
    const chosen=basinChoices.get(select.value);
    applyButton.disabled=basinApplying||!chosen||chosen.blocked;
    applyButton.textContent=chosen?.preview?'Apply Reactant preview':'Apply';
    if(!announce||basinApplying)return;
    if(!chosen)status(query?'No matching basins.':librarySummary);
    else if(chosen.blocked)status(`${chosen.reason} Choose another basin or Reactant preview.`);
    else if(chosen.preview)status(retiredCount>0?`Built-in cheap Reactant preview (no saved basin selected; ${hiddenLabel()} hidden).`:'Built-in cheap Reactant preview (no saved basin selected).');
    else status(librarySummary);
  }
  function renderOptions() {
    const select=byId('flame-basin-select'), previous=select.value, query=byId('flame-basin-search').value.toLowerCase();
    select.replaceChildren();basinChoices=new Map();
    const savedRows=[],unavailableRows=[];
    for(const entry of entries) {
      const mode=entry.sceneFlame?.mode??'saved';
      if(mode==='preview')continue;
      if(!`${entry.label} ${entry.presetId}`.toLowerCase().includes(query))continue;
      const baseLabel=entry.reason?`${entry.label} | ${entry.reason==='held-label'?'held':'earlier'} | ${entry.presetId.slice(0,16)}`:entry.label;
      const blocked=mode==='unavailable';
      (blocked?unavailableRows:savedRows).push({presetId:entry.presetId,text:blocked?`${baseLabel} · Unavailable`:baseLabel,preview:false,blocked,reason:entry.sceneFlame?.reason||''});
    }
    const previewRow='reactant preview built-in @reactant-preview'.includes(query)?[{presetId:'@reactant-preview',text:'Reactant preview · Built-in',preview:true,blocked:false,reason:''}]:[];
    for(const row of [...savedRows,...previewRow,...unavailableRows]) {
      const option=document.createElement('option');option.value=row.presetId;option.textContent=row.text;select.append(option);
      if(!basinChoices.has(row.presetId))basinChoices.set(row.presetId,row);
    }
    if([...select.options].some(option=>option.value===previous))select.value=previous;
    syncBasinChoice(false);
  }
  byId('flame-basin-select').onchange=()=>syncBasinChoice(true);
  async function refresh() {
    try {
      const index=await listBasins(),all=[...index.entries,...(index.earlierVersions||[])],hidden=all.filter(entry=>entry.sceneFlame?.mode==='preview');
      retiredCount=hidden.length;
      retiredCombustionCount=hidden.filter(entry=>/retired combustion/i.test(entry.sceneFlame?.reason||'')).length;
      entries=all.filter(entry=>entry.sceneFlame?.mode!=='preview');
      librarySummary=`${entries.length} presets${retiredCount?` · ${hiddenLabel()} hidden`:''}${index.unavailableEntries?.length?` · ${index.unavailableEntries.length} unavailable`:''}`;
      renderOptions();
      syncBasinChoice(true);
    }
    catch(error){status(error.message);onError(error);}
  }
  byId('flame-basin-search').addEventListener('input',()=>{renderOptions();syncBasinChoice(true);});
  byId('flame-basin-refresh').onclick=refresh;
  byId('flame-basin-save').onclick=async()=>{
    const button=byId('flame-basin-save'),label=byId('flame-basin-label').value.trim();
    if(button.disabled)return;
    if(!label){status('Enter a basin name');byId('flame-basin-label').focus();return;}
    button.disabled=true;status('Saving basin...');
    try {
      const result=await saveBasin({label});
      await refresh();
      byId('flame-basin-search').value='';renderOptions();
      byId('flame-basin-select').value=result.effective.presetId;renderOptions();
      const outcome=describeVolumeSettingsSaveOutcome(result);
      status(`Saved ${result.effective.label}${outcome.text?` | ${outcome.text}`:''}`);
    } catch(error){status(error.message);onError(error);}
    finally{button.disabled=false;sync();}
  };
  byId('flame-basin-label').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();void byId('flame-basin-save').onclick();}});
  byId('flame-basin-apply').onclick=async()=>{
    const select=byId('flame-basin-select'),chosen=basinChoices.get(select.value);
    if(basinApplying||!chosen||chosen.blocked)return;
    basinApplying=true;
    const button=byId('flame-basin-apply');button.disabled=true;status(chosen.preview?'Loading Reactant preview…':'Loading basin…');
    try {
      const applied=await applyBasin(select.value,{expectPreview:chosen.preview});
      const usedPreview=chosen.preview||Boolean(applied?.source?.runtimeFallback);
      status(`${usedPreview?'Applied Reactant preview':'Applied'}${applied?.source?.sourceSizeRecovery==='clamped-to-valid-range'?' · emitter radius clamped to valid range':''} · Undo restores the previous settings`);
    }
    catch(error){status(error.message);onError(error);}
    finally{basinApplying=false;syncBasinChoice(false);sync();}
  };
  const gridInspector=gridTuning?createGridTuningInspector({document,host:panels.get('quality'),...gridTuning}):null;
  const gridControlIds=new Set(gridTuning?GRID_TUNING_FIELDS.map(f=>f[1]):[]);
  const aliases=[];
  const runtimeStatus=document.createElement('p');runtimeStatus.className='flame-scope';runtimeStatus.id='selected-flame-source-status';runtimeStatus.setAttribute('role','status');
  const pressureStatus=document.createElement('p');pressureStatus.className='flame-scope';pressureStatus.id='selected-pressure-resolution-status';pressureStatus.setAttribute('role','status');
  const worldStatus=document.createElement('p');worldStatus.className='flame-scope';worldStatus.id='selected-world-smoke-status';worldStatus.setAttribute('role','status');
  const overlayRow=document.createElement('label');overlayRow.className='slider-row';overlayRow.textContent='Field overlay';
  const overlay=document.createElement('select');overlay.id='selected-world-smoke-overlay';overlay.setAttribute('aria-label','Field overlay');
  for(const [value,label] of [['off','Off'],['bounds','Bounds'],['contributions','Fine / coarse contribution']]){const option=document.createElement('option');option.value=value;option.textContent=label;overlay.append(option);}
  overlay.onchange=()=>{try{setWorldOverlay(overlay.value);sync();}catch(error){onError(error);}};overlayRow.append(overlay);
  const overlayStatus=document.createElement('p');overlayStatus.className='flame-scope';overlayStatus.id='world-smoke-overlay-legend';
  const appearanceStatus=document.createElement('output');appearanceStatus.id='flame-material-status';appearanceStatus.className='flame-material-status';appearanceStatus.setAttribute('role','status');
  const sharedNotice=document.createElement('p');sharedNotice.className='flame-scope';sharedNotice.textContent=scopeDescription;host.append(sharedNotice);
  for(const group of [...FLAME_EMITTER_QUICK_GROUPS,...FLAME_PROPERTY_GROUPS]) {
    const section=document.createElement('details');section.open=!!group.open;section.className='flame-inspector-section';section.dataset.flameGroup=group.name;
    const title=document.createElement('summary');title.textContent=group.name;section.append(title);
    if(group.scope){const note=document.createElement('p');note.className='flame-scope';note.textContent=group.scope;section.append(note);}
    const sectionRows=[];
    for(const [id,label] of group.fields) {
      if(gridControlIds.has(id))continue;
      const source=byId(id);if(!source)throw Error(`Missing flame control ${id}`);
      const row=document.createElement('div');row.className='slider-row flame-property-row';row.dataset.flameControl=id;
      const grip=document.createElement('label');grip.className='slider-label';grip.textContent=label;
      const field=document.createElement(source.tagName==='SELECT'?'select':'input');
      if(source.tagName==='SELECT')for(const option of id==='emitter-assay-family'?authoredFlameShapeOptions(source.options):source.options)field.append(option.cloneNode(true));
      else {field.type=flamePropertyInputType(source);field.step='any';}
      field.className='transform-input';field.dataset.authoringAlias=id;field.id=`${group.quick?'emitter':'selected'}-${id}`;grip.htmlFor=field.id;
      if(source.dataset.volumeCommit==='confirm') {
        field.dataset.volumeCommit='confirm';
        const confirm=key=>source.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
        field.addEventListener('change',()=>confirm('Enter'));
        field.addEventListener('blur',()=>confirm('Enter'));
        field.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key==='Escape')confirm(event.key);});
      }
      field.setAttribute('aria-label',`Flame ${label}`);
      field.dataset.authoringDragStep=source.dataset.authoringDragStep||(source.step==='any'?'.01':source.step||'.01');
      function syncField(force=false) {
        const bounds=readControlBounds(id);
        if(bounds&&!readSourceControl(id))syncFlameRangeBounds(source,bounds);
        for(const key of ['min','max']) {
          const bound=bounds&&Object.hasOwn(bounds,key)?bounds[key]:source[key];
          field[key]=bound===null||bound===undefined||bound===''?'':String(flameControlDisplayValue(id,bound));
        }
        field.disabled=source.disabled;
        if(force!==true&&document.activeElement===field)return;
        const descriptor=readSourceControl(id),value=descriptor?(descriptor.rawValue??descriptor.value):source.type==='checkbox'?source.checked:source.value;
        if(field.type==='checkbox')field.checked=typeof value==='boolean'?value:Number(value)>=.5;else field.value=String(flameControlDisplayValue(id,value));
      }
      const eventName=source.tagName==='SELECT'||field.type==='checkbox'?'change':'input';
      field.addEventListener(eventName,()=>{
        if(id==='emitter-assay-family'&&!authoredFlameShapeOptions(source.options).some(option=>option.value===field.value)){syncField(true);onError(Error('Cluster bowl is not a placeable flame; use Workbench'));return;}
        if(id==='volume-immersed-radius'&&field.value.trim()&&Number(field.value)<0)field.value='0';
        if(field.type==='number'&&(!field.value.trim()||!field.validity.valid))return;
        const value=field.type==='checkbox'?(source.type==='checkbox'?field.checked:field.checked?1:0):source.tagName==='SELECT'?field.value:Number(flameControlSourceValue(id,field.value));
        try{if(writeSourceControl(id,value)){syncVisibility();return;}}catch(error){syncField(true);onError(error);return;}
        if(field.type==='checkbox'){if(source.type==='checkbox')source.checked=field.checked;else source.value=field.checked?'1':'0';}
        else writeValue(source,flameControlSourceValue(id,field.value));
        source.dispatchEvent(new Event(eventName,{bubbles:true}));
      });
      source.addEventListener('input',syncField);source.addEventListener('change',()=>{syncField();syncVisibility();});
      aliases.push(syncField);syncField();row.append(grip,field);section.append(row);
      const record={id,row,source,quick:!!group.quick,emission:group.scope==='emitter',searchText:`${group.name} ${label} ${id}`.toLowerCase()};
      rows.push(record);sectionRows.push(record);
      grip.title=volumeControlTooltip(id)||label;field.title=grip.title;
    }
    if(group.scope==='emitter')section.append(runtimeStatus);
    if(group.name==='Domain & simulation')section.append(pressureStatus);
    if(group.name==='World smoke'){
      section.append(worldStatus,overlayRow,overlayStatus);
      // The grid dialog owns the dimension controls; the diagnostic selector
      // remains a real row even when those dimension rows have moved away.
      const record={id:'selected-world-smoke-overlay',row:overlayRow,source:overlay,quick:false,emission:false,searchText:'world smoke field overlay bounds fine coarse contribution'};
      rows.push(record);sectionRows.push(record);
    }
    if(group.name==='Combustion')section.append(appearanceStatus);
    if(group.name==='Carriers & added forces')section.append(byId('volume-appearance-model-state'));
    if(group.name==='Ray marching')section.append(byId('volume-reconstruction-comparison'),byId('volume-reconstruction-status'),byId('volume-raymarch-status'),byId('volume-ray-step-stats'));
    (group.quick||group.scope==='emitter'?host:panels.get(group.view)).append(section);
    sections.push({section,group,rows:sectionRows,open:!!group.open});
  }
  const geometry=[...sharedHost.querySelectorAll(':scope > .flame-domain-controls,:scope > .flame-collision-controls')];
  for(const panel of geometry)panels.get('quality').append(panel);
  const mode=()=>({toneMapping:byId('volume-tone-mapping').value,intermediateMode:byId('volume-world-smoke-intermediate').value,
    physicsActive:readAppearanceRuntime()?.effective?.render===true,sceneLighting:readSceneLighting(),
    supportActive:byId('volume-boundary-sidecar-view').value!=='off'
      ||!['off','boundary_fire'].includes(byId('volume-reaction-live-view').value)
      ||(byId('volume-raymarch-mode').value==='numerical'&&Number(byId('volume-flame-priority').value)>0)});
  function syncVisibility(){
    const query=search.value.trim().toLowerCase(),isSearching=!!query,currentMode=mode();
    const status=flameAppearanceStatus(readAppearanceRuntime());
    appearanceStatus.hidden=status.state==='off';appearanceStatus.dataset.state=status.state;appearanceStatus.textContent=status.text;
    const law=readSourceControl('volume-emitter-source-law')?.value??byId('volume-emitter-source-law').value;
    if(isSearching&&!searching)for(const item of sections)item.open=item.section.open;
    for(const item of rows){
      const retired=item.source.closest('[data-volume-ui-retired],[data-volume-retired-control-state]');
      item.row.hidden=!!retired||!flamePropertyApplies(item.id,currentMode)||(item.emission&&!flameEmissionControlApplies(item.id,law))
        ||(!item.quick&&!item.emission&&isSearching&&!query.split(/\s+/).every(term=>item.searchText.includes(term)));
    }
    for(const item of sections){
      item.section.hidden=!item.rows.some(item=>!item.row.hidden);
      if(!item.group.quick&&item.group.scope!=='emitter'){
        if(isSearching)item.section.open=true;
        else if(searching)item.section.open=item.open;
      }
    }
    const gridMatches=!!gridInspector&&(!isSearching||/grid|dimension|material|velocity|pressure|fine|intermediate|world/.test(query));
    for(const [id,panel] of panels){
      panel.hidden=isSearching?!(id==='quality'&&gridMatches)&&!sections.some(item=>item.group.view===id&&!item.section.hidden):id!==activeView;
      const button=tabButtons.get(id);button.setAttribute('aria-selected',String(id===activeView));button.tabIndex=id===activeView?0:-1;
    }
    tabs.hidden=isSearching;basin.hidden=isSearching;
    geometry.forEach(panel=>panel.hidden=isSearching);
    empty.hidden=!isSearching||gridMatches||rows.some(item=>!item.quick&&!item.emission&&!item.row.hidden);
    if(gridInspector)gridInspector.root.hidden=!gridMatches;
    searching=isSearching;
  }
  search.addEventListener('input',syncVisibility);
  search.addEventListener('keydown',event=>{if(event.key==='Escape'){search.value='';syncVisibility();}});
  function sync(force=false) {
    aliases.forEach(sync=>sync(force));
    gridInspector?.sync();
    const world=readWorldRuntime();
    const overlayState=readWorldOverlay();overlay.value=overlayState.mode;overlayStatus.textContent=overlayState.summary;
    worldStatus.textContent=world?.effective==='one-way-world-field'?`${world.flowDims.join('×')} flow · ${world.materialDims.join('×')} material · world anchored · one-way · ${world.materialLaw} · ${world.collision==='empty-fallback'?'no collision mask':'GPU collisions (unverified occupancy)'}`:world?.reason?`Not running: ${world.reason}`:'World field off or awaiting simulation step';
    const pressure=readPressureRuntime();
    pressureStatus.textContent=!pressure?'Pressure choice awaiting simulation step'
      : pressure.dispatched?`${pressure.pressureDims.join('×')} pressure · ${pressure.transportDims.join('×')} velocity. Material and reaction use Fine material width.`
      : `Original pressure${pressure.reason?` · ${pressure.reason}`:''}`;
    const immersed=(readSourceControl('volume-emitter-source-law')?.value??byId('volume-emitter-source-law').value)==='immersed-source';
    syncVisibility();
    runtimeStatus.hidden=!immersed;
    if(immersed) {
      const source=readSourceRuntime();
      runtimeStatus.textContent=!source||source.requested?.sourceLaw!=='immersed-source'?'Source awaiting simulation step'
        : !source.effective.admitted ? `Supply off · ${source.effective.reason}`
        : source.effective.fluxEffectivePredicted===null?`Authored supply ${Number(source.effective.fluxNominal??source.effective.fluxRequested).toPrecision(3)} cells³/step · GPU total unmeasured`
        : `Gas supply ${Number(source.effective.fluxEffectivePredicted).toPrecision(3)} cells³/step${source.effective.clipPredicted?.cells?' · rate capped':''}${source.effective.masked?.cells?' · intersects scene geometry':''}`;
    }
    const source=readSource();byId('flame-basin-current').textContent=source?`${source.label || 'Loaded basin'}${source.modified?' · Modified':''}`:'Scene working settings';
  }
  void refresh();sync();
  return {sync,refresh,closeGrid(){gridInspector?.close();},dispose(){gridInspector?.dispose();}};
}
