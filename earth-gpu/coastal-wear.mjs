import {undercutCoast} from './coastal-undercut.mjs';
import {coastalWearShader} from './coastal-wear-shader.mjs';

const pipelines = new WeakMap();
async function pipelineFor(device) {
 if(!pipelines.has(device)){
  const module=device.createShaderModule({label:'Grist · directional lip wear and spalling',code:coastalWearShader});
  const layout=device.createBindGroupLayout({entries:Array.from({length:7},(_,binding)=>({
   binding,visibility:GPUShaderStage.COMPUTE,
   buffer:{type:binding===0?'uniform':binding===4||binding===5?'storage':'read-only-storage'}
  }))});
  const pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
  const pending=Promise.all(['waves','wear'].map(entryPoint=>
   device.createComputePipelineAsync({layout:pipelineLayout,compute:{module,entryPoint}})
  )).then(([waves,wear])=>({layout,waves,wear}));
  pipelines.set(device,pending);
  pending.catch(()=>pipelines.delete(device));
 }
 return pipelines.get(device);
}

// The bake is evaluated from pristine material on every edit. Exposure is
// accumulated incident work at one bearing, so scrubbing and undo are exact.
export async function weatherCoast(device,surface,{storm,bearing,spacing,undercut=false}) {
 if(!Number.isFinite(storm)||storm<0||!Number.isFinite(bearing)||!(spacing>0&&Number.isFinite(spacing)))throw Error('Invalid shore forcing');
 const count=surface.columns.length/4;
 if(undercut)return undercutCoast(device,surface,{storm,bearing,spacing});
 if(!storm)return {...surface,coast:{chippedColumns:[],columns:[]}};
 const {shoreRims}=surface;
 if(shoreRims?.length!==surface.shoreWalls.length*4)throw Error('Expected paired rim samples for each directed ledge');
 const {layout,waves,wear}=await pipelineFor(device);
 const vertices=new Float32Array(surface.positions.length/3*8);
 for(let v=0;v<vertices.length/8;v++){
  for(let k=0;k<3;k++){
   vertices[8*v+k]=surface.positions[3*v+k];
   vertices[8*v+4+k]=surface.colors[3*v+k];
  }
  vertices[8*v+3]=1;
 }
 const U=GPUBufferUsage,owned=[];
 function buffer(label,size,usage,data){
  const b=device.createBuffer({label,size,usage});owned.push(b);
  if(data)device.queue.writeBuffer(b,0,data);
  return b;
 }
 const theta=(bearing%360)*Math.PI/180;
 const args=new Float32Array([Math.cos(theta),Math.sin(theta),storm,spacing]);
 if(!Number.isFinite(args[2])||!Number.isFinite(args[3])||args[3]<=0)throw Error('Shore forcing outside GPU numeric range');
 const drawSize=3*vertices.byteLength,obsSize=count*64;
 if(drawSize>device.limits.maxStorageBufferBindingSize||drawSize+obsSize>device.limits.maxBufferSize)throw Error('Coastal mesh exceeds device buffer capacity');
 try{
  const bindings=[
   buffer('incident swell',16,U.UNIFORM|U.COPY_DST,args),
   buffer('material ranges',surface.columns.byteLength,U.STORAGE|U.COPY_DST,surface.columns),
   buffer('directed ledges',surface.shoreWalls.byteLength,U.STORAGE|U.COPY_DST,surface.shoreWalls),
   buffer('pristine columns',vertices.byteLength,U.STORAGE|U.COPY_DST,vertices),
   buffer('clipped and capped basalt',drawSize,U.STORAGE|U.COPY_SRC),
   buffer('lip exposure and breaks',obsSize,U.STORAGE|U.COPY_SRC),
   buffer('paired rim endpoints',shoreRims.byteLength,U.STORAGE|U.COPY_DST,shoreRims)
  ];
  const readback=buffer('coastal surface readback',drawSize+obsSize,U.MAP_READ|U.COPY_DST);
  const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
  pass.setPipeline(waves);
  pass.setBindGroup(0,device.createBindGroup({layout,entries:bindings.map((b,binding)=>({binding,resource:{buffer:b}}))}));
  pass.dispatchWorkgroups(1);
  pass.setPipeline(wear);
  pass.dispatchWorkgroups(count);pass.end();
  encoder.copyBufferToBuffer(bindings[4],0,readback,0,drawSize);
  encoder.copyBufferToBuffer(bindings[5],0,readback,drawSize,obsSize);
  device.queue.submit([encoder.finish()]);await readback.mapAsync(GPUMapMode.READ);
  const mapped=readback.getMappedRange(),draw=new Float32Array(mapped,0,drawSize/4);
  let visible=0;
  for(let i=3;i<draw.length;i+=8)if(draw[i])visible++;
  const positions=new Float32Array(visible*3),colors=new Float32Array(visible*3);
  // Preserve per-stone ranges through cap generation and compaction.
  const ranges=surface.columns.slice();
  const values=new Float32Array(mapped,drawSize,count*16),columns=[],chippedColumns=[];
  let dest=0;
  for(let i=0;i<count;i++){
   const floatsPerTriangle=3*3*8; // three triangle slots, three vertices, two vec4s
   const begin=surface.columns[4*i]*floatsPerTriangle,end=begin+surface.columns[4*i+1]*floatsPerTriangle;
   ranges[4*i]=dest/9;
   for(let j=begin;j<end;j+=8)if(draw[j+3]){
    for(let k=0;k<3;k++){positions[dest+k]=draw[j+k];colors[dest+k]=draw[j+4+k];}
    dest+=3;
   }
   ranges[4*i+1]=dest/9-ranges[4*i];
   const [flux,dose,fractured,perimeter,contact,unshieldedFlux,start,at]=values.subarray(16*i+8,16*i+16);
   const chipped=Boolean(fractured && perimeter>0);
   const edge=16*(contact-1);
   columns.push({id:i,flux,dose,chipped,perimeter,unshieldedFlux,
    wall:contact?shoreRims[edge+7]:null,neighbor:contact&&shoreRims[edge+3]>=0?shoreRims[edge+3]:null,
    firstExposure:contact?start:null,breakExposure:chipped?at:null});
   if(chipped)chippedColumns.push(i);
  }
  readback.unmap();
  return {...surface,columns:ranges,positions,colors,coast:{columns,chippedColumns}};
 }finally{for(const b of owned)b.destroy();}
}
