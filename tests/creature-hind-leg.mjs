// kaminos-test: node
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {solveLegTarget} from '../experiments/creature-motion/grounded-walk.mjs';

const v=(...xyz)=>new THREE.Vector3(...xyz);
function solve(mode,{yaw=0,side=0,goal=[.8,-1.25,0],toe=[.15,-.55,0],knee=[.25,-.8,0]}={}){
 const group=new THREE.Group(),a=new THREE.Bone(),b=new THREE.Bone(),c=new THREE.Bone(),foot=new THREE.Bone();
 group.add(a);a.add(b);b.add(c);c.add(foot);
 b.position.fromArray(knee);c.position.set(-knee[0],-.8,-knee[2]);foot.position.fromArray(toe);
 group.rotation.y=yaw;group.position.set(2.6,.3,-3);group.updateMatrixWorld(true);
 const target=group.localToWorld(v(...goal).add(foot.position));
 const across=v(0,0,-1).applyAxisAngle(v(1,0,0),side).applyQuaternion(group.quaternion);
 const result=solveLegTarget({THREE,chain:[a,b,c,foot],target,mode,across});
 const at=o=>group.worldToLocal(o.getWorldPosition(v())),stifle=at(b),hock=at(c);
 assert.ok(Number.isFinite(result.residual));
 assert.ok(Math.abs(stifle.length()-b.position.length())<1e-9);
 assert.ok(Math.abs(hock.distanceTo(stifle)-c.position.length())<1e-9);
 assert.ok(Math.abs(hock.distanceTo(at(foot))-foot.position.length())<1e-9);
 return {stifle,hock,bend:stifle.clone().projectOnPlane(hock.clone().normalize()).normalize(),residual:result.residual};
}
const before=solve(undefined),geometry=solve('geometry');
assert.ok(before.bend.x<0,'Original thigh projection changes sides when the hock passes the hip');
assert.ok(geometry.bend.x>0,'The source bend must survive the same foot correction');
assert.ok(geometry.residual<1e-9&&geometry.hock.distanceTo(before.hock)<1e-9);
assert.ok(geometry.stifle.distanceTo(solve('geometry',{yaw:2.3}).stifle)<1e-9);
// A comfortable stride should not be attracted to the middle of the joint.
const easy={goal:[0,-1.2,0]};
assert.ok(solve('geometry',easy).stifle.distanceTo(solve('restrained',easy).stifle)<1e-9);
const oblique={...easy,knee:[.2,-.8,.2]};
const open=solve('geometry',oblique),held=solve('restrained',oblique);
assert.ok(held.bend.z>0&&held.bend.z<open.bend.z,'A stretched lateral restraint should oppose excessive swivel without pinning it');
assert.ok(held.hock.distanceTo(open.hock)<1e-9&&held.residual<1e-9);
for(const sign of [-1,1]){
 const pose=solve('restrained',{...oblique,knee:[.2,-.8,sign*.2],yaw:1.8});
 assert.ok(Math.abs(pose.stifle.z-sign*held.stifle.z)<1e-9);
}
const stretched={goal:[.1,-1.66,0],toe:[.48,-.22,0]};
const extended=solve('geometry',stretched),soft=solve('restrained',stretched);
assert.ok(soft.hock.length()<extended.hock.length()&&soft.hock.length()>1.2,'Passive tension should take up some available reach via hock rotation');
assert.ok(soft.residual<1e-9&&soft.stifle.distanceTo(solve('restrained',{...stretched,yaw:-1.7}).stifle)<1e-9);
assert.ok(solve('restrained',{goal:[0,-4,0]}).residual>1);
assert.ok(solve('geometry',{...easy,knee:[0,-.8,0]}).bend.x>.99,'An exactly straight source uses the pelvis frame');
assert.throws(()=>solve('unknown'),/solver/);
