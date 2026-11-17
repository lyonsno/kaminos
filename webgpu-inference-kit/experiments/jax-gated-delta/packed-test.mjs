// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePackedResult} from './packed-validation.mjs';

test('packed witness rejects stale, fallback, partial, incorrect and dense-residual evidence',()=>{
  const f={tokens:1,rows:1,columns:8,groupSize:8,packed:new Uint32Array(1),scales:new Float32Array(1),biases:new Float32Array(1)};
  const expected={nonce:'live',vendor:'apple',fixtures:[f],oracle:()=>({output:[0],inputGradient:new Float32Array(8)})};
  const good={nonce:'live',backend:{effective:'webgpu',vendor:'apple'},result:{backend:'webgpu',results:[{shape:[1,1,8],groupSize:8,output:[0],inputGradient:Array(8).fill(0),retainedBytes:12,residuals:[{shape:[1,1],dtype:'uint32'},{shape:[1,1],dtype:'float32'},{shape:[1,1],dtype:'float32'}]}]}};
  assert.equal(validatePackedResult(good,expected),good);
  for(const mutate of [
    r=>r.nonce='old',r=>r.backend.effective='cpu',r=>r.result.results=[],
    r=>r.result.results[0].output=[1],r=>r.result.results[0].inputGradient[0]=NaN,
    r=>r.result.results[0].groupSize=64,r=>r.result.results[0].residuals[0]={shape:[1,8],dtype:'float32'},
    r=>delete r.result.results[0].inputGradient
  ]){const bad=structuredClone(good);mutate(bad);assert.throws(()=>validatePackedResult(bad,expected));}
});
