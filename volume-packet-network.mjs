import {PARTICLE_LIGHT_MATERIAL_WGSL} from './volume-optical-particles.mjs';
import {PARTICLE_STATE_WGSL} from './volume-particle-state.mjs';
import {PACKET_BUNDLE_STRUCT_WGSL,packetBundlePlan,createPacketBundleTransport} from './volume-packet-bundle.mjs';

import {PACKET_SLOT_SAMPLING_WGSL} from './volume-packet-candidates.mjs';
import {createObliqueComparison} from './volume-oblique-receiver-reuse.mjs';

export const isOblique=mode=>mode==='oblique-reuse'||mode==='oblique-history';

export function packetNetworkSettings(input={}){
 const s={mode:"fine-reference",emitterStride:1,rayStride:1,freshAudit:true,rememberedSources:3,freshRays:64,reuseEvery:6,reuseDisplay:"borrowed",view:"off",packetWidth:4,materialSubdivisions:1,receiverBlend:1.25,receiverPatch:.25,packetSmoothing:1,supportSigmas:3,receivers:8,sources:2,width:8,sections:16,nearDirections:6,receiverRadius:.6,receiverPlacement:"moving",donorRadius:input.receiverRadius??.6,nearRatio:.75,gain:1,...input};
 for(const key of Object.keys(s))if(!['mode','emitterStride','rayStride','freshAudit','rememberedSources','freshRays','reuseEvery','reuseDisplay','view','packetWidth','materialSubdivisions','receiverBlend','receiverPatch','packetSmoothing','supportSigmas','receivers','sources','width','sections','nearDirections','receiverRadius','receiverPlacement','donorRadius','nearRatio','gain'].includes(key))throw Error('Unknown packet network setting '+key);
 if(!['moving','spatial'].includes(s.receiverPlacement))throw Error('Invalid packet network receiverPlacement');
 if(!Number.isFinite(s.donorRadius)||s.donorRadius<0||!Number.isFinite(Math.fround(s.donorRadius)))throw Error('Invalid packet network donorRadius');
 if(!['off','packets','emission','extinction'].includes(s.view))throw Error('Unknown packet support view');
 if(!['fine-reference','material-packets'].includes(s.mode)&&!isOblique(s.mode))throw Error('Unknown packet network mode');
 if(!['borrowed','fresh','difference'].includes(s.reuseDisplay))throw Error('Unknown oblique comparison display');
 if(typeof s.freshAudit!=='boolean')throw Error('Invalid packet network freshAudit');
 if(!s.freshAudit)s.reuseDisplay='borrowed';
 if(!Number.isSafeInteger(s.freshRays)||s.freshRays<0||s.freshRays>0xffffffff)throw Error('Invalid packet network freshRays');
 for(const key of ['emitterStride','rayStride','rememberedSources','reuseEvery','packetWidth','materialSubdivisions','receivers','sources','width','sections','nearDirections'])if(!Number.isSafeInteger(s[key])||s[key]<1||s[key]>0xffffffff)throw Error('Invalid packet network '+key);
 for(const key of ['receiverRadius','nearRatio','receiverBlend','receiverPatch','packetSmoothing','supportSigmas'])if(!(s[key]>0&&Number.isFinite(Math.fround(s[key]))))throw Error('Invalid packet network '+key);
 if(!(s.gain>=0&&Number.isFinite(Math.fround(s.gain))))throw Error('Invalid packet network gain');return s;
}

// Source partitions reduce the current medium. Their query anchors survive
// only while the primary carrier's epoch/slot/birth identity is still live.
// This anchors motion; it does not certify a retained light observation.
export const PACKET_NETWORK_WGSL=/* wgsl */`${PARTICLE_LIGHT_MATERIAL_WGSL}${PARTICLE_STATE_WGSL}${PACKET_BUNDLE_STRUCT_WGSL}${PACKET_SLOT_SAMPLING_WGSL}
struct PacketGroup {center:vec4<f32>,lo:vec4<f32>,hi:vec4<f32>}
struct Network {counts:vec4<u32>,quality:vec4<f32>,sampling:vec4<u32>,origin:vec4<f32>,extent:vec4<f32>}
@group(0) @binding(0) var<storage,read> particles:array<Particle>;
@group(0) @binding(1) var<uniform> optical:Options;
@group(0) @binding(2) var<uniform> net:Network;
@group(0) @binding(3) var<storage,read_write> seeds:array<vec4<f32>>;
@group(0) @binding(4) var<storage,read_write> membership:array<u32>;
@group(0) @binding(5) var<storage,read_write> groups:array<PacketGroup>;
@group(0) @binding(6) var<storage,read_write> receivers:array<vec4<f32>>;
@group(0) @binding(7) var<storage,read_write> bundles:array<Bundle>;
@group(0) @binding(8) var<storage,read> birthGenerations:array<u32>;
@group(0) @binding(9) var<storage,read_write> sourceKeys:array<vec2<u32>>;
@group(0) @binding(10) var<storage,read_write> receiverKeys:array<vec2<u32>>;
var<workgroup> sums:array<vec4<f32>,64>;
var<workgroup> lower:array<vec3<f32>,64>;
var<workgroup> upper:array<vec3<f32>,64>;
var<workgroup> intervals:array<f32,64>;
var<workgroup> selected:array<u32,64>;
fn packetKeyLive(key:vec2<u32>)->bool{
 return key.x<net.counts.x&&key.y>0u&&key.y<0xffffffffu&&birthGenerations[key.x]==key.y&&particles[key.x].anchor.w>0;
}
fn sourceMember(slot:u32)->bool{
 let stride=net.sampling.x;
 return stride==1u || sampledSlot(slot-slot%stride,net.counts.x,stride,0xa511e9b3u)==slot;
}
fn packetPower(p:Particle)->f32{
 if(p.anchor.w<=0){return 0.0;}let radius=particleLightBaseRadius(p,optical);
 let fade=select(1.0,particleLifeFade(p.motion.w,optical.lifeControl.y),optical.lifeControl.x>0);
 // Importance only. This area/interval proxy is not exported emitted power.
 return max(0.0,dot(particleLightIntrinsic(p),vec3<f32>(.2126,.7152,.0722)))*p.shape.w*radius.x*radius.y*fade;
}
@compute @workgroup_size(64) fn sourceSeeds(@builtin(workgroup_id) id:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let group=id.x;let first=group*net.counts.x/net.counts.z;let end=(group+1u)*net.counts.x/net.counts.z;var chosen=vec4<f32>(0);var slot=0u;
 // A surviving seed locates the partition. It need not be
 // in this draw's sample: assignSources still gates every contributor.
 let old=sourceKeys[group];let keep=packetKeyLive(old);
 if(!keep){for(var i=first+tid;i<end;i+=64u){if(!sourceMember(i)){continue;}let p=particles[i];let w=packetPower(p);let generation=birthGenerations[i];if(w>chosen.w&&generation>0u&&generation<0xffffffffu){chosen=vec4<f32>(p.anchor.xyz,w);slot=i;}}}
 sums[tid]=chosen;selected[tid]=slot;workgroupBarrier();for(var stride=32u;stride>0u;stride/=2u){if(tid<stride&&sums[tid+stride].w>sums[tid].w){sums[tid]=sums[tid+stride];selected[tid]=selected[tid+stride];}workgroupBarrier();}
 if(tid==0u){if(keep){seeds[group]=vec4<f32>(particles[old.x].anchor.xyz,1);}else{var key=vec2<u32>(0);if(sums[0].w>0){key=vec2<u32>(selected[0],birthGenerations[selected[0]]);}sourceKeys[group]=key;seeds[group]=vec4<f32>(sums[0].xyz,select(0.0,1.0,key.y>0u));}}
}
@compute @workgroup_size(64) fn assignSources(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=net.counts.x){return;}let p=particles[i];var selected=0xffffffffu;var nearest=3.402823e38;
 if(sourceMember(i)&&packetPower(p)>0){for(var g=0u;g<net.counts.z;g++){if(seeds[g].w<=0){continue;}let delta=p.anchor.xyz-seeds[g].xyz;let d=dot(delta,delta);if(d<nearest){nearest=d;selected=g;}}}
 membership[i]=selected;
}
@compute @workgroup_size(64) fn refitSources(@builtin(workgroup_id) id:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let group=id.x;var sum=vec4<f32>(0);var lo=vec3<f32>(3.402823e38);var hi=-lo;var halfInterval=0.0;
 for(var i=tid;i<net.counts.x;i+=64u){if(membership[i]!=group){continue;}let p=particles[i];let w=packetPower(p)*f32(blockSize(i-i%net.sampling.x,net.counts.x,net.sampling.x));sum+=vec4<f32>(p.anchor.xyz*w,w);
  // Conservative envelope for all rotated projected base supports.
  let r=2.5*length(particleLightBaseRadius(p,optical));lo=min(lo,p.anchor.xyz-vec3<f32>(r));hi=max(hi,p.anchor.xyz+vec3<f32>(r));halfInterval=max(halfInterval,p.shape.w*.5);}
 sums[tid]=sum;lower[tid]=lo;upper[tid]=hi;intervals[tid]=halfInterval;workgroupBarrier();
 for(var stride=32u;stride>0u;stride/=2u){if(tid<stride){sums[tid]+=sums[tid+stride];lower[tid]=min(lower[tid],lower[tid+stride]);upper[tid]=max(upper[tid],upper[tid+stride]);intervals[tid]=max(intervals[tid],intervals[tid+stride]);}workgroupBarrier();}
 if(tid==0u){var g:PacketGroup;if(sums[0].w>0){g.center=vec4<f32>(sums[0].xyz/sums[0].w,sums[0].w);g.lo=vec4<f32>(lower[0],1);g.hi=vec4<f32>(upper[0],intervals[0]);}groups[group]=g;}
}
// Divide the Fine box into exactly N equal-volume cells. A layer or row
// with an extra site gets proportionally more space, not a missing corner.
fn spatialBand(rank:u32,total:u32,bands:u32)->vec3<u32>{
 let band=rank*bands/total;
 let first=(band*total+bands-1u)/bands;
 let end=((band+1u)*total+bands-1u)/bands;
 return vec3<u32>(rank-first,end-first,first+end);
}
@compute @workgroup_size(64) fn spatialReceivers(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let n=net.counts.y;if(i>=n){return;}
 let layer=spatialBand(i,n,net.sampling.y);
 let rows=clamp(u32(round(sqrt(f32(layer.y)*net.extent.z/net.extent.x))),1u,layer.y);
 let row=spatialBand(layer.x,layer.y,rows);
 let uvw=vec3<f32>((f32(row.x)+.5)/f32(row.y),.5*f32(layer.z)/f32(n),.5*f32(row.z)/f32(layer.y));
 receivers[i]=vec4<f32>(net.origin.xyz+net.extent.xyz*uvw,net.quality.x);
 // Reserved generation cannot match a material carrier after a switch.
 receiverKeys[i]=vec2<u32>(i,0xffffffffu);
}
@compute @workgroup_size(64) fn receiverSeeds(@builtin(workgroup_id) id:vec3<u32>,@builtin(local_invocation_index) tid:u32){
 let group=id.x;let first=group*net.counts.x/net.counts.y;let end=(group+1u)*net.counts.x/net.counts.y;var chosen=vec4<f32>(0);var slot=0u;
 let old=receiverKeys[group];var keep=packetKeyLive(old);if(keep){let p=particles[old.x];keep=packetPower(p)+particleLightExtinction(p,optical)*p.shape.w>0;}
 if(!keep){for(var i=first+tid;i<end;i+=64u){let p=particles[i];let generation=birthGenerations[i];if(p.anchor.w<=0||generation==0u||generation==0xffffffffu){continue;}let importance=packetPower(p)+particleLightExtinction(p,optical)*p.shape.w;
  if(importance>chosen.w){chosen=vec4<f32>(p.anchor.xyz,importance);slot=i;}}}
 sums[tid]=chosen;selected[tid]=slot;workgroupBarrier();for(var stride=32u;stride>0u;stride/=2u){if(tid<stride&&sums[tid+stride].w>sums[tid].w){sums[tid]=sums[tid+stride];selected[tid]=selected[tid+stride];}workgroupBarrier();}
 if(tid==0u){if(keep){receivers[group]=vec4<f32>(particles[old.x].anchor.xyz,net.quality.x);}else{var key=vec2<u32>(0);if(sums[0].w>0){key=vec2<u32>(selected[0],birthGenerations[selected[0]]);}receiverKeys[group]=key;receivers[group]=vec4<f32>(sums[0].xyz,select(0.0,net.quality.x,key.y>0u));}}
}
@compute @workgroup_size(64) fn buildBundles(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=net.counts.y*net.counts.z*net.counts.w){return;}
 let pair=i/net.counts.w;let face=i%net.counts.w;let receiver=pair/net.counts.z;let source=pair%net.counts.z;let r=receivers[receiver];let g=groups[source];
 var b:Bundle;b.ids=vec4<u32>(receiver,source,face,0);b.origin=vec4<f32>(r.xyz,0);b.forward=vec4<f32>(0,0,1,1);b.right=vec4<f32>(1,0,0,1);b.up=vec4<f32>(0,1,0,1);
 if(r.w<=0||g.center.w<=0){bundles[i]=b;return;}
 let delta=g.center.xyz-r.xyz;let distance=length(delta);let extent=(g.hi.xyz-g.lo.xyz)*.5;let middle=(g.hi.xyz+g.lo.xyz)*.5-r.xyz;
 let ratio=(length(extent)+g.hi.w)/max(distance,1e-20);let close=ratio>net.quality.y;
 if(!close&&face>0u){bundles[i]=b;return;}
 var forward=vec3<f32>(0,0,1);if(distance>0){forward=delta/distance;}
 if(close){if(net.counts.w==6u){let directions=array<vec3<f32>,6>(vec3<f32>(1,0,0),vec3<f32>(-1,0,0),vec3<f32>(0,1,0),vec3<f32>(0,-1,0),vec3<f32>(0,0,1),vec3<f32>(0,0,-1));forward=directions[face];}
  else{let z=1.0-2.0*(f32(face)+.5)/f32(net.counts.w);let phi=f32(face)*2.399963229728653;let r=sqrt(max(0.0,1.0-z*z));forward=vec3<f32>(r*cos(phi),r*sin(phi),z);}}
 let seed=select(vec3<f32>(0,1,0),vec3<f32>(1,0,0),abs(forward.y)>.9);let right=normalize(cross(seed,forward));let up=cross(forward,right);
 // The directional interval is independent of transverse support. Extend
 // only axial reach; do not turn the acquired length into transverse area.
 let far=dot(middle,forward)+dot(extent,abs(forward))+g.hi.w;
 if(far<=0){bundles[i]=b;return;}
 var halfSize=max(vec2<f32>(net.quality.z),vec2<f32>(abs(dot(middle,right))+dot(extent,abs(right)),abs(dot(middle,up))+dot(extent,abs(up))));
 if(close){halfSize=vec2<f32>(r.w);}
 var weight=atan2(halfSize.x*halfSize.y,max(distance,1e-20)*sqrt(distance*distance+dot(halfSize,halfSize)))/3.141592653589793;
 if(close){weight=1.0/f32(net.counts.w);}
 b.forward=vec4<f32>(forward,far);b.right=vec4<f32>(right,halfSize.x);b.up=vec4<f32>(up,halfSize.y);b.weight=vec4<f32>(weight*net.quality.w,ratio,select(0.0,1.0,close),0);bundles[i]=b;
}
`;

export function createPacketNetwork(device,historyStep={}){
 const module=device.createShaderModule({label:'current material packet network',code:PACKET_NETWORK_WGSL}),transport=createPacketBundleTransport(device),pipelines={};
 let resources=null,key=null,latest=null,epoch=null,sourceStep=null;const retire=items=>queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>items.forEach(b=>b.destroy())));
 let preparing=null,comparison=null,submission=null;
 return {
  prepare(s={}){return preparing??=Promise.all([transport.prepare(),...(isOblique(s.mode)?[(comparison??=createObliqueComparison(device,retire,historyStep)).prepare(s)]:[]),...['sourceSeeds','assignSources','refitSources','receiverSeeds','spatialReceivers','buildBundles'].map(async entry=>{pipelines[entry]=await device.createComputePipelineAsync({label:'packet network '+entry,layout:'auto',compute:{module,entryPoint:entry}});})]);},
  encode(encoder,{material,settings,triangles=null,triangleCount=0,deferSubmission=null}){
   if(!material.birthGenerations||material.birthGenerations.size<material.slots*4)throw Error('Packet anchors require current primary birth generations');
   const s=packetNetworkSettings(settings),paired=isOblique(s.mode);
   const oblique=paired?(comparison??=createObliqueComparison(device,retire,historyStep)).plan(material,s):null;
   const count=oblique?.count??s.receivers*s.sources*s.nearDirections,capacity=Math.max(1,count);
   packetBundlePlan(device.limits,{width:s.width,height:s.width,sections:s.sections,bundles:capacity,slots:material.slots,receivers:s.receivers});
   if(Math.max(s.sources,s.receivers)>device.limits.maxComputeWorkgroupsPerDimension)throw Error('Packet network exceeds effective reduction dispatch');
   const next=JSON.stringify([material.slots,s.receivers,s.sources]);
   if(next!==key){if(resources)retire(Object.values(resources));const storage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC;
    resources={params:device.createBuffer({size:80,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),seeds:device.createBuffer({size:s.sources*16,usage:storage}),membership:device.createBuffer({size:material.slots*4,usage:storage}),groups:device.createBuffer({size:s.sources*48,usage:storage}),centers:device.createBuffer({size:s.receivers*16,usage:storage}),bundles:device.createBuffer({size:capacity*96,usage:storage}),sourceKeys:device.createBuffer({size:s.sources*8,usage:storage}),receiverKeys:device.createBuffer({size:s.receivers*8,usage:storage})};key=next;epoch=null;}
   if(epoch!==material.identity.epoch){encoder.clearBuffer(resources.sourceKeys);encoder.clearBuffer(resources.receiverKeys);}
   // Snapshot the first submitted source partition of a step, including
   // empty groups. Preview edits must not seed one another. sourceSeeds
   // rechecks all generations, and the last live edit carries into motion.
   const held=paired&&epoch===material.identity.epoch&&sourceStep===material.identity.step;
   if(paired&&!resources.heldKeys)resources.heldKeys=device.createBuffer({size:resources.sourceKeys.size,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
   if(held)encoder.copyBufferToBuffer(resources.heldKeys,0,resources.sourceKeys,0,resources.sourceKeys.size);
   if(resources.bundles.size!==capacity*96){retire([resources.bundles]);resources.bundles=device.createBuffer({size:capacity*96,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC});}
   const domain=material.domain,extent=domain.dims.map(n=>n*domain.pitch),pitch=s.receiverRadius;
   const spatial=paired&&s.receiverPlacement==='spatial';
   const r=resources,data=new ArrayBuffer(80);
   new Uint32Array(data).set([material.slots,s.receivers,s.sources,s.nearDirections]);
   new Float32Array(data).set([s.receiverRadius,s.nearRatio,material.domain.pitch,s.gain],4);
   new Uint32Array(data)[8]=paired?s.emitterStride:1;
   if(spatial){
    const [x,y,z]=extent;
    new Uint32Array(data)[9]=Math.min(s.receivers,Math.max(1,Math.round(Math.cbrt(s.receivers*y*y/(x*z)))));
    new Float32Array(data).set([...domain.origin,0,...extent],12);
   }
   device.queue.writeBuffer(r.params,0,data);
   try{
   for(const [entry,entries,groups] of [
    ['sourceSeeds',[[0,material.particles],[1,material.options],[2,r.params],[3,r.seeds],[8,material.birthGenerations],[9,r.sourceKeys]],s.sources],
    ['assignSources',[[0,material.particles],[1,material.options],[2,r.params],[3,r.seeds],[4,r.membership]],Math.ceil(material.slots/64)],
    ['refitSources',[[0,material.particles],[1,material.options],[2,r.params],[4,r.membership],[5,r.groups]],s.sources],
    spatial?['spatialReceivers',[[2,r.params],[6,r.centers],[10,r.receiverKeys]],Math.ceil(s.receivers/64)]:
    ['receiverSeeds',[[0,material.particles],[1,material.options],[2,r.params],[6,r.centers],[8,material.birthGenerations],[10,r.receiverKeys]],s.receivers],
    ['buildBundles',[[2,r.params],[5,r.groups],[6,r.centers],[7,r.bundles]],Math.ceil(count/64)]]){
    if(paired&&entry==='buildBundles'){comparison.begin(encoder,material,s,r,oblique);continue;}
    const p=pipelines[entry]??=device.createComputePipeline({label:'packet network '+entry,layout:'auto',compute:{module,entryPoint:entry}});
    const bind=device.createBindGroup({layout:p.getBindGroupLayout(0),entries:entries.map(([binding,buffer])=>({binding,resource:{buffer}}))});
    const pass=encoder.beginComputePass({label:'packet network '+entry});pass.setPipeline(p);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(groups);pass.end();
    if(paired&&!held&&entry==='sourceSeeds')encoder.copyBufferToBuffer(r.sourceKeys,0,r.heldKeys,0,r.sourceKeys.size);
   }
   // The 40k-slot, 24-beam cockpit fits even its worst case in 3.84 MB.
   // Its old 320 kB resident-column list overflowed at 157343 actual hits.
   const result=count?transport.encode(encoder,{material,cull:paired,candidateReserveBytes:paired?4*1024*1024:0,bundleMeansOnly:paired,emitterStride:paired?s.emitterStride:1,rayStride:paired?s.rayStride:1,bundles:{buffer:r.bundles,count},membership:r.membership,width:s.width,height:s.width,sections:s.sections,receivers:s.receivers,triangles,triangleCount}):{
    identity:{...material.identity},submission:null,buffer:null,
    receipt:{identity:{...material.identity},coverage:{...material.coverage},bytes:0,bundles:0,rays:0,work:{rasterSubmission:'none-history-only',submittedInstances:0,subrays:0,sectionReads:0,solidTriangles:0}}
   };
   const field=paired?comparison.finish(encoder,r,result.buffer,s.receivers):result.buffer;
   const receiverDescription=spatial?'fixed equal-volume sites in the Fine domain':'primary epoch/slot/birth anchors; reseeded on replacement or loss';
   const receipt={...result.receipt,settings:s,sourcePartition:paired&&s.emitterStride>1?'block-sampled emissive carriers around surviving source anchors':'current disjoint membership around surviving primary anchors; every source member retained',receivers:receiverDescription,near:s.nearDirections===6?'six-axis spherical quadrature inside broad source support':'fixed spherical Fibonacci quadrature inside broad source support',far:'orthographic source footprint; finite rectangular solid angle',sourceCoverage:'current admitted optical particles only',temporalReuse:false,persistentAnchors:true,bytes:result.receipt.bytes+(paired?comparison.bytes:0)+Object.values(r).reduce((sum,b)=>sum+b.size,0)};
   if(paired){
    Object.assign(receipt,{history:oblique.history?'retained receiver and neighborhood observations':'previous neighbor observation',quantity:oblique.history?'sum over distinct measured source groups':'one matched source group contribution',near:'same directed footprint approximation, including broad groups',far:'current receiver to current group center',temporalReuse:true,display:s.reuseDisplay});
    Object.assign(receipt.work,{historySlots:oblique.k,acquisitionBundles:oblique.fresh,auditBundles:oblique.audit});
    if(!oblique.history)receipt.work.awaitingMatchedStep=oblique.awaitingMatchedStep;
   }
   const fieldResult={identity:result.identity,centers:r.centers,radiance:field,receiverCount:s.receivers,grid:{origin:[...domain.origin],dims:extent.map(n=>Math.ceil(n/pitch)),pitch},maxAgeSteps:1,receipt};
   // Direct callers own submission. The material handoff can still refuse
   // its encoder after this function returns, including on a cold start.
   const settle=accepted=>{
    if(!accepted){comparison?.discard();latest=null;submission=null;return;}
    if(paired)comparison.commit();
    sourceStep=paired?result.identity.step:null;
    epoch=material.identity.epoch;latest=receipt;submission=result.submission;
   };
   if(deferSubmission)deferSubmission(settle);else settle(true);
   return fieldResult;
   }catch(error){comparison?.discard();throw error;}
  },
  inspectReuse:options=>latest?.temporalReuse&&comparison?comparison.inspect(submission,options):Promise.resolve({available:false,reason:'No oblique comparison'}),
  read:()=>latest,
  get buffers(){return {...resources,...(transport.buffers?{transport:transport.buffers}:{})};},
  dispose(){comparison?.dispose();transport.dispose();if(resources)retire(Object.values(resources));resources=null;key=null;latest=null;epoch=null;},
 };
}
