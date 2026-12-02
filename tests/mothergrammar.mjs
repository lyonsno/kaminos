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
// A structural station is editable even when its connecting skin is entirely absent.
assert.equal(typeof editor.operations.addPiece,'function','Author a hinged structure from sections');
const added=editor.operations.addPiece(),piece=added.grammar.pieces[0], middleId=piece.id+'/'+piece.profiles[1].id;
const stationCenter=featureCenter(added.grammar,middleId);
editor.operations.placeMount({id:feature,position:stationCenter,onOpening:false,support:middleId});
const base=featureCenter(editor.read().grammar,newBody.id+'/mount-b');
const swung=editor.operations.piece({id:piece.id,angle:77,fill:0}).grammar;
assert.ok(featureCenter(swung,feature).every((n,i)=>Math.abs(n-featureCenter(swung,middleId)[i])<1e-9));
assert.notDeepEqual(featureCenter(swung,middleId),stationCenter);
assert.deepEqual(featureCenter(swung,newBody.id+'/mount-b'),base);
const dragged=editor.operations.move({id:middleId,position:[2,3,4]}).grammar;
assert.ok(featureCenter(dragged,feature).every((x,i)=>Math.abs(x-[2,3,4][i])<1e-9));
editor.operations.select(middleId);
const target=components.target();
const pose=edits.begin(target.id).active.before;
assert.ok(pose.rotation.some(a=>Math.abs(a)>.1));
assert.deepEqual(target.localOrientation,pose.rotation,'The native Local axes must use the selected section frame');
edits.preview({scale:pose.scale.map(v=>v*1.25)});
assert.ok(Math.abs(editor.read().grammar.pieces[0].profiles[1].width-piece.profiles[1].width*1.25)<1e-9,
  'Native scaling must reshape the selected structural profile');
edits.cancel();
const bearing=featureCenter(editor.read().grammar,'piece-1/hinge');
const resized=editor.operations.profile({id:middleId,width:2.7}).grammar;
assert.deepEqual(featureCenter(resized,'piece-1/hinge'),bearing);
assert.throws(()=>editor.operations.removeProfile({id:middleId}),/Re-seat/);
const wire=structuredClone(swung);wire.pieces[0].profiles[1].rotation=[.1,.2,.3];
const seat=wire.pistons.find(p=>p.id===newBody.id);
seat.mounts[0]=[.4,-.4,0];
const tiltedSeat=featureCenter(wire,feature);
wire.pieces[0].profiles[1].rotation[2]+=.5;
assert.notDeepEqual(featureCenter(wire,feature),tiltedSeat,'Twisting a section carries an off-center rod attachment');
wire.pieces[0].profiles.splice(1,1);
assert.throws(()=>checkedGrammar(wire),/profile|attachment/);
const originalWidth=piece.profiles[1].width;
editor.operations.profile({id:middleId,width:originalWidth*1.5});
editor.operations.insertProfile({id:middleId});
const expanded=editor.read().grammar;
assert.equal(expanded.pieces[0].profiles.length,4);
assert.equal(expanded.pieces[0].profiles[1].width,originalWidth*1.5);
assert.deepEqual(checkedGrammar(JSON.parse(JSON.stringify(expanded))),expanded);
edits.undo();
assert.equal(editor.read().grammar.pieces[0].profiles.length,3);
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
