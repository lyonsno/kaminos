// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {access,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {evalWgslBatch,withKaminosGpu} from '../tools/shader-herder.mjs';

test('Workbench exposes the saved spray fit and reserved operator loop',async()=>{
  const base=new URL('../experiments/',import.meta.url);
  await assert.doesNotReject(access(new URL('spray-fit.experiment.json',base)),'the fitted response needs its own Workbench entry');
  const fixture=JSON.parse(await readFile(new URL('coating-peel/held-spray-fit.json',base)));
  const hash=createHash('sha256').update(Buffer.from(new Float64Array(fixture.weights.flat()).buffer)).digest('hex');
  assert.equal(hash,'51a09954125fa3b20b0814e1530b98c27fe0b1e6ff66411f9caed975c35c7bab');
  assert.equal(fixture.seed,34);
  assert.deepEqual(fixture.strokes.map(s=>[s.depth,s.points.length]),[[30,46],[30,260],[30,43],[30,23]]);
});

test('GPU fit reproduces the saved regression for steel, primer, thin and thick enamel',async()=>{
  const {sprayFitShader}=await import('../experiments/coating-peel/spray-fit-material.mjs');
  const {weights}=JSON.parse(await readFile(new URL('../experiments/coating-peel/held-spray-fit.json',import.meta.url)));
  const expected=[[.228132,.319776,.339277],[.226484,.071245,.038577],[.174225,.091449,.066369],[.038022,.097178,.087989]];
  await withKaminosGpu(async ctx=>{
    const actual=await evalWgslBatch(ctx,{preamble:sprayFitShader(weights),argTypes:['f32','f32'],returnType:'vec3<f32>',
      inputs:[[0,0],[1,0],[2,.4],[2,4]],body:'return sprayFit(vec3<f32>(.2,1,.25),vec3<f32>(-.27,1,.83),vec2<f32>(-57,51),arg0,arg1);'});
    expected.forEach((rgb,i)=>rgb.forEach((v,k)=>assert.ok(Math.abs(actual[i][k]-v)<2e-5,'saved regression row '+i+', channel '+k)));
  });
});

test('reopened specimen rejects invalid flow states before constructing a coating',async()=>{
  const {default:experiment}=await import('../experiments/spray-fit.experiment.mjs');
  for(const inputs of [{specimen:'intact-flow',thicknessFlow:'false'},{specimen:'loop',thicknessFlow:true}]){
    await assert.rejects(experiment.create({inputs}),/flow model on the intact specimen/);
  }
});
