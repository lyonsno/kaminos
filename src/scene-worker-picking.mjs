import {pointerHitsBoxOutline} from './scene-selection.mjs';
import {prepareNavigationGeometry} from './scene-navigation.mjs';
import {visibleSceneIntersections} from './scene-visible-picking.mjs';
import {presentedSurface} from './scene-presented-surface.mjs';
import {applySceneWorkerCameraSnapshot} from './scene-worker-view.mjs';

// Capture the visible roots of a completed draw. Camera-only frames reuse the
// same records. Geometry and all writable scene state stay in the worker.
export function drawnPickObjects(ordinary,previous){
 const {objects,selection}=ordinary.workingScene;
 const selected=new Set(selection.ids);
 let index=0,next;
 for(const {id,object} of objects){
  if(!object.visible||(ordinary.editorDisplay?.hiddenIds?.length!==0&&!ordinary.visible(id)))continue;
  const prior=previous?.[index],pinned=selected.has(id),world=object.matrixWorld.elements;
  if(prior?.id===id&&prior.pinned===pinned&&world.every((v,i)=>v===prior.world[i]))next?.push(prior);
  else{
   next??=previous?.slice(0,index)??[];
   next.push({id,pinned,world:world.slice()});
  }
  index++;
 }
 return next??(previous?.length===index?previous:previous?.slice(0,index)??[]);
}

// Three's synchronous raycasts read matrixWorld. Borrow the drawn placement
// for the query only, including display proxies and descendants. Never edit
// authored transforms, notify observers or yield while a matrix is borrowed.
function intersectDrawn({THREE,roots,recordFor,drawn,intersect}){
 if(!drawn)return intersect();
 const saved=new Map();
 try{
  for(const root of roots){
   const row=recordFor(root);
   if(!row)continue;
   const current=saved.get(row.object)??row.object.matrixWorld,world=drawn.get(row.id).world;
   if(current.elements.every((v,i)=>v===world[i]))continue;
   if(!current.determinant())throw Error('Cannot resolve the drawn position of '+row.id);
   const offset=new THREE.Matrix4().fromArray(world).multiply(current.clone().invert());
   root.traverse(node=>{
    if(saved.has(node))return;
    saved.set(node,node.matrixWorld);
    node.matrixWorld=node.matrixWorld.clone().premultiply(offset);
   });
  }
  return intersect();
 }finally{for(const [node,matrix] of saved)node.matrixWorld=matrix;}
}

// The actual registered roots stay in the worker. This synchronous query can
// run inside its existing Kit foreground boundary without waiting on a model.
export function pickSceneWorkerObject({THREE,ordinary,input,domainGuide=()=>null}){
 const {ndc,viewport,camera:cameraSnapshot}=input??{};
 if(!ndc||![ndc.x,ndc.y].every(value=>Number.isFinite(value)&&Math.abs(value)<=1)
  ||!viewport||![viewport.width,viewport.height].every(value=>Number.isFinite(value)&&value>0))throw Error('Picking requires finite canvas coordinates and a positive CSS extent');
 // A document can finish loading ahead of a queued click and reuse its IDs.
 if(input.pickScene&&input.pickScene.generation!==ordinary.workingScene.generation)throw Error('The clicked scene was replaced');
 const camera=ordinary.camera.clone();applySceneWorkerCameraSnapshot(camera,cameraSnapshot);
 const drawn=input.pickScene&&new Map(input.pickScene.objects.map(row=>[row.id,row]));
 const rows=ordinary.workingScene.objects.filter(row=>(!drawn||drawn.has(row.id))&&ordinary.visible(row.id)&&row.object.visible);
 if(drawn&&rows.length!==drawn.size)throw Error('The drawn scene contains objects that are no longer available');
 const pinnedObjects=new Set(drawn?input.pickScene.objects.filter(row=>row.pinned).map(row=>row.id):ordinary.workingScene.selection.ids);
 const roots=rows.map(row=>row.object),lods=ordinary.beautyLods;
 const queryRoots=lods?lods.interactiveRoots(roots,{matchDisplay:true,pinnedObjects}):roots;
 const checked=new Set();
 function check(root){if(!root.visible||checked.has(root))return;checked.add(root);
  // Presented fracture surfaces can submit GPU work and await a readback.
  // Refuse before invoking them; that owner is not mounted in this entry.
  if(presentedSurface(root))throw Error('Asynchronous presented-surface picking is not mounted in this worker entry');
  for(const child of root.children)check(child);
 }
 for(const root of [...roots,...queryRoots]){root.updateWorldMatrix(true,true);check(root);}
 // Use ordinary mesh raycasts until the index is installed. Reuse any
 // pending build and check for changed geometry or newly displayed LODs.
 for(const root of queryRoots)if(!(lods?.interactiveOwner(root)??root).userData?.kaminosVertexWarp)void prepareNavigationGeometry(root);
 const raycaster=new THREE.Raycaster();raycaster.setFromCamera(new THREE.Vector2(ndc.x,ndc.y),camera);
 const byRoot=new Map(rows.map(row=>[row.object,row]));
 function recordFor(node){
  for(let owner=lods?.interactiveOwner(node)??node;owner;owner=owner.parent)if(byRoot.has(owner))return byRoot.get(owner);
 }
 const hits=intersectDrawn({THREE,roots:queryRoots,recordFor,drawn,
  intersect:()=>visibleSceneIntersections({raycaster,roots:queryRoots,camera,viewport})});
 const records=hits.map(hit=>recordFor(hit.object)).filter(Boolean);
 const object=records.find(row=>['flame-emitter','local-liquid-emitter'].includes(row.type))??records[0];
 if(object)return object.id;
 const guide=drawn?input.pickScene.domainGuide:domainGuide();
 if(!guide?.visible)return null;
 const box=new THREE.Box3(new THREE.Vector3(...guide.min),new THREE.Vector3(...guide.max));
 const pointer={x:(ndc.x+1)*viewport.width/2,y:(1-ndc.y)*viewport.height/2};
 return pointerHitsBoxOutline(box,camera,pointer,{...viewport,left:0,top:0},Math.max(6,guide.width/2))?guide.id:null;
}
