import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
import {checkedFireSourceRecord} from '../src/scene-fire-domain.mjs';
import {checkBurnerGraph,newBedRecord} from '../src/page/flame.mjs';
import {publishStage} from '../src/workbench-state/stage.mjs';
import {PROCEDURAL_MESH_TYPE,PROCEDURAL_MESH_SOURCE,checkedProceduralMesh} from '../src/scene-geometry.mjs';
import {GROUP_TYPE,checkedGroupPose} from '../src/scene-group.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {checkedBurnerBed,checkedAssemblyPose,BURNER_ASSEMBLY_TYPE,BURNER_BED_TYPE,BURNER_BED_SOURCE} from '../src/burner-assembly.mjs';
import {normalizeBurner,BURNER_DEFAULTS} from '../src/annular-burner.mjs';
import {normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,FLAME_EMITTER_ID,FLAME_EMITTER_TYPE,FLAME_EMITTER_SOURCE} from '../src/scene-flame-emitter.mjs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const extract=(from,to)=>html.slice(html.indexOf(from),html.indexOf(to,html.indexOf(from)));
const pose={position:[0,-.76,0],rotation:[0,0,0],scale:[1,1,1]};
const source={id:FLAME_EMITTER_ID,type:FLAME_EMITTER_TYPE,source:FLAME_EMITTER_SOURCE,emissionEnabled:true,transform:pose};
// checkBurnerGraph reads the working scene from the stage, and the stage takes one working scene per process.
// Each harness builds its own, so the stage is handed one that reads whichever harness was built last.
let harnessScene=null;
publishStage({workingScene:{get objects(){return harnessScene.objects;}}});
function harness({family='ring',objects=[source],groups=[]}={}){
 let state={objects:structuredClone(objects),groups:structuredClone(groups),domain:[0,0,0],domainScale:1},serial=0,failure=null;
 const edits=createSceneEdits({read:()=>null,write:()=>{throw Error('wrong target');}});
 const context={structuredClone,checkedFireSourceRecord,normalizeBurner,BURNER_DEFAULTS,checkedBurnerBed,checkedAssemblyPose,normalizeFlameEmitterPose,normalizeFlameDomainTranslation,normalizeFlameDomainScale,BURNER_ASSEMBLY_TYPE,BURNER_BED_TYPE,BURNER_BED_SOURCE,FLAME_EMITTER_ID,FLAME_EMITTER_TYPE,FLAME_EMITTER_SOURCE,
  PROCEDURAL_MESH_TYPE,PROCEDURAL_MESH_SOURCE,checkedProceduralMesh,GROUP_TYPE,checkedGroupPose,groupPivotPose:()=>structuredClone(pose),RIM_LIGHT_ID:'@rim-light',authoringBusy:false,scenePlacementTools:{edits},flameEmitterPose:pose,isFireLightFieldRoute:()=>true,applyFlameEmitterPose(){},setActiveSceneGroup(){},setActiveSceneObject(){},setInfo(){},sceneGroupDisplayLabel:g=>g.label,bedPoseBelowSource:()=>structuredClone(pose),makeSceneObjectId:prefix=>`${prefix}-${++serial}`,
  get authoredFlamePresent(){return state.objects.some(o=>o.id===FLAME_EMITTER_ID);},get sceneGroups(){return state.groups;},get sceneObjects(){return [...state.objects,{id:'kiln',type:'glb'}];},
  editSceneGroups(change){const groups=structuredClone(state.groups);change(groups);edits.apply('@scene-groups',{groups},'Group objects');},readBurnerGraph:()=>structuredClone(state),window:{__kaminosVolumeEmitterReceipt:{effective:{family}}}};
 sceneContext(context);harnessScene=context.workingScene;Object.assign(context,{checkBurnerGraph,newBedRecord});vm.runInContext(extract('function burnerEdit(change,label)','function migrateLegacyBurner')+extract('window.createSceneGroupFromAllObjects = function','window.kaminosSceneObjectDebugState = function')+'\nthis.add=addBurnerObject;',context);
 edits.register('@scene-groups',{read:()=>({groups:structuredClone(state.groups)}),check:v=>v,write:v=>{state.groups=structuredClone(v.groups);}});
 edits.register('@burner-graph',{read:()=>structuredClone(state),check:context.checkBurnerGraph,write:next=>{if(failure){const error=failure;failure=null;throw error;}state=structuredClone(next);}});
 return{context,edits,read:()=>structuredClone(state),failOnce:()=>{failure=Error('runtime rejected write');}};
}
test('assembly creation transfers a grouped source and undo preserves its old siblings',()=>{
 const h=harness();h.context.window.createSceneGroupFromAllObjects('Loose');const grouped=h.read();
 const id=h.context.add('burner-assembly');const created=h.read();
 assert.deepEqual(Array.from(created.groups.find(g=>g.label==='Loose').objectIds),['kiln']);
 assert.ok(created.groups.find(g=>g.id===id).objectIds.includes(FLAME_EMITTER_ID));
 assert.equal(h.edits.state().undoCount,2);h.edits.undo();assert.deepEqual(h.read(),grouped);
 h.edits.undo();assert.equal(h.read().groups.length,0);assert.equal(h.read().objects.length,1);
});
test('failed burner write clears its owned transaction and accepts a subsequent edit',()=>{
 const h=harness();const before=h.read();h.failOnce();
 assert.throws(()=>h.context.add('burner-bed'),/runtime rejected/);
 assert.deepEqual(h.read(),before);assert.equal(h.edits.state().active,null);assert.equal(h.edits.state().undoCount,0);
 assert.ok(h.context.add('burner-bed'));assert.equal(h.edits.state().undoCount,1);
});
test('cluster rejects analytic assembly creation before acquiring history',()=>{
 const h=harness({family:'cluster',objects:[]});
 assert.throws(()=>h.context.add('burner-assembly'),/analytic/i);
 assert.equal(h.edits.state().active,null);assert.equal(h.edits.state().undoCount,0);assert.equal(h.read().objects.length,0);
});

test('production page adapter removes, undoes, and redoes an annular bed when applyFlameEmitterPose is null', async () => {
  const THREE = await import('../lib/three.core.js');
  const { createWorkingScene } = await import('../src/working-scene.mjs');
  const { createPageFlamePlacement } = await import('../src/page/flame-placement.mjs');
  const connectStart = html.indexOf('flamePlacement.connect({');
  const connectCode = html.slice(connectStart, html.indexOf('});', connectStart) + 3);
  const grabFn = name => {
    const start = html.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `missing ${name}`);
    return html.slice(start, html.indexOf('\n}', start) + 2);
  };

  const workingScene = createWorkingScene();
  harnessScene = workingScene;
  const scene = new THREE.Scene();
  const bedObject = new THREE.Group();
  bedObject.userData.kaminosSceneObject = { label: 'Annular mesh' };
  const bedRecord = newBedRecord(BURNER_DEFAULTS, { position: [0, -0.8, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  bedRecord.id = 'bed';
  workingScene.put({ ...bedRecord, object: bedObject });
  scene.add(bedObject);

  const placement = createPageFlamePlacement();
  const ctx = {
    THREE,
    structuredClone,
    workingScene,
    scene,
    flamePlacement: placement,
    get flameEmitterPose() { return placement.emitterPose(); },
    get flameDomainTranslation() { return placement.domainTranslation(); },
    get flameDomainScale() { return placement.domainScale(); },
    get flameDomainFollowSource() { return placement.followSource(); },
    volumePrototype: null,
    applyFlameEmitterPose: null,
    authoredFlamePresent: false,
    PROCEDURAL_MESH_TYPE,
    FLAME_EMITTER_TYPE,
    FLAME_EMITTER_ID,
    GROUP_TYPE,
    proceduralMeshes: new Map([['bed', { dispose() {} }]]),
    groupProxies: new Map(),
    sceneMaterials: { releaseObject() {} },
    disposeObjectTree() {},
    mountProceduralMesh(record) {
      const obj = new THREE.Group();
      obj.userData.kaminosSceneObject = { label: record.label };
      workingScene.put({ ...structuredClone(record), object: obj });
      scene.add(obj);
    },
    applySceneObjectTransformState(obj, p) {
      obj.position.fromArray(p.position);
      obj.rotation.set(...p.rotation);
      obj.scale.fromArray(p.scale);
    },
    sceneObjectTransformState(obj) {
      return { position: obj.position.toArray(), rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z], scale: obj.scale.toArray() };
    },
    serializeSceneObject: ({ object, ...rest }) => structuredClone(rest),
    serializeSceneGroups: () => structuredClone(workingScene.groups),
    ensureAuthoredFlameEmitter() {},
    primaryAuthoredFlameSource: () => workingScene.objects.find(r => r.type === FLAME_EMITTER_TYPE) ?? null,
    projectAuthoredFlameSourceControls() {},
    syncAuthoredFlameSources() {},
    pruneSceneGroups: () => workingScene.pruneGroups(),
    ensureGroupTarget() {},
    setActiveSceneGroup: id => workingScene.select(['@group:' + id]),
    setActiveSceneObject: id => workingScene.select([id]),
    clearActiveSceneObjectSelection: () => workingScene.clearSelection(),
    volumePrimitivesInFlameDomain: () => [],
    effectiveFlameDomainControls: c => c,
    readVolumeControls: () => ({}),
    worldSourceSupplyEnabled: () => false,
    flameSourceInsideWorld: () => false,
    refreshFlameDomainPreview() {},
    setInfo() {},
    renderSceneObjectList() {},
    updateTransformInspector() {},
    window: {},
  };
  vm.createContext(ctx);
  vm.runInContext(`${connectCode}\n${grabFn('readBurnerGraph')}\n${grabFn('writeBurnerGraphUnchecked')}`, ctx);

  let otherPose = { position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const edits = createSceneEdits({
    read: id => (id === 'other' ? structuredClone(otherPose) : null),
    write: (id, val) => { if (id === 'other') otherPose = structuredClone(val); },
  });
  edits.register('@burner-graph', {
    read: () => ctx.readBurnerGraph(),
    write: next => ctx.writeBurnerGraphUnchecked(next),
    check: checkBurnerGraph,
  });

  const nextGraph = ctx.readBurnerGraph();
  nextGraph.objects = nextGraph.objects.filter(r => r.id !== 'bed');
  edits.apply('@burner-graph', nextGraph, 'Remove annular bed');
  assert.deepEqual(workingScene.objects.map(r => r.id), []);
  assert.equal(edits.state().active, null);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [1, 0]);

  await edits.undo();
  assert.deepEqual(workingScene.objects.map(r => r.id), ['bed']);
  assert.equal(edits.state().active, null);
  assert.deepEqual([edits.state().undoCount, edits.state().redoCount], [0, 1]);

  await edits.redo();
  assert.deepEqual(workingScene.objects.map(r => r.id), []);
  assert.equal(edits.state().active, null);

  edits.apply('other', { position: [2, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }, 'Subsequent independent edit');
  assert.deepEqual(otherPose.position, [2, 0, 0]);
  assert.equal(edits.state().active, null);
});
