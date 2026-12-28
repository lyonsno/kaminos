// Resource owners construct the copy from this record. Group membership is
// applied only after admission, when both members exist in the live scene.
export function duplicateSceneRecord(record,id,label=record.label||record.fileName||record.id) {
  return {...record,id,label:label+' copy',groupId:null,createdAt:new Date().toISOString()};
}

// An interactive copy is provisional for the entire placement. The insertion
// owns its final pose and is the only change written to history.
export function placeSceneDuplicate({scene,source,copyId,interactive,previousSelection,select,remove,record,start}) {
  const cancel=()=>{
    const restore=scene.selection.activeId===copyId;
    remove(copyId,{recordHistory:false});
    if(restore)select(source.id);
  };
  const complete=({commit})=>{
    if(commit)record(copyId,{previousSelection});
    else cancel();
  };
  try {
    const group=source.groupId&&scene.groups.find(row=>row.id===source.groupId);
    if(group)scene.updateGroup(group.id,{objectIds:[...group.objectIds,copyId]});
    select(copyId);
    if(!interactive){complete({commit:true});return;}
    const placement=start(complete);
    if(!placement)throw Error('Could not start duplicate placement');
    return placement;
  } catch(error) {
    cancel();
    throw error;
  }
}
