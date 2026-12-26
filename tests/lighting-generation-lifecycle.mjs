// kaminos-test: node
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
// Expose private classes from the exact bundled engine without copying their logic.
const bundle=new URL('../lib/three.webgpu.js',import.meta.url);
const source=(await readFile(bundle,'utf8')).replace(/from '(\.\/[^']+)'/g,(_,path)=>`from '${new URL(path,bundle).href}'`);
const T=await import(`data:text/javascript;base64,${Buffer.from(source+'\nexport {RenderList as TestRenderList,RenderObjects as TestRenderObjects,NodeManager as TestNodes,RenderContexts as TestContexts};').toString('base64')}`);
const renderer=new T.WebGPURenderer({canvas:{width:1,height:1,style:{},addEventListener(){}}});
const manager=renderer.lighting,scene=new T.Scene(),camera=new T.PerspectiveCamera();
const lights=[new T.PointLight(),new T.SpotLight()];
const list=new T.TestRenderList(manager,scene,camera);
function begin(lights,drawList=list){manager.beginRender(scene);drawList.begin();for(const light of lights)drawList.pushLight(light);drawList.finish();return drawList.lightsNode;}
// First ordinary draw, no explicit preparation beforehand. Nested drawing must
// restore its caller, and must not replace the outer scene's accepted lighting.
const accepted=begin(lights);const key=accepted.getCacheKey(true);
begin([lights[1]],new T.TestRenderList(manager,scene,new T.PerspectiveCamera()));manager.finishRender(scene);
assert.deepEqual(accepted.getLights().map(l=>l.id),lights.map(l=>l.id),'nested render restores the parent lights');
manager.finishRender(scene);
const abandoned=manager.prepare(scene,()=>{});
abandoned.discard({resume:true});
assert.equal(manager.isRetained(scene),false,'cancelling an optional receiver must leave ordinary light changes live');
const generation=manager.prepare(scene,()=>{});
begin([...lights,new T.PointLight()]);
assert.deepEqual(list.lightsNode.getLights().map(l=>l.id),lights.map(l=>l.id),'preparation retains the completed draw, not its restored between-frame array');
assert.equal(list.lightsNode.getCacheKey(true),key);
manager.finishRender(scene);generation.discard();
manager.prepare(scene,()=>{}).discard({resume:true});
assert.equal(manager.isRetained(scene),true,'preserve another owner’s failed ordinary light change');
begin([]);assert.deepEqual(list.lightsNode.getLights().map(l=>l.id),lights.map(l=>l.id),'failed replacement keeps accepted illumination');manager.finishRender(scene);
// The list gets reused every frame; accepted storage must not alias its array.
list.begin();assert.deepEqual(manager.getNode(scene).getLights(),lights);
console.log('PASS first draw, nesting, failed candidate and reused render list');

// Actual RenderObject ownership/cache behavior for the auxiliary GTAO draw.
const retired=[];
const nodes=new T.TestNodes(renderer,{});
// A revoked cooperative build must escape the normal shader error fallback.
const cancelledNodes=new T.TestNodes(renderer,{});
let graphCount=0;
const aborted=new DOMException('abandoned receiver','AbortError');
cancelledNodes._createNodeBuilder=()=>{graphCount++;return {async buildAsync(pause){await pause();}};};
await assert.rejects(cancelledNodes.getForRenderAsync({material:{},initialCacheKey:13},async()=>{throw aborted;}),e=>e===aborted);
assert.equal(graphCount,1,'withdrawn lighting must not start a fallback graph');
assert.equal(cancelledNodes.nodeBuilderCache.size,0);
const resources=new T.TestRenderObjects(renderer,nodes,{}, {delete:o=>retired.push(o)}, {deleteForRender(){}},{});
renderer._objects=resources;
const mesh=new T.Mesh(new T.BoxGeometry(),new T.NodeMaterial());
const context={id:71},clipping=null;
const getDepth=()=>resources.get(mesh,mesh.material,scene,camera,list.lightsNode,context,clipping);
manager.enabled=false;begin([]);const depth=getDepth(),depthKey=depth.getCacheKey();manager.finishRender(scene);manager.enabled=true;
const replacement=renderer.beginLightingPreparation(scene);replacement.node.setLights([new T.PointLight()]);replacement.commit();
manager.enabled=false;begin([]);const after=getDepth();
assert.equal(after,depth,'lighting promotion must reuse the unlit depth RenderObject');
assert.equal(after.getCacheKey(),depthKey,'depth graph cache identity survives promotion');
assert(!retired.includes(depth),'promotion must not dispose depth resources');
manager.finishRender(scene);manager.enabled=true;
console.log('PASS auxiliary depth resource/cache reuse across lighting promotion');

const {default:SceneSurfaceLighting}=await import('../src/scene-surface-lighting.mjs');
const sourcePass=T.TSL.pass(scene,camera);
sourcePass.setMRT(T.TSL.mrt({output:T.TSL.output}));
const surface=new SceneSurfaceLighting(sourcePass,camera);
renderer._renderContexts=new T.TestContexts(renderer);
const contextForPass=()=>renderer._renderContexts.get(sourcePass.renderTarget,sourcePass.getMRT(),1);
const live=contextForPass();
for(const accept of [false,false,true]){
 const bindings=surface.prepareBindings(renderer);
 const material=new T.MeshStandardNodeMaterial();
 bindings.bind(material,T.TSL.vec3(1));
 const leave=bindings.enter();
 const prepared=contextForPass();
 prepared.textures=sourcePass.renderTarget.textures;
 leave();
 assert.equal(contextForPass(),live);
 if(accept){
  bindings.commit();
  assert.equal(contextForPass(),prepared);
  surface.unbind(material);
  surface.discardUnusedCapture(renderer);
  assert.ok(!Object.values(renderer._renderContexts._renderContexts).includes(prepared),
   'retired capture left the promoted MRT in the renderer context cache');
 }else{
  bindings.discard();
  assert.equal(surface.state().materials,0);
  assert.deepEqual(Object.values(renderer._renderContexts._renderContexts).map(c=>c.id),[live.id],
   'discarded capture left its MRT in the renderer context cache');
 }
}
