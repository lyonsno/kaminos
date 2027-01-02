// kaminos-test: node
import {sceneContext,runInSceneContext} from './helpers/scene-context.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
import {checkedSelection,changeSelection} from '../src/scene-selection.mjs';import {createSceneEdits} from '../src/scene-edit-session.mjs';
const html=readFileSync(process.env.KAMINOS_SELECTION_GROUP_SOURCE||new URL('../index.html',import.meta.url),'utf8');
function source(a,b){const start=html.indexOf(a),end=html.indexOf(b,start);assert.ok(start>=0&&end>start);return html.slice(start,end);}
test('a group membership write preserves the selection without cancelling its owned transaction',()=>{
 let selectionChanges=0;const context=sceneContext({structuredClone,checkedSelection,changeSelection,
  sceneObjects:[{id:'a',object:{}},{id:'b',object:{}}],sceneGroups:[],sceneSelection:{ids:['a','b'],activeId:'b'},activeSceneObjectId:'b',activeSceneGroupId:null,activeSceneFieldId:null,
  activeSceneComposition:null,localLiquidSetup:null,burnerGraphWriting:false,splatCorrectionMode:null,currentMesh:null,transformControls:null,authoringWorkspace:null,groupProxies:new Map(),window:{_kaminosDirty(){}},
  selectedSceneObjectEntry:()=>context.sceneObjects.find(o=>o.id===context.activeSceneObjectId),selectedSceneGroupEntry:()=>null,groupProxy:()=>({}),selectionTransformProxy:()=>({}),
  renderSceneObjectList(){},updateTransformInspector(){},updateSelectionFeedback(){},clearActiveSceneObjectSelection(){context.sceneSelection={ids:[],activeId:null};},
  sceneSelectionMembers:()=>[...context.sceneSelection.ids],checkedSceneGroups:value=>structuredClone(value),setSceneGroupsFromRecords:value=>{context.sceneGroups=structuredClone(value);},
  scenePlacementTools:{selectionChanged(){selectionChanges++;},edits:null}});
 vm.runInContext(source('function setSceneSelection(','function updateSelectionFeedback(')+source('function setActiveSceneObject(','function sceneObjectRecordForDescendant(')+source('function writeSceneGroups(','function editSceneGroups('),context);
 const edits=createSceneEdits({read:()=>null,write(){}});context.scenePlacementTools.edits=edits;
 edits.register('@scene-groups',{read:()=>({groups:context.sceneGroups}),check:value=>value,write:value=>context.writeSceneGroups(value.groups)});
 edits.apply('@scene-groups',{groups:[{id:'g',objectIds:['a','b']}]},'Group selected');
 assert.equal(selectionChanges,0,'an internal selection projection must not end the active group transaction');
 assert.deepEqual(Array.from(context.sceneSelection.ids),['a','b']);assert.equal(edits.state().undoCount,1);
 edits.undo();assert.equal(context.sceneGroups.length,0);assert.deepEqual(Array.from(context.sceneSelection.ids),['a','b']);
});
test('ordinary groupPivotPose preserves live-root pivot basis for corrected splats paired with ordinary meshes',async()=>{
 const {moveGroupMembers,identityGroupPose}=await import('../src/scene-group.mjs');
 const {looseGroupPivotPose}=await import('../src/scene-loose-group.mjs');
 const {sceneObjectTransformState,splatSceneTransformState}=await import('../src/page/shared.mjs');
 const {composeSplatObjectPivotTransform}=await import('../src/page/splat-overlay.mjs');
 const liveSplat=composeSplatObjectPivotTransform({position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},{centroidOffset:[2,0,0]});
 const entries=[
  {id:'splat',type:'splat',sceneTransform:{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},splat:{correction:{centroidOffset:[2,0,0]}},object:{position:{toArray:()=>[...liveSplat.position]},rotation:{x:0,y:0,z:0},scale:{toArray:()=>[1,1,1]}}},
  {id:'mesh',type:'procedural-mesh',object:{position:{toArray:()=>[4,0,0]},rotation:{x:0,y:0,z:0},scale:{toArray:()=>[1,1,1]}}},
 ];
 const context=sceneContext({looseGroupPivotPose,identityGroupPose,sceneObjectTransformState,splatSceneTransformState,sceneObjects:entries});
 vm.runInContext(source('function groupPivotPose(','function checkedSceneGroups('),context);
 const pivot=context.groupPivotPose(['splat','mesh']);
 assert.deepEqual(Array.from(pivot.position),[3,0,0]);
 const scaled=moveGroupMembers(pivot,{...pivot,scale:[2,2,2]},{splat:sceneObjectTransformState(entries[0].object),mesh:sceneObjectTransformState(entries[1].object)});
 assert.equal(scaled.mesh.position[0],5);
 assert.equal(scaled.splat.position[0],1);
});
