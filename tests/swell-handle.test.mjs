// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Group,PerspectiveCamera} from '../lib/three.webgpu.js';
import {createSceneEdits} from '../scene-edit-session.mjs';
import * as coast from '../experiments/grist-basalt-front.experiment.mjs';
test('the offshore tail recovers local bearings through perspective, tilt, reflection and nonuniform scale',()=>{
 assert.equal(typeof coast.swellProjection,'function','coast has no specimen-space bearing control');
 const root=new Group(),camera=new PerspectiveCamera(37,1.5,.01,100);
 root.position.set(.3,-.1,.4);root.rotation.set(.2,.63,-.16);root.scale.set(-1.3,.75,.6);
 camera.position.set(6,8,5);camera.lookAt(0,1,0);camera.updateMatrixWorld();
 const plane=coast.swellProjection(root,camera,{width:900,height:600});
 for(const b of [0,30,90,179,210,270,359]){
  const tail=plane.tail(b);
  assert.ok(Math.hypot(tail.x-plane.center.x,tail.y-plane.center.y)>30);
  assert.ok(Math.abs((plane.angle(tail)-b+540)%360-180)<1e-6);
 }
 assert.equal(plane.angle(plane.center),null);
});
test('a busy coast accepts the latest bearing and one undo, discards cancelled gestures and detaches cleanly',async()=>{
 assert.equal(typeof coast.swellEdits,'function','no shared edit operation for the tail and field');
 let value=30,release;
 const calls=[],edits=createSceneEdits({});
 const edit=coast.swellEdits({id:'rock',edits,read:()=>value,write:async angle=>{
  calls.push(angle);if(angle===45)await new Promise(r=>{release=r;});value=angle;
 }});
 edit.begin();edit.preview(45);
 await Promise.resolve();edit.preview(50);edit.preview(60);edit.preview(210);
 const result=edit.finish(true);
 release();await result;
 assert.deepEqual(calls,[45,210]);assert.equal(value,210);
 assert.equal(edits.state().undoCount,1);
 await edits.undo();assert.equal(value,30);
 await edits.redo();assert.equal(value,210);
 edit.begin();edit.preview(67);await edit.finish(false);
 assert.equal(value,210);assert.equal(edits.state().undoCount,1);
 await edit.apply(80);assert.equal(value,80);await edits.undo();assert.equal(value,210);
 await edit.dispose();assert.equal(edits.state().undoCount,0);assert.equal(edits.state().redoCount,0);
});
test('a first preview on the current angle cannot swallow the actual drag tick',async()=>{
 let angle=30;
 const edits=createSceneEdits({});
 const control=coast.swellEdits({id:'column',edits,read:()=>angle,write:async v=>{angle=v;}});
 control.begin();control.preview(30);control.preview(90);
 await control.finish(true);
 assert.equal(angle,90);
 await control.dispose();
});
