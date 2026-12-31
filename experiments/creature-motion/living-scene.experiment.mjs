import {checkPeerAttention,createWalkingCreature,prepareWalkingSetup,prepareWalkingPlacement} from './walking.experiment.mjs';
import {loadFullBodySources,loadFullBodySkin} from './full-body-source.mjs';
import * as THREE from '../../lib/three.core.js';
import {mountCreatureProperties} from './creature-properties.mjs';
import {checkEncounterResponse,createEncounterWorld} from './encounters.mjs';
import {checkedMotorState,checkRestartClock,physicalInterval} from './physical-body.mjs';

function checkZone(spec){const t=spec?.transform;if(typeof spec?.id!=='string'||!spec.id.trim()||typeof spec.label!=='string'||!spec.label.trim()||t?.position?.length!==3||t?.quaternion?.length!==4||t?.scale?.length!==3||![...t.position,...t.quaternion,...t.scale].every(Number.isFinite)||t.scale.some(v=>v<=0)||Math.abs(Math.hypot(...t.quaternion)-1)>1e-5)throw Error('Invalid authored zone');}
function checkPlaces(places,ids){if(!Array.isArray(places))throw Error('Creature requires zone references');const seen=new Set();for(const p of places){if(!ids.has(p?.zoneId)||seen.has(p.zoneId)||typeof p.enabled!=='boolean'||!Number.isFinite(p.preference)||p.preference<0)throw Error('Unknown/duplicate zone or invalid preference');seen.add(p.zoneId);}return structuredClone(places);}
const usesZone=p=>p.enabled&&p.preference>0;
const startsWander=(running,actor,available)=>running&&(actor.active??true)&&!actor.preview&&available;
function checkActor(spec){if(typeof spec?.id!=='string'||!spec.id.trim()||typeof spec.label!=='string'||!spec.label.trim()||!spec.creature||typeof spec.creature!=='object')throw Error('Actor requires stable id, label and creature setup');if(typeof(spec.active??true)!=='boolean'||typeof(spec.preview??false)!=='boolean')throw Error('Invalid actor behavior flags');if(spec.creature.actor_root!==undefined&&spec.creature.actor_root!=='live')throw Error('Unknown living creature root mode; actors require live roots');}
// The room owns the camera, floor and gizmos. Its actors always use live
// roots, even when an imported individual recipe omitted the root mode.
function roomCreature(inputs,spec){
 const {view,ground,gizmos,...creature}=spec.creature;
 if(inputs.attention!==undefined&&creature.attention===undefined)creature.attention=structuredClone(inputs.attention);
 if(inputs.zones!==undefined){
  creature.play=false;
  if(!creature.wander&&!(spec.places??[]).some(usesZone))creature.action='preview';
 }
 return {...creature,label:spec.label,actor_root:'live'};
}
// The same preflight serves factory and file Open. In particular, a bad place
// reference must be rejected before the shared entry disposes the current room.
export function validateLivingSetup(inputs){
 if(!Array.isArray(inputs?.actors))throw Error('Living scene requires explicit actors');
 if(typeof(inputs.running??false)!=='boolean'||inputs.zones!==undefined&&!Array.isArray(inputs.zones))throw Error('Invalid scene run state or zones');
 if(inputs.encounters!==undefined&&(!inputs.encounters||typeof(inputs.encounters.avoidance??true)!=='boolean'))throw Error('Invalid encounter settings');
 checkEncounterResponse(inputs.encounters?.response);
 const ids=new Set();
 for(const spec of inputs.actors){
  checkActor(spec);if(ids.has(spec.id))throw Error(`Duplicate actor: ${spec.id}`);ids.add(spec.id);
  checkPeerAttention(spec.creature.attention===undefined?inputs.attention:spec.creature.attention,inputs.encounters?.response);
  if(spec.motor!==undefined){
   if(inputs.encounters?.response!=='physical')throw Error('A motor state requires physical encounters');
   checkedMotorState(spec.motor);
  }
 }
 if(inputs.zones!==undefined){
  const zones=new Map();
  for(const zone of inputs.zones){
   checkZone(zone);
   if(zones.has(zone.id))throw Error('Duplicate zone');
   zones.set(zone.id,zone.transform);
  }
  // The room supplies the live areas. A legal rotation can still present
  // a zone edge-on to one animal, even when the saved local copy is fine.
  for(const actor of inputs.actors){
   const places=checkPlaces(actor.places??[],zones).filter(usesZone);
   prepareWalkingPlacement(roomCreature(inputs,actor),places.map(p=>zones.get(p.zoneId)));
  }
 }
}
export async function openLivingSetup({entry,inputs,loadSources=loadFullBodySources,prepare=async()=>{},checkCurrent}){
 validateLivingSetup(inputs);
 const bodies=inputs.encounters?.response==='physical'?[]:null;
 for(const actor of inputs.actors){
  const first=inputs.zones&&actor.places?.find(usesZone);
  const initialZone=inputs.zones?.find(zone=>zone.id===first?.zoneId)?.transform;
  await prepareWalkingSetup(roomCreature(inputs,actor),{loadSources,sharedZones:inputs.zones!==undefined,response:inputs.encounters?.response,
   initialZone,autoWander:startsWander(inputs.running,actor,!!initialZone),
   prepareBody:bodies?(shapes,pivot,walking)=>{
    if(walking&&(actor.active??true)&&!actor.preview&&!shapes.length)throw Error('Physical walking requires a contact body');
    bodies.push({shapes,pivot,motor:actor.motor});
   }:null});
 }
 if(bodies)checkRestartClock(bodies);
 await prepare(inputs);
 return entry.open('mushfinger/living-scene',inputs,{checkCurrent});
}

// A composition of the ordinary creature consumer, not another motion engine.
// Shared source data is read-only; Bone palettes, bodies, controls and clocks
// belong to each actor. Actor ids survive a recipe roundtrip; scene ids do not.
export async function createLivingScene({host,inputs={},record=()=>{}},dependencies={}) {
 validateLivingSetup(inputs);
 const actors=new Map(),pending=new Set(),sourceCache=new Map(),skinCache=new Map(),zones=new Map();
 const initialMotors=inputs.actors.filter(a=>a.motor!==undefined).map(a=>[a.id,a.motor]);
 const encounters=inputs.encounters?createEncounterWorld(inputs.encounters,initialMotors):null;
 const frameCallbacks=new Set();let frameSession=null,stopFrame=null,bodyGuide=null,seated=false;
 // A physical step can only hand off a goal after the coupled solve. Give
 // delayed frames another steering opportunity each motor response interval.
 function physicalParts(seconds){
  if(!Number.isFinite(seconds)||seconds<0)throw Error('Finite nonnegative encounter time required');
  const parts=inputs.encounters?.response==='physical'?Math.max(1,Math.ceil(seconds/physicalInterval)):1;
  if(!Number.isSafeInteger(parts))throw Error('Encounter interval exceeds clock resolution');
  return parts;
 }
 // A running file may await several different sources. Give the shared
 // clock its origin only after every initial actor and gate is in place.
 function startRoomClock(){
  if(!seated||stopFrame||!frameCallbacks.size)return;
  stopFrame=frameSession.onFrame(frame=>{
   try{
    const parts=physicalParts(frame.deltaSeconds),deltaSeconds=frame.deltaSeconds/parts;
    for(let i=0;i<parts;i++){
     const observation=encounters.beginStep();
     const timestampMs=frame.timestampMs==null?frame.timestampMs:frame.timestampMs-(parts-1-i)*deltaSeconds*1000;
     for(const callback of [...frameCallbacks])callback({...frame,deltaSeconds,timestampMs,observation});
     encounters.finishStep(i>0);
    }
    refreshBodyGuide();
   }catch(error){for(const row of actors.values())row.entry.operations.pause();throw error;}
  });
 }
 const onCreatureFrame=fn=>{
  frameCallbacks.add(fn);startRoomClock();
  return ()=>{frameCallbacks.delete(fn);if(!frameCallbacks.size){stopFrame?.();stopFrame=null;}};
 };
 if(encounters)frameSession=await host.scene.open();
 function refreshBodyGuide(){
  if(!bodyGuide?.visible)return;const shapes=encounters.read().physics?.shapes??[];
  while(bodyGuide.children.length>shapes.length){const m=bodyGuide.children.at(-1);m.removeFromParent();m.geometry.dispose();m.material.dispose();}
  shapes.forEach((s,i)=>{let m=bodyGuide.children[i];if(!m){m=new THREE.Mesh(new THREE.SphereGeometry(1,12,8),new THREE.MeshBasicMaterial({color:0x67ecdf,wireframe:true,transparent:true,opacity:.55,depthTest:false}));m.renderOrder=100;bodyGuide.add(m);}m.position.fromArray(s.position);m.scale.setScalar(s.radius);});frameSession.redraw();
 }
 const authored=inputs.zones!==undefined;
 let running=inputs.running??false,zoneSession=null,sceneControls=null;
 if(typeof running!=='boolean'||authored&&!Array.isArray(inputs.zones))throw Error('Invalid scene run state or zones');
 let disposed=false,mountRoot=null,serial=0,tail=Promise.resolve();
 const cache=(store,load)=>input=>{
  const key=JSON.stringify(['case','case_sha256','motion','motion_sha256','frame','frame_sha256','prefix','prefix_sha256'].map(name=>input[name]??null));
  // A reopened file may claim the same digest for different embedded bytes.
  // Let the loader verify those bytes before Open can dispose the live room.
  const cached=store.get(key);
  if(cached&&cached.bytes===input.motion_data)return cached.promise;
  const promise=Promise.resolve().then(()=>load(input));
  store.set(key,{bytes:input.motion_data,promise});
  promise.catch(()=>{if(store.get(key)?.promise===promise)store.delete(key);});
  return promise;
 };
 const deps={...dependencies,publishInspector:false,loadSources:cache(sourceCache,dependencies.loadSources??loadFullBodySources),loadSkin:cache(skinCache,dependencies.loadSkin??loadFullBodySkin)};
 const active=()=>{if(disposed)throw Error('Living scene is disposed');};
 // A paused scene can still advance exactly. Its active walkers need a
 // contact body before their first command, even before they have a motor.
 function checkWalker(row,{active=row.active,preview=row.preview,places=row.places,run=running,starting=false}={}){
  if(inputs.encounters?.response!=='physical'||!active||preview)return;
  if((starting||run&&places.some(usesZone)||row.entry.read().action.kind==='wander')&&!row.entry.operations.encounterBody().mounted)
   throw Error('Physical walking requires a contact body');
 }
 const get=id=>{active();const row=actors.get(id);if(!row)throw Error(`Unknown actor: ${id}`);return row;};
 const transformOf=root=>({position:root.position.toArray(),quaternion:root.quaternion.toArray(),scale:root.scale.toArray()});
 const zoneRead=row=>({id:row.id,label:row.root.userData.kaminosSceneObject?.label??row.label,transform:transformOf(row.root),hostId:row.asset.id,mounted:Boolean(row.root.parent)});
 function liveZones(row){return row.places.filter(usesZone).map(p=>{const zone=zones.get(p.zoneId);if(!zone?.root.parent)throw Error('Referenced Wander zone is missing');return {...zone,preference:p.preference};});}
 function behavior(row){let available=[],error=null;try{available=liveZones(row);}catch(e){error=e.message;}return {active:row.active,preview:row.preview,sceneRunning:running,status:row.preview?'Motion preview':error??(!row.active?'Held':!available.length?'No active places':!running?'Paused with scene':row.entry.read().playback.status==='playing'?'Wandering':'Held'),error};}
 function refreshAll(){for(const row of actors.values())row.refreshPanel?.();if(sceneControls){sceneControls.button.textContent=running?'Ⅱ Pause scene':'▶ Run scene';sceneControls.status.textContent=running?'Active creatures running':'Scene paused';}}
 async function applyGate(row){if(row.preview)return;let available=[];try{available=liveZones(row);}catch{}if(startsWander(running,row,available.length)){if(row.entry.read().action.kind!=='wander')await row.entry.operations.action({kind:'wander'});row.entry.operations.play();}else row.entry.operations.pause();}
 function seatZone(row){if(!mountRoot||row.seating||!host.controls.mountObject)return;const document=host.controls.document,properties=document.createElement('section'),title=document.createElement('strong'),description=document.createElement('p');properties.className='creature-zone-properties';title.textContent=row.label;description.textContent='Shared Wander zone. Move, rotate or scale it with the ordinary scene controls. Each creature chooses its own enabled places and preferences.';properties.append(title,description);row.seating=host.controls.mountObject({asset:row.asset,properties});}
 async function addZone(spec){checkZone(spec);if(zones.has(spec.id))throw Error('Duplicate zone');const root=new THREE.Group();root.name=spec.label;root.userData.kaminosEditorOnly=true;
  // WebGPU rejects LineLoop. Repeat the first point in a supported Line so the
  // visible boundary and its ordinary screen-space selection share geometry.
  const edge=new THREE.Line(new THREE.BufferGeometry().setFromPoints(Array.from({length:65},(_,i)=>new THREE.Vector3(Math.cos((i%64)/64*Math.PI*2),0,Math.sin((i%64)/64*Math.PI*2)))),new THREE.LineBasicMaterial({color:0x55cbd7,depthTest:false}));edge.renderOrder=90;root.userData.kaminosHelperKind='zones';root.add(edge);
  root.position.fromArray(spec.transform.position);root.quaternion.fromArray(spec.transform.quaternion);root.scale.fromArray(spec.transform.scale);
  const asset=await zoneSession.attach(root,{owned:true,metadata:{fileName:spec.label,label:spec.label,source:null}});const row={id:spec.id,label:spec.label,root,asset};zones.set(spec.id,row);seatZone(row);return zoneRead(row);
 }
 const serialEdit=fn=>{const operation=tail.then(()=>{active();return fn();});tail=operation.catch(()=>{});return operation;};
 function motorRecipe(id){
  const motor=encounters?.motorState(id);
  return motor?{motor}:{};
 }
 function read(){active();return {schema:'kaminos.living-scene.v1',encounters:encounters?.read()??null,...(authored?{running,zones:[...zones.values()].map(zoneRead)}:{}),actors:[...actors.values()].map(row=>({id:row.id,label:row.label,...(authored?{active:row.active,places:structuredClone(row.places),behavior:behavior(row)}:{}),state:row.entry.read()})),recipe:{...structuredClone(inputs),...(encounters?{encounters:{avoidance:encounters.read().avoidance,response:encounters.read().response}}:{}),...(authored?{running,zones:[...zones.values()].filter(row=>row.root.parent).map(row=>{const {hostId,mounted,...spec}=zoneRead(row);return spec;})}:{}),actors:[...actors.values()].filter(row=>row.entry.read().playback.status!=='removed').map(row=>({id:row.id,label:row.label,...(authored?{active:row.active,preview:row.preview,places:structuredClone(row.places)}:{}),...motorRecipe(row.id),creature:row.entry.read().recipe}))}};}
 function guardRoom(){
  // Logical IDs survive replacement. Keep the actual bodies and their
  // checks from file selection until the owner is about to close the room.
  const checks=Array.from(actors.values(),row=>({row,check:row.entry.guardReplacement()}));
  return ()=>{
   active();
   if(pending.size||actors.size!==checks.length||checks.some(({row})=>actors.get(row.id)!==row))
    throw Error('Creatures changed during Open. The current room is intact. Open the setup again to replace it.');
   for(const {check} of checks)check();
  };
 }
 function showOpenError(message){
  // The author may be inspecting a different animal by the time Open finishes.
  for(const row of actors.values())if(row.setupError)row.setupError.textContent=message;
 }
 async function construct(spec,{replacing=false}={}){
  checkActor(spec);if(pending.has(spec.id))throw Error(`Actor is being constructed: ${spec.id}`);
  const row={id:spec.id,label:spec.label,entry:null,mounted:null,active:spec.active??true,preview:spec.preview??false,places:authored?checkPlaces(spec.places??[],new Set(zones.keys())):[]};
  pending.add(spec.id);
  const scopedHost={...host,controls:{...host.controls}};
  if(encounters)scopedHost.scene={...host.scene,open:async()=>{const session=await host.scene.open();const releases=[];return {...session,onFrame:fn=>{const release=onCreatureFrame(fn);releases.push(release);return release;},async dispose(){for(const release of releases)release();await session.dispose();}};}};
  if(host.controls.mountObject)scopedHost.controls.mountObject=options=>{
   const document=host.controls.document,bar=document.createElement('div'),title=document.createElement('strong'),duplicate=document.createElement('button'),remove=document.createElement('button'),error=document.createElement('output');
   title.textContent=spec.label;duplicate.textContent='Duplicate creature';remove.textContent='Remove creature';error.setAttribute('role','alert');
   const call=async action=>{try{await action();error.textContent='';}catch(e){error.textContent=e.message;}};
   duplicate.onclick=()=>call(()=>operations.duplicate({id:spec.id}));remove.onclick=()=>call(()=>operations.remove({id:spec.id}));
   bar.style.cssText='display:grid;gap:6px';bar.append(title,duplicate,remove,error);options.properties.prepend(bar);
   const setup=document.createElement('details'),summary=document.createElement('summary'),save=document.createElement('button'),open=document.createElement('input');summary.textContent='Save / open creatures';save.textContent='Save creatures';open.type='file';open.accept='.json,application/json';open.setAttribute('aria-label','Open creatures setup');
   save.onclick=()=>call(async()=>{const recipe=operations.saveSetup();const url=URL.createObjectURL(new Blob([JSON.stringify(recipe,null,2)+'\n'],{type:'application/json'})),link=document.createElement('a');link.href=url;link.download='creatures.setup.json';link.click();URL.revokeObjectURL(url);});
   row.setupError=error;
   open.onchange=async()=>{
    const file=open.files?.[0];if(!file)return;
    open.value='';showOpenError('');
    try{
     const entry=globalThis.window?.kaminosWorkbenchExperiments;
     if(!entry?.open)throw Error('Shared creature entry is unavailable');
     const checkCurrent=guardRoom();
     await openLivingSetup({entry,inputs:JSON.parse(await file.text()),loadSources:deps.loadSources,checkCurrent});
    }catch(e){showOpenError(e.message);}
   };
   setup.append(summary,save,open);options.properties.append(setup);
   return host.controls.mountObject(options);
  };
  const extra=authored?{allowClipReplay:()=>row.preview,zoneProvider:{roots:()=>liveZones(row),shouldRun:()=>startsWander(running,row,true),autoWander:startsWander(running,row,row.places.some(usesZone))},mountProperties:options=>{const panel=mountCreatureProperties({...options,behaviorContext:{read:()=>({behavior:behavior(row),places:structuredClone(row.places),zones:[...zones.values()].map(zoneRead)}),setActive:active=>operations.setActive({id:row.id,active}),setPlaces:places=>operations.setPlaces({id:row.id,places}),setPreview:preview=>operations.setPreview({id:row.id,preview}),selectZone:id=>operations.selectZone({id}),addZone:()=>operations.addZone({actorId:row.id})}});row.refreshPanel=panel.update;return panel;}}:{};
  try{row.entry=await createWalkingCreature({host:scopedHost,inputs:roomCreature(inputs,spec),record:event=>record({...event,actor:spec.id})},{...deps,...extra,replacing,encounterContext:encounters?.actor(spec.id)});active();checkWalker(row);return row;}
  catch(error){await row.entry?.dispose();throw error;}finally{pending.delete(spec.id);}
 }
 function seat(row){
  if(!mountRoot)return;
  for(const zone of zones.values())seatZone(zone);
  // Reuse the same selection-context property/transport seating. No per-actor
  // left-hand dashboard or private selection mechanism is introduced.
  row.mounted=row.entry.mount({root:mountRoot,invoke:(operation,input)=>operations.actor({id:row.id,operation,input}),reopen:creature=>operations.replace({id:row.id,creature})});
 }
 async function add(spec){checkActor(spec);if(actors.has(spec.id))throw Error(`Duplicate actor: ${spec.id}`);const row=await construct(spec);try{actors.set(row.id,row);seat(row);if(authored)await applyGate(row);refreshAll();return read();}catch(error){actors.delete(row.id);await row.entry.dispose();throw error;}}
 async function remove(id){const row=get(id);await row.entry.dispose();actors.delete(id);return read();}
 const operations={
  saveSetup(){
   // Keep clip bytes out of frequent scene reads. Only the walking owner
   // knows which take is assigned when the editor displays a preview.
   const recipe=read().recipe;
   for(const actor of recipe.actors){
    const row=get(actor.id);
    actor.creature=row.entry.operations.saveSetup();
    checkWalker(row);
   }
   validateLivingSetup(recipe);
   return recipe;
  },
  contactBodies:async({visible}={})=>{if(!encounters||typeof visible!=='boolean')throw Error('Encounter bodies require boolean visibility');if(!bodyGuide){bodyGuide=new THREE.Group();bodyGuide.name='Physical contact bodies';bodyGuide.userData.kaminosEditorOnly=true;await frameSession.attach(bodyGuide,{owned:true,metadata:{fileName:bodyGuide.name}});}bodyGuide.visible=visible;refreshBodyGuide();frameSession.redraw();return read();},
  avoidance:({enabled}={})=>{if(!encounters)throw Error('This room has no encounter settings');encounters.setAvoidance(enabled);sceneControls?.avoidance&&(sceneControls.avoidance.checked=enabled);return read();},
  advance:async({seconds}={})=>{
   if(running)throw Error('Pause scene before exact encounter advance');
   const parts=physicalParts(seconds);
   for(let i=0;i<parts;i++){
    const observation=encounters?.beginStep();
    for(const row of actors.values())if(row.active&&!row.preview&&row.entry.read().action.kind==='wander')await row.entry.operations.advance({seconds:seconds/parts,observation});
    encounters?.finishStep(i>0);
   }
   refreshBodyGuide();return read();
  },
  actor:async({id,operation,input}={})=>{const row=get(id);if(!Object.hasOwn(row.entry.operations,operation))throw Error(`Unknown actor operation: ${operation}`);if(authored&&operation==='action'){if(!['preview','wander'].includes(input?.kind))throw Error('Unknown creature action');return operations.setPreview({id,preview:input.kind==='preview'});}if(authored&&!row.preview){if(operation==='play'||operation==='pause')return operations.setActive({id,active:operation==='play'});if(['replay','seek','mode'].includes(operation))throw Error('Enter explicit motion preview before clip playback');}return row.entry.operations[operation](input);},
  setRunning:({running:value}={})=>serialEdit(async()=>{if(!authored||typeof value!=='boolean')throw Error('Scene behavior requires an explicit running flag');if(value)for(const row of actors.values())checkWalker(row,{run:true});running=value;for(const row of actors.values()){if(!running)row.entry.operations.pause();else await applyGate(row);}refreshAll();record({kind:'living.run',running});return read();}),
  setActive:({id,active:value}={})=>serialEdit(async()=>{if(typeof value!=='boolean')throw Error('Behavior active must be boolean');const row=get(id);checkWalker(row,{active:value});row.active=value;await applyGate(row);refreshAll();record({kind:'living.active',id,active:value});return read();}),
  setPlaces:({id,places}={})=>serialEdit(async()=>{const next=checkPlaces(places,new Set(zones.keys())),row=get(id);checkWalker(row,{places:next});row.places=next;await applyGate(row);refreshAll();record({kind:'living.places',id,places:next});return read();}),
  setPreview:({id,preview}={})=>serialEdit(async()=>{if(typeof preview!=='boolean')throw Error('Preview must be boolean');const row=get(id),state=row.entry.read();if(preview||liveZones(row).length||state.recipe.held_wander||state.recipe.wander){
   checkWalker(row,{preview,starting:!preview});
   await row.entry.operations.action({kind:preview?'preview':'wander'});
  }row.preview=preview;if(preview)row.entry.operations.pause();else await applyGate(row);refreshAll();return read();}),
  selectZone:({id}={})=>{const zone=zones.get(id);if(!zone?.root.parent)throw Error('Unknown Wander zone');(host.scene.select??globalThis.window?.selectSceneObject)?.(zone.asset.id);return zoneRead(zone);},
  addZone:({actorId,spec}={})=>serialEdit(async()=>{if(!authored)throw Error('Shared zones are unavailable');const row=actorId?get(actorId):null;if(!spec){const p=row?.entry.read().transform.position??[0,0,0];let id;do{id=`zone-${++serial}`;}while(zones.has(id));spec={id,label:`Wander zone ${serial}`,transform:{position:[p[0],inputs.zoneHeight??p[1],p[2]],quaternion:[0,0,0,1],scale:[1,1,1]}};}const result=await addZone(spec);if(row){row.places.push({zoneId:spec.id,enabled:true,preference:1});await applyGate(row);}refreshAll();return result;}),
  add:spec=>serialEdit(()=>add(spec)),
  remove:({id}={})=>serialEdit(()=>remove(id)),
  replace:({id,creature}={})=>{
   // Authored choices can change outside the serialized scene commands,
   // including while this request is waiting for another scene command.
   const requested=actors.get(id),checkRequested=requested?.entry.guardReplacement();
   return serialEdit(async()=>{
    const old=get(id),spec={id,label:old.label,active:old.active,preview:old.preview,places:old.places,creature};
    const check=old===requested?checkRequested:old.entry.guardReplacement();
    check();
    const next=await construct(spec,{replacing:true});
    try{
     if(authored)await applyGate(next);
     check();
     seat(next);
     // Transfer the existing selection only after acceptance, while both
     // registrations are live. A click during the load still wins.
     host.scene.replaceSelection?.(old.entry.read().host.id,next.entry.read().host.id);
    }catch(error){await next.entry.dispose();throw error;}
    await old.entry.dispose();actors.set(id,next);
    // Rejected candidates never reach this point. The replacement owns
    // the logical ID now, including a restart that has not stepped yet.
    if(inputs.encounters?.response==='physical'&&!next.entry.operations.encounterBody().mounted)encounters.forgetMotor(id);
    refreshAll();return read();
   });
  },
  duplicate:({id}={})=>serialEdit(async()=>{
   const old=get(id),creature=structuredClone(old.entry.operations.saveSetup());creature.transform.position[0]+=3*creature.transform.scale[0];
   let next;do{next=`creature-${++serial}`;}while(actors.has(next));
   return add({id:next,label:`${old.label} copy`,active:old.active,preview:old.preview,places:old.places,creature});
  }),
  select:({id}={})=>{const row=get(id),state=row.entry.read();if(state.playback.status==='removed')throw Error('Creature was removed from the scene');globalThis.window?.selectSceneObject?.(state.host.id);return state;},
 };
 const registry={read,invoke:(id,operation,input)=>operations.actor({id,operation,input}),inspect:(id,options)=>get(id).entry.inspect(options),pose:(id,options)=>get(id).entry.pose(options)};
 async function dispose(){if(disposed)return;disposed=true;await tail;sceneControls?.node.remove();for(const row of zones.values())row.seating?.dispose();const results=await Promise.allSettled([...actors.values()].map(row=>row.entry.dispose()));stopFrame?.();encounters?.dispose();await frameSession?.dispose();await zoneSession?.dispose();zones.clear();actors.clear();sourceCache.clear();skinCache.clear();if(globalThis.window?.kaminosCreatureActors===registry)delete window.kaminosCreatureActors;const failures=results.filter(r=>r.status==='rejected').map(r=>r.reason);if(failures.length)throw new AggregateError(failures,'Living scene cleanup failed');}
 try{
  // Preflight identity before mounting anything, including an accidental duplicate.
  if(authored){zoneSession=await host.scene.open();for(const spec of inputs.zones)await addZone(spec);}
  for(const spec of inputs.actors)await add(spec);
  if(inputs.view){const session=await host.scene.open();try{session.setView(inputs.view);}finally{await session.dispose();}}
  seated=true;startRoomClock();
  if(globalThis.window)window.kaminosCreatureActors=registry;
  return {...registry,operations,dispose,mount({root}){mountRoot=root;for(const row of actors.values())seat(row);if(authored&&!sceneControls){
   const document=host.controls.document,node=document.createElement('span'),button=document.createElement('button'),status=document.createElement('span');node.className='living-scene-run';node.style.cssText='display:flex;align-items:center;gap:8px';button.type='button';button.setAttribute('aria-label','Run or pause scene behavior');button.title='Run active creatures in this scene';status.style.fontSize='11px';button.onclick=async()=>{try{await operations.setRunning({running:!running});}catch(e){status.textContent=e.message;}};node.append(button,status);
   let avoidance=null;if(encounters){const label=document.createElement('label');label.textContent='Avoid creatures';label.style.cssText='display:flex;align-items:center;gap:5px';avoidance=document.createElement('input');avoidance.type='checkbox';avoidance.checked=encounters.read().avoidance;avoidance.setAttribute('aria-label','Avoid creatures');avoidance.onchange=()=>operations.avoidance({enabled:avoidance.checked});label.prepend(avoidance);node.append(label);
    if(encounters.read().response==='physical'){const proxyLabel=document.createElement('label'),proxy=document.createElement('input');proxy.type='checkbox';proxy.setAttribute('aria-label','Contact bodies');proxyLabel.append(proxy,document.createTextNode?document.createTextNode('Contact bodies'):'Contact bodies');proxy.onchange=()=>operations.contactBodies({visible:proxy.checked});node.append(proxyLabel);}
   }
   (document.getElementById('scene-add-menu')?.closest('nav')??root).append(node);sceneControls={node,button,status,avoidance};refreshAll();
  }}};
 }catch(error){await dispose();throw error;}
}

export default {id:'mushfinger/living-scene',title:'Creatures · shared world',create:createLivingScene};
