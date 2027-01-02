// Volume and pyro code of the Kaminos page: route values and their defaults, control-row layout, the readouts that
// paint the cockpit, reading and writing the cockpit's controls, listing, saving and promoting settings presets,
// recording and replaying basin drives, the hold on a control that rebuilds the fluid, and the bridge that draws the
// volume into the main renderer. State that only volume code uses lives here; where index.html still assigns it, it
// calls the setter. The rest of the page's state comes from the stage.
import * as THREE from '../../lib/three.webgpu.js';
import { PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS } from '../volume-physics-appearance.mjs';
import { resolveVolumeEmitterInletVelocity } from '../volume-emitter-basis.mjs';
import { REACTION_FRONT_EXTRACTOR_CONTROL_FIELDS, normalizeReactionFrontLiveView, normalizeBoundarySidecarSource, normalizeBoundarySidecarView, volumeAperturePatternValue as sharedVolumeAperturePatternValue, createInitialVolumeRuntimeRoute, readVolumeRuntimeControlValues } from '../volume-runtime-control-values.mjs';
import { camera, scene, volumePrototype, controls, vantageCaptureHeld, viewportDisplay } from '../workbench-state/stage.mjs';
import { opticalSteppingConfig } from '../volume-optical-native.mjs';
import { normalizeVolumeScene, DEFAULT_VOLUME_SCENE } from '../volume-scene-ontology.mjs';
import { GRID_TUNING_FIELDS } from '../volume-grid-tuning.mjs';
import { collectVolumeCockpitControlElements, syncVolumeCockpitControlVisibility, syncVolumeCockpitModeAvailability } from '../volume-cockpit-layout.mjs';
import { FINE_COVERAGE_FIELDS, readFineCoverageControls } from '../volume-fine-coverage-controls.mjs';
import { ADAPTIVE_MATERIAL_FIELDS, readAdaptiveMaterialControls } from '../volume-adaptive-material-controls.mjs';
import { createVolumePrimitiveFixture, setInfo, fireLightFieldRouteParams } from './shared.mjs';
import { CANONICAL_VOLUME_MACRO_PRESETS, TALL_PLUME_OPERATOR_PRESETS, VOLUME_SCENE_PRESETS } from '../volume-builtin-presets.mjs';
import { REGION_CONTROL_FIELDS } from '../volume-region-controls.mjs';
import { resolveConfinementConfig, resolvePressureSolverConfig, resolveTimeStepConfig, resolveTransportConfig } from '../volume-core.js';
import { fineGridPlan } from '../volume-fine-grid.mjs';
import { resolveGridHeight } from '../volume-grid-shape.mjs';
import { pressureResolutionPlan } from '../volume-pressure-resolution.mjs';
import { syncReconstructionFilterAvailability } from '../volume-reconstruction-pause.mjs';
import { describeFlameSettingsProblems, flameDomainScale, flameDomainTranslation, flameEmitterPose } from './flame-placement.mjs';
import { describeVolumeSettingsPartialSave, describeVolumeSettingsPresetAppliedDifferences, describeVolumeSettingsPresetProjection, describeVolumeSettingsSaveOutcome, validateVolumeSettingsPresetIndex, volumeSettingsPresetAppliedDifferences, volumeSettingsPresetLabelReuseBlock } from '../volume-settings-preset-contract.mjs';
import { flamePoseToDomain } from '../scene-flame-emitter.mjs';
import { flamePresetForLocalControls, portableFlamePreset } from '../flame-authoring.mjs';
import { parseVolumeBasinDriveSession, replayVolumeBasinDriveSession } from '../volume-basin-drive-session.mjs';

export const publishVolumeCockpitLayoutPhase = phase => {
  window.__kaminosVolumeCockpitLayoutReceipt = {
    identity: 'kaminos-volume-cockpit-layout-receipt-v0',
    status: 'initializing',
    phase,
    fallbackApplied: false,
  };
};

export const VOLUME_PRIMITIVE_SCHEMA = 'kaminos.volume-primitives.v0';

export function isKaminosVolumeSmokeRoute(params = new URLSearchParams(window.location.search)) {
  return params.get('kaminos_volume_smoke') === '1';
}

export const VOLUME_RAY_BUDGET_PRESETS = {
  draft: { raySteps: 48, adaptiveRays: 0.80, fire: 1.65, radiance: 1.80, absorption: 1.10 },
  live: { raySteps: 72, adaptiveRays: 0.65, fire: 1.50, radiance: 1.70, absorption: 0.95 },
  rich: { raySteps: 96, adaptiveRays: 0.45, fire: 1.40, radiance: 1.65, absorption: 0.85 },
  hero: { raySteps: 144, adaptiveRays: 0.30, fire: 1.35, radiance: 1.60, absorption: 0.80 },
};

export const PYRO_LOOK_FIELDS = [
  'pyroCarrierView',
];

// Bare kaminos_volume_smoke routes boot into this committed basin export
// (grid 64, cheap ray budget). The ruffles tall preset stays available by name.
export const DEFAULT_VOLUME_SMOKE_BASIN_URL = '/api/volume-settings-preset?runtime=1&id=%40reactant-preview';

export const CANONICAL_VOLUME_SOURCE_MODE_VALUES = {
  current: 0,
  passive_bottom: 1,
  forced_bottom: 2,
  buoyant_bottom: 3,
};
export const CANONICAL_VOLUME_RENDER_MODE_VALUES = {
  default: 0,
  smoke_only: 1,
};
export const CANONICAL_VOLUME_LEGACY_MOTION_REQUEST_VALUES = {
  animated: 0,
  frozen: 1,
};

export const CANONICAL_VOLUME_CONTENT_MODE_VALUES = {
  smoke: 0,
  fire: 1,
  fire_smoke: 2,
};

export function normalizeCanonicalVolumeSourceMode(value) {
  return Object.hasOwn(CANONICAL_VOLUME_SOURCE_MODE_VALUES, value) ? value : 'current';
}

export function normalizeCanonicalRenderMode(value) {
  return Object.hasOwn(CANONICAL_VOLUME_RENDER_MODE_VALUES, value) ? value : 'default';
}

export function normalizeCanonicalMotionMode(value) {
  return Object.hasOwn(CANONICAL_VOLUME_LEGACY_MOTION_REQUEST_VALUES, value) ? value : 'animated';
}

export function normalizeCanonicalContentMode(value) {
  return Object.hasOwn(CANONICAL_VOLUME_CONTENT_MODE_VALUES, value) ? value : 'smoke';
}

export function canonicalVolumeSourceDefaults(mode) {
  const normalized = normalizeCanonicalVolumeSourceMode(mode);
  if (normalized === 'passive_bottom') return { sourceY: -0.82, injection: 0.00, buoyancy: 0.00 };
  if (normalized === 'forced_bottom') return { sourceY: -0.82, injection: 1.00, buoyancy: 0.00 };
  if (normalized === 'buoyant_bottom') return { sourceY: -0.82, injection: 0.00, buoyancy: 1.00 };
  return { sourceY: -0.74, injection: 1.00, buoyancy: 1.00 };
}

export const DEFAULT_VOLUME_CAMERA_FRAME = {
  position: [1.18, 0.28, 2.05],
  target: [0, 0.02, 0],
};

export function normalizeVolumeLifecycleEffect(value) {
  const normalized = String(value || 'none').toLowerCase();
  return ['none', 'snuff'].includes(normalized) ? normalized : 'none';
}

export function defaultVolumePressureIterationsForScene(scene) {
  return 2;
}

export function volumePressureModeFromRoute(strategy, iterations) {
  if (String(strategy || '').toLowerCase() === 'spatial_tiers') return 'spatial-tiers';
  const count = Number(iterations);
  if (!Number.isFinite(count)) return 'auto';
  if (count <= 1) return 'global-p1';
  if (count === 3) return 'global-p3';
  if (count > 3) return 'routed-global';
  return 'global-p2';
}

export function normalizeVolumeHexColor(value, fallback = '#ffffff') {
  const raw = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(raw)) return `#${raw.toLowerCase()}`;
  return fallback;
}

// Set a saved value on a range input. The renderer clamps each control to its
// slider's range, so a value outside it loads at the limit and the readback
// reports the difference; an in-range value off the step grid switches the
// step to any rather than snapping, and is recorded.
export function applyVolumeRangeSavedValue(el, value) {
  if (!el || !Number.isFinite(value)) return;
  if(/^volume-immersed-centre-[xyz]$/.test(el.id)){el.min=String(Math.min(Number(el.min),value));el.max=String(Math.max(Number(el.max),value));}
  if(el.id==='volume-immersed-radius')el.max=String(Math.max(Number(el.max)||0,value));
  const min = el.min === '' ? -Infinity : Number(el.min);
  const max = el.max === '' ? Infinity : Number(el.max);
  const held = Math.min(max, Math.max(min, value));
  const step = Number(el.step);
  if (el.step !== 'any' && Number.isFinite(step) && step > 0) {
    const steps = (held - (Number.isFinite(min) ? min : 0)) / step;
    if (Math.abs(steps - Math.round(steps)) > 1e-9) {
      window.__kaminosVolumeControlStepsMadeContinuous?.push({ id: el.id, value: held, step: el.step });
      el.step = 'any';
    }
  }
  el.value = String(held);
}

export function formatVolumePresetControlValue(key, value) {
  if (/Color$/.test(key)) return normalizeVolumeHexColor(value);
  if (['raySteps', 'resolution', 'windAngle'].includes(key)) {
    return String(Math.round(value));
  }
  if (typeof value !== 'number') return value;
  const field = REACTION_FRONT_EXTRACTOR_CONTROL_FIELDS.find(candidate => candidate.key === key);
  if (key === 'volumeExposure' || field?.continuous) return String(value);
  return value.toFixed(field?.decimals ?? 2);
}

export function volumeControlRow(id) {
  return document.getElementById(id)?.closest('.slider-row') || null;
}

export function volumeControlCluster(id) {
  const row = volumeControlRow(id);
  if (!row) return [];
  const nodes = [row];
  const help = row.nextElementSibling;
  if (help?.classList?.contains('slider-help')) nodes.push(help);
  return nodes;
}

export function moveVolumeControlClusterBefore(id, beforeId) {
  const before = volumeControlRow(beforeId);
  const nodes = volumeControlCluster(id);
  if (!before || !nodes.length) return false;
  for (const node of nodes) before.parentNode.insertBefore(node, before);
  return true;
}

export function moveVolumeControlClusterAfter(id, afterId) {
  const afterNodes = volumeControlCluster(afterId);
  const nodes = volumeControlCluster(id);
  if (!afterNodes.length || !nodes.length) return false;
  const parent = afterNodes[afterNodes.length - 1].parentNode;
  let insertBefore = afterNodes[afterNodes.length - 1].nextSibling;
  for (const node of nodes) {
    parent.insertBefore(node, insertBefore);
  }
  return true;
}

export const PYRO_CARRIER_WORKBENCH_PINNED_IDS = [
  'volume-look-freeze',
];

export const FLOW_FIRST_PYRO_CONTROL_IDS = [
];

export const PYRO_RADIANCE_CONTROL_IDS = [
];

export const LEGACY_PYRO_CONTROL_IDS = [
];

export function moveVolumePyroFreezeIntoCarrierWorkbench() {
  for (const id of PYRO_CARRIER_WORKBENCH_PINNED_IDS) {
    moveVolumeControlClusterBefore(id, FLOW_FIRST_PYRO_CONTROL_IDS[0]);
  }
}

export function moveVolumePyroRadianceControlsBelowFlow() {
  let afterId = FLOW_FIRST_PYRO_CONTROL_IDS[FLOW_FIRST_PYRO_CONTROL_IDS.length - 1];
  for (const id of PYRO_RADIANCE_CONTROL_IDS) {
    if (moveVolumeControlClusterAfter(id, afterId)) afterId = id;
  }
}

export function moveVolumePyroLegacyControlsBelowRadiance() {
  let afterId = PYRO_RADIANCE_CONTROL_IDS[PYRO_RADIANCE_CONTROL_IDS.length - 1];
  for (const id of LEGACY_PYRO_CONTROL_IDS) {
    if (moveVolumeControlClusterAfter(id, afterId)) afterId = id;
  }
}

export function hideVolumeLegacyPyroSurfaceForTopologyBranch() {
  const legacyIds = new Set([
    ...PYRO_LOOK_FIELDS.map(volumeSceneControlId),
  ]);
  for (const id of legacyIds) {
    for (const node of volumeControlCluster(id)) node.style.display = 'none';
  }
  for (const id of ['volume-basin-warm-cap', 'volume-basin-bonfire-family']) {
    const element = document.getElementById(id);
    if (element) element.style.display = 'none';
  }
}

export function volumeSceneControlId(key) {
  const explicit = {
    volumeScene: 'volume-scene',
    raySteps: 'volume-steps',
    lookFreeze: 'volume-look-freeze'};
  if (explicit[key]) return explicit[key];
  return `volume-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;
}

export function clampVolumeControlValue(value, field) {
  return Math.max(field.min, Math.min(field.max, value));
}

export function volumeBasinPromotionStatus(message, failed = false) {
  const state = document.getElementById('volume-basin-promotion-state');
  if (!state) return;
  state.textContent = message;
  state.title = message;
  state.classList.toggle('missing', failed);
  state.classList.toggle('present', !failed);
}

export function volumeBasinDriveStatus(message, failed = false) {
  const state = document.getElementById('basin-drive-state');
  if (state) {
    state.textContent = message;
    state.title = message;
    state.classList.toggle('failed', failed);
  }
}

export function volumeBasinDriveDescriptorFingerprint(descriptor) {
  return JSON.stringify([
    descriptor?.requestedValue,
    descriptor?.effectiveValue,
    descriptor?.fallbackReason ?? null,
  ]);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function runVolumeBasinDriveCommand(command) {
  try {
    return Promise.resolve(command()).catch(error => {
      volumeBasinDriveStatus(`BASIN DRIVE COMMAND FAILED | ${error.message || error}`, true);
      console.error('Basin drive command failed:', error);
    });
  } catch (error) {
    volumeBasinDriveStatus(`BASIN DRIVE COMMAND FAILED | ${error.message || error}`, true);
    console.error('Basin drive command failed:', error);
    return Promise.resolve();
  }
}

export function syncReactionFrontExtractorLabels(controlsSnapshot) {
  const liveView = normalizeReactionFrontLiveView(controlsSnapshot.reactionLiveView);
  const liveViewLabel = document.getElementById('volume-reaction-live-view-val');
  if (liveViewLabel) liveViewLabel.textContent = liveView;
  const sidecarSource = normalizeBoundarySidecarSource(controlsSnapshot.boundarySidecarSource);
  const sidecarSourceLabel = document.getElementById('volume-boundary-sidecar-source-val');
  if (sidecarSourceLabel) sidecarSourceLabel.textContent = sidecarSource;
  const sidecarView = normalizeBoundarySidecarView(controlsSnapshot.boundarySidecarView);
  const sidecarViewLabel = document.getElementById('volume-boundary-sidecar-view-val');
  if (sidecarViewLabel) sidecarViewLabel.textContent = sidecarView;
  for (const field of REACTION_FRONT_EXTRACTOR_CONTROL_FIELDS) {
    const label = document.getElementById(`${field.id}-val`);
    const value = controlsSnapshot[field.key];
    if (!label || !Number.isFinite(value)) continue;
    label.textContent = value.toFixed(field.decimals);
  }
}

export function linkedVolumeEmitterInletVelocity() {
  return resolveVolumeEmitterInletVelocity({
    momentumLinked: true,
    sourceStrength: parseFloat(document.getElementById('volume-flow-rate').value),
    velocitySpeed: 0.22,
    transportSpeed: parseFloat(document.getElementById('volume-speed').value),
    inletVelocity: parseFloat(document.getElementById('volume-emitter-inlet-velocity').value),
  }).linkedInletVelocity;
}

export function formatVolumeWindDirection(value) {
  const degrees = Math.max(-180, Math.min(180, Math.round(Number(value) || 0)));
  return `${degrees > 0 ? '+' : ''}${degrees}°`;
}

export function volumeGridHeightRatioLabel(ratio) {
  return ratio === 2 ? '2× (saved basins)' : `${ratio}× width`;
}

export function holdVolumeRebuildControl(id) {
  if (!volumeRebuildPending.has(id)) volumeRebuildPending.set(id, volumeRebuildApplied.has(id) ? volumeRebuildApplied.get(id) : document.getElementById(id).value);
}
export function releaseVolumeRebuildControl(id) {
  volumeRebuildPending.delete(id);
}

export function paintVolumePyroDynamicAtlas(detail) {
  const canvas = document.getElementById('volume-pyro-dynamic-atlas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#070707';
  ctx.fillRect(0, 0, width, height);
  const cells = Array.isArray(detail?.atlasCells) ? detail.atlasCells : [];
  const cols = 8;
  const rows = 3;
  const gap = 2;
  const cellW = (width - gap * (cols + 1)) / cols;
  const cellH = (height - gap * (rows + 1)) / rows;
  for (let i = 0; i < cols * rows; i += 1) {
    const energy = Math.max(0, Math.min(1, Number(cells[i]) || 0));
    const x = gap + (i % cols) * (cellW + gap);
    const y = gap + Math.floor(i / cols) * (cellH + gap);
    const reset = detail?.resetGate || !detail?.enabled;
    const r = reset ? Math.round(18 + energy * 45) : Math.round(42 + energy * 205);
    const g = reset ? Math.round(30 + energy * 65) : Math.round(20 + energy * 118);
    const b = reset ? Math.round(42 + energy * 72) : Math.round(12 + energy * 35);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(x, y, cellW, cellH);
  }
  ctx.strokeStyle = detail?.resetGate ? '#355066' : '#905321';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
}

export function syncVolumePresentationControls(receipt = volumePrototype?.debugState?.()?.volumePresentationReceipt) {
  if (!receipt) return;
  for (const button of document.querySelectorAll('[data-volume-presentation-mode]')) {
    button.classList.toggle('active', button.dataset.volumePresentationMode === receipt.effectiveMode);
    button.setAttribute('aria-pressed', button.dataset.volumePresentationMode === receipt.effectiveMode ? 'true' : 'false');
  }
  document.getElementById('volume-presentation-requested').textContent = receipt.requestedMode;
  document.getElementById('volume-presentation-effective').textContent = receipt.fallbackReason
    ? `${receipt.effectiveMode} / ${receipt.fallbackReason}`
    : receipt.effectiveMode;
  const quality = receipt.effectiveRayQuality || {};
  document.getElementById('volume-presentation-ray-quality').textContent = `${quality.raySteps ?? '--'} steps / scale ${Number.isFinite(quality.renderScale) ? quality.renderScale.toFixed(2) : '--'}`;
  document.getElementById('volume-presentation-target').textContent = receipt.targetIdentity || 'missing-target-identity';
}

export function renderVolumeEmitterReceipt(receipt) {
  if (!receipt) return;
  if(receipt.requested.sourceLaw==='immersed-source') {
    const c=receipt.requested.immersedControls;
    document.getElementById('volume-emitter-requested').textContent=`immersed disc · centre ${[c.immersedCentreX,c.immersedCentreY,c.immersedCentreZ].map(v=>Number(v).toPrecision(3)).join(', ')} · speed ${Number(c.immersedSpeed).toPrecision(3)}`;
    document.getElementById('volume-emitter-effective').textContent=receipt.requested.sourceEnabled?'Configured · simulation admission below':'Source disabled';
    document.getElementById('volume-emitter-carrier').textContent='Immersed gas supply · analytic and floor injectors off';
    document.getElementById('volume-emitter-fallback').textContent='no';return;
  }
  const formatVolumeEmitterInletVelocity = value => Number(value).toFixed(4);
  const requestedMomentum = receipt.requested.momentumLinked
    ? `linked ${formatVolumeEmitterInletVelocity(receipt.effective.effectiveInletVelocity)}`
    : formatVolumeEmitterInletVelocity(receipt.requested.inletVelocity);
  const effectiveMomentum = receipt.effective.momentumLinked
    ? `linked ${formatVolumeEmitterInletVelocity(receipt.effective.effectiveInletVelocity)}`
    : formatVolumeEmitterInletVelocity(receipt.effective.effectiveInletVelocity);
  document.getElementById('volume-emitter-requested').textContent = `${receipt.requested.family} / ${receipt.requested.sourceLaw} / ${receipt.requested.inletProfile} / ${requestedMomentum}`;
  document.getElementById('volume-emitter-effective').textContent = `${receipt.effective.family} / ${receipt.effective.sourceLaw} / ${receipt.effective.inletProfile} / ${effectiveMomentum}`;
  document.getElementById('volume-emitter-carrier').textContent = `${receipt.effective.sourceMode} / ${receipt.effective.sourceCount} / ${receipt.effective.coordinateSpace}`;
  document.getElementById('volume-emitter-fallback').textContent = receipt.fallbackUsed ? 'yes' : 'no';
}

// Physics appearance: dim the controls that no longer reach the frame, and say
// what is in force (src/volume-physics-appearance.mjs owns the list).
export function syncPhysicsAppearanceCockpit(physics) {
  const active = physics?.effective?.render === true;
  for (const { id, reason } of PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS) {
    const row = document.getElementById(id)?.closest('.slider-row');
    if (!row) continue;
    row.classList.toggle('volume-physics-uncoupled', active);
    if (active) row.dataset.physicsUncoupled = reason === 'carriers-only' ? 'carriers only' : 'unused';
    else delete row.dataset.physicsUncoupled;
  }
  const label = document.getElementById('volume-physics-appearance-state');
  if (label) {
    label.textContent = !physics?.requested
      ? 'Physics appearance: off'
      : active
        ? `Physics appearance: on · ${physics.kelvinPerHeat.toFixed(0)} K per heat · soot burnout ${physics.effective.sootBurnout ? `${physics.sootBurnoutRate.toFixed(3)} above ${physics.sootBurnoutKelvin.toFixed(0)} K` : 'off'}`
        : `Physics appearance: NOT DRAWN (${physics.reason})${physics.effective.sootBurnout ? ' · soot burnout still runs' : ''}`;
  }
}

export const integralGuideCaptions={
 contours:'Red = integrated-light gradient; cyan = opacity gradient; white = both.',
 light:'White = stronger integrated-light gradient (normalized by 0.25).',
 opacity:'White = stronger opacity gradient (normalized by 0.1).',
 'image-rejection':'White = neighbor weight that Image contours would reject at the current radius/strength, even when Edge guide is Off. Depth-rejected neighbors excluded. Spatial amount is not included.',
 'depth-rejection':'Magenta = neighbor weight rejected by opaque scene-depth discontinuity. This is independent of Image contours.'
};

export function syncIntegralGuideControls(s){
 const value=volumePrototype.integralGuideDisplay(),available=s.integralReconstruction?.frames>0&&s.integralReconstruction.effective!=='off';
 const view=document.getElementById('integral-guide-view'),gain=document.getElementById('integral-guide-gain');
 view.disabled=false;gain.disabled=!available||value.view==='beauty';view.value=value.view;gain.value=String(value.gain);
 let label=document.getElementById('integral-guide-label');
 if(!label){label=document.createElement('div');label.id='integral-guide-label';document.getElementById('viewport').append(label);}
 label.hidden=value.view==='beauty';
 const toolbar=document.getElementById('authoring-viewport-tools');
 label.style.top=`${(toolbar?.getClientRects().length?toolbar.offsetTop+toolbar.offsetHeight:0)+12}px`;
 label.textContent=available?`Optical guide · ${integralGuideCaptions[value.view]??''} Display gain ${value.gain}×. ${s.integralEvaluation?.active?'Held input.':'Live input.'}`:`Requested guide unavailable · ${s.integralReconstruction?.reason??'waiting for a reconstructed draw'}. A previous image may remain until a fresh draw. Beauty is available in Guide inspection.`;
}

export function createVolumeMainRendererBridge() {
  const sourceTexture = new THREE.CanvasTexture(volumePrototype.canvasElement());
  sourceTexture.colorSpace = THREE.SRGBColorSpace;
  sourceTexture.generateMipmaps = false;
  sourceTexture.minFilter = THREE.LinearFilter;
  sourceTexture.magFilter = THREE.LinearFilter;

  const material = new THREE.MeshBasicMaterial({
    map: sourceTexture,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  mesh.name = 'volume-main-renderer-bridge-v0';
  mesh.renderOrder = 9000;
  mesh.visible = false;
  mesh.userData.kaminosVolumeBridge = {
    identity: 'volume-main-renderer-bridge-v0',
    source: 'native-webgpu-volume-canvas',
    composition: 'three-canvas-texture-additive-plane',
  };
  scene.add(mesh);

  const direction = new THREE.Vector3();
  return {
    identity: 'volume-main-renderer-bridge-v0',
    mesh,
    texture: sourceTexture,
    update() {
      const state = volumePrototype.debugState();
      const active = !!state.active;
      mesh.visible = active;
      if (!active) return false;
      sourceTexture.needsUpdate = true;
      const distance = Math.max(0.2, (camera.near || 0.1) * 2.5);
      camera.getWorldDirection(direction);
      mesh.position.copy(camera.position).addScaledVector(direction, distance);
      mesh.quaternion.copy(camera.quaternion);
      const height = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) * distance;
      mesh.scale.set(height * camera.aspect, height, 1);
      return true;
    },
    debugState() {
      return {
        identity: 'volume-main-renderer-bridge-v0',
        visible: mesh.visible,
        textureSource: volumePrototype?.canvasElement?.()?.id || null,
        meshName: mesh.name,
        renderOrder: mesh.renderOrder,
        composition: mesh.userData.kaminosVolumeBridge.composition,
      };
    },
    dispose() {
      scene.remove(mesh);
      sourceTexture.dispose();
      material.dispose();
      mesh.geometry.dispose();
    },
  };
}

export let volumePrimitives = [];
export function setVolumePrimitives(value) { volumePrimitives = value; }

export function cloneVolumePrimitive(primitive) {
  return JSON.parse(JSON.stringify(primitive));
}

export function getVolumePrimitiveState() {
  return {
    schema: VOLUME_PRIMITIVE_SCHEMA,
    primitives: volumePrimitives.map(cloneVolumePrimitive),
  };
}

export function clampVolumeValue(value, min, max) {
  return Math.max(min, Math.min(max, Number(value)));
}

export function normalizeVolumePressureTierControls(values = {}) {
  const lowerMax = clampVolumeValue(values.lowerMax ?? values.pressureTierLowerMax ?? 0.50, 0.10, 0.98);
  const rawHeroMax = clampVolumeValue(values.heroMax ?? values.pressureTierHeroMax ?? 0.22, 0.02, Math.min(0.98, lowerMax));
  const heroMinCeiling = Math.max(0, rawHeroMax - 0.01);
  const heroMin = clampVolumeValue(values.heroMin ?? values.pressureTierHeroMin ?? 0.05, 0, heroMinCeiling);
  const heroMax = clampVolumeValue(rawHeroMax, heroMin + 0.01, Math.min(0.98, lowerMax));
  return {
    lowerMax,
    heroMin,
    heroMax,
    overlay: clampVolumeValue(values.overlay ?? values.pressureTierOverlay ?? 0, 0, 1),
  };
}

export function normalizeVolumePressureMode(value) {
  const mode = String(value || 'auto').toLowerCase();
  return ['auto', 'spatial-tiers', 'global-p3', 'global-p2', 'global-p1', 'routed-global'].includes(mode) ? mode : 'auto';
}

export function effectivePressureModeLabel(mode, effectiveIterations) {
  switch (normalizeVolumePressureMode(mode)) {
    case 'spatial-tiers': return 'Tiered P3';
    case 'global-p3': return 'Full P3';
    case 'global-p2': return 'Full P2';
    case 'global-p1': return 'Full P1';
    case 'routed-global': return `Route P${effectiveIterations}`;
    default: return `Default P${effectiveIterations}`;
  }
}

export function readVolumeRenderScaleControlValue(document=globalThis.document) {
  const control=document.getElementById('volume-render-scale');
  const value=Number(control?.value);
  return Number.isFinite(value)?Math.max(.1,Math.min(1,value)):.3;
}

export function setVolumeRenderScaleControlValue(value) {
  const control=document.getElementById('volume-render-scale');if(!control)return;
  const requested=Number(value),effective=Number.isFinite(requested)?Math.max(.1,Math.min(1,requested)):.3;
  control.value=String(effective);
  control.dataset.effectiveValue=String(effective); // compatibility projection; value is authoritative.
  const label=document.getElementById('volume-render-scale-val');if(label)label.textContent=`${(effective*100).toFixed(1)}%`;
}

export function adoptVolumeRenderScaleSliderValue() {
  const control = document.getElementById('volume-render-scale');
  if (control) setVolumeRenderScaleControlValue(control.value);
}

// Aperture patterns a basin may request that the select no longer offers; the
// request is kept beside the shape fallback (see the route loader).
export const VOLUME_RETIRED_APERTURE_PATTERNS = ['concentric', 'spiral'];

// The aperture pattern the basin asks for: a kept retired request while the
// select still shows its shape fallback, otherwise the chosen pattern.
export function volumeAperturePatternValue(select) {
  return sharedVolumeAperturePatternValue({value:select.value,requestedValue:select.dataset.volumeRetiredPatternRequest});
}

export function setVolumeControlValue(id, value) {
  if(id==='volume-raymarch-mode')value=opticalSteppingConfig({mode:value}).mode;
  if (id === 'volume-scene') {
    const select = document.getElementById(id);
    if (!select) return;
    select.dataset.volumeSceneRequest = String(value);
    select.value = normalizeVolumeScene(value);
    return;
  }
  if (id === 'volume-render-scale') {
    setVolumeRenderScaleControlValue(value);
    return;
  }
  if (id === 'volume-emitter-aperture-pattern') {
    const select = document.getElementById(id);
    if (!select) return;
    if (VOLUME_RETIRED_APERTURE_PATTERNS.includes(String(value))) {
      select.value = 'shape';
      select.dataset.volumeRetiredPatternRequest = String(value);
    } else {
      select.value = String(value);
      delete select.dataset.volumeRetiredPatternRequest;
    }
    return;
  }
  const el = document.getElementById(id);
  if (!el) return;
  if(GRID_TUNING_FIELDS.some(([,key])=>key===id)&&el.tagName==='SELECT'&&Number.isFinite(Number(value))&&![...el.options].some(o=>o.value===String(value))){const option=document.createElement('option');option.value=String(value);option.textContent=String(value);el.append(option);}
  if(/^volume-immersed-centre-[xyz]$/.test(id)&&Number.isFinite(Number(value))){el.min=String(Math.min(Number(el.min),Number(value)));el.max=String(Math.max(Number(el.max),Number(value)));}
  if(id==='volume-immersed-radius'&&Number.isFinite(Number(value)))el.max=String(Math.max(Number(el.max)||0,Number(value)));
  if (el.type === 'checkbox') {
    el.checked = value === true || ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
    return;
  }
  el.value = String(value);
}

export function setVolumeColorControlValue(id, value, fallback) {
  setVolumeControlValue(id, normalizeVolumeHexColor(value, fallback));
}

export function formatVolumeBasinRouteValue(value) {
  return String(value ?? '');
}

export function volumeDomControlParamFromId(id) {
  return String(id || '').replaceAll('-', '_');
}

export function volumeDomControlParamFromElement(el) {
  return el.dataset.volumeSettingsParam || volumeDomControlParamFromId(el.id);
}

export function readVolumeDomControlValue(el) {
  if (!el) return null;
  if (el.id === 'volume-render-scale') return readVolumeRenderScaleControlValue();
  // A retired aperture pattern kept from a saved route is the basin's request
  // until the operator authors a pattern: saving (and the capture route) keeps
  // it rather than migrating the basin to the shape it falls back to.
  if (el.id === 'volume-emitter-aperture-pattern') return volumeAperturePatternValue(el);
  if (el.type === 'checkbox') return Boolean(el.checked);
  if (el.type === 'hidden' && el.value === '') return ''; // Optional automatic values differ from numeric zero.
  if (['color', 'text', 'url', 'search', 'password'].includes(el.type) || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return el.value;
  const numericValue = Number(el.value);
  return Number.isFinite(numericValue) ? numericValue : el.value;
}

export function readVolumeBasinDriveDirectControlValue(el) {
  if (el?.id === 'volume-render-scale') {
    const numericValue = Number(el.value);
    return Number.isFinite(numericValue) ? numericValue : el.value;
  }
  return readVolumeDomControlValue(el);
}

export function readVolumeSettingsControls(role = 'basin') {
  const controls = {};
  const fields = collectVolumeCockpitControlElements(document);
  for (const el of fields) {
    const settingsRole = el.dataset.volumeSettingsRole || 'basin';
    if (settingsRole !== role) continue;
    controls[el.id] = {
      id: el.id,
      param: volumeDomControlParamFromElement(el),
      tagName: el.tagName,
      type: el.type || el.tagName.toLowerCase(),
      value: readVolumeDomControlValue(el),
    };
  }
  return controls;
}

export function readFineCoverageSettings(){
  return readFineCoverageControls(Object.fromEntries(FINE_COVERAGE_FIELDS.map(f=>[f.id,{value:readVolumeDomControlValue(document.getElementById(f.id))}])));
}

export function readAdaptiveMaterialSettings(document=globalThis.document) {
  return readAdaptiveMaterialControls(Object.fromEntries(ADAPTIVE_MATERIAL_FIELDS.map(field=>{
    const el=document.getElementById(field.id);return [field.id,{value:readVolumeDomControlValue(el)}];
  })));
}
export function adaptiveMaterialRuntimeControls(document=globalThis.document) {
  const {enabled,options}=readAdaptiveMaterialSettings(document);return enabled?options:null;
}

export function readVolumeDomControls() {
  return readVolumeSettingsControls('basin');
}

export function readVolumeRendererControls() {
  return readVolumeSettingsControls('renderer');
}

export function readVolumeSettingsPresentationControls() {
  const value = readRaymarchSmokePresentationRequestedMode();
  const receipt = window.__kaminosRaymarchSmokePresentationReceipt
    || volumePrototype?.debugState?.()?.raymarchSmokePresentationReceipt;
  const receiptValue = receipt?.normalizedRequestedMode || receipt?.requestedMode;
  if (receiptValue !== undefined && !['on', 'off'].includes(receiptValue)) {
    throw new Error(`unsupported raymarch smoke presentation receipt: ${receiptValue}`);
  }
  if (receiptValue !== undefined && receiptValue !== value) {
    throw new Error(`raymarch-smoke-presentation-requested-state-mismatch:${value}/${receiptValue}`);
  }
  return {
    'raymarch-smoke-presentation': {
      id: 'raymarch-smoke-presentation',
      param: 'volume_raymarch_smoke',
      tagName: 'BUTTON',
      type: 'button-state',
      value,
    },
  };
}

export function buildVolumeAgentCaptureRoute(
  domControls = readVolumeDomControls(),
  rendererControls = readVolumeRendererControls(),
  presentationControls = readVolumeSettingsPresentationControls(),
) {
  const url = new URL(window.location.href);
  const sourceQualityReason = url.searchParams.get('volume_quality_reason') || 'agent-view-capture';
  url.search = '';
  url.searchParams.set('kaminos_volume_smoke', '1');
  for (const entry of [
    ...Object.values(domControls),
    ...Object.values(rendererControls),
    ...Object.values(presentationControls),
  ]) {
    if (!entry?.param) continue;
    if (entry.value === undefined || entry.value === null) continue;
    url.searchParams.set(entry.param, formatVolumeBasinRouteValue(entry.value));
  }
  url.searchParams.set('volume_quality_reason', sourceQualityReason);
  return url.toString();
}

// Live inspector/history reads need values, not serialization of a capture URL.
export function readVolumeSettingsValues() {
  return {domControls:readVolumeDomControls(), rendererControls:readVolumeRendererControls(),
    presentationControls:readVolumeSettingsPresentationControls()};
}

export function buildVolumeSettingsPreset() {
  const domControls = readVolumeDomControls();
  const rendererControls = readVolumeRendererControls();
  const presentationControls = readVolumeSettingsPresentationControls();
  return {
    identity: 'kaminos-volume-settings-preset-v2',
    kind: 'settings-preset',
    schemaIdentity: 'kaminos-volume-settings-preset-schema-v2',
    savedAt: new Date().toISOString(),
    route: buildVolumeAgentCaptureRoute(domControls, rendererControls, presentationControls),
    domControls,
    controlCount: Object.keys(domControls).length,
    rendererControls,
    rendererControlCount: Object.keys(rendererControls).length,
    presentationControls,
    presentationControlCount: Object.keys(presentationControls).length,
    stateExclusions: {
      fluidField: true,
      frontField: true,
      boundarySidecar: true,
      splatInstances: true,
      historyBuffers: true,
      pressureState: true,
      replayState: true,
    },
    note: 'Exact editable volume controls and explicit presentation state only; no simulation, camera, or replay state.',
  };
}

export let volumeSettingsPresetIndex = null;
export function setVolumeSettingsPresetIndex(value) { volumeSettingsPresetIndex = value; }

export function volumeSettingsPresetStatus(message, failed = false) {
  const state = document.getElementById('volume-settings-preset-state');
  if (!state) return;
  state.textContent = message;
  state.title = message;
  state.classList.toggle('missing', failed);
  state.classList.toggle('present', !failed);
}

export function captureVolumeBasinDriveDescriptors() {
  const descriptors = {};
  for (const [axis, controls] of [
    ['basin', readVolumeDomControls()],
    ['renderer', readVolumeRendererControls()],
    ['presentation', readVolumeSettingsPresentationControls()],
  ]) {
    for (const descriptor of Object.values(controls)) {
      const presentationReceipt = axis === 'presentation'
        ? (window.__kaminosRaymarchSmokePresentationReceipt || volumePrototype?.debugState?.()?.raymarchSmokePresentationReceipt)
        : null;
      descriptors[`${axis}:${descriptor.id}`] = {
        ...descriptor,
        axis,
        requestedValue: descriptor.value,
        effectiveValue: presentationReceipt?.effectiveMode ?? descriptor.value,
        fallbackReason: presentationReceipt?.fallbackReason ?? null,
      };
    }
  }
  return descriptors;
}

export function captureVolumeBasinDriveControlState() {
  const basinControls = readVolumeDomControls();
  const rendererControls = readVolumeRendererControls();
  const presentationControls = readVolumeSettingsPresentationControls();
  const values = controls => Object.fromEntries(
    Object.values(controls).map(descriptor => [descriptor.id, descriptor.value]),
  );
  return {
    schema: 'kaminos.volume.basin-drive-control-state.v0',
    basin: values(basinControls),
    renderer: values(rendererControls),
    presentation: values(presentationControls),
    effectivePresentation: {
      'raymarch-smoke-presentation': {
        effective: volumePrototype?.debugState?.()?.raymarchSmokePresentationReceipt?.effectiveMode || 'missing',
        fallbackReason: volumePrototype?.debugState?.()?.raymarchSmokePresentationReceipt?.fallbackReason ?? null,
      },
    },
    route: buildVolumeAgentCaptureRoute(basinControls, rendererControls, presentationControls),
  };
}

export function volumeBasinDriveTarget(event, descriptors) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return { descriptorKey: null, requested: null, targetId: 'unknown-target' };
  if (target.dataset.raymarchSmokePresentation) {
    return {
      descriptorKey: 'presentation:raymarch-smoke-presentation',
      requested: target.dataset.raymarchSmokePresentation,
      targetId: 'raymarch-smoke-presentation',
    };
  }
  const descriptorKey = Object.keys(descriptors).find(key => descriptors[key].id === target.id) || null;
  return {
    descriptorKey,
    requested: descriptorKey ? readVolumeBasinDriveDirectControlValue(target) : null,
    targetId: target.id || target.dataset.volumeBudgetPreset || target.tagName.toLowerCase(),
  };
}

export async function applyVolumeBasinDriveControlEvent(event) {
  if (event.axis === 'presentation' && event.controlId === 'raymarch-smoke-presentation') {
    if (!volumePrototype?.setRaymarchSmokePresentationMode) throw new Error('live presentation setter is missing');
    const receipt = volumePrototype.setRaymarchSmokePresentationMode(event.requested);
    if (!receipt || receipt.fallbackReason || receipt.effectiveMode !== event.effective) {
      throw new Error(`presentation effective mismatch: requested ${event.requested}, effective ${receipt?.effectiveMode || 'missing'}`);
    }
    window.__kaminosRaymarchSmokePresentationReceipt = receipt;
    syncRaymarchSmokePresentationControls(receipt);
  } else {
    const element = document.getElementById(event.controlId);
    if (!element) throw new Error(`replay control is missing: ${event.controlId}`);
    setVolumeControlValue(event.controlId, event.requested);
    const recordedType = event.gesture?.eventType;
    const applicationType = event.gesture?.commandDriven || !['input', 'change'].includes(recordedType)
      ? 'input'
      : recordedType;
    element.dispatchEvent(new Event(applicationType, { bubbles: true }));
  }
  await Promise.resolve();
  const descriptor = captureVolumeBasinDriveDescriptors()[`${event.axis}:${event.controlId}`];
  if (!descriptor) throw new Error(`replay effective control is missing: ${event.axis}:${event.controlId}`);
  if (descriptor.fallbackReason) throw new Error(`replay control fallback: ${event.controlId} / ${descriptor.fallbackReason}`);
  return descriptor.effectiveValue;
}

export async function applyVolumeBasinDriveControlState(state) {
  if (state?.schema !== 'kaminos.volume.basin-drive-control-state.v0') {
    throw new Error(`unsupported basin drive control state: ${state?.schema}`);
  }
  for (const axis of ['basin', 'renderer']) {
    for (const [controlId, value] of Object.entries(state[axis] || {})) {
      const element = document.getElementById(controlId);
      if (!element) throw new Error(`replay initial ${axis} control is missing: ${controlId}`);
      setVolumeControlValue(controlId, value);
      element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    }
  }
  const smokeMode = state.presentation?.['raymarch-smoke-presentation'];
  if (smokeMode !== undefined) {
    if (!volumePrototype?.setRaymarchSmokePresentationMode) throw new Error('live presentation setter is missing');
    const receipt = volumePrototype.setRaymarchSmokePresentationMode(smokeMode);
    if (!receipt || receipt.fallbackReason || receipt.effectiveMode !== smokeMode) {
      throw new Error(`replay initial presentation mismatch: ${receipt?.effectiveMode || 'missing'}`);
    }
    window.__kaminosRaymarchSmokePresentationReceipt = receipt;
    syncRaymarchSmokePresentationControls(receipt);
  }
  await Promise.resolve();
  return captureVolumeBasinDriveControlState();
}

export function selectedVolumeSettingsPresetEntry() {
  const presetId = document.getElementById('settings-preset-select')?.value;
  // Every listed version opens, not only each label's current one.
  const entry = [...(volumeSettingsPresetIndex?.entries || []), ...(volumeSettingsPresetIndex?.earlierVersions || [])]
    .find(candidate => candidate.presetId === presetId);
  if (!entry) throw new Error('select a saved volume settings preset');
  return entry;
}

export function selectedVolumeSettingsPresetUrl() {
  const entry = selectedVolumeSettingsPresetEntry();
  return `/volume-settings-preset.html?preset=${encodeURIComponent(entry.presetId)}`;
}

// Controls that rebuild the fluid state apply on confirm (Noah 2026-10-12):
// while edited they only preview (the box bounds follow, and the Kaminos
// authoring side scales its box from the `kaminos-volume-grid-preview` event),
// and every sync reads the value the sim already uses (review GH-R3-02). Enter
// or leaving the field applies; Escape restores the applied value; a complete
// restore supersedes the pending edit (review GH-R4-01).
export const VOLUME_REBUILD_CONTROL_IDS = ['volume-grid-height-ratio'];
const volumeRebuildApplied = new Map();
export const volumeRebuildPending = new Map();
export function volumeRebuildControlValue(id) {
  if (volumeRebuildPending.has(id)) return volumeRebuildPending.get(id);
  const value = document.getElementById(id).value;
  volumeRebuildApplied.set(id, value);
  return value;
}
export function publishVolumeGridPreview(preview) {
  window.__kaminosVolumeGridPreview = preview;
  window.dispatchEvent(new CustomEvent('kaminos-volume-grid-preview', { detail: preview }));
}
export function supersedeVolumeRebuildHolds() {
  const hadPending = volumeRebuildPending.size > 0;
  volumeRebuildPending.clear();
  if (hadPending) publishVolumeGridPreview(null);
}

export function readRaymarchSmokePresentationRequestedMode() {
  const control = document.getElementById('raymarch-smoke-presentation-control');
  const value = control?.dataset.requestedMode;
  if (!['on', 'off'].includes(value)) {
    throw new Error(`unsupported raymarch smoke presentation state: ${value || 'missing'}`);
  }
  return value;
}

export function syncRaymarchSmokePresentationControls(receipt = volumePrototype?.debugState?.()?.raymarchSmokePresentationReceipt) {
  if (!receipt) return;
  const requestedMode = receipt.normalizedRequestedMode || receipt.requestedMode;
  if (!['on', 'off'].includes(requestedMode)) {
    throw new Error(`unsupported raymarch smoke presentation receipt: ${requestedMode || 'missing'}`);
  }
  document.getElementById('raymarch-smoke-presentation-control').dataset.requestedMode = requestedMode;
  for (const button of document.querySelectorAll('[data-raymarch-smoke-presentation]')) {
    const requested = button.dataset.raymarchSmokePresentation === requestedMode;
    button.classList.toggle('active', requested);
    button.setAttribute('aria-pressed', requested ? 'true' : 'false');
  }
  document.getElementById('volume-raymarch-smoke-effective').textContent = receipt.fallbackReason
    ? `${receipt.requestedMode} -> ${receipt.effectiveMode} / ${receipt.fallbackReason}`
    : `${receipt.requestedMode} -> ${receipt.effectiveMode}`;
  document.getElementById('volume-raymarch-smoke-target').textContent = receipt.targetIdentity || 'missing-target-identity';
}

export function normalizeVolumePrimitive(primitive) {
  const source = primitive && typeof primitive === 'object' ? primitive : {};
  const fixture = createVolumePrimitiveFixture();
  const transform = source.transform && typeof source.transform === 'object' ? source.transform : fixture.transform;
  const simulation = source.simulation && typeof source.simulation === 'object' ? source.simulation : fixture.simulation;
  return {
    ...fixture,
    ...source,
    id: String(source.id || fixture.id),
    kind: String(source.kind || fixture.kind),
    shape: String(source.shape || fixture.shape),
    transform: {
      position: Array.isArray(transform.position) ? transform.position.map(Number) : [...fixture.transform.position],
      rotation: Array.isArray(transform.rotation) ? transform.rotation.map(Number) : [...fixture.transform.rotation],
      scale: Array.isArray(transform.scale) ? transform.scale.map(Number) : [...fixture.transform.scale],
    },
    simulation: {
      ...fixture.simulation,
      ...simulation,
    },
  };
}

export async function captureVolumeReactionAtlas() {
  const canvas = document.getElementById('volume-reaction-atlas-canvas');
  const stateEl = document.getElementById('volume-reaction-atlas-state');
  if (!canvas || !volumePrototype?.sampleFrame) return null;
  try {
    if (stateEl) stateEl.textContent = 'capturing atlas...';
    const sample = await volumePrototype.sampleFrame();
    const atlas = sample?.simReadback?.reactionFrontAtlas;
    if (!sample?.ok || !atlas?.rgba || !atlas.width || !atlas.height) {
      const reason = sample?.reason || 'missing reactionFrontAtlas';
      if (stateEl) stateEl.textContent = `capture failed: ${reason}`;
      setInfo(`Reaction front atlas capture failed: ${reason}`);
      return null;
    }
    canvas.width = atlas.width;
    canvas.height = atlas.height;
    const ctx = canvas.getContext('2d');
    const imageData = new ImageData(new Uint8ClampedArray(atlas.rgba), atlas.width, atlas.height);
    ctx.putImageData(imageData, 0, 0);
    window.__kaminosVolumeReactionFrontAtlasLast = {
      capturedAt: new Date().toISOString(),
      sampleFrame: sample.frameCount,
      simStepCount: sample.simStepCount,
      effectiveRoute: sample.effectiveRoute,
      atlas,
    };
    if (stateEl) {
      const shellMax = atlas.stageStats?.shellCandidate?.max;
      stateEl.textContent = `captured frame ${sample.frameCount ?? '--'} / shell max ${Number.isFinite(shellMax) ? shellMax.toFixed(3) : '--'}`;
    }
    setInfo('Reaction front atlas captured from sampleFrame');
    return atlas;
  } catch (error) {
    if (stateEl) stateEl.textContent = `capture failed: ${error?.message || error}`;
    setInfo(`Reaction front atlas capture failed: ${error?.message || error}`);
    return null;
  }
}

export function frameVolumeCamera() {
  if (vantageCaptureHeld) { setInfo('The agent sub is taking a picture'); return; }
  const frame = DEFAULT_VOLUME_CAMERA_FRAME;
  camera.position.set(...frame.position);
  controls.target.set(...frame.target);
  camera.up.set(0, 1, 0);
  controls.update();
  window._kaminosDirty?.();
}

// The page creates the lock once, while its module loads, and hands it over on the next line.
let reconstructionControlLock;
export function receiveReconstructionControlLock(lock) { reconstructionControlLock = lock; }

export let {
  activeVolumeRayBudgetPreset,
  routedVolumeRayBudgetPreset,
  activeCanonicalVolumeMacroPreset,
  routedCanonicalSourceMode,
  routedCanonicalRenderMode,
  routedCanonicalMotionMode,
  routedCanonicalContentMode,
  routedCanonicalSourceY,
  routedCanonicalInjection,
  routedCanonicalBuoyancy,
  routedVolumeReactionFuelScale,
  routedVolumePressureIterations,
  routedVolumePressureStrategy,
  routedVolumePressureMode,
  routedVolumeSimProfile,
  routedVolumeLifecycleEffect,
  routedVolumeLifecycleT,
  routedVolumeQuenchVapor,
  routedVolumeRuntimeQuality,
  routedVolumeGpuPressure,
  routedVolumeQualityReason,
  routedBonfireAblationControls
}=createInitialVolumeRuntimeRoute();
export function setActiveVolumeRayBudgetPreset(value) { activeVolumeRayBudgetPreset = value; }
export function setRoutedVolumeRayBudgetPreset(value) { routedVolumeRayBudgetPreset = value; }
export function setActiveCanonicalVolumeMacroPreset(value) { activeCanonicalVolumeMacroPreset = value; }
export function setRoutedCanonicalSourceMode(value) { routedCanonicalSourceMode = value; }
export function setRoutedCanonicalRenderMode(value) { routedCanonicalRenderMode = value; }
export function setRoutedCanonicalMotionMode(value) { routedCanonicalMotionMode = value; }
export function setRoutedCanonicalContentMode(value) { routedCanonicalContentMode = value; }
export function setRoutedCanonicalSourceY(value) { routedCanonicalSourceY = value; }
export function setRoutedCanonicalInjection(value) { routedCanonicalInjection = value; }
export function setRoutedCanonicalBuoyancy(value) { routedCanonicalBuoyancy = value; }
export function setRoutedVolumeReactionFuelScale(value) { routedVolumeReactionFuelScale = value; }
export function setRoutedVolumePressureIterations(value) { routedVolumePressureIterations = value; }
export function setRoutedVolumePressureStrategy(value) { routedVolumePressureStrategy = value; }
export function setRoutedVolumePressureMode(value) { routedVolumePressureMode = value; }
export function setRoutedVolumeSimProfile(value) { routedVolumeSimProfile = value; }
export function setRoutedVolumeLifecycleEffect(value) { routedVolumeLifecycleEffect = value; }
export function setRoutedVolumeLifecycleT(value) { routedVolumeLifecycleT = value; }
export function setRoutedVolumeQuenchVapor(value) { routedVolumeQuenchVapor = value; }
export function setRoutedVolumeRuntimeQuality(value) { routedVolumeRuntimeQuality = value; }
export function setRoutedVolumeGpuPressure(value) { routedVolumeGpuPressure = value; }
export function setRoutedVolumeQualityReason(value) { routedVolumeQualityReason = value; }
export function setRoutedBonfireAblationControls(value) { routedBonfireAblationControls = value; }

export const DEFAULT_BONFIRE_ABLATION_CONTROLS={...routedBonfireAblationControls};

export function normalizeBonfireAblationControls(partial = {}) {
  const normalized = {};
  for (const [key, defaultValue] of Object.entries(DEFAULT_BONFIRE_ABLATION_CONTROLS)) {
    const max = key === 'bonfireInstabilityProbe' ? 1 : 1.5;
    const value = Number(partial[key]);
    normalized[key] = Number.isFinite(value) ? clampVolumeValue(value, 0, max) : defaultValue;
  }
  return normalized;
}

export function routeBonfireAblationControl(params, routeName, controlName) {
  const value = Number(params.get(routeName));
  return params.has(routeName) && Number.isFinite(value)
    ? value
    : DEFAULT_BONFIRE_ABLATION_CONTROLS[controlName];
}

export function volumePressureConfigForMode(mode, scene) {
  const defaultIterations = defaultVolumePressureIterationsForScene(scene);
  switch (normalizeVolumePressureMode(mode)) {
    case 'spatial-tiers':
      return { pressureMode: 'spatial-tiers', pressureStrategy: 'spatial_tiers', pressureIterations: 3, effectivePressureIterations: 3, pressureEffectiveLabel: 'Tiered P3' };
    case 'global-p3':
      return { pressureMode: 'global-p3', pressureStrategy: 'global', pressureIterations: 3, effectivePressureIterations: 3, pressureEffectiveLabel: 'Full P3' };
    case 'global-p2':
      return { pressureMode: 'global-p2', pressureStrategy: 'global', pressureIterations: 2, effectivePressureIterations: 2, pressureEffectiveLabel: 'Full P2' };
    case 'global-p1':
      return { pressureMode: 'global-p1', pressureStrategy: 'global', pressureIterations: 1, effectivePressureIterations: 1, pressureEffectiveLabel: 'Full P1' };
    case 'routed-global':
      {
        const effectiveIterations = routedVolumePressureIterations ?? defaultIterations;
        return {
          pressureMode: 'routed-global',
          pressureStrategy: 'global',
          pressureIterations: effectiveIterations,
          effectivePressureIterations: effectiveIterations,
          pressureEffectiveLabel: effectivePressureModeLabel('routed-global', effectiveIterations),
        };
      }
    default:
      {
        const effectiveIterations = routedVolumePressureIterations ?? defaultIterations;
        const effectiveStrategy = routedVolumePressureStrategy || 'global';
        return {
          pressureMode: 'auto',
          pressureStrategy: effectiveStrategy,
          pressureIterations: routedVolumePressureIterations,
          effectivePressureIterations: effectiveStrategy === 'spatial_tiers' ? 3 : effectiveIterations,
          pressureEffectiveLabel: effectivePressureModeLabel('auto', effectiveStrategy === 'spatial_tiers' ? 3 : effectiveIterations),
        };
      }
  }
}

export function applyVolumeScenePreset(scene, options = {}) {
  supersedeVolumeRebuildHolds();
  const normalizedScene = DEFAULT_VOLUME_SCENE;
  const preset = VOLUME_SCENE_PRESETS[normalizedScene];
  setVolumeControlValue('volume-scene', scene);
  for (const [key, value] of Object.entries(preset)) {
    if (key === 'label') continue;
    setVolumeControlValue(volumeSceneControlId(key), typeof value === 'number' ? value.toFixed(2) : value);
  }
  if (!options.keepBudgetPreset) {
    activeVolumeRayBudgetPreset = '';
    routedVolumeRayBudgetPreset = '';
  }
  activeCanonicalVolumeMacroPreset = '';
  return normalizedScene;
}

export function applyTallPlumeOperatorPreset(name, options = {}) {
  const preset = TALL_PLUME_OPERATOR_PRESETS[name];
  if (!preset) return false;
  applyVolumeScenePreset(preset.volumeScene || 'tall_plume', { keepBudgetPreset: true });
  for (const [key, value] of Object.entries(preset)) {
    if (key === 'label' || key === 'volumeScene') continue;
    setVolumeControlValue(volumeSceneControlId(key), formatVolumePresetControlValue(key, value));
  }
  if (!options.keepBudgetPreset) {
    activeVolumeRayBudgetPreset = '';
    routedVolumeRayBudgetPreset = '';
  }
  activeCanonicalVolumeMacroPreset = '';
  return true;
}

export const VOLUME_BASIN_ROUTE_FIELDS = [
  ['volumeScene', 'volume_scene'],
  ['artisticSwirl', 'volume_artistic_swirl'],
  ['phasedSway', 'volume_phased_sway'],
  ['swirlJostle', 'volume_swirl_jostle'],
  ['fineBreakupLocalization', 'volume_fine_breakup_localization'],
  ['commonGasTransport', 'volume_common_gas_transport'],
  ['density', 'volume_density'],
  ['curl', 'volume_curl'],
  ['microdetail', 'volume_microdetail'],
  ['interfaceShred', 'volume_interface_shred'],
  ['fireLicks', 'volume_fire_licks'],
  ['projection', 'volume_projection'],
  ['speed', 'volume_speed'],
  ['fireScale', 'volume_fire_scale'],
  ['plumeHeight', 'volume_plume_height'],
  ['windStrength', 'volume_wind_strength'],
  ['windAngle', 'volume_wind_angle'],
  ['windHeight', 'volume_wind_height'],
  ['inputRadius', 'volume_input_radius'],
  ['flowRate', 'volume_flow_rate'],
  ['shellInspectMode', 'volume_shell_inspect'],
  ['raySteps', 'volume_steps'],
  ['adaptiveRays', 'volume_adaptive_rays'],
  ['occupancySkip', 'volume_occupancy_skip'],
  ['occupancyThreshold', 'volume_occupancy_threshold'],
  ['renderScale', 'volume_render_scale'],
  ['resolution', 'volume_resolution'],
  ['flowDebug', 'volume_flow_debug'],
  ['toneMapping', 'volume_tone_mapping'],
  ['oracleActivityCue', 'volume_oracle_activity_cue'],
  ['oracleActivityDisplay', 'volume_oracle_activity_display'],
  ['oracleActivityCurlNoise', 'volume_oracle_activity_curl_noise'],
  ['oracleActivityVorticity', 'volume_oracle_activity_vorticity'],
  ['oracleActivityMaterial', 'volume_oracle_activity_material'],
  ['lookFreeze', 'volume_look_freeze'],
  ['pressureMode', 'volume_pressure_mode'],
  ['pressureSolver', 'volume_pressure_solver'],
  ['pressureResolution', 'volume_pressure_resolution'],
  ['worldSmoke', 'volume_world_smoke'], ['worldSmokeFlow', 'volume_world_smoke_flow'], ['worldSmokeMaterial', 'volume_world_smoke_material'], ['worldSmokeExtent', 'volume_world_smoke_extent'], ['worldSmokeTransition', 'volume_world_smoke_transition'], ['worldSmokeJoin', 'volume_world_smoke_join'],
  ['worldSmokeIntermediate', 'volume_world_smoke_intermediate'],
  ...REGION_CONTROL_FIELDS.map(field=>[field.key,field.param]),
  ['pressureSolverIterations', 'volume_pressure_solver_iterations'],
  ['advectionScheme', 'volume_advection_scheme'],
  ['confinement', 'volume_confinement'],
  ['timeStep', 'volume_time_step'],
  ['pressureTierOverlay', 'volume_pressure_tier_overlay'],
  ['pressureTierLowerMax', 'volume_pressure_tier_lower_max'],
  ['pressureTierHeroMin', 'volume_pressure_tier_hero_min'],
  ['pressureTierHeroMax', 'volume_pressure_tier_hero_max'],
  ['reactionLiveView', 'volume_reaction_live_view'],
  ['boundarySidecarSource', 'volume_boundary_sidecar_source'],
  ['boundarySidecarView', 'volume_boundary_sidecar_view'],
  ...REACTION_FRONT_EXTRACTOR_CONTROL_FIELDS.map(field => [field.key, field.param]),
];

export function applyVolumeControlsSnapshot(controlsSnapshot = {}) {
  for (const [key] of VOLUME_BASIN_ROUTE_FIELDS) {
    if (controlsSnapshot[key] === undefined || controlsSnapshot[key] === null) continue;
    setVolumeControlValue(volumeSceneControlId(key), formatVolumePresetControlValue(key, controlsSnapshot[key]));
  }
  if (controlsSnapshot.pressureMode) setVolumeControlValue('volume-pressure-mode', controlsSnapshot.pressureMode);
  activeCanonicalVolumeMacroPreset = '';
  activeVolumeRayBudgetPreset = '';
  routedVolumeRayBudgetPreset = '';
}

export function applyCanonicalVolumeMacroPreset(name) {
  const preset = CANONICAL_VOLUME_MACRO_PRESETS[name];
  if (!preset) return false;
  applyVolumeScenePreset(preset.volumeScene || 'canonical_plume', { keepBudgetPreset: true });
  for (const [key, value] of Object.entries(preset)) {
    if (key === 'label' || key === 'volumeScene' || key === 'sourceMode' || key === 'renderMode' || key === 'motionMode' || key === 'contentMode') continue;
    setVolumeControlValue(volumeSceneControlId(key), formatVolumePresetControlValue(key, value));
  }
  routedCanonicalSourceMode = normalizeCanonicalVolumeSourceMode(preset.sourceMode || routedCanonicalSourceMode);
  routedCanonicalRenderMode = normalizeCanonicalRenderMode(preset.renderMode || routedCanonicalRenderMode);
  routedCanonicalMotionMode = normalizeCanonicalMotionMode(preset.motionMode || routedCanonicalMotionMode);
  routedCanonicalContentMode = normalizeCanonicalContentMode(preset.contentMode || routedCanonicalContentMode);
  activeCanonicalVolumeMacroPreset = name;
  return true;
}

export function syncRayBudgetPresetButtons(){document.querySelectorAll('[data-volume-budget-preset]').forEach(btn=>btn.classList.toggle('active',btn.dataset.volumeBudgetPreset===activeVolumeRayBudgetPreset));}

export function syncRayBudgetGamutFromControls(){syncRayBudgetPresetButtons();}

export function applyRayBudgetPreset(name, options = {}) {
  const preset = VOLUME_RAY_BUDGET_PRESETS[name];
  if (!preset) return false;
  setVolumeControlValue('volume-steps', preset.raySteps);
  activeVolumeRayBudgetPreset = name;
  routedVolumeRayBudgetPreset = options.route ? name : '';
  return true;
}

export function readVolumeControls({quality=viewportDisplay.quality,document=globalThis.document,routeParams=null}={}) {
  return readVolumeRuntimeControlValues({quality,params:routeParams??new URLSearchParams(window.location.search),
    lightFieldParams:routeParams??fireLightFieldRouteParams(),adaptiveMaterial:adaptiveMaterialRuntimeControls(),
    readControl:id=>{const control=document.getElementById(id);if(!control)return undefined;
      return {value:id==='volume-emitter-aperture-pattern'?volumeAperturePatternValue(control):id==='volume-grid-height-ratio'&&document===globalThis.document?volumeRebuildControlValue(id):control.value,
        checked:control.checked,requestedValue:id==='volume-scene'?control.dataset.volumeSceneRequest:undefined};},
    route:{activeVolumeRayBudgetPreset,routedVolumeRayBudgetPreset,activeCanonicalVolumeMacroPreset,routedCanonicalSourceMode,routedCanonicalRenderMode,routedCanonicalMotionMode,routedCanonicalContentMode,routedCanonicalSourceY,routedCanonicalInjection,routedCanonicalBuoyancy,routedVolumeReactionFuelScale,routedVolumePressureIterations,routedVolumePressureStrategy,routedVolumePressureMode,routedVolumeSimProfile,routedVolumeLifecycleEffect,routedVolumeLifecycleT,routedVolumeQuenchVapor,routedVolumeRuntimeQuality,routedVolumeGpuPressure,routedVolumeQualityReason,routedBonfireAblationControls},
  });
}

export function updateVolumeControlLabels() {
  const c = readVolumeControls();
  document.getElementById('volume-optical-tolerance').disabled=c.raymarchMode!=='numerical';
  for(const id of ['volume-reconstruction-spatial', 'volume-reconstruction-radius', 'volume-reconstruction-window', 'volume-reconstruction-response', 'volume-reconstruction-edge'])document.getElementById(id).disabled=c.integralReconstruction==='off';
  for(const id of ['volume-history-influence','volume-history-window'])document.getElementById(id).disabled=c.raymarchMode!=='history';
  for(const id of ['volume-occupancy-skip','volume-occupancy-threshold'])document.getElementById(id).disabled=false;
  document.getElementById('volume-flame-priority').disabled=c.raymarchMode!=='numerical';
  document.getElementById('volume-ray-noise-animated').disabled=!c.rayStartNoise;
  document.getElementById('volume-quadrature-jitter').disabled=!c.rayStartNoise;
  document.getElementById('volume-ray-step-stats').hidden=!c.rayStepTelemetry;
  for(const id of ['volume-display-grid-scale','volume-display-alignment','volume-emission-interpolation','volume-smoke-interpolation','volume-emission-smoothing','volume-smoke-smoothing'])
    document.getElementById(id).disabled=c.displayReconstruction==='off';
  const kneeRow = document.getElementById('volume-physical-knee').closest('.slider-row');
  kneeRow.style.display = c.toneMapping === 'custom' ? '' : 'none';
  document.getElementById('volume-scene-val').textContent = 'Flame';
  document.getElementById('volume-artistic-swirl-val').textContent = c.artisticSwirl ? 'on' : 'off';
  document.getElementById('volume-phased-sway-val').textContent = c.phasedSway ? 'on' : 'off';
  {
    const transportConfig = resolveTransportConfig(c);
    document.getElementById('volume-common-gas-transport-val').textContent = transportConfig.effective.commonCharacteristic
      ? (c.commonGasTransport ? 'common gas' : 'common gas (MacCormack)')
      : 'legacy split';
  }
  document.getElementById('volume-density-val').textContent = c.density.toFixed(2);
  document.getElementById('volume-curl-val').textContent = c.curl.toFixed(2);
  document.getElementById('volume-interface-shred-val').textContent = c.interfaceShred.toFixed(2);
  document.getElementById('volume-projection-val').textContent = c.projection.toFixed(2);
  document.getElementById('volume-speed-val').textContent = c.speed.toFixed(2);
  document.getElementById('volume-steps-val').textContent = String(c.raySteps | 0);
  document.getElementById('volume-ray-start-noise-val').textContent = c.rayStartNoise ? 'on' : 'off';
  document.getElementById('volume-flame-priority-val').textContent = c.flamePriority.toFixed(2);
  document.getElementById('volume-occupancy-skip-val').textContent = c.occupancySkip.toFixed(2);
  document.getElementById('volume-plume-height-val').textContent = c.plumeHeight.toFixed(2);
  document.getElementById('volume-wind-strength-val').textContent = c.windStrength.toFixed(2);
  document.getElementById('volume-wind-angle-val').textContent = formatVolumeWindDirection(c.windAngle);
  document.getElementById('volume-wind-height-val').textContent = c.windHeight.toFixed(2);
  document.getElementById('volume-wind-model-val').textContent = c.windModel;
  document.getElementById('volume-wind-gust-val').textContent = c.windGust.toFixed(2);
  document.getElementById('volume-wind-gust-period-val').textContent = c.windGustPeriod.toFixed(1);
  document.getElementById('volume-wind-gust-veer-val').textContent = String(Math.round(c.windGustVeer));
  document.getElementById('volume-render-scale-val').textContent = `${(c.renderScale * 100).toFixed(1)}%`;

  document.getElementById('volume-input-radius-val').textContent = c.inputRadius.toFixed(2);
  document.getElementById('volume-flow-rate-val').textContent = c.flowRate.toFixed(2);
  document.getElementById('volume-emitter-family-val').textContent = document.getElementById('emitter-assay-family').value;
  document.getElementById('volume-emitter-source-law-val').textContent = c.emitterSourceLaw;
  document.getElementById('volume-emitter-source-depth-val').textContent = c.emitterSourceDepth.toFixed(3);
  document.getElementById('volume-emitter-inlet-profile-val').textContent = c.emitterInletProfile;
  document.getElementById('volume-emitter-momentum-linked-val').textContent = c.emitterMomentumLinked ? 'on' : 'off';
  document.getElementById('volume-emitter-inlet-velocity-val').textContent = c.emitterInletVelocity.toFixed(4);
  document.getElementById('volume-emitter-shear-width-val').textContent = c.emitterShearWidthCells.toFixed(1);
  document.getElementById('volume-emitter-edge-entrainment-val').textContent = c.emitterEdgeEntrainment.toFixed(2);
  document.getElementById('volume-emitter-fuel-fraction-val').textContent = c.emitterFuelFraction.toFixed(2);
  document.getElementById('volume-emitter-inlet-temperature-val').textContent = c.emitterInletTemperature.toFixed(2);
  document.getElementById('volume-emitter-aperture-pattern-val').textContent = VOLUME_RETIRED_APERTURE_PATTERNS.includes(c.emitterAperturePattern) ? `shape (${c.emitterAperturePattern} retired)` : c.emitterAperturePattern;
  document.getElementById('volume-emitter-aperture-count-val').textContent = String(Math.round(c.emitterApertureCount));
  document.getElementById('volume-emitter-aperture-ratio-val').textContent = c.emitterApertureRatio.toFixed(2);
  document.getElementById('volume-emitter-aperture-seed-val').textContent = String(Math.round(c.emitterApertureSeed));
  document.getElementById('volume-emitter-swirl-val').textContent = c.emitterSwirl.toFixed(2);
  document.getElementById('volume-heat-release-expansion-val').textContent = c.heatReleaseExpansion.toFixed(2);
  document.getElementById('volume-reaction-law-val').textContent = c.reactionLaw;
  document.getElementById('volume-reactant-mixing-time-val').textContent = c.reactantMixingTime.toFixed(1);
  document.getElementById('volume-reactant-cooling-time-val').textContent = c.reactantCoolingTime.toFixed(0);
  document.getElementById('volume-reactant-soot-yield-val').textContent = c.reactantSootYield.toFixed(2);
  document.getElementById('volume-appearance-model-val').textContent = c.appearanceModel;
  document.getElementById('volume-grid-height-ratio-val').textContent = volumeGridHeightRatioLabel(c.gridHeightRatio);
  document.getElementById('volume-velocity-staggering-val').textContent = c.velocityStaggering;
  document.getElementById('volume-immersed-centre-x-val').textContent = Number(c.immersedCentreX).toFixed(2);
  document.getElementById('volume-immersed-centre-y-val').textContent = Number(c.immersedCentreY).toFixed(2);
  document.getElementById('volume-immersed-centre-z-val').textContent = Number(c.immersedCentreZ).toFixed(2);
  document.getElementById('volume-immersed-yaw-val').textContent = Number(c.immersedYaw).toFixed(2);
  document.getElementById('volume-immersed-pitch-val').textContent = Number(c.immersedPitch).toFixed(2);
  document.getElementById('volume-immersed-radius-val').textContent = Number(c.immersedRadius).toFixed(3);
  document.getElementById('volume-immersed-thickness-val').textContent = Number(c.immersedThickness).toFixed(2);
  document.getElementById('volume-immersed-speed-val').textContent = Number(c.immersedSpeed).toFixed(3);
  document.getElementById('volume-immersed-fuel-val').textContent = Number(c.immersedFuel).toFixed(2);
  document.getElementById('volume-immersed-temperature-val').textContent = Number(c.immersedTemperature).toFixed(2);
  document.getElementById('volume-immersed-momentum-gain-val').textContent = Number(c.immersedMomentumGain).toFixed(2);
  document.getElementById('volume-immersed-cap-fraction-val').textContent = Number(c.immersedCapFraction).toFixed(2);
  document.getElementById('volume-immersed-back-wall-val').textContent = c.immersedBackWall >= 0.5 ? 'on' : 'off';
  document.getElementById('volume-emitter-line-weight-val').textContent = c.emitterLineWeight.toFixed(2);
  document.getElementById('volume-emitter-jet-jitter-val').textContent = c.emitterJetJitter.toFixed(2);
  document.getElementById('volume-emitter-inlet-turbulence-val').textContent = c.emitterInletTurbulence.toFixed(2);
  document.getElementById('volume-emitter-inlet-turbulence-scale-val').textContent = String(Math.round(c.emitterInletTurbulenceScale));
  document.getElementById('volume-emitter-puff-val').textContent = c.emitterPuff.toFixed(2);
  document.getElementById('volume-emitter-puff-period-val').textContent = c.emitterPuffPeriod.toFixed(1);
  document.getElementById('volume-fixed-source-dephase-val').textContent = c.fixedSourceDephase ? 'on' : 'off';
  document.getElementById('volume-physical-thermal-label').textContent = 'Glow gain';
  syncVolumeCockpitModeAvailability(document, c, volumePrototype?.debugState?.()?.physicalColor);
  document.getElementById('volume-resolution-val').textContent = `${c.resolution}×${c.resolution * 2}×${c.resolution}`;
  document.getElementById('volume-grid-overlay-val').textContent = c.gridOverlay.toFixed(2);
  document.getElementById('volume-flow-debug-val').textContent = c.flowDebug.toFixed(2);
  document.getElementById('volume-oracle-activity-cue-val').textContent = c.oracleActivityCue >= 0.5 ? 'on' : 'off';
  document.getElementById('volume-oracle-activity-display-val').textContent = c.oracleActivityDisplay.toFixed(2);
  document.getElementById('volume-oracle-activity-curl-noise-val').textContent = c.oracleActivityCurlNoise.toFixed(2);
  document.getElementById('volume-oracle-activity-vorticity-val').textContent = c.oracleActivityVorticity.toFixed(2);
  document.getElementById('volume-oracle-activity-material-val').textContent = c.oracleActivityMaterial.toFixed(2);
  document.getElementById('volume-look-freeze-val').textContent = c.lookFreeze >= 0.5 ? 'frozen' : 'live';
  syncReactionFrontExtractorLabels(c);
  const pressureMode = normalizeVolumePressureMode(c.pressureMode);
  if (pressureMode !== document.getElementById('volume-pressure-mode').value) setVolumeControlValue('volume-pressure-mode', pressureMode);
  document.getElementById('volume-pressure-mode-val').textContent = c.pressureEffectiveLabel || effectivePressureModeLabel(pressureMode, c.pressureIterations ?? defaultVolumePressureIterationsForScene(c.volumeScene));
  {
    const solverConfig = resolvePressureSolverConfig(c);
    try {
      const fine = fineGridPlan({materialDims:[c.resolution,resolveGridHeight(c,c.resolution).heightCells,c.resolution],velocity:c.fineVelocity,pressure:c.finePressure});
      const pressureResolution = pressureResolutionPlan({dims:fine.velocityDims,mode:c.pressureResolution,
        width:c.finePressure || (fine.materialPerVelocity>1?fine.velocityDims[0]:0),
        solver:solverConfig.effective.solver,inflow:c.emitterSourceLaw==='inflow-boundary'});
      document.getElementById('volume-pressure-resolution-val').textContent = pressureResolution.reason
        ? `unavailable (${pressureResolution.reason})` : pressureResolution.effective==='off' ? 'original'
        : `requested ${pressureResolution.pressureDims.join('×')} pressure · ${fine.velocityDims.join('×')} velocity · ${fine.materialDims.join('×')} material`;
    } catch (error) {
      document.getElementById('volume-pressure-resolution-val').textContent = `invalid dimensions: ${error.message}`;
    }
    const solver = String(c.pressureSolver || 'legacy');
    const sweeps = Math.round(Number(c.pressureSolverIterations) || 60);
    const gain = solverConfig.effective.projectionGain;
    const offReason = solverConfig.effective.disabledReason === 'pressure-iterations-zero' ? 'pressure iterations 0' : 'gain 0';
    const convergedName = solverConfig.effective.openTop ? 'converged, open top' : 'converged';
    document.getElementById('volume-pressure-solver-val').textContent = solverConfig.effective.solver === 'legacy'
      ? (solver === 'legacy'
        ? (solverConfig.effective.dispatch === 'disabled' ? `legacy · off (${offReason})` : 'legacy')
        : `legacy (${solverConfig.effective.reason || 'unknown solver'})`)
      : (solverConfig.effective.dispatch === 'disabled'
        ? `${convergedName} · off (${offReason})`
        : `${convergedName} · ${sweeps} sweeps · ${solverConfig.effective.projection === 'full' ? 'full projection' : `partial projection, gain ${gain.toFixed(2)}`}`);
    document.getElementById('volume-pressure-solver-iterations-val').textContent = solverConfig.effective.solver === 'legacy' ? `${sweeps} (converged only)` : String(sweeps);
    const transportConfig = resolveTransportConfig(c);
    const schemeName = { legacy: 'legacy', undamped: 'undamped', 'maccormack-velocity': 'MacCormack velocity', maccormack: 'MacCormack' }[transportConfig.effective.scheme] || transportConfig.effective.scheme;
    document.getElementById('volume-advection-scheme-val').textContent = transportConfig.effective.reason
      ? `legacy (${transportConfig.effective.reason})`
      : `${schemeName}${transportConfig.effective.scheme === 'legacy' ? '' : ` · bound ${transportConfig.effective.velocityBound.maxCells} cells`}`;
    const confinementConfig = resolveConfinementConfig(c);
    const confinementEffective = confinementConfig.effective;
    const confinementModeName = { 'curl-slider': 'Curl slider', calibrated: 'calibrated', off: 'off' }[confinementEffective.mode] || confinementEffective.mode;
    document.getElementById('volume-confinement-val').textContent = confinementEffective.mode === 'curl-slider'
      ? `Curl slider · ε ${confinementEffective.confinementAmount.toFixed(3)} · smoke/heat weighted${confinementEffective.reason ? ` (${confinementEffective.reason})` : ''}`
      : confinementEffective.mode === 'calibrated'
        ? `calibrated · ε ${confinementEffective.confinementAmount.toFixed(3)} for ${confinementEffective.calibration.scheme}${confinementEffective.calibration.source === 'override' ? ' (override)' : confinementEffective.calibration.measured ? '' : ' (inherited, unmeasured)'} · ${confinementEffective.calibration.status} · expansion ${confinementEffective.thermalExpansionAmount.toFixed(3)}`
        : `off · expansion ${confinementEffective.thermalExpansionAmount.toFixed(3)}`;
    document.getElementById('volume-curl-val').textContent = confinementConfig.effective.curlDrives
      ? c.curl.toFixed(2)
      : `${c.curl.toFixed(2)} · not driving confinement/expansion (${confinementModeName})`;
    const timeStepConfig = resolveTimeStepConfig(c);
    const timeStepEffective = timeStepConfig.effective;
    document.getElementById('volume-time-step-val').textContent = timeStepEffective.mode === 'uniform'
      ? `uniform · dt ×${timeStepEffective.dtScale.toFixed(2)} of Speed ${timeStepEffective.referenceSpeed} · backtrace ${timeStepEffective.backtraceScale.toFixed(2)} cells per unit velocity · emitter increments ×${timeStepEffective.incrementScale.toFixed(2)}`
      : `legacy · buoyancy and backtrace follow Speed ${timeStepEffective.dynamicsSpeed.toFixed(2)}; inlet, entrainment, expansion and confinement do not${timeStepEffective.reason ? ` (${timeStepEffective.reason})` : ''}`;
  }
  const pressureTierControls = normalizeVolumePressureTierControls(c);
  if (pressureTierControls.lowerMax !== c.pressureTierLowerMax) setVolumeControlValue('volume-pressure-tier-lower-max', pressureTierControls.lowerMax.toFixed(2));
  if (pressureTierControls.heroMin !== c.pressureTierHeroMin) setVolumeControlValue('volume-pressure-tier-hero-min', pressureTierControls.heroMin.toFixed(2));
  if (pressureTierControls.heroMax !== c.pressureTierHeroMax) setVolumeControlValue('volume-pressure-tier-hero-max', pressureTierControls.heroMax.toFixed(2));
  if (pressureTierControls.overlay !== c.pressureTierOverlay) setVolumeControlValue('volume-pressure-tier-overlay', pressureTierControls.overlay.toFixed(2));
  document.getElementById('volume-pressure-tier-overlay-val').textContent = pressureTierControls.overlay.toFixed(2);
  document.getElementById('volume-pressure-tier-lower-max-val').textContent = pressureTierControls.lowerMax.toFixed(2);
  document.getElementById('volume-pressure-tier-hero-min-val').textContent = pressureTierControls.heroMin.toFixed(2);
  document.getElementById('volume-pressure-tier-hero-max-val').textContent = pressureTierControls.heroMax.toFixed(2);
  document.getElementById('volume-canonical-spread-val').textContent = c.canonicalSpread.toFixed(2);
  document.getElementById('volume-canonical-centerline-val').textContent = c.canonicalCenterline.toFixed(2);
  document.getElementById('volume-canonical-body-balance-val').textContent = c.canonicalBodyBalance.toFixed(2);
  syncVolumeCockpitControlVisibility(document);
  syncRayBudgetGamutFromControls();
  const heldState=volumePrototype?.debugState?.();
  syncReconstructionFilterAvailability(document,heldState?.integralEvaluation?.active?heldState.integralEvaluation.view??c.integralReconstruction:c.integralReconstruction,c);
  reconstructionControlLock.sync(!!heldState?.integralEvaluation?.active);
}

// The page starts the cockpit's layout while it loads and hands over the promise on the next line.
let volumeCockpitLayoutReady;
export function receiveVolumeCockpitLayoutReady(ready) { volumeCockpitLayoutReady = ready; }

// The loaded basin's report: what was requested, what loaded, and anything the
// server changed to make it load on this branch.
export function activeVolumeSettingsPresetStatus() {
  const receipt = activeVolumeSettingsPresetReceipt;
  if (!receipt) return { text: '', warning: false };
  const projection = describeVolumeSettingsPresetProjection(receipt.serverProjection);
  const applied = describeVolumeSettingsPresetAppliedDifferences(activeVolumeSettingsPresetApplied);
  const continuous = window.__kaminosVolumeControlStepsMadeContinuous || [];
  return {
    text: `${receipt.label || receipt.presetId} | requested ${receipt.requestedPresetRef} | effective ${receipt.presetId} | ${receipt.schemaIdentity} | ${receipt.storePath}${projection.text ? ` | ${projection.text}` : ''}${applied.text ? ` | ${applied.text}` : ''}${continuous.length ? ` | ${continuous.length} slider${continuous.length === 1 ? '' : 's'} made continuous to hold saved precision: ${continuous.map(entry => entry.id).join(', ')}` : ''}`,
    warning: projection.warning || applied.warning,
  };
}

// The last preset-index summary, kept so every status update shows it
// alongside the loaded basin's report whichever of the two arrives last.
export let volumeSettingsPresetIndexSummary = null;

export function showVolumeSettingsPresetStatus() {
  const problems = describeFlameSettingsProblems();
  const active = activeVolumeSettingsPresetStatus();
  const summary = volumeSettingsPresetIndexSummary;
  volumeSettingsPresetStatus(
    [problems.text, active.text, summary?.text].filter(Boolean).join(' || '),
    problems.warning || active.warning || Boolean(summary?.warning),
  );
}

// Read the controls back once the route has set them all, so a basin whose
// values the page could not hold (clamped ranges, missing options, route
// fallbacks) says so instead of passing for the saved one.
export function recordVolumeSettingsPresetApplied() {
  activeVolumeSettingsPresetApplied = Object.freeze([]);
  if (activeVolumeSettingsPresetReceipt) {
    try {
      activeVolumeSettingsPresetApplied = volumeSettingsPresetAppliedDifferences(flamePresetForLocalControls(activeVolumeSettingsPresetReceipt.preset,flamePoseToDomain(flameEmitterPose,flameDomainTranslation,flameDomainScale).scale[0]), buildVolumeSettingsPreset());
    } catch (error) {
      console.error('Volume settings preset readback failed:', error);
    }
    showVolumeSettingsPresetStatus();
  }
  window.__kaminosVolumeSettingsPresetApplied = activeVolumeSettingsPresetApplied;
  return activeVolumeSettingsPresetApplied;
}

export async function refreshVolumeSettingsPresetList(selectedPresetId = null) {
  const select = document.getElementById('settings-preset-select');
  try {
    let index;
    while (true) {
      const requestEpoch = refreshVolumeSettingsPresetList.epoch || 0;
      if (!refreshVolumeSettingsPresetList.inFlight || refreshVolumeSettingsPresetList.inFlightEpoch !== requestEpoch) {
        const promise = (async () => {
          try {
            const response = await fetch('/api/volume-settings-presets', { cache: 'no-store' });
            const parsed = await response.json();
            if (!response.ok) throw new Error(parsed.error || `preset index failed: ${response.status}`);
            validateVolumeSettingsPresetIndex(parsed);
            return parsed;
          } finally {
            if (refreshVolumeSettingsPresetList.inFlight === promise) {
              refreshVolumeSettingsPresetList.inFlight = null;
            }
          }
        })();
        refreshVolumeSettingsPresetList.inFlight = promise;
        refreshVolumeSettingsPresetList.inFlightEpoch = requestEpoch;
      }
      try {
        index = await refreshVolumeSettingsPresetList.inFlight;
      } catch (error) {
        if ((refreshVolumeSettingsPresetList.epoch || 0) !== requestEpoch) {
          if (refreshVolumeSettingsPresetList.settledEpoch === (refreshVolumeSettingsPresetList.epoch || 0)) {
            return refreshVolumeSettingsPresetList.settledIndex;
          }
          continue;
        }
        throw error;
      }
      if ((refreshVolumeSettingsPresetList.epoch || 0) === requestEpoch) break;
      if (refreshVolumeSettingsPresetList.settledEpoch === (refreshVolumeSettingsPresetList.epoch || 0)) {
        return refreshVolumeSettingsPresetList.settledIndex;
      }
    }
    refreshVolumeSettingsPresetList.settledEpoch = refreshVolumeSettingsPresetList.epoch || 0;
    refreshVolumeSettingsPresetList.settledIndex = index;
    setVolumeSettingsPresetIndex(index);
    const unavailable = index.unavailableEntries || [];
    // Earlier versions of a label, and other stores' pointers for it, stay
    // selectable: a label follows its newest save without hiding the rest.
    const earlierVersions = index.earlierVersions || [];
    if (select) {
      const previous = selectedPresetId || activeVolumeSettingsPresetReceipt?.presetId || select.value;
      select.replaceChildren();
      if (!index.entries.length) {
        select.add(new Option(unavailable.length ? 'No compatible presets' : 'No saved presets', ''));
        select.value = '';
      } else {
        for (const entry of index.entries) {
          const projected = entry.carriedControls?.length || entry.unsupportedValuesDefaulted?.length;
          const option = new Option(`${entry.label} | ${entry.presetId.slice(0, 16)}${projected ? ' | from another branch' : ''}`, entry.presetId);
          option.title = `${entry.label} | alias ${entry.alias} | ${entry.presetId}${projected ? ` | ${describeVolumeSettingsPresetProjection({
            carriedControls: entry.carriedControls || [], unsupportedValuesDefaulted: entry.unsupportedValuesDefaulted || [],
          }).text}` : ''}`;
          select.add(option);
        }
        select.value = index.entries.some(entry => entry.presetId === previous) ? previous : index.entries[0].presetId;
      }
      for (const entry of earlierVersions) {
        const projected = entry.carriedControls?.length || entry.unsupportedValuesDefaulted?.length;
        const when = [String(entry.publishedAt || '').slice(0, 10), entry.source?.branch].filter(Boolean).join(' ');
        const kind = entry.reason === 'held-label' ? 'held' : 'earlier';
        const option = new Option(`${entry.label} | ${kind} ${when} | ${entry.presetId.slice(0, 16)}${projected ? ' | from another branch' : ''}`, entry.presetId);
        option.title = `${entry.label} | alias ${entry.alias} | ${entry.presetId} | ${entry.reason === 'other-store-label'
          ? 'another store points this label here; the library label is current'
          : entry.reason === 'held-label' ? 'the label did not follow this version' : 'earlier version of this label'}`;
        select.add(option);
        if (entry.presetId === previous) select.value = previous;
      }
      for (const entry of unavailable) {
        // A damaged artifact is not a version difference; say which it is.
        const option = new Option(`${entry.label} | ${entry.reason === 'invalid-artifact' ? 'unreadable artifact' : 'unavailable on this version'}`, entry.presetId);
        option.disabled = true;
        option.title = `${entry.label} | alias ${entry.alias} | ${entry.presetId} | ${entry.error}`;
        select.add(option);
      }
    }
    const unreadable = unavailable.filter(entry => entry.reason === 'invalid-artifact').length;
    const skewed = unavailable.length - unreadable;
    const invalidAliases = index.invalidAliases || [];
    const invalidHistoryRows = index.invalidHistoryRows || [];
    volumeSettingsPresetIndexSummary = {
      text: `${index.entries.length} presets${earlierVersions.length ? ` | ${earlierVersions.length} earlier version${earlierVersions.length === 1 ? '' : 's'}` : ''}${skewed ? ` | ${skewed} unavailable on this version` : ''}${unreadable ? ` | ${unreadable} unreadable` : ''}${invalidAliases.length ? ` | ${invalidAliases.length} malformed label${invalidAliases.length === 1 ? '' : 's'}` : ''}${invalidHistoryRows.length ? ` | ${invalidHistoryRows.length} malformed history row${invalidHistoryRows.length === 1 ? '' : 's'}` : ''} | ${index.controlCount} basin + ${index.rendererControlCount} renderer + ${index.presentationControlCount} presentation controls | ${index.storePath}`,
      warning: unavailable.length > 0 || invalidAliases.length > 0 || invalidHistoryRows.length > 0,
    };
    showVolumeSettingsPresetStatus();
    return index;
  } catch (error) {
    setVolumeSettingsPresetIndex(null);
    if (select) select.replaceChildren(new Option('Preset index failed', ''));
    volumeSettingsPresetStatus(`PRESET INDEX FAILED | ${error.message || error}`, true);
    throw error;
  }
}

export async function saveVolumeSettingsPreset({ preset: suppliedPreset, label: suppliedLabel, sceneSnapshot = false } = {}) {
  const labelInput = document.getElementById('settings-preset-label');
  const label = String(suppliedLabel ?? labelInput?.value ?? '').trim()
    || `Basin ${new Date().toISOString().replace(/[:.]/g, '-')}`;
  volumeSettingsPresetStatus(`saving ${label}...`);
  try {
    if (!sceneSnapshot) {
      const reuseBlock = volumeSettingsPresetLabelReuseBlock(activeVolumeSettingsPresetReceipt, label, activeVolumeSettingsPresetApplied);
      if (reuseBlock) throw new Error(reuseBlock);
    }
    await volumeCockpitLayoutReady;
    const rawPreset = suppliedPreset || buildVolumeSettingsPreset();
    const preset = sceneSnapshot || suppliedPreset ? rawPreset : portableFlamePreset(rawPreset,flamePoseToDomain(flameEmitterPose,flameDomainTranslation,flameDomainScale).scale[0]);
    const response = await fetch('/api/volume-settings-presets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label, preset, ...(sceneSnapshot ? {publishAlias:false} : {}) }),
    });
    const result = await response.json();
    refreshVolumeSettingsPresetList.epoch = (refreshVolumeSettingsPresetList.epoch || 0) + 1;
    refreshVolumeSettingsPresetList.inFlight = null;
    if (result.partial && result.sharedPublication?.published) {
      // The library took the basin but this server's store did not.
      try { await refreshVolumeSettingsPresetList(result.sharedPublication.presetId); } catch { /* the partial report stands */ }
      const partial = new Error(describeVolumeSettingsPartialSave(result));
      partial.partialSave = true;
      throw partial;
    }
    if (!response.ok || !result.ok) throw new Error(result.error || `preset save failed: ${response.status}`);
    if (result.identity !== 'kaminos-volume-settings-preset-write-receipt-v1'
      || result.effective?.schemaIdentity !== 'kaminos-volume-settings-preset-schema-v2'
      || Number(result.effective?.controlCount) !== preset.controlCount
      || Number(result.effective?.rendererControlCount) !== preset.rendererControlCount
      || Number(result.effective?.presentationControlCount) !== preset.presentationControlCount
      || (sceneSnapshot && (result.effective?.publishAlias !== false || result.effective?.alias !== null))) {
      throw new Error('preset write receipt identity or schema mismatch');
    }
    await refreshVolumeSettingsPresetList(result.effective.presetId);
    if (labelInput && !sceneSnapshot) labelInput.value = result.effective.label;
    const outcome = describeVolumeSettingsSaveOutcome(result);
    volumeSettingsPresetStatus(
      `${result.effective.label} | ${result.effective.presetId} | ${result.effective.controlCount} basin + ${result.effective.rendererControlCount} renderer + ${result.effective.presentationControlCount} presentation controls | ${result.effective.storePath}${outcome.text ? ` | ${outcome.text}` : ''}`,
      outcome.warning,
    );
    console.log(JSON.stringify(result, null, 2));
    setInfo(`Volume settings preset saved: ${result.effective.label}`);
    return result;
  } catch (error) {
    volumeSettingsPresetStatus(`${error.partialSave ? 'PRESET SAVE PARTIAL' : 'PRESET SAVE FAILED'} | ${error.message || error}`, true);
    setInfo(`Volume settings preset failed: ${error.message || error}`);
    throw error;
  }
}

export function buildVolumeBasinPromotionEffectiveState() {
  const debug = volumePrototype?.debugState?.() || {};
  const settingsPreset = buildVolumeSettingsPreset();
  const route = new URL(settingsPreset.route, window.location.href);
  const settingsPresetId = activeVolumeSettingsPresetReceipt?.presetId
    || debug.sourceSettingsPresetId
    || null;
  const settingsPresetAuthority = activeVolumeSettingsPresetReceipt?.sourcePresetAuthority
    || debug.sourceSettingsPresetAuthority
    || 'live-cockpit-effective-state-v0';
  return {
    schema: 'kaminos.volume.effective-basin-state.v0',
    capturedAt: new Date().toISOString(),
    simulator: {
      identity: debug.volumeSceneAuthority?.effective || debug.volumeScene || 'unknown',
      grid: debug.simGrid || null,
      simStepCount: debug.simStepCount ?? debug.frameCount ?? null,
      frameCount: debug.frameCount ?? null,
      routeIdentity: debug.routeIdentity || 'native-3d-compute-fluid-raymarch-v0',
    },
    renderer: {
      identity: debug.routeIdentity || 'native-3d-compute-fluid-raymarch-v0',
      backend: debug.backend || 'unknown',
      active: debug.active === true,
      fallbackReason: debug.error || null,
      renderScale: debug.controls?.renderScale ?? null,
      raySteps: debug.controls?.raySteps ?? null,
      adaptiveRays: debug.controls?.adaptiveRays ?? null,
    },
    presentation: {
      volumePresentation: debug.volumePresentationReceipt?.effectiveMode || debug.volumePresentationModeEffective || 'beauty',
      raymarchSmoke: debug.raymarchSmokePresentationReceipt?.effectiveMode || debug.raymarchSmokePresentationModeEffective || 'on',
    },
    source: {
      requestedSource: debug.requestedSource || null,
      effectiveSource: debug.effectiveSource || null,
      settingsPresetId,
    },
    initialization: {
      authority: settingsPresetAuthority,
      settingsPresetId,
      routeActivation: route.searchParams.get('kaminos_volume_smoke') || null,
    },
    route: {
      requestedPath: route.pathname || '/',
      effectivePath: route.pathname || '/',
      targetOrigin: window.location.origin,
      href: route.toString(),
    },
    backend: {
      requested: 'WebGPU',
      effective: debug.backend || 'unknown',
    },
    composition: {
      requested: 'ordinary-live-prototype',
      effective: 'ordinary-live-prototype',
      fallbackReason: null,
    },
    schemaIdentity: settingsPreset.schemaIdentity,
    controls: {
      basinControlCount: settingsPreset.controlCount,
      rendererControlCount: settingsPreset.rendererControlCount,
    },
  };
}

export async function exportBasinPromotionPackage() {
  const labelInput = document.getElementById('settings-preset-label');
  const handleInput = document.getElementById('basin-promotion-handle');
  const promotionRootInput = document.getElementById('basin-promotion-root');
  const label = String(labelInput?.value || handleInput?.value || '').trim()
    || `Basin ${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const handle = String(handleInput?.value || label).trim();
  const promotionRoot = String(promotionRootInput?.value || '').trim();
  volumeBasinPromotionStatus(`exporting ${handle}...`);
  try {
    if (!promotionRoot) throw new Error('promotion root is required');
    const reuseBlock = volumeSettingsPresetLabelReuseBlock(activeVolumeSettingsPresetReceipt, label, activeVolumeSettingsPresetApplied);
    if (reuseBlock) throw new Error(reuseBlock);
    await volumeCockpitLayoutReady;
    const preset = buildVolumeSettingsPreset();
    const effectiveState = buildVolumeBasinPromotionEffectiveState();
    const response = await fetch('/api/volume-basin-promotions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label,
        handle,
        promotionRoot,
        preset,
        effectiveState,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || `basin promotion export failed: ${response.status}`);
    const promotion = result.promotion;
    const outcome = describeVolumeSettingsSaveOutcome({ effective: result.settingsPreset, sharedPublication: result.sharedPublication });
    volumeBasinPromotionStatus(`${promotion.handle} | ${promotion.revision} | ${promotion.packagePath}${promotion.channelPath ? ` | ${promotion.channelPath}` : ''}${outcome.text ? ` | ${outcome.text}` : ''}`, outcome.warning);
    if (handleInput) handleInput.value = promotion.handle;
    console.log(JSON.stringify(result, null, 2));
    setInfo(`Basin promotion exported: ${promotion.stableRef}`);
    return result;
  } catch (error) {
    volumeBasinPromotionStatus(`PROMOTION EXPORT FAILED | ${error.message || error}`, true);
    setInfo(`Basin promotion export failed: ${error.message || error}`);
    throw error;
  }
}

export let activeVolumeBasinDriveRecorder = null;
export let activeVolumeBasinDriveSessionId = null;
export let volumeBasinDrivePreviousDescriptors = null;
export let volumeBasinDriveGeneration = 0;
export let volumeBasinDriveStarting = false;
export let volumeBasinDriveSaving = false;
export let volumeBasinDriveReplaying = false;
export let pendingVolumeBasinDriveSession = null;
export let lastVolumeBasinDriveArtifactId = null;
export let lastVolumeBasinDriveArtifactPath = null;

export function syncVolumeBasinDriveCommands() {
  const recording = activeVolumeBasinDriveRecorder !== null;
  const persistencePending = pendingVolumeBasinDriveSession !== null;
  const busy = volumeBasinDriveStarting || volumeBasinDriveSaving || volumeBasinDriveReplaying;
  const record = document.getElementById('basin-drive-record');
  const mark = document.getElementById('basin-drive-mark');
  const stop = document.getElementById('basin-drive-stop');
  const replay = document.getElementById('basin-drive-replay');
  if (record) record.disabled = recording || persistencePending || busy;
  if (mark) mark.disabled = !recording || busy;
  if (stop) stop.disabled = (!recording && !persistencePending) || busy;
  if (replay) replay.disabled = recording || persistencePending || busy || !lastVolumeBasinDriveArtifactId;
}

export function observeVolumeBasinDriveCockpitEvent(event) {
  if (!activeVolumeBasinDriveRecorder || volumeBasinDriveReplaying) return;
  if (event.target?.closest?.('[data-volume-basin-drive-ignore]')) return;
  if (['pointerdown', 'pointermove', 'keydown'].includes(event.type)
) return;
  const generation = volumeBasinDriveGeneration;
  const before = volumeBasinDrivePreviousDescriptors || captureVolumeBasinDriveDescriptors();
  const direct = volumeBasinDriveTarget(event, before);
  const eventType = event.type;
  const trusted = event.isTrusted === true;
  queueMicrotask(() => {
    if (!activeVolumeBasinDriveRecorder || volumeBasinDriveReplaying || generation !== volumeBasinDriveGeneration) return;
    const after = captureVolumeBasinDriveDescriptors();
    const changed = [];
    for (const key of Object.keys(after).sort()) {
      const previous = before[key];
      const effective = after[key];
      if (!previous || volumeBasinDriveDescriptorFingerprint(previous) === volumeBasinDriveDescriptorFingerprint(effective)) continue;
      const targeted = key === direct.descriptorKey;
      changed.push({
        axis: effective.axis,
        controlId: effective.id,
        param: effective.param,
        inputType: effective.type,
        requested: targeted ? direct.requested : effective.requestedValue,
        effective: effective.effectiveValue,
        gesture: {
          eventType,
          targetId: direct.targetId,
          targeted,
          trusted,
          commandDriven: !targeted,
        },
      });
    }
    if (changed.length) {
      activeVolumeBasinDriveRecorder.recordControls(changed, {
        transactionId: `${activeVolumeBasinDriveSessionId}:${generation}:${activeVolumeBasinDriveRecorder.eventCount}`,
      });
    }
    volumeBasinDrivePreviousDescriptors = after;
    volumeBasinDriveStatus(`recording ${activeVolumeBasinDriveSessionId} | ${activeVolumeBasinDriveRecorder.eventCount} events`);
  });
}

export function markVolumeBasinDriveSession() {
  if (!activeVolumeBasinDriveRecorder) throw new Error('no basin drive session is recording');
  const labelInput = document.getElementById('basin-drive-mark-label');
  const label = String(labelInput?.value || '').trim() || `mark-${activeVolumeBasinDriveRecorder.eventCount + 1}`;
  activeVolumeBasinDriveRecorder.mark({ label, state: captureVolumeBasinDriveControlState() });
  if (labelInput) labelInput.value = '';
  volumeBasinDriveStatus(`recording ${activeVolumeBasinDriveSessionId} | ${activeVolumeBasinDriveRecorder.eventCount} events | marked ${label}`);
  return activeVolumeBasinDriveRecorder.eventCount;
}

export async function stopVolumeBasinDriveSession() {
  if (volumeBasinDriveStarting || volumeBasinDriveSaving || volumeBasinDriveReplaying) {
    throw new Error('basin drive recorder is busy');
  }
  if (activeVolumeBasinDriveRecorder) {
    const currentDescriptors = captureVolumeBasinDriveDescriptors();
    const unexplained = Object.keys(currentDescriptors).filter(key => (
      volumeBasinDriveDescriptorFingerprint(currentDescriptors[key])
      !== volumeBasinDriveDescriptorFingerprint(volumeBasinDrivePreviousDescriptors?.[key])
    ));
    if (unexplained.length) throw new Error(`unrecorded final control delta: ${unexplained.join(',')}`);
    volumeBasinDriveGeneration += 1;
    pendingVolumeBasinDriveSession = activeVolumeBasinDriveRecorder.finish({
      finalState: captureVolumeBasinDriveControlState(),
      endedAt: new Date().toISOString(),
    });
    activeVolumeBasinDriveRecorder = null;
    volumeBasinDrivePreviousDescriptors = null;
  }
  if (!pendingVolumeBasinDriveSession) throw new Error('no basin drive session is awaiting persistence');
  const sessionToPersist = pendingVolumeBasinDriveSession;
  volumeBasinDriveSaving = true;
  syncVolumeBasinDriveCommands();
  volumeBasinDriveStatus(`saving ${sessionToPersist.sessionId} | ${sessionToPersist.eventCount} events...`);
  try {
    const response = await fetch('/api/volume-basin-drive-sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: sessionToPersist }),
    });
    const receipt = await response.json();
    if (!response.ok || !receipt.ok) throw new Error(receipt.error || `basin drive save failed: ${response.status}`);
    if (receipt.identity !== 'kaminos.volume.basin-drive-session-write-receipt.v0'
      || receipt.effective?.sessionId !== sessionToPersist.sessionId
      || Number(receipt.effective?.eventCount) !== sessionToPersist.eventCount
      || receipt.effective?.sourceCommit !== sessionToPersist.source.commit
      || receipt.effective?.storePath !== sessionToPersist.runtime.effectiveStorePath
      || !receipt.effective?.artifactPath) {
      throw new Error('basin drive write receipt identity or effective state mismatch');
    }
    lastVolumeBasinDriveArtifactId = receipt.effective.artifactId;
    lastVolumeBasinDriveArtifactPath = receipt.effective.artifactPath;
    if (pendingVolumeBasinDriveSession === sessionToPersist) pendingVolumeBasinDriveSession = null;
    volumeBasinDriveStatus(`${receipt.effective.sessionId} | ${receipt.effective.eventCount} events | ${receipt.effective.artifactPath}`);
    return receipt;
  } catch (error) {
    volumeBasinDriveStatus(`BASIN DRIVE SAVE FAILED | ${error.message || error}`, true);
    throw error;
  } finally {
    volumeBasinDriveSaving = false;
    syncVolumeBasinDriveCommands();
  }
}

export async function replayLastVolumeBasinDriveSession() {
  if (!lastVolumeBasinDriveArtifactId || activeVolumeBasinDriveRecorder || pendingVolumeBasinDriveSession
    || volumeBasinDriveStarting || volumeBasinDriveSaving || volumeBasinDriveReplaying) {
    throw new Error('basin drive recorder is not available for replay');
  }
  const debug = volumePrototype?.debugState?.();
  if (!debug || debug.active !== true || debug.error || !debug.backend || ['unknown', 'inactive'].includes(debug.backend)) {
    throw new Error('active fallback-free Volume runtime required for replay');
  }
  volumeBasinDriveReplaying = true;
  syncVolumeBasinDriveCommands();
  volumeBasinDriveStatus(`loading ${lastVolumeBasinDriveArtifactId}...`);
  try {
    const response = await fetch(`/api/volume-basin-drive-session?id=${encodeURIComponent(lastVolumeBasinDriveArtifactId)}`, { cache: 'no-store' });
    const artifact = await response.json();
    if (!response.ok) throw new Error(artifact.error || `basin drive lookup failed: ${response.status}`);
    if (artifact.identity !== 'kaminos.volume.basin-drive-session-artifact.v0'
      || artifact.artifactId !== lastVolumeBasinDriveArtifactId
      || artifact.artifactPath !== lastVolumeBasinDriveArtifactPath) {
      throw new Error('basin drive artifact identity or effective path mismatch');
    }
    const compatibility = artifact.replayCompatibility;
    if (compatibility?.identity !== 'kaminos.volume.basin-drive-replay-compatibility.v0'
      || compatibility.compatible !== true) {
      throw new Error(`basin drive replay incompatible: ${compatibility?.reasons?.join(', ') || 'missing compatibility receipt'}; capture is preserved; use its recorded source/schema`);
    }
    const session = parseVolumeBasinDriveSession(`${JSON.stringify(artifact.session)}\n`);
    let replayStartedAt = null;
    const receipt = await replayVolumeBasinDriveSession(session, {
      async applyInitialState(state) {
        const observed = await applyVolumeBasinDriveControlState(state);
        replayStartedAt = performance.now();
        return observed;
      },
      async waitUntilElapsed(elapsedMs) {
        if (replayStartedAt === null) throw new Error('replay timing began before initial state was established');
        const remainingMs = elapsedMs - (performance.now() - replayStartedAt);
        if (remainingMs > 0) await new Promise(resolve => setTimeout(resolve, remainingMs));
      },
      applyControl: applyVolumeBasinDriveControlEvent,
      captureState: captureVolumeBasinDriveControlState,
    });
    volumeBasinDriveStatus(`replayed ${receipt.sessionId} | ${receipt.eventCount} events | ${artifact.artifactPath}`);
    return { ...receipt, artifactId: artifact.artifactId, artifactPath: artifact.artifactPath };
  } catch (error) {
    volumeBasinDriveStatus(`BASIN DRIVE REPLAY FAILED | ${error.message || error}`, true);
    throw error;
  } finally {
    volumeBasinDriveReplaying = false;
    syncVolumeBasinDriveCommands();
  }
}

export let activeVolumeSettingsPresetReceipt = null;
// Controls whose value after loading differs from the saved basin.
export let activeVolumeSettingsPresetApplied = Object.freeze([]);

export function reportKaminosVolumeRouteInitFailure(error) {
  const params = new URLSearchParams(window.location.search);
  const message = error?.message || String(error);
  if (params.has('settings_preset') || params.has('settings_preset_authority')) {
    activeVolumeSettingsPresetReceipt = null;
    window.__kaminosVolumeSettingsPresetReceipt = null;
    volumeSettingsPresetStatus(`PRESET LOAD FAILED | ${message}`, true);
    const toggle = document.getElementById('volume-toggle');
    if (toggle) toggle.disabled = true;
  }
  console.error('Volume route initialization failed:', error);
  setInfo(`Volume route initialization failed: ${message}`);
}

// For the page code that still assigns these.
export function setActiveVolumeBasinDriveRecorder(value) { activeVolumeBasinDriveRecorder = value; }
export function setActiveVolumeBasinDriveSessionId(value) { activeVolumeBasinDriveSessionId = value; }
export function setVolumeBasinDrivePreviousDescriptors(value) { volumeBasinDrivePreviousDescriptors = value; }
export function setVolumeBasinDriveGeneration(value) { volumeBasinDriveGeneration = value; }
export function setVolumeBasinDriveStarting(value) { volumeBasinDriveStarting = value; }
export function setActiveVolumeSettingsPresetReceipt(value) { activeVolumeSettingsPresetReceipt = value; }
