// kaminos-test: node
import assert from 'node:assert/strict';
import {compileSceneLighting} from '../src/scene-lighting-compile.mjs';
import {TSL} from '../lib/three.webgpu.js';
const initial={target:{screen:true},mrt:{screen:true},contextNode:TSL.context({base:1}),transparent:true,opaque:false,autoClear:false};
const renderer={...initial,getRenderTarget(){return this.target;},getMRT(){return this.mrt;},setRenderTarget(v){this.target=v;},setMRT(v){this.mrt=v;}};
const scene={name:'authored',overrideMaterial:null},camera={layers:{mask:1}};
const pass={scene,camera,renderTarget:{scene:true},_mrt:{normal:true},transparent:false,opaque:true,overrideMaterial:{depth:true},_layers:{mask:2},name:'beauty',contextNode:TSL.context({ao:2}),version:0};
let release,calls=0;
renderer.compileAsync=async(s,c)=>{
  calls++;assert.equal(s,scene);assert.equal(c,camera);
  assert.equal(renderer.target,pass.renderTarget);assert.equal(renderer.mrt,pass._mrt);
  assert.equal(renderer.transparent,false);assert.equal(renderer.opaque,true);
  assert.deepEqual(renderer.contextNode.getFlowContextData(),{base:1,ao:2});
  assert.equal(scene.overrideMaterial,pass.overrideMaterial);assert.equal(camera.layers.mask,2);
  await new Promise(resolve=>release=resolve);
};
const compilation=compileSceneLighting(renderer,[pass]);
assert.equal(calls,1);assert.equal(renderer.target,pass.renderTarget,'matching pass context survives across async compilation');
release();await compilation;
for(const key of Object.keys(initial))assert.equal(renderer[key],initial[key]);
// Live rebuild of combined GI can compile the filter under the receiving AO
// context. A fullscreen producer must not sample the visibility it is writing.
pass.version++; // A new pass context invalidates the native cached context.
pass.contextNode=TSL.context({getAO:()=>TSL.float(.5)});
renderer.compileAsync=async()=>{
  const hook=renderer.contextNode.getFlowContextData().getAO,input=TSL.float(1);
  assert.equal(hook(input,{object:{isQuadMesh:true},material:{}}),input,'fullscreen producer must bypass receiving AO');
  assert.notEqual(hook(input,{object:{isMesh:true},material:{}}),input,'ordinary surface keeps receiving AO');
};
await compileSceneLighting(renderer,[pass]);
assert.equal(camera.layers.mask,1);assert.equal(scene.name,'authored');assert.equal(scene.overrideMaterial,null);
renderer.compileAsync=async()=>{throw Error('compile failed');};
await assert.rejects(compileSceneLighting(renderer,[pass]),/compile failed/);
for(const key of Object.keys(initial))assert.equal(renderer[key],initial[key],'failure restores renderer state');
console.log('PASS async compile matches MRT, draw flags, AO context and restores state on failure');

// Native GI repro: the receiving getOutput hook must not flatten producer MRTs
// while compileAsync builds their dependencies under the receiving context.
let receivingCalls=0;
pass.version++;
pass.contextNode=TSL.context({getOutput(node){receivingCalls++;return {received:node};}});
const nativeCache={version:pass.version,context:TSL.context({...initial.contextNode.getFlowContextData(),...pass.contextNode.getFlowContextData()})};
pass._contextNodeCache=nativeCache;
renderer.compileAsync=async()=>{
  assert.equal(renderer.contextNode,nativeCache.context,'prepare the same context identity the next native draw will use');
  const hook=renderer.contextNode.getFlowContextData().getOutput;
  const producer=TSL.outputStruct(TSL.vec4(1),TSL.vec4(2));
  assert.equal(hook(producer,{}),producer,'preserve producer output attachments during lighting compilation');
  const surface=TSL.vec4(1);assert.deepEqual(hook(surface,{}),{received:surface});
};
await compileSceneLighting(renderer,[pass]);assert.equal(receivingCalls,1);
assert.equal(pass._contextNodeCache,nativeCache,'compilation must not take custody of the native pass context cache');
for(const key of Object.keys(initial))assert.equal(renderer[key],initial[key]);

const originalValue=nativeCache.context.value;
renderer.compileAsync=async()=>{assert.equal(renderer.contextNode,nativeCache.context);throw Error('native compile failed');};
await assert.rejects(compileSceneLighting(renderer,[pass]),/native compile failed/);
assert.equal(nativeCache.context.value,originalValue,'failure restores exact native receiving hooks');
assert.equal(renderer.contextNode,initial.contextNode);
console.log('PASS preparation preserves native context identity and restores hooks after failure');

pass._renderCallDepths=new WeakMap([[renderer,2]]);
renderer.compileAsync=async(s,c,target,options)=>{assert.equal(options?.callDepth,2,'warm the native render context observed for this pass and renderer');};
await compileSceneLighting(renderer,[pass]);
console.log('PASS preparation carries observed pass nesting');

// Source and receiving passes prepare ordered graphs, but share one native
// completion barrier. Both must submit before either driver's wait finishes.
const batchReleases=[];let batchCalls=0;
renderer.compileAsync=async(s,c,target,options)=>{
  batchCalls++;
  const pending=new Promise(resolve=>batchReleases.push(resolve));
  if(options?.pipelineWork)options.pipelineWork.push(pending);
  else await pending;
};
let batchDone=false;
const batch=compileSceneLighting(renderer,[pass,pass]).then(()=>batchDone=true);
await new Promise(r=>setImmediate(r));
assert.equal(batchCalls,2,'submit both passes before waiting for native pipelines');
assert.equal(batchDone,false);
for(const key of Object.keys(initial))assert.equal(renderer[key],initial[key],'pass state restored during native wait');
batchReleases[0]([]);await Promise.resolve();assert.equal(batchDone,false);
batchReleases[1]([]);await batch;
console.log('PASS cross-pass driver overlap with complete settlement and restored state');

let failureRelease,failedCalls=0;
renderer.compileAsync=async(s,c,target,options)=>{
  if(++failedCalls===2)throw Error('second pass graph failed');
  options.pipelineWork.push(new Promise(resolve=>failureRelease=()=>resolve([{status:'fulfilled'}])));
};
let failureDone=false;
const failure=compileSceneLighting(renderer,[pass,pass]);
const checkedFailure=assert.rejects(failure,/second pass graph failed/).then(()=>failureDone=true);
await new Promise(r=>setImmediate(r));assert.equal(failureDone,false,'later graph failure must drain earlier driver work');
failureRelease();await checkedFailure;
renderer.compileAsync=async(s,c,target,options)=>{options.pipelineWork.push(Promise.resolve([{status:'rejected',reason:Error('native failed')}]))};
await assert.rejects(compileSceneLighting(renderer,[pass]),/native failed/);
console.log('PASS shared pass barrier propagates native failure and drains after graph failure');

// A live preparation yields with the exact active draw context restored, and
// promotes the pending light set only after every pass's native work settles.
let entered=0,committed=0,discarded=0,yielded=0,liveRelease;
renderer.beginLightingPreparation=()=>({node:{candidate:true},commit(){committed++;},discard(){discarded++;}});
renderer.compileAsync=async(s,c,target,options)=>{
  assert.equal(options.lightsNode?.candidate,true,'live compilation uses an isolated pending lighting node');
  assert.equal(renderer.target,pass.renderTarget);
  await options.yieldToMain(async()=>{
    yielded++;for(const key of Object.keys(initial))assert.equal(renderer[key],initial[key],'drawing context restored while compiler yields');
    assert.equal(camera.layers.mask,1);assert.equal(scene.overrideMaterial,null);
  });
  entered++;assert.equal(renderer.target,pass.renderTarget,'compile context restored after yielding');
  options.pipelineWork.push(new Promise(r=>liveRelease=()=>r([])));
};
const live=compileSceneLighting(renderer,[pass],{live:true});
await new Promise(r=>setImmediate(r));
assert.equal(yielded,1);assert.equal(entered,1);assert.equal(committed,0);
for(const key of Object.keys(initial))assert.equal(renderer[key],initial[key]);
liveRelease();await live;assert.equal(committed,1);assert.equal(discarded,0);
renderer.compileAsync=async()=>{throw Error('pending failed');};
await assert.rejects(compileSceneLighting(renderer,[pass],{live:true}),/pending failed/);
assert.equal(committed,1);assert.equal(discarded,1);
console.log('PASS live preparation restores drawing context at yields and promotes only complete lighting');

// Simulate a worker where a scheduler.yield continuation outranks pending
// frame messages. Exercise the default wait used between actual build stages.
{
  const savedSelf=globalThis.self,savedScheduler=globalThis.scheduler;
  try{
    globalThis.self=globalThis;
    for(const hasTasks of [true,false]){
      const order=[];
      globalThis.scheduler={yield:()=>Promise.resolve()};
      if(hasTasks)globalThis.scheduler.postTask=fn=>new Promise(resolve=>setTimeout(()=>resolve(fn()),0));
      const host={...renderer,async compileAsync(s,c,target,options){
        const frame=new Promise(resolve=>setTimeout(()=>{
          order.push('frame');
          resolve([this.target,this.mrt,this.contextNode,c.layers.mask,s.overrideMaterial]);
        },0));
        await options.yieldToMain();
        order.push('build');
        assert.equal(this.target,pass.renderTarget);
        assert.deepEqual(await frame,[initial.target,initial.mrt,initial.contextNode,1,null],
          'queued frame must see the active scene during graph construction');
      }};
      await compileSceneLighting(host,[pass],{live:true});
      assert.deepEqual(order,['frame','build']);
    }
  }finally{
    if(savedSelf===undefined)delete globalThis.self;else globalThis.self=savedSelf;
    if(savedScheduler===undefined)delete globalThis.scheduler;else globalThis.scheduler=savedScheduler;
  }
}
console.log('PASS live build admits a queued frame before the next stage');

// Exercise the effective renderer API, not only the pass-coordinator fake.
const {WebGPURenderer,Scene,SpotLight}=await import('../lib/three.webgpu.js');
assert.equal(typeof WebGPURenderer.prototype.beginLightingPreparation,'function','live preparation is an API on the native renderer');
const retired=[],activeNode={},candidateNode={};
const generation={node:candidateNode};
const nativeOwner={lighting:{_retained:new Map([[scene,activeNode]]),prepare(s,retire){assert.equal(s,scene);retire(activeNode);return generation;}},_objects:{disposeLightsNode:n=>retired.push(n)}};
assert.equal(WebGPURenderer.prototype.beginLightingPreparation.call(nativeOwner,scene),generation);
assert.deepEqual(retired,[activeNode]);
WebGPURenderer.prototype.releaseRetainedLighting.call(nativeOwner,scene);assert.equal(nativeOwner.lighting._retained.has(scene),false);

const effectiveRenderer=new WebGPURenderer({canvas:{width:1,height:1,style:{},addEventListener(){}}});
const effectiveScene=new Scene(),retirements=[];
effectiveRenderer._objects={disposeLightsNode:n=>retirements.push(n)};
const active=effectiveRenderer.lighting.getNode(effectiveScene),light=new SpotLight();
active.setLights([light]);
const pending=effectiveRenderer.beginLightingPreparation(effectiveScene);
assert.equal(effectiveRenderer.lighting.getNode(effectiveScene),active);
assert.equal(effectiveRenderer.lighting.isRetained(effectiveScene),true);
assert.notEqual(pending.node,active);pending.node.setLights([]);pending.commit();pending.commit();
assert.equal(effectiveRenderer.lighting.getNode(effectiveScene),pending.node);
assert.equal(effectiveRenderer.lighting.isRetained(effectiveScene),false);assert.deepEqual(retirements,[active]);
const rejected=effectiveRenderer.beginLightingPreparation(effectiveScene);rejected.discard();
assert.equal(effectiveRenderer.lighting.getNode(effectiveScene),pending.node);
assert.equal(effectiveRenderer.lighting.isRetained(effectiveScene),true);
assert.deepEqual(retirements,[active,rejected.node]);
effectiveRenderer.releaseRetainedLighting(effectiveScene);assert.equal(effectiveRenderer.lighting.isRetained(effectiveScene),false);
console.log('PASS effective native renderer lighting generation commit, discard, release and retirement');

// A newer request between source and beauty must leave accepted drawing intact.
let current=true,passes=0;
const committedBefore=committed,discardedBefore=discarded;
renderer.compileAsync=async(s,c,target,options)=>{if(++passes===1)await options.yieldToMain(async()=>{current=false;});};
await compileSceneLighting(renderer,[pass,pass],{live:true,isCurrent:()=>current});
assert.equal(committed,committedBefore,'superseded topology cannot be promoted');
assert.equal(discarded,discardedBefore+1,'retire only the superseded candidate');

// Compare preparation with the native PassNode setup and update used below
// the RenderPipeline fullscreen draw. No GI producer should execute here.
{
  const {Scene,PerspectiveCamera,FloatType}=await import('../lib/three.webgpu.js');
  const prepared=[],drawn=[];
  const host={...renderer,samples:4,getOutputBufferType:()=>FloatType,
    getOutputRenderTarget:()=>null,getDrawingBufferSize:size=>size.set(80,60),
    async compileAsync(s,c,target,options){prepared.push(signature(options.callDepth));},
    render(){drawn.push(signature(this._callDepth+1));}};
  const signature=depth=>[depth,host.target.samples,host.target.texture.type,host.mrt?.id,host.contextNode.id];
  const s=new Scene(),c=new PerspectiveCamera();
  const pair=[TSL.pass(s,c,{samples:0}),TSL.pass(s,c)];
  for(const p of pair){
    p.contextNode=TSL.context({});p.setMRT(TSL.mrt({output:TSL.output}));
  }
  const setup=pair[1].setup;
  pair[1].setup=()=>assert.fail('preparation must not build receiving-pass dependencies');
  await compileSceneLighting(host,pair);
  pair[1].setup=setup;
  host._callDepth=0;
  for(const p of pair){p.setup({renderer:host});p.updateBefore({renderer:host});}
  assert.deepEqual(prepared,drawn,'cold preparation must address the first scene draw in both passes');
  for(const p of pair)p.dispose();
}
