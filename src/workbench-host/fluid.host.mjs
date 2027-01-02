// Workbench host: fluid.
import {live} from './contract.mjs';

export const group='fluid';
export const needs=['workbenchViewerReady','waterFeature','setActiveTab'];
export const members={
  open:live('returns the water feature’s experiment capability, an object of live methods, and reveals the page’s water tool'),
};
export function install(page){
  return {
    async open(setup){
      await page.workbenchViewerReady;
      const capability=await page.waterFeature.openExperiment(setup);
      page.setActiveTab('finger-fluid-bench');return capability;
    },
  };
}
