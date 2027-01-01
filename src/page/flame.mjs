// Flame and fire code of the Kaminos page: whether a source sits inside the world field, the flame's domain pose,
// the report of invalid flame settings, the burner's field table and controls, and the checks on a burner graph and
// on a burner control-history entry. State that only flame code uses lives here; where index.html still assigns it,
// it calls the setter. The rest of the page's state comes from the stage.
import { volumePrototype, workingScene } from '../workbench-state/stage.mjs';
import { PROCEDURAL_MESH_TYPE, checkedProceduralMesh, PROCEDURAL_MESH_SOURCE } from '../scene-geometry.mjs';
import { GROUP_TYPE, checkedGroupPose } from '../scene-group.mjs';
import { checkedFireSourceRecord } from '../scene-fire-domain.mjs';
import { FLAME_EMITTER_TYPE, normalizeFlameDomainTranslation, normalizeFlameDomainScale, FLAME_EMITTER_ID, normalizeFlameEmitterPose } from '../scene-flame-emitter.mjs';
import { normalizeBurner, BURNER_DEFAULTS } from '../annular-burner.mjs';
import { setVolumeControlValue } from './volume.mjs';
import { volumeSceneReceipt } from '../volume-scene-ontology.mjs';
import { fireLightFieldRouteParams, makeSceneObjectId, setInfo } from './shared.mjs';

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
