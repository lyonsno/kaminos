// Workbench host: volume. The fire volume runtime owns GPU state on the page.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';
import {Vector3} from '../../lib/three.core.js';
import {volumePrototype} from '../workbench-state/stage.mjs';

export const group='volume';
export const needs=['ownerVolumeReady','followFlameDomain'];
export const members=HOST_DECLARATIONS_BY_GROUP.volume.members;
export function install(page){
  return {
    get ready(){return page.ownerVolumeReady;},get:()=>volumePrototype,
    followObject:object=>volumePrototype.bindFollowingDomain({getPosition:()=>object.getWorldPosition(new Vector3()).toArray(),onTranslation:translation=>page.followFlameDomain(translation)}),
  };
}
