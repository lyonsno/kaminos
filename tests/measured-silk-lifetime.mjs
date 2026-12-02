// kaminos-test: node
import {homedir} from 'node:os';import {join} from 'node:path';
import assert from 'node:assert/strict';import test from 'node:test';import {readFile,access} from 'node:fs/promises';
import {Scene,SpotLight,Box3} from '../lib/three.webgpu.js';
import experiment from '../experiments/measured-silk.experiment.mjs';
test('comparison swaps real materials, retains camera, validates before mutation, and releases its host state',async t=>{
 const fixture=JSON.parse(await readFile(new URL('./fixtures/rgl/sari-author.json',import.meta.url))),file=process.env.RGL_SILK_SOURCE??join(homedir(),'.local/state/kaminos/assets/images/inbox/artful-measured-silk-1117/sari.bsdf');
 try{await access(file);}catch{t.skip('External measured source unavailable');return;}
 const bytes=await readFile(file),priorFetch=globalThis.fetch,priorStudio=globalThis.kaminosArrivalLighting;
 const scene=new Scene(),extraLight=new SpotLight(0xff0000,5);scene.add(extraLight);
 let displayLoans=0;
 let gi={mode:'combined'},reflection={enabled:true},studio=true,frame,disposed=0,dirty=0,view={},objects=[];
 globalThis.fetch=async()=>new Response(bytes);globalThis.kaminosArrivalLighting={read:()=>({studioLightsEnabled:studio}),setStudioLights:v=>studio=v};
 const session={attach:async root=>{objects.push(root);scene.add(root);return {id:'object'+objects.length,root};},setView:v=>view=structuredClone(v),readView:()=>structuredClone(view),redraw:()=>dirty++,onFrame:f=>{frame=f;return()=>frame=null;},dispose:async()=>{disposed++;for(const root of objects)scene.remove(root);}};
 const host={scene:{renderer:()=>({backend:{isWebGPUBackend:true}}),ground:()=>({height:2}),open:async()=>session},rendering:{borrowLinearDisplay:()=>{displayLoans++;return ()=>{displayLoans--;};},readGI:()=>gi,gi:v=>gi=v,readReflections:()=>reflection,reflections:v=>reflection=v}};
 let instance;
 try{
  instance=await experiment.create({host,inputs:{source:{url:'fixture:measured',sha256:fixture.sourceSha256}},record:()=>{},updateInputs:()=>{}});
  assert.equal(gi.mode,'gtao');assert.equal(reflection.enabled,false);assert.equal(studio,false);
  const savedView=instance.read().view;const root=objects[0],source=root.children[0],pbr=root.children[1];
  const declaredLight=objects[1].children.find(x=>x.isDirectionalLight);
  assert.ok(source.material.lightsNode,'measured material must bind only the fixture light');assert.ok(pbr.material.lightsNode,'PBR material must bind only the fixture light');
  assert.equal(source.material.lightsNode.getLights().length,1);assert.equal(source.material.lightsNode.getLights()[0]===declaredLight,true);assert.equal(pbr.material.lightsNode.getLights()[0]===declaredLight,true);
  assert.equal(extraLight.visible,true);assert.equal(extraLight.intensity,5);assert.equal(extraLight.color.getHexString(),'ff0000');
  assert.ok(new Box3().setFromObject(root).min.y>2,'the entire carrier must sit above the borrowed floor');
  instance.operations.setSettings({mode:'source',angle:60});assert.equal(pbr.visible,false);assert.equal(source.visible,true);assert.deepEqual(instance.read().view,savedView);
  const version=pbr.material.version;instance.operations.setSettings({mode:'pbr',pbr:{clearcoat:.6}});assert.equal(source.visible,false);assert.equal(pbr.material.clearcoat,.6);assert.ok(pbr.material.version>version);
  assert.throws(()=>instance.operations.setSettings({angle:NaN}));assert.equal(instance.read().effective.angle,60);
  instance.operations.setSettings({playing:true});const az=instance.read().effective.lightAzimuth;frame({deltaSeconds:.5});assert.equal(instance.read().effective.lightAzimuth,az+9);assert.ok(dirty>0);
  instance.operations.setSettings({lighting:'room',carrier:'sphere',spherePole:'gallery',angle:-90});
  const room=instance.read();
  assert.equal(displayLoans,1);
  assert.equal(room.lighting.type,'fitted room');
  assert.equal(room.lighting.fixtureLightIds.length,24);
  assert.equal(room.lighting.measuredEvaluation,'per-vertex angular response');
  assert.equal(pbr.material.lightsNode.getLights().length,24);
  assert.ok(source.quaternion.angleTo(pbr.quaternion)<1e-6);
  assert.ok(Math.abs(source.quaternion.x)>.25);
  assert.equal(source.material.isMeshBasicNodeMaterial,true);
  assert.equal(room.effective.playing,false);
  assert.throws(()=>instance.operations.setSettings({mode:'learned'}),/checkpoint required/i);
  assert.equal(instance.read().effective.mode,'pbr');
  const before=room.effective.lightAzimuth;
  frame({deltaSeconds:.5});assert.equal(instance.read().effective.lightAzimuth,before);
  assert.throws(()=>instance.operations.setSettings({lighting:'bogus'}));
  instance.operations.setSettings({lighting:'single',spherePole:'upright'});
  assert.equal(source.material.lightsNode.getLights()[0],declaredLight);
  assert.equal(source.material.toneMapped,true);
  assert.equal(source.quaternion.w,1);assert.equal(displayLoans,0);
  await instance.dispose();await instance.dispose();assert.equal(disposed,1);assert.equal(frame,null);assert.deepEqual(gi,{mode:'combined'});assert.equal(reflection.enabled,true);assert.equal(studio,true);assert.deepEqual(scene.children,[extraLight]);
  const attach=session.attach;session.attach=async root=>{if(root.name==='White comparison light')throw Error('fixture attachment failed');return attach(root);};
  await assert.rejects(()=>experiment.create({host,inputs:{source:{url:'fixture:measured',sha256:fixture.sourceSha256}},record:()=>{},updateInputs:()=>{}}),/fixture attachment failed/);
  assert.equal(disposed,2);assert.deepEqual(scene.children,[extraLight]);assert.equal(extraLight.visible,true);assert.equal(studio,true);assert.deepEqual(gi,{mode:'combined'});assert.equal(reflection.enabled,true);

 }finally{await instance?.dispose();globalThis.fetch=priorFetch;globalThis.kaminosArrivalLighting=priorStudio;}
});
