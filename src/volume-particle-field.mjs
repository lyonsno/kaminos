import {createParticleExchange,particleExchangePlan} from './volume-particle-exchange.mjs';
const GROUP=64,NODES_PER_GROUP=8;
const WGSL=/* wgsl */`
struct FieldNode {state:vec4<f32>,mass:vec4<f32>}
struct FieldParams {grid:vec4<u32>,nodes:vec4<u32>,domain:vec4<f32>,fraction:vec4<f32>,dispatch:vec4<u32>,fineStart:vec4<u32>,fineNodes:vec4<u32>,coreLo:vec4<f32>,coreHi:vec4<f32>}
@group(0) @binding(0) var<storage,read_write> particles:array<Particle>;
@group(0) @binding(1) var<storage,read> offsets:array<u32>;
@group(0) @binding(2) var<storage,read> ids:array<u32>;
@group(0) @binding(3) var<storage,read_write> nodes:array<FieldNode>;
@group(0) @binding(4) var<uniform> u:FieldParams;
@group(0) @binding(5) var<storage,read> generations:array<u32>;
@group(0) @binding(6) var<storage,read_write> support:array<vec2<u32>>;
@group(0) @binding(7) var<storage,read_write> schedule:array<atomic<u32>>;
// Per-slot slip, previous grid sample, then per-node weighted mean slip.
@group(0) @binding(8) var<storage,read_write> velocities:array<vec4<f32>>;
override mixVelocity:bool=false;
override mixFuelReference:bool=false;
override wholeSheet:bool=false;
override measureBurn:bool=false;

// One lane per lattice point. Each pair of X bins is a contiguous offset
// range. The union of these four ranges is the complete trilinear stencil,
// including every shared face, edge and corner. No particle search or cap.
@compute @workgroup_size(64) fn selectField(@builtin(global_invocation_id) gid:vec3<u32>){
 let n=gid.x+gid.y*u.dispatch.w;
 if(n>=u.nodes.w){return;}
 let node=vec3<u32>(n%u.nodes.x,n/u.nodes.x%u.nodes.y,n/(u.nodes.x*u.nodes.y));
 let lo=max(node,vec3<u32>(1))-vec3<u32>(1);
 let hi=min(node+vec3<u32>(1),u.grid.xyz);
 for(var z=lo.z;z<hi.z;z++){for(var y=lo.y;y<hi.y;y++){
  let row=u.grid.x*(y+u.grid.y*z);
  if(offsets[row+lo.x]!=offsets[row+hi.x]){
   let rank=atomicAdd(&schedule[3],1u);
   atomicStore(&schedule[4u+rank],n);
   if((rank&7u)==0u){
    let wg=rank>>3u;
    atomicMax(&schedule[0],min(wg+1u,u.dispatch.x));
    if(wg%u.dispatch.x==0u){atomicMax(&schedule[1],1u+wg/u.dispatch.x);}
    if(wg==0u){atomicStore(&schedule[2],1u);}
   }
   return;
  }
 }}
 // Keep the entire readable heat field current, even for newly vacated nodes.
 nodes[n]=FieldNode(vec4<f32>(0),vec4<f32>(0));
}
var<workgroup> selectedNodes:array<u32,8>;
fn burnActivity(p:Particle)->f32{
 if(u.coreLo.w==0.0){return select(0.0,1.0,p.motion.x>0.0);}
 return smoothstep(0.0,u.coreLo.w,max(0.0,p.motion.x));
}
var<workgroup> totals:array<vec4<f32>,64>;
var<workgroup> slipTotals:array<vec3<f32>,64>;
var<workgroup> masses:array<vec4<f32>,64>;
override refined:bool=false;
fn fineShare(q:vec3<f32>)->f32{
 let outside=max(u.coreLo.xyz-q,q-u.coreHi.xyz);
 return 1.0-smoothstep(0.0,1.0,max(outside.x,max(outside.y,outside.z)));
}
fn fieldWeight(p:Particle)->f32{return max(1e-12,p.shape.x*p.shape.x*p.shape.w);}
@compute @workgroup_size(64) fn reduceField(@builtin(workgroup_id) group:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let slot=tid>>3u;
 let lane=tid&7u;
 let rank=(group.x+group.y*u.dispatch.x)*8u+slot;
 var n=rank;
 if(wholeSheet){
  if(lane==0u){
   var chosen=u.nodes.w;
   if(rank<atomicLoad(&schedule[3])){chosen=atomicLoad(&schedule[4u+rank]);}
   selectedNodes[slot]=chosen;
  }
  workgroupBarrier();
  n=selectedNodes[slot];
 }
 let activeNode=n<u.nodes.w+u.fineNodes.w;
 var slip=vec3<f32>(0);var sum=vec4<f32>(0);var moments=vec4<f32>(0);
 if(activeNode){
  let fine=refined && n>=u.nodes.w;
  let index=select(n,n-u.nodes.w,fine);
  let dims=select(u.nodes.xyz,u.fineNodes.xyz,fine);
  var node=vec3<i32>(i32(index%dims.x),i32(index/dims.x%dims.y),i32(index/(dims.x*dims.y)));
  var first=node-vec3<i32>(1);var last=node;
  if(fine){
   node+=vec3<i32>(u.fineStart.xyz);
   // A fine node on a coarse face receives contributions from both bins.
   let divisions=i32(u.fineStart.w);last=node/divisions;
   first=last-select(vec3<i32>(0),vec3<i32>(1),node%divisions==vec3<i32>(0));
  }
  first=max(vec3<i32>(0),first);last=min(last,vec3<i32>(u.grid.xyz)-vec3<i32>(1));
  for(var z=first.z;z<=last.z;z++){for(var y=first.y;y<=last.y;y++){for(var x=first.x;x<=last.x;x++){
   let cell=vec3<i32>(x,y,z);
   let c=u32(cell.x)+u.grid.x*(u32(cell.y)+u.grid.y*u32(cell.z));
   for(var at=offsets[c]+lane;at<offsets[c+1u];at+=8u){
    let p=particles[ids[at]];let q=(p.anchor.xyz+vec3<f32>(1))/u.domain.w;
    let w=max(vec3<f32>(0),vec3<f32>(1)-abs(q*select(1.0,f32(u.fineStart.w),fine)-vec3<f32>(node)));
    let kernel=w.x*w.y*w.z;
    var weight=kernel*fieldWeight(p);
    // Optical density on each lattice is sampled before the exchange partitions mass.
    if(measureBurn){moments.z+=weight*burnActivity(p);}
    if(refined){let share=fineShare(q);weight*=select(1.0-share,share,fine);}
    if(mixVelocity){slip+=velocities[ids[at]].xyz*weight;}
    if(mixFuelReference){moments.w+=p.emission.w*weight;}
    sum+=p.state*weight;moments.x+=weight;
    if(fine||wholeSheet){moments.y+=weight*weight;}
   }
  }}}
 }
 if(mixVelocity){slipTotals[tid]=slip;}
 totals[tid]=sum;masses[tid]=moments;workgroupBarrier();
 for(var stride=4u;stride>0u;stride/=2u){if(lane<stride){totals[tid]+=totals[tid+stride];masses[tid]+=masses[tid+stride];if(mixVelocity){slipTotals[tid]+=slipTotals[tid+stride];}}workgroupBarrier();}
 if(lane==0u&&activeNode){
  var mean=vec4<f32>(0);
  if(masses[tid].x>0){
   mean=totals[tid]/masses[tid].x;
   if(mixVelocity){velocities[2u*u.dispatch.z+n]=vec4<f32>(slipTotals[tid]/masses[tid].x,0);}
  }
  nodes[n]=FieldNode(mean,masses[tid]);
 }
}
fn interpolate(q:vec3<f32>,dims:vec3<u32>,offset:u32,fallback:vec4<f32>,ownBurn:f32,peer:ptr<function,f32>,slip:ptr<function,vec3<f32>>,ownSlip:vec3<f32>,reference:ptr<function,f32>,ownReference:f32)->vec4<f32>{
 let base=min(vec3<u32>(floor(max(q,vec3<f32>(0)))),dims-vec3<u32>(2));let f=clamp(q-vec3<f32>(base),vec3<f32>(0),vec3<f32>(1));var mean=vec4<f32>(0);
 for(var z=0u;z<2u;z++){for(var y=0u;y<2u;y++){for(var x=0u;x<2u;x++){
  let at=base+vec3<u32>(x,y,z);let index=offset+at.x+dims.x*(at.y+dims.y*at.z);let node=nodes[index];let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1u,y==1u,z==1u));
  let kernel=w.x*w.y*w.z;
  if(mixVelocity){
   var v=ownSlip;
   if(node.mass.x>0){v=velocities[2u*u.dispatch.z+index].xyz;}
   *slip+=v*kernel;
  }
  if(mixFuelReference){
   var fuelRef=ownReference;
   if(node.mass.x>0){fuelRef=node.mass.w/node.mass.x;}
   *reference+=fuelRef*kernel;
  }
  mean+=select(fallback,node.state,node.mass.x>0)*kernel;
  if(measureBurn){*peer+=kernel*max(0.0,node.mass.z-kernel*ownBurn);}
 }}}
 return mean;
}
@compute @workgroup_size(64) fn gatherField(@builtin(global_invocation_id) gid:vec3<u32>){
 let i=gid.x+gid.y*u.dispatch.y;if(i>=u.dispatch.z){return;}let p=particles[i];if(measureBurn){support[i]=vec2<u32>(0u);}if(!(p.anchor.w>0)){return;}
 let position=p.anchor.xyz+vec3<f32>(1);if(any(position<vec3<f32>(0))||any(position>u.domain.xyz)){return;}
 let q=position/u.domain.w;var share=0.0;if(refined){share=fineShare(q);}
 var reference=0.0;
 var neighborhood=vec4<f32>(0);var coarsePeers=0.0;var finePeers=0.0;var ownBurn=0.0;
 var ownSlip=vec3<f32>(0);var coarseSlip=vec3<f32>(0);var fineSlip=vec3<f32>(0);
 if(mixVelocity){ownSlip=velocities[i].xyz;}
 if(measureBurn){ownBurn=fieldWeight(p)*burnActivity(p);}
 if(share<1){neighborhood=(1.0-share)*interpolate(q,u.nodes.xyz,0u,p.state,ownBurn,&coarsePeers,&coarseSlip,ownSlip,&reference,p.emission.w);}
 if(share>0){neighborhood+=share*interpolate(f32(u.fineStart.w)*q-vec3<f32>(u.fineStart.xyz),u.fineNodes.xyz,u.nodes.w,p.state,ownBurn,&finePeers,&fineSlip,ownSlip,&reference,p.emission.w);}
 if(measureBurn){
  let h=u.domain.w;let n=f32(u.fineStart.w);
  let density=mix(coarsePeers,finePeers*n*n*n,share)/(h*h*h);
  support[i]=vec2<u32>(bitcast<u32>(density),generations[i]);
 }
 // Matched trilinear scatter/gather gives a convex local exchange. With
 // constant per-component fractions it preserves the declared weighted sums.
 if(mixVelocity){velocities[i]=vec4<f32>(mix(ownSlip,mix(coarseSlip,fineSlip,share),u.coreHi.w),0);}
 let mixed=mix(p.state,neighborhood,u.fraction);
 particles[i].state=mixed;
 // Cold air starts with zero reference. Transport the unburned equivalent
 // alongside fuel so exchanging a parcel cannot imply that it has burned.
 if(mixFuelReference){particles[i].emission.w=max(mixed.x,mix(p.emission.w,reference,u.fraction.x));}
}
`;
function dispatch(groups,limit){const x=Math.min(groups,limit),y=groups?Math.ceil(groups/x):0;if(y>limit)throw Error('Particle exchange field exceeds effective dispatch capacity');return {x,y};}
// Bounds come from the same Fine-cell emitter support used for births.
function emitterPatch(emitter,plan,pitch,padding=1,subdivisions=2){
 if(!emitter||subdivisions===1||emitter.span.some(n=>n<=0))return null;
 const coreLo=emitter.lo.map(n=>n*pitch/plan.cellPitch-padding);
 const coreHi=emitter.lo.map((n,i)=>(n+emitter.span[i])*pitch/plan.cellPitch+padding);
 const start=coreLo.map(n=>Math.max(0,Math.floor(subdivisions*(n-1))));
 const nodeDims=coreHi.map((n,i)=>1+Math.min(Math.ceil(subdivisions*(n+1)),Math.ceil(subdivisions*plan.extent[i]/plan.cellPitch))-start[i]);
 return {coreLo,coreHi,start,nodeDims,nodeCount:nodeDims.reduce((a,b)=>a*b,1),padding,subdivisions,spacing:plan.cellPitch/subdivisions};
}
export function particleFieldPlan(limits,input){
 const wholeSheet=input.exchangeWholeSheet??false;
 const binSize=(input.cellSize??1)/(wholeSheet?(input.exchangeEmitterSubdivisions??2):1);
 const plan=particleExchangePlan(limits,{...input,cellSize:binSize}),nodeDims=plan.cellDims.map(n=>n+1);
 const coarseCount=nodeDims.reduce((a,b)=>a*b,1),patch=wholeSheet?null:emitterPatch(input.refineEmitter,plan,input.pitch,input.exchangeEmitterPadding,input.exchangeEmitterSubdivisions);
 const nodeCount=coarseCount+(patch?.nodeCount??0),fieldBytes=nodeCount*32;
 if(!Number.isSafeInteger(nodeCount)||nodeCount>0xffffffff||fieldBytes>Math.min(limits.maxBufferSize,limits.maxStorageBufferBindingSize))throw Error('Particle exchange field exceeds effective storage capacity');
 const fieldDispatch=dispatch(Math.ceil(nodeCount/NODES_PER_GROUP),limits.maxComputeWorkgroupsPerDimension),gatherDispatch=dispatch(Math.ceil(input.slots/GROUP),limits.maxComputeWorkgroupsPerDimension);
 const velocityBytes=16*((input.carryVelocity||input.velocityExchange>0?2*input.slots:0)+(input.velocityExchange>0?nodeCount:0));
 if(velocityBytes>Math.min(limits.maxBufferSize,limits.maxStorageBufferBindingSize))throw Error('Particle velocity storage exceeds effective binding capacity');
 const selection=wholeSheet?dispatch(Math.ceil(nodeCount/GROUP),limits.maxComputeWorkgroupsPerDimension):null;
 const scheduleBytes=wholeSheet?16+4*nodeCount:0;
 // Bound padding in the final indirect row without limiting the node count.
 const rowWidth=wholeSheet?Math.min(fieldDispatch.x,Math.max(GROUP,fieldDispatch.y)):fieldDispatch.x;
 return {...plan,wholeSheet,binSize,selection,rowWidth,scheduleBytes,nodeDims,coarseCount,patch,nodeCount,fieldBytes,fieldDispatch,gatherDispatch,
  velocityBytes,bytes:plan.bytes+fieldBytes+velocityBytes+scheduleBytes+(wholeSheet?12:0),fieldProfilePasses:[...(wholeSheet?['exchangeSelect']:[]),'exchangeField','exchangeGather']};
}
const positive=(v,name)=>{if(!(Number.isFinite(v)&&v>0&&Math.fround(v)>0))throw Error('Invalid particle exchange '+name);};
const nonnegative=(v,name)=>{if(!(Number.isFinite(v)&&v>=0&&Number.isFinite(Math.fround(v))))throw Error('Invalid particle exchange '+name);};
export function createParticleField(device,{particleWgsl}){
 const grouping=createParticleExchange(device,{particleWgsl}),module=device.createShaderModule({code:particleWgsl+WGSL});
 const layout=device.createBindGroupLayout({entries:[0,1,2,3,4,5,6,7,8].map(binding=>({binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:binding===4?'uniform':binding===1||binding===2||binding===5?'read-only-storage':'storage'}}))}),pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
 const pipelines=new Map();
 function fieldPipelines(refined,measureBurn,wholeSheet,mixVelocity,mixFuelReference){
  const key=Number(refined)+2*Number(measureBurn)+4*Number(wholeSheet)+8*Number(mixVelocity)+16*Number(mixFuelReference);
  if(!pipelines.has(key)){
   const pipeline=entryPoint=>device.createComputePipeline({label:entryPoint,layout:pipelineLayout,compute:{module,entryPoint,constants:{refined,measureBurn,wholeSheet,mixVelocity,mixFuelReference}}});
   pipelines.set(key,{select:wholeSheet?pipeline('selectField'):null,reduce:pipeline('reduceField'),gather:pipeline('gatherField')});
  }
  return pipelines.get(key);
 }
 const unusedSupport=device.createBuffer({label:"unused peer support",size:8,usage:GPUBufferUsage.STORAGE});
 const unusedVelocity=device.createBuffer({label:'inactive velocity exchange',size:16,usage:GPUBufferUsage.STORAGE});
 const unusedSchedule=device.createBuffer({label:'unused exchange list',size:4,usage:GPUBufferUsage.STORAGE});
 let schedule=null,indirect=null;
 let peerBuffer=null,measuredPeerBurnScale=null;
 let field=null,fieldPlan=null,lastGroupedStep=null,groupState=null,groupKey=null,dirty=true,lastSeen=null,lastField=null,pending=0,slipTime=0,latest=null,disposed=false;
 // A read-on-demand reduction. The fine branch already knows every deposit w.
 // Its mass-averaged self share is sum_nodes(sum(w²)/sum(w)) / sum_nodes(sum(w)).
 let peerPipeline=null;
 function samplePeers(encoder,readback){
  peerPipeline??=device.createComputePipeline({layout:'auto',compute:{entryPoint:'sample',module:device.createShaderModule({code:`
   struct Node {state:vec4<f32>,mass:vec4<f32>}
   @group(0) @binding(0) var<storage,read> field:array<Node>;
   @group(0) @binding(1) var<uniform> first:u32;
   @group(0) @binding(2) var<storage,read_write> result:vec2<f32>;
   var<workgroup> parts:array<vec2<f32>,64>;
   @compute @workgroup_size(64) fn sample(@builtin(local_invocation_index) lane:u32){
    var sum=vec2<f32>(0);
    for(var i=first+lane;i<arrayLength(&field);i+=64u){
     let m=field[i].mass.xy;if(m.x>0.0){sum+=vec2<f32>(m.x,m.y/m.x);}
    }
    parts[lane]=sum;workgroupBarrier();
    for(var stride=32u;stride>0u;stride/=2u){if(lane<stride){parts[lane]+=parts[lane+stride];}workgroupBarrier();}
    if(lane==0u){result=parts[0];}
   }`})}});
  const first=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
  new Uint32Array(first.getMappedRange())[0]=fieldPlan.wholeSheet?0:fieldPlan.coarseCount;first.unmap();
  const result=device.createBuffer({size:8,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const bind=device.createBindGroup({layout:peerPipeline.getBindGroupLayout(0),entries:[field,first,result].map((buffer,binding)=>({binding,resource:{buffer}}))});
  const pass=encoder.beginComputePass({label:'inspect emitter peer support'});pass.setPipeline(peerPipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(1);pass.end();
  encoder.copyBufferToBuffer(result,0,readback,24,8);retire(first);retire(result);
 }
 const retire=buffer=>{if(buffer)queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>buffer.destroy()));};
 function pass(encoder,label,pipeline,bind,work,profileWrites){if(!work.x)return;const p=encoder.beginComputePass({label,...profileWrites(label)});p.setPipeline(pipeline);p.setBindGroup(0,bind);p.dispatchWorkgroups(work.x,work.y);p.end();}
 return {encode(encoder,{particles,velocities=null,velocityExchange=0,slots,dims,pitch,stepDelta=0,step=0,frame=0,strength=1,time=8,cellSize=1,refineEmitter=null,peerGenerations=null,mixFuelReference=false,burnReference=.01,peerBurnScale=1,exchangeWholeSheet=false,exchangeEmitterPadding=1,exchangeEmitterSubdivisions=2,heatRate=1,speciesRate=1,sootRate=1,rate=1,interval=1,enabled=true,groupingEnabled=true,requireGrouping=false,profileWrites=()=>({})}){
  if(disposed)throw Error('Particle exchange field is disposed');const plan=particleFieldPlan(device.limits,{slots,dims,pitch,cellSize,carryVelocity:!!velocities,velocityExchange,refineEmitter,exchangeWholeSheet,exchangeEmitterPadding,exchangeEmitterSubdivisions});
  if(!particles||particles.size<slots*96||!(particles.usage&GPUBufferUsage.STORAGE))throw Error('Particle exchange requires its complete storage population');
  for(const [k,v] of Object.entries({stepDelta,step,frame,heatRate,speciesRate,sootRate,rate,velocityExchange}))nonnegative(v,k);positive(time,'time');
  if(!(strength>=0&&strength<=1&&Number.isFinite(strength))||!Number.isSafeInteger(interval)||interval<1)throw Error('Invalid particle exchange strength or cadence');
  for(const b of [enabled,groupingEnabled,requireGrouping,exchangeWholeSheet])if(typeof b!=='boolean')throw Error('Particle exchange gates must be boolean');
  const k=JSON.stringify([slots,plan.cellDims,plan.cellPitch]);if(lastSeen!==null&&step<lastSeen){lastField=null;pending=0;slipTime=0;dirty=true;}
  const chemical=enabled&&groupingEnabled&&strength>0&&rate>0&&Math.max(heatRate,speciesRate,sootRate)>0;
  const sharing=enabled&&groupingEnabled&&velocityExchange>0;
  if(sharing&&(!velocities||velocities.size<plan.velocityBytes||!(velocities.usage&GPUBufferUsage.STORAGE)))throw Error('Velocity exchange needs slot history and one vector per field node');
  const active=chemical||sharing;
  if(!sharing)slipTime=0;else if(lastSeen!==step)slipTime+=stepDelta;
  if(peerBuffer&&(!active||(!peerGenerations&&stepDelta>0)||peerBuffer.size!==slots*8)){retire(peerBuffer);peerBuffer=null;}
  if(!chemical)pending=0;else if(lastSeen!==step)pending+=stepDelta;
  const due=active&&stepDelta>0&&(lastField===null||step-lastField>=interval),need=groupingEnabled&&(requireGrouping||due);
  let grouped=false;if(need&&(dirty||groupKey!==k||lastSeen!==step||!groupState)){
   groupState=grouping.encode(encoder,{particles,slots,dims,pitch,stepDelta:0,frame,strength:0,time,cellSize:plan.binSize,profileWrites});groupKey=k;dirty=false;grouped=true;lastGroupedStep=step;
  }
  lastSeen=step;let velocityFraction=0;let fractions=[0,0,0,0];
  if(due){
   if(!field||field.size!==plan.fieldBytes){retire(field);field=device.createBuffer({label:'weighted overlapping carrier field',size:plan.fieldBytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});}
   fieldPlan=plan;
   fractions=[speciesRate,heatRate,sootRate,speciesRate].map(r=>Math.fround(strength*-Math.expm1(-pending*rate*r/time)));
   const data=new ArrayBuffer(144),u=new Uint32Array(data),f=new Float32Array(data);u.set([...plan.cellDims,plan.cellCount]);u.set([...plan.nodeDims,plan.coarseCount],4);f.set([...plan.extent,plan.cellPitch],8);f.set(fractions,12);u.set([plan.rowWidth,plan.gatherDispatch.x*64,slots,(plan.selection?.x??0)*GROUP],16);
   const patch=plan.patch;
   if(patch){u.set([...patch.start,patch.subdivisions],20);u.set([...patch.nodeDims,patch.nodeCount],24);f.set(patch.coreLo,28);f.set(patch.coreHi,32);}
   if(peerGenerations&&!peerBuffer)peerBuffer=device.createBuffer({label:'reacting neighbor density and slot generation',size:slots*8,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
   velocityFraction=Math.fround(-Math.expm1(-slipTime*velocityExchange));f[35]=velocityFraction;
   f[31]=burnReference*peerBurnScale;
   if(peerGenerations)measuredPeerBurnScale=peerBurnScale;
   const {select,reduce,gather}=fieldPipelines(Boolean(patch),!!peerGenerations,exchangeWholeSheet,sharing,mixFuelReference&&exchangeWholeSheet);
   if((schedule?.size??0)!==plan.scheduleBytes){
    retire(schedule);
    schedule=select?device.createBuffer({label:'occupied exchange nodes',size:plan.scheduleBytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC}):null;
   }
   if(select)indirect??=device.createBuffer({label:'exchange dispatch',size:12,usage:GPUBufferUsage.INDIRECT|GPUBufferUsage.COPY_DST});
   else if(indirect){retire(indirect);indirect=null;}
   const params=device.createBuffer({size:data.byteLength,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});new Uint8Array(params.getMappedRange()).set(new Uint8Array(data));params.unmap();
   const bind=device.createBindGroup({layout,entries:[particles,groupState.offsets,groupState.ids,field,params,peerGenerations??groupState.ids,peerBuffer??unusedSupport,schedule??unusedSchedule,sharing?velocities:unusedVelocity].map((buffer,binding)=>({binding,resource:{buffer}}))});
   if(select){
    encoder.clearBuffer(schedule,0,16);
    pass(encoder,'exchangeSelect',select,bind,plan.selection,profileWrites);
    encoder.copyBufferToBuffer(schedule,0,indirect,0,12);
    const p=encoder.beginComputePass({label:'exchangeField',...profileWrites('exchangeField')});
    p.setPipeline(reduce);p.setBindGroup(0,bind);p.dispatchWorkgroupsIndirect(indirect,0);p.end();
   }else pass(encoder,'exchangeField',reduce,bind,plan.fieldDispatch,profileWrites);
   pass(encoder,'exchangeGather',gather,bind,plan.gatherDispatch,profileWrites);retire(params);lastField=step;pending=0;slipTime=0;
  }
  latest={...(groupState??{}),velocityFraction,peerSupport:peerBuffer,measuredPeerBurnScale:peerBuffer?measuredPeerBurnScale:null,bytes:(velocities?.size??0)+(groupState?.bytes??0)+(field?.size??0)+(peerBuffer?.size??0)+(schedule?.size??0)+(indirect?.size??0),field:field?{buffer:field,wholeSheet:fieldPlan.wholeSheet,patch:fieldPlan.patch,nodeDims:fieldPlan.nodeDims,nodeCount:fieldPlan.nodeCount,spacing:fieldPlan.cellPitch,bytes:field.size,valid:lastField!==null}:null,cellDims:groupState?.cellDims??null,cellCount:groupState?.cellCount??0,residentGrouping:groupState?{cellDims:groupState.cellDims,cellCount:groupState.cellCount,spacing:groupState.cellPitch,step:lastGroupedStep,bytes:groupState.bytes}:null,planned:{wholeSheet:plan.wholeSheet,patch:plan.patch,cellDims:plan.cellDims,cellCount:plan.cellCount,nodeDims:plan.nodeDims,nodeCount:plan.nodeCount,spacing:plan.cellPitch,bytes:plan.bytes},effectiveFraction:Math.max(...fractions),fractions,lastFieldStep:lastField,pendingReactionDelta:pending,groupStep:lastGroupedStep,grouping:need?'gpu-count-exclusive-prefix-scatter':'off',mixing:due?'overlapping-trilinear-field':active?'cadence-held':'off',work:{grouping:grouped,fieldReduce:due,fieldGather:due,interval,reason:!groupingEnabled?'grouping-disabled':!active?'exchange-disabled':due?'advanced':'cadence-or-pause',particles:slots,nodeCount:due?(plan.wholeSheet?null:plan.nodeCount):0,selection:due&&plan.wholeSheet},profilePasses:[...(grouped?plan.groupingProfilePasses:[]),...(due?plan.fieldProfilePasses:[])]};return latest;
 },async statistics({fineSupport=false}={}){
  if(!groupState)return {available:false,reason:'Grouping has not run'};const inspect=fineSupport&&lastField!==null&&Boolean(fieldPlan?.patch||fieldPlan?.wholeSheet),fieldStep=lastField;const compact=!!schedule,nodeCount=fieldPlan?.nodeCount,atStep=lastGroupedStep,buffer=groupState.metadata,read=device.createBuffer({size:36,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{const e=device.createCommandEncoder();e.copyBufferToBuffer(buffer,0,read,0,24);if(inspect)samplePeers(e,read);if(schedule)e.copyBufferToBuffer(schedule,12,read,32,4);device.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);const a=new Uint32Array(read.getMappedRange().slice(0));const peer=new Float32Array(a.buffer,24);return {available:true,reducedNodes:fieldStep===null?null:compact?a[8]:nodeCount,reductionStep:fieldStep,...(fineSupport?{fineFieldStep:inspect?fieldStep:null,finePeerShare:inspect&&peer[0]>0?Math.min(1,Math.max(0,1-peer[1]/peer[0])):null}:{}),step:atStep,active:a[0],nonemptyCells:a[2],outside:a[3],inactive:a[4],phase:'grouping before carrier advance and births',authority:'GPU compact counters'};}finally{read.unmap();read.destroy();}
 },invalidate(){dirty=true;},reset(){retire(peerBuffer);peerBuffer=null;dirty=true;lastSeen=null;lastField=null;lastGroupedStep=null;groupState=null;groupKey=null;pending=0;slipTime=0;latest=null;},get buffers(){return latest;},dispose(){disposed=true;grouping.dispose();retire(peerBuffer);retire(unusedSupport);retire(unusedSchedule);retire(unusedVelocity);retire(schedule);retire(indirect);retire(field);field=null;}};
}
