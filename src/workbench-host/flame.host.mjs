// Workbench host: flame. The worker editor already offers its own `flame`
// (src/scene-worker-page-entry.mjs); this is the page's.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';

export const group='flame';
export const needs=['workbenchViewerReady','openFlameWorkbench'];
export const members=HOST_DECLARATIONS_BY_GROUP.flame.members;
export function install(page){
  return {async open(){await page.workbenchViewerReady;return page.openFlameWorkbench();}};
}
