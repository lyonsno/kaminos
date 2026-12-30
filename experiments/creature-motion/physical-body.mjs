import * as CANNON from '../../node_modules/cannon-es/dist/cannon-es.js';

const motorStep=1/120;
export const physicalInterval=.08;
const v=p=>new CANNON.Vec3(...p),sub=(a,b)=>a.map((x,i)=>x-b[i]);
const rotate=(p,a)=>[Math.cos(a)*p[0]+Math.sin(a)*p[2],p[1],-Math.sin(a)*p[0]+Math.cos(a)*p[2]];
function updateCompoundInertia(body){
 const inertia=[0,0,0];
 if(body.mass)body.shapes.forEach((s,i)=>{const m=s.radius**3,r=body.shapeOffsets[i];inertia[0]+=m*(.4*s.radius**2+r.y*r.y+r.z*r.z);inertia[1]+=m*(.4*s.radius**2+r.x*r.x+r.z*r.z);inertia[2]+=m*(.4*s.radius**2+r.x*r.x+r.y*r.y);});
 body.inertia.set(...inertia);body.invInertia.set(...inertia.map(x=>x?1/x:0));body.updateInertiaWorld(true);
}
// Only the world-space XZ drive and yaw survive between solves. Positions,
// inertia and articulation are constructed from the current posed creature.
export function checkedMotorState(motor){
 const {vx,vz,yawRate,turn}=motor??{};
 const {rate,x,z}=turn??{};
 if(![vx,vz,yawRate,rate,x,z].every(Number.isFinite))throw Error('Invalid physical motor state');
 return {vx,vz,yawRate,turn:{rate,x,z}};
}

function contactGeometry(shapes){
 if(!shapes.length)throw Error('Physical body requires explicit contact shapes');
 const spheres=shapes.flatMap(s=>{if(!(s.radius>0)||![...s.a,...s.b,s.radius].every(Number.isFinite))throw Error('Invalid physical sphere/capsule');const n=Math.ceil(Math.hypot(...sub(s.b,s.a))/s.radius);return Array.from({length:n+1},(_,i)=>({point:s.a.map((x,j)=>x+(s.b[j]-x)*(n?i/n:0)),radius:s.radius}));});
 const mass=spheres.reduce((n,s)=>n+s.radius**3,0),center=[0,1,2].map(j=>spheres.reduce((n,s)=>n+s.point[j]*s.radius**3,0)/mass);
 return {spheres,mass,center,minimum:Math.min(...spheres.map(s=>s.radius))};
}
const spacingFor=rows=>rows.reduce((r,p)=>Math.min(r,p.minimum),Infinity)*.2;
function checkStep(remaining,h){
 if(!(remaining-h<remaining))throw Error('Physical substep is below clock resolution');
}
// Check only the incoming drive, before future commands and articulation.
// Even a stationary neighbor can set the resolution of the shared world.
export function checkRestartClock(rows){
 const bodies=[];
 for(const {shapes,pivot,motor} of rows){
  if(!shapes.length){
   if(motor)throw Error('Physical motor requires a body with contact shapes');
   continue;
  }
  bodies.push({...contactGeometry(shapes),pivot,motor});
 }
 const spacing=spacingFor(bodies);
 for(const {motor,spheres,center,pivot} of bodies){
  if(!motor)continue;
  const {vx,vz,yawRate,turn}=motor;
  const radius=Math.max(...spheres.map(s=>Math.hypot(...sub(s.point,center))+s.radius));
  const arm=Math.hypot(center[0]-pivot[0],center[2]-pivot[2]);
  const linear=Math.hypot(vx-turn.x,vz-turn.z);
  const speed=linear+Math.abs(turn.rate)*arm+Math.abs(yawRate)*radius;
  // Large cancelling components must also remain representable individually.
  const fastest=Math.max(speed,Math.hypot(vx,vz),Math.hypot(turn.x,turn.z),Math.abs(turn.rate)*radius);
  if(fastest>0)checkStep(physicalInterval,spacing/fastest);
 }
}

// Upright physical bodies, coupled by the engine's contact equations. Animation
// supplies a velocity drive, not an imposed pose. Dense flesh stays on WebGPU.
export function createPhysicalEncounterWorld(initialMotors=[]){
 const world=new CANNON.World({gravity:new CANNON.Vec3(0,0,0)}),bodies=new Map(),turns=new WeakMap();
 const pending=new Map(initialMotors.map(([id,motor])=>[id,checkedMotorState(motor)]));
 function motorState(id){
  if(pending.has(id))return checkedMotorState(pending.get(id));
  const body=bodies.get(id),turn=turns.get(body);
  if(!turn)return undefined;
  return checkedMotorState({vx:body.velocity.x,vz:body.velocity.z,yawRate:body.angularVelocity.y,turn});
 }
 function forget(id){
  pending.delete(id);
  const body=bodies.get(id);
  if(body){world.removeBody(body);bodies.delete(id);}
 }
 world.solver.iterations=30;world.solver.tolerance=1e-8;
 world.defaultContactMaterial.friction=.15;world.defaultContactMaterial.restitution=0;
 // Cannon accounts for root linear/angular velocity, but not animated offsets
 // inside a compound. Supply their prescribed normal velocity to its contact
 // equation so a moving chest support pushes back before deep penetration.
 const shapeVelocity=new Map(),solveContacts=world.solver.solve;
 world.solver.solve=function(dt,space){
  for(const c of space.contacts){
   // Keep the penetration recovery time fixed when refining a step. Cannon
   // scales its position term as 1/dt, which can launch overlapping bodies
   // on a short remainder or retry. Keep the actual dt for forces and compliance.
   c.a*=dt/motorStep;
   c.computeB=contactRhs;
  }
  return solveContacts.call(this,dt,space);
 };
 function contactRhs(h){
   // 0.20's equal-shape resolver reverses the bodies while retaining the
   // original si/sj order. Resolve ownership, not positional correspondence.
   const sa=this.si.body===this.bi?this.si:this.sj,sb=this.sj.body===this.bj?this.sj:this.si;
   if(sa.body!==this.bi||sb.body!==this.bj)throw Error('Contact shape/body ownership differs from the engine contract');
   const a=this.bi.quaternion.vmult(shapeVelocity.get(sa)??new CANNON.Vec3());
   const b=this.bj.quaternion.vmult(shapeVelocity.get(sb)??new CANNON.Vec3());
   return CANNON.ContactEquation.prototype.computeB.call(this,h)-(1+this.restitution)*this.b*this.ni.dot(b.vsub(a));
 }
 let last={contacts:[],steps:0},disposed=false;
 function acceptedPose(p){const q=p.body.quaternion,yaw=2*Math.atan2(q.y,q.w),r=rotate(sub(p.motion.pivot,p.center),yaw),root=p.body.position.toArray().map((x,i)=>x+r[i]);return {pivot:[...p.motion.pivot],translation:sub(root,p.motion.pivot),angle:-yaw,axis:[0,-1,0]};}
 function solve(rows,commands,seconds){
  if(disposed)throw Error('Physical encounter world disposed');
  if(!Number.isFinite(seconds)||seconds<0)throw Error('Finite nonnegative physical time required');
  const requested=new Map(commands.map(c=>[c.id,c]));
  if(requested.size!==commands.length)throw Error('Duplicate body command');
  const ids=new Set(rows.map(r=>r.id));for(const id of bodies.keys())if(!ids.has(id))forget(id);
  const prepared=[];shapeVelocity.clear();
  for(const row of [...rows].sort((a,b)=>a.id.localeCompare(b.id))){
   const shapes=row.movementCores?.length?row.movementCores:row.capsules;
   if(!shapes?.length)throw Error('Physical body requires explicit contact shapes');
   const cmd=requested.get(row.id),motion=cmd?.motion??{pivot:[row.position[0],0,row.position[1]],translation:[0,0,0],angle:0};
   if(![...motion.pivot,...motion.translation,motion.angle].every(Number.isFinite)||motion.axis&&Math.hypot(...sub(motion.axis,[0,-1,0]))>1e-6)throw Error('Physical walking requires finite motion on the world horizontal plane');
   const {spheres,mass,center,minimum}=contactGeometry(shapes);
   const next=cmd?.nextBody?.movementCores?.length?cmd.nextBody.movementCores:null;
   if(next&&next.length!==shapes.length)throw Error('Physical articulation shape inventory changed');
   const offsets=spheres.map((s,i)=>next?rotate(sub(next[i].a,motion.pivot.map((x,j)=>x+motion.translation[j])),motion.angle).map((x,j)=>x+motion.pivot[j]-s.point[j]):[0,0,0]);
   let body=bodies.get(row.id);if(!body){body=new CANNON.Body({mass:1,linearDamping:0,angularDamping:0,allowSleep:false});body.linearFactor.set(1,0,1);body.angularFactor.set(0,1,0);bodies.set(row.id,body);world.addBody(body);}
   body.type=cmd?CANNON.Body.DYNAMIC:CANNON.Body.STATIC;body.mass=cmd?mass:0;
   body.position.copy(v(center));body.quaternion.set(0,0,0,1);
   for(const shape of [...body.shapes])body.removeShape(shape);
   for(const s of spheres)body.addShape(new CANNON.Sphere(s.radius),v(sub(s.point,center)));
   body.shapes.forEach((shape,i)=>shapeVelocity.set(shape,v(offsets[i].map(x=>seconds?x/seconds:0))));
   body.updateMassProperties();updateCompoundInertia(body);body.aabbNeedsUpdate=true;
   const restart=pending.get(row.id);
   if(restart){
    body.velocity.set(restart.vx,0,restart.vz);
    body.angularVelocity.set(0,restart.yawRate,0);
    turns.set(body,restart.turn);
    pending.delete(row.id);
   }
   if(!cmd){body.velocity.set(0,0,0);body.angularVelocity.set(0,0,0);turns.delete(body);}
   const turn=turns.get(body)??{rate:0,x:0,z:0};
   if(cmd)turns.set(body,turn);
   const arm=sub(center,motion.pivot),velocity=seconds?motion.translation.map(x=>x/seconds):[0,0,0],omega=seconds?-motion.angle/seconds:0;
   const radius=Math.max(...spheres.map((s,i)=>Math.max(Math.hypot(...sub(s.point,center)),Math.hypot(...sub(s.point,center).map((x,j)=>x+offsets[i][j])))+s.radius));
   const articulation=seconds?Math.max(...offsets.map(d=>Math.hypot(...d)))/seconds:0;
   prepared.push({journey:[],row,body,motion,center,velocity,omega,arm,turn,radius,minimum,articulation,offsets,starts:body.shapeOffsets.map(o=>o.clone()),active:Boolean(cmd)});
  }
  world.broadphase.dirty=true;
  let remaining=seconds,steps=0,interval=motorStep;const contacts=[];
  // A moving tip can strike a much smaller stationary neighbor. Resolve
  // onset at the receiver's scale as well as the moving body's own scale.
  const spacing=spacingFor(prepared);
  while(remaining>1e-12){
   // Resolve angular travel too: no endpoint-only rotation or fixed catch-up
   // cap. Each substep moves the fastest body tip less than 1/5 of a sphere.
   let h=Math.min(remaining,interval);
   for(const p of prepared){
    const {body,turn,omega,arm}=p,v=body.velocity;
    const linear=Math.max(Math.hypot(v.x-turn.x,v.z-turn.z),Math.hypot(...p.velocity));
    const orbital=Math.max(Math.abs(turn.rate),Math.abs(omega))*Math.hypot(arm[0],arm[2]);
    const speed=linear+orbital+Math.max(Math.abs(body.angularVelocity.y),Math.abs(omega))*p.radius+p.articulation;
    if(speed>0)h=Math.min(h,spacing/speed);
   }
   checkStep(remaining,h);
   for(const p of prepared)if(p.active){
    const t=(seconds-remaining+h)/seconds;
    for(let i=0;i<p.body.shapeOffsets.length;i++){const d=p.offsets[i],start=p.starts[i];p.body.shapeOffsets[i].set(start.x+d[0]*t,start.y+d[1]*t,start.z+d[2]*t);}
    p.body.updateBoundingRadius();updateCompoundInertia(p.body);p.body.aabbNeedsUpdate=true;
    // Drive translation at the requested pivot. The center of mass also has
    // to turn about it. Damping that circular motion as straight travel makes
    // a front-heavy animal walk forward even when only yaw is requested.
    const {body,velocity,arm,omega,turn}=p,gain=1/(.08+h);
    // Only the driven part of yaw contributes. A hit can independently
    // spin or push the body, and both impulses retain their finite decay.
    const rate=turn.rate+(omega-turn.rate)*gain*h;
    const q=body.quaternion,r=rotate(arm,2*Math.atan2(q.y,q.w));
    // Cannon integrates yaw by 2 atan(rate*h/2). Use its exact arc chord
    // per second, including on a shortened final substep.
    const half=rate*h/2,k=rate/(1+half*half);
    const x=k*(r[2]-half*r[0]),z=k*(-r[0]-half*r[2]);
    const ax=(velocity[0]-(body.velocity.x-turn.x))*gain+(x-turn.x)/h;
    const az=(velocity[2]-(body.velocity.z-turn.z))*gain+(z-turn.z)/h;
    body.force.set(body.mass*ax,0,body.mass*az);
    body.torque.set(0,body.inertia.y*(omega-body.angularVelocity.y)*gain,0);
    p.nextTurn={rate,x,z};
    p.vx=body.velocity.x;p.vz=body.velocity.z;p.spin=body.angularVelocity.y;
   }
   const time=world.time;
   world.step(h);
   // Contact can accelerate a stationary receiver beyond its pre-solve
   // speed bound. Retry the coupled interval before publishing any of it.
   if(world.contacts.length&&prepared.some(({body,radius,articulation})=>
    h*(body.velocity.length()+Math.abs(body.angularVelocity.y)*radius+articulation)>spacing)){
    for(const p of prepared)if(p.active){
     const b=p.body;
     b.position.copy(b.previousPosition);b.quaternion.copy(b.previousQuaternion);
     b.velocity.set(p.vx,0,p.vz);b.angularVelocity.set(0,p.spin,0);
    }
    world.time=time;world.stepnumber--;interval=h/2;continue;
   }
   for(const p of prepared)if(p.active)Object.assign(p.turn,p.nextTurn);
   interval=motorStep;remaining=Math.max(0,remaining-h);steps++;
   for(const p of prepared)p.journey.push({...acceptedPose(p),seconds:seconds-remaining});
   for(const c of world.contacts){const a=prepared.find(p=>p.body===c.bi),b=prepared.find(p=>p.body===c.bj);contacts.push({a:a.row.id,b:b.row.id,point:c.bi.position.vadd(c.ri).toArray(),normal:c.ni.toArray(),force:c.multiplier});}
  }
  const motions=new Map();for(const p of prepared)motions.set(p.row.id,{...acceptedPose(p),journey:p.journey});
  last={contacts,steps};return {motions,...last};
 }
 return {solve,motorState,forget,read:()=>({backend:'cannon-es-cpu',engineVersion:'0.20.0',degreesOfFreedom:'world-xz-and-yaw',...last,bodies:bodies.size,shapes:[...bodies].flatMap(([id,b])=>b.shapes.map((s,i)=>({id,position:b.pointToWorldFrame(b.shapeOffsets[i]).toArray(),radius:s.radius})))}),dispose(){disposed=true;pending.clear();for(const b of bodies.values())world.removeBody(b);bodies.clear();}};
}
