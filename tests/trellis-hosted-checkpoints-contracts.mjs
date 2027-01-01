// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {createTrellisHostedCheckpoints,hostedManifest,HOSTED_SCHEMA} from '../models/trellis2/hosted-checkpoints.js';
import {buildHostedCheckpoints} from '../models/trellis2/build-hosted-checkpoints.mjs';
import {packGenerationTensor} from '../models/trellis2/generation-storage.js';

const sha=b=>createHash('sha256').update(Buffer.from(b)).digest('hex');
// A tiny package in the real on-disk layout: the real packer and reader run; only model-shape admission is skipped.
function pack(t,fileBytes=64){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'trellis-hosted-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,'package'),out=path.join(dir,'hosted');fs.mkdirSync(root);
  const tensors={},values={};
  const add=(name,data,compact)=>{
    const f=Float32Array.from(data),raw=f.buffer,stored=compact?packGenerationTensor(raw):null;values[name]=f;
    const row={file:`${name}.f32`,shape:[f.length],dtype:'float32',byteLength:raw.byteLength,sha256:sha(raw)};
    if(stored)row.storage={encoding:stored.encoding,file:`${name}.${stored.encoding}`,byteLength:stored.bytes.byteLength,sha256:sha(stored.bytes)};
    fs.writeFileSync(path.join(root,(row.storage??row).file),Buffer.from(stored?.bytes??raw));tensors[name]=row;return name;
  };
  const id=file=>({path:`/Users/someone/cache/${file}`,resolvedPath:'/Users/someone/blob',sha256:'a'.repeat(64)});
  const gelu=add('shared.gelu',[1,2,3]),model=(role,k)=>({config:{},identity:id(`${role}.safetensors`),
    tensors:{'block1.w':add(`${role}.block1.w`,[1.5+k,-2,0,-0],true),'prefix.w':add(`${role}.prefix.w`,[.1+k,.2]),'block0.w':add(`${role}.block0.w`,[4+k,8],true),gelu}});
  const roles=['sparseFlow','occupancyDecoder','lowResolutionShape','shapeDecoder','textureFlow','textureDecoder'];
  const manifest={schema:'trellis2.generation-inputs.v0',pipelineType:'512',meshResolution:512,seed:42,tensors,
    dino:{identity:{...id('model.safetensors'),revision:'r',files:{'model.safetensors':{path:'/Users/someone/x',sha256:'b'.repeat(64)}}},prefix:{patch:add('dino.patch',[7,8,9])},layers:[{w:add('dino.layer0.w',[1/3])}]},
    models:Object.fromEntries(roles.map((r,k)=>[r,model(r,k)]))};
  fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify(manifest));
  const expand=index=>{assert.equal(index.schema,HOSTED_SCHEMA);return {...index,tensors:Object.fromEntries(Object.entries(index.tensors).map(([name,[,,bytes,shape,s,encoding,stored]])=>
    [name,{file:`${name}.f32`,shape,dtype:'float32',byteLength:encoding?bytes*2:bytes,sha256:s,...(encoding?{storage:{encoding,file:`${name}.x`,byteLength:bytes,sha256:stored}}:{})}]))};};
  const receipt=buildHostedCheckpoints(root,out,{fileBytes,check:()=>{},expand});
  return {out,values,receipt,expand,index:JSON.parse(fs.readFileSync(path.join(out,receipt.index)))};
}
function storage({quota=Infinity}={}){
  const map=new Map();let used=0;
  const cache={async match(k){const b=map.get(k);return b&&new Response(b);},async delete(k){return map.delete(k);},
    async put(k,r){const b=new Uint8Array(await r.arrayBuffer());if(used+b.length>quota)throw new DOMException('no room','QuotaExceededError');used+=b.length;map.set(k,b);}};
  return {map,grow:()=>{quota=Infinity;},open:async()=>cache,delete:async()=>assert.fail('a deleted cache leaves every open page writing to an orphan')};
}
function host(p,{fail=()=>null}={}){
  const seen=[];
  return {seen,fetch:async(url,{signal}={})=>{signal?.throwIfAborted();const file=new URL(url).pathname.split('/').pop();seen.push(file);
    const broken=fail(file,seen.filter(x=>x===file).length);if(broken instanceof Error)throw broken;if(broken)return broken;
    return new Response(fs.readFileSync(path.join(p.out,file)));}};
}
const open=(p,h,cacheStorage,extra={})=>createTrellisHostedCheckpoints({baseUrl:'https://host.test/weights',indexSha256:p.receipt.indexSha256,fetch:h.fetch,cacheStorage,expand:p.expand,retryDelayMs:0,...extra});

test('packed weights read back exactly, and the public index carries no local path',async t=>{
  const p=pack(t),h=host(p),pack512=await open(p,h,storage());
  for(const [name,want] of Object.entries(p.values)){const got=await pack512.fetchTensor(name);assert.deepEqual(new Uint32Array(got.buffer),new Uint32Array(want.buffer),name);}
  assert.ok(!JSON.stringify(p.index).includes('/Users/'));
  assert.ok(p.index.files.length>7,'parts are split into files');
  // Reading order: a flow's prefix, then its blocks by number.
  const at=name=>p.index.tensors[name][0]*1e6+p.index.tensors[name][1];
  assert.ok(at('sparseFlow.prefix.w')<at('sparseFlow.block0.w')&&at('sparseFlow.block0.w')<at('sparseFlow.block1.w'));
});
test('one download is enough: later visits read only the browser cache, with the host gone',async t=>{
  const p=pack(t),cache=storage(),first=await open(p,host(p),cache),progress=[];
  assert.equal((await first.status()).cachedBytes,0);
  const done=await first.download({onProgress:x=>progress.push(x.doneBytes)});
  assert.equal(done.complete,true);assert.equal(progress.at(-1),first.totalBytes);
  const offline={fetch:async()=>{throw Error('offline');}},again=await open(p,offline,cache);
  assert.equal((await again.status()).complete,true);
  assert.deepEqual([...await again.fetchTensor('dino.patch')],[7,8,9]);
});
test('deleted weights are gone at once and can be downloaded again by the same page',async t=>{
  const p=pack(t),cache=storage(),h=host(p),weights=await open(p,h,cache);
  await weights.download();await weights.clear();
  assert.equal((await weights.status()).cachedBytes,0);assert.equal(cache.map.size,0);
  await weights.download();assert.equal((await weights.status()).complete,true);
});
test('a dropped or short transfer is retried and counted once; a missing file is reported at once',async t=>{
  const p=pack(t),short=p.index.files[1].file,dropped=p.index.files[2].file;
  const h=host(p,{fail:(f,n)=>n>1?null:f===short?new Response(new Uint8Array(3)):f===dropped?TypeError('network'):null});
  let last;const weights=await open(p,h,storage());
  assert.equal((await weights.download({onProgress:x=>{last=x;}})).complete,true);assert.equal(last.doneBytes,last.totalBytes);
  const gone=host(p,{fail:f=>f===short?new Response('',{status:404}):null}),missing=await open(p,gone,storage());
  await assert.rejects(missing.download(),/HTTP 404/);assert.equal(gone.seen.filter(f=>f===short).length,1);
});
test('an interrupted download resumes with the files already kept',async t=>{
  const p=pack(t),cache=storage(),stop=new AbortController(),h=host(p),weights=await open(p,h,cache,{concurrency:1});
  let n=0;const half=weights.totalBytes/2;
  await assert.rejects(weights.download({signal:stop.signal,onProgress:x=>{if(x.doneBytes>half&&!n++)stop.abort(new DOMException('stopped','AbortError'));}}),{name:'AbortError'});
  const kept=(await weights.status()).cachedBytes;assert.ok(kept>0&&kept<weights.totalBytes);
  const next=host(p);await (await open(p,next,cache)).download();
  assert.ok(next.seen.length<p.index.files.length,'kept files are not fetched again');
});
test('a browser that cannot store the weights stops prefetching, says why, and still runs',async t=>{
  const p=pack(t),h=host(p),weights=await open(p,h,storage({quota:p.receipt.indexBytes+80}),{concurrency:1});
  const state=await weights.download();assert.equal(state.complete,false);assert.match(state.cacheError,/QuotaExceeded/);
  assert.ok(h.seen.length<p.index.files.length,'it does not download everything only to drop it');
  assert.deepEqual([...await weights.fetchTensor('textureDecoder.block0.w')],[9,8]);
});
test('deleting the weights after storage ran out lets the same page store them again',async t=>{
  const p=pack(t),cache=storage({quota:p.receipt.indexBytes+80}),weights=await open(p,host(p),cache);
  assert.match((await weights.download()).cacheError,/QuotaExceededError/);
  cache.grow();await weights.clear();const again=await weights.download();assert.equal(again.cacheError,null);assert.equal(again.complete,true);
});
test('wrong bytes never reach the model: a bad host fails, a damaged stored file is replaced',async t=>{
  const p=pack(t),file=p.index.files[p.index.tensors['dino.patch'][0]],bad=new Uint8Array(file.byteLength);
  const lying=await open(p,host(p,{fail:f=>f===file.file?new Response(bad):null}),storage(),{attempts:2});
  await assert.rejects(lying.fetchTensor('dino.patch'),/SHA-256/);
  const cache=storage(),weights=await open(p,host(p),cache);await weights.download();
  for(const [k,v] of cache.map)if(k.endsWith(file.sha256))cache.map.set(k,new Uint8Array(v.length));
  assert.deepEqual([...await weights.fetchTensor('dino.patch')],[7,8,9]);
  await assert.rejects(open(p,host(p,{fail:f=>f.endsWith('.json')?new Response('{}'):null}),storage(),{attempts:1}),/SHA-256/);
});
test('the published index format must still pass the model\'s own admission',()=>{
  assert.throws(()=>hostedManifest({schema:'other'}),/index required/);
  assert.throws(()=>hostedManifest({schema:HOSTED_SCHEMA,files:[{byteLength:4}],tensors:{x:[0,2,4,[1],'a']}}),/outside its file/);
  assert.throws(()=>hostedManifest({schema:HOSTED_SCHEMA,files:[],tensors:{}}),/pipeline|config|source/);
});
