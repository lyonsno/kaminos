// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {MessageChannel} from 'node:worker_threads';
import * as THREE from '../lib/three.core.js';
import {sceneObjectTransformState} from '../src/scene-object-state.mjs';
import {createSceneLifecycle} from '../src/scene-lifecycle.mjs';
import {createWorkingScene} from '../src/working-scene.mjs';
import {createSceneWorkerAuthoring} from '../src/scene-worker-authoring.mjs';
import {captureSceneWorkerCamera,createSceneWorkerPage} from '../src/scene-worker-page.mjs';
import {createSceneRenderObjects} from '../src/scene-render-bootstrap.mjs';
import {createSceneWorkerClient,installSceneWorkerHost} from '../src/scene-worker-handoff.mjs';
import * as realKit from '../webgpu-inference-kit/src/core.js';
const {createWebGpuForegroundService}=realKit;
const module=await import('../src/scene-worker-runtime.mjs').catch(error=>{if(error.code!=='ERR_MODULE_NOT_FOUND')throw error;return {};});
function factory(options){assert.equal(typeof module.createSceneWorkerRuntimeFactory,'function','actual worker composition must return a retained shell before allocation');return module.createSceneWorkerRuntimeFactory(options);}
function fixture({failInitialize=false,failCleanup=false}={}){
 const calls=[],device={queue:{submit(){},onSubmittedWorkDone:async()=>calls.push('settled')},destroy:()=>calls.push('device.dispose')},shared={device,adapter:{},queue:device.queue};
 const signal=new AbortController().signal,context={signal,withFrames:run=>run(),assertCurrent(){signal.throwIfAborted();},report(){}};
 let owner=null,volumeOptions,objects,registered=false,cleanupFails=failCleanup;
 const sceneFrames={runForegroundFrame:run=>({...run(),sceneDrawn:true}),setForegroundServiceActive:()=>calls.push('foreground.active')};
 const sceneResources={frames:sceneFrames,commands:{'scene.read':()=>({registered})},foregroundCommands:{'scene.move':()=>{registered=true;return {moved:true};}},
  async initialize(){calls.push('scene.initialize');if(failInitialize)throw Error('scene allocation failed');},
  async attachVolume(input){assert.equal(input.volume,owner);calls.push('scene.attach');},
  applyFrameInputs(payload){calls.push(['input',payload]);},
  async retire(){calls.push('scene.dispose');if(cleanupFails){cleanupFails=false;throw Error('resource retirement failed');}}};
 const renderer={dispose:()=>calls.push('renderer.dispose')};
 const renderResources={renderer,pmremGenerator:{dispose:()=>calls.push('pmrem.dispose')},lighting:null,
  async initializeRenderer(){calls.push('renderer.initialize');},
  initializeLighting(){calls.push('lighting.initialize');this.lighting={};},
  resize(){calls.push('render.resize');},
  async retire(){if(this.lighting){calls.push('lighting.dispose');this.lighting=null;}this.pmremGenerator.dispose();renderer.dispose();},
 };
 const initializeScene=sceneResources.initialize;sceneResources.initialize=async function(ctx){await initializeScene.call(this,ctx);renderResources.initializeLighting(ctx);};
 const options={THREE,createSceneResources:input=>{assert.equal(input.sharedGpu,shared);assert.equal(input.renderResources,renderResources,'retain the actual renderer resource owner before domain initialization');calls.push('scene.shell');return sceneResources;},imageOptions:null,
  services:{createRenderResources:input=>{assert.equal(input.readSharedGpu(),shared);calls.push('render.shell');return renderResources;},requestDevice:async()=>{calls.push('acquire');return shared;},kit:{createWebGpuForegroundService},
   createRenderObjects:input=>(objects=createSceneRenderObjects(input)),
   createVolume:input=>{volumeOptions=input;owner={setActive:async active=>{input.presentationSurface.setActive(active);calls.push(['volume.active',active]);},setControls:input=>{calls.push(['controls',input]);if(input.resolution===0)throw Error('invalid grid');},dispose:()=>calls.push('volume.dispose'),
    foregroundGpuContext:()=>({device,queue:device.queue,renderer:'ordinary-volume',productFrameOwner:'prototype'}),
    renderSharedFrame:({service})=>{assert.equal(service.device,device);calls.push('volume.frame');return {flameDrawn:true};}};return owner;},
  }};
 const payload={sceneCanvas:{},volumeCanvas:{getContext(){}},viewport:{width:32,height:32,pixelRatio:1},flameControls:{resolution:16}};
 return {options,payload,context,calls,device,sceneResources,objects:()=>objects,volumeOptions:()=>volumeOptions};
}
// Use the real ordered edit, foreground mutation and page transport together.
// Rendering is controlled here so a skipped frame and a later edit draw can
// be distinguished without GPU or browser scheduling.
async function drawnScene(t){
 const f=fixture(),scene=createWorkingScene(),camera=new THREE.PerspectiveCamera(50,1,.1,100),target=new THREE.Vector3();
 camera.position.z=5;camera.updateProjectionMatrix();
 for(const [id,z] of [['back',0],['front',1]]){
  const object=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshBasicMaterial());
  object.position.z=z;object.updateMatrixWorld();scene.put({id,object,type:'glb'});
  t.after(()=>{object.geometry.dispose();object.material.dispose();});
 }
 let blocked=false;
 const arrived=Promise.withResolvers();
 const ordinary={workingScene:scene,document:{session:{state:()=>({blocked,phase:'idle',filename:null})}},get camera(){return f.objects().camera;},visible:()=>true,readBounds:()=>null,
  materials:{read:()=>({}),check:x=>x,document:()=>({}),slots:()=>[]},
  authored:{membership:{attachHistory(){},clearHistoryTargets(){}},snapshot:()=>({selection:scene.selection,objects:scene.objects.map(({id,object})=>({id,x:object.position.x}))})}};
 const authoring=createSceneWorkerAuthoring({THREE,ordinary,editing:true});
 let drawn=true,next;
 const lifecycle=createSceneLifecycle({scene,roots:{detach(){},dispose(){}}});
 const commands={...authoring.asyncCommands,async 'scene.applyDocument'({saved,reject,lost,frontX=3,viewX=0},ctx){
  if(reject==='before'){blocked=true;throw Error('interrupted before clearing');}
  if(reject)throw Error('invalid document');
  const rows=scene.objects.map(row=>({...row,object:row.object.clone()}));
  await lifecycle.clear();scene.replaceObjects(rows);
  const front=scene.find('front').object;front.position.x=frontX;front.updateMatrixWorld();
  if(saved){
   const live=ordinary.camera;
   cameraTarget.set(viewX,0,0);live.position.x=viewX;live.lookAt(viewX,0,0);live.updateProjectionMatrix();live.updateMatrixWorld(true);
  }
  authoring.commands['scene.select']({ids:['back']},ctx);authoring.clear();
  if(lost==='cancel'){
   arrived.resolve();
   await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
   blocked=true;ctx.assertCurrent();
  }
  if(lost)throw Error('replacement reply lost');
  return {applied:true,ui:{...authoring.projection(),...(saved?{camera:captureSceneWorkerCamera(ordinary.camera,new THREE.Vector3(viewX,0,0))}:{})}};
 }};
 Object.assign(f.sceneResources,{ordinary,commands:{...commands,...f.sceneResources.commands},foregroundCommands:authoring.commands,projection:authoring.projection});
 f.sceneResources.frames.runForegroundFrame=run=>({...run(),sceneDrawn:drawn});
 let cameraTarget;
 const {port1,port2}=new MessageChannel(),make=factory({...f.options,createSceneResources(input){
  cameraTarget=input.cameraTarget;return f.options.createSceneResources(input);
 }});
 t.after(()=>{port1.close();port2.close();});
 const host=installSceneWorkerHost({port:port2,createRuntime:input=>make({...input,payload:{...input.payload,sceneCanvas:f.payload.sceneCanvas,volumeCanvas:f.payload.volumeCanvas}})});
 port1.terminate=()=>{};
 const canvas=()=>({transferControlToOffscreen:()=>new ArrayBuffer(8)});
 const page=createSceneWorkerPage({entryUrl:'/worker',createWorker:()=>port1,sceneCanvas:canvas(),volumeCanvas:canvas(),
  readViewport:()=>f.payload.viewport,readCamera:()=>captureSceneWorkerCamera(camera,target),readFlameControls:()=>f.payload.flameControls,
  requestAnimationFrame:fn=>{next=fn;return 1;},cancelAnimationFrame:()=>{}});
 t.after(()=>{page.disconnect();host.disconnect();});
 await page.start();
 const send=async(name,input)=>(await page.request(name,input).completion).output;
 async function draw(x=0,render=true){
  drawn=render;camera.position.x=target.x=x;camera.lookAt(target);
  const prior=page.read().frameCompletions;
  // Drain the transport without asking for fresh selection or document state.
  next();await send('scene.read');drawn=true;
  assert.equal(page.read().frameCompletions,prior+1);
  assert.equal(page.read().lastFrame.output.result.sceneDrawn,render);
 }
 const pick=async()=> (await send('scene.pick',{...page.readDrawnView(),ndc:{x:0,y:0},viewport:f.payload.viewport,extend:false})).value.pickedId;
 await draw();
 return {scene,draw,pick,send,page,camera,arrived,setDrawing:value=>{drawn=value;}};
}

test('Undo and Redo drawings reach the click before and after subsequent unchanged frames',async t=>{
 const {draw,pick,send,page,scene}=await drawnScene(t);
 assert.equal(await pick(),'front');
 await send('scene.transformComponent',{id:'front',field:'position.x',value:3});
 const x=()=>page.readDrawnView().pickScene.objects.find(row=>row.id==='front').world[12];
 assert.equal(x(),3);
 await send('scene.undo');assert.equal(scene.find('front').object.position.x,0);
 const restored=x();await draw();await draw();
 assert.equal(await pick(),'front');assert.equal(restored,0);
 await send('scene.redo');assert.equal(x(),3);assert.equal(await pick(),'back');
 await page.retire();
});

test('a foreground edit drawing after a skipped frame supplies its actual camera',async t=>{
 const {draw,pick,send,page}=await drawnScene(t);
 await draw(3,false);assert.equal(page.readDrawnView().camera.position[0],0);
 await send('scene.transformComponent',{id:'front',field:'position.x',value:3});
 assert.equal(await pick(),'front');
 assert.equal(page.readDrawnView().camera.position[0],3);
 await page.retire();
});

test('a foreground redraw through a changed near plane leaves only Back available to pick and move',async t=>{
 const {scene,draw,pick,send,page,camera}=await drawnScene(t);
 await send('scene.transformComponent',{id:'front',field:'position.z',value:2});
 camera.near=4;camera.updateProjectionMatrix();
 await draw(0,false);
 assert.equal(page.readDrawnView().camera.near,.1);
 await send('scene.select',{ids:['front']});
 assert.equal(page.readDrawnView().camera.near,4);
 const id=await pick(),before=sceneObjectTransformState(scene.find(id).object);
 const {token}=(await send('scene.placement',{phase:'begin',id,before})).value;
 await send('scene.placement',{phase:'preview',id,token,pose:{...before,position:[2,0,before.position[2]]}});
 await send('scene.placement',{phase:'commit',id,token});
 const positions=()=>scene.objects.map(row=>row.object.position.x);
 const moved=positions();await send('scene.undo');
 assert.deepEqual(moved,[2,0]);assert.deepEqual(positions(),[0,0]);assert.deepEqual(scene.selection.ids,['back']);
 await page.retire();
});

for(const saved of [true,false]){
 test('a click queued after load cannot select reused IDs from the old drawing, saved camera='+saved,async t=>{
  const {page,scene,send,pick,draw}=await drawnScene(t);
  const replacement=send('scene.applyDocument',{saved});
  const stale=pick();
  await replacement;
  await assert.rejects(stale,/clicked scene was replaced/);
  assert.deepEqual(scene.selection.ids,['back']);assert.equal(page.read().ui.history.undoCount,0);
  await draw();assert.equal(await pick(),'back');
  await page.retire();
 });
}

for(const saved of [false,true])for(const first of ['selection','undo','queued frame']){
 test('the first replacement draw permits picking after '+first+', saved='+saved,async t=>{
  const {page,send,draw,pick,setDrawing,scene}=await drawnScene(t);
  const replacement=send('scene.applyDocument',{saved,viewX:3});
  if(first==='queued frame'){
   const frame=draw();
   await replacement;await frame;
  }else{
   await replacement;assert.equal(page.readDrawnView(),null);
   if(!saved)await draw(0,false);
   if(first==='undo')setDrawing(false);
   await send('scene.select',{ids:['front']});
   if(first==='undo'){
    assert.equal(page.readDrawnView(),null);
    setDrawing(true);await send('scene.undo');
   }
  }
  const view=page.readDrawnView(),x=saved&&first!=='queued frame'?3:0;
  assert.equal(view?.camera.position[0],x);assert.equal(view.camera.target[0],x);
  assert.equal(view.pickScene.generation,scene.generation);
  const id=await pick();assert.equal(id,x?'front':'back');
  await send('scene.transformComponent',{id,field:'position.x',value:x+2});
  assert.equal(scene.find(id).object.position.x,x+2);
  await send('scene.undo');assert.equal(scene.find(id).object.position.x,x);
  assert.deepEqual(scene.selection.ids,[id]);await page.retire();
 });
}

test('an interrupted application can block save without changing membership',async t=>{
 const {page,draw,send,scene}=await drawnScene(t);
 await send('scene.select',{ids:['front']});
 const before=scene.generation;
 await assert.rejects(send('scene.applyDocument',{reject:'before'}),/interrupted/);
 await draw();
 assert.equal(scene.generation,before);assert.equal(page.read().ui.document?.blocked,true);
 assert.equal(page.read().ui.history.undoCount,1);
 await page.retire();
});

for(const edit of ['undo','redo','transformComponent','group']){
 test('canceled replacement followed immediately by '+edit+' retains session and drawing',async t=>{
  const {page,arrived,send,pick,draw,scene}=await drawnScene(t);
  await send('scene.select',{ids:['front']});
  const load=page.request('scene.applyDocument',{lost:'cancel'});
  await arrived.promise;load.cancel('interrupted load');
  await assert.rejects(load.completion,/interrupt|cancel/i);
  await send('scene.'+edit,{id:'front',ids:['front'],field:'position.x',value:4});
  assert.equal(page.read().ui.sceneGeneration,scene.generation);
  if(edit==='group'||edit==='transformComponent'){
   assert.equal(page.readDrawnView()?.pickScene.generation,scene.generation);
   assert.equal(await pick(),'back');
  }
  assert.equal(page.read().ui.document?.blocked,true);
  await draw();assert.equal(page.read().ui.document.blocked,true);
  await page.retire();
 });
}

test('a lost replacement reply cannot strand old selection and roots across later draws',async t=>{
 const {page,draw,send,pick,scene}=await drawnScene(t);
 await send('scene.select',{ids:['front']});
 const old=page.readDrawnView();
 await assert.rejects(send('scene.applyDocument',{lost:true}),/replacement reply lost/);
 await draw();await draw();
 assert.equal(page.read().ui.sceneGeneration,scene.generation);
 assert.deepEqual(page.read().ui.selection.ids,['back']);
 assert.equal(page.read().ui.history.undoCount,0);
 assert.equal(page.readDrawnView()?.pickScene.generation,scene.generation);
 assert.throws(()=>page.request('scene.pick',old),/scene was replaced/);
 assert.equal(await pick(),'back');
 await page.retire();
});

for(const first of ['select','undo'])for(const skipped of [false,true]){
 test('first '+first+' draw after a hold is usable before an ordinary frame, skipped='+skipped,async t=>{
  const {page,draw,send,pick,scene,setDrawing}=await drawnScene(t);
  const loading=send('scene.applyDocument',{});
  const queued=draw();
  page.holdFrames();await loading;await queued;
  assert.equal(page.readDrawnView(),null);
  page.resumeFrames();
  if(skipped)await draw(0,false);
  if(first==='undo'){
   setDrawing(false);await send('scene.select',{ids:['front']});setDrawing(true);
   assert.equal(page.readDrawnView(),null);
   await send('scene.undo');
  }else await send('scene.select',{ids:['back']});
  const view=page.readDrawnView();
  assert.equal(view?.pickScene.generation,scene.generation);
  assert.equal(await pick(),'back');
  await send('scene.transformComponent',{id:'back',field:'position.x',value:2});
  assert.equal(scene.find('back').object.position.x,2);
  await send('scene.undo');assert.equal(scene.find('back').object.position.x,0);
  assert.deepEqual(scene.selection.ids,['back']);await page.retire();
 });
}

test('a replacement with identical roots still supplies the first drawing',async t=>{
 const {page,send,pick}=await drawnScene(t);
 await send('scene.select',{ids:['back']});
 const stale=page.readDrawnView();
 await send('scene.applyDocument',{frontX:0});
 assert.equal(page.readDrawnView(),null);
 await send('scene.select',{ids:['back']});
 const fresh=page.readDrawnView();
 assert.deepEqual(fresh?.pickScene.objects,stale.pickScene.objects);
 assert.notEqual(fresh.pickScene.generation,stale.pickScene.generation);
 assert.throws(()=>page.request('scene.pick',stale),/clicked scene was replaced/);
 assert.equal(await pick(),'front');await page.retire();
});

test('a rejected document leaves the queued click on the unchanged drawing',async t=>{
 const {page,send,pick}=await drawnScene(t);
 const failure=assert.rejects(send('scene.applyDocument',{reject:true}),/invalid document/);
 const click=pick();await failure;assert.equal(await click,'front');
 await page.retire();
});

test('foreground edit receipts carry the transforms from the synchronous draw',async()=>{
 const f=fixture(),root=new THREE.Group();
 f.sceneResources.ordinary={workingScene:{objects:[{id:'cube',object:root}],selection:{ids:[]}},visible:()=>true};
 f.sceneResources.frames.runForegroundFrame=run=>{
  const result=run();root.position.x=3;root.updateMatrixWorld(true);return {...result,sceneDrawn:true};
 };
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);
 try{
  const receipt=await runtime.requestMutation('scene.move',{},f.context,()=>runtime.foregroundCommands['scene.move']());
  assert.equal(receipt.foregroundReceipt.result.pickObjects?.[0]?.world[12],3);
 }finally{await runtime.retire(f.context);}
});
test('each draw reports changed pick roots, retaining unchanged poses across camera frames',async()=>{
 const f=fixture(),root=new THREE.Group();
 f.sceneResources.ordinary={workingScene:{objects:[{id:'cube',object:root}],selection:{ids:[]}},visible:()=>true};
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);
 const draw=async(input={now:1})=>(await runtime.requestFrame(input,f.context,()=>runtime.frame(input,f.context))).result.pickObjects;
 try{
  const first=await draw();assert.deepEqual(first?.map(row=>row.id),['cube']);
  assert.deepEqual(first[0].world,root.matrixWorld.toArray());
  assert.equal(await draw(),undefined);
  root.position.x=3;root.updateMatrixWorld(true);
  assert.equal((await draw())[0].world[12],3);assert.equal(first[0].world[12],0);
  assert.equal((await draw({now:2,needPickObjects:true}))[0].world[12],3);
  root.visible=false;assert.deepEqual(await draw(),[]);
 }finally{await runtime.retire(f.context);}
});
test('factory retains a shell before any allocation and composes one admitted ordinary frame',async()=>{
 const f=fixture(),runtime=factory(f.options)({payload:f.payload,lifecycle:{}});assert.deepEqual(f.calls,[]);assert.equal(runtime.host,null);
 await runtime.initialize(f.context);assert.equal(runtime.host.device,f.device);
 const options=f.volumeOptions();assert.equal(options.sharedGpuContext.device,f.device);assert.equal(options.frameScheduleOwner,'host');assert.equal(options.productFrameOwner,'prototype');
 assert.deepEqual(options.getControls(),f.payload.flameControls);assert.equal(options.presentationSurface.canvas,f.payload.volumeCanvas);
 const payload={now:1};const receipt=await runtime.requestFrame(payload,f.context,()=>runtime.frame(payload,f.context));
 assert.equal(receipt.status,'completed');assert.equal(receipt.result.flameDrawn,true);assert.equal(receipt.result.sceneDrawn,true);assert.equal(receipt.result.ui?.surfaces?.volume?.active,true);
 assert.deepEqual(f.calls.filter(Array.isArray).at(-1),['input',payload]);
 const mutation=await runtime.requestMutation('scene.move',{},f.context,()=>runtime.foregroundCommands['scene.move']());
 assert.equal(mutation.mutationApplied,true);assert.equal(runtime.commands['scene.read']().registered,true);
 await runtime.retire(f.context);assert.deepEqual(f.calls.slice(-6),['scene.dispose','volume.dispose','lighting.dispose','pmrem.dispose','renderer.dispose','device.dispose']);
});
test('failed scene initialization retains exact resources and retries only failed cleanup',async()=>{
 const f=fixture({failInitialize:true,failCleanup:true}),runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await assert.rejects(runtime.initialize(f.context),/scene allocation failed/);assert.equal(f.calls.includes('device.dispose'),false);
 await assert.rejects(runtime.retire(f.context),/resource retirement failed/);assert.equal(f.calls.includes('renderer.dispose'),false);
 await runtime.retire(f.context);assert.equal(f.calls.filter(x=>x==='acquire').length,1);assert.equal(f.calls.filter(x=>x==='scene.dispose').length,2);
 assert.equal(f.calls.filter(x=>x==='renderer.dispose').length,1);assert.equal(f.calls.filter(x=>x==='device.dispose').length,1);
});
test('scene command collision cannot replace model or reserved lifecycle operations',async()=>{
 const f=fixture();f.sceneResources.commands.initialize=()=>{};const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await assert.rejects(runtime.initialize(f.context),/reserved|collision/);await runtime.retire(f.context);
});

test('the composed model adapter keeps ordinary frame and edit admission live on its same app host',async t=>{
 const f=fixture();f.device.features=new Set(['shader-f16']);f.device.lost=new Promise(()=>{});let open,failStart,finish;
 const started=new Promise((resolve,reject)=>{open=resolve;failStart=reject;}),gate=new Promise(resolve=>{finish=resolve;});
 f.options.services.kit={...realKit,createWebGpuInferenceSession:async options=>{
  const session=await realKit.createWebGpuInferenceSession(options);
  return {...session,async close(){await session.close();f.calls.push('session.close');}};
 }};
 const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64'));
 f.options.imageOptions={weights:async()=>'/weights',deliver:async()=>({source:'/saved/image.png'}),encodePng:async()=>new Blob([png],{type:'image/png'}),
  createPipeline:()=>({load:async()=>{},destroy:async()=>f.calls.push('model.dispose'),generate:async input=>{
   await input.schedule.withForeground('model-cpu',async()=>{open();await gate;});
   return {rgba:new Uint8ClampedArray(4),width:1,height:1,timings:{}};
  }}),
 };
 const {port1,port2}=new MessageChannel();let runtime;const make=factory(f.options);
 const host=installSceneWorkerHost({port:port2,createRuntime:input=>(runtime=make({...input,payload:{...input.payload,sceneCanvas:f.payload.sceneCanvas,volumeCanvas:f.payload.volumeCanvas}}))});
 const client=createSceneWorkerClient({port:port1,sessionId:'composed-runtime'});
 t.after(()=>{finish();client.disconnect();host.disconnect();port1.close();port2.close();});
 // Recording canvas services stay local; this is CPU composition evidence, not a native canvas witness.
 await client.initialize({viewport:f.payload.viewport,flameControls:f.payload.flameControls}).completion;
 const model=client.request('image.generate',{prompt:'lantern',seed:1,size:256});model.completion.catch(failStart);
 await started;assert.equal(runtime.host.device,f.device);assert.equal(runtime.host.unsettledRuns().length,1);
 const frame=await client.request('frame',{now:2}).completion;assert.equal(frame.output.result.flameDrawn,true);assert.equal(frame.output.ui?.surfaces?.volume?.active,true);
 const edit=await client.request('scene.move',{}).completion;assert.equal(edit.output.mutationApplied,true);
 const controls=await client.request('flame.controls',{resolution:32}).completion;assert.equal(controls.output.mutationApplied,true);assert.equal(controls.output.value.acceptedControls.resolution,32);assert.equal(controls.output.ui?.surfaces?.volume?.active,true);
 finish();assert.equal((await model.completion).output.entry.source,'/saved/image.png');
 await client.request('retire').completion;assert.ok(f.calls.indexOf('model.dispose')<f.calls.indexOf('session.close'));
});

test('initialization cannot publish a scene without its frame-input consumer',async()=>{
 const f=fixture();delete f.sceneResources.applyFrameInputs;const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await assert.rejects(runtime.initialize(f.context),/frame input/);await runtime.retire(f.context);
});

test('frame viewport and authored controls reach the live readers without rewriting the boot payload',async()=>{
 const f=fixture();f.options.services.timeOrigin=1000;const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});await runtime.initialize(f.context);
 const input={now:20,timeOrigin:1500,viewport:{width:80,height:40,pixelRatio:2},camera:viewSnapshot([1,2,3])};
 await runtime.requestFrame(input,f.context,()=>runtime.frame(input,f.context));
 assert.equal(f.volumeOptions().presentationSurface.viewport().width,80);assert.equal(f.calls.findLast(row=>row[0]==='input')[1].now,520);
 assert.equal(f.payload.viewport.width,32,'accepted state is not mutable invocation input');
 assert.equal(typeof runtime.foregroundCommands['flame.controls'],'function');
 const accepted=runtime.foregroundCommands['flame.controls']({resolution:32},f.context);assert.equal(accepted.acceptedControls.resolution,32);
 assert.equal(f.volumeOptions().getControls().resolution,32);assert.equal(f.payload.flameControls.resolution,16);
 assert.throws(()=>runtime.foregroundCommands['flame.controls']({resolution:0},f.context),/invalid grid/);assert.equal(f.volumeOptions().getControls().resolution,32);
 await runtime.retire(f.context);
});

function viewSnapshot(position){const camera=new THREE.PerspectiveCamera(51,2,.1,300);camera.position.fromArray(position);camera.lookAt(0,0,0);return {type:'PerspectiveCamera',position:camera.position.toArray(),quaternion:camera.quaternion.toArray(),up:camera.up.toArray(),target:[0,0,0],fov:camera.fov,aspect:camera.aspect,near:camera.near,far:camera.far,zoom:camera.zoom,filmGauge:camera.filmGauge,filmOffset:camera.filmOffset,projectionMatrix:camera.projectionMatrix.toArray()};}
test('common factory applies initial and admitted camera snapshots to its actual scene camera',async()=>{
 const f=fixture();f.payload.camera=viewSnapshot([2,3,6]);const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});await runtime.initialize(f.context);
 assert.deepEqual(f.objects().camera.position.toArray(),[2,3,6]);
 const input={now:1,viewport:{width:80,height:40,pixelRatio:2},camera:viewSnapshot([-2,4,7])};
 await runtime.requestFrame(input,f.context,()=>runtime.frame(input,f.context));
 assert.deepEqual(f.objects().camera.position.toArray(),[-2,4,7]);assert.deepEqual(f.objects().camera.projectionMatrix.toArray(),input.camera.projectionMatrix);
 assert.equal(f.calls.filter(row=>row==='render.resize').length,1);await runtime.retire(f.context);
});

test('saved initialization controls apply before volume allocation through the same live admitted control owner',async t=>{
 const f=fixture();let inputs;const create=f.options.createSceneResources;
 f.options.createSceneResources=value=>{inputs=value;return create(value);};
 const initialize=f.sceneResources.initialize;
 f.sceneResources.initialize=async function(ctx){
  assert.equal(typeof inputs.applyFlameControls,'function','saved recipes must update accepted controls before allocating the volume');
  inputs.applyFlameControls({resolution:32},ctx);assert.equal(inputs.readFlameControls().resolution,32);
  assert.equal(f.volumeOptions(),undefined,'do not allocate a default field before applying saved dimensions');
  await initialize.call(this,ctx);
 };
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});t.after(()=>runtime.retire(f.context));await runtime.initialize(f.context);
 assert.equal(f.volumeOptions().getControls().resolution,32);assert.equal(f.payload.flameControls.resolution,16);
 runtime.foregroundCommands['flame.controls']({resolution:48},f.context);assert.equal(inputs.readFlameControls().resolution,48);
});


test('saved volume resources are prepared before first activation, and preparation failure never activates',async()=>{
 for(const fail of [false,true]){
  const f=fixture();f.sceneResources.prepareVolume=async({volume,context})=>{context.assertCurrent();assert.equal(volume.foregroundGpuContext().device,f.device);assert.equal(f.calls.some(row=>Array.isArray(row)&&row[0]==='volume.active'),false);f.calls.push('volume.prepare');if(fail)throw Error('saved source preparation failed');};
  const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
  if(fail){await assert.rejects(runtime.initialize(f.context),/saved source preparation failed/);assert.equal(f.calls.some(row=>Array.isArray(row)&&row[0]==='volume.active'),false);}
  else{await runtime.initialize(f.context);assert.ok(f.calls.indexOf('volume.prepare')<f.calls.findIndex(row=>Array.isArray(row)&&row[0]==='volume.active'));}
  await runtime.retire(f.context);
 }
});

test('scene without fire can keep its retained volume inactive at initialization',async()=>{
 const f=fixture();f.sceneResources.initialVolumeActive=false;const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);assert.deepEqual(f.calls.filter(row=>Array.isArray(row)&&row[0]==='volume.active'),[['volume.active',false]]);
 await runtime.retire(f.context);
});

test('current domain UI reaches serviced frame and edit receipts without reusing initializer progress',async()=>{
 const f=fixture();let phase='initial';f.sceneResources.readUi=()=>({lighting:{phase},surfaces:{volume:{visible:false}}});
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});await runtime.initialize(f.context);phase='live';
 const input={now:1},frame=await runtime.requestFrame(input,f.context,()=>runtime.frame(input,f.context));
 assert.equal(frame.result.ui.lighting?.phase,'live');assert.equal(frame.result.ui.surfaces.volume.visible,false);assert.equal(frame.result.ui.surfaces.volume.active,true);
 phase='edited';const edit=await runtime.requestMutation('scene.move',{},f.context,()=>runtime.foregroundCommands['scene.move']());
 assert.equal(edit.ui.lighting?.phase,'edited');assert.equal(edit.ui.surfaces.volume.visible,false);await runtime.retire(f.context);
});

test('actual domain constructor receives a live shared-device reader that clears after retirement',async()=>{
 const f=fixture();let input;const create=f.options.createSceneResources;f.options.createSceneResources=value=>{input=value;return create(value);};
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});await runtime.initialize(f.context);
 assert.equal(typeof input.readSharedGpu,'function','presentation recovery needs the current owner rather than the initial device snapshot');assert.equal(input.readSharedGpu().device,f.device);
 const read=input.readSharedGpu;await runtime.retire(f.context);assert.equal(read(),null);
});

test('worker retirement retries cutout cleanup before checking the host ledger',async()=>{
 const f=fixture();let release;
 f.options.meshOptions={availability:async()=>({status:'available'}),operation:{async recoverHeld(){release?.();},async retire(){}},persistence:{async retire(){}}};
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);
 await runtime.commands['mesh.read']({},f.context);
 release=runtime.host.retainUpload('cutout');
 await runtime.recoverHeldImage();
 assert.deepEqual(runtime.host.unsettledRuns(),[]);
 await runtime.retire(f.context);
});

test('worker composition registers TRELLIS on the same host and retains its owner after failed retirement',async()=>{
 const f=fixture();let failures=1,retirements=0;
 f.options.meshOptions={availability:async()=>({status:'available'}),operation:{run:async()=>{},async retire(){retirements++;if(failures-- >0)throw Error('model retirement held');}},persistence:{persist:async()=>{},retire:async()=>{}},lease:async()=>{throw Error('no model execution in composition check');}};
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});await runtime.initialize(f.context);
 try{assert.equal(typeof runtime.commands['mesh.generate'],'function','actual worker entry must register its model producer');
  const status=await runtime.commands['mesh.read']({},f.context);assert.equal(status.model,'trellis-page');assert.equal(status.state.status,'idle');
  await assert.rejects(runtime.retire(f.context),/model retirement held/);assert.equal(f.calls.includes('device.dispose'),false,'failed retirement retains the shared host/device');
  await runtime.retire(f.context);assert.equal(retirements,2);assert.equal(f.calls.filter(x=>x==='device.dispose').length,1);
 }finally{if(!f.calls.includes('device.dispose'))await runtime.retire(f.context);}
});

test('native loss of the shared rendering device invalidates the worker frame epoch',async()=>{
 const f=fixture(),epochs=[];
 const loss=Promise.withResolvers();
 f.device.lost=loss.promise;
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{invalidate:part=>epochs.push(part)}});
 await runtime.initialize(f.context);
 loss.resolve({reason:'unknown',message:'Device removed'});
 await loss.promise;
 assert.deepEqual(epochs,['device']);
 await runtime.retire(f.context);
});

test('intentional destruction during retirement leaves epoch advancement to the host',async()=>{
 const f=fixture(),epochs=[];
 const loss=Promise.withResolvers();
 f.device.lost=loss.promise;
 f.device.destroy=()=>loss.resolve({reason:'destroyed',message:'Device destroyed'});
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{invalidate:part=>epochs.push(part)}});
 await runtime.initialize(f.context);
 await runtime.retire(f.context);
 await loss.promise;
 assert.deepEqual(epochs,[]);
});

test('device recovery retains the scene and admits a frame only on the replacement host',async()=>{
 const f=fixture(),first=Promise.withResolvers(),second=Promise.withResolvers();
 f.device.lost=first.promise;
 const device={queue:{submit(){},async onSubmittedWorkDone(){}},lost:second.promise,destroy(){}};
 const shared={device,queue:device.queue};
 const initial=f.options.services.requestDevice;
 let asks=0,restored=false;
 f.options.services.requestDevice=()=>++asks===1?initial():shared;
 const build=f.options.services.createVolume;
 f.options.services.createVolume=input=>{
  const owner=build(input),gpu=input.sharedGpuContext;
  return Object.assign(owner,{isActive:()=>true,isSimulationPaused:()=>true,setSimulationPaused:flag=>assert.equal(flag,true),
   retireLostDevice(){},foregroundGpuContext:()=>({...gpu,active:true,productFrameOwner:'prototype'}),
   renderSharedFrame({service}){assert.equal(service.device,device);return {flameDrawn:true};}});
 };
 const render=f.options.services.createRenderResources;
 f.options.services.createRenderResources=input=>Object.assign(render(input),{async replaceRenderer(next){assert.equal(next,shared);}});
 Object.assign(f.sceneResources,{async prepareVolume(){},stopRendererResources(){},async releaseRendererPresentation(){},async restoreRendererPresentation(){},
  async releaseVolume(){},async reattachVolume(){restored=true;return {ui:{objects:[{id:'unsaved'}]}};}});
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{invalidate(){}}}),ctx={...f.context,activate(){}};
 await runtime.initialize(ctx);
 first.resolve({reason:'destroyed'});await first.promise;
 assert.equal(typeof runtime.commands['device.recover'],'function','register the worker recovery operation');
 await assert.rejects(runtime.commands['device.recover'](null,{...ctx,assertCurrent(){throw Error('stale');}}),/stale/);
 const result=await runtime.commands['device.recover'](null,ctx);
 assert.deepEqual(result.ui.objects,[{id:'unsaved'}]);assert.equal(restored,true);
 assert.equal(asks,2);assert.equal(runtime.host.device,device);
 assert.equal((await runtime.requestFrame({},ctx,()=>runtime.frame({},ctx))).result.flameDrawn,true);
 await runtime.retire(ctx);
});

test('saved scene bytes are decoded in the worker before domain preparation and invalid input fails before GPU acquisition',async()=>{
 const f=fixture(),data={objects:[{id:'kiln'}]};
 const phases=[];
 f.context.report=({phase})=>{if(phase)phases.push([phase,f.calls.includes('acquire')]);};
 f.payload.admission={sceneFile:'kiln.kaminos.json',body:new Blob([JSON.stringify(data)])};
 const create=f.options.createSceneResources;
 let received;
 f.options.createSceneResources=input=>{received=input.payload.admission;return create(input);};
 const runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);
 assert.deepEqual(phases.slice(0,3),[['Parsing saved scene',false],['Requesting GPU device',false],['Initializing renderer',true]]);
 assert.ok(phases.some(([phase])=>phase==='Preparing simulation resources'));
 assert.deepEqual(received.data,data);
 assert.equal(received.sceneFile,'kiln.kaminos.json');
 assert.equal(received.body,undefined);
 await runtime.retire(f.context);
 for(const body of ['{','null','false']){
  const bad=fixture();
  const reported=[];bad.context.report=({phase})=>reported.push(phase);
  bad.payload.admission={sceneFile:'broken.kaminos.json',body:new Blob([body])};
  await assert.rejects(factory(bad.options)({payload:bad.payload,lifecycle:{}}).initialize(bad.context),/broken.kaminos.json/);
  assert.deepEqual(bad.calls,[]);assert.deepEqual(reported,['Parsing saved scene']);
 }
});

test('worker retirement retries an absent shared queue fence before disposal',async()=>{
 const f=fixture(), runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);
 f.device.queue.onSubmittedWorkDone=()=>undefined;
 await assert.rejects(runtime.retire(f.context),/Promise/);
 assert.equal(f.calls.includes('device.dispose'),false);
 f.device.queue.onSubmittedWorkDone=async()=>{};
 await runtime.retire(f.context);
 assert.equal(f.calls.filter(x=>x==='device.dispose').length,1);
});

test('worker retirement checks the acquired generation even when the device wrapper changes',async()=>{
 const f=fixture(),runtime=factory(f.options)({payload:f.payload,lifecycle:{}});
 await runtime.initialize(f.context);
 const original=f.device.queue;
 let replaced=0;
 original.onSubmittedWorkDone=async()=>{throw Error('original still busy');};
 f.device.queue={...original,async onSubmittedWorkDone(){replaced++;}};
 await assert.rejects(runtime.retire(f.context),/original still busy/);
 assert.equal(f.calls.includes('device.dispose'),false);
 original.onSubmittedWorkDone=async()=>{};
 await runtime.retire(f.context);
 assert.equal(replaced,0);
 assert.equal(f.calls.filter(x=>x==='device.dispose').length,1);
});
