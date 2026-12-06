// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {deltaLayout} from '../models/qwen3_5/delta-adapter.js';

const name='model.layers.31.mlp.down_proj', hash='b'.repeat(64), base='a'.repeat(64);
const model={manifestSha256:base,manifest:{source:{baseRole:'qwen',sourceRevision:'ref',configSha256:hash}},
  layout:{projections:new Map([[name,{rows:3,columns:5}],['lm_head',{rows:7,columns:3}]]),vectors:new Map()}};
const row=shape=>({shape,dtype:'F32',file:'factors.bin'});
const saved={schema:'kaminos.qwen35-lora.v1',name:'test',baseManifestSha256:base,qwenRevision:'ref',baseConfigSha256:hash,
  maxRank:2,alpha:2,exact:{},projections:{[name]:{a:row([2,5]),b:row([3,2])}}};
test('a saved LoRA names only trained projections and binds the exact base',()=>{
  assert.equal(deltaLayout(saved,model),saved);
  for(const change of [{projections:{}},{baseManifestSha256:hash},{alpha:1},{exact:{other:{}}},{projections:{other:saved.projections[name]}}])
    assert.throws(()=>deltaLayout({...saved,...change},model));
});
