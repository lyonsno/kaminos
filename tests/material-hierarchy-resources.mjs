// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMaterialHierarchyCPUReference as createMaterialHierarchyGPU} from '../src/volume-material-hierarchy-gpu.mjs';
globalThis.GPUBufferUsage={STORAGE:1,COPY_DST:2,COPY_SRC:4,UNIFORM:8,MAP_READ:16};
globalThis.GPUMapMode={READ:1};
globalThis.GPUTextureUsage={TEXTURE_BINDING:1,COPY_DST:2};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
// This fake checks ownership/dispatch, not WebGPU shader conformance. The
// native witness separately exercises the shaders and real buffer mapping.
function fixture(options={}){
 const buffers=[],groups=[],passes=[],textureWrites=[];let hold=false;const maps=[];
 const device={limits:{maxTextureDimension2D:16384,maxStorageBufferBindingSize:2**28,maxBufferSize:2**28,maxComputeWorkgroupsPerDimension:65535},
  createBuffer(spec){const b={...spec,data:new ArrayBuffer(spec.size),destroyed:false,mapState:'unmapped',
   async mapAsync(){assert.equal(this.destroyed,false);assert.equal(this.mapState,'unmapped');this.mapState='pending';if(hold)await new Promise(resolve=>maps.push(resolve));assert.equal(this.destroyed,false);this.mapState='mapped';},
   getMappedRange(){assert.equal(this.mapState,'mapped');return this.data;},unmap(){assert.equal(this.mapState,'mapped');this.mapState='unmapped';},destroy(){assert.equal(this.destroyed,false,`${this.label} double destroy`);this.destroyed=true;}};buffers.push(b);return b;},
  createTexture:spec=>({...spec,createView:()=>({label:spec.label}),destroy(){}}),
  createShaderModule:x=>x,createComputePipeline:x=>({...x,getBindGroupLayout:index=>({name:x.label,index})}),
  createBindGroup(spec){groups.push(spec);return spec;},
  queue:{writeTexture(target,data){textureWrites.push({target,data:data.slice()});},writeBuffer(b,offset,data){new Uint8Array(b.data).set(new Uint8Array(data.buffer??data,data.byteOffset??0,data.byteLength),offset);},submit(){},onSubmittedWorkDone:async()=>{}},
 };
 const encoder=()=>({beginComputePass({label}){const pass={label,groups:[]};passes.push(pass);return {setPipeline(){},setBindGroup(i,g){pass.groups[i]=g;},dispatchWorkgroups(x,y=1,z=1){pass.count=x*y*z;if(label==='measureBricks'){const b=pass.groups[1].entries.find(e=>e.binding===5).resource.buffer;new Float32Array(b.data).fill(.5);}},end(){}};},copyBufferToBuffer(src,so,dst,offset,bytes){assert.equal(dst.destroyed,false);assert.equal(dst.mapState,'unmapped','never copy into an in-flight/mapped readback');new Uint8Array(dst.data,offset,bytes).set(new Uint8Array(src.data,so,bytes));}});
 device.createCommandEncoder=()=>({...encoder(),finish(){return {};}});
 const world=Object.fromEntries([0,1,2,4,5].map(k=>[k,{buffer:device.createBuffer({label:`world${k}`,size:16})}]));
 for(const k of [8,9,10,11,14,15,16])world[k]={texture:k};
 const hierarchy=createMaterialHierarchyGPU(device,{materialDims:[8,4,4],materialPitch:1,min:[0,0,0],max:[8,4,4]},'',{budget:0,...options});
 const step=(sources)=>hierarchy.encode(encoder(),world,1,sources);
 return {hierarchy,world,buffers,groups,passes,textureWrites,step,hold(){hold=true;},release(){hold=false;for(const r of maps.splice(0))r();}};
}
test('stable topology reuses demand staging and both ping-pong binding variants',async()=>{
 const f=fixture();try{
  for(let i=0;i<4;i++){f.step();await flush();}
  const groupCount=f.groups.length;f.step();await flush();
  assert.equal(f.groups.length,groupCount,'steady frame must reuse bind groups');
  assert.equal(f.buffers.filter(b=>b.label==='material demand readback').length,1,'steady readback reuses one unmapped buffer');
  const nextFlow={label:'new flow'};f.world[2]={buffer:nextFlow};f.world[9]={texture:'new solids'};f.step();await flush();
  const measure=f.passes.findLast(p=>p.label==='measureBricks');
  assert.equal(measure.groups[0].entries.find(e=>e.binding===2).resource.buffer,nextFlow,'changed flow resource must bind immediately');
  assert.equal(measure.groups[0].entries.find(e=>e.binding===9).resource,f.world[9],'changed collision texture must bind immediately');
 }finally{f.hierarchy.destroy();await flush();}
});
test('parent demand is reconstructed from children; only leaves are measured',async()=>{
 const f=fixture({budget:8,maxDetail:2});try{
  f.step();await flush();f.step();await flush();
  const state=f.hierarchy.read();assert.ok(state.allocatedBricks>state.leafBricks);
  assert.equal(f.passes.findLast(p=>p.label==='measureBricks').count,state.leafBricks);
 }finally{f.hierarchy.destroy();await flush();}
});
test('resize and disposal preserve an in-flight demand readback, then retire it',async()=>{
 const f=fixture();f.hold();f.step();await flush();
 const first=f.buffers.find(b=>b.label==='material demand readback');
 f.hierarchy.configure({budget:8});f.step();await flush();
 assert.equal(f.buffers.filter(b=>b.label==='material demand readback').length,1,'no second in-flight read');
 assert.equal(first.destroyed,false);
 f.release();await flush();f.step();await flush();
 assert.equal(first.destroyed,true,'capacity change retires the old staging allocation after completion');
 const replacement=f.buffers.findLast(b=>b.label==='material demand readback');
 assert.notEqual(replacement,first);
 f.hold();f.step();await flush();f.hierarchy.destroy();f.release();await flush();
 assert.equal(replacement.destroyed,true);
 assert.ok(f.buffers.filter(b=>b.label.startsWith('material')||b.label==='hierarchy parameters').every(b=>b.destroyed),'all owned buffers are retired');
});

test('diagnostic snapshot keeps topology from its GPU copy while allocation advances',async()=>{
 const f=fixture();try{
  f.step();await flush();const before=f.hierarchy.read();
  f.hold();const pending=f.hierarchy.snapshot();await flush();
  f.hierarchy.configure({budget:8});f.step();await flush();
  assert.ok(f.hierarchy.read().allocatedBricks>before.allocatedBricks);
  f.release();const snapshot=await pending;
  assert.equal(snapshot.nodes.length,before.allocatedBricks,'topology must name the copied allocation, not a later one');
  assert.equal(snapshot.revision,before.revision);assert.equal(snapshot.steps,before.steps);
  assert.ok(snapshot.nodes.every(n=>(n.slot+1)*64*8<=snapshot.values.length));
 }finally{f.release();f.hierarchy.destroy();await flush();}
});
test('coverage demand reuses measured leaves with matching geometry and no extra GPU work',async()=>{
 const f=fixture();try{
  f.step();await flush();const count=f.passes.length;
  assert.equal(typeof f.hierarchy.coverageDemand,'function','coverage must consume the existing demand measurement');
  const demand=f.hierarchy.coverageDemand();
  assert.equal(demand.boxes.length,2);assert.deepEqual(demand.boxes[0].lo,[0,0,0]);assert.deepEqual(demand.boxes[1].hi,[8,4,4]);assert.ok(demand.boxes.every(b=>b.weight>0));
  assert.equal(f.passes.length,count,'CPU demand lookup cannot dispatch');
  f.hold();f.step();await flush();const previous=f.hierarchy.coverageDemand();
  f.hierarchy.configure({budget:8});f.step();await flush();
  assert.equal(f.hierarchy.coverageDemand().revision,previous.revision,'retained signal keeps its own geometry revision');
  f.release();await flush();
 }finally{f.release();f.hierarchy.destroy();await flush();}
});

test('camera receives current resident leaves without replacing conservative dense export',async()=>{
 const f=fixture({budget:8,maxDetail:2});try{
  assert.equal(typeof f.hierarchy.renderResources,'function','camera needs resident leaf resources');
  assert.equal(f.hierarchy.renderResources(),null,'uninitialized hierarchy cannot pretend to be renderable');
  f.step();await flush();f.step();await flush();
  const r=f.hierarchy.renderResources(), state=f.hierarchy.read();
  assert.equal(r.nodeCount,state.allocatedBricks);assert.equal(r.revision,state.revision);
  assert.equal(r.steps,state.steps);assert.ok(r.nodes&&r.gas&&r.work);
  assert.equal(r.capacity,state.capacity);assert.ok(r.nodeCount>state.leafBricks);
  assert.equal(f.passes.filter(p=>p.label==='exportBricks').length,2,'dense conservative export remains in place');
  const old=r.gas;f.step();assert.notEqual(f.hierarchy.renderResources().gas,old,'camera follows current ping-pong');
 }finally{f.hierarchy.destroy();await flush();}
});

test('changing source supply updates deposition without re-planning unchanged support',async()=>{
 const f=fixture({budget:8,maxDetail:2});let demandReads=0,heat=1;
 const supports=[{lo:[0,0,0],hi:[1,1,1],get heat(){demandReads++;return heat;},fuel:1}];
 const parcel=rate=>({lo:[0,0,0],hi:[1,1,1],rate,fuel:1,heat:1,relax:.5,velocity:[0,1,0]});
 try{
  f.hold();f.step({supports,parcels:[parcel(1)]});await flush();
  const before=f.hierarchy.read(),writes=f.textureWrites.length,first=f.textureWrites.at(-1).data;
  demandReads=0;f.step({supports,parcels:[parcel(2)]});
  assert.equal(demandReads,1,'unchanged support is serialized once; varying rates cannot rerun allocation');
  assert.equal(f.hierarchy.read().revision,before.revision);
  assert.equal(f.textureWrites.length,writes+1,'new supply must still reach the GPU');
  assert.notDeepEqual(f.textureWrites.at(-1).data,first,'source deposition cannot retain the old rate');
  heat=2;demandReads=0;f.step({supports,parcels:[parcel(2)]});
  assert.ok(demandReads>1,'changed birth demand must still re-plan');
 }finally{f.release();await flush();f.hierarchy.destroy();await flush();}
});
