// Workbench host: scene.clearSelection and scene.placeSpotLight.
import {operation} from './contract.mjs';
import {makeSceneObjectId,setInfo} from '../page/shared.mjs';

export const group='scene';
export const needs=['clearActiveSceneObjectSelection','scenePlacementTools','assertSceneConstructionAvailable','ensureSceneObjectMembershipTarget',
  'mountSceneSpotLight','sceneMembership','renderSceneObjectList','workingScene','sceneSpotLights','scene','isSceneItemVisible','sceneLightingPreparation'];
export const members={
  clearSelection:operation('clears the scene object selection and may post a status line',{handles:'none',revision:'none',disposal:'none'}),
  placeSpotLight:operation('places a temporary spot light in the scene',{handles:'the new light’s id, out',revision:'recorded as a scene insertion when recordHistory is set',disposal:'call dispose() on the result; it removes the light and retires its edits',pageOnly:'the result carries active(), lit(), remove() and dispose() as callbacks'}),
};
export function install(page){
  return {
    clearSelection(status){
      page.clearActiveSceneObjectSelection();
      if(status)setInfo(status);
    },
    placeSpotLight({label,transform,light,recordHistory=false}){
      const id=makeSceneObjectId('light');
      const edits=page.scenePlacementTools.edits;
      if(recordHistory){
        page.assertSceneConstructionAvailable();
        edits.assertCanRecordApplied(page.ensureSceneObjectMembershipTarget(id));
      }
      const {object:root}=page.mountSceneSpotLight({id,type:'light',source:'kaminos:scene-spot-light',label,fileName:label,createdAt:new Date().toISOString(),transform,light});
      if(recordHistory)page.sceneMembership.recordInsertion(id);
      page.renderSceneObjectList();
      const active=()=>page.workingScene.find(id)?.object===root;
      return {id,active,
        lit(){
          const lamp=page.sceneSpotLights.get(id)?.light;
          return active()&&lamp?.parent===page.scene&&lamp.visible&&lamp.intensity>0&&page.isSceneItemVisible(id);
        },
        remove(){
          if(active()&&!page.sceneMembership.remove(id))throw Error('Finish the current scene edit to remove the light');
        },
        async dispose(){
          await edits.waitForReplay();
          // Only closing the experiment retires this temporary lamp and its edits.
          page.sceneMembership.removeOwned({id,root,retireHistory:true});
          // The next experiment can select a tool as soon as close() resolves.
          await page.sceneLightingPreparation?.whenIdle();
        },
      };
    },
  };
}
