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

const WGSL=/* wgsl */`
struct AirParams {
 dims:vec4<u32>, // cell counts and total
 allocation:vec4<u32>, // base, band, row stride, first advance
 controls:vec4<f32>, // spacing, volume fraction, oxygen floor, fuel floor
 lifetime:f32,
 accept:u32,
}
struct AirNode {state:vec4<f32>,mass:vec4<f32>}
@group(0) @binding(9) var<uniform> air:AirParams;
@group(0) @binding(10) var<storage,read> sheet:array<AirNode>;
@group(0) @binding(11) var<storage,read_write> airFree:array<atomic<u32>>;
@group(0) @binding(12) var<storage,read_write> remaining:array<f32>;
@group(0) @binding(13) var<storage,read_write> carried:array<f32>;
@group(0) @binding(14) var solids:texture_3d<u32>;

@compute @workgroup_size(64) fn findAirSlots(@builtin(global_invocation_id) id:vec3<u32>){
 let i=air.allocation.x+id.x;
 if(i>=u.size.z){return;}
 let p=particles[i];
 if(p.anchor.w>0.0){
  // Once a parcel receives material, leave its retirement to the normal clocks.
  if(p.anchor.w-1.0<air.lifetime||p.emission.w>0.0||any(p.state.xyz>vec3<f32>(0))){return;}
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
fn richContact(c:vec3<u32>)->bool{
 let band=vec3<u32>(air.allocation.y);
 let lo=max(c,band)-band;
 let hi=min(c+1u+band,air.dims.xyz);
 let n=air.dims.xyz+1u;
 for(var z=lo.z;z<=hi.z;z++){for(var y=lo.y;y<=hi.y;y++){for(var x=lo.x;x<=hi.x;x++){
  let node=sheet[x+n.x*(y+n.y*z)];
  if(node.mass.x>0.0&&node.state.x-node.state.w/u.chemistry.x>air.controls.w){return true;}
 }}}
 return false;
}
// Amount still eligible per unit volume. Fine limits what can be taken.
// Neither a carrier's disappearance nor a drop in local density restores it.
@compute @workgroup_size(64) fn claimAir(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x+air.allocation.z*id.y;
 if(i>=air.dims.w){return;}
 let c=airCell(i);
 let pos=airCenter(c);
 let gas=particleGridState(pos);
 var supply=clamp(gas.w-u.chemistry.x*gas.x,0.0,1.0);
 if(air.allocation.w==0u){supply=min(supply,remaining[i]);}
 if(all(textureDimensions(solids)==vec3<u32>(u.fine.xyz))&&textureLoad(solids,vec3<i32>((pos+1.0)/source.flow.z),0).x!=0u){supply=0.0;}
 remaining[i]=supply;
 if(air.accept==0u||supply<=0.0||supply<air.controls.z||!richContact(c)){return;}
 let width=airWidth(c);
 let volume=width.x*width.y*width.z*air.controls.y*supply;
 if(volume<=0.0){return;}
 let rank=atomicAdd(&airFree[1],1u);
 if(rank>=atomicLoad(&airFree[0])){return;}
 let slot=atomicLoad(&airFree[3u+rank]);
 let h=air.controls.x;
 particles[slot]=Particle(vec4<f32>(pos,1),vec4<f32>(0),vec4<f32>(0),vec4<f32>(0),
  vec4<f32>(h,0,1,volume/(h*h)),vec4<f32>(0,0,0,1));
 if(u.carryVelocity!=0u){
  velocities[slot]=vec4<f32>(0);
  velocities[u.size.z+slot]=vec4<f32>(particleFineVelocity(pos),1);
 }
 recordParticleBirth(slot);
 remaining[i]=0.0;
 atomicAdd(&airFree[2],1u);
}
// Semi-Lagrangian tracer for unrepresented air. Start from the debited
// field. Only inflow brings in new eligibility. Fine gates it on arrival.
@compute @workgroup_size(64) fn carryAir(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x+air.allocation.z*id.y;
 if(i>=air.dims.w){return;}
 let c=airCell(i);
 let displacement=particleFineVelocity(airCenter(c))*u.time.x*u.time.z*u.transport.x;
 let coord=vec3<f32>(c)-displacement/air.controls.x;
 let base=vec3<i32>(floor(coord));
 let f=fract(coord);
 let dims=air.dims.xyz;
 var value=0.0;
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let q=vec3<u32>(base+vec3<i32>(x,y,z));
  let w=select(1.0-f,f,vec3<bool>(x==1,y==1,z==1));
  var donor=1.0;
  if(all(q<dims)){donor=remaining[q.x+dims.x*(q.y+dims.y*q.z)];}
  value+=donor*w.x*w.y*w.z;
 }}}
 carried[i]=value;
}
`;

export function createParticleAir(device,computeWgsl,retire){
 let pipes=null,banks=null,free=null,params=null,fresh=true;
 const make=(label,size,usage=GPUBufferUsage.STORAGE)=>device.createBuffer({label,size,usage});
 function reset(){
  if(banks)retire([...banks,free,params]);
  banks=free=params=null;fresh=true;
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
   if(!pipes){
    const module=device.createShaderModule({label:'ambient air at the fuel sheet',code:computeWgsl+WGSL});
    pipes=Object.fromEntries(['findAirSlots','claimAir','carryAir'].map(entryPoint=>
     [entryPoint,device.createComputePipeline({label:entryPoint,layout:'auto',compute:{module,entryPoint}})]));
   }
   if(!banks){
    banks=[0,1].map(()=>make('unclaimed ambient oxygen',4*plan.cellCount));
    free=make('air candidates and free slots',4*(3+slots),GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC);
    params=make('ambient air settings',64,GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST);
   }
   const groups=Math.ceil(plan.cellCount/64),stride=Math.min(device.limits.maxComputeWorkgroupsPerDimension,groups);
   const data=new Uint32Array(16),f=new Float32Array(data.buffer);
   data.set([...plan.cellDims,plan.cellCount,s.capacity,Math.min(s.airBand,Math.max(...plan.cellDims)),stride*64,Number(fresh)]);
   f.set([plan.spacing,s.airVolume,s.airOxygenMin,s.airFuelMin,s.airLifetime],8);
   data[13]=Number(reason==='sampling');
   device.queue.writeBuffer(params,0,data);
   encoder.clearBuffer(free,0,12);
   // A buffer is mandatory even on a held exchange cadence. No node
   // is read until a fresh species reduction exists.
   const buffers={0:particles,2:fine,3:source,4:options,9:params,10:exchange.field?.buffer??fine,
    11:free,12:banks[0],13:banks[1],16:generations,17:velocities};
   const views={7:reactants.createView(),14:solid.createView()};
   const pass=encoder.beginComputePass({label:'finite ambient air',...profileWrites('air')});
   function run(pipe,bindings,x=stride,y=Math.ceil(groups/stride)){
    pass.setPipeline(pipe);
    pass.setBindGroup(0,device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:bindings.map(binding=>
     ({binding,resource:views[binding]??{buffer:buffers[binding]}}))}));
    pass.dispatchWorkgroups(x,y);
   }
   run(pipes.findAirSlots,[0,4,9,11],Math.ceil(slots/64),1);
   run(pipes.claimAir,[0,2,3,4,7,9,10,11,12,14,16,17]);
   if(s.transportEnabled&&s.flow>0){
    run(pipes.carryAir,[2,3,4,9,12,13]);
    banks.reverse();
   }
   pass.end();fresh=false;
  }
  return {...status,bytes:banks?banks[0].size*2+free.size+params.size:0};
 }
 return {encode,reset,get counters(){return free;}};
}
