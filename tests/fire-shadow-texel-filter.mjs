// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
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
// The blocker and nearest paths use ordinary depth expressions. Edge taps
// go through the shared cube function, regardless of the source count.
const {float,vec3,uniform}=THREE.TSL;
const renderer=new THREE.WebGPURenderer({canvas:{width:1,height:1}});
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
let depthSites=0;
const delta=vec3(.2,.1,1);
const depthCube=THREE.TSL.cubeTexture(new THREE.CubeTexture(),delta).level(0);
depthCube.setupUV=(_builder,uv)=>uv;
const graph=filter.radialSoftVisibility({
  depthCube,
  sampleDepth:ray=>{depthSites++;return ray.y.add(1);},
  delta,normal:vec3(0,0,1),distance:delta.length(),bias:float(.001),sourceRadius:float(.1),
  softness:uniform(1),hardVisibility:float(1),complementary:uniform(false,'bool'),
  edgeFilter:uniform(true,'bool'),screenAligned:false,
  runtimeQuality:{blockerSamples:uniform(9,'int'),filterSamples:uniform(16,'int'),bands:uniform(4,'int'),sectors:uniform(4,'int')},
});
builder.flowStagesNode(graph,'float');
assert.equal(depthSites,2,'only blocker and nearest samples should expand in each live shadow graph');
assert.equal(normalizations,3,'one tangent, one blocker ray and one filter ray shared across lookup and validity branches');
