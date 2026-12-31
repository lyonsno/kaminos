// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runGenerationWitness} from '../sparse-generation-witness.js';
import {m} from './generation-input-fixture.js';
import {observeGenerationHardware} from '../generation-hardware.js';

// Synthetic policy/runner boundary, not evidence of a physical GPU. Stop at
// requestDevice so no model work or fabricated inference result is possible.
async function probe(t,{vendor='nvidia',description='Discrete GPU',fallback=false,policy}={}){
 const oldFetch=globalThis.fetch,oldNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 const raw=new TextEncoder().encode(JSON.stringify(m));let requested=false;
 const adapter={info:{vendor,description,architecture:'fixture',device:'fixture',isFallbackAdapter:fallback},
  features:new Set(['shader-f16']),limits:{maxStorageBufferBindingSize:1073741824,maxBufferSize:2147483648,maxComputeWorkgroupsPerDimension:65535,maxComputeInvocationsPerWorkgroup:256},
  async requestDevice(){requested=true;throw Error('probe reached device request');}};
 globalThis.fetch=async()=>new Response(raw);
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{gpu:{requestAdapter:async()=>adapter}}});
 t.after(()=>{globalThis.fetch=oldFetch;if(oldNavigator)Object.defineProperty(globalThis,'navigator',oldNavigator);else delete globalThis.navigator;});
 const result=await runGenerationWitness(createHash('sha256').update(raw).digest('hex'),{hardwarePolicy:policy});
 return {result,requested,adapter};
}
test('explicit experimental generation reaches a non-Apple native device and retains observed capabilities',async t=>{
 const {result,requested,adapter}=await probe(t,{policy:'experimental-native-webgpu'});
 assert.match(result.error.message,/probe reached device request/);
 assert.equal(requested,true);assert.equal(result.status,'failed');
 assert.equal(result.hardware.policy,'experimental-native-webgpu');
 assert.equal(result.hardware.supportStatus,'experimental');
 assert.deepEqual(result.hardware.adapterLimits,{...adapter.limits});
 assert.deepEqual(result.hardware.adapterFeatures,['shader-f16']);
 assert.equal(result.backend.vendor,'nvidia');
});
test('ordinary generation retains the Apple reference hardware boundary',async t=>{
 const {result,requested}=await probe(t);
 assert.match(result.error.message,/native Apple WebGPU adapter required/);assert.equal(requested,false);
});
for(const [description,fallback] of [['SwiftShader',true],['Microsoft WARP',false],['Mesa llvmpipe',false],['Hardware',null]])
 test('experimental hardware refuses software or unverified fallback state: '+description,async t=>{
  const {result,requested}=await probe(t,{description,fallback,policy:'experimental-native-webgpu'});
  assert.equal(requested,false);assert.match(result.error.message,/native|nonfallback/);
 });
test('an unknown policy cannot silently become experimental or default hardware admission',async t=>{
 const {result,requested}=await probe(t,{policy:'all-hardware'});
 assert.equal(requested,false);assert.match(result.error.message,/hardware policy/);
});
test('adapter observations retain WebIDL prototype getters rather than an empty JSON object',()=>{
 class Limits{get maxBufferSize(){return 2147483648;}get maxComputeInvocationsPerWorkgroup(){return 256;}}
 const observed=observeGenerationHardware({info:{vendor:'fixture',isFallbackAdapter:false},
  features:new Set(['shader-f16']),limits:new Limits()},'experimental-native-webgpu');
 assert.deepEqual(observed.hardware.adapterLimits,{maxBufferSize:2147483648,maxComputeInvocationsPerWorkgroup:256});
});
