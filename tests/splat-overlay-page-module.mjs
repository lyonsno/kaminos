// kaminos-test: node
// The page's splat family (src/page/splat-overlay.mjs), exercised by calling it. These tests replace assertions
// in tests/scene-contracts.mjs and tests/scene-object-witness-contracts.mjs that read the same code as index.html text.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';

import {
  DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL,
  hybridSplatOverlayModuleUrl,
  hybridSplatOverlayModuleUrlFromSearch,
  hybridSplatOverlayHandleSupportsCrop,
  hybridSplatOverlayProjectionMatrixForPbrnext,
  hybridSplatOverlayProjectionProbe,
  hybridSplatOverlayEnvironmentKind,
  publishHybridSplatRendererControls,
  loadHybridSplatOverlayModule,
  splatRawAssetToPreviewMatrix,
  prepareHybridSplatOverlayHost,
  createSplatCorrectionCropTarget,
  normalizeRendererSceneContextHonoredFields,
  normalizeRendererSceneContextUnsupportedFields,
  normalizeRendererSceneContextHonoredMap,
  normalizeHybridSplatSceneContextTelemetry,
  selectedSplatRecord,
  RENDER_HANDOFF_SCHEMA,
  HybridMeshSplatRoute,
  hybridSplatOverlayIsRendering,
  hybridSplatOverlayCropAppliedByRenderer,
  hybridSplatOverlayDebugState,
  updateHybridSplatViewportControls,
  updateHybridSplatOverlayPanel,
  renderHandoffCapabilities,
  defaultSplatCorrection,
  axisFlipTriplet,
  splatVisualRootFor,
  attachSplatCropTargetToRecord,
  createSplatPointCloudObject,
  installSplatOverlay,
  hybridSplatOverlayState,
  hybridMeshSplatRoute,
  setSplatCorrectionMode,
  splatCorrectionTransformTarget,
  splatRecordRequiresRendererCrop,
  splatOverlayCorrectionIdentity,
  applyHybridSplatOverlayCorrectionIdentity,
  normalizeSplatCorrection,
  composeSplatVisualTransform,
  composeSplatObjectPivotTransform,
  applySplatVisualRootOffset,
  applySplatVisualRootOffsetForObject,
  fetchSplatAssetCorrection,
  cropCenterAndSize,
  cropFromCenterAndSize,
  setSplatCorrectionTargetsFromCorrection,
  splatCorrectionFromTarget,
  setSplatCorrectionDraftDirty,
  updateSplatCorrectionModeUi,
  readSplatCorrectionFields,
  updateSplatCorrectionPanel,
  kaminosSplatAssetRouteFromSearch,
  applySplatPointCloudCropPreview,
  greenroomSplatMetadata,
  setHybridSplatOverlayModuleUrl,
  toggleHybridSplatViewportRenderer,
  updateHybridSplatOverlayFrame,
  startSelectedSplatHybridRenderer,
  stopHybridSplatOverlay,
  reloadSelectedSplatHybridRenderer,
  buildHybridSplatOverlaySceneContextV0,
  buildRenderHandoffV0,
  applySplatCorrectionToRecord,
  syncSplatSceneTransformFromVisual,
  syncSplatCorrectionDraftFromTarget,
  syncSplatCorrectionDraftFromActiveTarget,
  createSplatSceneObjectPlaceholder,
  createSplatSceneObjectPreview,
} from '../src/page/splat-overlay.mjs';
import { SCENE_HDR_PRESETS } from '../src/scene-environment-presets.mjs';
import { createSceneEnvironmentState } from '../src/scene-environment-state.mjs';
import { publishStage, setRenderer, setViewportDisplay } from '../src/workbench-state/stage.mjs';

// The page creates these once and hands them to the stage, where the module reads them. The tests hand over one
// object each the same way.
const workingScene = { activeObjectId: null, objects: [], groups: [] };
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 2, 0.1, 100);
const sceneEnvironment = createSceneEnvironmentState({ presets: SCENE_HDR_PRESETS });
publishStage({ workingScene, scene, camera, sceneEnvironment, waterFeature: { setup: null }, activeSceneStandIns: new Map() });
camera.position.set(1, 2, 8);

/** Runs installSplatOverlay as the page does while it loads, with this address and localStorage, and returns the
 * window it wrote to. */
function install({ search = '', stored = null } = {}) {
  const names = ['window', 'localStorage'], saved = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  const window = { location: { search } };
  const localStorage = { getItem: key => key === 'kaminosHybridSplatOverlayModuleUrl' ? stored : null };
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  put('window', window);
  put('localStorage', localStorage);
  try { installSplatOverlay(); } finally {
    names.forEach((name, i) => { delete globalThis[name]; if (saved[i]) Object.defineProperty(globalThis, name, saved[i]); });
  }
  return window;
}
const installed = install();

// Tests that use the overlay state start by putting its fields back.
function overlayState(overrides = {}) {
  for (const key of Object.keys(hybridSplatOverlayState)) delete hybridSplatOverlayState[key];
  return Object.assign(hybridSplatOverlayState, {
    status: 'idle', error: null, moduleUrl: null, module: null, handle: null, objectId: null,
    lastFrame: null, rendererControlsTelemetry: null, frameCount: 0, ...overrides,
  });
}

const pointCloudRecord = correction => ({
  id: 'splat-1',
  type: 'splat',
  splat: { previewKind: 'point-cloud', bounds: { center: [10, 20, 30], size: [4, 2, 1] }, correction },
});

test('loading creates the overlay state idle, with the module URL from the address, then storage, then the default', () => {
  for (const [from, moduleUrl] of [
    [{ search: '?hybrid_splat_overlay_module_url=%2Ffrom-address.mjs', stored: '/stored.mjs' }, '/from-address.mjs'],
    [{ stored: '/stored.mjs' }, '/stored.mjs'],
    [{}, DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL],
  ]) {
    install(from);
    holds(hybridSplatOverlayState, { status: 'idle', error: null, moduleUrl, handle: null, objectId: null, sceneContextAccepted: false, frameCount: 0 });
  }
});

test('the window names read the overlay that is running now', () => {
  overlayState({ rendererControlsTelemetry: { accepted: true } });
  assert.equal(installed.kaminosHybridSplatOverlayDebugState, hybridSplatOverlayDebugState);
  assert.equal(installed.kaminosPublishHybridSplatRendererControls, publishHybridSplatRendererControls);
  assert.equal(installed.kaminosHybridSplatRendererControlsDebugState(), hybridSplatOverlayState.rendererControlsTelemetry);
  assert.equal(installed.kaminosHybridSplatOverlayProjectionProbe(), null, 'no frame has been drawn');
});

test('the overlay falls back to its default module URL', () => {
  assert.match(DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL, /^https?:\/\/.+/);
  overlayState({ moduleUrl: null });
  assert.equal(hybridSplatOverlayModuleUrl(), DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL);
  overlayState({ moduleUrl: '/custom-overlay.mjs' });
  assert.equal(hybridSplatOverlayModuleUrl(), '/custom-overlay.mjs');
});

test('a smoke URL parameter carries the overlay module URL', t => {
  const saved = globalThis.window;
  t.after(() => { globalThis.window = saved; });
  globalThis.window = { location: { search: '?hybrid_splat_overlay_module_url=%2Fsmoke-overlay.mjs' } };
  assert.equal(hybridSplatOverlayModuleUrlFromSearch(), '/smoke-overlay.mjs');
  globalThis.window = { location: { search: '?scene_worker=1' } };
  assert.equal(hybridSplatOverlayModuleUrlFromSearch(), null);
});

test('a relative overlay module URL is loaded from beside the document, not beside this module', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'splat-overlay-url-'));
  const saved = globalThis.document;
  t.after(() => { globalThis.document = saved; rmSync(dir, { recursive: true, force: true }); });
  mkdirSync(path.join(dir, 'site'));
  const overlay = name => `export const from = '${name}'; export function createSplatOverlay() {}`;
  writeFileSync(path.join(dir, 'site', 'overlay.mjs'), overlay('beside the document'));
  writeFileSync(path.join(dir, 'overlay.mjs'), overlay('above the document'));
  globalThis.document = { baseURI: pathToFileURL(path.join(dir, 'site', 'index.html')).href };

  for (const [moduleUrl, from] of [
    ['./overlay.mjs', 'beside the document'],
    ['../overlay.mjs', 'above the document'],
    [pathToFileURL(path.join(dir, 'overlay.mjs')).pathname, 'above the document'],
  ]) {
    const state = overlayState({ moduleUrl });
    const loaded = await loadHybridSplatOverlayModule();
    assert.equal(loaded.from, from, moduleUrl);
    assert.equal(state.module, loaded);
    assert.equal(state.moduleUrl, moduleUrl, 'the URL is kept as it was given');
    assert.equal(await loadHybridSplatOverlayModule(), loaded, 'a second call reuses the loaded module');
  }
});

test('an overlay module address that is not relative goes to import() as it is', async t => {
  const saved = globalThis.document;
  t.after(() => { globalThis.document = saved; });
  globalThis.document = { baseURI: 'http://kaminos.test/index.html' };
  overlayState({ moduleUrl: 'data:text/javascript,export function createSplatOverlay() {}' });
  assert.equal(typeof (await loadHybridSplatOverlayModule()).createSplatOverlay, 'function');
  // A bare name is looked up as a package or in the import map. It is not a file beside the document.
  const state = overlayState({ moduleUrl: 'three' });
  await assert.rejects(loadHybridSplatOverlayModule(), /did not export createSplatOverlay/);
  assert.equal(state.module, null);
});

test('renderer-control slider state is published through the overlay handle', t => {
  const saved = { document: globalThis.document, HTMLInputElement: globalThis.HTMLInputElement };
  t.after(() => Object.assign(globalThis, saved));
  class Input { constructor(fields) { Object.assign(this, fields); } }
  const inputs = {
    'hybrid-control-roughness-contrast': new Input({ value: '1.5' }),
    'hybrid-control-emissive-intensity': new Input({ value: '4' }),
    'hybrid-control-ao-enabled': new Input({ checked: false }),
  };
  globalThis.HTMLInputElement = Input;
  globalThis.document = { getElementById: id => inputs[id] || null, querySelectorAll: () => [] };
  const state = overlayState();
  const received = [];
  const reply = { accepted: true };
  const telemetry = publishHybridSplatRendererControls({
    setRendererControls(controls) { received.push(controls); return reply; },
  });
  assert.equal(received.length, 1);
  assert.equal(received[0].schema, 'hybrid-render.splat-renderer-controls.v0');
  assert.equal(received[0].material.roughness.contrast, 1.5);
  assert.equal(received[0].material.metalness.contrast, 1);
  assert.equal(received[0].emissive.intensity, 4);
  assert.equal(received[0].ao.enabled, false);
  assert.equal(telemetry, reply);
  assert.equal(state.rendererControlsTelemetry, reply);

  const missing = publishHybridSplatRendererControls({});
  assert.equal(missing.accepted, false);
  assert.equal(missing.failurePhase, 'setRendererControls.api');
});

test('the overlay host layout is stamped inline', () => {
  const host = { style: {} };
  assert.equal(prepareHybridSplatOverlayHost(host), host);
  assert.deepEqual(host.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden', zIndex: '2' });
  assert.equal(prepareHybridSplatOverlayHost(null), null);
});

test('raw PLY coordinates map into the normalized point-cloud preview frame', () => {
  const frame = splatRawAssetToPreviewMatrix(pointCloudRecord());
  assert.equal(frame.scale, 0.5);
  assert.deepEqual(new THREE.Vector3(10, 20, 30).applyMatrix4(frame.matrix).toArray(), [0, 0, 0]);
  assert.deepEqual(new THREE.Vector3(12, 20, 30).applyMatrix4(frame.matrix).toArray(), [1, 0, 0]);
  assert.equal(splatRawAssetToPreviewMatrix({ splat: { previewKind: 'placeholder' } }), null);
  assert.equal(splatRawAssetToPreviewMatrix({ splat: { previewKind: 'point-cloud', bounds: { center: [0, 0, 0] } } }), null);
});

test('the projection handed to PBRnext is the camera projection with its Y row flipped', () => {
  const projection = new THREE.PerspectiveCamera(50, 2, 0.1, 100).projectionMatrix;
  const before = projection.toArray();
  const compensated = hybridSplatOverlayProjectionMatrixForPbrnext(projection);
  assert.deepEqual(projection.toArray(), before);
  const expected = before.slice();
  expected[5] *= -1;
  assert.deepEqual(compensated.toArray(), expected);
});

test('the projection probe shows the compensated overlay landing where the preview does', () => {
  overlayState();
  assert.equal(hybridSplatOverlayProjectionProbe(), null);
  const camera = new THREE.PerspectiveCamera(50, 2, 0.1, 100);
  const view = new THREE.Matrix4().makeTranslation(0, 0, -5);
  const frame = {
    objectId: 'splat-1',
    effectiveViewMatrix: view.toArray(),
    projectionMatrix: camera.projectionMatrix.toArray(),
    overlayProjectionMatrix: hybridSplatOverlayProjectionMatrixForPbrnext(camera.projectionMatrix).toArray(),
    viewport: { width: 800, height: 400 },
    rawAssetBoundsCenter: [0, 0, 0],
    rawAssetBoundsSize: [1, 2, 1],
  };
  const probe = hybridSplatOverlayProjectionProbe(frame);
  assert.equal(probe.schema, 'kaminos.hybrid-splat-overlay.projection-probe.v0');
  assert.deepEqual(probe.probePoint, [0, 0.5, 0]);
  assert.equal(probe.pbrnextOverlayScreen.x, probe.kaminosPreviewScreen.x);
  assert.equal(probe.pbrnextOverlayScreen.y, probe.kaminosPreviewScreen.y);
  assert.ok(probe.kaminosPreviewScreen.y < 200, 'a point above the view axis lands in the upper half of the viewport');
  assert.equal(probe.pbrnextUncompensatedScreen.y, 400 - probe.kaminosPreviewScreen.y);
  overlayState({ lastFrame: frame });
  assert.deepEqual(hybridSplatOverlayProjectionProbe(), probe);
});

test('the scene context names the environment kind without renderer terms', () => {
  assert.equal(hybridSplatOverlayEnvironmentKind({ url: '/hdr/studio.hdr', preset: 'studio' }), 'hdr-url');
  assert.equal(hybridSplatOverlayEnvironmentKind({ preset: 'studio' }), 'preset');
  assert.equal(hybridSplatOverlayEnvironmentKind({ preset: 'neutral' }), 'none');
  assert.equal(hybridSplatOverlayEnvironmentKind(null), 'none');
});

test('a handle says whether its renderer can crop', () => {
  assert.equal(hybridSplatOverlayHandleSupportsCrop(null), false);
  assert.equal(hybridSplatOverlayHandleSupportsCrop({}), false);
  assert.equal(hybridSplatOverlayHandleSupportsCrop({ capabilities: { cropAppliedByRenderer: true } }), true);
  assert.equal(hybridSplatOverlayHandleSupportsCrop({ capabilities: { crop: true } }), true);
  assert.equal(hybridSplatOverlayHandleSupportsCrop({ capabilities: { correctionCrop: true } }), true);
  assert.equal(hybridSplatOverlayHandleSupportsCrop({ capabilities: { correction: { crop: true } } }), true);
  assert.equal(hybridSplatOverlayHandleSupportsCrop({ capabilities: { crop: 'yes' } }), false);
});

test('a record needs a cropping renderer only when its correction crops', () => {
  assert.equal(splatRecordRequiresRendererCrop(pointCloudRecord({ crop: { enabled: true } })), true);
  assert.equal(splatRecordRequiresRendererCrop(pointCloudRecord({ crop: { enabled: false } })), false);
  assert.equal(splatRecordRequiresRendererCrop(pointCloudRecord()), false);
  assert.equal(splatRecordRequiresRendererCrop(null), false);
});

const correction = {
  orientation: { rotation: [0, 1, 0] },
  axisFlips: [1, -1, 1],
  centroidOffset: [0.1, 0, 0],
  crop: { enabled: true, min: [-0.25, -0.25, -0.25], max: [0.25, 0.25, 0.25] },
};

test('the overlay handle receives the correction identity with the crop coordinate frame', () => {
  const record = pointCloudRecord(correction);
  const identity = splatOverlayCorrectionIdentity(record);
  holds(identity, { rotation: [0, 1, 0], axisFlips: [false, true, false], centroidOffset: [0.1, 0, 0], crop: correction.crop });
  assert.notEqual(identity.crop, correction.crop);
  assert.equal(identity.cropCoordinateFrame, 'kaminos-raw-asset-to-preview');
  assert.deepEqual(identity.cropCoordinateMatrix, splatRawAssetToPreviewMatrix(record).matrix.toArray());
  assert.equal('cropCoordinateMatrix' in splatOverlayCorrectionIdentity({ splat: { previewKind: 'placeholder' } }), false);

  const received = [], handle = { setCorrectionIdentity(value) { received.push(value); } };
  assert.deepEqual(applyHybridSplatOverlayCorrectionIdentity(handle, record), identity);
  assert.deepEqual(received, [identity]);
  assert.equal(applyHybridSplatOverlayCorrectionIdentity(null, record), null);
});

test('splat correction crop mode has a named viewport crop-box target', () => {
  const target = createSplatCorrectionCropTarget();
  assert.ok(target instanceof THREE.Object3D);
  assert.equal(target.name, 'splat-correction-crop-target');
  assert.equal(target.visible, false);
  assert.deepEqual(target.children.map(child => child.name), ['splat-correction-crop-fill', 'splat-correction-crop-edges']);
});

const sceneContext = { schema: 'hybrid-render.scene-context.v0', producer: { frame: 12, frameId: 'frame-12', updatedAt: '2026-01-01T00:00:00.000Z' } };

test('scene-context telemetry without an explicit boolean accepted is a named failure, never an acceptance', () => {
  overlayState();
  for (const result of [undefined, null, 'accepted', ['accepted'], {}, { accepted: 'true' }, { accepted: 1 }]) {
    const telemetry = normalizeHybridSplatSceneContextTelemetry(result, sceneContext);
    assert.equal(telemetry.accepted, false, `accepted for ${JSON.stringify(result)}`);
    assert.equal(telemetry.missing, true);
    assert.equal(telemetry.failurePhase, 'setSceneContext.telemetry');
    assert.equal(telemetry.message, 'Renderer setSceneContext did not return structured acceptance telemetry');
    assert.deepEqual(telemetry.unsupportedFields, ['setSceneContext.telemetry']);
    assert.deepEqual(telemetry.honoredFields, []);
    assert.equal(telemetry.honored, null);
  }
  const refused = normalizeHybridSplatSceneContextTelemetry({ accepted: false, message: 'no lights' }, sceneContext);
  assert.deepEqual([refused.accepted, refused.missing, refused.failurePhase, refused.message], [false, false, null, 'no lights']);
});

test('scene-context telemetry the renderer did return is carried with the context and route it answers', () => {
  overlayState();
  const telemetry = normalizeHybridSplatSceneContextTelemetry({
    accepted: true, schema: 'pbrnext.scene-context-result.v0', frameId: 'renderer-7', timestamp: '2026-01-01T00:00:01.000Z',
    acceptedFields: ['lighting.exposure'], honored: { environment: true, exposure: true, lights: false },
    unsupported: ['lighting.lights'], rejectedFields: ['composition.depthSource'],
  }, sceneContext);
  assert.equal(telemetry.schema, 'kaminos.hybrid-splat-overlay.scene-context-telemetry.v0');
  assert.equal(telemetry.accepted, true);
  assert.equal(telemetry.missing, false);
  assert.equal(telemetry.failurePhase, null);
  assert.equal(telemetry.message, null);
  assert.equal(telemetry.rendererSchema, 'pbrnext.scene-context-result.v0');
  assert.deepEqual([telemetry.contextSchema, telemetry.contextFrame, telemetry.contextFrameId], ['hybrid-render.scene-context.v0', 12, 'frame-12']);
  assert.equal(telemetry.route, 'hybrid-mesh-splat-route-stub');
  assert.equal(telemetry.capability.sceneContextApi, false, 'no overlay handle is attached');
  assert.deepEqual(telemetry.acceptedFields, ['lighting.exposure']);
  assert.deepEqual(telemetry.honored, { environment: true, exposure: true, lights: false });
  assert.deepEqual(telemetry.honoredFields, ['lighting.environment', 'lighting.exposure']);
  assert.deepEqual(telemetry.unsupportedFields, ['lighting.lights']);
  assert.deepEqual(telemetry.rejectedFields, ['composition.depthSource']);
});

test('the renderer-owned honored map and unsupported array are read in either shape', () => {
  assert.deepEqual(
    normalizeRendererSceneContextHonoredFields({ honored: { environment: true, exposure: false, lights: true, depthSource: true, somethingNew: true } }),
    ['lighting.environment', 'lighting.lights', 'composition.depthSource'],
  );
  const listed = ['lighting.toneMapping'];
  assert.deepEqual(normalizeRendererSceneContextHonoredFields({ honoredFields: listed, honored: { environment: true } }), ['lighting.toneMapping']);
  assert.notEqual(normalizeRendererSceneContextHonoredFields({ honoredFields: listed }), listed, 'the renderer keeps its own array');
  assert.deepEqual(normalizeRendererSceneContextHonoredFields({ honored: ['environment'] }), []);
  assert.deepEqual(normalizeRendererSceneContextHonoredFields({}), []);

  assert.deepEqual(normalizeRendererSceneContextUnsupportedFields({ unsupportedFields: ['a'], unsupported: ['b'] }, ['fallback']), ['a']);
  assert.deepEqual(normalizeRendererSceneContextUnsupportedFields({ unsupported: ['b'] }, ['fallback']), ['b']);
  assert.deepEqual(normalizeRendererSceneContextUnsupportedFields({}, ['fallback']), ['fallback']);
  assert.deepEqual(normalizeRendererSceneContextUnsupportedFields(undefined), []);

  assert.deepEqual(normalizeRendererSceneContextHonoredMap({ honored: { environment: true, exposure: 'yes', lights: false } }), { environment: true, lights: false });
  assert.equal(normalizeRendererSceneContextHonoredMap({ honored: ['environment'] }), null);
  assert.equal(normalizeRendererSceneContextHonoredMap({}), null);
});

test('the selected splat record is the active scene object only when it is a splat', t => {
  t.after(() => { workingScene.objects = []; workingScene.activeObjectId = null; });
  const splat = { id: 'splat-1', type: 'splat' };
  workingScene.objects = [{ id: 'mesh-1', type: 'glb' }, splat];
  workingScene.activeObjectId = 'splat-1';
  assert.equal(selectedSplatRecord(), splat);
  assert.equal(selectedSplatRecord('mesh-1'), null);
  assert.equal(selectedSplatRecord('gone'), null);
  workingScene.activeObjectId = 'mesh-1';
  assert.equal(selectedSplatRecord(), null);
  assert.equal(selectedSplatRecord('splat-1'), splat);
});

// An overlay that is rendering: a handle, the status and the object it draws.
const rendering = (handle = {}, overrides = {}) => overlayState({ status: 'rendering', objectId: 'splat-1', handle, ...overrides });
function holds(actual, expected) {
  for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, key);
}

test('the handoff route claims no real splat rendering while no overlay is rendering', () => {
  overlayState({ status: 'loading', objectId: 'splat-1', handle: { capabilities: { meshDepthOcclusion: true } } });
  holds(renderHandoffCapabilities(), {
    realSplatRendering: false, meshDepthOcclusion: false, sharedCanvasComposite: false, sharedCommandEncoder: false,
    activeAO: false, cropAppliedByRenderer: false, sceneContextAccepted: false, canvasMode: 'three-point-cloud-preview',
  });
});

test('a rendering overlay is reported as its own canvas, with nothing shared whatever it claims', () => {
  const claims = { meshDepthOcclusion: true, sharedCanvasComposite: true, sharedCommandEncoder: true };
  rendering({ cropAppliedByRenderer: true, capabilities: claims }, { sceneContextAccepted: true });
  holds(renderHandoffCapabilities(), {
    realSplatRendering: true, meshDepthOcclusion: false, sharedCanvasComposite: false, sharedCommandEncoder: false,
    cropAppliedByRenderer: true, sceneContextAccepted: true, canvasMode: 'dual-canvas-overlay',
  });
  rendering({ capabilities: { canvasMode: 'renderer-named-mode' } });
  assert.equal(renderHandoffCapabilities().canvasMode, 'renderer-named-mode');
});

test('the handoff route keeps the last handoff and reports it with the overlay state', () => {
  overlayState({ status: 'idle' });
  const route = new HybridMeshSplatRoute(), handoff = { objectId: 'splat-1' };
  holds(route.debugState(), { id: 'hybrid-mesh-splat-route-stub', lastHandoff: null, lastUpdatedAt: null });
  assert.equal(route.updateHandoff(handoff), handoff);
  const debug = route.debugState();
  assert.equal(debug.lastHandoff, handoff);
  assert.ok(Number.isFinite(Date.parse(debug.lastUpdatedAt)));
  assert.equal(debug.overlay.status, 'idle');
  assert.equal(debug.capabilities.realSplatRendering, false);
});

test('crop application is what the rendering handle reports, and false until it reports it', () => {
  const applied = { cropAppliedByRenderer: true };
  overlayState({ handle: null });
  assert.equal(hybridSplatOverlayCropAppliedByRenderer(), false);
  for (const state of [{ status: 'loading', objectId: 'splat-1' }, { status: 'rendering', objectId: null }]) {
    overlayState({ handle: applied, ...state });
    assert.equal(hybridSplatOverlayIsRendering(), false);
    assert.equal(hybridSplatOverlayCropAppliedByRenderer(), false);
  }
  for (const [handle, expected] of [
    [applied, true],
    [{ cropAppliedByRenderer: false, correctionApplication: { cropApplied: true } }, false],
    [{ correctionApplication: { cropApplied: true } }, true],
    [{ capabilities: { cropAppliedByRenderer: true } }, false],
  ]) {
    rendering(handle);
    assert.equal(hybridSplatOverlayCropAppliedByRenderer(), expected, JSON.stringify(handle));
  }
});

test('the overlay debug state carries the telemetry, scene context and identity the overlay holds', () => {
  const handle = { capabilities: { crop: true }, sourceIdentity: { source: '/a.ply' }, canvas: { isConnected: true }, scene: {} };
  const held = { rendererControlsTelemetry: { accepted: true }, lastSceneContext: { schema: 'context' }, sceneContextAccepted: true };
  rendering(handle, held);
  const debug = hybridSplatOverlayDebugState();
  for (const key of Object.keys(held)) assert.equal(debug[key], held[key], key);
  assert.equal(debug.capabilities, handle.capabilities);
  assert.equal(debug.handleCapabilities, handle.capabilities);
  assert.equal(debug.sourceIdentity, handle.sourceIdentity);
  holds(debug, { status: 'rendering', objectId: 'splat-1', canvasConnected: true, sceneLoaded: true });
  overlayState();
  holds(hybridSplatOverlayDebugState(), { capabilities: null, sourceIdentity: null, canvasMode: null, canvasConnected: false, sceneLoaded: false });
});

// Enough of a document for the two panels: elements by id, each with the classes put on it.
function panels(t, ids) {
  const elements = Object.fromEntries(ids.map(id => {
    const classes = new Set();
    return [id, { hidden: null, disabled: null, textContent: '', value: '', classes, classList: { toggle: (name, on) => { on ? classes.add(name) : classes.delete(name); } } }];
  }));
  const saved = globalThis.document;
  t.after(() => { globalThis.document = saved; });
  globalThis.document = { activeElement: null, getElementById: id => elements[id] || null };
  return elements;
}

test('the viewport controls follow the selected splat and the overlay state', t => {
  const at = name => `hybrid-splat-viewport-${name}`;
  const el = panels(t, ['controls', 'start-button', 'reload-button', 'status'].map(at));
  const start = el[at('start-button')], reload = el[at('reload-button')], status = el[at('status')];
  const splat = { id: 'splat-1', type: 'splat', source: '/a.ply', fileName: 'a.ply' };

  overlayState();
  updateHybridSplatViewportControls({ id: 'mesh-1', type: 'mesh' });
  assert.equal(el[at('controls')].hidden, true);
  updateHybridSplatViewportControls(splat);
  assert.equal(el[at('controls')].hidden, false);
  assert.deepEqual([start.disabled, start.textContent, reload.disabled], [false, 'Start Hybrid', false]);
  assert.match(status.textContent, /^idle .*point-cloud preview.*crop=false.*a\.ply$/);

  updateHybridSplatViewportControls({ ...splat, source: null });
  assert.deepEqual([start.disabled, reload.disabled], [true, true]);

  overlayState({ status: 'loading', objectId: 'splat-1' });
  updateHybridSplatViewportControls(splat);
  assert.deepEqual([start.disabled, start.textContent, reload.disabled], [true, 'Starting...', true]);

  rendering({ cropAppliedByRenderer: true });
  updateHybridSplatViewportControls(splat);
  assert.deepEqual([start.disabled, start.textContent, start.classes.has('rendering')], [false, 'Stop Hybrid', true]);
  assert.match(status.textContent, /dual-canvas P0.*crop=true/);

  overlayState({ status: 'error', error: 'no module' });
  updateHybridSplatViewportControls(splat);
  assert.match(status.textContent, /no module$/);
  assert.equal(status.classes.has('error'), true);
});

test('the overlay panel shows the module URL without overwriting one being typed', t => {
  const at = name => `splat-hybrid-renderer-${name}`;
  const el = panels(t, ['panel', 'module-url', 'status', 'start-button', 'reload-button', 'stop-button'].map(at));
  const url = el[at('module-url')], buttons = () => ['start-button', 'reload-button', 'stop-button'].map(name => el[at(name)].disabled);
  const splat = { id: 'splat-1', type: 'splat', source: '/a.ply' };

  overlayState({ moduleUrl: '/overlay.mjs' });
  updateHybridSplatOverlayPanel(null);
  assert.equal(el[at('panel')].hidden, true);
  updateHybridSplatOverlayPanel(splat);
  assert.equal(el[at('panel')].hidden, false);
  assert.equal(url.value, '/overlay.mjs');
  assert.deepEqual(buttons(), [false, false, true], 'there is nothing to stop yet');

  url.value = '/half-typed';
  document.activeElement = url;
  rendering({}, { moduleUrl: '/overlay.mjs' });
  updateHybridSplatOverlayPanel(splat);
  assert.equal(url.value, '/half-typed');
  assert.deepEqual(buttons(), [false, false, false]);
  updateHybridSplatOverlayPanel({ ...splat, id: 'splat-2' });
  assert.match(el[at('status')].textContent, /^rendering on splat-1 /, 'another splat is the one being rendered');
});

test('the default correction changes nothing and is a new object each time', () => {
  const correction = defaultSplatCorrection();
  holds(correction, { orientation: { rotation: [0, 0, 0] }, axisFlips: [1, 1, 1], centroidOffset: [0, 0, 0] });
  assert.equal(correction.crop.enabled, false);
  correction.crop.min[0] = -9;
  correction.axisFlips[0] = -1;
  assert.deepEqual([defaultSplatCorrection().crop.min[0], defaultSplatCorrection().axisFlips[0]], [-0.5, 1]);
});

test('axis flips are read as signs, and anything but three values gives the fallback', () => {
  assert.deepEqual(axisFlipTriplet([-2, 0, '3']), [-1, 1, 1]);
  const fallback = [1, -1, 1];
  for (const value of [null, [1, 1], 'xyz']) assert.deepEqual(axisFlipTriplet(value, fallback), fallback);
  assert.notEqual(axisFlipTriplet(null, fallback), fallback, 'the fallback is copied');
});

test('the crop target hangs from the splat visual root, then the object, then the scene', () => {
  const object = new THREE.Group(), visualRoot = new THREE.Group(), target = new THREE.Group();
  object.userData.kaminosSplatVisualRoot = visualRoot;
  assert.equal(splatVisualRootFor(object), visualRoot);
  assert.equal(splatVisualRootFor(new THREE.Group()), null);
  const plain = new THREE.Group();
  for (const [record, parent] of [[{ object }, visualRoot], [{ object: plain }, plain], [null, scene]]) {
    assert.equal(attachSplatCropTargetToRecord(target, record), parent);
    assert.equal(target.parent, parent);
    attachSplatCropTargetToRecord(target, record);
    assert.equal(parent.children.filter(child => child === target).length, 1);
  }
  assert.equal(attachSplatCropTargetToRecord(null, { object }), null);
});

test('a parsed splat is shown as colored points under a visual root, with its handoff identity', () => {
  const cloud = { positions: new Float32Array([0, 0, 0, 1, 2, 3]), colors: new Float32Array([1, 0, 0, 0, 0, 1]), pointCount: 2 };
  const object = createSplatPointCloudObject(cloud, { url: '/api/read?path=two.ply', fileName: 'two.ply' });
  const visualRoot = splatVisualRootFor(object);
  assert.equal(visualRoot.parent, object);
  const { includedPoints, excludedPoints, debug } = object.userData.kaminosSplatPointCloudPreview;
  for (const points of [includedPoints, excludedPoints]) {
    assert.ok(points.isPoints);
    assert.equal(points.parent, visualRoot);
    assert.equal(points.material.vertexColors, true);
  }
  assert.equal(includedPoints.geometry.getAttribute('position').count, 2);
  assert.deepEqual([...includedPoints.geometry.getAttribute('color').array], [1, 0, 0, 0, 0, 1]);
  assert.equal(excludedPoints.visible, false);
  holds(debug, { cropEnabled: false, includedPointCount: 2, excludedPointCount: 0 });

  assert.equal(RENDER_HANDOFF_SCHEMA, 'kaminos.render-handoff.v0');
  holds(object.userData.kaminosSplatPlaceholder, {
    schema: RENDER_HANDOFF_SCHEMA, route: hybridMeshSplatRoute.id, previewKind: 'point-cloud', pointCount: 2,
    source: '/api/read?path=two.ply', fileName: 'two.ply',
  });
  assert.equal(object.name, 'two.ply');
  assert.equal(createSplatPointCloudObject(cloud, { fileName: 'two.ply', display: { title: 'Two points' } }).name, 'Two points');
});

test('a correction is read field by field, and a part that is missing or malformed gets its default', () => {
  assert.deepEqual(normalizeSplatCorrection(correction), correction);
  assert.deepEqual(normalizeSplatCorrection(), defaultSplatCorrection());
  holds(normalizeSplatCorrection({ axisFlips: [-4, 2, 1], centroidOffset: ['1', 2, 3], orientation: { rotation: [0, 'x', 0] }, crop: { enabled: 1 } }), {
    axisFlips: [-1, 1, 1], centroidOffset: [1, 2, 3], orientation: { rotation: [0, 0, 0] }, crop: { ...defaultSplatCorrection().crop, enabled: true },
  });
});

const placement = { position: [1, 2, 3], rotation: [0.5, 0, 0], scale: [2, 2, 2] };

test('a correction turns and flips the splat where it stands, and moves its pivot by the centroid offset', () => {
  assert.deepEqual(composeSplatVisualTransform(placement, correction), { position: [1, 2, 3], rotation: [0.5, 1, 0], scale: [2, -2, 2] });
  assert.deepEqual(composeSplatObjectPivotTransform(placement, correction), { position: [1.1, 2, 3], rotation: [0.5, 1, 0], scale: [2, -2, 2] });
  assert.deepEqual(placement, { position: [1, 2, 3], rotation: [0.5, 0, 0], scale: [2, 2, 2] });
});

test('moving the pivot leaves the visible splat where the scene placed it', () => {
  const applied = [
    object => applySplatVisualRootOffset({ object, sceneTransform: placement }),
    object => applySplatVisualRootOffsetForObject(object, placement),
  ];
  for (const apply of applied) {
    const object = new THREE.Group(), visualRoot = new THREE.Group();
    object.add(visualRoot);
    object.userData.kaminosSplatVisualRoot = visualRoot;
    object.position.set(4, 2, 3);
    object.scale.set(2, 2, 2);
    visualRoot.rotation.set(1, 1, 1);
    assert.deepEqual(apply(object), [-1.5, 0, 0]);
    assert.deepEqual(visualRoot.getWorldPosition(new THREE.Vector3()).toArray(), placement.position);
    assert.deepEqual(visualRoot.rotation.toArray().slice(0, 3), [0, 0, 0]);
    assert.equal(apply(new THREE.Group()), null, 'an object without a visual root is left alone');
  }
});

test('a saved correction is fetched by the asset root and path, and a refusal is no correction', async t => {
  const saved = globalThis.fetch;
  t.after(() => { globalThis.fetch = saved; });
  const asked = [];
  let reply = { ok: true, json: async () => ({ correction }) };
  globalThis.fetch = async url => { asked.push(url); return reply; };
  const splat = { provenance: { root_id: 'splat-inbox', asset_path: 'a b/two.ply' } };
  assert.deepEqual(await fetchSplatAssetCorrection(splat), correction);
  assert.deepEqual(asked, ['/api/splat-correction?root=splat-inbox&path=a+b%2Ftwo.ply']);
  for (reply of [
    { ok: false, json: async () => ({ correction }) },
    { ok: true, json: async () => ({ error: 'no such root', correction }) },
    { ok: true, json: async () => ({ correction: null }) },
    { ok: true, json: async () => { throw new SyntaxError('not JSON'); } },
  ]) assert.equal(await fetchSplatAssetCorrection(splat), null);
  assert.equal(await fetchSplatAssetCorrection({ assetPath: 'two.ply' }), null);
  assert.equal(asked.length, 5, 'an asset with no root is not asked about');
});

test('crop bounds and the crop box convert both ways, and the box never collapses', () => {
  const crop = { enabled: true, min: [-1, 0, 2], max: [1, 1, 6] };
  const box = cropCenterAndSize(crop);
  assert.deepEqual(box, { center: [0, 0.5, 4], size: [2, 1, 4] });
  assert.deepEqual(cropFromCenterAndSize(box.center, box.size), crop);
  assert.deepEqual(cropCenterAndSize({ enabled: true, min: [0, 0, 0], max: [0, 0, 0] }).size, [0.02, 0.02, 0.02]);
  assert.deepEqual(cropFromCenterAndSize([0, 0, 0], [0, -2, 2]), { enabled: true, min: [-0.01, -1, -1], max: [0.01, 1, 1] });
});

// The correction panel's inputs, by the field name each carries, and elements by id.
function correctionPage(t, ids = []) {
  const elements = panels(t, ids), fields = {};
  const axes = group => ['x', 'y', 'z'].map(axis => `${group}.${axis}`);
  for (const name of [...axes('axisFlips'), 'crop.enabled']) fields[name] = { type: 'checkbox', checked: false };
  for (const name of [...axes('centroidOffset'), ...axes('crop.min'), ...axes('crop.max')]) fields[name] = { type: 'number', value: '' };
  document.querySelector = selector => fields[/^\[data-splat-correction-field="(.+)"\]$/.exec(selector)?.[1]] || null;
  return { elements, fields };
}

test('the correction panel shows a splat its correction and reads the same one back', t => {
  const { elements, fields } = correctionPage(t, ['splat-correction-panel']);
  const panel = elements['splat-correction-panel'];
  updateSplatCorrectionPanel({ type: 'glb' });
  assert.equal(panel.hidden, true);
  const shown = { ...correction, orientation: { rotation: [0, 0, 0] }, crop: { enabled: true, min: [-0.25, -0.5, -0.75], max: [0.25, 0.5, 0.75] } };
  updateSplatCorrectionPanel({ id: 'splat-1', type: 'splat', splat: { correction: shown } });
  assert.equal(panel.hidden, false);
  assert.deepEqual([fields['axisFlips.x'].checked, fields['axisFlips.y'].checked], [false, true]);
  assert.deepEqual(readSplatCorrectionFields(), shown, 'rotation has no field here');

  fields['crop.min.x'].value = 'half';
  assert.equal(readSplatCorrectionFields().crop.min[0], -0.5, 'a field that is no number reads as its default');
});

test('correction mode points the gizmo at the pivot or the crop box, and both start at the saved correction', t => {
  const { fields } = correctionPage(t);
  t.after(() => setSplatCorrectionMode(null));
  setSplatCorrectionMode(null);
  assert.equal(splatCorrectionTransformTarget(), null);
  setSplatCorrectionTargetsFromCorrection(correction);

  const target = new THREE.Object3D(), cropTarget = new THREE.Object3D();
  const record = { ...pointCloudRecord(correction), sceneTransform: placement };
  const mode = { objectId: 'splat-1', record, target, cropTarget, editMode: 'pivot' };
  setSplatCorrectionMode(mode);
  assert.equal(splatCorrectionTransformTarget(), target);
  mode.editMode = 'crop';
  assert.equal(splatCorrectionTransformTarget(), cropTarget);

  setSplatCorrectionTargetsFromCorrection(correction);
  assert.deepEqual(target.position.toArray(), [1.1, 2, 3]);
  assert.deepEqual(target.rotation.toArray().slice(0, 3), [0, 1, 0]);
  assert.deepEqual([cropTarget.position.toArray(), cropTarget.scale.toArray(), cropTarget.visible], [[0, 0, 0], [0.5, 0.5, 0.5], true]);

  target.position.set(1, 2, 5);
  fields['axisFlips.z'].checked = true;
  const moved = splatCorrectionFromTarget(target, correction, record);
  holds(moved, { orientation: { rotation: [0, 1, 0] }, centroidOffset: [0, 0, 2], axisFlips: [1, 1, -1] });

  record.splat.correction = { crop: { enabled: false } };
  for (const [editMode, visible] of [['crop', true], ['pivot', false]]) {
    mode.editMode = editMode;
    updateSplatCorrectionModeUi();
    assert.equal(cropTarget.visible, visible, `a crop that is off shows its box only while it is edited (${editMode})`);
  }
});

test('the correction badge names the splat as text, the tool and whether the draft is saved', t => {
  const at = name => `splat-correction-${name}`;
  const el = panels(t, ['mode-badge', 'mode-status', 'mode-button', 'revert-button', 'done-button', 'pivot-mode-button', 'crop-mode-button'].map(at));
  t.after(() => setSplatCorrectionMode(null));
  const active = name => el[at(name)].classes.has('active');
  setSplatCorrectionMode(null);
  setSplatCorrectionDraftDirty();
  updateSplatCorrectionModeUi();
  assert.deepEqual([el[at('mode-badge')].hidden, el[at('revert-button')].hidden, el[at('done-button')].hidden], [true, true, true]);
  assert.equal(el[at('mode-button')].textContent, 'Edit Correction');

  const mode = { record: { id: 'splat-1', label: '<b>Two</b>' }, editMode: 'pivot', dirty: false };
  setSplatCorrectionMode(mode);
  updateSplatCorrectionModeUi();
  assert.deepEqual([el[at('mode-badge')].hidden, el[at('mode-button')].textContent, active('pivot-mode-button'), active('crop-mode-button')], [false, 'Editing Correction', true, false]);
  assert.match(el[at('mode-status')].innerHTML, /^&lt;b&gt;Two&lt;\/b&gt; · pivot · .*saved draft/);

  mode.editMode = 'crop';
  setSplatCorrectionDraftDirty();
  assert.equal(mode.dirty, true);
  assert.match(el[at('mode-status')].innerHTML, / · crop · .*unsaved draft/);
  assert.deepEqual([active('pivot-mode-button'), active('crop-mode-button')], [false, true]);
});

test('a splat named in the address is found by root and path, by read URL or by the older ply_path', () => {
  const route = search => kaminosSplatAssetRouteFromSearch(new URLSearchParams(search));
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.window = { location: { href: 'http://kaminos.test/', search: '' } };
  try {
    const expected = { requestedRoot: 'inbox', requestedPath: 'blue_chair/output.ply', effectiveUrl: '/api/read?root=inbox&path=blue_chair%2Foutput.ply', fileName: 'output.ply', label: 'Blue Chair' };
    assert.deepEqual(route('splat_root=inbox&splat_path=blue_chair/output.ply'), { ...expected, sourceParam: 'splat_root/splat_path' });
    for (const name of ['splat_url', 'ply_url']) {
      assert.deepEqual(route({ [name]: expected.effectiveUrl }), { ...expected, sourceParam: 'api_read_url' });
    }
    assert.deepEqual(route('ply_root=inbox&ply_path=blue_chair/output.ply'), { ...expected, sourceParam: 'ply_path' });
    assert.equal(route('ply_path=red-lamp.ply').requestedRoot, 'splat-inbox');
    assert.equal(route('ply_path=red-lamp.ply').label, 'Red Lamp');
    for (const none of ['', 'splat_root=inbox', 'splat_url=http://elsewhere.test/a.ply']) assert.equal(route(none), null, none);
  } finally {
    delete globalThis.window;
    if (saved) Object.defineProperty(globalThis, 'window', saved);
  }
});

test('a point-cloud preview hides the points its crop cuts away, and shows them while it is being corrected', t => {
  t.after(() => { setSplatCorrectionMode(null); workingScene.objects = []; });
  const cloud = { positions: new Float32Array([0, 0, 0, 0.9, 0, 0, -0.9, 0, 0]), colors: new Float32Array(9), pointCount: 3 };
  const object = createSplatPointCloudObject(cloud, { fileName: 'three.ply' });
  const record = { id: 'splat-1', type: 'splat', object, splat: { correction: { crop: { enabled: true, min: [0.5, -0.5, -0.5], max: [-0.5, 0.5, 0.5] } } } };
  const { includedPoints, excludedPoints } = object.userData.kaminosSplatPointCloudPreview;
  const count = points => points.geometry.getAttribute('position').count;

  setSplatCorrectionMode(null);
  holds(applySplatPointCloudCropPreview(record), { cropEnabled: true, editModeActive: false, includedPointCount: 1, excludedPointCount: 2 });
  assert.deepEqual([count(includedPoints), includedPoints.visible, count(excludedPoints), excludedPoints.visible], [1, true, 2, false]);
  workingScene.objects = [{ id: 'mesh-1', type: 'glb' }, record];
  const { crop } = record.splat.correction, wide = { enabled: true, min: [-5, -5, -5], max: [5, 5, 5] };
  for (const [given, included] of [[wide, 3], [crop, 1]]) {
    applySplatCorrectionToRecord(record, { crop: given });
    assert.equal(count(includedPoints), included, 'applying a correction crops the preview with it');
  }
  const shown = installed.kaminosSplatPreviewDebugState();
  holds(shown, { objectId: 'splat-1', cropEnabled: true, totalPointCount: 3, includedPointCount: 1, excludedPointCount: 2, excludedVisible: false });
  assert.equal(installed.kaminosSplatPreviewDebugState('mesh-1'), null);

  setSplatCorrectionMode({ objectId: 'splat-1' });
  assert.equal(applySplatPointCloudCropPreview(record).editModeActive, true);
  assert.equal(excludedPoints.visible, true);

  record.splat.correction.crop.enabled = false;
  holds(applySplatPointCloudCropPreview(record), { cropFrame: 'uncropped', includedPointCount: 3, excludedPointCount: 0 });
  assert.equal(excludedPoints.visible, false, 'there is nothing cut away to show');
  assert.equal(applySplatPointCloudCropPreview({ type: 'glb', object: {} }), null);
  assert.equal(applySplatPointCloudCropPreview({ type: 'splat', object: new THREE.Group() }), null);
});

test('the pivot debug state shows a moved pivot with the splat still at its scene place', t => {
  t.after(() => { workingScene.objects = []; });
  const object = new THREE.Group(), visualRoot = new THREE.Group();
  object.add(visualRoot);
  object.userData.kaminosSplatVisualRoot = visualRoot;
  object.position.set(4, 2, 3);
  const record = { id: 'splat-1', type: 'splat', object, sceneTransform: placement, splat: { correction: { centroidOffset: [3, 0, 0] } } };
  applySplatVisualRootOffset(record);
  workingScene.objects = [{ id: 'mesh-1', type: 'glb' }, record];
  const debug = installed.kaminosSplatPivotDebugState();
  holds(debug, {
    objectId: 'splat-1', sceneAnchorWorldPosition: [1, 2, 3], visualAnchorWorldPosition: [1, 2, 3],
    objectPivotWorldPosition: [4, 2, 3], correctionPivotWorldPosition: [4, 2, 3], visualRootLocalPosition: [-3, 0, 0],
  });
  assert.equal(installed.kaminosSplatPivotDebugState('mesh-1'), null);
});

test('a Green Room splat carries its source, format and handoff route, under whatever its caller already knows', () => {
  overlayState();
  const metadata = greenroomSplatMetadata({ title: 'Two points' }, 'two.SPZ', '/api/job-output?job_id=7');
  holds(metadata, { type: 'splat', source: '/api/job-output?job_id=7', fileName: 'two.SPZ', label: 'Two points', renderRoute: hybridMeshSplatRoute.id, renderHandoffSchema: RENDER_HANDOFF_SCHEMA });
  holds(metadata.splat, { assetSource: '/api/job-output?job_id=7', format: 'spz', provenance: { greenroom_job_id: '7', source_url: '/api/job-output?job_id=7', source_group: 'greenroom' } });
  assert.equal(metadata.renderCapabilities.realSplatRendering, false);
  const kept = { label: 'Kept', splat: { correction }, sceneTransform: placement };
  holds(greenroomSplatMetadata({ title: 'Two points' }, 'two.ply', '/two.ply', kept), kept);
  assert.equal(greenroomSplatMetadata(null, 'two.ply', '/two.ply').label, 'two.ply');
});

// The page as the overlay uses it while it runs: the selected splat, a renderer drawing 800 by 400 pixels, the overlay's
// host and the info bar, and an overlay module whose handle writes down what it is told. `handle` adds to that handle.
function overlayPage(t, { handle = {}, splat = {}, correction: saved } = {}) {
  const elements = panels(t, ['info-bar', 'hybrid-splat-overlay-host', 'splat-hybrid-renderer-panel', 'splat-hybrid-renderer-status', 'hybrid-splat-viewport-controls', 'hybrid-splat-viewport-status']), host = elements['hybrid-splat-overlay-host'];
  document.querySelectorAll = () => [];
  host.style = {};
  host.querySelectorAll = () => [];
  const names = ['window', 'localStorage', 'HTMLInputElement'], before = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  const stored = {}, redraws = { count: 0 };
  const shown = () => ['splat-hybrid-renderer-status', 'hybrid-splat-viewport-status'].map(id => elements[id].textContent);
  globalThis.window = { devicePixelRatio: 2, innerWidth: 300, innerHeight: 150, location: { search: '' }, _kaminosDirty() { redraws.count += 1; } };
  globalThis.HTMLInputElement = class {};
  Object.defineProperty(globalThis, 'localStorage', { value: { setItem(key, value) { stored[key] = value; } }, configurable: true, writable: true });
  setRenderer({ toneMapping: THREE.AgXToneMapping, getDrawingBufferSize: size => size.set(800, 400) });
  setViewportDisplay({ hiddenIds: [] });
  const object = createSplatSceneObjectPlaceholder({ url: '/one.ply', fileName: 'one.ply' });
  object.position.set(1, 2, 3);
  const record = { id: 'splat-1', type: 'splat', label: 'One', source: '/one.ply', fileName: 'one.ply', object, splat: { correction: saved }, ...splat };
  Object.assign(workingScene, { activeObjectId: 'splat-1', objects: [record] });
  const calls = [], told = {};
  const note = name => (...args) => { calls.push(name); told[name] = args; };
  const made = Object.fromEntries(['loadPly', 'setCorrectionIdentity', 'setViewport', 'setModelMatrix', 'setCameraMatrices', 'start', 'stop', 'destroy'].map(name => [name, note(name)]));
  const state = overlayState({ moduleUrl: '/overlay.mjs', module: { createSplatOverlay: async () => ({ ...made, ...handle }) } });
  t.after(() => {
    setRenderer(undefined); setViewportDisplay(null); sceneEnvironment.select('studio');
    Object.assign(workingScene, { activeObjectId: null, objects: [] });
    names.forEach((name, i) => { delete globalThis[name]; if (before[i]) Object.defineProperty(globalThis, name, before[i]); });
  });
  return { record, state, calls, told, host, stored, redraws, shown, info: () => elements['info-bar'].textContent };
}
const near = (actual, expected, what) => {
  assert.equal(actual.length, expected.length, what);
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-5, `${what} [${i}]: ${value}, expected ${expected[i]}`));
};

test('starting the overlay loads the selected splat, places it, and only then lets it draw', async t => {
  const { record, state, calls, told, info, shown, redraws } = overlayPage(t);
  const starting = startSelectedSplatHybridRenderer();
  holds(state, { status: 'loading', objectId: 'splat-1', loadedSource: '/one.ply', loadedFileName: 'one.ply' });
  for (const text of shown()) assert.match(text, /loading/, 'both panels say it is loading');
  const debug = await starting;
  for (const text of shown()) assert.match(text, /rendering/);
  assert.ok(redraws.count > 0, 'the viewport is drawn again');
  assert.deepEqual(calls, ['loadPly', 'setCorrectionIdentity', 'setViewport', 'setModelMatrix', 'setCameraMatrices', 'start']);
  assert.deepEqual(told.loadPly, ['/one.ply', 'one.ply']);
  holds(debug, { status: 'rendering', error: null, objectId: 'splat-1', loadedSource: '/one.ply', loadedFileName: 'one.ply', frameCount: 1, canvasMode: 'dual-canvas-overlay' });
  assert.ok(Number.isFinite(Date.parse(state.loadedAt)));
  assert.equal(info(), 'Hybrid renderer overlay started: One');
  holds(hybridMeshSplatRoute.lastHandoff, { objectId: record.id });
  assert.equal(hybridMeshSplatRoute.lastHandoff.evidence.hybridOverlayActive, true, 'the handoff is built after the overlay runs');
});

test('each frame gives the overlay the drawing size, where the splat is, and the camera in the world', t => {
  const { record, state, told } = overlayPage(t);
  let frame = null;
  assert.equal(updateHybridSplatOverlayFrame(), null, 'there is no overlay to draw');
  state.objectId = record.id;
  state.handle = { ...Object.fromEntries(['setViewport', 'setModelMatrix', 'setCameraMatrices'].map(name => [name, (...args) => { told[name] = args; }])), cropAppliedByRenderer: true };
  state.status = 'rendering';
  frame = updateHybridSplatOverlayFrame();
  assert.deepEqual(told.setViewport, [800, 400, 2]);
  near([...told.setModelMatrix[0]], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1], 'model matrix');
  const [view, projection, position] = told.setCameraMatrices;
  near([...view], camera.matrixWorldInverse.elements, 'the view does not carry the splat transform: the model matrix does');
  near([...projection], hybridSplatOverlayProjectionMatrixForPbrnext(camera.projectionMatrix).elements, 'projection');
  near([...position], [1, 2, 8], 'camera position in the world');
  near(frame.cameraPositionInSplatLocal, [0, 0, 5], 'camera position from the splat');
  near(frame.effectiveViewMatrix, new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, new THREE.Matrix4().makeTranslation(1, 2, 3)).elements, 'view of the splat');
  holds(frame, {
    schema: 'kaminos.hybrid-splat-overlay.frame.v0', source: '/one.ply', splatCorrection: defaultSplatCorrection(), rawAssetToPreviewMatrix: null,
    objectWorldMatrix: [...record.object.matrixWorld.elements], visualRootWorldMatrix: [...splatVisualRootFor(record.object).matrixWorld.elements],
    overlayAssetWorldMatrix: [...told.setModelMatrix[0]], overlayViewMatrix: [...camera.matrixWorldInverse.elements],
    projectionMatrix: [...camera.projectionMatrix.elements], overlayProjectionMatrix: [...hybridSplatOverlayProjectionMatrixForPbrnext(camera.projectionMatrix).elements],
    cameraPositionWorld: [1, 2, 8], rendererControlsTelemetry: state.rendererControlsTelemetry, projectionProbe: hybridSplatOverlayProjectionProbe(frame),
    objectId: 'splat-1', canvasMode: 'dual-canvas-overlay', correctionAppliedMode: 'visual-root-world-matrix',
    modelMatrixFrameMode: 'pbrnext-setModelMatrix-owned', projectionFrameMode: 'pbrnext-vertical-flip-precompensated',
    assetFrameMode: 'preview-local', cropAppliedByRenderer: true, viewport: { width: 800, height: 400, devicePixelRatio: 2 },
  });
  assert.equal(frame, state.lastFrame);

  t.after(() => camera.position.set(1, 2, 8));
  camera.position.x = 3;
  record.object.position.x = 2;
  splatVisualRootFor(record.object).position.x = 0.5;
  Object.assign(state.handle, { capabilities: { crop: true }, sourceIdentity: { source: '/one.ply' }, correctionApplication: { cropApplied: true } });
  record.splat = pointCloudRecord(correction).splat;
  frame = updateHybridSplatOverlayFrame();
  assert.equal(state.frameCount, 2);
  const placed = splatRawAssetToPreviewMatrix(record);
  near([...told.setModelMatrix[0]], new THREE.Matrix4().makeTranslation(2.5, 2, 3).multiply(placed.matrix).elements, 'a moved splat, from its raw coordinates');
  near([...told.setCameraMatrices[0]].slice(12, 15), [-3, -2, -8], 'a moved camera');
  holds(frame, {
    assetFrameMode: 'raw-ply-to-normalized-preview', rawAssetToPreviewMatrix: [...placed.matrix.elements], rawAssetToPreviewScale: placed.scale,
    rawAssetBoundsCenter: placed.center, rawAssetBoundsSize: placed.size, splatCorrection: correction, overlayCapabilities: { crop: true },
    sourceIdentity: { source: '/one.ply' }, correctionApplication: { cropApplied: true },
  });
  record.object = null;
  assert.equal(updateHybridSplatOverlayFrame(), null, 'a splat that is gone is not drawn');
});

test('hiding the splat in the viewport hides the overlay, which has a canvas of its own', async t => {
  const { host } = overlayPage(t);
  await startSelectedSplatHybridRenderer();
  for (const [hiddenIds, visibility] of [[['splat-1'], 'hidden'], [['other'], ''], [['@group:set'], 'hidden']]) {
    workingScene.groups = [{ id: 'set', objectIds: ['splat-1'] }];
    setViewportDisplay({ hiddenIds });
    updateHybridSplatOverlayFrame();
    assert.equal(host.style.visibility, visibility, `hidden: ${hiddenIds}`);
  }
  workingScene.groups = [];
});

test('the scene context describes the camera, the environment and what the overlay shares with the page', t => {
  const { state } = overlayPage(t);
  sceneEnvironment.select('sunset');
  state.frameCount = 7;
  camera.updateMatrixWorld();
  const context = buildHybridSplatOverlaySceneContextV0(), { intensity, exposure, rotation, showBackground, backgroundBlur } = sceneEnvironment.read();
  assert.equal(context.schema, 'hybrid-render.scene-context.v0');
  holds(context.producer, { app: 'kaminos', route: 'hybrid-mesh-splat-overlay', frame: 7 });
  holds(context, { coordinateSystem: { worldUnits: 'kaminos-scene-units', upAxis: 'Y', handedness: 'three-js-right-handed' } });
  holds(context.camera, { projectionFrame: 'three-webgpu-host', viewMatrix: [...camera.matrixWorldInverse.elements], projectionMatrix: [...camera.projectionMatrix.elements], positionWorld: [1, 2, 8], viewport: { width: 800, height: 400, devicePixelRatio: 2 } });
  const { url, label } = SCENE_HDR_PRESETS.sunset;
  assert.deepEqual(context.lighting, {
    environment: { kind: hybridSplatOverlayEnvironmentKind({ url, name: 'sunset' }), name: 'sunset', label, url, preset: 'sunset', intensity, rotationY: rotation },
    exposure, toneMapping: 'AgXToneMapping',
  });
  assert.deepEqual(context.composition, {
    mode: 'dual-canvas-overlay', background: 'transparent',
    capabilities: { meshDepthOcclusion: false, sharedCanvasComposite: false, sharedCommandEncoder: false },
    hostBackground: { visible: showBackground, blur: backgroundBlur },
  });
  setRenderer({ toneMapping: THREE.ACESFilmicToneMapping });
  const other = buildHybridSplatOverlaySceneContextV0();
  assert.equal(other.lighting.toneMapping, 'ACESFilmicToneMapping');
  assert.deepEqual(other.camera.viewport, { width: 300, height: 150, devicePixelRatio: 2 }, 'a renderer with no drawing size gives the window size');
  const drawn = { overlayViewMatrix: [1], projectionMatrix: [2], cameraPositionWorld: [3], viewport: { width: 4 } };
  holds(buildHybridSplatOverlaySceneContextV0(drawn).camera, { viewMatrix: [1], projectionMatrix: [2], positionWorld: [3], viewport: { width: 4 } });
});

test('each frame sends the scene context, and a renderer that cannot take it is a named failure', async t => {
  const sent = [];
  const { state } = overlayPage(t, { handle: { setSceneContext(context) { sent.push(context); return { accepted: true }; } } });
  await startSelectedSplatHybridRenderer();
  assert.equal(sent.length, 1);
  assert.equal(sent[0], state.lastSceneContext);
  assert.equal(state.sceneContextAccepted, true);
  assert.equal(state.lastFrame.sceneContextTelemetry, state.sceneContextTelemetry);

  delete state.handle.setSceneContext;
  updateHybridSplatOverlayFrame();
  assert.equal(state.sceneContextAccepted, false);
  holds(state.sceneContextTelemetry, { accepted: false, failurePhase: 'setSceneContext.api', unsupportedFields: ['handle.setSceneContext'] });
  assert.notEqual(state.lastSceneContext, sent[0], 'the context that was not taken is still kept');
});

test('a cropped splat is refused before it is loaded by a renderer that cannot crop', async t => {
  const cropped = { crop: { enabled: true, min: [-1, -1, -1], max: [1, 1, 1] } };
  const { record, state, calls, info, redraws } = overlayPage(t, { correction: cropped });
  hybridMeshSplatRoute.updateHandoff(null);
  holds(await startSelectedSplatHybridRenderer(), { status: 'error', objectId: 'splat-1' });
  assert.deepEqual(calls, ['stop', 'destroy']);
  assert.equal(state.handle, null);
  assert.match(state.error, /Renderer crop unsupported for cropped splat/);
  assert.equal(info(), state.error);
  assert.equal(hybridMeshSplatRoute.lastHandoff.objectId, record.id, 'the preview is handed over in its place');
  assert.ok(redraws.count > 1);
  const able = overlayPage(t, { correction: cropped, handle: { capabilities: { crop: true } } });
  await startSelectedSplatHybridRenderer();
  assert.equal(able.state.status, 'rendering');
});

test('the overlay does not start without a splat it can load, and a failed load is shown and thrown', async t => {
  const page = overlayPage(t, { handle: { loadPly() { throw new Error('bad header'); } } });
  await assert.rejects(startSelectedSplatHybridRenderer(), /bad header/);
  holds(page.state, { status: 'error', error: 'bad header' });
  assert.equal(page.info(), 'Hybrid renderer overlay failed: bad header');
  page.record.source = null;
  assert.equal(await startSelectedSplatHybridRenderer(), null);
  assert.equal(page.info(), 'Selected splat has no reloadable source');
  workingScene.activeObjectId = null;
  assert.equal(await startSelectedSplatHybridRenderer(), null);
  assert.equal(page.info(), 'Select a splat first');
});

test('the viewport button starts and stops the overlay, and reloading starts it afresh', async t => {
  const { state, calls, info } = overlayPage(t);
  await toggleHybridSplatViewportRenderer();
  assert.equal(state.status, 'rendering');
  const first = state.handle;
  calls.length = 0;
  await reloadSelectedSplatHybridRenderer();
  assert.deepEqual([calls.slice(0, 3), calls.at(-1)], [['stop', 'destroy', 'loadPly'], 'start']);
  assert.notEqual(state.handle, first);
  calls.length = 0;
  await toggleHybridSplatViewportRenderer();
  assert.deepEqual(calls, ['stop', 'destroy']);
  holds(state, { status: 'idle', handle: null, objectId: null, loadedSource: null, loadedFileName: null, loadedAt: null, frameCount: 0 });
  assert.equal(info(), 'Hybrid renderer overlay stopped');
  assert.equal(hybridMeshSplatRoute.lastHandoff.evidence.hybridOverlayActive, false, 'the splat is handed over again as a preview');

  state.status = 'rendering';
  state.objectId = 'splat-2';
  state.handle = { stop() { calls.push('stop another'); } };
  calls.length = 0;
  await toggleHybridSplatViewportRenderer();
  assert.deepEqual([calls[0], state.objectId, state.status], ['stop another', 'splat-1', 'rendering'], 'an overlay on another splat moves to this one');
  calls.length = 0;
  await startSelectedSplatHybridRenderer();
  assert.deepEqual([calls[0], calls.includes('stop')], ['loadPly', false], 'starting it again on the same splat keeps the handle');
  document.getElementById('info-bar').textContent = 'kept';
  assert.equal(stopHybridSplatOverlay({ silent: true }).status, 'idle');
  assert.equal(info(), 'kept');
});

test('a new module URL drops the module loaded from the old one, and is stored unless asked not to', t => {
  const { state, stored, shown } = overlayPage(t), loaded = state.module, key = 'kaminosHybridSplatOverlayModuleUrl';
  assert.equal(installed.kaminosSetHybridSplatOverlayModuleUrl, setHybridSplatOverlayModuleUrl);
  assert.equal(setHybridSplatOverlayModuleUrl(' /overlay.mjs '), '/overlay.mjs');
  assert.equal(state.module, loaded, 'the same address keeps the module');
  for (const text of shown()) assert.match(text, /idle/, 'both panels are brought up to date');
  assert.equal(setHybridSplatOverlayModuleUrl('/other.mjs', { persist: false }), '/other.mjs');
  assert.deepEqual([state.module, stored[key]], [null, '/overlay.mjs']);
  assert.equal(setHybridSplatOverlayModuleUrl(''), DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL);
  assert.equal(stored[key], DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL);
});

test('a render handoff says where the object and the camera are, and a splat adds its correction', t => {
  const { record } = overlayPage(t, { correction });
  record.sceneTransform = placement;
  const handoff = buildRenderHandoffV0(record);
  holds(handoff, { schema: RENDER_HANDOFF_SCHEMA, route: hybridMeshSplatRoute.id, objectId: 'splat-1', objectType: 'splat', source: '/one.ply', assetSource: '/one.ply', fileName: 'one.ply', viewport: { width: 800, height: 400, devicePixelRatio: 2 } });
  holds(handoff.object, { worldMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1], splatCorrection: correction, sceneTransform: placement });
  assert.deepEqual(handoff.object.transform.position, [1, 2, 3]);
  assert.deepEqual(handoff.camera, { projectionMatrix: [...camera.projectionMatrix.elements], viewMatrix: [...camera.matrixWorldInverse.elements], worldPosition: [1, 2, 8] });
  holds(handoff.evidence, { sourcePreserved: true, hybridOverlayActive: false, cropAppliedByRenderer: false });
  holds(handoff.capabilities, { realSplatRendering: false, canvasMode: 'three-point-cloud-preview' });
  assert.equal(handoff.hybridOverlay.status, 'idle');
  t.after(() => camera.position.set(1, 2, 8));
  camera.position.x = 4;
  record.object.position.x = 9;
  splatVisualRootFor(record.object).position.y = 1;
  setRenderer(null);
  const later = buildRenderHandoffV0(record);
  assert.deepEqual(later.viewport, { width: 300, height: 150, devicePixelRatio: 2 }, 'with no renderer, the window size');
  assert.deepEqual([later.camera.viewMatrix[12], later.object.worldMatrix[12], later.object.visualRootWorldMatrix.slice(12, 15)], [-4, 9, [9, 3, 3]], 'nothing is a frame behind');
  const debug = installed.kaminosRenderHandoffDebugState();
  assert.equal(debug.targetObjectId, 'splat-1');
  assert.equal(debug.activeHandoff, hybridMeshSplatRoute.lastHandoff);

  const mesh = { id: 'mesh-1', type: 'glb', object: new THREE.Group() };
  const plain = buildRenderHandoffV0(mesh);
  assert.equal(plain.hybridOverlay, null);
  holds(plain.object, { visualRootWorldMatrix: null, sceneTransform: null, splatCorrection: null });
  const shown = { renderRoute: hybridMeshSplatRoute.id, renderCapabilities: renderHandoffCapabilities(), renderHandoffSchema: RENDER_HANDOFF_SCHEMA };
  workingScene.objects = [mesh, record, { id: 'splat-2', type: 'splat', object: record.object, ...shown }];
  const { schema, route, splatObjects } = installed.kaminosRenderHandoffDebugState('splat-1');
  assert.deepEqual([schema, route.id], [RENDER_HANDOFF_SCHEMA, hybridMeshSplatRoute.id]);
  assert.deepEqual(splatObjects, [
    { id: 'splat-1', source: '/one.ply', fileName: 'one.ply', splat: record.splat, renderRoute: null, renderCapabilities: null, renderHandoffSchema: null },
    { id: 'splat-2', source: null, fileName: null, splat: null, ...shown },
  ]);
  for (const [active, target] of [['splat-2', 'splat-2'], ['mesh-1', 'splat-1'], [null, 'splat-1']]) {
    workingScene.activeObjectId = active;
    assert.equal(installed.kaminosRenderHandoffDebugState().targetObjectId, target, `the selected splat, or else the first: ${active}`);
  }
  assert.equal(installed.kaminosRenderHandoffDebugState('mesh-1').targetObjectId, 'mesh-1');
  assert.throws(() => buildRenderHandoffV0({ id: 'gone' }), /requires a registered scene object/);
});

test('applying a correction moves the object and keeps its scene place, and reading it back undoes only the correction', () => {
  const object = createSplatSceneObjectPlaceholder({}), visualRoot = splatVisualRootFor(object);
  object.position.set(1, 2, 3);
  object.userData.kaminosSceneObject = {};
  const record = { type: 'splat', object, splat: {} };
  applySplatCorrectionToRecord(record, correction);
  const placed = { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] };
  assert.notEqual(object.userData.kaminosSceneObject.sceneTransform, record.sceneTransform, 'a copy');
  assert.deepEqual(record.sceneTransform, placed);
  assert.deepEqual(record.splat.correction, correction);
  near(object.position.toArray(), [1.1, 2, 3], 'the pivot');
  near(visualRoot.getWorldPosition(new THREE.Vector3()).toArray(), [1, 2, 3], 'the visible splat');
  assert.deepEqual(object.userData.kaminosSceneObject, { splat: record.splat, sceneTransform: placed });
  applySplatCorrectionToRecord(record);
  assert.deepEqual(record.sceneTransform, placed, 'a second time starts from the same place');

  object.position.x += 5;
  object.rotation.x += 0.5;
  object.scale.multiplyScalar(2);
  syncSplatSceneTransformFromVisual(record);
  near(record.sceneTransform.position, [6, 2, 3], 'the scene place follows a move');
  near([...record.sceneTransform.rotation, ...record.sceneTransform.scale], [0.5, 0, 0, 2, 2, 2], 'the turn and the size are placement, the correction is not');
  near(visualRoot.getWorldPosition(new THREE.Vector3()).toArray(), [6, 2, 3], 'the visible splat is at its new place');
  assert.deepEqual(object.userData.kaminosSceneObject.sceneTransform, record.sceneTransform);

  const mesh = { type: 'glb', object: new THREE.Group() };
  applySplatCorrectionToRecord(mesh, correction);
  syncSplatSceneTransformFromVisual(mesh);
  assert.deepEqual([mesh.sceneTransform, mesh.object.position.toArray()], [undefined, [0, 0, 0]]);
});

test('dragging the pivot or the crop box writes the draft onto the splat', t => {
  const { record } = overlayPage(t);
  const { fields } = correctionPage(t, ['splat-correction-panel']);
  t.after(() => setSplatCorrectionMode(null));
  setSplatCorrectionMode(null);
  assert.equal(syncSplatCorrectionDraftFromActiveTarget(), null);
  assert.equal(syncSplatCorrectionDraftFromTarget(), null);
  record.sceneTransform = { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const target = new THREE.Object3D(), cropTarget = createSplatCorrectionCropTarget();
  const mode = { objectId: 'splat-1', record, target, cropTarget, editMode: 'pivot', dirty: false };
  setSplatCorrectionMode(mode);
  target.position.set(1, 2, 5);
  fields['axisFlips.y'].checked = true;
  record.splat.assetSource = '/asset.ply';
  const moved = syncSplatCorrectionDraftFromActiveTarget();
  assert.equal(record.splat.assetSource, '/asset.ply', 'the rest of what the splat carries is kept');
  assert.equal(Number(fields['centroidOffset.z'].value), 2, 'the panel follows');
  holds(moved, { centroidOffset: [0, 0, 2], axisFlips: [1, -1, 1] });
  assert.deepEqual([record.splat.correction, mode.draftCorrection, mode.dirty], [moved, moved, true]);
  near(record.object.position.toArray(), [1, 2, 5], 'the splat pivot');
  assert.deepEqual(hybridMeshSplatRoute.lastHandoff.object.splatCorrection, moved);

  Object.assign(mode, { editMode: 'crop', dirty: false });
  cropTarget.position.set(1, 0, 0);
  cropTarget.scale.set(2, 4, 6);
  fields['axisFlips.x'].checked = true;
  const crop = syncSplatCorrectionDraftFromActiveTarget();
  assert.equal(record.splat.assetSource, '/asset.ply');
  assert.deepEqual(hybridMeshSplatRoute.lastHandoff.object.splatCorrection, crop);
  assert.equal(record.object.scale.x, -1, 'the splat is turned over in the scene too');
  holds(crop, { crop: { enabled: true, min: [0, -2, -3], max: [2, 2, 3] }, centroidOffset: [0, 0, 2], axisFlips: [-1, -1, 1] });
  assert.deepEqual([record.splat.correction, mode.draftCorrection, mode.dirty], [crop, crop, true]);
  assert.deepEqual([fields['crop.enabled'].checked, Number(fields['crop.max.z'].value)], [true, 3], 'the panel follows');
});

test('a PLY that can be read is previewed as its points, and anything else as a placeholder that says why', async t => {
  const saved = { fetch: globalThis.fetch, warn: console.warn }, warned = [];
  t.after(() => { globalThis.fetch = saved.fetch; console.warn = saved.warn; });
  console.warn = message => warned.push(message);
  const ply = ['ply', 'format ascii 1.0', 'element vertex 2', ...['x', 'y', 'z'].map(axis => `property float ${axis}`), 'end_header', '0 0 0', '1 2 3', ''].join('\n');
  let reply = { ok: true, arrayBuffer: async () => new TextEncoder().encode(ply).buffer };
  globalThis.fetch = async () => reply;
  const asked = { url: '/two.ply', fileName: 'two.ply' };
  const read = await createSplatSceneObjectPreview(asked);
  holds(read.preview, { previewKind: 'point-cloud', pointCount: 2, parser: 'ply-point-cloud-v0', previewDepthTest: false });
  near(read.preview.bounds.size, [1, 2, 3], 'bounds');
  assert.equal(read.object.userData.kaminosSplatPointCloudPreview.totalPointCount, 2);
  assert.equal(warned.length, 0);

  reply = { ok: false, status: 404 };
  const failed = await createSplatSceneObjectPreview(asked);
  holds(failed.preview, { previewKind: 'placeholder', pointCount: 0, parseError: 'PLY fetch failed 404' });
  assert.equal(warned.length, 1);
  assert.equal(failed.object.userData.kaminosSplatPlaceholder.placeholderOnly, true);
  for (const [fileName, parseError] of [['two.spz', /SPZ decode is not implemented/], ['two.ksplat', /unsupported splat preview format/]]) {
    const other = await createSplatSceneObjectPreview({ url: '/two', fileName });
    assert.match(other.preview.parseError, parseError);
    holds(other.preview, { previewKind: 'placeholder', pointCount: 0 });
    assert.equal(other.object.userData.kaminosSplatPointCloudPreview, undefined);
  }

  const object = createSplatSceneObjectPlaceholder(asked), visualRoot = splatVisualRootFor(object);
  assert.deepEqual([object.name, visualRoot.name, visualRoot.parent], ['two.ply', 'splat-visual-root', object]);
  const [marker] = visualRoot.children;
  assert.notEqual(sceneEnvironment.read().intensity, 1, 'not what a new material has');
  assert.deepEqual([marker.castShadow, marker.receiveShadow], [false, false]);
  holds(marker.material, { envMapIntensity: sceneEnvironment.read().intensity, wireframe: true, transparent: true });
  assert.equal(createSplatSceneObjectPlaceholder({ metadata: { label: 'Kept' }, fileName: 'two.ply' }).name, 'Kept');
  assert.deepEqual(object.userData.kaminosSplatPlaceholder, { schema: RENDER_HANDOFF_SCHEMA, source: '/two.ply', fileName: 'two.ply', route: hybridMeshSplatRoute.id, placeholderOnly: true });
});
