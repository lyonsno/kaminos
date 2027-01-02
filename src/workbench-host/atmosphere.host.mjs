// Workbench host: atmosphere.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';
import {renderer} from '../workbench-state/stage.mjs';

export const group='atmosphere';
export const needs=['workbenchViewerReady','ownerVolumeReady','scene','camera','groundPlane','sceneAshAtmosphereSettings','keepSharedAshAtmosphere'];
export const members=HOST_DECLARATIONS_BY_GROUP.atmosphere.members;
export function install(page,{loadAtmosphere=()=>import('../../ash/atmosphere-gpu.mjs')}={}){
  return {
    async open(settings){
      await page.workbenchViewerReady;await page.ownerVolumeReady;const {createAshAtmosphere}=await loadAtmosphere();
      return createAshAtmosphere({scene:page.scene,camera:page.camera,renderer,volume:{sharedAshAtmosphere:()=>structuredClone(page.sceneAshAtmosphereSettings),setSharedAshAtmosphere(value){page.keepSharedAshAtmosphere(value);}},groundY:page.groundPlane.position.y,settings});
    },
  };
}
