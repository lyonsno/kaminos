// Workbench host: controls.edits. The recorder is read once, when the host is composed.
import {live} from './contract.mjs';

export const group='controls';
export const needs=['scenePlacementTools'];
export const members={
  edits:live('the page’s scene edit recorder, whose methods take and return callbacks'),
};
export function install(page){
  return {edits:page.scenePlacementTools.edits};
}
