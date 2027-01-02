// Workbench host: scene.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';
import {frameObjects} from '../scene-frame-selected.mjs';
import {renderer} from '../workbench-state/stage.mjs';
import {isSceneItemVisible} from '../page/shared.mjs';

export const group='scene';
export const needs=['workbenchViewerReady','workbenchSceneHost','setActiveTab','refreshWorkbenchAssetPresentation',
  'workingScene','window','materialInspector','sceneMaterials','scenePlacementTools','groundPlane','camera','controls','authoringWorkspace'];
export const members=HOST_DECLARATIONS_BY_GROUP.scene.members;
export function install(page){
  return {
    async open(){await page.workbenchViewerReady;if(!page.workbenchSceneHost)throw Error('Shared scene host unavailable');page.setActiveTab('assets');return page.workbenchSceneHost.open();},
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
