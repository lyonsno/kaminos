// Workbench host: controls. Everything here is the page's own interface.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';
import {installRelativeNumberDrag} from '../scene-control-history.mjs';

export const group='controls';
export const needs=['document','sceneOwnerControls','transformPreferences','sceneComponents'];
export const members=HOST_DECLARATIONS_BY_GROUP.controls.members;
export function install(page){
  return {
    document:page.document,
    installNumberDrag:installRelativeNumberDrag,
    mountObject:page.sceneOwnerControls.mount,
    transformSettings:()=>({...page.transformPreferences}),
    components:{register:(id,adapter)=>page.sceneComponents.register(id,adapter)},
  };
}
