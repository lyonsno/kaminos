import * as THREE from '../lib/three.webgpu.js';
import {storage,instanceIndex,wgslFn,positionGeometry,modelWorldMatrixInverse,cameraWorldMatrix,cameraPosition,modelViewMatrix,cameraProjectionMatrix,vec4,varying,Fn,If,Discard,transformNormalToView,uniform,vec3,mix,select} from '../lib/three.tsl.js';
import {EARTH_GPU_MATH_WGSL} from './shader.mjs';
import {CHILDREN_PER_PACKET,FINE_CHILD_OFFSET,FINE_CHILD_RADIUS_RATIO,FINE_PACKET_YAW,PACKING_CHANGE_TOLERANCE} from './local-refinement.mjs';

function createFineStorage(renderer,state,attributes){
 function storageAttribute(values,size,type){
  const attribute=new THREE.StorageBufferAttribute(values,size);
  attributes.push(attribute);
  renderer.backend.createStorageAttribute(attribute);
  return {attribute,node:storage(attribute,type,attribute.count).toReadOnly()};
 }
 const link=storageAttribute(state.linkWords,4,'vec4');
 const status=storageAttribute(new Float32Array(state.sampleCount*4),4,'vec4');
 const childCount=state.sampleCount*CHILDREN_PER_PACKET;
 const offsets=storageAttribute(new Float32Array(childCount*4),4,'vec4');
 const owners=storageAttribute(new Uint32Array(childCount),1,'uint');
 const edges=wgslFn(`
 fn fineEdges(owner:u32,body:ptr<storage,array<vec4f>,read>,links:ptr<storage,array<vec4f>,read>)->mat3x3f{
  let ids=bitcast<vec4u>((*links)[owner*4u]);
  let last=bitcast<u32>((*links)[owner*4u+1u].x);
  let a=(*body)[ids.y*6u].xyz;
  return mat3x3f((*body)[ids.z*6u].xyz-a,(*body)[ids.w*6u].xyz-a,(*body)[last*6u].xyz-a);
 }`);
 const active=wgslFn(`fn fineActive(owner:u32,livePacking:f32,body:ptr<storage,array<vec4f>,read>,links:ptr<storage,array<vec4f>,read>,st:ptr<storage,array<vec4f>,read>)->bool{
  let s=(*st)[owner];
  if(s.x==0.0){return false;}
  let change=(*links)[owner*4u+3u].w-s.y;
  return change>=0.0&&change<=s.z&&abs(livePacking-s.w)<=${PACKING_CHANGE_TOLERANCE}
    &&determinant(fineEdges(owner,body,links))*s.x>1e-16;
 }`,[edges]);
 const sphere=wgslFn(`fn fineSphere(owner:u32,local:vec4f,body:ptr<storage,array<vec4f>,read>,links:ptr<storage,array<vec4f>,read>)->vec4f{
  let id=bitcast<u32>((*links)[owner*4u].x);
  return vec4f((*body)[id*6u].xyz+fineEdges(owner,body,links)*local.xyz,local.w);
 }`,[edges]);
 return {link,status,offsets,owners,active,sphere,buffer:renderer.backend.get(link.attribute).buffer,
  update(groups){
   status.attribute.array.fill(0);
   let count=0;
   for(const group of groups){
    const owner=group.body-state.mobileCount;
    status.attribute.array.set([group.orientation,group.work,group.tolerance,group.packing],owner*4);
    for(const child of group.children){
     offsets.attribute.array.set([...child.local,child.radius],count*4);
     owners.attribute.array[count++]=owner;
    }
   }
   for(const source of [status,offsets,owners])renderer.backend.updateAttribute(source.attribute);
   return count;
  },
 };
}
export function createPacketView(renderer,state){
 const data=new THREE.StorageBufferAttribute(state.floats,4);renderer.backend.createStorageAttribute(data);const bodyBuffer=renderer.backend.get(data).buffer,words=storage(data,'vec4',state.floats.length/4).toReadOnly(),group=new THREE.Group(),resources=[];
 // The optional display reads the same tetrahedron storage that the solver updates.
 const packing=uniform(0),packingAttributes=[];
 let packingTets,packetTets,tetBuffer;
 if(state.packetTets){
  const tetData=new THREE.StorageBufferAttribute(state.tets,4);
  const lookup=new THREE.StorageBufferAttribute(state.packetTets,1);
  packingAttributes.push(tetData,lookup);
  for(const attribute of packingAttributes)renderer.backend.createStorageAttribute(attribute);
  tetBuffer=renderer.backend.get(tetData).buffer;
  packingTets=storage(tetData,'vec4',tetData.count).toReadOnly();
  packetTets=storage(lookup,'uint',lookup.count).toReadOnly();
 }
 const refinement=state.mixing?createFineStorage(renderer,state,packingAttributes):null;
 const seed=state.worked?wgslFn(`fn fineSeed(parent:vec4f,id:u32,child:u32,packing:f32)->vec4f{
  let corner=vec3f(select(-1.0,1.0,(child&1u)!=0u),select(-1.0,1.0,(child&2u)!=0u),select(-1.0,1.0,(child&4u)!=0u));
  let angle=f32(id)*${FINE_PACKET_YAW};
  let c=cos(angle);
  let s=sin(angle);
  let offset=vec3f(c*corner.x-s*corner.z,corner.y,s*corner.x+c*corner.z)
    * (parent.w*${FINE_CHILD_OFFSET}*pow(clamp(packing,0.0,1.0),1.0/3.0));
  let radius=parent.w*${FINE_CHILD_RADIUS_RATIO};
  let extent=vec2f(${state.width/2},${state.depth/2})-radius;
  let p=parent.xyz+offset;
  return vec4f(clamp(p.x,-extent.x,extent.x),max(p.y,radius),clamp(p.z,-extent.y,extent.y),radius);
 }`):null;
 function phase(fine,refined=false,seeded=false){
  const offset=fine?state.grainCount:0;
  const count=seeded?state.sampleCount*CHILDREN_PER_PACKET:fine?(seed?state.crumbCount:state.packetCount):state.grainCount*2;
  const sphereFn=wgslFn(`fn packet_lobe(instance:u32,data:ptr<storage,array<vec4f>,read>)->vec4f{let id=${fine?'instance+'+offset+'u':'instance/2u'};let l=${fine?'0u':'instance%2u'};let i=id*6u;let s=(*data)[i+4u];let q=(*data)[i+1u];let r=select((*data)[i+2u].w,(*data)[i+3u].w,l==1u);return vec4f((*data)[i].xyz+qrotate(q,vec3f(select(s.x,s.y,l==1u),0,0)),r);}\n${EARTH_GPU_MATH_WGSL}`);
  const mineralPigment=state.mixing?'if(i>='+state.ingredients[0].count+'u){return mix(vec3f(.20,.14,.073),vec3f(.38,.29,.15),s);}'
    +'return mix(vec3f(.066,.071,.059),vec3f(.17,.155,.124),s);'
    :'if(s<.18){return vec3f(.38,.30,.19);}if(s<.45){return vec3f(.10,.075,.045);}return vec3f(.23,.15,.075);';
  const clayPigment=!seeded&&!refined&&state.clay?'if(instance<'+state.clayCrumbCount+'u){return vec3f(.16,.082,.042);}':'';
  // Follow the originally lower clod through the lift, including its refined children.
  const originPigment=state.clodPair?'if(instance>='+state.crumbCount+'u && instance<'+(state.crumbCount+state.samplesPerRegion)+'u){return mix(vec3f(.24,.095,.028),vec3f(.33,.15,.058),s);}':'';
  const finePigment=clayPigment+originPigment+(state.mixing?'if(instance<'+state.crumbCount+'u){return mix(vec3f(.22,.105,.039),vec3f(.37,.215,.095),s);}':'')
    +(state.mixing?'return mix(vec3f(.064,.036,.020),vec3f(.113,.066,.034),s);':'return mix(vec3f(.12,.061,.026),vec3f(.21,.12,.055),s);');
  const colorFn=wgslFn(`fn packet_color(instance:u32,data:ptr<storage,array<vec4f>,read>)->vec3f{let i=${fine?'instance+'+offset+'u':'instance/2u'};let s=(*data)[i*6u+4u].w;${fine?finePigment:mineralPigment}}`);
  const owner=refined?refinement.owners.node.element(instanceIndex)
   :seeded?instanceIndex.div(CHILDREN_PER_PACKET):instanceIndex.max(state.crumbCount??0).sub(state.crumbCount??0);
  const packet=refined||seeded?owner.add(state.crumbCount):instanceIndex;
  let lobe=sphereFn({instance:packet,data:words});
  if(refined)lobe=refinement.sphere({
   owner,local:refinement.offsets.node.element(instanceIndex),body:words,links:refinement.link.node,
  });
  const tetIndex=fine&&packetTets?packetTets.element(packet).min(state.tets.length/20-1).mul(5).add(3):null;
  const livePacking=tetIndex?packingTets.element(tetIndex).z:null;
  if(seeded)lobe=seed({parent:lobe,id:owner.add(state.mobileCount),child:instanceIndex.mod(CHILDREN_PER_PACKET),packing:livePacking});
  const activeGroup=refinement&&fine&&(seeded||refined||!seed)?refinement.active({
   owner:owner.min(state.sampleCount-1),livePacking,body:words,links:refinement.link.node,st:refinement.status.node,
  }):null;
  if(activeGroup){
   const visible=refined?activeGroup:seeded?activeGroup.not():instanceIndex.lessThan(state.crumbCount).or(activeGroup.not());
   lobe=vec4(lobe.xyz,select(visible,lobe.w,0));
  }
  const sphere=varying(lobe,'packet_sphere'),right=modelWorldMatrixInverse.mul(cameraWorldMatrix.mul(vec4(1,0,0,0))).xyz.normalize(),up=modelWorldMatrixInverse.mul(cameraWorldMatrix.mul(vec4(0,1,0,0))).xyz.normalize(),billboard=sphere.xyz.add(right.mul(positionGeometry.x).add(up.mul(positionGeometry.y)).mul(sphere.w).mul(1.12)),point=varying(billboard,'packet_billboard'),eye=modelWorldMatrixInverse.mul(vec4(cameraPosition,1)).xyz,ray=point.sub(eye).normalize();
  const hitFn=wgslFn('fn packet_hit(eye:vec3f,ray:vec3f,sphere:vec4f)->vec4f{let d=eye-sphere.xyz;let b=dot(d,ray);let h=b*b-dot(d,d)+sphere.w*sphere.w;if(h<0.0){return vec4f(0,0,1,-1);}let t=-b-sqrt(h);return vec4f((eye+ray*t-sphere.xyz)/sphere.w,t);}'),hit=hitFn({eye,ray,sphere}).toVar('packet_exact_hit'),material=new THREE.MeshStandardNodeMaterial({roughness:fine?.96:.86,side:THREE.DoubleSide});material.positionNode=billboard;
  material.colorNode=Fn(()=>{If(hit.w.lessThan(0),()=>Discard());const pigment=colorFn({instance:packet,data:words});
   if(fine&&packingTets){
    const isAttached=packet.greaterThanEqual(state.crumbCount??0);
    const closure=livePacking.oneMinus().div(.28).clamp(0,1);
    const diagnostic=mix(vec3(.075,.24,.49),vec3(.95,.29,.055),closure);
    return varying(mix(pigment,diagnostic,packing.mul(isAttached.toFloat())),'packet_pigment');
   }
   return varying(pigment,'packet_pigment');})();material.normalNode=transformNormalToView(hit.xyz);material.depthNode=Fn(()=>{const clip=cameraProjectionMatrix.mul(modelViewMatrix.mul(vec4(eye.add(ray.mul(hit.w)),1)));return clip.z.div(clip.w);})();
  const base=new THREE.PlaneGeometry(2,2),geometry=new THREE.InstancedBufferGeometry().copy(base);base.dispose();geometry.instanceCount=refined?0:count;geometry.boundingBox=new THREE.Box3(new THREE.Vector3(-state.width/2,0,-state.depth/2),new THREE.Vector3(state.width/2,state.preparationHeight,state.depth/2));geometry.boundingSphere=geometry.boundingBox.getBoundingSphere(new THREE.Sphere());const mesh=new THREE.Mesh(geometry,material);mesh.name=refined?'Locally refined damp aggregates':seeded?'Whole-tray damp grains':fine?'Cohesive fine aggregate packets':'Rigid two-sphere grit';mesh.frustumCulled=false;mesh.receiveShadow=true;
  // CPU placeholder planes do not represent these GPU-resident spheres. Native
  // navigation may assign an indexed raycast later; preserve this explicit opt-out.
  const noHit=()=>{};Object.defineProperty(mesh,'raycast',{configurable:true,get:()=>noHit,set:()=>{}});group.add(mesh);resources.push(geometry,material);return mesh;
 }
 const grit=phase(false),packets=phase(true),children=refinement?phase(true,true):null;
 const wholeTray=seed?phase(true,false,true):null;
 return {group,bodyBuffer,tetBuffer,linkBuffer:refinement?.buffer,
 setFinePatch(groups){if(children)children.geometry.instanceCount=refinement.update(groups);},
 packing(value){packing.value=value?1:0;},show(mode='mixture'){if(!['mixture','grit','matrix'].includes(mode))throw Error('Unknown material visibility');grit.visible=mode!=='matrix';packets.visible=mode!=='grit';if(children)children.visible=packets.visible;if(wholeTray)wholeTray.visible=packets.visible;},read:()=>({surface:'Exact analytical sphere hits from the physical GPU body buffer',matrix:'Distributed cohesive aggregate packets',poseReadbacksPerFrame:0,instances:{grit:state.grainCount*2,matrix:state.packetCount,...(wholeTray?{wholeTrayGrains:wholeTray.geometry.instanceCount}:{})}}),dispose(){group.removeFromParent();for(const r of resources)r.dispose();renderer.backend.destroyAttribute(data);for(const attribute of packingAttributes)renderer.backend.destroyAttribute(attribute);}};
}
