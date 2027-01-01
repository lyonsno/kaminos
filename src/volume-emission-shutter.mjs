// Two previous material observations. The generation is stored as bits, not a float ID.
const records=`
struct ExposureSample { pos:vec3<f32>, generation:u32, light:vec3<f32>, age:f32 }
struct ExposurePair { recent:ExposureSample, older:ExposureSample }
`;
export function createEmissionHistory(device,retire){
 let buffer=null,pipeline=null;
 return {
  prepare(encoder,active,slots,reset,advancing){
   if(buffer&&((!active&&(advancing||reset))||buffer.size!==slots*64)){retire([buffer]);buffer=null;}
   if(active&&!buffer)buffer=device.createBuffer({label:'camera shutter observations',size:slots*64,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});
   if(reset&&buffer)encoder.clearBuffer(buffer);
   return buffer;
  },
  capture(encoder,particles,generations,options,definitions,slots,profileWrites){
   if(!pipeline){
    const module=device.createShaderModule({code:definitions+records+`
@group(0) @binding(0) var<storage,read> particles:array<Particle>;
@group(0) @binding(1) var<storage,read> generations:array<u32>;
@group(0) @binding(2) var<storage,read_write> samples:array<ExposurePair>;
@group(0) @binding(3) var<uniform> u:Options;
@compute @workgroup_size(64) fn capture(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=arrayLength(&samples)){return;}
 let p=particles[i];
 samples[i].older=samples[i].recent;
 var neutral=u;neutral.gain.x=1.0;
 samples[i].recent=ExposureSample(p.anchor.xyz,generations[i],particleMaterialIntrinsic(p,neutral),p.anchor.w);
}`});
    pipeline=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'capture'}});
   }
   const pass=encoder.beginComputePass({label:'camera shutter history',...profileWrites('shutterHistory')});
   pass.setPipeline(pipeline);pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[particles,generations,buffer,options].map((b,binding)=>({binding,resource:{buffer:b}}))}));
   pass.dispatchWorkgroups(Math.ceil(slots/64));pass.end();
  },
  dispose(){if(buffer)retire([buffer]);buffer=null;}
 };
}
export const SPARK_PROFILE_WGSL=`
// Exact normalization for a uniform-width compact capsule. Taper and head
// bias below are an authored appearance, not a neutral shutter integral.
fn sparkFootprint(q:vec2<f32>,radius:f32,travel:f32)->f32{
 let r=q/radius;let edge=max(0.0,1.0-dot(r,r)/6.25);
 let support=2.5*radius;
 return edge*edge*edge/(travel*support*(32.0/35.0)+3.14159265359*support*support*.25);
}
`;
export const SHUTTER_DECL=records+SPARK_PROFILE_WGSL+`
@group(0) @binding(20) var<storage,read> history:array<ExposurePair>;
@group(0) @binding(21) var<uniform> shutter:array<vec4<f32>,3>;
fn shutterValidSample(sample:ExposureSample,generation:u32,age:f32)->bool{
 return generation>0u&&generation<0xffffffffu&&sample.generation==generation&&sample.age>0.0&&sample.age<age;
}
fn shutterHistoryPeak(pair:ExposurePair,generation:u32,age:f32)->vec3<f32>{
 var value=vec3<f32>(0);if(shutterValidSample(pair.recent,generation,age)){value=pair.recent.light;}
 if(shutterValidSample(pair.older,generation,age)){value=max(value,pair.older.light);}return value;
}
`;
export const SHUTTER_FIELDS=', @location(6) @interpolate(flat) sweep:vec2<f32>, @location(7) @interpolate(flat) oldLight:vec3<f32>, @location(8) @interpolate(flat) exposurePhase:vec2<f32>';
// Check both legs together, before projection. Reuse exactly the ordered,
// generation-valid samples that determine the geometry and the emitted RGB.
export const SHUTTER_SAMPLES=`
 var trailWeight=1.0;
 let cutoff=shutter[2].y;
 var pair=history[i];pair.recent.light*=u.gain.x;pair.older.light*=u.gain.x;
 let now=ExposureSample(p.anchor.xyz,displayKeys[i],particleMaterialIntrinsic(p,u),p.anchor.w);
 var a=now;var b=now;var c=now;
 if(shutterValidSample(pair.recent,now.generation,now.age)){
  b=pair.recent;c=b;
  if(shutterValidSample(pair.older,now.generation,b.age)){c=pair.older;}
 }
 let recent=b;let older=c;
 if(cutoff>0.0){
  let rgb=max(now.light,max(recent.light,older.light));
  let peak=max(rgb.r,max(rgb.g,rgb.b));
  if(peak<cutoff){out.clip=vec4<f32>(2,2,2,1);return out;}
  let width=shutter[2].z;
  if(width>0.0){trailWeight=smoothstep(0.0,1.0,(peak-cutoff)/width);}
 }
`;
// Work in the ellipse's unit coordinates. Bound only this segment, oriented
// along travel, and integrate translates of the original finite footprint.
export const SHUTTER_GEOMETRY=`
 let window=min(shutter[0].x,now.age-c.age);
 if((instance&1u)!=0u){a=b;b=c;}
 let t0=now.age-a.age;let span=min(max(window-t0,0.0),a.age-b.age);
 var share=1.0;
 if(window>1e-5){share=span/window;}
 if(share<=0.0||((instance&1u)!=0u&&window<=1e-5)){out.clip=vec4<f32>(2,2,2,1);return out;}
 let t=span/max(1e-5,a.age-b.age);let start=u.vp*vec4<f32>(a.pos,1);
 let finish=u.vp*vec4<f32>(mix(a.pos,b.pos,t),1);
 if(min(start.w,finish.w)<=.0001){out.clip=vec4<f32>(2,2,2,1);return out;}
 let perp=vec2<f32>(-axis.y,axis.x);
 let travel=(finish.xy/finish.w-start.xy/start.w)*u.raster.xy*.5;
 var sweep=vec2<f32>(dot(travel,axis)/max(major,.00001),dot(travel,perp)/max(minor,.00001));
 // Apply one scale to both legs, so the joint stays connected at the cap.
 var previousEnd=now.pos;var oldestEnd=now.pos;
 if(recent.age<now.age){
  previousEnd=mix(now.pos,recent.pos,clamp(window/max(now.age-recent.age,1e-5),0.0,1.0));
  oldestEnd=previousEnd;
  if(older.age<recent.age){
   oldestEnd=mix(previousEnd,older.pos,clamp((window-now.age+recent.age)/max(recent.age-older.age,1e-5),0.0,1.0));
  }
 }
 let jointClip=u.vp*vec4<f32>(previousEnd,1);let tailClip=u.vp*vec4<f32>(oldestEnd,1);
 let joint=(jointClip.xy/max(jointClip.w,.0001)-center.xy/center.w)*u.raster.xy*.5;
 let tail=select(vec2<f32>(0),(tailClip.xy/max(tailClip.w,.0001)-jointClip.xy/max(jointClip.w,.0001))*u.raster.xy*.5,min(tailClip.w,jointClip.w)>.0001);
 let total=length(vec2<f32>(dot(joint,axis)/max(major,1e-5),dot(joint,perp)/max(minor,1e-5)))+
           length(vec2<f32>(dot(tail,axis)/max(major,1e-5),dot(tail,perp)/max(minor,1e-5)));
 let fraction=min(1.0,shutter[0].z*5.0/max(total,1e-6));
 let origin=mix(center.xy/center.w,start.xy/start.w,fraction);
 sweep*=fraction;
 let len=length(sweep);var along=vec2<f32>(1,0);if(len>1e-5){along=sweep/len;}
 let across=vec2<f32>(-along.y,along.x);
 let extent=2.5*(abs(along.x)+abs(along.y));
 let coord=along*(xy.x/2.5*(extent+len*.5)+len*.5)+across*(xy.y/2.5*extent);
 let location=clamp(dot(coord,along)/max(len,1e-5),0.0,1.0);
 let legStart=mix(center,start,fraction);let legFinish=mix(center,finish,fraction);
 center=mix(legStart,legFinish,location);
 let pixelOffset=(axis*coord.x*major+perp*coord.y*minor);
 center=vec4<f32>((origin+pixelOffset*2.0/u.raster.xy)*center.w,center.zw);
 out.sweep=sweep;out.local=coord;
 out.exposurePhase=vec2<f32>(0,1);if(window>1e-5){out.exposurePhase=vec2<f32>(t0,span)/window;}
 if(all(a.light==vec3<f32>(0))&&all(b.light==vec3<f32>(0))){out.clip=vec4<f32>(2,2,2,1);return out;}
 let g=share*f32(members)*shutterGain*trailWeight;
 out.light=a.light*g;out.oldLight=mix(a.light,b.light,t)*g;
 out.tau=0;out.scatter=vec3<f32>(0);
`;
// Each quadrature point carries a fraction of the exposure, even at a bend.
export const SHUTTER_INTEGRATE=`
 var trailLight=vec3<f32>(0);
 if(shutter[1].x>.5){
   let travel=length(v.sweep);
   let t=clamp(dot(v.local,v.sweep)/max(dot(v.sweep,v.sweep),1e-8),0.0,1.0);
   let q=v.local-t*v.sweep;
   let phase=v.exposurePhase.x+t*v.exposurePhase.y;
   let radius=shutter[1].y*mix(1.0,shutter[2].x,phase);
   let weight=mix(sparkFootprint(q,radius,travel),sparkFootprint(q,1.0,travel),shutter[1].z);
   let exposure=mix(1.0,2.0*(1.0-phase),shutter[1].w);
   trailLight=exposure*mix(v.light,v.oldLight,t)*weight;
 }else{for(var j=0u;j<4u;j++){
  let t=(f32(j)+.5)*.25;let q=v.local-t*v.sweep;
  if(all(abs(q)<=vec2<f32>(2.5))){
   trailLight+=.25*mix(v.light,v.oldLight,t)*particleFootprint(q,u.kernelE.xyz,u.kernelT.w);
  }
 }}`;
