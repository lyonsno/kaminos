import * as T from '../../lib/three.core.js';

// Paths address constituents within a rigid body's retained local geometry.
// Only matrices change during a drag; mesh buffers and body identity stay put.
export function partAt(object,path){let part=object;for(const i of path){if(!Number.isInteger(i)||i<0||!part?.children?.[i])throw Error('Shape no longer exists');part=part.children[i];}if(!path.length||!part?.isMesh)throw Error('Choose a body shape');return part;}
export function partPath(body,mesh){const path=[];for(let o=mesh;o!==body;o=o.parent){if(!o?.parent)throw Error('Shape does not belong to this body');path.unshift(o.parent.children.indexOf(o));}return path;}
export function transformPartPacket(packet,bodyId,path,matrix){
 const body=packet.bodies.find(b=>b.id===bodyId);if(!body)throw Error('Shape body is unavailable');
 function copy(node,depth){if(depth===path.length){if(!node?.geometry)throw Error('Choose a body shape');return {...node,matrix:[...matrix]};}const i=path[depth];if(!Number.isInteger(i)||i<0||!node.children?.[i])throw Error('Shape no longer exists');const children=[...node.children];children[i]=copy(children[i],depth+1);return {...node,children};}
 const next={...body,object:{...body.object,object:copy(body.object.object,0)}};
 return {schema:packet.schema,bodies:packet.bodies.map(b=>b===body?next:b)};
}
export function createShapeEditor({root,view,history,edits,snapshot,getGeometryRef,restoreGeometry,adopt,changed,proxy}){
let selected=null,visible=false;const bounds=new T.BoxHelper(undefined,0xffd385);bounds.visible=false;bounds.userData.kaminosEditorOnly=true;bounds.userData.mechanismOverlay=true;bounds.userData.bodyShapeBounds=true;bounds.material.depthTest=false;bounds.renderOrder=1001;bounds.raycast=()=>{};proxy.parent.add(bounds);
 function refresh(show=visible){visible=show;bounds.visible=false;if(!show||!selected)return;try{bounds.object=object(selected);bounds.update();bounds.visible=true;}catch{}}
 const object=part=>partAt(view.bodyObject(part.body),part.path);
 function choices(){const out=[];for(const body of view.bodyManifest().bodies){const parent=view.bodyObject(body.id);for(const mesh of view.bodyMeshes(body.id))out.push({body:body.id,path:partPath(parent,mesh),name:mesh.name||'Shape'});}return out;}
 function read(part=selected){if(!part)throw Error('Select a body shape');const mesh=object(part);mesh.updateWorldMatrix(true,false);const p=new T.Vector3(),q=new T.Quaternion(),s=new T.Vector3();mesh.matrixWorld.decompose(p,q,s);const e=new T.Euler().setFromQuaternion(q);return {...snapshot(),geometryRef:getGeometryRef(part.body),part:structuredClone(part),position:p.toArray(),rotation:[e.x,e.y,e.z],scale:s.toArray()};}
 const targetId=history.register('shape',{read,readForReplay:v=>read(v.part),check(v){if(!v.part||!['position','rotation','scale'].every(k=>v[k]?.length===3&&v[k].every(Number.isFinite))||v.scale.some(v=>Math.abs(v)<1e-8))throw Error('Finite nonzero shape transform required');history.geometry(v.geometryRef);return structuredClone(v);},write(v,context){
  selected=structuredClone(v.part);
  if(context?.operation!=='preview'){restoreGeometry(v.geometryRef);refresh();changed();return;}
  const mesh=object(selected);mesh.parent.updateWorldMatrix(true,false);
  const world=new T.Matrix4().compose(new T.Vector3(...v.position),new T.Quaternion().setFromEuler(new T.Euler(...v.rotation)),new T.Vector3(...v.scale));
  const local=mesh.parent.matrixWorld.clone().invert().multiply(world);
  // A nonuniformly scaled, rotated ancestor may demand shear. Refuse it rather
  // than silently serializing a different transform from the one on screen.
  const p=new T.Vector3(),q=new T.Quaternion(),s=new T.Vector3();local.decompose(p,q,s);const rigid=new T.Matrix4().compose(p,q,s);if(local.elements.some((x,i)=>Math.abs(x-rigid.elements[i])>1e-6))throw Error('This shape transform would require shear; use local axes or uniform parent scale');
  const ref=history.rememberPartTransform(v.geometryRef,selected.body,selected.path,rigid.toArray());
  mesh.position.copy(p);mesh.quaternion.copy(q);mesh.scale.copy(s);mesh.updateMatrix();mesh.updateWorldMatrix(false,false);view.retainBody(selected.body);adopt(ref);refresh();changed();
 }});
 return {refresh,dispose(){bounds.removeFromParent();bounds.geometry.dispose();bounds.material.dispose();},choices,edit(operation){if(!selected)throw Error('Select a body shape');const part=selected,packet=history.geometry(getGeometryRef(part.body)),body=packet.bodies.find(b=>b.id===part.body),item=structuredClone(body);let parent=item.object.object;for(const i of part.path.slice(0,-1))parent=parent.children[i];const i=part.path.at(-1);if(!parent.children?.[i])throw Error('Shape no longer exists');let nextPart=null;
  if(operation==='duplicate'){const copy=structuredClone(parent.children[i]);const renew=o=>{o.uuid=T.MathUtils.generateUUID();o.children?.forEach(renew);};renew(copy);copy.name=(copy.name||'Shape')+' copy';parent.children.push(copy);nextPart={...part,path:[...part.path.slice(0,-1),parent.children.length-1],name:copy.name};}
  else {parent.children.splice(i,1);let meshes=0;const count=o=>{if(o.geometry)meshes++;o.children?.forEach(count);};count(item.object.object);if(!meshes)throw Error('Keep at least one shape in this body');}
  return {packet:{schema:packet.schema,bodies:packet.bodies.map(b=>b===body?item:b)},part:nextPart};
 },select(part){object(part);selected=structuredClone(part);refresh();},pick(mesh){const body=view.bodySelection(mesh).id;selected={body,path:partPath(view.bodyObject(body),mesh),name:mesh.name||'Shape'};refresh();},clear(){selected=null;refresh();},state(){try{return selected?read():null;}catch{return null;}},target(){if(!selected)return null;let value;try{value=read();}catch{return null;}// During a gesture, TransformControls owns the proxy until preview consumes it.
  if(edits.state().active?.id!==targetId){
   proxy.position.fromArray(value.position);
   proxy.quaternion.setFromEuler(new T.Euler(...value.rotation));
   proxy.scale.fromArray(value.scale);
   proxy.updateMatrixWorld(true);
  }
  return {id:targetId,type:'body-shape',label:value.part.name||'Body shape',object:proxy,read,frameObjects:[object(selected)],localOrientation:value.rotation};}};
}
