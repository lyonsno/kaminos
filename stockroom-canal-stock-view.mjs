import * as T from './lib/three.core.js';

const timberSource='7be0be2857ce5100ffa86f329e4068ba83ebb701c8582e2f982d28e68b8f8bdd';
const brickSource='6a8ccbfa988de4182d5f26f7287f580b2c9e9edbbd9ac1aa86f82afa6944ab3f';
const path=sha=>'/api/read?root=generated-meshes&path='+sha+'.glb';

export async function loadCanalStock(root){
 const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
 const loader=new GLTFLoader();
 const fitted=(source,sha,name)=>{
  const seat=new T.Group(),oriented=new T.Group();
  oriented.add(source);
  const extent=new T.Box3().setFromObject(source).getSize(new T.Vector3());
  const longest=extent.x>=extent.y&&extent.x>=extent.z?'x':extent.z>=extent.y?'z':'y';
  const axis=longest==='x'?new T.Vector3(1,0,0):longest==='z'?new T.Vector3(0,0,1):new T.Vector3(0,1,0);
  oriented.quaternion.setFromUnitVectors(axis,sha===timberSource?new T.Vector3(0,1,0):new T.Vector3(0,0,1));
  const bounds=new T.Box3().setFromObject(oriented),size=bounds.getSize(new T.Vector3()).toArray();
  if(size.some(n=>!(n>0&&Number.isFinite(n))))throw Error('Invalid source bounds for '+name);
  oriented.position.copy(bounds.getCenter(new T.Vector3()).negate());
  source.traverse(object=>{if(object.isMesh){object.castShadow=true;object.receiveShadow=true;}});
  seat.name=name;seat.userData.stockSource=sha;seat.add(oriented);return {seat,size};
 };
 const results=await Promise.allSettled([loader.loadAsync(path(timberSource)),loader.loadAsync(path(brickSource))]);
 // Attach loaded resources to the owner's tree even on partial failure.
 for(const result of results)if(result.status==='fulfilled')root.add(result.value.scene);
 const failed=results.find(result=>result.status==='rejected');
 if(failed)throw Error('Could not load the canal timber and brick stock',{cause:failed.reason});
 const timber=fitted(results[0].value.scene,timberSource,'Weathered timber support');
 const brick=fitted(results[1].value.scene,brickSource,'Vitrified brick threshold');
 const bricks=Array.from({length:6},(_,i)=>i===0?brick.seat:brick.seat.clone(true));
 const floor=new T.Mesh(new T.BoxGeometry(1,1,1),new T.MeshStandardMaterial({color:0x807a70}));
 floor.name='Firing room landing';floor.receiveShadow=true;
 root.add(timber.seat,...bricks,floor);
 function fit(seat,size,member){
  seat.visible=!!member;
  if(member){seat.position.fromArray(member.position);seat.scale.fromArray(member.size.map((v,i)=>v/size[i]));}
 }
 return {update(stock){
  fit(timber.seat,timber.size,stock?.timber);
  for(const [i,seat] of bricks.entries())fit(seat,brick.size,stock?.threshold[i]);
  const course=stock?.threshold;
  floor.visible=!!course?.length;
  if(floor.visible){
   const [x,y]=course[0].position,z0=course[0].position[2],z1=course.at(-1).position[2];
   floor.position.set(x+.12+.72,y-.03,(z0+z1)/2);floor.scale.set(1.44,.16,z1-z0+course[0].size[2]);
  }
 }};
}
