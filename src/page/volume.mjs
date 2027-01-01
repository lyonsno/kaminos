// Volume and pyro code of the Kaminos page: route values and their defaults, control-row layout, the readouts that
// paint the cockpit, reading and writing the cockpit's controls, settings presets and basin drives, the hold on a
// control that rebuilds the fluid, and the bridge that draws the volume into the main renderer. State that only
// volume code uses lives here; where index.html still assigns it, it calls the setter. The rest of the page's state
// comes from the stage.
import * as THREE from '../../lib/three.webgpu.js';
import { PHYSICS_APPEARANCE_UNCOUPLED_CONTROLS } from '../volume-physics-appearance.mjs';
import { resolveVolumeEmitterInletVelocity } from '../volume-emitter-basis.mjs';
import { REACTION_FRONT_EXTRACTOR_CONTROL_FIELDS, normalizeReactionFrontLiveView, normalizeBoundarySidecarSource, normalizeBoundarySidecarView, volumeAperturePatternValue as sharedVolumeAperturePatternValue } from '../volume-runtime-control-values.mjs';
import { camera, scene, volumePrototype, controls, vantageCaptureHeld } from '../workbench-state/stage.mjs';
import { opticalSteppingConfig } from '../volume-optical-native.mjs';
import { normalizeVolumeScene } from '../volume-scene-ontology.mjs';
import { GRID_TUNING_FIELDS } from '../volume-grid-tuning.mjs';
import { collectVolumeCockpitControlElements } from '../volume-cockpit-layout.mjs';
import { FINE_COVERAGE_FIELDS, readFineCoverageControls } from '../volume-fine-coverage-controls.mjs';
import { ADAPTIVE_MATERIAL_FIELDS, readAdaptiveMaterialControls } from '../volume-adaptive-material-controls.mjs';
import { createVolumePrimitiveFixture, setInfo } from './shared.mjs';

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
