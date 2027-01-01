// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import {createSceneWorkerAuthoring} from '../src/scene-worker-authoring.mjs';
import {createWorkingScene} from '../src/working-scene.mjs';
import {mountSceneWorkerEditor} from '../src/scene-worker-editor-page.mjs';

function fixture(request,options={}){
 const listeners=new Map(),document={getElementById:()=>null,querySelectorAll:()=>[]};
 const window={addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener:type=>listeners.delete(type),history:{state:null,replaceState(){}}};
 const editor=mountSceneWorkerEditor({document,window,page:{request},readCamera:()=>({}),readUi:()=>null,...options});
 return {editor,window,listeners};
}
test('page editor forwards retained Add intent and awaits its accepted worker identity without private scene state',async()=>{
 let finish;const calls=[],f=fixture((operation,input)=>{calls.push({operation,input});return {completion:new Promise(resolve=>{finish=resolve;})};});
 try{
  assert.equal(typeof f.editor.importAsset,'function','asset drawer needs the canonical worker editor admission method');
  const asset={source:'/api/read?root=generated-meshes&path=mesh.glb',generation:{runId:'kept'},provenance:{job:'existing'}};
  const task=f.editor.importAsset(asset);assert.deepEqual(calls,[{operation:'scene.importAsset',input:asset}]);
  assert.equal(f.editor.edits.state().pending,1);
  finish({output:{objectId:'accepted',mutationApplied:true,ui:{history:{undoCount:1}}}});
  assert.equal((await task).objectId,'accepted');assert.equal(f.editor.edits.state().pending,0);
 }finally{f.editor.dispose();}
});
test('an applied failure refreshes canonical editor state and still rejects without resubmitting the edit',async()=>{
 const calls=[],error=Object.assign(Error('presentation failed'),{mutationApplied:true});
 const f=fixture((operation,input)=>{calls.push(operation);return {completion:operation==='scene.importAsset'?Promise.reject(error):Promise.resolve({output:{ui:{objects:[],history:{undoCount:1}}}})};});
 try{
  assert.equal(typeof f.editor.importAsset,'function');
  await assert.rejects(f.editor.importAsset({source:'/retained.glb'}),value=>value===error);
  assert.deepEqual(calls,['scene.importAsset','scene.editorState']);assert.equal(f.editor.edits.state().pending,0);
 }finally{f.editor.dispose();}
});
test('material controls forward operations and worker gesture identity through the same page editor',async()=>{
 const calls=[],f=fixture((name,input)=>{calls.push({name,input});return {completion:Promise.resolve({output:{recipeId:'recipe',gestureId:'gesture',ui:{}}})};});
 try{
  assert.equal(typeof f.editor.materials?.create,'function','page material controls must use the worker service');
  const created=await f.editor.materials.create({objectId:'mesh',implementation:'standard-surface'});assert.equal(created.recipeId,'recipe');
  const begun=await f.editor.materials.begin({recipeId:'recipe'});await f.editor.materials.preview({gestureId:begun.gestureId,recipeId:'recipe',patch:{parameters:{roughness:.3}}});await f.editor.materials.commit({gestureId:begun.gestureId});
  assert.deepEqual(calls.map(row=>row.name),['scene.materialCreate','scene.materialBegin','scene.materialPreview','scene.materialCommit']);
  assert.equal(calls[2].input.gestureId,'gesture');assert.equal(f.editor.edits.state().pending,0);
 }finally{f.editor.dispose();}
});

test('Save As obtains worker document identity before prompting and retains it through name conflicts',async()=>{
 const calls=[],token={scope:'document-session',revision:7,loadGeneration:3,filename:'original.kaminos.json'};let saves=0;
 const f=fixture((name,input)=>{
  calls.push({name,input});
  return {completion:Promise.resolve({output:name==='scene.beginSave'?{saveIntent:token,filename:token.filename}:++saves===1?{ok:false,exists:'chosen.kaminos.json'}:{ok:true,filename:'chosen.kaminos.json',url:'http://localhost/#scene=chosen.kaminos.json'}})};
 },{requestFileName:async options=>{assert.equal(calls[0]?.name,'scene.beginSave','document identity must precede dialog interaction');if(!saves)assert.equal(options.defaultStem,'original');return 'chosen';}});
 try{
  await f.editor.save({saveAs:true,name:'prefilled',result:true});
  assert.equal(calls[0].name,'scene.beginSave','Save must obtain worker document identity before submitting bytes');
  calls.length=0;saves=0;
  assert.equal((await f.editor.save({saveAs:true,promptName:true,result:true})).ok,true);
  assert.deepEqual(calls.map(row=>row.name),['scene.beginSave','scene.save','scene.save']);
  assert.deepEqual(calls.slice(1).map(row=>row.input.saveIntent),[token,token]);
  assert.equal(calls[1].input.overwrite,false);assert.equal(calls[2].input.overwrite,true);
 }finally{f.editor.dispose();}
});

test('Add sends current camera and kind to the worker and returns accepted identity',async()=>{
 const calls=[],camera={target:[1,2,3]},f=fixture((op,input)=>{calls.push({op,input});return {completion:Promise.resolve({output:{objectId:'new-cube'}})};},{readCamera:()=>camera});
 try{
  assert.equal(typeof f.editor.addObject,'function');
  assert.equal((await f.editor.addObject('box')).objectId,'new-cube');
  assert.deepEqual(calls,[{op:'scene.addObject',input:{kind:'box',camera}}]);
 }finally{f.editor.dispose();}
});

function domNode(){
 return Object.assign(new EventTarget(),{style:{},children:[],dataset:{},attributes:{},append(...items){this.children.push(...items);},
  appendChild(item){this.append(item);return item;},replaceChildren(...items){this.children=items;},
  setAttribute(name,value){this.attributes[name]=value;},remove(){}});
}
test('worker status and pending edits keep outliner focus while actual scene and collapse changes refresh rows',()=>{
 const list=domNode(),group=domNode();
 const document={getElementById:id=>id==='scene-object-list'?list:id==='authoring-group-selection'?group:null,createElement:domNode,querySelectorAll:()=>[]};
 let ui={objects:[{id:'a',label:'A',type:'glb'},{id:'b',label:'B',type:'glb'}],selection:{ids:['a','b'],activeId:'a'}};
 const {editor}=fixture(()=>{},{document,readUi:()=>ui});
 try{
  editor.render(ui);
  const first=list.children[0];
  assert.equal(first.attributes['aria-pressed'],'true');
  assert.equal(group.disabled,false);
  editor.render({...ui,history:{undoCount:1}});
  assert.ok(list.children[0]===first,'history-only change discarded the focused object row');
  ui={...ui,groups:[{id:'pair',label:'Pair',objectIds:['a','b']}],objects:ui.objects.map(row=>({...row,groupId:'pair'}))};
  editor.render(ui);assert.equal(group.disabled,true);assert.equal(list.children.length,3);
  assert.equal(list.children[0].dataset.sceneGroupId,'pair');
  list.children[0].children[0].children[0].onclick({stopPropagation(){}});
  assert.equal(list.children.length,1);
  list.children[0].children[0].children[0].onclick({stopPropagation(){}});
  assert.equal(list.children.length,3);
  editor.render({...ui,selection:{ids:[],activeId:null}});
  assert.equal(list.children[1].attributes['aria-pressed'],'false');
 }finally{editor.dispose();}
});
test('water tick updates leave the object list alone until a new projection arrives',async()=>{
 const {mountSceneWorkerWaterControls}=await import('../src/scene-worker-water-controls.mjs');
 const root=domNode(),section=domNode(),document={getElementById:id=>id==='water-simulation-property-slot'?root:section,createElement:domNode};
 let reads=0;
 const objects=[{id:'tap',get type(){reads++;return 'local-liquid-emitter';}}];
 const selection={ids:['tap'],activeId:'tap'};
 const tick=step=>({objects,selection,water:{present:true,simulationMounted:true,host:{clock:{step}}}});
 const panel=mountSceneWorkerWaterControls({document,page:{},readUi:()=>null});
 try{
  panel.render({...tick(0),water:{present:false}});assert.equal(reads,0,'no water field needs no object scan');
  panel.render(tick(1));assert.equal(section.hidden,false);
  const before=reads;
  panel.render(tick(2));assert.equal(reads,before,'an advancing clock rescanned scene objects');
  assert.match(root.children[0].children[1].textContent,/tick 2$/);
  panel.render({...tick(3),selection:{ids:[]}});assert.equal(section.hidden,true);
  panel.render({...tick(4),objects:[{id:'tap',type:'glb'}]});assert.equal(section.hidden,true);
  panel.render({...tick(5),selection:{ids:['water-field']}});assert.equal(section.hidden,false);
 }finally{panel.dispose();}
});

test('Shift+D and the toolbar start placement while direct Duplicate remains immediate',async()=>{
 const requests=[],placements=[];
 const placement={active:()=>false,settled:()=>null,duplicate:()=>placements.push('translate')};
 const f=fixture((name,input)=>{requests.push({name,input});return {completion:Promise.resolve({output:{objectId:'copy'}})};},{readPlacement:()=>placement,readUi:()=>({sceneGeneration:7})});
 try{
  f.listeners.get('keydown')({key:'D',shiftKey:true,preventDefault(){},stopImmediatePropagation(){}});
  await f.window.kaminosSelection.duplicate({interactive:true});
  await f.editor.duplicate({id:'mesh',interactive:true});
  assert.deepEqual(placements,['translate','translate','translate']);
  assert.deepEqual(requests,[]);
  assert.equal((await f.editor.duplicate({id:'mesh'})).objectId,'copy');
  assert.deepEqual(requests,[{name:'scene.duplicate',input:{id:'mesh',sceneGeneration:7}}]);
 }finally{f.editor.dispose();}
});

function outlinerFixture(ids){
 const list=domNode(),errors=[],ctx={assertCurrent(){}};
 const document={getElementById:id=>id==='scene-object-list'?list:id.startsWith('transform-inspector-')?domNode():null,createElement:domNode,querySelectorAll:()=>[]};
 const scene=createWorkingScene();
 const put=id=>scene.put({id,type:'glb',label:id,object:new THREE.Object3D()});
 for(const id of ids)put(id);
 const ordinary={workingScene:scene,readBounds:()=>null,authored:{snapshot:()=>({
  objects:scene.objects.map(({id,type,label})=>({id,type,label})),selection:scene.selection,groups:scene.groups,
 })}};
 const {commands,projection}=createSceneWorkerAuthoring({THREE,ordinary});
 const mount=(request,options)=>fixture(request,{document,report:message=>errors.push(message),...options}).editor;
 return {list,scene,put,commands,projection,ctx,mount,errors};
}

for(const timing of ['outgoing','focused'])test('a transform field keeps its displayed document and target when '+timing,async()=>{
 const {scene,commands,projection,ctx,mount,errors}=outlinerFixture(['mesh']);
 scene.select(['mesh']);
 const input=Object.assign(domNode(),{dataset:{transformField:'position.x'}});
 const document={getElementById:id=>id.startsWith('transform-inspector-')?domNode():null,querySelectorAll:()=>[input]};
 const read=()=>({...projection(),objects:scene.objects.map(({id,type,object})=>({id,type,transform:{position:object.position.toArray()}}))});
 let ui=read();
 const editor=mount((op,input)=>{
  const output=commands[op](input,ctx);ui=read();
  return {completion:Promise.resolve({output})};
 },{document,readUi:()=>ui});
 const change=async x=>{input.value=String(x);input.dispatchEvent(new Event('change'));await new Promise(resolve=>setImmediate(resolve));};
 try{
  editor.render(ui);assert.equal(input.value,'0');assert.equal(input.disabled,false);
  document.activeElement=input;
  scene.invalidateArrivals();const object=new THREE.Object3D();object.position.x=-2;
  scene.put({id:'mesh',type:'glb',object});scene.select(['mesh']);
  if(timing==='focused'){ui=read();editor.render(ui);}
  await change(-9);
  assert.equal(object.position.x,-2);assert.equal(projection().history.undoCount,0);
  assert.match(errors[0],/scene was replaced/);
  document.activeElement=null;ui=read();editor.render(ui);
  assert.equal(input.value,'-2');await change(-3);
  assert.equal(object.position.x,-3);assert.equal(projection().history.undoCount,1);
 }finally{editor.dispose();}
});

test('Shift-clicking a nonactive outliner member preserves the active target',async()=>{
 const {list,scene,commands,projection,ctx,mount,errors}=outlinerFixture(['a','b','c']);
 scene.select(['a','b','c'],'a');
 let ui=projection();
 const editor=mount((op,input)=>{
  const output=commands[op](input,ctx);ui=output.ui;
  return {completion:Promise.resolve({output})};
 },{readUi:()=>ui});
 try{
  editor.render(ui);
  list.children.find(row=>row.dataset.sceneObjectId==='b').dispatchEvent(Object.assign(new Event('click'),{shiftKey:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(errors,[]);
  assert.deepEqual(ui.selection,{ids:['a','c'],activeId:'a'});
 }finally{editor.dispose();}
});

test('outliner choices compose in order while the first selection reply is outstanding',async()=>{
 const {list,scene,commands,projection,ctx,mount,errors}=outlinerFixture(['cube','light']);
 scene.select(['light']);
 const replies=[];
 let ui=projection();
 const editor=mount((op,input)=>{
  const output=commands[op](input,ctx),pending=Promise.withResolvers();
  replies.push(()=>{ui=output.ui;pending.resolve({output});});
  return {completion:pending.promise};
 },{readUi:()=>ui});
 try{
  editor.render(ui);
  const click=(id,shiftKey)=>list.children.find(row=>row.dataset.sceneObjectId===id)
   .dispatchEvent(Object.assign(new Event('click'),{shiftKey}));
  click('cube',false);await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(scene.selection.ids,['cube']);assert.deepEqual(ui.selection.ids,['light']);
  click('light',true);await new Promise(resolve=>setImmediate(resolve));
  for(const deliver of replies)deliver();
  await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(errors,[]);
  assert.deepEqual(ui.selection,{ids:['cube','light'],activeId:'light'});
  assert.equal(ui.history.undoCount,2);
  assert.deepEqual(commands['scene.undo']({},ctx).ui.selection.ids,['cube']);
  assert.deepEqual(commands['scene.undo']({},ctx).ui.selection.ids,['light']);
 }finally{editor.dispose();}
});

test('the worker outliner toggles the assembly before applying Shift to a child',async()=>{
 const {list,scene,commands,projection,ctx,mount}=outlinerFixture(['front','other']);
 scene.setGroups([{id:'burner',objectIds:['front'],assembly:{kind:'burner',roles:{front:'body'}}}]);
 let ui=projection();
 const editor=mount((op,input)=>{
  ui=commands[op](input,ctx).ui;
  return {completion:Promise.resolve({output:{ui}})};
 },{readUi:()=>ui});
 const click=async (id,shiftKey=false)=>{
  editor.render(ui);list.children.find(row=>row.dataset.sceneObjectId===id).dispatchEvent(Object.assign(new Event('click'),{shiftKey}));
  await new Promise(resolve=>setImmediate(resolve));
 };
 try{
  await click('other');await click('front',true);
  const both={ids:['other','@group:burner'],activeId:'@group:burner'};
  assert.deepEqual(ui.selection,both);
  await click('front',true);assert.deepEqual(ui.selection,{ids:['other'],activeId:'other'});
  assert.equal(ui.history.undoCount,3);
  assert.deepEqual(commands['scene.undo']({}, ctx).ui.selection,both);
  assert.deepEqual(commands['scene.redo']({}, ctx).ui.selection,ui.selection);
  await click('front');await click('front',true);assert.deepEqual(ui.selection.ids,[]);
 }finally{editor.dispose();}
});

for(const key of [null,'Enter',' '])test('after delayed cancellation the outliner applies '+(key===' '?'Space':key??'click')+' to the restored selection',async()=>{
 for(const target of ['copy','front'])for(const shiftKey of [true,false]){
  const {list,scene,commands,projection,ctx,mount,errors,put}=outlinerFixture(['light','front']);
  const sent=[];
  scene.setGroups([{id:'burner',objectIds:['front'],assembly:{kind:'burner',roles:{front:'body'}}}]);
  commands['scene.select']({ids:['light']},ctx);
  commands['scene.select']({ids:[]},ctx);
  assert.equal(commands['scene.undo']({},ctx).ui.history.redoCount,1);
  put('copy');scene.select(['copy']);
  let ui=projection();
  const cancel=Promise.withResolvers();
  const editor=mount((op,input)=>{
   ui=commands[op](input,ctx).ui;sent.push(ui.selection.ids);
   return {completion:Promise.resolve({output:{ui}})};
  },{readUi:()=>ui,readPlacement:()=>({settled:()=>cancel.promise})});
  try{
   editor.render(ui);
   const row=list.children.find(row=>row.dataset.sceneObjectId===target);
   const activation=Object.assign(new Event(key?'keydown':'click',{cancelable:true}),{key,shiftKey});
   row.dispatchEvent(activation);
   if(key)assert.equal(activation.defaultPrevented,true);
   await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(sent,[]);
   scene.forget('copy');scene.select(['light']);ui=projection();cancel.resolve();
   await new Promise(resolve=>setImmediate(resolve));
   if(target==='copy'){
    assert.deepEqual(sent,[]);assert.deepEqual(errors,[]);
    assert.equal(ui.selection.activeId,'light');assert.equal(ui.history.redoCount,1);
    continue;
   }
   const expected={ids:shiftKey?['light','@group:burner']:['@group:burner'],activeId:'@group:burner'};
   assert.deepEqual(sent,[expected.ids]);assert.deepEqual(errors,[]);
   assert.deepEqual(ui.selection,expected);assert.equal(ui.history.redoCount,0);
   assert.deepEqual(commands['scene.undo']({},ctx).ui.selection,{ids:['light'],activeId:'light'});
   assert.deepEqual(commands['scene.redo']({},ctx).ui.selection,expected);
  }finally{editor.dispose();}
 }
});
