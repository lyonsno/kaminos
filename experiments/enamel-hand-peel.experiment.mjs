import {Matrix4,Mesh,Plane,Raycaster,Vector2,Vector3} from '../lib/three.webgpu.js';
import {invalidateNavigationGeometry} from '../src/scene-navigation.mjs';
import {createSheet} from './coating-peel/hand-sheet.mjs';
import {damage,restore} from './coating-peel/hand-state.mjs';
import {detached} from './coating-peel/hand-release.mjs';
import {createHandMesh} from './coating-peel/hand-mesh.mjs';
import {createGripGuide} from './coating-peel/hand-grips.mjs';

const id='enamel-hand-peel',title='Hand-peel weathered enamel';
const gripPreference='kaminos.enamel-hand-peel.grips';
const initialView={position:[.20,2.25,1.93],target:[0,.01,.04],fov:43};
const hint=shown=>shown?'Hover over a gold edge to see your grip. Drag to peel. Let go to drop the paint.':'Drag a loose edge to peel. Let go to drop the paint.';

export default {id,title,async create(options){
  const session=await options.host.scene.open();
  try{return await createPanel(options,session);}
  catch(error){
    try{await session.dispose();}
    catch(cleanup){throw new AggregateError([error,cleanup],'Opening and cleaning up the enamel panel failed',{cause:error});}
    throw error;
  }
}};

async function createPanel({host,inputs={},record,updateInputs},session){
  let sheet=restore(inputs.damage),gesture=null,path=[],lastTaken=0,lastReleased=0,status,clear,seat;
  const {camera,renderer,scene}=host.scene.rendering(),display=createHandMesh(sheet);
  const canvas=renderer.domElement,ray=new Raycaster(),abort=new AbortController();
  const asset=await session.attach(display.root,{owned:true,metadata:{label:display.root.name,source:'experiment:enamel-hand-peel'}});
  const guide=createGripGuide(sheet,display);
  await session.attach(guide.mesh,{owned:true,presentation:true});
  let firstFrame=sheet.settling,enabled=true,toggle,preferences,hovered=null,pointer=null;
  const sync=()=>guide.sync(enabled&&sheet.held===null);
  session.setView(inputs.view??initialView);sync();
  const read=()=>({objectId:asset.id,held:sheet.held,grips:{enabled,visible:guide.mesh.visible,hovered,footprint:guide.footprint()},removed:sheet.cells.filter(c=>c.removed).length,lastTaken,
    lastReleased,
    detached:detached(sheet.cells).length,settling:sheet.settling,
    loose:sheet.cells.filter(c=>!c.bonded&&!c.removed).length,tears:sheet.seams.filter(e=>e.broken).length,view:session.readView()});
  const snapshotInputs=()=>{
    if(sheet.held!==null)throw Error('Release the enamel edge before switching panels.');
    return {damage:damage(sheet),view:session.readView()};
  };
  function showGrips(value){
    if(enabled!==!!value){
      try{preferences?.setItem(gripPreference,value?'show':'hide');}catch{/* Still usable without storage. */}
    }
    if(status?.textContent===hint(enabled))status.textContent=hint(!!value);
    enabled=!!value;sync();
    if(toggle)toggle.textContent=enabled?'Hide grips':'Show grips';
    session.redraw();return enabled;
  }
  function actions(){
    if(clear)clear.disabled=sheet.held!==null||!detached(sheet.cells).length;
    if(seat)seat.disabled=sheet.held!==null;
  }
  function update(){
    display.update(sheet);
    if(sheet.held===null){guide.rebuild(sheet);sync();}
    session.redraw();
  }
  function grab(i){
    if(!sheet.grab(i))return false;
    clearHover();sync();actions();session.redraw();
    path=[];if(status)status.textContent='Pull sideways or back across the sheet.';return true;
  }
  function pull(d){sheet.pull(d);path.push([...d]);update();}
  function checkpoint(){
    void invalidateNavigationGeometry(display.root);
    updateInputs(snapshotInputs());actions();
  }
  function showRelease(){
    if(status)status.textContent=sheet.settling?'Settling…':detached(sheet.cells).length?
      'Catch a fallen piece or pull another edge.':'Still attached. Catch an edge and pull across it.';
  }
  function release(){
    const start=sheet.held;if(start===null)return [];
    const moving=sheet.settling;
    const piece=sheet.release();lastTaken=0;lastReleased=piece.length;firstFrame=!moving&&sheet.settling;
    update();checkpoint();record({kind:'enamel.pull',start,path,taken:[],released:piece});showRelease();
    return piece;
  }
  function clearLoose(){
    const removed=sheet.clearLoose();lastTaken=removed.length;
    clearHover();update();checkpoint();record({kind:'enamel.clearLoose',removed});
    if(status)status.textContent=removed.length?'Cleared detached pieces.':'No detached pieces.';
    return removed;
  }
  function reseat(){
    sheet.reseat();firstFrame=sheet.settling;clearHover();update();checkpoint();record({kind:'enamel.reseat'});
    if(status)status.textContent=sheet.settling?'Reseated. Loose paint is settling…':'Surviving paint reseated. Tears and broken bonds remain.';
    return read();
  }
  function reset(){
    host.controls?.beforeFreshSpecimen?.(id);
    if(gesture)finishPointer();
    clearHover();sheet=createSheet();path=[];lastTaken=0;lastReleased=0;update();checkpoint();
    record({kind:'enamel.reset'});if(status)status.textContent=hint(enabled);return read();
  }
  function pick(event){
    const rect=canvas.getBoundingClientRect();
    camera.updateMatrixWorld(true);
    ray.setFromCamera(new Vector2(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height),camera);
    const cosine=ray.ray.direction.dot(camera.getWorldDirection(new Vector3()));
    ray.near=camera.near/cosine;ray.far=camera.far/cosine;
    ray.layers.mask=camera.layers.mask;
  }
  function hit(){
    if(!display.root.parent||!display.root.visible)return null;
    // A frame callback can precede the renderer's descendant matrix update.
    display.root.updateWorldMatrix(true,true);
    const hits=[];
    for(const m of [display.top,display.back,display.rim,display.oxide,display.steel,display.mat]){
      if(m.visible&&m.material.visible&&m.layers.test(camera.layers))Mesh.prototype.raycast.call(m,ray,hits);
    }
    const h=hits.sort((a,b)=>a.distance-b.distance)[0];if(!h||h.object===display.oxide||h.object===display.steel||h.object===display.mat)return null;
    const id=(h.object===display.rim?display.rimIds:display.faceIds)[h.faceIndex];
    const lip=guide.pick(id,h.uv);
    return lip===null?null:{id:lip,point:h.point,distance:h.distance};
  }
  // A valid material address can still be behind another Workbench object.
  // Only trace the foreground when there is a possible catch.
  const writesDepth=m=>m?.visible&&m.depthWrite&&(!m.transparent||m.opacity>0);
  function exposed(h){
    if(!h)return null;
    ray.far=h.distance;
    let blocked=false;
    (scene??display.root.parent).traverseVisible(mesh=>{
      if(blocked||!mesh.isMesh||mesh.parent===display.root||mesh===guide.mesh||!mesh.layers.test(camera.layers))return;
      const mat=mesh.material,multi=Array.isArray(mat);
      if(!(multi?mat.some(writesDepth):writesDepth(mat)))return;
      mesh.updateWorldMatrix(true,false);
      ray.firstHitOnly=!multi;
      blocked=ray.intersectObject(mesh,false).some(hit=>hit.distance<h.distance&&(!multi||writesDepth(mat[hit.face.materialIndex])));
    });
    return blocked?null:h;
  }
  const oldCursor=canvas.style.cursor;
  const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
  function finishPointer(){
    const g=gesture;gesture=null;canvas.style.cursor=oldCursor;
    if(g&&canvas.hasPointerCapture(g.id))canvas.releasePointerCapture(g.id);
  }
  function clearHover(){
    pointer=null;
    if(hovered===null)return;
    hovered=null;guide.focus(null);canvas.style.cursor=oldCursor;session.redraw();
  }
  const view=new Matrix4(),previous=new Matrix4();
  function refreshHover(moved=true){
    if(moved){pick(pointer);pointer.candidate=hit();}
    const h=exposed(pointer.candidate);
    if((h?.id??null)===hovered&&(!moved||!h))return;
    hovered=h?.id??null;
    guide.focus(h&&display.root.worldToLocal(h.point.clone()),hovered);
    canvas.style.cursor=h?'grab':oldCursor;session.redraw();
  }
  session.onFrame?.(({deltaSeconds=0}={})=>{
    // The interval before the first free frame includes time the hand
    // was still pulling. Display the release pose before starting its clock.
    const moved=sheet.advance(firstFrame?0:deltaSeconds);
    firstFrame=false;
    if(moved){
      update();
      if(!sheet.settling&&sheet.held===null){checkpoint();showRelease();}
    }else sync();
    if(!pointer)return;
    const rect=canvas.getBoundingClientRect();
    camera.updateMatrixWorld(true);display.root.updateWorldMatrix(true,false);
    view.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(display.root.matrixWorld);
    const visible=!!display.root.parent&&display.root.visible;
    if(moved||!view.equals(previous)||pointer.width!==rect.width||pointer.height!==rect.height||
       pointer.left!==rect.left||pointer.top!==rect.top||pointer.visible!==visible){
      previous.copy(view);
      Object.assign(pointer,{width:rect.width,height:rect.height,left:rect.left,top:rect.top,visible});
      refreshHover();
    }else if(pointer.candidate)refreshHover(false); // A foreground object can move over a stationary hand.
  });
  const modified=e=>e.shiftKey||e.ctrlKey||e.metaKey||e.altKey;
  function down(e){
    if(gesture||sheet.held!==null)return;
    clearHover();
    if(e.button!==0||e.isPrimary===false||modified(e)||e.target!==canvas)return;
    pick(e);const h=exposed(hit());if(!h||!grab(h.id))return;
    const normal=camera.getWorldDirection(new Vector3());
    gesture={id:e.pointerId,plane:new Plane().setFromNormalAndCoplanarPoint(normal,h.point),origin:display.root.worldToLocal(h.point.clone())};
    canvas.setPointerCapture(e.pointerId);canvas.style.cursor='grabbing';consume(e);
  }
  function move(e){
    if(!gesture){
      if(e.target!==canvas||e.buttons||modified(e)||sheet.held!==null)return clearHover();
      pointer={clientX:e.clientX,clientY:e.clientY};
      refreshHover();
      return;
    }
    if(gesture.id!==e.pointerId)return;
    consume(e);pick(e);const point=ray.ray.intersectPlane(gesture.plane,new Vector3());if(!point)return;
    // Move the hand toward the camera as it draws away from the lip. Every
    // target stays on the pointer ray, including at a grazing angle.
    const origin=display.root.localToWorld(gesture.origin.clone());
    const travel=origin.distanceTo(point),range=ray.ray.origin.distanceTo(point);
    point.addScaledVector(ray.ray.direction,-range*travel/(range+travel));
    const d=display.root.worldToLocal(point).sub(gesture.origin);
    pull(d.toArray());
  }
  function up(e){
    if(gesture){
      if(gesture.id!==e.pointerId)return;
      if(e.type==='pointerup')move(e);
      consume(e);finishPointer();release();
    }
    // A stationary click need not send another move, even if the panel
    // was suspended during the click. Capture can also end off the canvas.
    if(e.type!=='pointerup'||e.target!==canvas||e.button!==0||e.isPrimary===false||e.pointerType==='touch')return;
    const {left,top,width,height}=canvas.getBoundingClientRect();
    if(e.clientX>=left&&e.clientX<left+width&&e.clientY>=top&&e.clientY<top+height)move(e);
  }
  function locate({x=0,z=.55}={}){
    const i=sheet.nearestLip(x,z);if(i<0)return null;
    const c=sheet.cells[i],p=c.p.reduce((v,q)=>v.add(q),new Vector3()).multiplyScalar(1/3);
    display.root.localToWorld(p).project(camera);
    return {id:i,ndc:[p.x,p.y],material:[c.c.x,c.c.z]};
  }
  return {read,snapshotInputs,operations:{grab,pull,release,clearLoose,reseat,reset,locate,showGrips},mount({root,document}){
    // A viewing choice stays in this tab across visits to the bench.
    try{
      preferences=document.defaultView?.sessionStorage;
      enabled=preferences?.getItem(gripPreference)!=='hide';
    }catch{/* A private host can deny access to session storage. */}
    status=document.createElement('p');status.textContent=hint(enabled);status.setAttribute('role','status');
    const button=document.createElement('button');button.type='button';button.textContent='Fresh specimen';
    button.onclick=()=>{try{reset();}catch(error){status.textContent=error.message;}};
    toggle=document.createElement('button');toggle.type='button';
    toggle.onclick=()=>showGrips(!enabled);
    toggle.title='Gold marks a catch. The lit patch moves with your hand at first. Your pull shapes the tear.';
    toggle.style.marginRight='6px';
    function action(label,title,run){
      const b=document.createElement('button');b.type='button';b.textContent=label;b.title=title;
      b.onclick=()=>{try{run();}catch(error){status.textContent=error.message;}};
      return b;
    }
    clear=action('Clear loose','Remove only pieces completely torn free.',clearLoose);
    seat=action('Reseat','Return surviving paint to its original location and let it settle. Keep tears and broken bonds.',reseat);
    clear.style.marginRight='6px';seat.style.marginRight='6px';
    showGrips(enabled);actions();
    if(sheet.settling||detached(sheet.cells).length)showRelease();
    root.append(status,toggle,clear,seat,button);
    canvas.addEventListener('pointerleave',clearHover,{signal:abort.signal});
    document.addEventListener('keydown',e=>{if(modified(e))clearHover();},{signal:abort.signal});
    for(const [event,fn] of Object.entries({pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,lostpointercapture:up})){
      document.addEventListener(event,fn,{capture:true,signal:abort.signal});
    }
  },async dispose(){abort.abort();clearHover();finishPointer();await session.dispose();}};
}
