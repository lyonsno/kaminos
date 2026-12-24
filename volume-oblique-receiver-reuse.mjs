import {PACKET_BUNDLE_STRUCT_WGSL} from './volume-packet-candidates.mjs';

// The reference and borrowed fields estimate the SAME selected source, not the
// total from all groups. Reapply the destination's current solid angle to both.
const shader=/* wgsl */`${PACKET_BUNDLE_STRUCT_WGSL}
struct Group {center:vec4<f32>,lo:vec4<f32>,hi:vec4<f32>}
struct Observation {donorKey:vec2<u32>,sourceKey:vec2<u32>,ids:vec4<u32>,origin:vec4<f32>,endpoint:vec4<f32>,value:vec4<f32>}
struct Reading {ids:vec4<u32>,origin:vec4<f32>,endpoint:vec4<f32>,oldOrigin:vec4<f32>,oldEndpoint:vec4<f32>,borrowed:vec4<f32>,fresh:vec4<f32>}
struct Setup {counts:vec4<u32>,scale:vec4<f32>,budget:vec4<u32>,sampling:vec2<u32>,awaitingMatchedStep:u32}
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
@group(0) @binding(12) var<storage,read_write> queries:array<Bundle>;
const NONE=0xffffffffu;
const REJECTED=0xfffffffeu;
fn audited()->bool{return cfg.budget.z>0u;}
fn stride()->u32{return select(1u,2u,audited());}
fn valid(o:Observation,i:u32)->bool{
 if(cfg.awaitingMatchedStep!=0u){return false;}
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
 bundles[r*stride()]=acquire;
 var best=NONE;var closest=cfg.scale.w*cfg.scale.w;var audit:Bundle;
 for(var i=0u;i<cfg.counts.x;i++){
  if(i==r||cfg.scale.w==0){continue;}let o=prior[i];if(!valid(o,i)||o.ids.x==own||centers[i].w<=0){continue;}
  let v=centers[i].xyz-centers[r].xyz;let dist=dot(v,v);
  if(dist>closest){continue;}let b=directed(r,o.ids.x);if(b.weight.x<=0){continue;}
  best=i;closest=dist;audit=b;
 }
 if(audited()){bundles[r*stride()+1u]=audit;}picks[r]=best;
}
@compute @workgroup_size(64) fn remember(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}let b=bundles[r*stride()];let m=means[r*stride()];
 var o:Observation;if(valid(prior[r],r)){o=prior[r];}
 if(b.weight.x>0){o.value=vec4<f32>(m.xyz/b.weight.x,m.w);o.ids=vec4<u32>(b.ids.y,cfg.counts.z,0,0);
 o.donorKey=rk[r];o.sourceKey=sk[b.ids.y];o.origin=b.origin;o.endpoint=groups[b.ids.y].center;}
 next[r]=o;
}
@compute @workgroup_size(64) fn compare(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}var row:Reading;let donor=picks[r];row.ids.x=NONE;
 if(donor!=NONE){let o=prior[donor];var b=directed(r,o.ids.x);var m=vec4<f32>(0);
  if(audited()){b=bundles[r*stride()+1u];m=means[r*stride()+1u];}
  row.ids=vec4<u32>(donor,o.ids.x,cfg.counts.z-o.ids.y,cfg.counts.z);row.origin=b.origin;row.endpoint=groups[o.ids.x].center;row.oldOrigin=o.origin;row.oldEndpoint=o.endpoint;
  row.borrowed=vec4<f32>(o.value.xyz*b.weight.x*cfg.scale.y,o.value.w);row.fresh=vec4<f32>(m.xyz*cfg.scale.y,m.w);
 }
 readings[r]=row;var value=row.borrowed;
 if(cfg.scale.z==1){value=row.fresh;}else if(cfg.scale.z==2){value=vec4<f32>(abs(row.borrowed.xyz-row.fresh.xyz),row.fresh.w);}
 result[r]=value;
}

// A source's importance is for path selection only. Never rescale a stored
// measurement by it: a black path through a bright plume can be correct.
fn uncertainty(o:Observation,b:Bundle,g:Group)->f32{
 let age=f32(cfg.counts.z-o.ids.y)/f32(cfg.counts.w);
 let change=abs(g.center.w-o.endpoint.w)/max(g.center.w,o.endpoint.w);
 let direction=normalize(o.endpoint.xyz-o.origin.xyz);
 let turn=1.0-clamp(dot(direction,b.forward.xyz),-1.0,1.0);
 let shift=distance(b.origin.xyz,o.origin.xyz)+distance(g.center.xyz,o.endpoint.xyz);
 let span=max(cfg.scale.x,distance(g.center.xyz,b.origin.xyz));
 let relit=g.center.w>o.endpoint.w && all(o.value.xyz==vec3<f32>(0));
 return age+change*select(2.0,3.0,relit)+turn+min(shift/span,2.0);
}
fn matches(o:Observation,r:u32,s:u32)->bool{
 return o.value.w>0 && o.ids.x==s && o.ids.y<cfg.counts.z &&
  all(o.donorKey==rk[r]) && all(o.sourceKey==sk[s]);
}
@compute @workgroup_size(64) fn chooseHistory(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}
 let k=cfg.budget.x;let center=centers[r];
 // Descending projected importance. Resolve ties by group index. Reconnect
 // observations by keys, not rank: groups can exchange ranks while moving.
 var lastScore=3.402823e38;var lastGroup=NONE;
 for(var j=0u;j<k;j++){
  let slot=r*k+j;var score=0.0;var b:Bundle;var s=NONE;
  for(var candidate=0u;candidate<cfg.counts.y;candidate++){
   let targetBeam=directed(r,candidate);let importance=targetBeam.weight.x*groups[candidate].center.w;
   if(importance>lastScore || (importance==lastScore && candidate<=lastGroup)){continue;}
   if(importance>score){score=importance;s=candidate;b=targetBeam;}
  }
  lastScore=score;lastGroup=s;
  b.ids.y=s;b.weight.z=score;queries[slot]=b;
 }
 // Capacity is finite: pair new requests with displaced old observations
 // one-to-one. Keep the incumbent until a real measurement replaces it.
 var displaced=0u;
 for(var j=0u;j<k;j++){
  let slot=r*k+j;let request=queries[slot];var s=request.ids.y;var b=request;
  var retained=false;var own:Observation;
  for(var t=0u;t<k;t++){
   let o=prior[r*k+t];if(matches(o,r,s)){retained=true;own=o;break;}
  }
  while(!retained && displaced<k){
   let o=prior[r*k+displaced];displaced++;
   if(o.value.w<=0 || !matches(o,r,o.ids.x)){continue;}
   var wanted=false;
   for(var t=0u;t<k;t++){if(queries[r*k+t].ids.y==o.ids.x){wanted=true;break;}}
   if(wanted){continue;}
   let incumbent=directed(r,o.ids.x);
   if(incumbent.weight.x>0){b=incumbent;s=o.ids.x;own=o;break;}
  }
  var row:Reading;row.ids=vec4<u32>(NONE,s,0,request.ids.y);
  if(s!=NONE){
   let g=groups[s];row.origin=b.origin;row.endpoint=g.center;
   var best=3.402823e38;var urgency=0.0;var disagreement=0.0;
   for(var i=0u;i<cfg.counts.x;i++){
    if(centers[i].w<=0 || (i!=r && (cfg.scale.w==0 || distance(centers[i].xyz,center.xyz)>cfg.scale.w))){continue;}
    for(var t=0u;t<k;t++){
     let o=prior[i*k+t];if(!matches(o,i,s)){continue;}
     let error=uncertainty(o,b,g);
     if(i==r){urgency=error;}
     // Compare unweighted measurements, not different receivers' angular
     // weights. A newer, compatible dissenting path buys a recheck, not fill.
     if(retained && o.ids.y>own.ids.y){
      let scale=max(1e-8,length(o.value.xyz)+length(own.value.xyz));
      disagreement=max(disagreement,distance(o.value.xyz,own.value.xyz)/(scale*(1.0+error)));
     }
     let cost=error+select(0.5,0.0,i==r);
     if(cost<best){
      best=cost;row.ids.x=i;row.ids.z=cfg.counts.z-o.ids.y;
      row.oldOrigin=o.origin;row.oldEndpoint=o.endpoint;
      // Reading validity: 0 missing, 1 current sampling, 2 earlier sampling.
      // This tag is inspection-only, never an optical weight.
      row.borrowed=vec4<f32>(o.value.xyz*b.weight.x*cfg.scale.y,select(1.0,2.0,any(o.ids.zw!=cfg.sampling)));
     }
    }
   }
   // Cold, uncovered paths first, then fill locally borrowed slots. Age
   // eventually outweighs changes in power or relative endpoint geometry.
   if(own.value.w==0){urgency=select(3.0,5.0,row.ids.x==NONE);}
   queries[slot].weight.y=select(urgency+2.0*disagreement,3.0,s!=request.ids.y);
   row.origin.w=disagreement;row.oldOrigin.w=queries[slot].weight.y;
  }
  // Only measured paths persist. A borrowed reading cannot reseed itself.
  if(cfg.budget.w!=0u){next[slot]=own;}
  readings[slot]=row;
 }
}
@compute @workgroup_size(64) fn schedule(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let n=cfg.counts.x*cfg.budget.x;if(i>=n){return;}
 let fresh=cfg.budget.y;var b=queries[i];var selected=NONE;
 if(b.weight.x>0 && fresh>0u){
  // Parallel rank with early rejection. Exactly one writer per fresh path,
  // no host readback of the live group counts or the winning connections.
  var rank=0u;
  for(var j=0u;j<n && rank<fresh;j++){
   let other=queries[j].weight;
   if(other.y>b.weight.y || (other.y==b.weight.y &&
     (other.z>b.weight.z || (other.z==b.weight.z && j<i)))){rank++;}
  }
  if(rank<fresh){selected=rank;bundles[rank]=b;}
 }
 picks[i]=selected;
 if(audited() && readings[i].ids.x!=NONE){bundles[fresh+i]=directed(i/cfg.budget.x,readings[i].ids.y);}
}
@compute @workgroup_size(64) fn rememberHistory(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=cfg.counts.x*cfg.budget.x||picks[i]==NONE){return;}
 let b=queries[i];let m=means[picks[i]];if(m.w<=0){picks[i]=REJECTED;return;}
 var o:Observation;o.value=vec4<f32>(m.xyz/b.weight.x,m.w);
 o.ids=vec4<u32>(b.ids.y,cfg.counts.z,cfg.sampling);o.donorKey=rk[b.ids.x];o.sourceKey=sk[b.ids.y];
 o.origin=b.origin;o.endpoint=groups[b.ids.y].center;next[i]=o;
}
@compute @workgroup_size(64) fn resolveHistory(@builtin(global_invocation_id) id:vec3<u32>){
 let r=id.x;if(r>=cfg.counts.x){return;}
 var sum=vec3<f32>(0);var matched=vec3<f32>(0);var found=false;var complete=true;
 for(var j=0u;j<cfg.budget.x;j++){
  let i=r*cfg.budget.x+j;if(readings[i].ids.x==NONE){continue;}
  found=true;sum+=readings[i].borrowed.xyz;
  if(audited()){
   let m=means[cfg.budget.y+i];readings[i].fresh=vec4<f32>(m.xyz*cfg.scale.y,m.w);
   matched+=readings[i].fresh.xyz;complete=complete&&m.w>0;
  }
 }
 if(cfg.scale.z==1){sum=matched;}else if(cfg.scale.z==2){sum=abs(sum-matched);}
 result[r]=vec4<f32>(sum,select(0.0,1.0,found&&(cfg.scale.z==0||complete)));
}`;

export function obliqueHistoryBudget(s){
 const k=Math.min(s.rememberedSources,s.sources),raysPerPath=s.width*s.width;
 return {k,raysPerPath,paths:Math.min(s.receivers*k,Math.floor(s.freshRays/raysPerPath))};
}

export function createObliqueComparison(device,retire,historyStep){
 const module=device.createShaderModule({label:'oblique receiver light',code:shader});
 const pipes={};let allocated=null,previousStep=null,cacheKey=null,identity=null,current=null;
 const pipe=entry=>pipes[entry]??=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:entry}});
 function dispatch(encoder,entry,bindings,n){
  const p=pipe(entry),pass=encoder.beginComputePass({label:'oblique '+entry});
  pass.setPipeline(p);pass.setBindGroup(0,device.createBindGroup({layout:p.getBindGroupLayout(0),entries:bindings.map(([binding,buffer])=>({binding,resource:{buffer}}))}));pass.dispatchWorkgroups(Math.ceil(n/64));pass.end();
 }
 let pending=null;
 function discard(){
  if(pending&&allocated!==pending.buffers)retire(Object.values(pending.buffers));
  pending=null;
 }
 function release(){discard();if(allocated)retire(Object.values(allocated));allocated=null;previousStep=null;cacheKey=null;identity=null;current=null;}
 return {
  discard,
  prepare(s){const entries=s.mode==='oblique-history'?['chooseHistory','schedule','rememberHistory','resolveHistory']:['choose','remember','compare'];
   return Promise.all(entries.map(async entry=>{pipes[entry]=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:entry}});}));},
  plan(material,s){
   const history=s.mode==='oblique-history',budget=history?obliqueHistoryBudget(s):null;
   const k=budget?.k??1,slots=s.receivers*k;
   const limit=device.limits;
   if(slots*112>limit.maxStorageBufferBindingSize||slots*116+24>limit.maxBufferSize||Math.ceil(slots/64)>limit.maxComputeWorkgroupsPerDimension)throw Error('Oblique history exceeds effective GPU capacity');
   const step=material.identity.step,key=JSON.stringify([s.mode,s.receiverPlacement,k,s.receivers,material.identity.epoch,material.slots,material.domain,s.sources,s.width,s.sections,history?null:s.reuseEvery]);
   const reset=key!==cacheKey||step<previousStep,advance=reset||step!==previousStep;
   // Comparison's prior buffer is homogeneous. On a held edit exclude
   // mismatched donors without erasing them; undo can match them again.
   const sampling=history?null:[s.emitterStride,s.rayStride].join(':');
   const priorSampling=reset?null:advance?current.sampling:current.priorSampling;
   const awaitingMatchedStep=!history&&sampling!==priorSampling;
   const spent=historyStep.epoch===material.identity.epoch&&historyStep.step===step;
   const fresh=history?(advance&&!spent?budget.paths:0):s.receivers;
   const audit=s.freshAudit?slots:0;
   return {history,k,slots,key,reset,advance,fresh,audit,count:fresh+audit,sampling,priorSampling,awaitingMatchedStep};
  },
  begin(encoder,material,s,r,plan){
   const n=s.receivers,{history,k,slots,reset,advance,fresh,audit}=plan;
   let a=allocated;
   if(!a||current.slots!==slots||current.history!==history||current.k!==k){
    const storage=size=>device.createBuffer({size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
    a={params:device.createBuffer({size:64,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST}),prior:storage(slots*80),next:storage(slots*80),picks:storage(slots*4),readings:storage(slots*112),result:storage(n*16)};
    if(history)a.queries=storage(slots*96);
   }
   const step=material.identity.step;
   pending={buffers:a,plan,stamp:{...material.identity}};
   if(reset){encoder.clearBuffer(a.prior);encoder.clearBuffer(a.next);}
   else if(advance)encoder.copyBufferToBuffer(a.next,0,a.prior,0,a.next.size);
   const data=new ArrayBuffer(64),u=new Uint32Array(data);u.set([n,s.sources,step,s.reuseEvery]);u.set([k,fresh,audit,Number(advance),s.emitterStride,s.rayStride,Number(plan.awaitingMatchedStep)],8);
   new Float32Array(data).set([material.domain.pitch,s.gain,['borrowed','fresh','difference'].indexOf(s.reuseDisplay),s.donorRadius],4);
   device.queue.writeBuffer(a.params,0,data);
   const common=[[0,a.params],[1,r.groups],[2,r.centers],[3,r.receiverKeys],[4,r.sourceKeys],[5,a.prior]];
   if(history){
    encoder.clearBuffer(r.bundles);
    dispatch(encoder,'chooseHistory',[...common,[9,a.next],[10,a.readings],[12,a.queries]],n);
    dispatch(encoder,'schedule',[[0,a.params],[1,r.groups],[2,r.centers],[6,r.bundles],[7,a.picks],[10,a.readings],[12,a.queries]],slots);
   }else dispatch(encoder,'choose',[...common,[6,r.bundles],[7,a.picks]],n);
  },
  get bytes(){return Object.values(pending?.buffers??allocated??{}).reduce((n,b)=>n+b.size,0);},
  finish(encoder,r,means,n){
   const {buffers:a,plan}=pending;
   if(plan.history){
    if(plan.fresh)dispatch(encoder,'rememberHistory',[[0,a.params],[1,r.groups],[3,r.receiverKeys],[4,r.sourceKeys],[7,a.picks],[8,means],[9,a.next],[12,a.queries]],plan.slots);
    // With no audit the means binding is unused, even on a zero-work hold.
    dispatch(encoder,'resolveHistory',[[0,a.params],[8,means??a.prior],[10,a.readings],[11,a.result]],n);
   }else{
    dispatch(encoder,'remember',[[0,a.params],[1,r.groups],[3,r.receiverKeys],[4,r.sourceKeys],[5,a.prior],[6,r.bundles],[8,means],[9,a.next]],n);
    dispatch(encoder,'compare',[[0,a.params],[1,r.groups],[2,r.centers],[5,a.prior],[6,r.bundles],[7,a.picks],[8,means],[10,a.readings],[11,a.result]],n);
   }
   return a.result;
  },
  commit(){
   const {buffers:a,plan,stamp}=pending;
   if(allocated&&a!==allocated)retire(Object.values(allocated));
   allocated=a;cacheKey=plan.key;previousStep=stamp.step;identity=stamp;current=plan;pending=null;
   if(plan.history){historyStep.epoch=stamp.epoch;historyStep.step=stamp.step;}
  },
  async inspect(submission,{summaryOnly=false}={}){
   if(!allocated||!identity)return {available:false,reason:'No measured connections'};
   const a=allocated,stamp={...identity},{history,k,audit,slots}=current,offset=a.readings.size+a.picks.size;
   const read=device.createBuffer({size:summaryOnly?a.readings.size:offset+24,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
   try{
    const e=device.createCommandEncoder();e.copyBufferToBuffer(a.readings,0,read,0,a.readings.size);
    if(!summaryOnly)e.copyBufferToBuffer(a.picks,0,read,a.readings.size,a.picks.size);
    if(submission&&!summaryOnly)e.copyBufferToBuffer(submission,0,read,offset,24);
    device.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);
    const data=read.getMappedRange(),u=new Uint32Array(data,0,a.readings.size/4),f=new Float32Array(data);
    // A valid black path is a measurement too. Count each acquisition
    // once regardless of how many destination connections used it.
    const uses=new Map(),measurements={distinct:0,connections:0,slots,maxReuse:0};
    for(let i=0;i<u.length;i+=28){
     if(u[i]===0xffffffff||!(f[i+23]>0))continue;
     const key=u[i]+':'+u[i+1]+':'+u[i+2],count=(uses.get(key)??0)+1;
     uses.set(key,count);measurements.connections++;
     measurements.maxReuse=Math.max(measurements.maxReuse,count);
    }
    measurements.distinct=uses.size;
    const summary={available:true,identity:stamp,measurements};
    if(summaryOnly)return summary;
    const picks=new Uint32Array(data,a.readings.size,slots),rows=[],acquisitions=[],rejected=[];
    for(let i=0;i<u.length;i+=28){
     const xyz=j=>Array.from(f.subarray(i+j,i+j+3)),origin=xyz(4),end=xyz(8),delta=end.map((v,k)=>v-origin[k]);
     const slot=i/28,receiver=Math.floor(slot/k),valid=u[i]!==0xffffffff&&f[i+23]>0;
     if(history&&picks[slot]!==0xffffffff){
      (picks[slot]===0xfffffffe?rejected:acquisitions).push({receiver,source:u[i+3]});
     }
     rows.push({receiver,valid,priorSampling:history&&valid&&f[i+23]===2,donor:valid?u[i]:null,source:valid?u[i+1]:null,age:valid?u[i+2]:null,origin,end,sourceActivity:f[i+11],measuredActivity:f[i+19],disagreement:history?f[i+7]:null,priority:history?f[i+15]:null,direction:delta.map(v=>v/(Math.hypot(...delta)||1)),donorOrigin:xyz(12),oldEnd:xyz(16),borrowed:xyz(20),fresh:audit&&f[i+27]>0?xyz(24):null});
    }
    const d=new Uint32Array(data,offset,6);
    return {...summary,rows,acquisitions:history?acquisitions:null,rejected:history?rejected:null,draw:{submitted:d[1],fallback:d[4]!==0,candidates:d[5]}};
   }finally{read.destroy();}
  },dispose:release
 };
}
