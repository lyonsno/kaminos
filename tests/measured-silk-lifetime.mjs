// kaminos-test: node
import {homedir} from 'node:os';import {join} from 'node:path';
import assert from 'node:assert/strict';import test from 'node:test';import {readFile,access} from 'node:fs/promises';
import experiment from '../experiments/measured-silk.experiment.mjs';
test('comparison swaps real materials, retains camera, validates before mutation, and releases its host state',async t=>{
 const fixture=JSON.parse(await readFile(new URL('./fixtures/rgl/sari-author.json',import.meta.url))),file=process.env.RGL_SILK_SOURCE??join(homedir(),'.local/state/kaminos/assets/images/inbox/artful-measured-silk-1117/sari.bsdf');
 try{await access(file);}catch{t.skip('External measured source unavailable');return;}
 const bytes=await readFile(file),priorFetch=globalThis.fetch,priorStudio=globalThis.kaminosArrivalLighting;
 let gi={mode:'combined'},reflection={enabled:true},studio=true,frame,disposed=0,dirty=0,view={},objects=[];
 globalThis.fetch=async()=>new Response(bytes);globalThis.kaminosArrivalLighting={read:()=>({studioLightsEnabled:studio}),setStudioLights:v=>studio=v};
 const session={attach:async root=>{objects.push(root);return {id:'object'+objects.length,root};},setView:v=>view=structuredClone(v),readView:()=>structuredClone(view),redraw:()=>dirty++,onFrame:f=>{frame=f;return()=>frame=null;},dispose:async()=>disposed++};
 const host={scene:{renderer:()=>({backend:{isWebGPUBackend:true}}),open:async()=>session},rendering:{readGI:()=>gi,gi:v=>gi=v,readReflections:()=>reflection,reflections:v=>reflection=v}};
 let instance;
 try{
  instance=await experiment.create({host,inputs:{source:{url:'fixture:measured',sha256:fixture.sourceSha256}},record:()=>{},updateInputs:()=>{}});
  assert.equal(gi.mode,'gtao');assert.equal(reflection.enabled,false);assert.equal(studio,false);
  const savedView=instance.read().view;const root=objects[0],source=root.children[0],pbr=root.children[1];
  instance.operations.setSettings({mode:'source',angle:60});assert.equal(pbr.visible,false);assert.equal(source.visible,true);assert.deepEqual(instance.read().view,savedView);
  const version=pbr.material.version;instance.operations.setSettings({mode:'pbr',pbr:{clearcoat:.6}});assert.equal(source.visible,false);assert.equal(pbr.material.clearcoat,.6);assert.ok(pbr.material.version>version);
  assert.throws(()=>instance.operations.setSettings({angle:NaN}));assert.equal(instance.read().effective.angle,60);
  instance.operations.setSettings({playing:true});const az=instance.read().effective.lightAzimuth;frame({deltaSeconds:.5});assert.equal(instance.read().effective.lightAzimuth,az+9);assert.ok(dirty>0);
  await instance.dispose();await instance.dispose();assert.equal(disposed,1);assert.equal(frame,null);assert.deepEqual(gi,{mode:'combined'});assert.equal(reflection.enabled,true);assert.equal(studio,true);
 }finally{await instance?.dispose();globalThis.fetch=priorFetch;globalThis.kaminosArrivalLighting=priorStudio;}
});
