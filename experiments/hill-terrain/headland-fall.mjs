import {createVolumeGPU} from './volume-gpu.mjs';
import {BODY_WORDS} from './volume-model.mjs';

// Quaternion chord bounds the travel of every point within radius r.
function surfaceTravel(a,b,r){
 let same=0,opposite=0;
 for(let j=3;j<7;j++){same+=(a[j]-b[j])**2;opposite+=(a[j]+b[j])**2;}
 return Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])+2*r*Math.sqrt(Math.min(same,opposite));
}

export async function settleHeadland(device,section,onSample=()=>{}){
 const {model,ground:g}=section,dt=model.config.dt;
 const solver=await createVolumeGPU({device,model});
 const ids=model.bodies.map(b=>b.id),radii=model.bodies.map(b=>Math.max(...b.solid.faces.flatMap(f=>f.vertices.map(v=>Math.hypot(...v)))));
 const frames=[],window=[],minBed=Math.min(...g.heights);
 const initial=model.bodies.map(b=>[...b.position,...b.rotation]);
 const trajectory={route:solver.read().route,backend:solver.read().backend,dt,ids,frames};
 frames.push({t:0,poses:initial});window.push(frames[0]);
 try{
  const stride=Math.round(.12/dt),tolerance=Math.min(g.dx,g.dz)*.025;
  for(;;){
   await solver.advance(stride);
   const {bodies,identity}=await solver.snapshot(),t=identity.seconds;
   const poses=ids.map((id,i)=>{const j=i*BODY_WORDS;return [...bodies.slice(j,j+3),...bodies.slice(j+4,j+8)];});
   const exported=poses.map(([x,y,z],i)=>y+radii[i]<minBed&&(x+radii[i]<g.x0||x-radii[i]>-g.x0||z+radii[i]<g.z0||z-radii[i]>-g.z0));
   const frame={t,poses};frames.push(frame);window.push(frame);
   while(window.length>2 && t-window[1].t>=.6)window.shift();
   const travel=poses.map((p,i)=>Math.max(...window.map(f=>surfaceTravel(p,f.poses[i],radii[i]))));
   const moving=travel.filter((v,i)=>!exported[i]&&v>tolerance).length;
   await onSample({t,moving,exported:exported.filter(Boolean).length,maxTravel:Math.max(...travel.filter((_,i)=>!exported[i])),frame});
   if(t-window[0].t>=.6 && !moving){
    return {...trajectory,exported,windowSeconds:t-window[0].t,surfaceTolerance:tolerance,steps:identity.completedSteps};
   }
  }
 }finally{solver.dispose();}
}
