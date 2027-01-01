// The page's shared state: state that the code of two or more feature families uses, made importable from
// outside the page. A name has one home. It lives here or in index.html, never as a copy in both, with one
// exception: state that is created once.
//
// Who may import this module: index.html, modules under src/page/, and capability files under
// src/workbench-host/. Nothing else. An experiment reaches the scene only through `host`.
//
// This module imports nothing and builds none of the state, so importing it drags nothing into a node test.
// It holds what the page gives it.
//
// Every name is an exported live binding: an importer reads the value this module holds at the moment of use,
// not the value at import. Read a name where it is used, and do not copy it into a variable that outlives the
// call. Until the page has supplied a value a name holds its starting value (undefined, or what the page
// started it at), so code that runs while a module is being imported must not use one.
//
// There are two kinds of name.
//
// Created once: a page constant, or a variable the page assigns exactly once during startup. index.html keeps
// the declaration and the assignment, and one line right after the object exists hands it over with
// publishStage({name}). Handing a name over a second time with a different value throws, because every module
// already using the first object would keep it. Each hand-over line in the page first tests that publishStage
// is a function: many tests run a slice of the page in a context of their own, where it is not defined, and
// the slice has to keep running there.
//
// Replaced while the page runs: the binding lives here and nowhere else. The page imports the name and
// assigns it only by calling its setter. The setter of `name` is `set` followed by the name with its first
// letter capitalised (volumePrototype, setVolumePrototype), and every exported function whose name starts
// with `set` is such a setter, so a tool can report who writes a name by looking for calls to it.
//
// tests/page-state-writes-contracts.mjs warns when the page assigns a created-once name a second time, or assigns
// a replaced one without its setter.
//
// The worker route (?scene_worker=1) never starts the page module, so nothing on that route loads this file.

// Page constants, handed over while the page module loads.
export let proceduralMeshes, groupProxies, groupEditTargets, sceneColliderCollection, GLTFLoader,
  workbenchSceneFrames, volumeCockpitLayoutReady, assemblyGuides, assemblyOutletChoices, proxySnapshots,
  proxyRequirements, reconstructionControlLock, authoredFireUnits, flameFeature, workingScene,
  sceneMaterials, authoredAsh, ashEditTargets, sceneRecords, preparedAssetBounds, sceneLodAssetPool,
  autoPreparedLodSources, sceneGiProxies, sceneLoadRequests, sceneDocument, waterFeature,
  simFrameCoordinator, hybridSplatOverlayState, hybridMeshSplatRoute, flameSourceDataTargets,
  sceneMembership, HDR_ENVS, sceneAO, sceneEnvironment, sceneAppearanceResources, environmentLoader,
  loadingTelemetry, sceneLifecycle, activeSceneStandIns, volumeRebuildApplied, volumeRebuildPending,
  arrivalLightingState, sceneSpotLights, promptEditTargets, sceneMembershipBatch, meshDataTargets,
  colliderEditTargets, burnableEditTargets, giProxyEditTargets, selectionBoxes, startupSceneHash,
  startupRestoreRequested, sceneWorkerRequested;

// Assigned once during startup. The page declares these with no value.
export let scene, camera, controls, transformControls, sceneRaycaster, scenePointerNdc, sceneComponents;

// Assigned once during startup. The page starts these at null, so they start at null here too.
export let samHostConfig = null, groundPlane = null, renderPipeline = null, sceneLightingPreparation = null,
  sceneGeometryPreview = null, selectionFeedback = null, updateSceneGI = null,
  getLocalLiquidDisplayPolicy = null, sceneNavigation = null, scenePlacementTools = null,
  sceneControlHistory = null, sceneCameras = null, viewPie = null, assemblyEditing = null, polyEdit = null,
  workbenchSceneHost = null, ordinarySceneDepthProvider = null, fireUnitSceneDepthProvider = null,
  compositionHost = null, deviceRecovery = null, flameInspector = null, sceneExposureControls = null,
  studioKeyLight = null, studioRimLight = null, ashInspector = null, ashSourceInspector = null,
  sceneBurning = null, sceneSelectionHistory = null, selectionTransforms = null;

// Replaced while the page runs. One home, here; the page writes through the setter. A setter returns the value
// it was given, so it can stand wherever the assignment it replaces stood. A name the page starts with something
// it builds starts at null here, and the page sets it at the line that used to declare it.
// The flame and smoke volume. The page builds it when a volume route starts, and clears and rebuilds it when a
// lost GPU device is recovered.
export let volumePrototype = null;
export function setVolumePrototype(value) { return volumePrototype = value; }

export let applyFlameEmitterPose = null;
export function setApplyFlameEmitterPose(value) { return applyFlameEmitterPose = value; }
export let flameEmitterPose = null;
export function setFlameEmitterPose(value) { return flameEmitterPose = value; }
export let flameDomainGuide = null;
export function setFlameDomainGuide(value) { return flameDomainGuide = value; }
export let localLiquidDomainGuide = null;
export function setLocalLiquidDomainGuide(value) { return localLiquidDomainGuide = value; }
export let worldSmokeGuide = null;
export function setWorldSmokeGuide(value) { return worldSmokeGuide = value; }
export let waterDomainProxy = null;
export function setWaterDomainProxy(value) { return waterDomainProxy = value; }
export let flameDomainScale = 1;
export function setFlameDomainScale(value) { return flameDomainScale = value; }
export let renderingMode = 'all';
export function setRenderingMode(value) { return renderingMode = value; }
export let selectionCaptureSuspended = false;
export function setSelectionCaptureSuspended(value) { return selectionCaptureSuspended = value; }
export let sceneGISettings = null;
export function setSceneGISettings(value) { return sceneGISettings = value; }
export let glbFileName = 'model.glb';
export function setGlbFileName(value) { return glbFileName = value; }
export let activeSceneComposition = null;
export function setActiveSceneComposition(value) { return activeSceneComposition = value; }
export let sceneBeautyLods = null;
export function setSceneBeautyLods(value) { return sceneBeautyLods = value; }
export let greenroomPreviewState = null;
export function setGreenroomPreviewState(value) { return greenroomPreviewState = value; }
export let sceneFireLightingHistory = null;
export function setSceneFireLightingHistory(value) { return sceneFireLightingHistory = value; }
export let currentAngularCount = 24;
export function setCurrentAngularCount(value) { return currentAngularCount = value; }
export let previousAngularCount = null;
export function setPreviousAngularCount(value) { return previousAngularCount = value; }
export let activeVolumeRayBudgetPreset = null;
export function setActiveVolumeRayBudgetPreset(value) { return activeVolumeRayBudgetPreset = value; }
export let routedVolumeRayBudgetPreset = null;
export function setRoutedVolumeRayBudgetPreset(value) { return routedVolumeRayBudgetPreset = value; }
export let activeCanonicalVolumeMacroPreset = null;
export function setActiveCanonicalVolumeMacroPreset(value) { return activeCanonicalVolumeMacroPreset = value; }
export let kaminosAssetSmokeLinkState = null;
export function setKaminosAssetSmokeLinkState(value) { return kaminosAssetSmokeLinkState = value; }

// Created once: what publishStage accepts, and how it writes each binding.
const assign = {
  proceduralMeshes(value) { proceduralMeshes = value; },
  groupProxies(value) { groupProxies = value; },
  groupEditTargets(value) { groupEditTargets = value; },
  sceneColliderCollection(value) { sceneColliderCollection = value; },
  GLTFLoader(value) { GLTFLoader = value; },
  workbenchSceneFrames(value) { workbenchSceneFrames = value; },
  volumeCockpitLayoutReady(value) { volumeCockpitLayoutReady = value; },
  assemblyGuides(value) { assemblyGuides = value; },
  assemblyOutletChoices(value) { assemblyOutletChoices = value; },
  proxySnapshots(value) { proxySnapshots = value; },
  proxyRequirements(value) { proxyRequirements = value; },
  reconstructionControlLock(value) { reconstructionControlLock = value; },
  authoredFireUnits(value) { authoredFireUnits = value; },
  flameFeature(value) { flameFeature = value; },
  workingScene(value) { workingScene = value; },
  sceneMaterials(value) { sceneMaterials = value; },
  authoredAsh(value) { authoredAsh = value; },
  ashEditTargets(value) { ashEditTargets = value; },
  sceneRecords(value) { sceneRecords = value; },
  preparedAssetBounds(value) { preparedAssetBounds = value; },
  sceneLodAssetPool(value) { sceneLodAssetPool = value; },
  autoPreparedLodSources(value) { autoPreparedLodSources = value; },
  sceneGiProxies(value) { sceneGiProxies = value; },
  sceneLoadRequests(value) { sceneLoadRequests = value; },
  sceneDocument(value) { sceneDocument = value; },
  waterFeature(value) { waterFeature = value; },
  simFrameCoordinator(value) { simFrameCoordinator = value; },
  hybridSplatOverlayState(value) { hybridSplatOverlayState = value; },
  hybridMeshSplatRoute(value) { hybridMeshSplatRoute = value; },
  flameSourceDataTargets(value) { flameSourceDataTargets = value; },
  sceneMembership(value) { sceneMembership = value; },
  HDR_ENVS(value) { HDR_ENVS = value; },
  sceneAO(value) { sceneAO = value; },
  sceneEnvironment(value) { sceneEnvironment = value; },
  sceneAppearanceResources(value) { sceneAppearanceResources = value; },
  environmentLoader(value) { environmentLoader = value; },
  loadingTelemetry(value) { loadingTelemetry = value; },
  scene(value) { scene = value; },
  camera(value) { camera = value; },
  samHostConfig(value) { samHostConfig = value; },
  controls(value) { controls = value; },
  groundPlane(value) { groundPlane = value; },
  transformControls(value) { transformControls = value; },
  sceneRaycaster(value) { sceneRaycaster = value; },
  scenePointerNdc(value) { scenePointerNdc = value; },
  renderPipeline(value) { renderPipeline = value; },
  sceneLightingPreparation(value) { sceneLightingPreparation = value; },
  sceneGeometryPreview(value) { sceneGeometryPreview = value; },
  selectionFeedback(value) { selectionFeedback = value; },
  updateSceneGI(value) { updateSceneGI = value; },
  getLocalLiquidDisplayPolicy(value) { getLocalLiquidDisplayPolicy = value; },
  sceneNavigation(value) { sceneNavigation = value; },
  scenePlacementTools(value) { scenePlacementTools = value; },
  sceneControlHistory(value) { sceneControlHistory = value; },
  sceneCameras(value) { sceneCameras = value; },
  viewPie(value) { viewPie = value; },
  sceneComponents(value) { sceneComponents = value; },
  assemblyEditing(value) { assemblyEditing = value; },
  polyEdit(value) { polyEdit = value; },
  workbenchSceneHost(value) { workbenchSceneHost = value; },
  ordinarySceneDepthProvider(value) { ordinarySceneDepthProvider = value; },
  fireUnitSceneDepthProvider(value) { fireUnitSceneDepthProvider = value; },
  compositionHost(value) { compositionHost = value; },
  deviceRecovery(value) { deviceRecovery = value; },
  sceneLifecycle(value) { sceneLifecycle = value; },
  activeSceneStandIns(value) { activeSceneStandIns = value; },
  volumeRebuildApplied(value) { volumeRebuildApplied = value; },
  volumeRebuildPending(value) { volumeRebuildPending = value; },
  flameInspector(value) { flameInspector = value; },
  sceneExposureControls(value) { sceneExposureControls = value; },
  arrivalLightingState(value) { arrivalLightingState = value; },
  studioKeyLight(value) { studioKeyLight = value; },
  studioRimLight(value) { studioRimLight = value; },
  sceneSpotLights(value) { sceneSpotLights = value; },
  promptEditTargets(value) { promptEditTargets = value; },
  sceneMembershipBatch(value) { sceneMembershipBatch = value; },
  meshDataTargets(value) { meshDataTargets = value; },
  colliderEditTargets(value) { colliderEditTargets = value; },
  burnableEditTargets(value) { burnableEditTargets = value; },
  giProxyEditTargets(value) { giProxyEditTargets = value; },
  ashInspector(value) { ashInspector = value; },
  ashSourceInspector(value) { ashSourceInspector = value; },
  sceneBurning(value) { sceneBurning = value; },
  selectionBoxes(value) { selectionBoxes = value; },
  sceneSelectionHistory(value) { sceneSelectionHistory = value; },
  selectionTransforms(value) { selectionTransforms = value; },
  startupSceneHash(value) { startupSceneHash = value; },
  startupRestoreRequested(value) { startupRestoreRequested = value; },
  sceneWorkerRequested(value) { sceneWorkerRequested = value; },
};
const handedOver = new Map();

/** The created-once names, in the order the page hands them over. */
export const stageNames = Object.freeze(Object.keys(assign));

/** Hands the stage one or more of its objects, as publishStage({name}). Nothing is handed over if any name
 * in the call is refused: a name the stage does not hold, or one already handed over as a different value. */
export function publishStage(objects) {
  const entries = Object.entries(objects);
  for (const [name, value] of entries) {
    if (!Object.hasOwn(assign, name)) throw Error(`The stage holds no ${name}.`);
    if (handedOver.has(name) && !Object.is(handedOver.get(name), value)) {
      throw Error(`${name} was already handed to the stage as a different value. A name on the stage is created once; state that is replaced needs a setter in src/workbench-state/stage.mjs.`);
    }
  }
  for (const [name, value] of entries) { handedOver.set(name, value); assign[name](value); }
}
