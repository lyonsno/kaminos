// kaminos-test: node
import assert from 'node:assert/strict';
import {readNeuralAppearanceBundle,loadNeuralAppearanceBundle} from '../neural-appearance-bundle.mjs';
const layer=(i,o)=>({num_inputs:i,num_outputs:o,weights:Array(i*o).fill(0),biases:Array(o).fill(0)});
const source={latents:{num_channels:8},decoder:{hidden_layers:[16,16],hidden_activations:'SmeLU',output_activation:{type:'ScaledSigmoid',scale:1e5},half_diff_parameterization:'StableRusinkiewicz',num_shading_frames:2,direction_inputs:'WhWdZiZo',_params:{rotation:{rotation_decoder:{mlp_layers:[layer(8,12)]}},network:{mlp_layers:[layer(24,16),layer(16,16),layer(16,3)]}}},kaminos:{schema:'kaminos.neural-appearance.bundle.v1',response:'projected-bsdf',filtering:'nearest-authored-texel-mip',levels:[{width:2,height:2,url:'latents.f32',sha256:'a'.repeat(64)}],provenance:{kind:'portability-fixture'}}};
const bundle=readNeuralAppearanceBundle(source);
assert.equal(bundle.decoder.mac.shared+bundle.decoder.mac.directional,784);
assert.equal(bundle.levels[0].byteLength,2*2*8*4);
assert.equal(bundle.response,'projected-bsdf');
assert.throws(()=>readNeuralAppearanceBundle({...source,kaminos:undefined}),/spatial bundle/);
for(const field of ['response','filtering']){const bad=structuredClone(source);bad.kaminos[field]='unknown';assert.throws(()=>readNeuralAppearanceBundle(bad),new RegExp(field));}
const bad=structuredClone(source);bad.kaminos.levels[0].sha256='';assert.throws(()=>readNeuralAppearanceBundle(bad),/SHA256/);
const dimensions=structuredClone(source);dimensions.kaminos.levels[0].width=1.5;assert.throws(()=>readNeuralAppearanceBundle(dimensions),/dimension/);
const future=structuredClone(source);future.kaminos.additionalMetadata={optional:true};assert.equal(readNeuralAppearanceBundle(future).levels.length,1);
console.log('Neural appearance: exact response/filtering, decoder identity and spatial payload validation passed');
const hash=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
const payload=new Float32Array(32).fill(.125),valid=structuredClone(source);valid.kaminos.levels[0].sha256=await hash(payload);
const bytes=new TextEncoder().encode(JSON.stringify(valid)),sha256=await hash(bytes);
let requests=[];const fetcher=async url=>{requests.push(String(url));return new Response(String(url).endsWith('model.json')?bytes:payload);};
const loaded=await loadNeuralAppearanceBundle('http://localhost/models/model.json',{sha256,fetcher});assert.equal(loaded.levels[0].data[31],.125);assert.deepEqual(requests,['http://localhost/models/model.json','http://localhost/models/latents.f32']);
await assert.rejects(loadNeuralAppearanceBundle('http://localhost/models/model.json',{sha256:'b'.repeat(64),fetcher}),/checkpoint digest/);
await assert.rejects(loadNeuralAppearanceBundle('http://localhost/models/model.json',{sha256,fetcher:async url=>new Response(String(url).endsWith('model.json')?bytes:new Float32Array(31))}),/byte count/);
await assert.rejects(loadNeuralAppearanceBundle('http://localhost/models/model.json',{sha256,fetcher:async url=>new Response(String(url).endsWith('model.json')?bytes:new Float32Array(32).fill(.25))}),/payload digest/);
console.log('Neural appearance: exact spatial bytes, digest failures and relative payload loading passed');
requests=[];await loadNeuralAppearanceBundle('http://localhost/api/read?root=image-inbox&path=family%2Fmodel.json',{sha256,fetcher:async url=>{requests.push(String(url));return new Response(String(url).includes('model.json')?bytes:payload);}});
assert.equal(requests[1],'http://localhost/api/read?root=image-inbox&path=family%2Flatents.f32','companion payload must retain the observed mounted-root read route');
const wet=structuredClone(valid),guide=new Float32Array(16).fill(.05);
for(let i=2;i<guide.length;i+=4)guide[i]=.3;
wet.kaminos.specularGuide={schema:'kaminos.specular-guide.v1',levels:[{url:'guide.f32',sha256:await hash(guide)}],flat:[[0,0,1,.005]]};
async function loadWet(g=guide){
 const json=new TextEncoder().encode(JSON.stringify(wet));
 return loadNeuralAppearanceBundle('/api/read?root=image-inbox&path=wet%2Fmodel.json',{sha256:await hash(json),fetcher:async url=>new Response(String(url).endsWith('model.json')?json:String(url).endsWith('wet%2Fguide.f32')?g:payload)});
}
assert.equal(loaded.specularGuide,undefined);
await assert.rejects(loadWet(new Float32Array(15)),/byte count/);
await assert.rejects(loadWet(new Float32Array(16)),/digest/);
const fitted=await loadWet();
assert.deepEqual(fitted.specularGuide.levels[0].data,guide);
for(const change of [{schema:'unknown'},{levels:[]},{levels:[{url:'a'}]},{flat:[[1,0,1,.02]]},{flat:[[0,0,1.3,.02]]},{flat:[]}])
 assert.throws(()=>readNeuralAppearanceBundle({...wet,kaminos:{...wet.kaminos,specularGuide:{...wet.kaminos.specularGuide,...change}}}),/guide/i);
for(const v of [NaN,-1,.25]){
 guide[3]=v;wet.kaminos.specularGuide.levels[0].sha256=await hash(guide);
 await assert.rejects(loadWet(),/guide/i);
}
const {createNeuralAppearanceMaterial}=await import('../neural-appearance-material.mjs');
const a=createNeuralAppearanceMaterial(fitted),b=createNeuralAppearanceMaterial(loaded);
assert.ok(a.material.normalNode,'fitted guide must supply a reflection normal');
assert.equal(b.material.normalNode,null);
assert.equal(a.material.userData.neuralAppearance.specularGuide,'fitted');
a.dispose();b.dispose();

// Height is a separate first-hit field in units of one tile. A malformed
// height bundle must never silently become the old static frontal guide.
guide[3]=.05;
const depth=new Float32Array([0,.125,.25,.5]);
const hg=wet.kaminos.specularGuide;
hg.levels[0].sha256=await hash(guide);
hg.mode='height';
hg.depth={url:'depth.f32',sha256:await hash(depth),encoding:'reference-minus-hit-in-tiles-f32le'};
async function loadHeight(data=depth){
 const json=new TextEncoder().encode(JSON.stringify(wet));
 return loadNeuralAppearanceBundle('/api/read?root=image-inbox&path=wet%2Fmodel.json',{sha256:await hash(json),fetcher:async url=>{
  const path=new URL(url,'http://localhost').searchParams.get('path');
  return new Response({'wet/model.json':json,'wet/guide.f32':guide,'wet/depth.f32':data,'wet/latents.f32':payload}[path]??null);
 }});
}
const raised=await loadHeight();
assert.deepEqual(raised.specularGuide.depth.data,depth);
assert.equal(raised.specularGuide.mode,'height');
const c=createNeuralAppearanceMaterial(raised);
assert.equal(c.material.userData.neuralAppearance.specularGuide,'height');
c.dispose();
for(const change of [{depth:undefined},{depth:{...hg.depth,encoding:'world'}},{depth:{...hg.depth,sha256:'bad'}},{mode:'fitted'}])
 assert.throws(()=>readNeuralAppearanceBundle({...wet,kaminos:{...wet.kaminos,specularGuide:{...hg,...change}}}),/depth/i);
await assert.rejects(loadHeight(depth.slice(1)),/byte count/);
await assert.rejects(loadHeight(new Float32Array(4)),/digest/);
for(const invalid of [-.01,Infinity]){
 const badDepth=new Float32Array([0,invalid,0,0]);hg.depth.sha256=await hash(badDepth);
 await assert.rejects(loadHeight(badDepth),/depth/i);
}
