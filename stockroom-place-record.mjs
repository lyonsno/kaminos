import {checkedPlace} from './stockroom-place-state.mjs';
export const dockSource='study:stockroom-place';
export const loadedDockViews=new WeakMap();
export const stockroomPlaceRecordDomain={
  type:'experiment',source:dockSource,
  fields:r=>({stockroomPlace:r.stockroomPlace}),
  check:r=>({...r,stockroomPlace:checkedPlace(r.stockroomPlace)}),
  capture:entry=>({stockroomPlace:checkedPlace(entry.object.userData.stockroomPlace??entry.stockroomPlace)}),
  reloadable:r=>Boolean(checkedPlace(r.stockroomPlace)),
  async load(record,loaders,options){
    const {createPlaceView}=await import('./stockroom-place-view.mjs');
    const view=createPlaceView(),model=checkedPlace(record.stockroomPlace);
    view.root.userData.stockroomPlace=model;view.update(model);loadedDockViews.set(view.root,view);
    return loaders.constructed(view.root,record,options);
  },
};
