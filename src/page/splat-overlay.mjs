// The page's splat family: the Hybrid Renderer overlay's module URL, host, panels, renderer controls, projection
// helpers, frames, scene context and its telemetry, state and debug names, starting and stopping it, the render handoff
// and its route, the point-cloud preview, its placeholder and its crop, and splat corrections: reading, composing,
// editing and showing them. Moved from index.html with the text unchanged, except that loadHybridSplatOverlayModule
// resolves a relative URL itself; the page imports what it still uses. The functions that call page code which has no
// module yet are still in the page.
import * as THREE from 'three';
import { SCENE_HDR_PRESETS as HDR_ENVS } from '../scene-environment-presets.mjs';
import { chooseSplatCropFrame, createSplatPointSubsetGeometry, parsePlyPointCloud, replaceSplatPointGeometry, splatPointInsideCrop } from '../splat-point-cloud.mjs';
import { camera, renderer, scene, sceneEnvironment, workingScene } from '../workbench-state/stage.mjs';
import { applySceneObjectTransformState, cloneTransformState, escapeHtml, greenroomHumanizeName, isSceneItemVisible, kaminosApiReadRouteFromUrl, numberTriplet, provenanceForSource, sceneObjectTransformState, selectedSceneObjectEntry, setInfo, setSceneObjectSceneTransform, splatSceneTransformState } from './shared.mjs';

export const RENDER_HANDOFF_SCHEMA = 'kaminos.render-handoff.v0';

export let splatCorrectionMode = null;
/** Entering and leaving correction mode is page code, and it writes this through here. */
export function setSplatCorrectionMode(value) { splatCorrectionMode = value; }

export const SPLAT_CROP_TARGET_MIN_SIZE = 0.02;

export const DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL = 'http://127.0.0.1:5173/src/splatOverlay.ts';
export const HYBRID_SPLAT_OVERLAY_MODULE_URL_PARAMS = [
  'hybrid_splat_overlay_module_url',
  'hybridSplatOverlayModuleUrl',
  'splat_overlay_module_url',
];

export function hybridSplatOverlayModuleUrlFromSearch() {
  const params = new URLSearchParams(window.location.search);
  for (const name of HYBRID_SPLAT_OVERLAY_MODULE_URL_PARAMS) {
    const value = params.get(name);
    if (value && value.trim()) return value.trim();
  }
  return null;
}

export function initialHybridSplatOverlayModuleUrl() {
  return hybridSplatOverlayModuleUrlFromSearch()
    || localStorage.getItem('kaminosHybridSplatOverlayModuleUrl')
    || DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL;
}

export class HybridMeshSplatRoute {
  constructor() {
    this.id = 'hybrid-mesh-splat-route-stub';
    this.version = 'p0-placeholder';
    this.lastHandoff = null;
    this.lastUpdatedAt = null;
  }

  capabilities() {
    const overlayActive = hybridSplatOverlayIsRendering();
    if (!overlayActive) {
      return {
        meshDepthOcclusion: false,
        sharedCanvasComposite: false,
        activeAO: false,
        realSplatRendering: false,
        canvasMode: 'three-point-cloud-preview',
        sharedCommandEncoder: false,
        correctionAppliedMode: null,
        cropAppliedByRenderer: false,
        sceneContextAccepted: false,
      };
    }
    const overlayCapabilities = hybridSplatOverlayState.handle?.capabilities || {};
    return {
      meshDepthOcclusion: overlayCapabilities.meshDepthOcclusion === false ? false : false,
      sharedCanvasComposite: overlayCapabilities.sharedCanvasComposite === false ? false : false,
      sharedCommandEncoder: overlayCapabilities.sharedCommandEncoder === false ? false : false,
      activeAO: false,
      realSplatRendering: true,
      canvasMode: overlayCapabilities.canvasMode || 'dual-canvas-overlay',
      correctionAppliedMode: 'visual-root-world-matrix',
      cropAppliedByRenderer: hybridSplatOverlayCropAppliedByRenderer(),
      sceneContextAccepted: hybridSplatOverlayState.sceneContextAccepted,
    };
  }

  updateHandoff(handoff) {
    this.lastHandoff = handoff;
    this.lastUpdatedAt = new Date().toISOString();
    return handoff;
  }

  debugState() {
    return {
      id: this.id,
      version: this.version,
      capabilities: this.capabilities(),
      overlay: hybridSplatOverlayDebugState(),
      lastUpdatedAt: this.lastUpdatedAt,
      lastHandoff: this.lastHandoff,
    };
  }
}

export const hybridMeshSplatRoute = new HybridMeshSplatRoute();

export function hybridSplatOverlayIsRendering() {
  return !!hybridSplatOverlayState.handle
    && hybridSplatOverlayState.status === 'rendering'
    && !!hybridSplatOverlayState.objectId;
}

export function hybridSplatOverlayCropAppliedByRenderer() {
  const handle = hybridSplatOverlayState.handle;
  if (!handle || !hybridSplatOverlayIsRendering()) return false;
  if (typeof handle.cropAppliedByRenderer === 'boolean') return handle.cropAppliedByRenderer;
  if (typeof handle.correctionApplication?.cropApplied === 'boolean') {
    return handle.correctionApplication.cropApplied;
  }
  return false;
}

export function hybridSplatOverlayHandleSupportsCrop(handle) {
  if (!handle) return false;
  const capabilities = handle.capabilities || {};
  return capabilities.cropAppliedByRenderer === true
    || capabilities.crop === true
    || capabilities.correctionCrop === true
    || capabilities.correction?.crop === true;
}

export function splatRecordRequiresRendererCrop(record) {
  return normalizeSplatCorrection(record?.splat?.correction).crop.enabled === true;
}

export function clearHybridSplatOverlayHandle() {
  const handle = hybridSplatOverlayState.handle;
  if (handle) {
    handle.stop?.();
    handle.destroy?.();
  }
  hybridSplatOverlayState.handle = null;
  hybridSplatOverlayState.lastFrame = null;
  hybridSplatOverlayState.lastSceneContext = null;
  hybridSplatOverlayState.sceneContextAccepted = false;
  hybridSplatOverlayState.sceneContextTelemetry = null;
  hybridSplatOverlayState.rendererControlsTelemetry = null;
  hybridSplatOverlayState.frameCount = 0;
}

export function hybridSplatOverlayDebugState() {
  const handle = hybridSplatOverlayState.handle;
  return {
    status: hybridSplatOverlayState.status,
    error: hybridSplatOverlayState.error,
    moduleUrl: hybridSplatOverlayState.moduleUrl,
    objectId: hybridSplatOverlayState.objectId,
    loadedSource: hybridSplatOverlayState.loadedSource,
    loadedFileName: hybridSplatOverlayState.loadedFileName,
    loadedAt: hybridSplatOverlayState.loadedAt,
    frameCount: hybridSplatOverlayState.frameCount,
    canvasMode: hybridSplatOverlayIsRendering() ? 'dual-canvas-overlay' : null,
    correctionAppliedMode: hybridSplatOverlayIsRendering() ? 'visual-root-world-matrix' : null,
    cropAppliedByRenderer: hybridSplatOverlayCropAppliedByRenderer(),
    canvasConnected: !!handle?.canvas?.isConnected,
    sceneLoaded: !!handle?.scene,
    capabilities: handle?.capabilities || null,
    handleCapabilities: handle?.capabilities || null,
    sourceIdentity: handle?.sourceIdentity || null,
    correctionApplication: handle?.correctionApplication || null,
    sceneContextAccepted: hybridSplatOverlayState.sceneContextAccepted,
    sceneContextTelemetry: hybridSplatOverlayState.sceneContextTelemetry,
    rendererControlsTelemetry: hybridSplatOverlayState.rendererControlsTelemetry,
    lastSceneContext: hybridSplatOverlayState.lastSceneContext,
    lastFrame: hybridSplatOverlayState.lastFrame,
  };
}

export function hybridSplatOverlayProjectionMatrixForPbrnext(projectionMatrix) {
  const compensated = new THREE.Matrix4().copy(projectionMatrix);
  // PBRnext's standalone overlay internally applies a vertical clip-space flip.
  // Kaminos already supplies a Three camera in its own screen frame, so pre-flip
  // the Y projection row to make PBRnext's internal flip cancel back to Kaminos.
  compensated.elements[5] *= -1;
  return compensated;
}

export function hybridSplatOverlayPbrnextEffectiveProjection(projectionMatrixPassedToPbrnext) {
  const effective = new THREE.Matrix4().copy(projectionMatrixPassedToPbrnext);
  effective.elements[5] *= -1;
  return effective;
}

export function hybridSplatOverlayProjectToScreen(point, viewMatrix, projectionMatrix, viewport) {
  const clip = new THREE.Vector4(point[0], point[1], point[2], 1)
    .applyMatrix4(viewMatrix)
    .applyMatrix4(projectionMatrix);
  const safeW = Math.abs(clip.w) > 1e-8 ? clip.w : 1e-8;
  const ndc = [clip.x / safeW, clip.y / safeW, clip.z / safeW];
  return {
    x: (ndc[0] * 0.5 + 0.5) * viewport.width,
    y: (1 - (ndc[1] * 0.5 + 0.5)) * viewport.height,
    ndc,
    clip: [clip.x, clip.y, clip.z, clip.w],
    w: clip.w,
  };
}

export function hybridSplatOverlayProjectionProbe(frame = hybridSplatOverlayState.lastFrame) {
  if (!frame?.effectiveViewMatrix || !frame?.projectionMatrix || !frame?.viewport) return null;
  const probePoint = Array.isArray(frame.rawAssetBoundsCenter) && frame.rawAssetBoundsCenter.length === 3
    ? [
        frame.rawAssetBoundsCenter[0],
        frame.rawAssetBoundsCenter[1] + (Array.isArray(frame.rawAssetBoundsSize) ? (frame.rawAssetBoundsSize[1] || 0) * 0.25 : 0.25),
        frame.rawAssetBoundsCenter[2],
      ]
    : [0, 0, 0];
  const viewMatrix = new THREE.Matrix4().fromArray(frame.effectiveViewMatrix);
  const hostProjection = new THREE.Matrix4().fromArray(frame.projectionMatrix);
  const overlayProjectionArgument = new THREE.Matrix4().fromArray(frame.overlayProjectionMatrix || frame.projectionMatrix);
  const overlayEffectiveProjection = hybridSplatOverlayPbrnextEffectiveProjection(overlayProjectionArgument);
  const uncompensatedOverlayEffectiveProjection = hybridSplatOverlayPbrnextEffectiveProjection(hostProjection);
  return {
    schema: 'kaminos.hybrid-splat-overlay.projection-probe.v0',
    objectId: frame.objectId || null,
    source: frame.source || null,
    projectionFrameMode: frame.projectionFrameMode || 'uncompensated',
    probePoint,
    probePointRole: 'raw-asset-upper-quarter',
    viewport: frame.viewport,
    kaminosPreviewScreen: hybridSplatOverlayProjectToScreen(probePoint, viewMatrix, hostProjection, frame.viewport),
    pbrnextOverlayScreen: hybridSplatOverlayProjectToScreen(probePoint, viewMatrix, overlayEffectiveProjection, frame.viewport),
    pbrnextUncompensatedScreen: hybridSplatOverlayProjectToScreen(probePoint, viewMatrix, uncompensatedOverlayEffectiveProjection, frame.viewport),
  };
}

export function setHybridSplatOverlayStatus(status, error = null) {
  hybridSplatOverlayState.status = status;
  hybridSplatOverlayState.error = error ? String(error.message || error) : null;
  updateHybridSplatOverlayPanel(selectedSceneObjectEntry());
  updateHybridSplatViewportControls(selectedSceneObjectEntry());
}

export function hybridSplatOverlayModuleUrl() {
  return hybridSplatOverlayState.moduleUrl || DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL;
}

export function setHybridSplatOverlayModuleUrl(url, options = {}) {
  const { persist = true } = options;
  const nextUrl = String(url || '').trim() || DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL;
  if (nextUrl !== hybridSplatOverlayState.moduleUrl) {
    hybridSplatOverlayState.moduleUrl = nextUrl;
    hybridSplatOverlayState.module = null;
  }
  if (persist) localStorage.setItem('kaminosHybridSplatOverlayModuleUrl', hybridSplatOverlayState.moduleUrl);
  updateHybridSplatOverlayPanel(selectedSceneObjectEntry());
  updateHybridSplatViewportControls(selectedSceneObjectEntry());
  return hybridSplatOverlayState.moduleUrl;
}

export function currentHybridOverlayViewport() {
  const size = new THREE.Vector2();
  if (renderer?.getDrawingBufferSize) {
    renderer.getDrawingBufferSize(size);
  } else {
    size.set(window.innerWidth || 0, window.innerHeight || 0);
  }
  return {
    width: size.x,
    height: size.y,
    devicePixelRatio: window.devicePixelRatio || 1,
  };
}

export function currentHybridSplatOverlayEnvironmentContext() {
  const env = HDR_ENVS[sceneEnvironment.read().name] || HDR_ENVS.studio || {};
  const intensity = sceneEnvironment.read().intensity;
  const rotationY = sceneEnvironment.read().rotation;
  const exposure = sceneEnvironment.read().exposure;
  return {
    name: sceneEnvironment.read().name,
    label: env.label || sceneEnvironment.read().name || 'unknown',
    url: env.url || null,
    preset: sceneEnvironment.read().name,
    intensity,
    rotationY,
    exposure,
    toneMapping: renderer?.toneMapping === THREE.AgXToneMapping ? 'AgXToneMapping' : renderer?.toneMapping === THREE.ACESFilmicToneMapping ? 'ACESFilmicToneMapping' : String(renderer?.toneMapping ?? 'unknown'),
    backgroundVisible: sceneEnvironment.read().showBackground,
    backgroundBlur: sceneEnvironment.read().backgroundBlur,
  };
}

export function hybridSplatOverlayEnvironmentKind(environment) {
  if (environment?.url) return 'hdr-url';
  if (environment?.preset && environment.preset !== 'neutral') return 'preset';
  return 'none';
}

export function buildHybridSplatOverlaySceneContextV0(frame = hybridSplatOverlayState.lastFrame) {
  const viewport = frame?.viewport || currentHybridOverlayViewport();
  const environment = currentHybridSplatOverlayEnvironmentContext();
  return {
    schema: 'hybrid-render.scene-context.v0',
    producer: {
      app: 'kaminos',
      route: 'hybrid-mesh-splat-overlay',
      frame: hybridSplatOverlayState.frameCount,
      updatedAt: new Date().toISOString(),
    },
    coordinateSystem: {
      worldUnits: 'kaminos-scene-units',
      upAxis: 'Y',
      handedness: 'three-js-right-handed',
    },
    camera: {
      projectionFrame: 'three-webgpu-host',
      viewMatrix: frame?.overlayViewMatrix || (camera ? Array.from(camera.matrixWorldInverse.elements) : null),
      projectionMatrix: frame?.projectionMatrix || (camera ? Array.from(camera.projectionMatrix.elements) : null),
      positionWorld: frame?.cameraPositionWorld || (camera ? camera.getWorldPosition(new THREE.Vector3()).toArray() : null),
      viewport,
    },
    lighting: {
      environment: {
        kind: hybridSplatOverlayEnvironmentKind(environment),
        name: environment.name,
        label: environment.label,
        url: environment.url,
        preset: environment.preset,
        intensity: environment.intensity,
        rotationY: environment.rotationY,
      },
      exposure: environment.exposure,
      toneMapping: environment.toneMapping,
    },
    composition: {
      mode: 'dual-canvas-overlay',
      background: 'transparent',
      capabilities: {
        meshDepthOcclusion: false,
        sharedCanvasComposite: false,
        sharedCommandEncoder: false,
      },
      hostBackground: {
        visible: environment.backgroundVisible,
        blur: environment.backgroundBlur,
      },
    },
  };
}

export function hybridSplatOverlaySceneContextCapability(handle = hybridSplatOverlayState.handle) {
  const overlayCapabilities = handle?.capabilities || {};
  return {
    meshDepthOcclusion: false,
    sharedCanvasComposite: false,
    sharedCommandEncoder: false,
    realSplatRendering: !!handle,
    canvasMode: overlayCapabilities.canvasMode || (handle ? 'dual-canvas-overlay' : 'three-point-cloud-preview'),
    sceneContextApi: typeof handle?.setSceneContext === 'function',
  };
}

export function normalizeRendererSceneContextHonoredFields(resultObject) {
  if (Array.isArray(resultObject?.honoredFields)) return resultObject.honoredFields.slice();
  const honored = resultObject?.honored;
  if (!honored || typeof honored !== 'object' || Array.isArray(honored)) return [];
  const fieldMap = {
    environment: 'lighting.environment',
    environmentIntensity: 'lighting.environment.intensity',
    environmentRotation: 'lighting.environment.rotationY',
    exposure: 'lighting.exposure',
    toneMapping: 'lighting.toneMapping',
    lights: 'lighting.lights',
    depthSource: 'composition.depthSource',
  };
  return Object.entries(fieldMap)
    .filter(([key]) => honored[key] === true)
    .map(([, field]) => field);
}

export function normalizeRendererSceneContextUnsupportedFields(resultObject, fallbackUnsupportedFields = []) {
  if (Array.isArray(resultObject?.unsupportedFields)) return resultObject.unsupportedFields.slice();
  if (Array.isArray(resultObject?.unsupported)) return resultObject.unsupported.slice();
  return fallbackUnsupportedFields.slice();
}

export function normalizeRendererSceneContextHonoredMap(resultObject) {
  const honored = resultObject?.honored;
  if (!honored || typeof honored !== 'object' || Array.isArray(honored)) return null;
  return Object.fromEntries(
    Object.entries(honored).filter(([, value]) => typeof value === 'boolean')
  );
}

export function normalizeHybridSplatSceneContextTelemetry(result, context, options = {}) {
  const hasTelemetryObject = !!result && typeof result === 'object' && !Array.isArray(result);
  const resultObject = hasTelemetryObject ? result : {};
  const hasStructuredTelemetry = hasTelemetryObject && typeof resultObject.accepted === 'boolean';
  const fallbackUnsupportedFields = Array.isArray(options.unsupportedFields)
    ? options.unsupportedFields.slice()
    : (hasStructuredTelemetry ? [] : ['setSceneContext.telemetry']);
  const fallbackMissing = options.missing === true || !hasStructuredTelemetry;
  const fallbackFailurePhase = options.failurePhase
    || (hasStructuredTelemetry ? null : 'setSceneContext.telemetry');
  const fallbackMessage = options.message
    || (hasStructuredTelemetry ? null : 'Renderer setSceneContext did not return structured acceptance telemetry');
  const acceptedFields = hasStructuredTelemetry && Array.isArray(resultObject.acceptedFields)
    ? resultObject.acceptedFields.slice()
    : [];
  const honoredFields = hasStructuredTelemetry ? normalizeRendererSceneContextHonoredFields(resultObject) : [];
  const rejectedFields = hasStructuredTelemetry && Array.isArray(resultObject.rejectedFields) ? resultObject.rejectedFields.slice() : [];
  const unsupportedFields = hasStructuredTelemetry
    ? normalizeRendererSceneContextUnsupportedFields(resultObject, fallbackUnsupportedFields)
    : fallbackUnsupportedFields;
  return {
    schema: 'kaminos.hybrid-splat-overlay.scene-context-telemetry.v0',
    rendererSchema: hasStructuredTelemetry && typeof resultObject.schema === 'string' ? resultObject.schema : null,
    contextSchema: context?.schema || null,
    contextFrame: context?.producer?.frame ?? null,
    contextFrameId: context?.producer?.frameId ?? null,
    contextTimestamp: context?.producer?.updatedAt || null,
    rendererTimestamp: hasStructuredTelemetry && typeof resultObject.timestamp === 'string' ? resultObject.timestamp : null,
    rendererFrameId: hasStructuredTelemetry && typeof resultObject.frameId === 'string' ? resultObject.frameId : null,
    route: hybridMeshSplatRoute.id,
    capability: hybridSplatOverlaySceneContextCapability(),
    accepted: resultObject.accepted === true,
    acceptedFields,
    honored: hasStructuredTelemetry ? normalizeRendererSceneContextHonoredMap(resultObject) : null,
    honoredFields,
    unsupportedFields,
    rejectedFields,
    stale: resultObject.stale === true,
    missing: resultObject.missing === true || fallbackMissing,
    ignored: resultObject.ignored === true,
    failurePhase: resultObject.failurePhase || fallbackFailurePhase,
    message: resultObject.message || fallbackMessage,
  };
}

export function publishHybridSplatOverlaySceneContext(handle, frame = hybridSplatOverlayState.lastFrame) {
  const sceneContext = buildHybridSplatOverlaySceneContextV0(frame);
  hybridSplatOverlayState.lastSceneContext = sceneContext;
  if (!handle || typeof handle.setSceneContext !== 'function') {
    hybridSplatOverlayState.sceneContextAccepted = false;
    hybridSplatOverlayState.sceneContextTelemetry = normalizeHybridSplatSceneContextTelemetry(null, sceneContext, {
      missing: true,
      failurePhase: 'setSceneContext.api',
      message: 'Renderer handle does not expose setSceneContext',
      unsupportedFields: ['handle.setSceneContext'],
    });
    return hybridSplatOverlayState.sceneContextTelemetry;
  }
  const result = handle.setSceneContext(sceneContext);
  const telemetry = normalizeHybridSplatSceneContextTelemetry(result, sceneContext);
  hybridSplatOverlayState.sceneContextAccepted = telemetry.accepted === true;
  hybridSplatOverlayState.sceneContextTelemetry = telemetry;
  return telemetry;
}

export function hybridControlNumber(id, fallback) {
  const input = document.getElementById(id);
  const value = Number(input?.value);
  return Number.isFinite(value) ? value : fallback;
}

export function hybridControlCheckbox(id, fallback) {
  const input = document.getElementById(id);
  return input instanceof HTMLInputElement ? input.checked : fallback;
}

export function hybridSplatRendererControlsPayload() {
  return {
    schema: 'hybrid-render.splat-renderer-controls.v0',
    material: {
      roughness: {
        contrast: hybridControlNumber('hybrid-control-roughness-contrast', 1),
        brightness: 0,
        gamma: 1,
      },
      metalness: {
        contrast: hybridControlNumber('hybrid-control-metalness-contrast', 1),
        brightness: 0,
        gamma: 1,
      },
      albedo: {
        contrast: hybridControlNumber('hybrid-control-albedo-contrast', 1),
        brightness: 0,
        gamma: 1,
      },
    },
    emissive: {
      intensity: hybridControlNumber('hybrid-control-emissive-intensity', 3),
      threshold: hybridControlNumber('hybrid-control-emissive-threshold', 0.05),
    },
    normal: {
      forceScreenSpace: hybridControlCheckbox('hybrid-control-normal-force-screen', false),
    },
    ao: {
      enabled: hybridControlCheckbox('hybrid-control-ao-enabled', true),
      radius: hybridControlNumber('hybrid-control-ao-radius', 0.15),
      intensity: hybridControlNumber('hybrid-control-ao-intensity', 1.5),
      falloff: 1.0,
      thickness: 1.81,
      slices: 3,
      steps: 4,
    },
  };
}

export function updateHybridSplatRendererControlLabels() {
  document.querySelectorAll('[data-hybrid-control-value-for]').forEach(label => {
    const input = document.getElementById(label.getAttribute('data-hybrid-control-value-for'));
    const value = Number(input?.value);
    if (!Number.isFinite(value)) return;
    label.textContent = value.toFixed(2);
  });
}

export function publishHybridSplatRendererControls(handle = hybridSplatOverlayState.handle) {
  updateHybridSplatRendererControlLabels();
  const controls = hybridSplatRendererControlsPayload();
  if (!handle || typeof handle.setRendererControls !== 'function') {
    hybridSplatOverlayState.rendererControlsTelemetry = {
      schema: 'kaminos.hybrid-splat-overlay.renderer-controls-telemetry.v0',
      controls,
      accepted: false,
      missing: true,
      failurePhase: 'setRendererControls.api',
      message: 'Renderer handle does not expose setRendererControls',
      timestamp: new Date().toISOString(),
    };
    return hybridSplatOverlayState.rendererControlsTelemetry;
  }
  try {
    const result = handle.setRendererControls(controls);
    hybridSplatOverlayState.rendererControlsTelemetry = result && typeof result === 'object'
      ? result
      : {
          schema: 'kaminos.hybrid-splat-overlay.renderer-controls-telemetry.v0',
          controls,
          accepted: false,
          missing: true,
          failurePhase: 'setRendererControls.telemetry',
          message: 'Renderer setRendererControls did not return structured telemetry',
          timestamp: new Date().toISOString(),
        };
  } catch (error) {
    hybridSplatOverlayState.rendererControlsTelemetry = {
      schema: 'kaminos.hybrid-splat-overlay.renderer-controls-telemetry.v0',
      controls,
      accepted: false,
      missing: false,
      failurePhase: 'setRendererControls.call',
      message: String(error?.message || error),
      timestamp: new Date().toISOString(),
    };
  }
  return hybridSplatOverlayState.rendererControlsTelemetry;
}

export function toggleHybridSplatRendererControlsPopover() {
  const popover = document.getElementById('hybrid-splat-renderer-controls-popover');
  if (!popover) return false;
  popover.hidden = !popover.hidden;
  updateHybridSplatRendererControlLabels();
  return !popover.hidden;
}

export async function toggleHybridSplatViewportRenderer() {
  const entry = selectedSplatRecord();
  const activeTarget = entry && hybridSplatOverlayState.objectId === entry.id;
  if (activeTarget && (hybridSplatOverlayState.status === 'rendering' || hybridSplatOverlayState.status === 'loading')) {
    return stopHybridSplatOverlay();
  }
  return startSelectedSplatHybridRenderer();
}

export function updateHybridSplatViewportControls(entry) {
  const controls = document.getElementById('hybrid-splat-viewport-controls');
  if (!controls) return;
  const isSplat = entry?.type === 'splat';
  controls.hidden = !isSplat;
  if (!isSplat) return;
  const activeTarget = hybridSplatOverlayState.objectId === entry.id;
  const busy = hybridSplatOverlayState.status === 'loading';
  const rendering = activeTarget && hybridSplatOverlayState.status === 'rendering';
  const hasSource = !!entry.source;
  const startButton = document.getElementById('hybrid-splat-viewport-start-button');
  const reloadButton = document.getElementById('hybrid-splat-viewport-reload-button');
  const statusEl = document.getElementById('hybrid-splat-viewport-status');
  if (startButton) {
    startButton.disabled = busy || (!hasSource && !rendering);
    startButton.textContent = busy && activeTarget ? 'Starting...' : (rendering ? 'Stop Hybrid' : 'Start Hybrid');
    startButton.classList.toggle('rendering', rendering);
  }
  if (reloadButton) reloadButton.disabled = busy || !hasSource;
  if (statusEl) {
    const cropNote = `crop=${hybridSplatOverlayCropAppliedByRenderer()}`;
    const mode = rendering ? 'dual-canvas P0' : 'point-cloud preview';
    const source = entry.fileName || entry.label || entry.source || 'no source';
    const detail = `${hybridSplatOverlayState.status} · ${mode} · ${cropNote} · ${source}`;
    statusEl.textContent = hybridSplatOverlayState.error ? `${detail} · ${hybridSplatOverlayState.error}` : detail;
    statusEl.classList.toggle('error', hybridSplatOverlayState.status === 'error');
  }
}

export function splatOverlayCorrectionIdentity(record, assetFrame = splatRawAssetToPreviewMatrix(record)) {
  const correction = normalizeSplatCorrection(record?.splat?.correction);
  const identity = {
    rotation: correction.orientation.rotation.slice(),
    axisFlips: correction.axisFlips.map(value => value < 0),
    centroidOffset: correction.centroidOffset.slice(),
    crop: JSON.parse(JSON.stringify(correction.crop)),
  };
  if (assetFrame?.matrix) {
    identity.cropCoordinateMatrix = Array.from(assetFrame.matrix.elements);
    identity.cropCoordinateFrame = 'kaminos-raw-asset-to-preview';
  }
  return identity;
}

export function applyHybridSplatOverlayCorrectionIdentity(handle, record, assetFrame = splatRawAssetToPreviewMatrix(record)) {
  if (!handle || !record) return null;
  const correctionIdentity = splatOverlayCorrectionIdentity(record, assetFrame);
  handle.setCorrectionIdentity(correctionIdentity);
  return correctionIdentity;
}

export function splatRawAssetToPreviewMatrix(record) {
  if (record?.splat?.previewKind !== 'point-cloud') return null;
  const bounds = record.splat?.bounds || null;
  const center = Array.isArray(bounds?.center) ? bounds.center.map(Number) : null;
  const size = Array.isArray(bounds?.size) ? bounds.size.map(Number) : null;
  if (!center || center.length !== 3 || !center.every(Number.isFinite)
      || !size || size.length !== 3 || !size.every(Number.isFinite)) {
    return null;
  }
  const maxExtent = Math.max(size[0], size[1], size[2], 1e-6);
  const scale = 2 / maxExtent;
  const matrix = new THREE.Matrix4()
    .makeScale(scale, scale, scale)
    .multiply(new THREE.Matrix4().makeTranslation(-center[0], -center[1], -center[2]));
  return {
    matrix,
    scale,
    center,
    size,
  };
}

export async function loadHybridSplatOverlayModule() {
  const moduleUrl = hybridSplatOverlayModuleUrl();
  if (hybridSplatOverlayState.module && hybridSplatOverlayState.moduleUrl === moduleUrl) {
    return hybridSplatOverlayState.module;
  }
  // import() resolves a relative address against this file. The URL is given relative to the document.
  const address = /^\.{0,2}\//.test(moduleUrl) ? new URL(moduleUrl, document.baseURI).href : moduleUrl;
  const loaded = await import(address);
  if (typeof loaded.createSplatOverlay !== 'function') {
    throw new Error('Hybrid overlay module did not export createSplatOverlay');
  }
  hybridSplatOverlayState.module = loaded;
  hybridSplatOverlayState.moduleUrl = moduleUrl;
  return loaded;
}

export function updateHybridSplatOverlayPanel(entry) {
  updateHybridSplatViewportControls(entry);
  const panel = document.getElementById('splat-hybrid-renderer-panel');
  if (!panel) return;
  const isSplat = entry?.type === 'splat';
  panel.hidden = !isSplat;
  if (!isSplat) return;
  const urlInput = document.getElementById('splat-hybrid-renderer-module-url');
  if (urlInput && document.activeElement !== urlInput) urlInput.value = hybridSplatOverlayModuleUrl();
  const statusEl = document.getElementById('splat-hybrid-renderer-status');
  if (statusEl) {
    const activeTarget = hybridSplatOverlayState.objectId === entry.id;
    const source = hybridSplatOverlayState.loadedSource || entry.source || 'no source';
    const cropNote = `renderer crop=${hybridSplatOverlayCropAppliedByRenderer()}`;
    const mode = hybridSplatOverlayIsRendering() ? 'dual-canvas P0' : 'point-cloud fallback';
    const detail = activeTarget || hybridSplatOverlayState.status !== 'rendering'
      ? `${hybridSplatOverlayState.status} · ${mode} · ${cropNote} · ${source}`
      : `${hybridSplatOverlayState.status} on ${hybridSplatOverlayState.objectId} · ${mode} · ${cropNote}`;
    statusEl.textContent = hybridSplatOverlayState.error
      ? `${detail} · ${hybridSplatOverlayState.error}`
      : detail;
    statusEl.classList.toggle('error', hybridSplatOverlayState.status === 'error');
  }
  const startButton = document.getElementById('splat-hybrid-renderer-start-button');
  const reloadButton = document.getElementById('splat-hybrid-renderer-reload-button');
  const stopButton = document.getElementById('splat-hybrid-renderer-stop-button');
  const busy = hybridSplatOverlayState.status === 'loading';
  const hasSource = !!entry.source;
  if (startButton) startButton.disabled = busy || !hasSource;
  if (reloadButton) reloadButton.disabled = busy || !hasSource;
  if (stopButton) stopButton.disabled = !hybridSplatOverlayState.handle;
}

export function prepareHybridSplatOverlayHost(host) {
  if (!host) return null;
  host.style.position = 'absolute';
  host.style.inset = '0';
  host.style.pointerEvents = 'none';
  host.style.overflow = 'hidden';
  host.style.zIndex = '2';
  return host;
}

export async function ensureHybridSplatOverlayHandle() {
  const host = document.getElementById('hybrid-splat-overlay-host');
  if (!host) throw new Error('Hybrid overlay host is missing');
  prepareHybridSplatOverlayHost(host);
  if (hybridSplatOverlayState.handle) return hybridSplatOverlayState.handle;
  const module = await loadHybridSplatOverlayModule();
  hybridSplatOverlayState.handle = await module.createSplatOverlay(host, {
    alphaDensityMode: 'coverage-aware',
  });
  return hybridSplatOverlayState.handle;
}

export function updateHybridSplatOverlayFrame() {
  const handle = hybridSplatOverlayState.handle;
  const record = selectedSplatRecord(hybridSplatOverlayState.objectId);
  if (!handle || !record?.object || !camera) return null;
  document.getElementById('hybrid-splat-overlay-host').style.visibility=isSceneItemVisible(record.id)?'':'hidden';
  camera.updateMatrixWorld?.();
  record.object.updateMatrixWorld?.(true);
  const visualRoot = splatVisualRootFor(record.object) || record.object;
  visualRoot.updateMatrixWorld?.(true);
  const assetFrame = splatRawAssetToPreviewMatrix(record);
  const overlayAssetWorldMatrix = assetFrame
    ? new THREE.Matrix4().multiplyMatrices(visualRoot.matrixWorld, assetFrame.matrix)
    : new THREE.Matrix4().copy(visualRoot.matrixWorld);
  const overlayViewMatrix = new THREE.Matrix4().copy(camera.matrixWorldInverse);
  const effectiveViewMatrix = new THREE.Matrix4().multiplyMatrices(overlayViewMatrix, overlayAssetWorldMatrix);
  const cameraWorld = camera.getWorldPosition(new THREE.Vector3());
  const cameraLocal = cameraWorld.clone().applyMatrix4(new THREE.Matrix4().copy(overlayAssetWorldMatrix).invert());
  const view = new Float32Array(overlayViewMatrix.elements);
  const overlayProjectionMatrix = hybridSplatOverlayProjectionMatrixForPbrnext(camera.projectionMatrix);
  const projection = new Float32Array(overlayProjectionMatrix.elements);
  const cameraPosition = new Float32Array(cameraWorld.toArray());
  const viewport = currentHybridOverlayViewport();
  handle.setViewport(viewport.width, viewport.height, viewport.devicePixelRatio);
  handle.setModelMatrix(new Float32Array(overlayAssetWorldMatrix.elements));
  handle.setCameraMatrices(view, projection, cameraPosition);
  hybridSplatOverlayState.frameCount += 1;
  hybridSplatOverlayState.lastFrame = {
    schema: 'kaminos.hybrid-splat-overlay.frame.v0',
    objectId: record.id,
    source: record.source || null,
    canvasMode: 'dual-canvas-overlay',
    correctionAppliedMode: 'visual-root-world-matrix',
    assetFrameMode: assetFrame ? 'raw-ply-to-normalized-preview' : 'preview-local',
    modelMatrixFrameMode: 'pbrnext-setModelMatrix-owned',
    cropAppliedByRenderer: hybridSplatOverlayCropAppliedByRenderer(),
    viewport,
    objectWorldMatrix: Array.from(record.object.matrixWorld.elements),
    visualRootWorldMatrix: Array.from(visualRoot.matrixWorld.elements),
    overlayAssetWorldMatrix: Array.from(overlayAssetWorldMatrix.elements),
    rawAssetToPreviewMatrix: assetFrame ? Array.from(assetFrame.matrix.elements) : null,
    rawAssetToPreviewScale: assetFrame?.scale || null,
    rawAssetBoundsCenter: assetFrame?.center || null,
    rawAssetBoundsSize: assetFrame?.size || null,
    overlayViewMatrix: Array.from(overlayViewMatrix.elements),
    effectiveViewMatrix: Array.from(effectiveViewMatrix.elements),
    projectionMatrix: Array.from(camera.projectionMatrix.elements),
    overlayProjectionMatrix: Array.from(overlayProjectionMatrix.elements),
    projectionFrameMode: 'pbrnext-vertical-flip-precompensated',
    cameraPositionWorld: Array.from(cameraPosition),
    cameraPositionInSplatLocal: Array.from(cameraLocal.toArray()),
    splatCorrection: normalizeSplatCorrection(record.splat?.correction),
    overlayCapabilities: handle.capabilities || null,
    sourceIdentity: handle.sourceIdentity || null,
    correctionApplication: handle.correctionApplication || null,
    updatedAt: new Date().toISOString(),
  };
  hybridSplatOverlayState.lastFrame.projectionProbe = hybridSplatOverlayProjectionProbe(hybridSplatOverlayState.lastFrame);
  hybridSplatOverlayState.lastFrame.sceneContextTelemetry = publishHybridSplatOverlaySceneContext(handle, hybridSplatOverlayState.lastFrame);
  hybridSplatOverlayState.lastFrame.rendererControlsTelemetry = publishHybridSplatRendererControls(handle);
  return hybridSplatOverlayState.lastFrame;
}

export async function startSelectedSplatHybridRenderer() {
  const entry = selectedSplatRecord();
  if (!entry) {
    setInfo('Select a splat first');
    return null;
  }
  if (!entry.source) {
    setInfo('Selected splat has no reloadable source');
    return null;
  }
  try {
    setHybridSplatOverlayStatus('loading');
    if (hybridSplatOverlayState.handle && hybridSplatOverlayState.objectId && hybridSplatOverlayState.objectId !== entry.id) {
      stopHybridSplatOverlay({ silent: true });
    }
    hybridSplatOverlayState.objectId = entry.id;
    hybridSplatOverlayState.loadedSource = entry.source;
    hybridSplatOverlayState.loadedFileName = entry.fileName || entry.label || null;
    const handle = await ensureHybridSplatOverlayHandle();
    if (splatRecordRequiresRendererCrop(entry) && !hybridSplatOverlayHandleSupportsCrop(handle)) {
      const error = new Error('Renderer crop unsupported for cropped splat; keeping Kaminos point-cloud preview active');
      clearHybridSplatOverlayHandle();
      setHybridSplatOverlayStatus('error', error);
      buildRenderHandoffV0(entry);
      window._kaminosDirty?.();
      setInfo(error.message);
      return hybridSplatOverlayDebugState();
    }
    await handle.loadPly(entry.source, entry.fileName || entry.label || 'splat.ply');
    applyHybridSplatOverlayCorrectionIdentity(handle, entry, splatRawAssetToPreviewMatrix(entry));
    publishHybridSplatRendererControls(handle);
    updateHybridSplatOverlayFrame();
    handle.start();
    hybridSplatOverlayState.loadedSource = entry.source;
    hybridSplatOverlayState.loadedFileName = entry.fileName || entry.label || null;
    hybridSplatOverlayState.loadedAt = new Date().toISOString();
    setHybridSplatOverlayStatus('rendering');
    buildRenderHandoffV0(entry);
    window._kaminosDirty?.();
    setInfo(`Hybrid renderer overlay started: ${entry.label || entry.fileName || entry.id}`);
    return hybridSplatOverlayDebugState();
  } catch (error) {
    setHybridSplatOverlayStatus('error', error);
    setInfo(`Hybrid renderer overlay failed: ${error.message}`);
    throw error;
  }
}

export function stopHybridSplatOverlay(options = {}) {
  clearHybridSplatOverlayHandle();
  hybridSplatOverlayState.objectId = null;
  hybridSplatOverlayState.loadedSource = null;
  hybridSplatOverlayState.loadedFileName = null;
  hybridSplatOverlayState.loadedAt = null;
  setHybridSplatOverlayStatus('idle');
  const active = selectedSplatRecord();
  if (active) buildRenderHandoffV0(active);
  if (!options.silent) setInfo('Hybrid renderer overlay stopped');
  return hybridSplatOverlayDebugState();
}

export async function reloadSelectedSplatHybridRenderer() {
  stopHybridSplatOverlay({ silent: true });
  return startSelectedSplatHybridRenderer();
}

export function renderHandoffCapabilities() {
  return hybridMeshSplatRoute.capabilities();
}

export function buildRenderHandoffV0(record) {
  if (!record?.object) throw new Error('Render handoff requires a registered scene object');
  camera?.updateMatrixWorld?.();
  record.object.updateMatrixWorld?.(true);
  const visualRoot = record.type === 'splat' ? splatVisualRootFor(record.object) : null;
  visualRoot?.updateMatrixWorld?.(true);
  const size = new THREE.Vector2();
  if (renderer?.getDrawingBufferSize) {
    renderer.getDrawingBufferSize(size);
  } else {
    size.set(window.innerWidth || 0, window.innerHeight || 0);
  }
  const handoff = {
    schema: RENDER_HANDOFF_SCHEMA,
    route: hybridMeshSplatRoute.id,
    rendererRoute: hybridMeshSplatRoute.id,
    objectId: record.id,
    objectType: record.type,
    source: record.source || null,
    assetSource: record.splat?.assetSource || record.source || null,
    fileName: record.fileName || null,
    viewport: {
      width: size.x,
      height: size.y,
      devicePixelRatio: window.devicePixelRatio || 1,
    },
    camera: camera ? {
      projectionMatrix: Array.from(camera.projectionMatrix.elements),
      viewMatrix: Array.from(camera.matrixWorldInverse.elements),
      worldPosition: camera.getWorldPosition(new THREE.Vector3()).toArray(),
    } : null,
    object: {
      worldMatrix: Array.from(record.object.matrixWorld.elements),
      visualRootWorldMatrix: visualRoot ? Array.from(visualRoot.matrixWorld.elements) : null,
      transform: sceneObjectTransformState(record.object),
      sceneTransform: record.type === 'splat' ? splatSceneTransformState(record) : null,
      splatCorrection: record.type === 'splat' ? normalizeSplatCorrection(record.splat?.correction) : null,
    },
    capabilities: renderHandoffCapabilities(),
    hybridOverlay: record.type === 'splat' ? hybridSplatOverlayDebugState() : null,
    evidence: {
      schema: RENDER_HANDOFF_SCHEMA,
      routeId: hybridMeshSplatRoute.id,
      rendererId: 'kaminos-three-tsl-editor',
      sourcePreserved: !!record.source,
      hybridOverlayActive: hybridSplatOverlayIsRendering(),
      cropAppliedByRenderer: hybridSplatOverlayCropAppliedByRenderer(),
      generatedAt: new Date().toISOString(),
    },
  };
  return hybridMeshSplatRoute.updateHandoff(handoff);
}

export function defaultSplatCorrection() {
  return {
    orientation: { rotation: [0, 0, 0] },
    axisFlips: [1, 1, 1],
    centroidOffset: [0, 0, 0],
    crop: { enabled: false, min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
  };
}

export function axisFlipTriplet(value, fallback = [1, 1, 1]) {
  if (!Array.isArray(value) || value.length !== 3) return [...fallback];
  return value.map(item => Number(item) < 0 ? -1 : 1);
}

export function normalizeSplatCorrection(correction = {}) {
  const defaults = defaultSplatCorrection();
  return {
    orientation: {
      rotation: numberTriplet(correction?.orientation?.rotation, defaults.orientation.rotation),
    },
    axisFlips: axisFlipTriplet(correction?.axisFlips, defaults.axisFlips),
    centroidOffset: numberTriplet(correction?.centroidOffset, defaults.centroidOffset),
    crop: {
      enabled: !!correction?.crop?.enabled,
      min: numberTriplet(correction?.crop?.min, defaults.crop.min),
      max: numberTriplet(correction?.crop?.max, defaults.crop.max),
    },
  };
}

export function composeSplatVisualTransform(sceneTransform = {}, correction = {}) {
  const scenePlacement = cloneTransformState(sceneTransform);
  const normalized = normalizeSplatCorrection(correction);
  return {
    position: scenePlacement.position,
    rotation: scenePlacement.rotation.map((value, index) => value + normalized.orientation.rotation[index]),
    scale: scenePlacement.scale.map((value, index) => value * normalized.axisFlips[index]),
  };
}

export function composeSplatObjectPivotTransform(sceneTransform = {}, correction = {}) {
  const visualTransform = composeSplatVisualTransform(sceneTransform, correction);
  const normalized = normalizeSplatCorrection(correction);
  const scenePlacement = cloneTransformState(sceneTransform);
  return {
    ...visualTransform,
    position: scenePlacement.position.map((value, index) => value + normalized.centroidOffset[index]),
  };
}

export function splatVisualRootFor(object) {
  return object?.userData?.kaminosSplatVisualRoot || null;
}

export function applySplatVisualRootOffset(record, sceneTransform = record?.sceneTransform, correction = record?.splat?.correction) {
  const visualRoot = splatVisualRootFor(record?.object);
  if (!record?.object || !visualRoot) return null;
  const scenePlacement = cloneTransformState(sceneTransform);
  record.object.updateMatrixWorld?.(true);
  const anchorWorld = new THREE.Vector3(...scenePlacement.position);
  const anchorLocal = record.object.worldToLocal(anchorWorld.clone());
  visualRoot.position.copy(anchorLocal);
  visualRoot.rotation.set(0, 0, 0);
  visualRoot.scale.set(1, 1, 1);
  visualRoot.updateMatrixWorld?.(true);
  return anchorLocal.toArray();
}

export function applySplatVisualRootOffsetForObject(object, sceneTransform = {}, correction = {}) {
  const visualRoot = splatVisualRootFor(object);
  if (!object || !visualRoot) return null;
  const scenePlacement = cloneTransformState(sceneTransform);
  object.updateMatrixWorld?.(true);
  const anchorWorld = new THREE.Vector3(...scenePlacement.position);
  const anchorLocal = object.worldToLocal(anchorWorld.clone());
  visualRoot.position.copy(anchorLocal);
  visualRoot.rotation.set(0, 0, 0);
  visualRoot.scale.set(1, 1, 1);
  visualRoot.updateMatrixWorld?.(true);
  return anchorLocal.toArray();
}

export function applySplatCorrectionToRecord(record, correction = record?.splat?.correction) {
  if (!record?.object || record.type !== 'splat') return;
  const nextCorrection = normalizeSplatCorrection(correction);
  if (record.splat) record.splat.correction = nextCorrection;
  if (!record.sceneTransform) setSceneObjectSceneTransform(record, sceneObjectTransformState(record.object));
  applySceneObjectTransformState(record.object, composeSplatObjectPivotTransform(record.sceneTransform, nextCorrection));
  applySplatVisualRootOffset(record, record.sceneTransform, nextCorrection);
  applySplatPointCloudCropPreview(record);
  if (record.object?.userData?.kaminosSceneObject) {
    record.object.userData.kaminosSceneObject.splat = record.splat;
    record.object.userData.kaminosSceneObject.sceneTransform = cloneTransformState(record.sceneTransform);
  }
}

export function syncSplatSceneTransformFromVisual(record) {
  if (!record?.object || record.type !== 'splat') return;
  const visual = sceneObjectTransformState(record.object);
  const correction = normalizeSplatCorrection(record.splat?.correction);
  setSceneObjectSceneTransform(record, {
    position: visual.position.map((value, index) => value - correction.centroidOffset[index]),
    rotation: visual.rotation.map((value, index) => value - correction.orientation.rotation[index]),
    scale: visual.scale.map((value, index) => value * correction.axisFlips[index]),
  });
  applySplatVisualRootOffset(record, record.sceneTransform, correction);
}

export function splatAssetRouteIdentity(splat = {}) {
  const provenance = splat?.provenance || {};
  const root = provenance.root_id || splat.root_id || null;
  const path = provenance.asset_path || splat.assetPath || splat.path || null;
  if (!root || !path) return null;
  return { root, path };
}

export async function fetchSplatAssetCorrection(splat = {}) {
  const route = splatAssetRouteIdentity(splat);
  if (!route) return null;
  const resp = await fetch('/api/splat-correction' + '?' + new URLSearchParams(route));
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || data.error) return null;
  return data.correction ? normalizeSplatCorrection(data.correction) : null;
}

export function setSceneObjectSplatMetadata(record, splat) {
  if (!record) return;
  record.splat = splat || null;
  if (record.object?.userData?.kaminosSceneObject) {
    record.object.userData.kaminosSceneObject.splat = record.splat;
  }
}

export function selectedSplatRecord(id = workingScene.activeObjectId) {
  const entry = workingScene.objects.find(record => record.id === id) || null;
  return entry?.type === 'splat' ? entry : null;
}

export function splatCorrectionTransformTarget() {
  if (!splatCorrectionMode) return null;
  return splatCorrectionMode.editMode === 'crop'
    ? splatCorrectionMode.cropTarget
    : splatCorrectionMode.target;
}

export function cropCenterAndSize(crop = {}) {
  const normalized = normalizeSplatCorrection({ crop: { enabled: crop.enabled, min: crop.min, max: crop.max } }).crop;
  const min = normalized.min;
  const max = normalized.max;
  return {
    center: min.map((value, index) => (value + max[index]) / 2),
    size: min.map((value, index) => Math.max(Math.abs(max[index] - value), SPLAT_CROP_TARGET_MIN_SIZE)),
  };
}

export function cropFromCenterAndSize(center = [0, 0, 0], size = [1, 1, 1]) {
  const safeCenter = numberTriplet(center, [0, 0, 0]);
  const safeSize = numberTriplet(size, [1, 1, 1]).map(value => Math.max(Math.abs(value), SPLAT_CROP_TARGET_MIN_SIZE));
  return {
    enabled: true,
    min: safeCenter.map((value, index) => value - safeSize[index] / 2),
    max: safeCenter.map((value, index) => value + safeSize[index] / 2),
  };
}

export function createSplatCorrectionCropTarget() {
  const target = new THREE.Object3D();
  target.name = 'splat-correction-crop-target';
  const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const fill = new THREE.Mesh(boxGeometry, new THREE.MeshBasicMaterial({
    color: 0x2f9bd8,
    transparent: true,
    opacity: 0.08,
    depthTest: false,
    depthWrite: false,
  }));
  fill.name = 'splat-correction-crop-fill';
  fill.renderOrder = 998;
  const edgeGeometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
  const edges = new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({
    color: 0x92dcff,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
  }));
  edges.name = 'splat-correction-crop-edges';
  edges.renderOrder = 999;
  target.add(fill);
  target.add(edges);
  target.visible = false;
  return target;
}

export function setSplatCropTargetFromCorrection(target, correction) {
  if (!target) return;
  const normalized = normalizeSplatCorrection(correction);
  const bounds = cropCenterAndSize(normalized.crop);
  target.position.fromArray(bounds.center);
  target.rotation.set(0, 0, 0);
  target.scale.fromArray(bounds.size);
  target.visible = !!normalized.crop.enabled;
}

export function splatCropTargetParentForRecord(record) {
  return splatVisualRootFor(record?.object) || record?.object || scene;
}

export function attachSplatCropTargetToRecord(target, record) {
  if (!target) return null;
  const parent = splatCropTargetParentForRecord(record);
  if (target.parent !== parent) parent.add(target);
  return parent;
}

export function updateSplatCropTargetVisibility() {
  if (!splatCorrectionMode?.cropTarget) return;
  const correction = normalizeSplatCorrection(splatCorrectionMode.record?.splat?.correction);
  splatCorrectionMode.cropTarget.visible = !!correction.crop.enabled || splatCorrectionMode.editMode === 'crop';
}

export function setSplatCorrectionTargetsFromCorrection(correction) {
  if (!splatCorrectionMode) return;
  setSplatCorrectionTargetFromCorrection(splatCorrectionMode.target, correction, splatCorrectionMode.record);
  setSplatCropTargetFromCorrection(splatCorrectionMode.cropTarget, correction);
  updateSplatCropTargetVisibility();
}

export function splatCorrectionFromTarget(target, fallback = {}, record = null) {
  const fields = readSplatCorrectionFields();
  const basePosition = splatSceneTransformState(record).position;
  const targetPosition = target?.position?.toArray?.();
  return normalizeSplatCorrection({
    ...fallback,
    orientation: { rotation: target?.rotation ? [target.rotation.x, target.rotation.y, target.rotation.z] : fallback?.orientation?.rotation },
    axisFlips: fields.axisFlips || fallback?.axisFlips,
    centroidOffset: targetPosition ? targetPosition.map((value, index) => value - basePosition[index]) : fallback?.centroidOffset,
    crop: fields.crop || fallback?.crop,
  });
}

export function updateSplatCorrectionModeUi() {
  const badge = document.getElementById('splat-correction-mode-badge');
  const status = document.getElementById('splat-correction-mode-status');
  const editButton = document.getElementById('splat-correction-mode-button');
  const revertButton = document.getElementById('splat-correction-revert-button');
  const doneButton = document.getElementById('splat-correction-done-button');
  const pivotButton = document.getElementById('splat-correction-pivot-mode-button');
  const cropButton = document.getElementById('splat-correction-crop-mode-button');
  const active = !!splatCorrectionMode;
  if (badge) badge.hidden = !active;
  if (status && active) {
    const record = splatCorrectionMode.record;
    const dirty = splatCorrectionMode.dirty ? 'unsaved draft' : 'saved draft';
    const tool = splatCorrectionMode.editMode === 'crop' ? 'crop' : 'pivot';
    status.innerHTML = `${escapeHtml(record.label || record.fileName || record.id)} · ${tool} · <span class="${splatCorrectionMode.dirty ? 'splat-correction-mode-dirty' : ''}">${dirty}</span>`;
  }
  if (editButton) {
    editButton.textContent = active ? 'Editing Correction' : 'Edit Correction';
    editButton.classList.toggle('active', active);
  }
  if (pivotButton) pivotButton.classList.toggle('active', active && splatCorrectionMode.editMode !== 'crop');
  if (cropButton) cropButton.classList.toggle('active', active && splatCorrectionMode.editMode === 'crop');
  if (revertButton) revertButton.hidden = !active;
  if (doneButton) doneButton.hidden = !active;
  updateSplatCropTargetVisibility();
}

export function setSplatCorrectionDraftDirty(dirty = true) {
  if (!splatCorrectionMode) return;
  splatCorrectionMode.dirty = !!dirty;
  updateSplatCorrectionModeUi();
}

export function syncSplatCorrectionDraftFromTarget() {
  if (!splatCorrectionMode) return null;
  const { record, target } = splatCorrectionMode;
  const correction = splatCorrectionFromTarget(target, record.splat?.correction, record);
  splatCorrectionMode.draftCorrection = correction;
  setSceneObjectSplatMetadata(record, {
    ...record.splat,
    correction,
  });
  applySplatCorrectionToRecord(record, correction);
  buildRenderHandoffV0(record);
  setSplatCorrectionDraftDirty(true);
  updateSplatCorrectionPanel(record);
  setSplatCropTargetFromCorrection(splatCorrectionMode.cropTarget, correction);
  return correction;
}

export function setSplatCorrectionTargetFromCorrection(target, correction, record = null) {
  const normalized = normalizeSplatCorrection(correction);
  const basePosition = splatSceneTransformState(record).position;
  target.position.fromArray(basePosition.map((value, index) => value + normalized.centroidOffset[index]));
  target.rotation.set(...normalized.orientation.rotation);
  target.scale.set(1, 1, 1);
}

export function syncSplatCorrectionDraftFromCropTarget() {
  if (!splatCorrectionMode) return null;
  const { record, cropTarget } = splatCorrectionMode;
  const current = normalizeSplatCorrection(record.splat?.correction);
  const targetTransform = sceneObjectTransformState(cropTarget);
  const correction = normalizeSplatCorrection({
    ...current,
    axisFlips: readSplatCorrectionFields().axisFlips,
    crop: cropFromCenterAndSize(targetTransform.position, targetTransform.scale),
  });
  setSceneObjectSplatMetadata(record, {
    ...record.splat,
    correction,
  });
  applySplatCorrectionToRecord(record, correction);
  buildRenderHandoffV0(record);
  splatCorrectionMode.draftCorrection = correction;
  setSplatCorrectionDraftDirty(true);
  updateSplatCorrectionPanel(record);
  setSplatCropTargetFromCorrection(cropTarget, correction);
  return correction;
}

export function syncSplatCorrectionDraftFromActiveTarget() {
  if (splatCorrectionMode?.editMode === 'crop') return syncSplatCorrectionDraftFromCropTarget();
  return syncSplatCorrectionDraftFromTarget();
}

export function formatInspectorNumber(value, digits = 3) {
  if (!Number.isFinite(value)) return '';
  return Number(value.toFixed(digits)).toString();
}

export function setSplatCorrectionField(name, value) {
  const input = document.querySelector(`[data-splat-correction-field="${name}"]`);
  if (!input) return;
  if (input.type === 'checkbox') input.checked = !!value;
  else if (document.activeElement !== input) input.value = formatInspectorNumber(Number(value || 0));
}

export function readSplatCorrectionFields() {
  const numberValue = (name, fallback = 0) => {
    const input = document.querySelector(`[data-splat-correction-field="${name}"]`);
    const value = Number(input?.value);
    return Number.isFinite(value) ? value : fallback;
  };
  const axisFlip = name => document.querySelector(`[data-splat-correction-field="${name}"]`)?.checked ? -1 : 1;
  return normalizeSplatCorrection({
    axisFlips: [
      axisFlip('axisFlips.x'),
      axisFlip('axisFlips.y'),
      axisFlip('axisFlips.z'),
    ],
    centroidOffset: [
      numberValue('centroidOffset.x'),
      numberValue('centroidOffset.y'),
      numberValue('centroidOffset.z'),
    ],
    crop: {
      enabled: !!document.querySelector('[data-splat-correction-field="crop.enabled"]')?.checked,
      min: [
        numberValue('crop.min.x', -0.5),
        numberValue('crop.min.y', -0.5),
        numberValue('crop.min.z', -0.5),
      ],
      max: [
        numberValue('crop.max.x', 0.5),
        numberValue('crop.max.y', 0.5),
        numberValue('crop.max.z', 0.5),
      ],
    },
  });
}

export function updateSplatCorrectionPanel(entry) {
  const panel = document.getElementById('splat-correction-panel');
  if (!panel) return;
  const isSplat = entry?.type === 'splat';
  panel.hidden = !isSplat;
  updateHybridSplatOverlayPanel(entry);
  if (!isSplat) return;
  const correction = normalizeSplatCorrection(entry.splat?.correction);
  setSplatCorrectionField('centroidOffset.x', correction.centroidOffset[0]);
  setSplatCorrectionField('centroidOffset.y', correction.centroidOffset[1]);
  setSplatCorrectionField('centroidOffset.z', correction.centroidOffset[2]);
  setSplatCorrectionField('axisFlips.x', correction.axisFlips[0] < 0);
  setSplatCorrectionField('axisFlips.y', correction.axisFlips[1] < 0);
  setSplatCorrectionField('axisFlips.z', correction.axisFlips[2] < 0);
  setSplatCorrectionField('crop.enabled', correction.crop.enabled);
  setSplatCorrectionField('crop.min.x', correction.crop.min[0]);
  setSplatCorrectionField('crop.min.y', correction.crop.min[1]);
  setSplatCorrectionField('crop.min.z', correction.crop.min[2]);
  setSplatCorrectionField('crop.max.x', correction.crop.max[0]);
  setSplatCorrectionField('crop.max.y', correction.crop.max[1]);
  setSplatCorrectionField('crop.max.z', correction.crop.max[2]);
}

export function kaminosSplatAssetRouteLabel(path, fileName) {
  const parts = String(path || '').split('/').filter(Boolean);
  const genericFile = /^(output|splat|pointcloud|point-cloud|asset)\.ply$/i.test(fileName || '');
  const source = genericFile && parts.length > 1 ? parts[parts.length - 2] : (fileName || parts[parts.length - 1]);
  return greenroomHumanizeName(source, fileName || 'Splat asset');
}

export function kaminosSplatAssetRouteFromSearch(params = new URLSearchParams(window.location.search)) {
  const requestedRoot = params.get('splat_root');
  const requestedPath = params.get('splat_path');
  const legacyPlyPath = params.get('ply_path');
  const splatUrl = params.get('splat_url');
  const plyUrl = params.get('ply_url');
  let route = null;
  if (requestedRoot && requestedPath) {
    route = {
      requestedRoot,
      requestedPath,
      sourceParam: 'splat_root/splat_path',
    };
  } else {
    route = kaminosApiReadRouteFromUrl(splatUrl) || kaminosApiReadRouteFromUrl(plyUrl);
    if (!route && legacyPlyPath) {
      route = {
        requestedRoot: params.get('ply_root') || 'splat-inbox',
        requestedPath: legacyPlyPath,
        sourceParam: 'ply_path',
      };
    }
  }
  if (!route) return null;
  const effectiveUrl = `/api/read?${new URLSearchParams({ root: route.requestedRoot, path: route.requestedPath }).toString()}`;
  const fileName = route.requestedPath.split('/').pop() || 'splat.ply';
  return {
    ...route,
    effectiveUrl,
    fileName,
    label: kaminosSplatAssetRouteLabel(route.requestedPath, fileName),
  };
}

export function createSplatSceneObjectPlaceholder({ url, fileName, display, metadata = {} } = {}) {
  const group = new THREE.Group();
  const visualRoot = new THREE.Group();
  visualRoot.name = 'splat-visual-root';
  const marker = new THREE.Mesh(
    new THREE.BoxGeometry(1.35, 1.35, 1.35),
    new THREE.MeshStandardMaterial({
      color: 0x5ad7ff,
      emissive: 0x0b2730,
      roughness: 0.5,
      metalness: 0.0,
      transparent: true,
      opacity: 0.32,
      wireframe: true,
      envMapIntensity: sceneEnvironment.read().intensity,
    })
  );
  marker.castShadow = false;
  marker.receiveShadow = false;
  visualRoot.add(marker);
  group.add(visualRoot);
  group.name = display?.title || metadata.label || fileName || 'Splat placeholder';
  group.userData.kaminosSplatVisualRoot = visualRoot;
  group.userData.kaminosSplatPlaceholder = {
    schema: RENDER_HANDOFF_SCHEMA,
    source: url || null,
    fileName: fileName || null,
    route: hybridMeshSplatRoute.id,
    placeholderOnly: true,
  };
  return group;
}

export function applySplatPointCloudCropPreview(record) {
  if (!record?.object || record.type !== 'splat') return null;
  const preview = record.object.userData?.kaminosSplatPointCloudPreview || null;
  if (!preview) return null;
  const correction = normalizeSplatCorrection(record.splat?.correction);
  const editModeActive = splatCorrectionMode?.objectId === record.id;
  let includedIndices = null;
  let excludedIndices = [];
  let cropFrame = 'uncropped';
  let cropFrameCounts = null;
  if (correction.crop.enabled) {
    includedIndices = [];
    const cropMin = [
      Math.min(correction.crop.min[0], correction.crop.max[0]),
      Math.min(correction.crop.min[1], correction.crop.max[1]),
      Math.min(correction.crop.min[2], correction.crop.max[2]),
    ];
    const cropMax = [
      Math.max(correction.crop.min[0], correction.crop.max[0]),
      Math.max(correction.crop.min[1], correction.crop.max[1]),
      Math.max(correction.crop.min[2], correction.crop.max[2]),
    ];
    const frameChoice = chooseSplatCropFrame(preview, correction, cropMin, cropMax);
    cropFrame = frameChoice.frame;
    cropFrameCounts = frameChoice;
    for (let index = 0; index < preview.totalPointCount; index++) {
      if (splatPointInsideCrop(preview.sourcePositions, index, correction, cropMin, cropMax, cropFrame)) includedIndices.push(index);
      else excludedIndices.push(index);
    }
  }
  const includedGeometry = createSplatPointSubsetGeometry(
    preview.sourcePositions,
    preview.sourceColors,
    includedIndices,
  );
  const excludedGeometry = createSplatPointSubsetGeometry(
    preview.sourcePositions,
    preview.sourceColors,
    excludedIndices,
  );
  replaceSplatPointGeometry(preview.includedPoints, includedGeometry);
  replaceSplatPointGeometry(preview.excludedPoints, excludedGeometry);
  const includedPointCount = includedIndices ? includedIndices.length : preview.totalPointCount;
  const excludedPointCount = excludedIndices.length;
  preview.includedPoints.visible = includedPointCount > 0;
  preview.excludedPoints.visible = editModeActive && excludedPointCount > 0;
  preview.debug = {
    cropEnabled: correction.crop.enabled,
    editModeActive,
    cropFrame,
    cropFrameCounts,
    includedPointCount,
    excludedPointCount,
  };
  return preview.debug;
}

export function createSplatPointCloudObject(pointCloud, { url, fileName, display, metadata = {} } = {}) {
  const group = new THREE.Group();
  const visualRoot = new THREE.Group();
  visualRoot.name = 'splat-visual-root';
  const pointSize = Math.max(0.012, Math.min(0.085, 0.62 / Math.sqrt(pointCloud.pointCount)));
  const includedMaterial = new THREE.PointsMaterial({
    size: pointSize,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.92,
    depthTest: false,
    depthWrite: false,
  });
  const excludedMaterial = new THREE.PointsMaterial({
    size: pointSize,
    sizeAttenuation: true,
    vertexColors: true,
    transparent: true,
    opacity: 0.18,
    depthTest: false,
    depthWrite: false,
  });
  const includedPoints = new THREE.Points(
    createSplatPointSubsetGeometry(pointCloud.positions, pointCloud.colors),
    includedMaterial,
  );
  const excludedPoints = new THREE.Points(
    createSplatPointSubsetGeometry(pointCloud.positions, pointCloud.colors, []),
    excludedMaterial,
  );
  includedPoints.name = 'splat-point-cloud-included-preview';
  excludedPoints.name = 'splat-point-cloud-crop-context-preview';
  includedPoints.frustumCulled = false;
  excludedPoints.frustumCulled = false;
  includedPoints.renderOrder = 10;
  excludedPoints.renderOrder = 9;
  excludedPoints.visible = false;
  visualRoot.add(excludedPoints);
  visualRoot.add(includedPoints);
  group.add(visualRoot);
  group.name = display?.title || metadata.label || fileName || 'Splat point cloud';
  group.userData.kaminosSplatVisualRoot = visualRoot;
  group.userData.kaminosSplatPointCloudPreview = {
    sourcePositions: pointCloud.positions,
    sourceColors: pointCloud.colors,
    totalPointCount: pointCloud.pointCount,
    includedPoints,
    excludedPoints,
    includedMaterial,
    excludedMaterial,
    debug: {
      cropEnabled: false,
      editModeActive: false,
      includedPointCount: pointCloud.pointCount,
      excludedPointCount: 0,
    },
  };
  group.userData.kaminosSplatPlaceholder = {
    schema: RENDER_HANDOFF_SCHEMA,
    source: url || null,
    fileName: fileName || null,
    route: hybridMeshSplatRoute.id,
    previewKind: 'point-cloud',
    pointCount: pointCloud.pointCount,
  };
  return group;
}

export async function createSplatSceneObjectPreview({ url, fileName, display, metadata = {} } = {}) {
  const ext = (fileName || '').split('.').pop()?.toLowerCase();
  if (ext === 'ply' && url) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`PLY fetch failed ${response.status}`);
      const pointCloud = parsePlyPointCloud(await response.arrayBuffer());
      return {
        object: createSplatPointCloudObject(pointCloud, { url, fileName, display, metadata }),
        preview: {
          previewKind: 'point-cloud',
          pointCount: pointCloud.pointCount,
          bounds: pointCloud.bounds,
          colorSource: pointCloud.colorSource,
          parser: 'ply-point-cloud-v0',
          previewDepthTest: false,
        },
      };
    } catch (error) {
      console.warn('PLY point-cloud preview failed; using placeholder', error);
      return {
        object: createSplatSceneObjectPlaceholder({ url, fileName, display, metadata }),
        preview: {
          previewKind: 'placeholder',
          pointCount: 0,
          parseError: error?.message || 'PLY point-cloud preview failed',
        },
      };
    }
  }
  return {
    object: createSplatSceneObjectPlaceholder({ url, fileName, display, metadata }),
    preview: {
      previewKind: 'placeholder',
      pointCount: 0,
      parseError: ext === 'spz' ? 'SPZ decode is not implemented in Kaminos preview' : 'unsupported splat preview format',
    },
  };
}

export function greenroomSplatMetadata(display, fileName, url, metadata = {}) {
  const ext = (fileName || '').split('.').pop()?.toLowerCase() || 'ply';
  return {
    ...metadata,
    source: metadata.source ?? url,
    type: 'splat',
    fileName: metadata.fileName ?? fileName,
    label: metadata.label ?? display?.title ?? fileName ?? 'Splat',
    splat: metadata.splat ?? {
      schema: 'kaminos.splat-asset.v0',
      assetSource: url,
      fileName,
      format: ext,
      bounds: null,
      splatCount: null,
      sidecars: [],
      provenance: provenanceForSource(url),
    },
    renderRoute: metadata.renderRoute ?? hybridMeshSplatRoute.id,
    renderCapabilities: metadata.renderCapabilities ?? renderHandoffCapabilities(),
    renderHandoffSchema: metadata.renderHandoffSchema ?? RENDER_HANDOFF_SCHEMA,
  };
}

// The Hybrid Renderer overlay's state. installSplatOverlay creates it.
export let hybridSplatOverlayState;

/** What the page did for this family while it loaded, called from the place in the page where it began: creates the
 * overlay's state, which reads the address and localStorage, and puts this family's debug functions on window. */
export function installSplatOverlay() {
hybridSplatOverlayState = {
  status: 'idle',
  error: null,
  moduleUrl: initialHybridSplatOverlayModuleUrl(),
  module: null,
  handle: null,
  objectId: null,
  loadedSource: null,
  loadedFileName: null,
  loadedAt: null,
  lastFrame: null,
  lastSceneContext: null,
  sceneContextAccepted: false,
  sceneContextTelemetry: null,
  rendererControlsTelemetry: null,
  frameCount: 0,
};

window.kaminosHybridSplatOverlayDebugState = hybridSplatOverlayDebugState;
window.kaminosHybridSplatOverlayProjectionProbe = () => hybridSplatOverlayProjectionProbe();
window.kaminosHybridSplatRendererControlsDebugState = () => hybridSplatOverlayState.rendererControlsTelemetry;
window.kaminosPublishHybridSplatRendererControls = publishHybridSplatRendererControls;
window.kaminosSetHybridSplatOverlayModuleUrl = setHybridSplatOverlayModuleUrl;

window.kaminosSplatPreviewDebugState = function(id = null) {
  const record = id
    ? workingScene.objects.find(item => item.id === id)
    : selectedSplatRecord() || workingScene.objects.find(item => item.type === 'splat');
  const preview = record?.object?.userData?.kaminosSplatPointCloudPreview || null;
  if (!record || !preview) return null;
  return {
    objectId: record.id,
    previewKind: 'point-cloud',
    cropEnabled: !!preview.debug?.cropEnabled,
    editModeActive: !!preview.debug?.editModeActive,
    cropFrame: preview.debug?.cropFrame || null,
    cropFrameCounts: preview.debug?.cropFrameCounts || null,
    totalPointCount: preview.totalPointCount || 0,
    includedPointCount: preview.debug?.includedPointCount || 0,
    excludedPointCount: preview.debug?.excludedPointCount || 0,
    includedVisible: !!preview.includedPoints?.visible,
    excludedVisible: !!preview.excludedPoints?.visible,
    includedOpacity: preview.includedMaterial?.opacity ?? null,
    excludedOpacity: preview.excludedMaterial?.opacity ?? null,
  };
};

window.kaminosSplatPivotDebugState = function(id = null) {
  const record = id
    ? workingScene.objects.find(item => item.id === id)
    : selectedSplatRecord() || workingScene.objects.find(item => item.type === 'splat');
  if (!record || record.type !== 'splat') return null;
  const visualRoot = splatVisualRootFor(record.object);
  const sceneTransform = splatSceneTransformState(record);
  const correction = normalizeSplatCorrection(record.splat?.correction);
  record.object?.updateMatrixWorld?.(true);
  visualRoot?.updateMatrixWorld?.(true);
  const objectPivot = record.object
    ? record.object.getWorldPosition(new THREE.Vector3()).toArray()
    : null;
  const sceneAnchor = [...sceneTransform.position];
  const correctionPivot = sceneTransform.position.map((value, index) => value + correction.centroidOffset[index]);
  const visualAnchor = visualRoot
    ? visualRoot.localToWorld(new THREE.Vector3(0, 0, 0)).toArray()
    : null;
  return {
    objectId: record.id,
    sceneAnchorWorldPosition: sceneAnchor,
    objectPivotWorldPosition: objectPivot,
    correctionPivotWorldPosition: correctionPivot,
    visualAnchorWorldPosition: visualAnchor,
    visualRootLocalPosition: visualRoot?.position?.toArray?.() || null,
    sceneTransform,
    correction,
  };
};

window.kaminosRenderHandoffDebugState = function(id = null) {
  const requested = id ? workingScene.objects.find(record => record.id === id) : null;
  const active = workingScene.objects.find(record => record.id === workingScene.activeObjectId && record.type === 'splat');
  const firstSplat = workingScene.objects.find(record => record.type === 'splat');
  const target = requested || active || firstSplat || null;
  const activeHandoff = target ? buildRenderHandoffV0(target) : null;
  return {
    schema: RENDER_HANDOFF_SCHEMA,
    route: hybridMeshSplatRoute.debugState(),
    targetObjectId: target?.id || null,
    splatObjects: workingScene.objects
      .filter(record => record.type === 'splat')
      .map(record => ({
        id: record.id,
        source: record.source || null,
        fileName: record.fileName || null,
        splat: record.splat || null,
        renderRoute: record.renderRoute || null,
        renderCapabilities: record.renderCapabilities || null,
        renderHandoffSchema: record.renderHandoffSchema || null,
      })),
    activeHandoff,
  };
};
}
