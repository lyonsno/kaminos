// kaminos-test: node
// The rotation transformer shares its schema, config, bundle names and byte counts with the ordinary
// one, so these contracts check which transformer a run used rather than whether a file loaded.
import test from 'node:test';import assert from 'node:assert/strict';
import * as module from '../src/authoring-image-operation.mjs';
const SOURCE={repo:'black-forest-labs/FLUX.2-klein-4B',revision:'e7b7',subfolder:'transformer'};
const LORA={file:'rot8.safetensors',sha256:'72de',scale:1.15};
const PNG=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),c=>c.charCodeAt(0));
const reference={width:32,height:32,rgb:new Float32Array(32*32*3),provenance:{source:'/orb.png',sha256:'orb-digest'}};

function harness({manifests={},swapFails=0,rotateRoot='/klein-rotate-weights/dit-rotate',weightRoot='/klein-weights',cutout={}}={}){
 const served={[`${weightRoot}/dit`]:{source:SOURCE},'/klein-weights/dit-q3':{source:SOURCE},'/klein-rotate-weights/dit-rotate':{source:{...SOURCE,lora:LORA}},...manifests};
 const loads=[],swaps=[],swapOptions=[],used=[],delivered=[],isolated=[],read=[];let failures=swapFails;
 const session={registerRoute:async({routeId})=>({routeId,runtime:{},enqueue:({jobId,execute})=>({completion:execute({jobId}).then(output=>({status:'succeeded',output}),error=>({status:'failed',failure:{name:error.name,message:error.message}}))}),drain:async()=>{}}),unregisterRoute(){},close:async()=>{}};
 const service=module.createKleinAuthoringImageGeneration({
  context:()=>({sharedGpu:{device:{features:new Set(['shader-f16']),queue:{}}},prototype:{foregroundGpuContext(){}},host:{runForegroundFrame:run=>run()},handoff:{owner:()=>null,install(){},activate:async()=>{},release:async()=>{},has:()=>false}}),
  kit:async()=>({createWebGpuInferenceSession:async()=>session,createWebGpuForegroundService:()=>({beginRun:async()=>({withForeground:run=>run(),finish:async()=>{}})}),createWebGpuInferenceControl:()=>({close:async()=>{}})}),
  weights:async(model,transformer)=>{if(transformer!=='rotate')return weightRoot;if(rotateRoot instanceof Error)throw rotateRoot;return rotateRoot;},
  createPipeline:(_device,urls)=>{
   const pipeline={ditManifest:null,
    load:async()=>{loads.push(urls.transformerUrl);pipeline.ditManifest=served[urls.transformerUrl];},
    loadTransformer:async(url,_progress,options={})=>{swaps.push(url);swapOptions.push(options);if(failures-->0)throw Error('bundle download failed');pipeline.ditManifest=served[url];},
    generate:async request=>{used.push(pipeline.ditManifest.source.lora?'rotate':'standard');return{rgba:new Uint8ClampedArray(request.width*request.height*4),width:request.width,height:request.height,timings:{}};},
    destroy:async()=>{}};
   return pipeline;},
  encodePng:async()=>new Blob([PNG]),
  isolateReference:async input=>{isolated.push(input.source);if(cutout instanceof Error)throw cutout;
   return{original:{source:input.source,sha256:'orb-digest'},prepared:{source:'/orb-cutout.png',sha256:'cutout-digest'},route:'rembg-u2net-cpu',model:{name:'u2net',sha256:'u2',path:'/Users/someone/u2net.onnx'},...cutout};},
  prepareReference:async entry=>{read.push(entry.source);return{...reference,provenance:{source:entry.source,name:entry.name,sha256:entry.source==='/orb-cutout.png'?'cutout-digest':'orb-digest',alphaBackground:'white'}};},
  deliver:async(file,provenance)=>{delivered.push({file,provenance});return{source:`/saved/${file.name}`,name:file.name};}});
 return{service,loads,swaps,swapOptions,used,delivered,isolated,read};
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
test('an unknown transformer, a FLUX.3 turn and an unusable address are refused, not answered with ordinary weights',()=>{
 const config={klein:{mounted:true,weightsUrl:'/klein-weights'},flux3:{mounted:true,weightsUrl:'/flux3-weights'},kleinRotate:{mounted:true,weightsUrl:'/klein-rotate-weights'}};
 assert.throws(()=>module.authoringImageWeightRoot(config,'flux2','typo'),/transformer/i);
 assert.throws(()=>module.authoringImageWeightRoot(config,'flux3','rotate'),/FLUX\.2/);
 for(const weightsUrl of [7,{},' ',null])assert.throws(()=>module.authoringImageWeightRoot({...config,kleinRotate:{mounted:true,weightsUrl}},'flux2','rotate'),/unavailable/);
});

test('an empty adapter record passes as neither transformer',async()=>{
 for(const lora of [{},{sha256:''},{sha256:7},'rot8']){
  const turned=harness({manifests:{'/klein-rotate-weights/dit-rotate':{source:{...SOURCE,lora}}}});
  await assert.rejects(turned.service.run(turn),/not the rotation/i);assert.deepEqual(turned.used,[]);
  const ordinary=harness({manifests:{'/klein-weights/dit':{source:{...SOURCE,lora}}}});
  await assert.rejects(ordinary.service.run({prompt:'lantern',seed:1}),/adapted/i);assert.deepEqual(ordinary.used,[]);
 }
});

test('locally served weights are never copied to the browser cache, whichever package the rest came from',async()=>{
 const hosted='https://weights.test/klein',cached=[];
 const device={queue:{},limits:{}};
 for(const [base,transformerUrl] of [[hosted,`${hosted}/dit`],[hosted,'/klein-rotate-weights/dit-rotate'],['/klein-weights','/klein-weights/dit'],['/klein-weights','/klein-rotate-weights/dit-rotate']]){
  const pipeline=await module.createAuthoringImagePipeline(device,{textEncoderUrl:`${base}/te`,transformerUrl,vaeUrl:`${base}/vae`});
  cached.push([pipeline.cacheWeights,pipeline.cacheTransformer]);
 }
 assert.deepEqual(cached,[[true,true],[true,false],[false,false],[false,false]]);
 const h=harness({weightRoot:hosted});
 await h.service.run({prompt:'lantern',seed:1});await h.service.run(turn);await h.service.run({prompt:'lantern',seed:2});
 assert.deepEqual(h.swapOptions.map(o=>o.cacheWeights),[false,true]);
});

const orb={kind:'image',name:'orb.png',source:'/orb.png'};
test('a turn reads the object cut out of its background and still names the supplied image as its input',async()=>{
 const h=harness();await h.service.run({...turn,reference:orb});
 assert.deepEqual(h.isolated,['/orb.png']);assert.deepEqual(h.read,['/orb-cutout.png']);
 const {reference:used}=h.delivered[0].provenance;
 assert.equal(h.delivered[0].provenance.rotation.backgroundRemoved,true);
 assert.equal(used.source,'/orb.png');assert.equal(used.sha256,'orb-digest');
 assert.deepEqual(used.background,{removed:true,route:'rembg-u2net-cpu',source:'/orb-cutout.png',sha256:'cutout-digest',model:{name:'u2net',sha256:'u2'}});
});
test('a turn can use the picture as supplied, and an ordinary edit always does',async()=>{
 const h=harness();
 await h.service.run({...turn,reference:orb,removeBackground:false});await h.service.run({prompt:'make it blue',seed:3,reference:orb});
 assert.deepEqual(h.isolated,[]);assert.deepEqual(h.read,['/orb.png','/orb.png']);
 assert.deepEqual(h.delivered[0].provenance.reference.background,{removed:false});assert.equal(h.delivered[0].provenance.rotation.backgroundRemoved,false);
 assert.equal('background' in h.delivered[1].provenance.reference,false);
});
test('a failed background removal stops the turn instead of using the picture as supplied',async()=>{
 const h=harness({cutout:Error('no foreground found')});
 await assert.rejects(h.service.run({...turn,reference:orb}),/background.*no foreground found/i);
 assert.deepEqual(h.read,[]);assert.deepEqual(h.loads,[]);
 await h.service.run({prompt:'lantern',seed:1});await assert.rejects(h.service.run({...turn,reference:orb}),/no foreground found/);
 await h.service.run({prompt:'make it blue',seed:2,reference:orb});
 assert.deepEqual(h.swaps,[],'the loaded ordinary transformer stays in place');assert.deepEqual(h.used,['standard','standard']);
});
test('background removal is on or off, never guessed from another value',async()=>{
 const h=harness();
 for(const removeBackground of [null,0,'','false','true'])await assert.rejects(h.service.run({...turn,reference:orb,removeBackground}),/removeBackground/);
 assert.deepEqual(h.isolated,[]);assert.deepEqual(h.read,[]);assert.deepEqual(h.loads,[]);
});
test('a cut-out whose bytes are not the ones reported is refused',async()=>{
 const h=harness({cutout:{prepared:{source:'/orb-cutout.png',sha256:'another-digest'}}});
 await assert.rejects(h.service.run({...turn,reference:orb}),/cut-out/i);assert.deepEqual(h.used,[]);
});
test('a withheld image is not sent for background removal',async()=>{
 const h=harness();
 await assert.rejects(h.service.run({...turn,reference:{...orb,visibility:{status:'withheld'}}}),/available source image/);
 assert.deepEqual(h.isolated,[]);
});
