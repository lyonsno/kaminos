// Workbench host: flame. The worker editor already offers its own `flame`
// (src/scene-worker-page-entry.mjs); this is the page's.
import {live} from './contract.mjs';

export const group='flame';
export const needs=['workbenchViewerReady','openFlameWorkbench'];
export const members={
  open:live('returns the flame workbench, an object of methods that includes a subscribe callback'),
};
export function install(page){
  return {async open(){await page.workbenchViewerReady;return page.openFlameWorkbench();}};
}
