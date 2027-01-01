// Workbench host: atmosphere.
import {live} from './contract.mjs';

export const group='atmosphere';
export const needs=['workbenchViewerReady','ownerVolumeReady','scene','camera','renderer','volumePrototype','groundPlane','sceneAshAtmosphereSettings'];
// The ash settings are one `let` object that the page saves with the scene and replaces whole on
// restore; the atmosphere replaces it the same way, so it is named in writes as well as needs.
export const writes=['sceneAshAtmosphereSettings'];
export const members={
  open:live('returns the ash atmosphere, which holds the live scene, camera and renderer and owns GPU resources'),
};
export function install(page,{loadAtmosphere=()=>import('../../ash/atmosphere-gpu.mjs')}={}){
  return {
    async open(settings){
      await page.workbenchViewerReady;await page.ownerVolumeReady;const {createAshAtmosphere}=await loadAtmosphere();
      return createAshAtmosphere({scene:page.scene,camera:page.camera,renderer:page.renderer,volume:{sharedAshAtmosphere:()=>structuredClone(page.sceneAshAtmosphereSettings),setSharedAshAtmosphere(value){page.sceneAshAtmosphereSettings=structuredClone(value);page.volumePrototype?.setSharedAshAtmosphere(value);}},groundY:page.groundPlane.position.y,settings});
    },
  };
}
