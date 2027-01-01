import {
  Box3, BoxGeometry, CylinderGeometry, Euler, Group, Matrix4, Mesh, MeshStandardMaterial, Quaternion, Vector3,
} from '../lib/three.core.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';
import {disposeOwnedSceneTree} from '../src/workbench-scene-host.mjs';
import {receivingSurface} from './flumpf-kiln-fixture.mjs';
import {fillCrossedBeds} from './flumpf-crossed-bed.mjs';

const library=[
  ['elbow','Open pipe elbow','b147356dd012e99d8570792932e2933a56588aaebb6580ecea32a14e3e5d2725'],
  ['timber','Weathered timber','bae07cafc5778b437bf5897a6c9ce583698655165e4954d081f3238b58fe56d6'],
  ['bear','Bear figurine · flank','stunt-doubles/bear-trellis2-webgpu-r512-lod5k-remesh-tex512-86f8d2a6'],
  ['trough','Steel trough','8d353c0425f30a0a4763b5ee1245391c7111b9bfd1afe2c0fbabf69bc1aa7ffb'],
];
const origin=new Vector3(), tilt=new Quaternion(), angles=new Euler(0,0,0,'YXZ');
const identityPose={pitch:0,roll:0,scale:[1,1,1],yaw:0};
const park=(index)=>[(index-2.5)*.43,.012,-.78];

// The crossing is a reproducible starting setup. Subsequent framing and
// lighting operations leave the worked bed and the selected shoe intact.
export function inspectShoes(scene,session,base){
  const point=(x,y,z)=>[x,base+y,z];
  const bank=point(.64,.05,0);
  const frames={
    bank:{position:point(.70,.95,.41),target:bank},
    close:{position:point(.58,.215,.147),target:point(.54,.05,.034)},
    beds:{position:point(.08,2.7,.98),target:point(0,.05,0)},
  };
  // Undo can bring back an earlier lamp after a native delete and replacement.
  const keys=new Set();
  function current(){for(const key of keys)if(key.active())return key;}
  function setKey(enabled,recordHistory=false){
    if(typeof enabled!=='boolean')throw Error('Expected a warm key switch');
    if(!enabled){current()?.remove();return;}
    if(current())return;
    const position=point(-.09,.23,-.27);
    const aim=new Vector3(...bank).sub(new Vector3(...position));
    // Keep the editable light marker outside the crop. Its Z scale also
    // multiplies the aim distance in the native spot-light inspector.
    const scale=.12,aimDistance=aim.length()/scale;
    const rotation=new Euler().setFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0,0,-1),aim.normalize()));
    keys.add(scene.placeSpotLight({label:'Ash · warm key',recordHistory,
      transform:{position,rotation:[rotation.x,rotation.y,rotation.z],scale:[scale,scale,scale]},
      light:{kind:'spot',enabled:true,intensity:9,angle:43,penumbra:.7,aimDistance,color:'#ffca89'}}));
  }
  return {setKey,keyId:()=>current()?.id??null,
    keyState(){const key=current();return !key?'absent':key.lit()?'on':'off';},
    async dispose(){
      const closing=Array.from(keys,async key=>key.dispose());
      keys.clear();
      const failures=(await Promise.allSettled(closing)).filter(r=>r.status==='rejected').map(r=>r.reason);
      if(failures.length===1)throw failures[0];
      if(failures.length)throw new AggregateError(failures,'Failed to close ash lights');
    },
    frame(name){
      if(!Object.hasOwn(frames,name))throw Error('Unknown ash framing');
      session.setView({...frames[name],fov:40,zoom:1});
    },
  };
}

function fit(model,span) {
  const root=new Group();
  root.add(model);
  const bounds=new Box3().setFromObject(root,true), size=bounds.getSize(new Vector3());
  const factor=span/Math.max(size.x,size.y,size.z);
  model.position.sub(bounds.getCenter(new Vector3()).setY(bounds.min.y));
  model.position.multiplyScalar(factor);
  model.scale.multiplyScalar(factor);
  return root;
}

function combShoe(material) {
  const comb=new Group();
  const box=(x,y,w,h,d)=>comb.add(new Mesh(new BoxGeometry(w,h,d).translate(x,y,0),material));
  box(0,.065,.32,.02,.12);
  for (const x of [-.12,-.04,.12]) box(x,.028,.035,.056,.1);
  return comb;
}

function references() {
  const material=new MeshStandardMaterial({color:0xad7243,roughness:.56});
  const disk=new Group(), comb=combShoe(material);
  disk.add(new Mesh(new CylinderGeometry(.16,.16,.072,48).translate(0,.036,0),material));
  return [['disk','Smooth shoe',disk],['comb','Missing-tooth shoe',comb]];
}

function poseOf(root,base) {
  angles.setFromQuaternion(root.quaternion,'YXZ');
  return {position:[root.position.x,root.position.y-base,root.position.z],yaw:angles.y,
    pitch:angles.x,roll:angles.z,scale:root.scale.toArray()};
}
const distinct=(a,b)=>Math.abs(a-b)>1e-7;
function newProjection(a,b) {
  return distinct(a.pitch,b.pitch)||distinct(a.roll,b.roll)||a.scale.some((x,i)=>distinct(x,b.scale[i]));
}
function project(root,pose) {
  tilt.setFromEuler(angles.set(pose.pitch,0,pose.roll,'YXZ'));
  return bakeUnderside(root,new Matrix4().compose(origin,tilt,new Vector3(...pose.scale)));
}

export function makeYardShoe(base) {
  const root=combShoe(new MeshStandardMaterial({color:0xad7243,roughness:.56}));
  root.name='Missing-tooth shoe';
  const shoe={root,id:'comb',label:root.name,reference:bakeUnderside(root)};
  parkYardShoe(shoe,base);
  return shoe;
}

export function parkYardShoe(shoe,base) {
  shoe.root.position.set(-.32,base+.008,1.21);
  shoe.root.quaternion.identity();
  shoe.root.scale.setScalar(1);
  shoe.map=shoe.reference;
  shoe.pose=poseOf(shoe.root,base);
}

export async function makeShoeFixture(fixture,base) {
  const rows=references(), tools=[];
  try {
    const loader=new GLTFLoader();
    for (const [id,label,sha] of library) {
      const url='/api/read?'+new URLSearchParams({root:'generated-meshes',path:sha+'.glb'});
      const model=(await loader.loadAsync(url)).scene;
      // The upright figurine stands on a circular plinth. Roll it far enough
      // that its shoulder and flank take the load in the comparison.
      if (id==='bear') model.rotateZ(Math.PI*.75);
      rows.push([id,label,fit(model,.40),sha]);
    }
    for (const [id,label,root,asset] of rows) {
      const reference=bakeUnderside(root);
      root.name=label;
      const start=park(tools.length);
      root.position.set(start[0],base+start[1],start[2]);
      tools.push({id,label,root,asset,reference,map:reference,pose:poseOf(root,base)});
    }
    const timber=tools.find(t=>t.id==='timber').root.clone(true);
    timber.scale.setScalar(3);
    timber.position.set(0,.055,.88);
    timber.updateMatrixWorld(true);
    const bounds=new Box3().setFromObject(timber);
    const receiver=receivingSurface(timber,'Raised timber',bounds,.02,new Map());
    fixture.add(timber);
    return {tools,receiver,base,bounds};
  } catch(error) {
    for (const row of rows) disposeOwnedSceneTree(row[2],[]);
    throw error;
  }
}

export function moveShoe(field,tool,base) {
  const next=poseOf(tool.root,base),last=tool.pose;
  const reshape=newProjection(last,next);
  const yawStep=Math.atan2(Math.sin(next.yaw-last.yaw),Math.cos(next.yaw-last.yaw));
  if (!reshape && Math.abs(yawStep)<1e-7 && next.position.every((v,i)=>!distinct(v,last.position[i]))) return null;
  if (reshape) tool.map=newProjection(next,identityPose) ? project(tool.root,next) : tool.reference;
  const map=tool.map;
  // Translate continuously at each orientation. Split a turn where the outer
  // edge moves a contact texel, including turns made without translating.
  const count=Math.max(1,Math.ceil(Math.abs(yawStep)*map.radius/Math.min(map.stepX,map.stepZ)));
  let from=last.position,removed=0,raisedRemoved=0,compacted=0,packets=0,floorContact=false;
  for (let i=1;i<=count;i++) {
    const t=i/count, to=next.position.map((v,k)=>last.position[k]+(v-last.position[k])*t);
    const sweep=shoeSweep(map,from,to,last.yaw+yawStep*(i-.5)/count,yawStep/count);
    const result=field.sweep(from,to,map.radius,sweep);
    compacted+=result.compacted;removed+=result.removed;raisedRemoved+=result.raisedRemoved;packets+=result.packets;
    floorContact ||= result.floorContact;
    from=to;
  }
  if (Math.abs(yawStep)>1e-7) {
    const result=field.sweep(from,from,map.radius,shoeSweep(map,from,from,next.yaw));
    compacted+=result.compacted;removed+=result.removed;raisedRemoved+=result.raisedRemoved;packets+=result.packets;
    floorContact ||= result.floorContact;
  }
  tool.pose=next;
  return {shoe:tool.id,removed,raisedRemoved,compacted,packets,floorContact};
}

export function prepareShoes(field,study,selected,mode='drag') {
  const {tools,base,receiver}=study;
  for (const [i,t] of tools.entries()) {
    const [x,y,z]=park(i);
    t.root.position.set(x,base+y,z);
    t.root.quaternion.identity(); t.root.scale.setScalar(1);
    t.map=t.reference;t.pose=poseOf(t.root,base);
  }
  if(mode==='packing') return;
  fillCrossedBeds(field);
  for(let j=0;j<receiver.depth;j++) for(let i=0;i<receiver.width;i++) {
    const x=receiver.minX+(i+.5)*receiver.pitch,z=receiver.minZ+(j+.5)*receiver.pitch;
    if (field.footprints[0].locate(x,z)) field.depositColumn(x,z,.012*receiver.pitch**2,study.bounds.max.y+.1);
  }
  if(mode==='cross'){
    const map=selected.map;
    function stroke(x,yaw){
      const dx=.32*Math.sin(yaw),dz=.32*Math.cos(yaw);
      const from=[x-dx,.037,-dz],to=[x+dx,.037,dz];
      return field.sweep(from,to,map.radius,shoeSweep(map,from,to,yaw));
    }
    const angle=Math.PI/6;
    for(const x of [-.64,.64])stroke(x,angle);
    return ()=>stroke(.64,angle+Math.PI/2);
  }
  if(mode==='turn') {
    // The same shoe presses on the left and changes heading on the right.
    // A shallow stroke keeps the working layer exposed when the lips settle.
    const h=.051, map=selected.map;
    const press=[-.64,h,0], from=[.40,h,-.30],corner=[.40,h,.15],end=[.90,h,.15];
    for(const [a,b] of [[[press[0],.16,press[2]],press],[from,corner],[corner,end]]) {
      field.sweep(a,b,map.radius,shoeSweep(map,a,b,0));
    }
    return;
  }
  const pressOnly=mode==='press';
  for (const [x,t] of [[-.64,tools[0]],[.64,selected]]) {
    const from=pressOnly ? [x,.15,0] : [x,.037,-.32];
    const to=[x,.037,pressOnly ? 0 : .32];
    field.sweep(from,to,t.map.radius,shoeSweep(t.map,from,to,0));
  }
}

export function shoeSection(field,x) {
  return [-.12,-.04,.04,.12].map(dx=>field.height('floor',x+dx,0));
}
