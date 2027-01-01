// Workbench host: controls.beforeFreshSpecimen. ../workbench-wiring/paint-bench.wiring.mjs publishes the paint bench as
// window.kaminosPaint before any experiment opens, and this member reaches it there.
import {live} from './contract.mjs';

export const group='controls';
export const needs=['window'];
export const members={
  beforeFreshSpecimen:live('calls the page’s paint bench, which the Workbench entry publishes as window.kaminosPaint'),
};
export function install(page){
  return {beforeFreshSpecimen:id=>page.window.kaminosPaint.beforeFreshSpecimen(id)};
}
