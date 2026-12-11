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

// One contact world for the history. Intact rock supplies static boundaries.
// A compound keeps the surviving joints within a detached fragment.
export function depositWorld(staticParts) {
  const world=new C.World({gravity:new C.Vec3(0,-9.81,0),allowSleep:true});
  world.broadphase=new C.SAPBroadphase(world);
  world.solver.iterations=16;
  world.defaultContactMaterial.friction=.60;
  world.defaultContactMaterial.restitution=0;
  const terrain=new Map(),bodies=new Map();
  function place(part) {
    const body=new C.Body({mass:0,position:new C.Vec3(...part.center),shape:collider(part)});
    world.addBody(body);terrain.set(part.id,body);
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
  function settle(record) {
    const quiet=new Map();
    for(let step=0;[...bodies.values()].some(({body})=>body.sleepState!==C.Body.SLEEPING);step++){
      if(step>=90*60)throw Error('Deposit still moving after 60 simulated seconds; no resting state recorded');
      if(step%6===0)record();
      world.step(1/90);
      const touching=new Set();
      for(const c of world.contacts){
        if(c.ni.y<-.25)touching.add(c.bi);
        if(c.ni.y>.25)touching.add(c.bj);
      }
      for(const [id,{body}] of bodies){
        if(body.position.y < -15){world.removeBody(body);bodies.delete(id);continue;}
        if(body.sleepState===C.Body.SLEEPING)continue;
        if(!touching.has(body)){quiet.delete(body);continue;}
        const anchor=quiet.get(body);
        if(!anchor||sweptDistance(body,anchor)>.003){
          quiet.set(body,{position:body.position.clone(),rotation:body.quaternion.clone(),step});
        }else if(step-anchor.step>=90){body.sleep();}
      }
    }
  }
  staticParts.forEach(place);
  return {detach,settle,snapshot,replace(part){remove(part.id);place(part);}};
}
