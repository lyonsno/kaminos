import {Mesh,Plane,Raycaster,Vector2,Vector3} from '../lib/three.webgpu.js';
import {invalidateNavigationGeometry} from '../scene-navigation.mjs';
import {createSheet} from './coating-peel/hand-sheet.mjs';
import {createHandMesh} from './coating-peel/hand-mesh.mjs';

const id='enamel-hand-peel',title='Hand-peel weathered enamel';
const initialView={position:[.20,2.25,1.93],target:[0,.01,.04],fov:43};
const hint='Drag a lifted enamel edge to peel. Release to take away a free piece.';
const pack=flags=>btoa(String.fromCharCode(...flags.reduce((bytes,flag,i)=>{
  if(flag)bytes[i>>3]|=1<<(i%8);return bytes;
},new Uint8Array(Math.ceil(flags.length/8)))));
function unpack(value,count){
  const bytes=atob(value);
  if(bytes.length!==Math.ceil(count/8))throw Error('This peel state has a different sheet topology');
  return Array.from({length:count},(_,i)=>!!(bytes.charCodeAt(i>>3)&(1<<(i%8))));
}
function damage(sheet){
  return {version:1,bonds:pack(sheet.cells.map(c=>c.bonded)),removed:pack(sheet.cells.map(c=>c.removed)),tears:pack(sheet.seams.map(e=>e.broken))};
}
function restore(state){
  const s=createSheet();
  if(!state)return s;
  if(state.version!==1)throw Error('Unknown enamel peel state');
  const bonds=unpack(state.bonds,s.cells.length),removed=unpack(state.removed,s.cells.length),tears=unpack(state.tears,s.seams.length);
  for(const c of s.cells){c.bonded=bonds[c.id];c.removed=removed[c.id];}
  s.seams.forEach((e,i)=>{e.broken=tears[i];});
  s.unload();return s;
}

export default {id,title,async create({host,inputs={},record,updateInputs}){
  let sheet=restore(inputs.damage),gesture=null,path=[],lastTaken=0,status;
  const display=createHandMesh(sheet),session=await host.scene.open(),{camera,renderer}=host.scene.rendering();
  const canvas=renderer.domElement,ray=new Raycaster(),abort=new AbortController();
  const asset=await session.attach(display.root,{owned:true,metadata:{label:display.root.name,source:'experiment:enamel-hand-peel'}});
  session.setView(inputs.view??initialView);
  const read=()=>({objectId:asset.id,held:sheet.held,removed:sheet.cells.filter(c=>c.removed).length,lastTaken,
    loose:sheet.cells.filter(c=>!c.bonded&&!c.removed).length,tears:sheet.seams.filter(e=>e.broken).length,view:session.readView()});
  const snapshotInputs=()=>{
    if(sheet.held!==null)throw Error('Release the enamel edge before switching panels.');
    return {damage:damage(sheet),view:session.readView()};
  };
  function update(){display.update(sheet);session.redraw();}
  function grab(i){
    if(!sheet.grab(i))return false;
    path=[];if(status)status.textContent='Pull sideways or back across the sheet.';return true;
  }
  function pull(d){sheet.pull(d);path.push([...d]);update();}
  function release(){
    const start=sheet.held;if(start===null)return [];
    const piece=sheet.release();lastTaken=piece.length;
    update();void invalidateNavigationGeometry(display.root);updateInputs(snapshotInputs());record({kind:'enamel.pull',start,path,taken:piece});
    if(status)status.textContent=piece.length?'Piece lifted. Catch another edge.':'Still attached. Catch the edge again and pull across it.';
    return piece;
  }
  function reset(){
    host.controls?.beforeFreshSpecimen?.(id);
    if(gesture)finishPointer();
    sheet=createSheet();path=[];lastTaken=0;update();void invalidateNavigationGeometry(display.root);updateInputs(snapshotInputs());
    record({kind:'enamel.reset'});if(status)status.textContent=hint;return read();
  }
  function pick(event){
    const rect=canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(2*(event.clientX-rect.left)/rect.width-1,1-2*(event.clientY-rect.top)/rect.height),camera);
  }
  function hit(){
    if(!display.root.parent||!display.root.visible)return null;
    const hits=[];
    for(const m of [display.top,display.back,display.rim,display.oxide,display.steel])Mesh.prototype.raycast.call(m,ray,hits);
    const h=hits.sort((a,b)=>a.distance-b.distance)[0];if(!h||h.object===display.oxide||h.object===display.steel)return null;
    const c=sheet.cells[(h.object===display.rim?display.rimIds:display.faceIds)[h.faceIndex]];
    if(!c)return null;
    if(sheet.canGrab(c))return {id:c.id,point:h.point};
    // Give the thin physical lip a little purchase from the upper face.
    if(c.bonded)return null;
    const x=h.uv.x*2.06-1.03,z=h.uv.y*1.52-.76;
    const i=sheet.nearestLip(x,z);
    return i>=0&&Math.hypot(sheet.cells[i].c.x-x,sheet.cells[i].c.z-z)<.066?{id:i,point:h.point}:null;
  }
  const oldCursor=canvas.style.cursor;
  const consume=e=>{e.preventDefault();e.stopImmediatePropagation();};
  function finishPointer(){
    const g=gesture;gesture=null;canvas.style.cursor=oldCursor;
    if(g&&canvas.hasPointerCapture(g.id))canvas.releasePointerCapture(g.id);
  }
  function down(e){
    if(gesture||e.button!==0||e.isPrimary===false||e.shiftKey||e.ctrlKey||e.metaKey||e.altKey||e.target!==canvas)return;
    pick(e);const h=hit();if(!h||!grab(h.id))return;
    const normal=camera.getWorldDirection(new Vector3());
    gesture={id:e.pointerId,plane:new Plane().setFromNormalAndCoplanarPoint(normal,h.point),origin:display.root.worldToLocal(h.point.clone())};
    canvas.setPointerCapture(e.pointerId);canvas.style.cursor='grabbing';consume(e);
  }
  function move(e){
    if(!gesture){
      if(e.target===canvas&&!e.buttons){pick(e);canvas.style.cursor=hit()?'grab':oldCursor;}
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
    if(!gesture||gesture.id!==e.pointerId)return;
    if(e.type==='pointerup')move(e);
    consume(e);finishPointer();release();
  }
  function locate({x=0,z=.55}={}){
    const i=sheet.nearestLip(x,z);if(i<0)return null;
    const c=sheet.cells[i],p=c.p.reduce((v,q)=>v.add(q),new Vector3()).multiplyScalar(1/3);
    display.root.localToWorld(p).project(camera);
    return {id:i,ndc:[p.x,p.y],material:[c.c.x,c.c.z]};
  }
  return {read,snapshotInputs,operations:{grab,pull,release,reset,locate},mount({root,document}){
    status=document.createElement('p');status.textContent=hint;status.setAttribute('role','status');
    const button=document.createElement('button');button.type='button';button.textContent='Fresh specimen';
    button.onclick=()=>{try{reset();}catch(error){status.textContent=error.message;}};
    root.append(status,button);
    for(const [event,fn] of Object.entries({pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,lostpointercapture:up})){
      document.addEventListener(event,fn,{capture:true,signal:abort.signal});
    }
  },async dispose(){abort.abort();finishPointer();await session.dispose();}};
}};
