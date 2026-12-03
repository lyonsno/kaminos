import {createVolumeGPU} from './volume-gpu.mjs';
import {BODY_WORDS} from './volume-model.mjs';

import {sampleSeconds,quietSeconds,quietCellFraction,surfaceTravel} from './headland-record.mjs';

export async function settleHeadland(device,section,onSample=()=>{}){
 const {model,ground:g}=section,dt=model.config.dt;
 const setupStart=performance.now();
 const solver=await createVolumeGPU({device,model});
 const setupMs=performance.now()-setupStart,solverBytes=solver.read().gpuBufferBytes;
 let advanceMs=0,snapshotMs=0;
 const ids=model.bodies.map(b=>b.id),radii=model.bodies.map(b=>Math.max(...b.solid.faces.flatMap(f=>f.vertices.map(v=>Math.hypot(...v)))));
 const frames=[],window=[],minBed=Math.min(...g.heights);
 const retired=new Set();
 const initial=model.bodies.map(b=>[...b.position,...b.rotation]);
 const trajectory={route:solver.read().route,backend:solver.read().backend,dt,ids,frames};
 frames.push({t:0,poses:initial});window.push(frames[0]);
 try{
  const stride=Math.round(sampleSeconds/dt),tolerance=Math.min(g.dx,g.dz)*quietCellFraction;
  for(;;){
   const stepStart=performance.now();
   await solver.advance(stride);
   const advanced=performance.now();advanceMs+=advanced-stepStart;
   const {bodies,identity}=await solver.snapshot(),t=identity.seconds;
   snapshotMs+=performance.now()-advanced;
   const poses=ids.map((id,i)=>{const j=i*BODY_WORDS;return [...bodies.slice(j,j+3),...bodies.slice(j+4,j+8)];});
   const exported=poses.map(([x,y,z],i)=>y+radii[i]<minBed&&(x+radii[i]<g.x0||x-radii[i]>g.x0+(g.n-1)*g.dx||z+radii[i]<g.z0||z-radii[i]>g.z0+(g.n-1)*g.dz));
   for(let i=0;i<exported.length;i++){
    if(exported[i]&&!retired.has(i)&&!model.particles.length){solver.retireExportedRock(i);retired.add(i);}
   }
   const frame={t,poses};frames.push(frame);window.push(frame);
   while(window.length>2 && t-window[1].t>=quietSeconds)window.shift();
   const travel=poses.map((p,i)=>Math.max(...window.map(f=>surfaceTravel(p,f.poses[i],radii[i]))));
   const moving=travel.filter((v,i)=>!exported[i]&&v>tolerance).length;
   await onSample({t,moving,exported:exported.filter(Boolean).length,advanceMs,snapshotMs,setupMs,solverBytes,steps:identity.completedSteps,maxTravel:Math.max(...travel.filter((_,i)=>!exported[i])),frame});
   if(t-window[0].t>=quietSeconds && !moving){
    return {...trajectory,advanceMs,snapshotMs,setupMs,solverBytes,exported,windowSeconds:t-window[0].t,surfaceTolerance:tolerance,steps:identity.completedSteps};
   }
  }
 }finally{solver.dispose();}
}
