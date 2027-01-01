import {checkedSelection,survivingSelection} from './scene-selection.mjs';
import {restoreSceneObjectGroups} from './scene-membership-history.mjs';

export const membershipEditTargetId = id => `@scene-membership:${encodeURIComponent(id)}`;

// Project both rollback and replay snapshots through the loss of a temporary
// root. Track emptied groups separately along the undo and redo paths.
function retireMember(id,groups){
  const removed=rows=>new Set([id,...rows.filter(g=>g.objectIds.every(key=>key===id)).map(g=>'@group:'+g.id)]);
  const current=removed(groups),gone={before:current,after:current};
  function stripPose(pose){
    if(!pose.members)return true;
    delete pose.members[id];
    return Object.keys(pose.members).length>0;
  }
  function project(entry,side){
    const target=entry.id;
    const topology=target==='@selection-membership'||target==='@scene-groups';
    const single=target.startsWith('@scene-membership:');
    const group=target.startsWith('@group:')||target.startsWith('@assembly:');
    if(!topology && !single && !group &&
      !['@scene-selection','@scene-visibility','@selection-transform'].includes(target))return entry;
    const next=topology ? removed(entry[side].groups) : gone[side];
    for(const key of ['before','after','historyBefore','historyAfter']){
      const value=entry[key];
      if(!value)continue;
      const absent=topology ? removed(value.groups) : gone[side];
      if(group && !stripPose(value))return null;
      if(target==='@selection-transform'){
        for(const [member,pose] of Object.entries(value.roots))
          if(absent.has(member)||!stripPose(pose))delete value.roots[member];
        if(!Object.keys(value.roots).length)return null;
      }
      if(target==='@selection-membership'){
        value.objects=value.objects.filter(record=>record.id!==id);
        if(value.liveIds)value.liveIds=value.liveIds.filter(member=>member!==id);
      }
      if(topology||single)value.groups=value.groups.filter(g=>{
        g.objectIds=g.objectIds.filter(member=>member!==id);
        if(g.assembly)delete g.assembly.roles[id];
        return g.objectIds.length;
      });
      if(single && value.selection.objectId===id)value.selection.objectId=null;
      if(target==='@scene-visibility')value.hiddenIds=value.hiddenIds.filter(member=>!absent.has(member));
      const selected=target==='@scene-selection'?value:value.selection;
      if(selected?.ids){
        selected.ids=selected.ids.filter(member=>!absent.has(member));
        if(absent.has(selected.activeId))selected.activeId=selected.ids.at(-1)??null;
      }
    }
    gone[side]=next;
    return JSON.stringify(entry.historyBefore)===JSON.stringify(entry.historyAfter) ? null : entry;
  }
  return {current,project};
}

// Application membership and its chronological history share this instance.
// Domain adapters own root behavior; this service owns when it is invoked.
// Presentation callbacks are optional. No DOM, window, or page state is read.
export function createSceneMembershipOperations({
  scene, records, roots, domains = {},
  selectionFields = () => [],
  select = (ids, activeId) => scene.select(ids, activeId, selectionFields()),
  createGroup = () => {},
  finishInteraction = () => {}, captureContext = () => ({}), selectionScope = () => null,
  changed = () => {}, status = () => {},
  prepareRecord = null, prepareMutation = run => run(), commitMutation = run => run(),
}) {
  let edits = null, unsubscribe = null;
  const targets = new Set(), compoundTargets = new Map();
  // Activation can happen inside admit or after the owner mounts its roots.
  // Keep the immutable prior choice with that entry until the Add is recorded.
  const selectionBeforeAdmission = new WeakMap();
  const adapters = new Map(Object.entries(domains));
  const domain = entry => adapters.get(entry.type) ?? {};
  const hasHistory = id => Boolean(edits?.hasHistoryEntry(membershipEditTargetId(id))
    || edits?.hasHistoryEntry(compoundTargets.get(id)));
  const dispose = entry => {
    const release = domain(entry).dispose;
    if (release) release(entry);
    else roots.dispose(entry.object);
  };

  function admit(entry, {index = null, activate = false, group = null, prepare = true} = {}) {
    const previousSelection = scene.selection;
    scene.put(entry, {index});
    selectionBeforeAdmission.set(entry, previousSelection);
    if (prepare) roots.prepare?.(entry);
    if (group) createGroup([entry.id], group.label, group);
    if (activate) select([entry.id], entry.id);
    changed({operation:'admit', entry});
    return entry;
  }

  function releaseUnreferenced() {
    scene.releaseUnreferenced(hasHistory, (_root, entry) => dispose(entry));
  }

  function snapshot(id) {
    const index = scene.objects.findIndex(entry => entry.id === id);
    if (index < 0) return null;
    const record = records.serialize(scene.objects[index]);
    if (!records.reloadable(record)) return null;
    return {
      record, index,
      groups: scene.groups.flatMap((group, groupIndex) => group.objectIds.includes(id)
        ? [{...group, groupIndex, objectIds:[...group.objectIds]}] : []),
      selection: scene.selection,
      ...captureContext(),
    };
  }

  function check(value, id) {
    if (value == null) return null;
    if (!value || typeof value !== 'object' || !value.record || value.record.id !== id
      || !records.reloadable(value.record)
      || !Number.isInteger(value.index) || value.index < 0 || !Array.isArray(value.groups)
      || value.groups.some(group => !group || typeof group.id !== 'string'
        || !Number.isInteger(group.groupIndex) || group.groupIndex < 0
        || !Array.isArray(group.objectIds) || !group.objectIds.includes(id))
      || !Array.isArray(value.selection?.ids)) {
      throw Error(`Scene object "${id}" cannot be restored from its retained source`);
    }
    return {...structuredClone(value),selection:checkedSelection(value.selection.ids,value.selection.activeId)};
  }

  function restoreGroups(entry, groups) {
    scene.setGroups(restoreSceneObjectGroups(
      scene.groups, groups, entry.id, scene.objects.map(record => record.id),
    ));
  }

  async function reconstruct(record, context = {record}) {
    if (scene.find(record.id)) throw Error(`Scene object "${record.id}" is already present`);
    const retained = scene.retained(record.id);
    let object;
    if (retained) {
      object = retained.object;
      admit(retained, {prepare:false});
      roots.attach(retained);
      domain(retained).attach?.(retained, context);
    } else {
      object = await records.load(record, {activate:false});
    }
    const entry = scene.find(record.id);
    if (!entry || entry.object !== object) throw Error(`Scene object "${record.id}" did not restore its retained identity`);
    roots.restore(entry, record);
    domain(entry).restored?.(entry, context);
    return entry;
  }

  // The ordinary page can retain its existing asynchronous source adapter.
  // A worker supplies detached construction and admits the complete live
  // restoration synchronously, without making its frame callback asynchronous.
  async function prepareReconstruction(record, context = {record}) {
    if (scene.find(record.id)) throw Error(`Scene object "${record.id}" is already present`);
    const generation = scene.generation, retained = scene.retained(record.id);
    const prepared = retained ? null : await prepareRecord(record, context);
    let committed = false;
    return Object.freeze({
      commit() {
        if (committed) throw Error('Scene reconstruction is already committed');
        if (generation !== scene.generation || scene.find(record.id)
          || (retained && scene.retained(record.id) !== retained)) throw Error('Scene reconstruction is stale');
        let object;
        if (retained) {
          object = retained.object;
          admit(retained, {prepare:false});roots.attach(retained);
          domain(retained).attach?.(retained, context);
        } else object = prepared.commit();
        const entry = scene.find(record.id);
        if (!entry || entry.object !== object) throw Error(`Scene object "${record.id}" did not restore its retained identity`);
        committed = true;
        roots.restore(entry, record);domain(entry).restored?.(entry, context);
        return entry;
      },
      dispose() { prepared?.dispose(); },
    });
  }

  function finishRestore(entry, value) {
    const {index, groups, selection} = value;
    scene.move(entry.id, index);
    restoreGroups(entry, groups);
    const next = survivingSelection(selection,scene.selectableIds(selectionFields()));
    select(next.ids, next.activeId);
    changed({operation:'restore', entry});
    return true;
  }

  async function restore(value) {
    if (!prepareRecord) return finishRestore(await reconstruct(value.record, value), value);
    let prepared;
    try {
      await prepareMutation(async () => { prepared = await prepareReconstruction(value.record, value); });
      return await commitMutation(() => finishRestore(prepared.commit(), value));
    } finally { prepared?.dispose(); }
  }

  function ensureTarget(id, insertionContext) {
    if (!edits) throw Error('Scene edit history is not installed');
    const editId = membershipEditTargetId(id);
    if (!targets.has(editId)) {
      edits.register(editId, {
        allowMissing:true,
        read:() => snapshot(id),
        check:value => value?.absent === true
          ? {absent:true, selection:checkedSelection(value.selection.ids, value.selection.activeId)}
          : check(value, id),
        write:value => value == null || value.absent
          ? commitMutation(() => remove(id, {recordHistory:false, preserveForMembershipHistory:true,
            insertionContext, restoreSelection:value?.selection}))
          : restore(value),
      });
      targets.add(editId);
    }
    return editId;
  }

  function recordInsertion(id, {previousSelection} = {}) {
    const after = snapshot(id);
    if (!after) return false;
    const editId = ensureTarget(id);
    // Only the insertion owns this selection. Redo of a later Delete on
    // the same history target must still use the normal neighbor fallback.
    const entry = scene.find(id);
    const selection = previousSelection ?? selectionBeforeAdmission.get(entry);
    selectionBeforeAdmission.delete(entry);
    const before = selection ? {absent:true, selection} : null;
    return edits.recordAppliedWhenAvailable(editId, before, after,
      `Add ${after.record.label || after.record.fileName || id}`);
  }

  function remove(id, {recordHistory = true, preserveForMembershipHistory = false, disposeTree, insertionContext, restoreSelection} = {}) {
    const existing = scene.find(id);
    // A user deletion can be a compound domain edit. Rollback and replay
    // only detach the member and synchronize its resources.
    if (recordHistory && existing && domain(existing).remove) return domain(existing).remove(id);
    if (recordHistory && edits?.state().replaying) {
      status('Wait for the current scene history action to finish');
      return false;
    }
    finishInteraction();
    const index = scene.objects.findIndex(entry => entry.id === id);
    if (index < 0) return;
    const before = recordHistory ? snapshot(id) : null;
    const editId = before ? ensureTarget(id) : null;
    if (editId) {
      try { edits.assertCanRecordApplied(editId); }
      catch (error) { status(error.message); return false; }
    }
    if (recordHistory && !editId) edits?.discard(entry => entry.id === id);
    const previousGroup = scene.activeGroupId, wasActive = scene.activeObjectId === id;
    const entry = scene.forget(id);
    scene.pruneGroups();
    domain(entry).detached?.(entry);
    roots.detach(entry);
    domain(entry).removed?.(entry, insertionContext);
    const retain = domain(entry).retainRoot === true && (Boolean(editId) || preserveForMembershipHistory
      || (!recordHistory && hasHistory(id) && edits.state().replaying));
    if (retain) scene.retain(entry, disposeTree);
    else if (disposeTree && !domain(entry).dispose) disposeTree(entry.object);
    else dispose(entry);
    // A retained field can be selected even when the last object in the
    // list is its emitter. Ask the owner which fields survived detachment.
    const fields = selectionFields(), scope = selectionScope();
    scene.pruneSelection({fields});
    const valid = restoreSelection && scene.selectableIds(fields);
    const fallback = wasActive ? (scope ? scope.map(id=>scene.find(id)).find(Boolean)
      : scene.objects[index] || scene.objects[index - 1]) : scene.find(scene.activeObjectId);
    if (restoreSelection && restoreSelection.ids.every(id => valid.has(id) && (!scope || scope.includes(id)))) {
      select(restoreSelection.ids, restoreSelection.activeId);
    } else if (scene.selection.ids.length) {
      select(scene.selection.ids, scene.selection.activeId);
    } else if (!wasActive && previousGroup && scene.groups.some(group => group.id === previousGroup)) {
      select(['@group:' + previousGroup], '@group:' + previousGroup);
    } else if (wasActive || !fallback) {
      select(fallback ? [fallback.id] : [], fallback?.id ?? null);
    }
    status(`Removed: ${entry.label || entry.fileName || entry.id}`);
    if (editId) edits.recordApplied(editId, before, null, `Remove ${entry.label || entry.fileName || id}`);
    changed({operation:'remove', entry});
    return true;
  }

  function removeOwned(handle, disposeTree) {
    if(handle.retireHistory && edits){
      const {id,root}=handle;
      const owner=scene.find(id)??scene.retainedObjects().find(row=>row.id===id)??scene.suspendedObjects?.().find(row=>row.id===id);
      if(owner && owner.object!==root)return false;
      const direct=new Set([id,membershipEditTargetId(id),'@mesh-data:'+id]);
      const {current,project}=retireMember(id,scene.groups);
      edits.discard(entry=>direct.has(entry.id) || (!entry.after && (entry.before?.members?.[id] ||
        (entry.id==='@selection-transform' && Object.entries(entry.before.roots).some(([key,pose])=>current.has(key)||pose.members?.[id])))),
        {preserveUnrelatedActive:true,project});
      roots.retire?.(current);
      compoundTargets.delete(id);
      releaseUnreferenced();
    }
    const suspended=scene.forgetSuspended?.(handle.id,handle.root);
    if(suspended){
      roots.detach(suspended);domain(suspended).removed?.(suspended);
      if(hasHistory(handle.id))scene.retain(suspended,disposeTree);
      else if(disposeTree&&!domain(suspended).dispose)disposeTree(suspended.object);
      else dispose(suspended);
      return true;
    }
    if (scene.find(handle.id)?.object !== handle.root) return false;
    return remove(handle.id, {recordHistory:false, preserveForMembershipHistory:hasHistory(handle.id), disposeTree});
  }

  return Object.freeze({
    admit, reconstruct, prepareReconstruction, snapshot, check, restore, restoreGroups, ensureTarget, recordInsertion,
    remove, removeOwned, releaseUnreferenced, hasHistory,
    retainForHistory(id, target) { compoundTargets.set(id, target); },
    attachHistory(history) {
      if (edits && edits !== history) throw Error('Scene membership history is already installed');
      if (!edits) { edits = history; unsubscribe = edits.subscribe(releaseUnreferenced); }
    },
    clearHistoryTargets() {
      for (const id of targets) edits.unregister(id);
      targets.clear();
      compoundTargets.clear();
    },
    dispose() { unsubscribe?.(); },
  });
}
