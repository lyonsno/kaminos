// kaminos-test: node
import assert from 'node:assert/strict';
import {initialGrammar,checkedGrammar,featureCenter,moveFeature} from '../experiments/mothergrammar/grammar.mjs';

const source = initialGrammar();
const start = featureCenter(source, 'mount-a'), end = featureCenter(source, 'mount-b');
const moved = moveFeature(source, 'mount-b', end.map((v,i) => v + [1,2,-1][i]));
assert.notDeepEqual(featureCenter(moved, 'mount-b'), end, 'Moving the second mount must change its authored position');
assert.deepEqual(featureCenter(moved, 'mount-a'), start);
assert.deepEqual(moved.opening,source.opening);
for (const section of source.sections) {
  const wanted=start.map((a,i)=>a+(featureCenter(moved,'mount-b')[i]-a)*section.t);
  assert.deepEqual(featureCenter(moved,section.id),wanted);
}
const middle=start.map((x,i)=>(x+end[i])/2);
const slid=moveFeature(source,source.sections[0].id,middle);
assert.ok(Math.abs(slid.sections[0].t-.5)<1e-12);
assert.deepEqual(source,initialGrammar());
assert.deepEqual(checkedGrammar(JSON.parse(JSON.stringify(slid))),slid);
assert.throws(()=>checkedGrammar({...source,occupancy:NaN}));
assert.throws(()=>checkedGrammar({...source,mounts:[start,start]}));
assert.throws(()=>checkedGrammar({...source,sections:[source.sections[0],source.sections[0]]}));

import study from '../experiments/mothergrammar.experiment.mjs';
import {createSceneEdits} from '../scene-edit-session.mjs';
import {createSceneComponentEdit} from '../scene-component-edit.mjs';
import {Group} from '../lib/three.core.js';

const edits=createSceneEdits({});
const parent=new Group();
let owner;
const components=createSceneComponentEdit({selected:()=>owner,cancel:()=>edits.cancel(),refresh(){}});
const canvasContext=new Proxy({}, {get:()=>()=>{}});
const doc={defaultView:{kaminosSceneEdits:edits,setGizmoMode(){}},
  createElement:()=>({setAttribute(){},getContext:()=>canvasContext})};
const session={attach:async root=>{parent.add(root);return {id:'study'};},dispose(){},redraw(){},onFrame:()=>()=>{},setView(){},
  readView:()=>({fov:35,zoom:1,near:.1,far:200,position:[3,4,5],target:[0,1,0],up:[0,1,0]})};
const grammar=initialGrammar();
grammar.opening.rotation[1]=.7;
const input={grammar,feature:'opening',placement:{position:[0,0,0],rotation:[0,0,0],scale:[2,1,1]}};
const instance=await study.create({host:{controls:{document:doc,components},scene:{open:async()=>session,select:id=>{owner=id;}}},inputs:input});
const before=edits.begin(components.target().id).active.before;
edits.preview(before);
assert.deepEqual(instance.read().grammar,grammar,'Starting a gesture must preserve the authored opening');
edits.preview({position:before.position.map((x,i)=>x+(i===0?.5:0))});
const translated=instance.read().grammar.opening;
assert.ok(Math.abs(translated.position[0]-(grammar.opening.position[0]+.25))<1e-9);
assert.deepEqual(translated.rotation,grammar.opening.rotation);
assert.deepEqual(translated.scale,grammar.opening.scale);
edits.cancel();
assert.deepEqual(instance.read().grammar,grammar,'Cancel must restore the exact authored geometry');
// A hand-drawn second span can start on the moving opening and end in free space.
assert.equal(typeof instance.operations.drawPiston,'function','The studio must accept a drawn piston');
const freeEnd=[2.5,1.2,-.4];
const created=instance.operations.drawPiston({start:grammar.opening.position,end:freeEnd,startOnOpening:true});
assert.equal(created.grammar.pistons.length,1);
assert.deepEqual(created.grammar.mounts,grammar.mounts);
const newBody=created.grammar.pistons[0], feature=newBody.id+'/mount-a';
const openingMove=[.5,.6,-.25];
const movedOpening=moveFeature(created.grammar,'opening',openingMove);
assert.deepEqual(featureCenter(movedOpening,feature),openingMove);
assert.deepEqual(featureCenter(movedOpening,newBody.id+'/mount-b'),freeEnd);
const reopened=checkedGrammar(JSON.parse(JSON.stringify(movedOpening)));
assert.deepEqual(featureCenter(reopened,feature),openingMove);
assert.deepEqual(featureCenter(reopened,newBody.id+'/section-2'),openingMove.map((v,i)=>v+(freeEnd[i]-v)*.54));
edits.undo();
assert.deepEqual(instance.read().grammar,grammar,'One undo removes the whole stroke');
edits.redo();
assert.deepEqual(instance.read().grammar,created.grammar);
await instance.dispose();

// Re-seat a drawn mount after assigning a supporting surface, then free it in place.
const editor=await study.create({host:{controls:{document:doc,components},scene:{open:async()=>session,select:id=>{owner=id;}}},inputs:{grammar:created.grammar,feature}});
assert.equal(typeof editor.operations.placeMount,'function','Support choice must remain editable after drawing');
const loose=editor.operations.placeMount({id:feature,position:featureCenter(created.grammar,feature),onOpening:false});
assert.deepEqual(featureCenter(moveFeature(loose.grammar,'opening',[9,2,0]),feature),grammar.opening.position);
const seated=editor.operations.placeMount({id:feature,position:grammar.opening.position,onOpening:true});
assert.deepEqual(featureCenter(moveFeature(seated.grammar,'opening',[9,2,0]),feature),[9,2,0]);
await editor.dispose();

// Moving focus from a tool button to the canvas is part of the same gesture.
const {installPistonGesture}=await import('../experiments/mothergrammar/draw-piston.mjs');
const events=new Map(),eventWindow={addEventListener:(k,f)=>events.set(k,f),removeEventListener:k=>events.delete(k)};
const gesture=installPistonGesture({win:eventWindow,surface:{style:{}},notify(){},preview(){},canDraw:()=>true});
gesture.arm('mount-a');
events.get('blur')({target:{nodeName:'BUTTON'}});
assert.ok(gesture.state().armed,'Tool focus changes must preserve placement');
events.get('blur')({target:eventWindow});
assert.ok(!gesture.state().armed,'Leaving the window cancels placement');
gesture.dispose();
