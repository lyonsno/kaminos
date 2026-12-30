import test from 'node:test';
import {bindSceneHierarchyRows} from '../src/scene-hierarchy-interaction.mjs';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createWorkingScene} from '../src/working-scene.mjs';
import {createLightingPreparation} from '../src/scene-lighting-compile.mjs';
import {createSceneMembershipOperations,membershipEditTargetId} from '../src/scene-membership-operations.mjs';
import assert from 'node:assert/strict';
import {PerspectiveCamera,OrthographicCamera,EventDispatcher} from '../lib/three.core.js';
import {installScenePlacementTools} from '../src/scene-placement-tools.mjs';
import * as placementTools from '../src/scene-placement-tools.mjs';
import {checkedPose} from '../src/scene-edit-session.mjs';
import * as THREE from '../lib/three.core.js';
import {createLiveActorRoot} from '../experiments/creature-motion/live-actor-root.mjs';
import {registerSceneObjectPoseHistory} from '../src/scene-object-pose-history.mjs';
import {applySceneObjectTransformState,sceneObjectTransformState} from '../src/scene-object-state.mjs';
import {checkedGroupEdit,moveGroupMembers} from '../src/scene-group.mjs';
import {createSelectionTransformTarget} from '../src/scene-selection.mjs';

class Element extends EventTarget {
 constructor(){super();this.style={};this.dataset={};this.captures=new Set();this.clientWidth=800;this.clientHeight=600;}
 setAttribute(){} append(...children){this.children??=[];this.children.push(...children);} contains(){return true;} closest(){return null;}
 getBoundingClientRect(){return this.rect||{left:0,top:0,right:800,bottom:600,width:800,height:600};}
 setPointerCapture(id){this.captures.add(id);} hasPointerCapture(id){return this.captures.has(id);} releasePointerCapture(id){this.captures.delete(id);}
}
function emit(target,type,values={}){const event=new Event(type,{cancelable:true});for(const [key,value] of Object.entries(values))Object.defineProperty(event,key,{configurable:true,value});target.dispatchEvent(event);return event;}
function fixture({resolveObject,readPose,field='position.x',admission,workerProjection=false,overlaysVisible=()=>true,selected=()=> 'kiln',localOrientation=()=>[0,0,0],transformSettings=()=>({orientation:"world",explicit:true}),viewHeld=()=>null}={}){
 const document=new Element(),window=new Element(),viewport=new Element(),input=new Element(),grip=new Element(),status=new Element(),historyControl=new Element(),numberControl=new Element(),historyScope=new Element();
 historyControl.tagName='INPUT';historyControl.type='range';numberControl.tagName='INPUT';numberControl.type='number';numberControl.closest=()=>numberControl;historyScope.contains=target=>target===historyControl||target===numberControl;
 document.body=new Element();document.activeElement=new Element();
 status.rect={left:16,top:520,right:290,bottom:549,width:274,height:29};document.getElementById=id=>id==='info-bar'?status:null;
 input.dataset.transformField=field;input.value='0';Object.defineProperty(input,'valueAsNumber',{get:()=>Number(input.value)});input.parentElement={querySelector:()=>grip};input.blur=()=>{};
 document.createElement=()=>new Element();document.createElementNS=()=>new Element();document.querySelectorAll=()=>[input];
 Object.assign(globalThis,{document,window,ResizeObserver:class{observe(){}}});
 const camera=new PerspectiveCamera(45,4/3,.1,100);camera.position.z=10;
 const controls=new EventDispatcher();controls.enabled=true;
 const gizmo=new EventDispatcher(),helper={visible:true};Object.assign(gizmo,{enabled:true,dragging:false,getHelper:()=>helper,pointerUp(){this.dragging=false;this.axis=null;this.dispatchEvent({type:'mouseUp'});}});
 let pose={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},allowed=true,busy=false;
 const sceneObject={userData:{kaminosSceneObject:{label:'kiln'}},updateWorldMatrix(){}};
 let frames=0;
 const tools=installScenePlacementTools({viewport,camera,controls,gizmo,selected,overlaysVisible,read:()=>readPose?.()??structuredClone(pose),write:(_,p)=>pose=structuredClone(p),object:resolveObject??(()=>workerProjection?null:sceneObject),refresh(){},localOrientation,transformSettings,allowed:()=>allowed,busy:admission??(()=>busy),viewHeld,frameSelected:()=>frames++,historyScopes:[historyScope]});
 return {tools,input,grip,document,window,viewport,status,controls,gizmo,helper,historyControl,numberControl,historyScope,get frames(){return frames;},get pose(){return pose;},set allowed(v){allowed=v;},set busy(v){busy=v;},
   set position(value){pose.position=[...value];tools.draw();},
   get hud(){return viewport.children.find(child=>child.id==='scene-edit-hud');},get overlay(){return viewport.children.find(child=>child.id==='scene-edit-overlay');},
   beginDrag(){emit(viewport,'pointerdown',{pointerId:7,button:0});viewport.setPointerCapture(7);gizmo.dragging=true;controls.enabled=false;gizmo.dispatchEvent({type:'mouseDown'});pose.position[0]=2;},
   lateMove(){if(gizmo.dragging)pose.position[0]=9;gizmo.pointerUp();}};
}
test('sidebar history scope permits undo without enabling viewport transform shortcuts',()=>{
 const f=fixture(),historyScope=new Element();let pose={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},frames=0;
 f.viewport.contains=()=>false;
 const scoped=installScenePlacementTools({viewport:f.viewport,historyScope,camera:new PerspectiveCamera(45,4/3,.1,100),controls:f.controls,gizmo:f.gizmo,
  selected:()=> 'kiln',read:()=>structuredClone(pose),write:(_,next)=>pose=structuredClone(next),object:()=>({userData:{kaminosSceneObject:{label:'kiln'}},updateWorldMatrix(){}}),refresh(){},frameSelected:()=>frames++});
 scoped.edits.apply('kiln',{position:[2,0,0]});
 emit(historyScope,'pointerdown',{button:0,pointerId:1});
 emit(f.document,'keydown',{key:'g'});
 assert.equal(scoped.state().modal,null,'a list click must not enable viewport-only G/R/S shortcuts');
 emit(f.document,'keydown',{key:'f'});
 assert.equal(frames,0,'a list click must not enable viewport-only F framing');
 emit(f.document,'keydown',{key:'z',ctrlKey:true});
 assert.deepEqual(pose.position,[0,0,0],'the same sidebar scope must continue to permit scene-history undo');
});

test('scene history undo remains available after sidebar selection returns focus to the page',()=>{
 const f=fixture();
 f.document.body=new Element();f.document.activeElement=f.document.body;
 f.tools.edits.apply('kiln',{position:[2,0,0]});
 emit(f.document,'keydown',{key:'z',ctrlKey:true});
 assert.deepEqual(f.pose.position,[0,0,0],'page-focused undo must restore the authored scene pose');
 assert.equal(f.frames,0,'undo must not also frame the selected object');
});

test('pivot projection distinguishes visible, behind-camera, and off-viewport objects',()=>{
 assert.equal(typeof placementTools.getPivotViewState,'function','placement feedback must expose its camera-visibility decision');
 const camera=new PerspectiveCamera(45,4/3,.1,100);camera.position.z=10;camera.updateMatrixWorld(true);
 assert.deepEqual(placementTools.getPivotViewState(camera,{x:0,y:0,z:0},800,600),{state:'visible',x:400,y:300});
 assert.equal(placementTools.getPivotViewState(camera,{x:0,y:0,z:20},800,600).state,'behind-camera');
 assert.equal(placementTools.getPivotViewState(camera,{x:100,y:0,z:0},800,600).state,'outside-view');
});
test('zero-near orthographic camera accepts a pivot on its near plane',()=>{
 const camera=new OrthographicCamera(-2,2,2,-2,0,100);camera.position.z=10;camera.updateMatrixWorld(true);
 assert.deepEqual(placementTools.getPivotViewState(camera,{x:0,y:0,z:10},800,600),{state:'visible',x:400,y:300});
});
test('pivot cue disappears offscreen and HUD names why plus the frame-selected recovery',()=>{
 const f=fixture();
 assert.match(f.overlay.innerHTML,/line/);
 f.position=[0,0,20];
 assert.equal(f.overlay.innerHTML,'');
 assert.equal(f.hud.dataset.alert,'true');
 assert.match(f.hud.textContent,/Pivot hidden: selected pivot is behind the camera · F to frame pivot and object/);
 f.position=[100,0,0];
 assert.equal(f.overlay.innerHTML,'');
 assert.match(f.hud.textContent,/Pivot hidden: selected pivot is outside the view · F to frame pivot and object/);
});
test('offscreen-pivot warning moves above the measured status height',()=>{
 const f=fixture();f.position=[100,0,0];
 assert.equal(f.hud.style.bottom,'88px');
 f.status.rect={left:16,top:440,right:200,bottom:529,width:184,height:89};f.tools.draw();
 assert.equal(f.hud.style.bottom,'168px','a taller wrapped status must move the warning above its actual top edge');
});
test('modal pivot warning tells the author to end the gesture before using F',()=>{
 const f=fixture();f.tools.start('translate');f.position=[0,0,20];
 assert.match(f.hud.textContent,/finish.*Enter.*Esc.*then F to frame pivot and object/i);
 emit(f.document,'keydown',{key:'f'});assert.equal(f.frames,0,'F cannot frame while the modal key handler owns the gesture');
 assert.ok(f.tools.state().active);f.tools.finish(false);emit(f.document,'keydown',{key:'f'});assert.equal(f.frames,1,'F frames after the edit has ended');
});
test('selected scene object accepts G after sidebar selection leaves neutral page focus',()=>{
 const f=fixture();
 f.document.body=new Element();
 f.document.activeElement=f.document.body;
 f.viewport.contains=element=>element===f.viewport;
 emit(f.document,'keydown',{key:'g'});
 assert.equal(f.tools.state().modal?.operation,'translate',
   'a selected object should not require an extra viewport hover after choosing its scene row');
 f.tools.finish(false);
 f.document.activeElement=new Element();
 emit(f.document,'keydown',{key:'g'});
 assert.equal(f.tools.state().modal,null,'a focused non-viewport control still owns its keys');
});
test('transforms and framing wait while another actor holds the viewport camera',()=>{
 let held='The agent sub is taking a picture';
 const f=fixture({viewHeld:()=>held});
 f.document.body=new Element();f.document.activeElement=f.document.body;
 emit(f.document,'keydown',{key:'g'});
 assert.equal(f.tools.state().modal,null,'a transform must not start against a borrowed camera');
 assert.equal(f.hud.textContent,held,'the HUD says why the key did nothing');
 emit(f.document,'keydown',{key:'f'});
 emit(f.document,'keydown',{key:'.',code:'NumpadDecimal'});
 assert.equal(f.frames,0,'framing must not move a borrowed camera');
 assert.equal(f.tools.start('rotate'),false,'programmatic transforms wait as well');
 assert.equal(f.controls.enabled,true,'a refused transform leaves navigation alone');
 held=null;
 emit(f.document,'keydown',{key:'g'});
 assert.equal(f.tools.state().modal?.operation,'translate','the same key works once the camera is released');
 f.tools.finish(false);
 emit(f.document,'keydown',{key:'f'});
 assert.equal(f.frames,1);
});
test('sidebar-started move waits for the pointer to enter the viewport before applying motion',()=>{
 const f=fixture();
 f.document.body=new Element();f.document.activeElement=f.document.body;
 f.viewport.contains=element=>element===f.viewport;
 f.viewport.rect={left:400,top:0,right:1200,bottom:600,width:800,height:600};
 emit(f.document,'pointermove',{clientX:100,clientY:300});
 emit(f.document,'keydown',{key:'g'});
 assert.equal(f.tools.state().modal?.operation,'translate');
 emit(f.document,'pointermove',{clientX:300,clientY:300});
 assert.deepEqual(f.pose.position,[0,0,0],'moving within the sidebar must not transform the object');
 emit(f.document,'pointermove',{clientX:500,clientY:300});
 assert.deepEqual(f.pose.position,[0,0,0],'crossing into the viewport must establish a new anchor');
 emit(f.document,'pointermove',{clientX:550,clientY:300});
 assert.notDeepEqual(f.pose.position,[0,0,0],'movement inside the viewport must still transform the object');
 f.tools.finish(false);
 assert.deepEqual(f.pose.position,[0,0,0],'Escape/cancel restores the starting pose');
});
test('blur, selection and clear abort every native gizmo owner before rollback',()=>{
 for(const boundary of ['blur','selectionChanged','clear']){
  const f=fixture();f.beginDrag();assert.ok(f.tools.state().active);
  boundary==='blur'?emit(f.window,'blur'):f.tools[boundary]();
  assert.deepEqual(f.pose.position,[0,0,0],boundary);assert.equal(f.tools.state().undoCount,0);
  assert.equal(f.gizmo.dragging,false,`${boundary} must terminate native drag`);assert.equal(f.tools.state().gizmoEditing,false);
  assert.equal(f.viewport.hasPointerCapture(7),false);assert.equal(f.controls.enabled,true);assert.equal(f.gizmo.enabled,true);assert.equal(f.helper.visible,true);
  f.lateMove();assert.deepEqual(f.pose.position,[0,0,0]);assert.equal(f.tools.state().active,null);
 }
});
test('inspector and direct API share correction/busy rejection with unchanged pose',()=>{
 for(const gate of ['allowed','busy']){
  const f=fixture();f[gate]=gate==='busy';
  assert.throws(()=>f.tools.edits.apply('kiln',{position:[4,0,0]}),/correction|preview|authoring/i);
  f.input.value='5';emit(f.input,'input');emit(f.grip,'pointerdown',{button:0,pointerId:8,clientX:0});emit(f.document,'pointermove',{clientX:100,clientY:0});
  assert.deepEqual(f.pose.position,[0,0,0]);assert.equal(f.tools.state().active,null);
 }
});
test('a correction gizmo remains owned by its correction controller',()=>{
 const f=fixture();f.allowed=false;f.gizmo.dragging=true;f.gizmo.dispatchEvent({type:'mouseDown'});
 assert.equal(f.gizmo.dragging,true);assert.equal(f.tools.state().gizmoEditing,false);assert.equal(f.tools.state().active,null);
});
test('starting a field edit can refresh the inspector without dropping the first movement',()=>{
 const f=fixture(),{input,tools:{edits}}=f;
 // The mounted inspector redraws unfocused controls when begin() notifies.
 const stop=edits.subscribe(()=>{input.value=String(f.pose.position[0]);});
 try{
  emit(input,'pointerdown',{button:0,pointerId:1,clientX:100,clientY:50});
  emit(input,'pointermove',{pointerId:1,clientX:110,clientY:50});
  assert.equal(f.pose.position[0],.1);
  emit(input,'pointerup',{pointerId:1});
  assert.equal(edits.state().undoCount,1);
  assert.ok(edits.undo());
  assert.equal(f.pose.position[0],0);
 }finally{stop();}
});

function enablePointerLock(document,input){
 input.requestPointerLock=()=>{document.pointerLockElement=input;emit(document,'pointerlockchange');};
 document.exitPointerLock=()=>{document.pointerLockElement=null;emit(document,'pointerlockchange');};
 document.createElement=()=>Object.assign(new Element(),{remove(){}});
}

for(const [locked,x] of [[false,100],[true,100],[true,100.2]])for(const rotation of [false,true]){
 const field=rotation?'rotation.y':'position.y';
 test(`Returning a ${locked?'locked':'captured'} ${field} drag from ${x} preserves the pending move`,()=>{
  const f=fixture({field}),{document,input,tools}=f;
  const {edits}=tools,angle=90.01*Math.PI/180;
  if(rotation)edits.apply('kiln',{rotation:[0,angle,0]});
  input.value=String(rotation?angle*180/Math.PI:0);
  edits.apply('kiln',{position:[2,0,0]});
  assert.ok(edits.undo());
  const start=f.pose,before=edits.state();
  if(locked)enablePointerLock(document,input);
  const move=clientX=>emit(input,'pointermove',{pointerId:1,clientX,clientY:50});
  emit(input,'pointerdown',{button:0,pointerId:1,clientX:x,clientY:50});
  move(x+10);
  assert.notDeepEqual(f.pose,start);
  if(locked){
   for(const movementX of [20,-30])emit(document,'mousemove',{movementX,movementY:0});
   emit(document,'mouseup',{button:0});
  }else{move(x+30);move(x);emit(input,'pointerup',{pointerId:1});}
  assert.deepEqual(f.pose,start);
  assert.deepEqual(edits.state(),before);
  assert.ok(edits.redo());
  assert.equal(f.pose.position[0],2);
  assert.ok(edits.undo());
  input.value='0.0000001';emit(input,'input');emit(input,'change');
  assert.equal(edits.state().redoCount,0);
  assert.equal(rotation?f.pose.rotation[1]:f.pose.position[1],1e-7*(rotation?Math.PI/180:1));
 });
}

for(const method of ['number drag','keyboard'])test(`group ${method} follows the live pelvis when support moves between previews`,()=>{
 const placement=new THREE.Group(),live=createLiveActorRoot({THREE,placement});
 const show=height=>live.apply({actorMatrix:new THREE.Matrix4().toArray(),
  bones:[{parent:null,localMatrix:new THREE.Matrix4().makeTranslation(0,height,0).toArray()}]});
 const release=registerSceneObjectPoseHistory(placement,live.history);
 try{
  show(0);
  const id='@group:pair';
  let frame=sceneObjectTransformState(placement),other={...frame,position:[2,0,0]};
  const {input,document,tools:{edits}}=fixture({field:'position.y',selected:()=>id,
   readPose:()=>structuredClone(frame),resolveObject:key=>key==='walker'?placement:null});
  edits.register(id,{check:checkedGroupEdit,
   read:()=>({...frame,frame,members:{walker:sceneObjectTransformState(placement),other}}),
   write:value=>{
    const moved=moveGroupMembers(value.frame,value,value.members);
    applySceneObjectTransformState(placement,moved.walker);
    frame=checkedPose(value);other=moved.other;
   }});
  edits.apply(id,{position:[2,0,0]});
  assert.ok(edits.undo());
  if(method==='number drag'){
   const move=clientX=>emit(input,'pointermove',{pointerId:1,clientX,clientY:50});
   emit(input,'pointerdown',{button:0,pointerId:1,clientX:100,clientY:50});
   move(110);show(-.1);move(130);
   assert.ok(Math.abs(live.read().position[1]-.3)<1e-12,`saved height ${live.read().position[1]}`);
   show(-.3);move(100);emit(input,'pointerup',{pointerId:1});
  }else{
   document.activeElement=document.body;
   const press=key=>emit(document,'keydown',{key,shiftKey:false});
   press('g');press('y');press('1');
   assert.equal(live.read().position[1],1);
   show(-1);press('Backspace');press('0');press('Enter');
  }
  assert.ok(Math.abs(live.read().position[1])<1e-12,`saved height ${live.read().position[1]}`);
  assert.deepEqual(other.position,[2,0,0]);
  assert.ok(edits.redo());
  assert.equal(live.read().position[0],2);
  assert.deepEqual(other.position,[4,0,0]);
 }finally{release();}
});

function mixedSelection(orientation='world'){
 const root=x=>({position:[x,0,0],rotation:[0,90.01*Math.PI/180,0],scale:[1,1,1]});
 let frame=root(0),members={actor:{...root(8),position:[8,0,4]},companion:root(1.5)},other=root(12),target;
 const preferences=()=>({pivot:'median',orientation,explicit:true});
 const f=fixture({field:'position.y',selected:()=> '@selection-transform',readPose:()=>target?.pose(),
  localOrientation:()=>frame.rotation,transformSettings:preferences});
 const {edits}=f.tools;
 target=createSelectionTransformTarget({edits,preferences,
  selection:()=>({ids:['other','@group:pair'],activeId:'@group:pair'}),
  groups:()=>[{id:'pair',objectIds:Object.keys(members)}],
  read:id=>structuredClone(id==='other'?other:{...frame,frame,members}),
  check:(_,value)=>checkedPose(value),
  write:(id,value)=>{
   if(id==='other')other=checkedPose(value);
   else{members=moveGroupMembers(value.frame,value,value.members);frame=checkedPose(value);}
  }});
 target.apply({position:[8,0,0]});
 const accepted=target.read();
 assert.ok(Math.abs(members.actor.position[0]-10)<1e-12);
 assert.ok(edits.undo());
 const start=target.read(),before=edits.state();
 assert.deepEqual(members.actor.position,[8,0,4]);
 return {f,actor:()=>members.actor,checkReturn(){
  assert.deepEqual(target.read(),start);
  assert.deepEqual(edits.state(),before);
  assert.ok(edits.redo());
  assert.deepEqual(target.read(),accepted);
 }};
}

test('a long locked drag returns the nested group as well as the displayed field',()=>{
 const {f,actor,checkReturn}=mixedSelection(),{document,input}=f;
 enablePointerLock(document,input);
 emit(input,'pointerdown',{button:0,pointerId:1,clientX:100,clientY:50});
 emit(input,'pointermove',{pointerId:1,clientX:104,clientY:50});
 const step=movementX=>emit(document,'mousemove',{movementX,movementY:0});
 for(let i=0;i<396;i++)step(1);
 assert.ok(Math.abs(actor().position[1]-4)<1e-12);
 for(let i=0;i<400;i++)step(-1);
 emit(document,'mouseup',{button:0});
 assert.equal(input.valueAsNumber,0);
 checkReturn();
});

for(const orientation of ['world','local'])for(const [key,identity] of [['r','0'],['s','1']]){
 test(`cycling the Y axis then confirming a neutral ${key} restores the ${orientation} selection frame`,()=>{
  const {f,actor,checkReturn}=mixedSelection(orientation);
  f.document.activeElement=f.document.body;
  const press=key=>emit(f.document,'keydown',{key,shiftKey:false});
  press(key);press('y');press('y');
  assert.equal(f.tools.state().modal.frame,orientation==='world'?'local':'world');
  if(key==='r'){
   press('2');press('5');
   assert.notEqual(actor().position[0],8);
   press('Backspace');press('Backspace');
  }
  press(identity);press('Enter');
  checkReturn();
 });
}

for(const degrees of [90.01,-90.01,45,405])for(const [key,identity] of [['r','0'],['s','1']]){
 test(`Neutral ${key} Y keeps the exact ${degrees}° basis from axis choice through Redo`,()=>{
  const f=fixture(),{edits}=f.tools;
  const press=key=>emit(f.document,'keydown',{key,shiftKey:false});
  f.document.activeElement=f.document.body;
  edits.apply('kiln',{rotation:[0,degrees*Math.PI/180,0]});
  edits.apply('kiln',{position:[2,0,0]});
  assert.ok(edits.undo());
  const start=f.pose,before=edits.state();
  press(key);press('y');
  assert.deepEqual(f.pose,start,'choosing an axis must not alter the pose');
  press('2');press('5');
  assert.notDeepEqual(f.pose,start);
  press('Backspace');press('Backspace');press(identity);press('Enter');
  assert.deepEqual(f.pose,start);
  assert.deepEqual(edits.state(),before);
  assert.ok(edits.redo());
  assert.equal(f.pose.position[0],2);
  assert.ok(edits.undo());
  press('r');press('y');press('1');press('Enter');
  assert.equal(edits.state().redoCount,0);
  assert.notDeepEqual(f.pose.rotation,start.rotation);
 });
}

test('switching operation restores gesture-start pose while keeping frame and one undo entry',()=>{
 const f=fixture();f.tools.start('translate');
 f.tools.edits.preview({position:[3,0,0]});
 emit(f.document,'keydown',{key:'x',shiftKey:false});
 f.tools.edits.preview({position:[3,0,0]});
 f.tools.start('rotate');assert.deepEqual(f.pose.position,[0,0,0]);
 assert.equal(f.tools.state().modal.axis,'x');
 emit(f.document,'keydown',{key:'3'});emit(f.document,'keydown',{key:'0'});
 f.tools.finish(true);assert.deepEqual(f.pose.position,[0,0,0]);assert.equal(f.tools.state().undoCount,1);
 f.tools.edits.undo();assert.deepEqual(f.pose.rotation,[0,0,0]);
});

test('scene undo and redo work over a Burner control while ordinary text undo remains native',()=>{
 const f=fixture();let setting=1;
 f.tools.edits.register('@burner',{
  read:()=>setting,
  write:value=>{setting=value;},
  check:value=>{if(!Number.isFinite(value))throw new Error('setting must be finite');return value;},
 });
 setting=2;f.tools.edits.recordApplied('@burner',1,2,'Adjust Burner');
 let event=emit(f.document,'keydown',{key:'z',metaKey:true,target:f.historyControl});
 assert.equal(event.defaultPrevented,true);assert.equal(setting,1);
 event=emit(f.document,'keydown',{key:'z',metaKey:true,shiftKey:true,target:f.historyControl});
 assert.equal(event.defaultPrevented,true);assert.equal(setting,2);
 event=emit(f.document,'keydown',{key:'z',metaKey:true,target:{tagName:'INPUT',type:'text',closest:()=>({})}});
 assert.equal(event.defaultPrevented,false,'text editing keeps the browser undo path');
 event=emit(f.document,'keydown',{key:'z',metaKey:true,target:f.numberControl});
 assert.equal(event.defaultPrevented,false,'uncommitted number editing keeps the browser undo path');
});

test('modal World to Local cycle uses the active orientation rather than the shared World frame',()=>{
 const f=fixture({localOrientation:()=>[0,0,Math.PI/2]});f.position=[1,0,0];f.tools.start('translate');
 for(const key of ['x','x','1'])emit(f.document,'keydown',{key});
 assert.equal(f.tools.state().modal.frame,'local');assert.ok(Math.abs(f.pose.position[0]-1)<1e-9);assert.ok(Math.abs(f.pose.position[1]-1)<1e-9);
 f.tools.start('rotate');assert.equal(f.tools.state().modal.frame,'local');f.tools.finish(false);assert.deepEqual(f.pose.position,[1,0,0]);
});

test('Local to World cycle and Local rotation/scale share the captured active basis',()=>{
 const rotate=fixture({localOrientation:()=>[0,0,Math.PI/2]});rotate.tools.start('rotate');for(const key of ['x','x','9','0'])emit(rotate.document,'keydown',{key});assert.ok(Math.abs(rotate.pose.rotation[1]-Math.PI/2)<1e-9);rotate.tools.finish(false);
 const scale=fixture({localOrientation:()=>[0,0,Math.PI/2]});scale.tools.start('scale');for(const key of ['x','x','2'])emit(scale.document,'keydown',{key});assert.deepEqual(scale.pose.scale,[1,2,1]);scale.tools.finish(false);
 const local=fixture({localOrientation:()=>[0,0,Math.PI/2],transformSettings:()=>({orientation:'local',explicit:true})});local.position=[1,0,0];local.tools.start('translate');for(const key of ['x','x','1'])emit(local.document,'keydown',{key});assert.equal(local.tools.state().modal.frame,'world');assert.deepEqual(local.pose.position,[2,0,0]);local.tools.finish(false);
});

test('rejected numeric domain rotation cancels the gesture and restores navigation',()=>{
 const f=fixture({selected:()=> '@flame-domain'});f.tools.edits.register('@flame-domain',{read:()=>structuredClone(f.pose),write:()=>{},check:p=>{if(p.rotation.some(v=>v!==0))throw Error('The simulation box stays aligned with world axes');return p;}});
 f.tools.start('rotate');emit(f.document,'keydown',{key:'3'});
 assert.equal(f.tools.state().active,null);assert.equal(f.tools.state().modal,null);
 assert.equal(f.controls.enabled,true);assert.match(f.hud.textContent,/world axes/);
});

test('overlay master clears the pivot diamond and axis guide without altering selection or the edit',()=>{
 let visible=true;const f=fixture({overlaysVisible:()=>visible});
 assert.match(f.overlay.innerHTML,/line/);
 visible=false;f.tools.draw();assert.equal(f.overlay.innerHTML,'');
 assert.equal(f.tools.state().active,null);
 f.tools.start('translate');emit(f.document,'keydown',{key:'x'});f.tools.draw();
 assert.equal(f.overlay.innerHTML,'','modal axis guide obeys the same overlay master');
 assert.ok(f.tools.state().active);visible=true;f.tools.draw();assert.match(f.overlay.innerHTML,/stroke-dasharray/);f.tools.finish(false);
});

test('a worker-projected pose draws its pivot and follows position changes without a page scene object',()=>{
 const f=fixture({workerProjection:true});f.tools.draw();
 const original=f.overlay.innerHTML;assert.match(original,/<line /);
 f.position=[1,0,0];assert.notEqual(f.overlay.innerHTML,original);
 f.position=[0,0,12];assert.equal(f.overlay.innerHTML,'');
});

test('when placement belongs to an insertion, no standalone move reaches history subscribers',()=>{
 const f=fixture(),counts=[];
 f.tools.edits.subscribe(state=>counts.push(state.undoCount));
 let accepted;
 assert.equal(f.tools.start('translate',({commit})=>{if(commit)accepted=f.pose;}),true);
 for(const key of ['x','3','Enter'])emit(f.document,'keydown',{key});
 assert.equal(accepted.position[0],3);
 assert.equal(Math.max(...counts),0);
});

test('worker Duplicate captures Escape and numeric placement even before reconstruction replies',async()=>{
 const {installWorkerPlacement}=await import('../src/scene-worker-placement-page.mjs');
 const pose={position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]};
 for(const confirm of [false,true]){
  const viewport=new Element(),document=new Element(),camera=new PerspectiveCamera(50,1,.1,50);
  camera.position.z=10;document.body=new Element();document.createElement=document.createElementNS=()=>Object.assign(new Element(),{remove(){}});
  document.getElementById=()=>null;
  Object.assign(globalThis,{document,window:new Element(),ResizeObserver:class{observe(){}disconnect(){}}});
  const pending=Promise.withResolvers(),calls=[],errors=[];
  let id='original';
  const readUi=()=>({objects:[{id,transform:pose}],selection:{ids:[id],activeId:id}});
  const page={read:()=>({phase:'active'}),request(name,input){
   calls.push({name,input});
   return {completion:name==='scene.duplicate'?pending.promise:Promise.resolve({output:{}})};
  }};
  const controls=new EventDispatcher();controls.enabled=true;
  const placement=installWorkerPlacement({page,readUi,controls,camera,viewport,report:error=>errors.push(error)});
  try{
   assert.equal(typeof placement.duplicate,'function','worker input must be able to start a duplicate placement');
   placement.duplicate();
   assert.equal(placement.active(),true);
   for(const key of confirm?['x','4','Enter']:['Escape'])emit(document,'keydown',{key});
   const done=placement.settled();assert.ok(done);
   id='copy';placement.sync();
   pending.resolve({output:{objectId:id,token:'t'}});
   await done;
   assert.deepEqual(errors,[]);
   assert.equal(calls[0].name,'scene.duplicate');
   assert.equal(calls[0].input.id,'original');
   assert.equal(calls[0].input.interactive,true);
   assert.deepEqual(calls.slice(1).map(c=>c.input.phase),confirm?['preview','commit']:['cancel']);
   for(const c of calls.slice(1)){assert.equal(c.input.id,id);assert.equal(c.input.token,'t');}
   if(confirm)assert.equal(calls[1].input.pose.position[0],4);
  }finally{placement.dispose();}
 }
});

for(const enter of [false,true])test('a rejected water preview refreshes the editor '+(enter?'with early Enter':'during placement'),async()=>{
 const {installWorkerPlacement}=await import('../src/scene-worker-placement-page.mjs');
 const transform={position:[0,1,0],rotation:[0,0,0],scale:[1,1,1]};
 const viewport=new Element(),document=new Element(),camera=new PerspectiveCamera(50,1,.1,50);
 camera.position.z=10;document.body=new Element();document.createElement=document.createElementNS=()=>Object.assign(new Element(),{remove(){}});
 document.getElementById=()=>null;
 Object.assign(globalThis,{document,window:new Element(),ResizeObserver:class{observe(){}disconnect(){}}});
 const controls=new EventDispatcher();controls.enabled=true;
 const reported=Promise.withResolvers();
 let selected='water',active=false;
 const readUi=()=>({selection:{ids:[selected],activeId:selected},objects:[{id:selected,transform}]});
 const page={read:()=>({phase:'active'}),request(name,input){
  const respond=async()=>{
   if(name==='scene.duplicate'){selected='copy';active=true;return {objectId:selected,token:'t'};}
   if(name==='scene.editorState'){selected='water';return {};}
   if(!active)throw Error('Placement has ended');
   if(input.phase==='preview'&&input.pose.scale[0]!==input.pose.scale[1]){
    active=false;throw Error('Water requires uniform scale');
   }
   return {};
  };
  return {completion:respond().then(output=>({output}))};
 }};
 const placement=installWorkerPlacement({page,readUi,controls,camera,viewport,report:reported.resolve});
 try{
  assert.throws(()=>placement.duplicate({id:'other'}),/Select one/);
  placement.duplicate();
  for(const key of enter?['s','x','2','Enter']:['s','x','2'])emit(document,'keydown',{key});
  assert.match(await reported.promise,/uniform scale/);
  assert.equal(placement.active(),false);
  assert.equal(controls.enabled,true);
  assert.equal(selected,'water','page retained the rejected copy');
 }finally{placement.dispose();}
});

test('live lighting can admit a copy already in motion and its insertion without starting another edit',()=>{
 let compiling=false,placed=false;
 const f=fixture({admission:target=>compiling&&target!=='kiln'&&target!=='@member'});
 const {edits}=f.tools;
 edits.register('@member',{read:()=>({placed}),check:x=>x,write:value=>{placed=value.placed;}});
 assert.equal(f.tools.startDuplicate(({commit})=>{
  if(commit){placed=true;edits.recordApplied('@member',{placed:false},{placed},'Add light');}
 }),true);
 compiling=true;
 emit(f.document,'keyup',{key:'Shift'});
 assert.equal(edits.state().active?.id,'kiln','releasing Shift must not cancel placement');
 assert.equal(f.tools.finish(true),true);
 assert.equal(placed,true);
 assert.equal(edits.state().undoCount,1);
 assert.equal(f.tools.start('translate'),false);
 assert.throws(()=>edits.apply('kiln',{position:[1,0,0]}),/Wait/);
 compiling=false;
 edits.undo();assert.equal(placed,false);
});

// Exercise the page's admission and removal callbacks with real lighting and
// membership lifetimes. The test decides when the renderer may finish.
function lightingFixture(){
 const workingScene=createWorkingScene();
 const gate=Promise.withResolvers(),entered=Promise.withResolvers();
 const prepare=()=>{entered.resolve();return gate.promise;};
 const lighting=createLightingPreparation({hold(){},compile:prepare,liveCompile:prepare});
 const page=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const scope={workingScene,sceneLightingPreparation:lighting,authoringBusy:false,
  sceneDocument:{state:()=>({})},sceneMembershipTargetId:membershipEditTargetId,window:{}};
 const part=(start,end)=>page.slice(page.indexOf(start),page.indexOf(end,page.indexOf(start)));
 const end=page.indexOf('viewHeld: () => vantageCaptureHeld');
 const busy=runInNewContext(part('function selectedSceneObjectEntry()', 'function selectedSceneGroupEntry()')+
  '({'+page.slice(page.lastIndexOf('busy:',end),end)+'}).busy',scope);
 const f=fixture({admission:busy,selected:()=>workingScene.activeObjectId});
 const {edits}=f.tools;
 const membership=createSceneMembershipOperations({scene:workingScene,domains:{light:{retainRoot:true}},
  roots:{attach(){},detach(){},restore(){}},
  records:{serialize:({id,type})=>({id,type,pose:f.pose}),reloadable:()=>true}});
 membership.attachHistory(edits);
 Object.assign(scope,{sceneMembership:membership,deviceRecoveryHeld:()=>false,
  sceneLifecycle:{clearing:false},scenePlacementTools:f.tools});
 runInNewContext(part('function assertSceneConstructionAvailable(', 'function checkedObjectData('),scope);
 runInNewContext(part('function removeSceneObjectInternal(', 'function shouldIgnoreSceneObjectDeleteShortcut('),scope);
 const add=(id,type='light')=>membership.admit({id,type,object:{}},{activate:true});
 add('cube','glb');add('kiln');
 const key=key=>emit(f.document,'keydown',{key,shiftKey:false});
 return {f,edits,scene:workingScene,membership,lighting,gate,entered,key,remove:scope.window.removeSceneObject,construct:scope.assertSceneConstructionAvailable};
}

test('outliner Remove during live lighting waits without detaching the light or losing history',async()=>{
 const {scene,membership,edits,lighting,entered,gate,remove}=lightingFixture();
 membership.recordInsertion('kiln');
 const before=edits.state(),selected=scene.selection;
 const task=lighting.request();await entered.promise;
 try{
  assert.equal(remove('kiln'),false);
  assert.equal(scene.objects.length,2);assert.deepEqual(scene.selection,selected);
  assert.deepEqual(edits.state(),before);
 }finally{gate.resolve();await task;}
 assert.equal(remove('kiln'),true);assert.equal(scene.activeObjectId,'cube');
 await edits.undo();assert.equal(scene.activeObjectId,'kiln');
 await edits.redo();assert.equal(scene.activeObjectId,'cube');
});

test('switching a light copy to rotation during live lighting records one rotated insertion',async()=>{
 const {f,edits,membership,lighting,entered,gate,key,scene}=lightingFixture();
 assert.equal(f.tools.startDuplicate(({commit})=>{if(commit)membership.recordInsertion('kiln');}),true);
 const task=lighting.request();await entered.promise;
 try{
  emit(f.document,'keyup',{key:'Shift'});
  for(const k of ['r','x','3','0','Enter'])key(k);
  assert.deepEqual(f.pose.position,[0,0,0]);assert.ok(Math.abs(f.pose.rotation[0]-Math.PI/6)<1e-9);
  assert.equal(edits.state().undoCount,1);assert.equal(f.tools.start('translate'),false);
 }finally{gate.resolve();await task;}
 await edits.undo();assert.equal(scene.activeObjectId,'cube');
 await edits.redo();assert.equal(scene.activeObjectId,'kiln');
});

test('exclusive lighting holds block new gestures after failure and cancel a refused mode switch',async()=>{
 const {f,edits,lighting,entered,gate}=lightingFixture();
 const task=lighting.request(()=>{});await entered.promise;
 assert.equal(f.tools.start('translate'),false);
 gate.reject(Error('failed compile'));await assert.rejects(task,/failed compile/);
 assert.equal(lighting.state().compiling,false);assert.equal(lighting.state().held,true);
 assert.equal(f.tools.start('translate'),false);assert.equal(edits.state().active,null);
 const live=lightingFixture();
 assert.equal(live.f.tools.start('translate'),true);
 live.lighting.setExternalHold(true);live.key('r');
 assert.equal(live.edits.state().active,null);
 assert.equal(live.f.tools.start('translate'),false);assert.throws(live.construct,/Lighting/);
 live.lighting.setExternalHold(false);live.construct();assert.equal(live.f.tools.start('rotate'),true);live.key('Escape');
});

function outlineRow(id,list,selectObject){
 const row=new Element(),input=new Element();
 row.dataset.sceneObjectId=id;row.parentElement=list;row.querySelector=()=>input;
 row.closest=selector=>selector.includes('.scene-object-row')?row:null;
 bindSceneHierarchyRows({querySelectorAll:()=>[row]},{selectObject});
 return row;
}

for(const action of ['move','duplicate','undo','viewport','viewportCopy','right','outside','escape','reject','blur','dispose',
 'thenMove','thenCopy','directCopy','releasedSnap','shortMove','heldSnap']){
 test('placement before an outliner reply uses the accepted choice: '+action,async()=>{
  const {installWorkerPlacement}=await import('../src/scene-worker-placement-page.mjs');
  const {mountSceneWorkerEditor}=await import('../src/scene-worker-editor-page.mjs');
  const viewport=new Element(),document=new Element(),window=new Element(),camera=new PerspectiveCamera(50,1,.1,50);
  const node=()=>Object.assign(new Element(),{appendChild(child){this.append(child);},replaceChildren(){this.children=[];},remove(){}});
  camera.position.z=10;document.body=document.activeElement=node();document.createElement=document.createElementNS=node;
  const list=node();document.getElementById=id=>id==='viewport'?viewport:id==='scene-object-list'?list:id.startsWith('transform-inspector-')?node():null;
  document.querySelectorAll=()=>[];
  Object.assign(globalThis,{document,window,ResizeObserver:class{observe(){}disconnect(){}}});
  const pose=x=>({position:[x,0,0],rotation:[0,0,0],scale:[1,1,1]});
  const ui={objects:[{id:'light',type:'light',transform:pose(2)},{id:'cube',type:'glb',transform:pose(0)}],selection:{ids:['light'],activeId:'light'}};
  const reply=Promise.withResolvers(),calls=[],errors=[],readUi=()=>ui,report=error=>errors.push(error);
  const page={read:()=>({phase:'active'}),request(name,input){
   if(name==='scene.selectItem')return {completion:reply.promise};
   calls.push({name,...input});
   return {completion:Promise.resolve({output:{token:'t',objectId:name==='scene.duplicate'?'copy':input?.id}})};
  }};
  let placement;
  const editor=mountSceneWorkerEditor({document,window,page,readUi,readPlacement:()=>placement,report});
  placement=installWorkerPlacement({page,readUi,controls:new EventDispatcher(),camera,viewport,report});
  try{
   editor.render(ui);
   const cube=list.children.find(row=>row.dataset.sceneObjectId==='cube');
   let locks=0;
   viewport.requestPointerLock=()=>{locks++;};
   emit(document,'pointermove',{clientX:900,clientY:20});
   emit(cube,'click');
   await new Promise(resolve=>setImmediate(resolve));
   const key=(key,shiftKey=false,metaKey=false,ctrlKey=false)=>{
    const input={key,shiftKey,metaKey,ctrlKey,target:document.body};
    if(!emit(window,'keydown',input).defaultPrevented)emit(document,'keydown',input);
   };
   const copying=action==='duplicate'||action==='viewportCopy';
   if(copying)key('D',true);else key('g');
   key('x');
   const distance=action==='releasedSnap'?0.26:['shortMove','heldSnap'].includes(action)?0.04:3;
   for(const digit of String(distance))key(digit);
   if(distance<1){
    key('Control',false,false,true);
    if(action!=='heldSnap')emit(document,'keyup',{key:'Control',ctrlKey:false,shiftKey:false});
   }
   let consumed;
   if(['viewport','viewportCopy','right','outside'].includes(action)){
    viewport.contains=target=>target===viewport;
    if(action!=='outside')emit(document,'pointermove',{clientX:340,clientY:120,ctrlKey:false,shiftKey:false});
    const target=action==='outside'?cube:viewport;
    const input={button:action==='right'?2:0,target,pointerId:1};
    consumed=[window,document,target].some(node=>emit(node,'pointerdown',input).defaultPrevented);
   }else if(action==='escape')key('Escape');
   else if(action==='blur')emit(window,'blur');
   else if(action==='dispose')editor.dispose();
   else key('Enter',false,false,action==='heldSnap');
   if(action==='thenMove'||action==='reject')key('g');
   if(action==='thenCopy')key('D',true);
   if(action==='directCopy')assert.throws(()=>placement.duplicate(),/Finish/);
   await new Promise(resolve=>setImmediate(resolve));
   if(action==='undo')key('z',false,true);
   const early=calls.slice();
   if(action==='reject')reply.reject(Error('Row removed'));
   else{ui.selection={ids:['cube'],activeId:'cube'};reply.resolve({output:{ui}});}
   await new Promise(resolve=>setImmediate(resolve));await placement.settled();
   assert.deepEqual(early,[],action+' must not start on the light');
   assert.deepEqual(errors,action==='reject'?['Row removed']:[]);
   assert.equal(locks,0,'a completed gesture must not request pointer lock on reply');
   if(consumed!==undefined)assert.equal(consumed,action!=='outside','a pending viewport gesture must not become a pick');
   if(action==='undo'){
    assert.deepEqual(calls.map(c=>c.phase??c.name),['begin','preview','commit','scene.undo']);
   }else if(!['escape','reject','blur','outside','right','dispose'].includes(action)){
    assert.equal(calls[0].name,copying?'scene.duplicate':'scene.placement');
    assert.equal(calls[0].id,'cube');assert.deepEqual(calls[0].before,pose(0));
    assert.equal(calls.at(-2).id,copying?'copy':'cube');
    assert.equal(calls.at(-2).pose.position[0],action==='heldSnap'?0:distance);
    assert.equal(calls.at(-1).phase,'commit');
   }else assert.deepEqual(calls,[],action);
  }finally{editor.dispose();placement.dispose();}
 });
}

test('an outliner press spanning the worker reply after Escape or Enter selects once',async()=>{
 const {installWorkerPlacement}=await import('../src/scene-worker-placement-page.mjs');
 for(const key of ['Escape','Enter'])for(const shiftKey of [false,true]){
  const viewport=new Element(),document=new Element(),camera=new PerspectiveCamera(50,1,.1,50);
  viewport.contains=()=>false;
  camera.position.z=10;document.body=new Element();document.createElement=document.createElementNS=()=>Object.assign(new Element(),{remove(){}});
  document.getElementById=()=>null;
  Object.assign(globalThis,{document,window:new Element(),ResizeObserver:class{observe(){}disconnect(){}}});
  const controls=new EventDispatcher(),reply=Promise.withResolvers(),requested=Promise.withResolvers();
  const light={id:'light',transform:{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}};
  const readUi=()=>({objects:[light],selection:{ids:['light'],activeId:'light'}});
  const phases=[],selections=[],list={};
  const page={read:()=>({phase:'active'}),request(name,input){
   if(name==='scene.duplicate')return {completion:Promise.resolve({output:{objectId:'copy',token:'token'}})};
   if(input.phase==='preview')return {completion:Promise.resolve({output:{}})};
   phases.push(input.phase);requested.resolve();
   return {completion:reply.promise};
  }};
  const cube=()=>outlineRow('cube',list,(id,options)=>selections.push([id,options.extend]));
  const placement=installWorkerPlacement({page,readUi,controls,camera,viewport,report:assert.fail});
  try{
   placement.duplicate();
   emit(document,'keydown',{key});
   await requested.promise;
   const settling=placement.settled();assert.ok(settling);assert.equal(placement.active(),false);
   const pressed=cube();pressed.isConnected=true;
   emit(document,'pointerdown',{button:0,pointerId:1,target:pressed,shiftKey});
   assert.deepEqual(selections,[]);
   pressed.isConnected=false;
   reply.resolve({output:{}});await settling;
   assert.deepEqual(phases,[key==='Enter'?'commit':'cancel']);
   const up=()=>emit(document,'pointerup',{button:0,pointerId:1,target:cube(),shiftKey});
   up();up();
   assert.deepEqual(selections,[['cube',shiftKey]]);
  }finally{placement.dispose();}
 }
});

test('a primary outliner release on a replacement row keeps the interrupted selection gesture',()=>{
 const f=fixture(),actions=[];
 f.viewport.contains=()=>false;
 const list={},bind=(id,parent=list)=>outlineRow(id,parent,(id,{extend})=>actions.push([id,extend]));
 const down=target=>{
  f.tools.startDuplicate(()=>actions.push('cancel'));
  emit(f.document,'pointerdown',{button:0,pointerId:1,target});
 };
 const up=target=>emit(f.document,'pointerup',{button:0,pointerId:1,target,shiftKey:true});
 down(bind('cube'));up(bind('cube'));
 assert.deepEqual(actions,['cancel',['cube',true]]);
 const same=bind('cube');down(same);up(same);emit(same,'click',{shiftKey:true});
 assert.deepEqual(actions,['cancel',['cube',true],'cancel',['cube',true]]);
 down(bind('copy'));up(bind('cube'));
 down(bind('cube'));up(bind('cube',{}));
 down(bind('cube'));emit(f.document,'pointercancel',{pointerId:1});up(bind('cube'));
 down(bind('cube'));const button=bind('cube');button.closest=()=>button;up(button);
 assert.deepEqual(actions.slice(4),['cancel','cancel','cancel','cancel']);
 const idle=bind('light');
 emit(f.document,'pointerdown',{button:0,pointerId:1,target:idle});
 up(bind('light'));
 assert.deepEqual(actions.slice(8),[['light',true]],'a selection reply can replace a row outside placement');
});
