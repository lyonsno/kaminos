// Workbench host: controls.edits.
// Port of the member cc/knotty-paint-four-1231 and cc/knotty-hand-release-1229 add to the host literal.
// As there, the recorder is read once, when the host is composed.
import {live} from './contract.mjs';

export const group='controls';
export const needs=['scenePlacementTools'];
export const members={
  edits:live('the page’s scene edit recorder, whose methods take and return callbacks'),
};
export function install(page){
  return {edits:page.scenePlacementTools.edits};
}
