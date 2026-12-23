import {clodBoundaryOwners} from './clod-contact.mjs';
import {mixingContactCell} from './mixing-recipe.mjs';
import {REGION_WGSL} from './region-shader.mjs';
import {COMPACTION_WGSL,MIXING_WGSL,SLAB_WGSL,packSlabDispatch} from './slab-shader.mjs';
import {WORKED_EARTH_WGSL} from './worked-earth-shader.mjs';
import {CLAY_EARTH_WGSL} from './clay-shader.mjs';
import {retainRegionState} from './regions.mjs';
export const MAX_CONNECTEDNESS=16;

// Structured clone retains holes in ordinary arrays. Array.every skips them.
export function savedVector(value,n){
 if(!Array.isArray(value)||value.length!==n)return false;
 for(let i=0;i<n;i++)if(!Number.isFinite(value[i]))return false;
 return true;
}

function validateRegionCheckpoint(state,saved,settings){
 for(const key of ['floats','tets','linkWords']){
  const data=saved[key];
  if(!(data instanceof Float32Array)||data.length!==state[key].length||!data.every(Number.isFinite))
   throw Error('Incomplete Grist checkpoint '+key);
 }
 validateRegionInputs(state,saved);
 for(const [key,value] of Object.entries(settings)){
  if(saved.solverSettings?.[key]!==value)throw Error('Different Grist solver setting '+key);
 }
}

export function validateRegionInputs(state,saved){
 if(!Number.isSafeInteger(saved.physicalSteps)||saved.physicalSteps<0||
    !savedVector(saved.lastTool,4)||saved.lastTool[3]<0)throw Error('Invalid Grist clock or previous tool');
 const {controls}=saved;
 if(!savedVector(controls?.gripDelta,3)||!Number.isFinite(controls.gripGain))throw Error('Missing Grist grip controls');
 if(!Number.isFinite(controls.strength)||(state.worked&&![controls.breakability,controls.pickup].every(Number.isFinite))
    ||(state.clay&&!Number.isFinite(controls.clayCohesion)))throw Error('Missing Grist material controls');
}

export async function createRegionSolver({device,state,checkpoint=null,bodyBuffer=null,tetBuffer=null,linkBuffer=null,iterations=6,dt=1/480,gravity=9.81,friction=.65,damping=1.5,shaderCode=state.clay?CLAY_EARTH_WGSL:state.worked?WORKED_EARTH_WGSL:state.mixing?MIXING_WGSL:state.compaction?COMPACTION_WGSL:state.slabSize?SLAB_WGSL:REGION_WGSL}){
 if(!device||!Number.isSafeInteger(iterations)||iterations<1||!(dt>0&&Number.isFinite(dt))||![gravity,friction,damping].every(x=>Number.isFinite(x)&&x>=0))throw Error('Valid GPU device and physical solver settings required');
 if(checkpoint)validateRegionCheckpoint(state,checkpoint,{iterations,dt,gravity,friction,damping});
 // Grid bounds and restart buffers always come from the authored charge.
 const initial=checkpoint??state;
 const owned=[],count=state.floats.length/24,grainCount=state.grainCount,cell=state.mixing?mixingContactCell(state.floats,grainCount):state.radius*4.2,materialColors=state.materialColors??0,slots=materialColors+1;
 const slab=state.slabSize||state.compaction?packSlabDispatch(state):null;
 const mobileCount=state.mobileCount??state.mineralCount;
 // A stack needs load propagation during the fall, before the discrete surfaces cross.
 const substeps=state.deepWorked||state.clodPair?4:1;
 const iterationsPerSubstep=Math.ceil(iterations/substeps);
 const nodeCount=state.material.nodes.length;
 const bucketSets=state.worked?3:slab?2:1;
 const faceWords=slab?.words??state.triangles;
 let maxGritReach=0;
 if(slab)for(let i=0;i<mobileCount;i++){
  const o=i*24,f=state.floats;
  maxGritReach=Math.max(maxGritReach,Math.abs(f[o+16])+f[o+11],Math.abs(f[o+17])+f[o+15]);
 }
 let disposed=false,pending=false,failure=null,stepsDone=initial.physicalSteps??0,capturing=0,lastTool=initial.lastTool?[...initial.lastTool]:[0,0,0,0],capacity=1,uniform,group,completion=Promise.resolve();
 const dims=[Math.ceil(state.width/cell),Math.ceil(state.floats.reduce((h,v,i)=>i%24===1?Math.max(h,v):h,0)/cell)+8,Math.ceil(state.depth/cell)],cells=dims.reduce((a,b)=>a*b,1);
 const allocate=(size,label,usage=GPUBufferUsage.STORAGE)=>{if(size>device.limits.maxStorageBufferBindingSize||size>device.limits.maxBufferSize)throw Error(label+' exceeds effective GPU buffer capacity');const b=device.createBuffer({size:Math.max(16,size),usage:usage|GPUBufferUsage.COPY_DST|((usage&GPUBufferUsage.MAP_READ)?0:GPUBufferUsage.COPY_SRC),label});owned.push(b);return b;};
 let bodies=bodyBuffer;
 const uncaptured=e=>{failure=e.error?.message??'Earth GPU error';};device.addEventListener?.('uncapturederror',uncaptured);
 device.lost.then(info=>{if(!disposed)failure=info.message||'Earth GPU device lost';});
 try{
  device.pushErrorScope('validation');
  bodies??=allocate(state.floats.byteLength,'Earth resident Lagrangian bodies');device.queue.writeBuffer(bodies,0,initial.floats);
  const regionLinks=linkBuffer??allocate(state.linkWords.byteLength,'Persistent regional connection history'),regionControl=allocate(state.clay?64:48,'Regional hand and connection controls',GPUBufferUsage.UNIFORM);device.queue.writeBuffer(regionLinks,0,initial.linkWords);let strength=state.worked?.7:1,gripDelta=[0,0,0],gripGain=1,damageRate=state.worked?65:18;
  let pickup=1,breakability=1,clayCohesion=1;
  const updateControls=()=>{
   const words=[strength,damageRate,1,maxGritReach,...gripDelta,mobileCount,gripGain,pickup,breakability,state.bindingStart??0];
   if(state.clay)words.push(state.clayStart,state.mineralCount,state.mineralCount+state.clayCrumbCount,clayCohesion);
   device.queue.writeBuffer(regionControl,0,new Float32Array(words));
  };
  updateControls();
  const before=allocate(state.floats.byteLength,'Earth preceding bodies'),heads=allocate(cells*bucketSets*4,'Earth complete grain spatial buckets'),next=allocate(Math.max(1,grainCount+(slab?mobileCount:0)+(state.worked?2*nodeCount:0))*4,'Earth bucket linked list'),delta=allocate(count*32,'Earth reciprocal contact corrections'),tets=tetBuffer??allocate(state.tets.byteLength,'Earth retained plastic material'),faces=allocate(faceWords.byteLength,'Earth actual boundary triangles'),ties=allocate(state.ties.byteLength,'Earth coarse fine transitions');
  if(state.worked)device.queue.writeBuffer(next,(grainCount+mobileCount+nodeCount)*4,clodBoundaryOwners(state));
  device.queue.writeBuffer(tets,0,initial.tets);device.queue.writeBuffer(faces,0,faceWords);device.queue.writeBuffer(ties,0,state.ties);
  const layout=device.createBindGroupLayout({entries:[0,1,2,3,4,5,6,7,8,9].map(binding=>({binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:binding===7||binding===9?'uniform':binding===6?'read-only-storage':'storage',...(binding===7?{hasDynamicOffset:true,minBindingSize:96}:{})}}))}),pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
  const mod=device.createShaderModule({label:'Live earth contacts and yielding material',code:shaderCode});const errors=(await mod.getCompilationInfo()).messages.filter(m=>m.type==='error');if(errors.length)throw Error(errors.map(m=>m.lineNum+': '+m.message).join('\n'));
  const stages=['predict','clear','index','grainContacts','materialContacts','formingContacts','material','transition','apply','finish','plastic','regionDamage','regionConstraints',...(slab?['indexHard']:[]),...(state.worked?['gritUptake','indexBoundary','clodCompression']:[]),...(state.clay?['clayContacts']:[])],pipelines={};for(const entryPoint of stages)pipelines[entryPoint]=await device.createComputePipelineAsync({label:'Earth '+entryPoint,layout:pipelineLayout,compute:{module:mod,entryPoint}});
  const buffers=[bodies,before,heads,next,delta,tets,faces,null,regionLinks,regionControl];
  function reserve(n){if(uniform&&n<=capacity)return;const old=uniform;capacity=Math.max(n,capacity*2);uniform=allocate(capacity*256,'Earth chronological step parameters',GPUBufferUsage.UNIFORM);buffers[7]=uniform;group=device.createBindGroup({layout,entries:buffers.map((buffer,binding)=>({binding,resource:{buffer,...(binding===7?{size:96}:{})}}))});old?.destroy();}
  reserve(1);const validation=await device.popErrorScope();if(validation)throw Error(validation.message);
  const encodeStage=(encoder,name,n,step)=>{if(!n)return;const pass=encoder.beginComputePass({label:'Earth '+name});pass.setPipeline(pipelines[name]);pass.setBindGroup(0,group,[step*256]);const groups=Math.ceil(n/64),limit=device.limits.maxComputeWorkgroupsPerDimension;if(groups>limit)throw Error('Earth dispatch exceeds GPU one-dimensional workgroups');pass.dispatchWorkgroups(groups);pass.end();};
  async function copy(buffer){const read=allocate(buffer.size,'Earth explicit snapshot readback',GPUBufferUsage.MAP_READ);try{const encoder=device.createCommandEncoder();encoder.copyBufferToBuffer(buffer,0,read,0,buffer.size);device.queue.submit([encoder.finish()]);await read.mapAsync(GPUMapMode.READ);return new Float32Array(read.getMappedRange()).slice();}finally{read.unmap();read.destroy();owned.splice(owned.indexOf(read),1);}}
  const solver={bodies,tets,
   control(value={}){if(value.strength!==undefined){if(!Number.isFinite(value.strength)||value.strength<0||value.strength>MAX_CONNECTEDNESS)throw Error('Connectedness must be between 0 and '+MAX_CONNECTEDNESS);strength=value.strength;}if(value.gripDelta!==undefined){if(value.gripDelta.length!==3||!value.gripDelta.every(Number.isFinite))throw Error('Finite grip displacement required');gripDelta=[...value.gripDelta];}if(value.gripGain!==undefined){if(!(state.clodPair&&value.gripGain===0)&&(!Number.isFinite(value.gripGain)||value.gripGain<.5||value.gripGain>1.25))throw Error('Grip gain must be between 0.5 and 1.25');gripGain=value.gripGain;}
    if(value.pickup!==undefined||value.breakability!==undefined){
     if(!state.worked)throw Error('Material tuning requires the worked earth tray');
     const options=[value.pickup??pickup,value.breakability??breakability];
     if(!options.every(v=>Number.isFinite(v)&&v>=0&&v<=4))throw Error('Grit uptake and breakability must be between 0 and 4');
     [pickup,breakability]=options;
    }
    if(value.clayCohesion!==undefined){
     if(!state.clay||!Number.isFinite(value.clayCohesion)||value.clayCohesion<0||value.clayCohesion>4)
      throw Error('Clay cohesion requires clay and a value between 0 and 4');
     clayCohesion=value.clayCohesion;
    }
    updateControls();},
   async connectionState(){await completion;const links=await copy(regionLinks);const result=[];for(let j=0;j<state.connections.length;j++){const i=state.attachments.length+j;result.push({damage:links[i*16+14],rest:links[i*16+13]});}return result;},
   configuration:{dt,iterations,substeps,iterationsPerSubstep,gravity,friction,damping,cell,dims},
   advance({steps=1,tool=null}={}){
    if(disposed||failure)throw Error(failure||'Earth GPU disposed');if(pending||capturing)return false;if(!Number.isSafeInteger(steps)||steps<1)throw Error('Explicit positive step count required');
    const nextTool=tool?[...tool.position,tool.radius]:[0,0,0,0];if(nextTool.length!==4||!nextTool.every(Number.isFinite)||nextTool[3]<0)throw Error('Invalid material tool pose');const ticks=steps*substeps;reserve(ticks*slots);
    const params=new ArrayBuffer(ticks*slots*256);
    for(let s=0;s<ticks;s++)for(let color=0;color<slots;color++){const offset=(s*slots+color)*256,u=new Uint32Array(params,offset,24),f=new Float32Array(params,offset,24);u.set([count,grainCount,state.material.tets.length,state.faceCount,...dims,slab&&color>0?slab.dispatches[color-1].offset:state.tieCount]);f.set([state.width,state.depth,cell,dt/substeps],8);const start=lastTool[3]>0?lastTool:nextTool;
     f.set(nextTool.map((x,k)=>start[k]+(x-start[k])*(s+1)/ticks),12);f.set(nextTool.map((x,k)=>start[k]+(x-start[k])*s/ticks),16);f.set([gravity,friction,damping,color-1],20);}
    device.queue.writeBuffer(uniform,0,params);const encoder=device.createCommandEncoder({label:'Live mixed earth physical steps'});
    for(let s=0;s<ticks;s++){
     const step=s*slots;encodeStage(encoder,'predict',count,step);encodeStage(encoder,'regionDamage',state.linkWords.length/16,step);
     for(let iteration=0;iteration<iterationsPerSubstep;iteration++){
      for(let color=0;color<materialColors;color++){
       encodeStage(encoder,'material',slab?.dispatches[color].count??state.material.tets.length,step+color+1);
      }
      encodeStage(encoder,'clear',Math.max(count,cells*bucketSets),step);
      encodeStage(encoder,'index',grainCount,step);
      if(slab)encodeStage(encoder,'indexHard',mobileCount,step);
      if(state.worked){
       encodeStage(encoder,'indexBoundary',nodeCount,step);
       encodeStage(encoder,'clodCompression',state.faceCount,step);
      }
      encodeStage(encoder,'grainContacts',grainCount,step);
      if(state.worked&&iteration===0)encodeStage(encoder,'gritUptake',state.mineralCount,step);
      if(state.clay&&iteration===0)encodeStage(encoder,'clayContacts',state.clayOwners,step);
      encodeStage(encoder,'materialContacts',slab?state.faceCount:grainCount,step);
      encodeStage(encoder,'formingContacts',state.faceCount,step);
      encodeStage(encoder,'transition',state.tieCount,step);
      encodeStage(encoder,'regionConstraints',state.linkWords.length/16,step);
      encodeStage(encoder,'apply',count,step);
     }encodeStage(encoder,'finish',count,step);encodeStage(encoder,'plastic',state.material.tets.length,step);
    }
    device.queue.submit([encoder.finish()]);lastTool=nextTool;pending=true;
    completion=device.queue.onSubmittedWorkDone().then(()=>{stepsDone+=steps;}).catch(e=>{failure=String(e);}).finally(()=>{pending=false;});return true;
   },
   restart(){
    if(disposed||failure)throw Error(failure||'Earth GPU disposed');
    if(pending||capturing)throw Error('Finish the active solve or inspection before restarting');
    device.queue.writeBuffer(bodies,0,state.floats);
    device.queue.writeBuffer(tets,0,state.tets);
    device.queue.writeBuffer(regionLinks,0,state.linkWords);
    stepsDone=state.physicalSteps??0;
    lastTool=state.lastTool?[...state.lastTool]:[0,0,0,0];
    gripDelta=[0,0,0];gripGain=1;updateControls();
   },
   async wait(){await completion;if(failure)throw Error(failure);},
   async capture(){
    if(disposed||failure)throw Error(failure||'Earth GPU disposed');
    capturing++;
    let read;
    try{
     await completion;
     if(failure)throw Error(failure);
     const controls={strength,gripDelta:[...gripDelta],gripGain,
      ...(state.worked?{pickup,breakability}:{}),...(state.clay?{clayCohesion}:{})};
     read=allocate(bodies.size+tets.size,'Earth complete state snapshot',GPUBufferUsage.MAP_READ);
     const encoder=device.createCommandEncoder();
     encoder.copyBufferToBuffer(bodies,0,read,0,bodies.size);
     encoder.copyBufferToBuffer(tets,0,read,bodies.size,tets.size);
     device.queue.submit([encoder.finish()]);
     await read.mapAsync(GPUMapMode.READ);
     const bytes=read.getMappedRange();
     const floats=new Float32Array(bytes.slice(0,bodies.size)),plastic=new Float32Array(bytes.slice(bodies.size));
     const links=await copy(regionLinks);
     if(failure)throw Error(failure);
     if(!floats.every(Number.isFinite)||!plastic.every(Number.isFinite))throw Error('Nonfinite GPU material state');
     return {...retainRegionState(state,floats,plastic,links),physicalSteps:stepsDone,
      physicalTime:stepsDone*dt,lastTool:[...lastTool],controls,
      solverSettings:{iterations,dt,gravity,friction,damping}};
    }finally{
     capturing--;
     if(read){read.unmap();read.destroy();owned.splice(owned.indexOf(read),1);}
    }
   },

   read(){return {route:state.clay?'webgpu/grist-worked-earth/clay-bridges':state.worked?'webgpu/grist-worked-earth/compactable-clods':state.mixing?'webgpu/grist-mixing/local-face-contact':state.compaction?'webgpu/grist-compaction/local-face-contact':slab?'webgpu/peelable-slab/local-face-contact':'webgpu/two-local-material-lattices/compliant-particulates',regions:state.regionCount,connectionStrength:strength,...(state.worked?{pickup,breakability}:{}),...(state.clay?{clayCohesion,clayCrumbs:state.clayCrumbCount,clayOwners:state.clayOwners}:{}),bodies:count,grains:grainCount,materialPoints:state.material.nodes.length,tetrahedra:state.material.tets.length,surfaceTriangles:state.faceCount,transitionConstraints:state.tieCount,generation:state.material.generation,steps:stepsDone,simulatedSeconds:stepsDone*dt,pending,failure,configuration:this.configuration,runtimeReadbacks:0};},
   dispose(){if(disposed)return;disposed=true;device.removeEventListener?.('uncapturederror',uncaptured);for(const b of owned)b.destroy();}
  };
  if(checkpoint)solver.control(checkpoint.controls);
  return solver;
 }catch(error){try{await device.popErrorScope();}catch{}device.removeEventListener?.('uncapturederror',uncaptured);for(const b of owned)b.destroy();throw error;}
}
