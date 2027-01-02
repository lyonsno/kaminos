// Workbench host: fluid.
import {HOST_DECLARATIONS_BY_GROUP} from './declarations.mjs';

export const group='fluid';
export const needs=['workbenchViewerReady','waterFeature','setActiveTab'];
export const members=HOST_DECLARATIONS_BY_GROUP.fluid.members;
export function install(page){
  return {
    async open(setup){
      await page.workbenchViewerReady;
      const capability=await page.waterFeature.openExperiment(setup);
      page.setActiveTab('finger-fluid-bench');return capability;
    },
  };
}
