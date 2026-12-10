// kaminos-test: node
import {test} from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import vm from 'node:vm';
import * as THREE from '../lib/three.webgpu.js';
import experiment from '../experiments/inference-kiln-material.experiment.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {checkedPromptRelief,promptReliefRecord,restorePromptRelief} from '../src/inference-kiln-record.mjs';
import {createSceneFlameHDR} from '../src/scene-flame-hdr.mjs';
import {createSceneBloom,checkedSceneBloom} from '../src/scene-bloom.mjs';
import {captureLodPreparation} from '../src/scene-lod-startup.mjs';
const html=readFileSync(process.env.KAMINOS_RECOVERY_TEST_INDEX||new URL('../index.html',import.meta.url),'utf8');
const section=(start,end)=>html.slice(html.indexOf(start),html.indexOf(end,html.indexOf(start)));

test('explicit fresh setup waits for volume initialization before admitting fire',async()=>{
 let release,active=false,finished=false,domains=0;const ready=new Promise(r=>release=r),objects=[{id:'existing',type:'procedural-mesh',object:{userData:{}}}],fire=[];
 const app={addPrompt:async()=>{objects.push({id:'prompt',object:{userData:{kaminosPromptRelief:{prompt:'A'}}}});},burningState:()=>({})};
 const host={
  volume:{ready},
  controls:{document:{defaultView:{location:{search:'',hash:''},kaminosSelection:{read:()=>({activeId:null})},kaminosSceneAuthoring:app}}},
  scene:{open:async()=>({onFrame:()=>()=>{},dispose:async()=>{}}),objects:()=>objects},
  flame:{open:async()=>({read:()=>({active,scene:{objects:fire}}),saveBasin:async()=>({effective:{presetId:'retained'}})})},
  fire:{add:async()=>{domains++;fire.push({id:'flame-field'});}},
 };
 const pending=experiment.create({host,inputs:{setup:true,prompt:'A'},record(){}}).then(x=>{finished=true;return x;});await new Promise(r=>setImmediate(r));const completedEarly=finished;active=true;release();const tool=await pending;
 assert.equal(completedEarly,false,'setup must not succeed before its volume initialization boundary');assert.equal(domains,1);await tool.dispose();
});

test('prompt history resolves the current reconstructed object under the same ID',async()=>{
 const base={schema:'kaminos.prompt-relief.v1',prompt:'A',appearance:'incineration',geometry:new THREE.BufferGeometry().copy(new THREE.BoxGeometry(1,1,.1)).toJSON()};
 const make=prompt=>restorePromptRelief({promptRelief:{...base,prompt}}),initial={id:'text',object:make('A'),burnable:{appearance:{profile:'incineration'}}},rows=[initial];
 const edits=createSceneEdits({read(){},write(){}}),context={assertSceneConstructionAvailable(){},workingScene:{get objects(){return rows;},retained:()=>null},scenePlacementTools:{edits},promptReliefRecord,checkedPromptRelief,restorePromptRelief,createPromptLettering:(_doc,prompt)=>make(prompt),document:{},sceneBurning:{forget(){},sync:async()=>{}},window:{}};
 vm.createContext(context);vm.runInContext(section('const promptEditTargets=new Set();','function addSceneSpotLight('),context);
 context.setPromptLettering('text','B');rows[0]={...initial,object:make('B')};const replacement=rows[0].object;
 context.setPromptLettering('text','C');assert.equal(replacement.userData.kaminosPromptRelief.prompt,'C','new edits must reach the current live root');await edits.undo();assert.equal(replacement.userData.kaminosPromptRelief.prompt,'B');await edits.undo();assert.equal(replacement.userData.kaminosPromptRelief.prompt,'A','older history must also reach the replacement');
});

test('native HDR follows zero/positive width and gain transitions without toggling enabled',()=>{
 const oldPipeline=THREE.RenderPipeline.prototype.render,oldQuad=THREE.QuadMesh.prototype.render,outputs=[];THREE.RenderPipeline.prototype.render=function(){outputs.push(this.outputNode);};THREE.QuadMesh.prototype.render=function(){};
 const oldUsage=globalThis.GPUTextureUsage;globalThis.GPUTextureUsage={TEXTURE_BINDING:1,COPY_DST:2};
 try{for(const key of ['radius','strength']){
 let allocations=0;const bloom=createSceneBloom({initial:{enabled:true,[key]:0},bloom:()=>{allocations++;return {rgb:THREE.TSL.vec3(1),strength:{},radius:{},threshold:{},dispose(){}};},convertToTexture:x=>x,vec4:THREE.TSL.vec4,rebuild(){},redraw(){}});
 const renderer={backend:{get:()=>({texture:{createView:()=>({})}})},getDrawingBufferSize:v=>v.set(4,4),getRenderTarget:()=>null,setRenderTarget(){}},device={createTexture:()=>({createView:()=>({}),destroy(){}}),queue:{writeTexture(){},submit(){}},createCommandEncoder:()=>({finish:()=>({})})},camera=new THREE.PerspectiveCamera(),hdr=createSceneFlameHDR({renderer,camera,device,bloom}),t=new THREE.Texture(),input=THREE.TSL.texture(t),emissionInput=THREE.TSL.texture(t),depthInput=THREE.TSL.texture(t);
 const render=()=>{hdr.render({frame:{device,camera,encode:()=>({})},input,emissionInput,depthInput,matched:false,physical:{}});return outputs.at(-1);};
 const off=render();assert.equal(allocations,0);bloom.set({[key]:.2});const on=render();assert.equal(allocations,1,'positive '+key+' must allocate bloom without an enabled toggle');assert.notEqual(on,off);bloom.set({[key]:0});assert.equal(render(),off,'zero '+key+' must remove the bloom display graph');hdr.dispose();bloom.dispose();
 }}finally{THREE.RenderPipeline.prototype.render=oldPipeline;THREE.QuadMesh.prototype.render=oldQuad;if(oldUsage===undefined)delete globalThis.GPUTextureUsage;else globalThis.GPUTextureUsage=oldUsage;}
});

test('production scene save and restore retain authored Bloom and default old documents',async()=>{
 const authored=checkedSceneBloom({enabled:true,composeFlame:true,strength:.15,radius:.8}),element={value:'1',checked:false},v={toArray:()=>[0,0,0]};let restored;
 const context={restoredOpticalParticleSetup:null,ownerExperimentEntry:null,volumePrototype:null,readFireRendering:()=>({}),restoreFireRendering(){},workingScene:{objects:[],selection:{ids:[]}},serializeSceneObject:x=>x,serializeSceneGroups:()=>[],provenanceForSource:()=>null,modelSourceUrl:null,buildSceneDocument:x=>x,activeSceneComposition:null,waterFeature:{setup:null},cameraViews:null,sceneCameras:null,viewportDisplay:{},camera:{position:v,up:v},controls:{target:v},sceneEnvironment:{document:()=>({})},groundPlane:{visible:true,position:{y:0},material:{color:{getHexString:()=>''},roughness:1}},getVolumePrimitiveState:()=>[],flameDomainTranslation:[0,0,0],flameDomainScale:1,flameDomainFollowSource:false,sceneGISettings:{},sceneAO:{document:()=>({})},sceneBloom:{read:()=>({settings:authored}),set:value=>restored=checkedSceneBloom(value)},checkedSceneBloom,bloomControls:{sync(){}},backdropMesh:null,document:{getElementById:()=>element},setSceneGIControls(){}};
 Object.assign(context,{sceneMaterials:{document:()=>({recipes:[],bindings:[]})},restorePlan:{reflections:null},restoreSceneReflectionSettings(){},window:{},captureLodPreparation,sceneLodContext:()=>({}),sceneBeautyLods:null});
 vm.createContext(context);vm.runInContext(section('function buildSceneData(', 'function isCompositionAuthoring()'),context);const saved=context.buildSceneData();assert.deepEqual(structuredClone(saved.postprocessing.bloom),authored);
 const apply=section('  // Apply postprocessing','  if (data.postprocessing)');Object.assign(context,{sceneLoadRequests:{isCurrent:()=>true},loadRequestId:1});for(const data of [saved,{}]){context.data=data;await vm.runInContext('(async()=>{'+apply+'})()',context);assert.deepEqual(restored,data===saved?authored:checkedSceneBloom({}));}
});

test('saving a scene before or after an owner refusal retains its already-admitted optical tune',()=>{
 const build=html.slice(html.indexOf('function buildSceneData('),html.indexOf('\nfunction isCompositionAuthoring('));
 const pose={toArray:()=>[0,0,0]};
 const tune={particles:{expansion:1.73,phaseFilter:3}};
 const run=current=>{
  const context={camera:{position:pose,up:pose},controls:{target:pose},ownerExperimentEntry:{snapshotOpticalParticleSetup:()=>current},restoredOpticalParticleSetup:tune,
   workingScene:{objects:[],selection:{ids:[]}},serializeSceneObject:x=>x,buildSceneDocument:x=>x,serializeSceneGroups:()=>[],sceneMaterials:{document:()=>({})},
   provenanceForSource:()=>null,modelSourceUrl:null,activeSceneComposition:null,waterFeature:{setup:null},cameraViews:null,sceneCameras:null,viewportDisplay:{},sceneEnvironment:{document:()=>({})},groundPlane:{position:{y:0},material:{color:{getHexString:()=>''},roughness:1}},getVolumePrimitiveState:()=>[],flameDomainTranslation:[0,0,0],flameDomainScale:1,flameDomainFollowSource:false,volumePrototype:null,
   window:{},readFireRendering:()=>({}),sceneBloom:{read:()=>({settings:{}})},sceneGISettings:{},sceneAO:{document:()=>({})},backdropMesh:null,document:{getElementById:()=>({value:'',checked:false})},captureLodPreparation:()=>null,sceneLodContext:()=>null,sceneBeautyLods:null};
  return vm.runInNewContext(build+'\nbuildSceneData().opticalParticleSetup',context);
 };
 assert.deepEqual(run(null),tune);
 const newer={particles:{expansion:2.75}};
 assert.deepEqual(run(newer),newer);
});
