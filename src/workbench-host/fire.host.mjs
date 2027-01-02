// Workbench host: fire.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';
import {fireLightFieldRouteParams} from '../page/shared.mjs';
import {primaryAuthoredFlameSource} from '../page/flame.mjs';
import {readAdaptiveMaterialSettings} from '../page/volume.mjs';
import {volumePrototype} from '../workbench-state/stage.mjs';

export const group='fire';
export const needs=['addFireUnitFromBasin','authoredFireUnits','workingScene','sceneMembership','window','scenePlacementTools',
  'readFineCoverageState','setFineCoverageSettings','setAdaptiveMaterialSettings','adoptAdaptiveMaterialExperiment'];
export const members=HOST_DECLARATIONS_BY_GROUP.fire.members;
export function install(page){
  return {
    async placeBasin(preset,options){
      const id=await page.addFireUnitFromBasin(preset,options);
      const root=page.authoredFireUnits.get(id).owner.root;
      return {id,active:()=>page.workingScene.find(id)?.object===root,dispose:()=>page.sceneMembership.removeOwned({id,root})};
    },
    add:id=>page.window.kaminosSceneAuthoring.addFlameEmitter(id,{lightingRoute:Object.fromEntries([...fireLightFieldRouteParams()].filter(([key])=>key.startsWith('volume_light_field')||key==='volume_collision'))}),
    setEnabled:enabled=>page.scenePlacementTools.edits.apply('@flame-source-enabled',{enabled},enabled?'Enable fire source':'Disable fire source'),
    read:()=>page.window.kaminosFlameEmitterState(),settings:()=>page.window.kaminosFlameAuthoring.read(),
    coverage:{read:page.readFineCoverageState,set:page.setFineCoverageSettings},
    adaptiveMaterial:{read:readAdaptiveMaterialSettings,set:page.setAdaptiveMaterialSettings,adopt:page.adoptAdaptiveMaterialExperiment,observe:options=>volumePrototype?.observeAdaptiveMaterial?.(options)},
    select:()=>page.window.selectSceneObject(primaryAuthoredFlameSource()?.id),setVisible:visible=>{volumePrototype.canvasElement().style.opacity=visible?'1':'0';page.window._kaminosDirty?.();},
  };
}
