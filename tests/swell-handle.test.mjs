// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Group,PerspectiveCamera} from '../lib/three.webgpu.js';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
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
test('a panned specimen can lose the grip at the viewport boundary, never switch the direction of incidence',()=>{
 const root=new Group(),camera=new PerspectiveCamera(37,1.5,.01,100);
 camera.position.set(0,6,6);camera.lookAt(0,.55,0);
 for(const sign of [-1,1]){
  root.position.set(sign*5,0,0);
  const plane=coast.swellProjection(root,camera,{width:900,height:600});
  assert.equal(plane.tail(sign===1?0:180),null);
  assert.ok(plane.tail(sign===1?180:0));
  for(let b=0;b<360;b+=5){
   const p=plane.tail(b);if(!p)continue;
   assert.ok(p.x>=24.99&&p.y>=37.99&&p.x<=875.01&&p.y<=540.01);
   assert.ok(Math.abs((plane.angle(p)-b+540)%360-180)<1e-6);
  }
 }
});
test('switching during a settled inspector write releases the target and preserves unrelated undo',async()=>{
 const edits=createSceneEdits({});
 let release,start,angle=30,other=1;
 const entered=new Promise(r=>{start=r;});
 edits.register('@other',{read:()=>({value:other}),check:x=>x,write:x=>{other=x.value;}});
 edits.apply('@other',{value:2});
 const fixture={id:'shore',edits,read:()=>angle,write:async v=>{
  if(v===90){start();await new Promise(r=>{release=r;});}angle=v;
 }};
 const control=coast.swellEdits(fixture);
 const application=control.apply(90);await entered;
 const closing=control.dispose();
 const results=Promise.allSettled([application,closing]);
 await new Promise(resolve=>setImmediate(resolve));release();
 assert.deepEqual((await results).map(r=>r.status),['fulfilled','fulfilled']);
 await coast.swellEdits(fixture).dispose();
 assert.equal(edits.state().undoCount,1);await edits.undo();assert.equal(other,1);
});
