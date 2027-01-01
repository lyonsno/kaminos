// A temporary light that an experiment placed is retired together with its edits. An undo or redo still being replayed would put it back, so removing it waits for that.
export const needs=['scenePlacementTools'];
export const hooks=['sceneHost'];
export const install=page=>({
  sceneHost:({removeObject})=>({
    async removeObject(handle){
      if(handle.retireHistory)await page.scenePlacementTools.edits.waitForReplay();
      return removeObject(handle);
    },
  }),
});
