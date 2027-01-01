// Workbench host: volume. The fire volume runtime owns GPU state on the page.
import {live} from './contract.mjs';
import {Vector3} from '../../lib/three.core.js';

export const group='volume';
export const needs=['ownerVolumeReady','volumePrototype','writeAuthoredFlameEmitterPose','flameEmitterPose','refreshFlameDomainPreview','volumePrimitivesInFlameDomain'];
// The flame domain's translation, follow flag and draft are `let` variables that the page's own
// domain editing replaces whole, so following an object has to replace them the same way.
export const writes=['flameDomainTranslation','flameDomainFollowSource','flameDomainDraft'];
export const members={
  ready:live('a promise for the volume runtime'),
  get:live('returns the volume runtime, which owns GPU resources'),
  followObject:live('takes a live Three object and binds the flame domain to follow it'),
};
export function install(page){
  return {
    get ready(){return page.ownerVolumeReady;},get:()=>page.volumePrototype,
    followObject:object=>page.volumePrototype.bindFollowingDomain({getPosition:()=>object.getWorldPosition(new Vector3()).toArray(),onTranslation:translation=>{
      page.flameDomainTranslation=[...translation];page.flameDomainFollowSource=false;page.flameDomainDraft=null;
      page.writeAuthoredFlameEmitterPose(page.flameEmitterPose);page.refreshFlameDomainPreview();return page.volumePrimitivesInFlameDomain();
    }}),
  };
}
