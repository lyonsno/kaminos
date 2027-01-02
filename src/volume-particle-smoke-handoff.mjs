import {airSlots,AIR_MATERIAL_WGSL} from './volume-particle-air.mjs';
export const SMOKE_HANDOFF_DEFAULTS=Object.freeze({parcelDensity:0,smokeHandoff:0,smokeGridWidth:16,smokeHandoffAge:20,smokeHandoffHeat:.4,smokeHandoffFuel:.01,smokeHandoffGlow:.001,smokeHandoffSteps:4,smokeHandoffSupport:0});
export function validateSmokeHandoff(s){
 if(![0,1].includes(s.parcelDensity))throw Error('Invalid parcel density mode');
 if(![0,1].includes(s.smokeHandoff)||!Number.isSafeInteger(s.smokeGridWidth)||s.smokeGridWidth<1)throw Error('Invalid persistent smoke handoff mode or grid width');
 for(const k of ['smokeHandoffAge','smokeHandoffHeat','smokeHandoffFuel','smokeHandoffGlow','smokeHandoffSteps','smokeHandoffSupport'])if(!Number.isFinite(s[k])||s[k]<0||!Number.isFinite(Math.fround(s[k])))throw Error('Invalid '+k);
 if(s.smokeHandoffFuel>1)throw Error('Smoke handoff fuel fraction exceeds one');
 return s;
}

export function validateSmokeHandoffRoute(s,{retained=false,inspectionView=false,cohort=false}={}){
 if(!(s.smokeHandoff||retained))return;
 if(s.depthMode!==1||s.debugView!==0||s.visiblePercent!==100||s.phaseFilter!==0||s.lockIntegrationView||inspectionView||cohort||s.fillExtinction>0||s.extinctionView>0)throw Error('Persistent smoke requires the full ordinary camera with mixed-slice depth, without the separate grid-fill assist');
 if(s.smokeHandoff&&s.acquisitionMode!==2&&s.birthsEnabled&&s.acquisitionEnabled&&(s.acquisitionMode===0||s.refresh>0))throw Error('Persistent smoke cannot repeatedly deposit camera-acquired observations; use emitter-born material or a held cohort with fresh births disabled');
}

const STATE_WGSL=`
${AIR_MATERIAL_WGSL}
struct SmokeParams {dims:vec4<u32>,extent:vec4<f32>,time:vec2<f32>,airStart:u32,pad:u32,threshold:vec4<f32>,glow:vec4<f32>}
@group(0) @binding(0) var<storage,read_write> carriers:array<Particle>;
@group(0) @binding(1) var<uniform> u:Options;
@group(0) @binding(2) var<storage,read> flowGrid:array<vec4<f32>>;
@group(0) @binding(3) var<storage,read> oldSmoke:array<vec4<f32>>;
@group(0) @binding(4) var<storage,read_write> nextSmoke:array<vec4<f32>>;
@group(0) @binding(5) var<storage,read_write> additions:array<atomic<u32>>;
@group(0) @binding(6) var<uniform> smoke:SmokeParams;
@group(0) @binding(7) var<storage,read> generations:array<u32>;
struct TransferProgress {generation:u32,interval:f32,elapsed:f32,previousHeat:f32}
@group(0) @binding(8) var<storage,read_write> progress:array<TransferProgress>;
@group(0) @binding(9) var<uniform> previousSmoke:SmokeParams;
// Average the old densities over each new cell. Integer intersections in
// units of 1/(oldCount*newCount) per axis avoid seams at shared faces.
@compute @workgroup_size(64) fn resizeSmoke(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=smoke.dims.w){return;}
 let n=smoke.dims.xyz;let m=previousSmoke.dims.xyz;
 let c=vec3<u32>(i%n.x,i/n.x%n.y,i/(n.x*n.y));
 let lo=c*m;let hi=lo+m;let first=lo/n;let last=(hi-vec3<u32>(1))/n;
 var state=vec4<f32>(0);
 for(var z=first.z;z<=last.z;z++){for(var y=first.y;y<=last.y;y++){for(var x=first.x;x<=last.x;x++){
  let p=vec3<u32>(x,y,z)*n;
  let w=vec3<f32>(min(hi,p+n)-max(lo,p))/vec3<f32>(m);
  state+=oldSmoke[x+m.x*(y+m.y*z)]*w.x*w.y*w.z;
 }}}
 nextSmoke[i]=state;
}
fn smokeId(c:vec3<u32>)->u32{return c.x+smoke.dims.x*(c.y+smoke.dims.y*c.z);}
fn smokeSample(p:vec3<f32>)->vec4<f32>{
 let cell=(p+vec3<f32>(1))/smoke.extent.xyz*vec3<f32>(smoke.dims.xyz)-.5;
 let base=vec3<i32>(floor(cell));let f=fract(cell);var state=vec4<f32>(0);
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=base+vec3<i32>(x,y,z);if(any(c<vec3<i32>(0))||any(c>=vec3<i32>(smoke.dims.xyz))){continue;}
  let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));state+=oldSmoke[smokeId(vec3<u32>(c))]*w.x*w.y*w.z;
 }}}
 return state;
}
fn smokeVelocity(p:vec3<f32>)->vec3<f32>{
 let dims=vec3<i32>(u.fine.xyz);let pitch=2.0/u.fine.x;var result=vec3<f32>(0);
 for(var a=0u;a<3u;a++){
  var offset=vec3<f32>(.5);if(smoke.glow.y>.5){offset[a]=1.0;}
  let q=clamp((p+vec3<f32>(1))/pitch-offset,vec3<f32>(0),vec3<f32>(dims)-1.001);let base=vec3<i32>(floor(q));let f=fract(q);
  for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
   let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),dims-1);let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));
   result[a]+=flowGrid[4u*u32(c.x+dims.x*(c.y+dims.y*c.z))][a]*w.x*w.y*w.z;
  }}}
 }
 return result*pitch;
}
@compute @workgroup_size(64) fn advectSmoke(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=smoke.dims.w){return;}
 let c=vec3<u32>(i%smoke.dims.x,i/smoke.dims.x%smoke.dims.y,i/(smoke.dims.x*smoke.dims.y));
 let p=-vec3<f32>(1)+(vec3<f32>(c)+.5)*smoke.extent.xyz/vec3<f32>(smoke.dims.xyz);
 let v=smokeVelocity(p);let mid=p-v*smoke.time.y*.5;
 var state=smokeSample(p-smokeVelocity(mid)*smoke.time.y);
 let decay=exp(-smoke.time.x/u.time.w);
 nextSmoke[i]=state*vec4<f32>(decay,exp(-smoke.time.x/u.reaction.y),decay,decay);
}
fn addSmoke(at:u32,value:f32){
 if(value<=0.0){return;}var old=atomicLoad(&additions[at]);
 loop{let result=atomicCompareExchangeWeak(&additions[at],old,bitcast<u32>(bitcast<f32>(old)+value));if(result.exchanged){break;}old=result.old_value;}
}
@compute @workgroup_size(64) fn transferSmoke(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=u.size.z){return;}let p=carriers[i];if(p.anchor.w<=0.0||p.shape.w<=0.0){return;}
 if(generations[i]==0u||generations[i]==0xffffffffu){return;}
 // Waiting air has never carried fuel. The smoke grid cannot accept its oxygen.
 if(i>=smoke.airStart&&!airHasMixed(p)){return;}
 if(any(p.anchor.xyz<vec3<f32>(-1))||any(p.anchor.xyz>=smoke.extent.xyz-vec3<f32>(1))){return;}
 var transfer=progress[i];
 let first=transfer.generation!=generations[i];
 if(first){transfer=TransferProgress(generations[i],p.shape.w,0,0);}
 // Heat is nonnegative. A negative sample means this birth has already
 // burned or passed the warming check, even if its curve was still at 0%.
 let eligible=-1.0;
 if(p.motion.x>0.0&&transfer.previousHeat!=eligible){transfer.previousHeat=eligible;progress[i]=transfer;}
 var remaining=0.0;
 if(coverage.gridCount>0u){
  // Exchange precedes reaction. Protect first contact and warming
  // reactants. Soot from a neighbor can cool without ever burning here.
  if(transfer.previousHeat!=eligible&&(p.state.x>0.0||(i>=smoke.airStart&&p.state.w>0.0))){
   if(p.state.z<=0.0){return;}
   if(first||p.state.y>transfer.previousHeat){
    transfer.previousHeat=p.state.y;progress[i]=transfer;return;
   }
   transfer.previousHeat=eligible;progress[i]=transfer;
  }
  // Target a fraction of the original interval. A plateau, reheating or
  // editing the curve down cannot redeposit or reclaim passive smoke.
  let n=coverage.counts;
  let heat=clamp(p.state.y/coverage.heatMax,0.0,1.0);
  let share=coverageAt(heat,n.x+n.y+n.z+n.w,coverage.gridCount);
  remaining=transfer.interval*(1.0-clamp(share,0.0,1.0));
  if(remaining>=p.shape.w){return;}
 }else{
  let fuel=p.state.x/max(p.emission.w,1e-20);
  if(p.anchor.w-1.0+smoke.time.x<smoke.threshold.x||p.state.y>smoke.threshold.y||fuel>smoke.threshold.z||max(p.emission.x,max(p.emission.y,p.emission.z))>smoke.threshold.w){return;}
 }
 let style=coverageStyle(p,u);let radius=particleLightBaseRadius(p,u)*style.x;
 var interval=p.shape.w-remaining;
 if(coverage.gridCount==0u){
  let pitch=smoke.extent.xyz/vec3<f32>(smoke.dims.xyz);
  let spread=mix(1.0,coverage.smokeOptics.x,smokeFootprintWeight(p,u));
  if(any(radius*spread<pitch*smoke.glow.w)){return;}
  transfer.elapsed+=smoke.time.x;
  let life=particleLifeAdvance(p.state,p.emission.w,p.motion.w,smoke.time.x,u.lives,u.chemistry.zw,u.lifeControl.z,u.lifeControl.x,u.lifeControl.y);
  let expiring=life.w>0.0||(u.gain.z>0.0&&p.anchor.w-1.0+smoke.time.x>=u.gain.z);
  if(smoke.glow.z>0.0&&transfer.elapsed<smoke.glow.z&&!expiring){interval=min(interval,transfer.interval*smoke.time.x/smoke.glow.z);}
  remaining=max(0.0,p.shape.w-interval);
 }
 let fade=select(1.0,particleLifeFade(p.motion.w,u.lifeControl.y),u.lifeControl.x>0);
 // The emitter and mixed air carry the same volume used by exchange.
 // Camera observations have no parcel volume. Keep their optical measure.
 let reference=6.1281*radius.x*radius.y*interval*fade*style.y;
 let represented=p.shape.x*p.shape.x*interval;
 let volume=select(reference,represented,u.acquisition.x==2u);
 let value=max(vec2<f32>(0),p.state.zy)*volume/smoke.extent.w;
 // Keep both optical weights separate from material. A paused comparison
 // can redisplay old deposits without reweighing them with today's radius.
 let visible=max(0.0,p.state.z)*vec2<f32>(reference,represented*fade*style.y)/smoke.extent.w;
 let q=(p.anchor.xyz+vec3<f32>(1))/smoke.extent.xyz*vec3<f32>(smoke.dims.xyz)-.5;
 let base=vec3<i32>(floor(q));let f=fract(q);
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),vec3<i32>(smoke.dims.xyz)-1);
  let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));let weight=w.x*w.y*w.z;let at=4u*smokeId(vec3<u32>(c));
  addSmoke(at,value.x*weight);addSmoke(at+1u,value.y*weight);
  if(u.acquisition.x==2u){addSmoke(at+2u,visible.x*weight);addSmoke(at+3u,visible.y*weight);}
 }}}
 // The grid owns this contribution now. Reuse cannot deposit it twice.
 carriers[i].shape.w=remaining;progress[i]=transfer;
 if(carriers[i].shape.w==0.0){carriers[i].anchor.w=0.0;}
}
@compute @workgroup_size(64) fn mergeSmoke(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=smoke.dims.w){return;}let at=4u*i;
 nextSmoke[i]+=vec4<f32>(bitcast<f32>(atomicLoad(&additions[at])),bitcast<f32>(atomicLoad(&additions[at+1u])),
  bitcast<f32>(atomicLoad(&additions[at+2u])),bitcast<f32>(atomicLoad(&additions[at+3u])));
}
`;

export function createSmokeHandoff(device,declarations){
 let shape=null,cells=null,spare=null,additions=null,params=null,progress=null,pipelines=null,last=null;const pending=[];
 const retire=()=>{const old=pending.splice(0);if(old.length)queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(b=>b.destroy())));};
 const release=()=>{pending.push(...[cells,spare,additions,params,progress].filter(Boolean));cells=spare=additions=params=progress=shape=last=null;retire();};
 const bind=(pipeline,resources)=>device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:resources.map(([binding,buffer])=>({binding,resource:{buffer}}))});
 const validate=({dims,settings:s,reset=false})=>{
  if((!cells||reset)&&!s.smokeHandoff)return;
  const planned=dims.map(n=>Math.ceil(n*s.smokeGridWidth/dims[0])),count=planned.reduce((a,b)=>a*b,1),bytes=count*16;
  if(!Number.isSafeInteger(bytes)||bytes>Math.min(device.limits.maxBufferSize,device.limits.maxStorageBufferBindingSize)||Math.ceil(count/64)>device.limits.maxComputeWorkgroupsPerDimension)throw Error('Persistent smoke grid exceeds effective GPU capacity');
 };
 return {
  validate,
  encode(encoder,{particles,generations,options,fine,coverageBuffer,slots,dims,settings:s,dt,flowStep,staggered=false,reset=false,profileWrites=()=>({})}){
   validate({dims,settings:s,reset});
   if(reset)release();if(!cells&&!s.smokeHandoff)return null;
   const planned=dims.map(n=>Math.ceil(n*s.smokeGridWidth/dims[0]));const count=planned.reduce((a,b)=>a*b,1),bytes=count*16;
   const previous=shape?.some((n,i)=>n!==planned[i])?{cells,spare,additions,params}:null;
   if(!cells||previous){
    shape=planned;const make=label=>device.createBuffer({label,size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});
    cells=make('persistent surrendered soot');spare=make('advected surrendered soot');additions=make('newly surrendered soot, heat and optical weights');
    params=device.createBuffer({size:80,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
    // A grid edit leaves the carrier pool and its per-birth ledger intact.
    if(!progress){
     progress=device.createBuffer({label:'per-generation smoke surrender progress',size:slots*16,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});encoder.clearBuffer(progress);
    }
    if(!pipelines){
     const module=device.createShaderModule({label:'persistent particle-origin smoke',code:declarations+STATE_WGSL});
     pipelines=Object.fromEntries(['resizeSmoke','advectSmoke','transferSmoke','mergeSmoke'].map(entryPoint=>[entryPoint,device.createComputePipeline({layout:'auto',compute:{module,entryPoint}})]));
    }
    encoder.clearBuffer(cells);encoder.clearBuffer(spare);encoder.clearBuffer(additions);
   }
   const extent=[2,2*dims[1]/dims[0],2],volume=extent.reduce((v,n,i)=>v*n/shape[i],1);
   const data=new ArrayBuffer(80),f=new Float32Array(data),u=new Uint32Array(data);u.set([...shape,count]);f.set([...extent,volume],4);f.set([dt,flowStep],8);u[10]=slots-airSlots(s);f.set([s.smokeHandoffAge,s.smokeHandoffHeat,s.smokeHandoffFuel,s.smokeHandoffGlow],12);f.set([0,Number(staggered),s.smokeHandoffSteps,s.smokeHandoffSupport],16);device.queue.writeBuffer(params,0,data);
   const buffers={0:particles,1:options,2:fine,3:cells,4:spare,5:additions,6:params,7:generations,8:progress,10:coverageBuffer};
   const run=(name,bindings,n,phase,resources=buffers)=>{
    const pipeline=pipelines[name],pass=encoder.beginComputePass({label:name,...(phase?profileWrites(phase):{})});
    pass.setPipeline(pipeline);pass.setBindGroup(0,bind(pipeline,bindings.map(i=>[i,resources[i]])));
    pass.dispatchWorkgroups(Math.ceil(n/64));pass.end();
   };
   if(previous){
    run('resizeSmoke',[3,4,6,9],count,null,{3:previous.cells,4:cells,6:params,9:previous.params});
    pending.push(...Object.values(previous));retire();
   }
   // Keep the last simulated step while paused. Never show old transfers
   // after disabling intake, including a disable/re-enable on a held frame.
   if(!s.smokeHandoff&&last?.transferring)encoder.clearBuffer(additions);
   if(dt>0){
    run('advectSmoke',[1,2,3,4,6],count,'smokeAdvect');
    if(s.smokeHandoff){encoder.clearBuffer(additions);run('transferSmoke',[0,1,5,6,7,8,10],slots,'smokeTransfer');run('mergeSmoke',[4,5,6],count,'smokeMerge');}
    [cells,spare]=[spare,cells];
   }
   last={shape:[...shape],count,cellVolume:volume,bytes:bytes*3+80+progress.size,buffer:cells,params,additions,transferring:!!s.smokeHandoff,measure:s.acquisitionMode===2?'represented parcel volume':'reference XY optical-area volume',optics:s.acquisitionMode===2&&s.parcelDensity?'parcel density':'reference XY optical area',advection:'passive midpoint backtrace; open boundary; no solver feedback'};return last;
  },
  async snapshot(){
   if(!last)return {active:false,soot:0,heat:0};
   const read=device.createBuffer({size:cells.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   try{const encoder=device.createCommandEncoder();encoder.copyBufferToBuffer(cells,0,read,0,cells.size);device.queue.submit([encoder.finish()]);await read.mapAsync(GPUMapMode.READ);const data=new Float32Array(read.getMappedRange().slice(0));let soot=0,heat=0;for(let i=0;i<data.length;i+=4){soot+=data[i]*last.cellVolume;heat+=data[i+1]*last.cellVolume;}return {active:true,shape:[...shape],soot,heat,records:data};}finally{read.unmap();read.destroy();}
  },
  get current(){return last;},reset:release,dispose:release,
 };
}
