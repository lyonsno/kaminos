// kaminos-test: node
import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {checkedSelection,changeSelection,createSceneSelectionHistory} from '../src/scene-selection.mjs';
import {bindSceneHierarchyRows,interruptedOutlinePress} from '../src/scene-hierarchy-interaction.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const grab=name=>{const a=html.indexOf(`function ${name}(`);assert.ok(a>=0,`missing ${name}`);return html.slice(a,html.indexOf('\n}',a)+2);};
function context(){
 const c={structuredClone,checkedSelection,changeSelection,createSceneSelectionHistory,sceneObjects:[{id:'mesh',object:{}},{id:'source',object:{}}],sceneGroups:[],sceneSelection:{ids:['mesh'],activeId:'mesh'},activeSceneObjectId:'mesh',activeSceneGroupId:null,activeSceneFieldId:null,currentMesh:{},activeSceneComposition:{},localLiquidSetup:{},burnerGraphWriting:false,transformControls:null,sceneSelectionHistory:null,selectionHistory:null,splatCorrectionMode:null,
  updateSelectionFeedback(){},renderSceneObjectList(){},updateTransformInspector(){},refreshFlameDomainPreview(){},flameDomainEditObject:()=>({}),authoringWorkspace:{setContext(){}},setInfo(){},document:{getElementById:()=>({classList:{remove(){}}})},transformPreferences:{orientation:'world'},
  selectedSceneObjectEntry:()=>c.sceneObjects.find(o=>o.id===c.activeSceneObjectId),selectedSceneGroupEntry:()=>null,selectionTransformProxy:()=>({}),sceneSelectionMembers:()=>c.sceneSelection.ids.filter(id=>!id.endsWith('-field')),window:{_kaminosDirty(){}}
 };
 c.scenePlacementTools={selectionChanged(){},edits:createSceneEdits({read(){},write(){}})};
 sceneContext(c);
 for(const name of ['setSceneSelection','readSceneSelection','setActiveSceneObject','clearActiveSceneObjectSelection'])vm.runInContext(grab(name),c);
 const a=html.indexOf('window.selectSceneObject = function'),b=html.indexOf('\n};',a)+3;vm.runInContext(html.slice(a,b),c);
 if(html.includes('function setActiveSceneField('))vm.runInContext(grab('setActiveSceneField'),c);
 else {const a=html.indexOf('window.selectSceneField=function'),b=html.indexOf('\n};',a)+3;vm.runInContext(html.slice(a,b),c);}
 return c;
}
for(const shiftKey of [false,true])test('a recovered press belongs to the file in which it began, Shift='+shiftKey,()=>{
 const c=context(),list={};
 vm.runInContext(grab('setupSelectionHistory'),c);c.setupSelectionHistory();
 const scene=c.workingScene;
 const bind=()=>{
  const row=Object.assign(new EventTarget(),{parentElement:list,dataset:{sceneObjectId:'source'},querySelector:()=>new EventTarget()});
  row.closest=selector=>selector.includes('.scene-object-row')?row:null;
  bindSceneHierarchyRows({querySelectorAll:()=>[row]},{scene,selectObject:c.window.selectSceneObject,onStale:()=>c.sceneSelectionHistory.refuse()});
  return row;
 };
 const press=()=>interruptedOutlinePress({button:0,target:bind()});
 const stale=press();
 scene.invalidateArrivals();
 stale({target:bind(),shiftKey});
 assert.equal(scene.selection.activeId,'mesh');
 assert.equal(c.scenePlacementTools.edits.state().undoCount,0);
 assert.equal(c.sceneSelectionHistory.refused,true);
 c.window.selectSceneObject('mesh');
 assert.equal(c.sceneSelectionHistory.refused,false,'a fresh choice of the same row admits edits');
 assert.equal(c.scenePlacementTools.edits.state().undoCount,0);
 press()({target:bind(),shiftKey});
 assert.deepEqual(Array.from(scene.selection.ids),shiftKey?['mesh','source']:['source']);
 assert.equal(c.scenePlacementTools.edits.state().undoCount,1);
});

test('an outliner press on the incoming preview waits for a new choice after loading',()=>{
 const c=context();
 let applying=true;
 vm.runInContext(grab('setupSelectionHistory'),c);c.setupSelectionHistory();
 function clickRow(){
  const row=Object.assign(new EventTarget(),{dataset:{sceneObjectId:'source'},querySelector:()=>new EventTarget(),closest:()=>null});
  bindSceneHierarchyRows({querySelectorAll:()=>[row]},{
   scene:c.workingScene,available:()=>!applying,onStale:()=>c.sceneSelectionHistory.refuse(),selectObject:c.window.selectSceneObject,
  });
  row.dispatchEvent(new Event('click'));
 }
 clickRow();
 assert.equal(c.workingScene.selection.activeId,'mesh');
 assert.equal(c.sceneSelectionHistory.refused,true);
 assert.equal(c.scenePlacementTools.edits.state().undoCount,0);
 c.workingScene.invalidateArrivals();
 c.workingScene.clearSelection();
 c.workingScene.select(['mesh']);
 applying=false;
 assert.throws(()=>c.sceneSelectionHistory.assertTarget(),/Select/);
 clickRow();
 assert.equal(c.workingScene.selection.activeId,'source');
 assert.equal(c.sceneSelectionHistory.refused,false);
 assert.equal(c.scenePlacementTools.edits.state().undoCount,1);
});

test('a simulation and a mesh share one selection with the latest active inspector',()=>{
 const c=context();c.setSceneSelection(['flame-field','mesh'],'mesh');assert.deepEqual(Array.from(c.readSceneSelection().ids),['flame-field','mesh']);assert.equal(c.activeSceneObjectId,'mesh');assert.equal(c.activeSceneFieldId,null);
 c.setSceneSelection(['mesh','water-field'],'water-field');assert.deepEqual(Array.from(c.readSceneSelection().ids),['mesh','water-field']);assert.equal(c.activeSceneFieldId,'water-field');assert.equal(c.activeSceneObjectId,null);
});
test('a user selection enters shared chronological history and restores via Undo and Redo',async()=>{
 const c=context();
 // Wire the production installer if present; baseline still exercises its actual user entry.
 if(html.includes('function setupSelectionHistory('))vm.runInContext(grab('setupSelectionHistory'),c),c.setupSelectionHistory();
 c.window.selectSceneObject('source');assert.equal(c.readSceneSelection().activeId,'source');
 assert.equal(c.scenePlacementTools.edits.state().undoCount,1,'selecting an object must create one shared history entry');
 await c.scenePlacementTools.edits.undo();assert.equal(c.readSceneSelection().activeId,'mesh');
 await c.scenePlacementTools.edits.redo();assert.equal(c.readSceneSelection().activeId,'source');assert.equal(c.scenePlacementTools.edits.state().undoCount,1,'replay cannot recursively add selection history');
 c.window.selectSceneObject('source');assert.equal(c.scenePlacementTools.edits.state().undoCount,1,'reselecting an identical target adds no noise');
});
for(const timing of ['applying','waiting','failed','replaced']){
 test('viewport choice cannot authorize a fallback edit while '+timing,async()=>{
  const c=context(),reply=Promise.withResolvers();
  let applying=timing==='applying';
  Object.assign(c,{sceneDocument:{state:()=>({phase:applying?'applying':'idle'})},
   polyEdit:null,vantageCaptureHeld:false,viewportEventHitsInteractiveOverlay:()=>false,viewportEventIsInsideCanvas:()=>true,
   viewportSuppressedClick:null,viewportPointerDown:null,greenroomPreviewIsActive:()=>false,transformGizmoDragging:false,transformControls:null,
   sceneHitsFromViewportPointer:()=>applying?['source']:reply.promise,pickVisibleFlameFromViewportPointer:()=>null,
   pickSceneObjectFromViewportPointer:(_,hits)=>hits.length?{id:hits[0],type:'glb'}:null,pickFlameDomainFromViewportPointer:()=>false,
   pickWaterDomainFromViewportPointer:()=>false,FLAME_EMITTER_TYPE:'flame-emitter',LOCAL_LIQUID_EMITTER_TYPE:'local-liquid-emitter'});
  for(const fn of ['setupSelectionHistory','handleViewportSelectionClick'])vm.runInContext(grab(fn),c);
  c.setupSelectionHistory();
  const click=(shiftKey=false)=>c.handleViewportSelectionClick({button:0,type:'click',clientX:20,clientY:30,shiftKey});
  click();applying=false;
  if(timing==='failed')reply.reject(Error('unavailable'));
  if(timing==='replaced'){c.workingScene.invalidateArrivals();reply.resolve(['source']);}
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(c.workingScene.selection.activeId,'mesh');
  assert.equal(c.scenePlacementTools.edits.state().undoCount,0);
  assert.throws(()=>c.sceneSelectionHistory.assertTarget(),/Select/);
  c.sceneHitsFromViewportPointer=()=>[];click(true);
  assert.throws(()=>c.sceneSelectionHistory.assertTarget(),/Select/);
  c.sceneHitsFromViewportPointer=()=>['mesh'];click();
  assert.doesNotThrow(()=>c.sceneSelectionHistory.assertTarget());
  reply.resolve(['source']);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(c.workingScene.selection.activeId,'mesh');
  assert.equal(c.scenePlacementTools.edits.state().undoCount,0);
 });
}

test('a mesh overlapping a domain edge wins an ordinary viewport click',()=>{
 let picked=null;const c={polyEdit:null,vantageCaptureHeld:false,viewportEventHitsInteractiveOverlay:()=>false,viewportEventIsInsideCanvas:()=>true,viewportSuppressedClick:null,viewportPointerDown:null,greenroomPreviewIsActive:()=>false,transformGizmoDragging:false,transformControls:null,sceneHitsFromViewportPointer:()=>[],pickVisibleFlameFromViewportPointer:()=>null,pickSceneObjectFromViewportPointer:()=>({id:'mesh',type:'glb'}),pickFlameDomainFromViewportPointer:()=>true,pickWaterDomainFromViewportPointer:()=>false,FLAME_EMITTER_TYPE:'flame-emitter',LOCAL_LIQUID_EMITTER_TYPE:'local-liquid-emitter',setActiveSceneObject:id=>picked=id,clearActiveSceneObjectSelection(){},setInfo(){},window:{selectSceneObject:id=>picked=id,selectSceneField:id=>picked=id,_kaminosDirty(){}}};sceneContext(c);vm.runInContext(grab('handleViewportSelectionClick'),c);c.handleViewportSelectionClick({button:0,type:'click',clientX:20,clientY:30});assert.equal(picked,'mesh');
});
test('selection and authored edits undo in one chronology without changing poses on selection replay',()=>{
 const c=context();vm.runInContext(grab('setupSelectionHistory'),c);c.setupSelectionHistory();const edits=c.scenePlacementTools.edits;
 let pose={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};edits.register('@test-pose',{read:()=>pose,write:value=>{pose=value;}});
 c.window.selectSceneObject('source');edits.apply('@test-pose',{position:[2,0,0]},'Move source');c.window.selectSceneObject('mesh');
 edits.undo();assert.equal(c.readSceneSelection().activeId,'source');assert.deepEqual(pose.position,[2,0,0]);
 edits.undo();assert.deepEqual(pose.position,[0,0,0]);assert.equal(c.readSceneSelection().activeId,'source');
 edits.undo();assert.equal(c.readSceneSelection().activeId,'mesh');assert.equal(edits.state().undoCount,0);
 edits.redo();edits.redo();edits.redo();assert.equal(c.readSceneSelection().activeId,'mesh');assert.deepEqual(pose.position,[2,0,0]);
});
test('an absent requested target leaves no pending selection transaction or history entry',()=>{
 const c=context();vm.runInContext(grab('setupSelectionHistory'),c);c.setupSelectionHistory();
 assert.throws(()=>c.window.selectSceneObject('absent'),/absent/);assert.equal(c.scenePlacementTools.edits.state().active,null);assert.equal(c.scenePlacementTools.edits.state().undoCount,0);assert.equal(c.readSceneSelection().activeId,'mesh');
});
test('Select All keeps bulk object editing usable when visible simulation volumes are present',()=>{
 const c=context();Object.assign(c,{sceneMembershipBatch:{attachHistory(){}},createSelectionTransformTarget:()=>({}),selectionRootState(){},applyAuthoredScenePose(){},checkSelectionRoot(){},readSelectionMembership(){},checkSelectionMembership(){},writeSelectionMembership(){},duplicateSelectedSceneObjects(){},removeSelectedSceneObjects(){},groupSelectedObjects(){},ungroupSelectedObjects(){},isSceneItemVisible:()=>true});
 vm.runInContext(grab('setupSelectionHistory')+grab('setupSelectionTransforms'),c);c.setupSelectionTransforms();c.window.kaminosSelection.all();assert.deepEqual(Array.from(c.readSceneSelection().ids),['mesh','source'],'A selects editable objects; fields join through explicit Shift selection');
});
test('leaving splat correction by selecting or clearing occurs before shared history admission',()=>{
 for(const ids of [['source'],[]]){
  const c=context();c.sceneSelection={ids:['mesh'],activeId:'mesh'};c.splatCorrectionMode={objectId:'mesh'};c.exits=[];c.exitSplatCorrectionMode=options=>{c.exits.push(options);c.splatCorrectionMode=null;};
  c.scenePlacementTools.edits=createSceneEdits({read(){},write(){},admit(){if(c.splatCorrectionMode)throw Error('Finish preview or correction before editing placement');}});
  vm.runInContext(grab('setupSelectionHistory'),c);c.setupSelectionHistory();c.sceneSelectionHistory.set(ids,ids.at(-1)??null);
  assert.equal(c.exits.length,1);assert.equal(c.exits[0].revert,false);assert.equal(c.splatCorrectionMode,null);assert.equal(c.scenePlacementTools.edits.state().undoCount,1);
  c.scenePlacementTools.edits.undo();assert.equal(c.readSceneSelection().activeId,'mesh');assert.equal(c.splatCorrectionMode,null);c.scenePlacementTools.edits.redo();assert.deepEqual(Array.from(c.readSceneSelection().ids),ids);
 }
});
test('sole Fire selection replaces an inherited rotation gizmo with supported translation',()=>{
 const c=context();let mode='rotate';Object.assign(c,{transformControls:{detach(){},setSpace(){},setMode(value){mode=value;}},attachViewportGizmo(){}});
 c.setSceneSelection(['flame-field']);assert.equal(mode,'translate');
});

for(const ids of [['flame-field','mesh'],['mesh','flame-field']])test('interrupting a copy records the surviving choice with '+ids.at(-1)+' active',()=>{
 const c=context();
 c.scenePlacementTools.selectionChanged=()=>{c.workingScene.forget('mesh');c.workingScene.select(['source']);};
 vm.runInContext(grab('setupSelectionHistory'),c);c.setupSelectionHistory();
 c.sceneSelectionHistory.set(ids,ids.at(-1));
 assert.deepEqual(Array.from(c.readSceneSelection().ids),['flame-field']);
 assert.equal(c.readSceneSelection().activeId,'flame-field');
 const {edits}=c.scenePlacementTools;
 assert.equal(edits.state().undoCount,1);
 edits.undo();assert.deepEqual(Array.from(c.readSceneSelection().ids),['source']);
 edits.redo();assert.deepEqual(Array.from(c.readSceneSelection().ids),['flame-field']);
});
