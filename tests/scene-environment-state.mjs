// kaminos-test: node
import {createSceneEdits} from '../scene-edit-session.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bindSceneExposureControls} from '../scene-emissive-camera.mjs';
import {createSceneEnvironmentState,experimentEnvironment} from '../scene-environment-state.mjs';
import {bindSceneEnvironmentControls,ENVIRONMENT_CONTROL_FIELDS,environmentLegacySettings} from '../scene-environment-controls.mjs';
import {buildSceneDocument} from '../scene-persistence-core.js';
const presets={studio:{exposure:1.1,intensity:.7},neutral:{exposure:1.5,intensity:1}};
const create=()=>createSceneEnvironmentState({presets});
test('accepted state owns per-map recipe recall and independent document snapshots',()=>{
 const state=create();state.select('studio');state.patch({exposure:7.123456,intensity:0,rotation:-9.1234,backgroundBrightness:1.234567,backgroundContrast:0,backgroundBlur:.345678,showBackground:false});const first=state.document();
 state.select('neutral');state.patch({intensity:2.345678});state.select('studio');assert.deepEqual(state.document(),{...first,recipes:{...first.recipes,neutral:{...state.defaults('neutral'),intensity:2.345678}}});
 first.recipes.studio.intensity=99;assert.equal(state.read().intensity,0);assert.throws(()=>{state.read().recipes.studio.intensity=88;},TypeError);
 const doc=buildSceneDocument({environment:state.document()});const reopened=create();reopened.restoreDocument(doc.environment);assert.deepEqual(reopened.document(),state.document());
});
test('invalid edits and invalid restore are atomic and leave all listeners untouched',()=>{
 const state=create();state.select('studio');let calls=0;state.subscribe(()=>calls++);const previous=state.read();
 for(const patch of [{intensity:-1},{rotation:Infinity},{backgroundBlur:2},{exposure:'1'},{showBackground:1},{other:2}])assert.throws(()=>state.patch(patch));
 assert.throws(()=>state.restoreDocument({name:'studio',intensity:-1,recipes:{neutral:{intensity:5}}}));assert.throws(()=>state.select('missing'));
 assert.equal(state.read(),previous);assert.equal(calls,0);assert.equal(state.check({intensity:1.234567}).intensity,1.234567);assert.equal(state.read(),previous);
});
test('existing document defaults and legacy per-map storage survive without controls',()=>{
 const state=create();state.restoreDocument({name:'neutral',recipes:{studio:{intensity:2.7},retired:{intensity:9}}});assert.equal(state.read().exposure,1.5);assert.equal(state.read().intensity,1);assert.equal(state.read().showBackground,false);assert.equal(state.read().recipes.retired,undefined);
 state.select('studio');assert.equal(state.read().intensity,2.7);const storage=environmentLegacySettings(state);assert.equal(storage['env-intensity-slider'],'2.7');assert.equal(storage['show-env-bg'],false);assert.equal(storage.environmentRecipes.studio.intensity,2.7);
 state.patch({intensity:4});state.reset();assert.equal(state.read().intensity,.7);assert.equal(state.read().showBackground,false);
});
function controlsFixture(){
 const nodes=new Map(),document={activeElement:null,getElementById(id){if(!nodes.has(id))nodes.set(id,new Control());return nodes.get(id);}};
 class Control extends EventTarget{constructor(){super();this.value='0';this.min='0';this.max='1';this.step='.1';this.checked=false;this.style={};}fire(type){this.dispatchEvent(new Event(type));}}
 return {nodes,document};
}
test('UI admits edits to the same owner; drafts and invalid text never become saved state',()=>{
 const state=create();state.select('studio');const {document}=controlsFixture(),errors=[];const ui=bindSceneEnvironmentControls({state,document,onError:error=>errors.push(error.message)});
 const input=document.getElementById(ENVIRONMENT_CONTROL_FIELDS.intensity);document.activeElement=input;input.value='';input.fire('input');assert.equal(state.read().intensity,.7);assert.equal(input.value,'');assert.equal(environmentLegacySettings(state)['env-intensity-slider'],'0.7');
 input.value='1.234567';input.fire('input');assert.equal(state.read().intensity,1.234567);assert.equal(input.value,'1.234567');
 input.value='-1';input.fire('input');assert.equal(state.read().intensity,1.234567);assert.equal(errors.length,1);input.fire('change');assert.equal(input.value,'1.234567');
 document.activeElement=null;state.patch({intensity:7.345678});assert.equal(input.value,'7.345678');assert.ok(Number(input.max)>=7.345678);
 const show=document.getElementById(ENVIRONMENT_CONTROL_FIELDS.showBackground);show.checked=false;show.fire('change');assert.equal(state.read().showBackground,false);assert.equal(document.getElementById('blur-row').style.display,'none');
 const before=state.read();ui.dispose();input.value='3';input.fire('input');assert.equal(state.read(),before);
});

// Exercise both lifetimes through the same edit targets as the authoring panel.
function rooms(hasStudio){
 const edits=createSceneEdits({});
 const state=createSceneEnvironmentState({presets,retainControls:()=>edits.temporaryHistory(['@intensity','@exposure'])});
 for(const key of ['intensity','exposure'])edits.register('@'+key,{
  read:()=>({value:state.read()[key]}),write:({value})=>state.patch({[key]:value}),check:value=>value,
 });
 let ao=true;
 edits.register('@ao',{read:()=>({value:ao}),write:({value})=>{ao=value;},check:value=>value});
 if(hasStudio){state.select('studio');state.patch({intensity:2.2});}
 state.select('neutral');state.patch({intensity:1.6});
 edits.apply('@intensity',{value:1.8});
 const show=()=>{
  const handle=state.retain();state.select('studio');state.patch({intensity:.7});return handle;
 };
 return {state,edits,show,ao:()=>ao};
}

for(const hasStudio of [false,true]){
 test('comparison Undo stays with its own room, prior Studio '+hasStudio,()=>{
  const {edits,state,show}=rooms(hasStudio);
  const original=state.document(),borrow=show();
  assert.equal(edits.undo(),false);
  assert.equal(state.read().intensity,.7);
  edits.apply('@intensity',{value:1.3});
  assert.equal(edits.undo(),true);assert.equal(state.read().intensity,.7);
  assert.equal(edits.redo(),true);assert.equal(state.read().intensity,1.3);
  borrow.release();
  assert.deepEqual(state.document(),original);
  assert.equal(edits.undo(),true);assert.equal(state.read().intensity,1.6);
  assert.equal(edits.redo(),true);assert.deepEqual(state.document(),original);
  assert.equal(edits.redo(),false);
 });

 test('retiring a comparison for a look keeps unrelated edits and drops borrowed redo, prior Studio '+hasStudio,()=>{
  const {edits,state,show,ao}=rooms(hasStudio);
  const original=state.document(),borrow=show();
  edits.apply('@intensity',{value:1.3});
  edits.apply('@ao',{value:false});
  edits.apply('@exposure',{value:2.6});
  edits.undo();
  state.applyLook({name:'neutral',intensity:1.08,exposure:1.1});
  borrow.release();
  assert.equal(state.read().intensity,1.08);
  assert.equal(edits.redo(),false);
  state.restoreDocument(original);
  assert.equal(ao(),false);edits.undo();assert.equal(ao(),true);
  edits.undo();assert.equal(state.read().intensity,1.6);
  edits.redo();assert.deepEqual(state.document(),original);
 });
}

test('borrowed controls preserve existing editor redo and cannot commit a gesture into the next room',()=>{
 const {edits,state,show}=rooms(true);
 edits.undo();
 const borrow=show();edits.apply('@intensity',{value:1.3});
 assert.equal(edits.redo(),false);
 edits.begin('@exposure');edits.preview({value:2.3});borrow.release();
 assert.equal(edits.state().active,null);assert.equal(edits.commit(),false);
 assert.equal(edits.redo(),true);assert.equal(state.read().intensity,1.8);
 assert.equal(state.read().exposure,1.5);
});

test('an editor gesture begun before borrowing completes in the editor',()=>{
 const {edits,state,show}=rooms(false);
 edits.begin('@intensity');edits.preview({value:2.1});
 const borrow=show();assert.equal(edits.state().active,null);
 borrow.release();assert.equal(state.read().intensity,2.1);
 edits.undo();assert.equal(state.read().intensity,1.8);
});

function cameraRoom() {
 const control=value=>Object.assign(new EventTarget(),{value:String(value),min:'-8',max:'8',step:'any',ownerDocument:{defaultView:{Event}}});
 const exposure=control(1.2),flame=control(0),match=control(0);
 match.checked=true;
 const edits=createSceneEdits({});
 const state=createSceneEnvironmentState({presets,exposureControls:()=>controls,retainControls:()=>edits.temporaryHistory(['@exposure'])});
 const controls=bindSceneExposureControls({exposure,flame,match,label:{},output:{},readIndependent:()=>state.read().exposure,
  writeIndependent:exposure=>state.patch({exposure}),redraw(){}});
 edits.register('@exposure',controls);
 state.select('neutral');state.patch({exposure:1.2});
 const room=experimentEnvironment(state,presets,async name=>state.select(name));
 const effective=()=>state.read().exposure*(match.checked?2**controls.read().flameEV:1);
 return {edits,state,room,match,flame,exposure,controls,effective};
}
for(const exit of ['close','look','document']){
 test('the bench keeps matched exposure and returns the physical camera on '+exit,async()=>{
  const {edits,state,room,flame,match,controls,effective}=cameraRoom();
  const close=room.retain();await room.apply({name:'studio',exposure:1.1});
  edits.apply('@exposure',{value:2});assert.equal(effective(),4.4);
  edits.undo();assert.equal(effective(),1.1);edits.redo();assert.equal(effective(),4.4);
  const saved=structuredClone(room.read());
  if(exit==='look')state.applyLook({name:'neutral',exposure:1.7});
  if(exit==='document')state.restoreDocument({name:'neutral',exposure:1.4});
  await close();
  assert.equal(Number(flame.value),0);
  assert.equal(match.checked,true);
  assert.equal(effective(),{close:1.2,look:1.7,document:1.4}[exit]);
  assert.equal(edits.undo(),false);
  const next=cameraRoom();next.flame.value='-1';next.match.checked=false;
  const release=next.room.retain();await next.room.apply(saved);
  assert.equal(next.effective(),4.4);assert.equal(next.match.checked,true);assert.equal(next.flame.value,'-1');
  await release();assert.equal(next.match.checked,false);assert.equal(next.flame.value,'-1');
  assert.equal(controls.read().independent,state.read().exposure);
 });
}
test('the ordinary slider and match toggle can change a draft without retuning the flame camera',async()=>{
 const {room,edits,controls,match,exposure,flame,effective}=cameraRoom();
 const close=room.retain();await room.apply({name:'studio',exposure:1.1});
 edits.begin('@exposure');exposure.value='2';exposure.dispatchEvent(new Event('input'));edits.commit();
 assert.equal(effective(),4.4);assert.equal(Number(flame.value),0);
 edits.begin('@exposure');match.checked=false;match.dispatchEvent(new Event('change'));edits.commit();
 assert.equal(controls.editorMatched(),true);
 assert.equal(effective(),1.1);edits.undo();assert.equal(effective(),4.4);edits.redo();
 edits.apply('@exposure',{value:1.9});const saved=structuredClone(room.read());
 await close();assert.equal(match.checked,true);assert.equal(effective(),1.2);
 const next=cameraRoom();const release=next.room.retain();await next.room.apply(saved);
 assert.equal(next.effective(),1.9);assert.equal(next.match.checked,false);
 await release();assert.equal(next.match.checked,true);
});
