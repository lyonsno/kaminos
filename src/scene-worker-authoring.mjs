import {createSceneEdits,checkedPose,settleScenePlacement} from './scene-edit-session.mjs';
import {sceneObjectTransformState,applySceneObjectTransformState} from './scene-object-state.mjs';
import {checkedGroupPose,checkedGroupEdit,moveGroupMembers} from './scene-group.mjs';
import {changeSelection,createSceneSelectionHistory} from './scene-selection.mjs';
import {pickSceneWorkerObject} from './scene-worker-picking.mjs';
import {assertSelectionScene,createSceneWorkerEditing} from './scene-worker-editing.mjs';

// Authored state stays with the real worker registry. The page receives plain
// records only, and these synchronous edits use the existing Kit boundaries.
export function createSceneWorkerAuthoring({THREE,ordinary,fields=()=>[],domainGuide=()=>null,domainPlacement=null,checkTransform=()=>{},transformed=()=>{},changed=()=>{},editing=false,fireInspector=null,materialDefinitions=[],extraUi=()=>({})}){
 const scene=ordinary.workingScene;
 let workflow=null;
 const groupEditTargets=new Set();
 const normalizeGroupTargetId=id=>typeof id==='string'&&id.startsWith('@assembly:')?`@group:${id.slice(10)}`:id;
 function entry(id){const row=scene.find(id);if(!row)throw Error('Scene object is absent: '+id);return row;}
 function validate(id,value){const row=entry(id),pose=checkedPose(value);if(row.type!=='glb')checkTransform(row,pose);return pose;}
 function applySingleObjectPose(id,value){
  const pose=validate(id,value),root=entry(id).object;
  applySceneObjectTransformState(root,pose);transformed(entry(id));root.updateWorldMatrix(true,true);
 }
 function findGroup(groupId){
  const group=scene.groups.find(item=>item.id===groupId);
  if(!group)throw Error('Scene group is absent: '+groupId);
  return group;
 }
 function groupEditState(group){
  return {...structuredClone(group.transform),frame:structuredClone(group.transform),members:Object.fromEntries(group.objectIds.map(memberId=>{
   const row=entry(memberId);
   return [memberId,sceneObjectTransformState(row.object)];
  }))};
 }
 function writeGroupPose(groupId,value){
  const apply=()=>{
   const group=findGroup(groupId),before=groupEditState(group),next=checkedGroupPose(value);
   const members=moveGroupMembers(value.frame||before.frame,next,value.members||before.members);
   if(Object.keys(members).sort().join()!==[...group.objectIds].sort().join())throw Error('Group membership changed during placement');
   for(const [memberId,memberPose] of Object.entries(members))validate(memberId,memberPose);
   try{for(const [memberId,memberPose] of Object.entries(members))applySingleObjectPose(memberId,memberPose);}
   catch(error){for(const [memberId,memberPose] of Object.entries(before.members))applySingleObjectPose(memberId,memberPose);throw error;}
   scene.updateGroup(groupId,{transform:next});
   return next;
  };
  return workflow?workflow.write(apply):apply();
 }
 function ensureGroupTarget(rawId){
  const normalized=normalizeGroupTargetId(rawId);
  if(typeof normalized!=='string'||!normalized.startsWith('@group:'))return normalized;
  const group=findGroup(normalized.slice(7));
  if(!groupEditTargets.has(normalized)){
   edits.register(normalized,{
    read:()=>groupEditState(findGroup(group.id)),
    check:checkedGroupEdit,
    write:value=>writeGroupPose(group.id,value),
   });
   groupEditTargets.add(normalized);
  }
  return normalized;
 }
 const edits=createSceneEdits({read:id=>sceneObjectTransformState(entry(id).object),write(id,value){
  const apply=()=>applySingleObjectPose(id,value);
  return workflow?workflow.write(apply):apply();
 },changed});
 function projection(){
  const snapshot=ordinary.authored.snapshot(),box=new THREE.Box3();
  const ids=new Set(snapshot.selection.ids.flatMap(id=>id.startsWith('@group:')?scene.groups.find(g=>g.id===id.slice(7))?.objectIds??[]:[id]));
  for(const row of scene.objects)if(ids.has(row.id))box.expandByObject(row.object);
  const guide=domainGuide();
  return {...extraUi(),...snapshot,...(ordinary.document?{document:ordinary.document.session.state()}:{}),sceneGeneration:scene.generation,domainGuide:guide,fields:fields(),bounds:ordinary.readBounds(),selectionBounds:box.isEmpty()?null:{min:box.min.toArray(),max:box.max.toArray()},history:edits.state(),...(workflow?{materials:workflow.materialProjection()}:{})};
 }
 const reply=()=>({ui:projection()});
 function replay(method,ctx){
  ctx.assertCurrent();
  const previousSelection=scene.selection,changed=edits[method]();
  return {...reply(),previousSelection,changed};
 }
 if(editing){workflow=createSceneWorkerEditing({ordinary,edits,projection,beginPlacement,cancelPlacement,fireInspector,materialDefinitions});ordinary.authored.membership.attachHistory(edits);}
 const domainTarget='@flame-domain';
 if(domainPlacement)edits.register(domainTarget,{
  read:domainPlacement.read,check:value=>value,
  write:value=>workflow?workflow.write(()=>domainPlacement.write(value)):domainPlacement.write(value),
 });
 let placement=null;
 const fieldIds=()=>fields().map(field=>field.id);
 const selection=createSceneSelectionHistory({
  scene,edits,fields:fieldIds,pendingCopy:()=>placement?.complete?placement:null,
  write({ids,activeId}){
   const apply=()=>scene.select(ids,activeId,fieldIds());
   return workflow?workflow.write(apply):apply();
  },
 });
 // The foreground service can run while drawing is held. Guard placement
 // itself so an exclusive rebuild can still retire and restore its sources.
 function assertPlacementAvailable({rollback=false}={}){
  if(!ordinary.lightingPreparation?.state().held)return;
  if(rollback)settlePlacement(false);
  throw Error('Lighting preparation is holding placement');
 }
 function beginPlacement(id,complete=null,previousSelection=null){
  assertPlacementAvailable();
  const domain=id==='flame-field'&&domainPlacement;
  edits.begin(domain?domainTarget:id,domain?'Transform fire domain':'Transform '+(entry(id).label??id));
  placement={id,token:crypto.randomUUID(),generation:scene.generation,complete,previousSelection};
  return placement.token;
 }
 function cancelPlacement(token){
  if(placement?.token===token)settlePlacement(false);
 }
 function settlePlacement(commit){
  if(!placement)return;
  settleScenePlacement(edits,commit,placement.complete,()=>{placement=null;});
 }
 function selectItem(id,extend){
  const next=changeSelection(scene.selection,id,{extend,groups:scene.groups});
  selection.set(next.ids,next.activeId);
 }
 const commands={
  'scene.placement'(input,ctx){
   ctx.assertCurrent();const {id,phase}=input;
   const selected=scene.selection.ids.length===1&&scene.selection.activeId===id;
   if(phase==='begin'){
    assertSelectionScene(scene,input,'placement');
    if(!selected||edits.state().active)throw Error('Choose one object and finish the current edit');
    const domain=id==='flame-field'&&domainPlacement;
    const before=domain?domainPlacement.read():sceneObjectTransformState(entry(id).object);
    if(!['position','rotation','scale'].every(key=>before[key].every((v,i)=>v===input.before?.[key]?.[i])))throw Error('Object moved before placement began');
    const token=beginPlacement(id);
    return {...reply(),token};
   }
   if(!placement||placement.token!==input.token||placement.id!==id||placement.generation!==scene.generation||edits.state().active?.id!==(id==='flame-field'?domainTarget:id))throw Error('Placement has ended');
   if(!selected||phase==='cancel'){settlePlacement(false);return reply();}
   assertPlacementAvailable({rollback:true});
   if(phase==='commit'){settlePlacement(true);return reply();}
   if(phase!=='preview')throw Error('Unknown placement operation');
   try{
    if(id==='flame-field'){
     const pose=checkedPose(input.pose),before=edits.state().active.before;
     const moved=['position','scale','rotation'].some(key=>pose[key].some((v,i)=>v!==before[key][i]));
     edits.preview({...pose,followSource:moved?false:before.followSource});
    }else edits.preview(validate(id,input.pose));
   }catch(error){settlePlacement(false);throw error;}
   return reply();
  },
  'scene.pick'(input,ctx){ctx.assertCurrent();if(typeof input?.extend!=='boolean')throw Error('Picking extension must be Boolean');const id=pickSceneWorkerObject({THREE,ordinary,input,domainGuide});
   if(id||!input.extend)selectItem(id,input.extend);
   return {...reply(),pickedId:id};},
  'scene.selectItem'(input,ctx){
   ctx.assertCurrent();
   assertSelectionScene(scene,input);
   const {id,extend}=input??{};
   if(typeof id!=='string'||!id||typeof extend!=='boolean')throw Error('Row selection requires an ID and a Boolean extension');
   selectItem(id,extend);
   return reply();
  },
  'scene.select'(input,ctx){
   ctx.assertCurrent();assertSelectionScene(scene,input);
   const {ids,activeId}=input??{};
   if(!Array.isArray(ids))throw Error('Selection requires scene IDs');
   selection.set(ids,activeId);
   return reply();
  },
  'scene.transform'({id,transform,sceneGeneration}={},ctx){
   ctx.assertCurrent();
   assertSelectionScene(scene,{sceneGeneration},'transform');
   assertPlacementAvailable();
   const targetId=ensureGroupTarget(id);
   if(typeof targetId==='string'&&targetId.startsWith('@group:')){
    const group=findGroup(targetId.slice(7)),pose=checkedGroupPose(transform);
    const wasActive=Boolean(edits.state().active);
    try{edits.apply(targetId,pose,'Transform '+(group.label??group.id));}
    catch(error){if(!wasActive&&edits.state().active)edits.cancel();throw error;}
   }else{
    const pose=validate(targetId,transform);
    edits.apply(targetId,pose,'Transform '+(entry(targetId).label??targetId));
   }
   const ui=projection();
   const result=typeof targetId==='string'&&targetId.startsWith('@group:')
    ? ui.groups?.find(g=>`@group:${g.id}`===targetId)??null
    : ui.objects?.find(o=>o.id===targetId)??null;
   return {result,ui};
  },
  'scene.transformComponent'({id,field,value,sceneGeneration}={},ctx){
   ctx.assertCurrent();assertSelectionScene(scene,{sceneGeneration});
   const targetId=ensureGroupTarget(id);
   if(sceneGeneration!==undefined&&(scene.selection.activeId!==targetId||scene.selection.ids.length!==1))throw Error('The selected object changed');
   assertPlacementAvailable();
   const [group,axis]=String(field).split('.'),index={x:0,y:1,z:2}[axis];
   if(!['position','rotation','scale'].includes(group)||index===undefined||!Number.isFinite(value))throw Error('Transform component requires a valid field and finite value');
   if(typeof targetId==='string'&&targetId.startsWith('@group:')){
    const grp=findGroup(targetId.slice(7)),pose=structuredClone(grp.transform);pose[group][index]=value;
    const checked=checkedGroupPose(pose),wasActive=Boolean(edits.state().active);
    try{edits.apply(targetId,checked,'Edit '+field);}
    catch(error){if(!wasActive&&edits.state().active)edits.cancel();throw error;}
    return reply();
   }
   const pose=sceneObjectTransformState(entry(targetId).object);pose[group][index]=value;
   edits.apply(targetId,validate(targetId,pose),'Edit '+field);return reply();
  },
  'scene.undo':(_input,ctx)=>replay('undo',ctx),
  'scene.redo':(_input,ctx)=>replay('redo',ctx),
 };
 if(workflow){delete commands['scene.undo'];delete commands['scene.redo'];}
 return Object.freeze({projection,editState:()=>edits.state(),clear(){settlePlacement(false);edits.clear();for(const id of groupEditTargets)edits.unregister(id);groupEditTargets.clear();workflow?.clear();if(workflow)ordinary.authored.membership.clearHistoryTargets();},
  cancelInterrupted(ctx){ctx.assertCurrent();settlePlacement(false);if(workflow)workflow.cancelInterrupted(ctx);else edits.cancel();},
  assertSettled(){if(edits.state().active||edits.state().replaying)throw Error('Finish the active scene edit before saving');},
  prepare:run=>workflow.prepare(run),commit:run=>workflow.commit(run),constructionContext:()=>workflow.constructionContext(),
  asyncCommands:workflow?.commands??{},commands:Object.freeze({...commands,...workflow?.foregroundCommands})});
}
