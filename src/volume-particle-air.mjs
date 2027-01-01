// Ambient parcels share the carrier ABI and exchange stencil with the fuel.
// Only the emitter can allocate the prefix. Only this pass can allocate the tail.
export const AIR_DEFAULTS=Object.freeze({
 airEnabled:false,airCapacity:16384,airVolume:.04,airBand:0,airLifetime:32,airOxygenMin:.05,airFuelMin:.01,
});
export const airSlots=s=>s.airEnabled&&s.acquisitionMode===2&&s.exchangeWholeSheet?s.airCapacity:0;
export function validateAir(s){
 for(const k of ['airBand','airCapacity']){
  if(!Number.isSafeInteger(s[k])||s[k]>0xffffffff||s[k]<(k==='airBand'?0:1))throw Error('Invalid particle '+k);
 }
 if(s.airVolume>1||s.airOxygenMin>1||!(Math.fround(s.airLifetime)>0))throw Error('Invalid air volume, minimum oxygen or lifetime');
}

export const AIR_MATERIAL_WGSL=/* wgsl */`
fn airHasMixed(p:Particle)->bool{
 return p.emission.w>0.0||any(p.state.xyz>vec3<f32>(0));
}
`;
const WGSL=/* wgsl */`
${AIR_MATERIAL_WGSL}
struct AirParams {
 dims:vec4<u32>, // cell counts and total
 allocation:vec4<u32>, // base, band, row stride, first advance
 controls:vec4<f32>, // spacing, volume fraction, oxygen floor, fuel floor
 lifetime:f32,
 accept:u32,
}
@group(0) @binding(9) var<uniform> air:AirParams;
@group(0) @binding(10) var<storage,read> binOffsets:array<u32>;
@group(0) @binding(11) var<storage,read_write> airFree:array<atomic<u32>>;
@group(0) @binding(12) var<storage,read_write> sites:array<vec4<f32>>;
@group(0) @binding(13) var<storage,read> binIds:array<u32>;
@group(0) @binding(14) var solids:texture_3d<u32>;
@group(0) @binding(15) var<storage,read_write> inlet:array<f32>;

@compute @workgroup_size(64) fn findAirSlots(@builtin(global_invocation_id) id:vec3<u32>){
 let i=air.allocation.x+id.x;
 if(i>=u.size.z){return;}
 let p=particles[i];
 if(p.anchor.w>0.0){
  // Once a parcel receives material, leave its retirement to the normal clocks.
  if(p.anchor.w-1.0<air.lifetime||airHasMixed(p)){return;}
  particles[i].anchor.w=0.0;
 }
 let free=atomicAdd(&airFree[0],1u);
 atomicStore(&airFree[3u+free],i);
}
fn airCell(i:u32)->vec3<u32>{
 let d=air.dims.xyz;
 return vec3<u32>(i%d.x,i/d.x%d.y,i/(d.x*d.y));
}
fn airWidth(c:vec3<u32>)->vec3<f32>{
 let h=air.controls.x;
 return clamp(u.fine.xyz*source.flow.z-vec3<f32>(c)*h,vec3<f32>(0),vec3<f32>(h));
}
fn airCenter(c:vec3<u32>)->vec3<f32>{
 return vec3<f32>(c)*air.controls.x+0.5*airWidth(c)-1.0;
}
// The exchange owns fresh bins at this point. Test the actual separation
// from rich carriers. Corner overlap alone flickers under bulk translation.
// The original eight-corner support at a cell center is three cells wide.
fn richContact(pos:vec3<f32>)->bool{
 let h=air.controls.x;
 let halfWidth=(1.5+f32(air.allocation.y))*h;
 let dims=air.dims.xyz;
 let center=pos+1.0;
 let lo=min(vec3<u32>(max(center-halfWidth,vec3<f32>(0))/h),dims-1u);
 let hi=min(vec3<u32>((center+halfWidth)/h),dims-1u);
 for(var z=lo.z;z<=hi.z;z++){for(var y=lo.y;y<=hi.y;y++){
  let row=dims.x*(y+dims.y*z);
  let end=binOffsets[row+hi.x+1u];
  for(var j=binOffsets[row+lo.x];j<end;j++){
   let p=particles[binIds[j]];
   if(p.anchor.w>0.0&&all(abs(p.anchor.xyz-pos)<=vec3<f32>(halfWidth))&&
      p.state.x-p.state.w/u.chemistry.x>air.controls.w){return true;}
  }
 }}
 return false;
}
// Append the candidate free stack after the parcel free list. This keeps
// the claim shader within eight storage bindings, including both bin arrays.
fn stackBase()->u32{return 3u+u.size.z-air.allocation.x;}
// Each cell initially contributes one inexpensive moving quadrature point.
// It has no optics, chemistry or carrier slot until the field spends it.
// A spent point cannot spread back into its neighbors by interpolation.
fn siteShare(c:vec3<u32>)->f32{
 let v=airWidth(c)/air.controls.x;
 return v.x*v.y*v.z;
}
fn releaseSite(i:u32){
 sites[i].w=0.0;
 let n=atomicAdd(&airFree[stackBase()],1u);
 atomicStore(&airFree[stackBase()+n+1u],i);
}
@compute @workgroup_size(64) fn claimAir(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x+air.allocation.z*id.y;
 if(i>=air.dims.w){return;}
 var site=sites[i];
 if(air.allocation.w!=0u){
  let cell=airCell(i);
  site=vec4<f32>(airCenter(cell),siteShare(cell));
 }else if(site.w<=0.0){return;}
 let pos=site.xyz;
 let gas=particleGridState(pos);
 var supply=min(site.w,clamp(gas.w-u.chemistry.x*gas.x,0.0,1.0));
 if(all(textureDimensions(solids)==vec3<u32>(u.fine.xyz))&&textureLoad(solids,vec3<i32>((pos+1.0)/source.flow.z),0).x!=0u){supply=0.0;}
 if(supply<=0.0){releaseSite(i);return;}
 let flow=particleFineVelocity(pos);
 if(air.accept!=0u&&supply>=air.controls.z&&richContact(pos)){
  let rank=atomicAdd(&airFree[1],1u);
  if(rank<atomicLoad(&airFree[0])){
   let slot=atomicLoad(&airFree[3u+rank]);
   let h=air.controls.x;
   let volume=h*h*h*air.controls.y*supply;
   // Use the emitter optical convention even if the exchange pitch
   // differs from Fine and the minimum support dominates the footprint.
   let pitch=source.flow.z;
   particles[slot]=Particle(vec4<f32>(pos,1),vec4<f32>(0),vec4<f32>(0),vec4<f32>(0),
    vec4<f32>(pitch,0,1,volume/(pitch*pitch)),vec4<f32>(0,0,0,1));
   if(u.carryVelocity!=0u){
    velocities[slot]=vec4<f32>(0);
    velocities[u.size.z+slot]=vec4<f32>(flow,1);
   }
   recordParticleBirth(slot);
   atomicAdd(&airFree[2],1u);
   releaseSite(i);return;
  }
 }
 let next=pos+flow*u.time.x*u.time.z*u.transport.x*u.work.y;
 if(!particleInsideFine(next)){releaseSite(i);return;}
 sites[i]=vec4<f32>(next,supply);
}
// Collect incoming volume on boundary faces. Far from fuel, wait for
// a cell's worth before releasing a point. At contact allow a partial
// cell through immediately. No interior cell can issue replacements.
@compute @workgroup_size(64) fn admitInflow(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x+air.allocation.z*id.y;
 if(i>=air.dims.w){return;}
 let c=airCell(i);
 let lo=c==vec3<u32>(0);let hi=c+1u==air.dims.xyz;
 if(all(c>vec3<u32>(0))&&all(c+1u<air.dims.xyz)){return;}
 let pos=airCenter(c);
 let share=siteShare(c);
 if(share<=0.0){return;}
 let d=particleFineVelocity(pos)*u.time.x*u.time.z*u.transport.x/airWidth(c);
 let enter=clamp(max(select(vec3<f32>(0),d,lo),select(vec3<f32>(0),-d,hi)),vec3<f32>(0),vec3<f32>(1));
 let rest=1.0-enter;
 let incoming=1.0-rest.x*rest.y*rest.z;
 if(incoming<=0.0){return;}
 let amount=inlet[i]+incoming;
 inlet[i]=min(1.0,amount);
 if(amount<1.0&&(air.accept==0u||amount*share<air.controls.z||!richContact(pos))){return;}
 // All releases happened in the preceding dispatch. A failed pop leaves
 // the boundary sample waiting and cannot resurrect a spent interior point.
 let n=atomicSub(&airFree[stackBase()],1u);
 if(n==0u||n>air.dims.w){atomicAdd(&airFree[stackBase()],1u);return;}
 let slot=atomicLoad(&airFree[stackBase()+n]);
 sites[slot]=vec4<f32>(pos,min(amount,1.0)*share);
 inlet[i]=max(amount-1.0,0.0);
}
`;

export function createParticleAir(device,computeWgsl,retire){
 let pipes=null,banks=null,free=null,params=null,fresh=true;
 const make=(label,size,usage=GPUBufferUsage.STORAGE)=>device.createBuffer({label,size,usage});
 function reset(){
  if(free)retire([...(banks??[]),free,params]);
  banks=free=params=null;fresh=true;
 }
 function prepare(encoder,{s,stepping,particles,options,cellCount,profileWrites}){
  const slots=airSlots(s);
  if(!slots||!stepping)return;
  if(!pipes){
   const module=device.createShaderModule({label:'ambient air at the fuel sheet',code:computeWgsl+WGSL});
   pipes=Object.fromEntries(['findAirSlots','claimAir','admitInflow'].map(entryPoint=>
    [entryPoint,device.createComputePipeline({label:entryPoint,layout:'auto',compute:{module,entryPoint}})]));
  }
  if(!free){
   free=make('air candidates and free slots',4*(3+slots+1+cellCount),GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC);
   params=make('ambient air settings',64,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
  }
  const data=new Uint32Array(16);data[4]=s.capacity;
  new Float32Array(data.buffer)[12]=s.airLifetime;
  device.queue.writeBuffer(params,0,data);
  encoder.clearBuffer(free,0,12);
  const pass=encoder.beginComputePass({label:'retire cold air before exchange',...profileWrites('airRetire')});
  const pipe=pipes.findAirSlots;
  pass.setPipeline(pipe);pass.setBindGroup(0,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[
   {binding:0,resource:{buffer:particles}},{binding:4,resource:{buffer:options}},
   {binding:9,resource:{buffer:params}},{binding:11,resource:{buffer:free}},
  ]}));
  pass.dispatchWorkgroups(Math.ceil(slots/64));pass.end();
 }
 function encode(encoder,{s,step,advancing,exchange,particles,options,source,fine,reactants,solid,generations,velocities,profileWrites}){
  const slots=airSlots(s);
  if(!slots)return {enabled:false,reason:s.airEnabled?'requires emitter and whole sheet':'off',slots:0,bytes:0};
  const plan=exchange.planned;
  const current=exchange.work.fieldReduce&&exchange.lastFieldStep===step&&exchange.fractions[0]>0;
  const reason=!advancing?'held':!solid?'missing grid mask':!s.birthsEnabled?'births disabled':
   !current?'waiting for species exchange':!s.airVolume?'zero volume':'sampling';
  const status={enabled:true,base:s.capacity,slots,reason,spacing:plan.spacing,step};
  if(advancing&&solid){
   if(!banks)banks=[
    make('advected unclaimed air points',16*plan.cellCount),
    make('incoming air volume',4*plan.cellCount),
   ];
   const groups=Math.ceil(plan.cellCount/64),stride=Math.min(device.limits.maxComputeWorkgroupsPerDimension,groups);
   const data=new Uint32Array(16),f=new Float32Array(data.buffer);
   data.set([...plan.cellDims,plan.cellCount,s.capacity,Math.min(s.airBand,Math.max(...plan.cellDims)),stride*64,Number(fresh)]);
   f.set([plan.spacing,s.airVolume,s.airOxygenMin,s.airFuelMin,s.airLifetime],8);
   data[13]=Number(reason==='sampling');
   device.queue.writeBuffer(params,0,data);
   // The current grouping excludes all free slots. Claiming one cannot
   // mutate any carrier visited by richContact in the same dispatch.
   // No lookup is made on a held species cadence.
   const buffers={0:particles,2:fine,3:source,4:options,9:params,10:exchange.offsets??fine,
    11:free,12:banks[0],13:exchange.ids??fine,15:banks[1],16:generations,17:velocities};
   const views={7:reactants.createView(),14:solid.createView()};
   const pass=encoder.beginComputePass({label:'finite ambient air',...profileWrites('air')});
   function run(pipe,bindings,x=stride,y=Math.ceil(groups/stride)){
    pass.setPipeline(pipe);
    pass.setBindGroup(0,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:bindings.map(binding=>
     ({binding,resource:views[binding]??{buffer:buffers[binding]}}))}));
    pass.dispatchWorkgroups(x,y);
   }
   run(pipes.claimAir,[0,2,3,4,7,9,10,11,12,13,14,16,17]);
   if(s.transportEnabled&&s.flow>0){
    run(pipes.admitInflow,[0,2,3,4,9,10,11,12,13,15]);
   }
   pass.end();fresh=false;
  }
  return {...status,bytes:free?(banks??[]).reduce((n,b)=>n+b.size,free.size+params.size):0};
 }
 return {prepare,encode,reset,get counters(){return free;}};
}
