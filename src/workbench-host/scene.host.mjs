// Workbench host: scene.
import {live,mount,operation,snapshot} from './contract.mjs';
import {frameObjects} from '../scene-frame-selected.mjs';
import {renderer} from '../workbench-state/stage.mjs';
import {isSceneItemVisible} from '../page/shared.mjs';

export const group='scene';
export const needs=['workbenchViewerReady','ownerWorkbenchAdmitted','workbenchSceneHost','setActiveTab','refreshWorkbenchAssetPresentation',
  'workingScene','window','materialInspector','sceneMaterials','scenePlacementTools','groundPlane','camera','controls','authoringWorkspace'];
export const members={
  open:live('returns a scene session that attaches live Three roots and frame callbacks, and reveals the page’s assets tool'),
  refreshPresentation:live('takes the session handle that carries the live Three root'),
  rendering:live('returns the shared render context: renderer, scene and camera'),
  isVisible:snapshot('whether the scene item with this object id is shown in the viewport'),
  renderer:live('returns the Three renderer'),
  objects:live('returns the working scene’s records, each holding its live Three object'),
  select:operation('selects a scene object',{handles:'the object id, in',revision:'recorded in selection history',disposal:'none'}),
  'materials.create':operation('creates a scene material',{handles:'the material id, out',revision:'recorded as a scene edit',disposal:'none; undo removes it'}),
  'materials.edit':operation('edits a scene material',{handles:'the material id, in',revision:'recorded as a scene edit',disposal:'none'}),
  'materials.read':snapshot('the scene’s materials'),
  'materials.subscribe':live('takes a listener callback and returns its unsubscribe'),
  ground:snapshot('the ground plane’s centre, height, radius and visibility'),
  frame:live('takes live Three objects to frame in the viewport camera'),
  setTransform:operation('sets a scene object’s pose',{handles:'the object id, in',revision:'recorded as a scene edit',disposal:'none'}),
  enterWorkbench:mount('switches the page to the Workbench workspace and its assets tool'),
};
export function install(page){
  return {
    async open(){await page.workbenchViewerReady;if(!page.ownerWorkbenchAdmitted())throw Error('Starting scene was replaced');if(!page.workbenchSceneHost)throw Error('Shared scene host unavailable');page.setActiveTab('assets');return page.workbenchSceneHost.open();},
    refreshPresentation:page.refreshWorkbenchAssetPresentation,
    rendering:()=>page.workbenchSceneHost.rendering(),
    isVisible:id=>isSceneItemVisible(id),
    renderer:()=>renderer,objects:()=>page.workingScene.objects,select:id=>page.window.selectSceneObject(id),
    materials:{create:options=>page.materialInspector.create(options),edit:(id,patch)=>page.materialInspector.edit(id,patch),read:()=>page.sceneMaterials.read(),subscribe:fn=>page.scenePlacementTools.edits.subscribe(fn)},
    ground:()=>{const ground=page.groundPlane;return {center:[ground.position.x,ground.position.y,ground.position.z],height:ground.position.y,radius:5,visible:ground.visible};},
    frame:objects=>{frameObjects(objects,page.camera,page.controls);page.window._kaminosDirty?.();},
    setTransform:(id,pose)=>page.window.kaminosSetSceneObjectTransform(id,pose),
    enterWorkbench:()=>{page.authoringWorkspace.setMode('workbench');page.setActiveTab('assets',{reveal:false});},
  };
}
