// The gesture owns primary pointer input only while Draw piston is armed.
import {Plane,Raycaster,Vector3} from '../../lib/three.core.js';
import {viewCamera} from './drawing.mjs';

export function installPistonGesture({surface,win,view,root,supportMeshes,preview,commit,place,notify,canDraw,reportError}) {
  let armed=false,mount=null,stroke=null,consumeClick=false,hoverText='',endHint='';
  const hintText='Drag from the barrel mount to the rod mount. Either end can attach to the opening or a cross section.';
  const state=()=>({armed,mount,dragging:!!stroke,hint:stroke?endHint:hoverText||(mount?'Click the opening or a cross section to attach, or click empty space to place a free mount.':hintText)});
  const changed=()=>notify();
  function cancel(){
    const prior=stroke;stroke=null;armed=false;mount=null;hoverText=endHint='';
    if(prior&&surface.hasPointerCapture(prior.pointer))surface.releasePointerCapture(prior.pointer);
    if(surface)surface.style.cursor='';
    preview(null);changed();
  }
  function arm(id=null){
    if(armed){const same=mount===id;cancel();if(same)return;}
    if(!surface)throw Error('The scene viewport is unavailable.');
    if(!canDraw())throw Error('Restore the study to the scene to draw.');
    armed=true;mount=id;surface.style.cursor='crosshair';changed();
  }
  function sample(e,plane){
    const bounds=surface.getBoundingClientRect(),v=view(),camera=viewCamera(v,bounds.width/bounds.height);
    const x=(e.clientX-bounds.left)*2/bounds.width-1,y=1-(e.clientY-bounds.top)*2/bounds.height;
    const near=new Vector3(x,y,-1).unproject(camera),far=new Vector3(x,y,.5).unproject(camera);
    const ray=new Raycaster(near,far.sub(near).normalize());
    root.updateWorldMatrix(true,true);
    const hit=ray.intersectObjects(supportMeshes(),false)[0];
    const normal=camera.getWorldDirection(new Vector3());
    const workplane=plane??new Plane().setFromNormalAndCoplanarPoint(normal,new Vector3(...v.target));
    const point=hit?.point??ray.ray.intersectPlane(workplane,new Vector3());
    if(!point)return null;
    const id=hit?.object.userData.feature;
    return {point:root.worldToLocal(point.clone()).toArray(),attached:id==='opening',support:id&&id!=='opening'?id:null,
      plane:plane??new Plane().setFromNormalAndCoplanarPoint(normal,point)};
  }
  function pointerDown(e){
    consumeClick=false;
    if(!armed||stroke||e.target!==surface||e.button!==0||!e.isPrimary)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(!canDraw()){cancel();return;}
    const start=sample(e);if(!start)return;
    stroke={pointer:e.pointerId,x:e.clientX,y:e.clientY,start};
    surface.setPointerCapture(e.pointerId);endHint=mount?'Release to place the mount.':'Drag to place the rod mount.';changed();
  }
  const surfaceName=hit=>hit?.support?'cross section':hit?.attached?'opening':null;
  function update(e){
    const s=stroke,end=sample(e,s.start.plane);
    if(!end||Math.hypot(e.clientX-s.x,e.clientY-s.y)<3||
      Math.hypot(...end.point.map((n,i)=>n-s.start.point[i]))<1e-6)return null;
    const value={start:s.start.point,end:end.point,startOnOpening:s.start.attached,endOnOpening:end.attached,startSupport:s.start.support,endSupport:end.support};
    endHint=(surfaceName(s.start)?'Barrel on '+surfaceName(s.start):'Free barrel')+' · '+(surfaceName(end)?'Rod on '+surfaceName(end):'Free rod')+' · Release to place';
    return value;
  }
  function pointerMove(e){
    if(!armed)return;
    if(!stroke){
      if(e.target!==surface)return;
      const target=surfaceName(sample(e));
      const h=mount?(target?'Click to attach this mount to the '+target+'.':'Click to place a free mount.'):(target?'Start here to attach the barrel mount to the '+target+'.':hintText);
      if(h!==hoverText){hoverText=h;changed();}return;
    }
    if(e.pointerId!==stroke.pointer)return;
    e.preventDefault();e.stopImmediatePropagation();if(!mount)preview(update(e));changed();
  }
  function finish(e){
    if(!stroke||e.pointerId!==stroke.pointer)return;
    e.preventDefault();e.stopImmediatePropagation();consumeClick=true;
    if(mount){const id=mount,end=sample(e,stroke.start.plane);cancel();if(end)place({id,position:end.point,onOpening:end.attached,support:end.support});return;}
    const value=update(e);cancel();if(value)commit(value);
  }
  function pointerUp(e){try{finish(e);}catch(error){if(armed)cancel();reportError(error);}}
  function click(e){
    if(!consumeClick||e.target!==surface)return;
    consumeClick=false;e.stopImmediatePropagation();e.preventDefault();
  }
  function interrupted(e){if(stroke&&e.pointerId===stroke.pointer)cancel();}
  function escape(e){if(armed&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();cancel();}}
  const listeners=[[win,'pointerdown',pointerDown],[win,'pointermove',pointerMove],[win,'pointerup',pointerUp],
    [win,'pointercancel',interrupted],[win,'lostpointercapture',interrupted],[win,'keydown',escape],[win,'click',click],[win,'blur',e=>{if(armed&&e.target===win)cancel();}]];
  if(surface)for(const [target,event,fn] of listeners)target.addEventListener(event,fn,true);
  function dispose(){if(armed)cancel();if(surface)for(const [target,event,fn] of listeners)target.removeEventListener(event,fn,true);}
  return {arm,cancel,state,dispose};
}
