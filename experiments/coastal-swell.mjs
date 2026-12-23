import {Vector3,Matrix4} from '../lib/three.webgpu.js';

const wrap=a=>((a%360)+360)%360;
const degrees=180/Math.PI;

// Project a radial line in the actual rock's XZ plane. A pointer ray
// intersected with that plane recovers the source direction even with skew,
// negative scale or a translated parent. The arrow travels toward the center.
export function swellProjection(root,camera,{width,height},halfWidth=2) {
 root.updateWorldMatrix(true,false);
 camera.updateWorldMatrix(true,false);
 const matrix=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(root.matrixWorld);
 const inverse=matrix.clone().invert();
 const level=1.1;
 function project(x,z){
  const p=new Vector3(x,level,z).applyMatrix4(matrix);
  return {x:(p.x+1)*width/2,y:(1-p.y)*height/2,z:p.z};
 }
 const center=project(0,0);
 function angle({x,y}){
  if(Math.hypot(x-center.x,y-center.y)<2)return null;
  const near=new Vector3(2*x/width-1,1-2*y/height,-1).applyMatrix4(inverse);
  const direction=new Vector3(2*x/width-1,1-2*y/height,1).applyMatrix4(inverse).sub(near);
  if(Math.abs(direction.y)<1e-10)return null;
  const t=(level-near.y)/direction.y;
  if(t<0||t>1)return null;
  const point=near.addScaledVector(direction,t);
  return wrap(Math.atan2(point.z,point.x)*degrees);
 }
 function tail(bearing){
  const x=Math.cos(bearing/degrees),z=Math.sin(bearing/degrees);
  const radius=halfWidth/Math.max(Math.abs(x),Math.abs(z));
  const edge=project(x*radius,z*radius);
  const dx=edge.x-center.x,dy=edge.y-center.y,length=Math.hypot(dx,dy);
  // Extend the projected line offshore while leaving a reachable grip.
  const limit=(d,c,max)=>d>0?(max-c)/d:d<0?-c/d:Infinity;
  const scale=Math.min(1+62/length,limit(dx,center.x-25,width-50),limit(dy,center.y-38,height-98));
  if(!(scale>0))return null;
  const p={x:center.x+dx*scale,y:center.y+dy*scale};
  if(p.x<25-1e-6||p.x>width-25+1e-6||p.y<38-1e-6||p.y>height-60+1e-6)return null;
  const recovered=angle(p);
  if(recovered===null||!(Math.abs(wrap(recovered-bearing+180)-180)<1e-5))return null;
  return p;
 }
 return {center,tail,angle};
}

// Only the newest unsubmitted preview matters. The final change and any
// cancellation wait for the current bake, then join the native history.
export function swellEdits({id,edits,read,write}){
 const target='@coastal-swell:'+id,label='Change swell direction';
 let wanted=null,running=null,held=false,ending=null,failed=null;
 function schedule({bearing}){
  wanted=bearing;
  if(!running){
   running=Promise.resolve().then(async()=>{
    try{
     while(wanted!==null){
      const next=wanted;wanted=null;
      if(next!==read())await write(next);
     }
    }finally{running=null;}
   });
   // Native preview is synchronous and does not await an async writer.
   running.catch(e=>{failed=e;});
  }
  return running;
 }
 edits.register(target,{read:()=>({bearing:read()}),write:schedule,check:({bearing})=>{
  if(!Number.isFinite(bearing))throw Error('Swell from must be a finite angle');
  return {bearing};
 }});
 function begin(){
  if(ending||held)throw Error('Finish the current swell edit first');
  failed=null;edits.begin(target,label);held=true;
 }
 function preview(bearing){
  if(held&&edits.state().active?.id===target)edits.preview({bearing});
 }
 function finish(accept){
  if(!held)return ending??Promise.resolve();
  held=false;
  ending=(async()=>{
   try{
    await running;
    if(failed)throw failed;
    if(accept&&edits.state().active?.id===target)edits.commit();
   }finally{
    if(edits.state().active?.id===target){edits.cancel();await running;}
   }
  })().finally(()=>{ending=null;});
  return ending;
 }
 const applying=new Set();
 async function apply(bearing){
  const pending=edits.applySettled(target,{bearing},label);
  applying.add(pending);
  try{return await pending;}finally{applying.delete(pending);}
 }
 return {begin,preview,finish,apply,
  async dispose(){
   try{
    await Promise.allSettled([...applying,finish(false)]);
    await edits.waitForReplay();
   }
   finally{edits.discard(row=>row.id===target,{preserveUnrelatedActive:true});edits.unregister(target);}
  }};
}

export function mountSwellHandle({document,root,camera,canvas,session,halfWidth,edit,read,visible,report}){
 const viewport=canvas.parentElement,overlay=document.createElement('div');
 overlay.className='coastal-swell';overlay.hidden=true;
 overlay.innerHTML=`<span class="swell-arrow"></span><button type="button" aria-label="Swell from" title="Drag where the swell comes from · Shift fine · Esc cancel"><span></span></button><output></output>`;
 const grip=overlay.querySelector('button'),arrow=overlay.querySelector('.swell-arrow'),label=overlay.querySelector('output');
 viewport.append(overlay);
 let drag=null,selected=false,last='';
 const abort=new AbortController(),options={signal:abort.signal};
 function projection(){
  return swellProjection(root,camera,canvas.getBoundingClientRect(),halfWidth);
 }
 function sync(){
  if(!selected||!root.parent||!visible()){overlay.hidden=true;return;}
  const {tail,center}=projection(),bearing=drag?.bearing??read(),p=tail(bearing);
  if(!p){overlay.hidden=true;return;}
  const dx=center.x-p.x,dy=center.y-p.y;
  if(!Number.isFinite(dx+dy)||Math.abs(center.z)>1||Math.hypot(dx,dy)<48){overlay.hidden=true;return;}
  overlay.hidden=false;
  const rect=canvas.getBoundingClientRect(),base=viewport.getBoundingClientRect();
  const x=rect.left-base.left+p.x,y=rect.top-base.top+p.y;
  const rotation=Math.atan2(dy,dx),text='Swell from '+Number(bearing.toFixed(1))+'°';
  const token=[x,y,rotation,text,rect.width].join('/');
  if(token===last)return;last=token;
  overlay.style.transform='translate('+x+'px,'+y+'px)';
  arrow.style.transform='rotate('+rotation+'rad)';
  label.style.left=Math.min(Math.max(0,p.x-61),rect.width-122)-p.x+'px';
  label.style.top=dy>0&&p.y>50?'-47px':'22px';
  label.textContent=text;
 }
 function angle(e){
  const rect=canvas.getBoundingClientRect();
  return projection().angle({x:e.clientX-rect.left,y:e.clientY-rect.top});
 }
 function move(e){
  if(!drag||drag.id!==e.pointerId)return;
  e.stopPropagation();e.preventDefault();
  const a=angle(e);if(a===null)return;
  const delta=wrap(a-drag.angle+180)-180;
  drag.angle=a;
  if(Math.abs(delta)<1e-8)return;
  drag.bearing=wrap(drag.bearing+delta*(e.shiftKey?.1:1));
  edit.preview(drag.bearing);sync();
 }
 function end(accept){
  if(!drag)return;
  const {id}=drag;drag=null;overlay.classList.remove('dragging');
  if(grip.hasPointerCapture(id))grip.releasePointerCapture(id);
  edit.finish(accept).catch(report).finally(sync);
 }
 // Pointer capture also targets the synthesized click here. Letting it reach
 // the scene picker can clear the selection while the last bake is pending.
 for(const type of ['click','dblclick'])grip.addEventListener(type,e=>e.stopPropagation(),options);
 grip.addEventListener('pointerdown',e=>{
  if(drag||e.button!==0||e.isPrimary===false)return;
  e.preventDefault();e.stopPropagation();
  const a=angle(e);if(a===null)return;
  try{edit.begin();drag={id:e.pointerId,angle:a,bearing:read()};grip.setPointerCapture(e.pointerId);overlay.classList.add('dragging');}
  catch(error){end(false);report(error);}
 },options);
 grip.addEventListener('pointermove',move,options);
 grip.addEventListener('pointerup',e=>{if(drag?.id===e.pointerId){move(e);end(true);}},options);
 for(const type of ['pointercancel','lostpointercapture'])grip.addEventListener(type,e=>{if(drag?.id===e.pointerId)end(false);},options);
 document.defaultView.addEventListener('blur',()=>end(false),options);
 document.defaultView.addEventListener('keydown',e=>{
  if(drag&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();end(false);}
 },{...options,capture:true});
 grip.addEventListener('keydown',e=>{
  if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
  e.preventDefault();e.stopPropagation();
  edit.apply(wrap(read()+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?.1:1))).catch(report);
 },options);
 const stop=session.onFrame(sync);
 return {sync,select(value){selected=value;if(!value)end(false);sync();},
  dispose(){end(false);stop();abort.abort();overlay.remove();}};
}
