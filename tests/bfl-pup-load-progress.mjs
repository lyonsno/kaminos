// kaminos-test: node
// Fetch and streamer contracts observed in Transformers.js 4.2.0 src/utils/hub.js
// and src/generation/streamers.js; this test exercises adapter behavior, not model math.
import assert from 'node:assert/strict';
import {createBrowserPromptHelper,BFL_SOURCE_REVISION} from '../models/bfl-pup/browser-backend.mjs';
globalThis.location={href:'http://localhost/probe.html',origin:'http://localhost'};
const requests=[],events=[];let scenario='complete';
globalThis.fetch=async url=>{
 requests.push(String(url));
 if(String(url).endsWith('provenance.json'))return Response.json({status:'complete',source:'/snapshot/'+BFL_SOURCE_REVISION});
 if(String(url).endsWith('system_prompts.json'))return Response.json({t2i:'scene',i2i:'edit'});
 if(String(url).endsWith('chat_template.jinja'))return new Response('template');
 const which=String(url).includes('/onnx/')?scenario:'complete';
 return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2]));if(which==='broken'){c.error(Error('disk read failed'));return;}c.enqueue(new Uint8Array([3,4]));c.close();}}),{headers:which==='unknown'?{}:{'Content-Length':which==='incomplete'?'6':'4'}});
};
const runtime=`
export const env={fetch:(...args)=>globalThis.fetch(...args)};
export const AutoProcessor={from_pretrained:async()=>{await (await env.fetch('http://localhost/model/tokenizer.json')).arrayBuffer();return Object.assign(async()=>({input_ids:{dims:[1,3],dispose(){}}}),{apply_chat_template:()=>"prompt",tokenizer:{decode:()=>"A copper kettle"}});}};
export class LogitsProcessor{};export class InterruptableStoppingCriteria{interrupt(){}};
export class TextStreamer{constructor(tokenizer,options){this.options=options;}}
export const Qwen3_5ForConditionalGeneration={from_pretrained:async()=>{
 const response=await env.fetch('http://localhost/model/onnx/decoder_model_merged_q4f16.onnx_data');
 const bytes=new Uint8Array(await response.arrayBuffer());globalThis.loadedModelBytes=Array.from(bytes);
 return {_get_text_only_rope_index(){return [{},{data:new BigInt64Array(1)}];},sessions:{decoder_model_merged:{config:{device:'webgpu'}}},
 generate:async options=>{options.streamer.options.token_callback_function?.([12n]);options.streamer.options.callback_function?.('A copper kettle');return {sequences:{tolist:()=>[[1n,2n,3n,12n,248046n]],dispose(){}}};},dispose:async()=>{}};
}};`;
const runtimeUrl='data:text/javascript;base64,'+Buffer.from(runtime).toString('base64');
const helper=await createBrowserPromptHelper({modelUrl:'http://localhost/model',runtimeUrl,onProgress:e=>events.push(e)});
const result=await helper.expand({prompt:'kettle'});
assert.deepEqual(globalThis.loadedModelBytes,[1,2,3,4]);
const fileEvents=events.filter(e=>e.file==='onnx/decoder_model_merged_q4f16.onnx_data');
assert.ok(fileEvents.some(e=>e.phase==='model-file'&&e.loadedBytes===4&&e.totalBytes===4),'actual model response consumption must report byte progress');
assert.equal(requests.filter(x=>x.endsWith('onnx_data')).length,1,'telemetry must not add metadata GETs or read a duplicate body');
assert.ok(events.some(e=>e.phase==='prefill'&&e.promptTokens===3));
assert.ok(events.some(e=>e.phase==='decoding'&&e.generatedTokens===1));
assert.ok(result.timings.modelLoadMs>=0);assert.ok(result.timings.prefillMs>=0);assert.ok(result.timings.decodeMs>=0);
assert.equal(result.loading.files.find(e=>e.file.endsWith('onnx_data')).loadedBytes,4);
await helper.dispose();
console.log('Actual fetch consumption, prefill and first-token telemetry pass');

for(const kind of ['unknown','incomplete','broken']){
 scenario=kind;events.length=0;
 const next=await createBrowserPromptHelper({modelUrl:'http://localhost/model',runtimeUrl,onProgress:e=>events.push(e)});
 try{
  if(kind==='unknown'){
   const r=await next.expand({prompt:'kettle'});const file=r.loading.files.find(e=>e.file.endsWith('onnx_data'));
   assert.equal(file.loadedBytes,4);assert.equal(file.totalBytes,null);assert.equal(file.status,'downloaded');
  }else{
   await assert.rejects(next.expand({prompt:'kettle'}),kind==='incomplete'?/Incomplete model file/:/disk read failed/);
   assert.ok(events.some(e=>e.phase==='model-file'&&e.status==='failed'));
   assert.ok(!events.some(e=>e.phase==='model-ready'),'failed transfer cannot claim model initialization');
  }
 }finally{await next.dispose();}
}
console.log('Unknown totals and failed/truncated body telemetry pass');
