// Workbench host: rendering.
import {mount,operation,snapshot} from './contract.mjs';

export const group='rendering';
export const needs=['setSceneGIControls','sceneGISettings','window'];
export const members={
  gi:operation('sets scene global-illumination controls',{handles:'none',revision:'none',disposal:'none'}),
  readGI:snapshot('the scene global-illumination settings'),
  reflections:operation('sets scene reflection settings',{handles:'none',revision:'none',disposal:'none'}),
  readReflections:snapshot('scene reflection state and settings'),
  openGISourceComparison:mount('mounts the GI source comparison in a page element the caller supplies'),
  readFireLighting:snapshot('the fire light field’s debug state'),
  muteFireLighting:operation('mutes or restores fire lighting for a witness',{handles:'none',revision:'none',disposal:'none; call again with false to restore'}),
};
export function install(page){
  return {
    gi:value=>page.setSceneGIControls(value),readGI:()=>({...page.sceneGISettings}),
    reflections:value=>page.window.kaminosSceneReflections.set(value),readReflections:()=>page.window.kaminosSceneReflections.read(),
    openGISourceComparison:(root,candidates)=>{if(!page.window.kaminosGISourceComparison)throw Error('Open this comparison with ?experiment=gi-source-study');return page.window.kaminosGISourceComparison.open(root,candidates);},
    readFireLighting:()=>page.window.kaminosFireLightFieldDebugState(),muteFireLighting:value=>page.window.kaminosFireLightFieldSetWitnessMute(value),
  };
}
