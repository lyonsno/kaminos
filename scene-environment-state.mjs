export const ENVIRONMENT_RECIPE_FIELDS=Object.freeze(['exposure','intensity','rotation','backgroundBrightness','backgroundContrast','backgroundBlur']);
const own=(value,key)=>Object.hasOwn(value,key);
export function environmentDefaults(presets,name){
 const preset=presets[name];if(!preset)throw Error(`Unknown environment ${name}`);
 return {exposure:preset.exposure,intensity:preset.intensity,rotation:0,backgroundBrightness:.6,backgroundContrast:1,backgroundBlur:.4};
}
export function normalizeEnvironmentRecipe(presets,name,recipe={}){
 if(!recipe||typeof recipe!=='object'||Array.isArray(recipe))throw Error('Invalid environment recipe');
 const defaults=environmentDefaults(presets,name),next={};
 for(const key of ENVIRONMENT_RECIPE_FIELDS){
  const value=recipe[key]===undefined?defaults[key]:recipe[key];
  if(typeof value!=='number'||!Number.isFinite(value)||(key!=='rotation'&&value<0))throw Error(`Invalid environment ${name} ${key}`);
  if(key==='backgroundBlur'&&value>1)throw Error('Background blur must be between 0 and 1');
  next[key]=value;
 }
 return next;
}
export function normalizeEnvironmentRecipes(presets,recipes={}){
 if(!recipes||typeof recipes!=='object'||Array.isArray(recipes))throw Error('Invalid environment recipes');
 return Object.fromEntries(Object.entries(recipes).filter(([name])=>own(presets,name)).map(([name,recipe])=>[name,normalizeEnvironmentRecipe(presets,name,recipe)]));
}
// Accepted authored values are independent of controls, renderer resources and
// async HDR decoding. The latter consumes this state at actual publication.
export function createSceneEnvironmentState({presets,defaultName='studio',retainControls,exposureControls}={}){
 const catalog=structuredClone(presets),listeners=new Set();
 let snapshot,comparison=null;
 // Hosts without membership notifications must return the borrowed recipes
 // before editing or deriving a new map from the current recipe collection.
 function beforeEdit(){
  if(comparison&&!comparison.available())comparison.release();
 }
 const freeze=(name,recipe,showBackground,recipes)=>Object.freeze({name,...Object.freeze({...recipe}),showBackground,
  recipes:Object.freeze(Object.fromEntries(Object.entries(recipes).map(([id,value])=>[id,Object.freeze({...value})])))});
 function publish(name,recipe,showBackground,recipes){
  snapshot=freeze(name,recipe,showBackground,recipes);
  for(const listener of listeners)listener(snapshot);
  return snapshot;
 }
 publish(null,normalizeEnvironmentRecipe(catalog,defaultName),true,{});
 const recipe=()=>Object.fromEntries(ENVIRONMENT_RECIPE_FIELDS.map(key=>[key,snapshot[key]]));
 function checkedPatch(patch){
  if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Invalid environment patch');
  for(const key of Object.keys(patch))if(!ENVIRONMENT_RECIPE_FIELDS.includes(key)&&key!=='showBackground')throw Error(`Unknown environment parameter ${key}`);
  const showBackground=own(patch,'showBackground')?patch.showBackground:snapshot.showBackground;
  if(typeof showBackground!=='boolean')throw Error('Invalid environment background visibility');
  return {...normalizeEnvironmentRecipe(catalog,snapshot.name??defaultName,{...recipe(),...patch}),showBackground};
 }
 const api={
  read:()=>snapshot,recipe,
  // Rendering reads the live comparison. Documents, history and inherited
  // look recipes belong to the editor even before the first mesh registers.
  comparisonCamera:()=>comparison?.camera,
  readSettings(){return comparison?.before??snapshot;},
  document:()=>structuredClone(api.readSettings()),
  applyLook(look){return api.restoreDocument({...look,recipes:api.readSettings().recipes});},
  retain(available=()=>true,returnMap=()=>{}){
   if(comparison)throw Error('Lighting is already in use by a comparison');
   const releaseHistory=retainControls?.();
   const camera=exposureControls?.()?.borrow();
   const releaseControls=()=>{camera?.release();releaseHistory?.();};
   const before=snapshot;
   const active=()=>comparison?.release===release;
   function release(){
    if(!active())return;
    comparison=null;
    const changed=snapshot.name!==before.name;
    snapshot=before;
    releaseControls?.();
    for(const listener of listeners)listener(snapshot);
    if(changed)return returnMap(before.name??defaultName);
   }
   comparison={before,available,release,releaseControls,camera};
   return {active,release};
  },
  subscribe(listener){listeners.add(listener);return()=>listeners.delete(listener);},
  defaults:name=>environmentDefaults(catalog,name),
  select(name){
   beforeEdit();
   const next=normalizeEnvironmentRecipe(catalog,name,snapshot.recipes[name]);
   return publish(name,next,snapshot.showBackground,{...snapshot.recipes,[name]:next});
  },
  check:checkedPatch,
  patch(patch){
   beforeEdit();
   const {showBackground,...next}=checkedPatch(patch);
   return publish(snapshot.name,next,showBackground,{...snapshot.recipes,...(snapshot.name?{[snapshot.name]:next}:{})});
  },
  reset(){beforeEdit();return api.patch(api.defaults(snapshot.name??defaultName));},
  restoreRecipes(recipes){beforeEdit();return publish(snapshot.name,recipe(),snapshot.showBackground,normalizeEnvironmentRecipes(catalog,recipes));},
  restoreDocument(value){
   if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid scene environment');
   const name=value.name||defaultName,recipes=normalizeEnvironmentRecipes(catalog,value.recipes);
   const next=normalizeEnvironmentRecipe(catalog,name,{...value,exposure:value.exposure??1.5,intensity:value.intensity??1,rotation:value.rotation??0});
   const showBackground=value.showBackground??false;if(typeof showBackground!=='boolean')throw Error('Invalid environment background visibility');
   const borrowed=comparison;
   comparison=null;
   borrowed?.releaseControls?.();
   return publish(name,next,showBackground,{...recipes,[name]:next});
  },
 };
 return Object.freeze(api);
}


export function experimentEnvironment(state,presets,load,scene,restoreMap=load){
 const active=()=>state.read().name??'studio';
 const select=async name=>{
  if(!Object.hasOwn(presets,name))throw Error('Unknown lighting environment');
  if(state.read().name!==name)await load(name,{remember:false});
  if(state.read().name!==name)throw Error('Lighting changed during restore');
 };
 return {
  read(){
   const room={name:active(),...state.recipe(),showBackground:state.read().showBackground};
   const camera=state.comparisonCamera();
   if(camera)room.camera=camera.read();
   return room;
  },
  async apply({name,camera,...recipe},available=()=>true){
   state.check(recipe);
   await select(name);
   if(available()){
    state.patch(recipe);
    if(camera!==undefined)state.comparisonCamera()?.apply(camera);
   }
  },
  retain(available=()=>true){
   const {active,release}=state.retain(available,name=>restoreMap(name,{remember:false}));
   // A scene that becomes empty again still owns its lighting and camera.
   const stop=scene?.onPopulated?.(release);
   const finish=()=>{stop?.();return release();};
   finish.active=active;
   return finish;
  },
 };
}
