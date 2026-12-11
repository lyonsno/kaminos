import * as C from '../../node_modules/cannon-es/dist/cannon-es.js';

function collider(part) {
  return new C.ConvexPolyhedron({
    vertices: part.vertices.map(p => new C.Vec3(...p.map((v,i) => v-part.center[i]))),
    faces: part.faces
  });
}

function sweptDistance(body, anchor) {
  const a=body.quaternion,b=anchor.rotation;
  const dot=a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w;
  return body.position.distanceTo(anchor.position)+2*body.boundingRadius*Math.sqrt(Math.max(0,1-dot*dot));
}

// Keep Cannon's actual manifold and two tangents together. Its default
// friction limit uses body weight per contact, even on an unloaded side wall.
class RockNarrowphase extends C.Narrowphase {
  createFrictionEquationsFromContact(normal,out) {
    const start=out.length,created=super.createFrictionEquationsFromContact(normal,out);
    normal.tangents=created?[out[start],out[start+1]]:[];
    return created;
  }
}

// The deposit world contains contact constraints only. Project the two
// tangential impulses onto the Coulomb disk of their current normal impulse.
class RockContactSolver extends C.Solver {
  solve(dt,world) {
    for(const body of world.bodies){
      body.updateSolveMassProperties();body.vlambda.setZero();body.wlambda.setZero();
    }
    const contacts=this.equations.filter(eq=>eq instanceof C.ContactEquation);
    function prepare(eq){
      eq.rockImpulse=0;eq.rockB=eq.computeB(dt);eq.rockInvC=1/eq.computeC();
    }
    function proposed(eq){
      return eq.rockImpulse+(eq.rockB-eq.computeGWlambda()-eq.eps*eq.rockImpulse)*eq.rockInvC;
    }
    function apply(eq,next){
      eq.addToWlambda(next-eq.rockImpulse);eq.rockImpulse=next;
    }
    for(const n of contacts){
      prepare(n);
      for(const t of n.tangents){
        // Keep numerical slip compliance small for multi-tonne compounds.
        t.eps=Math.min(t.eps,.01*(t.bi.invMass+t.bj.invMass));prepare(t);
      }
    }
    for(let it=0;it<this.iterations;it++)for(const n of contacts){
      apply(n,Math.max(0,Math.min(n.maxForce,proposed(n))));
      const [a,b]=n.tangents;if(!a||!b)continue;
      const x=proposed(a),y=proposed(b),length=Math.hypot(x,y);
      const bound=world.defaultContactMaterial.friction*n.rockImpulse;
      const scale=length>bound?bound/length:1;
      apply(a,x*scale);apply(b,y*scale);
    }
    for(const n of contacts)for(const eq of [n,...n.tangents])eq.multiplier=eq.rockImpulse/dt;
    for(const body of world.bodies){
      body.vlambda.vmul(body.linearFactor,body.vlambda);body.velocity.vadd(body.vlambda,body.velocity);
      body.wlambda.vmul(body.angularFactor,body.wlambda);body.angularVelocity.vadd(body.wlambda,body.angularVelocity);
    }
    return this.iterations;
  }
}

function forceOnB(contact) {
  const force=contact.ni.scale(contact.multiplier);
  for(const t of contact.tangents)force.addScaledVector(t.multiplier,t.t,force);
  return force;
}

// One contact world for the history. Intact rock supplies static boundaries.
// A compound keeps the surviving joints within a detached fragment.
export function depositWorld(staticParts) {
  // Only supported fragments that pass the swept-distance window may sleep.
  // Body-level wake on collision remains enabled.
  const world=new C.World({gravity:new C.Vec3(0,-9.81,0),allowSleep:false,solver:new RockContactSolver()});
  world.narrowphase=new RockNarrowphase(world);
  world.broadphase=new C.SAPBroadphase(world);
  world.solver.iterations=16;
  world.defaultContactMaterial.friction=.60;
  world.defaultContactMaterial.restitution=0;
  const terrain=new Map(),bodies=new Map(),capIDs=new WeakMap();
  const carriedLoads=new Map();
  function place(part) {
    const body=new C.Body({mass:0,position:new C.Vec3(...part.center),shape:collider(part)});
    world.addBody(body);terrain.set(part.id,body);
    if(part.kind==='cap')capIDs.set(body,part.id);
  }
  function remove(id) {
    const prior=terrain.get(id);
    prior.updateAABB();
    // A sleeping contact with a disappearing support receives no collision
    // signal. Wake deposits intersecting its old bounds, including just-touching.
    const box=prior.aabb.clone();
    for(const key of ['x','y','z']){box.lowerBound[key]-=.005;box.upperBound[key]+=.005;}
    for(const {body} of bodies.values()){
      body.updateAABB();if(body.aabb.overlaps(box))body.wakeUp();
    }
    world.removeBody(prior);terrain.delete(id);
  }
  function detach(parts) {
    for(const part of parts)remove(part.id);
    const mass=parts.reduce((v,s)=>v+s.mass,0);
    const origin=[0,1,2].map(k=>parts.reduce((v,s)=>v+s.center[k]*s.mass,0)/mass);
    const body=new C.Body({mass,position:new C.Vec3(...origin),allowSleep:true});
    for(const s of parts)body.addShape(collider(s),new C.Vec3(...s.center.map((v,k)=>v-origin[k])));
    world.addBody(body);bodies.set(parts[0].id,{body,parts,origin});
  }
  function snapshot() {
    return [...bodies.values()].map(({body,parts,origin})=>({
      ids:parts.map(s=>s.id),origin,pose:[...body.position.toArray(),...body.quaternion.toArray()]
    }));
  }
  // The attached model has one downward displacement and two slopes per
  // panel. Project the measured contact reaction onto those three coordinates by
  // virtual work, retaining the moment of a side impact above/below the centre.
  function supportLoads(awake) {
    for(const body of awake)carriedLoads.delete(body);
    const fresh=new Map();
    for(const c of world.contacts) {
      if(!c.enabled||!(c.multiplier>0))continue;
      const onA=capIDs.has(c.bi),cap=onA?c.bi:c.bj,id=capIDs.get(cap);
      if(id===undefined)continue;
      const moving=onA?c.bj:c.bi,r=onA?c.ri:c.rj;
      const sign=onA?-1:1;
      const force=forceOnB(c);
      const down=-sign*force.y;
      if(!fresh.has(moving))fresh.set(moving,new Map());
      const map=fresh.get(moving),load=map.get(id)??[0,0,0];
      load[0]+=down;
      load[1]+=down*r.x+sign*force.x*r.y;
      load[2]+=down*r.z+sign*force.z*r.y;
      map.set(id,load);
    }
    for(const [body,map] of fresh)carriedLoads.set(body,map);
    const result=new Map();
    for(const map of carriedLoads.values())for(const [id,load] of map){
      if(!terrain.has(id))continue;
      const total=result.get(id)??[0,0,0];
      for(let axis=0;axis<3;axis++)total[axis]+=load[axis];
      result.set(id,total);
    }
    return result;
  }
  function settle(record,transfer) {
    const quiet=new Map();
    for(let step=0;[...bodies.values()].some(({body})=>body.sleepState!==C.Body.SLEEPING);step++){
      if(step>=90*60)throw Error('Deposit still moving after 60 simulated seconds; no resting state recorded');
      if(step%6===0)record();
      const awake=[...bodies.values()].map(b=>b.body).filter(b=>b.sleepState!==C.Body.SLEEPING);
      world.step(1/90);
      const touching=new Set();
      for(const c of world.contacts){
        if(!c.enabled||!(c.multiplier>0))continue;
        // A jammed piece can be supported by friction on steep side walls.
        const up=forceOnB(c).y;
        if(up<0)touching.add(c.bi);
        if(up>0)touching.add(c.bj);
      }
      for(const [id,{body}] of bodies){
        if(body.position.y < -15){world.removeBody(body);bodies.delete(id);carriedLoads.delete(body);continue;}
        if(body.sleepState===C.Body.SLEEPING)continue;
        if(!touching.has(body)){quiet.delete(body);continue;}
        const anchor=quiet.get(body);
        if(!anchor||sweptDistance(body,anchor)>.003){
          quiet.set(body,{position:body.position.clone(),rotation:body.quaternion.clone(),step});
        }else if(step-anchor.step>=90){body.sleep();}
      }
      transfer(supportLoads(awake));
    }
  }
  staticParts.forEach(place);
  return {detach,settle,snapshot,replace(part){remove(part.id);place(part);}};
}
