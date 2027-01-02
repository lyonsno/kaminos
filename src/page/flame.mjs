// Flame and fire code of the Kaminos page: the emitter's pose and the flame's domain, whether a source sits inside the
// world field, the flame settings with their checks, clamps and report, the burner's field table and controls, and the
// checks on a burner graph and on a burner control-history entry. State that only flame code uses lives here; where
// index.html still assigns it, it calls the setter. The rest of the page's state comes from the stage.
import * as THREE from '../../lib/three.webgpu.js';
import { volumePrototype, workingScene } from '../workbench-state/stage.mjs';
import { PROCEDURAL_MESH_TYPE, checkedProceduralMesh, PROCEDURAL_MESH_SOURCE } from '../scene-geometry.mjs';
import { GROUP_TYPE, checkedGroupPose } from '../scene-group.mjs';
import { checkedFireSourceRecord } from '../scene-fire-domain.mjs';
import { FLAME_EMITTER_TYPE, normalizeFlameDomainTranslation, normalizeFlameDomainScale, FLAME_EMITTER_ID, normalizeFlameEmitterPose, defaultFlameEmitterPose, flamePoseToDomain, immersedControlsForFlamePose, immersedRadiusBounds, immersedRadiusClamp } from '../scene-flame-emitter.mjs';
import { normalizeBurner, BURNER_DEFAULTS, burnerSource } from '../annular-burner.mjs';
import { setVolumeControlValue, VOLUME_RETIRED_APERTURE_PATTERNS, activeVolumeSettingsPresetReceipt, readVolumeSettingsValues, showVolumeSettingsPresetStatus } from './volume.mjs';
import { volumeSceneReceipt, DEFAULT_VOLUME_SCENE } from '../volume-scene-ontology.mjs';
import { fireLightFieldRouteParams, makeSceneObjectId, setInfo } from './shared.mjs';
import { COMPOSITION_SCHEMA } from '../scene-authoring.mjs';
import { GRID_TUNING_FIELDS } from '../volume-grid-tuning.mjs';
import { flamePresetRadius } from '../flame-authoring.mjs';
import { opticalSteppingConfig } from '../volume-optical-native.mjs';
import { rayHistorySettings } from '../volume-history-allocation.mjs';
import { readAdaptiveMaterialControls } from '../volume-adaptive-material-controls.mjs';
import { readWorldCalibrationControls, resolveSimulationLevers, resolveWorldCalibration } from '../volume-world-calibration.mjs';

export function flameSourceInsideWorld(pose){
  const world=volumePrototype?.debugState?.().worldSmoke;
  if(world?.effective!=='one-way-world-field')return false;
  return pose.position.every((v,a)=>{const q=(v-world.anchor.translate[a])/world.anchor.scale;return q>=world.min[a]&&q<=world.max[a];});
}

export const burnerFields = [
  ['innerRadius', 'Inner radius', 'number', 0.005, 0, 0.85], ['outerRadius', 'Outer radius', 'number', 0.01, 0.01, 2],
  ['ringCount', 'Ring count', 'number', 1, 1, 96], ['grooveFraction', 'Groove fraction', 'number', 0.01, 0.01, 0.99],
  ['grooveDepth', 'Groove depth', 'number', 0.001, 0.001, 0.1], ['sectorCount', 'Sector count', 'number', 1, 1, 64],
  ['thickness', 'Bed thickness', 'number', 0.005, 0.005, 0.3], ['rimHeight', 'Rim height', 'number', 0.005, 0, 0.2],
  ['subdivisions', 'Subdivisions', 'number', 1, 3, 512], ['glow', 'Channel glow', 'number', 0.1, 0, 10],
  ['coolingSeconds', 'Cooling seconds', 'number', 0.1, 0, 10], ['bedColor', 'Refractory', 'color'],
  ['rimColor', 'Metal rim', 'color'], ['glowColor', 'Active channels', 'color'],
];

export function checkBurnerGraph(value) {
  const result=structuredClone(value),ids=new Set();
  result.domain=normalizeFlameDomainTranslation(result.domain);result.domainScale=normalizeFlameDomainScale(result.domainScale??1);if(result.domainFollowSource!==undefined&&typeof result.domainFollowSource!=='boolean')throw Error('Domain follow-source must be Boolean');
  if(!Array.isArray(result.objects)||!Array.isArray(result.groups))throw Error('Burner scene records are required');
  for(const record of result.objects){
    if(ids.has(record.id))throw Error('Duplicate burner object');ids.add(record.id);
    if(record.type===PROCEDURAL_MESH_TYPE)Object.assign(record,checkedProceduralMesh(record));
    else if(record.type===FLAME_EMITTER_TYPE)Object.assign(record,checkedFireSourceRecord(record));
    else throw Error('Unsupported burner object');
  }
  const sceneIds=new Set([...ids,...workingScene.objects.filter(entry=>![PROCEDURAL_MESH_TYPE,FLAME_EMITTER_TYPE].includes(entry.type)).map(entry=>entry.id)]);
  const assigned=new Set(),groupIds=new Set();
  for(const group of result.groups){
    if(!group.id||groupIds.has(group.id)||!Array.isArray(group.objectIds)||!group.objectIds.length)throw Error('Invalid scene group');groupIds.add(group.id);
    if(group.type===GROUP_TYPE)group.transform=checkedGroupPose(group.transform);
    for(const id of group.objectIds){if(!sceneIds.has(id)||assigned.has(id))throw Error('Invalid group membership');assigned.add(id);}
  }
  return result;
}

export function checkedBurnerControlHistoryState(value) {
  if (!Number.isFinite(value?.radius) || !Number.isFinite(value?.flow)) throw new Error('Flame radius and flow must be finite');
  for (const [key, inputId] of [['radius', 'volume-input-radius'], ['flow', 'volume-flow-rate']]) {
    const input = document.getElementById(inputId);
    if (value[key] < Number(input.min) || value[key] > Number(input.max)) throw new Error(`Flame ${key} is outside the active source range`);
  }
  return {
    bedId:value.bedId || null,
    recipe: normalizeBurner(value.recipe),
    radius: value.radius,
    flow: value.flow,
  };
}

export let burnerRecipe = null;
export function setBurnerRecipe(value) { burnerRecipe = value; }

export function primaryAuthoredFlameSource(){return workingScene.objects.find(record=>record.id===FLAME_EMITTER_ID)??workingScene.objects.find(record=>record.type===FLAME_EMITTER_TYPE)??null;}
export function projectAuthoredFlameSourceControls(entry=primaryAuthoredFlameSource()) {
  for(const [key,descriptor] of Object.entries(entry?.emission?.settings??{}))setVolumeControlValue(key,descriptor.rawValue??descriptor.value);
}

export function checkedFlameDomainPose(value) {
  const pose=normalizeFlameEmitterPose(value);
  if(pose.scale[0]===0)throw Error('Flame domain scale must be positive and finite');
  if(pose.rotation.some(value=>value!==0))throw Error('The simulation box stays aligned with world axes; use Move or uniform Scale');
  return pose;
}
export function domainTransformForPose(value) {
  const pose=checkedFlameDomainPose(value),scale=pose.scale[0];
  return {translation:[pose.position[0],pose.position[1]-scale,pose.position[2]],scale};
}

export function flameDomainTopY() {
  const dims = window.__kaminosVolumeGridPreview?.dimensions ?? window.__kaminosVolumeGridDimensions;
  return Array.isArray(dims) && dims.length === 3 && dims[0] > 0 ? -1 + 2 * dims[1] / dims[0] : 3;
}

// The flame controls the loaded page holds invalid values for; while any
// exists, every flame-control press is refused.
export function describeFlameSettingsProblems() {
  const problems = window.__kaminosFlameSettingsProblems || [];
  const clamps = window.__kaminosFlameSettingsClamps || [];
  const parts = [];
  if (problems.length) parts.push(`FLAME EDITS REFUSED: ${problems.length} invalid control${problems.length === 1 ? '' : 's'} (${problems.map(flameSettingsProblemLabel).join(', ')}); ${problems.map(problem => problem.message).join('; ')}`);
  if (clamps.length) parts.push(`Clamped to range: ${clamps.map(clamp => clamp.message).join('; ')}`);
  const basin = window.__kaminosFlameBasinClampReport;
  if (basin?.clamps?.length) parts.push(`Basin ${basin.label} was clamped to range: ${basin.clamps.map(clamp => clamp.message).join('; ')}`);
  const fallback=window.__kaminosVolumeSettingsPresetReceipt?.runtimeFallback;
  if(fallback?.warning)parts.push(fallback.warning);
  const sceneMigration = window.__kaminosVolumeSettingsPresetReceipt?.serverProjection?.sceneMigration
    || volumeSceneReceipt(document.getElementById('volume-scene')?.dataset.volumeSceneRequest);
  if (sceneMigration?.migrated) parts.push(sceneMigration.migrationNote);
  return { text: parts.join(' || '), warning: parts.length > 0 };
}

// Show the problems at the top of the Basins card and outline each invalid
// control where it sits, with the reason on hover.
export function showFlameSettingsProblems() {
  const problems = describeFlameSettingsProblems();
  for (const id of ['volume-flame-settings-problems', 'viewport-flame-settings-problems']) {
    const banner = document.getElementById(id);
    if (!banner) continue;
    banner.textContent = problems.text;
    banner.hidden = !problems.text;
  }
  for (const el of document.querySelectorAll('.volume-control-invalid')) {
    el.classList.remove('volume-control-invalid');
    if (Object.hasOwn(el.dataset, 'volumeInvalidPriorTitle')) {
      el.title = el.dataset.volumeInvalidPriorTitle;
      delete el.dataset.volumeInvalidPriorTitle;
    }
  }
  for (const problem of window.__kaminosFlameSettingsProblems || []) {
    const source = document.getElementById(problem.id);
    for (const el of [source, ...document.querySelectorAll(`[data-authoring-alias="${problem.id}"]`)]) {
      if (!el?.classList) continue;
      if (!el.classList.contains('volume-control-invalid')) el.dataset.volumeInvalidPriorTitle = el.title || '';
      el.classList.add('volume-control-invalid');
      el.title = problem.message;
    }
  }
}

// A problem named the way the panel shows it: the control's row label, or
// its id when it has none.
export function flameSettingsProblemLabel(problem) {
  // Only the label's own text: a help mark ("i") can sit inside it.
  const labelEl = document.getElementById(problem.id)?.closest?.('.slider-row')?.querySelector('.slider-label');
  const label = labelEl ? [...labelEl.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim() : '';
  return label || problem.id;
}

export function selectedBedEntry() { return workingScene.objects.find(entry=>entry.id===workingScene.activeObjectId&&entry.geometry?.kind==='annular')||workingScene.objects.find(entry=>entry.geometry?.kind==='annular'); }
export function selectedBedRecipe() { const entry=selectedBedEntry();return entry?{...entry.geometry.parameters,...entry.surface}:burnerRecipe; }

export function syncBurnerControls() {
  const working=selectedBedRecipe();
  const enabled = !!working && working.enabled !== false;
  document.getElementById('burner-enabled').checked = enabled;
  document.getElementById('burner-controls').hidden = !enabled;
  const recipe = working || BURNER_DEFAULTS;
  for (const [key, , type, step, min, max] of burnerFields) {
    document.getElementById(`burner-${key}`).value = recipe[key];
    if (type !== 'number') continue;
    const slider = document.getElementById(`burner-${key}-slider`);
    // Slider travel is a useful editing range, not a cap on numeric entry or loaded recipes.
    slider.min = Math.min(min, recipe[key]);
    slider.max = Math.max(max, recipe[key]);
    if (key === 'innerRadius') slider.max = Math.max(recipe[key], recipe.outerRadius - step);
    if (key === 'outerRadius') slider.min = Math.min(recipe[key], recipe.innerRadius + step);
    if (key === 'grooveDepth') slider.max = Math.max(recipe[key], recipe.thickness - step);
    if (key === 'thickness') slider.min = Math.min(recipe[key], recipe.grooveDepth + step);
    if (key === 'sectorCount') slider.max = Math.min(Number(slider.max), Math.floor(recipe.subdivisions / 2));
    if (key === 'subdivisions') slider.min = Math.max(min, recipe.sectorCount * 2);
    slider.value = recipe[key];
  }
}

export function readBurnerControlHistoryState() {
  return {
    bedId:selectedBedEntry()?.id || null,
    recipe: selectedBedRecipe() == null ? null : structuredClone(selectedBedRecipe()),
    radius: Number(document.getElementById('volume-input-radius').value),
    flow: Number(document.getElementById('volume-flow-rate').value),
  };
}

export function isFireLightFieldTimingRoute(params = fireLightFieldRouteParams()) {
  return params.get('volume_light_field_timing') === '1';
}

// A refused flame press, shown above the volume canvas where the operator is
// looking (the info bar paints under it).
export function showFlameEditRefused(error) {
  const message = `Flame edit refused: ${error.message}`;
  setInfo(message);
  const banner = document.getElementById('viewport-flame-settings-problems');
  if (banner) {
    banner.textContent = message;
    banner.hidden = false;
  }
  // Some refusals pass (a replay in progress); fall back to the load state.
  clearTimeout(showFlameEditRefused.timer);
  showFlameEditRefused.timer = setTimeout(showFlameSettingsProblems, 4000);
}

export function newBedRecord(recipe,pose) {
  return checkedProceduralMesh({id:makeSceneObjectId('mesh'),type:PROCEDURAL_MESH_TYPE,source:PROCEDURAL_MESH_SOURCE,fileName:'Annular bed',label:'Annular mesh',
    createdAt:new Date().toISOString(),transform:checkedGroupPose(pose),geometry:{kind:'annular',parameters:normalizeBurner(recipe)},surface:{fieldBinding:'flame-field'}});
}

export let flameEmitterPose = defaultFlameEmitterPose();
export let flameDomainTranslation = [0, 0, 0];
export let flameDomainScale = 1, flameDomainFollowSource = true;

export function setFlameDomainFollowSource(value){flameDomainFollowSource=value;}

// Run the flame settings edit check on the loaded page once every control is
// set, so invalid controls show at load instead of as sliders that ignore the
// mouse.
export function recordFlameSettingsProblems() {
  try {
    const state = flameSettingsState();
    window.__kaminosFlameSettingsProblems = Object.freeze(flameSettingsStateProblems(state));
    window.__kaminosFlameSettingsClamps = Object.freeze(flameSettingsStateClamps(state));
  } catch (error) {
    window.__kaminosFlameSettingsProblems = Object.freeze([{ id: 'flame-settings', message: `flame settings check failed: ${error.message}` }]);
    window.__kaminosFlameSettingsClamps = Object.freeze([]);
  }
  if (window.__kaminosFlameSettingsClamps.length) console.warn('Flame settings clamped:', window.__kaminosFlameSettingsClamps);
  if (window.__kaminosFlameSettingsProblems.length) console.warn('Flame settings problems:', window.__kaminosFlameSettingsProblems);
  showVolumeSettingsPresetStatus();
  showFlameSettingsProblems();
  return window.__kaminosFlameSettingsProblems;
}

export function flameSettingsState(preset=readVolumeSettingsValues(),source=activeVolumeSettingsPresetReceipt,options={}) {
  if(options.sourceSize && !['preset','current'].includes(options.sourceSize))throw Error('Unknown preset source-size choice');
  const state=structuredClone({domControls:preset.domControls,rendererControls:preset.rendererControls,
    presentationControls:preset.presentationControls,
    sourcePose:flameEmitterPose});
  // The applied controls may be remapped below; the immutable source receipt
  // must remain separate even when its preset shares the input control graph.
  state.source=source ? structuredClone({presetId:source.presetId,label:source.label,preset:source.preset,...(source.runtimeFallback?{runtimeFallback:source.runtimeFallback}:{}),...(source.serverProjection?{serverProjection:source.serverProjection}:{}),...(source.sourceSizeRecovery?{sourceSizeRecovery:source.sourceSizeRecovery}:{})}) : null;
  for(const axis of ['domControls','rendererControls','presentationControls'])for(const d of Object.values(state[axis]??{}))
    if(d&&typeof d==='object'&&!Object.hasOwn(d,'value')&&Object.hasOwn(d,'rawValue'))
      d.value=d.type==='checkbox'?(d.rawValue===true||d.rawValue==='true'||d.rawValue==='1'):['range','number'].includes(d.type)?Number(d.rawValue):d.rawValue;
  state.volumeSceneRequested=source?.serverProjection?.sceneMigration?.requested
    ?? (arguments.length ? DEFAULT_VOLUME_SCENE : document.getElementById('volume-scene').dataset.volumeSceneRequest || DEFAULT_VOLUME_SCENE);
  // Applying a look preset keeps the source where the author put it. Its feed
  // coefficients are replaced; preset centre/aim are only startup defaults.
  if(arguments.length && state.domControls['volume-emitter-source-law']?.value==='immersed-source') {
    if(options.sourceSize==='current') {
      state.domControls['volume-immersed-radius']=structuredClone(readVolumeSettingsValues().domControls['volume-immersed-radius']);
      if(state.source)state.source.sourceSizeRecovery='current-emitter-size';
    } else if(preset.sourceRadiusSpace) {
      const radius=flamePresetRadius(preset,flamePoseToDomain(state.sourcePose,flameDomainTranslation,flameDomainScale).scale[0]);
      const d=state.domControls['volume-immersed-radius'];d.value=radius;d.rawValue=String(radius);
    }
    const pose=flamePoseToDomain(state.sourcePose,flameDomainTranslation,flameDomainScale);
    const descriptor=state.domControls['volume-immersed-radius'],radius=Number(descriptor.rawValue??descriptor.value);
    if(!Number.isFinite(radius))throw Error('Preset emitter radius must be finite');
    const bounds=immersedRadiusBounds(pose),held=Math.max(bounds.min,bounds.max===null?radius:Math.min(bounds.max,radius));
    if(held!==radius) {
      descriptor.value=held;descriptor.rawValue=String(held);
      if(state.source)state.source.sourceSizeRecovery='clamped-to-valid-range';
    }
    const mapped=immersedControlsForFlamePose({immersedRadius:held},pose,false);
    for(const [suffix,key] of [['centre-x','immersedCentreX'],['centre-y','immersedCentreY'],['centre-z','immersedCentreZ'],['yaw','immersedYaw'],['pitch','immersedPitch']]) {
      const id=`volume-immersed-${suffix}`;
      // Pose-derived doubles have not passed through a browser range input,
      // unlike saved basin values. Use the same DOM representation as runtime
      // readback without touching the live control or rounding any feed data.
      const range=document.getElementById(id).cloneNode();
      range.step='any';if(suffix.startsWith('centre-')){range.min=String(Math.min(Number(range.min),mapped[key]));range.max=String(Math.max(Number(range.max),mapped[key]));}range.value=String(mapped[key]);
      const descriptor=state.domControls[id];descriptor.value=Number(range.value);descriptor.rawValue=range.value;
    }
  }
  return state;
}

// Every reason the flame settings edit would be refused, in the order the
// check meets them. The edit session refuses a press on any flame control
// while one exists, so the loaded page lists them all (recordFlameSettingsProblems).
export function flameSettingsStateProblems(state) {
  const problems=[];
  const current=flameSettingsState();
  for(const axis of ['domControls','rendererControls','presentationControls']) {
    const wanted=state[axis];
    if(!wanted || Object.keys(wanted).sort().join()!==Object.keys(current[axis]).sort().join()){problems.push({id:axis,message:`Incomplete flame ${axis}`});continue;}
    for(const [id,descriptor] of Object.entries(wanted)) {
      const problem=message=>problems.push({id,message});
      if(!descriptor||typeof descriptor!=='object'){problem(`Invalid flame setting ${id}`);continue;}
      if(axis==='presentationControls') {if(!['on','off'].includes(descriptor.value))problem('Invalid smoke presentation');continue;}
      const source=document.getElementById(id),value=descriptor.rawValue??descriptor.value;
      if(!source){problem(`Missing flame setting ${id}`);continue;}
      if(source.tagName==='SELECT') {
        const retired=id==='volume-emitter-aperture-pattern'&&VOLUME_RETIRED_APERTURE_PATTERNS.includes(String(value));
        const gridNumber=GRID_TUNING_FIELDS.some(([,key])=>key===id)&&!['volume-world-smoke','volume-world-smoke-intermediate','volume-world-smoke-join'].includes(id)&&Number.isFinite(Number(value));
        if(!retired&&!gridNumber&&![...source.options].some(option=>option.value===String(value)))problem(`Unsupported ${id}: ${value}`);}
      else if(source.type==='checkbox') {if(typeof value!=='boolean'&&!['0','1','true','false'].includes(String(value)))problem(`Invalid ${id}`);}
      else if(['range','number'].includes(source.type)) {
        if(!Number.isFinite(Number(value))){problem(`Nonfinite ${id}`);continue;}
        // Out-of-range values are clamped, not refused: flameSettingsStateClamps.
      } else if(source.type==='color'&&!/^#[0-9a-f]{6}$/i.test(value))problem(`Invalid color ${id}`);
    }
  }
  if(state.domControls?.['volume-emitter-source-law']?.value==='immersed-source') {
    try {
      const radius=state.domControls['volume-immersed-radius'];
      immersedControlsForFlamePose({immersedRadius:Number(radius?.rawValue??radius?.value)},
        flamePoseToDomain(state.sourcePose||flameEmitterPose,flameDomainTranslation,flameDomainScale),false);
    } catch(error) {problems.push({id:'volume-immersed-radius',message:error.message});}
  }
  if(state.rendererControls?.['volume-optical-tolerance']) {
    try{opticalSteppingConfig({mode:state.rendererControls['volume-raymarch-mode'].value,
      tolerance:Number(state.rendererControls['volume-optical-tolerance'].rawValue??state.rendererControls['volume-optical-tolerance'].value)});}
    catch(error){problems.push({id:'volume-optical-tolerance',message:error.message});}
  }
  try{rayHistorySettings({
    influence:Number(state.rendererControls?.['volume-history-influence']?.rawValue??state.rendererControls?.['volume-history-influence']?.value??1),
    window:Number(state.rendererControls?.['volume-history-window']?.rawValue??state.rendererControls?.['volume-history-window']?.value??1)});}
  catch(error){problems.push({id:'volume-history-window',message:error.message});}
  return problems;
}

// Values outside a control's range, and an immersed radius below its positive
// numerical floor. Operator, 2026-10-18: an out-of-range basin value
// is not a reason to ban the basin; it is clamped where it is applied (range
// inputs clamp on write, the source clamps its radius) and the page says so.
export function flameSettingsStateClamps(state) {
  const clamps=[];
  for(const axis of ['domControls','rendererControls']) {
    for(const [id,descriptor] of Object.entries(state?.[axis]||{})) {
      if(!descriptor||typeof descriptor!=='object'||id==='volume-render-scale')continue;
      // An immersed source's radius is reported once, below, as the scaled aperture.
      if(id==='volume-immersed-radius')continue;
      const source=document.getElementById(id);
      if(!source||!['range','number'].includes(source.type))continue;
      const value=Number(descriptor.rawValue??descriptor.value);
      if(!Number.isFinite(value))continue;
      const min=source.min===''?-Infinity:Number(source.min),max=source.max===''?Infinity:Number(source.max);
      if(value<min||value>max)clamps.push({id,message:`${id} ${value} is outside ${source.min} to ${source.max}; clamped to ${value<min?source.min:source.max}`});
    }
  }
  if(state?.domControls?.['volume-emitter-source-law']?.value==='immersed-source') {
    const radius=state.domControls['volume-immersed-radius'];
    const clamp=immersedRadiusClamp({immersedRadius:Number(radius?.rawValue??radius?.value)},
      flamePoseToDomain(state.sourcePose||flameEmitterPose,flameDomainTranslation,flameDomainScale));
    if(clamp)clamps.push({id:'volume-immersed-radius',message:`scaled immersed source radius ${+clamp.requested.toFixed(4)} is below 0.02; clamped to ${clamp.applied}`});
  }
  return clamps;
}

// A copy of state with out-of-range values set to the nearest bound, in the
// control's own representation, so a basin is written already clamped and the
// readback after the write matches it. The radius control's bounds follow the
// source scale (syncFlameRangeBounds), so this clamps the scaled aperture too.
export function clampedFlameSettingsState(state) {
  const next=structuredClone(state);
  for(const axis of ['domControls','rendererControls']) {
    for(const [id,descriptor] of Object.entries(next?.[axis]||{})) {
      if(!descriptor||typeof descriptor!=='object'||id==='volume-render-scale')continue;
      const source=document.getElementById(id);
      if(!source||!['range','number'].includes(source.type))continue;
      const value=Number(descriptor.rawValue??descriptor.value);
      if(!Number.isFinite(value))continue;
      const bounds=id==='volume-immersed-radius'?immersedRadiusBounds(flamePoseToDomain(next.sourcePose||flameEmitterPose,flameDomainTranslation,flameDomainScale)):null;
      const min=bounds?bounds.min:source.min===''?-Infinity:Number(source.min),max=bounds?.max===null?Infinity:source.max===''?Infinity:Number(source.max);
      if(value>=min&&value<=max)continue;
      let raw=String(value<min?min:max);
      if(typeof source.cloneNode==='function'){const probe=source.cloneNode();probe.step='any';if(bounds)probe.min=String(min);probe.value=raw;raw=probe.value;}
      descriptor.value=Number(raw);if('rawValue' in descriptor||source.type==='range')descriptor.rawValue=raw;
    }
  }
  return next;
}

export function checkFlameSettingsState(state) {
  const cal=readWorldCalibrationControls(state.domControls);
  resolveWorldCalibration(cal);
  resolveSimulationLevers(cal);
  readAdaptiveMaterialControls(state.domControls);
  const problems=flameSettingsStateProblems(state);
  if(problems.length)throw Error(problems[0].message);
  if(state.sourcePose)normalizeFlameEmitterPose(state.sourcePose);
  return state;
}

export function checkFirstFlameFieldState(value) {
  if(!value||typeof value.sourcePresent!=='boolean'||!value.route||typeof value.route!=='object')throw Error('Invalid first flame field state');
  if(value.composition) {
    if(value.composition.schema!==COMPOSITION_SCHEMA||value.route.volume_light_field!=='1')throw Error('Flame composition route is incomplete');
    checkFlameSettingsState(value.settings);
  }
  return structuredClone(value);
}

export function bedPoseBelowSource() {
  const pose=structuredClone(flameEmitterPose),source=burnerSource(window.__kaminosVolumeEmitterReceipt);
  const axis=new THREE.Vector3(0,1,0).applyEuler(new THREE.Euler(...pose.rotation));
  pose.position=new THREE.Vector3(...pose.position).addScaledVector(axis,-(source?.axialHalfExtent||.01)-.003).toArray();
  return pose;
}

// For the page code that still assigns these.
export function setFlameEmitterPose(value) { flameEmitterPose = value; }
export function assignFlameDomainTranslation(value) { flameDomainTranslation = value; }
export function setFlameDomainScale(value) { flameDomainScale = value; }
