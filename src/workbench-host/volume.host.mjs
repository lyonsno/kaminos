// Workbench host: volume. The fire volume runtime owns GPU state on the page.
import {live} from './contract.mjs';
import {Vector3} from '../../lib/three.core.js';
import {volumePrototype} from '../workbench-state/stage.mjs';
import {flamePlacement} from '../page/flame-placement.mjs';

export const group='volume';
export const needs=['ownerVolumeReady'];
export const members={
  ready:live('a promise for the volume runtime'),
  get:live('returns the volume runtime, which owns GPU resources'),
  followObject:live('takes a live Three object and binds the flame domain to follow it'),
};
export function install(page){
  return {
    get ready(){return page.ownerVolumeReady;},get:()=>volumePrototype,
    followObject:object=>volumePrototype.bindFollowingDomain({getPosition:()=>object.getWorldPosition(new Vector3()).toArray(),onTranslation:translation=>flamePlacement.followDomain(translation)}),
  };
}
