export function createParticleDrawList(device,declarations){
 let slots=null,args=null,pipeline=null;const retired=[];
 const release=()=>{retired.push(...[slots,args].filter(Boolean));slots=args=null;const old=retired.splice(0);if(old.length)queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(b=>b.destroy())));};
 return {
  encode(encoder,{particles,count,indexed,profileWrites=()=>({})}){
   if(!slots||slots.size!==count*4){release();slots=device.createBuffer({label:'live optical draw slots',size:count*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});args=device.createBuffer({label:'GPU optical draw arguments',size:20,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.INDIRECT|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST});}
   if(!pipeline){const code=declarations+`
@group(0) @binding(0) var<storage,read> particles:array<Particle>;
@group(0) @binding(1) var<storage,read_write> slots:array<u32>;
@group(0) @binding(2) var<storage,read_write> arguments:array<atomic<u32>>;
@compute @workgroup_size(64) fn compact(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=arrayLength(&particles)){return;}
 if(particles[i].anchor.w>0.0){let at=atomicAdd(&arguments[1],1u);slots[at]=i;}
}`;pipeline=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'compact'}});}
   device.queue.writeBuffer(args,0,new Uint32Array([6,0,0,0,0]));
   const pass=encoder.beginComputePass({label:'compact live optical draw slots',...profileWrites('drawCull')});pass.setPipeline(pipeline);pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[particles,slots,args].map((buffer,binding)=>({binding,resource:{buffer}}))}));pass.dispatchWorkgroups(Math.ceil(count/64));pass.end();
   return {slots,args,indexed};
  },
  async snapshot(){
   if(!slots)return {active:false,count:0,slots:[]};
   const read=device.createBuffer({size:20+slots.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
   try{const e=device.createCommandEncoder();e.copyBufferToBuffer(args,0,read,0,20);e.copyBufferToBuffer(slots,0,read,20,slots.size);device.queue.submit([e.finish()]);await read.mapAsync(GPUMapMode.READ);const data=new Uint32Array(read.getMappedRange().slice(0)),count=data[1];return {active:true,count,slots:Array.from(data.subarray(5,5+count))};}finally{read.unmap();read.destroy();}
  },get bytes(){return (slots?.size??0)+(args?.size??0);},dispose:release,
 };
}
