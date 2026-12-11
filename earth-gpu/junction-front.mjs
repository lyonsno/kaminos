import {junctionFrontShader} from './junction-front-shader.mjs';

function packSeed({period,vertices,edges,cells},targets){
 if(!(period>0&&Number.isFinite(period))||!cells.length||!vertices.length||!edges.length)throw Error('Expected a nonempty periodic front');
 const finite=row=>row.every(Number.isFinite);
 if(vertices.some(v=>v.length!==2||!finite(v))||cells.some(c=>c.length!==3||!finite(c)||c[2]<=0))throw Error('Invalid junction or material area');
 const arms=vertices.map(()=>[]),rings=cells.map(()=>new Map()),pairs=new Set();
 for(const [index,e] of edges.entries()){
  const [a,b,l,r]=e;
  if(e.length!==4||!e.every(Number.isInteger)||!arms[a]||!arms[b]||!rings[l]||!rings[r]||a===b||l===r)throw Error('Invalid shared wall');
  const pair=[Math.min(l,r),Math.max(l,r)].join('/');
  if(pairs.has(pair))throw Error('Repeated material pair in seed');pairs.add(pair);
  arms[a].push(index);arms[b].push(index);
  for(const [id,v,next] of [[l,a,b],[r,b,a]]){
   if(rings[id].has(v))throw Error('Overlapping cell boundary');
   rings[id].set(v,[next,index]);
  }
 }
 if(arms.some(row=>row.length!==3))throw Error('Every junction needs three walls');
 if(targets.length!==cells.length||!targets.every(a=>Number.isFinite(a)&&a>0))throw Error('Expected one positive target area per cell');
 const material=new Float32Array(cells.length*8),bits=new Uint32Array(material.buffer);
 for(const [c,ring] of rings.entries()){
  const first=ring.keys().next().value,visited=new Set();
  let v=first;
  while(ring.has(v)&&!visited.has(v)){visited.add(v);v=ring.get(v)[0];}
  if(v!==first||visited.size!==ring.size||ring.size<3)throw Error('Material boundary must be one closed ring');
  material.set(cells[c],8*c);bits[8*c+3]=ring.get(first)[1];material[8*c+4]=targets[c];
 }
 return [new Float32Array(vertices.flat()),new Uint32Array(edges.flat()),new Uint32Array(arms.flatMap(row=>[...row,0])),material];
}
const pipelineCache=new WeakMap();
async function pipelines(device){
 if(!pipelineCache.has(device)){
  const module=device.createShaderModule({label:'Grist junction motion and exchange',code:junctionFrontShader});
  const layout=device.createBindGroupLayout({entries:Array.from({length:8},(_,binding)=>({binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:binding===0?'uniform':'storage'}}))});
  const pipelineLayout=device.createPipelineLayout({bindGroupLayouts:[layout]});
  const promise=Promise.all(['measure','moveJunction','exchange'].map(entryPoint=>device.createComputePipelineAsync({
   layout:pipelineLayout,compute:{module,entryPoint}
  }))).then(stages=>({layout,stages}));
  pipelineCache.set(device,promise);promise.catch(()=>pipelineCache.delete(device));
 }
 return pipelineCache.get(device);
}
// All force updates and neighbor exchanges run on the supplied Grist device.
// The authoring client receives a section history in one transfer per bake.
export async function bakeJunctionFront(device,seed,{steps=160,sidePreference=0,targetAreas=seed.cells.map(c=>c[2]),loadStart=48,loadEnd=240}={}){
 if(!Number.isSafeInteger(steps)||steps<0||!Number.isFinite(sidePreference)||sidePreference<0||sidePreference>1)throw Error('Invalid front development settings');
 if(!(Number.isFinite(loadStart)&&Number.isFinite(loadEnd)&&loadStart>=0&&loadEnd>loadStart))throw Error('Invalid load interval');
 const state=packSeed(seed,targetAreas),{layout,stages}=await pipelines(device);
 const [p,w]=state, stride=p.byteLength+w.byteLength,total=stride*(steps+1);
 if(!Number.isSafeInteger(total)||total>device.limits.maxBufferSize)throw Error('Section history exceeds device buffer capacity');
 const owned=[];
 function buffer(label,size,usage,initial){
  const b=device.createBuffer({label,size,usage});owned.push(b);
  if(initial)device.queue.writeBuffer(b,0,initial);
  return b;
 }
 const U=GPUBufferUsage,spacing=seed.period/Math.sqrt(seed.cells.length);
 try{
  const params=new Float32Array([seed.period,sidePreference,.012*spacing,spacing,loadStart,loadEnd,0,0]);
  const inputs=[buffer('front settings',32,U.UNIFORM|U.COPY_DST,params),...state.map((v,i)=>buffer(['junctions','walls','arms','cells'][i],v.byteLength,U.STORAGE|U.COPY_DST|U.COPY_SRC,v)),
   buffer('cell pressure',seed.cells.length*4,U.STORAGE),buffer('advanced junctions',p.byteLength,U.STORAGE|U.COPY_SRC),buffer('development step',4,U.STORAGE)];
  const group=device.createBindGroup({layout,entries:inputs.map((b,binding)=>({binding,resource:{buffer:b}}))});
  const history=buffer('front sections',total,U.MAP_READ|U.COPY_DST);
  const encoder=device.createCommandEncoder();
  function dispatch(i,groups){
   const pass=encoder.beginComputePass();pass.setPipeline(stages[i]);pass.setBindGroup(0,group);pass.dispatchWorkgroups(groups);pass.end();
  }
  for(let i=0;i<=steps;i++){
   if(i){dispatch(0,Math.ceil(seed.cells.length/64));dispatch(1,Math.ceil(seed.vertices.length/64));
    encoder.copyBufferToBuffer(inputs[6],0,inputs[1],0,p.byteLength);dispatch(2,1);}
   encoder.copyBufferToBuffer(inputs[1],0,history,i*stride,p.byteLength);
   encoder.copyBufferToBuffer(inputs[2],0,history,i*stride+p.byteLength,w.byteLength);
  }
  device.queue.submit([encoder.finish()]);await history.mapAsync(GPUMapMode.READ);
  const mapped=history.getMappedRange(), result=[];
  for(let i=0;i<=steps;i++){
   const xy=new Float32Array(mapped,i*stride,p.length),walls=new Uint32Array(mapped,i*stride+p.byteLength,w.length);
   result.push({vertices:seed.vertices.map((_,j)=>[xy[2*j],xy[2*j+1]]),edges:seed.edges.map((_,j)=>Array.from(walls.subarray(4*j,4*j+4)))});
  }
  history.unmap();return result;
 }finally{for(const b of owned)b.destroy();}
}
