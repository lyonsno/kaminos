import { Box3, Vector3 } from '../lib/three.core.js';
import { checkedPose, whenSceneHistoryAvailable } from './scene-edit-session.mjs';
import { assemblySelection } from './scene-assembly.mjs';
import { GroupShearError, moveGroupMembers } from './scene-group.mjs';
import { sceneObjectPoseHistory } from './scene-object-pose-history.mjs';
import { sceneObjectTransformState } from './scene-object-state.mjs';

export function checkedSelection(ids, activeId = ids.at(-1) ?? null) {
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!id))throw Error('Selection requires scene IDs');
  ids=[...new Set(ids)];
  if(activeId!==null&&!ids.includes(activeId))throw Error('Active item must be selected');
  return {ids,activeId:ids.length?activeId??ids.at(-1):null};
}
export function survivingSelection(selection,valid) {
  const ids=selection.ids.filter(id=>valid.has(id));
  return {ids,activeId:ids.includes(selection.activeId)?selection.activeId:ids.at(-1)??null};
}

// A replacement inherits the selection key. The outgoing registration also
// records its successor for snapshots that use live IDs, such as visibility.
const selectionKeys=new WeakMap();

// Owner removal runs after the current interaction finishes, while both
// registrations are still present. Only an accepted replacement has a
// successor. Group commands follow its slot, individual pose edits expire.
export function retireSceneMember(scene,edits,member) {
  const key=selectionKeys.get(edits)?.get(member);
  const id=member.id;
  const successor=key?.replacement;
  const retarget=items=>successor?items.map(item=>item===id?successor:item):items.filter(item=>item!==id);
  if(successor&&scene.groups.some(group=>group.objectIds.includes(id))){
    scene.setGroups(scene.groups.map(group=>({...group,objectIds:retarget(group.objectIds)})));
  }
  edits.retireMember(id,retarget);
  function updateGroups(groups){
    for(const group of groups){
      group.objectIds=retarget(group.objectIds);
      if(group.assembly)delete group.assembly.roles[id];
    }
    return groups.filter(group=>group.objectIds.length);
  }
  function updateSelection(selection){
    selection.ids=retarget(selection.ids);
    if(selection.activeId===id)selection.activeId=successor??selection.ids.at(-1)??null;
  }
  // A group move survives Open, but its old absolute placement belongs to
  // the outgoing body. Walk both stacks outward from the incoming placement.
  const replacement=successor&&scene.find(successor);
  const incoming=replacement&&sceneObjectTransformState(replacement.object);
  const owner=sceneObjectPoseHistory(replacement?.object);
  const authored=owner?.capture(incoming)??incoming;
  const placement={before:authored,after:authored};
  function keepMembers([before,after,historyBefore,historyAfter],step){
    if(!Object.hasOwn(before.members,id))return true;
    for(const pose of [historyBefore,historyAfter]){
      if(pose.skippedStretchIds)pose.skippedStretchIds=pose.skippedStretchIds.filter(item=>item!==id);
    }
    if(successor){
      const undo=step==='before',from=undo?after:before,to=undo?before:after;
      const origin=placement[step];
      try{
        placement[step]=moveGroupMembers(from,to,{member:origin}).member;
      }catch(error){
        // A new orientation may not admit an old nonuniform scale. Keep
        // this member in place for that step. Its peers can still replay.
        if(!(error instanceof GroupShearError))throw error;
        for(const pose of [historyBefore,historyAfter])(pose.skippedStretchIds??=[]).push(successor);
      }
      historyBefore.members[successor]=undo?placement[step]:origin;
      historyAfter.members[successor]=undo?origin:placement[step];
      before.members[successor]=owner?.restore(historyBefore.members[successor])??historyBefore.members[successor];
      after.members[successor]=owner?.restore(historyAfter.members[successor])??historyAfter.members[successor];
    }
    for(const pose of [before,after,historyBefore,historyAfter])delete pose.members[id];
    return Object.keys(before.members).length>0;
  }
  whenSceneHistoryAvailable(edits,()=>edits.reviseHistory((entry,step)=>{
    if(entry.id===id)return null;
    const snapshots=[entry.before,entry.after,entry.historyBefore,entry.historyAfter];
    if(entry.id==='@scene-selection'){
      // Selections already have a stable key. Group dependencies use live IDs.
      for(const value of snapshots){
        if(!successor&&value.ids.includes(key??id))return null;
        for(const group of value.groups??[]){
          group.objectIds=retarget(group.objectIds);
          if(!group.objectIds.length)return null;
        }
      }
    }else if(entry.id==='@scene-visibility'){
      for(const value of snapshots){
        updateSelection(value.selection);
        value.hiddenIds=retarget(value.hiddenIds);
      }
      if(JSON.stringify(entry.before)===JSON.stringify(entry.after))return null;
    }else if(entry.id==='@scene-groups'){
      for(const value of snapshots)value.groups=updateGroups(value.groups);
      if(JSON.stringify(entry.before.groups)===JSON.stringify(entry.after.groups))return null;
    }else if(successor&&(entry.id==='@selection-membership'||entry.id.startsWith('@scene-membership:'))){
      // A temporarily removed companion remembers the ordered group it left.
      for(const value of snapshots){
        if(!value)continue;
        if(value.groups)value.groups=updateGroups(value.groups);
        if(value.liveIds)value.liveIds=retarget(value.liveIds);
        if(value.selection?.ids)updateSelection(value.selection);
        else if(value.selection?.objectId===id)value.selection.objectId=successor;
      }
    }else if(entry.id==='@selection-transform'){
      // Preserve the original frame and the absolute poses on both sides.
      // Recomputing a pivot from the survivors would change the authored move.
      for(const {roots} of snapshots)delete roots[id];
      for(const root of Object.keys(entry.before.roots)){
        if(root.startsWith('@group:')&&!keepMembers(snapshots.map(v=>v.roots[root]),step)){
          for(const {roots} of snapshots)delete roots[root];
        }
      }
      if(!Object.keys(entry.before.roots).length)return null;
    }else if(entry.id.startsWith('@group:')||entry.id.startsWith('@assembly:')){
      if(!keepMembers(snapshots,step))return null;
    }
    return entry;
  }));
  return replacement;
}

// Only deliberate choices enter the edit stream. Admission, removal and replay
// write the selection directly as part of the edit that owns them.
export function createSceneSelectionHistory({
  scene, edits, fields=()=>[], write, scope=()=>null, prepare=()=>{}, pendingCopy=()=>null,
}) {
  const id='@scene-selection';
  let keys;
  const check=value=>checkedSelection(value.ids,value.activeId);
  function translate(value,restore=false) {
    if(!keys)return check(value);
    const ids=new Map();
    for(const item of scene.objects) {
      const key=keys.get(item);
      if(typeof key==='string')ids.set(restore?key:item.id,restore?item.id:key);
    }
    const resolve=item=>ids.get(item)??item;
    return checkedSelection(value.ids.map(resolve),resolve(value.activeId));
  }
  // A reversible removal can empty a group without a grouping command.
  // Capture only the selected groups' dependencies at the time of the edit.
  function snapshot(value){
    const current=translate(value);
    const groups=scene.groups.filter(group=>current.ids.includes('@group:'+group.id));
    if(groups.length)current.groups=groups.map(({objectIds})=>({objectIds:[...objectIds]}));
    return current;
  }
  const read=()=>check(scene.selection);
  const available=()=>scene.selectableIds(fields());
  const restore=value=>write(survivingSelection(translate(value,true),available()));
  edits.register(id,{read,check:snapshot,write:restore});

  function set(ids,activeId=ids.at(-1)??null) {
    const next=assemblySelection(checkedSelection(ids,activeId),scene.groups,scope());
    const valid=available();
    if(next.ids.some(item=>!valid.has(item)))throw Error('Selection contains an absent scene item');
    const current=read();
    if(next.activeId===current.activeId&&next.ids.length===current.ids.length
      &&next.ids.every((item,i)=>item===current.ids[i]))return current;

    // The page detaches the copy in prepare. A worker can still be waiting
    // for cancellation. In both cases record the choice between live targets.
    prepare(next);
    const copy=pendingCopy(), live=available();
    if(copy)live.delete(copy.id);
    const prior=read();
    const before=copy && prior.activeId===copy.id ? copy.previousSelection : prior;
    const after=survivingSelection(next,live);
    edits.assertCanRecordApplied(id);
    write(after);
    edits.recordApplied(id,survivingSelection(before,live),after,after.ids.length?'Change selection':'Clear selection');
    return after;
  }
  return {
    set,
    replace(from,to) {
      const previous=scene.find(from),current=scene.find(to);
      if(!previous||!current||previous===current)throw Error('Selection replacement requires two distinct scene members');
      const {ids,activeId}=scene.selection;
      if(ids.includes(from))write(checkedSelection(ids.map(item=>item===from?to:item),activeId===from?to:activeId));
      if(!keys){keys=new WeakMap();selectionKeys.set(edits,keys);}
      keys.set(current,keys.get(previous)??from);
      keys.set(previous,{replacement:to});
    },
  };
}

export function changeSelection(previous,id,{extend=false,groups=[],scope=null}={}) {
  previous=checkedSelection(previous.ids,previous.activeId);
  if(!id)return checkedSelection([]);
  // A click on a member toggles its assembly outside assembly editing.
  id=assemblySelection({ids:[id],activeId:id},groups,scope).activeId;
  if(!extend)return checkedSelection([id],id);
  if(previous.ids.includes(id)){
    const ids=previous.ids.filter(item=>item!==id);
    return checkedSelection(ids,previous.activeId===id?ids.at(-1)??null:previous.activeId);
  }
  return checkedSelection([...previous.ids,id],id);
}
export function selectionTransformRoots(ids,groups) {
  const selectedGroups=groups.filter(g=>ids.includes(`@group:${g.id}`));
  const children=new Set(selectedGroups.flatMap(g=>g.objectIds));
  return ids.filter(id=>!children.has(id));
}
export function selectionFrame(poses,activeId,{pivot='median',orientation='world',activePose=null}={}) {
  const entries=Object.entries(poses);if(!entries.length)return null;
  if(!['median','active','individual'].includes(pivot)||!['world','local'].includes(orientation))throw Error('Unknown transform preference');
  const active=checkedPose(activePose??poses[activeId]??entries.at(-1)[1]);
  const position=pivot==='active'?[...active.position]:[0,1,2].map(i=>entries.reduce((v,[,p])=>v+p.position[i],0)/entries.length);
  return {position,rotation:orientation==='local'?[...active.rotation]:[0,0,0],scale:[1,1,1]};
}
export function mixedSelectionValue(values) {
  if(!values.length)return {mixed:false,value:null};
  return values.every(v=>JSON.stringify(v)===JSON.stringify(values[0]))?{mixed:false,value:structuredClone(values[0])}:{mixed:true,value:null};
}
export function objectsInScreenBox(entries,camera,rect,viewport) {
  camera.updateMatrixWorld(true);
  const x0=Math.min(rect.x0,rect.x1),x1=Math.max(rect.x0,rect.x1),y0=Math.min(rect.y0,rect.y1),y1=Math.max(rect.y0,rect.y1);
  return entries.filter(({object})=>{
    if(!object.visible)return false;
    object.updateWorldMatrix(true,true);
    const box=new Box3().setFromObject(object);if(box.isEmpty())return false;
    const points=[];
    for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
      const point=new Vector3(x,y,z),view=point.clone().applyMatrix4(camera.matrixWorldInverse);
      if(-view.z<camera.near||-view.z>camera.far)continue;
      point.project(camera);points.push({x:viewport.left+(point.x+1)*viewport.width/2,y:viewport.top+(1-point.y)*viewport.height/2});
    }
    if(!points.length)return false;
    return Math.min(...points.map(p=>p.x))<=x1&&Math.max(...points.map(p=>p.x))>=x0&&Math.min(...points.map(p=>p.y))<=y1&&Math.max(...points.map(p=>p.y))>=y0;
  }).map(entry=>entry.id);
}

export function projectedBoxEdges(box, camera, viewport) {
  const edges=[];
  if (!box || box.isEmpty() || viewport.width <= 0 || viewport.height <= 0) return edges;
  camera.updateMatrixWorld(true);
  const corners = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    corners.push(new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse));
  }
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
    const j = i ^ bit;
    if (j <= i) continue;
    const a = corners[i].clone(), b = corners[j].clone();
    // Clip before projection so edges crossing the eye cannot become phantom lines.
    let lo = 0, hi = 1;
    const dz = b.z - a.z;
    if (dz === 0) { if (a.z > -camera.near || a.z < -camera.far) continue; }
    else {
      const near = (-camera.near - a.z) / dz, far = (-camera.far - a.z) / dz;
      lo = Math.max(lo, Math.min(near, far)); hi = Math.min(hi, Math.max(near, far));
      if (lo > hi) continue;
    }
    const end = a.clone().lerp(b, hi).applyMatrix4(camera.projectionMatrix);
    a.lerp(b, lo).applyMatrix4(camera.projectionMatrix);
    const ax = viewport.left + (a.x + 1) * viewport.width / 2, ay = viewport.top + (1 - a.y) * viewport.height / 2;
    const bx = viewport.left + (end.x + 1) * viewport.width / 2, by = viewport.top + (1 - end.y) * viewport.height / 2;
    edges.push([ax,ay,bx,by]);
  }
  return edges;
}

// Pick the drawn outline in CSS pixels, never the empty volume it encloses.
export function pointerHitsBoxOutline(box, camera, pointer, viewport, radius = 6) {
  if (pointer.x < viewport.left || pointer.x > viewport.left + viewport.width || pointer.y < viewport.top || pointer.y > viewport.top + viewport.height) return false;
  for(const [ax,ay,bx,by] of projectedBoxEdges(box,camera,viewport)){
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((pointer.x - ax) * dx + (pointer.y - ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(pointer.x - ax - t * dx, pointer.y - ay - t * dy) <= radius) return true;
  }
  return false;
}

// The target stores ordinary root snapshots. History replay therefore restores
// the chosen roots even after the current UI selection has changed.
export function createSelectionTransformTarget({edits,selection,groups,preferences,read,write,check,changed=()=>{}}) {
  const id='@selection-transform';let context=null;
  const roots=()=>selectionTransformRoots(selection().ids,groups());
  function frame(){const ids=roots(),poses=Object.fromEntries(ids.map(id=>[id,read(id)]));return selectionFrame(poses,selection().activeId,{...preferences(),activePose:selection().activeId?read(selection().activeId):null});}
  function prepare(){
    const ids=roots();if(!ids.length)throw Error('Choose scene objects');
    context={ids,activeId:selection().activeId,pose:frame(),preferences:structuredClone(preferences())};
    return id;
  }
  function snapshot(){
    if(!context)prepare();
    return {...structuredClone(context.pose),frame:structuredClone(context.pose),roots:Object.fromEntries(context.ids.map(id=>[id,read(id)])),preferences:structuredClone(context.preferences)};
  }
  function checked(value){
    const result=structuredClone(value);Object.assign(result,checkedPose(value));result.frame=checkedPose(value.frame);
    if(!result.roots||!Object.keys(result.roots).length||!['median','active','individual'].includes(result.preferences?.pivot)||!['world','local'].includes(result.preferences?.orientation))throw Error('Selection transform requires roots and preferences');
    for(const pose of Object.values(result.roots))checkedPose(pose);
    return result;
  }
  function put(raw){
    const value=checked(raw),before=Object.fromEntries(Object.keys(value.roots).map(id=>[id,read(id)]));
    const poses=moveGroupMembers(value.frame,value,value.roots,value.preferences);
    const next=Object.fromEntries(Object.entries(value.roots).map(([id,state])=>[id,{...state,...poses[id]}]));
    // Validate every provider before the first write. Roll back all roots if a
    // provider fails after admission; no selected sibling can remain moved.
    for(const [id,state] of Object.entries(next))check(id,state);
    try{for(const [id,state] of Object.entries(next))write(id,state);}
    catch(error){for(const [id,state] of Object.entries(before))write(id,state);throw error;}
    context={ids:Object.keys(next),pose:checkedPose(value),preferences:value.preferences};changed(context.pose);
  }
  edits.register(id,{read:snapshot,check:checked,write:put,
    readForReplay:value=>{
      const saved=checked(value),pose=checkedPose(saved);
      // A neutral frame makes this an exact rollback snapshot of the captured
      // roots. The current UI selection and its remembered preview are irrelevant.
      return {...pose,frame:structuredClone(pose),roots:Object.fromEntries(Object.keys(saved.roots).map(id=>[id,read(id)])),preferences:saved.preferences};
    }});
  return {id,prepare,read:snapshot,write:put,frame,pose:()=>edits.state().active?.id===id?structuredClone(context.pose):frame(),
    apply(patch,label='Transform selection'){prepare();try{return edits.apply(id,patch,label);}catch(error){if(edits.state().active?.id===id)edits.cancel();throw error;}}};
}
