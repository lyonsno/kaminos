import {BODY_WORDS} from './material.mjs';

export const CHILDREN_PER_PACKET = 8;
export const FINE_CHILD_OFFSET = .49;
export const FINE_CHILD_RADIUS_RATIO = .5;
export const FINE_PACKET_YAW = 2.39996323;
const FINE_RELAXATION_STEPS = 10;
export const PACKING_CHANGE_TOLERANCE = .02;
const scale=(v,s)=>v.map(x=>x*s);
const add=(a,b)=>a.map((x,i)=>x+b[i]);
const sub=(a,b)=>a.map((x,i)=>x-b[i]);
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
const length=v=>Math.hypot(...v);
const bodyPosition=(state,id)=>Array.from(state.floats.subarray(id*BODY_WORDS,id*BODY_WORDS+3));

function coordinates(frame,position){
 const d=sub(position,frame.center),[a,b,c]=frame.edges;
 return [dot(d,cross(b,c)),dot(d,cross(c,a)),dot(d,cross(a,b))].map(x=>x/frame.det);
}
function world(frame,local){
 return local.reduce((p,x,i)=>add(p,scale(frame.edges[i],x)),frame.center);
}
function materialFrame(state,body,reconstruct=false){
 const attachment=state.attachments[body-state.mobileCount];
 if(attachment?.body!==body)return null;
 const center=bodyPosition(state,body);
 const [anchor,...other]=attachment.nodeIds.map(id=>bodyPosition(state,id));
 const edges=other.map(p=>sub(p,anchor));
 const det=dot(edges[0],cross(edges[1],edges[2]));
 const work=state.linkWords[(body-state.mobileCount)*16+15];
 const packing=state.material.tets[state.packetTets[body-state.mineralCount]]?.packing;
 if(!center.every(Number.isFinite)||!Number.isFinite(det)||!Number.isFinite(work)||!(packing>0&&packing<=1))return null;
 if(det>1e-16)return {center,edges,det,work,packing};
 if(!reconstruct)return null;
 // A collapsed or inverted tet has lost its orientation. The frozen packet
 // still owns a measured position, radius, mass and packing; resolve there.
 const radius=state.floats[body*BODY_WORDS+11];
 if(!(radius>0&&Number.isFinite(radius)))return null;
 return {center,edges:[[radius,0,0],[0,radius,0],[0,0,radius]],
  det:radius**3,work,packing,reconstructed:true};
}
export function fineWorld(state,group,child,frame=materialFrame(state,group.body)){
 return frame&&frame.det*group.orientation>0?world(frame,child.local):null;
}
function isCurrent(frame,group){
 const change=frame?frame.work-group.work:Infinity;
 return frame&&frame.det*group.orientation>0&&change>=0&&change<=group.tolerance
  &&Math.abs(frame.packing-group.packing)<=PACKING_CHANGE_TOLERANCE;
}
export function resumeFinePatch(state,groups){
 const current=[],needsSolve=[];
 for(const group of groups){
  const frame=materialFrame(state,group.body);
  if(isCurrent(frame,group)) current.push(group.body);
  else needsSolve.push(group.body);
 }
 return {current,needsSolve};
}

export function obstacleLobes(state,id){
 const o=id*BODY_WORDS,f=state.floats,center=bodyPosition(state,id);
 if(f[o+18]>1.5)return [{body:id,position:center,radius:f[o+11]}];
 const [x,y,z,w]=f.subarray(o+4,o+8);
 const axis=[1-2*(y*y+z*z),2*(x*y+w*z),2*(x*z-w*y)];
 return [0,1].map(i=>({body:id,position:add(center,scale(axis,f[o+16+i])),radius:f[o+(i===0?11:15)]}));
}

export function makeFineJob(state,tool,previous=[],include=null){
 const frozen=!tool&&!include;
 const disk=tool?tool.radius*1.12:Infinity, parents=[],chosen=new Set(),history=new Map(previous.map(group=>[group.body,group]));
 for(const {body} of state.attachments){
  const isExtra=include?.has(body);
  if(!tool&&include&&!isExtra)continue;
  const frame=materialFrame(state,body,frozen);
  if(!frame){
   if(frozen)throw Error('Cannot resolve damp material '+body+' from an invalid frozen frame');
   continue;
  }
  if(tool&&!isExtra&&Math.hypot(frame.center[0]-tool.position[0],frame.center[2]-tool.position[2])>disk)continue;
  const o=body*BODY_WORDS,radius=state.floats[o+11],mass=state.floats[o+23];
  const old=history.get(body);
  const resumed=Boolean(old&&!frame.reconstructed&&frame.det*old.orientation>0);
  // Packing represents remaining bulk volume per unit mass. Shrink the
  // support length by its cube root while keeping every solid radius fixed.
  const poreLength=Math.cbrt(frame.packing);
  const angle=body*FINE_PACKET_YAW,sin=Math.sin(angle),cos=Math.cos(angle);
  const children=resumed?old.children.map(c=>({
   id:c.id,position:world(frame,c.local),radius:c.radius,mass:c.mass,
  })):Array.from({length:CHILDREN_PER_PACKET},(_,i)=>{
   const [x,y,z]=[1,2,4].map(bit=>(i&bit)?FINE_CHILD_OFFSET:-FINE_CHILD_OFFSET);
   const offset=scale([cos*x-sin*z,y,sin*x+cos*z],radius*poreLength);
   return {id:body*CHILDREN_PER_PACKET+i,position:add(frame.center,offset),radius:radius*FINE_CHILD_RADIUS_RATIO,mass:mass/CHILDREN_PER_PACKET};
  });
  parents.push({body,frame,radius,supportRadius:radius*.86*poreLength,resumed,children});
  chosen.add(body);
 }
 const obstacles=[];
 if(parents.length){
  // Bounds cover the full travel allowed by the parent tether and the
  // actual reach of each external lobe. Parent samples in the solve are
  // represented only by their children.
  const reach=parents.reduce((maximum,p)=>Math.max(maximum,p.radius),0)*1.8;
  for(let i=0;i<state.grainCount;i++){
   if(chosen.has(i))continue;
   const retained=history.get(i),frame=retained?materialFrame(state,i):null;
   const lobes=retained&&isCurrent(frame,retained)
    ?retained.children.map(c=>({body:i,position:world(frame,c.local),radius:c.radius}))
    :obstacleLobes(state,i);
   for(const obstacle of lobes){
    const pad=obstacle.radius+reach;
    if(!tool||include?.size||Math.hypot(obstacle.position[0]-tool.position[0],obstacle.position[2]-tool.position[2])<=disk+pad)
     obstacles.push(obstacle);
   }
  }
 }
 return {parents,obstacles,tool,width:state.width,depth:state.depth};
}

// This is a short local contact solve against the captured coarse context.
// A soft radial tether keeps the fine material owned by the coarse packet.
// When the patch sleeps, its offsets carry forward and its micro-velocities
// dissipate. The coarse solver continues to carry the bulk forces and mass.
export function solveFineJob({parents,obstacles,tool,width,depth},onStep){
 if(!parents.length)return [];
 const particles=parents.flatMap(group=>group.children.map(child=>({
  ...child,position:[...child.position],initial:child.position,v:[0,0,0],group,
 })));
 const all=particles.concat(obstacles);
 const dt=1/720,cell=2*all.reduce((r,p)=>Math.max(r,p.radius),0);
 const coords=p=>[Math.floor(p[0]/cell),Math.floor(p[1]/cell),Math.floor(p[2]/cell)];
 const buckets=new Map();
 function insert(p,i){
  const key=coords(p).join(',');
  const list=buckets.get(key);
  if(list)list.push(i);else buckets.set(key,[i]);
 }
 function collide(p,q,reciprocal){
  const dx=p.position[0]-q.position[0],dy=p.position[1]-q.position[1],dz=p.position[2]-q.position[2];
  const reach=p.radius+q.radius,dist2=dx*dx+dy*dy+dz*dz;
  if(dist2>=reach*reach)return;
  const dist=Math.sqrt(dist2),push=(reach-dist)*.82;
  const share=reciprocal?q.mass/(p.mass+q.mass):1;
  const normal=dist>1e-12?[dx/dist,dy/dist,dz/dist]:[0,1,0];
  for(let k=0;k<3;k++){
   p.position[k]+=normal[k]*push*share;
   if(reciprocal)q.position[k]-=normal[k]*push*(1-share);
  }
 }
 const toolSphere=tool&&{position:tool.position,radius:tool.radius};
 onStep?.(0,FINE_RELAXATION_STEPS);
 for(let step=0;step<FINE_RELAXATION_STEPS;step++){
  const previous=particles.map(p=>{
   const prior=[...p.position];
   p.v[1]-=9.81*dt;
   for(let k=0;k<3;k++)p.position[k]+=p.v[k]*dt;
   return prior;
  });
  for(let sweep=0;sweep<3;sweep++){
   buckets.clear();
   all.forEach((p,i)=>insert(p.position,i));
   for(const [i,p] of particles.entries()){
    const [x,y,z]=coords(p.position);
    for(let dz=-1;dz<=1;dz++)for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
     const list=buckets.get((x+dx)+','+(y+dy)+','+(z+dz));
     if(list)for(const j of list)if(j>i)collide(p,all[j],j<particles.length);
    }
    const d=sub(p.position,p.group.frame.center),dist=length(d),reach=p.group.supportRadius;
    if(dist>reach)p.position=add(p.group.frame.center,scale(d,1-.36*(1-reach/dist)));
    if(toolSphere)collide(p,toolSphere,false);
    p.position[0]=Math.max(-width/2+p.radius,Math.min(width/2-p.radius,p.position[0]));
    p.position[1]=Math.max(p.radius,p.position[1]);
    p.position[2]=Math.max(-depth/2+p.radius,Math.min(depth/2-p.radius,p.position[2]));
   }
  }
  particles.forEach((p,i)=>{
   const v=scale(sub(p.position,previous[i]),.45/dt),speed=length(v);
   p.v=speed>.08?scale(v,.08/speed):v;
  });
  onStep?.(step+1,FINE_RELAXATION_STEPS);
 }
 return parents.map((group,i)=>{
  const solved=particles.slice(i*CHILDREN_PER_PACKET,(i+1)*CHILDREN_PER_PACKET);
  return {
   body:group.body,work:group.frame.work,packing:group.frame.packing,orientation:Math.sign(group.frame.det),
   tolerance:group.radius*.32,resumed:group.resumed,
   relaxation:Math.max(...solved.map(p=>length(sub(p.position,p.initial)))),
   children:solved.map(p=>({id:p.id,local:coordinates(group.frame,p.position),radius:p.radius,mass:p.mass})),
  };
 });
}
