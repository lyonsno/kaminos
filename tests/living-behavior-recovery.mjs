// kaminos-test: node
import {test} from 'node:test';
import {controlDocument} from './helpers/control-document.mjs';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as api from '../experiments/creature-motion/living-scene.experiment.mjs';
import {installOwnerExperimentEntry} from '../src/owner-experiment-entry.mjs';
import {createSceneEdits} from '../src/scene-edit-session.mjs';
import {createSceneSelectionHistory} from '../src/scene-selection.mjs';
import {installSceneVisibility} from '../src/scene-visibility.mjs';
import {createWorkingScene} from '../src/working-scene.mjs';
import {createSceneMembershipOperations} from '../src/scene-membership-operations.mjs';
import {registerAuthoredSceneObject} from '../src/scene-authored-runtime.mjs';
import {createWorkbenchSceneHost} from '../src/workbench-scene-host.mjs';
import {createHash} from 'node:crypto';
import {prepareTorso} from '../experiments/creature-flesh/torso.mjs';
class Element{constructor(){this.children=[];this.style={};this.nodes=new Map();}append(...x){this.children.push(...x);}prepend(...x){this.children.unshift(...x);}setAttribute(){}remove(){}addEventListener(){}replaceChildren(...x){this.children=x;}querySelector(key){if(!this.nodes.has(key))this.nodes.set(key,new Element());return this.nodes.get(key);}}
function fixture(){const scene=new THREE.Scene(),callbacks=new Set(),document={createElement:()=>new Element(),getElementById:()=>null};let serial=0;
 const host={controls:{document},scene:{refreshPresentation(){},async open(){const owned=new Set(),stops=new Set();return {async attach(root){owned.add(root);scene.add(root);return {id:'object-'+(++serial),root};},onFrame(fn){callbacks.add(fn);const stop=()=>callbacks.delete(fn);stops.add(stop);return stop;},redraw(){},readView:()=>({}),setView(){},async dispose(){for(const stop of stops)stop();for(const root of owned)root.removeFromParent();}};}}};
 const I=[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],bones=[{name:'pelvis',parent:null,restMatrix:I,tail:[0,1,0]}],transform={position:[0,0,0],quaternion:[0,0,0,1],scale:[1,1,1]};
 const data={manifest:{bones,channels:['fixed','pelvis'],vertices:3,triangles:1},rest:new Float32Array([0,0,0,1,0,0,0,1,0]),triangles:new Uint32Array([0,1,2]),weights:new Float32Array([0,1,0,1,0,1]),frame:{canonicalWorldToSourceNormalized:I,bones},motion:{frames:3,joints:1,skeleton:{fps:30,jointNames:['pelvis'],parents:[-1]},positions:[0,.2,0,0,.2,1,0,.2,2],localRotations:[1,0,0,0,1,0,0,0,1,0,0,0]},source:{motionSha256:'a'.repeat(64),frameSha256:'b'.repeat(64),caseSha256:'c'.repeat(64)}};
 const setup={running:false,zones:[{id:'yard',label:'Yard',transform:{...transform,scale:[4,1,4]}}],actors:[{id:'one',label:'One',active:true,places:[{zoneId:'yard',enabled:true,preference:1}],creature:{case:'skin',case_sha256:'c'.repeat(64),motion:'motion',motion_sha256:'a'.repeat(64),frame:'frame',frame_sha256:'b'.repeat(64),blend_frames:0,transform,action:'wander',play:false}}]};
 return {host,scene,callbacks,document,setup,data,attachmentCount:()=>serial,deps:{loadSources:async()=>data}};
}
for(const variant of ['disabled','empty','zero'])test('held '+variant+' places survive actual reconstruction and release',async()=>{const f=fixture();let room=await api.createLivingScene({host:f.host,inputs:f.setup},f.deps);try{
 await room.operations.setRunning({running:true});for(const fn of f.callbacks)fn({deltaSeconds:.1});await room.operations.setRunning({running:false});const prior=room.read().actors[0].state;
 const places=variant==='empty'?[]:[{zoneId:'yard',enabled:variant!=='disabled',preference:variant==='zero'?0:1}];await room.operations.setPlaces({id:'one',places});const saved=room.read().recipe;await room.dispose();room=await api.createLivingScene({host:f.host,inputs:saved},f.deps);const actual=room.read().actors[0].state;
 assert.deepEqual(actual.action.motion,prior.action.motion,'Held controller/phase/path/RNG was lost');assert.deepEqual(room.pose('one',{bones:['pelvis']}).rootMatrix,prior.transform.position.length===3?new THREE.Matrix4().compose(new THREE.Vector3(...prior.transform.position),new THREE.Quaternion(...prior.transform.quaternion),new THREE.Vector3(...prior.transform.scale)).toArray():null);
 await room.operations.setPlaces({id:'one',places:f.setup.actors[0].places});assert.deepEqual(room.read().actors[0].state.action.motion,prior.action.motion,'Re-enabling resampled the held journey');
 }finally{await room.dispose();}});
test('public action invocation respects scene and local hold',async()=>{const f=fixture(),room=await api.createLivingScene({host:f.host,inputs:f.setup},f.deps);try{await room.operations.actor({id:'one',operation:'action',input:{kind:'wander'}});assert.equal(f.callbacks.size,0,'Actor action ran through scene pause');await room.operations.setActive({id:'one',active:false});await room.operations.setRunning({running:true});await room.operations.actor({id:'one',operation:'action',input:{kind:'wander'}});assert.equal(f.callbacks.size,0,'Actor action ran through local hold');}finally{await room.dispose();}});
async function mountedRoom(t){
 const f=fixture(),priorOption=globalThis.Option;
 // Use the Workbench's replacement order and the real creature factory.
 globalThis.__behaviorReviewCreate=async args=>({...await api.createLivingScene(args,f.deps),mount(){}});
 const moduleUrl='data:text/javascript,'+encodeURIComponent('export default {id:"mushfinger/living-scene",title:"Fixture",create:args=>globalThis.__behaviorReviewCreate(args)}');
 globalThis.Option=class{};
 let entry;
 t.after(async()=>{
  try{await entry?.close();}finally{globalThis.Option=priorOption;delete globalThis.__behaviorReviewCreate;}
 });
 entry=await installOwnerExperimentEntry({document:f.document,root:new Element(),host:f.host,discover:async()=>[{id:'mushfinger/living-scene',title:'Fixture',moduleUrl}]});
 await entry.open('mushfinger/living-scene',f.setup);
 return {...f,entry,open:inputs=>api.openLivingSetup({entry,inputs,...f.deps})};
}
test('actual shared-entry Open preflight retains a valid cohort on dangling reference',async t=>{
 const {entry,setup,open,scene}=await mountedRoom(t);
 const before=await entry.read(),bad=structuredClone(setup);
 bad.actors[0].places[0].zoneId='missing';
 await assert.rejects(()=>open(bad),/zone/i);
 assert.deepEqual(await entry.read(),before);
 assert.equal(scene.children.length,2,'Invalid Open destroyed current roots');
});
test('Open projects the field in the live pelvis frame before disposing of the working room',async t=>{
 const {entry,open,scene}=await mountedRoom(t);
 await entry.invoke('advance',{seconds:.08});
 const saved=await entry.invoke('saveSetup'),before=await entry.read();
 function rotated(x,z,coRotate=false){
  const next=structuredClone(saved),actor=next.actors[0].creature;
  const quaternion=new THREE.Quaternion().setFromEuler(new THREE.Euler(x*Math.PI/180,0,z*Math.PI/180)).toArray();
  actor.transform={position:[0,0,0],quaternion,scale:[.5,.5,.5]};
  next.zones[0].transform.scale=[10,1,10];
  if(coRotate)next.zones[0].transform.quaternion=quaternion;
  return next;
 }
 for(const bad of [rotated(90,52),rotated(90,0)]){
  await assert.rejects(()=>open(bad),/collapsed projected footprint/);
  assert.equal(entry.state().selected,'mushfinger/living-scene','Rejected Open removed the working room');
  assert.deepEqual(await entry.read(),before);
  assert.deepEqual(await entry.invoke('saveSetup'),saved);
 }
 for(const good of [rotated(89.999,52),rotated(90,52,true)]){
  const next=await open(good);
  assert.equal(scene.children.length,2);
  assert.equal(next.actors[0].state.action.kind,'wander');
  assert.equal(next.actors[0].state.action.error,null);
  assert.equal((await entry.invoke('saveSetup')).actors[0].creature.motion_sha256,saved.actors[0].creature.motion_sha256);
 }
});
test('preview can return to an all-disabled held journey, including after Open',async()=>{const f=fixture();let room=await api.createLivingScene({host:f.host,inputs:f.setup},f.deps);try{await room.operations.setRunning({running:true});for(const fn of f.callbacks)fn({deltaSeconds:.1});await room.operations.setRunning({running:false});await room.operations.setPlaces({id:'one',places:[]});const before=room.read().actors[0].state.action.motion;await room.operations.setPreview({id:'one',preview:true});const setup=room.read().recipe;await room.dispose();room=await api.createLivingScene({host:f.host,inputs:setup},f.deps);await room.operations.setPreview({id:'one',preview:false});assert.deepEqual(room.read().actors[0].state.action.motion,before);assert.equal(f.callbacks.size,0);}finally{await room.dispose();}});
test('actual zone outline uses a supported closed-line primitive',async()=>{const f=fixture(),room=await api.createLivingScene({host:f.host,inputs:f.setup},f.deps);try{const zone=f.scene.children.find(root=>root.userData.kaminosHelperKind==='zones'),edge=zone.children[0];assert.notEqual(edge.isLineLoop,true,'Effective WebGPU renderer rejects LineLoop');assert.equal(edge.isLine,true);const points=edge.geometry.attributes.position;assert.ok(points.count>=4);for(let axis=0;axis<3;axis++)assert.equal(points.array[axis],points.array[(points.count-1)*3+axis],'Zone outline is not closed');}finally{await room.dispose();}});
test('hashed identity-matching but malformed flesh cannot destroy an existing room',async()=>{
 const f=fixture(),priorFetch=globalThis.fetch,priorOption=globalThis.Option;globalThis.Option=class{};
 globalThis.__physicalReviewCreate=async args=>{const room=await api.createLivingScene(args,f.deps);return {...room,mount(){}};};
 const module='data:text/javascript,'+encodeURIComponent('export default {id:"mushfinger/living-scene",title:"Fixture",create:args=>globalThis.__physicalReviewCreate(args)}');
 const bytes=new TextEncoder().encode(JSON.stringify({schema:'kaminos.creature-flesh.torso-proxy.v0',source:{caseSha256:f.data.source.caseSha256,vertices:3,channels:2}}));
 globalThis.fetch=async()=>new Response(bytes);let entry;
 try{entry=await installOwnerExperimentEntry({document:f.document,root:new Element(),host:f.host,discover:async()=>[{id:"mushfinger/living-scene",title:"Fixture",moduleUrl:module}]});await entry.open('mushfinger/living-scene',f.setup);const before=await entry.read(),bad=structuredClone(f.setup);
  bad.actors[0].creature.deformation='gpu';bad.actors[0].creature.flesh={preparations:[{case_sha256:f.data.source.caseSha256,url:'/invalid-preparation',sha256:createHash('sha256').update(bytes).digest('hex')}]};
  await assert.rejects(()=>api.openLivingSetup({entry,inputs:bad,loadSources:f.deps.loadSources}),/complete section lattice/i);
  assert.deepEqual(await entry.read(),before,'Structural refusal disposed the working room');assert.equal(f.scene.children.length,2);
 }finally{await entry?.close();globalThis.fetch=priorFetch;globalThis.Option=priorOption;delete globalThis.__physicalReviewCreate;}
});
// Two concentric rings. The outer ring belongs to the moving shoulder
// only after the author increases attachment reach.
function restartBody(f,axial=true){
 const names=['pelvis','spine-lumbar','spine-chest','forelimb-left-shoulder'],rest=[],weights=[];
 const bones=names.map((name,i)=>{
  const z=Math.min(i,2)/2;
  return {name,parent:i?names[i-1]:null,restMatrix:[[1,0,0,0],[0,1,0,0],[0,0,1,z],[0,0,0,1]],tail:axial?[0,0,z+.2]:undefined};
 });
 for(let k=0;k<7;k++)for(let a=0;a<8;a++)for(const r of axial?[1,.1]:[.1]){
  rest.push(r*Math.cos(a*Math.PI/4),r*Math.sin(a*Math.PI/4),k/6);
  weights.push(0,0,r===1?.55:1,0,r===1?.45:0);
 }
 return {manifest:{bones,channels:['fixed',...names],vertices:rest.length/3,triangles:1},
  rest:Float32Array.from(rest),weights:Float32Array.from(weights),triangles:new Uint32Array([0,1,2]),
  frame:{canonicalWorldToSourceNormalized:bones[0].restMatrix,bones},source:f.data.source,
  motion:{frames:3,joints:4,skeleton:{fps:30,jointNames:names,parents:[-1,0,1,2]},
   positions:[0,1,2].flatMap(i=>bones.flatMap(b=>[0,0,b.restMatrix[2][3]+i*.1])),
   localRotations:Array.from({length:12},()=>[1,0,0,0]).flat()}};
}
for(const axial of [true,false])test('Restart checks the '+(axial?'reach-adjusted supports':'torso capsule without axial spheres')+' before replacement',async t=>{
 const f=await mountedRoom(t),data=restartBody(f,axial),prepared=prepareTorso(data);
 prepared.source.caseSha256=data.source.caseSha256;
 const bytes=JSON.stringify(prepared),setup=structuredClone(f.setup),actor=setup.actors[0];
 f.deps.loadSources=async input=>input.flesh?data:f.data;
 setup.encounters={response:'physical'};
 actor.creature.deformation='gpu';
 actor.creature.limb_attachment_reach=axial?1:0;
 actor.creature.flesh={preparations:[{case_sha256:data.source.caseSha256,url:'data:application/json,'+encodeURIComponent(bytes),sha256:createHash('sha256').update(bytes).digest('hex')}]};
 actor.motor={vx:axial?5e15:7e15,vz:0,yawRate:0,turn:{x:0,z:0,rate:0}};
 const damaged=structuredClone(setup);
 actor.motor.vx=.1;
 await f.open(setup);
 await f.entry.invoke('advance',{seconds:.08});
 const root=f.scene.getObjectByName('One');
 root.scale.y=2;
 await assert.rejects(async()=>f.entry.invoke('saveSetup'),/uniform/);
 root.scale.y=1;
 const prior=await f.entry.invoke('saveSetup'),roots=[...f.scene.children];
 await assert.rejects(f.open(damaged),/clock resolution/);
 assert.ok(roots.every(root=>root.parent===f.scene));
 assert.deepEqual(await f.entry.invoke('saveSetup'),prior);
});
test('Reopen a moving actor beside a held preview without a physical body',async t=>{
 const f=await mountedRoom(t),data=restartBody(f),setup=structuredClone(f.setup);
 f.deps.loadSources=async input=>input.motion==='moving'?data:f.data;
 setup.encounters={response:'physical'};
 const guest=structuredClone(setup.actors[0]);
 Object.assign(guest,{id:'guest',label:'Guest',active:false,preview:true,places:[]});
 guest.creature.action='preview';
 setup.actors[0].creature.motion='moving';
 setup.actors.push(guest);
 await f.open(setup);
 await f.entry.invoke('advance',{seconds:.24});
 const saved=await f.entry.invoke('saveSetup');
 assert.ok(saved.actors[0].motor);
 assert.equal(saved.actors[1].motor,undefined);
 await f.entry.invoke('advance',{seconds:.08});
 const expected=await f.entry.invoke('saveSetup');
 await f.open(saved);
 await f.entry.invoke('advance',{seconds:.08});
 assert.deepEqual((await f.entry.invoke('saveSetup')).actors[0].motor,expected.actors[0].motor);
 saved.actors[1].motor=saved.actors[0].motor;
 await assert.rejects(f.open(saved),/motor.*contact/i);
 delete saved.actors[1].motor;
 guest.creature.motion='moving';
 guest.creature.transform.scale=[.1,.1,.1];
 saved.actors[1]=guest;
 saved.actors[0].motor.vx=5e15;
 await assert.rejects(f.open(saved),/clock resolution/,'Small stationary participants still constrain the moving neighbour');
});
async function guestRoom(t){
 const f=await mountedRoom(t),body=restartBody(f),setup=structuredClone(f.setup);
 f.deps.loadSources=async input=>input.motion==='moving'?body:f.data;
 setup.encounters={response:'physical'};
 const guest=structuredClone(setup.actors[0]);
 Object.assign(guest,{id:'guest',label:'Guest',active:false,preview:true});
 guest.creature.action='preview';
 setup.actors[0].creature.motion='moving';
 setup.actors.push(guest);
 await f.open(setup);
 const invoke=(op,args)=>f.entry.invoke(op,args);
 await invoke('advance',{seconds:.24});
 return {...f,setup,invoke};
}
test('Physical commands require a participating body before replacement, even without a saved motor',async t=>{
 const {invoke,open,setup,scene}=await guestRoom(t);
 const prior=await invoke('saveSetup'),roots=[...scene.children];
 for(const source of [setup,prior]){
  const bad=structuredClone(source),guest=bad.actors[1];
  guest.active=true;guest.preview=false;guest.creature.action='wander';
  await assert.rejects(open(bad),/contact/i);
  assert.ok(roots.every(root=>root.parent===scene));
  assert.deepEqual(await invoke('saveSetup'),prior);
 }
});
test('A held preview cannot start an unsupported physical journey',async t=>{
 const {invoke,open}=await guestRoom(t);
 await invoke('setPreview',{id:'guest',preview:false});
 await assert.rejects(invoke('setActive',{id:'guest',active:true}),/contact/i);
 const saved=await invoke('saveSetup');assert.equal(saved.actors[1].active,false);
 await open(saved);await invoke('advance',{seconds:.08});
 await invoke('setPreview',{id:'guest',preview:true});
 await invoke('setActive',{id:'guest',active:true});
 await assert.rejects(invoke('setPreview',{id:'guest',preview:false}),/contact/i);
 assert.equal((await invoke('saveSetup')).actors[1].preview,true);
});
for(const pending of [false,true])test('Replacing a walker with a guest retires its '+(pending?'pending':'live')+' motor only on acceptance',async t=>{
 const {invoke,open,setup}=await guestRoom(t);
 const id='one',creature=setup.actors[1].creature;
 await invoke('setActive',{id,active:false});
 await invoke('setPreview',{id,preview:true});
 const saved=await invoke('saveSetup');assert.ok(saved.actors[0].motor);
 if(pending)await open(saved);
 await assert.rejects(invoke('replace',{id,creature:{...creature,rate:-1}}),/rate/);
 assert.deepEqual((await invoke('saveSetup')).actors[0].motor,saved.actors[0].motor);
 await invoke('replace',{id,creature});
 const next=await invoke('saveSetup');assert.equal(next.actors[0].motor,undefined);
 await open(next);assert.equal((await invoke('saveSetup')).actors[0].motor,undefined);
});

test('valid flesh with an unsupported starting pose cannot destroy the current room',async()=>{
 const f=fixture(),matrix=z=>[[1,0,0,0],[0,1,0,0],[0,0,1,z],[0,0,0,1]],names=['pelvis','spine-lumbar','spine-chest'];
 const bones=names.map((name,i)=>({name,parent:i?names[i-1]:null,restMatrix:matrix(i/2),tail:[0,0,i/2+.2]})),rest=[],weights=[];
 for(let k=0;k<7;k++)for(let a=0;a<16;a++){rest.push(Math.cos(a*Math.PI/8),Math.sin(a*Math.PI/8),k/6);weights.push(0,0,1,0);}
 const data={manifest:{bones,channels:['fixed',...names],vertices:112,triangles:1},rest:Float32Array.from(rest),weights:Float32Array.from(weights),triangles:new Uint32Array([0,1,2]),frame:{canonicalWorldToSourceNormalized:matrix(0),bones},source:f.data.source,
 motion:{frames:3,joints:3,skeleton:{fps:30,jointNames:names,parents:[-1,0,1]},positions:[0,1,2].flatMap(i=>[0,0,i*.1,0,0,.5+i*.1,0,0,i*.1]),localRotations:Array.from({length:9},()=>[1,0,0,0]).flat()}};
 const prepared=prepareTorso(data);prepared.source.caseSha256=data.source.caseSha256;const bytes=new TextEncoder().encode(JSON.stringify(prepared)),priorFetch=globalThis.fetch,priorOption=globalThis.Option;
 const loadSources=async input=>input.flesh?data:f.data;globalThis.fetch=async()=>new Response(bytes);globalThis.Option=class{};globalThis.__poseReviewCreate=async args=>{const room=await api.createLivingScene(args,{loadSources});return {...room,mount(){}};};
 const module='data:text/javascript,'+encodeURIComponent('export default {id:"mushfinger/living-scene",title:"Fixture",create:args=>globalThis.__poseReviewCreate(args)}');let entry;
 try{entry=await installOwnerExperimentEntry({document:f.document,root:new Element(),host:f.host,discover:async()=>[{id:"mushfinger/living-scene",title:"Fixture",moduleUrl:module}]});await entry.open('mushfinger/living-scene',f.setup);const before=await entry.read(),bad=structuredClone(f.setup);bad.actors[0].creature.deformation='gpu';bad.actors[0].creature.flesh={preparations:[{case_sha256:data.source.caseSha256,url:'/valid-preparation',sha256:createHash('sha256').update(bytes).digest('hex')}]};
  await assert.rejects(()=>api.openLivingSetup({entry,inputs:bad,loadSources}),/Pose reference inverted element/);assert.deepEqual(await entry.read(),before);assert.equal(f.scene.children.length,2);
 }finally{await entry?.close();globalThis.fetch=priorFetch;globalThis.Option=priorOption;delete globalThis.__poseReviewCreate;}
});
test('even flesh cross-section is refused before replacing the current room',async()=>{
 const f=fixture(),matrix=z=>[[1,0,0,0],[0,1,0,0],[0,0,1,z],[0,0,0,1]],names=['pelvis','spine-lumbar','spine-chest'];
 const bones=names.map((name,i)=>({name,parent:i?names[i-1]:null,restMatrix:matrix(i/2),tail:[0,0,i/2+.2]})),rest=[],weights=[];
 for(let k=0;k<7;k++)for(let a=0;a<16;a++){rest.push(Math.cos(a*Math.PI/8),Math.sin(a*Math.PI/8),k/6);weights.push(0,0,1,0);}
 const data={manifest:{bones,channels:['fixed',...names],vertices:112,triangles:1},rest:Float32Array.from(rest),weights:Float32Array.from(weights),triangles:new Uint32Array([0,1,2]),frame:{canonicalWorldToSourceNormalized:matrix(0),bones},source:f.data.source,
 motion:{frames:3,joints:3,skeleton:{fps:30,jointNames:names,parents:[-1,0,1]},positions:[0,1,2].flatMap(i=>[0,0,i*.1,0,0,.5+i*.1,0,0,1+i*.1]),localRotations:Array.from({length:9},()=>[1,0,0,0]).flat()}};
 const prepared=prepareTorso(data),c=4,id=(i,j,k)=>(k*c+j)*c+i,perms=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
 prepared.source.caseSha256=data.source.caseSha256;prepared.construction.crossSection=c;prepared.positions=[];prepared.pinned=[];prepared.tetrahedra=[];
 for(let k=0;k<7;k++)for(let j=0;j<c;j++)for(let i=0;i<c;i++){prepared.positions.push([i/3*2-1,j/3*2-1,k/6]);prepared.pinned.push(k===0||k===6);}
 for(let k=0;k<6;k++)for(let j=0;j<c-1;j++)for(let i=0;i<c-1;i++)for(const perm of perms){const q=[i,j,k],t=[id(...q)];for(const a of perm){q[a]++;t.push(id(...q));}prepared.tetrahedra.push(t);}
 prepared.bindings=Array(112*4).fill(0);prepared.bindingWeights=Array(112*4).fill(0);prepared.nodeWeights=Array(112*4).fill(0);
 const bytes=new TextEncoder().encode(JSON.stringify(prepared)),priorFetch=globalThis.fetch,priorOption=globalThis.Option,loadSources=async input=>input.flesh?data:f.data;
 globalThis.fetch=async()=>new Response(bytes);globalThis.Option=class{};globalThis.__evenReviewCreate=async args=>{const room=await api.createLivingScene(args,{loadSources});return {...room,mount(){}};};
 const module='data:text/javascript,'+encodeURIComponent('export default {id:"mushfinger/living-scene",title:"Fixture",create:args=>globalThis.__evenReviewCreate(args)}');let entry;
 try{entry=await installOwnerExperimentEntry({document:f.document,root:new Element(),host:f.host,discover:async()=>[{id:"mushfinger/living-scene",title:"Fixture",moduleUrl:module}]});await entry.open('mushfinger/living-scene',f.setup);const before=await entry.read(),bad=structuredClone(f.setup);bad.running=true;bad.encounters={avoidance:true};bad.actors[0].creature.deformation='gpu';bad.actors[0].creature.flesh={preparations:[{case_sha256:data.source.caseSha256,url:'/even-preparation',sha256:createHash('sha256').update(bytes).digest('hex')}]};
  await assert.rejects(()=>api.openLivingSetup({entry,inputs:bad,loadSources}),/odd.*section lattice/i);assert.deepEqual(await entry.read(),before);assert.equal(f.scene.children.length,2);
 }finally{await entry?.close();globalThis.fetch=priorFetch;globalThis.Option=priorOption;delete globalThis.__evenReviewCreate;}
});

test('Open keeps the current room when the fresh grounded action needs legs the rig lacks',async t=>{
 const {entry,open,setup,scene}=await mountedRoom(t);
 const before=await entry.read(),saved=await entry.invoke('saveSetup');
 const input=structuredClone(setup);
 Object.assign(input.actors[0].creature,{grounded_walk:true,grounded_ground_height:0});
 await assert.rejects(()=>open(input),/four named two-segment leg chains/);
 assert.equal(entry.state().selected,'mushfinger/living-scene');
 assert.deepEqual(await entry.read(),before);
 assert.deepEqual(await entry.invoke('saveSetup'),saved);
 assert.equal(scene.children.length,2);
});


test('A running room keeps its actor when the replacement cannot start Wander',async t=>{
 const {entry,setup,scene,callbacks,attachmentCount}=await mountedRoom(t);
 const preview={...setup.actors[0].creature,action:'preview'};
 const unsupported={...preview,grounded_walk:true,grounded_ground_height:0};
 const replace=creature=>entry.invoke('replace',{id:'one',creature});
 await entry.invoke('setRunning',{running:true});
 const before=await entry.read(),saved=await entry.invoke('saveSetup');
 assert.equal(before.actors[0].state.action.kind,'wander');
 const count=attachmentCount();
 await assert.rejects(replace(unsupported),/four named two-segment leg chains/);
 assert.equal(attachmentCount(),count,'A rejected body can steal selection as soon as it is attached');
 assert.equal((await entry.read()).actors[0].state.host.id,before.actors[0].state.host.id);
 assert.deepEqual(await entry.invoke('saveSetup'),saved);
 assert.equal(scene.children.length,2);
 assert.equal(callbacks.size,1);
 for(const fn of callbacks)fn({deltaSeconds:.08});
 const actor=async()=>(await entry.read()).actors[0].state;
 assert.ok((await actor()).action.motion.elapsed>before.actors[0].state.action.motion.elapsed);
 await replace(preview);
 assert.equal(attachmentCount(),count+1);
 assert.equal((await actor()).action.kind,'wander');
 assert.equal(callbacks.size,1);
 await entry.invoke('setPreview',{id:'one',preview:true});
 await replace(unsupported);
 assert.equal((await actor()).action.kind,'preview');
 assert.equal(callbacks.size,0);
});

test('Replacement checks every enabled live place in the incoming frame',async t=>{
 const {entry,setup,scene,attachmentCount}=await mountedRoom(t);
 const rotate=x=>new THREE.Quaternion().setFromEuler(new THREE.Euler(x,0,0)).toArray();
 const field={id:'slope',label:'Slope',transform:structuredClone(setup.zones[0].transform)};
 await entry.invoke('addZone',{actorId:'one',spec:field});
 scene.children.find(o=>o.name==='Slope').quaternion.fromArray(rotate(Math.PI/4));
 await entry.invoke('setRunning',{running:true});
 const before=await entry.invoke('saveSetup'),creature=structuredClone(setup.actors[0].creature);
 creature.action='preview';
 creature.transform.quaternion=rotate(-Math.PI/4);
 const count=attachmentCount();
 await assert.rejects(entry.invoke('replace',{id:'one',creature}),/collapsed projected footprint/);
 assert.equal(attachmentCount(),count,'A rejected field should be detected before displaying the incoming actor');
 assert.deepEqual(await entry.invoke('saveSetup'),before);
});

async function replacementRoom(t,panels){
 const f=fixture(),working=createWorkingScene(),prior=globalThis.window;
 const {manifest,motion}=f.data;
 const limb='forelimb-left-shoulder';
 manifest.bones.push({name:limb,parent:'pelvis',restMatrix:manifest.bones[0].restMatrix});
 manifest.channels.push(limb);
 f.data.weights=new Float32Array([0,.5,.5,0,.5,.5,0,.5,.5]);
 Object.assign(motion,{joints:2,positions:[0,.2,0,0,.2,0,0,.2,1,0,.2,1,0,.2,2,0,.2,2],localRotations:Array(6).fill([1,0,0,0]).flat()});
 Object.assign(motion.skeleton,{jointNames:['pelvis',limb],parents:[-1,0]});
 const membership=createSceneMembershipOperations({scene:working,finishInteraction:()=>edits.cancel(),roots:{detach:entry=>entry.object.removeFromParent(),dispose(){}}});
 let serial=0;
 const load={fail:false,intervene:null},edits=createSceneEdits({read(){},write(){}});
 membership.attachHistory(edits);
 const selection=createSceneSelectionHistory({scene:working,edits,write:value=>working.select(value.ids,value.activeId)});
 const selected=id=>selection.set([id],id);
 globalThis.window={selectSceneObject:selected};
 if(panels){
  const motion_sha256='d'.repeat(64);
  f.setup.actors[0].creature.motions=[
   {id:'run',label:'Run',motion:'motion',motion_sha256:f.data.source.motionSha256},
   {id:'walk',label:'Walk',motion:'walk.json',motion_sha256}
  ];
  f.deps.loadSources=async input=>input.motion==='walk.json'?{...f.data,source:{...f.data.source,motionSha256:motion_sha256}}:f.data;
  const doc=f.host.controls.document=controlDocument(),make=doc.createElement;
  doc.createElement=tag=>Object.assign(make(tag),{tag,
   append(...nodes){for(const n of nodes){n.parentElement=this;this.children.push(n);}},
   querySelector(name){return this.children.find(n=>n.tag===name);},
   replaceChildren(...nodes){this.children=nodes;}
  });
  f.host.controls.mountObject=({properties})=>{panels.push(properties);return {dispose(){}};};
 }else f.document.defaultView={};
 f.host.controls.document.defaultView.kaminosSceneEdits=edits;
 t.after(()=>{if(prior===undefined)delete globalThis.window;else globalThis.window=prior;});
 f.host.scene={...createWorkbenchSceneHost({
  scene:f.scene,camera:new THREE.PerspectiveCamera(),controls:{target:new THREE.Vector3()},
  findObject:root=>working.findRoot(root),removeObject:handle=>membership.removeOwned(handle),redraw(){},onFrame:()=>()=>{},
  registerObject(root,metadata,options){
   load.intervene?.();
   return registerAuthoredSceneObject(root,metadata,{createId:()=>'actor-'+(++serial),membership:()=>membership},options);
  },
 }),replaceSelection:selection.replace,
 refreshPresentation(){if(load.fail){load.fail=false;throw Error('Presentation failed after registration');}}};
 const room=await api.createLivingScene({host:f.host,inputs:f.setup},f.deps);
 t.after(()=>room.dispose());
 const {duplicate,select,replace,saveSetup}=room.operations;
 await duplicate({id:'one'});
 const original=select({id:'one'}).host.id,zone=room.read().zones[0].hostId;
 const saved=saveSetup(),change=()=>replace({id:'one',creature:f.setup.actors[0].creature});
 return {working,room,edits,load,selected,original,zone,saved,change,saveSetup,selection};
}
test('Hiding two creatures during Open keeps the returned animal hidden through Undo of its neighbor',async t=>{
 const {working,room,edits,load,original,change}=await replacementRoom(t);
 let hidden=[];
 const visibility=installSceneVisibility({document:new EventTarget(),edits,
  scene:()=>({objects:working.objects,groups:working.groups,fields:[]}),
  readHidden:()=>hidden,writeHidden:ids=>{hidden=ids;},
  selection:()=>working.selection,setSelection:(ids,active)=>working.select(ids,active)});
 const copy=room.read().actors[1].state.host.id;
 const before=edits.state().undoCount;
 load.intervene=()=>{
  load.intervene=null;
  visibility.set(original,false);
  visibility.set(copy,false);
 };
 await change();
 const next=room.read().actors[0].state.host.id;
 assert.notEqual(next,original);
 assert.equal(edits.state().undoCount,before+2);
 assert.deepEqual(hidden,[next,copy]);
 load.fail=true;
 await assert.rejects(change(),/Presentation failed after registration/);
 assert.deepEqual(hidden,[next,copy]);
 assert.equal(edits.state().undoCount,before+2);
 assert.ok(edits.undo());assert.deepEqual(hidden,[next]);
 assert.ok(edits.undo());assert.deepEqual(hidden,[]);
 assert.equal(working.activeObjectId,next);
 await change();
 const latest=room.read().actors[0].state.host.id;
 assert.ok(edits.redo());assert.deepEqual(hidden,[latest]);
 assert.ok(edits.redo());assert.deepEqual(hidden,[latest,copy]);
 await room.operations.remove({id:'one'});
 assert.deepEqual(hidden,[copy]);
 assert.ok(edits.undo());assert.deepEqual(hidden,[]);
});
for(const pair of [false,true])test('Open preserves the group eye and its pending Redo with '+(pair?'a companion':'one member'),async t=>{
 const {working,room,edits,original,change,load,zone}=await replacementRoom(t);
 const copy=room.read().actors[1].state.host.id;
 const current=()=>room.read().actors[0].state.host.id;
 const members=id=>pair?[id,copy]:[id];
 let hidden=[];
 const eye=installSceneVisibility({document:new EventTarget(),edits,
  scene:()=>({objects:working.objects,groups:working.groups,fields:[]}),
  readHidden:()=>hidden,writeHidden:ids=>{hidden=ids;},
  selection:()=>working.selection,setSelection:(ids,active)=>working.select(ids,active)});
 eye.set(zone,false);
 load.intervene=()=>{
  load.intervene=null;
  working.setGroups([{id:'pack',objectIds:members(original)}]);
  working.select(['@group:pack']);
  eye.set('@group:pack',false);
 };
 await change();
 function check(show){
  assert.equal(eye.visible(current()),show);
  assert.equal(eye.visible(copy),pair?show:true);
  assert.equal(eye.visible(zone),false);
  assert.deepEqual(working.groups[0]?.objectIds,members(current()));
  assert.deepEqual(hidden,show?[zone]:[zone,'@group:pack']);
 }
 assert.notEqual(current(),original);
 check(false);
 const next=current();
 load.fail=true;
 await assert.rejects(change(),/Presentation failed after registration/);
 assert.equal(current(),next);
 check(false);
 assert.ok(edits.undo());check(true);
 assert.equal(working.activeGroupId,'pack');
 const history=edits.state();
 await change();
 assert.notEqual(current(),next);
 assert.deepEqual(edits.state(),history);check(true);
 assert.ok(edits.redo());check(false);
 eye.set('@group:pack',true);check(true);
 await room.operations.remove({id:'one'});
 assert.deepEqual(working.groups.map(group=>group.objectIds),pair?[[copy]]:[]);
});

test('A rejected replacement preserves even a later selection',async t=>{
 const {working,load,selected,original,zone,saved,change,saveSetup}=await replacementRoom(t);
 assert.equal(working.activeObjectId,original);
 load.fail=true;
 await assert.rejects(change(),/Presentation failed after registration/);
 assert.equal(working.activeObjectId,original);
 assert.deepEqual(saveSetup(),saved);
 // A selection change while the incoming actor loads belongs to the author.
 load.fail=true;load.intervene=()=>selected(zone);
 await assert.rejects(change(),/Presentation failed after registration/);
 assert.equal(working.activeObjectId,zone);
 assert.deepEqual(saveSetup(),saved);
 assert.equal(working.objects.length,3);
});
test('Replacing the selected creature adds no click and preserves earlier choices through Undo and Redo',async t=>{
 const {working,room,edits,original,change}=await replacementRoom(t);
 const copy=room.read().actors[1].state.host.id;
 const count=edits.state().undoCount;
 await change();
 const next=room.read().actors[0].state.host.id;
 assert.notEqual(next,original);
 assert.equal(working.activeObjectId,next);
 assert.equal(working.objects.length,3);
 assert.equal(edits.state().undoCount,count);
 assert.ok(edits.undo());assert.equal(working.activeObjectId,copy);
 assert.ok(edits.redo());assert.equal(working.activeObjectId,next);
});
for(const target of ['copy','zone'])test('A click on the '+target+' during a successful load remains current and reversible',async t=>{
 const {working,room,edits,load,selected,zone,change}=await replacementRoom(t);
 const choice=target==='copy'?room.read().actors[1].state.host.id:zone;
 load.intervene=()=>selected(choice);
 await change();
 assert.equal(working.activeObjectId,choice);
 assert.ok(edits.undo());assert.equal(working.activeObjectId,room.read().actors[0].state.host.id);
 assert.ok(edits.redo());assert.equal(working.activeObjectId,choice);
});
test('Repeated replacement keeps selection order and the active member on both sides of Redo',async t=>{
 const {working,room,edits,selection,original,zone,change}=await replacementRoom(t);
 selection.set([original,zone],zone);
 await change();
 assert.deepEqual(working.selection,{ids:[room.read().actors[0].state.host.id,zone],activeId:zone});
 assert.ok(edits.undo());
 await change();
 const latest=room.read().actors[0].state.host.id;
 assert.equal(working.activeObjectId,latest);
 assert.ok(edits.redo());assert.deepEqual(working.selection,{ids:[latest,zone],activeId:zone});
 assert.ok(edits.undo());assert.equal(working.activeObjectId,latest);
 selection.set([]);
 await change();
 assert.deepEqual(working.selection,{ids:[],activeId:null});
 assert.ok(edits.undo());assert.equal(working.activeObjectId,room.read().actors[0].state.host.id);
});

async function reachRoom(t,index){
 const f=await replacementRoom(t),{room,edits,saveSetup}=f;
 const actor=room.read().actors[index];
 const value=()=>saveSetup().actors[index].creature.limb_attachment_reach;
 let target;
 const unsubscribe=edits.subscribe(({active})=>{if(active)target=active.id;});
 await room.operations.actor({id:actor.id,operation:'limbAttachmentReach',input:{value:1.5}});
 unsubscribe();
 assert.equal(value(),1.5);
 assert.ok(target);
 return {...f,target,value,hostId:actor.state.host.id};
}
for(const fail of [false,true])test('An unfinished reach drag survives '+(fail?'rejection':'acceptance')+' of another creature',async t=>{
 const {edits,load,selected,change,target,value,hostId,working}=await reachRoom(t,1);
 load.intervene=()=>{selected(hostId);edits.begin(target);edits.preview({value:1.75});load.fail=fail;};
 if(fail)await assert.rejects(change(),/Presentation failed after registration/);
 else await change();
 load.fail=false;
 assert.equal(working.activeObjectId,hostId);
 assert.equal(edits.state().active?.id,target);
 assert.equal(value(),1.75);
 assert.ok(edits.commit());assert.ok(edits.undo());assert.equal(value(),1.5);
 assert.ok(edits.redo());assert.equal(value(),1.75);
});
for(const pending of [false,true])test('Open cannot erase a newer '+(pending?'unfinished':'committed')+' reach edit on its target',async t=>{
 const {edits,load,working,change,target,value,original}=await reachRoom(t,0);
 load.intervene=()=>{edits.begin(target);edits.preview({value:1.75});if(!pending)edits.commit();};
 await assert.rejects(change(),/reach.*changed|edited.*reach/i);
 assert.equal(working.activeObjectId,original);assert.equal(working.objects.length,3);
 assert.equal(value(),1.75);
 if(pending){assert.equal(edits.state().active?.id,target);assert.ok(edits.commit());}
 assert.ok(edits.undo());assert.equal(value(),1.5);
 assert.ok(edits.undo());assert.equal(value(),0);
 assert.ok(edits.redo());assert.equal(value(),1.5);
 assert.ok(edits.redo());assert.equal(value(),1.75);
 load.intervene=null;
 await change();
 assert.notEqual(working.activeObjectId,original);
 assert.equal(value(),0);
});

test('A reach edit made before a queued Open starts loading also wins',async t=>{
 const {edits,target,change,value}=await reachRoom(t,0);
 const opening=change();
 edits.apply(target,{value:1.75});
 await assert.rejects(opening,/reach.*changed|edited.*reach/i);
 assert.equal(value(),1.75);
});

async function sharedFile(t){
 const panels=[];
 const fixture=await replacementRoom(t,panels);
 fixture.room.mount({root:new Element()});
 const nodes=n=>[n,...(n.children??[]).flatMap(nodes)];
 const file=panels.flatMap(nodes).find(n=>n['aria-label']==='Open creatures setup');
 const input=JSON.stringify(fixture.saveSetup());
 let opened=0;
 window.kaminosWorkbenchExperiments={open(_id,_inputs,options){options?.checkCurrent?.();opened++;}};
 async function open(during){
  file.files=[{text:async()=>{await during?.();return input;}}];
  await file.onchange();
  return opened;
 }
 return {...fixture,open,panels,nodes};
}

test('Open creatures setup yields to two completed choices ending on the original Run and accepts a retry',async t=>{
 const {room,saveSetup,open,panels,nodes}=await sharedFile(t);
 const id=room.read().actors[1].id;
 const opened=await open(async()=>{
  await room.invoke(id,'motion',{id:'walk'});
  assert.equal(saveSetup().actors[1].creature.motion,'walk.json');
  await room.invoke(id,'motion',{id:'run'});
 });
 assert.equal(saveSetup().actors[1].creature.motion,'motion');
 assert.equal(opened,0);
 assert.ok(nodes(panels.at(-1)).some(n=>n.role==='alert'&&/motion.*changed/i.test(n.textContent)));
 assert.equal(await open(),1);
});

test('Closing the room during an unrelated asynchronous Undo preserves that Redo',async t=>{
 const {room,edits,working}=await replacementRoom(t);
 let x=5,release;
 const pending=new Promise(resolve=>{release=resolve;});
 edits.register('@pending',{read:()=>x,check:v=>v,async write(v){await pending;x=v;}});
 edits.recordApplied('@pending',0,5);
 const undo=edits.undo();
 assert.equal(edits.state().replaying,true);
 try{await room.dispose();}finally{release();await undo;}
 assert.equal(working.objects.length,0);
 assert.equal(edits.state().undoCount,0);
 assert.equal(x,0);assert.ok(await edits.redo());assert.equal(x,5);
});

test('Closing the room retires earlier selections even after replacing the same animal twice',async t=>{
 const {room,working,edits,selected,change}=await replacementRoom(t);
 working.put({id:'cube',object:new THREE.Group()});
 let x=0;
 edits.register('@cube',{read:()=>({x}),check:v=>v,write:v=>{x=v.x;}});
 edits.apply('@cube',{x:5});
 selected('cube');
 await change();await change();
 assert.ok(edits.undo());
 assert.equal(working.activeObjectId,room.read().actors[0].state.host.id);
 await room.dispose();
 assert.ok(edits.undo());
 assert.equal(x,0);
 assert.equal(edits.state().undoCount,0);
 assert.ok(edits.redo());
 assert.equal(x,5);
 assert.equal(edits.state().redoCount,0);
});

for(const motion of [true,false])test('Open creatures setup protects a second animal’s '+(motion?'motion':'reach')+' edit while reading the file',async t=>{
 const {room,edits,saveSetup,open,panels,nodes}=await sharedFile(t);
 const id=room.read().actors[1].id;
 const opened=await open(async()=>{
  if(motion)await room.invoke(id,'motion',{id:'walk'});
  else await room.invoke(id,'limbAttachmentReach',{value:1.75});
 });
 assert.equal(opened,0,'A stale room displaced the author');
 const warning=motion?/motion.*changed/i:/reach.*changed/i;
 assert.ok(nodes(panels.at(-1)).some(n=>n.role==='alert'&&warning.test(n.textContent)),'Show the conflict on the animal now being edited');
 if(motion)assert.equal(saveSetup().actors[1].creature.motion,'walk.json');
 else{
  assert.equal(saveSetup().actors[1].creature.limb_attachment_reach,1.75);
  assert.ok(edits.undo());assert.equal(saveSetup().actors[1].creature.limb_attachment_reach,0);
 }
 assert.equal(await open(),1);
 assert.ok(!panels.flatMap(nodes).some(n=>n.role==='alert'&&warning.test(n.textContent)));
});

for(const kind of ['replace','duplicate'])for(const step of ['unfinished','committed','undone'])
test('Open creatures setup protects the '+step+' edit after '+kind,async t=>{
 const {room,edits,working,saveSetup,open,panels,nodes}=await sharedFile(t);
 const opened=await open(async()=>{
  const {id,creature}=saveSetup().actors[1];
  if(kind==='replace')await room.operations.replace({id,creature});
  else await panels.flatMap(nodes).find(n=>n.textContent==='Duplicate creature').onclick();
  room.operations.select({id:room.read().actors.at(-1).id});
  const reach=nodes(panels.at(-1)).find(n=>n['aria-label']==='Limb attachment reach');
  reach.focus();reach.value='1.75';reach.fire('input');
  if(step!=='unfinished')reach.fire('change');
  if(step==='undone')edits.undo();
 });
 assert.equal(opened,0,'Stale room accepted after the body changed');
 const actor=room.read().actors.at(-1);
 assert.equal(room.read().actors.length,kind==='replace'?2:3);
 assert.equal(working.activeObjectId,actor.state.host.id);
 const value=()=>saveSetup().actors.at(-1).creature.limb_attachment_reach;
 assert.equal(value(),step==='undone'?0:1.75);
 assert.ok(nodes(panels.at(-1)).some(n=>n.role==='alert'&&/creatures.*changed/i.test(n.textContent)));
 if(step==='unfinished'){assert.ok(edits.state().active);assert.ok(edits.commit());}
 if(step!=='undone'){assert.ok(edits.undo());assert.equal(value(),0);}
 assert.ok(edits.redo());assert.equal(value(),1.75);
 assert.equal(await open(),1);
});
