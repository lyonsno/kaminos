// Workbench host: rendering.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';

export const group='rendering';
export const needs=['setSceneGIControls','sceneGISettings','window'];
export const members=HOST_DECLARATIONS_BY_GROUP.rendering.members;
export function install(page){
  return {
    gi:value=>page.setSceneGIControls(value),readGI:()=>({...page.sceneGISettings}),
    reflections:value=>page.window.kaminosSceneReflections.set(value),readReflections:()=>page.window.kaminosSceneReflections.read(),
    openGISourceComparison:(root,candidates)=>{if(!page.window.kaminosGISourceComparison)throw Error('Open this comparison with ?experiment=gi-source-study');return page.window.kaminosGISourceComparison.open(root,candidates);},
    readFireLighting:()=>page.window.kaminosFireLightFieldDebugState(),muteFireLighting:value=>page.window.kaminosFireLightFieldSetWitnessMute(value),
  };
}
