// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {Worker as NodeWorker} from 'node:worker_threads';
import {RGBELoader} from 'three/examples/jsm/loaders/RGBELoader.js';
import {SCENE_HDR_PRESETS} from '../src/scene-environment-presets.mjs';
import {HalfFloatType} from '../lib/three.core.js';
const workerEntry=new URL('../src/scene-worker.entry.bundle.mjs',import.meta.url);
const moduleUrl=new URL('../src/scene-environment-texture.mjs',import.meta.url);
test('full HDR decoding runs in a real worker and retains the existing RGBE radiance',async()=>{
 assert.ok(existsSync(moduleUrl),'full-detail HDR needs an off-thread texture loader');
 const {loadEnvironmentTexture}=await import(moduleUrl);
 const bytes=readFileSync(new URL(SCENE_HDR_PRESETS.studio.url,workerEntry));
 const expected=new RGBELoader().parse(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
 let terminated=false;const workerUrl=new URL('../src/scene-environment-decode.worker.bundle.mjs',import.meta.url);
 const texture=await loadEnvironmentTexture('studio.hdr',{fetch:async()=>({ok:true,arrayBuffer:async()=>Uint8Array.from(bytes).buffer}),
  createWorker:()=>{
   const raw=new NodeWorker(new URL('data:text/javascript,'+encodeURIComponent(`import {parentPort} from 'node:worker_threads'; globalThis.self={postMessage:(v,t)=>parentPort.postMessage(v,t)}; await import(${JSON.stringify(workerUrl.href)}); parentPort.on('message',data=>self.onmessage({data}));`)),{type:'module'});
   const adapter={postMessage:(v,t)=>raw.postMessage(v,t),terminate(){terminated=true;return raw.terminate();}};
   raw.on('message',data=>adapter.onmessage?.({data}));raw.on('error',error=>adapter.onerror?.(error));return adapter;
  }});
 assert.deepEqual([texture.image.width,texture.image.height],[expected.width,expected.height]);
 assert.deepEqual(texture.image.data,expected.data);assert.equal(texture.type,HalfFloatType);
 assert.equal(texture.flipY,true);assert.equal(texture.generateMipmaps,false);assert.equal(terminated,true);texture.dispose();
});
test('HTTP and decoder failures reject explicitly and close their worker',async()=>{
 assert.ok(existsSync(moduleUrl),'full-detail HDR needs an off-thread texture loader');const {loadEnvironmentTexture}=await import(moduleUrl);
 await assert.rejects(loadEnvironmentTexture('bad.hdr',{fetch:async()=>({ok:false,status:404})}),/404/);
 let closed=0;const base={fetch:async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(4)}),createWorker:()=>({postMessage(){queueMicrotask(()=>this.onmessage({data:{error:'Invalid HDR'}}));},terminate(){closed++;}})};
 await assert.rejects(loadEnvironmentTexture('bad.hdr',base),/Invalid HDR/);assert.equal(closed,1);
 await assert.rejects(loadEnvironmentTexture('bad.hdr',{...base,createWorker:()=>({postMessage(){queueMicrotask(()=>this.onmessage({data:{width:1,height:1,data:new Uint16Array(1)}}));},terminate(){closed++;}})}),/Invalid decoded/);assert.equal(closed,2);
});
