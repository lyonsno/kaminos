// kaminos-test: node
import assert from 'node:assert/strict';
import {compileSceneLighting} from '../src/scene-lighting-compile.mjs';
import {WebGPURenderer,Scene,PerspectiveCamera} from '../lib/three.webgpu.js';
// Exercise the shipped compiler itself: shader graph construction remains
// ordered, but independent native pipeline promises must overlap.
globalThis.requestAnimationFrame=callback=>setImmediate(callback);
const events=[],releases=[],rejects=[],renderUpdates=[],contextDepths=[];
const objects=[0,1].map(id=>({id,geometry:{drawRange:{}}}));
const renderList={opaque:objects,transparent:[],transparentDoublePass:[],lightsNode:{},begin(){},finish(){}};
const renderer={_initialized:true,_renderTarget:null,_outputRenderTarget:null,_activeMipmapLevel:0,
 _nodes:{nodeFrame:{renderId:0,update(){}},async getForRenderAsync(o){events.push(['build',o.object.id]);},updateBefore(){renderUpdates.push("before");},updateForRender(){},updateAfter(){renderUpdates.push("after");}},
 _renderContexts:{get:(target,mrt,depth)=>{contextDepths.push(depth);return {};}},_renderLists:{get:()=>renderList},_background:{update(){}},
 _updateCamera:c=>c,_projectObject(){},opaque:true,transparent:false,
 _renderObjects(items,camera,scene,lightsNode){for(const object of items)this._compilationPromises.push({object,camera,scene,lightsNode});},
 _objects:{get:object=>({object})},_geometries:{updateForRender(){}},_bindings:{updateForRender(){}},
 _pipelines:{getForRender(o,promises){events.push(['pipeline',o.object.id]);promises.push(new Promise((resolve,reject)=>{releases.push(resolve);rejects.push(reject);}));}},
};
const task=WebGPURenderer.prototype.compileAsync.call(renderer,new Scene(),new PerspectiveCamera(),null,{callDepth:2});
// Chrome's cooperative yield has the same task semantics; Node fallback is RAF.

await new Promise(r=>setImmediate(()=>setImmediate(r)));
assert.deepEqual(events,[['build',0],['pipeline',0],['build',1],['pipeline',1]],'do not serialize independent native compilation waits');
let finished=false;task.then(()=>finished=true);
releases[0]();await Promise.resolve();assert.equal(finished,false,'the compiler must wait for every native pipeline');
releases[1]();await task;assert.equal(finished,true);
assert.equal(contextDepths[0],2,'compile uses the observed pass nesting depth without mutating active render nesting');
assert.deepEqual(renderUpdates,[],'preparation must not execute dependency render/history updates under a receiving pass context');
console.log('PASS cooperative graph order, overlapping native pipelines, complete settlement');

releases.length=rejects.length=0;
const rejected=WebGPURenderer.prototype.compileAsync.call(renderer,new Scene(),new PerspectiveCamera());
const rejection=assert.rejects(rejected,/native rejection/);
await new Promise(r=>setImmediate(()=>setImmediate(r)));
let rejectedFinished=false;rejected.catch(()=>rejectedFinished=true);
rejects[0](Error('native rejection'));await new Promise(r=>setImmediate(r));
assert.equal(rejectedFinished,false,'a failed pipeline must not release the pass while another native compile is pending');
releases[1]();await rejection;
releases.length=rejects.length=0;
renderer._nodes.getForRenderAsync=async o=>{if(o.object.id===1)throw Error('graph build rejection');};
const buildRejected=WebGPURenderer.prototype.compileAsync.call(renderer,new Scene(),new PerspectiveCamera());
const buildRejection=assert.rejects(buildRejected,/graph build rejection/);
await new Promise(r=>setImmediate(()=>setImmediate(r)));
let buildFinished=false;buildRejected.catch(()=>buildFinished=true);
await Promise.resolve();assert.equal(buildFinished,false,'graph failure also drains previously submitted pipelines');
releases[0]();await buildRejection;
console.log('PASS rejection drains outstanding native work before releasing caller state');

// The same native compiler can give its driver barrier to the pass owner.
releases.length=rejects.length=0;
renderer._nodes.getForRenderAsync=async o=>{events.push(['build',o.object.id]);};
const shared=[];
await WebGPURenderer.prototype.compileAsync.call(renderer,new Scene(),new PerspectiveCamera(),null,{pipelineWork:shared});
assert.equal(shared.length,1);
assert.equal(releases.length,2,'all native work submitted before handing back the barrier');
let settled=false;shared[0].then(()=>settled=true);
rejects[0](Error('shared native rejection'));await Promise.resolve();assert.equal(settled,false);
releases[1]();const results=await shared[0];
assert.equal(results.length,2);assert.equal(results[0].status,'rejected');assert.match(results[0].reason.message,/shared native rejection/);
assert.equal(results[1].status,'fulfilled');
console.log('PASS shared native barrier preserves complete results and rejection');

// Geometry attribute discovery consults the compiled graph. It must see the
// completed asynchronous build, rather than triggering the synchronous fallback.
let graphResolved=false;
renderer._nodes.getForRenderAsync=async()=>{await new Promise(r=>setImmediate(r));graphResolved=true;};
renderer._geometries.updateForRender=()=>assert.equal(graphResolved,true,'geometry preparation must follow the asynchronous graph build');
renderer._pipelines.getForRender=()=>{graphResolved=false;};
await WebGPURenderer.prototype.compileAsync.call(renderer,new Scene(),new PerspectiveCamera());
console.log('PASS geometry attributes consume the completed asynchronous graph');

// Exercise the compiler's pending RenderList with the shipped Lighting manager.
const native=new WebGPURenderer({canvas:{width:1,height:1,style:{},addEventListener(){}}});
renderer.lighting=native.lighting;
const liveScene=new Scene(),activeLights=native.lighting.getNode(liveScene);
const candidate=native.lighting.prepare(liveScene,()=>{});
await WebGPURenderer.prototype.compileAsync.call(renderer,liveScene,new PerspectiveCamera(),null,{lightsNode:candidate.node});
assert.equal(native.lighting.getNode(liveScene),activeLights,'preparation does not replace the active generation');
candidate.commit();assert.equal(native.lighting.getNode(liveScene),candidate.node);

// A late addition to the lit view only needs its own pair of graphs.
const visits=[];
await WebGPURenderer.prototype.compileAsync.call({...renderer,
 _projectObject(s,c,group,list){list.opaque.push(...objects);},
 _geometries:{updateForRender(o){visits.push(o.object.id);}},
},liveScene,new PerspectiveCamera(),null,{lightsNode:candidate.node,prepareOnly:new Set([objects[1]])});
assert.deepEqual(visits,[1],'unchanged neighbours should not enter incremental compilation');

// Stop at the first cooperative yield after withdrawal, even within a graph.
// An already submitted pipeline can settle independently and reject safely.
for(const midBuild of [false,true]){
 const abort=new AbortController(),cancelled=Promise.withResolvers();
 const scene=new Scene(),camera=new PerspectiveCamera(),steps=[];
 const pass={scene,camera,renderTarget:null,_mrt:null,contextNode:null,overrideMaterial:null,opaque:true,transparent:false};
 const cancel=()=>{abort.abort();cancelled.resolve([]);};
 const r={...renderer,backend:{},
  getRenderTarget:()=>null,getMRT:()=>null,setMRT(){},setRenderTarget(){},
  compileAsync:WebGPURenderer.prototype.compileAsync,
  _geometries:{updateForRender(){}},
  _projectObject(s,c,group,list){list.opaque.push(...objects);},
  beginLightingPreparation:()=>({node:native.lighting.getNode(scene),commit(){steps.push('promoted');},discard(){steps.push('discarded');}}),
  _nodes:{...renderer._nodes,async getForRenderAsync(o,pause){
   steps.push('graph '+o.object.id);
   if(midBuild){await pause(cancel);steps.push('continued');}
   return {};
  }},
  _pipelines:{getForRender(o,promises){
   steps.push('submitted '+o.object.id);
   promises.push(Promise.resolve());
   cancel();
  }},
 };
 await compileSceneLighting(r,[pass],{live:true,signal:abort.signal,cancelled:cancelled.promise,isCurrent:()=>false}).catch(e=>{if(e.name!=='AbortError')throw e;});
 assert.deepEqual(steps,midBuild?['graph 0','discarded']:['graph 0','submitted 0','discarded']);
}

// A color-only offscreen target has no depth attachment even when the
// renderer's canvas uses one. Precompiling with canvas depth creates a
// different native pipeline from the one the target's first draw needs.
const target={depthBuffer:false,stencilBuffer:false};
const targetContext={};
let compiledAttachments;
const offscreen={
 ...renderer,_renderTarget:target,depth:true,stencil:true,
 _renderContexts:{get:()=>targetContext},
 _textures:{updateRenderTarget(){},get:()=>({textures:[{}],depthTexture:null})},
 _pipelines:{getForRender(){compiledAttachments=[targetContext.depth,targetContext.stencil];}},
};
await WebGPURenderer.prototype.compileAsync.call(offscreen,new Scene(),new PerspectiveCamera());
assert.deepEqual(compiledAttachments,[false,false],'offscreen precompile must use the draw target attachment flags');

// An ordinary first draw can resize the target while live compilation lends
// it back. The resize destroys all four textures, but that draw re-creates
// only the three active outputs. Test both ways the foreground can interrupt.
for(const duringGraph of [true,false]){
 const scene=new Scene(),camera=new PerspectiveCamera(),context={};
 const ordinary=[{},{},{}],irradiance={},prepared=[...ordinary,irradiance];
 const rt={textures:prepared,depthBuffer:true,stencilBuffer:false};
 let depth={},data,interrupted=false;
 const formats=new Map(),submitted=[];
 const textures={
  updateRenderTarget(target){
   data={textures:target.textures,depthTexture:depth};
   for(const texture of data.textures)formats.set(texture,'rgba16float');
  },
  get:()=>data,
 };
 function frame(){
  if(interrupted)return;
  interrupted=true;
  formats.clear();depth={};
  rt.textures=ordinary;textures.updateRenderTarget(rt);
  assert.equal(formats.has(irradiance),false);
  rt.textures=prepared;
 }
 const host={...renderer,_renderTarget:rt,_textures:textures,_renderContexts:{get:()=>context},
  _projectObject(s,c,group,list){list.opaque.push(...objects);},
  _nodes:{...renderer._nodes,async getForRenderAsync(o,pause){
   if(duringGraph)await pause();
   assert.equal(formats.get(context.textures[3]),'rgba16float','resumed graph lost the private irradiance format');
   assert.equal(context.depthTexture,depth,'resumed graph kept the disposed depth texture');
   return {};
  }},
  _geometries:{updateForRender(){}},
  _pipelines:{getForRender(o){submitted.push(o.object.id);}},
 };
 await WebGPURenderer.prototype.compileAsync.call(host,scene,camera,null,{lightsNode:native.lighting.getNode(scene),yieldToMain:frame});
 assert.deepEqual(submitted,[0,1]);
}
console.log('PASS live preparation restores its private attachments after a foreground resize');
