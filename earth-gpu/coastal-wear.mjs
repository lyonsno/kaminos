import {coastalWearShader} from './coastal-wear-shader.mjs';

const pipelines = new WeakMap();
async function pipelineFor(device) {
 if(!pipelines.has(device)){
  const module=device.createShaderModule({label:'Grist · directional lip wear and spalling',code:coastalWearShader});
  const pending=device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'wear'}});
  pipelines.set(device,pending);
  pending.catch(()=>pipelines.delete(device));
 }
 return pipelines.get(device);
}

// The bake is evaluated from pristine material on every edit. Exposure is
// accumulated incident work at one bearing, so scrubbing and undo are exact.
export async function weatherCoast(device,surface,{storm,bearing,spacing}) {
 if(!Number.isFinite(storm)||storm<0||!Number.isFinite(bearing)||!(spacing>0&&Number.isFinite(spacing)))throw Error('Invalid shore forcing');
 const count=surface.columns.length/4;
 if(!storm)return {...surface,coast:{chippedColumns:[],columns:[]}};
 const pipeline=await pipelineFor(device);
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
 const theta=bearing*Math.PI/180;
 const args=new Float32Array([Math.cos(theta),Math.sin(theta),storm,spacing]);
 const drawSize=3*vertices.byteLength,obsSize=count*16;
 if(drawSize>device.limits.maxStorageBufferBindingSize||drawSize+obsSize>device.limits.maxBufferSize)throw Error('Coastal mesh exceeds device buffer capacity');
 try{
  const bindings=[
   buffer('incident swell',16,U.UNIFORM|U.COPY_DST,args),
   buffer('material ranges',surface.columns.byteLength,U.STORAGE|U.COPY_DST,surface.columns),
   buffer('directed ledges',surface.shoreWalls.byteLength,U.STORAGE|U.COPY_DST,surface.shoreWalls),
   buffer('pristine columns',vertices.byteLength,U.STORAGE|U.COPY_DST,vertices),
   buffer('clipped and capped basalt',drawSize,U.STORAGE|U.COPY_SRC),
   buffer('lip exposure and breaks',obsSize,U.STORAGE|U.COPY_SRC)
  ];
  const readback=buffer('coastal surface readback',drawSize+obsSize,U.MAP_READ|U.COPY_DST);
  const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:bindings.map((b,binding)=>({binding,resource:{buffer:b}}))}));
  pass.dispatchWorkgroups(count);pass.end();
  encoder.copyBufferToBuffer(bindings[4],0,readback,0,drawSize);
  encoder.copyBufferToBuffer(bindings[5],0,readback,drawSize,obsSize);
  device.queue.submit([encoder.finish()]);await readback.mapAsync(GPUMapMode.READ);
  const mapped=readback.getMappedRange(),draw=new Float32Array(mapped,0,drawSize/4);
  let visible=0;
  for(let i=3;i<draw.length;i+=8)if(draw[i])visible++;
  const positions=new Float32Array(visible*3),colors=new Float32Array(visible*3);
  let dest=0;
  for(let i=0;i<draw.length;i+=8)if(draw[i+3]){
   for(let k=0;k<3;k++){positions[dest+k]=draw[i+k];colors[dest+k]=draw[i+4+k];}
   dest+=3;
  }
  const values=new Float32Array(mapped,drawSize,count*4),columns=[],chippedColumns=[];
  for(let i=0;i<count;i++){
   const [flux,dose,fractured,perimeter]=values.subarray(4*i,4*i+4);
   const chipped=Boolean(fractured && perimeter>0);
   columns.push({id:i,flux,dose,chipped,perimeter});if(chipped)chippedColumns.push(i);
  }
  readback.unmap();
  return {...surface,positions,colors,coast:{columns,chippedColumns}};
 }finally{for(const b of owned)b.destroy();}
}
