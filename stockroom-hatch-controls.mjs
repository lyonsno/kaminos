import {Vector3} from './lib/three.core.js';
import {openingRect} from './dock-opening.mjs';
import {hatchEdges,hingeFrame} from './stockroom-hatch.mjs';
import {visibleSceneIntersections} from './scene-visible-picking.mjs';

export function installHatchGestures({host,view,asset,author,canvas,point,ray,project,sync,redraw,emit,setTool,tool,listen,error}){
  let press=null,pending=null,hoverToken=0,swallow=false;
  const enabled=()=>['cutHatch','workHatch'].includes(tool());
  function mounted(){
    for(let node=view.root;node;node=node.parent)if(!node.visible)return false;
    return host.scene.objects().some(e=>e.id===asset.id && e.object===view.root);
  }
  function stop(e){e.preventDefault();e.stopImmediatePropagation();}
  function projectLocal(x,y,z){return project(view.root.localToWorld(new Vector3(x,y,z)).toArray());}
  function nearRim(event,model){
    let best=null,nearest=9;
    for(const h of model.hatches)for(const edge of hatchEdges){
      const f=hingeFrame(h.rect,edge),dx=Math.sin(f.yaw)*f.length/2,dz=Math.cos(f.yaw)*f.length/2;
      const a=projectLocal(f.x-dx,model.height+.012,f.z-dz),b=projectLocal(f.x+dx,model.height+.012,f.z+dz);
      const ux=b.x-a.x,uy=b.y-a.y,t=Math.max(0,Math.min(1,((event.clientX-a.x)*ux+(event.clientY-a.y)*uy)/(ux*ux+uy*uy||1)));
      const distance=Math.hypot(event.clientX-a.x-t*ux,event.clientY-a.y-t*uy);
      if(distance<nearest){nearest=distance;best={kind:'rim',edge,id:h.id};}
    }
    return best;
  }
  function pick(event){
    view.root.updateWorldMatrix(true,true);
    const r=ray(event),camera=host.scene.camera(),m=author.model();
    const roots=host.scene.objects().map(e=>e.object).filter(Boolean);
    const hits=visibleSceneIntersections({raycaster:r,roots,camera,viewport:canvas.getBoundingClientRect()});
    function accept(intersections){
      const first=intersections.find(hit=>!view.hatches.isHint(hit.object));
      if(!first)return null;
      let obj=first.object;
      while(obj && obj!==view.root)obj=obj.parent;
      if(!obj)return null;
      const feature=first.object.userData.hatchPick;
      if(tool()==='cutHatch'){
        const local=view.root.worldToLocal(first.point.clone());
        if(view.hostTargets().includes(first.object) && first.object.name==='Deck boards' && Math.abs(local.y-m.height)<.002)return {kind:'cut'};
        // The tool cuts a continuous deck, even where the ray sees the side
        // of a plank through a joint. Never reach through a foreground hit.
        if(local.y<m.height && view.root.worldToLocal(r.ray.origin.clone()).y>m.height){
          const at=point(event);
          if(at && view.inPlankJoint(at))return {kind:'cut'};
        }
        return null;
      }
      if(feature)return feature;
      // Screen-sized rim acquisition on deck, or through the visible cut.
      for(let n=first.object.parent;n;n=n.parent)if(n.userData.hatchPick)return n.userData.hatchPick;
      if(view.root.worldToLocal(first.point.clone()).y<=m.height+.025)return nearRim(event,m);
      return null;
    }
    return Array.isArray(hits)?accept(hits):hits.then(accept);
  }
  function release(){
    const id=press?.pointerId;press=null;
    if(id!==undefined && canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
    view.hatches.hint(null);sync();
  }
  function cancel(){
    pending=null;hoverToken++;
    if(!press)return;
    if(press.kind!=='cut')author.cancel();
    release();
  }
  function begin(event,hit){
    const m=author.model(),start=point(event);
    if(!start||!hit){
      if(tool()==='cutHatch')error.textContent='Start the cut on the top of the deck.';
      return false;
    }
    error.textContent='';
    const hatch=m.hatches.find(h=>h.id===hit.id);
    const kind=hit.kind==='cut'?'cut':hit.kind==='rim'&&hatch.edge?'moveHatch':'swingHatch';
    const edge=hatch?.edge??hit.edge;
    if(kind!=='cut')author.begin({kind,id:hatch.id,edge});
    const frame=hatch&&hingeFrame(hatch.rect,edge);
    const base=frame&&projectLocal(frame.x,m.height,frame.z),raised=frame&&projectLocal(frame.x,m.height+frame.reach,frame.z);
    press={kind,id:hit.id,start,rect:null,angle:hatch?.angle??0,y:event.clientY,edge,
      travel:frame?Math.max(32,Math.hypot(raised.x-base.x,raised.y-base.y)):0,pointerId:event.pointerId,valid:true};
    canvas.setPointerCapture(event.pointerId);swallow=true;sync();
    return true;
  }
  function move(event){
    const p=press,at=point(event);
    if(!at){p.valid=false;return;}
    try{
      if(p.kind==='cut'){p.rect=openingRect(p.start,at);view.hatches.hint(p.rect,author.model().height);}
      else if(p.kind==='moveHatch'){author.preview([at[0]-p.start[0],at[1]-p.start[1]]);sync();}
      else {author.preview(p.angle+(p.y-event.clientY)/p.travel*Math.PI/2);sync();}
      p.valid=true;error.textContent='';redraw();
    }catch(e){p.valid=false;error.textContent=e.message;}
  }
  function available(){return enabled() && mounted() && !host.controls.document.defaultView.kaminosSceneEdits?.state().active && !host.scene.navigation().state().gesture;}
  function down(e){
    pending=null;hoverToken++;
    if(!enabled()||e.button!==0||e.target!==canvas)return false;
    swallow=false;
    if(e.altKey||e.shiftKey||e.ctrlKey||e.metaKey||!available())return false;
    const h=pick(e);
    if(h?.then){
      const request={id:e.pointerId,tool:tool()};pending=request;
      h.then(hit=>{if(pending!==request)return;pending=null;if(available()&&tool()===request.tool&&begin(e,hit)&&request.latest)move(request.latest);}).catch(err=>{error.textContent=err.message;});
    }else if(begin(e,h))stop(e);
    return true;
  }
  function motion(e){
    if(!enabled())return false;
    if(pending?.id===e.pointerId)pending.latest=e;
    if(press?.pointerId===e.pointerId){stop(e);if(available())move(e);else cancel();return true;}
    if(e.target!==canvas||!available()||e.buttons)return true;
    const token=++hoverToken;
    const show=hit=>{
      if(token!==hoverToken || press || !enabled())return;
      const m=author.model(),h=m.hatches.find(h=>h.id===hit?.id);
      view.hatches.hint(hit?.kind==='rim' && h && !h.edge?h.rect:null,m.height,hit?.edge);
      canvas.style.cursor=tool()==='cutHatch'?'crosshair':hit?'grab':'default';
      redraw();
      canvas.title=hit?.kind==='rim'?(h.edge?'Drag rim to move the opening':'Drag up to hinge this edge'):hit?.kind==='leaf'?'Drag to swing the leaf':'';
    };
    if(tool()==='workHatch')Promise.resolve(pick(e)).then(show).catch(err=>{error.textContent=err.message;});
    return true;
  }
  function up(e){
    if(e.button!==0)return;
    if(pending?.id===e.pointerId)pending=null;
    if(press?.pointerId!==e.pointerId)return;
    stop(e);if(!mounted()){cancel();return;}move(e);
    const p=press;
    try{
      if(!p.valid){cancel();return;}
      if(p.kind==='cut'){const id=author.cutHatch(p.rect);release();setTool('workHatch');emit('cutHatch',{id,rect:p.rect});}
      else{author.commit();release();emit(p.kind,{id:p.id,edge:p.edge});}
    }catch(err){cancel();error.textContent=err.message;}
  }
  listen(canvas,'lostpointercapture',e=>{if(pending?.id===e.pointerId)pending=null;if(press?.pointerId===e.pointerId)cancel();});
  listen(canvas,'pointercancel',cancel);
  listen(canvas,'pointerleave',()=>{hoverToken++;if(!press)view.hatches.hint(null);});
  listen(host.controls.document.defaultView,'blur',cancel);
  return {down,motion,up,cancel,enabled,busy:()=>!!press,click(e){if(swallow && e.target===canvas){swallow=false;stop(e);}}};
}
