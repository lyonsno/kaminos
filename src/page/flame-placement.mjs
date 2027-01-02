// Page-scoped flame placement instance, read-only live placement bindings, and
// settings-problem summary shared by src/page/volume.mjs, src/page/flame.mjs,
// src/workbench-host/volume.host.mjs, and index.html without circular imports
// or raw state setters.
import {
  acceptedFlameDomainPose,
  checkedFlameDomainPose,
  createSceneFlamePlacement,
  domainTransformForPose,
  flameDomainTopYFromDimensions,
} from '../scene-flame-placement.mjs';
import { volumeSceneReceipt } from '../volume-scene-ontology.mjs';

export { acceptedFlameDomainPose, checkedFlameDomainPose, domainTransformForPose };

export let flameEmitterPose;
export let flameDomainTranslation;
export let flameDomainScale;
export let flameDomainFollowSource;
export let flameDomainDraft;
export let flameEmitterInjectionSuspended;

export const flamePlacement = createSceneFlamePlacement({
  onStateChange(snapshot) {
    flameEmitterPose = snapshot.emitterPose;
    flameDomainTranslation = snapshot.domainTranslation;
    flameDomainScale = snapshot.domainScale;
    flameDomainFollowSource = snapshot.followSource;
    flameDomainDraft = snapshot.domainDraft;
    flameEmitterInjectionSuspended = snapshot.injectionSuspended;
  },
});

export function flameDomainTopY() {
  const dims = window.__kaminosVolumeGridPreview?.dimensions ?? window.__kaminosVolumeGridDimensions;
  return flameDomainTopYFromDimensions(dims);
}

// A problem named the way the panel shows it: the control's row label, or
// its id when it has none.
export function flameSettingsProblemLabel(problem) {
  // Only the label's own text: a help mark ("i") can sit inside it.
  const labelEl = document.getElementById(problem.id)?.closest?.('.slider-row')?.querySelector('.slider-label');
  const label = labelEl ? [...labelEl.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join('').trim() : '';
  return label || problem.id;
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
  const fallback = window.__kaminosVolumeSettingsPresetReceipt?.runtimeFallback;
  if (fallback?.warning) parts.push(fallback.warning);
  const sceneMigration = window.__kaminosVolumeSettingsPresetReceipt?.serverProjection?.sceneMigration
    || volumeSceneReceipt(document.getElementById('volume-scene')?.dataset.volumeSceneRequest);
  if (sceneMigration?.migrated) parts.push(sceneMigration.migrationNote);
  return { text: parts.join(' || '), warning: parts.length > 0 };
}
