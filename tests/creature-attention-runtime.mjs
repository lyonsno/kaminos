// kaminos-test: node
import {createWorkbenchFrameService} from '../src/workbench-scene-host.mjs';
import {test} from 'node:test';
import {createLivingScene,openLivingSetup} from '../experiments/creature-motion/living-scene.experiment.mjs';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createWalkingCreature} from '../experiments/creature-motion/walking.experiment.mjs';
import {createEncounterWorld} from '../experiments/creature-motion/encounters.mjs';

// The joined walking creature: attention follows the cast that is actually
// applied, and switching attention off while paused clears the turn at once.
class Element {
 constructor(){this.children=[];this.style={};this.value='0';this.checked=true;}
 append(...nodes){this.children.push(...nodes);} prepend(...nodes){this.children.unshift(...nodes);} setAttribute(){} remove(){} dispatchEvent(){}
}
const document={createElement:()=>new Element(),getElementById:()=>null};
const names=['pelvis','spine-chest','neck','head','head-end'],parentIndex=[-1,0,1,2,3];
const positions=[[0,0,0],[0,0,-1],[0,.2,-1.4],[0,.3,-1.8],[0,.35,-2.1]];
const at=p=>[[1,0,0,p[0]],[0,1,0,p[1]],[0,0,1,p[2]],[0,0,0,1]];
const bones=names.map((name,i)=>({name,parent:parentIndex[i]<0?null:names[parentIndex[i]],restMatrix:at(positions[i]),tail:[0,0,-.1]}));
const channels=['fixed',...names];
// A cast whose front-most head vertices lean to one side by `lean`.
function skin(lean,digit){
 const head=400,vertices=3+head,rest=new Float32Array(vertices*3),weights=new Float32Array(vertices*channels.length);
 rest.set([0,0,0,1,0,0,0,1,0]);for(let v=0;v<3;v++)weights[v*channels.length+1]=1;
 for(let i=0;i<head;i++){const t=i/head,v=3+i;rest.set([lean*t,.3,-1.8-.4*t],v*3);weights[v*channels.length+channels.indexOf('head')]=1;}
 return {manifest:{bones,channels,vertices,triangles:1},rest,weights,triangles:new Uint32Array([0,1,2]),source:{caseSha256:digit.repeat(64)}};
}
const frames=60,motion={frames,joints:names.length,skeleton:{fps:30,jointNames:names,parents:parentIndex},
 positions:Array.from({length:frames},(_,f)=>positions.map(p=>[p[0],p[1],p[2]-.01*f]).flat()).flat(),localRotations:Array(frames*names.length).fill([1,0,0,0]).flat()};
const base=skin(0,'c'),casts={c:base,d:skin(.4,'d'),e:skin(-.4,'e')};
const data={...base,frame:{canonicalWorldToSourceNormalized:at([0,0,0]),bones},motion,source:{motionSha256:'a'.repeat(64),frameSha256:'b'.repeat(64),caseSha256:'c'.repeat(64)}};
const choices=['c','d','e'].map(digit=>({cast:digit,label:digit,attachment:'x',case:`case-${digit}`,case_sha256:digit.repeat(64)}));
let callback=null;const scene=new THREE.Scene();
const prop=new THREE.Mesh(new THREE.BoxGeometry(.2,.2,.2));prop.position.set(.9,.3,-2.6);prop.userData.kaminosSceneObject={id:'prop',label:'Prop'};scene.add(prop);scene.updateMatrixWorld(true);
const session={async attach(root){scene.add(root);return {id:root.uuid,root,owned:true};},onFrame(fn){callback=fn;return ()=>callback=null;},redraw(){},setView(){},readView:()=>({position:[4,2,4],target:[0,0,0]}),async dispose(){callback=null;}};
const host={controls:{document},scene:{open:async()=>session,refreshPresentation(){}}};
const deferred=new Map();
const dependencies={loadSources:async()=>data,loadSkin:input=>new Promise(resolve=>deferred.set(input.case_sha256[0],()=>resolve(casts[input.case_sha256[0]])))};
const inputs={blend_frames:0,radius:4,case:'case-c',case_sha256:'c'.repeat(64),choices,attention:{interests:[{object:'prop',interest:1}]}};
const oldWindow=globalThis.window;globalThis.window={};
try{
 const creature=await createWalkingCreature({host,inputs},dependencies);
 const profileOf=()=>creature.read().attention.profile.forward;
 // R1: the older request finishes last but is superseded; attention must use
 // the cast that was actually applied to the body.
 const first=creature.operations.skin({cast:'d',attachment:'x'}),second=creature.operations.skin({cast:'e',attachment:'x'});
 await Promise.resolve();deferred.get('e')();deferred.get('d')();
 const results=await Promise.all([first,second]);
 assert.deepEqual(results.map(r=>r.status),['superseded','applied']);
 assert.equal(creature.read().currentSkin.current.cast,'e');
 assert.equal(creature.read().attention.profileCaseSha256,'e'.repeat(64),'attention profile belongs to the applied cast');
 assert.ok(profileOf()[0]<-.1,`muzzle measured from the applied cast leans its way (${profileOf()})`);

 // R2: acquire, pause, switch attention off — the turn leaves the body now,
 // with no seek, advance or play, and the paused frame is kept.
 creature.operations.play();for(let i=0;i<45;i++){scene.updateMatrixWorld(true);callback?.({deltaSeconds:1/30});}
 assert.ok(creature.read().attention.weight>.8,`attention blended in (${creature.read().attention.weight})`);
 creature.operations.pause();
 const head=()=>(creature.inspect??window.kaminosWalkingCreature)().boneWorld.find(b=>b.name==='head').matrix;
 const turned=head(),frame=creature.read().playback.frame,turnedVertices=(creature.inspect??window.kaminosWalkingCreature)().vertices;
 creature.operations.attention({enabled:false});
 const state=creature.read();
 assert.equal(state.playback.status,'paused');assert.equal(state.playback.frame,frame,'paused frame is unchanged');
 assert.equal(state.attention.enabled,false);
 const local=(creature.inspect??window.kaminosWalkingCreature)().boneWorld.find(b=>b.name==='head');
 assert.ok(head().some((v,i)=>Math.abs(v-turned[i])>1e-6),'disabling removes the head turn immediately');
 const q=new THREE.Quaternion();new THREE.Matrix4().fromArray(local.matrix).decompose(new THREE.Vector3(),q,new THREE.Vector3());
 assert.ok(q.angleTo(new THREE.Quaternion())<1e-9,'head returns to the unmodified source orientation');
 assert.ok((creature.inspect??window.kaminosWalkingCreature)().vertices.some((v,i)=>Math.abs(v-turnedVertices[i])>1e-6),'the deformed body follows');
 await creature.dispose();

 // Attention may hold locomotion without pausing the creature's observation
 // clock. Exercise the real walking consumer, source adapter and flame bridge.
 const emitter=new THREE.Object3D();emitter.userData.kaminosSceneObject={id:'flame-emitter'};emitter.position.set(.8,.4,-2.5);scene.add(emitter);
 let fire={active:false,paused:false},notify=null;
 window.kaminosFlameWorkbench={open:async()=>({read:()=>({...fire}),subscribe:fn=>{notify=fn;return ()=>notify=null;}})};
 const walker=await createWalkingCreature({host,inputs:{...inputs,choices:[],attention:{interests:[],flame:{interest:1}}}},dependencies);
 await Promise.resolve();
 await walker.operations.action({kind:'wander'});
 const step=seconds=>{for(let i=0;i<Math.round(seconds*30);i++){scene.updateMatrixWorld(true);callback?.({deltaSeconds:1/30});}};
 step(2);fire.active=true;notify();step(.1);
 assert.equal(walker.read().attention.focus?.id,'flame-emitter','a fresh look has begun before cessation');
 fire.active=false;notify();step(1/30);
 assert.equal(walker.read().attention.arrested,true,'the actual flame bridge requests an arrest');
 const before=walker.read(),poseBefore=walker.pose({bones:['pelvis','spine-chest','head']});
 step(.25);
 const during=walker.read(),poseDuring=walker.pose({bones:['pelvis','spine-chest','head']});
 assert.equal(during.playback.status,'playing','an attention hold does not change the authored Run/Pause choice');
 assert.equal(during.playback.frame,before.playback.frame,'the stride sample is held');
 assert.deepEqual(poseDuring.bones.slice(0,2),poseBefore.bones.slice(0,2),'pelvis and chest do not travel or animate during arrest');
 assert.ok(poseDuring.bones[2].matrix.some((v,i)=>Math.abs(v-poseBefore.bones[2].matrix[i])>1e-5),'head scanning continues while the stride is held');
 step(4);
 assert.equal(walker.read().attention.arrested,false,'the independent attention clock releases locomotion');
 assert.notDeepEqual(walker.pose({bones:['pelvis']}).bones,poseBefore.bones.slice(0,1),'walking resumes without a user play command');
 await walker.dispose();assert.equal(notify,null,'dispose removes the flame subscription');

 // FC-1: exercise rejected and disappearing probes through the actual timer
 // bridge. Missing observations must not become long exposure at the old level.
 const timers={set:globalThis.setInterval,clear:globalThis.clearInterval};let poll;
 globalThis.setInterval=fn=>{poll=fn;return {testTimer:true};};globalThis.clearInterval=()=>{};
 let sampled;
 try{
  fire={active:true,paused:false};let power=1,reject=false;
  const probe={sample:async points=>{if(reject)throw Error('probe unavailable');return {status:'effective',source:{power},values:points.map(()=>({luminance:.1*power}))};}};
  window.kaminosFireLightProbe=probe;
  sampled=await createWalkingCreature({host,inputs:{...inputs,choices:[],attention:{interests:[],flame:{interest:1}}}},dependencies);await Promise.resolve();
  await sampled.operations.action({kind:'wander'});
  const tick=()=>{for(let i=0;i<8;i++){scene.updateMatrixWorld(true);callback?.({deltaSeconds:1/30});}};
  await poll();reject=true;tick();await poll();
  assert.equal(sampled.read().attention.light.status,'unavailable','FC-1: a rejected probe lowers sensory status');
  for(let i=0;i<119;i++){tick();await poll();}
  reject=false;power=8;for(let i=0;i<8;i++){tick();await poll();}
  power=1;for(let i=0;i<16;i++){tick();await poll();}
  const faded=sampled.read().attention.history.find(e=>e.kind==='interrupt'&&e.cause==='light faded');
  assert.ok(faded&&faded.familiarity<.2,'FC-1: failed polls did not teach the old power as a familiar destination');
  delete window.kaminosFireLightProbe;tick();await poll();
  assert.equal(sampled.read().attention.light.status,'unavailable','a disappearing probe also breaks observation continuity');
 }finally{await sampled?.dispose();globalThis.setInterval=timers.set;globalThis.clearInterval=timers.clear;delete window.kaminosFireLightProbe;}

 // Actual timer -> source-state onset -> retained motion consumer. The light
 // probe deliberately keeps its cached lit output while the source is off,
 // matching the native volume-toggle observation from the room.
 for(const engage of [false,true]){
 let onsetWalker,onsetPoll;const savedTimers={set:globalThis.setInterval,clear:globalThis.clearInterval};
 globalThis.setInterval=fn=>{onsetPoll=fn;return {};};globalThis.clearInterval=()=>{};
 try{
  fire={active:false,paused:false};
  window.kaminosFireLightProbe={sample:async points=>({status:'effective',source:{power:700},values:points.map(()=>({luminance:.08}))})};
  onsetWalker=await createWalkingCreature({host,inputs:{...inputs,choices:[],attention:{engage,interests:[],flame:{interest:1}}}},dependencies);await Promise.resolve();
  await onsetWalker.operations.action({kind:'wander'});
  const advance=seconds=>{for(let i=0;i<Math.round(seconds*60);i++){scene.updateMatrixWorld(true);callback?.({deltaSeconds:1/60});}};
  advance(.1); // OS-1: source transition precedes the first successful poll.
  fire.active=true;notify();advance(.1);await onsetPoll();advance(1/60);
  assert.ok(onsetWalker.read().attention.startle,'real timer bridge reads onset despite cached light while off');
  const before=onsetWalker.read(),pose=onsetWalker.pose({bones:['pelvis','spine-chest']});
  advance(.1);
  assert.equal(onsetWalker.read().playback.frame,before.playback.frame,'startle holds retained stride');
  assert.deepEqual(onsetWalker.pose({bones:['pelvis']}).bones,pose.bones.slice(0,1),'root does not slide during recoil');
  assert.notDeepEqual(onsetWalker.pose({bones:['spine-chest']}).bones,pose.bones.slice(1),'chest expresses the pulse while stride is held');
  advance(3);assert.equal(onsetWalker.read().attention.startle,null);
  if(engage){assert.equal(onsetWalker.read().action.engagement.phase,'cautious','strong native light bridge onset extends caution beyond recoil');advance(5);}
  assert.ok(onsetWalker.read().action.motion.elapsed>before.action.motion.elapsed,'autonomous walking resumes');
  if(engage){onsetWalker.operations.pause();onsetWalker.operations.engagement({enabled:false});assert.equal(onsetWalker.read().action.engagement.phase,'wandering');assert.equal(onsetWalker.read().action.motion.path.status,'wandering');assert.equal(onsetWalker.read().recipe.attention.engage,false);}

 }finally{await onsetWalker?.dispose();globalThis.setInterval=savedTimers.set;globalThis.clearInterval=savedTimers.clear;delete window.kaminosFireLightProbe;}

 }
 // RC-1: editing a currently inspected source restarts pursuit through the
 // real attention, live root and retained-gait consumer, without the old timer.
 for(const gradual of [false,true]){
 fire={active:true,paused:false};emitter.position.set(0,.4,-4);scene.updateMatrixWorld(true);
 const curious=await createWalkingCreature({host,inputs:{...inputs,choices:[],actor_root:'live',attention:{engage:true,interests:[],flame:{interest:1}}}},dependencies);await Promise.resolve();
 try{
  await curious.operations.action({kind:'wander'});
  const tick=()=>{scene.updateMatrixWorld(true);callback?.({deltaSeconds:1/30});};
  let elapsed=0;while(elapsed<9&&curious.read().action.engagement.phase!=='inspecting'){tick();elapsed+=1/30;}
  assert.equal(curious.read().action.engagement.phase,'inspecting','fixture reaches the observed source');
  if(gradual){for(let i=0;i<50;i++){emitter.position.z-=.03;tick();}for(let i=0;i<16;i++)tick();}
  else{emitter.position.z-=1.5;for(let i=0;i<66;i++)tick();}
  assert.equal(curious.read().action.engagement.phase,'approaching',`RC-1: old inspection timer cannot end pursuit after a ${gradual?'gradual':'single-jump'} observed source edit`);
 }finally{await curious.dispose();}
 }

 // PHYSICAL-02: the collision consumer must see both resolved gaze and chest
 // recoil, without presenting speculative poses or advancing perception twice.
 for(const response of ['physical','admission']){
  const world=createEncounterWorld({response,avoidance:false}),context=world.actor('attention');let proposed,poll,walker;
  const timers={set:globalThis.setInterval,clear:globalThis.clearInterval};
  globalThis.setInterval=fn=>{poll=fn;return {};};globalThis.clearInterval=()=>{};
  const supportFactory=()=>{let palette;return {update(m){palette=m;},flush(){},dispose(){},read:()=>({backend:'instrumented-support'}),movementCores(m=palette){return [[2,[0,0,-1]],[4,[0,.3,-2]]].map(([channel,rest])=>{const p=new THREE.Vector3(...rest).applyMatrix4(new THREE.Matrix4().fromArray(m[channel])).toArray();return {a:p,b:[...p],radius:.1};});}};};
  try{
   fire={active:false,paused:false};emitter.position.set(.8,.4,-2.5);scene.updateMatrixWorld(true);
   window.kaminosFireLightProbe={sample:async points=>({status:'effective',source:{power:700},values:points.map(()=>({luminance:.08}))})};
   walker=await createWalkingCreature({host,inputs:{...inputs,choices:[],deformation:'gpu',action:'wander',play:false,attention:{interests:inputs.attention.interests,flame:{interest:1}}}},{...dependencies,loadGpuDeformer:async()=>supportFactory,encounterContext:{...context,steer:({direction})=>({direction,distanceScale:0}),limit:input=>{proposed=input.nextBody;return {fraction:1};}}});
   walker.operations.play();
   const tick=()=>{scene.updateMatrixWorld(true);const updates=walker.read().skin.updates,observation=world.beginStep();callback({deltaSeconds:1/30,observation});world.finishStep();
    const body=walker.operations.encounterBody(),shapes=response==='physical'?world.read().physics.shapes.map(s=>s.position):proposed.movementCores.map(s=>s.a);
    for(let i=0;i<shapes.length;i++)assert.ok(Math.hypot(...shapes[i].map((x,j)=>x-body.movementCores[i].a[j]))<1e-7,`PHYSICAL-02: ${response} support excludes resolved attention`);
    assert.ok(walker.read().skin.updates-updates<=1,'A proposed pose must not publish extra deformation updates');
   };
   for(let i=0;i<45;i++)tick();
   assert.ok(walker.read().attention.weight>.8,'Held-gait fixture must actually look at the prop');
   const chestBefore=walker.pose({bones:['spine-chest']});
   fire.active=true;notify();for(let i=0;i<3;i++)tick();await poll();tick();
   assert.ok(walker.read().attention.startle,'Fixture must actually invoke chest recoil');
   assert.notDeepEqual(walker.pose({bones:['spine-chest']}).bones,chestBefore.bones,'Chest overlay must change the presented support');
  }finally{await walker?.dispose();world.dispose();globalThis.setInterval=timers.set;globalThis.clearInterval=timers.clear;delete window.kaminosFireLightProbe;}
 }
 // One peer enters the sightline before a turn. A second callback cannot
 // rewrite the sample taken at the start of the shared physical interval.
 {
  const world=createEncounterWorld({response:'physical',avoidance:false});
  const goal=[3,-5],area={center:[0,0],radii:[10,10],yaw:0};
  const wander={area:{position:[0,0,0],quaternion:[0,0,0,1],scale:[10,1,10]},motion:{
   schema:'kaminos.creature-wander-motion.v1',sourceKey:data.source.motionSha256+':'+data.source.frameSha256,
   elapsed:0,heldFrame:null,contactRate:1,travel:'source',path:{schema:'kaminos.creature-wander-locomotion.v1',
   area,position:[0,0],direction:[0,-1],goal,destination:goal,rng:7,distance:0,segments:1,bodyLength:1.8,referenceSpeed:.3}}};
  const setup={...inputs,choices:[],action:'wander',play:false,wander,attention:{interests:[],peers:true,engage:true}};
  const amber=await createWalkingCreature({host,inputs:setup},{...dependencies,encounterContext:world.actor('amber')});
  let x=0;
  const release=world.actor('ochre').register(()=>({mounted:true,position:[x,-2.1],radius:.6,direction:[1,0],speed:0,
   capsules:[{a:[x,.3,-2.1],b:[x,.3,-2.1],radius:.6}]}));
  const step=async(afterSample=()=>{})=>{
   scene.updateMatrixWorld(true);const observation=world.beginStep();afterSample();
   await amber.operations.advance({seconds:1/30,observation});world.finishStep();
   const state=amber.read();
   assert.deepEqual(state.recipe.wander.motion.path.destination,goal,'Watching a peer must keep the original destination');
   return state;
  };
  try{
   const before=amber.read().action.motion.path;
   const held=await step(()=>{x=.1;});
   assert.deepEqual(held.attention.perceived.map(p=>[p.id,p.point]),[['creature:ochre',[0,.3,-2.1]]]);
   assert.equal(held.action.engagement.phase,'yielding');
   assert.equal(held.action.engagement.speedScale,0);
   assert.ok(world.read().physics.steps>=4);assert.equal(world.read().physics.contacts.length,0);
   assert.deepEqual(held.action.motion.path.position,before.position);
   assert.deepEqual(held.action.motion.path.direction,before.direction,'Braking travel alone still lets a held actor turn');
   const next=await step();assert.equal(next.action.engagement.phase,'yielding');
   x=1.6;const clear=await step();
   assert.equal(clear.action.engagement.phase,'resuming');assert.equal(clear.action.engagement.reason,'observed route clear');
   assert.ok(clear.action.engagement.speedScale>0&&clear.action.engagement.speedScale<1);
   let resumed=clear;
   for(let i=0;i<13;i++){
    const previous=resumed;resumed=await step();
    assert.ok(resumed.action.engagement.speedScale>=previous.action.engagement.speedScale);
    assert.ok(resumed.action.motion.path.distance>previous.action.motion.path.distance);
   }
   assert.equal(resumed.action.engagement.speedScale,1);assert.ok(resumed.action.motion.path.distance>0);
   assert.ok(resumed.action.motion.path.direction[0]>0);
   amber.operations.engagement({enabled:false});await step();
   amber.operations.engagement({enabled:true});amber.operations.attention({enabled:false});await step();
  }finally{release();await amber.dispose();world.dispose();}
  // Exercise the shared actor and clock path. An exact step and a live
  // callback must begin with the same animals, independent of file order.
  async function crossing({service,beforeSource,alternate=false,running=false,moving=false,reverse=false,x=.35,z=-1.8,target=goal,across=false}={}){
   const places=[{zoneId:'field',enabled:true,preference:1}],creature=structuredClone(setup);
   if(alternate)creature.motions=[{id:'next',label:'Next walk',motion:'next.json',motion_sha256:'f'.repeat(64)}];
   Object.assign(creature.wander.motion.path,{goal:target,destination:target});
   const actors=[{id:'amber',label:'Amber',places,creature},{id:'ochre',label:'Ochre',active:moving,places,
    creature:{blend_frames:0,action:'wander',transform:{position:[x,0,z],quaternion:[0,0,0,1],scale:[1,1,1]}}}];
   if(across){
    const journey=structuredClone(wander);
    Object.assign(journey.motion.path,{direction:[1,0],goal:[5,0],destination:[5,0]});
    actors[1].creature.wander=journey;
   }
   const recipe={encounters:{response:'physical',avoidance:false},running,zones:[{id:'field',label:'Field',transform:wander.area}],actors:reverse?actors.reverse():actors};
   const sceneHost=service?{...host,scene:{...host.scene,open:async()=>({...session,onFrame:service.onFrame})}}:host;
   const loadSources=async input=>{
    await beforeSource?.();
    if(alternate&&input.motion==='next.json')return {...data,source:{...data.source,motionSha256:'f'.repeat(64)}};
    return dependencies.loadSources(input);
   };
   const room=await openLivingSetup({inputs:recipe,loadSources:dependencies.loadSources,entry:{
    open:(_,inputs)=>createLivingScene({host:sceneHost,inputs},{...dependencies,loadSources})}});
   const read=(id='amber')=>room.read().actors.find(row=>row.id===id).state;
   let timestamp=0;
   const tick=async()=>{
    scene.updateMatrixWorld(true);
    if(room.read().running||read().action.kind==='preview'){
     if(service){service.tick(timestamp);timestamp+=33;service.tick(timestamp);}
     else callback({deltaSeconds:1/30});
    }else await room.operations.advance({seconds:service ? .033 : 1/30});
    return read();
   };
   const move=x=>{scene.getObjectByProperty('uuid',read('ochre').host.id).position.x=x;scene.updateMatrixWorld(true);};
   return {room,read,tick,move};
  }
  await test('only a complete physical step seeds peer velocity',async()=>{
   let expected;
   for(const running of [false,true])for(const reverse of [false,true]){
    const {room,tick}=await crossing({running,reverse,x:0,z:-2.05});
    try{
     const samples=[];
     for(let i=0;i<2;i++){
      const {attention,action}=await tick();
      samples.push([attention.perceived,action.engagement,action.motion.path.position,action.motion.path.direction]);
     }
     assert.equal(samples[0][1].prediction.velocityKnown,false);
     assert.equal(samples[1][1].prediction.velocityKnown,true);
     expected??=samples;assert.deepEqual(samples,expected);
    }finally{await room.dispose();}
   }
  });
  await test('a delayed second source cannot spend a step before Open completes',async()=>{
   const samples=[];
   for(const reverse of [false,true]){
    const service=createWorkbenchFrameService({onError:error=>{throw error;}});
    let loaded=0;
    const beforeSource=async()=>{
     if(++loaded===2){service.tick(0);await Promise.resolve();service.tick(1000/30);}
    };
    const {room,read}=await crossing({running:true,reverse,service,beforeSource});
    try{
     assert.equal(loaded,2);
     const sequence=[];
     for(const time of [null,1000,1000+1000/30,1000+2000/30]){
      if(time!==null)service.tick(time);
      const {attention,action,transform}=read(),motor=room.read().recipe.actors.find(a=>a.id==='amber').motor;
      sequence.push({perceived:attention.perceived,engagement:action.engagement,path:action.motion.path,motor,transform});
     }
     assert.equal(sequence[0].path.distance,0);
     assert.deepEqual(sequence[1],sequence[0]);
     assert.equal(sequence[2].engagement.prediction.velocityKnown,false);
     assert.equal(sequence[3].engagement.prediction.velocityKnown,true);
     samples.push(sequence);
    }finally{await room.dispose();}
   }
   assert.deepEqual(samples[0],samples[1]);
  });
  await test('an unchanged pause keeps the same braking commitment as exact steps',async()=>{
   let expected;
   for(const restart of [false,true]){
    const {room,tick}=await crossing({x:0,z:-2.05});
    try{
     await tick();assert.ok((await tick()).action.engagement.speedScale<1);
     if(restart)await room.operations.setRunning({running:true});
     const sequence=[];
     for(let i=0;i<3;i++){
      const {action}=await tick();
      sequence.push([action.engagement,action.motion.path]);
     }
     expected??=sequence;assert.deepEqual(sequence,expected);
    }finally{await room.dispose();}
   }
  });
  const observation=({action,attention})=>({
   perceived:attention.perceived,focus:attention.focus,yaw:attention.gaze.appliedYaw,
   prediction:action.engagement.prediction,pace:action.engagement.speedScale,position:action.motion.path.position
  });
  await test('Run cannot convert a placement edit or replacement into pursuit',async()=>{
   let expected;
   for(const replacement of [false,true])for(const mode of ['exact','resume','live']){
    const service=createWorkbenchFrameService({onError:error=>{throw error;}});
    const {room,tick,move,read}=await crossing({service,running:mode==='live'});
    try{
     for(let i=0;i<30;i++)await tick();
     if(mode==='resume')await room.operations.setRunning({running:true});
     if(replacement){
      const creature=read('ochre').recipe;
      creature.transform.position[0]=1.75;
      await room.operations.replace({id:'ochre',creature});
     }else move(1.75);
     const first=observation(await tick());
     move(-.5);
     const next=observation(await tick()),last=observation(await tick());
     assert.equal(first.prediction.velocityKnown,false);
     assert.notEqual(first.focus.reason,'moved');
     assert.equal(next.perceived[0]?.point[0],-.5);
     assert.equal(next.focus.point[0],-.5);
     assert.equal(next.pace,0);
     assert.equal(last.prediction.velocityKnown,true);
     expected??=[first,next,last];assert.deepEqual([first,next,last],expected);
    }finally{await room.dispose();}
   }
  });
  await test('pausing a moving room leaves pursuit and travel continuous',async()=>{
   let expected;
   for(const restart of [false,true]){
    const {room,tick}=await crossing({running:true,moving:true});
    try{
     for(let i=0;i<30;i++)await tick();
     if(restart){await room.operations.setRunning({running:false});await room.operations.setRunning({running:true});}
     const seq=[observation(await tick()),observation(await tick())];
     assert.equal(seq[0].prediction.velocityKnown,true);
     expected??=seq;assert.deepEqual(seq,expected);
    }finally{await room.dispose();}
   }
  });
  await test('a held observer cannot measure a missed journey as one step',async()=>{
   let expected;
   for(const running of [false,true]){
    const {room,tick}=await crossing({running,moving:true});
    try{
     await tick();const before=observation(await tick());
     assert.equal(before.pace,0);
     await room.operations.setActive({id:'amber',active:false});
     for(let i=0;i<30;i++)await tick();
     await room.operations.setActive({id:'amber',active:true});
     const first=observation(await tick()),next=observation(await tick());
     assert.ok(first.perceived[0].point[0]>before.perceived[0].point[0]+.1);
     assert.equal(first.prediction.velocityKnown,false);
     assert.ok(Math.abs(first.prediction.observedAt-before.prediction.observedAt-31/30)<1e-9);
     assert.equal(first.pace,0);
     assert.deepEqual(first.position,before.position);
     assert.equal(next.prediction.velocityKnown,true);
     assert.ok(Math.hypot(...next.prediction.velocity)<1);
     assert.equal(next.pace,0);
     expected??=[first,next];assert.deepEqual([first,next],expected);
    }finally{await room.dispose();}
   }
  });
  await test('sight ages when Amber sits out the crossing, not while the whole room is paused',async()=>{
   for(const running of [false,true]){
    const service=createWorkbenchFrameService({onError:error=>{throw error;}});
    const {room,tick,move,read}=await crossing({service,running,moving:true,x:.6,z:-2.5,target:[0,-5]});
    try{
     for(let i=0;i<30;i++)await tick();
     const seen=observation(read());
     assert.equal(seen.focus?.id,'creature:ochre');
     assert.equal(seen.focus.remembered,false);
     await room.operations.setRunning({running:false});
     await room.operations.advance({seconds:0});
     assert.deepEqual(observation(read()),seen);
     await room.operations.setActive({id:'amber',active:false});
     if(running)await room.operations.setRunning({running:true});
     for(let i=0;i<90;i++)await tick();
     move(10);
     await room.operations.setActive({id:'amber',active:true});
     const first=await tick();
     assert.equal(first.attention.perceived.length,0);
     assert.equal(first.action.engagement.watch,null);
     assert.notEqual(first.attention.focus?.id,'creature:ochre','Expired peer still steers the head after three seconds away');
    }finally{await room.dispose();}
   }
  });
  await test('a paused presentation cannot spend or shorten a peer sighting',async()=>{
   const {room,tick,read}=await crossing({moving:true});
   try{
    for(let i=0;i<30;i++)await tick();
    const seen=observation(read());assert.equal(seen.focus?.id,'creature:ochre');
    await room.operations.actor({id:'amber',operation:'attention',input:{enabled:true}});
    assert.deepEqual(observation(read()),seen);
    const again=observation(await tick());
    assert.equal(again.prediction.velocityKnown,true);
    assert.equal(again.focus?.remembered,false);
   }finally{await room.dispose();}
  });
  await test('changing pose rate cannot change the observed speed of a crossing',async()=>{
   const service=createWorkbenchFrameService({onError:error=>{throw error;}});
   const {room,tick}=await crossing({service,running:true,moving:true});
   try{
    await room.operations.actor({id:'amber',operation:'rate',input:{rate:2}});
    const before=observation(await tick()),after=observation(await tick());
    const dt=after.prediction.observedAt-before.prediction.observedAt;
    assert.equal(after.focus?.id,'creature:ochre');
    assert.ok(dt>0);
    assert.ok(Math.abs(after.focus.lastObservedAt-before.focus.lastObservedAt-dt)<1e-9,'Gaze and crossing age on different intervals');
   }finally{await room.dispose();}
  });
  await test('a moved or replaced actor starts fresh velocity evidence on both clocks',async()=>{
   for(const replacement of [false,true])for(const running of [false,true]){
    const {room,tick,move,read}=await crossing();
    try{
     await tick();
     if(replacement){
      const creature=read('ochre').recipe;
      creature.transform.position[0]=.45;
      await room.operations.replace({id:'ochre',creature});
     }else move(.45);
     if(running)await room.operations.setRunning({running:true});
     for(let i=0;i<3;i++){
      const {action,attention}=await tick();
      assert.equal(attention.perceived[0].point[0],.45);
      assert.equal(action.engagement.prediction.velocityKnown,i>0);
      assert.equal(action.engagement.speedScale,0);
      assert.equal(action.motion.path.distance,0);
     }
    }finally{await room.dispose();}
   }
  });
  await test('a paused edit is not measured as one frame of travel',async()=>{
   const {room,tick,move,read}=await crossing();
   try{
    assert.equal((await tick()).action.engagement.phase,'yielding');
    move(1.75);await room.operations.setRunning({running:true});
    assert.deepEqual(read().attention.perceived,[]);
    const again=await tick();
    assert.equal(again.attention.perceived[0].point[0],1.75);
    assert.equal(again.action.engagement.prediction.velocityKnown,false);
   }finally{await room.dispose();}
  });
  await test('a familiar crossing cannot leave a second moving target after an edit',async()=>{
   const service=createWorkbenchFrameService({onError:error=>{throw error;}});
   const {room,tick,read,move}=await crossing({service,across:true,moving:true,x:-.6,z:-2.2,target:[0,5]});
   try{
    for(let i=0;i<110;i++)await tick();
    const seen=read().attention;
    assert.ok(seen.familiarity['creature:ochre']>=.85);
    assert.equal(seen.focus?.id,'creature:ochre');
    assert.equal(seen.focus.remembered,false);
    await room.operations.setActive({id:'ochre',active:false});
    move(-.9);
    const now=observation(await tick());
    assert.equal(now.perceived[0]?.id,'creature:ochre');
    const current=now.perceived[0].point;
    assert.ok(Math.abs(current[0]-seen.focus.point[0])>.1);
    assert.equal(now.prediction.velocityKnown,false);
    for(const sample of [now,observation(await tick())]){
     if(sample.focus?.id==='creature:ochre')assert.deepEqual(sample.focus.point,current);
    }
   }finally{await room.dispose();}
  });
  await test('entering preview after a long hold cannot revive a peer',async()=>{
   const {room,tick,read}=await crossing({moving:true});
   try{
    await tick();assert.equal(read().attention.focus?.id,'creature:ochre');
    await room.operations.setActive({id:'amber',active:false});
    await room.operations.advance({seconds:3});
    await room.operations.setPreview({id:'amber',preview:true});
    assert.equal(read().attention.focus,null);
   }finally{await room.dispose();}
  });
  await test('a paused take switch preserves the current physical sighting',async()=>{
   const {room,tick,read}=await crossing({alternate:true,across:true,moving:true,x:-.6,z:-2.2,target:[0,5]});
   try{
    for(let i=0;i<110;i++)await tick();
    const seen=read().attention;
    assert.equal(seen.perceived[0]?.id,'creature:ochre');
    await room.operations.actor({id:'amber',operation:'motion',input:{id:'next'}});
    assert.equal(read().source.motionSha256,'f'.repeat(64));
    assert.deepEqual(read().attention.perceived,seen.perceived);
    assert.equal((await tick()).attention.focus?.remembered,false);
   }finally{await room.dispose();}
  });
  await test('preview ages from room time at entry, independent of clip rate',async()=>{
   const service=createWorkbenchFrameService({onError:error=>{throw error;}});
   const {room,tick}=await crossing({service,moving:true});
   try{
    await tick();
    await room.operations.setActive({id:'amber',active:false});
    await room.operations.advance({seconds:.6});
    await room.operations.setActive({id:'amber',active:true});
    const fresh=observation(await tick());
    assert.equal(fresh.focus?.id,'creature:ochre');
    await room.operations.setPreview({id:'amber',preview:true});
    await room.operations.actor({id:'amber',operation:'rate',input:{rate:2}});
    await room.operations.actor({id:'amber',operation:'play'});
    // The last observed point comes from the start of the preceding interval.
    assert.deepEqual((await tick()).attention.perceived,[]);
    const early=(await tick()).attention;
    assert.equal(early.focus?.lastObservedAt,fresh.focus.lastObservedAt);
    assert.ok(Math.abs(early.focus.confidence-(1-.099/(fresh.focus.expiresAt-fresh.focus.lastObservedAt)))<1e-9);
    assert.equal(early.focus?.remembered,true);
    assert.deepEqual(early.perceived,[]);
    await room.operations.setPreview({id:'amber',preview:false});
    const next=observation(await tick());
    assert.equal(next.prediction.velocityKnown,false);
    assert.equal(next.perceived[0]?.id,'creature:ochre');
   }finally{await room.dispose();}
  });
  await test('preview withdraws live sight and returns to the current world',async()=>{
   for(const removed of [false,true]){
    const {room,tick,move}=await crossing();
    try{
     assert.equal((await tick()).action.engagement.phase,'yielding');
     await room.operations.setPreview({id:'amber',preview:true});
     if(removed)await room.operations.remove({id:'ochre'});else move(1.75);
     await room.operations.actor({id:'amber',operation:'play'});
     const headTurn=()=>Math.acos(room.pose('amber',{bones:['head']}).bones[0].matrix[0]);
     let remembered;
     for(let i=0;i<48;i++){
      const now=await tick();
      if(i===19){assert.equal(now.attention.focus?.remembered,true);remembered=headTurn();}
      assert.deepEqual(now.attention.perceived,[]);
      if(now.attention.focus?.id==='creature:ochre')assert.equal(now.attention.focus.remembered,true);
      assert.equal(now.action.engagement.phase,'wandering');
     }
     assert.ok(remembered>.1&&headTurn()<remembered/2,'the head should relax after the remembered look');
     await room.operations.setPreview({id:'amber',preview:false});
     const next=await tick();
     assert.deepEqual(next.attention.perceived.map(p=>p.point[0]),removed?[]:[1.75]);
     if(!removed)assert.equal(next.action.engagement.prediction.velocityKnown,false);
    }finally{await room.dispose();}
   }
  });
  await test('a pivot away has no forward approach to brake',async()=>{
   for(const away of [false,true]){
    const {room,tick}=await crossing({x:0,z:-2.05,target:away?[0,5]:[0,-5]});
    try{
     await tick();const {action}=await tick();
     assert.equal(action.engagement.prediction.velocityKnown,true);
     assert.equal(action.engagement.speedScale<1,!away);
     if(away){assert.equal(action.motion.path.distance,0);assert.notEqual(action.motion.path.direction[0],0);}
    }finally{await room.dispose();}
   }
  });
  await test('a stationary neighbour on the outside of a turn cannot trap the walker',async()=>{
   const runs=[];
   for(const enabled of [false,true]){
    const {room,tick}=await crossing({x:-.35,z:-1.8,target:[5,0]});
    try{
     if(!enabled)await room.operations.actor({id:'amber',operation:'engagement',input:{enabled:false}});
     let current;
     for(let i=0;i<60;i++){
      current=await tick();
      assert.equal(room.read().encounters.physics.contacts.length,0);
     }
     runs.push(current.action.motion.path);
    }finally{await room.dispose();}
   }
   assert.ok(runs[0].direction[0]>.5&&runs[0].distance>0,'fixture must turn and walk');
   assert.deepEqual(runs[1].position,runs[0].position);
   assert.deepEqual(runs[1].direction,runs[0].direction);
  });
  await test('invalid peer Open preserves the working standalone walker',async()=>{
   let open,replacements=0;
   const walker=await createWalkingCreature({host,inputs:{...inputs,choices:[],play:false}},{...dependencies,
    mountProperties:options=>{open=options.open;return {properties:new Element(),update(){},dispose(){}};}});
   try{
    walker.mount({root:new Element(),reopen:async()=>{replacements++;}});
    const id=walker.read().host.id;
    for(const peers of [true,'true']){
     await assert.rejects(open({...setup,attention:{interests:[],peers}}),peers===true?/physical encounter/:/must be boolean/);
     assert.equal(replacements,0);assert.ok(scene.getObjectByProperty('uuid',id));
     assert.equal(walker.operations.seek({frame:2}).host.id,id);
    }
    await open({...setup,attention:{interests:[],peers:false}});assert.equal(replacements,1);
   }finally{await walker.dispose();}
  });
 }
 // Wander held-endpoint and removed-area cases return with the Wander action
 // (not on this host yet).
}finally{if(oldWindow===undefined)delete globalThis.window;else globalThis.window=oldWindow;}
console.log('Attention uses the applied cast profile and clears its turn when switched off while paused');
