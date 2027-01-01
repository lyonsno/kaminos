// Workbench host: controls. Everything here is the page's own interface.
import {live,mount,snapshot} from './contract.mjs';
import {installRelativeNumberDrag} from '../scene-control-history.mjs';

export const group='controls';
export const needs=['document','sceneOwnerControls','transformPreferences','sceneComponents'];
export const members={
  document:live('the page Document'),
  installNumberDrag:mount('binds drag-to-change to a number input in the page'),
  mountObject:mount('mounts an object’s property and playback controls in the page inspector, with selection callbacks'),
  transformSettings:snapshot('the transform orientation and pivot preferences'),
  'components.register':live('takes a component-editing adapter made of callbacks'),
};
export function install(page){
  return {
    document:page.document,
    installNumberDrag:installRelativeNumberDrag,
    mountObject:page.sceneOwnerControls.mount,
    transformSettings:()=>({...page.transformPreferences}),
    components:{register:(id,adapter)=>page.sceneComponents.register(id,adapter)},
  };
}
