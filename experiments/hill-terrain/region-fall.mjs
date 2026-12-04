import * as C from '../../node_modules/cannon-es/dist/cannon-es.js';
import {buildConvexRock} from './rock-geometry.mjs';
import {rockMoments} from './volume-model.mjs';
import {bedObstruction} from './headland-pulse.mjs';

function vec(a){return new C.Vec3(...a);}
// Clip each terrain triangle to the joint footprint. The difference between
// its surface and a plane is linear, so its maximum lies at a clipped vertex.
function jointSeat(g,i,half,c,s,sx,sz){
 const n=g.n,ix=i%n,iz=Math.floor(i/n),r=Math.hypot(half[0],half[2]);
 const rx=Math.ceil(r/g.dx),rz=Math.ceil(r/g.dz),contacts=[];
 let seat=0;
 function vertex(j){
  const x=(j%n-ix)*g.dx,z=(Math.floor(j/n)-iz)*g.dz;
  return [c*x+s*z,c*z-s*x,g.heights[j]-g.heights[i]-sx*x-sz*z];
 }
 function clip(poly,k,sign,limit){
  const out=[];
  for(let b=0;b<poly.length;b++){
   const a=poly[(b+poly.length-1)%poly.length],v=poly[b];
   const da=limit-sign*a[k],db=limit-sign*v[k];
   if((da<0)!==(db<0))out.push(a.map((u,j)=>u+(v[j]-u)*da/(da-db)));
   if(db>=0)out.push(v);
  }
  return out;
 }
 for(let z=Math.max(0,iz-rz);z<Math.min(n-1,iz+rz);z++)for(let x=Math.max(0,ix-rx);x<Math.min(n-1,ix+rx);x++){
  const j=z*n+x;
  for(const ids of [[j,j+1,j+n],[j+1,j+n,j+n+1]]){
   let poly=ids.map(vertex);
   for(const sign of [-1,1]){poly=clip(poly,0,sign,half[0]);poly=clip(poly,1,sign,half[2]);}
   if(poly.length<3)continue;
   const rise=Math.max(...poly.map(p=>p[2]));seat=Math.max(seat,rise);contacts.push({ids,rise});
  }
 }
 return {seat,contacts};
}
export function jointBlock(g,i,half,azimuth,parent){
 const x=g.x0+(i%g.n)*g.dx,z=g.z0+Math.floor(i/g.n)*g.dz,y=g.heights[i];
 const sx=(g.heights[i+1]-g.heights[i-1])/(2*g.dx),sz=(g.heights[i+g.n]-g.heights[i-g.n])/(2*g.dz);
 const c=Math.cos(azimuth),s=Math.sin(azimuth);
 const {seat,contacts}=jointSeat(g,i,half,c,s,sx,sz);
 const top=parent.top-y;
 // Test for an empty intersection before constructing the convex remnant.
 const delta=Math.abs((parent.sx-sx)*c+(parent.sz-sz)*s)*half[0]+Math.abs((parent.sz-sz)*c-(parent.sx-sx)*s)*half[2];
 if(top+delta<=seat+.001||top-parent.thickness-delta>=seat+2*half[1]-.001)return null;
 const planes=[[c,0,s,half[0]],[-c,0,-s,half[0]],[-s,0,c,half[2]],[s,0,-c,half[2]],
  [sx,-1,sz,-seat],[-sx,1,-sz,seat+2*half[1]],[-parent.sx,1,-parent.sz,top],[parent.sx,-1,parent.sz,parent.thickness-top]];
 const shape=buildConvexRock(planes),m=rockMoments(shape,2500);
 const solid=buildConvexRock(planes.map(([a,b,c,d])=>[a,b,c,d-a*m.center[0]-b*m.center[1]-c*m.center[2]]));
 return {i,solid,contactCeilings:contacts.map(({ids,rise})=>({ids,gap:seat-rise})),id:'joint-'+i,mass:m.mass,pose:[x+m.center[0],y+m.center[1],z+m.center[2],0,0,0,1]};
}
function collider(solid){
 const vertices=[],indices=new Map();
 const faces=solid.faces.map(face=>face.vertices.map(p=>{
  const key=p.join(',');
  if(!indices.has(key)){indices.set(key,vertices.length);vertices.push(vec(p));}
  return indices.get(key);
 }));
 return new C.ConvexPolyhedron({vertices,faces});
}
export function obstruction(g,blocks,poses){
 const indices=blocks.map((_,i)=>i).filter(i=>poses[i]);
 return bedObstruction(g,indices.map(i=>blocks[i]),indices.map(i=>poses[i]),indices.map(()=>false),g);
}
export function settleBlocks(g,blocks,released,notify=()=>{}){
 const world=new C.World({gravity:new C.Vec3(0,-9.81,0),allowSleep:true});
 world.broadphase=new C.SAPBroadphase(world);
 world.solver.iterations=12;world.defaultContactMaterial.friction=.48;
 world.defaultContactMaterial.restitution=.03;
 // Cannon's heightfield local Z points up. Cycling all three axes retains
 // the same triangle diagonal used by the terrain mesh and vertical queries.
 const rows=Array.from({length:g.n},(_,z)=>Array.from(g.heights.slice(z*g.n,(z+1)*g.n)));
 const terrain=new C.Body({mass:0,shape:new C.Heightfield(rows,{elementSize:g.dx})});
 terrain.quaternion.set(-.5,-.5,-.5,.5);terrain.position.set(g.x0,0,g.z0);world.addBody(terrain);
 const bodies=blocks.map((block,i)=>{
  const body=new C.Body({mass:released[i]?block.mass:0,shape:collider(block.solid),allowSleep:true});
  body.position.set(...block.pose.slice(0,3));body.quaternion.set(...block.pose.slice(3));
  body.sleepSpeedLimit=.09;body.sleepTimeLimit=.55;world.addBody(body);return body;
 });
 // A contact solver can alternate vertical velocities at a stable pose.
 // Sleep on continuous support and a bounded swept shape as well as Cannon's
 // velocity criterion. A sliding, rotating or unsupported slab stays active.
 const anchors=new Map(),supported=new Set(),floor=g.heights.reduce((a,b)=>Math.min(a,b),Infinity);
 const gone=new Set(),history=[];
 const poses=()=>bodies.map((b,i)=>gone.has(i)?null:[...b.position.toArray(),...b.quaternion.toArray()]);
 history.push(poses());let step=0;
 while(bodies.some((b,i)=>released[i]&&!gone.has(i)&&b.sleepState!==C.Body.SLEEPING)){
  world.step(1/90);step++;supported.clear();
  for(const contact of world.contacts){
   if(contact.ni.y<-.4)supported.add(contact.bi);
   if(contact.ni.y>.4)supported.add(contact.bj);
  }
  for(let i=0;i<bodies.length;i++){
   const b=bodies[i];if(!released[i]||gone.has(i))continue;
   if(!Number.isFinite(b.position.lengthSquared()+b.quaternion.w))throw Error('Nonfinite rockfall state');
   const r=b.boundingRadius,p=b.position;
   if(p.y+r<floor||p.x+r<g.x0||p.x-r>g.x0+(g.n-1)*g.dx||p.z+r<g.z0||p.z-r>g.z0+(g.n-1)*g.dz){
    world.removeBody(b);gone.add(i);anchors.delete(b);continue;
   }
   if(!supported.has(b)||b.sleepState===C.Body.SLEEPING){anchors.delete(b);continue;}
   const a=anchors.get(b),q=b.quaternion;
   const dot=a?Math.abs(q.x*a.q.x+q.y*a.q.y+q.z*a.q.z+q.w*a.q.w):0;
   const swept=a?p.distanceTo(a.p)+2*r*Math.sqrt(Math.max(0,1-dot*dot)):Infinity;
   if(swept>.004){
    anchors.set(b,{p:p.clone(),q:q.clone(),step});
   }else if(step-a.step>=90){
    b.sleep();anchors.delete(b);
   }
  }
  if(step%9===0)history.push(poses());
  if(step%900===0)notify(step/90);
 }
 const final=poses();history.push(final);
 return {final,history,seconds:step/90,exported:[...gone],backend:'cannon-es 0.20.0'};
}
