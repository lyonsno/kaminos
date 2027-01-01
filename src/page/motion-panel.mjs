// The Motion tab: its harness scenes, the generated-pose preview with its source skeleton, and the current-view export.
import * as THREE from '../../lib/three.webgpu.js';
import { DEFAULT_DECISION_MOTION_PLAN, DEFAULT_MOTION_PHRASE_CONTROLS, DEFAULT_MOTION_PHRASE_CONTROL_PRESETS, DEFAULT_MOTION_CLIPS, DEFAULT_MOTION_TRACK_FIXTURE, DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE, DEFAULT_GENERATED_POSE_OUTPUT_MAP_FIXTURE, DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE, DEFAULT_MOTION_SERVER_RESULT_FIXTURE, DEFAULT_GENERATED_POSE_TEMPORAL_REGISTRY_URL, MOTION_ROUTE_IDENTITY, adaptMotionServerResultToGeneratedPoseTemporalClip, applyMotionPhraseControls, buildMotionActorFixture, buildMotionDecisionComparison, buildMotionPhraseControlHarness, buildMotionTrackHarness, buildGeneratedMotionTrackHarness, buildGeneratedPoseOutputMapHarness, buildGeneratedPoseTemporalBehaviorState, buildGeneratedPoseTemporalHarness, generatedPoseTemporalClipById, interpolateGeneratedPoseTemporalSample, motionClipById, motionPhraseBodyScale, normalizeMotionPhraseControls, sampleGeneratedPoseTemporalMotion, sampleMotionClip, sampleMotionPlan, sampleMotionTrack } from '../motion-core.js';
import { escapeHtml, setInfo } from './shared.mjs';
import { scene, camera, controls, renderer, vantageCaptureHeld } from '../workbench-state/stage.mjs';

let motionAgencyState = null;
let motionDecisionState = null;
export let motionPhraseControlState = null;
let motionTrackState = null;
let motionOutputMapState = null;
let motionTemporalState = null;

let generatedPoseTemporalRegistryPromise = null;

export function renderMotionClipList() {
  const list = document.getElementById('motion-clip-list');
  if (!list) return;
  list.innerHTML = '';
  for (const clip of DEFAULT_MOTION_CLIPS) {
    const row = document.createElement('div');
    row.className = 'motion-clip-row';
    row.innerHTML = `
      <div>
        <div class="motion-clip-title">${escapeHtml(clip.label || clip.id)}</div>
        <div class="motion-clip-meta">${escapeHtml(clip.id)} · ${Number(clip.duration).toFixed(1)}s · ${clip.source || 'procedural'}</div>
      </div>
      <div class="motion-clip-intent">${escapeHtml(clip.intent || 'unspecified')}</div>
    `;
    list.appendChild(row);
  }
}

export function disposeMotionAgencyScene() {
  if (!motionAgencyState?.root) return;
  scene.remove(motionAgencyState.root);
  motionAgencyState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
      else object.material.dispose?.();
    }
  });
  motionAgencyState.active = false;
}

export function disposeMotionDecisionScene() {
  if (!motionDecisionState?.root) return;
  scene.remove(motionDecisionState.root);
  motionDecisionState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
      else object.material.dispose?.();
    }
  });
  motionDecisionState.active = false;
}

export function disposeMotionPhraseControlScene() {
  if (!motionPhraseControlState?.root) return;
  scene.remove(motionPhraseControlState.root);
  motionPhraseControlState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
      else object.material.dispose?.();
    }
  });
  motionPhraseControlState.active = false;
}

export function disposeMotionTrackScene() {
  if (!motionTrackState?.root) return;
  scene.remove(motionTrackState.root);
  motionTrackState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
      else object.material.dispose?.();
    }
  });
  motionTrackState.active = false;
}

export function disposeMotionOutputMapScene() {
  if (!motionOutputMapState?.root) return;
  scene.remove(motionOutputMapState.root);
  motionOutputMapState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
      else object.material.dispose?.();
    }
  });
  motionOutputMapState.active = false;
}

export function disposeMotionTemporalScene() {
  if (!motionTemporalState?.root) return;
  scene.remove(motionTemporalState.root);
  motionTemporalState.root.traverse(object => {
    if (object.geometry) object.geometry.dispose?.();
    if (object.material) {
      if (Array.isArray(object.material)) object.material.forEach(material => material.map?.dispose?.());
      else object.material.map?.dispose?.();
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose?.());
      else object.material.dispose?.();
    }
  });
  motionTemporalState.active = false;
}

export function frameMotionAgencyCamera() {
  if (vantageCaptureHeld) { setInfo('The agent sub is taking a picture'); return; }
  if (!camera || !controls) return;
  camera.position.set(0.25, 2.1, 5.3);
  controls.target.set(0.05, 0.15, 0.15);
  camera.up.set(0, 1, 0);
  controls.update();
  window._kaminosDirty?.();
}

function updateMotionAgencyReadout() {
  const temporalDebug = window.kaminosGeneratedPoseTemporalDebugState?.();
  const outputMapDebug = window.kaminosGeneratedPoseOutputMapDebugState?.();
  const trackDebug = window.kaminosMotionTrackDebugState?.();
  const phraseControlDebug = window.kaminosMotionPhraseControlDebugState?.();
  const decisionDebug = window.kaminosMotionDecisionDebugState?.();
  const debug = temporalDebug?.active
    ? temporalDebug
    : (outputMapDebug?.active
    ? outputMapDebug
    : (trackDebug?.active
    ? trackDebug
    : (phraseControlDebug?.active
    ? phraseControlDebug
    : (decisionDebug?.active ? decisionDebug : window.kaminosMotionAgencyDebugState?.()))));
  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(value);
  };
  setText('motion-actor-count', debug?.actorCount ?? 0);
  setText('motion-fallback-count', debug?.fallbackCount ?? 0);
  setText('motion-frame-count', debug?.frameCount ?? 0);
  setText('motion-max-effort', Number(debug?.maxEffort ?? debug?.maxOutputValue ?? 0).toFixed(2));
}

export function createMotionAgencyFixtureScene({ force = false } = {}) {
  if (motionAgencyState?.active && !force) return motionAgencyState;
  disposeMotionTemporalScene();
  disposeMotionOutputMapScene();
  disposeMotionPhraseControlScene();
  disposeMotionDecisionScene();
  disposeMotionTrackScene();
  disposeMotionAgencyScene();
  const fixture = buildMotionActorFixture();
  const root = new THREE.Group();
  root.name = 'motion-agency-root';
  root.userData.kaminosMotionAgency = {
    route: MOTION_ROUTE_IDENTITY,
    fixtureSource: fixture.fixtureSource,
  };

  const targetMaterial = new THREE.MeshStandardMaterial({
    color: 0xf0d28a,
    emissive: 0x2d1f08,
    roughness: 0.35,
    metalness: 0.2,
  });
  const target = new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 1), targetMaterial);
  target.name = 'motion-agency-attention-target';
  target.position.set(0, 0.2, 0.6);
  root.add(target);

  const orbitRing = new THREE.Mesh(
    new THREE.TorusGeometry(1.05, 0.006, 8, 96),
    new THREE.MeshBasicMaterial({ color: 0x5a4d2b, transparent: true, opacity: 0.55 })
  );
  orbitRing.name = 'motion-agency-orbit-ring';
  orbitRing.rotation.x = Math.PI / 2;
  root.add(orbitRing);

  const actorVisuals = fixture.actors.map(actor => {
    const color = new THREE.Color(actor.color || '#d8c38e');
    const group = new THREE.Group();
    group.name = actor.id;
    const bodyMaterial = new THREE.MeshStandardMaterial({
      color,
      emissive: color.clone().multiplyScalar(0.18),
      roughness: 0.32,
      metalness: 0.18,
    });
    const eyeMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.16, 32, 18), bodyMaterial);
    body.name = `${actor.id}-body`;
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 8), eyeMaterial);
    eye.name = `${actor.id}-attention-dot`;
    group.add(body);
    group.add(eye);
    root.add(group);
    return {
      actor,
      clip: motionClipById(actor.effectiveClipId),
      group,
      body,
      eye,
      baseColor: color,
    };
  });

  scene.add(root);
  motionAgencyState = {
    schema: 'kaminos.motion-agency-route.v0',
    active: true,
    route: MOTION_ROUTE_IDENTITY,
    fixture,
    root,
    actorVisuals,
    startedAt: performance.now() / 1000,
    frameCount: 0,
    maxEffort: 0,
    lastActors: [],
  };
  renderMotionClipList();
  updateMotionAgencyFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo('Motion agency fixture spawned');
  return motionAgencyState;
}

function makeMotionDecisionVisual({ id, label, color, origin, plan }) {
  const baseColor = new THREE.Color(color);
  const group = new THREE.Group();
  group.name = id;
  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: baseColor,
    emissive: baseColor.clone().multiplyScalar(0.16),
    roughness: 0.3,
    metalness: 0.16,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.18, 36, 18), bodyMaterial);
  body.name = `${id}-body`;
  const eye = new THREE.Mesh(
    new THREE.SphereGeometry(0.04, 16, 8),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  eye.name = `${id}-attention-dot`;
  const target = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.08, 1),
    new THREE.MeshBasicMaterial({ color: 0xf0d28a, transparent: true, opacity: 0.85 })
  );
  target.name = `${id}-target`;
  target.position.set(origin[0], origin[1] + 0.18, origin[2] + 1.24);
  const trailMaterial = new THREE.MeshBasicMaterial({ color: baseColor, transparent: true, opacity: 0.28 });
  const trail = [];
  for (let i = 0; i < 8; i++) {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.024, 10, 6), trailMaterial.clone());
    dot.name = `${id}-trail-${i}`;
    dot.visible = false;
    trail.push(dot);
    group.add(dot);
  }
  group.add(body);
  group.add(eye);
  return { id, label, color, origin, plan, group, body, eye, target, trail, baseColor };
}

export function createMotionDecisionComparisonScene({ force = false } = {}) {
  if (motionDecisionState?.active && !force) return motionDecisionState;
  disposeMotionTemporalScene();
  disposeMotionOutputMapScene();
  disposeMotionAgencyScene();
  disposeMotionPhraseControlScene();
  disposeMotionTrackScene();
  disposeMotionDecisionScene();
  const comparison = buildMotionDecisionComparison({ duration: DEFAULT_DECISION_MOTION_PLAN.duration, fps: 12 });
  const root = new THREE.Group();
  root.name = 'motion-decision-comparison-root';
  root.userData.kaminosMotionDecision = {
    route: MOTION_ROUTE_IDENTITY,
    planId: DEFAULT_DECISION_MOTION_PLAN.id,
    comparisonSchema: comparison.schema,
  };

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(4.8, 3.2, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x18140d, transparent: true, opacity: 0.26, side: THREE.DoubleSide })
  );
  floor.name = 'motion-decision-floor';
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.012, 0.25);
  root.add(floor);

  const visuals = [
    makeMotionDecisionVisual({
      id: comparison.naive.actor.id,
      label: comparison.naive.actor.label,
      color: comparison.naive.actor.color,
      origin: [-1.05, 0, 0],
      plan: comparison.naive.plan,
    }),
    makeMotionDecisionVisual({
      id: comparison.phrased.actor.id,
      label: comparison.phrased.actor.label,
      color: comparison.phrased.actor.color,
      origin: [1.05, 0, 0],
      plan: comparison.phrased.plan,
    }),
  ];
  for (const visual of visuals) {
    root.add(visual.group);
    root.add(visual.target);
  }

  scene.add(root);
  motionDecisionState = {
    schema: 'kaminos.motion-decision-route.v0',
    active: true,
    route: MOTION_ROUTE_IDENTITY,
    comparison,
    root,
    actorVisuals: visuals,
    startedAt: performance.now() / 1000,
    frameCount: 0,
    maxEffort: 0,
    lastActors: [],
  };
  renderMotionClipList();
  updateMotionDecisionFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo('Motion phrase decision comparison spawned');
  return motionDecisionState;
}

export const MOTION_PHRASE_CONTROL_KEYS = ['mass', 'commitment', 'anticipation', 'hold', 'effort', 'overshoot', 'recovery', 'tempo'];

export function motionPhraseControlsFromInputs(source = 'ui') {
  const controls = { source };
  for (const key of MOTION_PHRASE_CONTROL_KEYS) {
    const input = document.getElementById(`motion-control-${key}`);
    controls[key] = Number(input?.value ?? DEFAULT_MOTION_PHRASE_CONTROLS[key]);
  }
  return normalizeMotionPhraseControls(controls);
}

function setMotionPhraseControlInputs(controls) {
  const effective = normalizeMotionPhraseControls(controls);
  for (const key of MOTION_PHRASE_CONTROL_KEYS) {
    const input = document.getElementById(`motion-control-${key}`);
    const val = document.getElementById(`motion-control-${key}-val`);
    if (input) input.value = String(effective[key]);
    if (val) val.textContent = Number(effective[key]).toFixed(2);
  }
  return effective;
}

export function updateMotionPhraseControlLabels() {
  for (const key of MOTION_PHRASE_CONTROL_KEYS) {
    const input = document.getElementById(`motion-control-${key}`);
    const val = document.getElementById(`motion-control-${key}-val`);
    if (input && val) val.textContent = Number(input.value).toFixed(2);
  }
}

export function renderMotionPhraseControlPresets() {
  const host = document.getElementById('motion-control-presets');
  if (!host) return;
  host.innerHTML = '';
  for (const preset of DEFAULT_MOTION_PHRASE_CONTROL_PRESETS) {
    const button = document.createElement('button');
    button.className = 'btn';
    button.textContent = preset.label;
    button.addEventListener('click', () => {
      setMotionPhraseControlInputs(preset.controls);
      refreshMotionPhraseControlledPlan(preset.controls);
      createMotionPhraseControlHarnessScene({ force: true });
    });
    host.appendChild(button);
  }
}

export function currentMotionPhraseControlledPlan(controls = motionPhraseControlsFromInputs()) {
  return applyMotionPhraseControls(DEFAULT_DECISION_MOTION_PLAN, controls);
}

export function refreshMotionPhraseControlledPlan(controls = motionPhraseControlsFromInputs()) {
  if (!motionPhraseControlState) return null;
  const controlled = currentMotionPhraseControlledPlan(controls);
  const simulation = buildMotionPhraseControlHarness({
    presets: [{
      id: 'live_controlled',
      label: 'Live Controlled',
      color: '#ff7a66',
      controls: controlled.effectiveControls,
    }],
    duration: controlled.plan.duration,
    fps: 12,
  }).variants[0].simulation;
  motionPhraseControlState.controlled = controlled;
  motionPhraseControlState.metrics = simulation.metrics;
  motionPhraseControlState.visual.plan = controlled.plan;
  motionPhraseControlState.duration = controlled.plan.duration;
  motionPhraseControlState.harness = buildMotionPhraseControlHarness({ duration: 7.2, fps: 12 });
  updateMotionAgencyReadout();
  return controlled;
}

export function createMotionPhraseControlHarnessScene({ force = false } = {}) {
  if (motionPhraseControlState?.active && !force) return motionPhraseControlState;
  disposeMotionTemporalScene();
  disposeMotionOutputMapScene();
  disposeMotionAgencyScene();
  disposeMotionDecisionScene();
  disposeMotionTrackScene();
  disposeMotionPhraseControlScene();
  const effectiveControls = setMotionPhraseControlInputs(motionPhraseControlsFromInputs());
  const controlled = currentMotionPhraseControlledPlan(effectiveControls);
  const harness = buildMotionPhraseControlHarness({ duration: 7.2, fps: 12 });
  const root = new THREE.Group();
  root.name = 'motion-phrase-control-harness-root';
  root.userData.kaminosMotionPhraseControl = {
    route: MOTION_ROUTE_IDENTITY,
    planId: DEFAULT_DECISION_MOTION_PLAN.id,
    controlsSchema: effectiveControls.schema,
  };

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(3.6, 3.0, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x18140d, transparent: true, opacity: 0.26, side: THREE.DoubleSide })
  );
  floor.name = 'motion-phrase-control-floor';
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.012, 0.25);
  root.add(floor);

  const visual = makeMotionDecisionVisual({
    id: 'live-phrase-control',
    label: 'Live Phrase Control',
    color: '#ff7a66',
    origin: [0, 0, 0],
    plan: controlled.plan,
  });
  root.add(visual.group);
  root.add(visual.target);

  scene.add(root);
  motionPhraseControlState = {
    schema: 'kaminos.motion-phrase-control-route.v0',
    active: true,
    route: MOTION_ROUTE_IDENTITY,
    root,
    visual,
    controlled,
    harness,
    metrics: harness.variants.find(variant => variant.id === 'sharp_aggressive')?.metrics || null,
    duration: controlled.plan.duration,
    startedAt: performance.now() / 1000,
    frameCount: 0,
    maxEffort: 0,
    lastActors: [],
  };
  refreshMotionPhraseControlledPlan(effectiveControls);
  updateMotionPhraseControlFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo('Motion phrase control harness spawned');
  return motionPhraseControlState;
}

export function createMotionTrackHarnessScene({ force = false } = {}) {
  if (motionTrackState?.active && !force) return motionTrackState;
  disposeMotionTemporalScene();
  disposeMotionOutputMapScene();
  disposeMotionAgencyScene();
  disposeMotionDecisionScene();
  disposeMotionPhraseControlScene();
  disposeMotionTrackScene();
  const harness = buildMotionTrackHarness({ duration: DEFAULT_MOTION_TRACK_FIXTURE.duration, fps: 12 });
  const root = new THREE.Group();
  root.name = 'motion-track-harness-root';
  root.userData.kaminosMotionTrack = {
    route: MOTION_ROUTE_IDENTITY,
    trackId: harness.track.id,
    trackSchema: harness.track.schema,
    sourceKind: harness.track.sourceKind,
    sourceRoute: harness.track.sourceRoute,
  };

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(5.2, 3.2, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x10151b, transparent: true, opacity: 0.28, side: THREE.DoubleSide })
  );
  floor.name = 'motion-track-floor';
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.012, 0.24);
  root.add(floor);

  const variants = harness.variants.map((variant, index) => {
    const origin = [(index - 1) * 1.55, 0, 0];
    const visual = makeMotionDecisionVisual({
      id: variant.id,
      label: variant.label,
      color: variant.color,
      origin,
      plan: variant.id === 'phrase_baseline' ? variant.simulation.plan : null,
    });
    visual.variant = variant;
    visual.mode = variant.attentionMode || (variant.id === 'track_mass_only' ? 'mass-only' : 'mass-attention');
    root.add(visual.group);
    root.add(visual.target);
    return visual;
  });

  scene.add(root);
  motionTrackState = {
    schema: 'kaminos.motion-track-route.v0',
    active: true,
    route: MOTION_ROUTE_IDENTITY,
    root,
    harness,
    track: harness.track,
    actorVisuals: variants,
    duration: harness.duration,
    startedAt: performance.now() / 1000,
    frameCount: 0,
    maxEffort: 0,
    lastActors: [],
  };
  renderMotionClipList();
  updateMotionTrackFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo('Motion track harness spawned');
  return motionTrackState;
}

export function createGeneratedMotionTrackHarnessScene({ force = false } = {}) {
  if (motionTrackState?.active && motionTrackState.generated && !force) return motionTrackState;
  disposeMotionTemporalScene();
  disposeMotionOutputMapScene();
  disposeMotionAgencyScene();
  disposeMotionDecisionScene();
  disposeMotionPhraseControlScene();
  disposeMotionTrackScene();
  const harness = buildGeneratedMotionTrackHarness({ generatedInput: DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE, fps: 12 });
  const root = new THREE.Group();
  root.name = 'generated-motion-track-harness-root';
  root.userData.kaminosGeneratedMotionTrack = {
    route: MOTION_ROUTE_IDENTITY,
    trackId: harness.track.id,
    trackSchema: harness.track.schema,
    sourceKind: harness.track.sourceKind,
    sourceStatus: harness.track.sourceStatus,
    sourceRoute: harness.track.sourceRoute,
  };

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(6.8, 3.2, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x10151b, transparent: true, opacity: 0.3, side: THREE.DoubleSide })
  );
  floor.name = 'generated-motion-track-floor';
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.012, 1.0);
  root.add(floor);

  const variants = harness.variants.map((variant, index) => {
    const origin = index === 0 ? [-1.45, 0, 0.2] : [0.65, 0, -1.4];
    const visual = makeMotionDecisionVisual({
      id: variant.id,
      label: variant.label,
      color: variant.color,
      origin,
      plan: null,
    });
    visual.variant = variant;
    visual.mode = variant.attentionMode || 'mass-attention';
    root.add(visual.group);
    root.add(visual.target);
    return visual;
  });

  scene.add(root);
  motionTrackState = {
    schema: 'kaminos.generated-motion-track-route.v0',
    active: true,
    generated: true,
    route: MOTION_ROUTE_IDENTITY,
    root,
    harness,
    track: harness.track,
    actorVisuals: variants,
    duration: harness.duration,
    startedAt: performance.now() / 1000,
    frameCount: 0,
    maxEffort: 0,
    lastActors: [],
  };
  renderMotionClipList();
  updateMotionTrackFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo('Generated motion track harness spawned');
  return motionTrackState;
}

function makeGeneratedPoseOutputMapVisual(harness) {
  const root = new THREE.Group();
  root.name = 'generated-pose-output-map-visual-root';

  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(1.8, 96),
    new THREE.MeshBasicMaterial({ color: 0x11161c, transparent: true, opacity: 0.42, side: THREE.DoubleSide })
  );
  floor.name = 'generated-pose-output-map-floor';
  floor.rotation.x = -Math.PI / 2;
  root.add(floor);

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0xf0b184,
    emissive: 0x361409,
    roughness: 0.31,
    metalness: 0.1,
  });
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.24, 48, 24), bodyMaterial);
  body.name = 'generated-pose-output-map-body';

  const eye = new THREE.Mesh(
    new THREE.SphereGeometry(0.045, 18, 10),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  eye.name = 'generated-pose-output-map-face-cue';

  const aura = new THREE.Mesh(
    new THREE.SphereGeometry(0.58, 40, 20),
    new THREE.MeshBasicMaterial({ color: 0xf4cf92, transparent: true, opacity: 0.16, wireframe: true })
  );
  aura.name = 'generated-pose-output-map-aura';

  const footfall = new THREE.Mesh(
    new THREE.TorusGeometry(0.22, 0.008, 8, 72),
    new THREE.MeshBasicMaterial({ color: 0x9fe6bd, transparent: true, opacity: 0.48 })
  );
  footfall.name = 'generated-pose-output-map-footfall';
  footfall.rotation.x = -Math.PI / 2;
  footfall.position.y = -0.19;

  const target = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.08, 1),
    new THREE.MeshBasicMaterial({ color: 0xf0d28a, transparent: true, opacity: 0.9 })
  );
  target.name = 'generated-pose-output-map-attention-target';

  const trail = [];
  for (let i = 0; i < 10; i++) {
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.025, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0xff7a66, transparent: true, opacity: 0.18 })
    );
    dot.name = `generated-pose-output-map-trail-${i}`;
    trail.push(dot);
    root.add(dot);
  }

  const group = new THREE.Group();
  group.name = 'generated-pose-output-map-orb';
  group.add(aura);
  group.add(body);
  group.add(eye);
  group.add(footfall);
  root.add(group);
  root.add(target);

  return {
    root,
    group,
    body,
    eye,
    aura,
    footfall,
    target,
    trail,
    baseColor: new THREE.Color(0xf0b184),
    harness,
  };
}

export function createGeneratedPoseOutputMapScene({ force = false } = {}) {
  if (motionOutputMapState?.active && !force) return motionOutputMapState;
  disposeMotionTemporalScene();
  disposeMotionAgencyScene();
  disposeMotionDecisionScene();
  disposeMotionPhraseControlScene();
  disposeMotionTrackScene();
  disposeMotionOutputMapScene();
  const harness = buildGeneratedPoseOutputMapHarness({
    outputMap: DEFAULT_GENERATED_POSE_OUTPUT_MAP_FIXTURE,
    fps: 12,
    filmstripFrames: 7,
  });
  const visual = makeGeneratedPoseOutputMapVisual(harness);
  visual.root.userData.kaminosGeneratedPoseOutputMap = {
    route: MOTION_ROUTE_IDENTITY,
    harnessSchema: harness.schema,
    outputMapSchema: harness.outputMap.schema,
    sourceStatus: harness.sourceStatus,
    sourceRoute: harness.sourceRoute,
    strongestOutput: harness.strongestOutput,
  };
  scene.add(visual.root);
  motionOutputMapState = {
    schema: 'kaminos.generated-pose-output-map-route.v0',
    active: true,
    route: MOTION_ROUTE_IDENTITY,
    root: visual.root,
    visual,
    harness,
    duration: harness.duration,
    startedAt: performance.now() / 1000,
    frameCount: 0,
    maxOutputValue: harness.maxOutputValue,
    lastActors: [],
  };
  updateGeneratedPoseOutputMapFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo('Generated pose output map harness spawned');
  return motionOutputMapState;
}

export async function loadGeneratedPoseTemporalRegistry(url = DEFAULT_GENERATED_POSE_TEMPORAL_REGISTRY_URL) {
  const registryUrl = String(url || DEFAULT_GENERATED_POSE_TEMPORAL_REGISTRY_URL);
  if (!generatedPoseTemporalRegistryPromise || generatedPoseTemporalRegistryPromise.url !== registryUrl) {
    const promise = fetch(registryUrl, { cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error(`Generated pose temporal registry fetch failed ${response.status}: ${registryUrl}`);
      return response.json();
    });
    promise.url = registryUrl;
    generatedPoseTemporalRegistryPromise = promise;
  }
  return generatedPoseTemporalRegistryPromise;
}

export function createWorldSpaceBehaviorReadout({ color = '#f0d28a' } = {}) {
  const group = new THREE.Group();
  group.name = 'generated-pose-temporal-behavior-readout';
  group.userData.kaminosBehaviorReadout = {
    style: 'partial-ground-ring',
    orientation: 'floor-facing-world-space',
  };

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.46, 0.012, 8, 96, Math.PI * 1.55),
    new THREE.MeshBasicMaterial({ color: 0xf0d28a, transparent: true, opacity: 0.68, depthWrite: false })
  );
  ring.name = 'generated-pose-temporal-behavior-ground-ring';
  ring.rotation.set(Math.PI / 2, 0, -Math.PI * 0.78);
  ring.renderOrder = 8;
  group.add(ring);

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  const label = new THREE.Mesh(
    new THREE.PlaneGeometry(1.14, 0.285, 1, 1),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide })
  );
  label.name = 'generated-pose-temporal-behavior-ground-label';
  label.position.set(0, 0.006, 0.61);
  label.rotation.x = -Math.PI / 2;
  label.renderOrder = 9;
  group.add(label);

  return {
    group,
    ring,
    label,
    canvas,
    context,
    texture,
    color,
    style: 'partial-ground-ring',
    orientation: 'floor-facing-world-space',
    lastText: null,
    debug: null,
  };
}

function updateBehaviorReadoutTexture(readout, text, phase) {
  const label = String(text || 'observing').replace(/-/g, ' ').toUpperCase();
  const sublabel = String(phase || '').replace(/-/g, ' ').toUpperCase();
  const nextText = `${label}|${sublabel}`;
  if (readout.lastText === nextText) return;
  const ctx = readout.context;
  ctx.clearRect(0, 0, readout.canvas.width, readout.canvas.height);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
  ctx.fillRect(18, 20, 476, 88);
  ctx.strokeStyle = 'rgba(240, 210, 138, 0.54)';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 22, 472, 84);
  ctx.font = '700 34px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 239, 196, 0.96)';
  ctx.fillText(label, 256, 54);
  ctx.font = '600 18px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = 'rgba(240, 210, 138, 0.82)';
  ctx.fillText(sublabel, 256, 84);
  readout.texture.needsUpdate = true;
  readout.lastText = nextText;
}

export function updateWorldSpaceBehaviorReadout(readout, behaviorState, rootPosition, displayedFacing, effort = 0) {
  if (!readout || !behaviorState || !rootPosition) return null;
  const stateLabel = behaviorState.state || 'observing';
  updateBehaviorReadoutTexture(readout, stateLabel, behaviorState.phase);
  readout.group.visible = true;
  readout.group.position.set(rootPosition.x, 0.012, rootPosition.z);
  const yaw = Math.atan2(displayedFacing?.x || 0, displayedFacing?.z || 1);
  readout.group.rotation.set(0, yaw, 0);
  const pulse = 1 + Math.max(0, Math.min(1, Number(effort) || 0)) * 0.08;
  readout.ring.scale.setScalar(pulse);
  readout.ring.material.opacity = 0.48 + Math.max(0, Math.min(1, Number(effort) || 0)) * 0.28;
  readout.label.material.opacity = 0.82 + Math.max(0, Math.min(1, Number(effort) || 0)) * 0.12;
  readout.debug = {
    schema: 'kaminos.generated-motion-world-readout.v0',
    visible: true,
    style: readout.style,
    orientation: readout.orientation,
    label: stateLabel,
    phase: behaviorState.phase || null,
    text: String(stateLabel).replace(/-/g, ' '),
    worldPosition: readout.group.position.toArray().map(value => Number(value.toFixed(5))),
    yaw: Number(yaw.toFixed(5)),
    ringObjectName: readout.ring.name,
    labelObjectName: readout.label.name,
  };
  return readout.debug;
}

function motionPanelSourceGhostModeFromInputs() {
  const mode = String(document.getElementById('motion-panel-source-ghost-mode')?.value || 'sidecar');
  return mode === 'overlay' || mode === 'hidden' ? mode : 'sidecar';
}

function motionPanelSourceGhostOpacityFromInputs() {
  const opacity = Number(document.getElementById('motion-panel-source-opacity')?.value || 0.38);
  return Math.max(0.02, Math.min(0.95, Number.isFinite(opacity) ? opacity : 0.38));
}

function motionPanelSpeedFromInputs() {
  const speed = Number(document.getElementById('motion-panel-speed')?.value || 1);
  return Math.max(0.05, Math.min(5, Number.isFinite(speed) ? speed : 1));
}

function motionServerSourceRoot(result) {
  const root = result?.root_positions?.[0] || result?.joints?.[0]?.[0] || [0, 0, 0];
  return [Number(root[0]) || 0, Number(root[1]) || 0, Number(root[2]) || 0];
}

function motionServerJointBounds(result) {
  const joints = Array.isArray(result?.joints) ? result.joints : [];
  const bounds = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };
  for (const frame of joints) {
    if (!Array.isArray(frame)) continue;
    for (const joint of frame) {
      if (!Array.isArray(joint)) continue;
      for (let axis = 0; axis < 3; axis++) {
        const value = Number(joint[axis]);
        if (!Number.isFinite(value)) continue;
        bounds.min[axis] = Math.min(bounds.min[axis], value);
        bounds.max[axis] = Math.max(bounds.max[axis], value);
      }
    }
  }
  if (!Number.isFinite(bounds.min[1])) return { min: [0, 0, 0], max: [1, 1, 1] };
  return bounds;
}

export function inferMotionSourceGhostAxes(result, bounds = motionServerJointBounds(result)) {
  const axisNames = ['x', 'y', 'z'];
  const frame = Array.isArray(result?.joints?.[0]) ? result.joints[0] : [];
  const head = frame[6] || null;
  const leftFoot = frame[69] || null;
  const rightFoot = frame[74] || null;
  const avgFoot = leftFoot && rightFoot
    ? [
      ((Number(leftFoot[0]) || 0) + (Number(rightFoot[0]) || 0)) * 0.5,
      ((Number(leftFoot[1]) || 0) + (Number(rightFoot[1]) || 0)) * 0.5,
      ((Number(leftFoot[2]) || 0) + (Number(rightFoot[2]) || 0)) * 0.5,
    ]
    : null;
  const spans = axisNames.map((_, axis) => Math.max(0, (Number(bounds.max[axis]) || 0) - (Number(bounds.min[axis]) || 0)));
  const landmarkScores = axisNames.map((_, axis) => {
    if (!head || !avgFoot) return spans[axis];
    return Math.abs((Number(head[axis]) || 0) - avgFoot[axis]) + spans[axis] * 0.04;
  });
  const upAxis = landmarkScores
    .map((score, axis) => ({ score, axis }))
    .sort((a, b) => b.score - a.score)[0]?.axis ?? 1;
  const remainingAxes = [0, 1, 2]
    .filter(axis => axis !== upAxis)
    .sort((a, b) => spans[b] - spans[a]);
  const rightAxis = remainingAxes[0] ?? (upAxis === 0 ? 1 : 0);
  const depthAxis = remainingAxes[1] ?? [0, 1, 2].find(axis => axis !== upAxis && axis !== rightAxis) ?? 2;
  return {
    schema: 'kaminos.motion-source-ghost-display-basis.v0',
    upAxis,
    rightAxis,
    depthAxis,
    upAxisName: axisNames[upAxis],
    rightAxisName: axisNames[rightAxis],
    depthAxisName: axisNames[depthAxis],
    spans: spans.map(value => Number(value.toFixed(5))),
    landmarkScores: landmarkScores.map(value => Number(value.toFixed(5))),
    sourceConvention: upAxis === 2 ? 'z-up-inferred' : (upAxis === 1 ? 'y-up-inferred' : 'x-up-inferred'),
    displayMapping: {
      x: axisNames[rightAxis],
      y: axisNames[upAxis],
      z: axisNames[depthAxis],
    },
  };
}

function motionServerSourceBones(result) {
  const jointCount = Math.max(0, Number(result?.num_joints) || result?.joints?.[0]?.length || 0);
  const parents = Array.isArray(result?.parents) ? result.parents : [];
  const bones = [];
  const addBone = (parent, child) => {
    if (parent >= 0 && child >= 0 && parent < jointCount && child < jointCount && parent !== child) bones.push([parent, child]);
  };
  for (let child = 0; child < jointCount; child++) {
    const parent = Number(parents[child]);
    if (Number.isInteger(parent)) addBone(parent, child);
  }
  if (!bones.length) {
    for (let child = 1; child < jointCount; child++) addBone(child - 1, child);
  }
  const landmarkBones = [
    [0, 3],
    [3, 6],
    [3, 14],
    [3, 42],
    [0, 69],
    [0, 74],
  ];
  for (const [parent, child] of landmarkBones) {
    if (!bones.some(([a, b]) => a === parent && b === child)) addBone(parent, child);
  }
  return bones;
}

export function motionSourceGhostReadableBones(result) {
  const jointCount = Math.max(0, Number(result?.num_joints) || result?.joints?.[0]?.length || 0);
  const readable = [
    [0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6],
    [3, 11], [11, 12], [12, 13], [13, 14],
    [3, 39], [39, 40], [40, 41], [41, 42],
    [0, 67], [67, 68], [68, 69], [69, 70],
    [0, 72], [72, 73], [73, 74], [74, 75],
  ];
  const filtered = readable.filter(([parent, child]) => parent < jointCount && child < jointCount);
  return filtered.length >= 12 ? filtered : motionServerSourceBones(result);
}

export function targetSourceGhostHeight(displayBasis, bounds) {
  const upSpan = Math.max(
    0.25,
    (Number(bounds.max[displayBasis.upAxis]) || 0) - (Number(bounds.min[displayBasis.upAxis]) || 0),
  );
  const targetHeight = 0.92;
  return Math.max(0.28, Math.min(0.72, targetHeight / upSpan));
}

function sampleMotionServerJointFrame(result, sourceFrame = 0) {
  const joints = Array.isArray(result?.joints) ? result.joints : [];
  if (!joints.length) return [];
  const clampedFrame = Math.max(0, Math.min(joints.length - 1, Number(sourceFrame) || 0));
  const from = Math.floor(clampedFrame);
  const to = Math.min(joints.length - 1, Math.ceil(clampedFrame));
  const mix = clampedFrame - from;
  if (from === to || mix <= 0) return joints[from] || [];
  const a = joints[from] || [];
  const b = joints[to] || a;
  const count = Math.min(a.length, b.length);
  return Array.from({ length: count }, (_, index) => {
    const aj = a[index] || [0, 0, 0];
    const bj = b[index] || aj;
    return [
      (Number(aj[0]) || 0) + ((Number(bj[0]) || 0) - (Number(aj[0]) || 0)) * mix,
      (Number(aj[1]) || 0) + ((Number(bj[1]) || 0) - (Number(aj[1]) || 0)) * mix,
      (Number(aj[2]) || 0) + ((Number(bj[2]) || 0) - (Number(aj[2]) || 0)) * mix,
    ];
  });
}

function transformSourceGhostJoint(joint, sourceGhost, mode, rootPosition = null) {
  const sourceRoot = sourceGhost.sourceRoot;
  const basis = sourceGhost.displayBasis;
  const scale = mode === 'overlay' ? sourceGhost.overlayScale : sourceGhost.sidecarScale;
  const base = mode === 'overlay'
    ? [
      Number(rootPosition?.x || 0),
      Math.max(0.04, Number(rootPosition?.y || 0) - 0.18),
      Number(rootPosition?.z || 0),
    ]
    : sourceGhost.sidecarOffset;
  return [
    base[0] + ((Number(joint?.[basis.rightAxis]) || 0) - sourceRoot[basis.rightAxis]) * scale,
    base[1] + ((Number(joint?.[basis.upAxis]) || 0) - sourceGhost.bounds.min[basis.upAxis]) * scale,
    base[2] + ((Number(joint?.[basis.depthAxis]) || 0) - sourceRoot[basis.depthAxis]) * scale,
  ];
}

export function createMotionSourceGhostVisual(result, options = {}) {
  const joints = Array.isArray(result?.joints) ? result.joints : [];
  const jointCount = Math.max(0, Number(result?.num_joints) || joints[0]?.length || 0);
  const rawBones = motionServerSourceBones(result);
  const bones = motionSourceGhostReadableBones(result);
  const group = new THREE.Group();
  group.name = 'motion-source-ghost-root';
  group.userData.kaminosMotionSourceGhost = {
    schema: 'kaminos.motion-source-ghost.v0',
    sourceFormat: 'motion-server-soma77-json',
  };

  const lineGeometry = new THREE.BufferGeometry();
  lineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, bones.length * 2 * 3)), 3));
  const lineMaterial = new THREE.LineBasicMaterial({
    color: 0xf0d28a,
    transparent: true,
    opacity: motionPanelSourceGhostOpacityFromInputs(),
    depthWrite: false,
  });
  const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
  lines.name = 'motion-source-ghost-soma77-bones';
  lines.renderOrder = 12;
  group.add(lines);

  const pointGeometry = new THREE.BufferGeometry();
  pointGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, jointCount * 3)), 3));
  const pointMaterial = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 0.052,
    transparent: true,
    opacity: Math.min(0.72, motionPanelSourceGhostOpacityFromInputs() * 1.2),
    depthWrite: false,
  });
  const points = new THREE.Points(pointGeometry, pointMaterial);
  points.name = 'motion-source-ghost-soma77-joints';
  points.renderOrder = 13;
  group.add(points);

  const bounds = motionServerJointBounds(result);
  const displayBasis = inferMotionSourceGhostAxes(result, bounds);
  const sourceRoot = motionServerSourceRoot(result);
  const sidecarScale = targetSourceGhostHeight(displayBasis, bounds);
  const sourceGhost = {
    schema: 'kaminos.motion-source-ghost.v0',
    group,
    lines,
    points,
    result,
    bones,
    rawBoneCount: rawBones.length,
    jointCount,
    bounds,
    displayBasis,
    sourceRoot,
    sidecarScale,
    overlayScale: sidecarScale * 0.48,
    sidecarOffset: [-1.18, 0.015, 0.05],
    mode: options.mode || motionPanelSourceGhostModeFromInputs(),
    opacity: options.opacity ?? motionPanelSourceGhostOpacityFromInputs(),
    lastDebug: null,
  };
  updateMotionSourceGhostFrame(sourceGhost, result, 0, { mode: sourceGhost.mode, opacity: sourceGhost.opacity });
  return sourceGhost;
}

export function updateMotionSourceGhostFrame(sourceGhost, result, sourceFrame = 0, options = {}) {
  const mode = options.mode || sourceGhost?.mode || 'sidecar';
  const opacity = Math.max(0.02, Math.min(0.95, Number(options.opacity ?? sourceGhost?.opacity ?? 0.38)));
  if (!sourceGhost || !result || mode === 'hidden') {
    if (sourceGhost?.group) sourceGhost.group.visible = false;
    const hiddenDebug = {
      schema: 'kaminos.motion-source-ghost.v0',
      available: !!sourceGhost,
      visible: false,
      mode,
      opacity,
      sourceFrame: Number((Number(sourceFrame) || 0).toFixed(5)),
      sourceFrameSharedWithOrb: false,
    };
    if (sourceGhost) sourceGhost.lastDebug = hiddenDebug;
    return hiddenDebug;
  }
  const frame = sampleMotionServerJointFrame(result, sourceFrame);
  const jointCount = Math.min(sourceGhost.jointCount, frame.length);
  const rootPosition = options.rootPosition || null;
  sourceGhost.mode = mode;
  sourceGhost.opacity = opacity;
  sourceGhost.group.visible = jointCount > 0;
  sourceGhost.lines.material.opacity = opacity;
  sourceGhost.points.material.opacity = Math.min(0.72, opacity * 1.2);
  const displayMin = [Infinity, Infinity, Infinity];
  const displayMax = [-Infinity, -Infinity, -Infinity];
  const noteDisplayPoint = point => {
    for (let axis = 0; axis < 3; axis++) {
      displayMin[axis] = Math.min(displayMin[axis], point[axis]);
      displayMax[axis] = Math.max(displayMax[axis], point[axis]);
    }
  };
  const linePositions = sourceGhost.lines.geometry.getAttribute('position');
  for (let boneIndex = 0; boneIndex < sourceGhost.bones.length; boneIndex++) {
    const [parent, child] = sourceGhost.bones[boneIndex];
    const a = transformSourceGhostJoint(frame[parent], sourceGhost, mode, rootPosition);
    const b = transformSourceGhostJoint(frame[child], sourceGhost, mode, rootPosition);
    linePositions.setXYZ(boneIndex * 2, a[0], a[1], a[2]);
    linePositions.setXYZ(boneIndex * 2 + 1, b[0], b[1], b[2]);
  }
  linePositions.needsUpdate = true;
  sourceGhost.lines.geometry.computeBoundingSphere();
  const pointPositions = sourceGhost.points.geometry.getAttribute('position');
  for (let i = 0; i < jointCount; i++) {
    const p = transformSourceGhostJoint(frame[i], sourceGhost, mode, rootPosition);
    noteDisplayPoint(p);
    pointPositions.setXYZ(i, p[0], p[1], p[2]);
  }
  pointPositions.needsUpdate = true;
  sourceGhost.points.geometry.computeBoundingSphere();
  const orbSourceFrame = Number(options.orbSourceFrame);
  const frameNumber = Number(sourceFrame) || 0;
  const sourceFrameSharedWithOrb = Number.isFinite(orbSourceFrame) && Math.abs(frameNumber - orbSourceFrame) < 0.0001;
  const debug = {
    schema: 'kaminos.motion-source-ghost.v0',
    available: true,
    visible: sourceGhost.group.visible,
    mode,
    opacity: Number(opacity.toFixed(5)),
    sourceFormat: 'motion-server-soma77-json',
    skeletonType: result.skeleton_type || null,
    upAxis: sourceGhost.displayBasis.upAxis,
    rightAxis: sourceGhost.displayBasis.rightAxis,
    depthAxis: sourceGhost.displayBasis.depthAxis,
    displayBasis: sourceGhost.displayBasis,
    sourceFrame: Number(frameNumber.toFixed(5)),
    orbSourceFrame: Number.isFinite(orbSourceFrame) ? Number(orbSourceFrame.toFixed(5)) : null,
    sourceFrameSharedWithOrb,
    sourceTime: Number((frameNumber / Math.max(1, Number(result.fps) || 30)).toFixed(5)),
    jointCount,
    boneCount: sourceGhost.bones.length,
    rawBoneCount: sourceGhost.rawBoneCount,
    renderedBoneCount: sourceGhost.bones.length,
    rootObjectName: sourceGhost.group.name,
    lineObjectName: sourceGhost.lines.name,
    pointsObjectName: sourceGhost.points.name,
    sidecarScale: Number(sourceGhost.sidecarScale.toFixed(5)),
    overlayScale: Number(sourceGhost.overlayScale.toFixed(5)),
    displayBounds: {
      min: displayMin.map(value => Number((Number.isFinite(value) ? value : 0).toFixed(5))),
      max: displayMax.map(value => Number((Number.isFinite(value) ? value : 0).toFixed(5))),
      span: displayMax.map((value, axis) => Number(((Number.isFinite(value) ? value : 0) - (Number.isFinite(displayMin[axis]) ? displayMin[axis] : 0)).toFixed(5))),
    },
  };
  sourceGhost.lastDebug = debug;
  return debug;
}

export async function createGeneratedPoseTemporalScene({ force = false, clipId = null, registryUrl = null, generatedInput = null, sourceResult = null } = {}) {
  if (motionTemporalState?.active && !force) return motionTemporalState;
  disposeMotionAgencyScene();
  disposeMotionDecisionScene();
  disposeMotionPhraseControlScene();
  disposeMotionTrackScene();
  disposeMotionOutputMapScene();
  disposeMotionTemporalScene();
  const params = new URLSearchParams(window.location.search);
  const requestedRegistryUrl = generatedInput
    ? (generatedInput.registrySource || 'motion-panel-memory')
    : registryUrl || params.get('kaminos_generated_pose_temporal_registry') || DEFAULT_GENERATED_POSE_TEMPORAL_REGISTRY_URL;
  const requestedClipId = generatedInput?.id || clipId || params.get('kaminos_generated_pose_temporal_clip') || DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE.id;
  const selectedGeneratedInput = generatedInput || generatedPoseTemporalClipById(
    requestedClipId,
    await loadGeneratedPoseTemporalRegistry(requestedRegistryUrl),
  );
  const harness = buildGeneratedPoseTemporalHarness({
    generatedInput: selectedGeneratedInput,
    fps: 12,
    filmstripFrames: 7,
  });
  const root = new THREE.Group();
  root.name = 'generated-pose-temporal-harness-root';
  root.userData.kaminosGeneratedPoseTemporal = {
    route: MOTION_ROUTE_IDENTITY,
    harnessSchema: harness.schema,
    requestedClipId,
    registryClipId: harness.registryClipId,
    registrySource: harness.registrySource,
    sourceRoute: harness.sourceRoute,
    sourceFormat: harness.sourceFormat,
    sampleCount: harness.sampleCount,
  };

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(4.4, 3.2, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x11161c, transparent: true, opacity: 0.36, side: THREE.DoubleSide })
  );
  floor.name = 'generated-pose-temporal-floor';
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, -0.012, 0.1);
  root.add(floor);

  const visual = makeMotionDecisionVisual({
    id: `generated-pose-temporal-${harness.registryClipId || harness.track.id}`,
    label: harness.track.label || 'Kimodo Temporal Clip',
    color: '#f0b184',
    origin: [0, 0, 0],
    plan: null,
  });
  const compressionRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.28, 0.01, 8, 72),
    new THREE.MeshBasicMaterial({ color: 0xf0d28a, transparent: true, opacity: 0.46 })
  );
  compressionRing.name = 'generated-pose-temporal-compression-ring';
  compressionRing.rotation.x = -Math.PI / 2;
  visual.group.add(compressionRing);
  visual.compressionRing = compressionRing;
  visual.track = harness.track;
  visual.behaviorReadout = createWorldSpaceBehaviorReadout({ color: '#f0d28a' });
  root.add(visual.group);
  root.add(visual.target);
  root.add(visual.behaviorReadout.group);
  const sourceGhost = sourceResult
    ? createMotionSourceGhostVisual(sourceResult, {
      mode: motionPanelSourceGhostModeFromInputs(),
      opacity: motionPanelSourceGhostOpacityFromInputs(),
    })
    : null;
  if (sourceGhost) root.add(sourceGhost.group);

  scene.add(root);
  motionTemporalState = {
    schema: 'kaminos.generated-pose-temporal-route.v0',
    active: true,
    route: MOTION_ROUTE_IDENTITY,
    root,
    harness,
    track: harness.track,
    requestedClipId,
    registryClipId: harness.registryClipId,
    registrySource: harness.registrySource,
    visual,
    sourceResult,
    sourceGhost,
    duration: harness.duration,
    startedAt: performance.now() / 1000,
    timeScale: motionPanelSpeedFromInputs(),
    frameCount: 0,
    maxEffort: 0,
    maxBowCompression: harness.metrics.maxBowCompression,
    horizontalDisplayScale: Math.min(2.2, Math.max(0.28, 1.65 / Math.max(0.75, harness.metrics.rootTravel || 1))),
    verticalDisplayScale: 5.0,
    targetContext: { id: 'generated-pose-temporal-attention-target', kind: 'attention-anchor' },
    anchorContext: { id: 'generated-pose-temporal-stage-anchor', kind: 'spawn-anchor' },
    behaviorVisibility: 'inspectable-not-canvas-label',
    lastActors: [],
    lastTemporalSample: null,
    lastBehaviorState: null,
    lastBehaviorReadout: null,
    lastSourceGhost: null,
  };
  updateGeneratedPoseTemporalFrame(performance.now() / 1000);
  updateMotionAgencyReadout();
  frameMotionAgencyCamera();
  setInfo(`Generated pose temporal harness spawned: ${harness.track.label}`);
  return motionTemporalState;
}

export function updateMotionAgencyFrame(nowSeconds = performance.now() / 1000) {
  if (!motionAgencyState?.active) return false;
  const localTime = nowSeconds - motionAgencyState.startedAt;
  motionAgencyState.frameCount += 1;
  const nextActors = [];
  for (const visual of motionAgencyState.actorVisuals) {
    const sample = sampleMotionClip(visual.clip, localTime);
    const rootPosition = new THREE.Vector3(
      visual.actor.origin[0] + sample.root[0],
      visual.actor.origin[1] + sample.root[1] + 0.16,
      visual.actor.origin[2] + sample.root[2],
    );
    const attention = new THREE.Vector3(
      visual.actor.origin[0] + sample.attention[0],
      visual.actor.origin[1] + sample.attention[1] + 0.16,
      visual.actor.origin[2] + sample.attention[2],
    );
    const facing = new THREE.Vector3(...sample.facing).normalize();
    visual.group.position.copy(rootPosition);
    visual.group.lookAt(attention);
    const effortScale = 0.9 + sample.effort * 0.34;
    visual.body.scale.set(0.92 + sample.effort * 0.12, effortScale, 0.92 + sample.effort * 0.24);
    visual.eye.position.copy(facing.multiplyScalar(0.18));
    visual.body.material.emissive.copy(visual.baseColor).multiplyScalar(0.12 + sample.effort * 0.32);
    motionAgencyState.maxEffort = Math.max(motionAgencyState.maxEffort, sample.effort);
    nextActors.push({
      id: visual.actor.id,
      label: visual.actor.label,
      requestedClipId: visual.actor.requestedClipId,
      effectiveClipId: visual.actor.effectiveClipId,
      fallbackUsed: visual.actor.fallbackUsed,
      fallbackReason: visual.actor.fallbackReason,
      intent: visual.actor.effectiveClipIntent,
      root: rootPosition.toArray().map(value => Number(value.toFixed(5))),
      facing: sample.facing.map(value => Number(value.toFixed(5))),
      attention: attention.toArray().map(value => Number(value.toFixed(5))),
      effort: Number(sample.effort.toFixed(5)),
      scale: Number(sample.scale.toFixed(5)),
      color: visual.actor.color,
    });
  }
  motionAgencyState.lastActors = nextActors;
  updateMotionAgencyReadout();
  return true;
}

export function updateMotionDecisionFrame(nowSeconds = performance.now() / 1000) {
  if (!motionDecisionState?.active) return false;
  const duration = motionDecisionState.comparison.duration;
  const localTime = (nowSeconds - motionDecisionState.startedAt) % duration;
  motionDecisionState.frameCount += 1;
  const nextActors = [];
  for (const visual of motionDecisionState.actorVisuals) {
    const sample = sampleMotionPlan(visual.plan, localTime);
    const rootPosition = new THREE.Vector3(
      visual.origin[0] + sample.root[0],
      visual.origin[1] + sample.root[1] + 0.2,
      visual.origin[2] + sample.root[2],
    );
    const attention = new THREE.Vector3(
      visual.origin[0] + sample.attention[0],
      visual.origin[1] + sample.attention[1] + 0.18,
      visual.origin[2] + sample.attention[2],
    );
    const facing = new THREE.Vector3(...sample.facing).normalize();
    const displayedFacing = attention.clone().sub(rootPosition).normalize();
    visual.group.position.copy(rootPosition);
    visual.group.lookAt(attention);
    const effort = sample.effort;
    visual.body.scale.fromArray(motionPhraseBodyScale(sample));
    visual.group.updateMatrixWorld(true);
    const faceCueWorld = rootPosition.clone().add(displayedFacing.multiplyScalar(0.21 + effort * 0.025));
    visual.eye.position.copy(visual.group.worldToLocal(faceCueWorld));
    visual.body.material.emissive.copy(visual.baseColor).multiplyScalar(0.12 + effort * 0.34);
    visual.target.scale.setScalar(sample.phase === 'notice' || sample.phase === 'anticipate' ? 1.35 : 1);
    for (let i = 0; i < visual.trail.length; i++) {
      const trailTime = Math.max(0, localTime - (i + 1) * 0.12);
      const trailSample = sampleMotionPlan(visual.plan, trailTime);
      const dot = visual.trail[i];
      dot.visible = true;
      dot.position.set(
        trailSample.root[0] - sample.root[0],
        trailSample.root[1] - sample.root[1],
        trailSample.root[2] - sample.root[2],
      );
      dot.material.opacity = Math.max(0.04, 0.26 - i * 0.026);
    }
    motionDecisionState.maxEffort = Math.max(motionDecisionState.maxEffort, effort);
    nextActors.push({
      id: visual.id,
      label: visual.label,
      planId: visual.plan.id,
      intent: visual.plan.intent,
      phase: sample.phase,
      root: rootPosition.toArray().map(value => Number(value.toFixed(5))),
      facing: sample.facing.map(value => Number(value.toFixed(5))),
      displayFacing: attention.clone().sub(rootPosition).normalize().toArray().map(value => Number(value.toFixed(5))),
      attention: attention.toArray().map(value => Number(value.toFixed(5))),
      effort: Number(effort.toFixed(5)),
      scale: Number(sample.scale.toFixed(5)),
      color: visual.color,
    });
  }
  motionDecisionState.lastActors = nextActors;
  updateMotionAgencyReadout();
  return true;
}

export function updateMotionPhraseControlFrame(nowSeconds = performance.now() / 1000) {
  if (!motionPhraseControlState?.active) return false;
  const state = motionPhraseControlState;
  const visual = state.visual;
  const duration = Math.max(0.1, state.duration || state.controlled.plan.duration);
  const localTime = (nowSeconds - state.startedAt) % duration;
  state.frameCount += 1;
  const sample = sampleMotionPlan(visual.plan, localTime);
  const rootPosition = new THREE.Vector3(
    visual.origin[0] + sample.root[0],
    visual.origin[1] + sample.root[1] + 0.2,
    visual.origin[2] + sample.root[2],
  );
  const attention = new THREE.Vector3(
    visual.origin[0] + sample.attention[0],
    visual.origin[1] + sample.attention[1] + 0.18,
    visual.origin[2] + sample.attention[2],
  );
  const facing = new THREE.Vector3(...sample.facing).normalize();
  visual.group.position.copy(rootPosition);
  visual.group.lookAt(attention);
  const effort = sample.effort;
  visual.body.scale.fromArray(motionPhraseBodyScale(sample));
  visual.eye.position.copy(facing.multiplyScalar(0.21 + effort * 0.025));
  visual.body.material.emissive.copy(visual.baseColor).multiplyScalar(0.12 + effort * 0.34);
  visual.target.scale.setScalar(sample.phase === 'notice' || sample.phase === 'anticipate' ? 1.35 : 1);
  for (let i = 0; i < visual.trail.length; i++) {
    const trailTime = Math.max(0, localTime - (i + 1) * 0.12);
    const trailSample = sampleMotionPlan(visual.plan, trailTime);
    const dot = visual.trail[i];
    dot.visible = true;
    dot.position.set(
      trailSample.root[0] - sample.root[0],
      trailSample.root[1] - sample.root[1],
      trailSample.root[2] - sample.root[2],
    );
    dot.material.opacity = Math.max(0.04, 0.26 - i * 0.026);
  }
  state.maxEffort = Math.max(state.maxEffort, effort);
  state.lastActors = [{
    id: visual.id,
    label: visual.label,
    planId: visual.plan.id,
    intent: visual.plan.intent,
    phase: sample.phase,
    root: rootPosition.toArray().map(value => Number(value.toFixed(5))),
    facing: sample.facing.map(value => Number(value.toFixed(5))),
    attention: attention.toArray().map(value => Number(value.toFixed(5))),
    effort: Number(effort.toFixed(5)),
    scale: Number(sample.scale.toFixed(5)),
    color: visual.color,
  }];
  updateMotionAgencyReadout();
  return true;
}

export function updateGeneratedPoseOutputMapFrame(nowSeconds = performance.now() / 1000) {
  if (!motionOutputMapState?.active) return false;
  const state = motionOutputMapState;
  const visual = state.visual;
  const localTime = (nowSeconds - state.startedAt) % state.duration;
  const frameIndex = Math.min(
    state.harness.frames.length - 1,
    Math.max(0, Math.round(localTime * state.harness.fps)),
  );
  const actor = state.harness.frames[frameIndex].actors[0];
  const rootPosition = new THREE.Vector3(actor.root[0], actor.root[1], actor.root[2]);
  const attention = new THREE.Vector3(actor.attention[0], actor.attention[1], actor.attention[2]);
  const facing = new THREE.Vector3(...actor.facing).normalize();
  visual.group.position.copy(rootPosition);
  visual.group.lookAt(attention);
  visual.group.rotation.z += actor.bodyLean;
  visual.body.scale.set(actor.bodyScale[0], actor.bodyScale[1], actor.bodyScale[2]);
  visual.group.updateMatrixWorld(true);
  const faceCueWorld = rootPosition.clone().add(facing.multiplyScalar(0.25 + actor.faceCueLead * 0.12));
  visual.eye.position.copy(visual.group.worldToLocal(faceCueWorld));
  visual.aura.scale.setScalar(actor.auraRadius);
  visual.aura.material.opacity = Math.min(0.36, 0.1 + actor.auraRadius * 0.08 + actor.eventPulse * 0.08);
  visual.footfall.scale.setScalar(0.75 + actor.footfallPulse * 1.15);
  visual.footfall.material.opacity = Math.min(0.86, 0.24 + actor.footfallPulse * 0.48);
  visual.body.material.emissive.copy(visual.baseColor).multiplyScalar(0.12 + actor.trailAccent * 0.28);
  visual.target.position.copy(attention);
  visual.target.scale.setScalar(0.8 + actor.faceCueLead * 0.72 + actor.eventPulse * 0.32);
  visual.target.material.opacity = Math.min(0.95, 0.34 + actor.faceCueLead * 0.6);
  for (let i = 0; i < visual.trail.length; i++) {
    const trailIndex = Math.max(0, frameIndex - (i + 1) * 3);
    const trailActor = state.harness.frames[trailIndex].actors[0];
    const dot = visual.trail[i];
    dot.visible = true;
    dot.position.set(trailActor.root[0], trailActor.root[1], trailActor.root[2]);
    dot.scale.setScalar(0.72 + actor.trailAccent * 1.5);
    dot.material.opacity = Math.max(0.035, actor.trailAccent * (0.42 - i * 0.032));
  }
  state.frameCount += 1;
  state.lastActors = [{
    id: actor.id,
    label: actor.label,
    intent: actor.intent,
    status: actor.status,
    root: actor.root,
    facing: actor.facing,
    attention: actor.attention,
    scale: actor.scale,
    bodyScale: actor.bodyScale,
    bodyLean: actor.bodyLean,
    auraRadius: actor.auraRadius,
    trailAccent: actor.trailAccent,
    footfallPulse: actor.footfallPulse,
    faceCueLead: actor.faceCueLead,
    eventPulse: actor.eventPulse,
    event: actor.event,
    color: actor.color,
  }];
  updateMotionAgencyReadout();
  return true;
}

export function updateGeneratedPoseTemporalFrame(nowSeconds = performance.now() / 1000) {
  if (!motionTemporalState?.active) return false;
  const state = motionTemporalState;
  const visual = state.visual;
  state.timeScale = motionPanelSpeedFromInputs();
  const localTime = ((nowSeconds - state.startedAt) * state.timeScale) % state.duration;
  const sample = sampleGeneratedPoseTemporalMotion(state.track, localTime);
  const temporalSample = sample.temporalSample || interpolateGeneratedPoseTemporalSample(state.track, localTime);
  const compression = Number(temporalSample?.bowCompression || 0);
  const horizontalDisplayScale = Number(state.horizontalDisplayScale || 2.2);
  const verticalDisplayScale = Number(state.verticalDisplayScale || 5.0);
  const rootPosition = new THREE.Vector3(sample.root[0] * horizontalDisplayScale, sample.root[1] * verticalDisplayScale + 0.24, sample.root[2] * horizontalDisplayScale);
  const attention = new THREE.Vector3(sample.attention[0] * horizontalDisplayScale, sample.attention[1] * Math.min(2.2, verticalDisplayScale) + 0.24, sample.attention[2] * horizontalDisplayScale);
  const displayedFacing = attention.clone().sub(rootPosition).normalize();
  visual.group.position.copy(rootPosition);
  visual.group.lookAt(attention);
  visual.group.rotation.z += (temporalSample?.chestRoot?.[0] || 0) * 1.8;
  visual.body.scale.set(1 + compression * 0.18, 1.14 - compression * 0.34, 1 + compression * 0.46);
  visual.group.updateMatrixWorld(true);
  const faceCueWorld = rootPosition.clone().add(displayedFacing.multiplyScalar(0.22 + sample.effort * 0.02));
  visual.eye.position.copy(visual.group.worldToLocal(faceCueWorld));
  visual.body.material.emissive.copy(visual.baseColor).multiplyScalar(0.12 + sample.effort * 0.22 + compression * 0.24);
  visual.target.position.copy(attention);
  visual.target.material.opacity = 0.34 + compression * 0.58;
  visual.target.scale.setScalar(0.68 + compression * 1.1);
  visual.compressionRing.scale.setScalar(0.75 + compression * 1.7);
  visual.compressionRing.material.opacity = 0.18 + compression * 0.58;
  for (let i = 0; i < visual.trail.length; i++) {
    const trailTime = Math.max(0, localTime - (i + 1) * 0.12);
    const trailSample = sampleGeneratedPoseTemporalMotion(state.track, trailTime);
    const dot = visual.trail[i];
    dot.visible = true;
    dot.position.set(
      trailSample.root[0] * horizontalDisplayScale - sample.root[0] * horizontalDisplayScale,
      trailSample.root[1] * verticalDisplayScale - sample.root[1] * verticalDisplayScale,
      trailSample.root[2] * horizontalDisplayScale - sample.root[2] * horizontalDisplayScale,
    );
    dot.material.opacity = Math.max(0.04, 0.32 - i * 0.03);
  }
  state.frameCount += 1;
  state.maxEffort = Math.max(state.maxEffort, sample.effort);
  state.lastTemporalSample = temporalSample;
  const behaviorState = buildGeneratedPoseTemporalBehaviorState({
    track: state.track,
    sample,
    temporalSample,
    target: state.targetContext,
    anchor: state.anchorContext,
  });
  state.lastBehaviorState = behaviorState;
  const behaviorReadout = updateWorldSpaceBehaviorReadout(
    visual.behaviorReadout,
    behaviorState,
    rootPosition,
    displayedFacing,
    sample.effort,
  );
  state.lastBehaviorReadout = behaviorReadout;
  const sourceGhost = state.sourceGhost
    ? updateMotionSourceGhostFrame(state.sourceGhost, state.sourceResult, temporalSample?.sourceFrame ?? 0, {
      mode: motionPanelSourceGhostModeFromInputs(),
      opacity: motionPanelSourceGhostOpacityFromInputs(),
      rootPosition,
      orbSourceFrame: temporalSample?.sourceFrame ?? null,
    })
    : {
      schema: 'kaminos.motion-source-ghost.v0',
      available: false,
      visible: false,
      mode: motionPanelSourceGhostModeFromInputs(),
      opacity: motionPanelSourceGhostOpacityFromInputs(),
      sourceFrame: temporalSample?.sourceFrame ?? null,
      sourceFrameSharedWithOrb: false,
    };
  state.lastSourceGhost = sourceGhost;
  state.lastActors = [{
    id: visual.id,
    label: visual.label,
    intent: state.track.intent,
    behaviorState,
    behaviorReadout,
    sourceGhost,
    behaviorStateLabel: behaviorState.state,
    phase: sample.phase,
    root: rootPosition.toArray().map(value => Number(value.toFixed(5))),
    facing: sample.facing.map(value => Number(value.toFixed(5))),
    displayFacing: displayedFacing.toArray().map(value => Number(value.toFixed(5))),
    attention: attention.toArray().map(value => Number(value.toFixed(5))),
    effort: Number(sample.effort.toFixed(5)),
    scale: Number(sample.scale.toFixed(5)),
    bowCompression: Number(compression.toFixed(5)),
    sourceFrame: temporalSample?.sourceFrame ?? null,
    sourceTime: temporalSample?.time ?? null,
    sourceBracket: temporalSample?.bracket ?? null,
    sourceInterpolation: temporalSample?.interpolation ?? null,
    timeScale: Number(state.timeScale.toFixed(5)),
    horizontalDisplayScale: Number(horizontalDisplayScale.toFixed(5)),
    verticalDisplayScale: Number(verticalDisplayScale.toFixed(5)),
    color: visual.color,
    sampler: temporalSample?.sampler ?? null,
  }];
  updateMotionAgencyReadout();
  return true;
}

export function updateMotionTrackFrame(nowSeconds = performance.now() / 1000) {
  if (!motionTrackState?.active) return false;
  const state = motionTrackState;
  const duration = Math.max(0.1, state.duration || state.track.duration);
  const localTime = (nowSeconds - state.startedAt) % duration;
  state.frameCount += 1;
  const nextActors = [];
  for (const visual of state.actorVisuals) {
    const variant = visual.variant;
    const track = variant.track || state.track;
    const verticalDisplayScale = Number(variant.verticalDisplayScale || 1);
    const sample = variant.id === 'phrase_baseline'
      ? sampleMotionPlan(DEFAULT_DECISION_MOTION_PLAN, localTime)
      : sampleMotionTrack(track, localTime, { mode: visual.mode });
    const displayedRootY = visual.origin[1] + sample.root[1] * verticalDisplayScale + 0.2;
    const displayedAttentionY = visual.origin[1]
      + sample.root[1] * verticalDisplayScale
      + (sample.attention[1] - sample.root[1])
      + 0.18;
    const rootPosition = new THREE.Vector3(
      visual.origin[0] + sample.root[0],
      displayedRootY,
      visual.origin[2] + sample.root[2],
    );
    const attention = new THREE.Vector3(
      visual.origin[0] + sample.attention[0],
      displayedAttentionY,
      visual.origin[2] + sample.attention[2],
    );
    const facing = new THREE.Vector3(...sample.facing).normalize();
    const displayedFacing = attention.clone().sub(rootPosition).normalize();
    visual.group.position.copy(rootPosition);
    visual.group.lookAt(attention);
    const effort = sample.effort;
    visual.body.scale.fromArray(motionPhraseBodyScale(sample));
    visual.group.updateMatrixWorld(true);
    const faceCueWorld = rootPosition.clone().add(displayedFacing.multiplyScalar(0.21 + effort * 0.025));
    visual.eye.position.copy(visual.group.worldToLocal(faceCueWorld));
    visual.body.material.emissive.copy(visual.baseColor).multiplyScalar(0.12 + effort * 0.34);
    visual.target.position.copy(attention);
    const emphasizedTarget = variant.id === 'track_mass_attention' || variant.id === 'generated_dip_wave';
    visual.target.material.opacity = emphasizedTarget ? 0.92 : 0.34;
    visual.target.scale.setScalar(emphasizedTarget ? 1.3 : 0.68);
    for (let i = 0; i < visual.trail.length; i++) {
      const trailTime = Math.max(0, localTime - (i + 1) * 0.12);
      const trailSample = variant.id === 'phrase_baseline'
        ? sampleMotionPlan(DEFAULT_DECISION_MOTION_PLAN, trailTime)
        : sampleMotionTrack(track, trailTime, { mode: visual.mode });
      const dot = visual.trail[i];
      dot.visible = true;
      dot.position.set(
        trailSample.root[0] - sample.root[0],
        (trailSample.root[1] - sample.root[1]) * verticalDisplayScale,
        trailSample.root[2] - sample.root[2],
      );
      dot.material.opacity = Math.max(0.04, 0.26 - i * 0.026);
    }
    state.maxEffort = Math.max(state.maxEffort, effort);
    nextActors.push({
      id: visual.id,
      label: visual.label,
      variantId: variant.id,
      intent: variant.id === 'phrase_baseline' ? DEFAULT_DECISION_MOTION_PLAN.intent : track.intent,
      phase: sample.phase,
      root: rootPosition.toArray().map(value => Number(value.toFixed(5))),
      facing: sample.facing.map(value => Number(value.toFixed(5))),
      displayFacing: attention.clone().sub(rootPosition).normalize().toArray().map(value => Number(value.toFixed(5))),
      attention: attention.toArray().map(value => Number(value.toFixed(5))),
      effort: Number(effort.toFixed(5)),
      scale: Number(sample.scale.toFixed(5)),
      verticalDisplayScale,
      rawRoot: sample.root,
      rawAttention: sample.attention,
      headRootSeparation: Number(sample.headRootSeparation || 0),
      attentionMassContrast: Number(sample.attentionMassContrast || 0),
      color: visual.color,
    });
  }
  state.lastActors = nextActors;
  updateMotionAgencyReadout();
  return true;
}

function setMotionPanelTemporalStatus(message, color = '#777') {
  const status = document.getElementById('motion-panel-temporal-status');
  if (!status) return;
  status.textContent = message;
  status.style.color = color;
  const legacyStatus = document.getElementById('motion-status');
  if (legacyStatus && legacyStatus !== status) {
    legacyStatus.textContent = message;
    legacyStatus.style.color = color;
  }
}

export function wireMotionPanelSlider(id, suffix = '') {
  const input = document.getElementById(id);
  const label = document.getElementById(`${id}-val`);
  if (!input || !label) return;
  const update = () => {
    if (typeof suffix === 'function') label.textContent = suffix(Number(input.value));
    else label.textContent = `${input.value}${suffix}`;
  };
  input.addEventListener('input', update);
  update();
}

export function motionPromptValueForPreview() {
  return String(
    document.getElementById('motion-panel-prompt')?.value
    || document.getElementById('motion-prompt')?.value
    || ''
  ).trim();
}

function motionPreviewNumberFromInputs(panelId, legacyId, fallback) {
  const value = Number(
    document.getElementById(panelId)?.value
    ?? document.getElementById(legacyId)?.value
    ?? fallback
  );
  return Number.isFinite(value) ? value : fallback;
}

export async function previewMotionPanelTemporalFixture() {
  const result = await window.kaminosPreviewMotionServerResult(DEFAULT_MOTION_SERVER_RESULT_FIXTURE, {
    id: 'panel_lerm_creep_temporal_v0',
    label: 'Panel Lerm Creep',
    sourceRoute: 'motion-server:fixture/kaminos_motion_panel_temporal_fixture',
  });
  setInfo('Motion panel fixture previewed on temporal orb');
  return result;
}

export async function generateMotionPanelTemporalPreview() {
  const serverUrl = String(document.getElementById('motion-panel-server-url')?.value || 'http://localhost:8098').replace(/\/+$/, '');
  const prompt = motionPromptValueForPreview();
  if (!prompt) {
    setMotionPanelTemporalStatus('Prompt required', '#ef5350');
    return null;
  }
  const duration = motionPreviewNumberFromInputs('motion-panel-duration', 'motion-duration', 6);
  const steps = motionPreviewNumberFromInputs('motion-panel-steps', 'motion-steps', 100);
  const buttons = [
    document.getElementById('motion-panel-generate-preview'),
    document.getElementById('motion-gen-btn'),
  ].filter(Boolean);
  for (const button of buttons) button.disabled = true;
  setMotionPanelTemporalStatus('Generating motion...', '#42a5f5');
  try {
    const response = await fetch(`${serverUrl}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, duration, steps }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data.error || `motion server returned ${response.status}`);
    const id = `panel_${prompt.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 42) || 'generated'}_temporal_v0`;
    const result = await window.kaminosPreviewMotionServerResult(data, {
      id,
      label: prompt,
      sourceRoute: `motion-server:${serverUrl}/generate`,
      sourceModel: data.model || 'kimodo',
    });
    setInfo(`Motion panel generated clip previewed: ${prompt.slice(0, 48)}`);
    return result;
  } catch (error) {
    setMotionPanelTemporalStatus(`Motion bridge failed: ${error.message}`, '#ef5350');
    throw error;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

export function motionPanelExportSettingsFromInputs() {
  const tileWidth = Math.max(160, Math.min(1440, Number(document.getElementById('motion-panel-export-resolution')?.value) || 560));
  const frames = Math.max(1, Number(document.getElementById('motion-panel-export-frames')?.value) || 12);
  const columns = Math.max(1, Number(document.getElementById('motion-panel-export-columns')?.value) || 4);
  const intervalMs = Math.max(60, Math.min(1200, Math.round(1000 / 6)));
  return {
    schema: 'kaminos.motion-panel-current-view-export-settings.v0',
    tileWidth,
    frames,
    columns,
    intervalMs,
  };
}

export function motionPanelExportReferenceModeFromInputs() {
  const mode = String(document.getElementById('motion-panel-export-reference')?.value || 'current');
  return mode === 'hidden' || mode === 'overlay' || mode === 'sidecar' ? mode : 'current';
}

function setMotionPanelSourceGhostModeValue(mode) {
  const select = document.getElementById('motion-panel-source-ghost-mode');
  if (!select) return null;
  select.value = mode === 'overlay' || mode === 'hidden' ? mode : 'sidecar';
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return select.value;
}

export function applyMotionPanelExportReferenceOverride() {
  const requestedMode = motionPanelExportReferenceModeFromInputs();
  const previousMode = motionPanelSourceGhostModeFromInputs();
  const effectiveMode = requestedMode === 'current'
    ? previousMode
    : setMotionPanelSourceGhostModeValue(requestedMode);
  return {
    schema: 'kaminos.motion-panel-export-reference-override.v0',
    requestedMode,
    previousMode,
    effectiveMode: effectiveMode || previousMode,
    applied: requestedMode !== 'current' && !!effectiveMode,
  };
}

export function restoreMotionPanelExportReferenceOverride(referenceRestore) {
  if (!referenceRestore?.applied) return motionPanelSourceGhostModeFromInputs();
  return setMotionPanelSourceGhostModeValue(referenceRestore.previousMode) || motionPanelSourceGhostModeFromInputs();
}

export function motionPanelCurrentViewCameraEvidence() {
  camera?.updateMatrixWorld?.();
  return {
    schema: 'kaminos.motion-panel-current-view-camera.v0',
    position: camera?.position?.toArray?.().map(value => Number(value.toFixed(5))) || null,
    target: controls?.target?.toArray?.().map(value => Number(value.toFixed(5))) || null,
    fov: Number(camera?.fov || 0),
    zoom: Number(camera?.zoom || 1),
  };
}

function motionPanelSafeExportFilename(prompt = '') {
  const slug = String(prompt || 'motion')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'motion';
  return `kaminos-motion-current-view-${slug}.png`;
}

function loadMotionPanelExportImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load captured current-view frame'));
    image.src = dataUrl;
  });
}

async function captureMotionPanelRendererFrame(label, index) {
  if (!renderer?.domElement || !camera || !scene) throw new Error('Renderer/camera scene unavailable');
  const canvas = renderer.domElement;
  const width = Math.max(1, canvas.width || Math.round(canvas.clientWidth || 1));
  const height = Math.max(1, canvas.height || Math.round(canvas.clientHeight || 1));
  const dataUrl = canvas.toDataURL('image/png');
  if (!String(dataUrl).startsWith('data:image/png;base64,')) throw new Error('Renderer canvas export did not produce a PNG data URL');
  return {
    schema: 'kaminos.motion-panel-current-view-frame.v0',
    index,
    label,
    dataUrl,
    width,
    height,
    camera: motionPanelCurrentViewCameraEvidence(),
    behaviorState: motionTemporalState?.lastBehaviorState?.state || null,
    behaviorPhase: motionTemporalState?.lastBehaviorState?.phase || null,
    sourceFrame: motionTemporalState?.lastActors?.[0]?.sourceFrame ?? null,
  };
}

export async function exportMotionPanelCurrentViewFilmstrip() {
  const settings = motionPanelExportSettingsFromInputs();
  const button = document.getElementById('motion-panel-export-view');
  const prompt = motionPromptValueForPreview();
  const referenceRestore = applyMotionPanelExportReferenceOverride();
  if (button) button.disabled = true;
  const referenceLabel = referenceRestore.requestedMode === 'current' ? 'current reference' : `${referenceRestore.effectiveMode} reference`;
  setMotionPanelTemporalStatus(`Exporting current view (${referenceLabel})...`, '#42a5f5');
  try {
    const frames = [];
    for (let index = 0; index < settings.frames; index++) {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      frames.push(await captureMotionPanelRendererFrame(`frame-${index}`, index));
      if (index < settings.frames - 1) await new Promise(resolve => setTimeout(resolve, settings.intervalMs));
    }
    const sourceWidth = frames[0]?.width || renderer.domElement.width;
    const sourceHeight = frames[0]?.height || renderer.domElement.height;
    const labelHeight = 46;
    const tileWidth = settings.tileWidth;
    const tileHeight = Math.max(1, Math.round(tileWidth * sourceHeight / sourceWidth));
    const columns = Math.min(settings.columns, frames.length);
    const rows = Math.ceil(frames.length / columns);
    const filmstrip = document.createElement('canvas');
    filmstrip.width = tileWidth * columns;
    filmstrip.height = (tileHeight + labelHeight) * rows;
    const ctx = filmstrip.getContext('2d');
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, filmstrip.width, filmstrip.height);
    ctx.font = '600 14px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'top';
    for (const frame of frames) {
      const image = await loadMotionPanelExportImage(frame.dataUrl);
      const column = frame.index % columns;
      const row = Math.floor(frame.index / columns);
      const x = column * tileWidth;
      const y = row * (tileHeight + labelHeight);
      ctx.drawImage(image, 0, 0, sourceWidth, sourceHeight, x, y + labelHeight, tileWidth, tileHeight);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
      ctx.fillRect(x, y, tileWidth, labelHeight);
      ctx.fillStyle = 'rgba(240, 210, 138, 0.96)';
      const sourceFrame = Number.isFinite(Number(frame.sourceFrame)) ? Number(frame.sourceFrame).toFixed(1) : 'live';
      ctx.fillText(`frame ${String(frame.index).padStart(2, '0')}  source ${sourceFrame}`, x + 10, y + 7);
      ctx.fillStyle = 'rgba(255, 239, 196, 0.86)';
      const state = [frame.behaviorState, frame.behaviorPhase].filter(Boolean).join(' / ') || 'current view';
      ctx.fillText(state.slice(0, 42), x + 10, y + 25);
    }
    const dataUrl = filmstrip.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `kaminos-motion-current-view-${motionPanelSafeExportFilename(prompt).replace(/^kaminos-motion-current-view-/, '')}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    const result = {
      schema: 'kaminos.motion-panel-current-view-filmstrip.v0',
      prompt,
      settings,
      referenceMode: referenceRestore.requestedMode,
      effectiveReferenceMode: referenceRestore.effectiveMode,
      previousReferenceMode: referenceRestore.previousMode,
      referenceOverrideApplied: referenceRestore.applied,
      camera: motionPanelCurrentViewCameraEvidence(),
      width: filmstrip.width,
      height: filmstrip.height,
      frameCount: frames.length,
      columns,
      rows,
      dataUrl,
      downloadName: a.download,
    };
    window.__kaminosMotionPanelLastCurrentViewExport = result;
    setMotionPanelTemporalStatus(`Exported ${frames.length} current-view frame${frames.length === 1 ? '' : 's'}`, '#66bb6a');
    return result;
  } catch (error) {
    setMotionPanelTemporalStatus(`Export failed: ${error.message}`, '#ef5350');
    throw error;
  } finally {
    restoreMotionPanelExportReferenceOverride(referenceRestore);
    if (button) button.disabled = false;
  }
}

export function installMotionPanelWindowNames() {
window.kaminosPreviewMotionServerResult = async function(result, options = {}) {
  const clip = adaptMotionServerResultToGeneratedPoseTemporalClip(result, {
    id: options.id,
    label: options.label,
    sourceRoute: options.sourceRoute || 'motion-server:panel-memory',
    sourceModel: options.sourceModel,
  });
  const state = await createGeneratedPoseTemporalScene({
    force: true,
    generatedInput: clip,
    sourceResult: result,
  });
  setMotionPanelTemporalStatus(`Previewing ${clip.id} (${clip.temporalSamples.length} frames)`, '#66bb6a');
  return {
    schema: 'kaminos.motion-panel-temporal-preview.v0',
    clip,
    state: state?.schema || null,
  };
};
window.generateMotion = generateMotionPanelTemporalPreview;
window.motionPanelCurrentViewCameraEvidence = motionPanelCurrentViewCameraEvidence;

window.kaminosMotionAgencyDebugState = function() {
  const state = motionAgencyState;
  const resolution = state?.fixture?.routeResolution || null;
  return {
    schema: 'kaminos.motion-agency-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.actorVisuals?.length || 0,
    clipSource: state?.fixture?.fixtureSource || null,
    requestedClipIds: resolution?.requestedClipIds || [],
    effectiveClipIds: resolution?.effectiveClipIds || [],
    fallbackCount: resolution?.fallbackCount || 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(state?.maxEffort || 0),
    actors: state?.lastActors || [],
  };
};

window.kaminosMotionDecisionDebugState = function() {
  const state = motionDecisionState;
  const comparison = state?.comparison || buildMotionDecisionComparison({ duration: DEFAULT_DECISION_MOTION_PLAN.duration, fps: 12 });
  return {
    schema: 'kaminos.motion-decision-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.actorVisuals?.length || 0,
    fallbackCount: 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(state?.maxEffort || comparison.phrased.metrics.maxEffort || 0),
    planId: DEFAULT_DECISION_MOTION_PLAN.id,
    decisionComparison: {
      schema: comparison.schema,
      route: comparison.route,
      naive: {
        actor: comparison.naive.actor,
        metrics: comparison.naive.metrics,
      },
      phrased: {
        actor: comparison.phrased.actor,
        metrics: comparison.phrased.metrics,
      },
      filmstripFrames: comparison.filmstrip.length,
    },
    actors: state?.lastActors || [],
  };
};

window.kaminosMotionPhraseControlDebugState = function() {
  const state = motionPhraseControlState;
  const harness = state?.harness || buildMotionPhraseControlHarness({ duration: 7.2, fps: 12 });
  const controlled = state?.controlled || currentMotionPhraseControlledPlan(DEFAULT_MOTION_PHRASE_CONTROLS);
  return {
    schema: 'kaminos.motion-phrase-control-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.active ? 1 : 0,
    fallbackCount: 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(state?.maxEffort || 0),
    planId: controlled.plan.id,
    basePlanId: controlled.basePlanId,
    effectiveControls: controlled.effectiveControls,
    phaseTimes: controlled.phaseTimes,
    metrics: state?.metrics || null,
    phraseControlHarness: {
      schema: harness.schema,
      route: harness.route,
      basePlanId: harness.basePlanId,
      variants: harness.variants.map(variant => ({
        id: variant.id,
        label: variant.label,
        effectiveControls: variant.effectiveControls,
        metrics: variant.metrics,
      })),
      filmstripFrames: harness.filmstrip.length,
    },
    actors: state?.lastActors || [],
  };
};

window.kaminosMotionTrackDebugState = function() {
  const state = motionTrackState;
  const harness = state?.harness || buildMotionTrackHarness({ duration: DEFAULT_MOTION_TRACK_FIXTURE.duration, fps: 12 });
  return {
    schema: 'kaminos.motion-track-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.actorVisuals?.length || 0,
    fallbackCount: 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(state?.maxEffort || 0),
    trackId: harness.track.id,
    sourceKind: harness.track.sourceKind,
    sourceRoute: harness.track.sourceRoute,
    fps: harness.fps,
    units: harness.track.units,
    upAxis: harness.track.upAxis,
    forwardAxis: harness.track.forwardAxis,
    motionTrackHarness: {
      schema: harness.schema,
      route: harness.route,
      track: {
        schema: harness.track.schema,
        id: harness.track.id,
        sourceKind: harness.track.sourceKind,
        sourceRoute: harness.track.sourceRoute,
        fps: harness.track.fps,
        units: harness.track.units,
      },
      variants: harness.variants.map(variant => ({
        id: variant.id,
        label: variant.label,
        kind: variant.kind,
        attentionMode: variant.attentionMode || variant.id,
        verticalDisplayScale: Number(variant.verticalDisplayScale || 1),
        metrics: variant.metrics,
        attentionLeadDistance: variant.metrics.attentionLeadDistance,
        rootVerticalRange: variant.metrics.rootVerticalRange,
        maxHeadRootSeparation: variant.metrics.maxHeadRootSeparation,
        attentionMassContrast: variant.metrics.attentionMassContrast,
      })),
      filmstripFrames: harness.filmstrip.length,
    },
    actors: state?.lastActors || [],
  };
};

window.kaminosGeneratedMotionTrackDebugState = function() {
  const state = motionTrackState?.generated ? motionTrackState : null;
  const harness = state?.harness || buildGeneratedMotionTrackHarness({ generatedInput: DEFAULT_DIP_WAVE_GENERATED_MOTION_FIXTURE, fps: 12 });
  return {
    schema: 'kaminos.generated-motion-track-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.actorVisuals?.length || 0,
    fallbackCount: 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(state?.maxEffort || 0),
    trackId: harness.track.id,
    sourceKind: harness.track.sourceKind,
    sourceStatus: harness.track.sourceStatus,
    sourceModel: harness.track.sourceModel,
    sourceRoute: harness.track.sourceRoute,
    prompt: harness.track.prompt,
    rawFrameCount: harness.track.rawFrameCount,
    fps: harness.fps,
    units: harness.track.units,
    upAxis: harness.track.upAxis,
    forwardAxis: harness.track.forwardAxis,
    generatedMotionTrackHarness: {
      schema: harness.schema,
      route: harness.route,
      sourceStatus: harness.sourceStatus,
      sourceKind: harness.sourceKind,
      sourceModel: harness.sourceModel,
      sourceRoute: harness.sourceRoute,
      prompt: harness.prompt,
      track: {
        schema: harness.track.schema,
        id: harness.track.id,
        sourceKind: harness.track.sourceKind,
        sourceStatus: harness.track.sourceStatus,
        sourceModel: harness.track.sourceModel,
        sourceRoute: harness.track.sourceRoute,
        prompt: harness.track.prompt,
        rawFrameCount: harness.track.rawFrameCount,
        fps: harness.track.fps,
        units: harness.track.units,
        jointMapping: harness.track.jointMapping,
        extractionAssumptions: harness.track.extractionAssumptions,
      },
      variants: harness.variants.map(variant => ({
        id: variant.id,
        label: variant.label,
        kind: variant.kind,
        attentionMode: variant.attentionMode || variant.id,
        verticalDisplayScale: Number(variant.verticalDisplayScale || 1),
        metrics: variant.metrics,
        attentionLeadDistance: variant.metrics.attentionLeadDistance,
        rootVerticalRange: variant.metrics.rootVerticalRange,
        maxHeadRootSeparation: variant.metrics.maxHeadRootSeparation,
        attentionMassContrast: variant.metrics.attentionMassContrast,
      })),
      filmstripFrames: harness.filmstrip.length,
    },
    actors: state?.lastActors || [],
  };
};

window.kaminosGeneratedPoseOutputMapDebugState = function() {
  const state = motionOutputMapState;
  const harness = state?.harness || buildGeneratedPoseOutputMapHarness({
    outputMap: DEFAULT_GENERATED_POSE_OUTPUT_MAP_FIXTURE,
    fps: 12,
  });
  return {
    schema: 'kaminos.generated-pose-output-map-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.active ? 1 : 0,
    fallbackCount: 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(harness.maxOutputValue || 0),
    maxOutputValue: Number(harness.maxOutputValue || 0),
    strongestOutput: harness.strongestOutput,
    inputSocketCount: harness.inputSocketCount,
    outputSocketCount: harness.outputSocketCount,
    edgeCount: harness.edgeCount,
    sourceStatus: harness.sourceStatus,
    sourceKind: harness.sourceKind,
    sourceRoute: harness.sourceRoute,
    normalizedOutputs: harness.normalizedOutputs,
    generatedPoseOutputMapHarness: {
      schema: harness.schema,
      route: harness.route,
      sourceStatus: harness.sourceStatus,
      sourceKind: harness.sourceKind,
      sourceRoute: harness.sourceRoute,
      outputMap: {
        schema: harness.outputMap.schema,
        ok: harness.outputMap.ok,
        route: harness.outputMap.route,
        source: harness.outputMap.source,
        summary: harness.outputMap.summary,
      },
      inputSocketCount: harness.inputSocketCount,
      outputSocketCount: harness.outputSocketCount,
      edgeCount: harness.edgeCount,
      strongestOutput: harness.strongestOutput,
      maxOutputValue: harness.maxOutputValue,
      normalizedOutputs: harness.normalizedOutputs,
      metrics: harness.metrics,
      filmstripFrames: harness.filmstrip.length,
    },
    actors: state?.lastActors || [],
  };
};

window.kaminosGeneratedPoseTemporalDebugState = function() {
  const state = motionTemporalState;
  const harness = state?.harness || buildGeneratedPoseTemporalHarness({
    generatedInput: DEFAULT_KIMODO_BOW_TEMPORAL_POSE_FIXTURE,
    fps: 12,
  });
  return {
    schema: 'kaminos.generated-pose-temporal-debug.v0',
    route: MOTION_ROUTE_IDENTITY,
    active: !!state?.active,
    actorCount: state?.active ? 1 : 0,
    fallbackCount: 0,
    frameCount: state?.frameCount || 0,
    maxEffort: Number(state?.maxEffort || harness.metrics.maxEffort || 0),
    maxBowCompression: Number(harness.metrics.maxBowCompression || 0),
    sourceKind: harness.sourceKind,
    sourceStatus: harness.sourceStatus,
    sourceModel: harness.sourceModel,
    sourceRoute: harness.sourceRoute,
    sourceFormat: harness.sourceFormat,
    inputSha256: harness.inputSha256,
    requestedClipId: state?.requestedClipId || harness.registryClipId || harness.track.id,
    registryClipId: harness.registryClipId || harness.track.id,
    registrySource: harness.registrySource || null,
    sampleCount: harness.sampleCount,
    sourceFrameStride: harness.sourceFrameStride,
    phaseLabels: harness.metrics.phaseLabels,
    lastTemporalSample: state?.lastTemporalSample || null,
    behaviorState: state?.lastBehaviorState || null,
    behaviorReadout: state?.lastBehaviorReadout || null,
    sourceGhost: state?.lastSourceGhost || {
      schema: 'kaminos.motion-source-ghost.v0',
      available: false,
      visible: false,
      mode: motionPanelSourceGhostModeFromInputs(),
      opacity: motionPanelSourceGhostOpacityFromInputs(),
      sourceFrameSharedWithOrb: false,
    },
    timeScale: Number(state?.timeScale || 1),
    behaviorVisibility: state?.behaviorVisibility || 'inspectable-not-canvas-label',
    generatedPoseTemporalHarness: {
      schema: harness.schema,
      route: harness.route,
      sourceKind: harness.sourceKind,
      sourceStatus: harness.sourceStatus,
      sourceModel: harness.sourceModel,
      sourceRoute: harness.sourceRoute,
      sourceFormat: harness.sourceFormat,
      inputSha256: harness.inputSha256,
      registryClipId: harness.registryClipId || harness.track.id,
      registrySource: harness.registrySource || null,
      sampleCount: harness.sampleCount,
      sourceFrameStride: harness.sourceFrameStride,
      track: {
        schema: harness.track.schema,
        id: harness.track.id,
        sourceKind: harness.track.sourceKind,
        sourceStatus: harness.track.sourceStatus,
        sourceModel: harness.track.sourceModel,
        sourceRoute: harness.track.sourceRoute,
        rawFrameCount: harness.track.rawFrameCount,
        fps: harness.track.fps,
        duration: harness.track.duration,
        jointMapping: harness.track.jointMapping,
        extractionAssumptions: harness.track.extractionAssumptions,
      },
      metrics: harness.metrics,
      filmstripFrames: harness.filmstrip.length,
    },
    actors: state?.lastActors || [],
  };
};
window.exportMotionPanelCurrentViewFilmstrip = exportMotionPanelCurrentViewFilmstrip;
}
