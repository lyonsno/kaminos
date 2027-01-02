// kaminos-test: node
import {resolveSceneMembershipTopology} from '../src/scene-membership-history.mjs';
import {sceneContext,composePageMembershipBatch} from './helpers/scene-context.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from '../lib/three.core.js';
import {flameDomainTopY,checkedFlameDomainPose,domainTransformForPose,primaryAuthoredFlameSource,projectAuthoredFlameSourceControls} from '../src/page/flame.mjs';
import {publishStage} from '../src/workbench-state/stage.mjs';
import {createPageFlamePlacement} from '../src/page/flame-placement.mjs';
import {normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,effectiveFlameDomainControls} from '../src/scene-flame-emitter.mjs';

const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const grab=name=>{const start=html.indexOf(`function ${name}(`);assert.ok(start>=0,name);const line=html.slice(start).split('\n')[0];return (html.slice(start-6,start)==='async '?'async ':'')+(line.endsWith('}')?line:html.slice(start,html.indexOf('\n}',start)+2));};
// The flame module reads the scene from the stage; it follows whichever fixture is running.
let page;publishStage({workingScene:{get objects(){return page.workingScene.objects;}}});
function fixture(family='ring'){
 const c={flameDomainTopY,checkedFlameDomainPose,domainTransformForPose,primaryAuthoredFlameSource,projectAuthoredFlameSourceControls,isSceneItemVisible:()=>true,THREE,structuredClone,normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,effectiveFlameDomainControls,readVolumeControls:()=>({resolution:64,gridHeightRatio:2}),
 scene:new THREE.Scene(),FLAME_EMITTER_TYPE:'flame-emitter',sceneObjects:[],sceneGroups:[],sceneCameras:null,scenePlacementTools:null,
 activeSceneComposition:{},activeSceneFieldId:'flame-field',activeSceneObjectId:null,viewportHelpersVisible:true,viewportDisplay:{domains:true,domainOpacity:.82,domainWidth:1,emitters:true,emitterWidth:1,emitterOpacity:.82},styleHelperLines(){},styleSimulationDomainGuide(){},selectionCaptureSuspended:false,
 FLAME_EMITTER_ID:'flame-emitter',flameDomainTranslation:[0,0,0],flameDomainScale:1,flameDomainFollowSource:true,flameDomainDraft:null,flameDomainProxy:null,flameDomainGuide:null,
 transformControls:null,document:{getElementById:()=>null},window:{__kaminosVolumeEmitterReceipt:{effective:{family}}},setInfo(){},volumePrimitivesInFlameDomain:()=>[],applyFlameEmitterPose(){throw Error('analytic source must not be invoked');},
 authoredFlamePresent:true,flameEmitterPose:{position:[0,-.76,0],rotation:[0,0,0],scale:[1,1,1]},flameEmitterInjectionSuspended:false,
 volumePrototype:{relocateOrdinaryDomain(){}},isFireLightFieldRoute:()=>true,disposeObjectTree(){},sceneSelectionMembers:()=>[],syncAuthoredFlameSources(){},pruneSceneGroups(){},pruneSceneSelection(){},renderSceneObjectList(){},updateTransformInspector(){},setSceneSelection(){},ensureGroupTarget(){},applySceneObjectTransformState(o,p){o.position.fromArray(p.position);o.scale.fromArray(p.scale);}};
 c.resolveSceneMembershipTopology=resolveSceneMembershipTopology;c.readSelectionMembership=()=>({objects:[],liveIds:[],groups:[]});page=sceneContext(c);globalThis.window=c.window;globalThis.document=c.document;
 vm.runInContext(['acceptedFlameDomainPose','refreshFlameDomainPreview','writeFlameDomainPreview','setFlameDomainTranslation','settleAuthoredFlameDomain','writeAuthoredFlameEmitterPose','ensureAuthoredFlameEmitter','writeSelectionMembership'].map(grab).join('\n'),c);
 return c;
}
test('cluster membership replay and domain resize never invoke analytic placement',async()=>{
 const c=fixture('cluster');c.detachSelectionMember=()=>{};await composePageMembershipBatch(c,html);await c.writeSelectionMembership({objects:[],groups:[],selection:{ids:[],activeId:null},domain:[0,0,0]});
 c.settleAuthoredFlameDomain({operation:'commit',after:{position:[1,2,0],rotation:[0,0,0],scale:[2,2,2]}});
 assert.equal(c.flameDomainScale,2);assert.equal(c.flameDomainFollowSource,false);
});
test('source-free field retains and reconstructs its own bounds for preview/cancel',()=>{
 const c=fixture();const emitter=new THREE.Object3D();c.scene.add(emitter);c.sceneObjects=[{id:'flame-emitter',object:emitter}];c.flameDomainGuide=new THREE.Box3Helper(new THREE.Box3());c.scene.add(c.flameDomainGuide);
 c.authoredFlamePresent=false;c.ensureAuthoredFlameEmitter();
 assert.ok(c.flameDomainGuide,'removing the source must retain the field outline');assert.equal(c.sceneObjects.length,0);
 // A source-free saved scene starts without any old helper.
 c.scene.remove(c.flameDomainGuide);c.flameDomainGuide=null;c.flamePlacement.relocateDomain([.2,-.5,0],1.5);c.ensureAuthoredFlameEmitter();
 assert.ok(c.flameDomainGuide,'source-free reopening reconstructs the field outline');assert.equal(c.flameDomainGuide.visible,true);
 assert.deepEqual(c.flameDomainGuide.box.min.toArray(),[-1.3,-2,-1.5]);
 c.writeFlameDomainPreview({position:[0,1,0],rotation:[0,0,0],scale:[2,2,2]});assert.deepEqual(c.flameDomainGuide.box.min.toArray(),[-2,-3,-2]);
 c.writeFlameDomainPreview({position:[.2,1,0],rotation:[0,0,0],scale:[1.5,1.5,1.5]});c.flamePlacement.clearDraft();assert.deepEqual(c.flameDomainGuide.box.min.toArray(),[-1.3,-2,-1.5]);
});
test('following a domain the runtime has moved does not ask it to move again',()=>{
 const log=[];
 const placement=createPageFlamePlacement({
  initialDomainTranslation:[0,0,0],
  initialFollowSource:true,
  initialDomainDraft:{position:[0,1,0],rotation:[0,0,0],scale:[1,1,1]},
  relocateRuntimeDomain:()=>log.push(['relocate']),
  applyRuntimeEmitterPose:pose=>log.push(['pose',pose,placement.domainTranslation()]),
  refreshPreview:()=>log.push(['preview']),
  readLocalPrimitives:()=>['primitive',...placement.domainTranslation()],
 });
 const translation=[1,2,3],answer=placement.followDomain(translation);
 assert.deepEqual([...answer],['primitive',1,2,3],'the primitives are read after the move');
 translation[0]=9;assert.deepEqual(placement.domainTranslation(),[1,2,3],'the controller keeps its own copy');
 assert.equal(placement.followSource(),false);assert.equal(placement.domainDraft(),null);
 assert.deepEqual(log,[['pose',placement.emitterPose(),[1,2,3]],['preview']]);
});
// The runtime puts its own translation back when the page's answer throws; the controller agrees with it again.
for(const [name,failing] of [['placing the source',{pose:1}],['redrawing the box',{preview:1}],['reading the primitives',{primitives:1}],['placing the source, twice',{pose:2}]])test('a follow that fails while '+name+' puts the placement state back and reports the first failure',()=>{
 const draft={position:[0,1,0],rotation:[0,0,0],scale:[1,1,1]},placed=[],left={...failing},fail=step=>{if(left[step]>0){left[step]--;throw Error(step+' failed, '+left[step]+' left');}};
 const placement=createPageFlamePlacement({
  initialDomainTranslation:[4,5,6],
  initialFollowSource:true,
  initialDomainDraft:draft,
  applyRuntimeEmitterPose(){fail('pose');placed.push(placement.domainTranslation());},
  refreshPreview(){fail('preview');},
  readLocalPrimitives(){fail('primitives');return [];},
 });
 const [step,times]=Object.entries(failing)[0];
 assert.throws(()=>placement.followDomain([1,2,3]),{message:`${step} failed, ${times-1} left`});
 assert.deepEqual(placement.domainTranslation(),[4,5,6]);assert.equal(placement.followSource(),true);assert.deepEqual(placement.domainDraft(),draft);
 if(times===1)assert.deepEqual(placed.at(-1),[4,5,6],'the source is placed in the box the controller went back to');
});
test('shared ash settings are kept for a volume that does not exist yet',()=>{
 const shared=[],c={structuredClone,sceneAshAtmosphereSettings:{density:0},volumePrototype:null};vm.createContext(c);vm.runInContext(grab('keepSharedAshAtmosphere'),c);
 const next={density:1,color:[1,1,1]};c.keepSharedAshAtmosphere(next);assert.deepEqual(c.sceneAshAtmosphereSettings,next);
 next.color[0]=0;assert.equal(c.sceneAshAtmosphereSettings.color[0],1,'the page keeps its own copy');
 c.volumePrototype={setSharedAshAtmosphere:value=>shared.push(value)};c.keepSharedAshAtmosphere({density:2});assert.deepEqual(shared,[{density:2}]);
});

test('applySceneDocument rolls back reset, GI/setup, relocation, lifecycle retirement, and compensation failures without corrupting outgoing sources', async () => {
  const { createWorkingScene } = await import('../src/working-scene.mjs');
  const { createSceneLifecycle } = await import('../src/scene-lifecycle.mjs');
  const { createSceneDocumentSession } = await import('../src/scene-document-session.mjs');
  const { buildSceneDocument, planSceneRestore } = await import('../src/scene-persistence-core.js');
  const { FineCoverageController } = await import('../src/volume-fine-coverage.mjs');
  const { applyVolumeEmitterFamilyRuntime, resolveVolumeCoreEmitterSource } = await import('../src/volume-emitter-runtime.mjs');
  const { flameSourceInputs, checkedFireSourceRecord, FIRE_DOMAIN_ID, fireControlOwner } = await import('../src/scene-fire-domain.mjs');
  const { createFlameEmitterHandle, updateFlameEmitterSupportOutline, flamePoseInDomain, flamePoseToDomain, FLAME_EMITTER_ID, FLAME_EMITTER_TYPE, FLAME_EMITTER_SOURCE } = await import('../src/scene-flame-emitter.mjs');

  const connectStart = html.indexOf('flamePlacement.connect({');
  const connectCode = html.slice(connectStart, html.indexOf('});', connectStart) + 3);
  const applyDocStart = html.indexOf('async function applySceneDocument(');
  const applyDocEnd = html.indexOf('// File input handler for Load Scene', applyDocStart);
  const applyDocCode = html.slice(applyDocStart, applyDocEnd);
  const cockpitStart = html.indexOf('  function applyVolumeEmitterFamilyRuntimeToCockpit(');
  const cockpitCode = html.slice(cockpitStart, html.indexOf('  applyFlameEmitterPose =', cockpitStart));
  const lifecycleStart = html.indexOf('function createPageSceneLifecycle(');
  const lifecycleEnd = html.indexOf('function loadTexture(', lifecycleStart);
  const lifecycleCode = html.slice(lifecycleStart, lifecycleEnd);
  const loadObjectsStart = html.indexOf('async function loadSceneObjects(');
  const loadObjectsCode = html.slice(loadObjectsStart, html.indexOf('\n}', loadObjectsStart) + 2);

  function buildHarness() {
    const workingScene = createWorkingScene();
    page = { workingScene };
    const scene = new THREE.Scene();
    const loadRequests = workingScene.loads;
    let failRelocationAtX = null;
    let failNextImmersedPublication = false;
    let failImmersedWhenEmpty = false;
    let failNextSetControls = false;
    let armSetControlsFailureOnClear = false;
    let failGiSetup = false;
    let failPrepareAssets = false;
    let onLifecycleRetire = null;
    let retireCallCount = 0;
    let lastPublishedInputs = [];
    let volumePrimitiveState = { schema: 'kaminos.volume-primitives.v0', primitives: [{ id: 'outgoing-prim' }] };
    const statusMessages = [];
    const controlsMap = new Map([['emitter-assay-family', { value: 'ring' }]]);
    for (const suffix of ['centre-x', 'centre-y', 'centre-z', 'yaw', 'pitch']) {
      controlsMap.set(`volume-immersed-${suffix}`, { id: `volume-immersed-${suffix}`, value: '0', step: 'any' });
      controlsMap.set(`volume-immersed-${suffix}-val`, { textContent: '0.00' });
    }
    const placement = createPageFlamePlacement({
      initialEmitterPose: { position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    });

    const prototype = {
      debugState: () => ({ frameCount: 1, active: true }),
      setSceneCompositionPresentation() {},
      setControls() {
        if (failNextSetControls) {
          failNextSetControls = false;
          throw new Error('compensating controls refused');
        }
      },
      setAnalyticEmitterDescriptor: () => ({ mode: 'off', count: 0 }),
      setCoreEmitterSourceMode: mode => resolveVolumeCoreEmitterSource({ mode, controlFlowRate: 1 }),
      relocateOrdinaryDomain(translation) {
        if (failRelocationAtX !== null && translation[0] === failRelocationAtX) {
          throw new Error(translation[0] === 0 ? 'compensation relocation refused' : 'plan relocation refused');
        }
      },
      setImmersedSources(inputs) {
        if (failNextImmersedPublication) {
          failNextImmersedPublication = false;
          throw new Error('reset publication refused');
        }
        if (failImmersedWhenEmpty && inputs.length === 0) {
          throw new Error('compensating collection refused');
        }
        lastPublishedInputs = structuredClone(inputs);
      },
    };

    const ctx = {
      THREE,
      URL,
      URLSearchParams,
      Event,
      performance: { now: () => 1 },
      structuredClone,
      createSceneLifecycle,
      FineCoverageController,
      fineCoverageController: new FineCoverageController(),
      fineCoverageStatus: { status: 'off' },
      workingScene,
      scene,
      sceneLoadRequests: loadRequests,
      flamePlacement: placement,
      get flameEmitterPose() { return placement.emitterPose(); },
      get flameDomainTranslation() { return placement.domainTranslation(); },
      get flameDomainScale() { return placement.domainScale(); },
      get flameDomainFollowSource() { return placement.followSource(); },
      get flameDomainDraft() { return placement.domainDraft(); },
      get flameEmitterInjectionSuspended() { return placement.injectionSuspended(); },
      volumePrototype: prototype,
      applyFlameEmitterPose: null,
      authoredFlamePresent: false,
      activeSceneComposition: null,
      setActiveSceneComposition(val) { ctx.activeSceneComposition = val; },
      VOLUME_PRIMITIVE_SCHEMA: 'kaminos.volume-primitives.v0',
      ASH_OBJECT_TYPE: 'ash',
      FLAME_EMITTER_ID,
      FLAME_EMITTER_TYPE,
      FLAME_EMITTER_SOURCE,
      PROCEDURAL_MESH_TYPE: 'procedural-mesh',
      FIRE_DOMAIN_ID,
      fireControlOwner,
      checkedFireSourceRecord,
      flameSourceInputs,
      createFlameEmitterHandle,
      updateFlameEmitterSupportOutline,
      flamePoseInDomain,
      flamePoseToDomain,
      effectiveFlameDomainControls,
      applyVolumeEmitterFamilyRuntime,
      emitterCompilerControls: c => c,
      routeExternalEmitters: null,
      volumeEmitterRuntimeFrame: 0,
      isFireLightFieldRoute: () => true,
      fireLightFieldRouteParams: () => new URLSearchParams('volume_light_field=1'),
      isAuthoredKilnCollisionRoute: () => false,
      writeKilnCollisionState() {},
      setAnnularBurner() {},
      setInfo() {},
      sceneLightingPreparation: null,
      sceneMaterials: { clear() {}, write() {}, sync() {}, prepare: async () => {} },
      sceneCameras: null,
      scenePlacementTools: null,
      sceneControlHistory: null,
      authoringControlSessions: [],
      ashEditTargets: new Set(),
      meshDataTargets: new Set(),
      flameSourceDataTargets: new Set(),
      colliderEditTargets: new Set(),
      sceneColliderCollection: { clear() {}, prepare: async () => {} },
      giProxyEditTargets: new Set(),
      burnableEditTargets: new Set(),
      promptEditTargets: new Set(),
      groupEditTargets: new Set(),
      groupProxies: new Map(),
      proceduralMeshes: new Map(),
      waterDomainProxy: null,
      localLiquidDomainGuide: null,
      worldSmokeGuide: null,
      waterFeature: { setup: null, failure: null, clear() {} },
      flameFeature: { present: false, clear: async () => {}, restore: async () => true },
      syncSceneRadianceRoute: async () => {
        retireCallCount += 1;
        if (retireCallCount >= 2 && onLifecycleRetire) await onLifecycleRetire();
      },
      authoredFireUnits: new Map(),
      authoredAsh: new Map(),
      sceneSpotLights: new Map(),
      disposeSceneSpotLight() {},
      sceneGiProxies: { clear() {} },
      greenroomPreviewState: null,
      currentMesh: null,
      glbSourceScene: null,
      transformControls: null,
      restoredOpticalParticleSetup: null,
      sceneArrivalState: { coarsePresented: false, coarseObjects: 0 },
      sceneMembershipBatch: { clearHistoryTargets() {} },
      sceneMembership: { clearHistoryTargets() {} },
      sceneDocument: { sceneCleared() {} },
      setSceneObjectMounted() {},
      prepareSavedSceneAssets: async () => {
        if (armSetControlsFailureOnClear) {
          armSetControlsFailureOnClear = false;
          failNextSetControls = true;
        }
        if (failPrepareAssets) throw new Error('asset preparation refused');
        return { take: () => null, dispose() {} };
      },
      addSceneObjectFromSource: async record => {
        const obj = new THREE.Group();
        ctx.applySceneObjectTransformState(obj, record.transform);
        ctx.registerSceneObject(obj, record);
        return obj;
      },
      restoreLoadedSceneRecord() {},
      setSceneGroupsFromRecords: groups => workingScene.setGroups(groups ?? []),
      setSceneSelection: (ids, activeId) => workingScene.select(ids, activeId, ['flame-field']),
      setActiveSceneGroup: id => { if (id) workingScene.select(['@group:' + id]); },
      restoreSceneFlame: async () => true,
      getVolumePrimitiveState: () => structuredClone(volumePrimitiveState),
      setVolumePrimitivesState(next) { volumePrimitiveState = structuredClone(next); },
      viewportDisplay: { domains: true, domainOpacity: 0.82, emitters: true, emitterWidth: 1, emitterOpacity: 0.82, hiddenIds: [] },
      selectionCaptureSuspended: false,
      viewportHelpersVisible: true,
      flameDomainGuide: null,
      styleHelperLines() {},
      isSceneItemVisible: () => true,
      readVolumeControls: () => ({ emitterSourceLaw: 'immersed-source', immersedRadius: 0.2, flowRate: 1, resolution: 64, gridHeightRatio: 2 }),
      readVolumeSettingsValues: () => ({
        domControls: {
          'volume-emitter-source-law': { value: 'immersed-source' },
          'volume-immersed-radius': { value: 0.2, rawValue: '0.2' },
        },
      }),
      setVolumeControlValue: (id, v) => { if (controlsMap.has(id)) controlsMap.get(id).value = String(v); },
      renderVolumeEmitterReceipt() {},
      refreshFlameDomainPreview() {},
      renderSceneObjectList() {},
      updateTransformInspector() {},
      pruneSceneGroups: () => workingScene.pruneGroups(),
      pruneSceneSelection: () => workingScene.pruneSelection({ fields: ['flame-field'] }),
      clearActiveSceneObjectSelection: () => workingScene.clearSelection(),
      setActiveSceneObject: id => { if (id) workingScene.select([id]); else workingScene.clearSelection(); },
      disposeObjectTree() {},
      applySceneObjectTransformState(obj, pose) {
        obj.position.fromArray(pose.position);
        obj.rotation.set(...pose.rotation);
        obj.scale.fromArray(pose.scale);
      },
      sceneObjectTransformState(obj) {
        return { position: obj.position.toArray(), rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z], scale: obj.scale.toArray() };
      },
      registerSceneObject(object, metadata) {
        const entry = { ...structuredClone(metadata), object };
        object.userData.kaminosSceneObject = { ...structuredClone(metadata) };
        workingScene.put(entry);
        return entry;
      },
      serializeSceneObject: ({ object, ...rest }) => ({
        ...structuredClone(rest),
        transform: { position: object.position.toArray(), rotation: [object.rotation.x, object.rotation.y, object.rotation.z], scale: object.scale.toArray() },
      }),
      primaryAuthoredFlameSource,
      projectAuthoredFlameSourceControls,
      volumePrimitivesInFlameDomain: () => [],
      setSceneGIControls() {
        if (failGiSetup) throw new Error('GI setup refused');
      },
      sceneGeometryPreview: null,
      location: { href: 'http://127.0.0.1:8090/?kaminos_volume_smoke=1#volume_light_field=1', origin: 'http://127.0.0.1:8090', search: '?kaminos_volume_smoke=1', hash: '#volume_light_field=1' },
      history: { state: null, replaceState(_s, _t, url) { ctx.location.href = String(url); } },
      document: {
        getElementById: id => controlsMap.get(id) ?? { value: '0', checked: false, style: {}, classList: { remove() {} }, dispatchEvent() {} },
      },
      window: {
        kaminosViewportSettings: { set() {} },
      },
    };
    vm.createContext(ctx);
    vm.runInContext(
      `${connectCode}\n${grab('ensureAuthoredFlameEmitter')}\n${grab('authoredFlameSourceRecords')}\n${grab('requirePluralFlameSourceRuntime')}\n${grab('worldSourceSupplyEnabled')}\n${grab('syncAuthoredFlameSources')}\n${cockpitCode}\n${lifecycleCode}\n${loadObjectsCode}\n${applyDocCode}`,
      ctx,
    );
    ctx.applyFlameEmitterPose = (pose, options) => ctx.applyVolumeEmitterFamilyRuntimeToCockpit(ctx.readVolumeControls(), pose, options);
    ctx.applyFlameEmitterPose({ position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, { sourceEnabled: false });
    ctx.syncAuthoredFlameSources();

    const session = createSceneDocumentSession({
      requests: loadRequests,
      records: { assertReloadable() {} },
      planRestore: doc => planSceneRestore(doc),
      readAddress: () => ({ href: ctx.location.href }),
      requiresNavigation: () => false,
      status: text => statusMessages.push(text),
      apply: (data, plan, info) => ctx.applySceneDocument(data, plan, info),
    });
    ctx.sceneDocument = session;

    return {
      ctx,
      session,
      workingScene,
      placement,
      statusMessages,
      lastPublishedInputs: () => lastPublishedInputs,
      volumePrimitives: () => volumePrimitiveState,
      resetRetireCount() { retireCallCount = 0; },
      setFailRelocationAtX(v) { failRelocationAtX = v; },
      setFailNextImmersedPublication(v) { failNextImmersedPublication = v; },
      setFailImmersedWhenEmpty(v) { failImmersedWhenEmpty = v; },
      setArmSetControlsFailureOnClear(v) { armSetControlsFailureOnClear = v; },
      setFailGiSetup(v) { failGiSetup = v; },
      setFailPrepareAssets(v) { failPrepareAssets = v; },
      setOnLifecycleRetire(fn) { onLifecycleRetire = fn; },
    };
  }

  const composition = {
    schema: 'kaminos.stationary-flame-composition.v1',
    flame: { presetId: 'vsp-' + 'a'.repeat(64), label: 'Test Flame', stationary: true },
    lightGainStops: 0,
    route: { volume_light_field: '1' },
  };
  const fireSettings = {
    domControls: {
      'volume-emitter-source-law': { value: 'immersed-source' },
      'volume-immersed-radius': { value: 0.2, rawValue: '0.2' },
      'volume-resolution': { value: 64 },
      'volume-grid-height-ratio': { value: 2 },
    },
    rendererControls: {},
    presentationControls: {},
  };
  const incomingWithSource = buildSceneDocument({
    objects: [{
      id: 'incoming',
      type: 'flame-emitter',
      source: 'kaminos:analytic-flame',
      label: 'Incoming source',
      transform: { position: [4, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    }],
    materialLibrary: { recipes: [], bindings: [] },
    fireSettings,
    composition,
    flameDomainTranslation: [4, 0, 0],
    flameDomainScale: 2,
    flameDomainFollowSource: false,
  });
  const sourceFreeAtX4 = buildSceneDocument({
    objects: [],
    materialLibrary: { recipes: [], bindings: [] },
    fireSettings,
    composition,
    flameDomainTranslation: [4, 0, 0],
    flameDomainScale: 1,
    flameDomainFollowSource: false,
  });

  // Case 1 (F2a empty outgoing): Modern v12 and legacy v5 incoming docs refused at relocation:
  {
    const h = buildHarness();
    h.setFailRelocationAtX(4);
    const res = await h.session.restore({ text: async () => JSON.stringify(incomingWithSource) }, { mounted: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /plan relocation refused/);
    assert.deepEqual(h.workingScene.objects.map(o => o.id), []);
    assert.deepEqual(h.lastPublishedInputs(), []);
    assert.equal(h.ctx.authoredFlamePresent, false);
    assert.deepEqual(h.placement.domainTranslation(), [0, 0, 0]);
    assert.deepEqual(h.placement.emitterPose().position, [0.25, 0.5, 0]);
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);

    const hLegacy = buildHarness();
    const legacyV5Doc = { ...structuredClone(incomingWithSource), version: 5, objects: [], flameDomainTranslation: [4, 0, 0] };
    hLegacy.setFailRelocationAtX(4);
    const legacyRes = await hLegacy.session.restore({ text: async () => JSON.stringify(legacyV5Doc) }, { mounted: true });
    assert.equal(legacyRes.ok, false);
    assert.deepEqual(hLegacy.workingScene.objects.map(o => o.id), []);
    assert.deepEqual(hLegacy.lastPublishedInputs(), []);
    assert.equal(hLegacy.ctx.authoredFlamePresent, false);
  }

  // Case 2 & 3 (F2b early reset and GI failures):
  {
    const h = buildHarness();
    h.setFailNextImmersedPublication(true);
    const res = await h.session.restore({ text: async () => JSON.stringify(sourceFreeAtX4) }, { mounted: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /reset publication refused/);
    assert.deepEqual(h.placement.emitterPose().position, [0.25, 0.5, 0]);
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);

    const hGi = buildHarness();
    hGi.setFailGiSetup(true);
    const giRes = await hGi.session.restore({ text: async () => JSON.stringify(sourceFreeAtX4) }, { mounted: true });
    assert.equal(giRes.ok, false);
    assert.match(giRes.error, /GI setup refused/);
    assert.deepEqual(hGi.placement.emitterPose().position, [0.25, 0.5, 0]);
    assert.deepEqual(hGi.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);
  }

  // Case 4 (F2a source-bearing outgoing: disabled default ID, disabled non-default ID, and plural grouped sources):
  for (const variant of ['disabled-default', 'disabled-custom-id', 'plural-grouped']) {
    const h = buildHarness();
    h.ctx.authoredFlamePresent = true;
    h.ctx.activeSceneComposition = composition;
    const kilnObj = new THREE.Group();
    h.ctx.registerSceneObject(kilnObj, { id: 'kiln', type: 'pbr', source: 'demos/cube.glb', label: 'Kiln', transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
    if (variant === 'disabled-default') {
      h.ctx.ensureAuthoredFlameEmitter({ id: FLAME_EMITTER_ID, label: 'Hero Burner', emissionEnabled: false, transform: { position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      h.workingScene.setGroups([{ id: 'g1', label: 'Rig', type: 'group', objectIds: [FLAME_EMITTER_ID, 'kiln'] }]);
      h.workingScene.select([FLAME_EMITTER_ID], FLAME_EMITTER_ID);
    } else if (variant === 'disabled-custom-id') {
      const leftObj = createFlameEmitterHandle(THREE);
      h.ctx.applySceneObjectTransformState(leftObj, { position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
      h.ctx.registerSceneObject(leftObj, { id: 'burner-left', type: FLAME_EMITTER_TYPE, source: FLAME_EMITTER_SOURCE, label: 'Left Burner', emissionEnabled: false, transform: { position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      h.workingScene.setGroups([{ id: 'g1', label: 'Rig', type: 'group', objectIds: ['burner-left', 'kiln'] }]);
      h.workingScene.select(['burner-left'], 'burner-left');
    } else {
      h.ctx.ensureAuthoredFlameEmitter({ id: FLAME_EMITTER_ID, label: 'Primary Burner', emissionEnabled: false, transform: { position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      const rightObj = createFlameEmitterHandle(THREE);
      h.ctx.applySceneObjectTransformState(rightObj, { position: [-0.5, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
      h.ctx.registerSceneObject(rightObj, { id: 'burner-right', type: FLAME_EMITTER_TYPE, source: FLAME_EMITTER_SOURCE, label: 'Right Burner', emissionEnabled: true, transform: { position: [-0.5, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      h.workingScene.setGroups([{ id: 'g1', label: 'Dual Burner', type: 'group', objectIds: [FLAME_EMITTER_ID, 'burner-right'] }]);
      h.workingScene.select(['@group:g1'], '@group:g1');
    }
    h.ctx.syncAuthoredFlameSources();
    const expectedIds = h.workingScene.objects.map(o => o.id);
    const expectedGroups = structuredClone(h.workingScene.groups);
    const expectedSelection = structuredClone(h.workingScene.selection);
    const expectedInputs = structuredClone(h.lastPublishedInputs());

    h.setFailRelocationAtX(4);
    const res = await h.session.restore({ text: async () => JSON.stringify(sourceFreeAtX4) }, { mounted: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /plan relocation refused/);
    assert.deepEqual(h.workingScene.objects.map(o => o.id), expectedIds, `${variant}: outgoing object IDs preserved`);
    assert.deepEqual(h.workingScene.groups, expectedGroups, `${variant}: outgoing group topology preserved`);
    assert.deepEqual(h.workingScene.selection, expectedSelection, `${variant}: outgoing selection preserved`);
    assert.deepEqual(h.lastPublishedInputs(), expectedInputs, `${variant}: published source collection and enabled flags preserved`);
    assert.equal(h.ctx.authoredFlamePresent, true);
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);
    if (variant === 'disabled-default') {
      assert.equal(h.workingScene.find(FLAME_EMITTER_ID).label, 'Hero Burner');
      assert.equal(h.workingScene.find(FLAME_EMITTER_ID).emissionEnabled, false);
    } else if (variant === 'disabled-custom-id') {
      assert.equal(h.workingScene.find('burner-left').label, 'Left Burner');
      assert.equal(h.workingScene.find('burner-left').emissionEnabled, false);
    }
  }

  // Case 5 (F2b real sceneLifecycle retirement failure, generation invalidation, stale-request control, and post-clear control):
  {
    // 5a: Second radiance retirement refuses before beforeClear:
    const hRetire = buildHarness();
    hRetire.ctx.authoredFlamePresent = true;
    hRetire.ctx.activeSceneComposition = composition;
    hRetire.ctx.ensureAuthoredFlameEmitter();
    hRetire.ctx.applyFlameEmitterPose({ position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, { sourceEnabled: true });
    hRetire.resetRetireCount();
    hRetire.setOnLifecycleRetire(async () => { throw new Error('retirement refused'); });
    const retireRes = await hRetire.session.restore({ text: async () => JSON.stringify(sourceFreeAtX4) }, { mounted: true });
    assert.equal(retireRes.ok, false);
    assert.match(retireRes.error, /retirement refused/);
    assert.deepEqual(hRetire.workingScene.objects.map(o => o.id), [FLAME_EMITTER_ID], 'outgoing emitter preserved when retire fails before clear');
    assert.deepEqual(hRetire.placement.domainTranslation(), [0, 0, 0]);
    assert.equal(hRetire.lastPublishedInputs().length, 1);
    assert.equal(hRetire.lastPublishedInputs()[0].controls.immersedSourceEnabled, true);

    // 5b: workingScene.invalidateArrivals() advances generation during retire while loadRequestId remains current:
    const hGen = buildHarness();
    hGen.ctx.authoredFlamePresent = true;
    hGen.ctx.activeSceneComposition = composition;
    hGen.ctx.ensureAuthoredFlameEmitter();
    hGen.ctx.applyFlameEmitterPose({ position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, { sourceEnabled: true });
    hGen.resetRetireCount();
    hGen.setOnLifecycleRetire(async () => { hGen.workingScene.invalidateArrivals(); });
    const genRes = await hGen.session.restore({ text: async () => JSON.stringify(sourceFreeAtX4) }, { mounted: true });
    assert.equal(genRes.ok, false);
    assert.match(genRes.error, /Scene restoration did not complete/);
    assert.deepEqual(hGen.placement.domainTranslation(), [0, 0, 0], 'domain rolled back on generation-invalidated false return');
    assert.deepEqual(hGen.placement.emitterPose().position, [0.25, 0.5, 0], 'emitter pose rolled back on generation-invalidated false return');
    assert.deepEqual(hGen.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);
    assert.deepEqual(hGen.workingScene.objects.map(o => o.id), [FLAME_EMITTER_ID], 'outgoing emitter preserved when clear aborts on generation mismatch');
    assert.equal(hGen.lastPublishedInputs().length, 1);
    assert.equal(hGen.lastPublishedInputs()[0].controls.immersedSourceEnabled, true);
    assert.deepEqual(hGen.volumePrimitives().primitives, [{ id: 'outgoing-prim' }]);

    // 5c: Superseded load request ID leaves newer request untouched:
    const hStale = buildHarness();
    hStale.resetRetireCount();
    hStale.setOnLifecycleRetire(async () => { hStale.workingScene.loads.begin(); });
    const staleRes = await hStale.session.restore({ text: async () => JSON.stringify(sourceFreeAtX4) }, { mounted: true });
    assert.deepEqual(staleRes, { ok: false, stale: true });
  }

  // Case 6 (F8 post-clear positive control + double-failure compensation cases):
  for (const mode of ['clean-post-clear', 'relocate-compensation-refused', 'collection-compensation-refused', 'controls-compensation-refused']) {
    const h = buildHarness();
    h.ctx.authoredFlamePresent = true;
    h.ctx.activeSceneComposition = composition;
    h.ctx.ensureAuthoredFlameEmitter();
    h.ctx.applyFlameEmitterPose({ position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, { sourceEnabled: true });
    assert.equal(h.lastPublishedInputs().length, 1);
    h.setFailPrepareAssets(true);
    if (mode === 'relocate-compensation-refused') {
      h.resetRetireCount();
      h.setOnLifecycleRetire(async () => { h.setFailRelocationAtX(0); });
    } else if (mode === 'collection-compensation-refused') {
      h.setFailImmersedWhenEmpty(true);
    } else if (mode === 'controls-compensation-refused') {
      h.setArmSetControlsFailureOnClear(true);
    }

    const res = await h.session.restore({ text: async () => JSON.stringify(incomingWithSource) }, { mounted: true });
    assert.equal(res.ok, false);
    assert.match(res.error, /asset preparation refused/, `${mode}: primary error preserved`);
    assert.deepEqual(h.workingScene.objects.map(o => o.id), [], `${mode}: cleared membership remains empty`);
    assert.deepEqual(h.volumePrimitives().primitives, [{ id: 'outgoing-prim' }], `${mode}: volume primitives restored`);
    if (mode === 'clean-post-clear') {
      assert.doesNotMatch(res.error, /rollback reconciliation failed/);
      assert.deepEqual(h.placement.domainTranslation(), [0, 0, 0]);
      assert.deepEqual(h.lastPublishedInputs(), []);
    } else if (mode === 'relocate-compensation-refused') {
      assert.match(res.error, /rollback reconciliation failed: compensation relocation refused/);
      assert.match(h.statusMessages.at(-1), /asset preparation refused.*compensation relocation refused/);
      assert.deepEqual(h.placement.domainTranslation(), [4, 0, 0], 'controller reflects un-relocated runtime X=4');
      assert.deepEqual(h.lastPublishedInputs(), [], 'independent source cleanup still clears enabled outgoing collection');
    } else if (mode === 'collection-compensation-refused') {
      assert.match(res.error, /rollback reconciliation failed: compensating collection refused/);
      assert.match(h.statusMessages.at(-1), /asset preparation refused.*compensating collection refused/);
      assert.deepEqual(h.placement.domainTranslation(), [0, 0, 0]);
      assert.equal(h.lastPublishedInputs().length, 1, 'runtime port retains last accepted collection when empty-collection write refused');
    } else if (mode === 'controls-compensation-refused') {
      assert.match(res.error, /rollback reconciliation failed: compensating controls refused/);
      assert.match(h.statusMessages.at(-1), /asset preparation refused.*compensating controls refused/);
      assert.deepEqual(h.placement.domainTranslation(), [0, 0, 0]);
      assert.deepEqual(h.lastPublishedInputs(), [], 'independent source sync clears enabled outgoing collection even when setControls fails');
    }
  }
});
