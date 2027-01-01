// Workbench host: atmosphere.
import {live} from './contract.mjs';
import {renderer} from '../workbench-state/stage.mjs';

export const group='atmosphere';
export const needs=['workbenchViewerReady','ownerVolumeReady','scene','camera','groundPlane','sceneAshAtmosphereSettings','keepSharedAshAtmosphere'];
export const members={
  open:live('returns the ash atmosphere, which holds the live scene, camera and renderer and owns GPU resources'),
};
export function install(page,{loadAtmosphere=()=>import('../../ash/atmosphere-gpu.mjs')}={}){
  return {
    async open(settings){
      await page.workbenchViewerReady;await page.ownerVolumeReady;const {createAshAtmosphere}=await loadAtmosphere();
      return createAshAtmosphere({scene:page.scene,camera:page.camera,renderer,volume:{sharedAshAtmosphere:()=>structuredClone(page.sceneAshAtmosphereSettings),setSharedAshAtmosphere(value){page.keepSharedAshAtmosphere(value);}},groundY:page.groundPlane.position.y,settings});
    },
  };
}
