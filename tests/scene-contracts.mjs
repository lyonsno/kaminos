import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const index = readFileSync(join(root, 'index.html'), 'utf8');
const lighting = readFileSync(join(root, 'src/scene-lighting-graph.mjs'), 'utf8');
const persistence = readFileSync(join(root, 'src/scene-persistence-core.js'), 'utf8');

assert.match(index, /const workingScene = createWorkingScene\(\)/, 'the page consumes the shared working-scene owner');
assert.match(persistence, /export const SCENE_SCHEMA\s*=\s*'kaminos\.scene\.v1'/, 'scene files declare the multi-object schema in the shared persistence core');
assert.match(index, /from '\.\/src\/scene-persistence-core\.js'/, 'workbench imports the shared scene persistence core');
assert.match(index, /function registerSceneObject\(/, 'load paths register authored objects instead of only replacing currentMesh');
assert.match(index, /function serializeSceneObject\(/, 'scene save serializes each object independently');
assert.match(index, /function loadSceneObjects\(/, 'scene load restores multiple objects from one scene file');
assert.match(index, /function sceneObjectTransformState\(/, 'scene object transforms use a shared state serializer');
assert.match(index, /function applySceneObjectTransformState\(/, 'scene object transforms use a shared state applier');
assert.match(index, /window\.kaminosSceneObjectDebugState/, 'browser witnesses can inspect live scene object transform state');
assert.match(index, /window\.kaminosSetSceneObjectTransform/, 'browser witnesses can set live scene object transforms without DOM inference');
assert.match(index, /window\.kaminosSceneGroupDebugState/, 'browser witnesses can inspect live scene group membership without DOM inference');
assert.match(index, /function setActiveSceneObject\(/, 'selection/gizmo can target one object in a multi-object scene');
assert.match(index, /function setActiveSceneGroup\(/, 'group selection is explicit and does not masquerade as object selection');
assert.match(index, /new THREE\.Raycaster\(\)/, 'viewport click selection uses a real scene raycaster');
assert.match(index, /function pickSceneObjectFromViewportPointer\(/, 'viewport click selection resolves pointer hits to authored scene objects');
assert.match(index, /function handleViewportSelectionClick\(/, 'viewport click selection has an explicit click handler distinct from orbit dirtying');
assert.match(index, /viewportSuppressedClick/, 'viewport drag rejection suppresses the follow-up click fallback');
// Drag rejection and follow-up click suppression are exercised in scene-selection-sync.mjs.
assert.match(index, /greenroomPreviewIsActive\(\)/, 'viewport click selection preserves temporary Greenroom preview mode');
assert.match(index, /function clearActiveSceneObjectSelection\(/, 'empty viewport clicks share a clear-selection helper');
assert.match(index, /clearActiveSceneObjectSelection\(\);[\s\S]*setInfo\('Selection cleared'\)/, 'empty viewport clicks clear active object selection');
assert.doesNotMatch(index, /loadEnvironment\('studio'\)[\s\S]{0,240}loadDemo\(DEMO_ASSETS\[0\]\)/, 'Kaminos startup should stay empty until the operator explicitly imports a demo or asset');
assert.match(index, /function shouldIgnoreSceneObjectDeleteShortcut\(/, 'selected-object deletion has a focused shortcut guard');
assert.match(index, /function removeActiveSceneObjectWithConfirmation\(/, 'selected-object deletion uses an explicit confirmation helper');
assert.match(index, /e\.key === 'Delete' \|\| e\.key === 'Backspace'/, 'selected-object deletion listens for Delete and Backspace');
assert.match(index, /function removeActiveSceneObjectWithConfirmation\(\)\s*\{[\s\S]*?removeSelectedSceneObjects\(\);/, 'selected-object deletion delegates to reversible selection membership instead of a dialog');
assert.match(index, /id="scene-object-list"/, 'Assets tab exposes a scene object list');
assert.match(index, /data-tab="forge"/, 'Kaminos exposes a Forge Host tab for embodied station smoke offers');
assert.match(index, /id="forge-host-station-list"/, 'Forge Host tab exposes station list rows');
assert.match(index, /id="forge-host-offer-list"/, 'Forge Host tab exposes selected station smoke offers');
assert.match(index, /id="forge-host-smoke-chamber"/, 'Forge Host tab exposes a smoke chamber for opened offers');
assert.match(index, /data-forge-host-smoke-chamber-schema="kaminos\.forge-host\.smoke-chamber\.v0"/, 'Forge Host smoke chamber preserves route schema identity in the DOM');
assert.match(index, /function createForgeHostStationScene\(/, 'Forge Host stations render through an explicit scene creation path');
{
  const { loadForgeHostRegistrySnapshot, buildForgeHostManifestForSource } = await import('../src/page/forge.mjs');
  const registrySnapshot = {
    schema: 'kaminos.forge-host.registry-snapshot.v0',
    sourceAuthority: 'live_registry',
    loadedAt: '2026-06-29T04:20:00Z',
    endpointRegistry: { path: '/tmp/directive-alert-endpoints.json', schema: 'epistaxis.directive_alert_endpoints.v1', exists: true, loaded: true },
    diaulosRegistry: { path: '/tmp/diauloi.json', schema: 'epistaxis.diaulos-registry.v1', exists: true, loaded: true },
    endpoints: [{
      diaulos: 'wake-and-bake-pit-boss',
      diaulosId: 'dia-wake-fixture',
      status: 'active',
      observedAt: '2026-06-29T04:19:00Z',
      endpoint: { cwd: '/tmp/lerms', kind: 'wezterm-pane', pane_id: '37', resume: 'codex resume wake-thread', thread_id: 'wake-thread', tool: 'codex' },
      registryStatus: 'active',
      sourceTopoi: ['projects/lerms/topoi/codex-wake-and-bake-pit-boss-0627.md'],
    }],
    warnings: [],
  };
  const requested = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => { requested.push(String(url)); return { ok: true, status: 200, json: async () => registrySnapshot }; };
  try {
    assert.equal(await loadForgeHostRegistrySnapshot(), registrySnapshot, 'Forge Host can request the live Epistaxis registry snapshot through the Kaminos server');
    assert.deepEqual(requested, ['/api/forge-host/registry'], 'Forge Host asks the Kaminos server for the registry snapshot');
    const liveManifest = await buildForgeHostManifestForSource('live_registry');
    assert.equal(liveManifest.sourceAuthority, 'live_registry', 'Forge Host browser route can build station manifests from live registry snapshots');
    assert.equal(liveManifest.stations[0].actorId, 'forge-station:wake-and-bake-pit-boss', 'the live manifest carries the registry row, not the fixture rows');
    assert.equal((await buildForgeHostManifestForSource('fixture')).sourceAuthority === 'live_registry', false, 'the fixture route does not claim the live registry');
    assert.equal(requested.length, 2, 'only the live route asks the server');
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ...registrySnapshot, schema: 'something-else' }) });
    await assert.rejects(loadForgeHostRegistrySnapshot(), /schema mismatch/, 'a registry snapshot with another schema is refused');
  } finally {
    globalThis.fetch = realFetch;
  }
}
assert.match(index, /routeForgeHostSmokeOfferToChamber/, 'Forge Host browser route materializes smoke offers into chamber state');
assert.match(index, /kaminos\.forge-host\.smoke-offer\.v0/, 'Forge Host UI preserves smoke-offer schema identity');
assert.match(index, /kaminos\.forge-host\.smoke-chamber\.v0/, 'Forge Host UI preserves smoke-chamber schema identity');
assert.match(index, /kaminos\.forge-host\.station-attention\.v0/, 'Forge Host UI preserves station-attention schema identity');
assert.match(index, /kaminos\.forge-host\.registry-snapshot\.v0/, 'Forge Host UI preserves registry snapshot schema identity');
assert.match(index, /window\.kaminosForgeHostDebugState/, 'browser witnesses can inspect Forge Host station state without DOM inference');
assert.match(index, /data-scene-group-create/, 'Assets tab exposes a grouping command for authored objects');
assert.match(index, /id="scene-object-empty"/, 'scene object list has an explicit empty state');
assert.match(index, /id="transform-inspector"/, 'Assets tab exposes a selected-object transform inspector');
assert.match(index, /data-transform-field="position\.x"/, 'transform inspector exposes axis-addressable position fields');
assert.match(index, /data-transform-field="rotation\.x"/, 'transform inspector exposes axis-addressable rotation fields');
assert.match(index, /data-transform-field="scale\.x"/, 'transform inspector exposes axis-addressable scale fields');
assert.match(index, /function renderSceneObjectList\(/, 'scene object registry renders to the editor surface');
assert.match(index, /function renderSceneGroupRow\(/, 'scene outliner renders group rows separately from child object rows');
assert.match(index, /data-scene-group-id/, 'group rows expose stable ids for browser witnesses');
assert.match(index, /data-scene-group-name/, 'group rows expose editable names');
assert.match(index, /data-scene-object-name/, 'object rows expose editable names');
assert.match(index, /function createSceneGroupForObjects\(/, 'editor can create a named group from authored objects');
assert.match(index, /function renameSceneObject\(/, 'editor can rename authored objects without touching source identity');
assert.match(index, /function renameSceneGroup\(/, 'editor can rename authored groups');
assert.match(index, /function updateTransformInspector\(/, 'selection changes refresh the transform inspector');
assert.match(index, /scenePlacementTools = installScenePlacementTools\(/, 'transform inspector edits use the shared placement owner');
assert.match(index, /function sceneObjectReloadabilityLabel\(/, 'scene object list exposes reloadability/source status');
assert.match(index, /function greenroomEntryDisplay\(/, 'Greenroom rows use a shared display metadata fallback instead of raw filenames only');
assert.match(index, /function renderGreenroomEntryIdentity\(/, 'Greenroom rows render display title and secondary metadata through one shared helper');
assert.match(index, /className = 'gr-title'/, 'Greenroom rows promote humane display titles over hostile raw ids');
assert.match(index, /className = 'gr-subtitle'/, 'Greenroom rows expose receipt-derived source/job/seed metadata below the title');
assert.match(index, /display\.raw_name/, 'Greenroom rows preserve raw filenames and job ids as secondary metadata');
assert.match(index, /entry\.display \|\| greenroomEntryDisplay\(entry\)/, 'Greenroom browse results consume server-provided display metadata with a client fallback');
assert.match(index, /id="splat-assets-list"/, 'Greenroom tab exposes a dedicated Splat Assets list distinct from job output browsing');
assert.match(index, /async function grBrowseSplatAssets\(/, 'Greenroom tab refreshes a declared splat asset index instead of requiring manual directory spelunking');
assert.match(index, /grFetchApi\('assets',[\s\S]*kind:\s*'splat'/, 'Splat Assets UI queries /api/assets?kind=splat');
assert.match(index, /function showImagePlane\(/, 'Kaminos can import a reloadable image source as an authored scene image plane');
assert.match(index, /schema:\s*'kaminos\.image-plane\.v0'/, 'Imported image planes carry explicit image-plane metadata');
assert.match(index, /Texture load failed/, 'Image scene import must fail loud when the texture source cannot load');
assert.match(index, /entry\.stage === 'production'/, 'Splat Assets UI distinguishes production assets from experimental inbox assets');
assert.match(index, /entry\.source[\s\S]*greenroomImportSplat[\s\S]*clear:\s*false/, 'Splat Assets imports preserve route identity and append to the authored scene');
assert.match(index, /async function ingestDroppedSplatFile\(/, 'loose PLY/SPZ drops ingest into the experimental splat inbox before import');
assert.match(index, /fetch\('\/api\/ingest-splat'/, 'dropped splat ingest uses a server route instead of object URLs');
assert.match(index, /handleFiles\([\s\S]*\\\.\(ply\|spz\)/, 'sidebar drop handling recognizes loose PLY/SPZ files');
assert.match(index, /viewport\.addEventListener\('drop'[\s\S]*\\\.\(ply\|spz\)/, 'viewport drop handling recognizes loose PLY/SPZ files');
assert.match(index, /window\.kaminosIngestDroppedSplatFile/, 'browser witnesses can exercise direct splat-drop ingest without DOM inference');
assert.match(index, /Splat Correction/, 'selected splat objects expose correction controls in the transform inspector');
assert.match(index, /data-splat-correction-field/, 'splat correction controls use stable field ids for browser witnesses');
assert.match(index, /async function saveSelectedSplatCorrection\(/, 'splat correction controls persist orientation and crop metadata to the asset sidecar');
assert.match(index, /fetch\('\/api\/splat-correction'/, 'splat correction save/load uses the server sidecar route, not scene-only state');
assert.match(index, /window\.kaminosSaveSelectedSplatCorrection/, 'browser witnesses can persist selected splat corrections without DOM inference');
assert.match(index, /window\.saveSelectedSplatCorrection\s*=\s*saveSelectedSplatCorrection/, 'visible Save Correction button has the exact global handler named by its inline onclick');
assert.match(index, /window\.resetSelectedSplatCorrection\s*=\s*resetSelectedSplatCorrection/, 'visible Reset Correction button has the exact global handler named by its inline onclick');
assert.match(index, /applySplatCorrectionToRecord/, 'imported splat corrections are applied to preview/model transforms');
assert.match(index, /function composeSplatObjectPivotTransform\(/, 'Corrected splat imports compose the scene object pivot from the saved centroid offset');
assert.match(index, /function applySplatVisualRootOffset\(/, 'Corrected splat imports compensate the visual root so pivot corrections do not move the visible splat');
assert.match(index, /Splat Correction Mode/, 'viewport exposes an explicit splat correction edit-mode badge');
assert.match(index, /async function enterSplatCorrectionMode\(/, 'selected splats can enter correction mode without numeric-only editing');
assert.match(index, /function exitSplatCorrectionMode\(/, 'splat correction mode has an explicit exit path');
assert.match(index, /handleViewportDoubleClick/, 'double-clicking the viewport can enter selected splat correction mode');
assert.match(index, /splatCorrectionTransformTarget\(/, 'gizmo attachment can retarget from scene placement to splat correction draft');
assert.match(index, /sceneTransform/, 'splat scene placement is tracked separately from asset correction metadata');
assert.match(index, /window\.kaminosSplatCorrectionModeDebugState/, 'browser witnesses can inspect correction-mode target and dirty state');
assert.match(index, /window\.kaminosSplatPivotDebugState/, 'browser witnesses can inspect corrected splat pivot and visual-anchor state');
assert.match(index, /window\.kaminosSetSplatCorrectionDraftTransform/, 'browser witnesses can move the correction draft without DOM inference');
assert.match(index, /axisFlips/, 'splat correction metadata includes asset-local axis flip state');
assert.match(index, /function toggleSplatCorrectionAxisFlip\(/, 'splat correction mode can flip axes without mutating scene placement');
assert.match(index, /window\.kaminosToggleSplatCorrectionAxisFlip/, 'browser witnesses can toggle correction-local axis flips without DOM inference');
assert.match(index, /function setSplatCorrectionEditMode\(/, 'splat correction mode exposes explicit Pivot/Crop edit targets');
assert.match(index, /splat-correction-crop-target/, 'splat correction crop mode has a named viewport crop-box target');
assert.match(index, /window\.kaminosSetSplatCorrectionCropTransform/, 'browser witnesses can edit crop bounds through the viewport crop target');
assert.match(index, /async function greenroomViewMesh\(/, 'Greenroom mesh rows expose an explicit View action instead of relying on ambient append state');
assert.match(index, /async function greenroomImportMesh\(/, 'Greenroom mesh rows expose an explicit Import action for adding to the current scene');
assert.match(index, /schema:\s*'kaminos\.asset-smoke-link\.v0'/, 'single-asset smoke links expose a route evidence schema for operator handoff');
assert.match(index, /function kaminosMeshAssetRouteFromSearch\(/, 'direct GLB smoke links resolve mesh_root/mesh_path from the URL');
assert.match(index, /async function loadKaminosMeshAssetRoute\(/, 'direct GLB smoke links load and register a mesh scene object automatically');
assert.match(index, /window\.kaminosAssetSmokeLinkDebugState/, 'direct asset smoke links expose requested/effective route and registration state to witnesses');
assert.match(index, /await loadKaminosMeshAssetRoute\(meshRoute\)/, 'Kaminos initializes direct GLB smoke routes after the scene is ready');
assert.match(index, /const RENDER_HANDOFF_SCHEMA\s*=\s*'kaminos\.render-handoff\.v0'/, 'splat route handoff declares a compact schema identity for downstream renderers');
assert.match(index, /class HybridMeshSplatRoute/, 'Kaminos exposes a named hybrid mesh/splat route stub before real renderer integration');
assert.match(index, /meshDepthOcclusion:\s*false/, 'hybrid splat route stub must explicitly say mesh depth occlusion is not implemented yet');
assert.match(index, /sharedCanvasComposite:\s*false/, 'hybrid splat route stub must explicitly say shared canvas compositing is not implemented yet');
assert.match(index, /realSplatRendering:\s*false/, 'hybrid splat route stub must not imply real splat rendering is active');
assert.match(index, /id="splat-hybrid-renderer-panel"/, 'selected splats expose a visible Hybrid Renderer control surface, not only a URL flag');
assert.match(index, /id="splat-hybrid-renderer-start-button"/, 'Hybrid Renderer UI has an explicit start control');
assert.match(index, /id="splat-hybrid-renderer-status"/, 'Hybrid Renderer UI surfaces live route/status evidence');
assert.match(index, /id="hybrid-splat-viewport-controls"/, 'Hybrid Renderer exposes viewport controls instead of hiding the primary action in the side panel');
assert.match(index, /id="hybrid-splat-viewport-start-button"/, 'Hybrid Renderer viewport controls include a Start Hybrid action');
assert.match(index, /id="hybrid-splat-renderer-controls-popover"/, 'Hybrid Renderer material/AO/normal controls are available from a viewport popover');
assert.match(index, /viewportEventHitsInteractiveOverlay[\s\S]*#hybrid-splat-viewport-controls/, 'Hybrid Renderer viewport controls must not bubble into empty-viewport selection clearing');
assert.match(index, /function publishHybridSplatRendererControls\(/, 'Kaminos publishes renderer-control slider state through the overlay setRendererControls API');
assert.match(index, /rendererControlsTelemetry/, 'Hybrid Renderer debug state exposes renderer-control telemetry for smoke evidence');
assert.match(index, /id="hybrid-splat-overlay-host"/, 'Hybrid Renderer overlay has a named viewport host for dual-canvas composition');
assert.match(index, /const DEFAULT_HYBRID_SPLAT_OVERLAY_MODULE_URL/, 'Hybrid Renderer overlay route has an inspectable default module URL');
assert.match(index, /async function initializeHybridSplatOverlayModuleUrl\(/, 'Hybrid Renderer module URL initializes from runtime config before operator smoke');
assert.match(index, /\/api\/runtime-config/, 'Hybrid Renderer module URL can be populated by the Kaminos dev server');
assert.match(index, /hybrid_splat_overlay_module_url/, 'Hybrid Renderer module URL can be carried by a smoke URL parameter instead of manual paste');
assert.match(index, /async function startSelectedSplatHybridRenderer\(/, 'selected splats can start the Hybrid Mesh Splat Renderer overlay from the UI');
assert.match(index, /function updateHybridSplatOverlayFrame\(/, 'Hybrid Renderer overlay receives per-frame camera/object matrices from Kaminos');
assert.match(index, /function prepareHybridSplatOverlayHost\(/, 'Hybrid Renderer overlay host layout is stamped inline before external modules can mutate it');
assert.match(index, /function splatRawAssetToPreviewMatrix\(/, 'Hybrid Renderer overlay maps raw PLY coordinates into Kaminos normalized point-cloud preview coordinates');
assert.match(index, /function hybridSplatOverlayProjectionMatrixForPbrnext\(/, 'Hybrid Renderer overlay compensates PBRnext camera projection into the Kaminos/Three screen frame');
assert.match(index, /function hybridSplatOverlayProjectionProbe\(/, 'Hybrid Renderer overlay exposes a projection probe for camera-coherence witnesses');
assert.match(index, /pbrnext-vertical-flip-precompensated/, 'Hybrid Renderer overlay records the PBRnext projection compensation mode');
assert.match(index, /modelMatrixFrameMode:\s*'pbrnext-setModelMatrix-owned'/, 'Hybrid Renderer overlay records that PBRnext owns setModelMatrix transform application');
assert.match(index, /const overlayViewMatrix = new THREE\.Matrix4\(\)\.copy\(camera\.matrixWorldInverse\)/, 'Hybrid Renderer overlay passes camera view without baking object matrix once PBRnext owns setModelMatrix');
assert.match(index, /const cameraPosition = new Float32Array\(cameraWorld\.toArray\(\)\)/, 'Hybrid Renderer overlay passes world camera position for PBRnext model-local conversion');
assert.match(index, /\.setModelMatrix\(/, 'Hybrid Renderer overlay receives the effective overlay asset-world matrix through the PBRnext frame contract');
assert.match(index, /\.setViewport\(/, 'Hybrid Renderer overlay receives viewport identity through the PBRnext frame contract');
assert.match(index, /\.setCorrectionIdentity\(/, 'Hybrid Renderer overlay receives Kaminos sidecar correction identity through the PBRnext frame contract');
assert.match(index, /function buildHybridSplatOverlaySceneContextV0\(/, 'Hybrid Renderer overlay publishes a renderer-neutral scene-context packet');
assert.match(index, /schema:\s*'hybrid-render\.scene-context\.v0'/, 'Hybrid Renderer scene context declares the shared renderer-neutral schema');
assert.match(index, /function hybridSplatOverlayEnvironmentKind\(/, 'Hybrid Renderer scene context declares renderer-neutral environment kind');
assert.match(index, /kind:\s*hybridSplatOverlayEnvironmentKind\(environment\)/, 'Hybrid Renderer scene context sends environment.kind for renderer-side honoring');
assert.match(index, /\.setSceneContext\(/, 'Hybrid Renderer overlay calls setSceneContext when the renderer exposes the P0 API');
assert.match(index, /sceneContextAccepted:\s*false/, 'Hybrid Renderer debug state fails loud when the renderer lacks the P0 scene-context API');
assert.match(index, /setSceneContext\.telemetry/, 'Hybrid Renderer debug state fails loud when the renderer omits scene-context acceptance telemetry');
assert.match(index, /Renderer setSceneContext did not return structured acceptance telemetry/, 'Hybrid Renderer scene-context telemetry names missing renderer acceptance evidence');
assert.match(index, /accepted'\)\s*===\s*'boolean'|typeof\s+resultObject\.accepted\s*===\s*'boolean'/, 'Hybrid Renderer scene-context telemetry requires an explicit boolean accepted field');
assert.doesNotMatch(index, /accepted\s*=\s*true/, 'Hybrid Renderer scene-context telemetry must not default to accepted without renderer evidence');
assert.match(index, /function normalizeRendererSceneContextHonoredFields/, 'Hybrid Renderer scene-context telemetry consumes the renderer-owned honored map shape');
assert.match(index, /function normalizeRendererSceneContextUnsupportedFields/, 'Hybrid Renderer scene-context telemetry consumes the renderer-owned unsupported array shape');
assert.match(index, /unsupportedFields/, 'Hybrid Renderer scene-context telemetry exposes unsupported or unhandled fields');
assert.match(index, /lastSceneContext/, 'Hybrid Renderer debug state preserves the last produced scene context for witnesses');
assert.match(index, /cropCoordinateMatrix/, 'Hybrid Renderer correction identity carries the raw-asset-to-preview crop coordinate frame for PBRnext filtering');
assert.match(index, /sourceIdentity/, 'Hybrid Renderer debug state exposes renderer-reported source identity');
assert.match(index, /sharedCommandEncoder/, 'Hybrid Renderer route capabilities preserve explicit no-shared-command-encoder truth');
assert.match(index, /canvasMode:\s*'dual-canvas-overlay'/, 'Hybrid Renderer route reports dual-canvas overlay mode when active');
assert.match(index, /correctionAppliedMode:\s*'visual-root-world-matrix'/, 'Hybrid Renderer overlay frame records how splat correction transforms are applied');
assert.match(index, /function hybridSplatOverlayCropAppliedByRenderer\(/, 'Hybrid Renderer overlay reads live renderer crop application instead of hardcoding crop=false');
assert.match(index, /cropAppliedByRenderer:\s*hybridSplatOverlayCropAppliedByRenderer\(\)/, 'Hybrid Renderer handoff reports renderer-side crop application from the active overlay handle');
assert.match(index, /function hybridSplatOverlayHandleSupportsCrop\(/, 'Hybrid Renderer start path checks renderer crop support before expensive cropped-splat loads');
assert.match(index, /function splatRecordRequiresRendererCrop\(/, 'Hybrid Renderer start path detects cropped splats before real overlay handoff');
assert.match(index, /Renderer crop unsupported for cropped splat/, 'Hybrid Renderer start path fails loud when a cropped splat would render uncropped');
assert.match(index, /splatRecordRequiresRendererCrop\(entry\) && !hybridSplatOverlayHandleSupportsCrop\(handle\)[\s\S]*?await handle\.loadPly/, 'Hybrid Renderer crop guard runs before loading the expensive PLY asset');
assert.match(index, /window\.kaminosSetSplatCorrectionDebug/, 'browser witnesses can explicitly override imported splat correction without relying on import metadata side effects');
assert.match(index, /window\.kaminosHybridSplatOverlayDebugState/, 'browser witnesses can inspect Hybrid Renderer overlay state without DOM inference');
assert.match(index, /function buildRenderHandoffV0\(/, 'Kaminos can build a minimal v0 render handoff for a registered scene object');
assert.match(index, /window\.kaminosRenderHandoffDebugState/, 'browser witnesses can inspect the effective splat render handoff route');
assert.match(index, /function createSplatSceneObjectPlaceholder\(/, 'Greenroom splats register through an explicit placeholder scene-object factory');
assert.match(index, /import \{[^}]*\bparsePlyPointCloud\b[^}]*\} from '\.\/src\/splat-point-cloud\.mjs'/, 'Kaminos parses PLY point clouds for cheap splat previews through src/splat-point-cloud.mjs; its parsing and crop frames are tested in tests/splat-point-cloud-contracts.mjs');
assert.match(index, /function createSplatPointCloudObject\(/, 'parseable splats can render as a point-cloud preview instead of only a cube placeholder');
assert.match(index, /function applySplatPointCloudCropPreview\(/, 'PLY point-cloud splat previews can hide cropped-away points');
assert.match(index, /new THREE\.Points\(/, 'PLY splat previews render through Three Points, not the placeholder mesh only');
assert.match(index, /new THREE\.PointsMaterial\([\s\S]*vertexColors:\s*true/, 'PLY point-cloud previews use per-point colors when available');
assert.match(index, /previewKind:\s*'point-cloud'/, 'splat scene metadata records when the visible preview is a point cloud');
assert.match(index, /previewKind:\s*'placeholder'/, 'splat scene metadata records placeholder fallback instead of hiding parse failures');
assert.match(index, /async function greenroomImportSplat\(/, 'Greenroom PLY/SPZ rows expose an explicit Import Splat action');
assert.match(index, /function addGreenroomSplatActions\(/, 'Greenroom splat rows render through a dedicated action helper');
assert.match(index, /type:\s*'splat'[\s\S]*renderHandoffSchema:\s*RENDER_HANDOFF_SCHEMA/, 'splat imports register as type=splat scene objects with handoff metadata');
assert.match(index, /let greenroomPreviewState\s*=\s*null/, 'Greenroom View has explicit temporary preview state instead of mutating authored scene state');
assert.match(index, /function captureAuthoredSceneStateForPreview\(/, 'Greenroom View snapshots the authored scene before entering preview mode');
assert.match(index, /async function restoreAuthoredSceneFromPreview\(/, 'Greenroom Preview can restore the authored scene without treating preview as authored state');
assert.match(index, /async function importGreenroomPreviewToScene\(/, 'Greenroom Preview imports back into the restored authored scene');
assert.match(index, /function greenroomPreviewIsActive\(/, 'save guards can detect temporary Greenroom Preview mode');
assert.match(index, /workingScene\.generation/, 'async asset loads read the working scene lifetime for stale registration guards');
assert.match(index, /let greenroomPreviewGeneration\s*=\s*0/, 'Greenroom preview replacements have a generation token distinct from authored scene state');
assert.match(index, /function nextGreenroomPreviewGeneration\([\s\S]*workingScene\.invalidateArrivals\(\)[\s\S]*greenroomPreviewGeneration \+= 1[\s\S]*return greenroomPreviewGeneration/, 'every Greenroom preview replacement invalidates older async preview loads');
assert.match(index, /previewGeneration:[\s\S]*previewGeneration/, 'Greenroom preview state records the active preview generation');
assert.match(index, /showGLB\(url,[\s\S]*previewGeneration/, 'Greenroom View passes its preview generation into the async GLB load');
assert.match(readFileSync(new URL('../src/scene-glb-loader.mjs',import.meta.url),'utf8'), /const stalePreviewLoad = options\.register === false[\s\S]*readPreviewGeneration\(\) !== options\.previewGeneration/, 'preview GLB loads reject stale completion into a newer active preview generation');
assert.match(index, /catch \(error\) \{[\s\S]*greenroomPreviewState\?\.previewGeneration === previewGeneration[\s\S]*restoreAuthoredSceneFromPreview/, 'a stale superseded preview load must not restore over a newer active preview');
assert.match(index, /workingScene\.invalidateArrivals\(\)/, 'scene replacement and preview transitions invalidate older async load completions');
assert.match(index, /const loadToken = workingScene\.generation[\s\S]*stale async PBR preview load ignored/, 'PBR preview imports ignore stale async completions after preview or scene replacement');
assert.match(readFileSync(new URL('../src/scene-glb-loader.mjs',import.meta.url),'utf8'), /let loadToken = workingScene\.generation[\s\S]*stale async GLB load ignored/, 'GLB imports ignore stale async completions after preview or scene replacement');
assert.match(index, /id="greenroom-preview-controls"/, 'viewport exposes a prominent temporary Greenroom Preview control surface');
assert.match(index, /data-greenroom-preview-action="import"/, 'Greenroom Preview exposes an explicit Import to Scene action');
assert.match(index, /data-greenroom-preview-action="back"/, 'Greenroom Preview exposes an explicit Back to Scene action');
assert.match(index, /showGLB\(url,[\s\S]*register:\s*false/, 'Greenroom View loads preview geometry without registering an authored scene object');
assert.match(index, /greenroomImportMesh\([\s\S]*clear:\s*false/, 'Greenroom Import appends explicitly without relying on the Assets tab Append checkbox');
assert.match(index, /greenroomImportSplat\([\s\S]*clear:\s*false/, 'Greenroom Import Splat appends explicitly without relying on the Assets tab Append checkbox');
assert.match(index, /if \(greenroomPreviewIsActive\(\)\)[\s\S]*Greenroom preview is temporary/, 'scene save refuses to write while a Greenroom Preview is active');
assert.match(index, /btn\.textContent = 'View'/, 'Greenroom mesh rows render a View button');
assert.match(index, /textContent = 'Import'/, 'Greenroom mesh rows render an Import button');
assert.match(index, /textContent = 'Import Splat'/, 'Greenroom splat rows render an Import Splat button');
assert.match(index, /window\.selectSceneObject\s*=/, 'object list can select an authored object');
assert.match(index, /window\.removeSceneObject\s*=/, 'object list can remove an authored object');
assert.match(index, /renderSceneObjectList\(\);[\s\S]*if \(!transformControls\) return;/, 'active object selection refreshes list state before transform gizmo retargeting');
assert.match(index, /registerSceneObject\(mesh,[\s\S]*\.\.\.metadata,[\s\S]*type: metadata\.type \?\? 'pbr'[\s\S]*document\.getElementById\('transform-bar'\)\.classList\.add\('visible'\);[\s\S]*setInfo\('PBR Material Preview/, 'PBR material previews preserve metadata and surface the transform toolbar after registering the selected scene object');
assert.match(index, /scene-object-row active/, 'active object row has a stable visual state');
assert.match(index, /data-scene-object-id/, 'object list buttons expose stable object ids for browser witnesses');
assert.match(index, /data-scene-object-remove-id/, 'object list exposes stable remove ids for browser witnesses');
assert.match(index, /event\.stopPropagation\(\);[\s\S]*window\.removeSceneObject/, 'remove controls must not also trigger row selection');
assert.match(index, /if \(event\.target !== button\) return;[\s\S]*event\.preventDefault\(\);[\s\S]*window\.selectSceneObject/, 'row keyboard selection must ignore events from child remove controls');
assert.match(index, /id="append-import-toggle"/, 'Assets tab exposes an explicit append import toggle for authoring multi-object scenes');
assert.match(index, /function shouldClearSceneForImport\(/, 'direct import paths share one append-aware clear/replace decision');
assert.match(readFileSync(new URL('../src/scene-glb-loader.mjs',import.meta.url),'utf8'), /cleared = shouldClearSceneForImport\(options\);[\s\S]*if\(cleared&&!await clearScene\(\)\)/, 'GLB imports can append instead of replacing the scene');
assert.match(index, /async function showOBJ\(objFile, mtlFile, options = \{\}\) \{[\s\S]*if \(shouldClearSceneForImport\(options\)\) clearScene\(\);/, 'OBJ imports can append instead of replacing the scene');
assert.match(index, /async function showPBRPreview\(options = \{\}\) \{[\s\S]*if \(shouldClearSceneForImport\(options\)\) clearScene\(\);/, 'PBR material previews can append instead of replacing the scene');
assert.match(index, /async function showDepthSurface\(options = \{\}\) \{[\s\S]*if \(shouldClearSceneForImport\(options\)\) clearScene\(\);/, 'depth surface imports can append instead of replacing the scene');
assert.match(index, /buildSceneDocument\(\{[\s\S]*objects,/ , 'scene save writes all authored objects through the shared document builder');
assert.match(index, /buildSceneDocument\(\{[\s\S]*groups:/, 'scene save writes authored group labels and membership through the shared document builder');
assert.match(index, /activeObjectId:\s*workingScene.activeObjectId/, 'scene save preserves the active object id');
assert.match(index, /activeGroupId:\s*workingScene.activeGroupId/, 'scene save preserves active group identity separately from object selection');
assert.match(index, /volumePrimitives:\s*getVolumePrimitiveState\(\)/, 'scene save keeps Beaming volume primitives alongside objects');
assert.match(persistence, /Array\.isArray\(data\?\.objects\)/, 'scene load accepts the v1 objects array');
assert.match(persistence, /function normalizeSceneGroupRecord/, 'scene persistence normalizes group records through a shared parser');
assert.match(persistence, /splat:\s*cloneJson\(record\.splat/, 'scene persistence preserves splat sidecar metadata instead of stripping it during normalization');
assert.match(persistence, /renderHandoffSchema:\s*record\.renderHandoffSchema/, 'scene persistence preserves render handoff schema identity');
assert.match(persistence, /\['glb', 'pbr', 'splat', 'image'\]\.includes\(type\)/, 'scene persistence treats API-backed splat and image placeholders as reloadable scene objects');
assert.match(persistence, /type === 'image'[\s\S]*source\.startsWith\('\/api\/'\)/, 'scene persistence treats API-backed image planes as reloadable');
assert.match(persistence, /export function getSceneGroupRecords/, 'scene persistence exposes group records for restore planning and tests');
assert.match(index, /await sceneLoadRequests\.awaitStage\(loadRequestId,\s*loadSceneObjects\(objectRecords,\s*restorePlan\.activeObjectId,\s*restorePlan\.groups,\s*restorePlan\.activeGroupId,\s*restorePlan\.localLiquid/, 'scene load restores objects, groups, and authored liquid only while its async restore request remains current');
assert.match(index, /restorePlan\.groups/, 'scene load restores authored group membership from the restore plan');
assert.match(index, /catch \(e\) \{[\s\S]*clearScene\(loadRequestId === null \? \{\} : \{loadRequestId\}\);[\s\S]*throw e;[\s\S]*\}/, 'current scene object loading clears partial restore residue before failing loudly without clearing a newer request');
assert.match(persistence, /sceneObjectToLegacyModel/, 'scene load keeps backward compatibility with single-model Kaminos scenes');
assert.match(index, /addSceneObjectFromSource/, 'multi-object loading reuses the same source restoration route for each object');
assert.match(index, /registerSceneObject\(model,[\s\S]*source:/, 'GLB load registers source identity for persistence');
assert.match(index, /registerSceneObject\(obj,[\s\S]*source:/, 'OBJ load registers source identity for persistence');
assert.match(index, /function sceneIsEmpty\(\)[\s\S]*workingScene.objects\.length === 0 && volumePrimitives\.length === 0 && !persistableFlame && !localLiquidSetup/, 'shared save guard rejects truly empty scenes while allowing volume, flame, and liquid-domain scenes');
assert.match(index, /function sceneSaveIsBlocked\(\)[\s\S]*Scene save blocked until a scene loads successfully/, 'save routes report failed-restore save blocking');
assert.match(index, /window\.saveScene\s*=[\s\S]*?if \(sceneSaveIsBlocked\(\)\) return false;/, 'Save refuses to write after a failed scene restore');
assert.match(index, /window\.saveSceneAs\s*=[\s\S]*?if \(sceneSaveIsBlocked\(\)\) return false;/, 'Save As refuses to write after a failed scene restore');
assert.match(index, /if \(sceneIsEmpty\(\)\) return;/, 'keyboard save uses the shared empty-scene guard');
assert.match(index, /setInfo\(localLiquidFailure \? `Scene loaded; water host unavailable: \$\{localLiquidFailure\}` : 'Volume scene loaded'\)/, 'volume-only loads succeed while surfacing a missing liquid host');
assert.match(index, /if \(objectRecords\.length > 0\) \{[\s\S]*\} else \{\s*clearScene\(\{loadRequestId\}\);[\s\S]*\}/, 'volume-only scene loads clear stale object state under their current request');
assert.match(index, /setVolumePrimitivesState\(restorePlan\.volumePrimitives\);[\s\S]*if \(hasVolumePrimitiveScene \|\| activeSceneComposition \|\|/, 'object-only scene loads clear stale volume primitive state even when a diagnostic smoke route is requested');
assert.match(index, /const previousVolumePrimitiveState = getVolumePrimitiveState\(\)/, 'scene load snapshots previous volume state before restore mutations');
assert.match(index, /function assertSceneObjectsReloadable\(/, 'scene load preflights object reloadability before mutating scene state');
assert.doesNotMatch(index, /if \(!data\.version \|\| \(!data\.model\?\.source && !hasVolumePrimitiveScene\)\)/, 'scene validation must not reject object-only multi-object scenes');

assert.match(index, /"three": "\.\/lib\/three\.webgpu\.js"/, 'AO recovery must make the local Three WebGPU/TSL dependency explicit instead of relying on CDN r171');
assert.match(index, /from 'three\/tsl'/, 'AO recovery imports Three TSL nodes for the managed renderer graph');
assert.match(index, /from '\.\/lib\/addons\/tsl\/display\/GTAOComputeNode\.js'/, 'AO recovery imports the managed GTAOComputeNode');
assert.match(index, /from '\.\/lib\/addons\/tsl\/display\/DenoiseNode\.js'/, 'AO recovery imports the managed DenoiseNode');
assert.doesNotMatch(index, /from '\.\/ao-pipeline\.js'/, 'Kaminos main must not import the quarantined raw GTAOComputePipeline route');
assert.doesNotMatch(index, /from '\.\/ao-composite\.js'/, 'Kaminos main must not import the quarantined raw AOCompositePass route');
assert.match(lighting, /new THREE\.RenderPipeline\(renderer\)/, 'AO recovery uses Three RenderPipeline instead of raw command submission');
assert.match(lighting, /aoPass\s*=\s*aoCompute\(depthTexNode,\s*normalTexNode,\s*camera\)/, 'AO recovery creates the managed GTAO compute pass');
assert.match(lighting, /const aoResolved\s*=\s*convertToTexture\(aoPass\.getTextureNode\(\)\)/, 'AO recovery bridges the storage texture through TSL convertToTexture');
assert.match(lighting, /const denoisePass\s*=\s*denoise\(aoResolved,\s*prePassDepth,\s*prePassNormal,\s*camera\)/, 'AO recovery denoises the managed AO output');
assert.match(lighting, /scenePass\.contextNode\s*=\s*builtinAOContext\(aoOutput\)/, 'AO belongs in material indirect lighting');
assert.doesNotMatch(index, /scenePass\.mul\(vec4\(vec3\(aoOutput\)/, 'AO must not multiply direct light or emission after shading');
assert.match(index, /renderPipeline\.render\(\)/, 'render loop must render the managed pipeline rather than bypassing AO with renderer.render');
assert.doesNotMatch(index, /device\.queue\.submit/, 'Kaminos main AO recovery must not submit raw WebGPU command buffers');

for (const file of [
  'lib/three.webgpu.js',
  'lib/three.tsl.js',
  'lib/three.core.js',
  'lib/addons/tsl/display/GTAOComputeNode.js',
  'lib/addons/tsl/display/DenoiseNode.js',
]) {
  assert.ok(existsSync(join(root, file)), `AO recovery dependency missing: ${file}`);
}
