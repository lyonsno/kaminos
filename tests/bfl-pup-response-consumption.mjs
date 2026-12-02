// kaminos-test: node
// A real HTTP redirect exercises fetch Response metadata through the production
// adapter. Runtime stubs consume bytes; this is not a model-numerics test.
import assert from 'node:assert/strict';
import http from 'node:http';
import {createBrowserPromptHelper,BFL_SOURCE_REVISION} from '../models/bfl-pup/browser-backend.mjs';
const server=http.createServer((req,res)=>{
 if(req.url.endsWith('provenance.json')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'complete',source:'/snapshot/'+BFL_SOURCE_REVISION}));}
 else if(req.url.endsWith('system_prompts.json'))res.end(JSON.stringify({t2i:'scene',i2i:'edit'}));
 else if(req.url.endsWith('chat_template.jinja'))res.end('template');
 else if(req.url.endsWith('/redirect')){res.writeHead(302,{Location:'/model/onnx/data'});res.end();}
 else {res.writeHead(200,{'Content-Length':'4'});res.write(Buffer.from([1,2]));res.end(Buffer.from([3,4]));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
globalThis.location={href:origin+'/index.html',origin};globalThis.responseProbe={origin};
const runtime=`
export const env={fetch:(...args)=>globalThis.fetch(...args)};
export const AutoProcessor={from_pretrained:async()=>Object.assign(async()=>({input_ids:{dims:[1,1],dispose(){}}}),{apply_chat_template:()=>"prompt",tokenizer:{decode:()=>"Copper kettle"}})};
export class LogitsProcessor{};export class InterruptableStoppingCriteria{interrupt(){}};export class TextStreamer{};
export const Qwen3_5ForConditionalGeneration={from_pretrained:async()=>{
 const response=await env.fetch(globalThis.responseProbe.origin+'/model/onnx/redirect');
 globalThis.responseProbe.metadata={redirected:response.redirected,url:response.url,type:response.type};
 globalThis.responseProbe.bytes=Array.from(new Uint8Array(await response.arrayBuffer()));
 try{await response.arrayBuffer();}catch(e){globalThis.responseProbe.secondRead=e.name;}
 return {_get_text_only_rope_index(){return [{},{data:new BigInt64Array(1)}];},sessions:{decoder_model_merged:{config:{device:'webgpu'}}},generate:async()=>({sequences:{tolist:()=>[[1n,12n,248046n]],dispose(){}}}),dispose:async()=>{}};
}};`;
let helper;
try{
 helper=await createBrowserPromptHelper({modelUrl:origin+'/model',runtimeUrl:'data:text/javascript;base64,'+Buffer.from(runtime).toString('base64')});
 await helper.expand({prompt:'kettle'});
 assert.equal(responseProbe.metadata.redirected,true,'byte telemetry must preserve the effective HTTP redirect metadata');
 assert.equal(responseProbe.metadata.url,origin+'/model/onnx/data');
 assert.deepEqual(responseProbe.bytes,[1,2,3,4]);
 assert.equal(responseProbe.secondRead,'TypeError','the fetch body remains single-use');
}finally{await helper?.dispose();await new Promise(resolve=>server.close(resolve));}
console.log('Observed HTTP response metadata and single-use body contract pass');
