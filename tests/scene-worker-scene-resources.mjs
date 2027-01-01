// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {readFileSync} from 'node:fs';
import * as THREE from '../lib/three.webgpu.js';
import {createSceneWorkerMutationBinding} from '../src/scene-worker-mutation-binding.mjs';
import {createSceneLightingGraph} from '../src/scene-lighting-graph.mjs';
registerHooks({resolve(specifier,context,next){
 const local={'three':'../lib/three.webgpu.js','three/webgpu':'../lib/three.webgpu.js','three/tsl':'../lib/three.tsl.js'}[specifier];
 return local?{url:new URL(local,import.meta.url).href,shortCircuit:true}:next(specifier,context);
}});
let api={};try{api=await import('../src/scene-worker-scene-resources.mjs');}catch(error){if(error.code!=='ERR_MODULE_NOT_FOUND'||error.url!==new URL('../src/scene-worker-scene-resources.mjs',import.meta.url).href)throw error;}
const context=()=>{const signal=new AbortController().signal;const ctx={signal,assertCurrent(){signal.throwIfAborted();},reports:[],report(value){this.reports.push(value);}};ctx.withFrames=async run=>run();ctx.commitForeground=async run=>({mutationApplied:true,value:run(ctx,{})});return ctx;};
const source='demos/material-recipes/two-finishes.glb',bytes=readFileSync(new URL('../'+source,import.meta.url));
const saved=(id='mesh')=>({version:8,objects:[{id,type:'glb',source,transform:{position:[1,2,3],rotation:[0,.4,0],scale:[2,1,1]},materials:{side:THREE.DoubleSide,transparent:true,opacity:.6}}],groups:[],activeObjectId:id,selectionIds:[id],
 environment:{name:'neutral',exposure:2,intensity:.7,showBackground:true,ground:{height:-2,color:'#123456'}},postprocessing:{sceneGI:{gain:3,radius:7}}});
function fixture({proxyOptions,createDomain,readAssetBytes,document=null,failInit=false,failRetire=false,domainOverrides={},postSceneDocument,liveShared=true}={}){
 assert.equal(typeof api.createSceneWorkerSceneResources,'function','actual ordinary scene constructor is required');
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(50,2,.1,200),events=[],targets=[];
 const renderer={toneMappingExposure:1,samples:4,getOutputBufferType:()=>THREE.HalfFloatType,capabilities:{getMaxAnisotropy:()=>8},isWebGPURenderer:true,hasFeature:()=>false,getDrawingBufferSize:v=>v.set(64,32),library:{fromMaterial:material=>material},backend:{get:()=>({texture:'actual-recorded-depth'})}};
 const pmremGenerator={fromEquirectangular:target,fromScene:target};const retained=[];
 function target(){const t={texture:new THREE.Texture(),releases:0,dispose(){this.releases++;events.push('map.dispose');}};targets.push(t);return t;}
 const renderResources={renderer,pmremGenerator,lighting:null,async initializeRenderer(){events.push('renderer.initialize');},resize(){},
  async retireLighting(){while(retained.length){await retained.at(-1).dispose?.();retained.pop();}this.lighting=null;},
  async retire(){await this.retireLighting();events.push('renderer.retire');},
  initializeLighting(){events.push('lighting');this.lighting=createSceneLightingGraph({...shell.lightingOptions,THREE,scene,camera,renderer:this.renderer,retain:resource=>retained.push(resource)});this.lighting.renderPipeline.render=()=>events.push('draw');return this.lighting;}};
 const device={queue:{submit(){},onSubmittedWorkDone:async()=>events.push('settle')},destroy(){events.push('device.destroy');}},ctx=context();let ordinary,cleanups=0,inputs=[];
 const domain={initialize(){events.push('domain.initialize');if(failInit)throw Error('domain construction denied');},prepareVolume(){events.push('domain.prepareVolume');},attachVolume(){events.push('domain.attachVolume');},reattachVolume(){events.push('domain.reattachVolume');},retire(){events.push('domain.retire');if(failRetire&&cleanups++===0)throw Error('domain cleanup held');},
  readFrameState:()=>({simInputs:{flame:{active:false},water:{active:false},ash:{active:false}},radianceReady:true,transportRequired:false}),
  readDrawSettings:()=>({waterVisible:true,flameHDRActive:false}),readDrawResources:()=>({waterFeature:{host:null}}),drawOperations:{beforeDraw(){},syncProxies(){}},
  document:{assertSupported(){},prepareDocument(){events.push('document.prepare');},beforeReplace(){},afterReplace(){}},assertRecordSupported:record=>{throw Error('No domain mount for '+record.type);},
  applyFrameInputs(input){inputs.push(input);},...domainOverrides};
 const payload={viewport:{width:64,height:32,pixelRatio:1},flameControls:{},preferences:null,location:{href:'http://localhost/?scene_worker=1'},admission:document?{data:document,plan:{}}:null};
 let shared={device,queue:device.queue};
 const cameraTarget=new THREE.Vector3();
 const shell=api.createSceneWorkerSceneResources({THREE,scene,camera,cameraTarget,renderer,pmremGenerator,renderResources,sharedGpu:shared,...(liveShared?{readSharedGpu:()=>shared}:{}),payload,viewport:()=>payload.viewport,lifecycle:{},readFlameControls:()=>({}),applyFlameControls(){},readAppHost:()=>null,
  createDomains(value){events.push('domain.shell');ordinary=value.ordinary;return createDomain?.(value)??domain;},services:{proxyOptions,...(postSceneDocument?{postSceneDocument}:{}),loadHDR:async()=>new THREE.Texture(),readAssetBytes:readAssetBytes??(async()=>bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength))}});
 return {shell,scene,camera,cameraTarget,events,targets,ctx,domain,renderer,renderResources,payload,device,ordinary:()=>ordinary,inputs,setShared:value=>{shared=value;}};
}
test('retained shell builds actual appearance, SSGI, display and ordinary frames without a page owner',async()=>{
 const f=fixture();assert.deepEqual(f.events,[]);assert.equal(f.scene.children.length,0);
 await f.shell.initialize(f.ctx);assert.equal(f.scene.children.some(o=>o.userData?.kaminosEditorHelper),false);
 assert(f.shell.ordinary.appearance.ground.isMesh);assert.equal(f.shell.ordinary.readSettings().gi.mode,'combined');
 assert.equal(f.renderResources.lighting.renderPipeline.renderer,f.renderer);assert(f.renderResources.lighting.sceneGI.source.isNode);
 assert.equal(f.ctx.reports.some(r=>r.ui?.initialization?.sceneApplied),false);
 await f.shell.prepareVolume({volume:{},context:f.ctx});await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 f.shell.applyFrameInputs({now:1},f.ctx);f.shell.frames.setForegroundServiceActive(true);
 const frame=f.shell.frames.runForegroundFrame(()=>({}));assert.equal(frame.sceneDrawn,true);assert(f.events.includes('draw'));
 assert.deepEqual(f.inputs,[{now:1}]);assert(f.events.indexOf('domain.prepareVolume')<f.events.indexOf('domain.attachVolume'));
 await f.shell.retire(f.ctx);assert.equal(f.shell.ordinary.appearance,null);
});
test('admitted worker draws refresh both SSGI passes once even on a stalled Three tick',async()=>{
 const f=fixture(),{shell,ctx,renderer}=f;
 const clock=new THREE.NodeFrame();
 clock.update();
 renderer._nodes={nodeFrame:clock};
 renderer.inspector=new THREE.InspectorBase().setRenderer(renderer);
 const info=renderer.info=new THREE.WebGPURenderer({canvas:{width:1,height:1}}).info;
 info.frame=clock.frameId;
 await shell.initialize(ctx);
 try{
  const {sceneGI,renderPipeline}=f.renderResources.lighting;
  const calls=[];
  for(const pass of [sceneGI.source,sceneGI.beauty])pass.updateBefore=frame=>{
   calls.push([pass.name,frame.frameId]);
   info.render.calls++;
   info.render.frameCalls++;
   info.update({isMesh:true},3,1);
  };
  renderPipeline.render=()=>{
   // Two consumers of each pass must see the same texture within a draw.
   for(const pass of [sceneGI.source,sceneGI.beauty,sceneGI.source,sceneGI.beauty])clock.updateBeforeNode(pass);
  };
  await shell.prepareVolume({volume:{},context:ctx});
  await shell.attachVolume({volume:{},appHost:{},context:ctx});
  shell.frames.setForegroundServiceActive(true);
  const draw=()=>shell.frames.runForegroundFrame(()=>({})).sceneDrawn;
  const expectDraw=(id,expectedCalls=2)=>{
   calls.length=0;
   const previous=info.render.calls;
   assert.equal(draw(),true);
   assert.deepEqual(calls,[[sceneGI.source.name,id],[sceneGI.beauty.name,id]]);
   assert.equal(info.frame,id);
   assert.equal(info.render.calls,previous+2);
   assert.equal(info.render.drawCalls,expectedCalls,'draws counted for frame '+id);
   assert.equal(info.render.frameCalls,expectedCalls);
   assert.equal(info.render.triangles,expectedCalls);
  };
  expectDraw(1);
  const frameState=f.domain.readFrameState;
  f.domain.readFrameState=()=>({...frameState(),radianceReady:false});
  assert.equal(draw(),false);
  assert.equal(clock.frameId,1);
  assert.equal(info.render.drawCalls,2);
  f.domain.readFrameState=frameState;
  expectDraw(2);
  expectDraw(3);
  // Three's animation callback already reset the counters. Keep earlier work on this tick.
  info.reset();
  clock.update();
  info.frame=clock.frameId;
  info.render.frameCalls++;
  info.update({isMesh:true},3,1);
  expectDraw(4,3);
  expectDraw(5);
  clock.update(); // Compilation advances NodeFrame without resetting info.
  expectDraw(6);
  info.autoReset=false;
  expectDraw(7,4);
  clock.update();
  expectDraw(8,6);
 }finally{await shell.retire(ctx);}
});
test('saved GLB reaches actual parser, registry, transform/material restore and lighting before applied marker',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});
 try{
 await f.shell.initialize(f.ctx);assert.equal(f.shell.ordinary.workingScene.objects.length,0);
 await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 const entry=f.shell.ordinary.workingScene.find('mesh');assert.equal(f.shell.ordinary.giProxies.get(entry.object)?.state,'not-generated','ordinary registration resolves the actual GI proxy selection');assert.equal(entry.object.parent,f.scene);assert.deepEqual(entry.object.position.toArray(),[1,2,3]);
 entry.object.traverse(n=>{if(n.isMesh){assert.equal(n.material.opacity,.6);assert.equal(n.material.side,THREE.DoubleSide);}});
 assert.equal(f.shell.ordinary.appearance.ground.position.y,-2);assert.equal(f.shell.ordinary.readSettings().gi.gain,3);assert.equal(f.renderer.toneMappingExposure,2);
 assert(f.ctx.reports.some(r=>r.ui?.initialization?.sceneApplied===true));
 const {prepareNavigationGeometry}=await import('../src/scene-navigation.mjs');
 await prepareNavigationGeometry(entry.object);
 entry.object.traverse(node=>{if(node.isMesh)assert.equal(typeof node.geometry.boundsTree?.raycast,'function');});
 const old=entry.object;await f.shell.commands['scene.applyDocument']({document:saved('replacement')},f.ctx);assert.equal(old.parent,null);
 assert.deepEqual(f.shell.ordinary.workingScene.objects.map(o=>o.id),['replacement']);
 await f.shell.retire(f.ctx);
 }finally{delete globalThis.self;}
});
test('startup identifies the pending lighting mesh before navigation and stops reporting after attachment',async()=>{
 globalThis.self=globalThis;
 const data=saved(),lookup=Promise.withResolvers(),waiting=Promise.withResolvers();
 data.objects[0].source='/api/read?root=generated-meshes&path=kiln.glb';
 const f=fixture({document:data,proxyOptions:{fetchJson(){waiting.resolve();return lookup.promise;}}});
 const phases=()=>f.ctx.reports.map(r=>r.phase).filter(Boolean);
 try{
  await f.shell.initialize(f.ctx);
  const load=f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
  try{
   await Promise.race([waiting.promise,load.then(()=>assert.fail('skipped lighting mesh lookup'))]);
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(phases().at(-1),'Preparing lighting meshes');
   assert.ok(phases().includes('Decoding scene geometry'));
   assert.ok(!f.ctx.reports.some(r=>r.ui?.initialization?.sceneApplied));
  }finally{lookup.resolve({levels:[]});await load;}
  assert.ok(phases().indexOf('Starting navigation indexing')>phases().indexOf('Preparing lighting meshes'));
  const startup=phases();
  await f.shell.commands['scene.applyDocument']({document:saved('replacement')},f.ctx);
  assert.deepEqual(phases(),startup);
 }finally{delete globalThis.self;await f.shell.retire(f.ctx);}
});
test('unmounted domain and unsupported presentation refuse before clearing registered roots',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});const prior=f.shell.ordinary.workingScene.find('mesh').object;
 const unsupported=saved('other');unsupported.objects[0].type='image';
 await assert.rejects(f.shell.commands['scene.applyDocument']({document:unsupported},f.ctx),/No domain mount/);
 f.domain.document.assertSupported=()=>{throw Error('Output mount missing');};
 await assert.rejects(f.shell.commands['scene.applyDocument']({document:saved('other')},f.ctx),/Output mount missing/);
 assert.equal(f.shell.ordinary.workingScene.find('mesh').object,prior);assert.equal(prior.parent,f.scene);await f.shell.retire(f.ctx);
 }finally{delete globalThis.self;}
});
test('failed initialization retains actual domain cleanup shell and retry never retires borrowed renderer',async()=>{
 const f=fixture({failInit:true,failRetire:true});await assert.rejects(f.shell.initialize(f.ctx),/domain construction denied/);
 await assert.rejects(f.shell.retire(f.ctx),/domain cleanup held/);await f.shell.retire(f.ctx);
 assert.equal(f.events.filter(v=>v==='domain.shell').length,1);assert.equal(f.events.filter(v=>v==='domain.retire').length,2);
 assert.equal(f.renderResources.renderer,f.renderer);assert.equal(f.ctx.reports.some(r=>r.ui?.initialization?.sceneApplied),false);
});

test('actual fire joins expose bloom, selection decoration and held lighting preparation',async()=>{
 const f=fixture({domainOverrides:{prepareFrame(){f.events.push('source.prepare');}}});await f.shell.initialize(f.ctx);
 assert.equal(f.shell.ordinary.bloom.read().signal,'physical-emission');assert(f.shell.ordinary.decorateOutput(THREE.TSL.vec4(1)).isNode);
 assert.equal(f.shell.ordinary.surfaceLighting,f.renderResources.lighting.sceneGI.surfaceLighting);
 const volume={setSceneLightingRebuildPending(value){f.events.push(['volume.hold',value]);}};
 await f.shell.prepareVolume({volume,context:f.ctx});await f.shell.attachVolume({volume,appHost:{},context:f.ctx});
 await f.shell.ordinary.lightingPreparation.setExternalHold(true);assert.equal(f.shell.ordinary.lightingPreparation.state().held,true);
 f.shell.frames.setForegroundServiceActive(true);assert.equal(f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn,false);
 await f.shell.ordinary.lightingPreparation.setExternalHold(false);assert.equal(f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn,true);
 assert(f.events.indexOf('source.prepare')<f.events.indexOf('draw'));assert(f.events.some(e=>Array.isArray(e)&&e[0]==='volume.hold'&&e[1]));await f.shell.retire(f.ctx);
});

test('failed initial document never publishes initialization markers and remains retireable',async()=>{
 const f=fixture({document:saved(),domainOverrides:{document:{assertSupported(){throw Error('Requested domain is absent');},prepareDocument(){},beforeReplace(){},afterReplace(){}}}});
 await f.shell.initialize(f.ctx);await assert.rejects(f.shell.attachVolume({volume:{},appHost:{},context:f.ctx}),/Requested domain/);
 assert.equal(f.ctx.reports.some(r=>r.ui?.initialization?.sceneApplied||r.ui?.initialization?.preferencesApplied),false);assert.equal(f.shell.ordinary.workingScene.objects.length,0);await f.shell.retire(f.ctx);
});

test('actual selection cleanup releases owned feedback while leaving authored geometry intact',async()=>{
 const {createSelectionFeedback}=await import('../src/scene-selection-feedback.mjs');const feedback=createSelectionFeedback(new THREE.PerspectiveCamera());
 const object=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardNodeMaterial());let disposed=0;
 object.geometry.addEventListener('dispose',()=>disposed++);object.material.addEventListener('dispose',()=>disposed++);
 feedback.update([{id:'owned-by-author',object}],['owned-by-author']);feedback.dispose();feedback.dispose();assert.equal(disposed,0);assert.equal(feedback.state().meshCount,0);
});


test('actual common factory draws dormant ordinary scene through the real Kit foreground service',async()=>{
 const {createSceneWorkerRuntimeFactory}=await import('../src/scene-worker-runtime.mjs');const kit=await import('../webgpu-inference-kit/src/core.js');
 const f=fixture({domainOverrides:{initialVolumeActive:false}}),shared=f.shell.ordinary.sharedGpu;
 const volume={setActive:async value=>f.events.push(['active',value]),setSceneLightingRebuildPending(){},
  foregroundGpuContext:()=>({active:false,device:null,queue:null,renderer:'ordinary-volume',productFrameOwner:'prototype'}),
  renderSharedFrame:()=>({flameDrawn:false}),dispose(){f.events.push('volume.dispose');}};
 const factory=createSceneWorkerRuntimeFactory({THREE,createSceneResources:input=>{assert.equal(input.renderResources,f.renderResources);assert.equal(input.sharedGpu.device,f.device);return f.shell;},
  services:{kit,requestDevice:async()=>shared,createRenderObjects:()=>({scene:f.scene,camera:f.camera}),createRenderResources:()=>f.renderResources,createVolume:()=>volume}});
 const runtime=factory({payload:{...f.payload,sceneCanvas:{},volumeCanvas:{getContext(){}}},lifecycle:{}});
 await runtime.initialize(f.ctx);assert(f.events.some(e=>Array.isArray(e)&&e[0]==='active'&&e[1]===false));
 assert(f.events.indexOf('domain.prepareVolume')<f.events.findIndex(e=>Array.isArray(e)&&e[0]==='active'));
 const input={now:16};const receipt=await runtime.requestFrame(input,f.ctx,()=>runtime.frame(input,f.ctx));
 assert.equal(receipt.status,'completed');assert.equal(receipt.result.sceneDrawn,true);assert.equal(receipt.result.flameDrawn,false);
 await runtime.retire(f.ctx);assert(f.events.indexOf('domain.retire')<f.events.indexOf('volume.dispose'));assert.equal(f.events.at(-1),'device.destroy');
});
test('actual worker host and Kit admit retained mesh and material history through their real ordered contexts',async()=>{
 globalThis.self=globalThis;
 const {MessageChannel}=await import('node:worker_threads');
 const {createSceneWorkerClient,installSceneWorkerHost}=await import('../src/scene-worker-handoff.mjs');
 const {createSceneWorkerRuntimeFactory}=await import('../src/scene-worker-runtime.mjs');const kit=await import('../webgpu-inference-kit/src/core.js');
 const f=fixture({document:saved(),domainOverrides:{initialVolumeActive:false}}),shared=f.shell.ordinary.sharedGpu;
 const volume={setActive:async()=>{},setSceneLightingRebuildPending(){},foregroundGpuContext:()=>({active:false,device:null,queue:null,renderer:'ordinary-volume',productFrameOwner:'prototype'}),renderSharedFrame:()=>({flameDrawn:false}),dispose(){}};
 const factory=createSceneWorkerRuntimeFactory({THREE,createSceneResources:()=>f.shell,
  services:{kit,requestDevice:async()=>shared,createRenderObjects:()=>({scene:f.scene,camera:f.camera}),createRenderResources:()=>f.renderResources,createVolume:()=>volume}});
 const {port1,port2}=new MessageChannel();
 const host=installSceneWorkerHost({port:port2,createRuntime:({lifecycle})=>factory({payload:{...f.payload,sceneCanvas:{},volumeCanvas:{getContext(){}}},lifecycle})});
 const client=createSceneWorkerClient({port:port1,sessionId:'actual-editing'});
 const call=async(name,input)=>(await client.request(name,input).completion).output;
 try{
  await client.initialize({}).completion;
  const add=await call('scene.importAsset',{source,fileName:'real-channel.glb'});assert.equal(add.mutationApplied,true);assert.equal(add.ui.history.undoCount,1);
  const mat=await call('scene.materialCreate',{objectId:add.objectId,implementation:'standard-surface'});assert.ok(mat.recipeId);assert.equal(mat.ui.history.undoCount,2);
  const begin=client.request('scene.materialBegin',{recipeId:mat.recipeId});const begun=(await begin.completion).output.value;
  assert.equal(begun.ui.materials.gesture.requestId,begin.requestId);assert.equal(begun.ui.materials.gesture.gestureId,begun.gestureId);
  await call('scene.materialCancel',{gestureId:begun.gestureId});
  assert.equal((await call('scene.undo')).ui.history.undoCount,1);
  assert.equal((await call('scene.undo')).ui.objects.some(row=>row.id===add.objectId),false);
  const redone=await call('scene.redo');assert.equal(redone.ui.objects.some(row=>row.id===add.objectId),true);
  assert.equal(host.read().phase,'active');await call('retire');
 }finally{client.disconnect();host.disconnect();port1.close();port2.close();delete globalThis.self;}
});

test('selected startup preferences reach actual ordinary bloom and GI before initialization markers',async()=>{
 const f=fixture();f.payload.preferences={schema:'kaminos.preferences.v1',sceneDefaults:{environment:{name:'neutral',exposure:1.7,intensity:.8,showBackground:true},postprocessing:{sceneGI:{gain:4},bloom:{enabled:true,radius:.2,strength:.3,threshold:.4,composeFlame:true}}}};
 await f.shell.initialize(f.ctx);assert.equal(f.shell.ordinary.readSettings().gi.gain,4);assert.equal(f.shell.ordinary.bloom.read().settings.radius,.2);assert.equal(f.renderer.toneMappingExposure,1.7);
 assert.equal(f.ctx.reports.some(r=>r.ui?.initialization?.preferencesApplied),false);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});assert(f.ctx.reports.some(r=>r.ui?.initialization?.preferencesApplied));await f.shell.retire(f.ctx);
});


test('missing live simulator state refuses instead of drawing with an implicit inactive plan',async()=>{
 const f=fixture({domainOverrides:{readFrameState:()=>({radianceReady:true,transportRequired:false})}});
 await assert.rejects(f.shell.initialize(f.ctx),/simulator state/);await f.shell.retire(f.ctx);
});


test('current UI reads include asynchronous lighting status and transport visibility without retaining an initializer',async()=>{
 const f=fixture({domainOverrides:{readUi:()=>({fireLighting:{status:'current'},surfaces:{volume:{visible:false}}})}});
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 f.shell.ordinary.appearance.environment.select('neutral');await f.shell.ordinary.appearance.environment.whenSettled();
 const ui=f.shell.readUi();assert.equal(ui.environmentLoading.quality,'full');assert.equal(ui.environmentLoading.mapName,'neutral');
 assert.equal(ui.surfaces.volume.visible,false);assert.equal(ui.surfaces.scene.active,true);assert.equal(ui.objects,undefined,'full registry must not be serialized on every frame');
 assert.equal(ui.fireLighting.status,'current');await f.shell.retire(f.ctx);assert.equal(f.shell.readUi().surfaces.scene.active,false);
});

test('fire contribution retains receiver cleanup ownership even when ordinary display caches it',async()=>{
 let disposed=0;const pass={outputNode:THREE.TSL.vec4(1),update(){},renderShadows(){},dispose(){disposed++;}};
 const f=fixture({domainOverrides:{readFrameState:()=>({simInputs:{flame:{active:false},water:{active:false},ash:{active:false}},radianceReady:true,transportRequired:false,fireLightFieldRoute:true}),
 createFireLightReceiver:()=>pass,retire(){pass.dispose();}}});
 await f.shell.initialize(f.ctx);assert.equal(f.shell.ordinary.output.fireLightFieldPass,pass);await f.shell.retire(f.ctx);assert.equal(disposed,1);
});

test('negative or asynchronous startup support cannot claim preference application',async()=>{
 for(const result of [false,Promise.resolve()]){
  const f=fixture({domainOverrides:{document:{assertSupported:()=>result,prepareDocument(){},beforeReplace(){},afterReplace(){}}}});
  f.payload.preferences={schema:'kaminos.preferences.v1',sceneDefaults:{environment:{name:'neutral',exposure:1.7,intensity:.8}}};
  await assert.rejects(f.shell.initialize(f.ctx),/support|synchronous/);assert.equal(f.ctx.reports.some(r=>r.ui?.initialization?.preferencesApplied),false);await f.shell.retire(f.ctx);
 }
});

test('actual merged domain route chooses distributed ground after domain initialization',async()=>{
 let prepared=false;
 const f=fixture({domainOverrides:{initialize(){prepared=true;},readRouteParams:()=>new URLSearchParams(prepared?'volume_light_field_distributed=1':'')}});
 await f.shell.initialize(f.ctx);assert.equal(f.shell.ordinary.appearance.ground.geometry.type,'RingGeometry');await f.shell.retire(f.ctx);
});

test('ordinary bloom graph consumes the same authored-width node as the actual page',async()=>{
 const {SceneBloomNode}=await import('../src/scene-bloom-node.mjs');const f=fixture();
 f.payload.preferences={schema:'kaminos.preferences.v1',sceneDefaults:{postprocessing:{bloom:{enabled:true,radius:.2,strength:.3,threshold:.4,composeFlame:true}}}};
 await f.shell.initialize(f.ctx);const output=f.shell.ordinary.bloom.output(THREE.TSL.vec4(0),THREE.TSL.texture(new THREE.Texture())),nodes=[];
 output.traverse(node=>nodes.push(node));assert(nodes.some(node=>node instanceof SceneBloomNode),'actual SceneBloomNode must be wired; shader equations are unchanged');await f.shell.retire(f.ctx);
});

test('document result projects its applied camera and final restored selection for the next page frame',async()=>{
 globalThis.self=globalThis;const f=fixture();try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 const document=saved();document.camera={position:[4,5,6],target:[1,0,0],up:[0,1,0],fov:57,near:.2,far:120};
 const result=await f.shell.commands['scene.applyDocument']({document},f.ctx);
 assert.deepEqual(result.ui?.camera,document.camera);assert.deepEqual(result.ui.selection.ids,document.selectionIds);assert.deepEqual(f.shell.ordinary.camera.position.toArray(),document.camera.position);
 assert.deepEqual(f.cameraTarget.toArray(),document.camera.target);
 assert.equal(f.shell.readUi().camera,undefined,'per-frame metadata does not replay a document camera');await f.shell.retire(f.ctx);
 }finally{delete globalThis.self;}
});

for(const failure of ['invalid glb','afterReplace']){
 test('a failed load publishes the surviving scene after '+failure,async()=>{
  globalThis.self=globalThis;
  let broken=false;
  const f=fixture({document:saved(),readAssetBytes:async()=>broken?new ArrayBuffer(16):bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)});
  try{
   await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
   const scene=f.shell.ordinary.workingScene,old=scene.generation;
   assert.ok(scene.find('mesh'));
   const load=data=>f.shell.commands['scene.loadFile']({file:new Blob([JSON.stringify(data)])},f.ctx);
   const next=saved('new');
   next.camera={position:[4,5,6],target:[1,0,0],up:[0,1,0],fov:57,near:.2,far:120};
   await assert.rejects(load({...next,camera:{...next.camera,near:121}}),/camera|clipping/i);
   assert.equal(scene.generation,old);assert.ok(scene.find('mesh'));
   const remains=failure==='afterReplace';
   if(remains)f.domain.document.afterReplace=()=>{throw Error('failed after replacement');};
   else broken=true;
   f.ctx.reports.length=0;
   await assert.rejects(load(next),remains?/failed after replacement/:/JSON|GLTF|glTF|glb|parse|token/i);
   assert.notEqual(scene.generation,old);
   const ids=remains?['new']:[];
   assert.deepEqual(scene.objects.map(row=>row.id),ids);
   const ui=f.ctx.reports.findLast(r=>r.ui?.objects)?.ui;
   assert.equal(ui?.sceneGeneration,scene.generation);
   assert.deepEqual(ui.objects.map(row=>row.id),ids);assert.deepEqual(ui.selection.ids,scene.selection.ids);
   assert.equal(ui.history.undoCount,0);assert.equal(ui.document.blocked,true);
   assert.deepEqual(ui.camera,next.camera);
  }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
 });
}

for(const cancel of [false,true])test('interrupted retirement keeps the outgoing scene, settings and history, cancel='+cancel,async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});
 const queue=f.device.queue,settle=queue.onSubmittedWorkDone;
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  const call=(name,input,ctx=f.ctx)=>f.shell.commands['scene.'+name](input,ctx);
  const scene=f.shell.ordinary.workingScene,object=scene.find('mesh').object;
  f.shell.foregroundCommands['scene.transformComponent']({id:'mesh',field:'position.x',value:2},f.ctx);
  const old=f.shell.ordinary.readSettings(),position=f.camera.position.toArray();
  const next=saved('other');next.environment.exposure=4;
  next.camera={position:[4,5,6],target:[1,0,0],up:[0,1,0],fov:57,near:.2,far:120};
  const controller=new AbortController(),ctx={...f.ctx,signal:controller.signal,assertCurrent(){controller.signal.throwIfAborted();}};
  let retired=false,switched=false;
  f.domain.document.beforeReplace=()=>{switched=true;};
  // The earlier volume hold also waits on the queue. Interfere only
  // with the retirement of the existing document.
  f.domain.document.prepareDocument=()=>{
   queue.onSubmittedWorkDone=async()=>{
    queue.onSubmittedWorkDone=settle;retired=true;
    if(cancel)controller.abort(Error('cancel at retire'));else throw Error('retirement fence failed');
   };
  };
  await assert.rejects(call('applyDocument',{document:next},ctx),cancel?/cancel at retire/:/retirement fence failed/);
  assert.equal(retired,true);
  assert.equal(scene.find('mesh')?.object===object,true);
  assert.equal(object.position.x,2);assert.deepEqual(scene.selection.ids,['mesh']);
  const ui=(await call('editorState')).ui;
  assert.equal(ui.history.undoCount,1);assert.equal(ui.document.blocked,true);
  assert.equal(switched,false);
  assert.deepEqual(f.camera.position.toArray(),position);assert.deepEqual(f.shell.ordinary.readSettings(),old);
  assert.throws(()=>call('beginSave'),/blocked/);
  f.shell.applyFrameInputs({now:1},f.ctx);f.shell.frames.setForegroundServiceActive(true);
  assert.equal(f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn,true);
  assert.equal((await call('undo')).changed,true);assert.equal(object.position.x,1);
 }finally{queue.onSubmittedWorkDone=settle;await f.shell.retire(f.ctx);delete globalThis.self;}
});

for(const stage of ['prepareDocument','beforeReplace'])for(const cancel of [true,false]){
 test('interruption in '+stage+' preserves viable history and blocks save, cancel='+cancel,async()=>{
  globalThis.self=globalThis;const f=fixture({document:saved()});try{
   await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
   const call=(name,input,ctx=f.ctx)=>f.shell.commands['scene.'+name](input,ctx);
   const scene=f.shell.ordinary.workingScene,generation=scene.generation;
   f.shell.foregroundCommands['scene.transformComponent']({id:'mesh',field:'position.x',value:2},f.ctx);
   const controller=new AbortController();
   const ctx={...f.ctx,signal:controller.signal,assertCurrent(){controller.signal.throwIfAborted();}};
   f.domain.document[stage]=()=>{if(cancel)controller.abort(Error('interrupted'));else throw Error('interrupted');};
   f.ctx.reports.length=0;
   await assert.rejects(call('applyDocument',{document:saved('other')},ctx),/interrupted/);
   assert.equal(scene.generation,generation);assert.equal(scene.find('mesh').object.position.x,2);
   if(!cancel)assert.equal(f.ctx.reports.findLast(r=>r.ui?.document)?.ui.document.blocked,true);
   const result=await call('undo');assert.equal(result.changed,true);
   assert.equal(scene.find('mesh').object.position.x,1);assert.equal(result.ui.document?.blocked,true);
   assert.throws(()=>call('beginSave'),/blocked/);
  }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
 });
}

for(const name of ['remove','group']){
 test('a deferred '+name+' cannot change a reloaded ID',async()=>{
  globalThis.self=globalThis;const f=fixture({document:saved()});try{
   await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
   const call=(name,input)=>f.shell.commands['scene.'+name](input,f.ctx);
   const sceneGeneration=f.shell.ordinary.workingScene.generation;
   await call('applyDocument',{document:saved()});
   await assert.rejects(call(name,{id:'mesh',ids:['mesh'],sceneGeneration}),/scene was replaced/);
   const ui=(await call('editorState')).ui;
   assert.equal(ui.objects.length,1);assert.equal(ui.groups.length,0);assert.equal(ui.history.undoCount,0);
  }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
 });
}

test('a deferred interactive copy cannot begin against a reloaded ID',async()=>{
 globalThis.self=globalThis;const f=fixture();try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
  const call=(name,input)=>f.shell.commands['scene.'+name](input,f.ctx);
  const document=saved();await call('applyDocument',{document});
  const sceneGeneration=f.shell.ordinary.workingScene.generation;
  await call('applyDocument',{document});
  await assert.rejects(call('duplicate',{id:'mesh',interactive:true,sceneGeneration}),/scene was replaced/);
  assert.equal(f.shell.ordinary.workingScene.objects.length,1);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

test('domain root hooks augment ordinary proxy, saved pose and owned geometry lifetime',async()=>{
 globalThis.self=globalThis;const hooks=[];const f=fixture({domainOverrides:{roots:{prepare:entry=>hooks.push(['prepare',entry.id]),restore:entry=>hooks.push(['restore',entry.id]),dispose:root=>hooks.push(['dispose',root])}}});
 try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 await f.shell.commands['scene.applyDocument']({document:saved()},f.ctx);const entry=f.shell.ordinary.workingScene.find('mesh');
 assert.equal(f.shell.ordinary.giProxies.get(entry.object)?.state,'not-generated');assert.deepEqual(entry.object.position.toArray(),[1,2,3]);
 const geometry=new Set();entry.object.traverse(n=>{if(n.geometry)geometry.add(n.geometry);});let releases=0;for(const value of geometry)value.addEventListener('dispose',()=>releases++);
 await f.shell.commands['scene.applyDocument']({document:saved('next')},f.ctx);
 assert.equal(releases,geometry.size);assert.equal(entry.object.parent,null);assert(hooks.some(([kind,root])=>kind==='dispose'&&root===entry.object));
 assert.equal(hooks.filter(([kind])=>kind==='prepare').length,2);assert.equal(hooks.filter(([kind])=>kind==='restore').length,2);await f.shell.retire(f.ctx);
 }finally{delete globalThis.self;}
});

test('invalid ordinary settings refuse before domain preparation and preserve the viable document binding',async()=>{
 globalThis.self=globalThis;let prepared=0;const f=fixture({domainOverrides:{document:{assertSupported(){},prepareDocument(){prepared++;},beforeReplace(){},afterReplace(){}}}});
 try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 await f.shell.commands['scene.applyDocument']({document:saved(),sceneFile:'kept.kaminos.json'},f.ctx);const kept=f.shell.ordinary.workingScene.find('mesh').object;
 const invalid=[{environment:{name:'absent-environment'}},{environment:{name:'neutral',ground:{height:'bad'}}},{postprocessing:{sceneGI:{radius:-1}}},{postprocessing:{bloom:{strength:-1}}},{postprocessing:{ao:{enabled:'false'}}},{camera:{position:[0,0,0],target:[0,0,0],up:[0,1,0],fov:50,near:.1,far:200}}];
 for(const patch of invalid){await assert.rejects(f.shell.commands['scene.applyDocument']({document:{...saved('bad'),...patch}},f.ctx));
  assert.equal(prepared,1,'invalid ordinary values cannot invoke preparation');assert.equal(f.shell.ordinary.document.session.state().filename,'kept.kaminos.json');assert.equal(f.shell.ordinary.document.session.state().blocked,false);
  assert.equal(f.shell.ordinary.workingScene.find('mesh').object,kept);assert.equal(kept.parent,f.scene);
 }await f.shell.retire(f.ctx);
 }finally{delete globalThis.self;}
});

test('legacy document camera omissions preserve the ordinary page lens and default up convention',async()=>{
 globalThis.self=globalThis;const f=fixture();try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 const document=saved();document.camera={position:[4,5,6],target:[0,0,0]};const result=await f.shell.commands['scene.applyDocument']({document},f.ctx);
 assert.deepEqual(result.ui.camera,{...document.camera,up:[0,1,0],fov:50,near:.1,far:200});await f.shell.retire(f.ctx);
 }finally{delete globalThis.self;}
});

test('actual worker editor selects, changes and undoes the live GLB without reloading its root',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
 assert.equal(typeof f.shell.foregroundCommands?.['scene.select'],'function','worker scene selection must reach the actual registry');
 const original=f.shell.ordinary.workingScene.find('mesh').object;
 const selected=f.shell.foregroundCommands['scene.select']({ids:['mesh'],activeId:'mesh'},f.ctx);assert.deepEqual(selected.ui.selection.ids,['mesh']);assert(selected.ui.selectionBounds);
 const pose={position:[-2,1,0],rotation:[0,.2,0],scale:[1,2,1]};
 const moved=f.shell.foregroundCommands['scene.transform']({id:'mesh',transform:pose},f.ctx);
 assert.equal(f.shell.ordinary.workingScene.find('mesh').object,original);assert.deepEqual(original.position.toArray(),pose.position);assert.deepEqual(moved.ui.objects[0].transform,pose);assert.equal(moved.ui.history.undoCount,1);
 assert.throws(()=>f.shell.foregroundCommands['scene.transform']({id:'mesh',transform:{...pose,scale:[1,NaN,1]}},f.ctx),/finite/);assert.deepEqual(original.scale.toArray(),pose.scale);
 await f.shell.commands['scene.undo'](null,f.ctx);assert.deepEqual(original.position.toArray(),[1,2,3]);
 await f.shell.commands['scene.redo'](null,f.ctx);assert.deepEqual(original.position.toArray(),pose.position);
 assert.throws(()=>f.shell.foregroundCommands['scene.select']({ids:['absent']},f.ctx),/absent/);assert.deepEqual(f.shell.ordinary.workingScene.selection.ids,['mesh']);
 await f.shell.commands['scene.applyDocument']({document:saved('replacement')},f.ctx);assert.equal((await f.shell.commands['scene.undo'](null,f.ctx)).ui.history.undoCount,0,'replacement cannot replay old-root edits');
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('actual retained mesh Add, transform, remove and asynchronous replay share history and Save/reopen',async()=>{
 globalThis.self=globalThis;const bodies=[],f=fixture({document:saved(),postSceneDocument:async body=>{bodies.push(JSON.parse(body));return {ok:true,status:200,json:async()=>({saved:'mesh-edited.kaminos.json'})};}});
 f.ctx.withFrames=async(run,options)=>{assert.equal(options.foregroundEdits,false);return run();};
 f.ctx.commitForeground=async run=>{const value=run(f.ctx,{device:f.device,queue:f.device.queue});assert.equal(typeof value?.then,'undefined');return {mutationApplied:true,value};};
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  assert.equal(typeof f.shell.commands['scene.importAsset'],'function','ordinary worker must own retained asset admission and history');
  const imported=await f.shell.commands['scene.importAsset']({source,fileName:'two-finishes.glb',label:'Added mesh',generation:{extra:{seed:17}},provenance:{extra:'retained'},transform:{position:[8,0,0],rotation:[0,0,0],scale:[1,1,1]}},f.ctx);
  const id=imported.objectId;assert.ok(id);assert.equal(imported.mutationApplied,true);assert.deepEqual(imported.ui.selection.ids,[id]);assert.equal(imported.ui.history.undoCount,1);
  assert.equal(f.shell.ordinary.workingScene.find(id).object.parent,f.scene);
  f.shell.ordinary.workingScene.find(id).object.traverse(node=>{if(node.isMesh)assert.equal(typeof node.geometry.boundsTree?.raycast,'function','new mesh must finish navigation preparation before admission');});
  f.shell.foregroundCommands['scene.transformComponent']({id,field:'position.x',value:9},f.ctx);
  await f.shell.commands['scene.remove']({id},f.ctx);assert.equal(Boolean(f.shell.ordinary.workingScene.find(id)),false);
  const undone=await f.shell.commands['scene.undo'](null,f.ctx);assert.equal(undone.ui.history.undoCount,2);assert.equal(f.shell.ordinary.workingScene.find(id).object.position.x,9);
  await f.shell.commands['scene.undo'](null,f.ctx);assert.equal(f.shell.ordinary.workingScene.find(id).object.position.x,8);
  await f.shell.commands['scene.redo'](null,f.ctx);assert.equal(f.shell.ordinary.workingScene.find(id).object.position.x,9);
  const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43};
  const saved=await f.shell.commands['scene.save']({camera,saveAs:true,name:'mesh-edited'},f.ctx);
  const record=bodies[0].objects.find(row=>row.id===id);assert.equal(record.source,source);assert.deepEqual(record.generation,{extra:{seed:17}});assert.deepEqual(record.assetOrigin.provenance,{extra:'retained'});
  await f.shell.commands['scene.applyDocument']({document:saved.document,sceneFile:saved.filename},f.ctx);
  assert.equal(f.shell.ordinary.workingScene.find(id).object.position.x,9);assert.equal((await f.shell.commands['scene.undo'](null,f.ctx)).ui.history.undoCount,0);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('known applied Undo with failed drawing reconciles real membership and history without a second removal',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});let fail=false;
 f.ctx.withFrames=async run=>run();
 f.ctx.commitForeground=async run=>{const value=run(f.ctx,{});if(fail)throw Object.assign(Error('draw failed'),{mutationApplied:true});return {mutationApplied:true,value};};
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  const added=await f.shell.commands['scene.importAsset']({source,fileName:'added.glb'},f.ctx);fail=true;
  await assert.rejects(f.shell.commands['scene.undo'](null,f.ctx),error=>error.message==='draw failed'&&error.mutationApplied===true);
  assert.equal(Boolean(f.shell.ordinary.workingScene.find(added.objectId)),false);
  let state=await f.shell.commands['scene.editorState'](null,f.ctx);assert.equal(state.ui.history.undoCount,0);assert.equal(state.ui.history.redoCount,1);
  fail=false;await f.shell.commands['scene.redo'](null,f.ctx);assert.ok(f.shell.ordinary.workingScene.find(added.objectId));
  state=await f.shell.commands['scene.editorState'](null,f.ctx);assert.equal(state.ui.history.undoCount,1);assert.equal(state.ui.history.redoCount,0);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('cancellation after detached preparation preserves the current root, selection and history',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});let canceled=false,commits=0;
 const ctx={...f.ctx,assertCurrent(){if(canceled)throw Error('edit canceled');},withFrames:async run=>{const value=await run();canceled=true;return value;},commitForeground:async run=>{commits++;return {mutationApplied:true,value:run(ctx,{})};}};
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});const old=f.shell.ordinary.workingScene.find('mesh').object;
  await assert.rejects(f.shell.commands['scene.importAsset']({source,fileName:'cancelled.glb'},ctx),/edit canceled/);
  assert.equal(commits,0);assert.equal(f.shell.ordinary.workingScene.find('mesh').object,old);assert.deepEqual(f.shell.ordinary.workingScene.selection.ids,['mesh']);
  const current=await f.shell.commands['scene.editorState'](null,f.ctx);assert.equal(current.ui.objects.length,1);assert.equal(current.ui.history.undoCount,0);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('worker material creation, mesh restoration and transforms use one history and preserve source appearance',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  assert.equal(typeof f.shell.commands['scene.materialCreate'],'function','worker editor must consume the shared material operations');
  let entry=f.shell.ordinary.workingScene.find('mesh'),slot=f.shell.ordinary.materials.slots(entry).at(-1);const slotKey=slot.key;const originalColor=slot.base.color.getHexString();
  const created=await f.shell.commands['scene.materialCreate']({objectId:'mesh',slot:slot.key,implementation:'standard-surface',parameters:{color:'#ff0000',roughness:.2,metalness:.1}},f.ctx);
  assert.ok(created.recipeId);assert.equal(created.ui.history.undoCount,1);assert.equal(f.shell.ordinary.materials.slots(entry).find(row=>row.key===slotKey).material.color.getHexString(),'ff0000');
  f.shell.foregroundCommands['scene.transformComponent']({id:'mesh',field:'position.x',value:5},f.ctx);
  await f.shell.commands['scene.remove']({id:'mesh'},f.ctx);await f.shell.commands['scene.undo'](null,f.ctx);
  entry=f.shell.ordinary.workingScene.find('mesh');assert.equal(f.shell.ordinary.materials.slots(entry).find(row=>row.key===slotKey).material.color.getHexString(),'ff0000');
  await f.shell.commands['scene.undo'](null,f.ctx);assert.equal(entry.object.position.x,1);
  await f.shell.commands['scene.undo'](null,f.ctx);slot=f.shell.ordinary.materials.slots(entry).find(row=>row.key===slotKey);
  assert.equal(slot.material.color.getHexString(),originalColor);assert.equal(slot.material.opacity,.6);assert.equal(slot.material.transparent,true);
  await f.shell.commands['scene.redo'](null,f.ctx);assert.equal(f.shell.ordinary.materials.slots(entry).find(row=>row.key===slotKey).material.color.getHexString(),'ff0000');
  const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43};
  const captured=await f.shell.commands['scene.captureDocument']({camera},f.ctx);assert.equal(captured.document.materialLibrary.bindings.length,1);
  assert.equal(captured.document.objects[0].materials.opacity,.6,'record captures the retained base while the library owns the program');
  await f.shell.commands['scene.applyDocument']({document:captured.document},f.ctx);
  entry=f.shell.ordinary.workingScene.find('mesh');assert.equal(f.shell.ordinary.materials.slots(entry).find(row=>row.key===slotKey).material.color.getHexString(),'ff0000');
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('live worker material gestures preview, cancel and commit once in the shared history',async()=>{
 globalThis.self=globalThis;let posts=0;const f=fixture({document:saved(),postSceneDocument:async()=>{posts++;return {ok:true,json:async()=>({saved:'draft.kaminos.json'})};}});
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  const created=await f.shell.commands['scene.materialCreate']({objectId:'mesh',implementation:'standard-surface',parameters:{color:'#ff0000',roughness:.2,metalness:.1}},f.ctx);
  assert.equal(typeof f.shell.foregroundCommands['scene.materialBegin'],'function','material tuning needs the shared live gesture boundary');
  const recipeId=created.recipeId;
  const first=f.shell.foregroundCommands['scene.materialBegin']({recipeId,label:'Edit roughness'},f.ctx);
  f.shell.foregroundCommands['scene.materialPreview']({recipeId,gestureId:first.gestureId,patch:{parameters:{roughness:.4}}},f.ctx);
  f.shell.foregroundCommands['scene.materialPreview']({recipeId,gestureId:first.gestureId,patch:{parameters:{roughness:.6}}},f.ctx);
  assert.equal(f.shell.ordinary.materials.recipe(recipeId).parameters.roughness,.6);
  const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43};
  await assert.rejects(f.shell.commands['scene.save']({camera},f.ctx),/active scene edit|finish.*edit/i);assert.equal(posts,0);
  assert.equal((await f.shell.commands['scene.captureDocument']({camera},f.ctx)).document.materialLibrary.recipes[0].parameters.roughness,.6,'observation can retain live tuning independently of ordinary Save');
  const cancelled=f.shell.foregroundCommands['scene.materialCancel']({gestureId:first.gestureId},f.ctx);assert.equal(cancelled.ui.history.undoCount,1);assert.equal(f.shell.ordinary.materials.recipe(recipeId).parameters.roughness,.2);
  const second=f.shell.foregroundCommands['scene.materialBegin']({recipeId,label:'Edit roughness'},f.ctx);
  assert.throws(()=>f.shell.foregroundCommands['scene.materialPreview']({recipeId,gestureId:first.gestureId,patch:{parameters:{roughness:1}}},f.ctx),/stale/);
  f.shell.foregroundCommands['scene.materialPreview']({recipeId,gestureId:second.gestureId,patch:{parameters:{roughness:.7}}},f.ctx);
  f.shell.foregroundCommands['scene.materialCommit']({gestureId:second.gestureId},f.ctx);assert.equal((await f.shell.commands['scene.editorState'](null,f.ctx)).ui.history.undoCount,2);
  await f.shell.commands['scene.undo'](null,f.ctx);assert.equal(f.shell.ordinary.materials.recipe(recipeId).parameters.roughness,.2);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('worker capture uses edited roots, current selection, actual appearance and the caller camera',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
 assert.equal(typeof f.shell.commands['scene.captureDocument'],'function','worker must capture canonical authored state');
 const object=f.shell.ordinary.workingScene.find('mesh').object;object.position.set(5,6,7);f.shell.ordinary.workingScene.select([],null);
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43};
 const result=await f.shell.commands['scene.captureDocument']({camera},f.ctx);
 assert.deepEqual(result.document.objects[0].transform.position,[5,6,7]);assert.deepEqual(result.document.selectionIds,[]);assert.deepEqual(result.document.camera,camera);
 assert.equal(result.document.environment.ground.height,-2);assert.equal(result.document.postprocessing.sceneGI.gain,3);
 await f.shell.commands['scene.applyDocument']({document:result.document},f.ctx);assert.deepEqual(f.shell.ordinary.workingScene.find('mesh').object.position.toArray(),[5,6,7]);assert.deepEqual(f.shell.ordinary.workingScene.selection.ids,[]);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

 test('actual worker Save transports current canonical bytes and binds only the returned scene name',async()=>{
 globalThis.self=globalThis;const bodies=[];const f=fixture({document:saved(),postSceneDocument:async body=>{bodies.push(JSON.parse(body));return {ok:true,status:200,json:async()=>({saved:'worker-edited.kaminos.json'})};}});
 try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
 f.shell.foregroundCommands['scene.transformComponent']({id:'mesh',field:'position.x',value:9},f.ctx);
 f.shell.foregroundCommands['scene.transformComponent']({id:'mesh',field:'position.y',value:8},f.ctx);
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43};
 const result=await f.shell.commands['scene.save']({camera,saveAs:true,name:'worker-edited'},f.ctx);
 assert.equal(result.ok,true);assert.equal(bodies[0]._saveAsName,'worker-edited');assert.deepEqual(bodies[0].objects[0].transform.position,[9,8,3]);
 assert.equal(result.ui.document.filename,'worker-edited.kaminos.json');assert.match(result.url,/scene_worker=1/);assert.equal(new URLSearchParams(new URL(result.url).hash.slice(1)).get('scene'),'worker-edited.kaminos.json');
 assert.deepEqual(result.document.objects[0].transform.position,[9,8,3]);await f.shell.commands['scene.applyDocument']({document:result.document,sceneFile:result.filename},f.ctx);assert.deepEqual(f.shell.ordinary.workingScene.find('mesh').object.position.toArray(),[9,8,3]);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

test('selection and empty history never release the save hold left by failed document application',async()=>{
 globalThis.self=globalThis;let fail=false,posts=0;const f=fixture({document:saved(),domainOverrides:{document:{assertSupported(){},prepareDocument(){},beforeReplace(){},afterReplace(){if(fail)throw Error('afterReplace failed');}}},postSceneDocument:async()=>{posts++;return {ok:true,json:async()=>({saved:'partial.kaminos.json'})};}});
 try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});fail=true;await assert.rejects(f.shell.commands['scene.applyDocument']({document:saved()},f.ctx),/afterReplace failed/);assert.equal(f.shell.ordinary.document.session.state().blocked,true);
 f.shell.foregroundCommands['scene.select']({ids:['mesh']},f.ctx);await f.shell.commands['scene.undo'](null,f.ctx);await f.shell.commands['scene.redo'](null,f.ctx);
 assert.equal(f.shell.ordinary.document.session.state().blocked,true,'projection/history cannot certify a partial scene');
 await assert.rejects(f.shell.commands['scene.save']({camera:{position:[3,4,5],target:[0,0,0],up:[0,1,0],near:.01,far:100,fov:40}},f.ctx),/save blocked/);assert.equal(posts,0);
 fail=false;await f.shell.commands['scene.applyDocument']({document:saved()},f.ctx);assert.equal(f.shell.ordinary.document.session.state().blocked,false);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

test('worker Save refuses a dialog intent from the previous document before capture or HTTP write',async()=>{
 globalThis.self=globalThis;let posts=0;const f=fixture({document:saved(),postSceneDocument:async()=>{posts++;return {ok:true,json:async()=>({saved:'wrong.kaminos.json'})};}});
 try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
 assert.equal(typeof f.shell.commands['scene.beginSave'],'function','worker must bind Save intent before a page filename dialog');
 const {saveIntent}=await f.shell.commands['scene.beginSave'](null,f.ctx);
 assert.ok(saveIntent);await f.shell.commands['scene.applyDocument']({document:saved('replacement'),sceneFile:'replacement.kaminos.json'},f.ctx);
 await assert.rejects(f.shell.commands['scene.save']({saveIntent,saveAs:true,name:'previous'},f.ctx),/Scene changed during Save/);
 assert.equal(posts,0);assert.equal(f.shell.ordinary.document.session.state().filename,'replacement.kaminos.json');
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});
test('serialized scene files are parsed and admitted by the actual worker before replacing roots',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
 assert.equal(typeof f.shell.commands['scene.loadFile'],'function','worker must own file parsing');const root=f.shell.ordinary.workingScene.find('mesh').object;
 await assert.rejects(f.shell.commands['scene.loadFile']({file:new Blob(['{bad'])},f.ctx),/JSON|scene file/i);assert.equal(f.shell.ordinary.workingScene.find('mesh').object,root);
 const loaded=await f.shell.commands['scene.loadFile']({file:new Blob([JSON.stringify(saved('loaded'))]),sceneFile:'loaded.kaminos.json'},f.ctx);assert.deepEqual(loaded.ui.objects.map(o=>o.id),['loaded']);assert.equal(loaded.ui.document.filename,'loaded.kaminos.json');assert.equal(root.parent,null);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

test('an untouched saved capture survives worker capture, Save bytes and Load',async()=>{
 globalThis.self=globalThis;const capture={label:'Existing view',image:'data:image/png;base64,AAAA',width:1,height:1,capturedAt:'2026-11-11T18:00:00Z'},data={...saved(),capture},bodies=[];
 const f=fixture({document:data,postSceneDocument:async body=>{bodies.push(JSON.parse(body));return {ok:true,json:async()=>({saved:'capture.kaminos.json'})};}});
 try{await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});const camera={position:[3,4,5],target:[0,0,0],up:[0,1,0],near:.01,far:100,fov:40};
 assert.deepEqual((await f.shell.commands['scene.captureDocument']({camera},f.ctx)).document.capture,capture);
 const result=await f.shell.commands['scene.save']({camera},f.ctx);assert.equal(result.ok,true);assert.deepEqual(bodies[0].capture,capture);await f.shell.commands['scene.applyDocument']({document:result.document},f.ctx);assert.deepEqual((await f.shell.commands['scene.captureDocument']({camera},f.ctx)).document.capture,capture);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

test('ordinary device readers use the live owner and never revive a null device',()=>{
 const f=fixture(),next={device:{queue:{onSubmittedWorkDone:async()=>{}}}};next.queue=next.device.queue;
 f.setShared(next);assert.equal(f.shell.ordinary.sharedGpu,next);
 f.setShared(null);assert.equal(f.shell.ordinary.sharedGpu,null,'an explicit missing current device cannot fall back to the original');
 const legacy=fixture({liveShared:false});assert.equal(legacy.shell.ordinary.sharedGpu.device,legacy.device);
});

test('presentation replacement preserves unsaved authored identity and reattaches without replaying startup',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 const ordinary=f.shell.ordinary,authored=ordinary.authored,entry=ordinary.workingScene.find('mesh'),object=entry.object,appearance=ordinary.appearance;
 object.position.set(9,8,7);ordinary.workingScene.select(['mesh'],'mesh');
 ordinary.applySettings({...saved(),postprocessing:{sceneGI:{gain:5,radius:9},bloom:{enabled:true,radius:.3,strength:.2}}},f.ctx);
 ordinary.bloom.set({strength:.73});const bloomBefore=structuredClone(ordinary.bloom.read().settings),settingsBefore=ordinary.readSettings();
 let authoredDisposals=0;object.traverse(n=>{n.geometry?.addEventListener('dispose',()=>authoredDisposals++);for(const m of [].concat(n.material??[]))m.addEventListener('dispose',()=>authoredDisposals++);});
 const oldLighting=f.renderResources.lighting,oldMap=f.scene.environment;
 assert.equal(typeof f.shell.stopRendererResources,'function');assert.doesNotThrow(()=>f.shell.stopRendererResources());
 assert.equal(f.shell.readUi().surfaces.scene.active,false);f.shell.frames.setForegroundServiceActive(true);
 assert.equal(f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn,false);
 await f.shell.releaseRendererPresentation(f.ctx);assert.equal(f.renderResources.lighting,null);
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43};
 const heldDocument=(await f.shell.commands['scene.captureDocument']({camera},f.ctx)).document;
 assert.deepEqual(heldDocument.objects.find(record=>record.id==='mesh').transform.position,[9,8,7]);
 assert.deepEqual(heldDocument.postprocessing.bloom,bloomBefore);
 assert.equal(ordinary.authored,authored);assert.equal(ordinary.workingScene.find('mesh').object,object);assert.equal(object.parent,f.scene);assert.equal(authoredDisposals,0);
 const next={device:{queue:{onSubmittedWorkDone:async()=>{}}}};next.queue=next.device.queue;f.setShared(next);
 const replacement={...f.renderer,toneMappingExposure:1};f.renderResources.renderer=replacement;f.renderResources.pmremGenerator={...f.renderResources.pmremGenerator};
 await f.shell.restoreRendererPresentation(f.ctx);
 assert.notEqual(f.renderResources.lighting,oldLighting);assert.equal(f.renderResources.lighting.renderPipeline.renderer,replacement);
 assert.equal(ordinary.appearance,appearance);assert.notEqual(f.scene.environment,oldMap);assert.equal(replacement.toneMappingExposure,settingsBefore.environment.exposure);
 assert.deepEqual(ordinary.readSettings(),settingsBefore);assert.deepEqual(ordinary.bloom.read().settings,bloomBefore);
 assert.equal(f.shell.readUi().surfaces.scene.active,false,'restoring presentation alone cannot claim domain attachment');
 await f.shell.prepareVolume({volume:{},context:f.ctx});const recovered=await f.shell.reattachVolume({volume:{},appHost:{},context:f.ctx});
 assert.deepEqual(recovered.ui.selection.ids,['mesh']);assert.deepEqual(recovered.ui.objects.find(e=>e.id==='mesh').transform.position,[9,8,7]);assert(recovered.ui.bounds);
 assert.deepEqual(object.position.toArray(),[9,8,7]);assert.deepEqual(ordinary.workingScene.selection.ids,['mesh']);assert.equal(authoredDisposals,0);
 assert.equal(f.events.filter(e=>e==='document.prepare').length,1,'recovery cannot reapply the initial saved document');
 assert.equal(f.ctx.reports.filter(r=>r.ui?.initialization?.sceneApplied).length,1,'recovery is not a second startup');
 assert.equal(f.events.filter(e=>e==='domain.attachVolume').length,1);assert.equal(f.events.filter(e=>e==='domain.reattachVolume').length,1);
 assert.equal(f.shell.readUi().surfaces.scene.active,true);assert.equal(f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn,true);
 await f.shell.retire(f.ctx);await f.renderResources.retire();
 }finally{delete globalThis.self;}
});

test('failed presentation cleanup retains targets for Retry without clearing authored roots',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});await f.shell.ordinary.appearance.environment.whenSettled();
 const object=f.shell.ordinary.workingScene.find('mesh').object,last=f.targets.at(-1),release=last.dispose;let denied=true;
 last.dispose=function(){if(denied)throw Error('presentation target cleanup denied');return release.call(this);};
 f.shell.stopRendererResources();await assert.rejects(f.shell.releaseRendererPresentation(f.ctx),/cleanup denied/);
 assert.equal(f.shell.ordinary.workingScene.find('mesh').object,object);assert.equal(f.events.includes('domain.retire'),false);
 await assert.rejects(f.shell.restoreRendererPresentation(f.ctx),/release|retained/);
 denied=false;await f.shell.releaseRendererPresentation(f.ctx);assert(f.targets.every(t=>t.releases===1));
 await f.shell.retire(f.ctx);await f.renderResources.retire();
 }finally{delete globalThis.self;}
});

test('superseded presentation restore stays held and retains partial allocations until cleanup',async()=>{
 const f=fixture();await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 f.shell.stopRendererResources();await f.shell.releaseRendererPresentation(f.ctx);
 const controller=new AbortController(),stale={...f.ctx,assertCurrent(){controller.signal.throwIfAborted();}},initialize=f.renderResources.initializeLighting;
 f.renderResources.initializeLighting=function(){const value=initialize.call(this);controller.abort(Error('superseded device generation'));return value;};
 await assert.rejects(f.shell.restoreRendererPresentation(stale),/superseded device generation/);
 assert(f.renderResources.lighting,'partial new graph must remain reachable for cleanup');assert.equal(f.shell.readUi().surfaces.scene.active,false);
 await assert.rejects(f.shell.restoreRendererPresentation(f.ctx),/release|retained/);
 await f.shell.releaseRendererPresentation(f.ctx);assert.equal(f.renderResources.lighting,null);
 f.renderResources.initializeLighting=initialize;await f.shell.restoreRendererPresentation(f.ctx);await f.shell.reattachVolume({volume:{},appHost:{},context:f.ctx});
 assert.equal(f.shell.readUi().surfaces.scene.active,true);await f.shell.retire(f.ctx);await f.renderResources.retire();
});


test('recovery domain can prepare fresh lighting while ordinary drawing remains held',async()=>{
 const f=fixture();await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 f.shell.stopRendererResources();await f.shell.releaseRendererPresentation(f.ctx);await f.shell.restoreRendererPresentation(f.ctx);
 Object.assign(f.renderer,{contextNode:THREE.TSL.context({}),getRenderTarget:()=>null,getMRT:()=>null,setRenderTarget(){},setMRT(){},async compileAsync(){f.events.push('recovery.compile');}});
 let changed=false;
 f.domain.reattachVolume=async()=>{
  assert.equal(f.shell.readUi().surfaces.scene.active,false);const preparation=f.shell.ordinary.lightingPreparation;
  await preparation.setExternalHold(true);
  try{await preparation.request(()=>{changed=true;});}finally{await preparation.setExternalHold(false);}
  assert.equal(f.shell.readUi().surfaces.scene.active,false);
 };
 await f.shell.reattachVolume({volume:{},appHost:{},context:f.ctx});
 assert.equal(changed,true);assert.equal(f.events.filter(e=>e==='recovery.compile').length,2);
 assert.equal(f.shell.readUi().surfaces.scene.active,true);await f.shell.retire(f.ctx);await f.renderResources.retire();
});


test('recovery releases volume presentation through its domain without retiring authored state',async()=>{
 const f=fixture();await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 const authored=f.shell.ordinary.authored,working=f.shell.ordinary.workingScene;let attempts=0;
 f.domain.releaseVolume=async input=>{assert.equal(input.context,f.ctx);if(++attempts===1)throw Error('domain GPU release denied');return {released:true};};
 f.shell.stopRendererResources();assert.equal(typeof f.shell.releaseVolume,'function');
 await assert.rejects(f.shell.releaseVolume({context:f.ctx}),/domain GPU release denied/);
 assert.equal(f.shell.ordinary.authored,authored);assert.equal(f.shell.ordinary.workingScene,working);assert.equal(f.events.includes('domain.retire'),false);
 assert.deepEqual(await f.shell.releaseVolume({context:f.ctx}),{released:true});assert.equal(attempts,2);
 delete f.domain.releaseVolume;await assert.rejects(f.shell.releaseVolume({context:f.ctx}),/domains.releaseVolume/);
 await f.shell.releaseRendererPresentation(f.ctx);await f.shell.restoreRendererPresentation(f.ctx);
 delete f.domain.reattachVolume;await assert.rejects(f.shell.reattachVolume({volume:{},context:f.ctx}),/domains.reattachVolume/);
 assert.equal(f.shell.readUi().surfaces.scene.active,false);assert.equal(f.events.filter(e=>e==='domain.attachVolume').length,1);
 await f.shell.retire(f.ctx);await f.renderResources.retire();
});


test('retained beauty proxy roots register on the new surface-lighting owner and keep releasable identities',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});try{
 await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 const {seedInitialBeautyLevels}=await import('../src/scene-lod-budget.mjs'),ordinary=f.shell.ordinary,root=ordinary.workingScene.find('mesh').object;
 const rung=new THREE.Group();rung.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardNodeMaterial()));
 seedInitialBeautyLevels(root,[{sha:'retained-rung',faces:12,root:rung}]);ordinary.beautyLods.update(f.camera,{viewportHeight:32});
 const old=ordinary.surfaceLighting;assert(old.proxyRoots.has(rung));assert(ordinary.beautyLods.materialRoots(root).includes(rung));
 f.shell.stopRendererResources();await f.shell.releaseRendererPresentation(f.ctx);assert.equal(old.proxyRoots.has(rung),false);
 await f.shell.restoreRendererPresentation(f.ctx);const next=ordinary.surfaceLighting;
 assert.notEqual(next,old);assert(next.proxyRoots.has(rung));assert(ordinary.beautyLods.materialRoots(root).includes(rung));
 ordinary.beautyLods.release(root);assert.equal(next.proxyRoots.has(rung),false,'original LOD release callback must unregister from the current owner');
 await f.shell.retire(f.ctx);await f.renderResources.retire();
 }finally{delete globalThis.self;}
});


function recordingCompiler(f){
 Object.assign(f.renderer,{contextNode:THREE.TSL.context({}),getRenderTarget:()=>null,getMRT:()=>null,setRenderTarget(){},setMRT(){},
  beginLightingPreparation(){return {node:{},commit(){},discard(){}};},async compileAsync(){f.events.push('fenced.compile');}});
}
for(const stage of ['held','superseded'])for(const operation of ['retry','withRenderer','deferDisposal','setExternalHold'])test(`${operation} refuses ${stage} preparation owners`,async()=>{
 const f=fixture();await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});recordingCompiler(f);
 const old=f.shell.ordinary.lightingPreparation;f.shell.stopRendererResources();
 if(stage==='superseded'){await f.shell.releaseRendererPresentation(f.ctx);await f.shell.restoreRendererPresentation(f.ctx);assert.notEqual(f.shell.ordinary.lightingPreparation,old);}
 let entered=0;
 try{
  await assert.rejects(async()=>{
   if(operation==='retry')return old.retry();
   if(operation==='withRenderer')return old.withRenderer(()=>{entered++;});
   if(operation==='deferDisposal')return old.deferDisposal(()=>{entered++;});
   return old.setExternalHold(true);
  },/presentation is held/);
  assert.equal(entered,0);assert.equal(f.events.filter(e=>e==='fenced.compile').length,0);
  if(stage==='held')await old.setExternalHold(false); // root cleanup must be able to drop its existing hold
  else await assert.rejects(async()=>old.setExternalHold(false),/presentation is held/);
 }finally{await f.shell.retire(f.ctx);await f.renderResources.retire();}
});

test('queued renderer operation is fenced if its preparation owner stops before dispatch',async()=>{
 const f=fixture();await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});
 let entered=0;const pending=f.shell.ordinary.lightingPreparation.withRenderer(()=>{entered++;});f.shell.stopRendererResources();
 try{await assert.rejects(pending,/presentation is held/);assert.equal(entered,0);}
 finally{await f.shell.retire(f.ctx);await f.renderResources.retire();}
});

test('current restored preparation can retry before domain reattach while drawing stays held',async()=>{
 const f=fixture();await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},appHost:{},context:f.ctx});recordingCompiler(f);
 f.shell.stopRendererResources();await f.shell.releaseRendererPresentation(f.ctx);await f.shell.restoreRendererPresentation(f.ctx);
 const owner=f.shell.ordinary.lightingPreparation;await owner.setExternalHold(true);await owner.retry();await owner.setExternalHold(false);
 assert.equal(f.events.filter(e=>e==='fenced.compile').length,2);assert.equal(f.shell.readUi().surfaces.scene.active,false);
 await f.shell.reattachVolume({volume:{},context:f.ctx});assert.equal(f.shell.readUi().surfaces.scene.active,true);
 await f.shell.retire(f.ctx);await f.renderResources.retire();
});

test('keyboard placement previews, cancels and commits through worker object history',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});const id='mesh';
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  const run=(key,input)=>f.shell.foregroundCommands[key](input,f.ctx);
  const ui=run('scene.select',{ids:[id],activeId:id}).ui;
  const base=ui.objects.find(row=>row.id===id).transform;
  assert.equal(typeof f.shell.foregroundCommands['scene.placement'],'function','worker must accept modal placement');
  for(const commit of [false,true]){
   const start=run('scene.placement',{phase:'begin',id,before:base});
   const g={id,token:start.token};const pose={...base,scale:base.scale.map(x=>x*2)};
   assert.deepEqual(run('scene.placement',{...g,phase:'preview',pose}).ui.objects.find(row=>row.id===id).transform.scale,pose.scale);
   const settled=run('scene.placement',{...g,phase:commit?'commit':'cancel'}).ui;
   assert.deepEqual(settled.objects.find(row=>row.id===id).transform.scale,commit?pose.scale:base.scale);
   assert.equal(settled.history.undoCount,commit?1:0);
  }
 }finally{await f.shell.retire(f.ctx);}
});

test('resuming an interrupted placement rolls back only the drag and admits Save with retained history',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  const invoke=(name,args)=>f.shell.foregroundCommands[name](args,f.ctx);
  invoke('scene.select',{ids:['mesh'],activeId:'mesh'});
  const changed=invoke('scene.transformComponent',{id:'mesh',field:'position.x',value:2}),before=changed.ui.objects.find(o=>o.id==='mesh').transform;
  const {token}=invoke('scene.placement',{id:'mesh',phase:'begin',before});
  invoke('scene.placement',{id:'mesh',phase:'preview',token,pose:{...before,position:[9,0,0]}});
  f.shell.stopRendererResources();await f.shell.releaseRendererPresentation(f.ctx);await f.shell.restoreRendererPresentation(f.ctx);
  await f.shell.prepareVolume({volume:{},context:f.ctx});const {ui}=await f.shell.reattachVolume({volume:{},context:f.ctx});
  assert.equal(ui.history.active,null);assert.equal(ui.history.undoCount,changed.ui.history.undoCount);
  assert.deepEqual(ui.objects.find(o=>o.id==='mesh').transform,before);assert.ok(f.shell.commands['scene.beginSave']({},f.ctx).saveIntent);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

for(const settled of [false,true])for(const action of ['undo','redo']){
 test('only a selection change owned by '+action+' permits Duplicate after Add, settled='+settled,async()=>{
  const {mountSceneWorkerEditor}=await import('../src/scene-worker-editor-page.mjs');
  const view={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
  const f=fixture();
  let editor,ui,queue=Promise.resolve();
  const page={request(name,input){
   const completion=queue.then(async()=>{
    const execute=f.shell.foregroundCommands[name]??f.shell.commands[name];
    const output=await execute(input,f.ctx);ui=output.ui;editor.render(ui);
    return {output};
   });
   queue=completion.catch(()=>{});
   return {completion};
  }};
  try{
   await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
   const first=await f.shell.commands['scene.addObject']({kind:'box',camera:view},f.ctx);
   ui=first.ui;
   editor=mountSceneWorkerEditor({document:{getElementById:id=>['transform-inspector-id','transform-inspector-name'].includes(id)?{}:null,querySelectorAll:()=>[]},
    window:new EventTarget(),page,readUi:()=>ui,readCamera:()=>view});
   await assert.rejects(editor.select(['missing']),/absent scene item/);
   const added=editor.addObject('box');
   if(settled)await added;
   const replay=editor.edits[action]();
   const [{objectId},result]=await Promise.all([added,replay]);
   assert.equal(result.changed,action==='undo');
   assert.equal(ui.selection.activeId,action==='undo'?first.objectId:objectId);
   const duplicate=editor.duplicate({id:ui.selection.activeId});
   if(action==='undo'){
    const copy=await duplicate;
    assert.equal(ui.objects.length,2);assert.equal(ui.selection.activeId,copy.objectId);
    await editor.edits.undo();assert.equal(ui.selection.activeId,first.objectId);
   }else{
    await assert.rejects(duplicate,/Select an object before editing/);
    assert.equal(ui.objects.length,2);assert.equal(ui.history.undoCount,2);
   }
  }finally{editor?.dispose();await f.shell.retire(f.ctx);}
 });
}

test('blank worker scene builds real geometry, a spot and a camera, then restores them in another session',async()=>{
 const view={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const f=fixture({postSceneDocument:async()=>({ok:true,status:200,json:async()=>({saved:'ordinary.kaminos.json'})})});
 const call=(key,input)=>f.shell.commands['scene.'+key](input,f.ctx);
 const add=kind=>call('addObject',{kind,camera:view});
 const find=id=>f.shell.ordinary.workingScene.find(id)?.object;
 await f.shell.initialize(f.ctx);
 try{
  await f.shell.attachVolume({volume:{},context:f.ctx});
  assert.equal(typeof f.shell.commands['scene.addObject'],'function','empty scenes need native object construction');
  await assert.rejects(add('invalid'),/unsupported/i);
  assert.equal((await call('editorState')).ui.history.undoCount,0);
  const cube=await add('box'),id=cube.objectId;
  assert.equal(cube.mutationApplied,true);assert.deepEqual(cube.ui.selection.ids,[id]);
  assert.deepEqual(find(id).position.toArray(),view.target);
  assert.equal(find(id).geometry.type,'BoxGeometry');assert.equal(typeof find(id).geometry.boundsTree?.raycast,'function');
  f.shell.foregroundCommands['scene.transformComponent']({id,field:'position.x',value:4},f.ctx);
  const copy=await call('duplicate',{id});
  assert.notEqual(copy.objectId,id);assert.equal(find(copy.objectId).position.x,4);
  await call('remove',{id});assert.equal(find(id),undefined);
  await call('undo');assert.equal(find(id).position.x,4);
  await call('redo');assert.equal(find(id),undefined);await call('undo');
  const spot=await add('spot-light'),camera=await add('camera');
  const light=find(spot.objectId).getObjectByProperty('isSpotLight',true);
  assert.equal(light.intensity,30);assert.equal(find(spot.objectId).parent,f.scene);
  f.shell.foregroundCommands['scene.transformComponent']({id:spot.objectId,field:'position.x',value:7},f.ctx);
  const checkLight=(root,scale)=>{
   const spot=root.getObjectByProperty('isSpotLight',true);
   assert.deepEqual(spot.getWorldPosition(new THREE.Vector3()).toArray(),[7,3,2]);
   const aim=Math.max(.5,3*scale);
   const target=new THREE.Vector3(0,0,-aim).applyEuler(root.rotation).add(root.position);
   assert.ok(spot.target.getWorldPosition(new THREE.Vector3()).distanceTo(target)<1e-6);
   assert.equal(spot.shadow.camera.far,Math.max(8,aim*3));
   assert.equal(spot.shadow.camera.near,Math.max(.1,Math.min(.5,aim*.12)));
  };
  const scaleLight=value=>f.shell.foregroundCommands['scene.transformComponent']({id:spot.objectId,field:'scale.z',value},f.ctx);
  checkLight(find(spot.objectId),1);
  scaleLight(10);assert.equal(light.shadow.camera.far,90);
  checkLight(find(spot.objectId),10);
  await call('undo');checkLight(find(spot.objectId),1);
  scaleLight(.1);checkLight(find(spot.objectId),.1);scaleLight(10);
  assert.deepEqual(find(camera.objectId).position.toArray(),view.position);
  const group=await call('group',{ids:[id,copy.objectId]});
  assert.deepEqual(group.ui.groups[0].objectIds,[id,copy.objectId]);
  assert.equal((await call('undo')).ui.groups.length,0);await call('redo');
  const saved=await call('save',{camera:view,saveAs:true,name:'ordinary'});
  assert.equal(saved.ok,true);
  const fresh=fixture({document:saved.document});
  try{
   await fresh.shell.initialize(fresh.ctx);await fresh.shell.attachVolume({volume:{},context:fresh.ctx});
   const scene=fresh.shell.ordinary.workingScene;
   assert.deepEqual(scene.objects.map(e=>e.type),['procedural-mesh','procedural-mesh','light','camera']);
   assert.deepEqual(scene.groups[0].objectIds,[id,copy.objectId]);assert.equal(scene.find(id).object.position.x,4);
   assert.equal(scene.find(spot.objectId).light.intensity,30);checkLight(scene.find(spot.objectId).object,10);
   assert.equal(scene.find(camera.objectId).camera.near,.02);
   fresh.shell.foregroundCommands['scene.transformComponent']({id,field:'position.x',value:5},fresh.ctx);
   await fresh.shell.commands['scene.undo']({},fresh.ctx);assert.equal(scene.find(id).object.position.x,4);
  }finally{await fresh.shell.retire(fresh.ctx);}
 }finally{await f.shell.retire(f.ctx);}
});

test('worker starts shared sources in a blank document, without replacing the scene or losing history',async()=>{
 const {createSceneWorkerFireResources}=await import('../src/scene-worker-fire-resources.mjs');
 const settings=JSON.parse(readFileSync(new URL('./fixtures/fire-scene-816e82aa1.json',import.meta.url))).settings;
 const view={position:[3,4,5],target:[0,0,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const presetId='vsp-'+'a'.repeat(64);
 let savedDocument;
 let controls={},active=false,sources=[],fail=true,loading=0,water=[],disposed=0;
 const volume={setSceneCompositionPresentation(){},setVolumePrimitives(){},restoreWorldFrame(){},relocateOrdinaryDomain(){},
  setImmersedSources:next=>{sources=next;},setRaymarchSmokePresentationMode:mode=>({effectiveMode:mode}),setSceneTransportConsumer(){},
  isActive:()=>active,setActive:async on=>{active=on;},isSimulationPaused:()=>false,fineDomainBounds:()=>({}),emissiveCameraState:()=>null};
 const createDomain=input=>({...createSceneWorkerFireResources({...input,readFlameControls:()=>controls,applyFlameControls:c=>{controls=c;}},{
  settingsLoader:{async prepare(plan){
   loading++;if(!plan.composition)return null;
   return {settings,presentation:'on',source:{presetId,presetRoute:new URL('http://kaminos.invalid/')},controls:{emitterSourceLaw:'immersed-source',worldSmoke:'on'}};
  }},
  mountRadiance:async()=>{if(fail)throw Error('radiance failed');return {dispose(){},canRender:()=>true,setGain(){},setSurfaceGain(){},setSurfaceScattering(){},setSmokeMode(){},setSourceSoftness(){},setDirections(){},setAngularPattern(){}};},
  loadWaterHost:async()=>({createAuthoredWaterHost:async()=>({setEmitters:v=>{water=v;},setPaused(){},state:()=>({mode:'continuous'}),dispose(){disposed++;}})}),
 }),createFireLightReceiver:base=>({outputNode:base,update(){},renderShadows(){}})});
 const f=fixture({createDomain,postSceneDocument:async()=>({ok:true,status:200,json:async()=>({saved:'authored.kaminos.json'})})});
 const call=(key,input={})=>f.shell.commands['scene.'+key](input,f.ctx);
 const add=(kind,params={})=>call('addObject',{kind,camera:view,...params});
 await f.shell.initialize(f.ctx);await f.shell.prepareVolume({volume,context:f.ctx});await f.shell.attachVolume({volume,context:f.ctx});
 try{
  const cube=await add('box'),scene=f.shell.ordinary.workingScene,root=scene.find(cube.objectId).object;
  await assert.rejects(add('flame-emitter'),/basin/i);
  await assert.rejects(add('flame-emitter',{presetId}),/radiance failed/);
  assert.equal(active,false);assert.equal(scene.objects.length,1);assert.equal((await call('editorState')).ui.history.undoCount,1);
  fail=false;
  const fire=await add('flame-emitter',{presetId});
  assert.equal(active,true);assert.equal(sources.length,1);assert.equal(fire.ui.fields[0].id,'flame-field');
  assert.equal(sources[0].id,fire.objectId);const reads=loading;
  await call('undo');assert.equal(active,false);assert.equal(scene.objects.length,1);
  await call('redo');assert.equal(active,true);assert.equal(loading,reads);assert.equal(scene.find(fire.objectId).type,'flame-emitter');
  const flameCopy=await call('duplicate',{id:fire.objectId,interactive:true});
  f.shell.frames.setForegroundServiceActive(true);
  f.shell.frames.runForegroundFrame(()=>({}));
  assert.deepEqual(sources.map(s=>s.id),[fire.objectId,flameCopy.objectId]);
  const canceled=f.shell.foregroundCommands['scene.placement']({phase:'cancel',id:flameCopy.objectId,token:flameCopy.token},f.ctx);
  f.shell.frames.runForegroundFrame(()=>({}));
  f.shell.frames.setForegroundServiceActive(false);
  assert.deepEqual(sources.map(s=>s.id),[fire.objectId]);assert.equal(canceled.ui.selection.activeId,fire.objectId);
  assert.equal(canceled.ui.history.undoCount,fire.ui.history.undoCount);
  const command=(key,input)=>f.shell.foregroundCommands['scene.'+key](input,f.ctx);
  const field='flame-field';
  const choose=id=>command('select',{ids:[id],activeId:id}).ui;
  const selected=choose(field);
  const direct=await call('duplicate',{id:cube.objectId});
  const {ui:restored}=await call('undo');
  assert.deepEqual(restored.selection,selected.selection);
  const before=restored.fields.find(row=>row.id===field).transform;
  const next=command('placement',{phase:'begin',id:restored.selection.activeId,before});
  assert.equal(next.ui.history.active.id,'@flame-domain');
  command('placement',{phase:'cancel',id:field,token:next.token});
  const {ui:replayed}=await call('redo');
  assert.equal(replayed.selection.activeId,direct.objectId);
  await call('undo');
  // Removing a provisional member leaves the same live target in either order.
  for(const copyLast of [false,true]){
   const original=choose(fire.objectId);
   const {objectId,token}=await call('duplicate',{id:fire.objectId,interactive:true});
   const ids=copyLast?[field,objectId]:[objectId,field];
   command('select',{ids,activeId:ids.at(-1)});
   const {ui}=command('placement',{phase:'cancel',id:objectId,token});
   assert.deepEqual(ui.history,{...original.history,undoCount:original.history.undoCount+1,redoCount:0});
   assert.deepEqual(ui.objects,original.objects);
   const target=ui.selection.activeId;
   const before=[...ui.fields,...ui.objects].find(row=>row.id===target).transform;
   const move=command('placement',{phase:'begin',id:target,before});
   assert.equal(move.ui.history.active.id,'@flame-domain');
   command('placement',{phase:'cancel',id:target,token:move.token});
   assert.deepEqual(ui.selection,selected.selection);
   const back=(await call('undo')).ui;
   assert.deepEqual(back.selection,original.selection);assert.deepEqual(back.objects,original.objects);
   assert.deepEqual((await call('redo')).ui.selection,selected.selection);
  }
  for(const id of [cube.objectId,fire.objectId]){
   const original=choose(id);
   const {objectId,token}=await call('duplicate',{id,interactive:true});
   choose(field);
   const {ui}=command('placement',{phase:'cancel',id:objectId,token});
   assert.deepEqual(ui.selection,selected.selection);
   assert.deepEqual(ui.history,{...original.history,undoCount:original.history.undoCount+1,redoCount:0});assert.deepEqual(ui.objects,original.objects);
  }
  choose(fire.objectId);
  const extra=await add('flame-emitter');assert.notEqual(extra.objectId,fire.objectId);
  const inlet=await add('water-emitter');assert.equal(water[0].id,inlet.objectId);
  await call('undo');assert.equal(disposed,1);assert.equal(active,true);await call('redo');
  const save=await call('save',{camera:view,saveAs:true,name:'authored'});
  const {planSceneRestore}=await import('../src/scene-persistence-core.js');
  const plan=planSceneRestore(save.document);
  savedDocument=save.document;
  assert.equal(plan.composition.flame.presetId,presetId);
  assert.deepEqual(plan.flameSources.map(s=>s.id),[fire.objectId,extra.objectId]);
  assert.equal(plan.objects.find(r=>r.id===inlet.objectId).localLiquidEmitter.mode,'continuous');
  assert.equal(scene.find(cube.objectId).object,root);
  await call('remove',{id:extra.objectId});await call('undo');assert.ok(scene.find(extra.objectId));
 }finally{await f.shell.retire(f.ctx);}
 const obstacle=savedDocument.objects.find(row=>row.type==='procedural-mesh');
 obstacle.collision={domainId:'flame-field',enabled:true};
 savedDocument.objects.find(row=>row.id==='flame-field').simulation.collision=true;
 savedDocument.composition.route.volume_collision='kiln';
 const fresh=fixture({document:savedDocument,createDomain,postSceneDocument:async()=>({ok:true,status:200,json:async()=>({saved:'cleared.kaminos.json'})})});
 const run=(key,input={})=>fresh.shell.commands['scene.'+key](input,fresh.ctx);
 try{
  await fresh.shell.initialize(fresh.ctx);await fresh.shell.prepareVolume({volume,context:fresh.ctx});await fresh.shell.attachVolume({volume,context:fresh.ctx});
  const scene=fresh.shell.ordinary.workingScene;
  const [cube,first,extra,inlet]=scene.objects.map(o=>o.id);
  assert.equal((await run('editorState')).ui.history.undoCount,0);
  await run('remove',{id:extra});
  await run('group',{ids:[cube,first]});
  const group=structuredClone(scene.groups);
  assert.deepEqual(fresh.shell.volumeOptions.getSceneCollision().memberIds,[cube]);
  const waterOnly=await run('remove',{id:first});
  assert.equal(scene.find(cube).collision,null);
  assert.equal(fresh.shell.volumeOptions.getSceneCollision(),null);
  assert.equal(active,false);assert.deepEqual(waterOnly.ui.fields.map(f=>f.id),['water-field']);
  assert.deepEqual(scene.objects.map(o=>o.id),[cube,inlet]);
  const dry=await run('remove',{id:inlet});assert.equal(dry.ui.fields.length,0);
  const cleared=await run('save',{camera:view,saveAs:true,name:'cleared'});
  const {planSceneRestore}=await import('../src/scene-persistence-core.js');
  const empty=planSceneRestore(cleared.document);
  assert.ok(!empty.composition&&!empty.localLiquid);assert.deepEqual(empty.objects.map(o=>o.id),[cube]);
  await run('undo');assert.equal(water[0].id,inlet);
  const reads=loading;
  await run('undo');assert.equal(active,true);assert.equal(loading,reads);
  assert.deepEqual(scene.objects.map(o=>o.id),[cube,first,inlet]);
  assert.deepEqual(scene.groups,group);
  assert.deepEqual(scene.find(cube).collision,obstacle.collision);
  assert.deepEqual(fresh.shell.volumeOptions.getSceneCollision().memberIds,[cube]);
  await run('redo');assert.equal(active,false);await run('undo');
  const copy=await run('duplicate',{id:inlet});assert.notEqual(copy.objectId,inlet);
  assert.equal(scene.find(copy.objectId).localLiquidEmitter.mode,'continuous');
  await run('undo');assert.equal(scene.objects.length,3);
 }finally{await fresh.shell.retire(fresh.ctx);}
});

async function finiteWaterFixture(){
 const {createSceneWorkerFireResources}=await import('../src/scene-worker-fire-resources.mjs');
 const {authoredMlsSetup}=await import('../src/authored-mls-water.mjs');
 const createDomain=input=>({...createSceneWorkerFireResources({...input,readFlameControls:()=>({}),applyFlameControls(){}},{
  settingsLoader:{async prepare(){return null;}},
 }),createFireLightReceiver:base=>({outputNode:base})});
 const view={position:[3,4,5],target:[0,0,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const volume={setSceneCompositionPresentation(){},setVolumePrimitives(){},restoreWorldFrame(){},relocateOrdinaryDomain(){},isActive:()=>false,setActive:async()=>{}};
 const open=async document=>{
  const f=fixture({document,createDomain,postSceneDocument:async()=>({ok:true,status:200,json:async()=>({saved:'finite.kaminos.json'})})});
  await f.shell.initialize(f.ctx);await f.shell.prepareVolume({volume,context:f.ctx});await f.shell.attachVolume({volume,context:f.ctx});
  return f;
 };
 return {open,view,authoredMlsSetup};
}

for(const savedCase of ['walls','grid','omitted width','omitted container']){
 test('Add water uses restored simulation bounds and source defaults, '+savedCase,async()=>{
  const {open,view,authoredMlsSetup}=await finiteWaterFixture();
  const add=(f,kind)=>f.shell.commands['scene.addObject']({kind,camera:view},f.ctx);
  const save=async f=>(await f.shell.commands['scene.save']({camera:view,saveAs:true,name:'finite'},f.ctx)).document;
  const original=await open();
  let saved;
  try{await add(original,'water-volume');saved=await save(original);}
  finally{await original.shell.retire(original.ctx);}
  const drop=saved.objects.find(r=>r.localLiquidEmitter).localLiquidEmitter.drop;
  const bounds={min:[-.5,-1,-2],max:[.5,3,2]},sampling=saved.localLiquid.waterSampling;
  if(savedCase==='walls')sampling.container=bounds;
  if(savedCase==='grid')Object.assign(sampling,{container:null,worldBounds:bounds});
  if(savedCase==='omitted width')delete drop.width;
  if(savedCase==='omitted container')delete drop.container;
  const expected=savedCase.startsWith('omitted')?[.9,1,0]:[0,1.9,0];
  const check=async f=>{
   const doc=await save(f),sources=doc.objects.filter(r=>r.localLiquidEmitter);
   const release=authoredMlsSetup(sources,doc.localLiquid);
   const sites=new Set();
   for(let i=0;i<release.initialParticles.length;i+=20)sites.add(release.initialParticles.subarray(i,i+3).join(','));
   assert.equal(sites.size,13718);assert.deepEqual(sources[1].transform.position,expected);
   return doc;
  };
  const restored=await open(saved);
  try{
   await add(restored,'water-emitter');
   assert.deepEqual(restored.shell.ordinary.workingScene.objects[1].object.position.toArray(),expected);
   await restored.shell.commands['scene.undo']({},restored.ctx);
   await add(restored,'water-volume');await check(restored);
   await restored.shell.commands['scene.undo']({},restored.ctx);
   await restored.shell.commands['scene.redo']({},restored.ctx);
   const reopened=await open(await check(restored));
   try{await check(reopened);}finally{await reopened.shell.retire(reopened.ctx);}
  }finally{await restored.shell.retire(restored.ctx);}
 });
}

for(const target of [[0,0,0],[.6,0,0]])test('finite water preview tracks shared release sampling through membership edits and reopen, second target '+target,async()=>{
 const {open,view,authoredMlsSetup}=await finiteWaterFixture();
 let setup;
 const check=(f,n)=>{
  const {objects}=f.shell.ordinary.workingScene,records=objects.map(row=>f.shell.ordinary.authored.records.serialize(row));
  const release=authoredMlsSetup(records,setup);
  if(n===2){
   const sites=new Set();
   assert.equal(release.initialParticles.length,20*release.initialCount);
   for(let i=0;i<release.initialParticles.length;i+=20)sites.add(release.initialParticles.subarray(i,i+3).join(','));
   assert.equal(sites.size,release.initialCount,'two previews with space must populate distinct solver positions');
   assert.notEqual(records[0].id,records[1].id);
   assert.deepEqual(records.map(r=>r.label),['Water volume','Water volume 2']);
   assert.deepEqual(records.map(r=>r.transform.position),[[0,1,0],[.9,1,0]]);
  }
  const previews=objects.map(row=>row.object.getObjectByName('Initial water particles'));
  assert.equal(previews.length,n);
  assert.equal(previews.reduce((sum,p)=>sum+p.count,0),release.initialCount);
  for(const p of previews)assert.ok(Math.abs(p.userData.spacing-release.waterSampling.spacing)<1e-10);
  return previews.map(p=>p.count);
 };
 const f=await open(),call=(key,input={})=>f.shell.commands['scene.'+key](input,f.ctx);
 try{
  await call('addObject',{kind:'water-volume',camera:view});
  setup=(await call('save',{camera:view,saveAs:true,name:'initial'})).document.localLiquid;
  const initial=check(f,1);
  const {ui:original}=await call('editorState');
  const {objectId,token}=await call('duplicate',{id:original.selection.activeId,interactive:true});
  const field='water-field',command=(key,input)=>f.shell.foregroundCommands['scene.'+key](input,f.ctx).ui;
  const selected=command('select',{ids:[field],activeId:field});
  const canceled=command('placement',{phase:'cancel',id:objectId,token});
  assert.equal(canceled.selection.activeId,field);assert.deepEqual(canceled.selection,selected.selection);
  assert.deepEqual(canceled.history,{...original.history,undoCount:original.history.undoCount+1});assert.deepEqual(check(f,1),initial);
  assert.deepEqual((await call('undo')).ui.selection,original.selection);
  assert.deepEqual((await call('redo')).ui.selection,selected.selection);
  await call('duplicate',{id:original.selection.activeId});
  assert.equal((await call('undo')).ui.selection.activeId,field);
  assert.deepEqual(check(f,1),initial);
  const one=check(f,1);
  const second=await call('addObject',{kind:'water-volume',camera:{...view,target}});
  const two=check(f,2);
  assert.equal(second.ui.selection.activeId,second.objectId);
  await call('undo');assert.deepEqual(check(f,1),one);
  const replay=await call('redo');assert.equal(replay.ui.selection.activeId,second.objectId);
  assert.deepEqual(check(f,2),two);
  await call('remove',{id:second.objectId});assert.deepEqual(check(f,1),one);
  await call('undo');assert.deepEqual(check(f,2),two);
  await call('redo');assert.deepEqual(check(f,1),one);await call('undo');
  const saved=await call('save',{camera:view,saveAs:true,name:'finite'}),fresh=await open(saved.document);
  try{assert.deepEqual(check(fresh,2),two);}finally{await fresh.shell.retire(fresh.ctx);}
 }finally{await f.shell.retire(f.ctx);}
});

test('saved meshes can draw and pick the nearest object before indexing completes',async t=>{
 const {captureSceneWorkerCamera}=await import('../src/scene-worker-page.mjs');
 const {prepareNavigationGeometry}=await import('../src/scene-navigation.mjs');
 const jobs=[],sent=Promise.withResolvers();
 let worker;
 const original=globalThis.Worker,scope=globalThis.self;
 globalThis.Worker=class {
  constructor(url){assert.match(url.pathname,/navigation-bvh/);worker=this;}
  postMessage(message){jobs.push(message);sent.resolve();}
  terminate(){}
 };
 globalThis.self={URL,postMessage:data=>worker.onmessage({data})};
 t.after(()=>{worker?.onerror({message:'test worker shutdown'});globalThis.Worker=original;globalThis.self=scope;});
 await import('../src/navigation-bvh.worker.mjs');
 const data=saved('back'),front=saved('front').objects[0];
 front.transform.position[2]+=10;data.objects.push(front);
 const f=fixture({document:data});
 await f.shell.initialize(f.ctx);
 const load=f.shell.attachVolume({volume:{},context:f.ctx});
 try{
  await Promise.race([sent.promise,load.then(()=>assert.fail('no navigation work'))]);
  const admitted=await Promise.race([load.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]);
  assert.equal(admitted,true,'admission still waits for the navigation worker');
  f.shell.applyFrameInputs({now:1},f.ctx);f.shell.frames.setForegroundServiceActive(true);
  assert.equal(f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn,true);
  const root=f.shell.ordinary.workingScene.find('front').object;
  root.updateWorldMatrix(true,true);
  const mesh=root.getObjectByProperty('isMesh',true),g=mesh.geometry;
  const target=new THREE.Vector3();
  for(let i=0;i<3;i++)target.add(new THREE.Vector3().fromBufferAttribute(g.attributes.position,g.index?.getX(i)??i));
  target.divideScalar(3).applyMatrix4(mesh.matrixWorld);
  const camera=f.camera.clone();camera.position.copy(target);camera.position.z+=5;camera.lookAt(target);camera.updateMatrixWorld(true);
  const pick=()=>f.shell.foregroundCommands['scene.pick']({extend:false,ndc:{x:0,y:0},viewport:f.payload.viewport,camera:captureSceneWorkerCamera(camera,target)},f.ctx).ui.selection.activeId;
  assert.ok(!g.boundsTree);assert.equal(pick(),'front');
  for(const request of jobs.splice(0))self.onmessage({data:request});
  await prepareNavigationGeometry(root);
  assert.ok(g.boundsTree);assert.equal(pick(),'front');
 }finally{
  for(const request of jobs.splice(0))self.onmessage({data:request});
  await load;await f.shell.retire(f.ctx);
 }
});

test('interactive Duplicate owns the copy until placement ends and records only its accepted pose',async()=>{
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const f=fixture(),call=(key,input)=>f.shell.commands['scene.'+key](input,f.ctx);
 const place=input=>f.shell.foregroundCommands['scene.placement'](input,f.ctx).ui;
 await f.shell.initialize(f.ctx);
 try{
  await f.shell.attachVolume({volume:{},context:f.ctx});
  const original=await call('addObject',{kind:'box',camera}),id=original.objectId;
  const before=original.ui.objects[0].transform,pose={...before,position:[3,1,0]};
  const duplicate=()=>call('duplicate',{id,before,interactive:true});
  const begin=async()=>{
   const {objectId,token,ui}=await duplicate();
   assert.equal(ui.history.undoCount,1,'a tentative copy must not enter history');
   assert.equal(ui.history.active?.id,objectId);
   assert.equal(ui.selection.activeId,objectId);
   assert.equal(ui.objects.length,2);
   assert.ok(token);
   assert.throws(()=>call('beginSave',{}),/active scene edit/);
   const gesture={id:objectId,token};
   assert.deepEqual(place({...gesture,phase:'preview',pose}).objects[1].transform,pose);
   return gesture;
  };
  const a=await begin();
  const reverted=place({...a,phase:'cancel'});
  assert.deepEqual(reverted.objects.map(row=>row.id),[id]);
  assert.deepEqual(reverted.selection,original.ui.selection);
  assert.deepEqual(reverted.history,original.ui.history);
  const b=await begin();
  assert.throws(()=>place({...a,phase:'commit'}),/ended/);
  const kept=place({...b,phase:'commit'});
  assert.equal(kept.history.undoCount,2);
  assert.equal(kept.history.active,null);
  assert.deepEqual(kept.objects[0].transform,before);
  assert.deepEqual(kept.objects[1].transform,pose);
  let {ui}=await call('undo');
  assert.deepEqual(ui.objects.map(row=>row.id),[id]);
  assert.equal(ui.history.redoCount,1);
  const c=await begin();
  assert.equal(place({...c,phase:'cancel'}).history.redoCount,1);
  ({ui}=await call('redo'));
  assert.deepEqual(ui.objects.map(row=>row.id),[id,b.id]);
  assert.equal(ui.selection.activeId,b.id);
  assert.deepEqual(ui.objects[1].transform,pose);
  const direct=await call('duplicate',{id});
  assert.equal(direct.ui.history.active,null);
  assert.equal(direct.ui.history.undoCount,3);
  assert.deepEqual(direct.ui.objects[2].transform,before);
  await assert.rejects(duplicate(),/select/i,'a stale request cannot duplicate a different selection');
 }finally{await f.shell.retire(f.ctx);}
});

test('Undo of Add Light returns to the deliberate selection before undoing that choice',async()=>{
 globalThis.self=globalThis;
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const f=fixture(),call=(key,input)=>f.shell.commands['scene.'+key](input,f.ctx);
 const run=(key,input)=>f.shell.foregroundCommands['scene.'+key](input,f.ctx).ui;
 await f.shell.initialize(f.ctx);
 try{
  await f.shell.attachVolume({volume:{},context:f.ctx});
  const {objectId:id}=await call('addObject',{kind:'box',camera});
  const {objectId:light}=await call('addObject',{kind:'spot-light',camera});
  const chosen=run('select',{ids:[id]});
  const second=await call('addObject',{kind:'spot-light',camera});
  const {ui:back}=await call('undo');
  assert.deepEqual(back.selection,chosen.selection);
  assert.equal((await call('undo')).ui.selection.activeId,light);
  assert.equal((await call('redo')).ui.selection.activeId,id);
  assert.equal((await call('redo')).ui.selection.activeId,second.objectId);
  const target=(await call('undo')).ui.selection.activeId;
  const moved=run('transformComponent',{id:target,field:'position.x',value:5});
  assert.equal(moved.objects[0].transform.position[0],5);
  assert.deepEqual(moved.objects[1].transform,chosen.objects[1].transform);
 }finally{await f.shell.retire(f.ctx);}
});

test('Undo of a placed copy returns the next transform to the selected cube before an unrelated light',async()=>{
 globalThis.self=globalThis;
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const f=fixture(),call=(key,input)=>f.shell.commands['scene.'+key](input,f.ctx);
 const run=(key,input)=>f.shell.foregroundCommands['scene.'+key](input,f.ctx).ui;
 await f.shell.initialize(f.ctx);
 try{
  await f.shell.attachVolume({volume:{},context:f.ctx});
  const {objectId:id}=await call('addObject',{kind:'box',camera});
  await call('addObject',{kind:'spot-light',camera});
  const original=run('select',{ids:[id],activeId:id});
  assert.equal(original.history.undoCount,3,'the intentional selection follows both additions');
  const prior=(await call('undo')).ui;
  assert.deepEqual(prior.objects,original.objects);
  assert.equal(prior.selection.activeId,original.objects[1].id);
  assert.deepEqual(run('select',{ids:[prior.selection.activeId]}).history,prior.history,'reselection preserves Redo');
  assert.throws(()=>run('select',{ids:['absent']}),/absent/);
  const replay=(await call('redo')).ui;
  assert.deepEqual(replay.selection,original.selection);
  assert.deepEqual(replay.history,original.history);
  const pose={...original.objects[0].transform,position:[2,1,0]};
  for(const phase of ['cancel','commit']){
   const {objectId,token}=await call('duplicate',{id,interactive:true});
   run('placement',{id:objectId,token,phase:'preview',pose});
   const after=run('placement',{id:objectId,token,phase});
   if(phase==='cancel'){
    assert.deepEqual(after.selection,original.selection);assert.deepEqual(after.history,original.history);
    continue;
   }
   assert.equal(after.history.undoCount,original.history.undoCount+1);
   const {ui}=await call('undo');
   assert.deepEqual(ui.objects,original.objects);assert.deepEqual(ui.selection,original.selection);
   assert.equal(ui.history.undoCount,original.history.undoCount);assert.equal(ui.history.redoCount,1);
   const {ui:redo}=await call('redo');
   assert.equal(redo.selection.activeId,objectId);assert.deepEqual(redo.objects[2].transform,pose);
   const {ui:back}=await call('undo');
   const moved=run('transformComponent',{id:back.selection.activeId,field:'position.x',value:5});
   assert.equal(moved.objects[0].transform.position[0],5);
   assert.deepEqual(moved.objects[1].transform,original.objects[1].transform);
  }
 }finally{await f.shell.retire(f.ctx);}
});

test('interrupted Duplicate releases the tentative copy and leaves the original available to save',async()=>{
 globalThis.self=globalThis;const f=fixture({document:saved()});
 try{
  await f.shell.initialize(f.ctx);await f.shell.attachVolume({volume:{},context:f.ctx});
  const {ui:original}=f.shell.foregroundCommands['scene.select']({ids:['mesh']},f.ctx);
  const before=original.objects.find(o=>o.id==='mesh').transform;
  await f.shell.commands['scene.duplicate']({id:'mesh',interactive:true,before},f.ctx);
  f.shell.stopRendererResources();await f.shell.releaseRendererPresentation(f.ctx);await f.shell.restoreRendererPresentation(f.ctx);
  await f.shell.prepareVolume({volume:{},context:f.ctx});const {ui}=await f.shell.reattachVolume({volume:{},context:f.ctx});
  assert.deepEqual(ui.objects.map(o=>o.id),original.objects.map(o=>o.id));
  assert.deepEqual(ui.selection,original.selection);
  assert.deepEqual(ui.history,original.history);
  assert.ok(f.shell.commands['scene.beginSave']({},f.ctx).saveIntent);
 }finally{await f.shell.retire(f.ctx);delete globalThis.self;}
});

test('Duplicate cannot strand a copy on failed acknowledgement or overwrite a newer selection',async()=>{
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 const f=fixture(),call=(key,input)=>f.shell.commands['scene.'+key](input,f.ctx);
 const fg=(key,input)=>f.shell.foregroundCommands['scene.'+key](input,f.ctx).ui;
 await f.shell.initialize(f.ctx);
 try{
  await f.shell.attachVolume({volume:{},context:f.ctx});
  const {objectId:other}=await call('addObject',{kind:'box',camera});
  const {objectId:id,ui:original}=await call('addObject',{kind:'box',camera});
  const commit=f.ctx.commitForeground;
  f.ctx.commitForeground=async run=>{
   await commit(run);
   f.ctx.commitForeground=commit;
   throw Object.assign(Error('draw failed'),{mutationApplied:true});
  };
  await assert.rejects(call('duplicate',{id,interactive:true}),/draw failed/);
  const after=(await call('editorState')).ui;
  assert.deepEqual(after.history,original.history);
  assert.deepEqual(after.objects.map(o=>o.id),[other,id]);
  const {objectId,token}=await call('duplicate',{id,interactive:true});
  await assert.rejects(call('remove',{id:objectId}),/active scene edit/);
  fg('select',{ids:[other]});
  const canceled=fg('placement',{phase:'cancel',id:objectId,token});
  assert.deepEqual(canceled.objects.map(o=>o.id),[other,id]);
  assert.equal(canceled.selection.activeId,other);
  const undoChoice=(await call('undo')).ui;
  assert.deepEqual(undoChoice.objects,original.objects);
  assert.deepEqual(undoChoice.selection,original.selection);
  assert.deepEqual(canceled.history,{...original.history,undoCount:original.history.undoCount+1});
  const same=await call('duplicate',{id,interactive:true});
  fg('select',{ids:[id]});
  const unchanged=fg('placement',{phase:'cancel',id:same.objectId,token:same.token});
  assert.deepEqual(unchanged.history,undoChoice.history,'choosing the original preserves Redo');
  assert.deepEqual((await call('redo')).ui.selection,canceled.selection);
  const copy=await call('duplicate',{id:other,interactive:true});
  fg('select',{ids:[]});
  const cleared=fg('placement',{phase:'cancel',id:copy.objectId,token:copy.token});
  assert.deepEqual(cleared.selection,{ids:[],activeId:null});
  assert.deepEqual(cleared.history,{...canceled.history,undoCount:canceled.history.undoCount+1});
  assert.deepEqual((await call('undo')).ui.selection,canceled.selection);
  assert.deepEqual((await call('redo')).ui.selection,cleared.selection);
 }finally{await f.shell.retire(f.ctx);}
});

for(const scenario of ['live-cancel-load','live-hidden','live-switch','live-switch-early','live-name','live-slots','live-glaze-slots','live-glaze-during-first','live-glaze-during-arrival','live-glaze-during-failed-arrival','live-glaze-during-failed-full','live-glaze-during-rejection','live-glaze-edited-arrival','live-light-arrival','live-shadow-arrival','live-failed-view-arrival','live-edited-arrival','live-retry-arrival','live-reapply-arrival','live-replace-arrival','live-success','live-light','live-remove-light','live-undo-light','live-camera','live-return','live-snapshot','live-arrival','live-layout-delete','live-layout-replace','live-change','live-detail','live-disable','live-reenable','live-delete','live-replace','live-loss','live-edit','live-device-retry-lit','live-undo-lit','ordinary','smoke-only','pending','retry','disable','disable-pending','disable-retry','plain-rejected','deletion','newer','undo-lit','undo-unlit','device-lit','device-unlit','device-retry-lit'])test('receiving preparation '+scenario+' respects the current worker scene',async()=>{
 const live=scenario.startsWith('live-'),glaze=scenario.startsWith('live-glaze-');
 const during=glaze&&scenario.startsWith('live-glaze-during-')?scenario.slice('live-glaze-during-'.length):null;
 const fullArrival=during==='failed-full',failedArrival=fullArrival||during==='failed-arrival';
 const duringArrival=failedArrival||during==='arrival';
 let onYield;
 const next=during?'slots':glaze?scenario.slice('live-glaze-'.length):live?scenario.slice(5):scenario;
 const {mountDistributedSceneRadiance}=await import('../src/scene-hybrid-radiance.mjs');
 globalThis.self=globalThis;
 const undo=next==='undo-lit'||next==='undo-unlit',deviceRestore=next.startsWith('device-'),restore=undo||deviceRestore;
 const deletion=live||next==='deletion'||next==='newer'||restore;
 const {createSceneWorkerFireResources}=await import('../src/scene-worker-fire-resources.mjs');
 const settings=JSON.parse(readFileSync(new URL('./fixtures/fire-scene-816e82aa1.json',import.meta.url))).settings;
 const view={position:[3,4,5],target:[0,0,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 let active=false,controls={},consume,policy,attempts=0,hidden=false;
 const field={source:{status:'encoded',texture:{createView:()=>({})},dimensions:[4,8,4],localMax:[1,3,1],generation:1,frame:1}};
 const volume={setSceneCompositionPresentation(){},setVolumePrimitives(){},restoreWorldFrame(){},relocateOrdinaryDomain(){},
  setImmersedSources(){},setRaymarchSmokePresentationMode:mode=>({effectiveMode:mode}),setSceneTransportConsumer(){},
  isActive:()=>active,setActive:async on=>{active=on;},isSimulationPaused:()=>false,fineDomainBounds:()=>({}),emissiveCameraState:()=>null,
  opticalParticleSettings:()=>({enabled:true}),setOpticalParticles(){},setControls(){},opticalParticleState:()=>({}),
  setSceneMediumSource(){},setSceneSourceFrameConsumer(fn,p){consume=fn;policy=p;},setSceneDistributedLightFrame(){},sceneVolumeSourceField:()=>field.source};
 const createDomain=input=>({...createSceneWorkerFireResources({...input,readFlameControls:()=>controls,applyFlameControls:c=>{controls=c;}},{
  settingsLoader:{async prepare(plan){return plan.composition?{settings,presentation:'on',source:{presetId:'vsp-'+'a'.repeat(64),presetRoute:new URL('http://kaminos.invalid/')},controls:{emitterSourceLaw:'immersed-source',worldSmoke:'on'}}:null;}},
  mountRadiance:async({readResources})=>lamp=mountDistributedSceneRadiance({...readResources(),device,volumeGrid:2,smokeRefinement:1,pointCount:1,surfaceEnabled:hidden,
   createShadow:()=>({visibility:THREE.TSL.float(1),render(){},debugState:()=>({}),dispose(){}})}),
 }),createFireLightReceiver:base=>({outputNode:base,update(){},renderShadows(){}})});
 const f=fixture(deletion?{createDomain}:{document:saved()}),entered=Promise.withResolvers(),release=Promise.withResolvers();
 const device={...f.device,queue:{...f.device.queue,writeBuffer(){},submit(){}},limits:{maxUniformBufferBindingSize:65536,maxStorageBufferBindingSize:1e9,maxTextureDimension2D:1024,maxTextureDimension3D:256,maxComputeWorkgroupsPerDimension:65535},
  createBuffer:()=>({destroy(){}}),createTexture:()=>({createView:()=>({}),destroy(){}}),
  createBindGroup:()=>({}),createCommandEncoder:()=>({beginComputePass:()=>({setPipeline(){},setBindGroup(){},dispatchWorkgroups(){},end(){}}),finish:()=>({})}),
  createShaderModule:()=>({}),createComputePipeline:()=>({getBindGroupLayout:()=>({})})};
 const savedUsage=globalThis.GPUBufferUsage,savedTexture=globalThis.GPUTextureUsage;
 globalThis.GPUBufferUsage={STORAGE:1,COPY_DST:2,UNIFORM:4,COPY_SRC:8};
 globalThis.GPUTextureUsage={STORAGE_BINDING:1,TEXTURE_BINDING:2,COPY_SRC:4};
 const disable=next.startsWith('disable');
 const ownerSource=()=>f.shell.ordinary.surfaceLighting.source;
 if(deletion)f.payload.location.href+='&volume_light_field=1&volume_light_field_distributed=1&volume_light_field_hybrid=1';
 const persistent=restore||['ordinary','smoke-only','plain-rejected'].includes(next);
 const wall=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
 const authored=wall.material;
 const projected=[],behind=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
 let box,light,recipeId,mesh,slot;
 const lights=()=>{const ids=[];f.scene.traverseVisible(o=>{if(o.isLight&&o.layers.test(f.camera.layers))ids.push(o.id);});return ids;};
 let fail=!live||restore,lamp,retried=false,secondary=false,turnOff;
 let commits=0,discards=0,switchDetail;
 if(live)f.renderer.beginLightingPreparation=(scene,expected)=>({
  node:{},shared:!fullArrival&&commits>0&&expected instanceof Map,commit(){commits++;},discard(){discards++;}
 });
 Object.assign(f.renderer,{library:new THREE.StandardNodeLibrary(),contextNode:THREE.TSL.context({}),
  getRenderTarget:()=>null,getMRT:()=>null,setRenderTarget(){},setMRT(){},
  async compileAsync(scene,camera,unused,options){
   if(secondary)throw Error('unrelated graph');
   const attachment=ownerSource().renderTarget.textures.some(t=>t.name==='surfaceIrradiance');
   if(attachment){
    attempts++;
    if(live){
     if(!commits)assert.ok(wall.material===authored,'pending compilation never replaces the authored material');
     if(!commits)assert.ok(options.preparedMaterials.get(wall)?.sceneRadianceNode);
     const frustum=new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse),camera.coordinateSystem);
     const receivers=new Map();
     scene.traverseVisible(mesh=>{
      if(mesh.isMesh&&mesh.layers.test(camera.layers)&&(!mesh.frustumCulled||frustum.intersectsObject(mesh)))receivers.set(mesh,options.preparedMaterials.get(mesh)??mesh.material);
     });
     projected.push({receivers,lights:lights(),pass:scene.name,only:options.prepareOnly&&new Set(options.prepareOnly)});
     if(attempts===4)switchDetail?.();
     if(next==='failed-view-arrival'&&attempts===6)fail=true;
     await options.yieldToMain(async()=>{
      onYield?.(options);
      const incremental=commits>0&&(next.endsWith('arrival')||next==='slots'||next==='name');
      assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,incremental);
      assert.equal(ownerSource().renderTarget.textures.some(t=>t.name==='surfaceIrradiance'),incremental);
     });
     if(next==='switch-early'&&attempts===1)behind.visible=false;
     if(next==='return'&&attempts<=2){
      f.camera.lookAt(0,0,attempts===1?5:-1);f.camera.updateMatrixWorld();
     }
     retried=!!options.retryPipelines;
     entered.resolve();
     // The second request can finish before the old driver's callback.
     const stale=(next==='reenable'&&attempts<=2)||(during==='rejection'&&attempts===2);
     if(next!=='reenable'||stale)options.pipelineWork.push(release.promise.then(()=>fail||stale?[{status:'rejected',reason:Error('receiving pipeline failed')}]:[]));
     return;
    }
   }
   if(persistent){
    if(!attachment&&next==='plain-rejected')throw Error('replacement itself failed');
    if(!attachment)return;
   }else if(!scene.name.includes('receiving'))return;
   if(fail&&(!disable||wall.material.sceneRadianceNode)){turnOff?.();entered.resolve();await release.promise;throw Error('receiving pipeline failed');}
   retried=!!options.retryPipelines;
  }});
 try{
  await f.shell.initialize(f.ctx);
  if(deletion)await f.shell.prepareVolume({volume,context:f.ctx});
  await f.shell.attachVolume({volume:deletion?volume:{},appHost:{},context:f.ctx});
  f.shell.frames.setForegroundServiceActive(true);
  const draw=()=>f.shell.frames.runForegroundFrame(()=>({})).sceneDrawn;
  assert.equal(draw(),true);
  const owner=f.shell.ordinary.lightingPreparation;
  function mount(){
   return mountDistributedSceneRadiance({renderer:f.renderer,scene:f.scene,device,volumeGrid:2,smokeRefinement:1,pointCount:1,
    prototype:{setSceneMediumSource(){},setSceneSourceFrameConsumer(){},setSceneDistributedLightFrame(){}},
    surfaceLighting:f.shell.ordinary.surfaceLighting,
    rebuild:{hold:value=>owner.setExternalHold(value),prepare:change=>owner.request(change)},
    createShadow:()=>({visibility:THREE.TSL.float(1),debugState:()=>({}),dispose(){}})});
  }
  const call=(name,values={})=>f.shell.commands['scene.'+name](values,f.ctx);
  let fire;
  if(deletion){
   box=await call('addObject',{kind:'box',camera:view});
   if(['snapshot','slots','name'].includes(next)){
    const root=f.shell.ordinary.workingScene.find(box.objectId).object;
    root.traverseVisible(m=>{if(m.isMesh)mesh??=m;});
    mesh.frustumCulled=false;
    if(next==='slots'){
     mesh.material=[mesh.material,mesh.material.clone()];
     mesh.geometry.groups.forEach((g,i)=>g.materialIndex=i%2);
    }
    const {materialSlots}=await import('../src/scene-material-recipes.mjs');
    slot=materialSlots(root)[0].key;
    ({recipeId}=await call('materialCreate',{objectId:box.objectId,slot,implementation:glaze?'kiln-glaze':'standard-surface'}));
   }
   fire=await call('addObject',{kind:'flame-emitter',camera:view,presetId:'vsp-'+'a'.repeat(64)});
   if(next==='hidden'){
    const {document}=await call('captureDocument',{camera:view});
    document.editorDisplay={...document.editorDisplay,hiddenIds:['flame-field']};
    delete document.opticalParticleSetup;hidden=true;
    await call('applyDocument',{document});
    assert.equal(lamp.liveLightingState().requested,null);
    assert.equal(active,false);assert.equal(draw(),true,'hidden fire needs no source');
    await call('remove',{id:fire.objectId});assert.equal(draw(),true);
    await call('undo');assert.equal(active,false);assert.equal(draw(),true);
    f.shell.stopRendererResources();
    await f.shell.releaseVolume({context:f.ctx});
    await f.shell.releaseRendererPresentation(f.ctx);
    await f.shell.restoreRendererPresentation(f.ctx);
    const replacement={...volume};
    await f.shell.prepareVolume({volume:replacement,context:f.ctx});
    await replacement.setActive(false);
    await f.shell.reattachVolume({volume:replacement,context:f.ctx});
    f.shell.frames.setForegroundServiceActive(true);
    assert.equal(draw(),true);assert.equal(attempts,0);
    return;
   }
   assert.equal(draw(),false,'an active native source must be current');
   if(restore){
    const {document}=await call('captureDocument',{camera:view});
    document.opticalParticleSetup={particles:{enabled:true},sharedLighting:{enabled:true,lightSurfaces:false}};
    await call('applyDocument',{document});
    assert.equal(attempts,0);
   }
  }else{
   if(disable)f.scene.add(wall);
   lamp=mount();
  }
  const configure=lightSurfaces=>{lamp.configureLiveLighting({enabled:true,lightSurfaces});lamp.prepareSurfaceMaterials();};
  const setSurfaces=lightSurfaces=>f.shell.foregroundCommands['fire.configureLighting']({enabled:true,lightSurfaces},f.ctx);
  const solve=async lit=>{
   // No HDR in this fixture. Deliver the same scatter generation as the source.
   f.scene.environment=null;
   await new Promise(done=>setImmediate(done));
   lamp.configureLiveLighting({intervalMs:.001});
   field.source.frame++;
   field.source.generation++;
   field.source.scatteringTexture=device.createTexture();
   field.source.scatteringGeneration=field.source.generation;
   assert.ok(policy.due('test'),'the restored field must accept a source');
   consume({...field,domainIdentity:'test'});
   const {applied,error}=lamp.liveLightingState();
   assert.equal(lamp.debugState().status,'submitted-awaiting-presentation',error??'source solve');
   assert.equal(applied?.generation,field.source.generation);
   assert.equal(applied?.lightSurfaces,lit);
   assert.equal(!!lamp.debugState().frame.pointRegions,lit);
  };
  if(live){wall.frustumCulled=false;f.scene.add(wall);}
  if(next==='remove-light'||next==='undo-light')light=await call('addObject',{kind:'spot-light',camera:view});
  if(next==='undo-light')await call('remove',{id:light.objectId});
  if(next==='camera'||next==='return'){
   f.camera.position.set(0,0,0);f.camera.lookAt(0,0,-1);f.camera.updateMatrixWorld();
   behind.position.z=5;f.scene.add(behind);behind.updateMatrixWorld();
  }
  if(next.startsWith('switch')){behind.frustumCulled=false;f.scene.add(behind);}
  const gesture=(name,input)=>f.shell.foregroundCommands['scene.material'+name](input,f.ctx);
  let preview;
  if(during){
   onYield=({preparedMaterials,prepareOnly})=>{
    if(attempts!==(duringArrival?4:2))return;
    if(fullArrival)assert.equal(prepareOnly,null);
    else if(duringArrival)assert.equal(prepareOnly.has(mesh),false);
    const slot=preparedMaterials.get(mesh)[0];
    assert.ok(slot.roughnessNode===mesh.material[0].roughnessNode);
    preview=gesture('Begin',{recipeId,label:'Edit pending glaze'});
    for(const roughness of [.22,.24,.26])gesture('Preview',{recipeId,gestureId:preview.gestureId,patch:{parameters:{roughness}}});
    assert.equal(draw(),true);
   };
  }
  if(next==='detail'){
   const lod=f.shell.ordinary.beautyLods,detail=Promise.withResolvers();
   const waiting=Promise.withResolvers();
   lod.whenIdle=()=>{waiting.resolve();return detail.promise;};
   setSurfaces(true);
   try{
    await Promise.race([waiting.promise,entered.promise.then(()=>assert.fail('compiled before selecting the displayed detail'))]);
    assert.equal(draw(),true);
    let edited=false;
    await owner.withRenderer(()=>{edited=true;});
    assert.equal(edited,true,'mesh loads do not own the renderer');
    wall.geometry=new THREE.BoxGeometry(2,1,1);
   }finally{detail.resolve();}
  }
  else if(deletion)setSurfaces(true);
  else configure(true);
  const failure=(live&&!restore)||next==='disable-pending'?lamp.whenRebuilt():assert.rejects(lamp.whenRebuilt(),/receiving pipeline failed/);
  await Promise.race([entered.promise,failure.then(()=>assert.fail('compile was skipped'))]);
  if(live){
   assert.equal(draw(),true,'a speculative receiver must not hold foreground drawing');
   assert.equal(owner.state().held,false);
   await solve(false);
   assert.equal(lamp.liveLightingState().applied?.lightSurfaces,false,'continue solving smoke while native pipelines settle');
   assert.ok(wall.material===authored);
   assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,false);
   assert.equal(commits,0);
   if(next==='cancel-load'){
    const scene=f.shell.ordinary.workingScene,generation=scene.generation;
    const edit=(name,payload)=>f.shell.foregroundCommands['scene.'+name](payload,f.ctx);
    edit('select',{ids:[box.objectId],activeId:box.objectId});
    const before=edit('transformComponent',{id:box.objectId,field:'position.x',value:9}).ui;
    const controller=new AbortController(),ctx={...f.ctx,signal:controller.signal,
     assertCurrent(){controller.signal.throwIfAborted();},
     // Like the worker host, reject progress from a canceled command.
     report(value){this.assertCurrent();this.reports.push(value);}};
    const disconnected=Promise.withResolvers(),setConsumer=volume.setSceneSourceFrameConsumer;
    volume.setSceneSourceFrameConsumer=(fn,p)=>{setConsumer(fn,p);if(!fn)disconnected.resolve();};
    const applying=f.shell.commands['scene.applyDocument']({document:saved('replacement')},ctx);
    await Promise.race([disconnected.promise,applying.then(()=>assert.fail('skipped outgoing disposal'))]);
    assert.equal(active,false);
    controller.abort(Error('canceled during lighting disposal'));
    release.resolve();await failure;
    await assert.rejects(applying,/canceled during lighting disposal/);
    const after=(await call('editorState')).ui;
    assert.equal(active,true);assert.equal(typeof consume,'function');
    assert.equal(scene.generation,generation);assert.equal(scene.find(fire.objectId).type,'flame-emitter');
    assert.equal(scene.find(box.objectId).object.position.x,9);
    assert.deepEqual(after.selection,before.selection);assert.equal(after.history.undoCount,before.history.undoCount);
    assert.equal(after.document.blocked,true);
    await lamp.whenRebuilt();await solve(true);assert.equal(draw(),true);
    assert.equal((await call('undo')).changed,true);assert.equal(scene.find(box.objectId).object.position.x,0);
    assert.equal(active,true);assert.equal(draw(),true);return;
   }
   if(!restore){
    if(['disable','reenable','delete','replace','loss'].includes(next)){
     const interrupt=async()=>{
      if(next==='loss')f.shell.stopRendererResources();
      else if(next==='delete')await call('remove',{id:fire.objectId});
      else if(next==='replace')await call('applyDocument',{document:saved('replacement')});
      else{
       if(next==='disable'){
        f.shell.foregroundCommands['fire.configureLighting']({enabled:false},f.ctx);
        assert.equal((await f.shell.commands['fire.liveLighting']({},f.ctx)).requested.enabled,false);
        assert.ok(!f.shell.readUi().fireLighting.preparingReceivers,'worker still shows preparation');
        assert.ok(!(await f.shell.commands['fire.read']({},f.ctx)).lighting.preparingReceivers);
       }else setSurfaces(false);
       if(next==='reenable'){setSurfaces(true);await lamp.whenRebuilt();}
      }
      await owner.whenIdle();
      await failure;
     };
     const pending=interrupt();
     try{
      // All operations here are deterministic promises except the withheld
      // driver callbacks. No editor command should need those to settle.
      await Promise.race([pending,new Promise((_,reject)=>setImmediate(()=>reject(Error('abandoned pipeline still owns the scene'))))]);
      assert.equal(discards,1);
      assert.equal(commits,next==='reenable'?1:0);
      if(next==='delete'||next==='replace'){
       assert.equal(active,false);lamp=null;
       if(next==='replace')assert.ok(f.shell.ordinary.workingScene.find('replacement'));
      }else if(next==='reenable')await solve(true);
      else assert.ok(wall.material===authored);
     }finally{release.resolve();await pending;}
     assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,next==='reenable');
     if(next!=='loss')assert.equal(draw(),true);
     if(next==='reenable')assert.equal(lamp.liveLightingState().error,null);
     return;
    }
    if(next==='light')await call('addObject',{kind:'spot-light',camera:view});
    if(next==='remove-light')await call('remove',{id:light.objectId});
    if(next==='undo-light'){
     const count=lights().length;
     await call('undo');
     assert.equal(lights().length,count+1,'Undo restored the authored light');
    }
    if(next==='camera'){
     assert.ok(!projected[0].receivers.has(behind));
     f.camera.lookAt(0,0,5);f.camera.updateMatrixWorld();
    }
    if(next.startsWith('switch')){
     // Like unpinning the selected kiln. A new displayed mesh replaces it
     // while the floor, renderer and lights are unchanged.
     const alternate=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial());
     alternate.frustumCulled=false;
     behind.visible=false;f.scene.add(alternate);
     release.resolve();await failure;
     assert.equal(commits,1);
     assert.ok(!behind.material.sceneRadianceNode);
     assert.ok(alternate.material.sceneRadianceNode);
     assert.equal(projected.length,next==='switch-early'?3:4);
     for(const pass of projected.slice(-2)){
      assert.ok(pass.receivers.get(alternate)===alternate.material);
      assert.ok(!pass.receivers.has(behind));
     }
     assert.ok(projected.every(pass=>pass.receivers.get(wall)===wall.material),'unchanged receiver was cloned again');
     return;
    }
    if(next==='change'){
     wall.material.roughness=.41;
     wall.material.color.setHex(0xeeddaa);
     f.scene.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
    }
    if(next==='edit')void owner.request();
    release.resolve();await failure;
    if(next==='return'){
     assert.equal(commits,1);
     assert.ok(projected.slice(-2).every(pass=>!pass.receivers.has(behind)),'one pass prepared the opposite view');
     assert.equal(discards,0);
     assert.ok(projected.some(pass=>pass.receivers.has(behind)));
     assert.ok(projected.every(pass=>pass.receivers.get(wall)===wall.material));
     return;
    }
    if(next.endsWith('light')||next==='camera'){
     assert.equal(commits,1);
     for(const pass of projected.slice(-2)){
      assert.deepEqual(pass.lights,lights(),'wrong lights in '+pass.pass);
      if(next==='camera'){
       assert.ok(behind.material.sceneRadianceNode);
       assert.ok(pass.receivers.get(behind)===behind.material,'missing currently visible receiver in '+pass.pass);
      }
     }
     if(next==='camera'){
      assert.ok(projected.every(pass=>pass.receivers.get(wall)===wall.material));
      assert.equal(discards,0);
     }else assert.equal(discards,1);
     return;
    }
    if(during){
     if(duringArrival){
      const added=await call('addObject',{kind:'box',camera:view});
      const root=f.shell.ordinary.workingScene.find(added.objectId).object;
      let arriving;
      root.traverseVisible(m=>{if(m.isMesh)arriving??=m;});arriving.frustumCulled=false;
      fail=failedArrival;
      await solve(true);assert.equal(draw(),true);
      if(failedArrival){
       await assert.rejects(lamp.whenRebuilt(),/receiving pipeline failed/);
       assert.ok(preview?.gestureId);
       assert.match(lamp.liveLightingState().error,/receiving pipeline failed/);
       assert.equal(attempts,fullArrival?6:4,'an edit invalidates only a failure that included the glaze');
       assert.equal(discards,fullArrival?2:1);
       for(const {only} of projected.slice(2)){
        if(fullArrival)assert.equal(only,null);
        else assert.ok(only.size===1&&only.has(arriving));
       }
       assert.equal(draw(),true);await owner.whenIdle();
       assert.equal(attempts,fullArrival?6:4,'unchanged rejection must stay suppressed');
       gesture('Preview',{recipeId,gestureId:preview.gestureId,patch:{parameters:{roughness:.28}}});
       fail=false;
       assert.equal(draw(),true);
       if(fullArrival)await lamp.whenRebuilt();
       else await assert.rejects(lamp.whenRebuilt(),/receiving pipeline failed/);
       assert.equal(attempts,fullArrival?8:4,'retry only when a failed input changed');
       assert.equal(!!arriving.material.sceneRadianceNode,fullArrival);
       gesture('Cancel',{gestureId:preview.gestureId});
       return;
      }
      await lamp.whenRebuilt();
      assert.ok(arriving.material.sceneRadianceNode);
     }
     assert.ok(preview?.gestureId);
     assert.equal(discards,during==='rejection'?1:0,'discarded a compatible pending edit');
     assert.equal(attempts,during==='first'?2:4);
     assert.equal(commits,during==='arrival'?2:1);
     assert.equal(lamp.liveLightingState().error,null);
     assert.ok(mesh.material[0]===projected.at(-1).receivers.get(mesh)[0]);
     let uniform;
     mesh.material[0].roughnessNode.traverse(n=>{if(n.isUniformNode&&n.value===.26)uniform=n;});
     assert.ok(uniform,'installed glaze must include the pending preview');
     gesture('Cancel',{gestureId:preview.gestureId});assert.equal(uniform.value,.2);
     return;
    }
    if(next==='name'||next==='slots'){
     const prior=mesh.material;
     const refresh=async()=>{await solve(true);assert.equal(draw(),true);await lamp.whenRebuilt();};
     if(next==='name'){
      assert.ok(prior.sceneRadianceNode);
      await call('materialEdit',{recipeId,patch:{name:'Kiln door'}});
      await refresh();
      assert.equal(attempts,2,'metadata alone must not resubmit both passes');
      assert.ok(mesh.material===prior);
     }else{
      const [first,second]=prior;
      assert.ok(first.sceneRadianceNode&&second.sceneRadianceNode);
      const check=async(count)=>{
       await refresh();
       assert.equal(attempts,count);
       assert.ok(mesh.material[0].sceneRadianceNode);
       assert.ok(mesh.material[1]===second,'unmodified slot lost its receiver');
       for(const pass of projected.slice(-2))assert.ok(pass.receivers.get(mesh)===mesh.material);
       await call('captureDocument',{camera:view});
       assert.ok(mesh.material[1]===second);
      };
      if(glaze){
       // Sample the actual foreground slot, before settling any background work.
       const pipeline=f.renderResources.lighting.renderPipeline,render=pipeline.render;
       const draws=[];
       let roughness;
       first.roughnessNode.traverse(node=>{if(node.isUniformNode&&node.value===.2)roughness=node;});
       assert.ok(roughness);
       pipeline.render=()=>{
        draws.push({slots:mesh.material.slice(),value:roughness.value});
        render();
       };
       const inspect=async value=>{
        const before=draws.length;
        await solve(true);assert.equal(draw(),true);
        assert.equal(draws.length,before+1);
        const last=draws.at(-1);
        assert.equal(last.value,value);
        assert.ok(last.slots[0]===first&&last.slots[1]===second,'foreground glaze draw lost its installed receivers');
        await lamp.whenRebuilt();
        assert.equal(attempts,2,'uniform edit repeated preparation');
        for(const pass of projected)assert.ok(pass.receivers.get(mesh)===mesh.material);
       };
       const {gestureId}=gesture('Begin',{recipeId,label:'Edit glaze'});
       gesture('Preview',{recipeId,gestureId,patch:{parameters:{roughness:.26}}});
       await inspect(.26);
       gesture('Cancel',{gestureId});await inspect(.2);
       await call('materialEdit',{recipeId,patch:{parameters:{roughness:.26}}});await inspect(.26);
       await call('undo');await inspect(.2);
       await call('redo');await inspect(.26);
       await call('remove',{id:fire.objectId});lamp=null;
       assert.equal(mesh.material[0].roughnessNode,first.roughnessNode);
       return;
      }
      const previous=first.roughness;
      const {gestureId}=gesture('Begin',{recipeId,label:'Edit finish'});
      gesture('Preview',{recipeId,gestureId,patch:{parameters:{roughness:.26,color:'#1a2b3c',metalness:.3}}});
      assert.ok(mesh.material[0]===first,'preview dropped the illuminated surface before the next frame');
      assert.equal(first.roughness,.26);assert.equal(first.color.getHexString(),'1a2b3c');assert.equal(first.metalness,.3);
      await check(2);
      gesture('Cancel',{gestureId});
      assert.ok(mesh.material[0]===first);assert.equal(first.roughness,previous);
      await call('materialEdit',{recipeId,patch:{parameters:{roughness:.26}}});
      await check(2);
      assert.equal(first.roughness,.26);
      await call('undo');await check(2);assert.equal(first.roughness,previous);
      await call('redo');await check(2);assert.equal(first.roughness,.26);
      await call('materialAssign',{objectId:box.objectId,slot});
      await check(4);
      await call('materialAssign',{objectId:box.objectId,slot,recipeId});
      await check(6);
      assert.equal(mesh.material[0].roughness,.26);
     }
     await call('remove',{id:fire.objectId});lamp=null;
     assert.equal(f.shell.ordinary.surfaceLighting.state().materials,0);
     if(next==='slots')assert.equal(mesh.material[0].roughness,.26);
     return;
    }
    if(next.endsWith('-arrival')){
     const original=wall.material;
     const add=async()=>{
      const row=await call('addObject',{kind:'box',camera:view});
      const root=f.shell.ordinary.workingScene.find(row.objectId).object;
      mesh=null;root.traverseVisible(m=>{if(m.isMesh)mesh??=m;});mesh.frustumCulled=false;
      return row.objectId;
     };
     await solve(true);
     if(next==='failed-view-arrival'){
      await add();const a=mesh;
      await add();const b=mesh;
      b.visible=false;switchDetail=()=>{a.visible=false;b.visible=true;};
      assert.equal(draw(),true);
      await assert.rejects(lamp.whenRebuilt(),/receiving pipeline failed/);
      assert.equal(attempts,6);
      for(const {receivers} of projected.slice(-2))assert.ok(receivers.has(b)&&!receivers.has(a));
      fail=false;
      assert.equal(draw(),true);await owner.whenIdle();
      assert.equal(attempts,6,'retrying the view that just failed');
      b.visible=false;a.visible=true;
      assert.equal(draw(),true);await lamp.whenRebuilt();
      assert.equal(attempts,8);
      assert.ok(wall.material===original&&a.material.sceneRadianceNode&&!b.material.sceneRadianceNode);
      assert.equal(lamp.liveLightingState().error,null);
      return;
     }
     fail=true;
     const added=await add();
     if(next==='shadow-arrival')f.scene.add(light=new THREE.SpotLight());
     if(next==='edited-arrival'){
      const {materialSlots}=await import('../src/scene-material-recipes.mjs');
      const slot=materialSlots(f.shell.ordinary.workingScene.find(added).object)[0].key;
      ({recipeId}=await call('materialCreate',{objectId:added,slot,implementation:glaze?'kiln-glaze':'asset-surface'}));
     }
     assert.equal(draw(),true);
     await assert.rejects(lamp.whenRebuilt(),/receiving pipeline failed/);
     assert.ok(wall.material===original);
     fail=false;
     assert.equal(draw(),true);
     await owner.whenIdle();
     assert.equal(attempts,4,'do not keep retrying an identical failure each frame');
     if(next==='edited-arrival'){
      if(glaze){
       const {gestureId}=gesture('Begin',{recipeId,label:'Preview rejected glaze'});
       gesture('Preview',{recipeId,gestureId,patch:{parameters:{roughness:.31}}});
       gesture('Cancel',{gestureId});
       assert.equal(draw(),true);await owner.whenIdle();
       assert.equal(attempts,4,'cancelled preview restored the failed inputs');
      }
      const prior=mesh.material,version=prior.version;
      await call('materialEdit',{recipeId,patch:{parameters:{roughness:.26}}});
      assert.ok(mesh.material===prior&&prior.version===version);
      if(glaze){
       fail=true;
       for(const [change,count] of [['edit',6],['undo',8]]){
        if(change==='undo')await call(change);
        assert.equal(draw(),true);await assert.rejects(lamp.whenRebuilt(),/receiving pipeline failed/);
        assert.equal(attempts,count,change+' did not retry the rejected glaze');
        assert.equal(draw(),true);await owner.whenIdle();
        assert.equal(attempts,count,'same rejected inputs repeated');
       }
       fail=false;await call('redo');
      }
      assert.equal(draw(),true);
     }
     if(next==='light-arrival'){
      await call('addObject',{kind:'spot-light',camera:view});assert.equal(draw(),true);
     }
     if(next==='shadow-arrival'){
      light.castShadow=true;assert.equal(draw(),true);
     }
     if(next==='retry-arrival')await lamp.retryRebuild();
     if(next==='reapply-arrival')setSurfaces(true);
     if(next==='replace-arrival'){
      await call('remove',{id:added});await add();assert.equal(draw(),true);
     }
     await lamp.whenRebuilt();
     const expectedAttempts=glaze?10:6;
     assert.equal(attempts,expectedAttempts);
     assert.ok(wall.material===original&&mesh.material.sceneRadianceNode);
     for(const pass of projected.slice(-2))assert.ok(pass.receivers.get(mesh)===mesh.material);
     assert.equal(lamp.liveLightingState().error,null);
     if(glaze){
      const installed=mesh.material;
      for(const action of ['undo','redo']){
       await call(action);assert.equal(draw(),true);await owner.whenIdle();
       assert.ok(mesh.material===installed);assert.equal(attempts,expectedAttempts);
      }
     }
     return;
    }
    if(next==='snapshot'||next==='arrival'){
     const row=next==='arrival'?await call('addObject',{kind:'box',camera:view}):box;
     const root=f.shell.ordinary.workingScene.find(row.objectId).object;
     let mesh;root.traverseVisible(m=>{if(m.isMesh)mesh??=m;});mesh.frustumCulled=false;
     const prior=mesh.material;
     if(next==='snapshot'){
      assert.ok(prior.sceneRadianceNode);
      await call('captureDocument',{camera:view});await call('editorState');
      assert.ok(mesh.material===prior,'snapshot discarded the prepared receiver');
     }
     await solve(true);assert.equal(draw(),true);await lamp.whenRebuilt();
     assert.ok(mesh.material.sceneRadianceNode);
     if(next==='snapshot')assert.ok(mesh.material===prior);
     else{
      assert.ok(projected.length>=4,'new receiver bypassed preparation');
      for(const {only} of projected.slice(-2))assert.ok(only?.has(mesh)&&!only.has(wall),'prepare only the arriving receiver with unchanged lights');
      for(const pass of projected.slice(-2))assert.ok(pass.receivers.get(mesh)===mesh.material);
     }
     return;
    }
    if(next.startsWith('layout-')){
     await solve(true);
     secondary=true;lamp.setPointCount(2);await assert.rejects(lamp.whenRebuilt(),/unrelated graph/);
     assert.equal(owner.state().held,true);
     secondary=false;
     if(next==='layout-replace')await call('applyDocument',{document:saved('replacement')});
     else await call('remove',{id:fire.objectId});
     lamp=null;await owner.whenIdle();
     assert.equal(owner.state().held,false,'exclusive hold leaked after receiver disposal');
     assert.equal(draw(),true);return;
    }
    {
     assert.equal(commits,next==='edit'?2:1);
     assert.equal(discards,next==='success'||next==='detail'?0:1);
     assert.ok(wall.material.sceneRadianceNode);
     if(next==='change'){
      assert.equal(wall.material.roughness,.41);assert.equal(wall.material.color.getHex(),0xeeddaa);
      assert.equal(attempts,4,'rebuild both passes against the changed scene');
     }
     assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,true);
     await solve(true);assert.equal(draw(),true);
    }
    return;
   }
  }else assert.equal(draw(),false);
  const disposing=Promise.withResolvers();
  if(!deletion)f.domain.document.beforeReplace=async()=>{const pending=lamp.dispose();disposing.resolve();await pending;lamp=null;};
  if(!deletion)f.domain.document.afterReplace=()=>{if(next==='smoke-only'){lamp=mount();configure(false);}};
  let applying;
  const replace=()=>f.shell.commands['scene.applyDocument']({document:saved('replacement')},f.ctx);
  if(next==='pending'){
   applying=replace();
   await Promise.race([disposing.promise,applying.then(()=>assert.fail('replacement skipped disposal'))]);
   assert.equal(draw(),false);
  }
  if(disable){
   assert.ok(wall.material.sceneRadianceNode);
   wall.material.roughness=.43;
   if(next==='disable-pending')configure(false);
  }else if(!persistent)fail=false;
  release.resolve();await failure;
  if(restore){
   const lit=next.endsWith('-lit');
   if(!lit){setSurfaces(false);await lamp.whenRebuilt();}
   const before=attempts;
   if(undo){
    await call('remove',{id:fire.objectId});await owner.whenIdle();
    assert.equal(draw(),true);
    await call('undo');
   }else{
    f.shell.stopRendererResources();
    await f.shell.releaseVolume({context:f.ctx});
    await f.shell.releaseRendererPresentation(f.ctx);
    await f.shell.restoreRendererPresentation(f.ctx);
    const replacement={...volume};
    await f.shell.prepareVolume({volume:replacement,context:f.ctx});
    await replacement.setActive(true);
    await f.shell.reattachVolume({volume:replacement,context:f.ctx});
    f.shell.frames.setForegroundServiceActive(true);
   }
   const restored=f.shell.ordinary.lightingPreparation;
   assert.equal(lamp.liveLightingState().requested.lightSurfaces,lit);
   const error=await lamp.whenRebuilt().then(()=>null,e=>e);
   if(!lit||live)await solve(false);
   else consume(field);
   if(lit){
    assert.ok(attempts>before,'restored surface lighting skipped checked preparation');
    assert.match(error?.message??'',/receiving pipeline failed/);
    if(live){
     assert.equal(restored.state().error,null);
     assert.match(lamp.liveLightingState().error,/receiving pipeline failed/);
     assert.equal(draw(),true);
    }else{
     assert.match(restored.state().error,/receiving pipeline failed/);
     assert.equal(draw(),false);
    }
    assert.ok(!lamp.liveLightingState().applied?.lightSurfaces);
    if(next==='device-retry-lit'){
     fail=false;setSurfaces(true);await lamp.whenRebuilt();
     assert.ok(retried);await solve(true);assert.equal(lamp.liveLightingState().error,null);
     assert.equal(restored.state().error,null);
     assert.equal(draw(),true);
     return;
    }
    if(undo){await call('redo');await restored.whenIdle();assert.equal(active,false);}
    else {setSurfaces(false);await lamp.whenRebuilt();}
   }else{
    assert.equal(error,null);
    assert.equal(attempts,before);
   }
   assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,false);
   assert.equal(draw(),true);
   if(deviceRestore&&lit){
    fail=false;setSurfaces(true);await lamp.whenRebuilt();
    assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,true);
    await solve(true);assert.equal(lamp.liveLightingState().error,null);
    assert.equal(draw(),true);
   }
   return;
  }
  if(deletion){
   if(next==='newer'){
    secondary=true;
    await assert.rejects(owner.request(()=>{}),/unrelated graph/);
    secondary=false;
   }
   const prior=owner.state().revision;
   await call('remove',{id:fire.objectId});
   assert.ok(!f.shell.ordinary.workingScene.find(fire.objectId));
   assert.equal(active,false);
   lamp=null;
   if(next==='newer'){
    assert.equal(owner.state().revision,prior);
    assert.match(owner.state().error,/unrelated graph/);
    assert.equal(draw(),false);
    return;
   }
   await owner.whenIdle();
   assert.equal(draw(),true,'deleting the only flame must recover drawing');
   await call('undo');assert.equal(active,true);assert.ok(f.shell.ordinary.workingScene.find(fire.objectId));
   await call('redo');assert.equal(active,false);lamp=null;
  }else if(disable){
   if(next==='disable'){configure(false);await lamp.whenRebuilt();}
   if(next==='disable-retry'){turnOff=()=>configure(false);configure(true);await lamp.whenRebuilt();}
   assert.equal(lamp.liveLightingState().error,null);
   assert.ok(!wall.material.sceneRadianceNode);
   assert.equal(f.shell.ordinary.surfaceLighting.state().mounted,false);
   assert.ok(!ownerSource().getMRT().outputNodes.surfaceIrradiance);
   assert.ok(!ownerSource().renderTarget.textures.some(t=>t.name==='surfaceIrradiance'));
   assert.equal(wall.material.roughness,.43);
   assert.equal(draw(),true,'turning off a broken receiver restores drawing without replacing the document');
   fail=false;configure(true);await lamp.whenRebuilt();
   assert.equal(ownerSource().renderTarget.textures.filter(t=>t.name==='surfaceIrradiance').length,1);
   assert.ok(wall.material.sceneRadianceNode);
  }else if(next==='retry'){
   assert.match(lamp.liveLightingState().error??'',/receiving pipeline failed/);
   assert.equal(draw(),false);
   configure(true);await lamp.whenRebuilt();
   assert.equal(lamp.liveLightingState().error,null);
   assert.equal(retried,true);
  }else{
   if(next==='plain-rejected'){
    await assert.rejects(replace(),/replacement itself failed/);
    assert.match(owner.state().error,/replacement itself failed/);
    assert.equal(draw(),false);
    return;
   }
   await (applying??replace());
   assert.ok(f.shell.ordinary.workingScene.find('replacement'));
  }
  assert.equal(draw(),true,'a retired receiver must not keep the worker held');
  assert.equal(owner.state().error,null);
 }finally{
  release.resolve();await lamp?.dispose();await f.shell.retire(f.ctx);
  delete globalThis.self;
  if(savedUsage===undefined)delete globalThis.GPUBufferUsage;else globalThis.GPUBufferUsage=savedUsage;
  if(savedTexture===undefined)delete globalThis.GPUTextureUsage;else globalThis.GPUTextureUsage=savedTexture;
 }
});

test('worker exclusive lighting holds refuse foreground placement without consuming history',async()=>{
 globalThis.self=globalThis;
 const f=fixture(),call=(op,value)=>f.shell.commands['scene.'+op](value,f.ctx);
 const camera={position:[3,4,5],target:[0,1,0],up:[0,1,0],near:.02,far:80,fov:43,aspect:16/9};
 await f.shell.initialize(f.ctx);
 try{
  await f.shell.attachVolume({volume:{},context:f.ctx});
  const {objectId:id,ui}=await call('addObject',{kind:'spot-light',camera});
  const light=f.shell.ordinary.lightingPreparation;await light.whenIdle();
  const before=ui.objects[0].transform,pose={...before,position:[5,2,2]};
  const service={device:f.device,queue:f.device.queue};
  const binding=createSceneWorkerMutationBinding({appHost:{...service,activateFrames(){},
   requester:({run})=>({completion:Promise.resolve().then(()=>({status:'completed',result:run(service)}))})}});
  const run=async (phase,token)=>(await binding.requestMutation('scene.placement',{},f.ctx,()=>
   f.shell.foregroundCommands['scene.placement']({id,phase,token,pose,before},f.ctx))).value;
  const move=async()=>{
   const {token}=await run('begin');await run('preview',token);return (await run('commit',token)).ui;
  };
  assert.deepEqual((await move()).objects[0].transform.position,pose.position);
  const original=(await call('undo')).ui;
  const unchanged=async()=>{
   const {ui}=await call('editorState');
   assert.deepEqual(ui.objects[0].transform,before);assert.deepEqual(ui.history,original.history);
  };
  const {token}=await run('begin');await run('preview',token);
  await light.setExternalHold(true);
  await assert.rejects(run('commit',token),/lighting/i);await unchanged();
  await assert.rejects(run('begin'),/lighting/i);await unchanged();
  assert.throws(()=>f.shell.foregroundCommands['scene.transform']({id,transform:pose},f.ctx),/lighting/i);
  assert.throws(()=>f.shell.foregroundCommands['scene.transformComponent']({id,field:'position.x',value:5},f.ctx),/lighting/i);
  await unchanged();
  await light.setExternalHold(false);
  for(const phase of ['preview','cancel']){
   const active=await run('begin');
   await light.setExternalHold(true);
   if(phase==='cancel')await run(phase,active.token);
   else await assert.rejects(run(phase,active.token),/lighting/i);
   await unchanged();
   await light.setExternalHold(false);
  }
  await assert.rejects(light.request(()=>{throw Error('failed lighting change');}),/failed lighting change/);
  assert.equal(light.state().held,true);assert.equal(light.state().compiling,false);
  await assert.rejects(run('begin'),/lighting/i);await unchanged();
  Object.assign(f.renderer,{contextNode:THREE.TSL.context({}),getRenderTarget:()=>null,getMRT:()=>null,setRenderTarget(){},setMRT(){},async compileAsync(){f.events.push('held.retry');}});
  await light.request();assert.equal(light.state().held,false);assert.ok(f.events.includes('held.retry'));
  assert.deepEqual((await move()).objects[0].transform.position,pose.position);
 }finally{await f.shell.ordinary.lightingPreparation.setExternalHold(false);await f.shell.retire(f.ctx);}
});
