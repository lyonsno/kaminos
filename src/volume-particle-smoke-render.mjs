import {DISTRIBUTED_SMOKE_WGSL} from './scene-smoke-reconstruction.mjs';
import {PARTICLE_DEPTH_RENDER_WGSL} from './volume-particle-depth.mjs';

const MARCH=`
struct SliceParams {size:vec4<u32>}
struct SmokeParams {dims:vec4<u32>,extent:vec4<f32>,time:vec4<f32>,threshold:vec4<f32>,glow:vec4<f32>}
@group(0) @binding(0) var<storage,read> smokeCells:array<vec4<f32>>;
@group(0) @binding(1) var<uniform> u:Options;
@group(0) @binding(2) var<uniform> slices:SliceParams;
@group(0) @binding(3) var<storage,read> bounds:array<u32>;
@group(0) @binding(4) var opticalSlices:texture_storage_2d<rgba16float,write>;
@group(0) @binding(5) var solidDepth:SCENE_DEPTH_TYPE;
@group(0) @binding(6) var<uniform> smoke:SmokeParams;
LAMP_SMOKE_DECLARATION
fn smokeCoefficient(p:vec3<f32>)->f32{
 let q=(p+vec3<f32>(1))/smoke.extent.xyz*vec3<f32>(smoke.dims.xyz)-.5;let base=vec3<i32>(floor(q));let f=fract(q);var density=0.0;
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),vec3<i32>(smoke.dims.xyz)-1);let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));
  density+=smokeCells[u32(c.x)+smoke.dims.x*(u32(c.y)+smoke.dims.y*u32(c.z))].x*w.x*w.y*w.z;
 }}}
 return max(0.0,density)*u.material.x*u.material.y*u.material.w;
}
@compute @workgroup_size(8,8) fn march(@builtin(global_invocation_id) id:vec3<u32>){
 if(any(id.xy>=slices.size.xy)){return;}
 let uv=(vec2<f32>(id.xy)+.5)/vec2<f32>(slices.size.xy);let ndc=uv*vec2<f32>(2,-2)+vec2<f32>(-1,1);
 let a=u.inverse*vec4<f32>(ndc,select(-1.0,0.0,u.gain.w>.5),1);let b=u.inverse*vec4<f32>(ndc,1,1);let ro=a.xyz/a.w;let rd=normalize(b.xyz/b.w-ro);
 var begin=0.0;var end=1e30;
 for(var axis=0u;axis<3u;axis++){
  if(abs(rd[axis])<1e-12){if(ro[axis]<-1.0||ro[axis]>smoke.extent[axis]-1.0){end=-1.0;}}
  else{let low=(-1.0-ro[axis])/rd[axis];let high=(smoke.extent[axis]-1.0-ro[axis])/rd[axis];begin=max(begin,min(low,high));end=min(end,max(low,high));}
 }
 let pixel=clamp(vec2<i32>(uv*vec2<f32>(textureDimensions(solidDepth))),vec2<i32>(0),vec2<i32>(textureDimensions(solidDepth))-1);
 var solid=textureLoad(solidDepth,pixel,0);SCENE_DEPTH_REDUCE
 if(solid<1.0){let p=u.inverse*vec4<f32>(ndc,select(solid*2.0-1.0,solid,u.gain.w>.5),1);end=min(end,dot(p.xyz/p.w-ro,rd));}
 end=max(begin,end);
 let origin=(u.vp*vec4<f32>(ro,1)).w;let slope=(u.vp*vec4<f32>(rd,0)).w;
 var lo=bitcast<f32>(bounds[0]);var high=bitcast<f32>(bounds[1]);if(high<=lo){lo=origin-.5;high=origin+.5;}let pitch=smoke.extent.xyz/vec3<f32>(smoke.dims.xyz);
 var cursor=begin;
 for(var layer=0u;layer<slices.size.w;layer++){
  let depth=mix(lo,high,f32(layer+1u)/f32(slices.size.w));
  var stop=select(begin,end,depth>=origin);if(abs(slope)>1e-12){stop=clamp((depth-origin)/slope,begin,end);}
  var integral=vec4<f32>(0);
  while(cursor<stop){
   let p=ro+rd*cursor;let q=(p+vec3<f32>(1))/pitch;
   let base=floor(q);let c=clamp(vec3<i32>(base)-select(vec3<i32>(0),vec3<i32>(1),(rd<vec3<f32>(0))&(q==base)),vec3<i32>(0),vec3<i32>(smoke.dims.xyz)-1);
   var crossing=vec3<f32>(1e30);
   for(var axis=0u;axis<3u;axis++){if(abs(rd[axis])>1e-12){let face=-1.0+(f32(c[axis])+select(0.0,1.0,rd[axis]>0.0))*pitch[axis];crossing[axis]=(face-ro[axis])/rd[axis];}}
   let edge=min(stop,min(crossing.x,min(crossing.y,crossing.z)));
   // Floating-point face rounding can leave the previous cell at the cursor.
   // The next representable coordinate advances topology, not an iteration cap.
   if(edge<=cursor){cursor=bitcast<f32>(bitcast<u32>(cursor)+1u);continue;}
   let center=ro+rd*((cursor+edge)*.5);let sigma=smokeCoefficient(center);let ds=edge-cursor;
   LAMP_SMOKE_ACCUMULATE
   cursor=edge;
  }
  let at=id.xy+vec2<u32>(layer%slices.size.z,layer/slices.size.z)*slices.size.xy;
  textureStore(opticalSlices,vec2<i32>(at),min(integral,vec4<f32>(65504.0)));
 }
}
`;
const COVER=`
@vertex fn cover(@builtin(vertex_index) vertex:u32)->@builtin(position) vec4<f32>{
 let p=array<vec2<f32>,3>(vec2<f32>(-1,-1),vec2<f32>(3,-1),vec2<f32>(-1,3));return vec4<f32>(p[vertex],0,1);
}`;
const BOUNDS=`
struct SmokeParams {dims:vec4<u32>,extent:vec4<f32>,time:vec4<f32>,threshold:vec4<f32>,glow:vec4<f32>}
@group(0) @binding(0) var<storage,read> cells:array<vec4<f32>>;
@group(0) @binding(1) var<uniform> u:Options;
@group(0) @binding(2) var<storage,read_write> bounds:array<atomic<u32>>;
@group(0) @binding(3) var<uniform> smoke:SmokeParams;
@compute @workgroup_size(64) fn occupied(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if(i>=smoke.dims.w||cells[i].x<=0.0){return;}
 let c=vec3<u32>(i%smoke.dims.x,i/smoke.dims.x%smoke.dims.y,i/(smoke.dims.x*smoke.dims.y));
 let pitch=smoke.extent.xyz/vec3<f32>(smoke.dims.xyz);let center=-vec3<f32>(1)+(vec3<f32>(c)+.5)*pitch;
 var low=3.402823e38;var high=-3.402823e38;
 for(var z=0u;z<2u;z++){for(var y=0u;y<2u;y++){for(var x=0u;x<2u;x++){
  let sign=vec3<f32>(f32(x),f32(y),f32(z))*2.0-1.0;
  // Trilinear reconstruction extends one cell pitch from each sample center.
  let p=clamp(center+sign*pitch,vec3<f32>(-1),smoke.extent.xyz-vec3<f32>(1));let depth=(u.vp*vec4<f32>(p,1)).w;low=min(low,depth);high=max(high,depth);
 }}}
 if(high>0.0){atomicMin(&bounds[0],bitcast<u32>(max(1e-5,low)));atomicMax(&bounds[1],bitcast<u32>(high));}
}`;
export function createSmokeRenderer(device,optionsWgsl){
 let atlas=null,key=null;const pipelines=new Map();const retired=[];
 const release=()=>{if(atlas)retired.push(atlas);atlas=null;key=null;const old=retired.splice(0);if(old.length)queueMicrotask(()=>device.queue.onSubmittedWorkDone().catch(()=>{}).then(()=>old.forEach(t=>t.destroy())));};
 const group=(pipeline,entries,index=0)=>device.createBindGroup({layout:pipeline.getBindGroupLayout(index),entries});
 const buffer=(binding,value)=>({binding,resource:{buffer:value}});
 const additive={color:{srcFactor:'one',dstFactor:'one',operation:'add'},alpha:{srcFactor:'one',dstFactor:'one',operation:'add'}};
 return {
  includeBounds(encoder,{state,options,depthField,profileWrites=()=>({})}){
   let pipeline=pipelines.get('bounds');if(!pipeline){pipeline=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code:optionsWgsl+BOUNDS}),entryPoint:'occupied'}});pipelines.set('bounds',pipeline);}
   const bounds=depthField.entries()[1].resource.buffer;
   const pass=encoder.beginComputePass({label:'occupied persistent smoke depth range',...profileWrites('smokeBounds')});pass.setPipeline(pipeline);pass.setBindGroup(0,group(pipeline,[buffer(0,state.buffer),buffer(1,options),buffer(2,bounds),buffer(3,state.params)]));pass.dispatchWorkgroups(Math.ceil(state.count/64));pass.end();
  },
  prepare(encoder,{state,options,depthField,layout,depth,incident,lampSmoke=null,profileWrites=()=>({})}){
   const next=[layout.atlasWidth,layout.atlasHeight].join(':');if(key!==next){release();atlas=device.createTexture({label:'persistent smoke ray intervals',size:[layout.atlasWidth,layout.atlasHeight],format:'rgba16float',usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.TEXTURE_BINDING});key=next;}
   const ms=depth.sampleCount>1,useLamp=!!lampSmoke,lit=!!incident&&!useLamp,variant=`march:${ms}:${lit}:${useLamp}`;let pipeline=pipelines.get(variant);
   if(!pipeline){
    const lampDecl=useLamp?`@group(0) @binding(7) var<storage,read> lampSmokeCells:array<vec4<f32>>;
fn lampSmokeEmissionAndScatter(p:vec3<f32>)->vec3<f32>{
 let q=(p+vec3<f32>(1))/smoke.extent.xyz*vec3<f32>(smoke.dims.xyz)-.5;let base=vec3<i32>(floor(q));let f=fract(q);var src=vec3<f32>(0);
 for(var z=0;z<2;z++){for(var y=0;y<2;y++){for(var x=0;x<2;x++){
  let c=clamp(base+vec3<i32>(x,y,z),vec3<i32>(0),vec3<i32>(smoke.dims.xyz)-1);let w=select(vec3<f32>(1)-f,f,vec3<bool>(x==1,y==1,z==1));
  src+=lampSmokeCells[u32(c.x)+smoke.dims.x*(u32(c.y)+smoke.dims.y*u32(c.z))].xyz*w.x*w.y*w.z;
 }}}
 return max(vec3<f32>(0),src);
}`:'';
    const lampAccum=useLamp?'integral+=vec4<f32>(lampSmokeEmissionAndScatter(center)*ds,sigma*u.gain.y*ds);':'integral+=vec4<f32>(distributedMeanIncident(center)*sigma*u.material.z*u.lighting.x*u.lighting.z*ds,sigma*u.gain.y*ds);';
    const code=optionsWgsl+(lit?DISTRIBUTED_SMOKE_WGSL:'fn distributedMeanIncident(p:vec3<f32>)->vec3<f32>{return vec3<f32>(0);}')+MARCH.replace('LAMP_SMOKE_DECLARATION',lampDecl).replace('LAMP_SMOKE_ACCUMULATE',lampAccum).replace('SCENE_DEPTH_TYPE',ms?'texture_depth_multisampled_2d':'texture_depth_2d').replace('SCENE_DEPTH_REDUCE',ms?'for(var i=1u;i<textureNumSamples(solidDepth);i++){solid=min(solid,textureLoad(solidDepth,pixel,i));}':'');
    pipeline=device.createComputePipeline({label:'march persistent smoke into shared depth intervals',layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'march'}});pipelines.set(variant,pipeline);
   }
   const shared=depthField.entries();const entries=[buffer(0,state.buffer),buffer(1,options),{binding:2,resource:shared[0].resource},{binding:3,resource:shared[1].resource},{binding:4,resource:atlas.createView()},{binding:5,resource:depth.createView()},buffer(6,state.params),...(useLamp?[buffer(7,lampSmoke)]:[])];
   const pass=encoder.beginComputePass({label:'persistent smoke ordered ray intervals',...profileWrites('smokeMarch')});pass.setPipeline(pipeline);pass.setBindGroup(0,group(pipeline,entries));
   if(lit){pass.setBindGroup(1,group(pipeline,[],1));pass.setBindGroup(2,group(pipeline,[{binding:0,resource:incident.texture.createView()},buffer(1,incident.masks),buffer(2,incident.planes)],2));}
   pass.dispatchWorkgroups(Math.ceil(layout.width/8),Math.ceil(layout.height/8));pass.end();
  },
  deposit(encoder,depthField,profileWrites=()=>({})){
   let pipeline=pipelines.get('deposit');if(!pipeline){const module=device.createShaderModule({code:COVER+'@group(0) @binding(0) var intervals:texture_2d<f32>;@fragment fn deposit(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return vec4<f32>(textureLoad(intervals,vec2<i32>(p.xy),0).w,0,0,0);}'});pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'cover'},fragment:{module,entryPoint:'deposit',targets:[{format:'r16float',blend:additive}]}});pipelines.set('deposit',pipeline);}
   const pass=encoder.beginRenderPass({label:'persistent smoke extinction into shared particle intervals',...profileWrites('smokeDepth'),colorAttachments:[{view:depthField.target.createView(),loadOp:'load',storeOp:'store'}]});pass.setPipeline(pipeline);pass.setBindGroup(0,group(pipeline,[{binding:0,resource:atlas.createView()}]));pass.draw(3);pass.end();
  },
  render(encoder,{target,options,depthField,profileWrites=()=>({})}){
   let pipeline=pipelines.get('source');if(!pipeline){const code=optionsWgsl+'override PARTICLE_DEPTH_MODE:u32=1u;'+PARTICLE_DEPTH_RENDER_WGSL+COVER+`
@group(0) @binding(0) var intervals:texture_2d<f32>;
@group(0) @binding(1) var<uniform> u:Options;
@fragment fn source(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let xy=clamp(vec2<i32>(p.xy/u.raster.xy*vec2<f32>(particleDepth.size.xy)),vec2<i32>(0),vec2<i32>(particleDepth.size.xy)-1);var result=vec4<f32>(0);
 for(var layer=0u;layer<particleDepth.size.w;layer++){
  let value=textureLoad(intervals,xy+vec2<i32>(particleDepthTile(layer)*particleDepth.size.xy),0);let before=particleDepthCumulative(xy,i32(layer)-1);let tau=max(0.0,particleDepthCumulative(xy,i32(layer))-before);
  let weight=exp(-before)*select(1.0,(1.0-exp(-tau))/max(tau,1e-6),tau>1e-5);result+=vec4<f32>(value.rgb*weight,value.w);
 }return result;
}`;const module=device.createShaderModule({code});pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'cover'},fragment:{module,entryPoint:'source',targets:[{format:'rgba16float',blend:additive}]}});pipelines.set('source',pipeline);}
   const pass=encoder.beginRenderPass({label:'persistent smoke source in the combined integral',...profileWrites('smokeRaster'),colorAttachments:[{view:target.createView(),loadOp:'load',storeOp:'store'}]});pass.setPipeline(pipeline);pass.setBindGroup(0,group(pipeline,[{binding:0,resource:atlas.createView()},buffer(1,options),...depthField.entries(true).filter(entry=>entry.binding!==4)]));pass.draw(3);pass.end();
  },get bytes(){return atlas?atlas.width*atlas.height*8:0;},dispose:release,
 };
}
