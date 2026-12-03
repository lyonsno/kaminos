import * as T from './lib/three.core.js';
import {westAt,westSpan} from './stockroom-place-state.mjs';

export function installSpanGestures({view,author,canvas,point,project,redraw,sync,emit,tool,blocked,win,listen,error}){
 const ribbon=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({color:0x38c9aa,side:T.DoubleSide,depthWrite:false}));
 ribbon.name='Participating dock run';ribbon.userData.kaminosEditorHelper=true;ribbon.frustumCulled=false;ribbon.renderOrder=12;
 ribbon.visible=false;view.root.add(ribbon);
 let hover=null,drag=null,frame=null,pending=null,spent=false;
 const enabled=()=>['spanShort','spanLong'].includes(tool());
 const take=e=>{e.preventDefault();e.stopImmediatePropagation();};
 const at=e=>({clientX:e.clientX,clientY:e.clientY});
 const onScreen=(x,y,z)=>project(view.root.localToWorld(new T.Vector3(x,y,z)).toArray());
 const dock=m=>m.regions.find(r=>r.id==='dock'&&r.west);
 function draw(){
  const s=drag??hover;
  const prior=ribbon.visible;ribbon.visible=!!s&&enabled();
  if(!ribbon.visible){if(prior)redraw();return;}
  const m=author.model(),r=dock(m),[lo,,hi]=s.range;
  const zs=[lo,...r.west.map(([t])=>r.center[1]+t*r.half[1]).filter(z=>z>lo&&z<hi),hi],points=[];
  for(let i=1;i<zs.length;i++){
   const a=zs[i-1],b=zs[i],x=westAt(r,a),u=westAt(r,b),w=.032,y=m.height+.018;
   points.push(x-w,y,a,x+w,y,a,u-w,y,b,u-w,y,b,x+w,y,a,u+w,y,b);
  }
  let attr=ribbon.geometry.getAttribute('position');
  if(!attr||attr.array.length<points.length){
   ribbon.geometry.dispose();ribbon.geometry=new T.BufferGeometry();
   attr=new T.BufferAttribute(new Float32Array(18*2**Math.ceil(Math.log2(points.length/18))),3).setUsage(T.DynamicDrawUsage);
   ribbon.geometry.setAttribute('position',attr);
  }
  attr.array.set(points);attr.needsUpdate=true;ribbon.geometry.setDrawRange(0,points.length/3);
  ribbon.material.color.setHex(author.read().spanStop?0xe2a150:0x38c9aa);
  canvas.style.cursor=drag?'grabbing':'grab';redraw();
 }
 function candidate(e){
  if(blocked())return null;
  for(let n=view.root;n;n=n.parent)if(!n.visible)return null;
  const p=point(e),m=author.model(),r=dock(m);
  if(!r||!p||m.realization!=='deck')return null;
  const z=p[1],reach=tool()==='spanShort'?.32:.86;
  const range=westSpan(r,z,reach,{bounded:true});
  if(z-range[0]<1e-5||range[2]-z<1e-5)return null;
  const a=onScreen(westAt(r,z),m.height,z),b=onScreen(westAt(r,z)+.2,m.height,z);
  if(Math.hypot(a.x-e.clientX,a.y-e.clientY)>22)return null;
  const dx=(b.x-a.x)/.2,dy=(b.y-a.y)/.2,length=dx*dx+dy*dy;
  return length>=1?{z,reach,range,dx,dy,length}:null;
 }
 function apply(p){
  if(!drag)return;
  const x=p.clientX-drag.at.clientX,y=p.clientY-drag.at.clientY;
  if(!drag.travel&&Math.hypot(x,y)<3)return;
  drag.travel=true;const value=(x*drag.dx+y*drag.dy)/drag.length;
  if(value===drag.last)return;
  author.preview(value);drag.last=value;sync();
  error.textContent=author.read().spanStop?'Hatch rim':'';
 }
 function flush(){
  if(frame!==null)win.cancelAnimationFrame(frame);frame=null;
  const p=pending;pending=null;if(p)apply(p);
 }
 function finish(cancel,e){
  if(!drag)return false;
  const id=drag.pointerId;
  if(cancel){pending=null;flush();author.cancel();}
  else{flush();if(e)apply(e);author.commit();}
  drag=null;hover=null;error.textContent='';
  if(canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
  sync();if(e&&!cancel)hover=candidate(e);draw();
  emit(cancel?'cancelSpan':'commitSpan');return true;
 }
 listen(win,'pointerdown',e=>{if(e.button===0&&!drag)spent=false;},true);
 listen(win,'click',e=>{if(spent&&e.detail>0&&e.target===canvas){spent=false;take(e);}},true);
 for(const type of ['pointercancel','lostpointercapture'])listen(canvas,type,e=>{if(drag?.pointerId===e.pointerId)finish(true);});
 listen(win,'blur',()=>{finish(true);hover=null;draw();});
 listen(canvas,'pointerleave',()=>{if(!drag&&hover){hover=null;draw();if(enabled())canvas.style.cursor='default';}});
 return {enabled,busy:()=>!!drag,draw,
  clear(){hover=null;draw();},
  cancel:()=>finish(true),
  down(e){
   if(!enabled()||e.button!==0||e.shiftKey||e.metaKey||e.ctrlKey||e.altKey||drag)return false;
   const s=candidate(e);if(!s)return false;
   const spec={kind:'span',id:'dock',z:s.z,reach:s.reach};
   author.begin(spec);
   canvas.setPointerCapture(e.pointerId);spent=true;drag={...s,at:at(e),pointerId:e.pointerId,last:0};
   sync();emit('beginSpan',spec);take(e);return true;
  },
  motion(e){
   if(!enabled())return false;
   if(drag&&drag.pointerId===e.pointerId){
    pending=at(e);if(frame===null)frame=win.requestAnimationFrame(()=>{frame=null;flush();});take(e);
   }else if(e.target===canvas){hover=e.buttons?null:candidate(e);draw();if(!hover&&!drag)canvas.style.cursor='default';}
   return true;
  },
  up(e){if(drag?.pointerId===e.pointerId&&e.button===0){take(e);finish(false,e);}},
  read(){const s=drag??hover;return s&&enabled()?{range:s.range,z:s.z,reach:s.reach,held:!!drag}:null;},
  dispose(){finish(true);ribbon.removeFromParent();ribbon.geometry.dispose();ribbon.material.dispose();},
 };
}
