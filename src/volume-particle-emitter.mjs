import {IMMERSED_COLLECTION_WGSL,IMMERSED_SINGLE_SOURCE_WGSL} from './volume-immersed-source-collection-wgsl.mjs';

// The same per-cell source law as the simulator, including source pattern,
// puff, velocity-dependent supply, and the actual solid exclusion.
export const PARTICLE_EMITTER_WGSL=/* wgsl */`
struct EmitterBirth {
 immersed_source_a:vec4<f32>, immersed_source_b:vec4<f32>, immersed_source_c:vec4<f32>,
 immersed_source_d:vec4<f32>, immersed_source_e:vec4<f32>, immersed_source_f:vec4<f32>,
 lo:vec4<i32>, span:vec4<u32>, schedule:vec4<u32>, stepScale:vec4<f32>,
 surface:vec4<u32>, surfaceStep:vec4<f32>,
}
@group(0) @binding(9) var<uniform> emitter:EmitterBirth;
@group(0) @binding(10) var<storage,read_write> sourceCdf:array<f32>;
@group(0) @binding(11) var<storage,read_write> freeSlots:array<atomic<u32>>;
@group(0) @binding(12) var inflowCoverage:texture_2d<f32>;
@group(0) @binding(13) var inflowPerturbation:texture_2d<f32>;
@group(0) @binding(14) var sourceSolids:texture_3d<u32>;
// Gas that burning surfaces released into the fluid this step, on the Fine grid.
@group(0) @binding(18) var surfaceGas:texture_3d<f32>;
fn surfaceOpen(c:vec3<i32>)->bool{
 return any(textureDimensions(sourceSolids)!=textureDimensions(surfaceGas))||textureLoad(sourceSolids,c,0).x==0u;
}
// The share of a cell that gas replaces in one step: the fluid's own entry law.
// A solid cell takes none, as in the burner's measure below.
fn surfaceEntry(c:vec3<i32>)->f32{
 if(!surfaceOpen(c)){return 0.0;}
 return 1.0-exp(-max(0.0,textureLoad(surfaceGas,c,0).x)*emitter.surfaceStep.x);
}
fn surfaceCellState(c:vec3<i32>)->vec4<f32>{
 let dims=vec3<i32>(u.fine.xyz);let m=fine[4u*u32(c.x+dims.x*(c.y+dims.y*c.z))+1u];
 return vec4<f32>(m.z,m.y,m.x,textureLoad(reactants,c,0).x);
}
// The fluid keeps nothing in solid cells. A carrier born beside a surface
// takes its material from the open cells around it, never a blend with the wall.
fn surfaceBirthState(p:vec3<f32>,home:vec3<i32>)->vec4<f32>{
 let dims=vec3<i32>(u.fine.xyz);
 let cell=clamp((p+vec3<f32>(1))/source.flow.z-vec3<f32>(.5),vec3<f32>(0),vec3<f32>(dims)-1.001);let base=vec3<i32>(floor(cell));let f=fract(cell);
 var state=vec4<f32>(0);var open=0.0;
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),dims-1);
  if(surfaceOpen(c)){
   let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));
   state+=surfaceCellState(c)*w.x*w.y*w.z;open+=w.x*w.y*w.z;
  }
 }}}
 if(open<=0.0){return max(surfaceCellState(home),vec4<f32>(0));}
 return max(state/open,vec4<f32>(0));
}
// The supply measure continues past the burner's cells with one interval per
// row of the grid, so no bound on where a surface burns is needed: every row
// is summed here in parallel and the ordered scan only adds the row totals.
@compute @workgroup_size(64) fn measureSurfaceRows(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=emitter.surface.x){return;}
 let d=textureDimensions(surfaceGas);
 var row=0.0;
 for(var x=0u;x<d.x;x++){row+=surfaceEntry(vec3<i32>(i32(x),i32(id.x%d.y),i32(id.x/d.y)));}
 sourceCdf[emitter.span.w+id.x]=row;
}
${IMMERSED_SINGLE_SOURCE_WGSL.replaceAll('u.immersed_source_','emitter.immersed_source_').replaceAll('f32(GRID)','f32(emitter.schedule.z)')}
${IMMERSED_COLLECTION_WGSL.replace('@binding(33)','@binding(15)').replaceAll('u.immersed_source_','emitter.immersed_source_').replaceAll('f32(GRID)','f32(emitter.schedule.z)')}
fn emitterCell(i:u32)->vec3<i32>{
 let s=emitter.span.xyz;return emitter.lo.xyz+vec3<i32>(i32(i%s.x),i32(i/s.x%s.y),i32(i/(s.x*s.y)));
}
@compute @workgroup_size(1) fn measureEmitter(){
 // One small, ordered scan over the admitted source bounds, not the volume.
 // Interval width is actual local created volume in material-cell units.
 var total=0.0;
 for(var i=0u;i<emitter.span.w;i++){
  let c=emitterCell(i);
  if(textureDimensions(sourceSolids).x!=emitter.schedule.z||textureLoad(sourceSolids,c,0).x==0u){
   let entry=immersedContributions(vec3<f32>(c)+.5);
   total+=clamp(entry.supply*emitter.stepScale.x,0.0,1.0);
  }
  sourceCdf[i]=total;
 }
 for(var r=emitter.span.w;r<emitter.span.w+emitter.surface.x;r++){total+=sourceCdf[r];sourceCdf[r]=total;}
}
@compute @workgroup_size(64) fn findFreeEmitterSlots(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;
 if(i<arrayLength(&freeSlots)-1u&&particles[i].anchor.w<=0.0){
  let free=atomicAdd(&freeSlots[0],1u);atomicStore(&freeSlots[free+1u],i);
 }
}
fn emitterRandom(seed:u32)->f32{return f32(hash32(seed)>>8u)/16777216.0;}
// Check the measured supply, including mask and solid exclusion, before
// moving a sample into a different cell. Never discard or rescale its share.
fn admittedAt(position:vec3<f32>,pitch:f32)->bool{
 let cell=vec3<i32>(floor((position+1.0)/pitch))-emitter.lo.xyz;
 if(any(cell<vec3<i32>(0))||any(cell>=vec3<i32>(emitter.span.xyz))){return false;}
 let p=vec3<u32>(cell);
 let id=p.x+emitter.span.x*(p.y+emitter.span.y*p.z);
 if(id==0u){return sourceCdf[0u]>0;}
 return sourceCdf[id]>sourceCdf[id-1u];
}
struct NozzleExit {position:vec3<f32>,velocity:vec3<f32>}
// Virtual throat, evaluated once per birth. A straight axial streamline
// intersects a taper if it lies outside its exit aperture. Project the jet
// onto the local wall tangent without changing the admitted source measure.
fn nozzleExit(position:vec3<f32>,pitch:f32)->NozzleExit{
 let axis=emitter.immersed_source_b.xyz;
 let jet=axis*emitter.immersed_source_c.y*pitch;
 let lengthCells=emitter.stepScale.y;
 let roughness=emitter.stepScale.z;
 var exit=NozzleExit(position,jet);
 if(emitter.schedule.w==0u&&(lengthCells<=0||roughness<=0)){return exit;}
 let rel=(position+1.0)/pitch-emitter.immersed_source_a.yzw;
 let plane=rel-dot(rel,axis)*axis;
 let r=length(plane);
 if(r<=0){return exit;}
 let radius=emitter.immersed_source_b.w;
 let radial=plane/r;
 let tangent=cross(axis,radial);
 // The triple-angle identity gives the lip three fixed lobes, with maximum inset roughness * radius.
 // Its derivative tilts the normal in azimuth as well as toward the axis.
 let c=clamp(dot(radial,emitter.immersed_source_e.xyz),-1.0,1.0);
 let s=-dot(tangent,emitter.immersed_source_e.xyz);
 let inset=select(0.0,.5*roughness*radius*(1.0+c*(4.0*c*c-3.0)),lengthCells>0);
 let opening=radius-inset;
 if(r<=opening){return exit;}
 if(emitter.schedule.w!=0u){
  // Invert radial overshoot into the aperture. Projecting onto the
  // circumference would pile every stray sample on a visible ring.
  let placed=position+(opening*opening/r-r)*pitch*radial;
  if(admittedAt(placed,pitch)){exit.position=placed;}
 }
 if(inset<=0){return exit;}
 let travel=clamp((radius-r)/inset,0.0,1.0);
 let slope=-1.5*roughness*radius*s*(4.0*c*c-1.0);
 let normal=normalize(lengthCells*(radial+travel*slope/r*tangent)+inset*axis);
 exit.velocity=jet-max(0.0,dot(normal,jet))*normal;
 return exit;
}
@compute @workgroup_size(64) fn birthFromEmitter(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;let count=emitter.schedule.x;
 if(i>=count){return;}
 let intervals=emitter.span.w+emitter.surface.x;
 let total=sourceCdf[intervals-1u];
 if(total<=0.0){return;}
 let free=atomicLoad(&freeSlots[0]);
 if(i==0u){atomicStore(&pool.legacyBirths,count-min(count,free));}
 if(i>=free){return;}
 atomicAdd(&pool.frameBirths,1u);
 let seed=hash32(i+emitter.schedule.y*1664525u);
 // Stratify the supply CDF over the births actually placed. Dropped slots
 // still drop their share of volume rather than strengthening survivors.
 let at=min(total*(1.0-1e-7),total*(f32(i)+emitterRandom(seed))/f32(min(free,count)));
 var lo=0u;var hi=intervals-1u;
 while(lo<hi){let mid=lo+(hi-lo)/2u;if(sourceCdf[mid]>at){hi=mid;}else{lo=mid+1u;}}
 let pitch=2.0/f32(emitter.schedule.z);
 let jitter=vec3<f32>(emitterRandom(seed+1u),emitterRandom(seed+2u),emitterRandom(seed+3u));
 let fromSurface=lo>=emitter.span.w;
 var cell=vec3<i32>(0);
 if(fromSurface){
  // Walk the chosen row in the order it was summed. The last cell holding
  // gas takes any remainder that rounding leaves past the row's total.
  let d=textureDimensions(surfaceGas);let row=lo-emitter.span.w;
  var within=at;if(lo>0u){within-=sourceCdf[lo-1u];}
  cell=vec3<i32>(0,i32(row%d.y),i32(row/d.y));
  var sum=0.0;
  for(var x=0;x<i32(d.x);x++){
   let entry=surfaceEntry(vec3<i32>(x,cell.y,cell.z));
   if(entry>0.0){cell.x=x;sum+=entry;if(sum>within){break;}}
  }
 }else{cell=emitterCell(lo);}
 let position=(vec3<f32>(cell)+vec3<f32>(.05)+.9*jitter)*pitch-1.0;
 var material=vec4<f32>(0);
 if(fromSurface){material=surfaceBirthState(position,cell);}else{material=particleGridState(position);}
 let intrinsic=particleIntrinsic(material,0.0);
 // pitch² × thickness = physical share in Fine-local volume units.
 let thickness=total*pitch/f32(count);
 let slot=atomicLoad(&freeSlots[i+1u]);
 var exit=NozzleExit(position,vec3<f32>(0));
 // The throat and its jet belong to the burner. Gas leaving a surface
 // starts with the flow around it.
 if(!fromSurface&&(u.carryVelocity!=0u||emitter.schedule.w!=0u)){exit=nozzleExit(position,pitch);}
 particles[slot]=Particle(vec4<f32>(exit.position,1),vec4<f32>(0),vec4<f32>(intrinsic,material.x),
   vec4<f32>(0),vec4<f32>(pitch,0,1,thickness),material);
 if(u.carryVelocity!=0u){
  let grid=particleFineVelocity(exit.position);
  var slip=vec3<f32>(0);
  if(!fromSurface){slip=(exit.velocity-grid)*emitter.stepScale.w;}
  velocities[slot]=vec4<f32>(slip,0);
  velocities[u.size.z+slot]=vec4<f32>(grid,1);
 }
 recordParticleBirth(slot);
}
`;

// emitter.resident, when present, is the texture of gas that burning surfaces
// released into the fluid this step. surfaceStep is the fluid's time-step scale.
export function emitterBirthDispatch(device,settings,emitter,dims,step,delta,backtrace,surfaceStep=1){
 if(!emitter||!settings.birthsEnabled||!settings.emitterBirthsPerStep||delta<=0||emitter.sourceStep!==step-1)return null;
 const cells=emitter.span.reduce((a,b)=>a*b,1);
 const gas=emitter.resident??null;
 if(gas&&[gas.width,gas.height,gas.depthOrArrayLayers].some((n,axis)=>n!==dims[axis]))throw Error('Burning-surface gas must be on the same grid as the carriers');
 const rows=gas?dims[1]*dims[2]:0,intervals=cells+rows;
 if(!intervals)return null;
 const count=settings.emitterBirthsPerStep;
 if(!Number.isSafeInteger(intervals)||intervals>0xffffffff||intervals*4>Math.min(device.limits.maxBufferSize,device.limits.maxStorageBufferBindingSize))throw Error('Emitter support exceeds device storage capacity');
 if(Math.ceil(rows/64)>device.limits.maxComputeWorkgroupsPerDimension)throw Error('Burning-surface gas grid exceeds device compute dispatch capacity');
 const data=new ArrayBuffer(192),f=new Float32Array(data),u=new Uint32Array(data),i=new Int32Array(data);
 f.set(emitter.uniformValues);i.set(emitter.lo,24);u.set([...emitter.span,cells],28);
 u.set([count,step,dims[0],Number(!!settings.apertureBirth)],32);f.set([backtrace,settings.nozzleLength??0,settings.nozzleRoughness??0,settings.nozzleBlend??0],36);
 u.set([rows,0,0,0],40);f.set([surfaceStep,0,0,0],44);
 return {data,count,cells,rows,intervals,sourceStep:emitter.sourceStep};
}
