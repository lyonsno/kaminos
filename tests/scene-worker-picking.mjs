// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import {createWorkingScene} from '../src/working-scene.mjs';
import {createSceneWorkerAuthoring} from '../src/scene-worker-authoring.mjs';
import {captureSceneWorkerCamera} from '../src/scene-worker-page.mjs';
import {registerPresentedSurface} from '../src/scene-presented-surface.mjs';
import {frameBox} from '../src/scene-frame-selected.mjs';
import {mountSceneWorkerPage} from '../src/scene-worker-page-bootstrap.mjs';
import {mountWorkerGridEditor} from '../src/scene-worker-grid-page.mjs';
import {installWorkerPlacement} from '../src/scene-worker-placement-page.mjs';
import {installSceneNavigation} from '../src/scene-navigation.mjs';
import {sceneObjectTransformState} from '../src/scene-object-state.mjs';
const ctx={assertCurrent(){}};
function fixture(domainGuide=()=>null){
 const scene=createWorkingScene(),hidden=new Set(),camera=new THREE.PerspectiveCamera(50,1,.1,100);camera.position.z=5;camera.lookAt(0,0,0);camera.updateProjectionMatrix();camera.updateMatrixWorld(true);
 const meshes=[];for(const [id,z]of [['back',0],['front',1]]){const object=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial());object.position.z=z;object.updateMatrixWorld(true);scene.put({id,type:'glb',object,label:id});meshes.push(object);}
 const ordinary={camera,workingScene:scene,visible:id=>!hidden.has(id),viewport:()=>({width:100,height:100,pixelRatio:1}),readBounds:()=>null,
  authored:{snapshot:()=>({objects:scene.objects.map(({id,type,object})=>({id,type,transform:sceneObjectTransformState(object)})),groups:scene.groups,selection:scene.selection})}};
 const authoring=createSceneWorkerAuthoring({THREE,ordinary,fields:()=>[{id:'flame-field',label:'Fire & smoke'}],domainGuide}),input={ndc:{x:0,y:0},viewport:{width:100,height:100},camera:captureSceneWorkerCamera(camera,new THREE.Vector3()),extend:false};
 return {scene,hidden,camera,ordinary,authoring,input,meshes,dispose(){for(const mesh of meshes){mesh.geometry.dispose();mesh.material.dispose();}}};
}

// Delay delivery, not execution. Selection and undo still run against the
// actual working scene while the page is displaying the previous selection.
function interactivePage(t,{enabled=true,axis=true,enter=true,begin,commit,undo,drawn=true,pickReply,admit}={}){
 const f=fixture(),reply=Promise.withResolvers(),calls=[],errors=[];
 class Element extends EventTarget{
  style={};dataset={};children=[];clientWidth=800;clientHeight=600;
  append(...children){for(const child of children)child.parentElement=this;this.children.push(...children);}
  prepend(child){child.parentElement=this;this.children.unshift(child);}
  focus(){document.activeElement=this;}
  appendChild(child){child.parentElement=this;this.append(child);}
  replaceChildren(){this.children=[];}
  contains(child){return child===this||this.children.includes(child);}
  closest(selector){
   if(selector.includes('.scene-object-row')&&this.dataset.sceneObjectId)return this;
   if(selector.split(',').some(token=>token===this.tagName?.toLowerCase()||token==='.'+this.className))return this;
   return this.parentElement?.closest(selector)??null;
  }
  setAttribute(){}remove(){}
  setPointerCapture(id){this.captured=id;}
  hasPointerCapture(id){return id===this.captured;}
  releasePointerCapture(){this.captured=null;}
  getBoundingClientRect(){return {left:0,top:0,right:800,bottom:this.clientHeight,width:800,height:this.clientHeight};}
 }
 const document=new Element(),window=new Element(),viewport=new Element(),list=new Element();
 const nodes={'scene-object-list':list,viewport,'navigation-input-mode':new Element(),'navigation-hint':new Element(),
  'transform-inspector-name':new Element(),'transform-inspector-id':new Element()};
 document.body=document.activeElement=new Element();document.createElement=tag=>Object.assign(new Element(),{tagName:tag.toUpperCase()});
 document.createElementNS=(_,tag)=>document.createElement(tag);
 document.getElementById=id=>nodes[id];document.querySelectorAll=()=>[];
 Object.assign(window,{location:new URL('http://localhost/?scene_worker=1'),navigator:{platform:'MacIntel'}});
 const prior={document:globalThis.document,window:globalThis.window,ResizeObserver:globalThis.ResizeObserver};
 Object.assign(globalThis,{document,window,ResizeObserver:class{observe(){}disconnect(){}}});
 const restored=[];
 let config,app,choiceGate;
 t.after(async()=>{undo?.resolve();commit?.resolve();reply.resolve();await app?.retire();f.dispose();Object.assign(globalThis,prior);});
 app=mountSceneWorkerPage({document,window,THREE,frameBox,installNavigation:installSceneNavigation,installPlacement:installWorkerPlacement,
  report:message=>errors.push(message),
  createControls(camera){
   camera.position.set(0,0,10);
   return Object.assign(new THREE.EventDispatcher(),{enabled,target:new THREE.Vector3(),update(){camera.lookAt(this.target);},dispose(){}});
  },
  createPage(options){
   config=options;
   return {read:()=>({phase:'active',ui:f.authoring.projection()}),readDrawnView:()=>drawn?{camera:options.readCamera(),
    pickScene:{generation:f.scene.generation,objects:f.scene.objects.map(({id,object})=>({id,world:object.matrixWorld.toArray()}))}}:null,retire(){},request(name,input){
    calls.push({name,...input});
    return {completion:(async()=>{
     if(choiceGate&&(name==='scene.selectItem'||name==='scene.select'))await choiceGate;
     if(admit&&input?.phase==='begin')await admit.promise;
     const output=name==='scene.editorState'?{ui:f.authoring.projection()}:f.authoring.commands[name](input,ctx);
     if(undo&&name==='scene.undo'){restored.push(output.ui.selection.activeId);await undo.promise;}
     else if(name==='scene.selectItem')await reply.promise;
     else if(pickReply&&name==='scene.pick')await pickReply.promise;
     else if(name==='scene.select')await delivered();
     else if(begin&&input?.phase==='begin')await begin.promise;
     else if(commit&&input?.phase==='commit')await commit.promise;
     else await Promise.resolve();
     config.applyUi(output.ui);
     return {output};
    })()};
   }};
  }});
 config.applyUi(f.authoring.commands['scene.select']({ids:['front']},ctx).ui);
 function send(node,type,values={}){
  const event=new Event(type,{cancelable:true});
  for(const [key,value] of Object.entries(values))Object.defineProperty(event,key,{value});
  return node.dispatchEvent(event);
 }
 const canvas=app.canvases.scene;
 const history=(shiftKey=false)=>send(window,'keydown',{key:'z',code:'KeyZ',metaKey:true,shiftKey,target:document.body});
 const key=(key,code,shiftKey=false)=>[window,document].every(node=>send(node,'keydown',{key,code,shiftKey,target:document.activeElement}));
 function click(clientX=60,clientY=120,shiftKey=false){
  for(const type of ['pointerdown','pointerup','click']){
   [window,document,viewport,canvas].every(node=>send(node,type,{button:0,target:canvas,pointerId:1,clientX,clientY,shiftKey}));
  }
 }
 send(document,'pointermove',{clientX:900,clientY:20});
 send(list.children.find(row=>row.dataset.sceneObjectId==='back'),'click');
 key('g');if(axis)key('x');
 const move=(clientX,clientY)=>send(document,'pointermove',{target:canvas,clientX,clientY});
 const resize=height=>{viewport.clientHeight=height;config.beforeFrame();};
 if(enter){send(canvas,'pointerenter');move(300,160);}
 function recover(){config.onPhase('held');config.applyUi(f.authoring.projection());config.onPhase('active');}
 const navigate=(type,values)=>send(canvas,type,{button:1,pointerId:2,clientX:400,clientY:300,...values});
 function replace(restored){
  f.scene.invalidateArrivals();
  f.scene.replaceObjects(f.scene.objects.map(row=>({...row,object:row.object.clone()})));
  if(restored)f.scene.select([restored]);
  f.authoring.clear();config.applyUi(f.authoring.projection());
 }
 const row=(id,shiftKey=false)=>{send(list.children.find(item=>item.dataset.sceneObjectId===id),'click',{shiftKey});};
 function pressRow(id){
  const target=()=>list.children.find(item=>item.dataset.sceneObjectId===id);
  const button={button:0,pointerId:3};
  send(document,'pointerdown',{...button,target:target()});
  return ()=>send(document,'pointerup',{...button,target:target()});
 }
 function focusButton(button=document.createElement('button')){
  button.focus();send(viewport,'pointerenter');
 }
 return {app,calls,errors,key,history,click,reply,restored,replace,row,pressRow,focusButton,rows:()=>list.children.length,delayChoice:until=>{choiceGate=until;},draw:()=>{drawn=true;},recover,move,resize,navigate,blur:()=>send(window,'blur'),phase:config.onPhase,
  position:(id='back')=>f.scene.find(id).object.position.toArray(),x:()=>f.meshes[0].position.x,selection:()=>f.scene.selection.ids};
}
const delivered=()=>new Promise(resolve=>setImmediate(resolve));

for(const timing of ['before','across','after']){
 test('placement owns the keypad '+timing+' the outliner reply when the pointer enters the viewport',async t=>{
  const {app,key,reply,x,errors}=interactivePage(t);
  if(timing==='after'){reply.resolve();await delivered();}
  key('5','Numpad5');
  if(timing==='across'){reply.resolve();await delivered();}
  key('3','Numpad3');key('Enter');
  reply.resolve();await delivered();
  assert.deepEqual(errors,[]);
  assert.equal(x(),53);
  assert.deepEqual(app.camera.position.toArray(),[0,0,10]);
  await app.editor.edits.undo();assert.equal(x(),0);
  key('3','Numpad3');assert.equal(app.camera.position.x,10);
 });
}

for(const exit of ['Escape','blur','rejection','disabled']){
 test('pending placement releases only its own navigation block on '+exit,async t=>{
  const {app,key,reply,errors,blur,x}=interactivePage(t,{enabled:exit!=='disabled'});
  if(exit==='rejection')reply.reject(Error('Missing row'));
  else{
   if(exit==='blur')blur();else key('Escape');
   reply.resolve();
  }
  await delivered();key('3','Numpad3');
  assert.deepEqual(errors,exit==='rejection'?['Missing row']:[]);
  assert.equal(app.controls.enabled,exit!=='disabled');
  assert.equal(app.camera.position.x,exit==='disabled'?0:10);
  assert.equal(x(),0);
 });
}

for(const confirm of ['Enter','primary']){
 test('a separate pick follows '+confirm+' confirmation even before the selection reply',async t=>{
  const {app,calls,errors,key,click,reply,x,selection}=interactivePage(t);
  key('3');
  if(confirm==='Enter')key('Enter');else click();
  const extend=confirm==='primary';
  if(extend)click(400,300,true);else click();
  app.camera.position.set(10,0,0);
  await delivered();
  const early=calls.map(c=>c.name);
  reply.resolve();await delivered();
  assert.deepEqual(early,['scene.selectItem']);
  assert.deepEqual(errors,[]);
  assert.deepEqual(calls.map(c=>c.phase??c.name),['scene.selectItem','begin','preview','commit','scene.pick']);
  const pick=calls.at(-1);
  assert.deepEqual(pick.camera.position,[0,0,10]);
  assert.deepEqual(pick.ndc,extend?{x:0,y:0}:{x:-.85,y:.6});
  assert.deepEqual(selection(),extend?['back','front']:[]);
  await app.editor.edits.undo();assert.deepEqual(selection(),['back']);assert.equal(x(),3);
  await app.editor.edits.undo();assert.deepEqual(selection(),['back']);assert.equal(x(),0);
 });
}

test('a move after a viewport choice follows that choice just like a row',async t=>{
 const {app,click,key,reply,x,selection,errors}=interactivePage(t);
 key('Escape');reply.resolve();await delivered();
 click(400,300);key('g');key('x');key('3');key('Enter');
 await delivered();
 assert.deepEqual(errors,[]);assert.deepEqual(selection(),['front']);
 assert.equal(x(),0);assert.equal(app.read().ui.objects.find(o=>o.id==='front').transform.position[0],3);
});

test('a pick and Undo waiting on a move cannot leak into a recovered worker scene',async t=>{
 const {app,key,click,calls,reply,recover}=interactivePage(t);
 key('3');key('Enter');click();
 const undo=app.editor.edits.undo();await delivered();
 recover();reply.resolve();await undo;await delivered();
 assert.deepEqual(calls.map(c=>c.name),['scene.selectItem']);
});

for(const timing of ['delayed','settled','second-live','second-canceled']){
 test('a second choice owns its own placement after confirmation: '+timing,async t=>{
  const {app,calls,errors,key,click,reply,x,selection}=interactivePage(t);
  key('3');key('Enter');
  if(timing==='settled'){reply.resolve();await delivered();}
  click(400,300);key('g');key('x');
  if(timing==='second-live'){reply.resolve();await delivered();}
  key('3','Numpad3');key(timing==='second-canceled'?'Escape':'Enter');
  reply.resolve();await delivered();
  const canceled=timing==='second-canceled';
  assert.deepEqual(errors,[]);
  assert.equal(x(),3);
  assert.deepEqual(selection(),['front']);
  assert.equal(app.read().ui.objects.find(o=>o.id==='front').transform.position[0],canceled?0:3);
  assert.deepEqual(app.camera.position.toArray(),[0,0,10]);
  assert.deepEqual(calls.filter(c=>c.phase!=='preview').map(c=>c.phase??c.name),
   ['scene.selectItem','begin','commit','scene.pick',...(canceled?[]:['begin','commit'])]);
  if(!canceled){
   await app.editor.edits.undo();
   assert.deepEqual(selection(),['front']);assert.equal(app.read().ui.objects.find(o=>o.id==='front').transform.position[0],0);
  }
  await app.editor.edits.undo();assert.deepEqual(selection(),['back']);assert.equal(x(),3);
  await app.editor.edits.undo();assert.equal(x(),0);
 });
}

for(const rejected of [false,true]){
 test('an exact selection supersedes a pick before the next placement, rejected='+rejected,async t=>{
  const {app,click,key,reply,calls,x,selection,errors}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  click(400,300);
  const selected=app.editor.select([rejected?'missing':'back']);
  key('g');key('x');key('3');key('Enter');
  if(rejected)await assert.rejects(selected,/absent scene item/);
  else assert.deepEqual((await selected).ui.selection.ids,['back']);
  await delivered();
  assert.deepEqual(errors,[]);
  assert.deepEqual(calls.filter(c=>c.phase==='begin').map(c=>c.id),rejected?[]:['back']);
  assert.equal(x(),rejected?0:3);
  assert.deepEqual(selection(),rejected?['front']:['back']);
  await app.editor.edits.undo();assert.equal(x(),0);assert.deepEqual(selection(),['back']);
 });
}

for(const settled of [true,false]){
 test('changing view after confirmation preserves a free move, settled='+settled,async t=>{
  const {app,key,reply,errors,position}=interactivePage(t,{axis:false});
  if(settled){reply.resolve();await delivered();}
  key('3');key('Enter');key('3','Numpad3');
  reply.resolve();await delivered();
  assert.deepEqual(errors,[]);
  assert.deepEqual(app.camera.position.toArray(),[10,0,0]);
  assert.deepEqual(position(),[3,0,0]);
  await app.editor.edits.undo();assert.deepEqual(position(),[0,0,0]);
 });
}

for(const resumed of [true,false]){
 test('a page hold releases a move awaiting begin, resumed before delivery='+resumed,async t=>{
  const begin=Promise.withResolvers();
  const {app,reply,calls,key,phase,x}=interactivePage(t,{begin});
  reply.resolve();await delivered();key('3');
  assert.equal(calls.at(-1).phase,'begin');assert.equal(app.controls.enabled,false);
  phase('held');const released=app.controls.enabled;
  if(resumed)phase('active');
  begin.resolve();await delivered();
  if(!resumed)phase('active');
  key('3','Numpad3');key('Enter');await delivered();
  assert.equal(released,true);
  assert.deepEqual(calls.map(c=>c.phase??c.name),['scene.selectItem','begin','cancel']);
  assert.equal(x(),0);assert.equal(app.camera.position.x,10);
  assert.equal(app.editor.edits.state().active,null);
 });
}

for(const timing of ['delayed','settling','settled','outliner']){
 test('Frame Selected follows the confirmed move and the next pick hits that object: '+timing,async t=>{
  const {app,key,reply,click,errors,x,selection}=interactivePage(t,{enter:timing!=='outliner'});
  if(timing!=='delayed'){reply.resolve();await delivered();}
  key('3');key('Enter');
  if(timing==='settled')await delivered();
  key('f','KeyF');
  reply.resolve();await delivered();
  const framed=app.controls.target.toArray();
  click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
  assert.deepEqual(errors,[]);
  assert.deepEqual(framed,[3,0,0]);
  assert.deepEqual(selection(),['back']);assert.equal(x(),5);
  await app.editor.edits.undo();assert.equal(x(),3);
 });
}

test('framing a pending choice uses its own bounds and a hold cancels an outstanding frame',async t=>{
 const {app,reply,key,recover}=interactivePage(t);
 key('Escape');key('f','KeyF');recover();
 reply.resolve();await delivered();
 assert.deepEqual(app.controls.target.toArray(),[0,0,0]);
 assert.deepEqual(app.camera.position.toArray(),[0,0,10]);
 const select=app.editor.select(['front']);
 key('.','NumpadDecimal');await select;await delivered();
 assert.deepEqual(app.controls.target.toArray(),[0,0,1]);
 const undo=app.editor.edits.undo();key('f','KeyF');
 await undo;await delivered();
 assert.deepEqual(app.controls.target.toArray(),[0,0,0]);
});

for(const height of [900,300])for(const settled of [true,false]){
 test('placement uses the view when the pointer moved, height='+height+', settled='+settled,async t=>{
  const {app,key,reply,move,resize,x,selection}=interactivePage(t,{enter:height===300});
  if(settled){reply.resolve();await delivered();}
  resize(height);
  if(height===900)move(300,710);
  move(420,height===900?710:160);key('Enter');
  resize(600);reply.resolve();await delivered();
  const expected=120*2*10*Math.tan(20*Math.PI/180)/height;
  assert.ok(Math.abs(x()-expected)<1e-10,'Expected '+expected+' on X, got '+x());
  await app.editor.edits.undo();assert.deepEqual(selection(),['back']);assert.equal(x(),0);
 });
}

for(const settled of [true,false]){
 test('a refused Duplicate does not reject an accepted exact selection, settled='+settled,async t=>{
  const {app,key,reply,click,errors,selection}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();click();await delivered();
  const ids=['front','back'],accepted=app.editor.select(ids);
  if(settled)await accepted;
  key('D','KeyD',true);key('Enter');
  assert.deepEqual((await accepted).ui.selection.ids,ids);
  await delivered();
  assert.deepEqual(selection(),ids);assert.equal(app.read().ui.objects.length,2);
  assert.deepEqual(errors,['Select one object to duplicate']);
  await app.editor.edits.undo();assert.deepEqual(selection(),[]);
 });
}

for(const timing of ['settled','delayed','outliner']){
 test('F excludes a later placement, leaving the other cube under the center pick: '+timing,async t=>{
  const {app,key,reply,errors,x,click,selection}=interactivePage(t,{enter:timing!=='outliner'});
  key('Escape');
  if(timing==='settled'){reply.resolve();await delivered();}
  key('f','KeyF');key('g');key('x');key('3');key('Enter');
  reply.resolve();await delivered();
  const framed=app.controls.target.toArray();
  click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
  assert.deepEqual(errors,[]);assert.deepEqual(framed,[0,0,0]);
  const front=()=>app.read().ui.objects.find(o=>o.id==='front').transform.position[0];
  assert.deepEqual(selection(),['front']);assert.equal(front(),2);assert.equal(x(),3);
  await app.editor.edits.undo();assert.equal(front(),0);assert.equal(x(),3);assert.deepEqual(selection(),['front']);
  await app.editor.edits.undo();assert.deepEqual(selection(),['back']);
 });
}

for(const redrawn of [false,true]){
 test('the same point picks Front until its move reveals Back, redrawn='+redrawn,async t=>{
  const {app,reply,click,key,position,selection,errors}=interactivePage(t);
  reply.resolve();await delivered();key('Escape');await delivered();
  click(400,300);await delivered();assert.deepEqual(selection(),['front']);
  key('g');key('x');key('3');key('Enter');
  if(redrawn)await delivered();
  click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
  assert.deepEqual(errors,[]);
  assert.deepEqual(selection(),[redrawn?'back':'front']);
  assert.deepEqual(position('front'),[redrawn?3:5,0,1]);assert.deepEqual(position(),[redrawn?2:0,0,0]);
  await app.editor.edits.undo();
  assert.deepEqual(position('front'),[3,0,1]);assert.deepEqual(position(),[0,0,0]);
  assert.deepEqual(selection(),[redrawn?'back':'front']);
 });
}

// The preview is visible and the worker has committed it. Hold just the
// reply, so the next inputs arrive on the previous page history.
async function afterFirstMove(t){
 const commit=Promise.withResolvers(),p=interactivePage(t,{commit});
 p.reply.resolve();await delivered();
 p.key('3');p.key('Enter');await delivered();
 assert.equal(p.calls.at(-1).phase,'commit');
 assert.equal(p.x(),3);assert.equal(p.app.editor.edits.state().undoCount,2);
 return {...p,commit};
}

for(const settled of [false,true]){
 test('center pick uses the view at release on either side of F, settled='+settled,async t=>{
  const {app,calls,errors,key,click,commit,position,selection}=await afterFirstMove(t);
  key('f','KeyF');
  if(settled){commit.resolve();await delivered();}
  const visible=captureSceneWorkerCamera(app.camera,app.controls.target);
  assert.equal(visible.target[0],settled?3:0);
  click(400,300);key('g');key('x');key('2');key('Enter');
  commit.resolve();await delivered();
  assert.deepEqual(errors,[]);
  assert.deepEqual(calls.find(c=>c.name==='scene.pick').camera,visible);
  assert.deepEqual(app.controls.target.toArray(),[3,0,0]);
  assert.deepEqual(selection(),[settled?'back':'front']);
  assert.deepEqual(position(),[settled?5:3,0,0]);
  assert.deepEqual(position('front'),[settled?0:2,0,1]);
  await app.editor.edits.undo();
  assert.deepEqual(position(),[3,0,0]);assert.deepEqual(position('front'),[0,0,1]);
  assert.deepEqual(selection(),[settled?'back':'front']);
 });
}

for(const enter of ['early','late']){
 test('Undo between F and the next move supplies the starting pose, Enter '+enter,async t=>{
  const {app,calls,key,history,errors,commit,x,selection}=await afterFirstMove(t);
  key('f','KeyF');history();key('g');key('x');key('2');
  if(enter==='early')key('Enter');
  commit.resolve();await delivered();
  if(enter==='late'){key('Enter');await delivered();}
  assert.deepEqual(errors,[]);
  assert.deepEqual(calls.slice(calls.findIndex(c=>c.phase==='commit')+1).filter(c=>c.phase!=='preview').map(c=>c.phase??c.name),
   ['scene.undo','begin','commit']);
  assert.deepEqual(app.controls.target.toArray(),[3,0,0]);
  assert.deepEqual(selection(),['back']);assert.equal(x(),2);
  assert.equal(app.editor.edits.state().redoCount,0);
  await app.editor.edits.redo();assert.equal(x(),2);
  await app.editor.edits.undo();assert.equal(x(),0);
  await app.editor.edits.redo();assert.equal(x(),2);
 });
}

for(const settle of [false,true]){
 test('two Undo steps can return to the rejected ID and start a fresh move, settled='+settle,async t=>{
  const undo=Promise.withResolvers();
  const {app,key,history,reply,selection,position,restored,errors}=interactivePage(t,{undo});
  key('Escape');reply.resolve();await delivered();
  await app.editor.select(['front']);await assert.rejects(app.editor.select(['missing']),/absent scene item/);
  history();await delivered();
  assert.deepEqual(selection(),['back']);
  if(settle){undo.resolve();await delivered();}
  history();if(settle)await delivered();
  key('f','KeyF');key('g');key('x');key('2');key('Enter');
  undo.resolve();await delivered();
  assert.deepEqual(restored,['back','front']);assert.deepEqual(errors,[]);
  assert.deepEqual(position('front'),[2,0,1]);assert.deepEqual(position(),[0,0,0]);
  assert.deepEqual(app.controls.target.toArray(),[0,0,1]);assert.deepEqual(selection(),['front']);
  assert.equal(app.editor.edits.state().undoCount,2);assert.equal(app.editor.edits.state().redoCount,0);
  await app.editor.edits.undo();assert.deepEqual(position('front'),[0,0,1]);assert.deepEqual(selection(),['front']);
 });

 test('an empty Shift-click preserves both refusal and valid re-selection, settled='+settle,async t=>{
  const {app,commit,click,history,key,selection,position}=await afterFirstMove(t);
  const rejected=assert.rejects(app.editor.select(['missing']),/absent scene item/);
  if(settle){commit.resolve();await rejected;}
  history(true);click(60,120,true);
  if(settle)await delivered();
  key('f','KeyF');key('g');key('x');key('2');key('Enter');
  commit.resolve();await rejected;await delivered();
  assert.deepEqual(selection(),['back']);assert.deepEqual(position(),[3,0,0]);
  assert.equal(app.editor.edits.state().undoCount,3);
  await app.editor.select(['back']);click(60,120,true);
  key('g');key('x');key('2');key('Enter');await delivered();
  assert.deepEqual(position(),[5,0,0]);assert.equal(app.editor.edits.state().undoCount,4);
  await app.editor.edits.undo();assert.deepEqual(position(),[3,0,0]);
 });
}

test('a click before any confirmed draw cannot redirect the following move to the previous selection',async t=>{
 const {reply,key,click,position,selection,app,draw}=interactivePage(t,{drawn:false});
 key('Escape');reply.resolve();await delivered();
 click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
 assert.deepEqual(position(),[0,0,0]);assert.equal(app.editor.edits.state().undoCount,2);
 draw();click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
 assert.deepEqual(selection(),['front']);assert.deepEqual(position('front'),[2,0,1]);
});

for(const replacement of [false,true]){
 test('empty Redo cannot validate a rejected selection, replacement='+replacement,async t=>{
  const {app,calls,key,history,errors,commit,position,selection}=await afterFirstMove(t);
  const failed=app.editor.select(['missing']);
  history(true);
  const accepted=replacement?app.editor.select(['front']):null;
  key('f','KeyF');key('g');key('x');key('2');key('Enter');
  commit.resolve();
  await assert.rejects(failed,/absent scene item/);await accepted;await delivered();
  assert.deepEqual(errors,[]);
  assert.equal(calls.filter(c=>c.name==='scene.redo').length,1);
  assert.deepEqual(calls.filter(c=>c.phase==='begin').map(c=>c.id),replacement?['back','front']:['back']);
  assert.deepEqual(selection(),[replacement?'front':'back']);
  assert.deepEqual(position(),[3,0,0]);assert.deepEqual(position('front'),[replacement?2:0,0,1]);
  assert.equal(app.editor.edits.state().undoCount,replacement?5:3);
  await app.editor.edits.undo();
  assert.deepEqual(position(),[replacement?3:0,0,0]);assert.deepEqual(position('front'),[0,0,1]);
 });
}

for(const frame of [false,true]){
 test('Undo restoring another selection supersedes a failed choice, frame='+frame,async t=>{
  const {app,reply,key,position,selection,errors}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  const failed=app.editor.select(['missing']),undo=app.editor.edits.undo();
  if(frame)key('f','KeyF');
  key('g');key('x');key('2');key('Enter');
  await assert.rejects(failed,/absent scene item/);await undo;await delivered();
  assert.deepEqual(errors,[]);assert.deepEqual(selection(),['front']);
  assert.deepEqual(position('front'),[2,0,1]);assert.deepEqual(position(),[0,0,0]);
  if(frame)assert.deepEqual(app.controls.target.toArray(),[0,0,1]);
 });
}

for(const settle of [false,true]){
 test('a rejected choice stays rejected across empty Redo until a real choice, settled='+settle,async t=>{
  const {app,reply,key,history,calls,position,selection}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  const failed=app.editor.select(['missing']);
  if(settle)await assert.rejects(failed,/absent scene item/);
  history(true);
  if(settle)await delivered();
  key('f','KeyF');key('g');key('x');key('2');key('Enter');
  if(!settle)await assert.rejects(failed,/absent scene item/);
  await delivered();
  assert.deepEqual(selection(),['back']);assert.equal(app.editor.edits.state().undoCount,2);
  assert.deepEqual(position(),[0,0,0]);
  assert.ok(!calls.some(c=>c.phase==='begin'));
  const accepted=app.editor.select(['back']);
  key('g');key('x');key('2');key('Enter');
  await accepted;await delivered();
  assert.deepEqual(position(),[2,0,0]);assert.equal(app.editor.edits.state().undoCount,3);
 });
}

test('Undo of a choice supplies the restored object to an immediate move',async t=>{
 const {app,reply,key,history,position,selection,errors}=interactivePage(t);
 key('Escape');reply.resolve();await delivered();
 history();key('g');key('x');key('2');key('Enter');await delivered();
 assert.deepEqual(errors,[]);
 assert.deepEqual(selection(),['front']);assert.deepEqual(position('front'),[2,0,1]);
 assert.deepEqual(position(),[0,0,0]);assert.equal(app.editor.edits.state().redoCount,0);
 await app.editor.edits.undo();assert.deepEqual(position('front'),[0,0,1]);
});

for(const timing of ['settled','delayed','immediate']){
 test('zoom follows F while the next pick uses the visible camera: '+timing,async t=>{
  const {app,key,reply,click,errors,x,selection,calls}=interactivePage(t);
  key('3');key('Enter');
  if(timing==='settled'){reply.resolve();await delivered();}
  key('f','KeyF');
  for(let i=0;i<3;i++)key('+','NumpadAdd');
  if(timing!=='immediate'){reply.resolve();await delivered();}
  const visible=captureSceneWorkerCamera(app.camera,app.controls.target);
  click(630,300);key('g');key('x');key('2');key('Enter');
  reply.resolve();await delivered();
  assert.deepEqual(errors,[]);
  assert.deepEqual(app.controls.target.toArray(),[3,0,0]);
  // Before the first move is drawn this point is empty. The same point
  // hits Back once the move, framing and zoom have reached the canvas.
  assert.deepEqual(selection(),timing==='immediate'?[]:['back']);assert.equal(x(),timing==='immediate'?3:5);
  assert.deepEqual(calls.find(c=>c.name==='scene.pick').camera,visible);
  assert.ok(Math.abs(app.camera.position.z-Math.sqrt(3)/2/Math.sin(20*Math.PI/180)*1.12/1.2**3)<1e-10);
  await app.editor.edits.undo();assert.equal(x(),3);
 });
}

for(const input of ['wheel','pan','cancel','axis','held']){
 test('navigation after a pending frame uses the framed view: '+input,async t=>{
  const {app,key,reply,navigate,recover}=interactivePage(t);
  key('3');key('Enter');key('f','KeyF');
  if(input==='wheel')navigate('wheel',{ctrlKey:true,deltaY:-200});
  else if(input==='axis'||input==='held')key('3','Numpad3');
  else{
   navigate('pointerdown',{shiftKey:true});
   navigate('pointermove',{shiftKey:true,clientX:520});
   if(input==='cancel')key('Escape');
   else navigate('pointerup',{clientX:520});
  }
  if(input==='held')recover();
  reply.resolve();await delivered();
  const distance=Math.sqrt(3)/2/Math.sin(20*Math.PI/180)*1.12;
  const dx=120*2*distance*Math.tan(20*Math.PI/180)/600;
  const target=input==='held'?0:input==='pan'?3-dx:3;
  const camera=input==='axis'?[3+distance,0,0]:[target,0,input==='held'?10:input==='wheel'?distance*Math.exp(-.3):distance];
  assert.ok(app.controls.target.distanceTo(new THREE.Vector3(target,0,0))<1e-10,app.controls.target.toArray().join(','));
  assert.ok(app.camera.position.distanceTo(new THREE.Vector3(...camera))<1e-10,app.camera.position.toArray().join(','));
 });
}

test('the click uses its release view and a later G uses the intervening navigation',async t=>{
 const {app,key,reply,x,click,selection,position}=interactivePage(t);
 key('3');key('Enter');key('f','KeyF');
 click(400,300);key('3','Numpad3');key('g');key('2');key('Enter');key('1','Numpad1');
 reply.resolve();await delivered();
 assert.deepEqual(selection(),['front']);
 assert.equal(x(),3);
 assert.ok(Math.abs(position('front')[2]+1)<1e-10,position('front').join(','));
 assert.ok(app.camera.position.z>0);
 await app.editor.edits.undo();assert.deepEqual(position('front'),[0,0,1]);
});

for(const timing of ['settled','delayed','settling']){
 test('a frame between two confirmed moves preserves both on the same object: '+timing,async t=>{
  const {app,key,reply,x,selection,errors}=interactivePage(t);
  if(timing!=='delayed'){reply.resolve();await delivered();}
  key('3');key('Enter');
  if(timing==='settled')await delivered();
  key('f','KeyF');key('g');key('x');key('2');key('Enter');reply.resolve();await delivered();
  assert.deepEqual(errors,[]);assert.deepEqual(app.controls.target.toArray(),[3,0,0]);assert.equal(x(),5);assert.deepEqual(selection(),['back']);
  await app.editor.edits.undo();assert.equal(x(),3);await app.editor.edits.undo();assert.equal(x(),0);
 });
}

for(const frame of [false,true]){
 test('an overlapping shortcut cannot move the previous selection on rejection, frame='+frame,async t=>{
  const {app,calls,key,reply,errors,selection}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  const failed=app.editor.select(['missing']);
  key('g');key('x');key('3');key('Enter');
  if(frame)key('f','KeyF');
  key('g');key('x');key('2');key('Enter');
  await assert.rejects(failed,/absent scene item/);await delivered();
  assert.deepEqual(errors,[]);assert.deepEqual(selection(),['back']);
  assert.deepEqual(calls.map(c=>c.name),['scene.selectItem','scene.select']);
 });
}

for(const delayed of [false,true]){
 test('framing and picking before a resize keep their input projection, delayed='+delayed,async t=>{
  const {app,key,reply,click,resize,calls,selection}=interactivePage(t);
  key('3');key('Enter');
  if(!delayed){reply.resolve();await delivered();}
  key('f','KeyF');click(530,300);
  resize(1200);reply.resolve();await delivered();
  const pick=calls.find(c=>c.name==='scene.pick');
  assert.equal(pick.camera.aspect,800/600);
  assert.equal(app.camera.aspect,800/1200);
  const distance=Math.sqrt(3)/2/Math.sin(20*Math.PI/180)*1.12;
  assert.ok(Math.abs(app.camera.position.z-distance)<1e-10);
  assert.equal(pick.camera.target[0],delayed?0:3);
  assert.deepEqual(selection(),delayed?[]:['back']);
 });
}

for(const redo of [false,true])for(const settle of [false,true]){
 test('history restores a single target without changing the active ID, redo='+redo+', settled='+settle,async t=>{
  const {app,reply,key,history,selection,position,errors}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  await app.editor.select(['front']);await app.editor.select(['back','front']);
  if(redo){await app.editor.select(['front']);await app.editor.edits.undo();}
  assert.deepEqual(selection(),['back','front']);
  await assert.rejects(app.editor.select(['missing']),/absent scene item/);
  history(redo);
  if(settle)await delivered();
  key('g');key('x');key('2');key('Enter');await delivered();
  assert.deepEqual(selection(),['front']);assert.deepEqual(position('front'),[2,0,1]);
  assert.deepEqual(position(),[0,0,0]);assert.deepEqual(errors,[]);
  assert.equal(app.editor.edits.state().redoCount,0);
  await app.editor.edits.undo();assert.deepEqual(selection(),['front']);assert.deepEqual(position('front'),[0,0,1]);
 });
}

for(const exact of [false,true]){
 test('capture the document before waiting for a history reply, exact='+exact,async t=>{
  const undo=Promise.withResolvers(),{app,history,key,reply,replace,row,selection}=interactivePage(t,{undo});
  key('Escape');reply.resolve();await delivered();
  history();await delivered();
  assert.deepEqual(selection(),['front']);
  const pending=exact?app.editor.select(['back']):row('back');
  replace();undo.resolve();
  if(exact)await assert.rejects(pending,/scene was replaced/);
  await delivered();
  assert.deepEqual(selection(),['front']);
 });
}

for(const pending of [false,true]){
 test('an automatic selection on load cannot replace a failed or stale choice, pending='+pending,async t=>{
  const {app,key,reply,position,selection,replace}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  const chosen=pending?app.editor.select(['front']):assert.rejects(app.editor.select(['missing']),/absent scene item/);
  if(!pending)await chosen;
  replace('front');await chosen;await delivered();
  const move=async()=>{key('g');key('x');key('2');key('Enter');await delivered();};
  await move();
  assert.deepEqual(selection(),['front']);assert.equal(position('front')[0],0);
  assert.equal(app.editor.edits.state().undoCount,0);
  await app.editor.select(['front']);await move();
  assert.equal(position('front')[0],2);
  await app.editor.edits.undo();assert.equal(position('front')[0],0);
 });
}

test('a grid control keeps the hovered worker viewport from starting placement',async t=>{
 const {app,key,reply,position,replace,pressRow,focusButton,calls}=interactivePage(t);
 key('Escape');reply.resolve();await delivered();
 const release=pressRow('front');replace();release();await delivered();
 const host=document.createElement('div');
 const owner={flame:{read:()=>({active:true})},page:{request:()=>({completion:Promise.resolve({output:{generation:1,controls:{}}})})}};
 const grid=mountWorkerGridEditor({document,host,owner,report:assert.fail});
 t.after(()=>grid.dispose());
 const find=(node,match)=>match(node)?node:node.children.map(child=>find(child,match)).find(Boolean);
 await find(host,node=>node.id==='grid-tuning-open').onclick();
 const panel=find(document.body,node=>node.id==='grid-tuning-editor');
 assert.equal(panel.hidden,false);
 const fine=find(panel,node=>node.className==='grid-region'&&node.textContent==='Fine');
 focusButton(fine);fine.onclick();
 const move=async()=>{key('g');key('x');key('2');key('Enter');await delivered();};
 const poses=()=>[position()[0],position('front')[0],app.editor.edits.state().undoCount];
 const before=calls.length;
 await move();assert.deepEqual(poses(),[0,0,0]);
 assert.ok(!calls.slice(before).some(c=>c.name==='scene.placement'));
 await app.editor.select(['back']);
 await move();assert.deepEqual(poses(),[0,0,0]);
 focusButton(document.createElement('input'));await move();assert.deepEqual(poses(),[0,0,0]);
 focusButton();await move();assert.deepEqual(poses(),[2,0,1]);
 await app.editor.edits.undo();assert.deepEqual(poses(),[0,0,0]);
});

test('a hovered viewport respects a refused row and a new choice with a button focused',async t=>{
 const {app,key,reply,position,replace,pressRow,focusButton}=interactivePage(t);
 key('Escape');reply.resolve();await delivered();
 const release=pressRow('front');replace();release();await delivered();
 focusButton();
 const move=async()=>{key('g');key('x');key('2');key('Enter');await delivered();};
 await move();assert.equal(position()[0],0);assert.equal(app.editor.edits.state().undoCount,0);
 const selected=app.editor.select(['back']);
 await move();await selected;await delivered();
 assert.equal(position()[0],2);
 await app.editor.edits.undo();assert.equal(position()[0],0);
});

for(const keyName of ['Delete','Backspace','toolbar','duplicate','remove','group']){
 test('a refused choice protects its dependent '+keyName+' before and after delivery',async t=>{
  const {app,key,reply,row,delayChoice,replace,calls,selection}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  const gate=Promise.withResolvers();delayChoice(gate.promise);
  row('front');replace();
  function attempt(){
   if(keyName==='toolbar')return window.kaminosSelection.duplicate({interactive:true});
   if(keyName==='duplicate')return app.editor.duplicate({id:'front'}).catch(e=>e.message);
   if(keyName==='remove')return app.editor.remove({id:'front'}).catch(e=>e.message);
   if(keyName==='group')return app.editor.group().catch(e=>e.message);
   key(keyName);
  }
  const pending=attempt();gate.resolve();await pending;await delivered();
  await attempt();await delivered();
  assert.deepEqual(calls.filter(c=>['scene.remove','scene.duplicate','scene.group'].includes(c.name)),[]);
  assert.deepEqual(selection(),['back']);assert.equal(app.editor.edits.state().undoCount,0);
 });
}

for(const reload of [false,true]){
 test('interrupted row release retains the pressed document, reload='+reload,async t=>{
  const {app,key,reply,pressRow,replace,selection,position}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  const release=pressRow('front');
  if(reload)replace();else await app.editor.select(['back']);
  release();
  key('g');key('x');key('2');key('Enter');await delivered();
  assert.deepEqual(selection(),[reload?'back':'front']);
  assert.equal(position('front')[0],reload?0:2);
  assert.equal(position()[0],0);
 });
}

test('ordinary resume restores mounted rows and a usable choice before any editor reply',async t=>{
 const {app,key,reply,phase,click,position,rows,selection}=interactivePage(t);
 key('Escape');reply.resolve();await delivered();
 const before=app.read().ui.sceneGeneration,count=rows();
 phase('held');assert.equal(rows(),0);phase('active');
 assert.equal(app.read().ui?.sceneGeneration,before);assert.equal(rows(),count);
 click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
 assert.deepEqual(selection(),['front']);assert.equal(position('front')[0],2);
 await app.editor.edits.undo();assert.equal(position('front')[0],0);
});

test('exact selection without a mounted document cannot edit a replacement',async t=>{
 const {app,key,reply,phase,selection}=interactivePage(t);
 key('Escape');reply.resolve();await delivered();phase('held');
 await assert.rejects(app.editor.select(['front']),/scene|document/i);
 assert.deepEqual(selection(),['back']);
});

for(const choice of ['row','shift row','exact'])for(const duplicate of [false,true]){
 test('a delayed '+choice+' cannot select or start '+(duplicate?'Duplicate':'Move')+' in a replacement',async t=>{
  const {key,reply,row,selection,position,delayChoice,replace,app,calls,errors}=interactivePage(t);
  key('Escape');reply.resolve();await delivered();
  assert.deepEqual(selection(),['back']);
  const gate=Promise.withResolvers();
  delayChoice(gate.promise);
  const exact=choice==='exact'?app.editor.select(['front']):row('front',choice==='shift row');
  replace(); // the load reply arrives before the pending selection
  key(duplicate?'d':'g',undefined,duplicate);key('x');key('2');key('Enter');
  gate.resolve();
  if(exact)await assert.rejects(exact,/scene was replaced/);
  await delivered();
  assert.deepEqual(selection(),['back']);assert.equal(app.editor.edits.state().undoCount,0);
  assert.equal(calls.some(c=>c.phase==='begin'||c.name==='scene.duplicate'),false);
  assert.equal(position('front')[0],0);
  if(!exact)assert.ok(errors.some(message=>message.includes('scene was replaced')));
  row('front');key('g');key('x');key('2');key('Enter');await delivered();
  assert.equal(position('front')[0],2);await app.editor.edits.undo();assert.equal(position('front')[0],0);
  await app.editor.edits.undo();assert.deepEqual(selection(),['back']);
 });
}

for(const pending of [false,true])for(const reload of [false,true]){
 test('a placement belongs to the document at input, pending pick='+pending+', replaced='+reload,async t=>{
  const pickReply=Promise.withResolvers(),admit=Promise.withResolvers();
  const {key,click,position,app,reply,replace,selection}=interactivePage(t,{pickReply,admit});
  key('Escape');reply.resolve();await delivered();
  click(400,300);
  if(!pending){pickReply.resolve();await delivered();}
  key('g');key('x');key('2');key('Enter');
  if(reload)replace();
  pickReply.resolve();admit.resolve();await delivered();
  assert.deepEqual(selection(),['front']);
  assert.equal(position('front')[0],reload?0:2);
  if(reload){
   assert.equal(app.editor.edits.state().undoCount,0);
   click(400,300);key('g');key('x');key('2');key('Enter');await delivered();
   assert.equal(position('front')[0],2);
  }
  await app.editor.edits.undo();assert.equal(position('front')[0],0);
 });
}

test('a later additive miss cannot resurrect a refusal retired by two queued Undo steps',async t=>{
 const undo=Promise.withResolvers(),{app,reply,key,click,history,position}=interactivePage(t,{undo});
 key('Escape');reply.resolve();await delivered();
 await app.editor.select(['front']);await assert.rejects(app.editor.select(['missing']),/absent scene item/);
 history();history();click(60,120,true);key('g');key('x');key('2');key('Enter');
 undo.resolve();await delivered();
 assert.deepEqual(position('front'),[2,0,1]);assert.deepEqual(position(),[0,0,0]);
});

test('a stale click cannot pass through a removed foreground object or hit a new one',()=>{
 const f=fixture();
 try{
  const objects=f.scene.objects.map(({id,object})=>({id,world:object.matrixWorld.toArray()}));
  assert.equal(pick(f,{pickScene:{generation:f.scene.generation,objects:[objects[0]]}}).pickedId,'back');
  f.hidden.add('front');
  assert.throws(()=>pick(f,{pickScene:{generation:f.scene.generation,objects}}),/no longer available/);
  assert.deepEqual(f.scene.selection.ids,['back']);
 }finally{f.dispose();}
});

test('a delayed pick uses the drawn world transform without editing the live hierarchy',()=>{
 const f=fixture();
 try{
  const root=f.scene.find('front').object,parent=new THREE.Group();parent.add(root);
  const objects=f.scene.objects.map(({id,object})=>({id,world:object.matrixWorld.toArray()}));
  parent.position.x=3;parent.scale.set(2,1,1);parent.updateMatrixWorld(true);
  const live=root.matrixWorld.clone(),pickScene={generation:f.scene.generation,objects};
  assert.equal(pick(f,{pickScene}).pickedId,'front');
  assert.deepEqual(root.matrixWorld,live);assert.equal(parent.position.x,3);
  assert.equal(pick(f).pickedId,'back');
  root.raycast=()=>{throw Error('query failed');};
  assert.throws(()=>pick(f,{pickScene}),/query failed/);assert.deepEqual(root.matrixWorld,live);
  assert.deepEqual(f.scene.selection.ids,['back']);
 }finally{f.dispose();}
});
function pick(f,patch={}){assert.equal(typeof f.authoring.commands['scene.pick'],'function','worker must pick actual registered geometry inside foreground admission');return f.authoring.commands['scene.pick']({...f.input,...patch},ctx);}
test('foreground picking selects the nearest actual visible root and updates canonical selection',()=>{
 const f=fixture();try{assert.deepEqual(pick(f).ui.selection,{ids:['front'],activeId:'front'});f.hidden.add('front');assert.deepEqual(pick(f).ui.selection,{ids:['back'],activeId:'back'});f.hidden.clear();f.scene.find('front').object.visible=false;assert.equal(pick(f).ui.selection.activeId,'back');}finally{f.dispose();}
});
test('picking uses the click camera without changing the live render camera and Shift uses current selection',()=>{
 const f=fixture();try{pick(f);f.hidden.add('front');assert.deepEqual(pick(f,{extend:true}).ui.selection.ids,['front','back']);assert.deepEqual(pick(f,{extend:true}).ui.selection.ids,['front']);
  const click=f.camera.clone();click.position.x=4;click.lookAt(4,0,0);click.updateMatrixWorld(true);const prior=f.camera.matrixWorld.clone();assert.deepEqual(pick(f,{camera:captureSceneWorkerCamera(click,new THREE.Vector3(4,0,0))}).ui.selection.ids,[]);assert.deepEqual(f.camera.matrixWorld.elements,prior.elements);
 }finally{f.dispose();}
});
test('the displayed LOD maps back to its actual authored owner',()=>{
 const f=fixture();try{const displayed=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial());f.meshes.push(displayed);displayed.updateMatrixWorld(true);f.ordinary.beautyLods={interactiveRoots:()=>[displayed],interactiveOwner:()=>f.scene.find('back').object};assert.equal(pick(f).ui.selection.activeId,'back');}finally{f.dispose();}
});
test('unsupported presented-surface picking refuses before submitting or changing selection',()=>{
 const f=fixture();let calls=0;const unregister=registerPresentedSurface(f.meshes[0],{mesh:f.meshes[0],pick(){calls++;return Promise.resolve(null);}});
 try{assert.equal(typeof f.authoring.commands['scene.pick'],'function');assert.throws(()=>pick(f),/presented.surface.*picking|asynchronous.*picking/i);assert.equal(calls,0);assert.deepEqual(f.scene.selection.ids,[]);}finally{unregister();f.dispose();}
});
test('invalid click geometry or stale admission cannot alter selection',()=>{
 const f=fixture();try{assert.equal(typeof f.authoring.commands['scene.pick'],'function');for(const patch of [{ndc:{x:NaN,y:0}},{ndc:{x:2,y:0}},{viewport:{width:0,height:100}}])assert.throws(()=>pick(f,patch));assert.throws(()=>f.authoring.commands['scene.pick'](f.input,{assertCurrent(){throw Error('stale click');}}),/stale click/);assert.deepEqual(f.scene.selection.ids,[]);}finally{f.dispose();}
});


test('missing camera is rejected explicitly before changing selection',()=>{
 const f=fixture();try{pick(f);for(const camera of [null,undefined])assert.throws(()=>pick(f,{camera}),/^Error: Scene worker requires its perspective camera snapshot$/);assert.deepEqual(f.scene.selection.ids,['front']);}finally{f.dispose();}
});
test('viewport and ordinary selection preserve authored assembly boundaries and Shift toggling',()=>{
 const f=fixture();try{
  f.scene.setGroups([{id:'burner',objectIds:['front'],assembly:{kind:'burner',roles:{front:'body'}}}]);
  assert.deepEqual(pick(f).ui.selection,{ids:['@group:burner'],activeId:'@group:burner'});
  assert.deepEqual(pick(f,{extend:true}).ui.selection.ids,[]);
  assert.deepEqual(f.authoring.commands['scene.select']({ids:['front'],activeId:'front'},ctx).ui.selection.ids,['@group:burner']);
  f.hidden.add('front');assert.deepEqual(pick(f,{extend:true}).ui.selection.ids,['@group:burner','back']);
 }finally{f.dispose();}
});

test('the worker selects the visible fire bounds by an edge while preserving geometry and empty space',()=>{
 const guide={id:'flame-field',visible:true,min:[-1,-1,-1],max:[1,2,1],width:1,opacity:.82};
 let visible=true;const f=fixture(()=>({...guide,visible}));
 try{
  const {x,y}=new THREE.Vector3(1,1,1).project(f.camera),edge={ndc:{x,y}};
  assert.equal(pick(f,edge).pickedId,'flame-field');
  assert.equal(pick(f,{...edge,extend:true}).ui.selection.activeId,null);
  assert.equal(pick(f).pickedId,'front');
  f.hidden.add('front');f.hidden.add('back');assert.equal(pick(f).pickedId,null);
  visible=false;assert.equal(pick(f,edge).pickedId,null);
 }finally{f.dispose();}
});

test('viewport selection, Shift and clearing share history with explicit selection',()=>{
 const f=fixture(),cmd=(key,args={})=>f.authoring.commands['scene.'+key](args,ctx).ui;
 try{
  const field=cmd('select',{ids:['flame-field']});
  const mixed=pick(f,{extend:true}).ui;
  assert.deepEqual(mixed.selection,{ids:['flame-field','front'],activeId:'front'});
  assert.equal(mixed.history.undoCount,2);
  assert.deepEqual(cmd('undo').selection,field.selection);
  assert.deepEqual(cmd('redo').selection,mixed.selection);
  f.hidden.add('front');f.hidden.add('back');
  assert.deepEqual(pick(f,{extend:true}).ui.history,mixed.history);
  const empty=pick(f).ui;
  assert.deepEqual(empty.selection.ids,[]);
  assert.equal(empty.history.undoCount,3);
  assert.deepEqual(cmd('undo').selection,mixed.selection);
  const next=cmd('select',{ids:mixed.selection.ids,activeId:'flame-field'});
  assert.equal(next.history.redoCount,0,'changing just the active target is an edit');
  assert.equal(cmd('undo').selection.activeId,'front');
  assert.equal(cmd('redo').selection.activeId,'flame-field');
 }finally{f.dispose();}
});

test('a viewport pick can interrupt a move before the page acknowledges cancellation',()=>{
 const f=fixture(),cmd=(key,input)=>f.authoring.commands['scene.'+key](input,ctx);
 try{
  const id='back',before={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};
  cmd('select',{ids:[id]});
  const {token}=cmd('placement',{phase:'begin',id,before});
  cmd('placement',{phase:'preview',id,token,pose:{...before,position:[4,0,0]}});
  assert.equal(pick(f).ui.selection.activeId,'front');
  const canceled=cmd('placement',{phase:'cancel',id,token}).ui;
  assert.equal(f.scene.find(id).object.position.x,0);
  assert.equal(canceled.selection.activeId,'front');
  assert.equal(canceled.history.undoCount,2);
  assert.equal(cmd('undo').ui.selection.activeId,id);
  assert.equal(cmd('redo').ui.selection.activeId,'front');
 }finally{f.dispose();}
});
