// kaminos-test: node
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as THREE from 'three';
import {createWalkingCreature,prepareWalkingSetup} from '../experiments/creature-motion/walking.experiment.mjs';
import {createLivingScene,openLivingSetup} from '../experiments/creature-motion/living-scene.experiment.mjs';
import {sessionMotions,motionDigest} from '../experiments/creature-motion/motion-collection.mjs';
import {Element, controlDocument} from './helpers/control-document.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {sceneObjectPoseHistory} from '../src/scene-object-pose-history.mjs';
import {mountCreatureProperties} from '../experiments/creature-motion/creature-properties.mjs';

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
async function fixture({samePrompt=false,plain=false,inspector=false}={}){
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
 const entry=await createWalkingCreature({host:{controls:{document},scene:{open:async()=>session}},inputs:{motion_generation:plain?undefined:{},motion:choices[0].motion,motion_data:choices[0].motion_data,motion_sha256:choices[0].motion_sha256,motions:samePrompt?[]:choices,blend_frames:0}},{publishInspector:false,mountProperties:inspector?undefined:options=>{save=options.save;return {properties:document.createElement(),update(){},dispose(){}};},loadSources});
 const root=document.createElement();
 entry.mount({root,invoke:(name,input)=>entry.operations[name](input)});
 const open=inputs=>createWalkingCreature({host:{controls:{document},scene:{open:async()=>session}},inputs},{publishInspector:false,loadSources});
 return {entry,rows,loadSources,root,open,hold(prompt){held=prompt;},release(){release();},async saved(){let blob;const original=URL.createObjectURL;URL.createObjectURL=value=>{blob=value;return 'blob:test';};try{save(entry.read().recipe);return JSON.parse(await blob.text());}finally{URL.createObjectURL=original;}}};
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

for(const pauseFirst of [false,true])test('Standalone audition keeps the assigned step through Restore and reopen, paused first = '+pauseFirst,async()=>{
 const f=await fixture(),op=f.entry.operations;
 let opened;
 try{
  await op.assignMotion({id:f.rows[1].id});
  await op.action({kind:'wander'});op.pause();op.advance({seconds:.055});
  const {motion,area}=op.saveSetup().wander;
  assert.ok(motion.elapsed>0);
  if(pauseFirst)await op.action({kind:'preview'});
  await op.previewMotion({id:f.rows[2].id});op.pause();
  const held=await f.saved();
  assert.deepEqual(held.held_wander,motion);
  assert.deepEqual(held.held_wander_area,area);
  assert.equal(held.motion_sha256,f.rows[1].id);
  await op.restoreMotion();await op.restoreMotion();
  assert.deepEqual(op.saveSetup().held_wander,motion);
  opened=await f.open(held);
  await opened.operations.action({kind:'wander'});opened.operations.pause();
  assert.deepEqual(opened.operations.saveSetup().wander.motion,motion);
  opened.operations.advance({seconds:.01});
  assert.ok(opened.operations.saveSetup().wander.motion.elapsed>motion.elapsed);
 }finally{await opened?.dispose();await f.entry.dispose();}
});

for(const action of ['preview','wander'])test('A broken held area cannot replace the current '+action+' setup',async()=>{
 const f=await fixture(),op=f.entry.operations;
 try{
  await op.action({kind:'wander'});await op.action({kind:'preview'});
  const bad=await f.saved();bad.action=action;bad.held_wander_area.scale[0]=-1;
  await assert.rejects(prepareWalkingSetup(bad,{loadSources:f.loadSources}),/transform or scale/);
 }finally{await f.entry.dispose();}
});

test('Reimport after reopening with a new assignment reuses the original file, even with a different file digest',async()=>{
 const f=await fixture({samePrompt:true});
 let opened;
 try{
  await f.entry.operations.assignMotion({id:f.rows[1].id});
  const saved=await f.saved(),file=saved.motions[0];
  assert.notEqual(file.motion_sha256,f.rows[0].id);
  opened=await f.open(saved);
  await opened.operations.previewMotion({id:f.rows[0].id});opened.operations.pause();
  assert.equal(opened.read().motion.id,file.id);
  assert.equal(opened.operations.saveSetup().motion_sha256,f.rows[1].id);
  await opened.operations.assignMotion({id:f.rows[0].id});opened.operations.pause();
  const second=opened.operations.saveSetup();
  assert.equal(second.motion_sha256,file.motion_sha256);
  assert.equal(second.motion_data,file.motion_data);
  assert.equal(second.motions.length,2);
 }finally{await opened?.dispose();await f.entry.dispose();}
});

test('Preview and saved motion remain distinguishable in the mounted inspector',async()=>{
 const f=await fixture({samePrompt:true,inspector:true}),op=f.entry.operations;
 try{
  await op.assignMotion({id:f.rows[1].id});
  await op.action({kind:'wander'});op.pause();
  await op.previewMotion({id:f.rows[0].id});op.pause();
  const nodes=n=>[n,...n.children.flatMap(nodes)];
  const note=nodes(f.root).find(n=>n['aria-label']==='Motion assignment');
  assert.ok(note&&!note.hidden);
  assert.match(note.textContent,/Preview.*seed 12.*[Ss]av.*seed 13/s);
  assert.match(note.textContent,/goal|destination/i);
  await op.restoreMotion();
  assert.ok(note.hidden);
 }finally{await f.entry.dispose();}
});

test('A conflicting assigned choice cannot poison the next save in either editor',async()=>{
 const f=await fixture();
 try{
  const source=await f.saved();
  for(const change of [{motion_data:'{}'},{seed:111},{prompt:'wrong prompt'},{prefix:'bad.json',prefix_sha256:'c'.repeat(64)}]){
   const creature=structuredClone(source);Object.assign(creature.motions[0],change);
   const deps={loadSources:f.loadSources};
   await assert.rejects(prepareWalkingSetup(creature,deps),/assigned motion/i);
   await assert.rejects(openLivingSetup({...deps,inputs:{actors:[{id:'a',label:'Cat',creature}]},entry:{open(){assert.fail('The room must survive a bad setup');}}}),/assigned motion/i);
  }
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

for(const journey of ['none','held','active','retained'])test(`shared Save creatures keeps the assigned session clip during preview (${journey} journey)`,async()=>{
 const [initial,take,preview]=await Promise.all(['room','take','preview'].map(prompt=>sessionMotions.add({...base,prompt})));
 let panel,blob;
 const scene=new THREE.Scene();
 const host={controls:{document,mountObject({properties}){panel=properties;return {dispose(){}};}},scene:{open:async()=>({
  attach:async root=>{scene.add(root);return {id:'owned',root};},onFrame:()=>()=>{},redraw(){},readView:()=>({}),setView(){},dispose(){scene.clear();}
 })}};
 const loadSources=async input=>({
  manifest:{bones,channels:['fixed','pelvis'],vertices:3,triangles:1},rest:new Float32Array([0,0,0,1,0,0,0,1,0]),triangles:new Uint32Array([0,1,2]),weights:new Float32Array([0,1,0,1,0,1]),
  frame:{canonicalWorldToSourceNormalized:I,bones},motion:JSON.parse(input.motion_data),source:{motionSha256:input.motion_sha256,frameSha256:'b'.repeat(64),caseSha256:'c'.repeat(64)}
 });
 const checkedSources=async input=>{
  if(await motionDigest(input.motion_data)!==input.motion_sha256)throw Error('Embedded motion digest mismatch');
  return loadSources(input);
 };
 const inputs={actors:[{id:'a',label:'A',creature:{motion_generation:{},motion:'session:'+initial.id,motion_sha256:initial.id,motion_data:initial.text,blend_frames:0}}]};
 if(journey!=='none'){
  if(journey==='retained')inputs.actors[0].creature.motions=[{id:preview.id,label:'Other take',motion:'session:'+preview.id,motion_sha256:preview.id,motion_data:preview.text}];
  inputs.zones=[{id:'field',label:'Field',transform:{position:[0,0,0],quaternion:[0,0,0,1],scale:[10,1,10]}}];
  inputs.actors[0].places=[{zoneId:'field',enabled:true,preference:1}];
 }
 const deps={loadSources:checkedSources,mountProperties:()=>({properties:document.createElement(),update(){},dispose(){}})};
 const room=await createLivingScene({host,inputs},deps),original=URL.createObjectURL;
 let saved;
 try{
  if(journey==='none')room.mount({root:document.createElement()});
  await room.invoke('a','assignMotion',{id:take.id});
  if(journey!=='none'){
   await room.operations.setPreview({id:'a',preview:false});
   await room.operations.advance({seconds:1/30});
   if(journey==='held'){
    await room.operations.setPreview({id:'a',preview:true});
    const held=room.operations.saveSetup().actors[0].creature.held_wander;
    await room.invoke('a','restoreMotion');
    assert.deepEqual(room.operations.saveSetup().actors[0].creature.held_wander,held,'A redundant restore must keep the held step');
   }
  }
  if(journey==='active'){
   await room.operations.advance({seconds:.2});
   const prior=room.read().recipe.actors[0].creature.wander.motion;
   const frame=room.read().actors[0].state.playback.frame;
   assert.ok(frame>0,'Exercise a later step');
   await room.operations.setRunning({running:true});
   for(const op of ['previewMotion','restoreMotion']){
    await room.invoke('a',op,{id:take.id});
    assert.equal(room.read().actors[0].state.playback.status,'playing');
    assert.deepEqual(room.operations.saveSetup().actors[0].creature.wander.motion,prior);
   }
   await room.invoke('a','previewMotion',{id:preview.id});
   const actor=room.read().actors[0];
   assert.equal(actor.behavior.status,'Wandering');
   assert.equal(actor.state.action.kind,'wander');
   await room.invoke('a','restoreMotion');
   assert.equal(room.read().actors[0].state.action.kind,'wander');
   assert.equal(room.read().actors[0].state.playback.frame,frame,'Restore should present the same step');
   await room.operations.setRunning({running:false});
   assert.deepEqual(room.operations.saveSetup().actors[0].creature.wander.motion,prior,'Undisturbed restore must preserve the original step');
   for(const operation of ['restoreMotion','previewMotion','assignMotion','motion']){
    await room.invoke('a',operation,{id:take.id});
    const state=room.read().actors[0].state;
    assert.deepEqual(state.recipe.wander.motion,prior,operation+' must not restart the same step');
    assert.equal(state.playback.frame,frame);
    assert.equal(state.playback.status,'paused');
    assert.equal(state.assignedMotion.sha256,take.id);
   }
  }
  const beforeSave=room.read().recipe.actors[0].creature;
  if(journey==='retained')await room.invoke('a','motion',{id:preview.id,preview:true});
  else await room.invoke('a','previewMotion',{id:preview.id});
  assert.equal(room.read().actors[0].state.source.motionSha256,preview.id);
  assert.equal(room.read().recipe.actors[0].creature.motion_data,undefined);
  if(journey==='active')assert.equal(room.read().actors[0].state.playback.status,'paused');
  if(journey==='none'){
   URL.createObjectURL=value=>{blob=value;return 'blob:test';};
   const button=panel.children.flatMap(n=>n.children??[]).find(n=>n.textContent==='Save creatures');
   await button.onclick();
   saved=JSON.parse(await blob.text());
   const file=panel.children.flatMap(n=>n.children??[]).find(n=>n['aria-label']==='Open creatures setup');
   const bad=structuredClone(saved);
   bad.actors[0].creature.motion_data='{}';
   file.files=[{text:async()=>JSON.stringify(bad)}];
   const priorWindow=globalThis.window;
   let opened=false;
   globalThis.window={kaminosWorkbenchExperiments:{open(){opened=true;}}};
   try{await file.onchange();}finally{if(priorWindow===undefined)delete globalThis.window;else globalThis.window=priorWindow;}
   assert.equal(opened,false,'A cached source must not admit a corrupted embedded take');
   assert.match(panel.children.flatMap(n=>n.children??[]).find(n=>n.role==='alert').textContent,/digest mismatch/);
  }else saved=JSON.parse(JSON.stringify(room.operations.saveSetup()));
  const actor=saved.actors[0].creature;
  assert.equal(room.read().actors[0].state.source.motionSha256,preview.id);
  assert.equal(actor.motion_sha256,take.id);
  if(journey!=='none'){
   const travel=journey==='held'?actor.held_wander:actor.wander?.motion;
   assert.equal(travel?.sourceKey,take.id+':'+'b'.repeat(64),'Travel must belong to the assigned source');
   assert.deepEqual(travel,journey==='held'?beforeSave.held_wander:beforeSave.wander.motion);
  }
  assert.equal(actor.motion_data,take.text);
  assert.equal(actor.motions.find(c=>c.id===preview.id).motion_data,preview.text);
  if(journey==='active'){
   await room.operations.advance({seconds:.1});
   const path=room.read().recipe.actors[0].creature.wander.motion.path;
   assert.notDeepEqual(path.position,actor.wander.motion.path.position);
   const after=room.operations.saveSetup().actors[0].creature.wander.motion;
   assert.deepEqual(after.path.position,path.position,'Saving a moving preview must not rewind the physical path');
   assert.deepEqual(after.path.goal,path.goal);
   assert.equal(after.path.rng,path.rng);
  }
  const original=room.operations.saveSetup().actors[0].creature;
  await room.operations.duplicate({id:'a'});
  const copy=room.operations.saveSetup().actors.find(row=>row.id!=='a').creature;
  assert.equal(copy.motion_sha256,take.id,'Duplicate must retain the assigned take');
  assert.equal(copy.motion_data,take.text);
  assert.deepEqual(copy.held_wander,actor.held_wander);
  // A clone spawns three units away and may need another goal in the meadow.
  assert.equal(copy.transform.position[0],actor.transform.position[0]+3);
  assert.equal(copy.wander?.motion.sourceKey,actor.wander?.motion.sourceKey);
  assert.equal(copy.wander?.motion.elapsed,original.wander?.motion.elapsed);
  assert.equal(copy.wander?.motion.path.zoneId,actor.wander?.motion.path.zoneId);
 }finally{URL.createObjectURL=original;await room.dispose();}
 if(journey==='held'){
  const invalid=structuredClone(saved);
  invalid.actors[0].creature.held_wander.sourceKey='mismatched clip';
  await assert.rejects(openLivingSetup({inputs:invalid,loadSources,entry:{open(){assert.fail('Preflight must preserve the room');}}}),/source identity/);
 }
 if(journey==='retained')delete saved.actors[0].creature.motion_generation;
 const reopened=await openLivingSetup({inputs:saved,loadSources,entry:{open:(_,inputs)=>createLivingScene({host,inputs},deps)}});
 try{
  assert.equal(reopened.read().actors[0].state.source.motionSha256,take.id);
  if(journey!=='none'){
   if(journey==='held')await reopened.operations.setPreview({id:'a',preview:false});
   const motion=reopened.read().actors[0].state.action.motion;
   assert.equal(motion.sourceKey,take.id+':'+'b'.repeat(64));
   await reopened.operations.advance({seconds:1/30});
   assert.ok(reopened.read().actors[0].state.action.motion.elapsed>motion.elapsed);
  }
  await reopened.invoke('a','motion',{id:preview.id});
  assert.equal(reopened.read().actors[0].state.source.motionSha256,preview.id);
  if(journey==='retained'){
   const embedded=JSON.parse(JSON.stringify(reopened.operations.saveSetup()));
   assert.equal(embedded.actors[0].creature.motion_data,preview.text);
   const plain=await openLivingSetup({inputs:embedded,loadSources,entry:{open:(_,inputs)=>createLivingScene({host,inputs},deps)}});
   try{
    await plain.invoke('a','motion',{id:take.id});
    assert.equal(plain.read().actors[0].state.source.motionSha256,take.id);
   }finally{await plain.dispose();}
  }
 }finally{await reopened.dispose();}
});

// A moving four-foot rig with alternating support and swing samples.
async function groundedRoom(yaw=0){
 const joints=[['pelvis',null,0,2,0],['spine-chest','pelvis',0,2,2]];
 for(const front of [true,false])for(const side of ['left','right']){
  const prefix=(front?'forelimb':'hindlimb')+'-'+side+'-',x=side==='left'?.3:-.3,z=front?2:0;
  const parts=front?['shoulder','elbow','wrist','toe']:['hip','stifle','hock','toe'];
  parts.forEach((part,i)=>joints.push([prefix+part,i?prefix+parts[i-1]:front?'spine-chest':'pelvis',x+(i===1?.15:0),[2,1.1,.2,.2][i],z+(i===3?.2:0)]));
 }
 const jointNames=joints.map(([name])=>name),parents=joints.map(([,parent])=>jointNames.indexOf(parent));
 const bones=joints.map(([name,parent,x,y,z])=>({name,parent,restMatrix:[[1,0,0,x],[0,1,0,y],[0,0,1,z],I[3]],tail:[x,y+.1,z]}));
 const positions=[],localRotations=[];
 for(let i=0;i<=12;i++)for(const [name,,x,y,z] of joints){
  const swing=(name.includes('left')?1:-1)*Math.sin(i*Math.PI/6);
  positions.push(x,y+(name.endsWith('toe')?.2*Math.max(0,swing):0),z+i*.04);
  localRotations.push(1,0,0,0);
 }
 const motion={...base,frames:13,joints:joints.length,skeleton:{fps:30,jointNames,parents},positions,localRotations};
 const [take,other]=await Promise.all([7,4].map(seed=>sessionMotions.add({...motion,seed})));
 const channels=['fixed',...jointNames],weights=new Float32Array(3*channels.length);
 for(let i=0;i<3;i++)weights[i*channels.length+1]=1;
 const scene=new THREE.Scene(),callbacks=new Set(),host={controls:{document},scene:{open:async()=>{
  const owned=new Set();
  return {attach:async root=>{owned.add(root);scene.add(root);return {id:'owned',root};},
   onFrame(fn){callbacks.add(fn);return ()=>callbacks.delete(fn);},redraw(){},readView:()=>({}),setView(){},
   dispose(){for(const root of owned)root.removeFromParent();}};
 }}};
 const loadSources=async input=>({
  manifest:{bones,channels,vertices:3,triangles:1},rest:new Float32Array([0,0,0,1,0,0,0,1,0]),triangles:new Uint32Array([0,1,2]),weights,
  frame:{canonicalWorldToSourceNormalized:I,bones},motion:JSON.parse(input.motion_data),source:{motionSha256:input.motion_sha256,frameSha256:'b'.repeat(64),caseSha256:'c'.repeat(64)}
 });
 const transform={position:[0,1.2,0],quaternion:new THREE.Quaternion().setFromEuler(new THREE.Euler(0,yaw,0)).toArray(),scale:[.5,.5,.5]};
 const creature={motion_generation:{},motion:'session:'+take.id,motion_sha256:take.id,motion_data:take.text,blend_frames:0,grounded_walk:true,grounded_ground_height:0,transform};
 const inputs={actors:[{id:'a',label:'A',places:[{zoneId:'field',enabled:true,preference:1}],creature}],zones:[{id:'field',label:'Field',transform:{...transform,position:[0,0,0],scale:[10,1,10]}}]};
 const open=(_,inputs)=>createLivingScene({host,inputs},{loadSources});
 return {room:await open(null,inputs),other,take,scene,callbacks,loadSources,reopen:inputs=>openLivingSetup({inputs,entry:{open},loadSources})};
}

for(const held of [false,true])test('Raising the mounted actor keeps the assigned '+(held?'held':'active')+' step on its new support plane',async()=>{
 const {room,other,take,scene,reopen}=await groundedRoom();
 const step=creature=>held?creature.held_wander:creature.wander.motion;
 const saved=()=>step(room.operations.saveSetup().actors[0].creature);
 let setup;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  if(held)await room.operations.setPreview({id:'a',preview:true});
  const prior=saved();assert.ok(prior.elapsed>0);
  await room.invoke('a','previewMotion',{id:take.id});
  assert.deepEqual(saved(),prior);
  await room.invoke('a','previewMotion',{id:other.id});
  scene.getObjectByName('A').position.y+=.25;
  setup=room.operations.saveSetup();
  const edited=step(setup.actors[0].creature);
  const expected=structuredClone(prior),floor=-setup.actors[0].creature.transform.position[1]/.5;
  assert.ok(Math.abs(floor+2.9)<1e-10);
  const shift=floor-prior.grounding.groundHeight;
  expected.grounding.groundHeight=floor;
  for(const foot of Object.values(expected.grounding.feet))for(const p of [foot.target,foot.anchor,foot.step?.start,foot.step?.landing])if(p)p[1]+=shift;
  assert.equal(edited.grounding.groundHeight,floor);
  assert.deepEqual(edited,expected);
  assert.equal(step(room.read().recipe.actors[0].creature).grounding.groundHeight,floor);
  await room.operations.duplicate({id:'a'});
  const copy=step(room.operations.saveSetup().actors[1].creature);
  assert.deepEqual(copy.grounding,expected.grounding);
  await room.invoke('a','restoreMotion');
  assert.deepEqual(saved(),expected);
  if(held)await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.1});
  assert.ok(room.read().actors[0].state.action.motion.elapsed>prior.elapsed);
 }finally{await room.dispose();}
 const opened=await reopen(setup);
 try{
  const before=step(setup.actors[0].creature);
  assert.deepEqual(step(opened.operations.saveSetup().actors[0].creature),before);
  if(held)await opened.operations.setPreview({id:'a',preview:false});
  await opened.operations.advance({seconds:.1});
  assert.ok(opened.read().actors[0].state.action.motion.elapsed>before.elapsed);
 }finally{await opened.dispose();}
});

test('Grounded height follows the endpoint of one gesture through history, preview and Open',async()=>{
 for(const samples of [[.25],[.10,.15,.20,.25],[.10,.15,.20,.25,0]]){
  const {room,scene,reopen}=await groundedRoom();
  let saved,previewY;
  const wanted=1.2+samples.at(-1);
  try{
   await room.operations.setPreview({id:'a',preview:false});
   await room.operations.advance({seconds:.2});
   const root=scene.getObjectByName('A'),start=root.position.y;
   const read=()=>({position:root.position.toArray(),rotation:root.rotation.toArray().slice(0,3),scale:root.scale.toArray()});
   const edits=createSceneEdits({read,history:()=>sceneObjectPoseHistory(root),write:(_,pose)=>{
    root.position.fromArray(pose.position);
    room.read(); // The inspector refresh presents the planted paws between inputs.
   }});
   const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,`expected ${y}, received ${x} for ${samples}`);
   function checkHeight(expected){
    const c=room.operations.saveSetup().actors[0].creature;
    close(c.transform.position[1],expected);
    close(c.wander.motion.grounding.groundHeight,-expected/.5);
    close(root.position.y,start);
   }
   edits.begin('a','Edit position.y');
   for(const delta of samples){
    const pose=read();pose.position[1]=start+delta;edits.preview(pose);
    checkHeight(1.2+delta);
   }
   edits.commit();
   if(samples.at(-1)){
    assert.ok(edits.undo());checkHeight(1.2);
    assert.ok(edits.redo());checkHeight(wanted);
   }else assert.equal(edits.state().undoCount,0);
   edits.begin('a');edits.preview({position:[root.position.x,start+.1,root.position.z]});
   edits.cancel();checkHeight(wanted);
   await room.operations.setPreview({id:'a',preview:true});
   previewY=root.position.y;
   await room.operations.setPreview({id:'a',preview:false});
   await room.invoke('a','restoreMotion');
   checkHeight(wanted);
   saved=JSON.parse(JSON.stringify(room.operations.saveSetup()));
  }finally{await room.dispose();}
  const opened=await reopen(saved);
  try{
   const c=opened.operations.saveSetup().actors[0].creature;
   assert.ok(Math.abs(c.transform.position[1]-wanted)<1e-10);
   assert.deepEqual(c.wander.motion,saved.actors[0].creature.wander.motion);
   await opened.operations.setPreview({id:'a',preview:true});
   assert.ok(Math.abs(scene.getObjectByName('A').position.y-previewY)<1e-10);
  }finally{await opened.dispose();}
 }
});

test('Scale Y uses the same grounded basis across repeated inspector inputs and reversal',async()=>{
 for(const samples of [[.7],[.6,.7],[.6,.5]]){
  const {room,scene,reopen}=await groundedRoom();
  let saved,previewY;
  const expected=samples.at(-1)===.5?1.2:1.32;
  const close=(x,y)=>assert.ok(Math.abs(x-y)<1e-10,`${samples} saved ${x} instead of ${y}`);
  try{
   await room.operations.setPreview({id:'a',preview:false});
   await room.operations.advance({seconds:.2});
   const root=scene.getObjectByName('A');
   const read=()=>({position:root.position.toArray(),rotation:root.rotation.toArray().slice(0,3),scale:root.scale.toArray()});
   const edits=createSceneEdits({read,history:()=>sceneObjectPoseHistory(root),write:(_,pose)=>{
    root.position.fromArray(pose.position);root.scale.fromArray(pose.scale);room.read();
   }});
   const height=()=>room.operations.saveSetup().actors[0].creature.transform.position[1];
   for(const cancel of [true,false]){
    edits.begin('a','Edit scale.y');
    for(const y of samples)edits.preview({scale:[.5,y,.5]});
    if(cancel){edits.cancel();close(height(),1.2);continue;}
    edits.commit();
   }
   close(height(),expected);close(root.position.y,1.8*samples.at(-1));
   if(expected===1.2)assert.equal(edits.state().undoCount,0);
   else{assert.ok(edits.undo());close(height(),1.2);assert.ok(edits.redo());close(height(),expected);}
   saved=JSON.parse(JSON.stringify(room.operations.saveSetup()));
   await room.operations.setPreview({id:'a',preview:true});previewY=root.position.y;
   close(previewY,expected+2*samples.at(-1));
  }finally{await room.dispose();}
  const reopened=await reopen(saved);
  try{
   close(reopened.operations.saveSetup().actors[0].creature.transform.position[1],expected);
   await reopened.operations.setPreview({id:'a',preview:true});close(scene.getObjectByName('A').position.y,previewY);
  }finally{await reopened.dispose();}
 }
});

for(const recovery of ['cancel','correct','pause','hold','preview','no places'])test('A running room respects the current playback gate after tilt and '+recovery,async()=>{
 const {room,scene,callbacks}=await groundedRoom();
 const tick=()=>{for(const fn of [...callbacks])fn({deltaSeconds:.04});};
 const actor=()=>room.read().actors[0].state;
 try{
  await room.operations.setRunning({running:true});
  const root=scene.getObjectByName('A');
  const read=()=>({position:root.position.toArray(),rotation:root.rotation.toArray().slice(0,3),scale:root.scale.toArray()});
  const edits=createSceneEdits({read,history:()=>sceneObjectPoseHistory(root),write:(_,pose)=>{
   root.position.fromArray(pose.position);root.rotation.fromArray(pose.rotation);room.read();
  }});
  const current=()=>actor().action.motion;const before=current();tick();const start=current();assert.notDeepEqual(start,before);
  edits.begin('a');edits.preview({rotation:[Math.PI/18,0,0]});
  assert.match(actor().action.error,/upright/);
  tick();assert.deepEqual(current(),start);
  if(recovery==='cancel')edits.cancel();
  else{
   edits.commit();
   if(recovery==='pause')await room.operations.setRunning({running:false});
   if(recovery==='hold')await room.operations.setActive({id:'a',active:false});
   if(recovery==='preview')await room.operations.setPreview({id:'a',preview:true});
   if(recovery==='no places')await room.operations.setPlaces({id:'a',places:[]});
   edits.begin('a');edits.preview({rotation:[0,0,0]});edits.commit();
  }
  const runs=recovery==='cancel'||recovery==='correct';
  assert.equal(actor().action.error,null);
  assert.equal(callbacks.size,Number(runs));
  tick();
  if(runs)assert.notDeepEqual(current(),start);
  else if(recovery==='preview')assert.equal(actor().action.kind,'preview');
  else assert.deepEqual(current(),start);
 }finally{await room.dispose();}
});

for(const axis of ['x','z'])for(const held of [false,true])test('An inverted '+(held?'held':'active')+' grounded step can recover on '+axis,async()=>{
 const {room,reopen,loadSources,scene}=await groundedRoom();
 let restored;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  if(held)await room.operations.setPreview({id:'a',preview:true});
  const inverted=room.operations.saveSetup(),root=scene.getObjectByName('A');
  inverted.encounters={response:'physical'};
  inverted.actors[0].creature.transform.quaternion=axis==='x'?[1,0,0,0]:[0,0,1,0];
  root.rotation[axis]=Math.PI;
  assert.throws(()=>room.operations.saveSetup(),/upright/);
  await assert.rejects(openLivingSetup({inputs:inverted,loadSources,entry:{open(){assert.fail('Replaced the room');}}}),/upright/);
  const read=()=>({position:root.position.toArray(),rotation:root.rotation.toArray().slice(0,3),scale:root.scale.toArray()});
  const edits=createSceneEdits({read,history:()=>sceneObjectPoseHistory(root),write:(_,pose)=>{
   root.position.fromArray(pose.position);root.rotation.fromArray(pose.rotation);room.read();
  }});
  edits.begin('a');edits.preview({rotation:[0,0,0]});edits.cancel();
  assert.throws(()=>room.operations.saveSetup(),/upright/);
  edits.begin('a');edits.preview({rotation:[0,0,0]});edits.commit();
  assert.ok(edits.undo());assert.throws(()=>room.operations.saveSetup(),/upright/);
  assert.ok(edits.redo());
  const corrected=room.operations.saveSetup();corrected.encounters={response:'physical'};
  restored=await reopen(corrected);
  if(held)await restored.operations.setPreview({id:'a',preview:false});
  await restored.operations.advance({seconds:.08});
  assert.ok(restored.operations.saveSetup().actors[0].motor);
 }finally{await restored?.dispose();await room.dispose();}
});

test('An inspector edit can return a tilted walking actor to upright',async()=>{
 const {room,scene,reopen}=await groundedRoom();
 let saved;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  const root=scene.getObjectByName('A');
  const read=()=>({position:root.position.toArray(),rotation:root.rotation.toArray().slice(0,3),scale:root.scale.toArray()});
  const edits=createSceneEdits({read,history:()=>sceneObjectPoseHistory(root),write:(_,pose)=>{
   root.position.fromArray(pose.position);root.rotation.fromArray(pose.rotation);room.read();
  }});
  const error=()=>room.read().actors[0].state.action.error;
  edits.begin('a');edits.preview({rotation:[Math.PI/18,0,0]});edits.commit();
  assert.match(error(),/upright/);
  assert.throws(()=>room.operations.saveSetup(),/upright/);
  edits.begin('a');edits.preview({rotation:[0,0,0]});edits.cancel();assert.match(error(),/upright/);
  edits.begin('a');edits.preview({rotation:[0,0,0]});edits.commit();assert.equal(error(),null);
  assert.equal(edits.state().undoCount,2);
  assert.ok(edits.undo());assert.match(error(),/upright/);
  assert.throws(()=>room.operations.saveSetup(),/upright/);
  assert.ok(edits.redo());assert.equal(error(),null);
  saved=room.operations.saveSetup();
 }finally{await room.dispose();}
 const opened=await reopen(saved);
 try{assert.ok(Math.abs(opened.operations.saveSetup().actors[0].creature.transform.position[1]-1.2)<1e-10);}
 finally{await opened.dispose();}
});

test('A held grounded step also needs an upright placement to save',async()=>{
 const {room,scene}=await groundedRoom();
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.setPreview({id:'a',preview:true});
  const root=scene.getObjectByName('A');
  root.rotation.x=Math.PI/18;
  assert.match(room.read().actors[0].state.action.error,/upright/);
  root.rotation.x=0;
  assert.equal(room.read().actors[0].state.action.error,null);
  root.rotation.x=Math.PI/18;
  assert.throws(()=>room.operations.saveSetup(),/upright/);
  root.rotation.x=0;
  assert.ok(room.operations.saveSetup().actors[0].creature.held_wander);
 }finally{await room.dispose();}
});

test('The inspector distinguishes grounded height from the height saved for preview',async()=>{
 const {room,scene}=await groundedRoom();
 const doc=controlDocument(),make=doc.createElement;
 doc.createElement=tag=>Object.assign(make(tag),{tag,
  append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}},
  querySelector(name){return this.children.find(n=>n.tag===name);},
  replaceChildren(...nodes){this.children=nodes;}
 });
 let panel;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  const read=()=>room.read().actors[0];
  panel=mountCreatureProperties({document:doc,read:()=>read().state,save:()=>room.operations.saveSetup(),behaviorContext:{read:()=>({...read(),zones:[]})}});
  const nodes=n=>[n,...n.children.flatMap(nodes)];
  const note=nodes(panel.properties).find(n=>n['aria-label']==='Grounded placement');
  assert.ok(note&&!note.hidden);
  assert.ok(note.textContent.includes('1.20'));
  scene.getObjectByName('A').position.y+=.25;
  panel.update();
  assert.ok(note.textContent.includes('1.45'));
  scene.getObjectByName('A').rotation.x=.1;panel.update();assert.equal(note.hidden,true);
  const save=nodes(panel.properties).find(n=>n.textContent==='Save creature setup');
  const alert=nodes(panel.properties).find(n=>n['aria-label']==='Creature setup error');
  await save.onclick();
  scene.getObjectByName('A').rotation.x=0;panel.update();assert.equal(note.hidden,false);
  assert.match(alert.textContent,/upright/);
  await save.onclick();assert.equal(alert.textContent,'');
  await room.operations.setPreview({id:'a',preview:true});
  panel.update();
  assert.equal(note.hidden,true);
 }finally{panel?.dispose();await room.dispose();}
});

test('A damaged motor cannot displace the current room',async()=>{
 const {room,loadSources}=await groundedRoom();
 try{
  const setup=room.operations.saveSetup(),entry={open(){assert.fail('Invalid motor reached the live room');}};
  const valid={vx:.1,vz:-.2,yawRate:.3,turn:{x:.01,z:.02,rate:.03}};
  for(const motor of [null,{}, {...valid,vx:'0'}, {...valid,yawRate:Infinity}, {...valid,turn:{x:1,z:2}}]){
   setup.encounters={response:'physical'};
   setup.actors[0].motor=motor;
   await assert.rejects(openLivingSetup({inputs:setup,loadSources,entry}),/motor state/i);
  }
  setup.encounters={response:'admission'};
  setup.actors[0].motor=valid;
  await assert.rejects(openLivingSetup({inputs:setup,loadSources,entry}),/motor state/i);
 }finally{await room.dispose();}
});

test('Unknown encounter modes fail before opening with or without a saved motor',async()=>{
 const {room,loadSources}=await groundedRoom();
 try{
  const setup=room.operations.saveSetup(),entry={open(){assert.fail('Reached replacement entry');}};
  setup.encounters={response:'bogus'};
  await assert.rejects(openLivingSetup({inputs:setup,loadSources,entry}),/Unknown encounter response/);
  setup.actors[0].motor={vx:.1,vz:0,yawRate:0,turn:{rate:0,x:0,z:0}};
  await assert.rejects(openLivingSetup({inputs:setup,loadSources,entry}),/Unknown encounter response/);
 }finally{await room.dispose();}
});

test('A finite restart that cannot advance the physical clock fails before replacement',async()=>{
 const {room,loadSources}=await groundedRoom();
 try{
  await room.operations.setPreview({id:'a',preview:false});
  const setup=room.operations.saveSetup(),entry={open(){assert.fail('Reached replacement entry');}};
  setup.encounters={response:'physical'};
  const motor={vx:.1,vz:0,yawRate:0,turn:{rate:0,x:0,z:0}};
  for(const invalid of [{vx:1e30},{yawRate:-1e30},{turn:{...motor.turn,rate:1e30}},{turn:{...motor.turn,x:1e30}}]){
   setup.actors[0].motor={...motor,...invalid};
   await assert.rejects(openLivingSetup({inputs:setup,loadSources,entry}),/clock resolution/);
  }
 }finally{await room.dispose();}
});

test('The first physical step after Open matches uninterrupted travel and turning',async()=>{
 for(const yaw of [0,4*Math.PI/180]){
  const {room,reopen}=await groundedRoom(yaw);
  let live,opened;
  try{
   await room.operations.setPreview({id:'a',preview:false});
   const start=room.operations.saveSetup();
   start.encounters={response:'physical',avoidance:false};
   live=await reopen(start);
   await live.operations.advance({seconds:.24});
   const save=r=>JSON.parse(JSON.stringify(r.operations.saveSetup()));
   const toes=r=>r.pose('a',{bones:['forelimb-left-toe','hindlimb-right-toe']}).bones.map(b=>b.matrix);
   const saved=save(live);
   opened=await reopen(saved);
   assert.deepEqual(toes(opened),toes(live));
   assert.deepEqual(save(opened),saved,'An immediate second save must retain a pending restart');
   for(const r of [live,opened])await r.operations.advance({seconds:.08});
   assert.ok(save(live).actors[0].creature.wander.motion.elapsed>saved.actors[0].creature.wander.motion.elapsed);
   assert.equal(live.read().encounters.physics.contacts.length,0);
   assert.deepEqual(toes(opened),toes(live),'The same motor command must yield the same next step');
   assert.deepEqual(save(opened).actors[0].creature.wander.motion,save(live).actors[0].creature.wander.motion);
  }finally{await opened?.dispose();await live?.dispose();await room.dispose();}
 }
});

test('A paused vertical edit presents the same planted toes before and after Restore and reopen',async()=>{
 const {room,scene,reopen}=await groundedRoom();
 const toes=(r,names)=>r.pose('a',{bones:names}).bones.map(b=>b.matrix.slice(12,15));
 let saved,names,displayed;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  const initial=room.operations.saveSetup().actors[0].creature.wander.motion;
  names=Object.entries(initial.grounding.feet).filter(([,f])=>f.stance).map(([name])=>name+'-toe');
  assert.ok(names.length>0);
  const before=toes(room,names);
  scene.getObjectByName('A').position.y+=.25;
  saved=room.operations.saveSetup();
  displayed=toes(room,names);
  await room.invoke('a','restoreMotion');
  assert.deepEqual(toes(room,names),displayed);
  assert.equal(saved.actors[0].creature.wander.motion.elapsed,initial.elapsed);
  assert.equal(room.read().actors[0].state.playback.status,'paused');
  for(const [i,p] of displayed.entries()){
   assert.ok(Math.abs(before[i][1])<1e-8,'The fixture must start on the ground');
   assert.ok(Math.abs(p[1])<1e-8,names[i]+' remained above the floor at '+p[1]);
  }
 }finally{await room.dispose();}
 const opened=await reopen(saved);
 try{
  const after=toes(opened,names);
  for(const [i,p] of after.entries())assert.ok(p.every((x,j)=>Math.abs(x-displayed[i][j])<1e-8));
 }finally{await opened.dispose();}
});

test('Wander admission projects both active and held areas in the authored placement',async()=>{
 const f=await fixture(),op=f.entry.operations;
 try{
  await op.action({kind:'wander'});op.pause();
  const active=await f.saved();
  await op.action({kind:'preview'});
  const held=await f.saved(),edge=[.5,.5,.5,.5];
  for(const [setup,area] of [[active,active.wander.area],[held,held.held_wander_area]]){
   const upright=area.quaternion;
   area.quaternion=edge;
   for(const action of ['preview','wander']){
    setup.action=action;
    await assert.rejects(prepareWalkingSetup(setup,{loadSources:f.loadSources}),/collapsed projected footprint/);
    await assert.rejects(f.open(setup),/collapsed projected footprint/);
   }
   setup.transform={position:[0,0,0],quaternion:edge,scale:[1,1,1]};
   await prepareWalkingSetup(setup,{loadSources:f.loadSources});
   area.quaternion=upright;
   await assert.rejects(prepareWalkingSetup(setup,{loadSources:f.loadSources}),/collapsed projected footprint/);
  }
 }finally{await f.entry.dispose();}
});

test('A damaged digest on the original choice cannot replace either scene',async()=>{
 const f=await fixture({samePrompt:true});
 try{
  const creature=await f.saved();
  assert.equal(creature.motions[0].id,'initial');
  creature.motions[0].motion_sha256='0'.repeat(64);
  const deps={loadSources:f.loadSources};
  await assert.rejects(prepareWalkingSetup(creature,deps),/assigned motion digest/i);
  await assert.rejects(f.open(creature),/assigned motion digest/i);
  await assert.rejects(openLivingSetup({...deps,inputs:{actors:[{id:'a',label:'Cat',creature}]},entry:{open(){assert.fail('Room was replaced');}}}),/assigned motion digest/i);
 }finally{await f.entry.dispose();}
});

test('A missing opening choice coexists with an alternative called initial',async()=>{
 const f=await fixture();
 let opened,again,room;
 try{
  const setup=await f.saved();
  setup.motions.shift();setup.motions[0].id='initial';
  await prepareWalkingSetup(setup,{loadSources:f.loadSources});
  opened=await f.open(setup);
  const initial=opened.read().assignedMotion.id;
  assert.notEqual(initial,'initial');
  await opened.operations.previewMotion({id:f.rows[1].id});
  assert.equal(opened.read().motion.id,'initial');
  await opened.operations.restoreMotion();
  assert.equal(opened.read().source.motionSha256,setup.motion_sha256);
  const saved=opened.operations.saveSetup();
  assert.equal(new Set(saved.motions.map(m=>m.id)).size,3);
  again=await f.open(saved);
  assert.equal(again.read().assignedMotion.id,initial);
  await again.operations.assignMotion({id:f.rows[1].id});
  assert.equal(again.operations.saveSetup().motion_sha256,f.rows[1].id);
  const host={controls:{document},scene:{open:async()=>({attach:async root=>{new THREE.Scene().add(root);return {id:'cat',root};},onFrame:()=>()=>{},redraw(){},readView:()=>({}),setView(){},dispose(){}})}};
  const openRoom=inputs=>openLivingSetup({inputs,loadSources:f.loadSources,entry:{open:(_,inputs)=>createLivingScene({host,inputs},{loadSources:f.loadSources})}});
  room=await openRoom({actors:[{id:'a',label:'Cat',creature:setup}]});
  await room.invoke('a','previewMotion',{id:f.rows[1].id});
  await room.invoke('a','restoreMotion');
  const next=room.operations.saveSetup();
  assert.equal(next.actors[0].creature.motion_sha256,setup.motion_sha256);
  await room.dispose();room=await openRoom(next);
  assert.equal(room.read().actors[0].state.assignedMotion.id,initial);
 }finally{await room?.dispose();await again?.dispose();await opened?.dispose();await f.entry.dispose();}
});

test('Walking during an audition keeps the new path and the suspended assigned sample',async()=>{
 const f=await fixture(),op=f.entry.operations;
 let opened;
 try{
  await op.assignMotion({id:f.rows[1].id});
  await op.action({kind:'wander'});op.pause();op.advance({seconds:.055});
  const prior=op.saveSetup().wander.motion;
  assert.ok(prior.elapsed>0);
  await op.previewMotion({id:f.rows[2].id});
  await op.action({kind:'wander'});op.pause();op.advance({seconds:.03});
  const live=f.entry.read().recipe.wander.motion;
  assert.notDeepEqual(live.path.position,prior.path.position);
  const setup=await f.saved(),saved=setup.wander.motion;
  assert.deepEqual(saved.path,live.path);
  assert.equal(saved.sourceKey,prior.sourceKey);
  assert.equal(saved.elapsed,prior.elapsed);
  await op.action({kind:'preview'});
  assert.deepEqual(op.saveSetup().held_wander,saved);
  await op.restoreMotion();
  assert.deepEqual(op.saveSetup().held_wander,saved);
  opened=await f.open(setup);
  assert.deepEqual(opened.operations.saveSetup().wander.motion,saved);
 }finally{await opened?.dispose();await f.entry.dispose();}
});

test('A moving audition carries assigned paw support and swing with the animal on Restore and Open',async()=>{
 const {room,other,reopen}=await groundedRoom();
 const step=r=>r.operations.saveSetup().actors[0].creature.wander.motion;
 const local=(path,[x,y,z])=>{
  const [u,v]=path.direction,dx=x-path.position[0],dz=z-path.position[1];
  return [v*dx-u*dz,y,u*dx+v*dz];
 };
 let setup;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  const prior=step(room);
  assert.ok(Object.values(prior.grounding.feet).some(f=>f.stance));
  assert.ok(Object.values(prior.grounding.feet).some(f=>f.step));
  await room.invoke('a','previewMotion',{id:other.id});
  await room.operations.advance({seconds:.13});
  const live=room.read().recipe.actors[0].creature.wander.motion;
  assert.notDeepEqual(live.path.position,prior.path.position);
  assert.notDeepEqual(live.path.direction,prior.path.direction);
  setup=room.operations.saveSetup();
  const saved=setup.actors[0].creature.wander.motion;
  assert.deepEqual(saved.path,live.path);
  assert.equal(saved.elapsed,prior.elapsed);
  assert.deepEqual(saved.grounding.legTimes,prior.grounding.legTimes);
  for(const [name,a] of Object.entries(prior.grounding.feet)){
   const b=saved.grounding.feet[name];
   assert.equal(a.stance,b.stance);
   for(const [p,q] of [[a.target,b.target],[a.anchor,b.anchor],[a.step?.start,b.step?.start],[a.step?.landing,b.step?.landing]])if(p){
    const old=local(prior.path,p),now=local(saved.path,q);
    assert.ok(old.every((x,i)=>Math.abs(x-now[i])<1e-9),name+' changed its placement relative to the actor');
   }
  }
  assert.deepEqual(step(room),saved);
  await room.invoke('a','restoreMotion');
  assert.deepEqual(step(room),saved);
 }finally{await room.dispose();}
 const opened=await reopen(setup);
 try{
  const saved=setup.actors[0].creature.wander.motion;
  assert.deepEqual(step(opened),saved);
  await opened.operations.advance({seconds:.1});
  assert.ok(step(opened).elapsed>saved.elapsed);
 }finally{await opened.dispose();}
});

test('Only the enabled room footprints consumed by each creature must project in its frame',async()=>{
 const f=await fixture(),op=f.entry.operations,edge=[.5,.5,.5,.5];
 try{
  await op.action({kind:'wander'});op.pause();
  const active=await f.saved();
  await op.action({kind:'preview'});
  const held=await f.saved();
  for(const creature of [active,held]){
   const transform=structuredClone(active.wander.area);
   const actor={id:'a',label:'Cat',places:[{zoneId:'field',enabled:true,preference:1}],creature};
   const inputs={actors:[actor],zones:[{id:'field',label:'Field',transform}]};
   let replacements=0;
   const open=()=>openLivingSetup({entry:{open:()=>++replacements},inputs,loadSources:f.loadSources});
   const upright=transform.quaternion;
   transform.quaternion=edge;
   await assert.rejects(open(),/collapsed projected footprint/);
   assert.equal(replacements,0);
   actor.places[0].enabled=false;
   await open();
   actor.places[0]={zoneId:'field',enabled:true,preference:0};
   await open();
   actor.places[0].preference=1;
   creature.transform.quaternion=edge;
   await open(); // actor and zone turn together
   transform.quaternion=upright;
   await assert.rejects(open(),/collapsed projected footprint/);
   assert.equal(replacements,3);
  }
 }finally{await f.entry.dispose();}
});

test('Conflicting file digests on an unselected motion cannot survive admission',async()=>{
 const f=await fixture();
 try{
  const creature=await f.saved(),other=creature.motions[1],deps={loadSources:f.loadSources};
  creature.motions.push({...other,id:'duplicate',motion_sha256:'0'.repeat(64)});
  await assert.rejects(prepareWalkingSetup(creature,deps),/motion digest mismatch/i);
  await assert.rejects(f.open(creature),/motion digest mismatch/i);
  await assert.rejects(openLivingSetup({...deps,inputs:{actors:[{id:'a',label:'Cat',creature}]},entry:{open(){assert.fail('Room replaced');}}}),/motion digest mismatch/i);
 }finally{await f.entry.dispose();}
});

test('Both selectors verify matching alternatives before changing the assigned journey',async()=>{
 const f=await fixture();
 try{
  const original=await f.saved();
  for(const change of [{seed:404},{prompt:'different'},{motion_data:'{}'},{prefix:'other.json'}]){
   const creature=structuredClone(original),next=creature.motions[1];
   creature.motions.push({...next,id:'sibling',...change});
   const opened=await f.open(creature),op=opened.operations;
   try{
    await op.action({kind:'wander'});op.pause();
    const saved=op.saveSetup();
    for(const select of [op.motion,op.assignMotion]){
     await assert.rejects(select({id:next.id}),/assigned motion/i);
     assert.deepEqual(op.saveSetup(),saved);
    }
   }finally{await opened.dispose();}
  }
 }finally{await f.entry.dispose();}
});

test('Grounded histories and remapped points are validated before a room replaces the scene',async()=>{
 const {room,loadSources}=await groundedRoom();
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  for(const held of [false,true]){
   if(held)await room.operations.setPreview({id:'a',preview:true});
   const original=room.operations.saveSetup();
   for(const corrupt of [
    ...['velocities','phaseVelocities'].flatMap(key=>[null,[1],[1,2,3],[1,'0']].map(v=>g=>{g[key]={'forelimb-left':v};})),
    g=>{g.velocities=[];},g=>{g.phaseVelocities='invalid';},
    g=>{Object.values(g.feet).find(f=>!f.stance).anchor={};}
   ]){
    const inputs=structuredClone(original),actor=inputs.actors[0].creature;
    corrupt((held?actor.held_wander:actor.wander.motion).grounding);
    await assert.rejects(openLivingSetup({inputs,entry:{open(){assert.fail('Room replaced');}},loadSources}),/invalid grounded walk snapshot/i);
   }
  }
 }finally{await room.dispose();}
});

test('Legacy empty leg histories can travel and resume without interpreting extension data as feet',async()=>{
 const {room,other,reopen}=await groundedRoom();
 let opened,again;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  const setup=room.operations.saveSetup(),g=setup.actors[0].creature.wander.motion.grounding;
  delete g.velocities;g.phaseVelocities={extra:'annotation'};g.feet.extra='annotation';
  opened=await reopen(setup);
  await opened.invoke('a','previewMotion',{id:other.id});
  await opened.operations.advance({seconds:.13});
  const saved=opened.operations.saveSetup();
  await opened.invoke('a','restoreMotion');
  const journey=saved.actors[0].creature.wander.motion;
  assert.notDeepEqual(journey.path.position,setup.actors[0].creature.wander.motion.path.position);
  assert.equal(journey.grounding.feet.extra,'annotation');
  again=await reopen(saved);
  await again.operations.advance({seconds:.08});
  assert.notDeepEqual(again.operations.saveSetup().actors[0].creature.wander.motion.path.position,journey.path.position);
 }finally{await again?.dispose();await opened?.dispose();await room.dispose();}
});

test('A supplied held journey cannot silently disappear',async()=>{
 const f=await fixture();
 try{
  const setup=await f.saved();
  setup.held_wander=false;
  await assert.rejects(prepareWalkingSetup(setup,{loadSources:f.loadSources}),/wander snapshot/i);
 }finally{await f.entry.dispose();}
});

for(const held of [false,true])test('A saved '+(held?'held':'active')+' grounded journey must restore its step, never initialize new feet',async()=>{
 const {room,loadSources}=await groundedRoom();
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  if(held)await room.operations.setPreview({id:'a',preview:true});
  const saved=room.operations.saveSetup();
  for(const value of [false,0,'',null,undefined]){
   const inputs=structuredClone(saved),actor=inputs.actors[0].creature;
   const motion=held?actor.held_wander:actor.wander.motion;
   if(value===undefined)delete motion.grounding;else motion.grounding=value;
   await assert.rejects(openLivingSetup({inputs,loadSources,entry:{open(){assert.fail('Room replaced instead of rejecting missing paw state');}}}),/invalid grounded walk snapshot/i);
   assert.deepEqual(room.operations.saveSetup(),saved);
  }
 }finally{await room.dispose();}
});

for(const [key,value] of [['recordedAt',1798246650241],['extra',{toString:'notes'}]])test('Paw clocks and contact targets ignore '+key+' on the next step',async()=>{
 const {room,reopen}=await groundedRoom();
 let opened;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  const step=r=>r.operations.saveSetup().actors[0].creature.wander.motion;
  const inputs=room.operations.saveSetup(),g=inputs.actors[0].creature.wander.motion.grounding;
  assert.ok(Object.values(g.feet).some(f=>!f.stance));
  g.legTimes[key]=value;
  opened=await reopen(inputs);
  for(const r of [opened,room])await r.operations.advance({seconds:.08});
  const actual=step(opened),expected=step(room);
  assert.deepEqual(actual.grounding.legTimes[key],value);
  delete actual.grounding.legTimes[key];
  assert.deepEqual(actual,expected);
 }finally{await opened?.dispose();await room.dispose();}
});

test('A turned upright creature can reopen its own exact grounded step',async()=>{
 const {room,reopen}=await groundedRoom(4*Math.PI/180);
 let saved;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  saved=room.operations.saveSetup();
 }finally{await room.dispose();}
 const opened=await reopen(saved);
 try{
  const creature=opened.operations.saveSetup().actors[0].creature;
  assert.deepEqual(creature.transform,saved.actors[0].creature.transform);
  assert.deepEqual(creature.wander.motion,saved.actors[0].creature.wander.motion);
 }finally{await opened.dispose();}
});

// This is the original path-only start format. No step has been taken, so
// the first four contacts must be initialized before the first save.
test('An unstarted legacy path initializes feet once and resumes the same next step',async()=>{
 const {room,reopen,loadSources}=await groundedRoom();
 const saved=room.operations.saveSetup(),c=saved.actors[0].creature;
 await room.dispose();
 const area={center:[0,0],radii:[9,6],yaw:0};
 c.action='wander';
 c.wander={area:saved.zones[0].transform,motion:{schema:'kaminos.creature-wander-motion.v1',
  sourceKey:c.motion_sha256+':'+(await loadSources(c)).source.frameSha256,elapsed:0,heldFrame:null,travel:'source',
  path:{schema:'kaminos.creature-wander-path.v1',areas:[{id:'field',preference:1,area}],zoneId:'field',area,
   points:[[0,0],[0,-1],[2,2]],offset:0,distance:0,rng:567894474,entry:false,segments:1,direction:[0,-1]}}};
 for(const patch of [{elapsed:.1},{heldFrame:1},{grounding:false},{grounding:null},{path:{...c.wander.motion.path,distance:.1}}]){
  await assert.rejects(prepareWalkingSetup({...c,wander:{...c.wander,motion:{...c.wander.motion,...patch}}},{loadSources}),/invalid grounded walk snapshot/i);
 }
 const initial=await reopen(saved);
 const step=r=>r.operations.saveSetup().actors[0].creature.wander.motion;
 const started=initial.operations.saveSetup();
 let expected;
 try{
  const motion=step(initial);
  assert.equal(motion.path.schema,'kaminos.creature-wander-locomotion.v1');
  assert.equal(Object.keys(motion.grounding.feet).length,4);
  const damaged=structuredClone(started.actors[0].creature);
  delete damaged.wander.motion.grounding;
  await assert.rejects(prepareWalkingSetup(damaged,{loadSources}),/invalid grounded walk snapshot/i);
  await initial.operations.advance({seconds:.08});expected=step(initial);
 }finally{await initial.dispose();}
 const recovered=await reopen(started);
 try{
  await recovered.operations.advance({seconds:.08});
  assert.deepEqual(step(recovered),expected);
 }finally{await recovered.dispose();}
});

for(const automatic of [false,true])test('Open stages '+(automatic?'automatic':'explicit')+' fresh grounded motion before handing over the room',async()=>{
 const {room,loadSources,reopen}=await groundedRoom();
 const saved=room.operations.saveSetup(),c=saved.actors[0].creature;
 saved.running=automatic;
 c.action=automatic?'preview':'wander';
 const tilted=structuredClone(saved);
 tilted.actors[0].creature.transform.quaternion=new THREE.Quaternion().setFromEuler(new THREE.Euler(4*Math.PI/180,0,0)).toArray();
 try{
  await assert.rejects(openLivingSetup({inputs:tilted,loadSources,entry:{open(){assert.fail('Open discarded the room before trying fresh Wander');}}}),/upright authored placement/);
  if(automatic){
   for(const patch of [{preview:true},{active:false},{places:[]}]){
    const dormant=structuredClone(tilted);
    Object.assign(dormant.actors[0],patch);
    await openLivingSetup({inputs:dormant,loadSources,entry:{open(){}}});
   }
  }
 }finally{await room.dispose();}
 const fresh=await reopen(saved);
 try{
  const motion=fresh.operations.saveSetup().actors[0].creature.wander.motion;
  assert.equal(Object.keys(motion.grounding.feet).length,4);
 }finally{await fresh.dispose();}
});

for(const held of [false,true])test('A '+(held?'held':'moving')+' airborne paw needs its pending swing even when the initial target survives',async()=>{
 const {room,loadSources}=await groundedRoom();
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  if(held)await room.operations.setPreview({id:'a',preview:true});
  const saved=room.operations.saveSetup();
  for(const missing of [true,false]){
   const inputs=structuredClone(saved),c=inputs.actors[0].creature;
   const feet=Object.values((held?c.held_wander:c.wander.motion).grounding.feet);
   const airborne=feet.find(f=>!f.stance);
   assert.ok(airborne?.step);
   assert.ok(feet.some(f=>f.stance&&f.step===null));
   if(missing)delete airborne.step;else airborne.step=null;
   await assert.rejects(openLivingSetup({inputs,loadSources,entry:{open(){assert.fail('Open accepted an airborne paw without a plan');}}}),/invalid grounded walk snapshot/i);
   assert.deepEqual(room.operations.saveSetup(),saved);
  }
 }finally{await room.dispose();}
});


test('An automatic replacement with tilted support leaves the running actor and step intact',async()=>{
 const {room}=await groundedRoom();
 try{
  const replace=creature=>room.operations.replace({id:'a',creature});
  const preview={...room.operations.saveSetup().actors[0].creature,action:'preview'};
  await room.operations.setRunning({running:true});
  const before=room.operations.saveSetup();
  const tilted={...preview,transform:{...preview.transform,quaternion:new THREE.Quaternion().setFromEuler(new THREE.Euler(4*Math.PI/180,0,0)).toArray()}};
  await assert.rejects(replace(tilted),/upright authored placement/);
  assert.deepEqual(room.operations.saveSetup(),before);
  await room.operations.setRunning({running:false});
  await room.operations.advance({seconds:.08});
  const step=room.operations.saveSetup().actors[0].creature.wander.motion;
  // A turn in place can advance the heading before the clip clock.
  assert.notDeepEqual(step.path,before.actors[0].creature.wander.motion.path);
  assert.notDeepEqual(step.grounding.feet,before.actors[0].creature.wander.motion.grounding.feet);
 }finally{await room.dispose();}
});

for(const held of [false,true])test('The physical contact rate of a '+(held?'held':'moving')+' step must survive Open',async()=>{
 const {room,loadSources,reopen}=await groundedRoom();
 const journey=setup=>{
  const c=setup.actors[0].creature;
  return held?c.held_wander:c.wander.motion;
 };
 let saved;
 try{
  await room.operations.setPreview({id:'a',preview:false});
  await room.operations.advance({seconds:.2});
  if(held)await room.operations.setPreview({id:'a',preview:true});
  saved=room.operations.saveSetup();
  for(const rate of [null,undefined,false,'1',-.1,1.1]){
   const inputs=structuredClone(saved);
   if(rate===undefined)delete journey(inputs).contactRate;else journey(inputs).contactRate=rate;
   await assert.rejects(openLivingSetup({inputs,loadSources,entry:{open(){assert.fail('Open silently replaced a saved gait rate');}}}),/invalid physical gait rate/i);
   assert.deepEqual(room.operations.saveSetup(),saved);
  }
 }finally{await room.dispose();}
 for(const rate of [0,.385797466419597,1]){
  journey(saved).contactRate=rate;
  const next=await reopen(saved);
  try{
   assert.equal(journey(next.operations.saveSetup()).contactRate,rate);
   if(held)await next.operations.setPreview({id:'a',preview:false});
   assert.equal(next.operations.saveSetup().actors[0].creature.wander.motion.contactRate,rate);
  }finally{await next.dispose();}
 }
});

for(const plain of [true,false])test('Returning to the original take supersedes a pending Open through the '+(plain?'selector':'workspace'),async()=>{
 const {entry,rows}=await fixture({plain});
 try{
  const {motion,previewMotion,assignMotion,restoreMotion,saveSetup}=entry.operations;
  const check=entry.guardReplacement();
  await motion({id:rows[0].id});
  await assert.rejects(motion({id:'missing'}),/unknown retained/i);
  if(!plain){
   await previewMotion({id:rows[1].id});
   await restoreMotion();
   await previewMotion({id:rows[1].id});
  }
  check();
  const choose=plain?motion:assignMotion;
  await choose({id:rows[1].id});
  assert.equal(saveSetup().motion_sha256,rows[1].id);
  if(!plain)await previewMotion({id:rows[0].id});
  await choose({id:rows[0].id});
  assert.equal(saveSetup().motion_sha256,rows[0].id);
  assert.throws(check,/motion.*changed/i);
  entry.guardReplacement()();
 }finally{await entry.dispose();}
});

test('Open keeps the assigned take even when the new assignment was previously just a preview',async()=>{
 const {entry,rows}=await fixture();
 try{
  const check=entry.guardReplacement();
  await entry.operations.previewMotion({id:rows[1].id});
  check();
  assert.equal(entry.operations.saveSetup().motion_sha256,rows[0].id);
  await entry.operations.assignMotion({id:rows[1].id});
  assert.equal(entry.operations.saveSetup().motion_sha256,rows[1].id);
  assert.throws(check,/motion.*changed/i);
  entry.guardReplacement()();
 }finally{await entry.dispose();}
});

test('Open keeps the current motion assignment while loading but allows an audition or a superseded request',async()=>{
 const f=await fixture(),{entry,rows}=f;
 try{
  const check=entry.guardReplacement();
  f.hold('A');
  const assigning=entry.operations.assignMotion({id:rows[1].id});
  try{
   assert.throws(check,/motion.*loading/i);
   await entry.operations.previewMotion({id:rows[2].id});
   check();
  }finally{f.release();}
  assert.equal((await assigning).status,'superseded');
  assert.equal(entry.operations.saveSetup().motion_sha256,rows[0].id);
 }finally{await entry.dispose();}
});
