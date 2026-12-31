import {savedVector,validateRegionInputs} from '../earth-gpu/region-solver.mjs';
import {CHILDREN_PER_PACKET} from '../earth-gpu/local-refinement.mjs';

// Typed solver buffers and the optional packed integral form one atomic save.
// Keep the specimen local to this Workbench origin, outside shareable setup URLs.
export const EARTH_SCHEMA='kaminos.grist-bench.v1';
export const PHYSICS_SCHEMA='kaminos.grist-regions.v1';

export function mountEarthPanel(document,stopEvents=true){
 const css=document.createElement('style');
 css.textContent=`
  body.grist-region-study{grid-template-columns:0 minmax(0,1fr) 316px!important}
  body.grist-region-study #experiment-instruments{display:none!important}
  .grist-region-tools{position:absolute;bottom:85px;left:18px;z-index:40;color:#eee;background:#24271fdc;padding:9px 12px;border-radius:9px;font:13px system-ui;max-width:600px}
  .grist-region-tools button{margin-right:12px;padding:5px 9px}
  .grist-region-tools input{width:64px;margin:0 8px}
  .grist-region-tools p{margin:7px 0 0;line-height:1.35}
  .grist-bench{box-sizing:border-box;bottom:96px;left:14px;width:fit-content;max-width:min(560px,calc(100% - 28px));display:flex;flex-wrap:wrap;align-items:center;gap:6px;background:#20241ff2;box-shadow:0 2px 8px #0003;font-size:12px}
  .grist-bench button,.grist-bench input{font:inherit;color:#fff;background:#40463d;border:1px solid #646e61;border-radius:5px;margin:0;padding:4px 7px}
  .grist-bench button:enabled{cursor:pointer}
  .grist-bench button:enabled:hover{background:#596252}
  .grist-bench button:disabled{color:#b7bcb4;background:#30352f}
  .grist-bench input{width:55px;padding:2px 4px;color:#fff}
  .grist-bench label{white-space:nowrap}
  .grist-bench .mixture{display:flex;flex-wrap:wrap;gap:5px 12px;flex-basis:100%}
  .grist-bench p{flex-basis:100%;margin:0;color:#e8e1cd}
 `;
 const ui=document.createElement('div');
 ui.className='grist-region-tools';
 document.head.append(css);
 document.body.classList.add('grist-region-study');
 if(stopEvents)for(const type of ['pointerdown','click'])ui.addEventListener(type,event=>event.stopPropagation());
 document.getElementById('viewport').append(ui);
 return {ui,dispose(){
  ui.remove();css.remove();document.body.classList.remove('grist-region-study');
 }};
}

export function earthBench(key='grist-mixing'){
 async function transact(mode,action){
  const db=await new Promise((resolve,reject)=>{
   const request=indexedDB.open('kaminos-grist',1);
   request.onupgradeneeded=()=>request.result.createObjectStore('specimens');
   request.onsuccess=()=>resolve(request.result);
   request.onerror=()=>reject(request.error??Error('Could not open Earth storage'));
  });
  try{
   return await new Promise((resolve,reject)=>{
    const tx=db.transaction('specimens',mode);
    tx.onabort=()=>reject(tx.error??Error('Earth save interrupted'));
    const request=action(tx.objectStore('specimens'));
    tx.oncomplete=()=>resolve(request.result);
   });
  }finally{db.close();}
 }
 return {
  read:()=>transact('readonly',store=>store.get(key)),
  // Claim an empty slot atomically when leaving a fresh comparison. Reading
  // first would let a save in another tab slip between the check and the put.
  write:async(value,{replace=true}={})=>{
   try{return await transact('readwrite',store=>replace?store.put(value,key):store.add(value,key));}
   catch(error){
    if(!replace&&error?.name==='ConstraintError')throw Error('Earth already has a save. Use Save & leave to replace it, or leave without saving.');
    throw error;
   }
  },
 };
}

// Automatic settling and camera changes are part of viewing an example.
// Remember a gizmo stroke even when it ends back at its starting position.
export function earthVisit({objects,restored=false,save}){
 let ownsSlot=restored,edited=false;
 const initial=Object.values(objects).flatMap(object=>
  [object.position,object.quaternion,object.scale].map(value=>[value,value.clone()]));
 function observe(){
  if(!ownsSlot&&!edited)edited=initial.some(([live,start])=>!live.equals(start));
 }
 return {
  observe,
  edit(){edited=true;},
  async leave(choice){
   if(choice==='discard')return;
   observe();
   const replace=ownsSlot||choice==='save';
   if(!replace&&!edited)return;
   const result=await save(replace);
   ownsSlot=true;
   return result;
  },
 };
}

// Workbench setView accepts partial edits. An exact return needs the whole view.
function checkView(view,name){
 const vector=v=>savedVector(v,3);
 if(view?.schema!=='kaminos.workbench-scene-view.v0'||![view.position,view.target,view.up].every(vector)||
    Math.hypot(...view.up)===0||view.position.every((x,i)=>x===view.target[i])||
    ![view.fov,view.zoom,view.near,view.far].every(Number.isFinite)||
    view.fov<=0||view.fov>=180||view.zoom<=0||view.near<=0||view.far<=view.near)
  throw Error('Incomplete or invalid '+name+' camera');
}

export function checkSavedEarth(saved){
 if(saved?.schema!==EARTH_SCHEMA)throw Error('Unsupported Earth specimen format');
 if(!Number.isSafeInteger(saved.step)||saved.step<0)throw Error('Incomplete Earth specimen');
 checkView(saved.view,'Earth');
 const frozen=saved.inspection;
 if(frozen){
  const {source,scale}=frozen;
  if(source?.schema!=='kaminos.grist-worked-integral.v1'||source.config?.step!==saved.step||
     !(source.config.triangles>0&&source.packed?.triangleCount===source.config.triangles)||
     !(scale>0&&scale<=1&&Number.isFinite(scale)))
   throw Error('The frozen integral does not match this Earth specimen');
 }
}

// Cached offsets feed both the packet display (float32) and the local solve.
// Check every child, including groups that need no further relaxation.
function checkFineGrains(groups){
 const finiteFloat=x=>Number.isFinite(x)&&Number.isFinite(Math.fround(x));
 for(const group of groups){
  if(!Number.isSafeInteger(group?.body)||group.body<0||!Array.isArray(group.children)||
     group.children.length!==CHILDREN_PER_PACKET)throw Error('Invalid saved fine grain group');
  for(const child of group.children){
   if(!savedVector(child?.local,3)||!child.local.every(finiteFloat)||
      !finiteFloat(child.radius)||child.radius<=0||!finiteFloat(child.mass)||child.mass<=0||
      !Number.isSafeInteger(child.id))throw Error('Invalid saved fine grain in parent '+group.body);
  }
 }
}

export function checkContinuation(saved){
 if(saved.physics?.schema!==PHYSICS_SCHEMA||saved.physics.physicalSteps!==saved.step||
    saved.inputs?.worked!==true||!saved.objects||!Array.isArray(saved.fine?.groups)||
    !Array.isArray(saved.fine.unfinished))throw Error('No compatible solver checkpoint for this step');
 validateRegionInputs(saved.inputs,saved.physics);
 checkFineGrains(saved.fine.groups);
 for(const pose of [saved.autoPose,saved.autoPosition]){
  if(pose!=null&&(!savedVector(pose.position,3)||!Number.isFinite(pose.radius)||pose.radius<=0))
   throw Error('Invalid saved refinement tool pose');
 }
 if(saved.inspection)checkView(saved.inspection.shapingView,'shaping');
}
