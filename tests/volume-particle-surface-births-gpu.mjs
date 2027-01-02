// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {createOpticalParticles} from '../src/volume-optical-particles.mjs';

// A 2x2x2 Fine grid over [-1,1]^3, so a cell is one unit wide and a position
// is in cell 1 of an axis exactly when it is not negative.
const cellOf=p=>p.slice(0,3).map(x=>x<0?0:1).join('');
const volumeOf=p=>p[16]**2*p[19];
const rateFor=entry=>-Math.log(1-entry);

async function fixture(run){
 await withKaminosGpu(async({device:d})=>{
  const owner=createOpticalParticles(d,{transparent:true});
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const buf=(size,usage)=>d.createBuffer({size,usage:usage|GPUBufferUsage.COPY_DST});
  const tex=(size,format,dimension='3d')=>d.createTexture({size,format,dimension,usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const fine=buf(8*64,GPUBufferUsage.STORAGE),reactants=tex([2,2,2],'rg32float');
  const material=new Float32Array(8*16),oxygen=new Float32Array(8*2);
  for(let i=0;i<8;i++){material.set([.3,1,.8,0],i*16+4);oxygen.set([.6,.01],i*2);}
  d.queue.writeBuffer(fine,0,material);d.queue.writeTexture({texture:reactants},oxygen,{bytesPerRow:16,rowsPerImage:2},[2,2,2]);
  const sourceUniform=buf(240,GPUBufferUsage.UNIFORM),dummy=buf(64,GPUBufferUsage.STORAGE);
  const sf=new Float32Array(60);sf.set(identity);sf.set([0,2,1,0],28);d.queue.writeBuffer(sourceUniform,0,sf);
  const aperture=tex([2,2,1],'r32float','2d'),noise=tex([2,2,1],'r32float','2d');
  const collection=tex([6,3,1],'rgba32float','2d'),solid=tex([2,2,2],'r8uint');
  const target=d.createTexture({size:[32,32],format:'rgba8unorm',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});
  const depth=d.createTexture({size:[1,1],format:'depth32float',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING});
  const mask=buf(4,GPUBufferUsage.STORAGE),planes=buf(16,GPUBufferUsage.STORAGE);
  d.queue.writeBuffer(mask,0,new Uint32Array([0x3fffffff]));
  const light=tex([1,1,1],'rgba32float');
  d.queue.writeTexture({texture:light},new Float32Array([2,0,0,0]),{},[1,1,1]);
  const camera=new Float32Array(20);camera.set([1,0,0,0,0,1,0,0,0,0,1,0,0,1,1,0,0,0,1,0]);
  const gas=tex([2,2,2],'rg32float');
  // Gas a burning surface released this step: [x,y,z] cell -> share of the cell it replaces.
  function release(cells){
   const data=new Float32Array(16);
   for(const [[x,y,z],entry] of cells)data.set([rateFor(entry),.5],2*(x+2*(y+2*z)));
   d.queue.writeTexture({texture:gas},data,{bytesPerRow:16,rowsPerImage:2},[2,2,2]);
  }
  // The burner of the existing emitter fixture: one cell at the low corner supplying a quarter of its volume.
  const burner={lo:[0,0,0],span:[1,1,1],uniformValues:[1,.5,.5,.5,0,1,0,.5,1,.1,1,1,1,.25,.25,0,1,0,0,0,0,1,0,0]};
  const noBurner={lo:[0,0,0],span:[0,0,0],uniformValues:new Array(24).fill(0)};
  const source={buffer:dummy,uniform:sourceUniform,width:1,height:1,pixels:0,samples:0,outputWidth:32,outputHeight:32,backtrace:1,viewProj:[1,0,0,0,0,1,0,0,0,0,1,0,.5,.5,0,1]};
  async function draw(step,{emitter=noBurner,resident=gas,settings={},stepScale=1}={}){
   let publish;const e=d.createCommandEncoder(),dp=e.beginRenderPass({colorAttachments:[],depthStencilAttachment:{view:depth.createView(),depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}});dp.end();
   owner.encode(e,{view:target.createView(),format:'rgba8unorm',source:{...source,step,reactionStepScale:stepScale},fine,reactants,dims:[2,2,2],invViewProj:identity,
     settings:{enabled:true,acquisitionMode:2,capacity:4,emitterBirthsPerStep:4,lightRefreshEvery:3,acquisitionEnabled:false,exchangeEnabled:false,groupingEnabled:false,transportEnabled:false,reactionEnabled:false,stateLife:0,...settings},
     material:{},solid,emitter:{...emitter,aperture,noise,collection,solid,resident,sourceStep:step-1},incident:{texture:light,masks:mask,planes,generation:step,frame:step,appearanceEdit:null},cameraValues:camera,depth,identity:'surface-birth-fixture',materialTransform:{scale:1,translate:[0,0,0]},afterMaterialSubmit:fn=>{publish=fn;}});
   d.queue.submit([e.finish()]);publish();
   await d.queue.onSubmittedWorkDone();
   const {records}=await owner.sample();
   return Array.from({length:4},(_,i)=>Array.from(records.slice(i*24,(i+1)*24))).filter(p=>p[3]>0);
  }
  // Solid cells, as the fluid leaves them: no fuel, heat, smoke or oxygen.
  function wall(cells){
   const occupied=new Uint8Array(8);
   for(const [x,y,z] of cells){const i=x+2*(y+2*z);occupied[i]=1;material.set([0,0,0,0],i*16+4);oxygen.set([0,0],i*2);}
   d.queue.writeTexture({texture:solid},occupied,{bytesPerRow:2,rowsPerImage:2},[2,2,2]);
   d.queue.writeBuffer(fine,0,material);d.queue.writeTexture({texture:reactants},oxygen,{bytesPerRow:16,rowsPerImage:2},[2,2,2]);
  }
  try{await run({owner,draw,release,wall,burner,noBurner,gas,tex});}
  finally{owner.dispose();for(const resource of [fine,reactants,sourceUniform,dummy,aperture,noise,collection,solid,target,depth,mask,planes,light,gas])resource.destroy();}
 });
}

test('a burning surface gives birth to carriers where it releases gas, with no burner in the scene',async()=>{
 await fixture(async({draw,release})=>{
  release([[[1,1,1],.25]]);
  assert.equal((await draw(0)).length,0,'presentation alone cannot emit');
  const born=await draw(1);
  assert.equal(born.length,4);
  assert.deepEqual(born.map(cellOf),['111','111','111','111'],'every birth lies in the cell that received gas');
  assert.ok(Math.abs(born.reduce((sum,p)=>sum+volumeOf(p),0)-.25)<1e-5,'the births together carry the created volume');
  assert.ok(born.every(p=>Math.abs(p[20]-.8)<1e-6),'a birth takes the material the fluid has at that cell');
 });
});

test('no released gas means no births',async()=>{
 await fixture(async({draw,release})=>{
  release([]);
  await draw(0);
  assert.equal((await draw(1)).length,0);
 });
});

test('births divide between the burner and a burning surface by the volume each creates',async()=>{
 await fixture(async({owner,draw,release,burner})=>{
  const count=born=>born.reduce((cells,p)=>({...cells,[cellOf(p)]:(cells[cellOf(p)]??0)+1}),{});
  release([[[1,1,1],.25]]);
  await draw(0,{emitter:burner});
  const even=await draw(1,{emitter:burner});
  assert.deepEqual(count(even),{'000':2,'111':2},'equal created volumes share the births equally');
  assert.ok(Math.abs(even.reduce((sum,p)=>sum+volumeOf(p),0)-.5)<1e-5);
  owner.reset();release([[[1,1,1],.75]]);
  await draw(0,{emitter:burner});
  const uneven=await draw(1,{emitter:burner});
  assert.deepEqual(count(uneven),{'000':1,'111':3},'three times the volume takes three times the births');
  assert.ok(Math.abs(uneven.reduce((sum,p)=>sum+volumeOf(p),0)-1)<1e-5);
 });
});

test('births follow the gas within a row of cells and across rows',async()=>{
 await fixture(async({draw,release})=>{
  release([[[1,0,0],.25],[[0,1,1],.25],[[1,1,1],.5]]);
  await draw(0);
  const born=await draw(1);
  assert.deepEqual(born.map(cellOf).sort(),['011','100','111','111']);
  assert.ok(Math.abs(born.reduce((sum,p)=>sum+volumeOf(p),0)-1)<1e-5);
 });
});

test('released gas is measured over the same time step the fluid uses',async()=>{
 await fixture(async({draw,release})=>{
  release([[[1,1,1],.25]]);
  await draw(0,{stepScale:2});
  const born=await draw(1,{stepScale:2});
  // Twice the step replaces 1-(1-.25)^2 of the cell.
  assert.ok(Math.abs(born.reduce((sum,p)=>sum+volumeOf(p),0)-.4375)<1e-5);
 });
});

test('gas leaving a burning surface starts with the surrounding flow, not the burner jet',async()=>{
 await fixture(async({draw,release,burner})=>{
  const jet={transportEnabled:true,carryVelocity:true,nozzleBlend:1,nozzleLength:0,nozzleRoughness:0,velocityDecay:0,velocityMemory:0,velocityExchange:0};
  release([[[1,1,1],.25]]);
  await draw(0,{emitter:burner,settings:jet});
  const launch=await draw(1,{emitter:burner,settings:jet});
  // The pool is full, so the next step moves these four and places no others.
  const after=await draw(2,{emitter:burner,settings:jet});
  assert.equal(after.length,4);
  for(const [i,p] of launch.entries()){
   const rise=after[i][1]-p[1];
   if(cellOf(p)==='000')assert.ok(Math.abs(rise-.1)<1e-5,'a burner birth keeps its jet: '+rise);
   else assert.ok(Math.abs(rise)<1e-6,'a surface birth in still air stays where it was born: '+rise);
  }
  assert.deepEqual(launch.map(cellOf).sort(),['000','000','111','111']);
 });
});

test('a carrier born beside a solid takes the open gas around it, not a blend with the wall',async()=>{
 await fixture(async({draw,release,wall})=>{
  wall([[0,1,1]]);release([[[1,1,1],.25]]);
  await draw(0);
  const born=await draw(1);
  assert.deepEqual(born.map(cellOf),['111','111','111','111']);
  for(const p of born)assert.ok(Math.abs(p[20]-.8)<1e-6,'birth at x='+p[0].toFixed(3)+' carries material '+p[20]);
 });
});

test('gas recorded inside a solid cell gives no births there',async()=>{
 await fixture(async({draw,release,wall})=>{
  wall([[0,1,1]]);release([[[0,1,1],.5],[[1,1,1],.25]]);
  await draw(0);
  const born=await draw(1);
  assert.deepEqual(born.map(cellOf),['111','111','111','111']);
  assert.ok(Math.abs(born.reduce((sum,p)=>sum+volumeOf(p),0)-.25)<1e-5,'only the open cell creates volume');
 });
});

// The volume's own hand-off, run from its source with the step's state stubbed.
// burners: null for a volume with one built-in source, or the admitted flags of
// the burners an authored scene collected; encodedStep is the step that collection was encoded for.
function volumeEmitter(source,{burner=false,burners=null,encodedStep=7,gas='admitted',particles=true,then=''}={}){
 const start=source.indexOf('  function captureParticleEmitterStep(){'),end=source.indexOf('  let integralReconstruction=null',start);
 assert.ok(start>0&&end>start,'the volume still captures its carrier emitter each step');
 const texture={label:'gas released this step'};
 const context=vm.createContext({lastParticleEmitter:'stale',particleEmitterRefusal:'stale',texture,
  particleSettings:{enabled:particles,acquisitionMode:2},immersedCollectionTexture:{},sceneSolidTexture:{},inflowCoverageTexture:{},inflowPerturbationTexture:{},
  immersedCollectionRecords:burners?[]:null,immersedCollectionPrepared:burners?{sources:burners.map((admitted,i)=>({id:'burner-'+i,config:{effective:{admitted}}}))}:null,
  immersedCollectionGPU:burners?{encodedStep}:null,gridSize:8,gridHeight:8,
  state:{simStepCount:7,thermalFluidAllocationId:3,immersedSource:{effective:{admitted:burner}},residentGasSource:{admitted:gas==='admitted'}},
  gpuThermalConsumer:gas==='none'?null:{gasSource:{texture}},
  immersedSourceIntegerBounds:()=>({lo:[1,2,3],span:[2,2,2]}),immersedSourceUniformValues:()=>new Array(24).fill(1)});
 context.drawn=vm.runInContext(source.slice(start,end)+';captureParticleEmitterStep();'+then,context);
 // What the draw after this step is told when it has no emitter.
 const refusal=vm.runInContext('state.simStepCount=8;currentParticleEmitterRefusal()',context);
 return {emitter:context.lastParticleEmitter,refusal,drawn:context.drawn,texture,context};
}
test('the volume offers released gas to carrier births, with or without a burner',()=>{
 const source=readFileSync(new URL('../src/volume-core.js',import.meta.url),'utf8');
 // Arrays made inside the sandbox belong to its realm, so compare their values.
 const plain=value=>JSON.parse(JSON.stringify(value));
 const alone=volumeEmitter(source);
 assert.deepEqual(plain([alone.emitter.span,alone.emitter.sourceStep,alone.emitter.allocation]),[[0,0,0],7,3]);
 assert.equal(alone.emitter.resident,alone.texture,'burning surfaces alone still make an emitter');
 assert.equal(alone.emitter.uniformValues.length,24);
 const both=volumeEmitter(source,{burner:true});
 assert.deepEqual(plain([both.emitter.lo,both.emitter.span]),[[1,2,3],[2,2,2]]);
 assert.equal(both.emitter.resident,both.texture);
 assert.equal(volumeEmitter(source,{burner:true,gas:'refused'}).emitter.resident,null,'gas the fluid refused is not offered');
 assert.equal(volumeEmitter(source,{burner:true,gas:'none'}).emitter.resident,null);
 assert.equal(volumeEmitter(source,{gas:'none'}).emitter,null,'no burner and no burning surface means no emitter');
 assert.equal(volumeEmitter(source,{particles:false}).emitter,null);
});

test('an authored scene offers its one current burner, or says why it cannot',()=>{
 const source=readFileSync(new URL('../src/volume-core.js',import.meta.url),'utf8');
 const plain=value=>JSON.parse(JSON.stringify(value));
 const none=volumeEmitter(source,{burners:[false]});
 assert.deepEqual(plain(none.emitter.span),[0,0,0],'a scene with no admitted burner still gives birth at its burning surfaces');
 assert.equal(none.refusal,null);
 const one=volumeEmitter(source,{burners:[true]});
 assert.deepEqual(plain([one.emitter.span,one.emitter.sourceId]),[[2,2,2],'burner-0']);
 assert.equal(one.emitter.resident,one.texture);
 // Carriers have a supply measure for one burner. Several burners feeding the
 // fluid must not be reported as burning surfaces alone.
 const several=volumeEmitter(source,{burners:[true,true]});
 assert.equal(several.emitter,null);
 assert.equal(several.refusal,'several-admitted-immersed-emitters');
 const stale=volumeEmitter(source,{burners:[true],encodedStep:6});
 assert.equal(stale.emitter,null);
 assert.equal(stale.refusal,'immersed-emitter-collection-not-current');
 // A refusal describes the step it was made in, in the fluid it was made for.
 assert.equal(vm.runInContext('state.simStepCount=9;currentParticleEmitterRefusal()',several.context),null,'a later step that made no refusal reports none');
 assert.equal(vm.runInContext('state.simStepCount=8;state.thermalFluidAllocationId=4;currentParticleEmitterRefusal()',several.context),null,'a rebuilt fluid does not inherit the refusal');
});

test('gas that was detached after the step is not offered at the draw',()=>{
 const source=readFileSync(new URL('../src/volume-core.js',import.meta.url),'utf8');
 assert.ok(source.includes('  function currentParticleEmitter(){'),'the volume checks its captured emitter again when it draws');
 // The step captured the emitter at step 7; the draw runs at step 8.
 const draw=before=>before+';state.simStepCount=8;currentParticleEmitter()';
 const kept=volumeEmitter(source,{then:draw('')});
 assert.equal(kept.drawn.resident,kept.texture,'gas that is still bound is offered');
 // A burning object removed between the step and the draw destroys its gas.
 assert.equal(volumeEmitter(source,{then:draw('gpuThermalConsumer=null')}).drawn,null,'surfaces alone, and their gas is gone');
 const burner=volumeEmitter(source,{burner:true,then:draw('gpuThermalConsumer=null')});
 assert.equal(burner.drawn.resident,null,'the burner still gives birth without the gas');
 assert.deepEqual(JSON.parse(JSON.stringify(burner.drawn.span)),[2,2,2]);
 const replaced=volumeEmitter(source,{burner:true,then:draw('gpuThermalConsumer={gasSource:{texture:{label:"a later gas texture"}}}')});
 assert.equal(replaced.drawn.resident,null,'a texture the consumer no longer owns is not bound');
 // Removing a colliding object, or changing the burners, replaces the other
 // textures the step captured. None of them may reach the draw, burner or not.
 assert.equal(volumeEmitter(source,{burner:true,then:draw('sceneSolidTexture={label:"solids after the object left"}')}).drawn,null,'replaced scene solids withdraw the emitter');
 assert.equal(volumeEmitter(source,{burner:true,then:draw('immersedCollectionTexture={label:"a rebuilt burner collection"}')}).drawn,null,'a replaced burner collection withdraws the emitter');
 assert.equal(volumeEmitter(source,{then:draw('sceneSolidTexture={label:"solids after the object left"}')}).drawn,null);
 assert.equal(volumeEmitter(source,{then:draw('state.thermalFluidAllocationId=4')}).drawn,null,'a rebuilt fluid has no emitter until its next step');
 assert.equal(volumeEmitter(source,{then:'currentParticleEmitter()'}).drawn,null,'the emitter belongs to the step just taken');
});

test('gas on a different grid from the carriers is refused',async()=>{
 await fixture(async({draw,tex})=>{
  const wrong=tex([4,2,2],'rg32float');
  try{
   await draw(0);
   await assert.rejects(draw(1,{resident:wrong}),/burning-surface gas/i);
  }finally{wrong.destroy();}
 });
});
