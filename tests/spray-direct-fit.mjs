// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {withKaminosGpu,evalWgslBatch} from '../tools/shader-herder.mjs';
import {sprayFitShader} from '../experiments/coating-peel/spray-fit-material.mjs';
import {materials} from '../experiments/coating-peel/spray-display.mjs';

test('adding physical direct light preserves signed residuals and rejects blocked geometric horizons',async()=>{
 const w=Array.from({length:28},()=>[0,0,0]);
 w[14]=[-.01,.01,0];
 const palette=materials.map(m=>({...m,color:[.2,.2,.2]}));
 await withKaminosGpu(async ctx=>{
  const actual=await evalWgslBatch(ctx,{preamble:sprayFitShader(w,palette),argTypes:['f32'],returnType:'vec3<f32>',
   inputs:[[1],[-1]],body:'return sprayFit(vec3<f32>(0,1,0),normalize(vec3<f32>(0,1,.1)),vec2<f32>(0,90),2.,0.,select(normalize(vec3<f32>(0,.001,1)),vec3<f32>(0,1,0),arg0>0.));'});
  // Unobstructed seven-light GGX integral and the same surface at a clipped geometric horizon.
  const expected=[[.700933,.705699,.670308],[.105148,.122680,.108568]];
  expected.forEach((rgb,i)=>rgb.forEach((v,c)=>assert.ok(Math.abs(v-actual[i][c])<.00025,`row ${i} channel ${c}: ${actual[i][c]}`)));
 });
});

test('the active fitted response follows the material bound for rasterization',async()=>{
 const {createSprayFit}=await import('../experiments/coating-peel/spray-fit-material.mjs');
 const weights=Array.from({length:28},()=>[0,0,0]);
 const appearance=createSprayFit(weights,[0,45],{materials,residual:weights});
 try{
  const first=appearance.material.colorNode;
  assert.equal(appearance.response,'learned');
  appearance.useHybrid(true);
  assert.notEqual(appearance.material.colorNode,first);
  assert.equal(appearance.response,'hybrid');
  appearance.useHybrid(false);
  assert.equal(appearance.material.colorNode,first);
  assert.equal(appearance.response,'learned');
 }finally{appearance.dispose();}
});
