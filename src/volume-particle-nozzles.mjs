// Multi-stream physical nozzle births and instant stream quench for optical particles.
// Allows multiple distinct nozzles (e.g., clean sootless blue premixed burner, cold soot
// ribbon slot, rich sooty orange burner) to coexist in the shared Fine fluid and particle pool.

export function checkedParticleNozzles(records){
 if(records===null||records===undefined)return null;
 if(!Array.isArray(records))throw Error('Particle nozzles require an array or null');
 return records.map((n,idx)=>{
  if(!n||typeof n!=='object')throw Error('Invalid particle nozzle record');
  if(n.streamId!==undefined&&(!Number.isSafeInteger(n.streamId)||n.streamId<1||n.streamId>0x7fffffff))throw Error('Nozzle streamId must be a positive 31-bit integer');
  const streamId=n.streamId??(idx+1);
  const enabled=n.enabled!==false;
  const pos=Array.from(n.pos??[0,-0.8,0],Number);
  const dir=Array.from(n.dir??[0,1,0],Number);
  const right=Array.from(n.right??[1,0,0],Number);
  if(pos.length!==3||dir.length!==3||right.length!==3||![...pos,...dir,...right].every(Number.isFinite))throw Error('Invalid nozzle coordinates');
  const dLen=Math.hypot(...dir);if(!(dLen>1e-6))throw Error('Nozzle direction must be nonzero');
  const dNorm=dir.map(v=>v/dLen);
  let rVec=[
   right[0]-dNorm[0]*(right[0]*dNorm[0]+right[1]*dNorm[1]+right[2]*dNorm[2]),
   right[1]-dNorm[1]*(right[0]*dNorm[0]+right[1]*dNorm[1]+right[2]*dNorm[2]),
   right[2]-dNorm[2]*(right[0]*dNorm[0]+right[1]*dNorm[1]+right[2]*dNorm[2]),
  ];
  let rLen=Math.hypot(...rVec);
  if(!(rLen>1e-6)){
   const ref=Math.abs(dNorm[1])<0.9?[0,1,0]:[1,0,0];
   rVec=[ref[1]*dNorm[2]-ref[2]*dNorm[1],ref[2]*dNorm[0]-ref[0]*dNorm[2],ref[0]*dNorm[1]-ref[1]*dNorm[0]];
   rLen=Math.hypot(...rVec);
  }
  const e1=rVec.map(v=>v/rLen);
  const e2=[dNorm[1]*e1[2]-dNorm[2]*e1[1],dNorm[2]*e1[0]-dNorm[0]*e1[2],dNorm[0]*e1[1]-dNorm[1]*e1[0]];
  const rx=Number(n.rx??0.08),rz=Number(n.rz??rx),slab=Number(n.slab??0.04);
  if(!(rx>0&&rz>0&&slab>0&&[rx,rz,slab].every(Number.isFinite)))throw Error('Nozzle dimensions must be positive');
  const birthsPerStep=Math.max(0,Math.round(Number(n.birthsPerStep??0)));
  const speed=Number(n.speed??0);
  const fuel=Math.max(0,Number(n.fuel??0)),heat=Math.max(0,Number(n.heat??0)),soot=Math.max(0,Number(n.soot??0)),oxygen=Math.max(0,Number(n.oxygen??0));
  const sootYieldScale=Math.max(0,Number(n.sootYieldScale??1));
  const thickness=Number(n.thickness??0);
  const shapeMode=n.shape==='ribbon'?1:0; // 0 = elliptical disc, 1 = rectangular ribbon slot
  if(![speed,fuel,heat,soot,oxygen,sootYieldScale,thickness].every(Number.isFinite))throw Error('Nozzle parameters must be finite');
  return {streamId,enabled,pos,dir:dNorm,e1,e2,rx,rz,slab,birthsPerStep,speed,fuel,heat,soot,oxygen,sootYieldScale,thickness,shapeMode};
 });
}

const NOZZLE_WGSL=/* wgsl */`
struct NozzleRecord {
 posStream:vec4<f32>,   // (pos.xyz, bitcast<f32>(streamId))
 dirSpeed:vec4<f32>,    // (dir.xyz, speed)
 e1Rx:vec4<f32>,        // (e1.xyz, rx)
 e2Rz:vec4<f32>,        // (e2.xyz, rz)
 comp:vec4<f32>,        // (fuel, heat, soot, oxygen)
 extra:vec4<f32>,       // (slab, sootYieldScale - 1.0, thicknessOverride, shapeMode)
 counts:vec4<u32>,      // (birthStart, birthCount, enabled, stepSeed)
}
struct NozzleBatch {
 info:vec4<u32>,        // (totalBirths, primarySlots, nozzleCount, quenchStreamId)
 pitch:vec4<f32>,       // (finePitch, nozzleBlend, 0, 0)
}
@group(0) @binding(9) var<uniform> nozzleBatch:NozzleBatch;
@group(0) @binding(10) var<storage,read> nozzles:array<NozzleRecord>;
@group(0) @binding(11) var<storage,read_write> freeNozzleSlots:array<atomic<u32>>;

fn nozzleRand(seed:u32)->f32{return f32(hash32(seed)>>8u)/16777216.0;}

@compute @workgroup_size(64) fn findFreeNozzleSlots(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;
 if(i<nozzleBatch.info.y&&particles[i].anchor.w<=0.0){
  let free=atomicAdd(&freeNozzleSlots[0],1u);
  atomicStore(&freeNozzleSlots[free+1u],i);
 }
}

@compute @workgroup_size(64) fn birthFromNozzles(@builtin(global_invocation_id) id:vec3<u32>){
 let b=id.x;
 if(b>=nozzleBatch.info.x){return;}
 let free=atomicLoad(&freeNozzleSlots[0]);
 if(b>=free){return;}

 // Locate owning nozzle record.
 var nIdx=0u;
 for(var k=0u;k<nozzleBatch.info.z;k++){
  let c=nozzles[k].counts;
  if(b>=c.x&&b<c.x+c.y){nIdx=k;break;}
 }
 let n=nozzles[nIdx];
 if(n.counts.z==0u||n.counts.y==0u){return;}
 let localIdx=b-n.counts.x;
 let seed=hash32(b*747796405u+n.counts.w*2891336453u+nIdx*1664525u);
 let r1=nozzleRand(seed);
 let r2=nozzleRand(seed+1u);
 let r3=nozzleRand(seed+2u);

 var uOff=0.0;var vOff=0.0;
 if(n.extra.w>0.5){
  // Rectangular ribbon slot stratified along the ribbon length (e2) for smooth sheet continuity.
  let strat=(f32(localIdx)+r2)/f32(n.counts.y);
  uOff=(r1*2.0-1.0)*n.e1Rx.w;
  vOff=(strat*2.0-1.0)*n.e2Rz.w;
 }else{
  let rad=sqrt(r1);
  let ang=6.28318530718*((f32(localIdx)+r2)/f32(n.counts.y));
  uOff=rad*cos(ang)*n.e1Rx.w;
  vOff=rad*sin(ang)*n.e2Rz.w;
 }
 let along=(r3-0.5)*n.extra.x;
 let pos=n.posStream.xyz+n.e1Rx.xyz*uOff+n.e2Rz.xyz*vOff+n.dirSpeed.xyz*along;
 if(!particleInsideFine(pos)){return;}

 let slot=atomicLoad(&freeNozzleSlots[b+1u]);
 atomicAdd(&pool.frameBirths,1u);

 let material=n.comp;
 let intrinsic=particleIntrinsic(material,0.0);
 let pitch=nozzleBatch.pitch.x;
 let area=select(3.14159265*n.e1Rx.w*n.e2Rz.w,4.0*n.e1Rx.w*n.e2Rz.w,n.extra.w>0.5);
 let autoThick=clamp(area*n.extra.x/(pitch*pitch*f32(n.counts.y)),0.002,0.5);
 let thickness=select(autoThick,n.extra.z,n.extra.z>0.0);

 var shapeYZ=vec2<f32>(0.0,1.0);
 if(n.dirSpeed.w>0.0){
  if(u.carryFrame!=0u){
   // Align ribbon width axis along the slot long axis e2!
   let packedY=particlePackAxis(n.dirSpeed.xyz);
   let y=particleUnpackAxis(packedY);
   let baseX=particleTurnX(vec3<f32>(1,0,0),vec3<f32>(0,1,0),y);
   let targetX=normalize(n.e2Rz.xyz-y*dot(n.e2Rz.xyz,y));
   let roll=atan2(dot(targetX,cross(baseX,y)),dot(targetX,baseX));
   shapeYZ=vec2<f32>(packedY,roll);
  }else{
   shapeYZ=particleDirectionEncode(n.dirSpeed.xyz);
  }
 }

 particles[slot]=Particle(
  vec4<f32>(pos,1.0),
  vec4<f32>(0.0),
  vec4<f32>(intrinsic,max(material.x,1e-4)),
  vec4<f32>(0.0),
  vec4<f32>(pitch,shapeYZ,thickness),
  material
 );
 if(u.carryVelocity!=0u){
  let grid=particleFineVelocity(pos);
  let jet=n.dirSpeed.xyz*(n.dirSpeed.w*pitch);
  velocities[slot]=vec4<f32>((jet-grid)*nozzleBatch.pitch.y,0.0);
  velocities[u.size.z+slot]=vec4<f32>(grid,1.0);
 }
 recordParticleBirth(slot);
 slotStreamMetaWrite[slot]=vec4<u32>(bitcast<u32>(n.extra.y),bitcast<u32>(n.posStream.w),birthGenerations[slot],0u);
}

@compute @workgroup_size(64) fn quenchNozzleStream(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;
 if(i>=nozzleBatch.info.y){return;}
 let sMeta=slotStreamMetaWrite[i];
 if(sMeta.y==nozzleBatch.info.w&&sMeta.z!=0u&&sMeta.z==birthGenerations[i]){
  particles[i].anchor.w=0.0;
  particles[i].emission=vec4<f32>(0.0);
  particles[i].state=vec4<f32>(0.0);
  slotStreamMetaWrite[i]=vec4<u32>(0u);
 }
}
`;

export function createParticleNozzles(device,computeBaseWgsl,retire){
 const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST;
 let configured=null,pendingQuenches=[],clearMetaPending=false;
 let pipelines=null,batchUniform=null,nozzlesBuf=null,freeBuf=null;

 function ensurePipelines(){
  if(pipelines)return;
  const wgsl=computeBaseWgsl.replace(
   '@group(0) @binding(18) var<storage,read> slotStreamMeta:array<vec4<u32>>;',
   '@group(0) @binding(18) var<storage,read> slotStreamMeta:array<vec4<u32>>;\n@group(0) @binding(19) var<storage,read_write> slotStreamMetaWrite:array<vec4<u32>>;',
  )+NOZZLE_WGSL;
  const module=device.createShaderModule({label:'multi-nozzle particle births and quench',code:wgsl});
  pipelines=Object.fromEntries(['findFreeNozzleSlots','birthFromNozzles','quenchNozzleStream'].map(ep=>[
   ep,device.createComputePipeline({label:'nozzle '+ep,layout:'auto',compute:{module,entryPoint:ep}}),
  ]));
  batchUniform=device.createBuffer({label:'nozzle batch uniform',size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 }

 return {
  set(records){
   const next=checkedParticleNozzles(records);
   if(configured?.length&&!next?.length)clearMetaPending=true;
   configured=next;
   return configured?structuredClone(configured):null;
  },
  read(){return configured?structuredClone(configured):null;},
  quench(streamId){
   if(!Number.isSafeInteger(streamId)||streamId<1||streamId>0x7fffffff)throw Error('Stream ID must be a positive 31-bit integer');
   pendingQuenches.push(streamId);
  },
  get active(){return !!configured?.length||pendingQuenches.length>0||clearMetaPending;},
  encode(encoder,{primarySlots,step,dt,birthsEnabled,dims,nozzleBlend=1,particles,fine,sourceUniform,options,pool,reactants,thermal,birthGenerations,velocities,slotStreamMeta,profileWrites=()=>({})}){
   if(!configured?.length&&!pendingQuenches.length&&!clearMetaPending)return null;
   ensurePipelines();
   if(!freeBuf||freeBuf.size!==4*(primarySlots+1)){
    if(freeBuf)retire([freeBuf]);
    freeBuf=device.createBuffer({label:'nozzle free slots',size:4*(primarySlots+1),usage:storage});
   }
   let mutated=false;
   if(clearMetaPending){
    encoder.clearBuffer(slotStreamMeta);
    clearMetaPending=false;
    mutated=true;
   }

   // Execute any pending instant stream quenches first (works even while paused!).
   while(pendingQuenches.length){
    const targetStream=pendingQuenches.shift();
    const qRaw=new ArrayBuffer(32);
    new Uint32Array(qRaw,0,4).set([0,primarySlots,0,targetStream]);
    const qBuf=device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    device.queue.writeBuffer(qBuf,0,qRaw);
    const p=encoder.beginComputePass({label:`quench particle stream ${targetStream}`});
    p.setPipeline(pipelines.quenchNozzleStream);
    p.setBindGroup(0,device.createBindGroup({
     layout:pipelines.quenchNozzleStream.getBindGroupLayout(0),
     entries:[
      {binding:0,resource:{buffer:particles}},
      {binding:9,resource:{buffer:qBuf}},
      {binding:16,resource:{buffer:birthGenerations}},
      {binding:19,resource:{buffer:slotStreamMeta}},
     ],
    }));
    p.dispatchWorkgroups(Math.ceil(primarySlots/64));
    p.end();
    retire([qBuf]);
    mutated=true;
   }

   if(!configured?.length||!(dt>0)||!birthsEnabled)return {effective:'held-or-empty',streams:configured?.length??0,birthsRequested:0,mutated};

   const count=configured.length;
   const neededBytes=Math.max(1,count)*112;
   if(!nozzlesBuf||nozzlesBuf.size<neededBytes){
    if(nozzlesBuf)retire([nozzlesBuf]);
    nozzlesBuf=device.createBuffer({label:'particle nozzle records',size:neededBytes,usage:storage});
   }

   const recBuf=new ArrayBuffer(count*112);
   let totalBirths=0;
   configured.forEach((n,i)=>{
    const base=i*112;
    const f=new Float32Array(recBuf,base,24);
    const u=new Uint32Array(recBuf,base,28);
    const nBirths=n.enabled?n.birthsPerStep:0;
    f.set(n.pos,0);u[3]=n.streamId;
    f.set([...n.dir,n.speed],4);
    f.set([...n.e1,n.rx],8);
    f.set([...n.e2,n.rz],12);
    f.set([n.fuel,n.heat,n.soot,n.oxygen],16);
    f.set([n.slab,n.sootYieldScale-1,n.thickness,n.shapeMode],20);
    u.set([totalBirths,nBirths,Number(n.enabled),step],24);
    totalBirths+=nBirths;
   });
   if(totalBirths<=0)return {effective:'all-nozzles-off',streams:count,birthsRequested:0,mutated};
   device.queue.writeBuffer(nozzlesBuf,0,recBuf);

   const bRaw=new ArrayBuffer(32);
   new Uint32Array(bRaw,0,4).set([totalBirths,primarySlots,count,0]);
   new Float32Array(bRaw,16,4).set([2/dims[0],nozzleBlend,0,0]);
   device.queue.writeBuffer(batchUniform,0,bRaw);

   encoder.clearBuffer(freeBuf,0,4);
   const p=encoder.beginComputePass({label:'multi-nozzle particle births',...profileWrites('nozzleBirths')});
   p.setPipeline(pipelines.findFreeNozzleSlots);
   p.setBindGroup(0,device.createBindGroup({
    layout:pipelines.findFreeNozzleSlots.getBindGroupLayout(0),
    entries:[
     {binding:0,resource:{buffer:particles}},
     {binding:9,resource:{buffer:batchUniform}},
     {binding:11,resource:{buffer:freeBuf}},
    ],
   }));
   p.dispatchWorkgroups(Math.ceil(primarySlots/64));

   p.setPipeline(pipelines.birthFromNozzles);
   p.setBindGroup(0,device.createBindGroup({
    layout:pipelines.birthFromNozzles.getBindGroupLayout(0),
    entries:[
     {binding:0,resource:{buffer:particles}},
     {binding:2,resource:{buffer:fine}},
     {binding:3,resource:{buffer:sourceUniform}},
     {binding:4,resource:{buffer:options}},
     {binding:5,resource:{buffer:pool}},
     {binding:8,resource:{buffer:thermal}},
     {binding:9,resource:{buffer:batchUniform}},
     {binding:10,resource:{buffer:nozzlesBuf}},
     {binding:11,resource:{buffer:freeBuf}},
     {binding:16,resource:{buffer:birthGenerations}},
     {binding:17,resource:{buffer:velocities}},
     {binding:19,resource:{buffer:slotStreamMeta}},
    ],
   }));
   p.dispatchWorkgroups(Math.ceil(Math.min(totalBirths,primarySlots)/64));
   p.end();

   return {effective:'multi-nozzle-births',streams:count,birthsRequested:totalBirths,mutated:true};
  },
  reset(){pendingQuenches=[];clearMetaPending=false;},
  dispose(){
   configured=null;pendingQuenches=[];clearMetaPending=false;
   retire([batchUniform,nozzlesBuf,freeBuf].filter(Boolean));
   batchUniform=nozzlesBuf=freeBuf=null;
  },
 };
}
