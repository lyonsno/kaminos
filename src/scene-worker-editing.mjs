import {duplicateSceneRecord,placeSceneDuplicate} from './scene-duplicate.mjs';
import {sceneObjectTransformState} from './scene-object-state.mjs';
import {ordinaryObjectType,newWorkerObject} from './scene-worker-objects.mjs';
import {GROUP_TYPE,identityGroupPose} from './scene-group.mjs';
import {checkedPose} from './scene-edit-session.mjs';
import {createSceneMaterialOperations} from './scene-material-operations.mjs';

export function assertSelectionScene(scene,input,kind='selected'){
 const origin=input?.sceneGeneration;
 if(origin!==undefined&&origin!==scene.generation)throw Error('The '+kind+' scene was replaced');
}

// One ordered semantic operation may prepare resources asynchronously. Only
// its live writes enter the existing synchronous foreground service. The page
// and asset drawer consume the same commands and accepted scene projection.
export function createSceneWorkerEditing({ordinary,edits,projection,beginPlacement,cancelPlacement,fireInspector=null,materialDefinitions=[]}) {
 const {workingScene:scene,authored}=ordinary;
 let context=null,lastReceipt=null,insideCommit=false,materialGesture=null;
 const current=()=>{if(!context)throw Error('Scene editing requires its ordered operation context');context.assertCurrent();};
 async function prepare(run){
  current();
  return context.withFrames(async()=>{current();const value=await run();current();return value;},{foregroundEdits:false});
 }
 async function commit(run){
  current();
  const receipt=await context.commitForeground(()=>{
   insideCommit=true;try{return run();}finally{insideCommit=false;}
  });
  lastReceipt=receipt;
  // Ordered operations consume the foreground receipt here. Forward each
  // draw as it happens, even when another commit or preparation follows.
  const draw=receipt.foregroundReceipt?.result;
  if(draw?.sceneDrawn)context.report({sceneDraw:draw,domainGuide:receipt.ui?.domainGuide});
  return receipt.value;
 }
 const write=run=>context&&!insideCommit?commit(run):run();
 const materialTarget='@scene-materials';
 edits.register(materialTarget,{read:ordinary.materials.read,check:ordinary.materials.check,
  write(value){
   if(!context||insideCommit)return ordinary.materials.write(value);
   return (async()=>{await prepare(()=>ordinary.materials.prepare(value));return commit(()=>ordinary.materials.write(value));})();
  }});
 let activeFireKey=null,fireGesture=null;
 const fireTarget='@fire-inspector';
 if(fireInspector)edits.register(fireTarget,{
  read:()=>fireInspector.value(activeFireKey.id,activeFireKey.key),
  readForReplay:({id,key})=>fireInspector.value(id,key),
  check:value=>value,
  write:value=>write(()=>fireInspector.write(value,context)),
 });
 const coverageTarget='@fire-particle-coverage';
 let coverageToken=null;
 if(fireInspector?.readCoverage)edits.register(coverageTarget,{read:fireInspector.readCoverage,check:value=>value,write:value=>write(()=>fireInspector.writeCoverage(value))});
 const gridTarget='@fire-grids';
 if(fireInspector?.gridValues)edits.register(gridTarget,{read:()=>fireInspector.gridValues(),check:value=>value,write:value=>write(()=>fireInspector.writeGrid(value,context))});
 const sourceEnabledTarget='@flame-source-enabled';
 if(fireInspector?.readSourceEnabled)edits.register(sourceEnabledTarget,{read:()=>fireInspector.readSourceEnabled(),check:value=>value,write:value=>write(()=>fireInspector.writeSourceEnabled(value,context))});
 const fineCoverageTarget='@fire-fine-coverage';
 if(fireInspector?.readFineCoverage)edits.register(fineCoverageTarget,{read:()=>fireInspector.readFineCoverage(),check:value=>value,write:value=>write(()=>fireInspector.writeFineCoverage(value,context))});
 const adaptiveMaterialTarget='@fire-adaptive-material';
 if(fireInspector?.readAdaptiveMaterial)edits.register(adaptiveMaterialTarget,{read:()=>fireInspector.readAdaptiveMaterial(),check:value=>value,write:value=>write(()=>fireInspector.writeAdaptiveMaterial({patch:value.value,authored:value.authored},context))});
 let activeMaterialOrigin=undefined;
 const materialOperations=createSceneMaterialOperations({materials:ordinary.materials,definitions:materialDefinitions,
  selected:id=>scene.find(id??scene.selection.activeId),assertAvailable:current,prepare,
  apply:(value,label)=>commit(()=>{
   assertSelectionScene(scene,{sceneGeneration:activeMaterialOrigin},'material');
   try{return edits.apply(materialTarget,value,label);}
   catch(error){if(edits.state().active?.id===materialTarget)edits.cancel();throw error;}
  })});
 const gesture=input=>{
  if(!materialGesture||input?.gestureId!==materialGesture.id||scene.generation!==materialGesture.generation||edits.state().active?.id!==materialTarget)throw Error('Material gesture is stale or absent');
  return materialGesture;
 };
 const foregroundCommands={
  'scene.materialBegin'(input,ctx){
   ctx.assertCurrent();if(!ordinary.materials.recipe(input.recipeId))throw Error('Material missing');
   edits.begin(materialTarget,input.label??'Edit material');
   materialGesture={id:crypto.randomUUID(),recipeId:input.recipeId,generation:scene.generation,requestId:ctx.requestId};
   return {gestureId:materialGesture.id,ui:projection()};
  },
  'scene.materialPreview'(input,ctx){
   ctx.assertCurrent();const active=gesture(input);if(input.recipeId!==active.recipeId)throw Error('Material gesture belongs to another recipe');
   const next=ordinary.materials.read(),recipe=next.recipes.find(row=>row.id===active.recipeId),definition=materialDefinitions.find(row=>row.id===recipe.implementation);
   const before=definition.resourceKey?.(recipe.parameters);
   if(input.patch.name!==undefined)recipe.name=input.patch.name;
   if(input.patch.parameters)recipe.parameters={...recipe.parameters,...input.patch.parameters};
   if(before!==definition.resourceKey?.(recipe.parameters))throw Error('Material source changes require the prepared material edit operation');
   edits.preview(next);return {ui:projection()};
  },
  'scene.materialCommit'(input,ctx){ctx.assertCurrent();gesture(input);edits.commit();materialGesture=null;return {ui:projection()};},
  'scene.materialCancel'(input,ctx){ctx.assertCurrent();gesture(input);edits.cancel();materialGesture=null;return {ui:projection()};},
 };
 // The page can be one or more projections behind an earlier ordered Add.
 // Capture the actual target just before replay in this same operation.
 async function replay(method){
  const previousSelection=scene.selection;
  return {previousSelection,changed:await edits[method]()};
 }
 async function operation(ctx,run){
  if(context)throw Error('Another ordered scene edit is active');
  ctx.assertCurrent();context=ctx;lastReceipt=null;
  try{
   const value=await run();current();
   return {...value,ui:projection(),mutationApplied:lastReceipt?.mutationApplied===true};
  }catch(error){
   if(lastReceipt?.mutationApplied===true&&!Object.hasOwn(error,'mutationApplied'))error.mutationApplied=true;
   if(error.mutationApplied===true)try{context.report({ui:projection()});}catch{/* canceled contexts cannot publish; the page can query accepted state */}
   throw error;
  }finally{context=null;lastReceipt=null;}
 }
 function sourceRecord(input){
  if(!input||typeof input.source!=='string')throw Error('Scene Add requires a retained mesh source');
  const assetOrigin={...structuredClone(input.assetOrigin??{}),...(input.provenance!==undefined?{provenance:structuredClone(input.provenance)}:{})};
  const record=authored.records.normalize({...input,id:`glb:${crypto.randomUUID()}`,type:'glb',
   fileName:input.fileName??'object.glb',label:input.label??input.fileName??'Mesh',
   transform:checkedPose(input.transform??{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]}),
   ...(Object.keys(assetOrigin).length?{assetOrigin}:{})});
  authored.assertLoadable([record]);return record;
 }
 async function insert(record,{source=null,interactive=false,before,sceneGeneration}={}){
  let prepared,token;
  try{
   await prepare(async()=>{assertSelectionScene(scene,{sceneGeneration},'add');prepared=await authored.membership.prepareReconstruction(record);});
   await commit(()=>{
    assertSelectionScene(scene,{sceneGeneration},'add');
    if(edits.state().active)throw Error('Finish the active scene edit first');
    // A delayed reconstruction must still belong to the requested gesture.
    if(interactive){
     if(scene.selection.ids.length!==1||scene.selection.activeId!==source.id||scene.find(source.id)!==source)throw Error('Select one object to duplicate');
     const pose=sceneObjectTransformState(source.object);
     if(before&&!['position','rotation','scale'].every(key=>pose[key].every((v,i)=>v===before[key]?.[i])))throw Error('Object moved before duplication began');
    }
    const previousSelection=scene.selection;
    edits.assertCanRecordApplied(authored.membership.ensureTarget(record.id));
    const entry=prepared.commit();
    const select=id=>scene.select([id],id);
    if(source){
     const bindings=ordinary.materials.bindings(source.id);
     if(bindings.length)ordinary.materials.restoreBindings(entry,bindings);
     token=placeSceneDuplicate({scene,source,copyId:entry.id,interactive,previousSelection,select,
      remove:authored.membership.remove,record:authored.membership.recordInsertion,
      start:complete=>beginPlacement(entry.id,complete,previousSelection)});
     return;
    }
    select(entry.id);
    authored.membership.recordInsertion(entry.id);
   });
   return {objectId:record.id,...(token?{token}:{})};
  }catch(error){
   // A failed draw can lose the reply after admission. The page would have
   // no token to finish this provisional edit, so unwind it here.
   if(token)await commit(()=>cancelPlacement(token));
   throw error;
  }finally{prepared?.dispose();}
 }
 // The first and last sources also create or retire a host. Take the
 // current authored state, including edits made since opening the document.
 const fieldTarget=type=>'@scene-field:'+type;
 function readField(type){
  const source=scene.objects.find(row=>row.type===type);
  const selection=structuredClone(scene.selection);
  if(!source)return {selection};
  const {record,index,groups}=authored.membership.snapshot(source.id);
  return {selection,record,index,groups,field:ordinary.sources.capture(type)};
 }
 async function changeField(type,next,label,sceneGeneration){
  assertSelectionScene(scene,{sceneGeneration},'add');
  const target=fieldTarget(type),sources=ordinary.sources;
  if(label)edits.assertCanRecordApplied(target);
  const before=readField(type);
  const select=()=>{
   if(next.selection)scene.select(next.selection.ids,next.selection.activeId,['flame-field','water-field']);
   if(label)edits.recordApplied(target,before,readField(type),label);
  };
  if(!next.record){
   if(!before.record||scene.objects.filter(row=>row.type===type).length!==1)throw Error('Expected one source to remove');
   await sources.stop(type,context);
   return commit(()=>{assertSelectionScene(scene,{sceneGeneration},'add');authored.membership.remove(before.record.id,{recordHistory:false});select();});
  }
  const {record}=next;
  if(before.record||scene.find(record.id))throw Error('Source already exists: '+record.id);
  await sources.start(structuredClone(next),context);
  try{
   assertSelectionScene(scene,{sceneGeneration},'add');
   const item=sources.prepareRecord(record,context);
   await commit(()=>{
    assertSelectionScene(scene,{sceneGeneration},'add');
    item.commit();
    if(next.index!=null)scene.move(record.id,next.index);
    if(next.groups)authored.membership.restoreGroups(scene.find(record.id),next.groups);
    select();
   });
  }catch(error){
   if(!scene.find(record.id))await sources.stop(type,context);
   throw error;
  }
 }
 for(const type of ['flame-emitter','local-liquid-emitter'])edits.register(fieldTarget(type),{
  read:()=>readField(type),check:value=>value,write:value=>changeField(type,value),
 });
 async function addSource(input){
  assertSelectionScene(scene,input,'add');
  if(!ordinary.sources)throw Error('Simulation sources are unavailable in this worker');
  const {record,field}=await prepare(()=>ordinary.sources.prepare(input,context));
  assertSelectionScene(scene,input,'add');
  authored.assertLoadable([record]);
  if(!field)return insert(record,{sceneGeneration:input?.sceneGeneration});
  if(edits.state().active)throw Error('Finish the active scene edit first');
  await changeField(record.type,{record,field,selection:{ids:[record.id],activeId:record.id}},'Add '+record.label,input?.sceneGeneration);
  return {objectId:record.id};
 }
 const groupTarget='@scene-groups';
 edits.register(groupTarget,{
  read:()=>({groups:structuredClone(scene.groups),selection:structuredClone(scene.selection)}),
  check:value=>value,
  write:value=>write(()=>{
   scene.setGroups(value.groups);
   scene.select(value.selection.ids,value.selection.activeId,['flame-field','water-field']);
  }),
 });
 const commands={
  'scene.group':(input,ctx)=>operation(ctx,()=>commit(()=>{
   assertSelectionScene(scene,input);
   const ids=[...new Set(input?.ids??scene.selection.ids)];
   if(!ids.length||ids.some(id=>!scene.find(id)||scene.find(id).groupId))throw Error('Choose ungrouped objects first');
   const id='group:'+crypto.randomUUID(),selected='@group:'+id;
   const transform=identityGroupPose();
   for(const member of ids)scene.find(member).object.position.toArray().forEach((v,i)=>transform.position[i]+=v/ids.length);
   const group={id,type:GROUP_TYPE,label:'Group',objectIds:ids,transform,createdAt:new Date().toISOString()};
   edits.apply(groupTarget,{groups:[...scene.groups,group],selection:{ids:[selected],activeId:selected}},'Group objects');
   return {groupId:id};
  })),
  'scene.addObject':(input,ctx)=>operation(ctx,()=>{
   assertSelectionScene(scene,input,'add');
   if(['flame-emitter','water-emitter','water-volume'].includes(input.kind))return addSource(input);
   const record=authored.records.normalize(newWorkerObject(input));
   authored.assertLoadable([record]);return insert(record,{sceneGeneration:input?.sceneGeneration});
  }),
  ...(fireInspector?.readCoverage?{'fire.coverageGesture':(input,ctx)=>operation(ctx,()=>commit(()=>{
   if(input.generation!==scene.generation)throw Error('Particle scene changed');
   if(input.phase==='release'){
    edits.discard(entry=>entry.id===coverageTarget,{preserveUnrelatedActive:true});coverageToken=null;return;
   }
   if(input.phase==='begin'){
    edits.begin(coverageTarget,input.label);coverageToken=input.token;return;
   }
   if(!coverageToken||coverageToken!==input.token||edits.state().active?.id!==coverageTarget)throw Error('Particle coverage edit is no longer active');
   if(input.phase==='preview'){
    try{edits.preview(input.patch);}catch(error){edits.cancel();coverageToken=null;throw error;}
   }else if(input.phase==='commit'||input.phase==='cancel'){
    input.phase==='commit'?edits.commit():edits.cancel();coverageToken=null;
   }else throw Error('Unknown coverage gesture');
  }))}:{}),
  ...(fireInspector?.readSourceEnabled?{'fire.setSourceEnabled':(input,ctx)=>operation(ctx,()=>{
   if(typeof input?.enabled!=='boolean')throw Error('Fire source enablement requires a Boolean');
   const enabled=input.enabled;
   return commit(()=>{
    assertSelectionScene(scene,input,'fire');
    const currentSource=fireInspector.readSourceEnabled();
    edits.apply(sourceEnabledTarget,{id:currentSource.id,enabled},enabled?'Enable fire source':'Disable fire source');
    return {enabled};
   });
  })}:{}),
  ...(fireInspector?.readFineCoverage?{'fire.setCoverage':(input,ctx)=>operation(ctx,()=>commit(()=>{
   assertSelectionScene(scene,input,'fire');
   const patch=input?.patch??input??{},history=input?.history!==false;
   if(!history)return {options:fireInspector.writeFineCoverage(patch,ctx)};
   const before=fireInspector.readFineCoverage();
   if(!before)throw Error('Add or load a flame before editing Fine coverage');
   edits.assertCanRecordApplied(fineCoverageTarget);
   const options=fireInspector.writeFineCoverage(patch,ctx);
   edits.recordApplied(fineCoverageTarget,before,options,'Edit Fine coverage');
   return {options};
  }))}:{}),
  ...(fireInspector?.readAdaptiveMaterial?{
   'fire.setAdaptiveMaterial':(input,ctx)=>operation(ctx,()=>commit(()=>{
    assertSelectionScene(scene,input,'fire');
    const patch=input?.patch??input??{},history=input?.history!==false;
    if(!history)return {result:fireInspector.writeAdaptiveMaterial({patch,authored:true},ctx)};
    const before=fireInspector.readAdaptiveMaterial();
    if(!before?.value)throw Error('Add or load a flame before editing adaptive material');
    edits.assertCanRecordApplied(adaptiveMaterialTarget);
    const result=fireInspector.writeAdaptiveMaterial({patch,authored:true},ctx);
    edits.recordApplied(adaptiveMaterialTarget,before,fireInspector.readAdaptiveMaterial(),'Edit adaptive material');
    return {result};
   })),
   'fire.adoptAdaptiveMaterial':(input,ctx)=>operation(ctx,()=>commit(()=>{
    assertSelectionScene(scene,input,'fire');
    return {adopted:fireInspector.adoptAdaptiveMaterial(input?.inputs??input??{},ctx)};
   })),
   ...(fireInspector?.observeAdaptiveMaterial?{'fire.observeAdaptiveMaterial':(input,ctx)=>operation(ctx,()=>commit(()=>({
    observation:fireInspector.observeAdaptiveMaterial(input?.options??input??{},ctx),
   })))}:{}),
  }:{}),
  ...(fireInspector?.gridValues?{'fire.applyGrid':(input,ctx)=>operation(ctx,async()=>{
   await commit(()=>{
    if(scene.generation!==input.generation)throw Error('Scene changed while the grid editor was open');
    const before=fireInspector.gridValues();
    if(Object.keys(before).some(key=>before[key]!==input.expected?.[key]))throw Error('Simulation grids changed. Reopen the grid editor to reload them.');
    edits.assertCanRecordApplied(gridTarget);
    fireInspector.writeGrid(input.values,ctx);
    edits.recordApplied(gridTarget,before,fireInspector.gridValues(),'Change simulation grids');
   });
   return fireInspector.grid();
  })}:{}),
  ...(fireInspector?{'fire.edit':(input,ctx)=>operation(ctx,async()=>{
   const {id,key}=input;
   await commit(()=>{
    if(input.generation!==scene.generation)throw Error('The selected fire scene changed before this edit');
    const ownsGesture=fireGesture&&edits.state().active?.id===fireTarget&&input.gestureId===fireGesture.token&&id===activeFireKey.id&&key===activeFireKey.key;
    if(input.phase==='cancel'){
     if(ownsGesture){edits.cancel();fireGesture=null;}
     return;
    }
    if(scene.selection.ids.length!==1||scene.selection.activeId!==id){
     if(ownsGesture){edits.cancel();fireGesture=null;}
     throw Error('Select this fire object before editing it');
    }
    if(input.phase==='commit'){
     if(!ownsGesture)throw Error('The fire scrub has ended');
     edits.commit();fireGesture=null;return;
    }
    if(input.phase==='preview'){
     if(!ownsGesture){
      if(edits.state().active||!input.gestureId)throw Error('Another edit owns the active scrub');
      activeFireKey={id,key};edits.begin(fireTarget,'Edit '+key);fireGesture={token:input.gestureId};
     }
     try{edits.preview({value:input.value});}
     catch(error){edits.cancel();fireGesture=null;throw error;}
     return;
    }
    if(input.phase!==undefined)throw Error('Unknown fire scrub operation');
    if(edits.state().active)throw Error('Finish the active scene edit first');
    edits.assertCanRecordApplied(fireTarget);
    const before=fireInspector.value(id,key);
    fireInspector.write(input,ctx);activeFireKey={id,key};
    edits.recordApplied(fireTarget,before,fireInspector.value(id,key),'Edit '+key);
   });
   return fireInspector.inspect(id);
  })}:{}),
  'scene.importAsset':(input,ctx)=>operation(ctx,()=>insert(sourceRecord(input))),
  'scene.remove':(input,ctx)=>operation(ctx,async()=>{
   assertSelectionScene(scene,input);
   if(edits.state().active)throw Error('Finish the active scene edit first');
   const id=input?.id??scene.selection.activeId;
   if(!id||!scene.find(id))throw Error('Choose a scene object to remove');
   const type=scene.find(id).type;
   if(type!=='glb'&&!ordinaryObjectType(type)){
    if(!['flame-emitter','local-liquid-emitter'].includes(type)||!ordinary.sources)throw Error('Remove this source through its domain owner');
    if(scene.objects.filter(row=>row.type===type).length===1){
     await changeField(type,{},'Remove '+scene.find(id).label);
     return {objectId:id};
    }
   }
   await commit(()=>{if(authored.membership.remove(id)===false)throw Error('Scene removal was refused');});
   return {objectId:id};
  }),
  'scene.duplicate':(input,ctx)=>operation(ctx,()=>{
   assertSelectionScene(scene,input,'placement');
   const id=input?.id??scene.selection.activeId;
   const entry=scene.find(id);if(!entry)throw Error('Choose a scene object to duplicate');
   if(!['glb','local-liquid-emitter','flame-emitter'].includes(entry.type)&&!ordinaryObjectType(entry.type))throw Error('Duplicate this source through its domain owner');
   const copyId=(entry.type==='local-liquid-emitter'?'water':entry.type)+':'+crypto.randomUUID();
   const copy=authored.records.normalize(duplicateSceneRecord(authored.records.serialize(entry),copyId));
   authored.assertLoadable([copy]);
   return insert(copy,{source:entry,interactive:input?.interactive===true,before:input?.before});
  }),
  'scene.undo':(_input,ctx)=>operation(ctx,()=>replay('undo')),
  'scene.redo':(_input,ctx)=>operation(ctx,()=>replay('redo')),
  'scene.editorState':(_input,ctx)=>operation(ctx,async()=>({})),
  'scene.materialCreate':(input,ctx)=>operation(ctx,async()=>{
   assertSelectionScene(scene,input,'material');
   activeMaterialOrigin=input?.sceneGeneration;
   try{return {recipeId:await materialOperations.create(input)};}
   finally{activeMaterialOrigin=undefined;}
  }),
  'scene.materialEdit':(input,ctx)=>operation(ctx,async()=>{
   assertSelectionScene(scene,input,'material');
   activeMaterialOrigin=input?.sceneGeneration;
   try{return {changed:await materialOperations.edit(input.recipeId,input.patch)};}
   finally{activeMaterialOrigin=undefined;}
  }),
  'scene.materialAssign':(input,ctx)=>operation(ctx,async()=>({changed:await materialOperations.assign(input)})),
  'scene.materialUnique':(input,ctx)=>operation(ctx,async()=>({recipeId:await materialOperations.makeUnique(input)})),
  'scene.materialSources':(input,ctx)=>operation(ctx,async()=>{
   const definition=materialDefinitions.find(row=>row.id===input.implementation);if(!definition?.sources)throw Error('Material checkpoint catalogue is unavailable');
   return {sources:await prepare(()=>definition.sources())};
  }),
 };
 function materialProjection(){
  const entry=scene.find(scene.selection.activeId);
  return {...ordinary.materials.document(),objectId:entry?.id??null,
   gesture:materialGesture&&edits.state().active?.id===materialTarget?{gestureId:materialGesture.id,recipeId:materialGesture.recipeId,requestId:materialGesture.requestId}:null,
   slots:ordinary.materials.slots(entry).map(({key,label,recipeId,base})=>({key,label,recipeId,nodeMaterial:base?.isNodeMaterial===true})),
   definitions:materialDefinitions.map(({id,version,title,description,fields,sources})=>({id,version,title,description,fields:structuredClone(fields),hasSources:typeof sources==='function'}))};
 }
 // After device replacement the page no longer owns the pointer gesture.
 // Roll back synchronously while the replacement domain owners are attached.
 function cancelInterrupted(ctx){
  ctx.assertCurrent();
  if(context)throw Error('Another ordered scene edit is active');
  context=ctx;insideCommit=true;
  try{edits.cancel();materialGesture=null;fireGesture=null;coverageToken=null;}
  finally{insideCommit=false;context=null;}
 }
 return Object.freeze({prepare,commit,write,materialProjection,cancelInterrupted,clear:()=>{materialGesture=null;},foregroundCommands:Object.freeze(foregroundCommands),constructionContext:()=>{current();return context;},commands:Object.freeze(commands)});
}
