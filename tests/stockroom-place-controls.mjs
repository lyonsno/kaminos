// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../lib/three.core.js';
import {SceneTransformControls} from '../scene-transform-gizmo.mjs';
import {createSceneEdits} from '../scene-edit-session.mjs';
import {initialPlace} from '../stockroom-place-state.mjs';
import {createPlaceView} from '../stockroom-place-view.mjs';
import {installPlaceControls} from '../stockroom-place-controls.mjs';
import definition from '../experiments/stockroom-place.experiment.mjs';

class Element {
 constructor(){this.style={};this.dataset={};this.listeners=new Map();this.children=[];}
 addEventListener(name,fn,capture=false){const rows=this.listeners.get(name)??[];rows.push({fn,capture:!!capture});this.listeners.set(name,rows);}
 removeEventListener(name,fn){this.listeners.set(name,(this.listeners.get(name)??[]).filter(row=>row.fn!==fn));}
 append(...nodes){this.children.push(...nodes);for(const node of nodes)node.parentElement=this;}
 setAttribute(){} contains(node){return this===node||this.children.some(child=>child.contains(node));} remove(){}
 setPointerCapture(){} releasePointerCapture(){} hasPointerCapture(){return false;}
 getBoundingClientRect(){return {left:0,top:0,width:1000,height:800,bottom:800};}
 dispatch(name,values={}){
  const e={button:0,buttons:0,pointerId:1,pointerType:'mouse',target:this,...values,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;}};
  const path=[];for(let node=this;node;node=node.parentElement)path.push(node);
  for(const capture of [true,false])for(const node of capture?[...path].reverse():path){for(const row of [...(node.listeners.get(name)??[])]){if(row.capture===capture&&!e.stopped)row.fn(e);}if(e.stopped)return e;}
  return e;
 }
}
function fixture({native=false,edits,canal=false}={}){
 const win=new Element(),queue=new Map();let serial=0,tick,active=false;
 win.requestAnimationFrame=fn=>{queue.set(++serial,fn);return serial;};win.cancelAnimationFrame=id=>queue.delete(id);
 win.kaminosSceneEdits=edits??{state:()=>({active})};
 const doc={defaultView:win,createElement:()=>new Element(),querySelectorAll:()=>[]};
 const viewport=new Element(),canvas=new Element();win.append(viewport);viewport.append(canvas);canvas.ownerDocument={pointerLockElement:null};
 const camera=new T.PerspectiveCamera(43,1.25,.1,100);camera.position.set(0,9,7);camera.lookAt(0,1.2,0);camera.updateMatrixWorld(true);
 const session={redraw(){},onFrame(fn){tick=fn;return ()=>{};},readView(){return {};}};
 const host={controls:{document:doc},scene:{renderer:()=>({domElement:canvas}),camera:()=>camera,navigation:()=>({state:()=>({gesture:null}),cancel(){}})}};
 const inputs=initialPlace();inputs.mode='work';inputs.realization='deck';inputs.insert.center=[0,0];inputs.insert.fitted=true;
 if(canal){inputs.canalStock='canal-v1';inputs.regions[0].west=[[-1,0],[1,0]];inputs.insert.fitted=false;}
 const view=createPlaceView(),scene=new T.Scene();scene.add(view.root);
 host.scene.objects=()=>[{id:'fixture',object:view.root}];
 let gizmo;
 if(native){gizmo=new SceneTransformControls(camera,canvas);scene.add(gizmo.getHelper());gizmo.attach(view.root);gizmo.addEventListener('mouseDown',()=>active=true);gizmo.addEventListener('mouseUp',()=>active=false);}
 const ctl=installPlaceControls({host,session,view,asset:{id:'fixture',root:view.root},inputs,record(){}});scene.updateMatrixWorld(true);tick();
 const move=(x,y)=>{canvas.dispatch('pointermove',{clientX:x,clientY:y,button:-1,buttons:gizmo?.dragging?1:0});for(const [id,fn]of [...queue]){queue.delete(id);fn();}};
 const at=point=>{const v=new T.Vector3(...point).project(camera);return {clientX:(v.x+1)*500,clientY:(1-v.y)*400};};
 return {canvas,viewport,win,camera,view,ctl,gizmo,at,move,tick:()=>tick(),dispose(){gizmo?.dispose();ctl.dispose();view.dispose();}};
}

test('native transform entry precedes domain pointer ownership',()=>{
 const prior=globalThis.document;globalThis.document={pointerLockElement:null};
 const f=fixture({native:true});
 try{
  const grip=f.gizmo._gizmo.gizmo.translate.children.find(node=>node.name==='X');
  const world=new T.Vector3(.56,0,0).applyMatrix4(grip.matrixWorld),point=f.at(world.toArray());
  f.canvas.dispatch('pointerdown',point);
  assert.equal(f.gizmo.dragging,true,'The actual pinned native controller receives its handle press');
  assert.equal(f.ctl.read().interaction.stage,'idle','A native press cannot start domain fitting');
 }finally{f.dispose();globalThis.document=prior;}
});

test('fitting rebases after camera navigation without a first-move jump',()=>{
 const f=fixture();try{
  const p=f.at([0,1.2,0]);f.canvas.dispatch('pointerdown',p);f.move(p.clientX+15,p.clientY);
  f.canvas.dispatch('pointerdown',{...p,button:2,clientX:p.clientX+15});f.move(p.clientX+35,p.clientY);
  f.camera.position.x+=.7;f.camera.lookAt(0,1.2,0);f.camera.updateMatrixWorld(true);f.tick();
  f.canvas.dispatch('pointerup',{...p,button:2,clientX:p.clientX+35});
  const before=f.ctl.read().place.insert.center;f.move(p.clientX+35,p.clientY);
  assert.deepEqual(f.ctl.read().place.insert.center,before,'Navigation displacement is not authoring input');
  f.move(p.clientX+45,p.clientY);assert.notDeepEqual(f.ctl.read().place.insert.center,before,'Fresh motion still adjusts the fit');
 }finally{f.dispose();}
});

test('modified selection clicks retain the native viewport route',()=>{
 const f=fixture(),seen=[];try{
  for(const name of ['pointerdown','pointerup','click'])f.viewport.addEventListener(name,()=>seen.push(name));
  const point={...f.at([1,1.2,.8]),shiftKey:true};
  for(const name of ['pointerdown','pointerup','click'])f.canvas.dispatch(name,point);
  assert.deepEqual(seen,['pointerdown','pointerup','click']);assert.equal(f.ctl.read().interaction.stage,'idle');
 }finally{f.dispose();}
});

test('a cut pressed in the joint between deck boards takes the whole drag',()=>{
 const f=fixture({canal:true});try{
  const board=f.ctl.read().plan.boards[4],z=board.position[2]+board.size[2]/2+.006;
  f.ctl.operations.hatchTool({value:'cutHatch'});
  const start=f.at([-1.72,1.2,z]),end=f.at([-.8,1.2,z+.48]);
  f.canvas.dispatch('pointerdown',start);f.move(end.clientX,end.clientY);f.canvas.dispatch('pointerup',end);
  assert.equal(f.ctl.read().place.hatches.length,1);
  assert.equal(f.view.inPlankJoint([-1.24,z+.2]),false,'a real opening is not a plank joint');
  assert.equal(f.view.inPlankJoint([-6,z]),false,'air beyond the board ends stays empty');
 }finally{f.dispose();}
});

test('Escape out of a canal hatch tool does not arm the hidden insert',()=>{
 const f=fixture({canal:true});try{
  f.ctl.operations.hatchTool({value:'cutHatch'});
  f.win.dispatch('keydown',{key:'Escape'});
  const before=f.ctl.read().place;
  const onDeck=f.at([.1,1.2,0]);f.canvas.dispatch('pointerdown',onDeck);
  assert.equal(f.ctl.read().interaction.stage,'idle','ordinary deck press is not an invisible fit');
  assert.deepEqual(f.ctl.read().place,before);
  const onRun=f.at([-3.05,1.2,0]);f.move(onRun.clientX,onRun.clientY);
  assert.ok(f.ctl.read().interaction.span,'Escape returns to the visible pull tool');
 }finally{f.dispose();}
});

for(const cancel of ['back','reset','outside','cancel'])test(`a ${cancel} domain press cannot steal the next native selection`,()=>{
 const f=fixture(),seen=[];try{
  const p=f.at([0,1.2,0]);f.canvas.dispatch('pointerdown',p);
  if(cancel==='back')f.ctl.operations.back();
  if(cancel==='reset')f.ctl.operations.reset();
  if(cancel==='outside'){const outside=new Element();f.win.append(outside);outside.dispatch('pointerup',p);}
  if(cancel==='cancel')f.canvas.dispatch('pointercancel',p);
  for(const name of ['pointerdown','pointerup','click'])f.viewport.addEventListener(name,()=>seen.push(name));
  for(const name of ['pointerdown','pointerup','click'])f.canvas.dispatch(name,{...p,shiftKey:true});
  assert.deepEqual(seen,['pointerdown','pointerup','click']);
 }finally{f.dispose();}
});

test('a native transform suspends and rebases an unheld domain edit',()=>{
 const prior=globalThis.document;globalThis.document={pointerLockElement:null};const f=fixture({native:true});
 try{
  f.ctl.operations.mode({value:'establish'});
  const p=f.ctl.read().screen.handles.find(h=>h.id==='extension').sides.find(h=>h.axis===0&&h.sign===1);
  f.canvas.dispatch('pointerdown',{clientX:p.x,clientY:p.y});f.canvas.dispatch('pointerup',{clientX:p.x,clientY:p.y});f.canvas.dispatch('click',{clientX:p.x,clientY:p.y});
  assert.equal(f.ctl.read().interaction.stage,'shaping');
  const before=f.ctl.read().place.regions,grip=f.gizmo._gizmo.gizmo.translate.children.find(node=>node.name==='X');
  const g=f.at(new T.Vector3(.56,0,0).applyMatrix4(grip.matrixWorld).toArray());
  f.canvas.dispatch('pointerdown',g);assert.equal(f.gizmo.dragging,true);
  f.move(g.clientX+20,g.clientY);f.view.root.updateWorldMatrix(true,false);f.tick();
  assert.notEqual(f.view.root.position.x,0,'The actual native gizmo moves the root');
  assert.deepEqual(f.ctl.read().place.regions,before,'Moving the root is not a second domain displacement');
  f.canvas.dispatch('pointerup',{clientX:g.clientX+20,clientY:g.clientY});f.move(g.clientX+20,g.clientY);
  assert.deepEqual(f.ctl.read().place.regions,before,'Resuming under the moved root does not jump');
 }finally{f.dispose();globalThis.document=prior;}
});

for(const independent of [null,.49])test(`failed create restores only its own GI change (${independent??'unchanged'})`,async()=>{
 let scale=.73,disposed=false;
 const session={async attach(root){return {id:'fixture',root};},async dispose(){disposed=true;}};
 const host={controls:{document:{defaultView:{}}},scene:{async open(){return session;},renderer:()=>({domElement:{parentElement:{}}}),camera:()=>({}),navigation(){if(independent!==null)scale=independent;throw Error('controller construction failed');}},rendering:{readGI:()=>({resolutionScale:scale}),gi(value){scale=value.resolutionScale;}}};
 await assert.rejects(definition.create({host,inputs:{},record(){}}),/controller construction failed/);
 assert.equal(disposed,true);assert.equal(scale,independent??.73);
});


test('hatch history interleaves with the dock and another scene object',()=>{
 const origin={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};
 const poses=new Map(['fixture','cube'].map(id=>[id,structuredClone(origin)]));
 const edits=createSceneEdits({read:id=>poses.get(id),write:(id,pose)=>poses.set(id,pose)});
 const f=fixture({edits});
 try{
  const button=node=>node.dataset.placeAction==='back'?node:node.children.map(button).find(Boolean);
  const back=button(f.viewport);
  f.ctl.operations.cutHatch({rect:[-1.9,.16,-1.3,.72]});
  assert.equal(edits.state().undoCount,1,'The cut enters native history');
  for(const id of ['fixture','cube'])edits.apply(id,{position:[1,0,0]});
  edits.undo();assert.deepEqual(poses.get('cube'),origin);assert.equal(f.ctl.read().place.hatches.length,1);
  edits.undo();assert.deepEqual(poses.get('fixture'),origin);assert.equal(f.ctl.read().place.hatches.length,1);
  edits.undo();assert.equal(f.ctl.read().place.hatches.length,0);
  assert.equal(back.disabled,true,'Back disables after undoing the oldest edit');
  edits.redo();assert.equal(back.disabled,false,'Back enables after redoing a cut');
  edits.redo();edits.redo();
  assert.equal(f.ctl.read().place.hatches.length,1);assert.deepEqual(poses.get('cube').position,[1,0,0]);
  assert.deepEqual(poses.get('fixture').position,[1,0,0]);
 }finally{f.dispose();}
});
