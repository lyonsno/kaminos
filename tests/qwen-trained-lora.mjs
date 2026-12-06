// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deltaLayout,loadDelta,setDeltaMode} from '../models/qwen3_5/delta-adapter.js';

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

test('loading a trained subset reuses the fused vectors owned by the base',async()=>{
  const a=Buffer.alloc(40), b=Buffer.alloc(24), bytes=Buffer.concat([a,b]);
  const tensor=(data,offset,shape)=>({...row(shape),bytes:data.length,offset,sha256:createHash('sha256').update(data).digest('hex')});
  const manifest={...saved,projections:{[name]:{a:tensor(a,0,[2,5]),b:tensor(b,40,[3,2])}}};
  const fused={}, key='model.layers.0.linear_attn.joined';
  const loaded={...model,loaded:true,lifetime:new AbortController(),bindingBytes:4096,config:{layers:['linear_attention','full_attention']},
    device:{queue:{onSubmittedWorkDone:async()=>{}}},upload:data=>data,vectors:new Map([[key,fused]]),owned:new Set(),states:new Set()};
  const fetchImpl=async(url,{headers})=>{
    assert.equal(url.pathname,'/factors.bin');
    const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(headers.Range).map(Number);
    return new Response(bytes.subarray(start,end+1),{status:206,headers:{'content-range':`bytes ${start}-${end}/${bytes.length}`}});
  };
  await loadDelta(loaded,manifest,'http://localhost/',{fetchImpl},(_control,_signal,work)=>work());
  await setDeltaMode(loaded,{enabled:true});
  assert.equal(loaded.vectors.get(key),fused);
  assert.deepEqual([...loaded.delta.projections.keys()],[name]);
});
