// Bind a recorded fall to the inputs that actually enter the convex solver.
export async function bedSignature(section){
 const {ground:g,model:m}=section;
 const recipe=JSON.stringify([g.n,g.x0,g.z0,g.dx,g.dz,m.config,m.bodies.map(b=>[b.id,b.position,b.rotation,b.anchored,b.velocity,b.omega,b.mass,b.inertia,b.solid.planes])]);
 const prefix=new TextEncoder().encode(recipe),bytes=new Uint8Array(prefix.length+g.heights.byteLength);
 bytes.set(prefix);bytes.set(new Uint8Array(g.heights.buffer,g.heights.byteOffset,g.heights.byteLength),prefix.length);
 const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
 return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
}

export const sampleSeconds=.12,quietSeconds=.6,quietCellFraction=.025;

// Quaternion chord bounds the travel of every point within radius r.
export function surfaceTravel(a,b,r){
 const d=a.map((v,k)=>v-b[k]);
 const opposite=a.slice(3).map((v,k)=>v+b[k+3]);
 return Math.hypot(...d.slice(0,3))+2*r*Math.min(Math.hypot(...d.slice(3)),Math.hypot(...opposite));
}

export async function openFall(section,record){
 const {model,ground}=section;
 if(record.route!=='hill/direct-volume-apic-frictional-v1'||record.backend!=='webgpu'||record.signature!==await bedSignature(section))throw Error('Recorded fall belongs to a different ground or solver');
 const {frames,ids,dt,steps,exported}=record,initial=frames[0],last=frames.at(-1),n=model.bodies.length;
 if(JSON.stringify(ids)!==JSON.stringify(model.bodies.map(b=>b.id))||dt!==model.config.dt||initial?.t!==0||!Number.isSafeInteger(steps)||steps<=0||Math.abs(last.t-steps*dt)>1e-6||exported?.length!==n||exported.some(v=>typeof v!=='boolean'))throw Error('Incomplete rockfall chronology');
 const stride=Math.round(sampleSeconds/dt);
 if(steps!==(frames.length-1)*stride)throw Error('Missing rockfall samples');
 for(const [k,frame] of frames.entries()){
  if(Math.abs(frame.t-k*stride*dt)>1e-6)throw Error('Inconsistent rockfall sample cadence');
  if(!Number.isFinite(frame.t)||k&&frame.t<=frames[k-1].t||frame.poses.length!==n||frame.poses.some(p=>p.length!==7||!p.every(Number.isFinite)||Math.abs(Math.hypot(...p.slice(3))-1)>.001))throw Error('Invalid rockfall frame');
 }
 for(const [i,b] of model.bodies.entries())if(initial.poses[i].some((v,k)=>Math.abs(v-[...b.position,...b.rotation][k])>1e-6))throw Error('Rockfall does not start at the scar');
 // Check the rest window again before allowing sediment transport.
 const start=frames.findLastIndex(f=>last.t-f.t>=quietSeconds);
 if(start<0)throw Error('The fall has no settlement window');
 const tolerance=quietCellFraction*Math.min(ground.dx,ground.dz),low=Math.min(...ground.heights);
 for(let i=0;i<n;i++){
  const p=last.poses[i],r=Math.max(...model.bodies[i].solid.faces.flatMap(f=>f.vertices.map(v=>Math.hypot(...v))));
  if(exported[i]){
   if(!(p[1]+r<low&&(p[0]+r<ground.x0||p[0]-r>ground.x0+(ground.n-1)*ground.dx||p[2]+r<ground.z0||p[2]-r>ground.z0+(ground.n-1)*ground.dz)))throw Error('Exported rock is still in the basin');
   continue;
  }
  for(const frame of frames.slice(start)){
   if(surfaceTravel(p,frame.poses[i],r)>tolerance)throw Error('Rocks are still moving');
  }
 }
 return record;
}
