import {sameGroupMemberPose} from './scene-group.mjs';

// Domain-owned history coordinates for actual scene roots. Visible transforms
// remain the editor's; this registry creates neither a clock nor another ledger.
const owners=new WeakMap();
export function sceneObjectPoseHistory(root){return root?owners.get(root)??null:null;}
export function registerSceneObjectPoseHistory(root,adapter){
 if(!root?.isObject3D||typeof adapter?.capture!=='function'||typeof adapter?.restore!=='function'||owners.has(root))throw Error('Object pose history requires one actual root and capture/restore owner');
 owners.set(root,adapter);return ()=>{if(owners.get(root)===adapter)owners.delete(root);};
}

// Group and selection handles have no pose of their own to convert. Carry
// each member's authored coordinates through history and resolve its live
// root again on replay, even if Open replaced the original object.
export function scenePlacementHistory(object){
 return function resolve(id,nested=false){
  const key=id==='@selection-transform'?'roots':
    id.startsWith('@group:')||id.startsWith('@assembly:')?'members':null;
  if(!key)return sceneObjectPoseHistory(object(id));
  function convert(value,operation){
   const entries=Object.entries(value[key]).map(([child,pose])=>[child,resolve(child)?.[operation](pose)??pose]);
   return {...value,[key]:Object.fromEntries(entries)};
  }
  function same(a,b){
   const {[key]:before,...start}=a,{[key]:after,...end}=b;
   // The edited handle is explicit. A group inside a selection is itself
   // a transformed member, so its frame can also accumulate round-off.
   if(nested){
    const {frame:first,...left}=start,{frame:last,...right}=end;
    if(!sameGroupMemberPose(first,last)||!sameGroupMemberPose(left,right))return false;
   }else if(JSON.stringify(start)!==JSON.stringify(end))return false;
   const ids=Object.keys(before);
   return JSON.stringify(ids)===JSON.stringify(Object.keys(after)) && ids.every(child=>
    (resolve(child,true)?.same?.(before[child],after[child])??sameGroupMemberPose(before[child],after[child])));
  }
  return {capture:value=>convert(value,'capture'),restore:value=>convert(value,'restore'),same};
 };
}
