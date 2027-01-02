// kaminos-test: node
// The app's modules can be imported from another site; its workers must still start.
import test from 'node:test';import assert from 'node:assert/strict';import {resolveObjectURL} from 'node:buffer';
import {startModuleWorker} from '../models/trellis2/finishing-worker.js';

class FakeWorker{constructor(url,options){this.url=String(url);this.options=options;this.listeners=new Map();}
 addEventListener(type,fn){this.listeners.set(type,fn);}}

test('a worker on the page origin, or with no page at all, is started from its own file',()=>{
 for(const origin of ['https://app.example',undefined]){
  const worker=startModuleWorker(FakeWorker,new URL('https://app.example/models/trellis2/wasm-xatlas-worker.js'),{origin});
  assert.equal(worker.url,'https://app.example/models/trellis2/wasm-xatlas-worker.js');assert.deepEqual(worker.options,{type:'module'});
 }
});

test('a worker file on another site is started from a same-origin module that imports it',async()=>{
 const file='https://cdn.example/kaminos/models/trellis2/wasm-xatlas-worker.js';
 const worker=startModuleWorker(FakeWorker,new URL(file),{origin:'https://app.example'});
 assert.match(worker.url,/^blob:/);assert.deepEqual(worker.options,{type:'module'});
 const blob=resolveObjectURL(worker.url);assert.equal(blob.type,'text/javascript');
 assert.equal(await blob.text(),`import ${JSON.stringify(file)};`);
 // The module text is released once the worker has loaded it or failed to.
 for(const type of ['message','error'])assert.equal(typeof worker.listeners.get(type),'function');
 worker.listeners.get('message')();assert.equal(resolveObjectURL(worker.url),undefined);
});

test('a worker class without event listeners still starts',()=>{
 const worker=startModuleWorker(class{constructor(url){this.url=String(url);}},new URL('https://cdn.example/w.js'),{origin:'https://app.example'});
 assert.match(worker.url,/^blob:/);
});

test('the same-origin module is released when the worker cannot start or is stopped before it loads',()=>{
 const file=new URL('https://cdn.example/w.js'),origin='https://app.example';let seen;
 class Refused{constructor(url){seen=String(url);throw new DOMException('blocked by the page policy','SecurityError');}}
 assert.throws(()=>startModuleWorker(Refused,file,{origin}),{name:'SecurityError'});
 assert.match(seen,/^blob:/);assert.equal(resolveObjectURL(seen),undefined);
 let terminated=0;class Stoppable extends FakeWorker{terminate(){terminated++;}}
 const worker=startModuleWorker(Stoppable,file,{origin});assert.ok(resolveObjectURL(worker.url));
 worker.terminate();assert.equal(terminated,1);assert.equal(resolveObjectURL(worker.url),undefined);
 worker.terminate();worker.listeners.get('message')();assert.equal(terminated,2,'a second stop and a late message are harmless');
});
