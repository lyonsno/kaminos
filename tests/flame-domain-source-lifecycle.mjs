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

test('applySceneDocument rolls back reset, GI/setup, relocation, and post-clear load failures without manufacturing an enabled source', async () => {
  const { createWorkingScene } = await import('../src/working-scene.mjs');
  const { createSceneDocumentSession } = await import('../src/scene-document-session.mjs');
  const { createSceneLoadRequests } = await import('../src/scene-load-generation.mjs');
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

  function buildHarness() {
    const workingScene = createWorkingScene();
    page = { workingScene };
    const scene = new THREE.Scene();
    const loadRequests = createSceneLoadRequests();
    let failRelocationAtX = null;
    let failNextImmersedPublication = false;
    let failGiSetup = false;
    let failLoadSceneObjectsAfterClear = false;
    let lastPublishedInputs = [];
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
      setControls() {},
      setAnalyticEmitterDescriptor: () => ({ mode: 'off', count: 0 }),
      setCoreEmitterSourceMode: mode => resolveVolumeCoreEmitterSource({ mode, controlFlowRate: 1 }),
      relocateOrdinaryDomain(translation) {
        if (failRelocationAtX !== null && translation[0] === failRelocationAtX) {
          throw new Error('plan relocation refused');
        }
      },
      setImmersedSources(inputs) {
        if (failNextImmersedPublication) {
          failNextImmersedPublication = false;
          throw new Error('reset publication refused');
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
      sceneMaterials: { prepare: async () => {} },
      retireSceneFlame: async () => {},
      restoreSceneFlame: async () => true,
      getVolumePrimitiveState: () => ({ schema: 'kaminos.volume-primitives.v0', primitives: [] }),
      setVolumePrimitivesState() {},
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
      pruneSceneGroups: () => workingScene.pruneGroups(),
      pruneSceneSelection: () => workingScene.pruneSelection({ fields: ['flame-field'] }),
      clearActiveSceneObjectSelection: () => workingScene.clearSelection(),
      setActiveSceneObject: id => workingScene.select([id]),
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
      loadSceneObjects: async () => {
        if (failLoadSceneObjectsAfterClear) {
          workingScene.clearMembership();
          throw new Error('asset preparation refused');
        }
        return true;
      },
      location: { href: 'http://127.0.0.1:8090/?kaminos_volume_smoke=1#volume_light_field=1', origin: 'http://127.0.0.1:8090', search: '?kaminos_volume_smoke=1', hash: '#volume_light_field=1' },
      history: { state: null, replaceState() {} },
      document: {
        getElementById: id => controlsMap.get(id) ?? { value: '0', checked: false, style: {}, dispatchEvent() {} },
      },
      window: {
        kaminosViewportSettings: { set() {} },
      },
    };
    vm.createContext(ctx);
    vm.runInContext(
      `${connectCode}\n${grab('ensureAuthoredFlameEmitter')}\n${grab('authoredFlameSourceRecords')}\n${grab('requirePluralFlameSourceRuntime')}\n${grab('worldSourceSupplyEnabled')}\n${grab('syncAuthoredFlameSources')}\n${cockpitCode}\n${applyDocCode}`,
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
      apply: (data, plan, info) => ctx.applySceneDocument(data, plan, info),
    });

    return {
      ctx,
      session,
      workingScene,
      placement,
      lastPublishedInputs: () => lastPublishedInputs,
      setFailRelocationAtX(v) { failRelocationAtX = v; },
      setFailNextImmersedPublication(v) { failNextImmersedPublication = v; },
      setFailGiSetup(v) { failGiSetup = v; },
      setFailLoadSceneObjectsAfterClear(v) { failLoadSceneObjectsAfterClear = v; },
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

  // Case 1 (F2a): Empty outgoing scene + source-bearing incoming doc + relocation refusal before loadSceneObjects:
  {
    const h = buildHarness();
    assert.deepEqual(h.workingScene.objects.map(o => o.id), []);
    assert.deepEqual(h.lastPublishedInputs(), []);
    const incomingWithSource = buildSceneDocument({
      objects: [{
        id: 'incoming',
        type: 'flame-emitter',
        source: 'kaminos:analytic-flame',
        label: 'Incoming source',
        transform: { position: [4, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }],
      fireSettings,
      composition,
      flameDomainTranslation: [4, 0, 0],
      flameDomainScale: 2,
      flameDomainFollowSource: false,
    });
    h.setFailRelocationAtX(4);
    const res = await h.session.restore({ text: async () => JSON.stringify(incomingWithSource) }, { filename: 'incoming.json' });
    assert.equal(res.ok, false);
    assert.match(res.error, /plan relocation refused/);
    assert.deepEqual(h.workingScene.objects.map(o => o.id), [], 'refused relocation must not register a default flame-emitter');
    assert.deepEqual(h.lastPublishedInputs(), [], 'refused relocation must not publish an enabled source collection');
    assert.equal(h.ctx.authoredFlamePresent, false, 'source-presence authority restored to outgoing empty membership');
    assert.deepEqual(h.placement.domainTranslation(), [0, 0, 0]);
    assert.equal(h.placement.domainScale(), 1);
    assert.deepEqual(h.placement.emitterPose().position, [0.25, 0.5, 0]);
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);

    // Case 1b: Legacy v5 composition (objects: [], flameSourcePresent: true) failing pre-clear on empty outgoing scene:
    const hLegacy = buildHarness();
    const legacyV5Doc = { ...structuredClone(incomingWithSource), version: 5, objects: [], flameDomainTranslation: [4, 0, 0] };
    hLegacy.setFailRelocationAtX(4);
    const legacyRes = await hLegacy.session.restore({ text: async () => JSON.stringify(legacyV5Doc) }, { filename: 'legacy-v5.json' });
    assert.equal(legacyRes.ok, false);
    assert.match(legacyRes.error, /plan relocation refused/);
    assert.deepEqual(hLegacy.workingScene.objects.map(o => o.id), [], 'temporary pre-clear default emitter removed on rollback');
    assert.deepEqual(hLegacy.lastPublishedInputs(), []);
    assert.equal(hLegacy.ctx.authoredFlamePresent, false);
  }

  // Case 2 (F2b reset failure): Source-free incoming composition + publication refusal during resetDefaultEmitter:
  {
    const h = buildHarness();
    const sourceFreeDoc = buildSceneDocument({
      objects: [],
      fireSettings,
      composition,
      flameDomainTranslation: [2, 0, 0],
      flameDomainScale: 1,
      flameDomainFollowSource: false,
    });
    h.setFailNextImmersedPublication(true);
    const res = await h.session.restore({ text: async () => JSON.stringify(sourceFreeDoc) }, { filename: 'source-free.json' });
    assert.equal(res.ok, false);
    assert.match(res.error, /reset publication refused/);
    assert.equal(h.session.state().blocked, true);
    assert.deepEqual(h.placement.emitterPose().position, [0.25, 0.5, 0], 'failed resetDefaultEmitter rolls controller pose back');
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0], 'failed resetDefaultEmitter reconciles receipt pose back');
  }

  // Case 3 (F2b GI failure between resetDefaultEmitter and applyPlan):
  {
    const h = buildHarness();
    const sourceFreeDoc = buildSceneDocument({
      objects: [],
      fireSettings,
      composition,
      flameDomainTranslation: [2, 0, 0],
      flameDomainScale: 1,
      flameDomainFollowSource: false,
    });
    h.setFailGiSetup(true);
    const res = await h.session.restore({ text: async () => JSON.stringify(sourceFreeDoc) }, { filename: 'gi-fail.json' });
    assert.equal(res.ok, false);
    assert.match(res.error, /GI setup refused/);
    assert.deepEqual(h.placement.emitterPose().position, [0.25, 0.5, 0], 'mid-setup failure rolls back default-emitter reset');
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0], 'mid-setup failure reconciles runtime receipt');
  }

  // Case 4 (F2b positive control): Post-clear object-load failure reconciles domain, pose, and empty membership:
  {
    const h = buildHarness();
    const incomingWithSource = buildSceneDocument({
      objects: [{
        id: 'incoming',
        type: 'flame-emitter',
        source: 'kaminos:analytic-flame',
        label: 'Incoming source',
        transform: { position: [2, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      }],
      fireSettings,
      composition,
      flameDomainTranslation: [2, 0, 0],
      flameDomainScale: 2,
      flameDomainFollowSource: false,
    });
    h.setFailLoadSceneObjectsAfterClear(true);
    const res = await h.session.restore({ text: async () => JSON.stringify(incomingWithSource) }, { filename: 'asset-fail.json' });
    assert.equal(res.ok, false);
    assert.match(res.error, /asset preparation refused/);
    assert.deepEqual(h.workingScene.objects.map(o => o.id), []);
    assert.deepEqual(h.lastPublishedInputs(), []);
    assert.deepEqual(h.placement.domainTranslation(), [0, 0, 0]);
    assert.equal(h.placement.domainScale(), 1);
    assert.deepEqual(h.placement.emitterPose().position, [0.25, 0.5, 0]);
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);
  }

  // Case 5: Source-bearing outgoing scene preserves live source on pre-clear failure and disables cleanly on post-clear failure:
  {
    const h = buildHarness();
    h.ctx.authoredFlamePresent = true;
    h.ctx.ensureAuthoredFlameEmitter();
    h.ctx.applyFlameEmitterPose({ position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, { sourceEnabled: true });
    assert.deepEqual(h.workingScene.objects.map(o => o.id), [FLAME_EMITTER_ID]);
    assert.equal(h.lastPublishedInputs().length, 1);

    const sourceFreeDoc = buildSceneDocument({
      objects: [],
      fireSettings,
      composition,
      flameDomainTranslation: [4, 0, 0],
      flameDomainScale: 1,
      flameDomainFollowSource: false,
    });
    h.setFailRelocationAtX(4);
    const preClear = await h.session.restore({ text: async () => JSON.stringify(sourceFreeDoc) }, { filename: 'pre-clear-fail.json' });
    assert.equal(preClear.ok, false);
    assert.equal(h.ctx.authoredFlamePresent, true, 'pre-clear rollback restores outgoing authoredFlamePresent when live source remains');
    assert.deepEqual(h.workingScene.objects.map(o => o.id), [FLAME_EMITTER_ID]);
    assert.deepEqual(h.workingScene.objects[0].object.position.toArray(), [0.25, 0.5, 0]);
    assert.equal(h.lastPublishedInputs().length, 1);
    assert.equal(h.lastPublishedInputs()[0].controls.immersedSourceEnabled, true);
    assert.deepEqual(h.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);

    const h2 = buildHarness();
    h2.ctx.authoredFlamePresent = true;
    h2.ctx.ensureAuthoredFlameEmitter();
    h2.ctx.applyFlameEmitterPose({ position: [0.25, 0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, { sourceEnabled: true });
    h2.setFailLoadSceneObjectsAfterClear(true);
    const postClear = await h2.session.restore({ text: async () => JSON.stringify(sourceFreeDoc) }, { filename: 'post-clear-fail.json' });
    assert.equal(postClear.ok, false);
    assert.equal(h2.ctx.authoredFlamePresent, false, 'post-clear rollback reconciles authoredFlamePresent to cleared membership');
    assert.deepEqual(h2.workingScene.objects.map(o => o.id), [], 'post-clear rollback does not resurrect a source object after membership cleared');
    assert.deepEqual(h2.lastPublishedInputs(), [], 'post-clear rollback publishes zero active sources');
    assert.deepEqual(h2.placement.emitterPose().position, [0.25, 0.5, 0]);
    assert.deepEqual(h2.ctx.window.__kaminosVolumeEmitterReceipt.effective.worldEmitterPose.position, [0.25, 0.5, 0]);
  }
});
