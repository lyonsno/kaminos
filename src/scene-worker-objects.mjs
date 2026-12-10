import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {PROCEDURAL_MESH_TYPE,PROCEDURAL_MESH_SOURCE,GEOMETRY_DEFAULTS,createProceduralMesh} from './scene-geometry.mjs';
import {BURNER_DEFAULTS} from './annular-burner.mjs';
import {identityGroupPose} from './scene-group.mjs';
import {cameraRecordFromView,cameraViewFromRecord} from './scene-camera.mjs';
import {checkedCameraView} from './scene-camera-views.mjs';
import {applySceneObjectTransformState} from './scene-object-state.mjs';

export const ordinaryObjectType=type=>[PROCEDURAL_MESH_TYPE,'light','camera'].includes(type);

export function newWorkerObject({kind,camera,parameters={}}){
 const view=checkedCameraView(camera),id=kind+':'+crypto.randomUUID();
 if(kind==='camera')return cameraRecordFromView(id,'Camera',view);
 const record={id,createdAt:new Date().toISOString(),transform:{...identityGroupPose(),position:view.target}};
 if(kind==='spot-light')return {...record,type:'light',source:'kaminos:scene-spot-light',label:'Spot light',fileName:'Spot light',
  transform:{...record.transform,position:view.target.map(v=>v+2),rotation:[-.6,.7,0]},
  light:{kind:'spot',enabled:true,color:'#ffffff',intensity:30,angle:30,penumbra:.3,aimDistance:3}};
 if(kind!=='annular'&&!Object.hasOwn(GEOMETRY_DEFAULTS,kind))throw Error('Unsupported scene object: '+kind);
 return {...record,type:PROCEDURAL_MESH_TYPE,source:PROCEDURAL_MESH_SOURCE,fileName:kind,
  label:kind==='annular'?'Annular plate':kind==='box'?'Cube':kind[0].toUpperCase()+kind.slice(1),
  geometry:{kind,parameters:kind==='annular'?{...BURNER_DEFAULTS,...parameters}:parameters}};
}

// Keep the light and its target below a single authored root, so a transform,
// history detach or document replacement always affects all three together.
function marker(THREE,points,color){
 const geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(points,3));
 const root=new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color}));
 root.userData.kaminosEditorOnly=true;
 return root;
}
function spotRoot(THREE,{light}){
 const root=marker(THREE,[0,0,0,0,0,-.5,-.12,0,-.3,.12,0,-.3,0,-.12,-.3,0,.12,-.3],0xffc66d);
 const spot=new THREE.SpotLight(light.color,light.intensity,0,THREE.MathUtils.degToRad(light.angle),light.penumbra);
 spot.position.set(0,0,0);spot.visible=light.enabled;
 spot.castShadow=true;spot.shadow.mapSize.set(2048,2048);spot.shadow.bias=-.00005;spot.shadow.normalBias=.004;
 root.add(spot,spot.target);
 return root;
}
export function syncWorkerSpot(root,light){
 const spot=root.getObjectByProperty('isSpotLight',true);
 const aim=Math.max(.5,light.aimDistance*root.scale.z);
 // The marker scales its children. Keep the same minimum world aim as
 // mountSceneSpotLight, including for a mirrored handle.
 spot.target.position.set(0,0,-aim/root.scale.z);
 spot.shadow.camera.near=Math.max(.1,Math.min(.5,aim*.12));
 spot.shadow.camera.far=Math.max(8,aim*3);spot.shadow.camera.updateProjectionMatrix();
}
function cameraRoot(THREE,record,aspect){
 const view=cameraViewFromRecord(record,aspect),h=view.orthoScale?view.orthoScale/2:.65*Math.tan(view.fov*Math.PI/360),w=h*aspect;
 const corners=[[-w,-h,-.65],[w,-h,-.65],[w,h,-.65],[-w,h,-.65]],points=[];
 for(const [i,point] of corners.entries())points.push(0,0,0,...point,...point,...corners[(i+1)%4]);
 points.push(-w*.3,h,-.65,0,h*1.5,-.65,0,h*1.5,-.65,w*.3,h,-.65);
 return marker(THREE,points,0xa2acb9);
}

export function constructWorkerObject(THREE,record,aspect=16/9){
 let root;
 switch(record.type){
  case PROCEDURAL_MESH_TYPE:root=createProceduralMesh(THREE,mergeGeometries,record.geometry,record.surface).group;break;
  case 'light':root=spotRoot(THREE,record);break;
  case 'camera':root=cameraRoot(THREE,record,aspect);break;
  default:throw Error('Unsupported scene object: '+record.type);
 }
 applySceneObjectTransformState(root,record.transform);
 if(record.type==='light')syncWorkerSpot(root,record.light);
 return root;
}
