// Workbench host: controls.beforeFreshSpecimen.
// Port of `host.controls.beforeFreshSpecimen=paint.beforeFreshSpecimen` from cc/knotty-paint-four-1231 and
// cc/knotty-hand-release-1229. The entry publishes the paint bench as window.kaminosPaint before any
// experiment opens, so the member reaches it there instead of being assigned onto the host afterwards.
import {live} from './contract.mjs';

export const group='controls';
export const needs=['window'];
export const members={
  beforeFreshSpecimen:live('calls the page’s paint bench, which the Workbench entry publishes as window.kaminosPaint'),
};
export function install(page){
  return {beforeFreshSpecimen:id=>page.window.kaminosPaint.beforeFreshSpecimen(id)};
}
