import {createPlaceView} from '../stockroom-place-view.mjs';
import {installPlaceControls} from '../stockroom-place-controls.mjs';
import {checkedPlace,initialPlace} from '../stockroom-place-state.mjs';
import {dockSource,loadedDockViews} from '../stockroom-place-record.mjs';

export default {id:'stockroom-place',title:'Stockroom - Establish and Work',async create({host,inputs={},record}){
  const session=await host.scene.open(),priorScale=host.rendering.readGI().resolutionScale;
  const hatchEntry=inputs.tool==='cutHatch';
  const docks=(host.scene.objects?.()??[]).filter(e=>loadedDockViews.has(e.object));
  const existing=docks.find(e=>e.id===host.controls.document.defaultView.kaminosSelection?.read?.().activeId)??(docks.length===1?docks[0]:null);
  const view=existing?loadedDockViews.get(existing.object):createPlaceView();
  let controller,unmount;
  async function dispose(){
    unmount?.();controller?.dispose();if(!existing)view.dispose();
    if(host.rendering.readGI().resolutionScale===.2)host.rendering.gi({resolutionScale:priorScale});
    await session.dispose();
  }
  try{
    const place=checkedPlace(existing?.object.userData.stockroomPlace??inputs.place??initialPlace());
    if(hatchEntry&&!existing){place.realization='deck';place.mode='work';}
    view.root.userData.stockroomPlace=place;
    const asset=await session.attach(view.root,{owned:!existing,metadata:{label:'Stockroom dock',source:dockSource,type:'experiment',stockroomPlace:place}});
    host.rendering.gi({resolutionScale:.2});
    controller=installPlaceControls({host,session,view,asset,record,inputs:place,entryTool:place.mode==='work'&&place.hatches.length?'workHatch':hatchEntry?'cutHatch':undefined});
    if(hatchEntry&&!existing){session.setView({position:[3.35,3.95,4.4],target:[-.4,1,0],fov:39});host.controls.document.defaultView.kaminosSelection?.clear();}
    else if(!existing){controller.operations.frame();host.scene.select(asset.id);}
    return {read:controller.read,operations:controller.operations,mount({root}){unmount=controller.mount(root);},dispose};
  }catch(e){await dispose();throw e;}
}};
