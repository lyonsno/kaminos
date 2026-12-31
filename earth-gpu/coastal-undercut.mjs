import {undercutShader,stations,crestsPerDispatch,stoneSlots,chipSlots} from './coastal-undercut-shader.mjs';

// All indices enter unbounded walks on the GPU. Validate reciprocal
// links and the partition into one closed rim per stone before uploading.
function checkSurface({columns,collars,belts,shoreRims,shoreWalls}){
 const fail=()=>{throw Error('Expected closed, paired rim samples for each developed column');};
 if(!belts?.length||!columns?.length||collars?.length!==columns.length/4||
  shoreRims?.length!==belts.length*16||shoreWalls?.length!==belts.length*4)fail();
 let start=0;
 for(let id=0;id<collars.length;id++){
  const count=columns[4*id+3];
  if(columns[4*id+2]!==start||!Number.isInteger(count)||count<3||count>belts.length-start)fail();
  let w=start;
  for(let j=0;j<count;j++){
   const r=belts[w];
   if(!r||r.id!==id||w<start||w>=start+count||!Number.isInteger(r.next)||belts[r.next]?.prev!==w||
    (j>0&&w===start)||!(shoreWalls[4*w+3]>0))fail();
   const other=shoreRims[w*16+3];
   if(other!==-1&&(belts[r.twin]?.id!==other||belts[r.twin].twin!==w||shoreRims[r.twin*16+7]!==shoreRims[w*16+7]))fail();
   w=r.next;
  }
  if(w!==start)fail();
  start+=count;
 }
 if(start!==belts.length)fail();
}

const compiled=new WeakMap();
async function pipelines(device){
 if(!compiled.has(device)){
  const module=device.createShaderModule({label:'Grist · local undercuts',code:undercutShader});
  const layout=device.createBindGroupLayout({entries:Array.from({length:6},(_,binding)=>({
   binding,visibility:GPUShaderStage.COMPUTE,
   buffer:{type:['uniform','read-only-storage'][binding]??'storage'}
  }))});
  const pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
  const build=Promise.all(['storm','cut','eject'].map(entryPoint=>device.createComputePipelineAsync({
   layout:pipelineLayout,compute:{module,entryPoint}
  }))).then(stages=>({layout,stages}));
  compiled.set(device,build);build.catch(()=>compiled.delete(device));
 }
 return compiled.get(device);
}

function packWalls({belts,columns,shoreWalls,shoreRims}){
 const data=new Float32Array(20*belts.length),links=new Uint32Array(data.buffer);
 for(const [i,r] of belts.entries()){
  const w=4*i,o=20*i;
  const twin=shoreRims[16*i+3]<0?-1:r.twin;
  data.set([...r.center,r.depth,...r.outer,shoreWalls[w+3]*.968,...shoreWalls.subarray(w,w+3),r.id,...r.tint,0],o);
  links.set([r.prev,r.next,twin+1,columns[4*r.id+2]],o+16);
 }
 return data;
}

// Compact the emitted triangles by column and connected flake. The original
// bases have no per-wave geometry work. No fracture decisions on readback.
function unpack(source,mapped,rockStart,chipStart,flightStart,storm){
 const floats=new Float32Array(mapped),words=new Uint32Array(mapped);
 const ranges=source.columns.slice(),fragments=new Map(),columns=[],bands=[],chippedColumns=[];
 const positions=[],colors=[];
 function append(start,slots,xyz,rgb){
  for(let v=start;v<start+slots*24;v+=8){
   if(!floats[v+3])continue;
   xyz.push(floats[v],floats[v+1],floats[v+2]);
   rgb.push(floats[v+4],floats[v+5],floats[v+6]);
  }
 }
 for(let c=0;c<ranges.length;c+=4){
  const id=c/4,first=positions.length/9,base=ranges[c],end=base+ranges[c+1];
  const column={id,flux:0,dose:0,unshieldedFlux:0,chipped:false,firstExposure:null,breakExposure:null,wall:null,neighbor:null};
  for(let w=ranges[c+2];w<ranges[c+2]+ranges[c+3];w++){
   const other=source.shoreRims[w*16+3],wall=source.shoreRims[w*16+7];
   const spans=[];
   for(let k=0;k<stations;k++){
    const i=w*stations+k,o=i*20;
    const [dose,flux,unshieldedFlux,start,wear,,strength,stress,broken]=floats.subarray(o,o+9);
    const piece=words[o+9];
    spans.push({dose,flux,unshieldedFlux,first:dose?start:null,wear,strength,stress,broken,piece,notch:floats[o+11],foot:floats[o+12],recession:floats[o+13]});
    if(dose>column.dose)Object.assign(column,{dose,flux,unshieldedFlux,wall,neighbor:other<0?null:other});
    if(dose)column.firstExposure=Math.min(column.firstExposure??Infinity,start);
    if(piece){
     column.chipped=true;column.breakExposure=Math.min(column.breakExposure??Infinity,broken);
     if(!fragments.has(piece)){
      const j=flightStart/4+(piece-1)*40;
      const vec=(k,n=3)=>Array.from(floats.subarray(j+k,j+k+n)),mass=floats[j+3];
      if(!(mass>0))throw Error('Detached rim has no mass');
      fragments.set(piece,{id,piece,wave:broken,mass,volume:mass,center:vec(0),inertia:[...vec(4),...vec(8),...vec(12)],
       impulse:vec(16),angularImpulse:vec(20),offset:vec(24),orientation:vec(28,4),velocity:vec(32),omega:vec(36),
       inFlight:storm-broken<.5,positions:[],colors:[]});
     }
     const f=fragments.get(piece);
     append(chipStart/4+i*chipSlots*24,chipSlots,f.positions,f.colors);
    }
   }
   bands.push({id,wall,neighbor:other<0?null:other,spans});
  }
  if(column.chipped)chippedColumns.push(id);
  columns.push(column);
  const changed=column.dose>0||column.chipped;
  if(changed)append(rockStart/4+ranges[c+2]*stations*stoneSlots*24,ranges[c+3]*stations*stoneSlots,positions,colors);
  const lower=base+(changed?source.collars[id]:0);
  for(let k=lower*9;k<end*9;k++){positions.push(source.positions[k]);colors.push(source.colors[k]);}
  ranges[c]=first;ranges[c+1]=positions.length/9-first;
 }
 const pieces=[...fragments.values()].map(f=>({...f,positions:new Float32Array(f.positions),colors:new Float32Array(f.colors)}));
 return {...source,positions:new Float32Array(positions),colors:new Float32Array(colors),columns:ranges,fragments:pieces,
  coast:{model:'undercut',chippedColumns,columns,bands,fragments:pieces.map(({positions,colors,...info})=>info)}};
}

export async function undercutCoast(device,source,{storm,bearing,spacing}){
 if(!Number.isFinite(storm)||storm<0||!Number.isFinite(bearing)||!(spacing>0&&Number.isFinite(spacing)))throw Error('Invalid shore forcing');
 checkSurface(source);
 const theta=(bearing%360)*Math.PI/180;
 const settings=new Float32Array([Math.cos(theta),Math.sin(theta),storm,spacing]);
 if(!Number.isFinite(settings[2])||settings[2]>2**24||!(settings[3]>0&&Number.isFinite(settings[3])))throw Error('Shore forcing exceeds single-crest float precision');
 const {layout,stages}=await pipelines(device);
 const data=packWalls(source),count=source.belts.length*stations;
 const bytes=[count*80,count*stoneSlots*96,count*chipSlots*96,count*160],total=bytes.reduce((a,b)=>a+b);
 if(total>device.limits.maxBufferSize||Math.max(...bytes)>device.limits.maxStorageBufferBindingSize)throw Error('Rim geometry exceeds device capacity');
 const U=GPUBufferUsage,owned=[];
 function buffer(label,size,usage,input){
  const b=device.createBuffer({label,size,usage});owned.push(b);
  if(input)device.queue.writeBuffer(b,0,input);
  return b;
 }
 try{
  const fields=[buffer('swell',16,U.UNIFORM|U.COPY_DST,settings),buffer('paired collars',data.byteLength,U.STORAGE|U.COPY_DST,data),
   ...bytes.map((n,i)=>buffer(['bonded rim','retained stone','spalls','fragment motion'][i],n,U.STORAGE|U.COPY_SRC))];
  const group=device.createBindGroup({layout,entries:fields.map((buffer,binding)=>({binding,resource:{buffer}}))});
  const read=buffer('rim mesh readback',total,U.MAP_READ|U.COPY_DST);
  // Short storms stay in one submission. For long ones yield after
  // each recurrence block. Read only rim[0].time (the GPU advances it
  // to the target on equilibrium) so no stale dispatches get queued.
  const target=settings[2];
  const clock=target>crestsPerDispatch?buffer('crest progress',4,U.MAP_READ|U.COPY_DST):null;
  let elapsed=0;
  while(target-elapsed>crestsPerDispatch){
   const block=device.createCommandEncoder(),waves=block.beginComputePass();
   waves.setBindGroup(0,group);waves.setPipeline(stages[0]);waves.dispatchWorkgroups(1);waves.end();
   block.copyBufferToBuffer(fields[2],15*4,clock,0,4);
   device.queue.submit([block.finish()]);
   await clock.mapAsync(GPUMapMode.READ);
   const t=new Float32Array(clock.getMappedRange())[0];
   clock.unmap();
   if(!(t>elapsed&&t<=target))throw Error('Shore exposure did not advance');
   elapsed=t;
  }
  const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
  pass.setBindGroup(0,group);
  if(elapsed<target||target===0){pass.setPipeline(stages[0]);pass.dispatchWorkgroups(1);}
  for(const stage of stages.slice(1)){pass.setPipeline(stage);pass.dispatchWorkgroups(Math.ceil(count/64));}
  pass.end();
  let offset=0;
  bytes.forEach((n,i)=>{encoder.copyBufferToBuffer(fields[i+2],0,read,offset,n);offset+=n;});
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  return unpack(source,read.getMappedRange(),bytes[0],bytes[0]+bytes[1],total-bytes[3],settings[2]);
 }finally{for(const b of owned)b.destroy();}
}
