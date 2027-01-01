// kaminos-test: node
// The background-removal weights are downloaded once: kept by content, checked on every read.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {clearU2NetWeights,loadU2NetPackage} from '../models/u2net/u2net-webgpu.js';

const weights=new Float32Array([1,2,3,4]),bytes=Buffer.from(weights.buffer);
const graph={schema:'kaminos.u2net-package.v0',weights:{file:'weights.f32',floats:4,sha256:createHash('sha256').update(bytes).digest('hex')}};
function setup({putFails=false}={}){
  const entries=new Map(),requests=[];let online=true;
  const cache={match:async key=>entries.get(key)?.clone(),put:async(key,response)=>{if(putFails)throw new DOMException('full','QuotaExceededError');entries.set(key,response);}};
  const load=options=>loadU2NetPackage('https://weights.test/u2net/',{cacheStorage:{open:async()=>cache},...options,
    fetchImpl:async url=>{const name=url.pathname.split('/').pop();requests.push(name);if(!online)throw TypeError('Failed to fetch');
      return new Response(name==='graph.json'?JSON.stringify(graph):bytes);}});
  return {entries,requests,load,offline:()=>{online=false;}};
}
const downloads=requests=>requests.filter(name=>name==='weights.f32').length;

test('a second load reads the stored weights, and works offline',async()=>{
  const s=setup();await s.load();s.offline();
  const again=await s.load();
  assert.deepEqual([...again.weights],[1,2,3,4]);assert.equal(again.graph.weights.sha256,graph.weights.sha256);
  assert.equal(downloads(s.requests),1);
});
test('a damaged stored copy is downloaded again',async()=>{
  const s=setup();await s.load();
  for(const key of s.entries.keys())if(key.includes(graph.weights.sha256))s.entries.set(key,new Response(new Float32Array([9,9,9,9])));
  assert.deepEqual([...(await s.load()).weights],[1,2,3,4]);assert.equal(downloads(s.requests),2);
  await s.load();assert.equal(downloads(s.requests),2);
});
test('a browser that will not store them still gets the weights',async()=>{
  assert.deepEqual([...(await setup({putFails:true}).load()).weights],[1,2,3,4]);
  const s=setup();assert.deepEqual([...(await s.load({cacheStorage:undefined})).weights],[1,2,3,4]);
});
test('a stopped load does not continue from the stored graph',async()=>{
  const s=setup();await s.load();s.offline();
  await assert.rejects(s.load({signal:AbortSignal.abort(new DOMException('Stopped','AbortError'))}),{name:'AbortError'});
});
test('clearing removes them, and is harmless without browser storage',async()=>{
  const opened=[],removed=[];const cacheStorage={open:async name=>{opened.push(name);return {match:async()=>undefined,put:async()=>{}};},delete:async name=>{removed.push(name);return true;}};
  await setup().load({cacheStorage});assert.equal(await clearU2NetWeights({cacheStorage}),true);
  assert.deepEqual(removed,opened);assert.equal(await clearU2NetWeights({cacheStorage:undefined}),false);
});
