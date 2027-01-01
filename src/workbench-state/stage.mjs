// The page's shared state, importable from outside the page.
//
// index.html creates every object named here. Right after one exists, the page hands it over with
// publishStage({name}). From then on a module that imports the name reads the same object the page reads,
// because an imported binding is live: it shows the value this module holds now, not the value at import.
// Until the hand-over a name holds its starting value, so code that runs while a module is being imported
// must not use one. Code that is called later may.
//
// Only state that is created once lives here: a page constant, or a variable the page assigns exactly once
// during startup. That is what lets a single hand-over be enough. Handing a name over a second time with a
// different value throws, because every module already working with the first object would keep it. State
// the page replaces while it runs (the renderer, after the GPU device is lost and recovered, is one) needs an
// exported setter that the page calls at each assignment, not a hand-over.
//
// The worker route (?scene_worker=1) never starts the page module, so nothing on that route loads this file.

// Page constants, handed over while the page module loads.
export let proceduralMeshes, groupProxies, sceneColliderCollection, GLTFLoader, volumeCockpitLayoutReady,
  assemblyGuides, proxySnapshots, proxyRequirements, reconstructionControlLock, authoredFireUnits,
  flameFeature, workingScene, sceneMaterials, authoredAsh, sceneRecords, preparedAssetBounds,
  sceneLodAssetPool, sceneGiProxies, sceneLoadRequests, sceneDocument, waterFeature,
  hybridSplatOverlayState, hybridMeshSplatRoute, sceneMembership, HDR_ENVS, sceneEnvironment,
  sceneLifecycle, activeSceneStandIns, volumeRebuildApplied, volumeRebuildPending, sceneSpotLights,
  sceneMembershipBatch, selectionBoxes, sceneWorkerRequested;

// Assigned once during startup. The page declares these with no value.
export let scene, camera, controls, transformControls, sceneRaycaster, sceneComponents;

// Assigned once during startup. The page starts these at null, so they start at null here too.
export let groundPlane = null, sceneLightingPreparation = null, selectionFeedback = null,
  sceneNavigation = null, scenePlacementTools = null, sceneCameras = null, assemblyEditing = null,
  polyEdit = null, deviceRecovery = null, flameInspector = null, sceneBurning = null;

const assign = {
  proceduralMeshes(value) { proceduralMeshes = value; },
  groupProxies(value) { groupProxies = value; },
  sceneColliderCollection(value) { sceneColliderCollection = value; },
  GLTFLoader(value) { GLTFLoader = value; },
  volumeCockpitLayoutReady(value) { volumeCockpitLayoutReady = value; },
  assemblyGuides(value) { assemblyGuides = value; },
  proxySnapshots(value) { proxySnapshots = value; },
  proxyRequirements(value) { proxyRequirements = value; },
  reconstructionControlLock(value) { reconstructionControlLock = value; },
  authoredFireUnits(value) { authoredFireUnits = value; },
  flameFeature(value) { flameFeature = value; },
  workingScene(value) { workingScene = value; },
  sceneMaterials(value) { sceneMaterials = value; },
  authoredAsh(value) { authoredAsh = value; },
  sceneRecords(value) { sceneRecords = value; },
  preparedAssetBounds(value) { preparedAssetBounds = value; },
  sceneLodAssetPool(value) { sceneLodAssetPool = value; },
  sceneGiProxies(value) { sceneGiProxies = value; },
  sceneLoadRequests(value) { sceneLoadRequests = value; },
  sceneDocument(value) { sceneDocument = value; },
  waterFeature(value) { waterFeature = value; },
  hybridSplatOverlayState(value) { hybridSplatOverlayState = value; },
  hybridMeshSplatRoute(value) { hybridMeshSplatRoute = value; },
  sceneMembership(value) { sceneMembership = value; },
  HDR_ENVS(value) { HDR_ENVS = value; },
  sceneEnvironment(value) { sceneEnvironment = value; },
  scene(value) { scene = value; },
  camera(value) { camera = value; },
  controls(value) { controls = value; },
  groundPlane(value) { groundPlane = value; },
  transformControls(value) { transformControls = value; },
  sceneRaycaster(value) { sceneRaycaster = value; },
  sceneLightingPreparation(value) { sceneLightingPreparation = value; },
  selectionFeedback(value) { selectionFeedback = value; },
  sceneNavigation(value) { sceneNavigation = value; },
  scenePlacementTools(value) { scenePlacementTools = value; },
  sceneCameras(value) { sceneCameras = value; },
  sceneComponents(value) { sceneComponents = value; },
  assemblyEditing(value) { assemblyEditing = value; },
  polyEdit(value) { polyEdit = value; },
  deviceRecovery(value) { deviceRecovery = value; },
  sceneLifecycle(value) { sceneLifecycle = value; },
  activeSceneStandIns(value) { activeSceneStandIns = value; },
  volumeRebuildApplied(value) { volumeRebuildApplied = value; },
  volumeRebuildPending(value) { volumeRebuildPending = value; },
  flameInspector(value) { flameInspector = value; },
  sceneSpotLights(value) { sceneSpotLights = value; },
  sceneMembershipBatch(value) { sceneMembershipBatch = value; },
  sceneBurning(value) { sceneBurning = value; },
  selectionBoxes(value) { selectionBoxes = value; },
  sceneWorkerRequested(value) { sceneWorkerRequested = value; },
};
const handedOver = new Map();

/** The names the stage holds, in the order the page hands them over. */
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
