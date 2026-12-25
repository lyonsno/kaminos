// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three';
import {createWalkingCreature,prepareWalkingSetup} from '../experiments/creature-motion/walking.experiment.mjs';
import {sessionMotions,motionDigest} from '../experiments/creature-motion/motion-collection.mjs';
import {Element, controlDocument} from './helpers/control-document.mjs';

class AssignmentElement extends Element {
 replaceChildren(...children) {
  this.children = children;
 }
 click() {
  this.fire('click');
 }
}

const document = controlDocument();
document.createElement = () => new AssignmentElement(document);
const I=[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],bones=[{name:'pelvis',parent:null,restMatrix:I,tail:[0,1,0]}];
const base={status:'completed',route:'unimate.text-to-motion.webgpu-local.v0',textEncoder:'browser T5',cooperative:true,controllerNorm:'valid-joints',assetCondSha256:'d'.repeat(64),frames:3,joints:1,skeleton:{fps:30,jointNames:['pelvis'],parents:[-1]},positions:[0,.2,0,0,.2,1,0,.2,2],localRotations:[1,0,0,0,1,0,0,0,1,0,0,0]};
async function fixture({samePrompt=false,plain=false}={}){
 const rows=await Promise.all(['initial','A','B'].map((prompt,i)=>sessionMotions.add({...base,prompt:samePrompt?'A cat walks forward.':prompt,seed:12+i})));
 const choices=rows.map(r=>({id:r.id,label:r.motion.prompt,motion:r.motion.prompt+'.json',motion_sha256:r.id,motion_data:r.text}));
 // Loading pretty-printed JSON pins the file bytes. The workspace computes a
 // separate content ID from the decoded motion.
 if(samePrompt){
  choices[0].motion_data=JSON.stringify(rows[0].motion,null,2);
  choices[0].motion_sha256=await motionDigest(choices[0].motion_data);
  choices[0].id='initial';
  choices[0].seed=12;
  choices.splice(1);
 }
 const scene=new THREE.Scene(),session={attach:async root=>{scene.add(root);return {id:'creature',root};},onFrame:()=>()=>{},redraw(){},setView(){},readView:()=>({}),dispose(){scene.clear();}};
 let held=null,release=null,save;
 const loadSources=async request=>{
  const row=rows.find(r=>r.id===request.motion_sha256)
   ??(request.motion_sha256===choices[0].motion_sha256?rows[0]:sessionMotions.get(request.motion_sha256));if(held!==null&&row.motion.prompt===held)await new Promise(resolve=>{release=resolve;});
  return {manifest:{bones,channels:['fixed','pelvis'],vertices:3,triangles:1},rest:new Float32Array([0,0,0,1,0,0,0,1,0]),triangles:new Uint32Array([0,1,2]),weights:new Float32Array([0,1,0,1,0,1]),frame:{canonicalWorldToSourceNormalized:I,bones},motion:row.motion,source:{motionSha256:request.motion_sha256,frameSha256:'b'.repeat(64),caseSha256:'c'.repeat(64)}};
 };
 const entry=await createWalkingCreature({host:{controls:{document},scene:{open:async()=>session}},inputs:{motion_generation:plain?undefined:{},motion:choices[0].motion,motion_data:choices[0].motion_data,motion_sha256:choices[0].motion_sha256,motions:samePrompt?[]:choices,blend_frames:0}},{publishInspector:false,mountProperties:options=>{save=options.save;return {properties:document.createElement(),update(){},dispose(){}};},loadSources});
 entry.mount({root:document.createElement(),invoke:(name,input)=>entry.operations[name](input)});
 return {entry,rows,loadSources,hold(prompt){held=prompt;},release(){release();},async saved(){let blob;const original=URL.createObjectURL;URL.createObjectURL=value=>{blob=value;return 'blob:test';};try{save(entry.read().recipe);return JSON.parse(await blob.text());}finally{URL.createObjectURL=original;}}};
}
test('superseded assignment cannot change winner, playback or saved clip',async()=>{
 const f=await fixture();try{f.hold('A');const older=f.entry.operations.assignMotion({id:f.rows[1].id});await f.entry.operations.assignMotion({id:f.rows[2].id});f.entry.operations.seek({frame:1});f.release();const result=await older;
 assert.equal(result.status,'superseded');assert.equal(f.entry.read().source.motionSha256,f.rows[2].id);assert.equal(f.entry.read().assignedMotion.sha256,f.rows[2].id);assert.equal(f.entry.read().playback.frame,1);assert.equal((await f.saved()).motion_sha256,f.rows[2].id);
 }finally{await f.entry.dispose();}
});
test('ordinary motion selector assigns; workspace preview preserves that saved choice',async()=>{
 const f=await fixture();try{await f.entry.operations.motion({id:f.rows[1].id});assert.equal((await f.saved()).motion_sha256,f.rows[1].id);await f.entry.operations.previewMotion({id:f.rows[2].id});assert.equal(f.entry.read().source.motionSha256,f.rows[2].id);const durable=f.entry.operations.saveSetup();
 assert.deepEqual(JSON.parse(JSON.stringify(durable)),await f.saved());
 assert.equal(durable.motion_sha256,f.rows[1].id);
 assert.equal(durable.motion_data,f.rows[1].text);
 assert.equal(durable.motions.find(c=>c.id===f.rows[2].id).motion_data,f.rows[2].text);
 await f.entry.operations.restoreMotion();assert.equal(f.entry.read().source.motionSha256,f.rows[1].id);
 }finally{await f.entry.dispose();}
});

test('a returned opening take uses its retained source and remains distinguishable from a second seed',async()=>{
 const f=await fixture({samePrompt:true});
 try{
  await f.entry.operations.assignMotion({id:f.rows[1].id});
  await f.entry.operations.previewMotion({id:f.rows[0].id});
  const setup=f.entry.operations.saveSetup();
  assert.equal(setup.motions.length,2,'One original clip must not appear twice under different file encodings');
  assert.equal(f.entry.read().motion.id,'initial');
  assert.equal(setup.motion_sha256,f.rows[1].id);
  assert.match(setup.motions[0].label,/seed 12/);
  assert.match(setup.motions[1].label,/seed 13/);
 }finally{await f.entry.dispose();}
});

test('embedded walks retain the active sample and every session choice without generation controls',async()=>{
 const f=await fixture({plain:true});
 try{
  f.entry.operations.seek({frame:1});
  const recipe=f.entry.operations.saveSetup();
  assert.equal(recipe.sample,1);
  assert.equal(recipe.motion_data,f.rows[0].text);
  assert.deepEqual(recipe.motions.map(c=>c.motion_data),f.rows.map(r=>r.text));
 }finally{await f.entry.dispose();}
});

test('preview does not overwrite the assigned walk or its ongoing or held journey',async()=>{
 const f=await fixture();
 try{
  await f.entry.operations.assignMotion({id:f.rows[1].id});
  await f.entry.operations.action({kind:'wander'});
  f.entry.operations.pause();f.entry.operations.advance({seconds:.015});
  const original=f.entry.read().recipe.wander.motion;
  f.entry.operations.action({kind:'preview'});
  await f.entry.operations.previewMotion({id:f.rows[2].id});
  f.entry.operations.pause();
  const held=f.entry.operations.saveSetup();
  assert.deepEqual(held.held_wander,original);
  await f.entry.operations.action({kind:'wander'});f.entry.operations.pause();
  const active=f.entry.operations.saveSetup();
  assert.deepEqual(active.wander.motion,original);
  assert.equal(active.motion_sha256,f.rows[1].id);
  assert.equal(f.entry.read().source.motionSha256,f.rows[2].id);
  const invalid=structuredClone(held);invalid.held_wander.sourceKey='another walk';
  await assert.rejects(prepareWalkingSetup(invalid,{loadSources:f.loadSources}),/source identity/);
 }finally{await f.entry.dispose();}
});

test('a session take without prompt text always yields an openable choice',async()=>{
 const f=await fixture();
 try{
  for(const prompt of [null,undefined,'','   ']){
   const clip=await sessionMotions.add({...base,prompt});
   await f.entry.operations.previewMotion({id:clip.id});
   const recipe=await f.saved();
   const choice=recipe.motions.find(c=>c.id===clip.id);
   assert(choice.label.trim());
   assert.equal(JSON.parse(choice.motion_data).prompt,prompt);
   await prepareWalkingSetup(recipe,{loadSources:f.loadSources});
  }
 }finally{await f.entry.dispose();}
});
