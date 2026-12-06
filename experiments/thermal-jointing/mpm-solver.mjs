import {thermalMpmSource} from './mpm-kernels.mjs';
export const PARTICLE_WORDS=44;
export const THERMAL_POINT_SPACING=.5;
function leanRotation(degrees){
 const angle=degrees*Math.PI/180;
 return [Math.fround(Math.cos(angle)),Math.fround(Math.sin(angle))];
}
function requireLeanSupport(c){
 if(c.initialLeanDegrees===0&&c.gridPhase===0)return;
 // Bound the rotated extreme particle centers. Each needs all three
 // quadratic stencil nodes per axis, including the nodes beyond the center.
 const [cosine,sine]=leanRotation(c.initialLeanDegrees);
 const stretch=1+c.prestrain;
 const center=3+c.particlesPerAxis*.25+c.gridPhase;
 const halfFace=c.particlesPerAxis*.25*stretch;
 const halfCenters=halfFace-.25*stretch;
 const depthHalfCenters=(c.depthPoints-1)*.25*stretch;
 const depthCenter=3+c.depthPoints*.25+c.gridPhase;
 const bottom=.25*stretch;
 const top=(c.heightPoints*.5-.25)*stretch;
 // Upright prestrain is centered in the slab. Leaning places the lowest face edge on the floor.
 const footY=sine===0?3-c.heightPoints*.25*c.prestrain:3+Math.abs(sine)*halfFace;
 const axes=[
  [center-cosine*halfCenters+Math.min(sine*bottom,sine*top),center+cosine*halfCenters+Math.max(sine*bottom,sine*top),c.gridSize],
  [footY-Math.abs(sine)*halfCenters+cosine*bottom,footY+Math.abs(sine)*halfCenters+cosine*top,c.gridHeight],
  ...(!c.planeStrain?[[depthCenter-depthHalfCenters,depthCenter+depthHalfCenters,c.gridDepth]]:[]),
 ];
 for(const [low,high,extent] of axes){
  if(Math.fround(low)<.5-c.gridPadding||Math.fround(high)>=extent-c.gridPadding-1.5){
   throw Error('Initial pose extends beyond grid support. Increase Grid padding or reduce the initial lean, prestrain or grid phase.');
  }
 }
}
export function thermalConfig(input={}) {
 const defaults={particlesPerAxis:16,thicknessPoints:0,transversePoints:0,planeStrain:false,fineLayers:0,windowCells:0,windowX:0,windowZ:0,periodicXZ:false,periodicPattern:false,gridPadding:0,boxWalls:true,floor:false,
  dt:.003,mu:20,bulk:50,contraction:.06,diffusivity:.6,cooling:5,coolingVariation:0,
  exposureScale:1,exposureOffsetX:0,exposureOffsetZ:0,gridPhase:0,
  frontSpeed:0,frontThickness:0,ambient:0,fixedBase:true,length:.6,toughness:.025,damageOnset:0,residual:.00001,variation:.1,
  gravity:0,damping:.05,friction:.4,floorFriction:0,separation:.65,phaseIterations:8,
  prestrain:0,initialLeanDegrees:0,starterDepth:0,preparedSplit:false,splitVelocity:.2,damage:true,separationEnabled:true};
 const c={...defaults,...input};
 for(const [key,value] of Object.entries(c)){
  if(!Object.hasOwn(defaults,key))throw Error('Unknown thermal option '+key);
  if(typeof defaults[key]==='boolean'){
   if(typeof value!=='boolean')throw Error('Boolean thermal option required: '+key);
  }else if(!Number.isFinite(value))throw Error('Finite thermal option required: '+key);
 }
 if(!Number.isSafeInteger(c.particlesPerAxis)||c.particlesPerAxis<4||!Number.isSafeInteger(c.phaseIterations)||c.phaseIterations<1)throw Error('Positive integral thermal resolution/iterations required');
 if(c.dt<=0||c.mu<=0||c.bulk<=0||c.length<=0||c.toughness<=0||c.prestrain<=-1||c.contraction<0||c.contraction>=1)throw Error('Invalid positive thermal material domain');
 for(const k of ['diffusivity','cooling','damageOnset','damping','friction','floorFriction','splitVelocity','starterDepth'])if(c[k]<0)throw Error('Nonnegative thermal option required: '+k);
 if(Math.abs(c.initialLeanDegrees)>90)throw Error('Initial lean must be within 90 degrees of upright');
 for(const k of ['ambient','residual','variation','separation','coolingVariation'])if(c[k]<0||c[k]>1)throw Error('Unit interval thermal option required: '+k);
 if(!(Math.fround(c.exposureScale)>0)||!Number.isFinite(Math.fround(c.exposureScale))
    ||![c.exposureOffsetX,c.exposureOffsetZ].every(value=>Number.isFinite(Math.fround(value))))throw Error('Cooling coordinates must be representable on the GPU with positive exposure scale');
 if(c.gridPhase<0||c.gridPhase>1||(c.planeStrain&&c.gridPhase!==0))throw Error('Grid phase requires a free 3D volume and a shift between zero and one cell');
 const front=[c.frontSpeed,c.frontThickness];
 const prescribed=front.every(value=>Math.fround(value)>0&&Number.isFinite(Math.fround(value)));
 if(!prescribed&&front.some(value=>value!==0))throw Error('A prescribed cooling front requires positive representable speed and thickness');
 if(!prescribed&&c.dt*(24*c.diffusivity+c.cooling*(1+c.coolingVariation))>.8)throw Error('Thermal explicit diffusion step is too large');
 if(c.dt*Math.sqrt(c.bulk+4*c.mu/3)>.35)throw Error('Thermal mechanical step exceeds initial elastic CFL');
 for(const key of ['thicknessPoints','transversePoints','gridPadding']){
  if(!Number.isSafeInteger(c[key])||c[key]<0)throw Error('Nonnegative integral thermal option required: '+key);
 }
 c.heightPoints=c.thicknessPoints||c.particlesPerAxis;
 c.depthPoints=c.transversePoints||(c.planeStrain?1:c.particlesPerAxis);
 if(c.planeStrain&&c.depthPoints!==1&&(c.depthPoints<6||c.depthPoints%2!==0)){
  throw Error('Plane strain requires one transverse point for the section or at least six transverse points in pairs for a periodic slab');
 }
 const gpuStarterDepth=Math.fround(c.starterDepth);
 if(c.starterDepth>0&&gpuStarterDepth<=0)throw Error('Starter cut depth is too small to represent on the GPU');
 if(gpuStarterDepth>=c.heightPoints*THERMAL_POINT_SPACING)throw Error('Starter cut must end above the base');
 if(!Number.isSafeInteger(c.fineLayers)||c.fineLayers<0||c.fineLayers>c.heightPoints)throw Error('Fine layer depth must fit the slab thickness');
 if(c.fineLayers||c.periodicXZ){
  if(c.planeStrain||c.boxWalls||c.initialLeanDegrees||c.prestrain)throw Error('Layered or horizontally periodic slabs require an upright free-sided 3D reference');
  const multiple=c.periodicXZ&&c.fineLayers?4:2;
  if(c.particlesPerAxis%multiple||c.depthPoints%multiple)throw Error('Horizontal point counts must be multiples of '+multiple+' for this layout');
 }
 for(const key of ['windowCells','windowX','windowZ']){
  if(!Number.isSafeInteger(c[key])||c[key]<0)throw Error('Refinement window coordinates require nonnegative integers');
 }
 if(c.windowCells){
  if(!c.periodicXZ||c.windowX+c.windowCells>c.particlesPerAxis/2||c.windowZ+c.windowCells>c.depthPoints/2)
   throw Error('Refinement window must fit inside the periodic slab');
  if(!prescribed&&c.dt*(72*c.diffusivity+c.cooling*(1+c.coolingVariation))>.8)throw Error('Refined thermal explicit diffusion step is too large');
  if(c.dt*Math.sqrt(c.bulk+4*c.mu/3)>.175)throw Error('Refined thermal mechanical step exceeds initial elastic CFL');
 }
 const bulk=c.fineLayers?c.heightPoints-c.fineLayers:0;
 c.count=(c.particlesPerAxis+2*c.windowCells)*(c.depthPoints+2*c.windowCells)*(c.heightPoints-bulk)+c.particlesPerAxis*c.depthPoints*bulk/4;
 const gridExtent=points=>Math.ceil(points*.5*(1+c.prestrain))+8+2*c.gridPadding;
 c.gridSize=gridExtent(c.particlesPerAxis);
 c.gridHeight=gridExtent(c.heightPoints);
 c.gridDepth=c.planeStrain?Math.max(1,c.depthPoints/2):gridExtent(c.depthPoints);
 if(c.periodicXZ){c.gridSize=c.particlesPerAxis/2;c.gridDepth=c.depthPoints/2;}
 c.binNodes=c.gridSize*c.gridHeight*c.gridDepth;
 // Each horizontal spline row is a single set of shared degrees of freedom.
 // Lower rows have twice the pitch. Vertical support crosses the interface.
 c.coarseRows=bulk?c.gridPadding+3+Math.ceil(bulk/2):0;
 c.coarseWidth=c.periodicXZ?c.gridSize/2:Math.ceil(c.gridSize/2)+3;
 c.coarseDepth=c.periodicXZ?c.gridDepth/2:Math.ceil(c.gridDepth/2)+3;
 c.gridNodes=c.coarseRows*c.coarseWidth*c.coarseDepth+(c.gridHeight-c.coarseRows)*(c.gridSize+c.windowCells)*(c.gridDepth+c.windowCells);
 if(!c.periodicXZ)requireLeanSupport(c);
 return c;
}
export function thermalOptions(config) {
 const {heightPoints,depthPoints,count,gridSize,gridHeight,gridDepth,gridNodes,binNodes,coarseRows,coarseWidth,coarseDepth,...options}=config;
 return options;
}
export function sameThermalAllocation(a,b) {
 return ['particlesPerAxis','heightPoints','depthPoints','planeStrain','gridPadding','gridSize','gridHeight','gridDepth','fineLayers','periodicXZ','windowCells','windowX','windowZ'].every(key=>a[key]===b[key]);
}
export function validateThermalAllocation(device,config) {
 const capacity=Math.min(device.limits.maxBufferSize,device.limits.maxStorageBufferBindingSize);
 const largestBinding=Math.max(config.count*PARTICLE_WORDS*4,config.gridNodes*2*64);
 if(largestBinding>capacity)throw Error('Thermal material or grid exceeds device storage limits');
 const largestDispatch=Math.ceil(Math.max(config.count,config.gridNodes*2)/128);
 if(largestDispatch>device.limits.maxComputeWorkgroupsPerDimension)throw Error('Thermal dispatch exceeds hardware workgroup dimension');
}
const DIAGNOSTIC_BYTES=15*4;
const WALL_FACES=['xLow','xHigh','yLow','yHigh','zLow','zHigh'];
function uniforms(c) {
 const bytes=new ArrayBuffer(240),u=new Uint32Array(bytes),f=new Float32Array(bytes);
 u.set([c.gridSize,c.particlesPerAxis,c.count,c.heightPoints]);
 f.set([c.dt,c.mu,c.bulk,c.contraction],4);
 f.set([c.diffusivity,c.cooling,c.ambient,c.fixedBase?1:0],8);
 f.set([c.length,c.toughness,c.residual,c.variation],12);
 f.set([c.gravity,c.damping,c.friction,c.separationEnabled?c.separation:2],16);
 f.set([c.prestrain,c.preparedSplit?1:0,c.splitVelocity,c.damage?1:0],20);
 u.set([c.gridHeight,c.gridPadding,Number(c.boxWalls),Number(c.floor)],24);
 f.set([...leanRotation(c.initialLeanDegrees),c.floorFriction,c.coolingVariation],28);
 f.set([c.damageOnset,c.starterDepth],32);
 f.set([c.frontSpeed,c.frontThickness],36);
 u.set([c.gridDepth,c.depthPoints,Number(c.planeStrain)],40);
 f.set([c.exposureScale,c.exposureOffsetX,c.exposureOffsetZ,c.gridPhase],44);
 u.set([c.fineLayers,c.coarseRows,c.coarseWidth,c.coarseDepth],48);
 u.set([Number(c.periodicXZ),Number(c.periodicPattern||c.periodicXZ),c.gridNodes],52);
 u.set([c.windowX,c.windowZ,c.windowCells],56);
 return bytes;
}

export async function createThermalMpm({device,options={},particleBuffer=null,bake=false}) {
 let config=thermalConfig(options),step=0,disposed=false,completed={step:0,time:0},fault=null;
 validateThermalAllocation(device,config);
 const owned=[],U=GPUBufferUsage,N=config.gridNodes*2;
 const make=(size,usage,label)=>{if(size>device.limits.maxBufferSize||((usage&U.STORAGE)&&size>device.limits.maxStorageBufferBindingSize))throw Error('Thermal state exceeds device buffer limits: '+label);const b=device.createBuffer({size,usage,label});owned.push(b);return b;};
 const storage=(size,label)=>make(size,U.STORAGE|U.COPY_SRC|U.COPY_DST,label);
 const particles=particleBuffer??storage(config.count*PARTICLE_WORDS*4,'Persistent thermal material points');
 if(particles.size!==config.count*PARTICLE_WORDS*4)throw Error('Thermal particle buffer size differs from effective resolution');
 const params=make(240,U.UNIFORM|U.COPY_DST,'Thermal material parameters');
 const resources={0:particles,1:storage(N*64,'Transfer atomics'),2:storage(N*64,'Two motion fields'),
  3:params,4:storage(config.gridNodes*8,'Damage gradient orientation'),5:storage(N*16,'Phase PCG'),
  6:storage(N*4,'Phase stiffness atomics'),7:storage(config.count*16,'Phase gradient'),
  8:storage(Math.ceil(N/128)*16,'Phase reduction'),9:storage(32,'Phase and material clocks'),10:storage(config.count*4,'Persistent material heat increments'),
  11:storage((config.binNodes+1)*4,'Particle bin heads and damage presence'),12:storage(config.count*4,'Particle bin links'),
  13:storage(DIAGNOSTIC_BYTES,'Material faults, steps and boundary counters')};
 device.queue.writeBuffer(params,0,uniforms(config));
 const defectCount=Math.ceil(Math.max(N,config.count)/128);
 if(bake){
  resources[14]=storage(config.count*8,'Accepted damage and tensile history');
  resources[15]=storage(defectCount*16,'Frozen load equilibrium defect');
 }
 const module=device.createShaderModule({code:thermalMpmSource(bake),label:'Thermal phase-field MPM'});
 const errors=(await module.getCompilationInfo()).messages.filter(m=>m.type==='error');
 if(errors.length){for(const b of owned)b.destroy();throw Error(errors.map(m=>m.lineNum+': '+m.message).join('; '));}
 const specs={
 initialize:[0,3,13],updateStrength:[0,3],binParticles:[0,3,11,12,13],damageGradients:[0,3,4,11,12,13],gradientSeeds:[0,3,4,13],
 deposit:[0,1,3,4,13],reconcile:[1,2,3,13],heatStep:[0,3,9,10,13],
 phaseSeed:[2,5],matrixGather:[0,2,3,4,5,7,13],matrixScatter:[0,2,3,4,6,7,13],
 phaseStart:[2,5,6],dotPA:[2,5,6,8],reducePA:[8,9],
 phaseUpdate:[2,5,8,9],reduceR:[8,9],phaseDirection:[2,5,9],
 gather:[0,2,3,4,5,10,13],finishStep:[3,9,13]};
 if(bake){
  specs.deposit.push(14);specs.gather.push(14);
  specs.beginLoad=[0,3,14];specs.acceptLoad=[0,3,13,14];specs.commitHeat=[0,3,10,13];
  specs.bakeDefect=[2,3,10,15];
 }
 const kernels={};
 try{
 for(const [name,bindings] of Object.entries(specs)){
  const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:name,constants:{windowed:Number(config.windowCells>0)}},label:'Thermal '+name});
  const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:bindings.map(binding=>({binding,resource:{buffer:resources[binding]}}))});
  kernels[name]={pipeline,group};
 }
 }catch(error){for(const b of owned)b.destroy();throw error;}
 // Keep consecutive dispatches together. Buffer clears end the current pass.
 function commands() {
  const encoder = device.createCommandEncoder();
  let pass;
  function endPass() {
   if (!pass) return;
   pass.end();
   pass = null;
  }
  return {
   dispatch(name, count) {
    const groups = Math.ceil(count / 128);
    if (groups > device.limits.maxComputeWorkgroupsPerDimension) {
     throw Error('Thermal dispatch exceeds hardware workgroup dimension');
    }
    pass ??= encoder.beginComputePass({label: 'Thermal ' + name});
    const {pipeline, group} = kernels[name];
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(groups);
   },
   clearBuffer(...args) {
    endPass();
    encoder.clearBuffer(...args);
   },
   finish() {
    endPass();
    return encoder.finish();
   },
  };
 }
 function matrix(e) {
  e.clearBuffer(resources[6]);
  e.dispatch('matrixGather', config.count);
  e.dispatch('matrixScatter', config.count);
 }
 function solveFields(e,evolveHeat){
    e.clearBuffer(resources[1]);e.clearBuffer(resources[4]);e.clearBuffer(resources[11]);e.clearBuffer(resources[13],16,4);
    e.dispatch('binParticles',config.count);e.dispatch('damageGradients',config.count);e.dispatch('gradientSeeds',config.count);
    e.dispatch('deposit',config.count);e.dispatch('reconcile',config.gridNodes);if(evolveHeat)e.dispatch('heatStep',config.count);
    e.dispatch('phaseSeed',N);
    if(config.damage){
     matrix(e);e.dispatch('phaseStart',N);
     for(let k=0;k<config.phaseIterations;k++){
      matrix(e);e.dispatch('dotPA',N);e.dispatch('reducePA',128);e.dispatch('phaseUpdate',N);
      e.dispatch('reduceR',128);e.dispatch('phaseDirection',N);
     }
    }
 }
 function ensure(){if(disposed)throw Error('Thermal solver disposed');if(fault)throw Error(fault);}
 const reset=(patch)=>{
  if(disposed)throw Error('Thermal solver disposed');
  if(patch){
   const next=thermalConfig({...thermalOptions(config),...patch});
   if(!sameThermalAllocation(next,config))throw Error('Resolution/reference extent change requires a new thermal solver');
   config=next;device.queue.writeBuffer(params,0,uniforms(config));
  }
  const e=commands();
  e.clearBuffer(resources[9]);e.clearBuffer(resources[13]);e.dispatch('initialize',config.count);device.queue.submit([e.finish()]);step=0;completed={step:0,time:0};fault=null;
 };
 const read=()=>({route:'thermal-reference-heat-phase-field-mpm.webgpu.v1',
  mechanicalRoute:config.windowCells?'mpm-periodic-window':config.planeStrain?(config.depthPoints===1?'mpm-plane-strain-section':'mpm-plane-strain-periodic-slab'):config.fineLayers?'mpm-layered-volume':'mpm-volume',
  refinedLateralParticleSpacing:config.windowCells?.25:null,refinedLateralGridSpacing:config.windowCells?.5:null,
  tileableForcing:Boolean(config.periodicXZ||config.periodicPattern),
  horizontalBoundary:config.periodicXZ?'periodic-fixed-period':'finite',fineLayers:config.fineLayers,bulkLateralParticleSpacing:config.coarseRows?1:.5,bulkLateralGridSpacing:config.coarseRows?2:1,
  count:config.count,thermalRoute:config.frontSpeed>0?'reference-material-prescribed-front':'reference-material-six-neighbor-diffusion',materialPointSpacing:THERMAL_POINT_SPACING,mechanicalGridSpacing:1,blockWidth:config.particlesPerAxis*THERMAL_POINT_SPACING,blockHeight:config.heightPoints*THERMAL_POINT_SPACING,blockDepth:config.depthPoints*THERMAL_POINT_SPACING,submittedSteps:step,completedSteps:completed.step,time:completed.time,fault,config:{...config}});
 async function readBuffers(entries){
  const e=device.createCommandEncoder();const staging=entries.map(([buffer,bytes])=>{const b=device.createBuffer({size:bytes,usage:U.COPY_DST|U.MAP_READ});e.copyBufferToBuffer(buffer,0,b,0,bytes);return b;});
  try{device.queue.submit([e.finish()]);await Promise.all(staging.map(b=>b.mapAsync(GPUMapMode.READ)));return staging.map(b=>b.getMappedRange().slice(0));}
  finally{for(const b of staging)b.destroy();}
 }
 async function status(){
  const [raw,clock]=await readBuffers([[resources[13],DIAGNOSTIC_BYTES],[resources[9],32]]),d=new Uint32Array(raw);
  completed={step:d[6],time:new Float32Array(clock)[4]};
  if(d[0]||d[1]||d[2])fault='Material solve paused: '+JSON.stringify({invalidDeformation:d[0],escapedSupport:d[1],nonfiniteOrAtomicRange:d[2],arithmetic:{nonfiniteValues:d[3],fixedPointRange:d[5],floatOverflow:d[7],other:d[2]-d[3]-d[5]-d[7]}});
  const wallStops=Object.fromEntries(WALL_FACES.map((face,index)=>[face,d[8+index]]));
  return {...read(),arithmetic:{nonfiniteValues:d[3],fixedPointRange:d[5],floatOverflow:d[7],other:d[2]-d[3]-d[5]-d[7]},splitNodes:d[4],phasePreconditionedResidual:new Float32Array(clock)[2],diagnostics:Array.from(d.slice(0,8)),wallStops,floorStops:d[14]};
 }
 function restore(snapshot){
  if(disposed)throw Error('Thermal solver disposed');
  const {state,particles:data}=snapshot;
  if(state?.fault||state?.route!==read().route||!state.config||
     !Object.keys(thermalOptions(config)).every(k=>state.config[k]===config[k])||
     !(data instanceof Float32Array)||data.byteLength!==particles.size||
     !Number.isSafeInteger(state.completedSteps)||state.completedSteps<0||state.completedSteps>0xffffffff||
     !Number.isFinite(state.time)||state.time<0)throw Error('Incompatible thermal material checkpoint');
  device.queue.writeBuffer(particles,0,data);
  const clock=new Float32Array(8);clock[4]=state.time;
  const diagnostics=new Uint32Array(15);diagnostics.set(state.diagnostics??[],0);
  diagnostics[6]=state.completedSteps;
  for(const [i,face] of WALL_FACES.entries())diagnostics[8+i]=state.wallStops?.[face]??0;
  diagnostics[14]=state.floorStops??0;
  device.queue.writeBuffer(resources[9],0,clock);device.queue.writeBuffer(resources[13],0,diagnostics);
  device.queue.writeBuffer(params,0,uniforms(config));
  completed={step:state.completedSteps,time:state.time};step=completed.step;fault=null;
 }
 function relaxationParams(dt,damping,mode,phaseMix=1){
  if(!(dt>0&&Number.isFinite(dt)&&damping>=0&&Number.isFinite(damping)))throw Error('Invalid relaxation step');
  const value=uniforms({...config,dt,damping});new Float32Array(value).set([mode,phaseMix],34);
  device.queue.writeBuffer(params,0,value);
 }
 function positiveSteps(n){if(!Number.isSafeInteger(n)||n<1)throw Error('Positive integral step count required');}
 const relaxation=bake?{
  begin(){ensure();const e=commands();e.dispatch('beginLoad',config.count);device.queue.submit([e.finish()]);},
  accept(){ensure();const e=commands();e.dispatch('acceptLoad',config.count);device.queue.submit([e.finish()]);},
  heat(steps){
   ensure();positiveSteps(steps);device.queue.writeBuffer(params,0,uniforms(config));const e=commands();
   for(let s=0;s<steps;s++){e.dispatch('heatStep',config.count);e.dispatch('commitHeat',config.count);e.dispatch('finishStep',1);}
   device.queue.submit([e.finish()]);step+=steps;
  },
  relax(steps,dt,damping,phaseMix=1){
   ensure();positiveSteps(steps);if(!(phaseMix>0&&phaseMix<=1))throw Error('Phase relaxation must be in (0,1]');
   relaxationParams(dt,damping,1,phaseMix);const e=commands();
   for(let s=0;s<steps;s++){solveFields(e,false);e.dispatch('gather',config.count);}
   device.queue.submit([e.finish()]);device.queue.writeBuffer(params,0,uniforms(config));
  },
  async probe(){
   // Unit impulse duration encodes the force directly into the fixed-point grid.
   // The probe never integrates positions, strain, temperature or the physical clock.
   ensure();relaxationParams(1,0,2);const e=commands();solveFields(e,false);
   e.dispatch('gather',config.count);e.dispatch('bakeDefect',Math.max(config.count,N));
   device.queue.submit([e.finish()]);device.queue.writeBuffer(params,0,uniforms(config));
   const [raw,flags]=await readBuffers([[resources[15],defectCount*16],[resources[13],DIAGNOSTIC_BYTES]]);
   const d=new Uint32Array(flags);if(d[0]||d[1]||d[2])throw Error('Frozen load material fault '+Array.from(d.slice(0,3)));
   let force=0,mass=0,damageMax=0;const parts=new Float32Array(raw);
   for(let i=0;i<parts.length;i+=4){force+=parts[i];mass+=parts[i+1];damageMax=Math.max(damageMax,parts[i+2]);}
   const forceRms=Math.sqrt(force/mass);
   if(!Number.isFinite(forceRms)||!Number.isFinite(damageMax))throw Error('Nonfinite equilibrium defect');
   return {forceRms,damageMax};
  }
 }:null;
 reset();
 return {particles,restore,bake:relaxation,get config(){return {...config};},
  setOptions(patch){ensure();const c=thermalConfig({...thermalOptions(config),...patch});if(!sameThermalAllocation(c,config))throw Error('Resolution/reference extent change requires a new thermal solver');for(const key of ['prestrain','initialLeanDegrees','starterDepth','preparedSplit','splitVelocity','gridPhase'])if(c[key]!==config[key])throw Error('Initialization option '+key+' requires a reset or new thermal solver');
   const strengthChanged=c.variation!==config.variation||c.periodicPattern!==config.periodicPattern;config=c;device.queue.writeBuffer(params,0,uniforms(config));
   if(strengthChanged){const e=commands();e.dispatch('updateStrength',config.count);device.queue.submit([e.finish()]);}return read();},
  advance(steps=1){
   ensure();if(!Number.isSafeInteger(steps)||steps<1)throw Error('Positive integral step count required');
   const e=commands();
   for(let s=0;s<steps;s++){
    solveFields(e,true);
    e.dispatch('gather',config.count);e.dispatch('finishStep',1);
   }
   device.queue.submit([e.finish()]);step+=steps;return read();
  },
  reset,read,status,
  async snapshot(){const state=await status();const [raw]=await readBuffers([[particles,particles.size]]);return {state,particles:new Float32Array(raw)};},
  dispose(){if(disposed)return;disposed=true;for(const b of owned)b.destroy();}
 };
}
