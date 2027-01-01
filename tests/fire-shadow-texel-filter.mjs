// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import {createGpuTestContext} from '../tools/shader-herder.mjs';
import * as filter from '../src/fire-shadow-filter.mjs';
assert.equal(typeof filter.cubeComparisonFootprint,'function','solid shadow taps need a comparison footprint at cubemap texel boundaries');
const resolution=8;
const visibility=ray=>filter.cubeComparisonFootprint(ray,resolution).reduce((sum,t)=>sum+t.weight*(t.direction[0]>=0?1:0),0);
for(const ray of [[0,0,1],[.1,.2,1],[1,1,0],[1,-1,1],[-1,-1,-1]]){
 const taps=filter.cubeComparisonFootprint(ray,resolution);assert.equal(taps.length,4);
 assert(Math.abs(taps.reduce((s,t)=>s+t.weight,0)-1)<1e-12);
 assert(taps.every(t=>t.weight>=0&&t.direction.every(Number.isFinite)));
 assert.deepEqual(taps,filter.cubeComparisonFootprint(ray.map(x=>x*7),resolution),'direction footprint is independent of ray length');
}
assert(Math.abs(visibility([0,0,1])-.5)<1e-12,'comparison values blend across a shadow texel edge');
assert(visibility([-.01,0,1])<.5&&visibility([.01,0,1])>.5);
assert(Math.abs(visibility([-.00001,0,1])-visibility([.00001,0,1]))<.001,'no nearest-neighbor jump');
console.log('PASS cubemap comparison footprint is continuous, normalized and length independent');

// Count graph construction sites, independent of the runtime tap budget.
const {float,vec3,uniform}=THREE.TSL;
const renderer=new THREE.WebGPURenderer({canvas:{width:1,height:1}});
renderer.hasFeature=()=>false;
function compile(graph){
  const builder=renderer.backend.createNodeBuilder(new THREE.Mesh(),renderer);
  builder.camera=new THREE.PerspectiveCamera();
  builder.scene=new THREE.Scene();
  builder.setShaderStage('fragment');
  // Count operations requested during graph construction, before backend optimization.
  let normalizations=0;
  const getMethod=builder.getMethod;
  builder.getMethod=function(method,...args){
   if(method===THREE.MathNode.NORMALIZE)normalizations++;
   return getMethod.call(this,method,...args);
  };
  builder.flowStagesNode(graph,'float');
  return {normalizations,uniforms:builder.uniforms.fragment,functions:builder.getCodes('fragment')};
}
function settings(delta){
  return {
    delta,normal:vec3(0,0,1),distance:delta.length(),bias:float(.001),sourceRadius:float(.1),
    softness:uniform(1),hardVisibility:float(1),complementary:uniform(false,'bool'),
    runtimeQuality:{blockerSamples:uniform(9,'int'),filterSamples:uniform(16,'int'),bands:uniform(4,'int'),sectors:uniform(4,'int')},
  };
}
let depthSites=0;
const graph=filter.radialSoftVisibility({
  ...settings(vec3(.2,.1,1)),screenAligned:false,
  sampleDepth:ray=>{depthSites++;return ray.y.add(1);},
});
assert.equal(compile(graph).normalizations,3,'one tangent, one blocker ray and one filter ray shared across lookup and validity branches');
assert.equal(depthSites,2,'the analytic route samples the callback for blocker and nearest depth');

// The floor and kiln share the backend. A cached function must accept
// the current material's four cubes and its live sample counts.
const modules=[];
for(const screenAligned of [true,false]){
  const cubes=Array.from({length:4},()=>new THREE.CubeTexture());
  const budgets=[];
  const lights=cubes.map((texture,i)=>{
    const args=settings(vec3(i+.2,.1,1));
    budgets.push(...Object.values(args.runtimeQuality));
    const sampleCube=ray=>{
      const node=THREE.TSL.cubeTexture(texture,ray).level(0);
      node.setupUV=(_builder,uv)=>vec3(uv.x.negate(),uv.yz);
      return node;
    };
    return filter.radialSoftVisibility({...args,screenAligned,filterCoordinates:THREE.TSL.vec2(i,2),
      depthCube:sampleCube(args.delta),sampleDepth:ray=>sampleCube(ray).r,edgeFilter:uniform(true,'bool')});
  });
  const {normalizations,uniforms,functions}=compile(lights.reduce((a,b)=>a.add(b)));
  modules.push({code:functions,label:screenAligned?'screen-aligned shadows':'world-aligned shadows'});
  assert.deepEqual(new Set(uniforms.filter(u=>u.type==='cubeTexture').map(u=>u.value)),new Set(cubes));
  for(const budget of budgets)assert.ok(uniforms.some(u=>u.node===budget),'missing live quality input');
  assert.equal(normalizations,screenAligned?3:0,'build one filter body for all four sources and reuse it across materials');
}

// Validate the actual nested texture arguments and cached helper dependencies.
// This checks compilation only. The scene witness exercises native rendering.
const compiler=await createGpuTestContext({dawnFlags:['backend=null'],requiredVendor:null,allowFallbackAdapter:true});
try{
  for(const module of modules)await compiler.compileShaderModule(module);
}finally{compiler.destroy();}
