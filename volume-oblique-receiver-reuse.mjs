import {PACKET_BUNDLE_STRUCT_WGSL} from './volume-packet-candidates.mjs';

// The reference and borrowed fields estimate the SAME selected source, not the
// total from all groups. Reapply the destination's current solid angle to both.
const shader=/* wgsl */`${PACKET_BUNDLE_STRUCT_WGSL}
struct Group {center:vec4<f32>,lo:vec4<f32>,hi:vec4<f32>}
struct Observation {donorKey:vec2<u32>,sourceKey:vec2<u32>,ids:vec4<u32>,origin:vec4<f32>,endpoint:vec4<f32>,value:vec4<f32>}
struct Reading {ids:vec4<u32>,origin:vec4<f32>,endpoint:vec4<f32>,oldOrigin:vec4<f32>,oldEndpoint:vec4<f32>,borrowed:vec4<f32>,fresh:vec4<f32>}
struct Setup {counts:vec4<u32>,scale:vec4<f32>}
@group(0) @binding(0) var<uniform> cfg:Setup;
@group(0) @binding(1) var<storage,read> groups:array<Group>;
@group(0) @binding(2) var<storage,read> centers:array<vec4<f32>>;
@group(0) @binding(3) var<storage,read> rk:array<vec2<u32>>;
@group(0) @binding(4) var<storage,read> sk:array<vec2<u32>>;
@group(0) @binding(5) var<storage,read> prior:array<Observation>;
@group(0) @binding(6) var<storage,read_write> bundles:array<Bundle>;
@group(0) @binding(7) var<storage,read_write> picks:array<u32>;
@group(0) @binding(8) var<storage,read> means:array<vec4<f32>>;
@group(0) @binding(9) var<storage,read_write> next:array<Observation>;
@group(0) @binding(10) var<storage,read_write> readings:array<Reading>;
@group(0) @binding(11) var<storage,read_write> result:array<vec4<f32>>;
const NONE=0xffffffffu;
fn valid(o:Observation,i:u32)->bool{
 if(o.value.w==0 || o.ids.x>=cfg.counts.y || o.ids.y>=cfg.counts.z||cfg.counts.z-o.ids.y>cfg.counts.w){return false;}
 return all(o.donorKey==rk[i]) && all(o.sourceKey==sk[o.ids.x]) && groups[o.ids.x].center.w>0;
}
fn directed(r:u32,s:u32)->Bundle{
 var b:Bundle;b.ids=vec4<u32>(r,s,0,0);if(s==NONE||centers[r].w<=0){return b;}
 let g=groups[s];let at=centers[r].xyz;let delta=g.center.xyz-at;let len=length(delta);
 if(g.center.w<=0||len<1e-6){return b;}
 let axis=delta/len;let seed=select(vec3<f32>(0,1,0),vec3<f32>(1,0,0),abs(axis.y)>.9);
 let right=normalize(cross(seed,axis));let up=cross(axis,right);
 let extent=(g.hi.xyz-g.lo.xyz)*.5;let mid=(g.hi.xyz+g.lo.xyz)*.5-at;
 let halfSize=max(vec2<f32>(cfg.scale.x),vec2<f32>(abs(dot(mid,right))+dot(extent,abs(right)),abs(dot(mid,up))+dot(extent,abs(up))));
 let weight=atan2(halfSize.x*halfSize.y,len*sqrt(len*len+dot(halfSize,halfSize)))/3.14159265;
 b.origin=vec4<f32>(at,0);b.forward=vec4<f32>(axis,dot(mid,axis)+dot(extent,abs(axis))+g.hi.w);
 b.right=vec4<f32>(right,halfSize.x);b.up=vec4<f32>(up,halfSize.y);b.weight.x=weight;return b;
}
@compute @workgroup_size(64) fn choose(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}let sources=cfg.counts.y;let step=cfg.counts.z;let period=cfg.counts.w;
 let offset=r%period;let round=step/period+u32(step%period>=period-offset);
 let old=prior[r];let live=valid(old,r);var own=NONE;var acquire:Bundle;
 if(live){own=old.ids.x;}
 let due=!live||step-old.ids.y>=period||(step%period==offset&&old.ids.y!=step);
 if(due){
  for(var j=0u;j<sources;j++){let s=(r+round+j)%sources;let b=directed(r,s);if(b.weight.x>0){own=s;acquire=b;break;}}
 }
 bundles[r*2u]=acquire;
 var best=NONE;var closest=centers[r].w*centers[r].w;var audit:Bundle;
 for(var i=0u;i<cfg.counts.x;i++){
  if(i==r){continue;}let o=prior[i];if(!valid(o,i)||o.ids.x==own||centers[i].w<=0){continue;}
  let v=centers[i].xyz-centers[r].xyz;let dist=dot(v,v);
  if(dist>closest){continue;}let b=directed(r,o.ids.x);if(b.weight.x<=0){continue;}
  best=i;closest=dist;audit=b;
 }
 bundles[r*2u+1u]=audit;picks[r]=best;
}
@compute @workgroup_size(64) fn remember(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}let b=bundles[r*2u];let m=means[r*2u];
 var o:Observation;if(valid(prior[r],r)){o=prior[r];}
 if(b.weight.x>0){o.value=vec4<f32>(m.xyz/b.weight.x,m.w);o.ids=vec4<u32>(b.ids.y,cfg.counts.z,0,0);
 o.donorKey=rk[r];o.sourceKey=sk[b.ids.y];o.origin=b.origin;o.endpoint=groups[b.ids.y].center;}
 next[r]=o;
}
@compute @workgroup_size(64) fn compare(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}var row:Reading;let donor=picks[r];row.ids.x=NONE;
 if(donor!=NONE){let o=prior[donor];let b=bundles[r*2u+1u];let m=means[r*2u+1u];
  row.ids=vec4<u32>(donor,o.ids.x,cfg.counts.z-o.ids.y,cfg.counts.z);row.origin=b.origin;row.endpoint=groups[o.ids.x].center;row.oldOrigin=o.origin;row.oldEndpoint=o.endpoint;
  row.borrowed=vec4<f32>(o.value.xyz*b.weight.x*cfg.scale.y,m.w);row.fresh=vec4<f32>(m.xyz*cfg.scale.y,m.w);
 }
 readings[r]=row;var value=row.borrowed;
 if(cfg.scale.z==1){value=row.fresh;}else if(cfg.scale.z==2){value=vec4<f32>(abs(row.borrowed.xyz-row.fresh.xyz),row.fresh.w);}
 result[r]=value;
}`;

export function createObliqueComparison(device,retire){
 const module=device.createShaderModule({label:'matched receiver light comparison',code:shader});
 const pipes={};let allocated=null,previousStep=null,cacheKey=null,identity=null;
 const pipe=entry=>pipes[entry]??=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:entry}});
 function dispatch(encoder,entry,bindings,n){
  const p=pipe(entry),pass=encoder.beginComputePass({label:'oblique '+entry});
  pass.setPipeline(p);pass.setBindGroup(0,device.createBindGroup({layout:p.getBindGroupLayout(0),entries:bindings.map(([binding,buffer])=>({binding,resource:{buffer}}))}));pass.dispatchWorkgroups(Math.ceil(n/64));pass.end();
 }
 function release(){if(allocated)retire(Object.values(allocated));allocated=null;previousStep=null;cacheKey=null;identity=null;}
 return {
  prepare:()=>Promise.all(['choose','remember','compare'].map(async entry=>{pipes[entry]=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:entry}});})),
  begin(encoder,material,s,r){
   const n=s.receivers;
   if(!allocated||allocated.picks.size!==n*4){release();
    const storage=size=>device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
    allocated={params:device.createBuffer({size:32,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),prior:storage(n*80),next:storage(n*80),picks:storage(n*4),readings:storage(n*112),result:storage(n*16)};
   }
   const a=allocated,step=material.identity.step,key=JSON.stringify([material.identity.epoch,material.slots,material.domain,s.sources,s.width,s.sections,s.reuseEvery,s.emitterStride,s.rayStride]);
   if(key!==cacheKey||step<previousStep){encoder.clearBuffer(a.prior);encoder.clearBuffer(a.next);previousStep=null;cacheKey=key;}
   if(previousStep!==null&&previousStep!==step)encoder.copyBufferToBuffer(a.next,0,a.prior,0,a.next.size);
   previousStep=step;identity={...material.identity};
   const data=new ArrayBuffer(32);new Uint32Array(data).set([n,s.sources,step,s.reuseEvery]);new Float32Array(data).set([material.domain.pitch,s.gain,['borrowed','fresh','difference'].indexOf(s.reuseDisplay),0],4);
   device.queue.writeBuffer(a.params,0,data);dispatch(encoder,'choose',[[0,a.params],[1,r.groups],[2,r.centers],[3,r.receiverKeys],[4,r.sourceKeys],[5,a.prior],[6,r.bundles],[7,a.picks]],n);
  },
  get bytes(){return allocated?Object.values(allocated).reduce((n,b)=>n+b.size,0):0;},
  finish(encoder,r,means,n){
   const a=allocated;dispatch(encoder,'remember',[[0,a.params],[1,r.groups],[3,r.receiverKeys],[4,r.sourceKeys],[5,a.prior],[6,r.bundles],[8,means],[9,a.next]],n);
   dispatch(encoder,'compare',[[0,a.params],[1,r.groups],[5,a.prior],[6,r.bundles],[7,a.picks],[8,means],[10,a.readings],[11,a.result]],n);return a.result;
  },
  async inspect(submission){
   if(!allocated||!identity)return {available:false,reason:'No measured connections'};
   const a=allocated,stamp={...identity},read=device.createBuffer({size:a.readings.size+24,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
   try{const e=device.createCommandEncoder();e.copyBufferToBuffer(a.readings,0,read,0,a.readings.size);e.copyBufferToBuffer(submission,0,read,a.readings.size,24);device.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);
    const data=read.getMappedRange(),u=new Uint32Array(data,0,a.readings.size/4),f=new Float32Array(data);const rows=[];
    for(let i=0;i<u.length;i+=28){const xyz=j=>Array.from(f.subarray(i+j,i+j+3)),origin=xyz(4),end=xyz(8),delta=end.map((v,k)=>v-origin[k]);rows.push({receiver:i/28,valid:u[i]!==0xffffffff&&f[i+27]>0,donor:u[i]===0xffffffff?null:u[i],source:u[i]===0xffffffff?null:u[i+1],age:u[i]===0xffffffff?null:u[i+2],origin,end,direction:delta.map(v=>v/(Math.hypot(...delta)||1)),donorOrigin:xyz(12),oldEnd:xyz(16),borrowed:xyz(20),fresh:xyz(24)});}
    const d=new Uint32Array(data,a.readings.size,6);return {available:true,identity:stamp,rows,draw:{submitted:d[1],fallback:d[4]!==0,candidates:d[5]}};
   }finally{read.destroy();}
  },dispose:release
 };
}
