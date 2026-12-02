// Domain owners supply components; the app retains mode, selection and transform grammar.
export function createSceneComponentEdit({selected,cancel,refresh}){
 const owners=new Map();let current=null,leaving=false;
 function exit(){
  if(!current||leaving)return;leaving=true;
  try{cancel();const owner=current;current=null;owner.adapter.exit();refresh();}finally{leaving=false;}
 }
 function enter(id,adapter){
  cancel();current={id,adapter};try{adapter.enter();refresh();return true;}catch(error){exit();throw error;}
 }
 function active(){if(current&&!(current.adapter.isCurrent?.()??(selected()===current.id)))exit();return !!current;}
 function target(){if(!active())return null;const value=current.adapter.target();return value?{...value,ownerId:current.id}:null;}
 return {
  active,target,exit,
  scope(){return active()?current.adapter.scope?.()??null:null;},
  ownsTransforms(){return active()&&!current.adapter.scope;},
  resolve(id){const value=target();return value?.id===id?value:null;},
  toggle(id){
   if(active()){exit();return true;}
   const adapter=owners.get(id);if(!adapter)return false;
   return enter(id,adapter);
  },
  pick(event,context){if(!active())return false;current.adapter.pick?.(event,context);return true;},
  selectAll(action){if(active())current.adapter.selectAll?.(action);},
  register(id,adapter){
   if(!id||owners.has(id)||!['target','enter','exit'].every(k=>typeof adapter?.[k]==='function'))throw Error('Component editing requires one adapter per scene object');
   owners.set(id,adapter);let disposed=false;
   return {
    activate(){
     if(disposed)throw Error('Component adapter disposed');
     if(active()&&current.id===id)return;
     if(selected()!==id||current)throw Error('Select the component owner first');
     enter(id,adapter);
    },
    changed(change=()=>{}){if(disposed)throw Error('Component adapter disposed');cancel();change();refresh();},
    dispose(){if(disposed)return;if(current?.id===id)exit();owners.delete(id);disposed=true;},
   };
  },
 };
}
