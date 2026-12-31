// kaminos-test: node
// The rotation transformer shares its schema, config, bundle names and byte counts with the ordinary
// one, so these contracts check which transformer a run used rather than whether a file loaded.
import test from 'node:test';import assert from 'node:assert/strict';
import * as module from '../src/authoring-image-operation.mjs';
const SOURCE={repo:'black-forest-labs/FLUX.2-klein-4B',revision:'e7b7',subfolder:'transformer'};
const LORA={file:'rot8.safetensors',sha256:'72de',scale:1.15};
const PNG=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),c=>c.charCodeAt(0));
const reference={width:32,height:32,rgb:new Float32Array(32*32*3),provenance:{source:'/orb.png',sha256:'orb-digest'}};

function harness({manifests={},swapFails=0,rotateRoot='/klein-rotate-weights/dit-rotate'}={}){
 const served={'/klein-weights/dit':{source:SOURCE},'/klein-weights/dit-q3':{source:SOURCE},'/klein-rotate-weights/dit-rotate':{source:{...SOURCE,lora:LORA}},...manifests};
 const loads=[],swaps=[],used=[],delivered=[];let failures=swapFails;
 const session={registerRoute:async({routeId})=>({routeId,runtime:{},enqueue:({jobId,execute})=>({completion:execute({jobId}).then(output=>({status:'succeeded',output}),error=>({status:'failed',failure:{name:error.name,message:error.message}}))}),drain:async()=>{}}),unregisterRoute(){},close:async()=>{}};
 const service=module.createKleinAuthoringImageGeneration({
  context:()=>({sharedGpu:{device:{features:new Set(['shader-f16']),queue:{}}},prototype:{foregroundGpuContext(){}},host:{runForegroundFrame:run=>run()},handoff:{owner:()=>null,install(){},activate:async()=>{},release:async()=>{},has:()=>false}}),
  kit:async()=>({createWebGpuInferenceSession:async()=>session,createWebGpuForegroundService:()=>({beginRun:async()=>({withForeground:run=>run(),finish:async()=>{}})}),createWebGpuInferenceControl:()=>({close:async()=>{}})}),
  weights:async(model,transformer)=>{if(transformer!=='rotate')return '/klein-weights';if(rotateRoot instanceof Error)throw rotateRoot;return rotateRoot;},
  createPipeline:(_device,urls)=>{
   const pipeline={ditManifest:null,
    load:async()=>{loads.push(urls.transformerUrl);pipeline.ditManifest=served[urls.transformerUrl];},
    loadTransformer:async url=>{swaps.push(url);if(failures-->0)throw Error('bundle download failed');pipeline.ditManifest=served[url];},
    generate:async request=>{used.push(pipeline.ditManifest.source.lora?'rotate':'standard');return{rgba:new Uint8ClampedArray(request.width*request.height*4),width:request.width,height:request.height,timings:{}};},
    destroy:async()=>{}};
   return pipeline;},
  encodePng:async()=>new Blob([PNG]),
  deliver:async(file,provenance)=>{delivered.push({file,provenance});return{source:`/saved/${file.name}`,name:file.name};}});
 return{service,loads,swaps,used,delivered};
}
const turn={prompt:'turn the orb',seed:1,transformer:'rotate',reference};

test('a turn runs on the rotation transformer and the next ordinary edit runs on the ordinary one',async()=>{
 const h=harness();
 await h.service.run({prompt:'lantern',seed:1});await h.service.run(turn);await h.service.run({...turn,seed:2});
 await h.service.run({prompt:'make it blue',seed:3,reference});
 assert.deepEqual(h.used,['standard','rotate','rotate','standard']);
 assert.deepEqual(h.loads,['/klein-weights/dit'],'the text encoder and decoder load once');
 assert.deepEqual(h.swaps,['/klein-rotate-weights/dit-rotate','/klein-weights/dit']);
 const [,rotated,,ordinary]=h.delivered.map(item=>item.provenance);
 assert.equal(rotated.transformer,'/klein-rotate-weights/dit-rotate');assert.deepEqual(rotated.source.lora,LORA);
 assert.equal(ordinary.transformer,'/klein-weights/dit');assert.equal(ordinary.source.lora,undefined);
 assert.equal('rotation' in ordinary,false,'an ordinary image does not claim turned views');
});

test('a turn as the first run loads the rotation transformer directly beside the ordinary encoder and decoder',async()=>{
 const h=harness();await h.service.run(turn);
 assert.deepEqual(h.loads,['/klein-rotate-weights/dit-rotate']);assert.deepEqual(h.swaps,[]);assert.deepEqual(h.used,['rotate']);
});

test('the saved grid names each requested facing and its pixels, and keeps the input identity',async()=>{
 const h=harness();await h.service.run({...turn,size:1024});
 const {provenance,file}=h.delivered[0];
 assert.deepEqual(provenance.rotation.views,[
  {facing:'front-right',x:0,y:0,width:512,height:512},{facing:'right',x:512,y:0,width:512,height:512},
  {facing:'back-right',x:0,y:512,width:512,height:512},{facing:'back',x:512,y:512,width:512,height:512}]);
 assert.equal(provenance.reference.sha256,'orb-digest');
 assert.deepEqual(module.readPngProvenance(new Uint8Array(await file.arrayBuffer())).rotation,provenance.rotation);
 assert.match(file.name,/^klein-turn-/);
});

test('ordinary weights served at the rotation address are refused before an image is made',async()=>{
 const h=harness({manifests:{'/klein-rotate-weights/dit-rotate':{source:SOURCE}}});
 await assert.rejects(h.service.run(turn),/rotation/i);assert.deepEqual(h.used,[]);
 await h.service.run({prompt:'lantern',seed:1});assert.deepEqual(h.used,['standard'],'the refused transformer is replaced');
});

test('rotation weights served at the ordinary address are refused before an image is made',async()=>{
 const h=harness({manifests:{'/klein-weights/dit':{source:{...SOURCE,lora:LORA}}}});
 await assert.rejects(h.service.run({prompt:'lantern',seed:1}),/adapted/i);assert.deepEqual(h.used,[]);
});

test('a failed swap to rotation reloads the ordinary transformer for the next edit',async()=>{
 const h=harness({swapFails:1});
 await h.service.run({prompt:'lantern',seed:1});
 await assert.rejects(h.service.run(turn),/bundle download failed/);
 await h.service.run({prompt:'lantern',seed:2});
 assert.deepEqual(h.used,['standard','standard']);assert.equal(h.swaps.at(-1),'/klein-weights/dit');
});

test('missing rotation weights leave the loaded ordinary transformer in place',async()=>{
 const h=harness({rotateRoot:Error('Voidless Rotate is not installed')});
 await h.service.run({prompt:'lantern',seed:1});
 await assert.rejects(h.service.run(turn),/not installed/);
 await h.service.run({prompt:'lantern',seed:2});
 assert.deepEqual(h.swaps,[]);assert.deepEqual(h.used,['standard','standard']);
});

test('a turn needs a reference, FLUX.2, full weights and a square grid',async()=>{
 const h=harness();
 await assert.rejects(h.service.run({...turn,reference:null}),/reference/i);
 await assert.rejects(h.service.run({...turn,model:'flux3'}),/FLUX\.2/);
 await assert.rejects(h.service.run({...turn,level:'3-bit'}),/4-bit/);
 await assert.rejects(h.service.run({...turn,aspect:'landscape'}),/square/i);
 await assert.rejects(h.service.run({...turn,transformer:'typo'}),/transformer/i);
 assert.deepEqual(h.loads,[]);
});

test('the rotation address comes from the installed package and never falls back to the ordinary weights',()=>{
 const config={klein:{mounted:true,weightsUrl:'/klein-weights'},kleinRotate:{mounted:true,weightsUrl:'/klein-rotate-weights'}};
 assert.equal(module.authoringImageWeightRoot(config,'flux2','rotate'),'/klein-rotate-weights/dit-rotate');
 assert.throws(()=>module.authoringImageWeightRoot({klein:config.klein,modelAvailability:{kleinRotate:{reason:'Register an existing package'}}},'flux2','rotate'),/Register an existing package/);
});
