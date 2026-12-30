// Keep the ordinary scene handle at the actual pelvis without baking travel
// into authored placement. Translation-only factoring preserves nonuniform
// authored scales: P A = (P D) (inverse(D) A), with D the pelvis translation.
export function createLiveActorRoot({THREE,placement,getGuide=()=>null}) {
 const authored=new THREE.Group(),offset=new THREE.Vector3();let presented=null;
 const assign=(root,matrix)=>matrix.decompose(root.position,root.quaternion,root.scale);
 const translation=v=>new THREE.Matrix4().makeTranslation(v.x,v.y,v.z);
 function sync(){
  placement.updateMatrix();
  if(!presented){
   // Before the first pose the offset is zero and placement already holds
   // the authored components. Decomposing again can change a saved support
   // height by an ulp and make an intact step impossible to restore.
   authored.position.copy(placement.position);
   authored.quaternion.copy(placement.quaternion);
   authored.scale.copy(placement.scale);
   presented=placement.matrix.clone();
  }else if(placement.matrix.elements.some((v,i)=>Math.abs(v-presented.elements[i])>1e-12)){
   assign(authored,placement.matrix.clone().multiply(translation(offset.clone().negate())));
   presented.copy(placement.matrix);
  }
  authored.updateMatrixWorld(true);
  return authored;
 }
 function guide(){const line=getGuide();if(line){line.position.copy(offset).negate();line.updateMatrix();}}
 function capture(){sync();return {authored:authored.matrix.toArray(),placement:placement.matrix.toArray(),offset:offset.toArray()};}
 function rollback(state){assign(authored,new THREE.Matrix4().fromArray(state.authored));assign(placement,new THREE.Matrix4().fromArray(state.placement));offset.fromArray(state.offset);guide();placement.updateMatrixWorld(true);presented=placement.matrix.clone();}
 function apply(pose){
  sync();const root=pose.bones.find(b=>b.parent===null);if(!root)throw Error('Live actor root requires the actual root Bone');
  const actor=new THREE.Matrix4().fromArray(pose.actorMatrix);
  offset.setFromMatrixPosition(new THREE.Matrix4().fromArray(root.localMatrix)).applyMatrix4(actor);
  assign(placement,authored.matrix.clone().multiply(translation(offset)));guide();placement.updateMatrixWorld(true);presented=placement.matrix.clone();
  return translation(offset.clone().negate()).multiply(actor).toArray();
 }
 const poseMatrix=pose=>new THREE.Matrix4().compose(new THREE.Vector3().fromArray(pose.position),new THREE.Quaternion().setFromEuler(new THREE.Euler(...pose.rotation)),new THREE.Vector3().fromArray(pose.scale));
 // Right-multiplying by the pelvis translation changes only position.
 // Preserve the exact angles and scale, including near a quarter turn.
 function shifted(pose,sign){
  const delta=offset.clone().multiplyScalar(sign).multiply(new THREE.Vector3(...pose.scale)).applyEuler(new THREE.Euler(...pose.rotation));
  return {...pose,position:new THREE.Vector3(...pose.position).add(delta).toArray()};
 }
 const history={
  capture:pose=>shifted(pose,-1),
  restore:pose=>shifted(pose,1),
  // Factoring the moving pelvis back out can leave round-off at the origin.
  // Use the same matrix tolerance that sync uses to recognize an edit.
  same(a,b){
   const other=poseMatrix(b);
   return poseMatrix(a).elements.every((v,i)=>Math.abs(v-other.elements[i])<=1e-12);
  }
 };
 return {apply,capture,rollback,sync,guide,history,read(){sync();return {position:authored.position.toArray(),quaternion:authored.quaternion.toArray(),scale:authored.scale.toArray()};}};
}
