export const groundedLegNames=Object.freeze(['forelimb-left','forelimb-right','hindlimb-left','hindlimb-right']);

function validGrounding(value,groundHeight){
 const vector=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
 const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 if(value?.schema!=='kaminos.grounded-walk.v1'||value.groundHeight!==groundHeight||
    !Number.isFinite(value.baseTime)||!Number.isFinite(value.frontTime)||value.frontTime<0||
    !Number.isFinite(value.rearTime)||value.rearTime<0||!record(value.feet)||!record(value.legTimes))return false;
 for(const history of [value.velocities,value.phaseVelocities]){
  if(history===undefined)continue;
  if(!record(history)||groundedLegNames.some(name=>history[name]!==undefined&&!vector(history[name],2)))return false;
 }
 return groundedLegNames.every(name=>{
  const f=value.feet[name],step=f?.step;
  return typeof f?.stance==='boolean'&&Number.isFinite(value.legTimes[name])&&Number.isFinite(f.releaseTime)&&Number.isFinite(f.phase)&&
   (f.swingDirection===undefined||Number.isFinite(f.swingDirection))&&vector(f.target,3)&&
   (f.release==null||vector(f.release,3))&&
   (f.stance?vector(f.anchor,3)&&step==null:
    f.anchor==null&&record(step)&&vector(step.start,3)&&vector(step.landing,3)&&vector(step.velocity,2));
 });
}

// Local limb sampling leaves the shared spine and physical actor authoritative.
export function sampleLegGroups({THREE,walking,base,front,rear,legTimes={}}){
 const sample=time=>{
  const f=((time*walking.fps)%(walking.frames-1)+(walking.frames-1))%(walking.frames-1),i=Math.floor(f),t=f-i;
  return [walking.frame(i,{mode:'cycle'}),walking.frame(i+1,{mode:'cycle'}),t];
 };
 const samples={front:sample(front),rear:sample(rear)};
 const mix=(a,b,t)=>{
  const p=new THREE.Vector3(),q=new THREE.Quaternion(),s=new THREE.Vector3(),bp=p.clone(),bq=q.clone(),bs=s.clone();
  new THREE.Matrix4().fromArray(a).decompose(p,q,s);new THREE.Matrix4().fromArray(b).decompose(bp,bq,bs);
  return new THREE.Matrix4().compose(p.lerp(bp,t),q.slerp(bq,t),s.lerp(bs,t)).toArray();
 };
 return {...base,bones:base.bones.map(row=>{
  const group=row.name.startsWith('forelimb-')?'front':row.name.startsWith('hindlimb-')?'rear':null;
  if(!group)return {...row};
  const prefix=row.name.split('-').slice(0,2).join('-');
  const [a,b,t]=groundedLegNames.includes(prefix)&&legTimes[prefix]!==undefined?sample(legTimes[prefix]):samples[group],aa=a.bones.find(b=>b.name===row.name),bb=b.bones.find(b=>b.name===row.name);
  const {worldMatrix,skinMatrix,...local}=row;
  return {...local,localMatrix:mix(aa.localMatrix,bb.localMatrix,t)};
 })};
}

// Quasi-static, tension-only hip-hock band. The hock H can move on the
// sphere around the fixed toe T. Track the geometric hock G with unit
// stiffness and minimize (|H-G|² + max(0, |H-hip|-slack)²)/2.
// For tension per length w, H-T points along (G-T)-w*(T-hip). The reach
// decreases with w. Bisect to match the band law, including its moment arm.
function restrainHock(goal,hip,toe,distal,slack){
 const reach=goal.distanceTo(hip);
 if(reach<=slack||!distal)return false;
 const fromToe=goal.clone().sub(toe),line=toe.clone().sub(hip),candidate=goal.clone();
 let low=0,high=1-slack/reach;
 while(high-low>1e-10){
  const w=(high+low)/2;
  candidate.copy(fromToe).addScaledVector(line,-w);
  if(!candidate.lengthSq())return false;
  candidate.setLength(distal).add(toe);
  if(candidate.distanceTo(hip)*(1-w)>slack)low=w;
  else high=w;
 }
 goal.copy(candidate);
 return true;
}

export function checkHindLegSolver(mode){
 if(mode!==undefined&&mode!=='geometry'&&mode!=='restrained')throw Error('Unknown hind leg solver');
}

// Two articulated segments, with the distal foot orientation retained. Only
// rotations change: unreachable targets remain explicit residuals.
export function solveLegTarget({THREE,chain,target,mode,across}){
 checkHindLegSolver(mode);
 const [a,b,c,toe]=chain,position=o=>o.getWorldPosition(new THREE.Vector3());
 a.updateWorldMatrix(true,true);
 const pa=position(a),pb=position(b),pc=position(c),pt=position(toe),orientation=c.getWorldQuaternion(new THREE.Quaternion());
 const goal=target.clone().sub(pt.clone().sub(pc)),l1=pa.distanceTo(pb),l2=pb.distanceTo(pc),distal=pc.distanceTo(pt);
 let ankleAdjusted=false;
 if(goal.distanceTo(pa)>l1+l2&&distal>0){
  // Use the ankle's articulation before declaring a contact unreachable.
  const axis=target.clone().sub(pa),d=axis.length(),radius=l1+l2-1e-8;axis.normalize();
  if(d>=radius+distal)goal.copy(pa).addScaledVector(axis,radius);
  else{
   const along=(d*d+radius*radius-distal*distal)/(2*d),pole=goal.clone().sub(pa).addScaledVector(axis,-goal.clone().sub(pa).dot(axis));
   if(pole.lengthSq()<1e-12)pole.copy(pb).sub(pa).addScaledVector(axis,-pb.clone().sub(pa).dot(axis));
   pole.normalize();goal.copy(pa).addScaledVector(axis,along).addScaledVector(pole,Math.sqrt(Math.max(0,radius*radius-along*along)));
  }
  ankleAdjusted=true;
 }
 // Provisional Amber thresholds. The extension band starts to pull
 // beyond 82% reach and can only adjust the hock on reachable steps.
 if(mode==='restrained'&&Math.abs(target.distanceTo(pa)-distal)<l1+l2&&
    restrainHock(goal,pa,target,distal,Math.max(.82*(l1+l2),Math.abs(l1-l2))))ankleAdjusted=true;
 const offset=goal.clone().sub(pa),distance=offset.length();
 if(!(l1>0&&l2>0))throw Error('Grounded leg has a zero-length segment');
 const axis=distance>1e-12?offset.divideScalar(distance):pc.clone().sub(pa).normalize();
 if(axis.lengthSq()<1e-12)axis.set(0,-1,0);
 const pole=pb.clone().sub(pa);
 if(mode){
  // First remove the thigh's component along the ORIGINAL hip-hock line.
  // Otherwise that component can reverse the bend as the target passes us.
  const source=pc.clone().sub(pa).normalize();
  pole.projectOnPlane(source).projectOnPlane(axis);
  const neutral=axis.clone().cross(across).normalize();
  if(pole.lengthSq()<1e-12)pole.copy(neutral);
  if(mode==='restrained'&&neutral.lengthSq()&&pole.lengthSq()){
   pole.normalize();
   const swivel=Math.atan2(axis.dot(neutral.clone().cross(pole)),neutral.dot(pole));
   // Opposing check bands with constant moment arms and 15° of slack.
   // Equal tracking and restraint stiffness take up half the excess.
   const angle=Math.abs(swivel)-.5*Math.max(0,Math.abs(swivel)-Math.PI/12);
   if(angle<Math.abs(swivel))pole.applyAxisAngle(axis,Math.sign(swivel)*angle-swivel);
  }
 }else pole.addScaledVector(axis,-pole.dot(axis));
 if(pole.lengthSq()<1e-12){pole.set(1,0,0).addScaledVector(axis,-axis.x);if(pole.lengthSq()<1e-12)pole.set(0,0,1).addScaledVector(axis,-axis.z);}
 pole.normalize();
 const reach=Math.max(Math.abs(l1-l2)+1e-9,Math.min(l1+l2-1e-9,distance)),along=(l1*l1+reach*reach-l2*l2)/(2*reach),height=Math.sqrt(Math.max(0,l1*l1-along*along));
 const elbow=pa.clone().addScaledVector(axis,along).addScaledVector(pole,height),end=pa.clone().addScaledVector(axis,reach);
 const orient=(bone,child,desired)=>{
  const origin=position(bone),from=position(child).sub(origin).normalize(),to=desired.clone().sub(origin).normalize();
  const q=new THREE.Quaternion().setFromUnitVectors(from,to).multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));bone.updateWorldMatrix(false,true);
 };
 orient(a,b,elbow);orient(b,c,end);
 if(ankleAdjusted&&!mode)orient(c,toe,target);
 else{
  // Keep the same distal twist reference through the slack boundary.
  // Swing the *source* toe vector onto the solution, independent of the
  // two rotations just applied to the proximal bones.
  if(ankleAdjusted){
   const from=pt.clone().sub(pc).normalize(),to=target.clone().sub(position(c)).normalize();
   orientation.premultiply(new THREE.Quaternion().setFromUnitVectors(from,to));
  }
  c.quaternion.copy(c.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(orientation));
  c.updateWorldMatrix(false,true);
 }
 return {...(mode?{solver:mode}:{}),residual:position(toe).distanceTo(target),reached:position(toe).toArray(),target:target.toArray()};
}

export function checkGroundedGait(gait){
 if(gait!==undefined&&gait!=='coordinated')throw Error('Unknown grounded gait');
}

export function createGroundedWalk({THREE,walking,baseFrame,forward,speed,initial,time=0,groundHeight,snapshot,hindLegSolver,gait}){
 checkGroundedGait(gait);
 checkHindLegSolver(hindLegSolver);
 if(!Number.isFinite(groundHeight))throw Error('Grounded walk requires an explicit flat support height');
 if(!(speed>0))throw Error('Grounded walk requires a measured positive stride speed');
 const period=(walking.frames-1)/walking.fps,group=new THREE.Group(),bones=new Map(),spec=walking.frame(0,{mode:'cycle'}).bones;
 for(const row of spec){const b=new THREE.Bone();b.name=row.name;bones.set(row.name,b);}
 for(const row of spec)(row.parent===null?group:bones.get(row.parent)).add(bones.get(row.name));
 const legs=[];
 for(const name of groundedLegNames){
  const [kind,side]=name.split('-');
  const parts=kind==='forelimb'?['shoulder','elbow','wrist','toe']:['hip','stifle','hock','toe'],names=parts.map(p=>`${kind}-${side}-${p}`);
  if(names.some(n=>!bones.has(n))||names.slice(1).some((n,i)=>bones.get(n).parent!==bones.get(names[i])))throw Error('Grounded walk requires four named two-segment leg chains and distal toes');
  legs.push({name,group:kind==='forelimb'?'front':'rear',chain:names.map(n=>bones.get(n))});
 }
 const at=b=>b.getWorldPosition(new THREE.Vector3());
 function load(pose){
  new THREE.Matrix4().fromArray(pose.actorMatrix).decompose(group.position,group.quaternion,group.scale);
  for(const row of pose.bones)new THREE.Matrix4().fromArray(row.localMatrix).decompose(bones.get(row.name).position,bones.get(row.name).quaternion,bones.get(row.name).scale);
  group.updateMatrixWorld(true);
 }
 const samples=Array.from({length:walking.frames-1},(_,i)=>{
  load(walking.frame(i,{mode:'cycle'}));const root=at(bones.get('pelvis'));
  return legs.map(leg=>({toe:at(leg.chain[3]).toArray(),relative:at(leg.chain[3]).sub(root).toArray(),hip:at(leg.chain[0]).sub(root).toArray()}));
 });
 for(const [j,leg] of legs.entries()){
  const heights=samples.map(s=>s[j].toe[1]).sort((a,b)=>a-b),threshold=heights[Math.floor(heights.length*.6)];
  leg.sourceGround=heights[0];leg.ground=groundHeight;leg.offset=samples[0][j].hip;
  if(gait)leg.lift=heights.at(-1)-leg.sourceGround;
  leg.mean=samples.reduce((sum,row)=>sum.map((v,k)=>v+(row[j].relative[k]-row[j].hip[k])/samples.length),[0,0,0]);
  leg.stance=samples.map((s,i)=>{
   const prev=samples[(i+samples.length-1)%samples.length][j].relative,next=samples[(i+1)%samples.length][j].relative;
   return s[j].toe[1]<=threshold&&(next[0]-prev[0])*forward[0]+(next[2]-prev[2])*forward[1]<=0;
  });
  if(!leg.stance.some(Boolean)||leg.stance.every(Boolean))throw Error(`No alternating support/swing interval in ${leg.name}`);
 }
 // Workspaces come from this cast's retained gait, in its forward/lateral
 // frame. The allowance is a tenth of the articulated leg length: room to
 // steer, without turning the source's sagittal stride into a lateral sweep.
 const axis=new THREE.Vector3(0,1,0),sourceYaw=Math.atan2(forward[0],forward[1]);
 for(const [j,leg] of legs.entries()){
  load(walking.frame(0,{mode:'cycle'}));
  leg.reach=leg.chain.slice(1).reduce((n,b,i)=>n+at(b).distanceTo(at(leg.chain[i])),0);
  const offsets=samples.map(row=>new THREE.Vector3(...row[j].relative).sub(new THREE.Vector3(...row[j].hip)).applyAxisAngle(axis,-sourceYaw));
  leg.side=Math.sign(new THREE.Vector3(...leg.offset).applyAxisAngle(axis,-sourceYaw).x);
  leg.lateral=[Math.min(...offsets.map(v=>v.x))-leg.reach*.1,Math.max(...offsets.map(v=>v.x))+leg.reach*.1];
  leg.longitudinal=[Math.min(...offsets.map(v=>v.z))-leg.reach*.1,Math.max(...offsets.map(v=>v.z))+leg.reach*.1];
  leg.samples=offsets;
  if(gait)leg.halfWidth=.5*Math.min(...samples.map(s=>Math.abs(new THREE.Vector3(...s[j].hip).applyAxisAngle(axis,-sourceYaw).x)));
 }
 const sourceFloors=legs.map(l=>l.sourceGround).sort((a,b)=>a-b),sourceFloor=(sourceFloors[1]+sourceFloors[2])/2;
 let state={schema:'kaminos.grounded-walk.v1',groundHeight,...(gait?{gait}:{}),frontTime:time,rearTime:time,baseTime:time,legTimes:Object.fromEntries(legs.map(l=>[l.name,time])),velocities:{},feet:{}};
 // Zero is a valid initial landing velocity. A missing value cannot
 // distinguish a fresh seek from a swing whose filter history was lost.
 if(gait)state.phaseVelocities=Object.fromEntries(legs.map(l=>[l.name,[0,0]]));
 const phase=t=>{
  const raw=((t%period)+period)%period*walking.fps,nearest=Math.round(raw);
  // Frame boundaries carry discrete contact meaning. Modulo of an accumulated
  // clock may land one ulp below a boundary, including a release we just set.
  // Snap only arithmetic roundoff, not a finite interval of the source motion.
  const tolerance=16*Number.EPSILON*Math.max(1,Math.abs(t*walking.fps),walking.frames-1);
  return Math.abs(raw-nearest)<=tolerance?nearest%(walking.frames-1):raw;
 };
 const localPose=(base)=>sampleLegGroups({THREE,walking,base,front:state.frontTime,rear:state.rearTime,legTimes:state.legTimes});
 function coordinates(path,hip,target){
  return target.clone().sub(hip).applyAxisAngle(axis,-Math.atan2(path.direction[0],path.direction[1]));
 }
 function feasible(path,leg,hip,target,holding=false,excess=0){
  const yaw=Math.atan2(path.direction[0],path.direction[1]),local=coordinates(path,hip,target);
  const unprojected=excess>0?local.clone():null;
  local.x=Math.max(leg.lateral[0],Math.min(leg.lateral[1],local.x));
  local.z=Math.max(leg.longitudinal[0],Math.min(leg.longitudinal[1],local.z));
  // Keep the landing on this attachment's side of the body's sagittal plane.
  const root=new THREE.Vector3(path.position[0],hip.y,path.position[1]);
  const hipSide=coordinates(path,root,hip).x;
  if(leg.side)local.x=leg.side*Math.max(leg.side*(hipSide+local.x),(holding?leg.halfWidth:Math.abs(hipSide)*.5))-hipSide;
  // Intersect with the nonstretching leg's ground-plane reach disk. If
  // the attachment itself is too high, leave the residual visible to IK.
  const height=hip.y-sourceFloor,radius=Math.sqrt(Math.max(0,(leg.reach*.98)**2-height*height));
  const horizontal=Math.hypot(local.x,local.z);
  if(horizontal>radius){local.x*=radius/horizontal;local.z*=radius/horizontal;}
  // Return a stretched last plant to its preferred stroke gradually.
  // Only its measured excess is available, with side and reach hard.
  if(unprojected){
   local.add(unprojected.sub(local).setY(0).clampLength(0,excess));
   if(leg.side)local.x=leg.side*Math.max(leg.side*(hipSide+local.x),0)-hipSide;
   local.setY(0).clampLength(0,Math.sqrt(Math.max(0,leg.reach**2-height*height)));
  }
  return local.applyAxisAngle(axis,yaw).add(hip).setY(groundHeight);
 }
 // Merge reversals smaller than the existing steering allowance into the
 // adjoining stroke. A brief low toe at a turnaround can split one swing
 // into two and demand a full step in the last fraction of a frame.
 function strokes(leg){
  const n=leg.stance.length;
  for(;;){
   const starts=leg.stance.flatMap((on,i)=>on!==leg.stance[(i+n-1)%n]?[i]:[]);
   if(starts.length<=2)return;
   const runs=starts.map((i,k)=>{
    const length=((starts[(k+1)%starts.length]-i)+n)%n;
    const zs=Array.from({length:length+1},(_,j)=>leg.samples[(i+j)%n].z);
    return {i,length,span:Math.max(...zs)-Math.min(...zs)};
   });
   const smallest=runs.reduce((a,b)=>a.span<b.span?a:b);
   if(smallest.span>leg.reach*.1)return;
   for(let j=0;j<smallest.length;j++){
    const i=(smallest.i+j)%n;leg.stance[i]=!leg.stance[i];
   }
  }
 }
 if(gait)for(const leg of legs)strokes(leg);
 const hasFlight=samples.some((_,i)=>legs.every(l=>!l.stance[i]));
 // Read all four source phases before changing any contacts. The two
 // attachment clocks own the rotations. A paw can leave early or finish
 // landing during a stop without skipping a single source rotation.
 function coordinate(path,seconds,increments,previous){
  const yaw=Math.atan2(...path.direction),count=samples.length,fps=walking.fps;
  const decisions=legs.map(leg=>{
   const clock=state.legTimes[leg.name],f=phase(clock),i=Math.floor(f),hip=at(leg.chain[0]);
   const old=state.feet[leg.name],planted=old?.stance,increment=increments[leg.group];
   const anchor=planted?new THREE.Vector3(...old.anchor):null;
   const reach=anchor?anchor.distanceTo(hip.clone().setY(hip.y+groundHeight-sourceFloor))/leg.reach:0;
   const side=anchor?leg.side*coordinates(path,new THREE.Vector3(path.position[0],0,path.position[1]),anchor).x:1;
   const outside=anchor?anchor.distanceTo(feasible(path,leg,hip,anchor,true)):0;
   // A stopped swing can land before the corresponding source contact.
   // Remember that commitment until the source catches up.
   const due=old?.until>clock||leg.stance[i];
   const keep=planted&&(increment===0||due&&outside<1e-8);
   const step=old?.step;
   const swingTime=Math.max(increment,seconds);
   const progress=step?step.elapsed+swingTime:0;
   const lands=step?progress+1e-12>=step.duration:!old&&due;
   return {leg,clock,f,i,hip,old,planted,anchor,outside,reach,side,keep,step,progress,lands,swingTime};
  });
  // Do not release the last reachable anchor between pair contacts on a
  // take that always has support. Preserve actual source flight windows.
  if(!hasFlight&&!decisions.some(d=>d.keep||d.lands)){
   const last=decisions.filter(d=>d.planted&&d.reach<1&&d.side>=0).sort((a,b)=>a.reach-b.reach)[0];
   if(last)last.keep=true;
  }
  for(const d of decisions){
   const {leg,clock,f,i,hip,old,planted,anchor,keep,lands}=d;
   const phase=f/count;
   if(keep){
    state.feet[leg.name]={...old,phase,earlyLift:false};
    continue;
   }
   const place=(index,delta=0,velocity=[0,0])=>{
    const stride=leg.samples[index].clone();
    let length=0;
    while(leg.stance[(index+length)%count])length++;
    // Center the expected sweep around the middle of the source stance.
    const middle=leg.samples[(index+Math.floor(length/2))%count].clone();
    const motion=state.phaseVelocities[leg.name];
    const lead=new THREE.Vector3(motion[0],0,motion[1]).applyAxisAngle(axis,-yaw);
    middle.addScaledVector(lead,length/(2*fps));
    stride.lerp(middle,.5*Math.min(1,Math.hypot(...motion)/speed));
    // A stopped swing can land before the source stance. Reserve
    // the extra sweep on restart, within the normal stroke and reach.
    // The hind foot can lead the hip. Only bring a trailing front
    // foot up to the shoulder so the inside plant still has turn room.
    if(step&&(leg.group==='rear'||stride.z<0)){
     const early=Math.max(0,Math.min(step.until,releaseTime+step.duration)-clock-delta);
     const sweep=Math.max(0,lead.z)*early;
     stride.z=leg.group==='rear'?stride.z+sweep:Math.min(0,stride.z+sweep);
    }
    const end=stride.applyAxisAngle(axis,yaw).add(hip);
    end.x+=velocity[0]*delta;end.z+=velocity[1]*delta;
    // Reserve room for the chest to turn over the inside forepaw.
    // Project the toe's forward offset onto the intended heading, even
    // when a brake brings the swing to earth before the turn starts.
    if(leg.side&&leg.group==='front'&&(d.step||!lands)){
     const [dx,dz]=path.steeringDirection??path.target?.map((p,k)=>p-path.position[k])??[0,0];
     const turn=(dx*path.direction[1]-dz*path.direction[0])/(path.steeringDirection?1:Math.max(Math.hypot(dx,dz),leg.reach));
     const root=new THREE.Vector3(path.position[0],hip.y,path.position[1]);
     const toe=coordinates(path,root,end);
     const room=leg.halfWidth+Math.max(0,leg.side*turn*toe.z);
     let x=leg.side*Math.max(room,leg.side*toe.x);
     // Measure each endpoint in its own body frame. Yaw must not
     // spend the swing's lateral allowance or drag the outside foot.
     // Keep this bound when a goal disappears just before touchdown.
     if(d.step){
      const priorRoot=new THREE.Vector3(previous.position[0],hip.y,previous.position[1]);
      const priorX=coordinates(previous,priorRoot,new THREE.Vector3(...d.step.landing)).x;
      const travel=speed*d.swingTime;
      x=Math.max(priorX-travel,Math.min(priorX+travel,x));
     }
     end.addScaledVector(new THREE.Vector3(Math.cos(yaw),0,-Math.sin(yaw)),x-toe.x);
    }
    return feasible(path,leg,hip,end);
   };
   let step=d.step,releaseTime=old?.releaseTime??clock;
   if(lands){
    const target=place(step?.index??i).toArray();
    state.feet[leg.name]={stance:true,earlyLift:false,phase,target,anchor:[...target],release:null,releaseTime,step:null,until:step?step.until:clock};
    continue;
   }
   if(!step){
    let after=1;
    if(leg.stance[i])while(leg.stance[(i+after)%count])after++;
    while(!leg.stance[(i+after)%count])after++;
    let span=0;
    while(!leg.stance[(i+after-span-1+count)%count])span++;
    const elapsed=old?0:(span-after+f-i)/fps;
    releaseTime=clock-elapsed;
    const start=anchor??feasible(path,leg,hip,at(leg.chain[3]),true);
    step={start:start.toArray(),excess:d.outside,until:clock+(i+after-f)/fps,index:(i+after)%count,elapsed,duration:span/fps,velocity:state.phaseVelocities[leg.name]};
   }else step.elapsed=d.progress;
   const u=step.elapsed/step.duration,weight=u*u*(3-2*u);
   const end=place(step.index,step.duration-step.elapsed,step.velocity);
   step.landing=end.toArray();
   const reclaim=Math.min(1,step.elapsed*speed/(leg.reach*.1));
   const excess=step.excess*(1-reclaim*reclaim*(3-2*reclaim));
   const target=feasible(path,leg,hip,new THREE.Vector3(...step.start).lerp(end,weight),true,excess);
   // A held attachment may sample a low toe throughout an entire swing.
   // Use the take's own excursion to keep that step clear of the plane.
   const arc=Math.sin(Math.PI*u);
   target.y+=Math.max(leg.lift*arc*.5,at(leg.chain[3]).y-leg.sourceGround)*arc;
   state.feet[leg.name]={stance:false,earlyLift:Boolean(planted&&leg.stance[i]),anchor:null,release:null,releaseTime,target:target.toArray(),step,phase};
  }
 }
 function update(path,seconds=0,increments={front:0,rear:0},previous=path){
  load(localPose(baseFrame(state.baseTime,path)));
  if(gait)return coordinate(path,seconds,increments,previous);
  for(const leg of legs){
   let clock=state.legTimes[leg.name],f=phase(clock),index=Math.floor(f),stance=leg.stance[index],earlyLift=false;
   const previous=state.feet[leg.name],hip=at(leg.chain[0]),seatedHip=hip.clone().add(new THREE.Vector3(0,groundHeight-sourceFloor,0));
   const anchor=previous?.stance?new THREE.Vector3(...previous.anchor):null;
   const outside=anchor?anchor.distanceTo(feasible(path,leg,hip,anchor)):0;
   const otherSupport=legs.some(other=>other!==leg&&state.feet[other.name]?.stance);
   if(stance&&previous?.stance&&otherSupport&&(outside>1e-8||seatedHip.distanceTo(anchor)>leg.reach*.9)){
    let skip=0;while(leg.stance[(index+skip)%leg.stance.length])skip++;
    state.legTimes[leg.name]+=(skip-(f-index))/walking.fps;clock=state.legTimes[leg.name];f=phase(clock);index=(index+skip)%leg.stance.length;stance=false;earlyLift=true;
    load(localPose(baseFrame(state.baseTime,path)));
   }
   const source=at(leg.chain[3]);source.y+=groundHeight-leg.sourceGround;
   let target,plan=previous?.step??null,release=previous?.release??null,releaseTime=previous?.releaseTime??clock;
   // Use the same retained landing offset as the approaching swing. The
   // current torso plus independently sampled limb can have another toe pose.
   const landingNow=()=>feasible(path,leg,at(leg.chain[0]),leg.samples[index].clone().applyAxisAngle(axis,Math.atan2(path.direction[0],path.direction[1])).add(at(leg.chain[0])));
   if(stance){
    target=previous?.stance?new THREE.Vector3(...previous.anchor):plan?landingNow():feasible(path,leg,at(leg.chain[0]),source);
    plan=null;release=null;
   }else{
    const count=leg.stance.length;let before=0,after=1;
    while(!leg.stance[(index-before+count)%count])before++;
    while(!leg.stance[(index+after)%count])after++;
    const duration=(before-1+after)/walking.fps,u=(before-1+f-index)/(before-1+after),remaining=(after-(f-index))/walking.fps;
    const landingIndex=(index+after)%count,yaw=Math.atan2(path.direction[0],path.direction[1]);
    const landing=leg.samples[landingIndex].clone().applyAxisAngle(axis,yaw).add(at(leg.chain[0]));
    // Predict the attachment at touchdown from accepted travel per unit of
    // this leg's phase; project that prediction into its current workspace.
    const velocity=plan?.velocity??state.phaseVelocities?.[leg.name];
    if(velocity)landing.add(new THREE.Vector3(velocity[0]*remaining,0,velocity[1]*remaining));
    const end=feasible(path,leg,at(leg.chain[0]),landing);
    if(!plan||previous?.stance){
     const start=previous?new THREE.Vector3(...previous.target):source.clone().setY(groundHeight);
     plan={start:start.toArray(),landing:end.toArray(),velocity:velocity?[...velocity]:[0,0]};release=start.clone().sub(source).toArray();releaseTime=clock-u*duration;
    }
    plan.landing=end.toArray();
    const weight=u*u*(3-2*u);target=feasible(path,leg,at(leg.chain[0]),new THREE.Vector3(...plan.start).lerp(end,weight));
    target.y=groundHeight+Math.max(0,source.y-groundHeight)*Math.sin(Math.PI*u);
   }
   state.feet[leg.name]={stance,earlyLift,anchor:stance?target.toArray():null,release,releaseTime,target:target.toArray(),step:plan,phase:f/(walking.frames-1)};
  }
 }
 function restore(value){
  if(!validGrounding(value,groundHeight))throw Error('Invalid grounded walk snapshot');
  if(value.gait!==gait)throw Error('Grounded gait differs from snapshot');
  if(gait)for(const {name,group,stance} of legs){
   if(!value.phaseVelocities?.[name])throw Error('Incomplete grounded velocity snapshot');
   const foot=value.feet[name],step=foot.step;
   if(value.legTimes[name]!==value[group+'Time']||!Number.isFinite(foot.stance?foot.until:step.until)||
    !foot.stance&&(!Number.isInteger(step.index)||!stance[step.index]||!Number.isFinite(step.excess)||step.excess<0||
     !Number.isFinite(step.duration)||!Number.isFinite(step.elapsed)||step.elapsed<0||step.elapsed>=step.duration))
    throw Error('Invalid grounded gait snapshot');
  }
  state=structuredClone(value);
  state.velocities??={};
 }
 // Only original, unstarted geometry recipes can seed the alternative.
 // Zero clocks can also describe a completed physical hold.
 function legacySeed(s){
  return s?.gait===undefined&&time===0&&s?.baseTime===0&&s.frontTime===0&&s.rearTime===0&&
   validGrounding(s,groundHeight)&&groundedLegNames.every(n=>{
    const f=s.feet[n];
    return s.legTimes[n]===0&&f.until===undefined&&(f.stance||f.step.until===undefined&&f.step.duration===undefined&&f.release!=null);
   });
 }
 if(snapshot===undefined||gait&&legacySeed(snapshot))update(initial);
 else restore(snapshot);
 function advance(from,to,baseTime=state.baseTime,activeSeconds=0){
  if(!Number.isFinite(activeSeconds)||activeSeconds<0)throw Error('Grounded walk needs finite nonnegative active time');
  if(activeSeconds<=64*Number.EPSILON*Math.max(1,...legs.map(leg=>Math.abs(state.legTimes[leg.name]))))activeSeconds=0;
  const yaw=p=>Math.atan2(p.direction[0],p.direction[1]),start=yaw(from),delta=Math.atan2(Math.sin(yaw(to)-start),Math.cos(yaw(to)-start));
  const pendingSwing=()=>legs.some(l=>!state.feet[l.name].stance);
  if(Math.hypot(...to.position.map((v,i)=>v-from.position[i]))===0&&delta===0&&(!activeSeconds||!pendingSwing()))return;
  const sourceYaw=Math.atan2(forward[0],forward[1]);
  const hip=(path,leg)=>new THREE.Vector3(...leg.offset).applyAxisAngle(new THREE.Vector3(0,1,0),yaw(path)-sourceYaw).add(new THREE.Vector3(path.position[0],0,path.position[1]));
  // Resolve each source-frame-sized phase increment, including delayed ticks.
  const bound=Math.hypot(...to.position.map((v,i)=>v-from.position[i]))+Math.abs(delta)*Math.max(...legs.map(l=>Math.hypot(l.offset[0],l.offset[2])));
  // A floating-point remainder is not a new contact decision. Scale the
  // threshold to coordinate arithmetic, far below meaningful foot travel.
  const roundoff=64*Number.EPSILON*Math.max(1,...from.position.map(Math.abs),...to.position.map(Math.abs),...legs.flatMap(l=>l.offset.map(Math.abs)));
  if(bound<=roundoff&&(!activeSeconds||!pendingSwing()))return;
  const steps=Math.max(1,Math.ceil(Math.max(bound/speed,activeSeconds)*walking.fps));let previous=from;
  for(let step=1;step<=steps;step++){
   // A delayed stationary callback only finishes the pending handoff. Once
   // every foot lands, further catch-up must not trigger another release.
   if(bound<=roundoff&&!pendingSwing())break;
   const t=step/steps,angle=start+delta*t,next={target:to.target,steeringDirection:to.steeringDirection,position:to.position.map((v,i)=>from.position[i]+(v-from.position[i])*t),direction:[Math.sin(angle),Math.cos(angle)]};
   for(const leg of legs){const v=hip(next,leg).sub(hip(previous,leg));if(v.length()>64*Number.EPSILON*Math.max(1,...next.position.map(Math.abs),...leg.offset.map(Math.abs)))state.velocities[leg.name]=[v.x,v.z];}
   const increments={};
   for(const name of ['front','rear']){
    const pair=legs.filter(l=>l.group===name),distance=pair.reduce((sum,l)=>sum+hip(previous,l).distanceTo(hip(next,l)),0)/pair.length;
    increments[name]=bound<=roundoff?0:distance/speed;
    state[name+'Time']+=increments[name];
    for(const leg of pair){
     // A swing already in flight completes on active time even when support
     // holds the body. Stance remains clocked by accepted body travel.
     const phaseAdvance=gait?increments[name]:state.feet[leg.name].stance?distance/speed:Math.max(distance/speed,activeSeconds/steps);
     state.legTimes[leg.name]+=phaseAdvance;
     if(phaseAdvance>0){
      const v=hip(next,leg).sub(hip(previous,leg)),velocity=[v.x/phaseAdvance,v.z/phaseAdvance];
      // Let a turn redirect the expected landing over a steering allowance
      // of travel. An infinitesimal reversal must not flip the whole lead.
      if(gait){
       const prior=state.phaseVelocities[leg.name];
       const weight=-Math.expm1(-distance/(.1*leg.reach));
       for(let k=0;k<2;k++)velocity[k]=prior[k]+weight*(velocity[k]-prior[k]);
      }
      (state.phaseVelocities??={})[leg.name]=velocity;
     }
    }
   }
   state.baseTime+=(baseTime-state.baseTime)/(steps-step+1);update(next,activeSeconds/steps,increments,previous);previous=next;
  }
 }
 function frame(base){
  const pose=localPose(base);pose.actorMatrix=new THREE.Matrix4().makeTranslation(0,groundHeight-sourceFloor,0).multiply(new THREE.Matrix4().fromArray(base.actorMatrix)).toArray();load(pose);const diagnostics={};
  // Use the moving pelvis, not the world axes, to define the neutral plane.
  // Determine the sign from the source so the same rule works on either side.
  let across;
  if(hindLegSolver||gait){
   const left=legs[2],right=legs[3];
   const span=new THREE.Vector3(...left.offset).sub(new THREE.Vector3(...right.offset));
   const sign=span.x*forward[1]-span.z*forward[0]<0?-1:1;
   across=at(left.chain[0]).sub(at(right.chain[0])).normalize().multiplyScalar(sign);
  }
  for(const leg of legs){
   // A planted wrist can cross the upper-arm direction while turning.
   // Preserve the source elbow bend just as geometry does for the knee.
   const mode=leg.group==='rear'?hindLegSolver:gait?'geometry':undefined;
   diagnostics[leg.name]=solveLegTarget({THREE,chain:leg.chain,target:new THREE.Vector3(...state.feet[leg.name].target),mode,across});
  }
  const rows=pose.bones.map(row=>{const bone=bones.get(row.name);bone.updateMatrix();return {...row,localMatrix:bone.matrix.toArray(),worldMatrix:bone.matrixWorld.toArray()};});
  return {...pose,bones:rows,grounding:{space:'authored-placement',feet:diagnostics}};
 }
 function turnScale(path){
  load(localPose(baseFrame(state.baseTime,path)));
  let strain=0;
  for(const leg of legs){
   const foot=state.feet[leg.name];if(!foot.stance)continue;
   const local=coordinates(path,at(leg.chain[0]),new THREE.Vector3(...foot.anchor));
   const lateral=(leg.lateral[0]+leg.lateral[1])/2,longitudinal=(leg.longitudinal[0]+leg.longitudinal[1])/2;
   strain=Math.max(strain,Math.abs(local.x-lateral)/((leg.lateral[1]-leg.lateral[0])/2),Math.abs(local.z-longitudinal)/((leg.longitudinal[1]-leg.longitudinal[0])/2));
  }
  // Smoothly ease turning near a support boundary. A positive rate permits
  // the release/handoff clock to progress even during an in-place pivot.
  return 1/(1+strain**4);
 }
 function setGroundHeight(next){
  if(!Number.isFinite(next))throw Error('Grounded walk requires an explicit flat support height');
  const delta=next-groundHeight;if(delta===0)return false;groundHeight=next;state.groundHeight=next;
  for(const leg of legs){leg.ground=next;const foot=state.feet[leg.name];foot.target[1]+=delta;if(foot.anchor)foot.anchor[1]+=delta;if(foot.step){foot.step.start[1]+=delta;foot.step.landing[1]+=delta;}}
  return true;
 }
 return {advance,frame,restore,setGroundHeight,turnScale,snapshot:()=>structuredClone(state),read:()=>({...structuredClone(state),...(hindLegSolver?{hindLegSolver}:{}),space:'authored-placement',support:'explicit flat-ground foot targets',bodySeatingOffset:groundHeight-sourceFloor,ground:legs.map(l=>({name:l.name,height:l.ground}))})};
}
