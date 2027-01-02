// Workbench host: fire.
import {operation,snapshot} from './contract.mjs';
import {fireLightFieldRouteParams} from '../page/shared.mjs';
import {primaryAuthoredFlameSource} from '../page/flame.mjs';
import {readAdaptiveMaterialSettings} from '../page/volume.mjs';
import {volumePrototype} from '../workbench-state/stage.mjs';

export const group='fire';
export const needs=['addFireUnitFromBasin','authoredFireUnits','workingScene','sceneMembership','window','scenePlacementTools',
  'readFineCoverageState','setFineCoverageSettings','setAdaptiveMaterialSettings','adoptAdaptiveMaterialExperiment'];
export const members={
  placeBasin:operation('places a fire unit from a saved basin',{handles:'the fire unit’s object id, out',revision:'none; the unit is owned by the caller, outside scene history',
    disposal:'the returned dispose() removes the owned unit',pageOnly:'the result carries active() and dispose() as callbacks'}),
  add:operation('adds the scene’s flame field, from a saved basin when one is named',{handles:'the basin id, in',revision:'as scene authoring records it',disposal:'none'}),
  setEnabled:operation('enables or disables the fire source',{handles:'none',revision:'recorded as a scene edit',disposal:'none'}),
  read:snapshot('the flame emitter’s state'),
  settings:snapshot('the authored flame settings'),
  'coverage.read':snapshot('fine coverage options, controller state and status'),
  'coverage.set':operation('patches fine coverage settings',{handles:'none',revision:'recorded as a flame edit unless history is false',disposal:'none'}),
  'adaptiveMaterial.read':snapshot('adaptive material settings'),
  'adaptiveMaterial.set':operation('patches adaptive material settings',{handles:'none',revision:'recorded as a flame edit unless history is false',disposal:'none'}),
  'adaptiveMaterial.adopt':operation('seeds adaptive material settings from experiment inputs when none are authored',{handles:'none',revision:'none',disposal:'none'}),
  select:operation('selects the primary flame source',{handles:'none',revision:'recorded in selection history',disposal:'none'}),
  setVisible:operation('shows or hides the fire layer',{handles:'none',revision:'none',disposal:'none'}),
};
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
    adaptiveMaterial:{read:readAdaptiveMaterialSettings,set:page.setAdaptiveMaterialSettings,adopt:page.adoptAdaptiveMaterialExperiment},
    select:()=>page.window.selectSceneObject(primaryAuthoredFlameSource()?.id),setVisible:visible=>{volumePrototype.canvasElement().style.opacity=visible?'1':'0';page.window._kaminosDirty?.();},
  };
}
