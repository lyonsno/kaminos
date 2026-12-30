import assert from 'node:assert/strict';
import test from 'node:test';
import { createSceneEdits } from '../src/scene-edit-session.mjs';
import { installSceneControlHistory } from '../src/scene-control-history.mjs';
import { installRelativeNumberDrag } from '../src/scene-control-history.mjs';

class Control extends EventTarget {
  constructor(){super();this.style={};}
  fire(type, init = {}) {
    const event = new Event(type, { cancelable: true });
    for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { configurable: true, value });
    this.dispatchEvent(event);
    return event;
  }
}

function boundedNumber({min,max,step,value}) {
  const f=fixture();globalThis.document=new Control();globalThis.window=new Control();
  const input=f.control;input.type='number';input.min=String(min);input.max=String(max);input.value=String(value);
  f.value.flow=value;input.setPointerCapture=()=>{};input.hasPointerCapture=()=>false;
  input.addEventListener('input',()=>{f.value.flow=Number(input.value);});
  installRelativeNumberDrag({input,step});
  input.fire('pointerdown',{button:0,pointerId:1,clientX:100,clientY:50});
  return{...f,get value(){return f.value;},input,move:x=>input.fire('pointermove',{pointerId:1,clientX:x,clientY:50}),close(){input.fire('pointercancel');delete globalThis.document;delete globalThis.window;}};
}

test('bounded scrub reverses immediately after either limit without repaying excess motion',()=>{
  const f=boundedNumber({min:0,max:1,step:.01,value:.5});
  try{
    f.move(1100);assert.equal(Number(f.input.value),1);f.move(1097);assert.ok(Number(f.input.value)<1,'outward motion at max must not accumulate reversal debt');
    f.move(-1000);assert.equal(Number(f.input.value),0);f.move(-997);assert.ok(Number(f.input.value)>0,'outward motion at min must not accumulate reversal debt');
  }finally{f.close();}
});

test('bounded scrubs traverse the same fraction of their range despite different source steps',()=>{
  for(const [min,max,step] of [[0,1,.001],[-20,80,1],[100,10100,100]]){
    const f=boundedNumber({min,max,step,value:min});
    try{f.move(175);assert.ok(Math.abs((Number(f.input.value)-min)/(max-min)-.25)<1e-10,'75px should traverse a quarter of the bounded range');}
    finally{f.close();}
  }
});

test('fine dragging scales range speed and still makes one reversible history gesture',()=>{
  const f=boundedNumber({min:0,max:1,step:.01,value:.5});
  try{
    f.input.fire('pointermove',{pointerId:1,clientX:175,clientY:50,shiftKey:true});assert.ok(Math.abs(Number(f.input.value)-.525)<1e-10);
    f.move(250);assert.ok(Math.abs(Number(f.input.value)-.775)<1e-10);f.input.fire('pointerup');assert.equal(f.edits.state().undoCount,1);
    f.edits.undo();assert.equal(f.value.flow,.5);assert.equal(f.edits.state().active,null);f.edits.redo();assert.ok(Math.abs(f.value.flow-.775)<1e-10);assert.equal(f.edits.state().undoCount,1);
  }finally{f.close();}
});

test('mixed fine and normal drag counts only effective travel and retains an unsnapped start',()=>{
  const f=boundedNumber({min:0,max:3,step:1,value:.25});
  try{
    f.move(150);
    assert.equal(Number(f.input.value),1);
    f.input.fire('pointermove',{pointerId:1,clientX:50,clientY:50,shiftKey:true});
    assert.equal(Number(f.input.value),1);
    f.move(10);
    assert.equal(Number(f.input.value),.25);
    f.input.fire('pointerup');
    assert.equal(f.edits.state().undoCount,0);
  }finally{f.close();}
});

test('returning to a fractional pointer origin uses the original value',()=>{
  const input=new Control();
  input.ownerDocument=new Control();
  input.ownerDocument.defaultView=new Control();
  input.value='0';input.setPointerCapture=()=>{};
  const drag=installRelativeNumberDrag({input,step:.01});
  try{
    input.fire('pointerdown',{button:0,pointerId:1,clientX:1.2,clientY:50});
    for(const clientX of [8.2,44.483,1.2])input.fire('pointermove',{pointerId:1,clientX,clientY:50});
    assert.equal(Number(input.value),0);
    // Seven pixels, one more at fine sensitivity, then back eight.
    for(const [clientX,shiftKey] of [[8.2,false],[18.2,true],[10.2,false]])
      input.fire('pointermove',{pointerId:1,clientX,clientY:50,shiftKey});
    assert.equal(Number(input.value),0);
  }finally{drag.dispose();}
});

test('coarse drag hints still reach fractional limits exactly',()=>{
  for(const [min,max] of [[.1,1.3],[-1.3,-.1]]) {
    const f=boundedNumber({min,max,step:1,value:(min+max)/2});
    try {f.move(1100);assert.equal(Number(f.input.value),max);f.move(-1000);assert.equal(Number(f.input.value),min);}
    finally {f.close();}
  }
});

function fixture(admit = () => {}, onError = () => {}) {
  let value = { recipe: { enabled: true, outerRadius: 0.8 }, radius: 0.24, flow: 0.8 };
  const control = new Control();
  control.type = 'range';
  const edits = createSceneEdits({ read: () => null, write() {}, admit });
  edits.register('@burner', {
    read: () => structuredClone(value),
    write: next => { value = structuredClone(next); },
    check: next => {
      if (!Number.isFinite(next?.radius) || !Number.isFinite(next?.flow) || !Number.isFinite(next?.recipe?.outerRadius)) {
        throw new Error('burner history values must be finite');
      }
      return structuredClone(next);
    },
  });
  const history = installSceneControlHistory({
    controls: [control], edits, id: '@burner', label: 'Adjust Burner',
    read: () => structuredClone(value), write: next => { value = structuredClone(next); },
    onError,
  });
  return { control, edits, history, get value() { return value; }, set value(next) { value = structuredClone(next); } };
}

test('one continuous control gesture records once and undo/redo restore the whole burner state', () => {
  const f = fixture();
  const before = structuredClone(f.value);
  f.control.fire('pointerdown', { button: 0 });
  f.value.radius = 0.31;
  f.control.fire('input');
  f.value.radius = 0.39;
  f.control.fire('input');
  f.value.flow = 1.2;
  f.control.fire('change');

  assert.equal(f.edits.state().undoCount, 1);
  assert.equal(f.edits.undo(), true);
  assert.deepEqual(f.value, before);
  assert.equal(f.edits.redo(), true);
  assert.deepEqual(f.value, { ...before, radius: 0.39, flow: 1.2 });
});

test('unchanged controls add no entry and cancel restores the pre-gesture value', () => {
  const f = fixture();
  const before = structuredClone(f.value);
  f.control.fire('focusin');
  f.control.fire('change');
  assert.equal(f.edits.state().undoCount, 0);

  f.control.fire('pointerdown', { button: 0 });
  f.value.flow = 2;
  f.control.fire('input');
  f.control.fire('pointercancel');
  assert.deepEqual(f.value, before);
  assert.equal(f.edits.state().undoCount, 0);
});

test('keyboard slider steps each commit cleanly and Escape restores an uncommitted gesture', () => {
  const f = fixture();
  const before = structuredClone(f.value);
  f.control.fire('focusin');
  f.control.fire('keydown', { key: 'ArrowRight' });
  f.value.radius = 0.25;
  f.control.fire('input');
  f.control.fire('keyup', { key: 'ArrowRight' });
  assert.equal(f.edits.state().undoCount, 1);
  assert.equal(f.edits.undo(), true);
  assert.deepEqual(f.value, before);

  f.control.fire('keydown', { key: 'ArrowRight' });
  f.value.radius = 0.4;
  f.control.fire('keydown', { key: 'Escape' });
  assert.deepEqual(f.value, before);
  assert.equal(f.edits.state().undoCount, 0);
});

test('a change rejected by the shared edit gate is rolled back and reported', () => {
  let admitted = true, failure;
  const f = fixture(() => { if (!admitted) throw new Error('authoring action is busy'); }, error => { failure = error; });
  const before = structuredClone(f.value);
  f.control.fire('pointerdown', { button: 0 });
  f.value.radius = 0.5;
  admitted = false;
  f.control.fire('change');
  assert.deepEqual(f.value, before);
  assert.match(failure.message, /busy/);
  assert.equal(f.edits.state().undoCount, 0);
});

test('invalid live flame settings release history ownership after commit refusal', () => {
  let failure;
  const f = fixture(undefined, error => { failure = error; });
  const before = structuredClone(f.value);
  f.control.fire('pointerdown', { button: 0 });
  f.value.flow = NaN;
  f.control.fire('change');
  assert.deepEqual(f.value, before);
  assert.match(failure.message, /finite/);
  assert.equal(f.edits.state().active, null, 'saving and other edits must no longer see a live edit');
  assert.equal(f.history.state().pending, false);
  f.control.fire('pointerdown', { button: 0 });
  f.value.flow = 2;
  f.control.fire('change');
  assert.equal(f.edits.state().undoCount, 1);
  f.edits.undo();
  assert.deepEqual(f.value, before);
});

test('parameter preview occupies the shared edit session until commit and repeated typing starts a new gesture', () => {
  const f = fixture();
  f.control.fire('pointerdown', {button:0});
  f.value.flow=1.1;
  assert.equal(f.edits.state().active?.id, '@burner');
  assert.throws(()=>f.edits.undo(), /Finish the active/);
  f.control.fire('change');
  f.control.fire('beforeinput');
  f.value.flow=1.7;
  f.control.fire('change');
  assert.equal(f.edits.state().undoCount,2);
  f.edits.undo();assert.equal(f.value.flow,1.1);
});

test('a relative label drag suppresses the label click that would open a second empty edit',async()=>{
 const {installRelativeNumberDrag}=await import('../src/scene-control-history.mjs');
 const f=fixture(),grip=new Control();grip.style={};grip.setPointerCapture=()=>{};grip.hasPointerCapture=()=>false;
 f.control.setPointerCapture=()=>{};f.control.hasPointerCapture=()=>false;f.control.value='1';globalThis.window=new Control();globalThis.document=new Control();
 try {
  installRelativeNumberDrag({grip,input:f.control,step:1});
  grip.fire('pointerdown',{button:0,pointerId:1,clientX:10});
  f.value.flow=2;grip.fire('pointermove',{clientX:14});grip.fire('pointerup');
  const click=grip.fire('click');
  if(!click.defaultPrevented)f.control.fire('focusin'); // browser label activation
  assert.equal(f.edits.state().active,null);
  assert.equal(f.edits.undo(),true);
 }finally{delete globalThis.window;delete globalThis.document;}
});


test('number body drags from its starting value, while a click enters typing',async()=>{
 const {installRelativeNumberDrag}=await import('../src/scene-control-history.mjs');
 const f=fixture(),grip=new Control();
 globalThis.window=new Control();globalThis.document=new Control();
 for(const el of [grip,f.control]) {el.style={};el.classList={add(){},remove(){}};el.dataset={};el.setPointerCapture=()=>{};el.hasPointerCapture=()=>false;}
 f.control.value='1';f.control.focus=()=>{document.activeElement=f.control;f.control.fire('focusin');};f.control.select=()=>{f.control.selected=true;};f.control.blur=()=>{document.activeElement=null;f.control.fire('blur');};
 f.control.addEventListener('input',()=>{f.value.flow=Number(f.control.value);});
 try {
  const attributes=new Set();f.control.setAttribute=name=>attributes.add(name);f.control.removeAttribute=name=>attributes.delete(name);
  installRelativeNumberDrag({grip,input:f.control,step:.1});
  f.control.fire('pointerdown',{button:0,pointerId:1,clientX:200});
  assert.equal(f.control.value,'1','press position must not change the value');
  assert.ok(attributes.has('data-number-drag-active'),'keyboard ownership starts on press');
  f.control.fire('pointermove',{pointerId:1,clientX:210});f.control.fire('pointerup',{pointerId:1});f.control.fire('click');
  assert.ok(!attributes.has('data-number-drag-active'),'release clears keyboard ownership');
  assert.equal(f.value.flow,2);assert.equal(f.edits.state().undoCount,1);assert.equal(f.edits.state().active,null);
  f.edits.undo();assert.equal(f.value.flow,.8);
  f.control.fire('pointerdown',{button:0,pointerId:2,clientX:203});f.control.fire('pointerup',{pointerId:2});f.control.fire('click');
  assert.ok(!attributes.has('data-number-drag-active'),'click-to-type also releases drag ownership');
  assert.equal(f.control.selected,true);assert.equal(f.control.readOnly,false);assert.equal(document.activeElement,f.control);
 } finally{delete globalThis.window;delete globalThis.document;}
});

test('locked scrub uses movement deltas when screen coordinates stop changing', async () => {
 const {installRelativeNumberDrag}=await import('../src/scene-control-history.mjs');
 const input=new Control(),doc=new Control();globalThis.document=doc;globalThis.window=new Control();
 input.ownerDocument=doc;input.value='1';input.setPointerCapture=()=>{};input.hasPointerCapture=()=>false;
 input.requestPointerLock=()=>{doc.pointerLockElement=input;doc.fire('pointerlockchange');};
 doc.exitPointerLock=()=>{doc.pointerLockElement=null;doc.fire('pointerlockchange');};
 try {
  installRelativeNumberDrag({input,step:.1});
  input.fire('pointerdown',{button:0,pointerId:1,clientX:100,clientY:50});
  input.fire('pointermove',{pointerId:1,clientX:104,clientY:50});
  doc.fire('mousemove',{clientX:104,clientY:50,movementX:20,movementY:0});
  assert.equal(Number(input.value),3.4);
  doc.fire('mouseup',{button:0});
  assert.equal(doc.pointerLockElement,null);
 }finally{delete globalThis.document;delete globalThis.window;}
});

test('pointer capture released during lock acquisition does not cancel the numeric edit', () => {
 const f=boundedNumber({min:0,max:1,step:.01,value:.5});
 const doc=globalThis.document;
 f.input.ownerDocument=doc;
 f.input.requestPointerLock=()=>{
   // Browser lock ownership changes before the queued pointerlockchange event.
   doc.pointerLockElement=f.input;
   f.input.fire('lostpointercapture',{pointerId:1});
 };
 doc.exitPointerLock=()=>{doc.pointerLockElement=null;doc.fire('pointerlockchange');};
 try {
   f.move(115);
   assert.equal(f.value.flow,.55,'lock handover must retain the live preview');
   assert.equal(f.edits.state().active.id,'@burner','handover must keep its transaction');
   doc.fire('pointerlockchange');doc.fire('mouseup',{button:0});
   assert.equal(f.edits.state().undoCount,1);assert.equal(f.value.flow,.55);
   f.edits.undo();assert.equal(f.value.flow,.5);f.edits.redo();assert.equal(f.value.flow,.55);
 } finally {f.close();}
});

test('compact numeric presentation retains useful scale without trailing noise',async()=>{
 const module=await import('../src/scene-control-history.mjs');
 assert.equal(typeof module.formatAuthoringNumber,'function');
 assert.equal(module.formatAuthoringNumber('0.123456789'),'0.123');
 assert.equal(module.formatAuthoringNumber('1234.56789'),'1230');
 assert.equal(module.formatAuthoringNumber('0.0000123456'),'0.0000123');
 assert.equal(module.formatAuthoringNumber('1.0000000000000002'),'1');
});

test('transform fields keep a fixed number of decimals instead of three significant figures',async()=>{
 const {formatAuthoringNumber}=await import('../src/scene-control-history.mjs');
 assert.equal(formatAuthoringNumber('12.3456789',3),'12.346');
 assert.equal(formatAuthoringNumber('-1234.5',3),'-1234.5','large positions keep their integer digits');
 assert.equal(formatAuthoringNumber('1.0000000000000002',3),'1');
 assert.equal(formatAuthoringNumber('-0.0001',3),'0','rounding to zero must not show a sign');
 assert.equal(formatAuthoringNumber('',3),'');
 const {readFileSync}=await import('node:fs');
 const index=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 for(const field of ['position.x','position.y','position.z','rotation.x','scale.z']){
  const tag=index.match(new RegExp(`<input[^>]*data-transform-field="${field.replace('.','\\.')}"[^>]*>`))?.[0]||'';
  assert.match(tag,/data-display-decimals="\d"/,`${field} declares its display decimals`);
 }
 const source=readFileSync(new URL('../src/scene-control-history.mjs',import.meta.url),'utf8');
 assert.match(source,/formatAuthoringNumber\(value,\s*input\.dataset\??\.displayDecimals\)/,'the display overlay honours the declared decimals');
});

test('typing into a numeric field starts from a tidy value, not float noise',async()=>{
 const {installRelativeNumberDrag}=await import('../src/scene-control-history.mjs');
 const doc=new Control();globalThis.document=doc;globalThis.window=new Control();
 try {
  for(const [raw,shown] of [['-1.234567891234','-1.234568'],['1.0000000000000002','1'],['0.5','0.5'],['1234.56789','1234.568']]){
   const input=new Control();input.type='number';input.value=raw;input.ownerDocument=doc;
   installRelativeNumberDrag({input,step:.01});
   input.fire('focus');
   assert.equal(input.readOnly,false);
   assert.equal(input.value,shown,`editing ${raw}`);
  }
 }finally{delete globalThis.document;delete globalThis.window;}
});

test('late pointer-lock acquisition is released after the gesture already ended',async()=>{
 const {beginContinuousPointer}=await import('../src/continuous-pointer.mjs');
 const doc=new Control(),target={ownerDocument:doc};doc.defaultView={};let complete,exits=0;
 target.requestPointerLock=()=>new Promise(resolve=>complete=resolve);
 doc.exitPointerLock=()=>{exits++;doc.pointerLockElement=null;doc.fire('pointerlockchange');};
 const pointer=beginContinuousPointer(target,{x:0,y:0},{move(){assert.fail('ended gesture moved');}});
 pointer.request();pointer.stop();doc.pointerLockElement=target;doc.fire('pointerlockchange');complete();
 await Promise.resolve();assert.equal(exits,1);assert.equal(doc.pointerLockElement,null);
});

test('browser unlock cancels once and a denied lock leaves bounded dragging available',async()=>{
 const {beginContinuousPointer}=await import('../src/continuous-pointer.mjs');
 const doc=new Control(),target={ownerDocument:doc};doc.defaultView={};let lost=0,unavailable=0;
 target.requestPointerLock=()=>{doc.pointerLockElement=target;doc.fire('pointerlockchange');};doc.exitPointerLock=()=>{doc.pointerLockElement=null;doc.fire('pointerlockchange');};
 const p=beginContinuousPointer(target,{x:0,y:0},{move(){},lost(){lost++;}});p.request();doc.exitPointerLock();p.stop();assert.equal(lost,1);
 target.requestPointerLock=()=>Promise.reject(Error('denied'));
 const denied=beginContinuousPointer(target,{x:0,y:0},{move(){},unavailable(){unavailable++;}});denied.request();await new Promise(resolve=>setImmediate(resolve));assert.equal(denied.locked,false);assert.equal(unavailable,1);denied.stop();
});

test('Escape from typed parameter cancels before blur can commit it',async()=>{
 const {installRelativeNumberDrag}=await import('../src/scene-control-history.mjs');
 const f=fixture(),doc=new Control();globalThis.document=doc;globalThis.window=new Control();
 f.control.ownerDocument=doc;f.control.value='1';f.control.blur=()=>{doc.activeElement=null;f.control.fire('blur');};
 try {
  installRelativeNumberDrag({input:f.control,step:.1});
  doc.activeElement=f.control;f.control.readOnly=false;f.control.fire('focusin');
  const before=structuredClone(f.value);f.value.flow=2;f.control.value='2';f.control.fire('input');
  doc.fire('keydown',{key:'Escape'});
  assert.deepEqual(f.value,before);assert.equal(f.edits.state().undoCount,0);assert.equal(f.edits.state().active,null);
 }finally{delete globalThis.document;delete globalThis.window;}
});

test('one data control can select per-object targets without merging their histories',()=>{
 const input=new Control();let current='a',active=null,values={a:1,b:2},past=[];
 const edits={state:()=>({active}),begin(id){active={id,before:values[id]};},commit(){past.push({...active,after:values[active.id]});active=null;},cancel(){values[active.id]=active.before;active=null;}};
 installSceneControlHistory({controls:[input],edits,id:()=>current});
 input.fire('focusin');values.a=3;input.fire('change');current='b';input.fire('focusin');values.b=4;input.fire('pointercancel');
 assert.deepEqual(values,{a:3,b:2});assert.deepEqual(past,[{id:'a',before:1,after:3}]);assert.equal(active,null);
});

test('flame aperture refusal ends its scrub so further pointer motion cannot escape history',async()=>{
  const {readFileSync}=await import('node:fs');const vm=await import('node:vm');
  const index=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  const start=index.indexOf("  for(const scope of ['#burner-controls','#selected-flame-fields'");
  const setup=index.slice(start,index.indexOf('  edits.subscribe(()=>{',start));
  for(const [scale,initial,motions] of [[.8,.05,[-20,-25]],[2,.2,[35,40]]]){
    const doc=new Control();globalThis.document=doc;globalThis.window=new Control();
    const input=new Control();input.type='number';input.min='.02';input.max='.5';input.value=String(initial);input.dataset={authoringDragStep:'.01'};input.style={};input.setPointerCapture=()=>{};input.hasPointerCapture=()=>false;
    const row={querySelector:selector=>selector==='label'?input:null};input.closest=()=>row;
    doc.querySelectorAll=selector=>selector.startsWith('#selected-flame-fields')?[input]:[];
    let value=initial,inputs=0;const edits=createSceneEdits({read:()=>null,write(){}});
    edits.register('@flame-settings',{read:()=>({value}),write:next=>{value=next.value;input.value=String(value);},check:next=>{if(next.value*scale<.02||next.value*scale>.5)throw Error('invalid aperture');return next;}});
    const history=installSceneControlHistory({controls:[input],edits,id:'@flame-settings'});
    input.addEventListener('input',()=>{inputs++;const before=edits.state().active?.before;value=Number(input.value);if(before&&(value*scale<.02||value*scale>.5)){value=before.value;input.value=String(value);edits.cancel();}});
    try {
      vm.runInNewContext(setup,{document:doc,Number,installRelativeNumberDrag,authoringControlSessions:[history],edits});
      input.fire('pointerdown',{button:0,pointerId:1,clientX:0,clientY:0});
      for(const x of motions)input.fire('pointermove',{pointerId:1,clientX:x,clientY:0});
      input.fire('pointerup',{pointerId:1});
      assert.equal(value,initial,'continued motion retains the accepted source');assert.equal(Number(input.value),initial);assert.equal(inputs,1,'the refused scrub must stop emitting previews');assert.equal(edits.state().undoCount,0);assert.equal(edits.state().active,null);
    } finally {delete globalThis.document;delete globalThis.window;}
  }
});
