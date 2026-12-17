import {checkedPose} from './scene-edit-session.mjs';
import {createSceneMaterialOperations} from './scene-material-operations.mjs';

// One ordered semantic operation may prepare resources asynchronously. Only
// its live writes enter the existing synchronous foreground service. The page
// and asset drawer consume the same commands and accepted scene projection.
export function createSceneWorkerEditing({ordinary,edits,projection,fireInspector=null,materialDefinitions=[]}) {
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
 const materialOperations=createSceneMaterialOperations({materials:ordinary.materials,definitions:materialDefinitions,
  selected:id=>scene.find(id??scene.selection.activeId),assertAvailable:current,prepare,
  apply:(value,label)=>commit(()=>{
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
 async function insert(record,{bindings=[]}={}){
  let prepared;
  try{
   await prepare(async()=>{prepared=await authored.membership.prepareReconstruction(record);});
   await commit(()=>{
    const entry=prepared.commit();
    if(bindings.length)ordinary.materials.restoreBindings(entry,bindings);
    scene.select([entry.id],entry.id);
    authored.membership.recordInsertion(entry.id);
   });
   return {objectId:record.id};
  }finally{prepared?.dispose();}
 }
 const commands={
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
   const id=input?.id??scene.selection.activeId;
   if(!id||!scene.find(id))throw Error('Choose a scene object to remove');
   if(scene.find(id).type!=='glb')throw Error('Remove this source through its domain owner');
   await commit(()=>{if(authored.membership.remove(id)===false)throw Error('Scene removal was refused');});
   return {objectId:id};
  }),
  'scene.duplicate':(input,ctx)=>operation(ctx,()=>{
   const id=input?.id??scene.selection.activeId;
   const entry=scene.find(id);if(!entry)throw Error('Choose a scene object to duplicate');
   if(entry.type!=='glb')throw Error('Duplicate this source through its domain owner');
   const record=authored.records.serialize(entry);
   return insert(sourceRecord({...record,label:`${entry.label??entry.fileName} copy`}),{bindings:ordinary.materials.bindings(id)});
  }),
  'scene.undo':(_input,ctx)=>operation(ctx,async()=>({changed:await edits.undo()})),
  'scene.redo':(_input,ctx)=>operation(ctx,async()=>({changed:await edits.redo()})),
  'scene.editorState':(_input,ctx)=>operation(ctx,async()=>({})),
  'scene.materialCreate':(input,ctx)=>operation(ctx,async()=>({recipeId:await materialOperations.create(input)})),
  'scene.materialEdit':(input,ctx)=>operation(ctx,async()=>({changed:await materialOperations.edit(input.recipeId,input.patch)})),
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
