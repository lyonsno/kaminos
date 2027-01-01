import {AIR_MATERIAL_WGSL} from './volume-particle-air.mjs';
// Workbench-only inspection. Read the live pool or actual cell deposits after
// simulation and lighting. Never feed this image back into the optical path.
export const HEAT_BANDS=['#294058','#438fc4','#37dcc5','#f3d660','#fffadf'];
export const SOOT_PING='#ffc152';
export const HEAT_PING='#dd87ff';
const background='#03060a';
const channels=hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16));
const clearValue=[...channels(background).map(v=>v/255),1];
const rgb=hex=>'vec3<f32>('+channels(hex).map(v=>v+'.0').join(',')+')/255.0';
const common=/* wgsl */`
struct Mark { @builtin(position) clip:vec4<f32>, @location(0) color:vec3<f32> }
@group(0) @binding(0) var<uniform> u:Options;
fn hide()->Mark{return Mark(vec4<f32>(2,2,2,1),vec3<f32>(0));}
fn mark(point:vec3<f32>,rank:f32,color:vec3<f32>)->Mark{
 let clip=u.viewProj*vec4<f32>(point,1);
 if(clip.w<=.0001){return hide();}
 return Mark(vec4<f32>(clip.xy,rank*clip.w,clip.w),color);
}
@fragment fn paint(m:Mark)->@location(0) vec4<f32>{return vec4<f32>(m.color,1);}
`;
const heat=/* wgsl */`
@group(0) @binding(1) var<storage,read> particles:array<Particle>;
${AIR_MATERIAL_WGSL}
struct HeatAxis {maximum:f32,band:u32,airStart:u32}
@group(0) @binding(2) var<uniform> axis:HeatAxis;
@vertex fn center(@builtin(vertex_index) i:u32)->Mark{
 let p=particles[i];
 if(p.anchor.w<=0.0||p.shape.w<=0.0){return hide();}
 // Match smoke intake. Show cold spent material, skip untouched oxygen.
 if(i>=axis.airStart&&!airHasMixed(p)){return hide();}
 let h=p.state.y/axis.maximum;
 let band=u32(h>.2)+u32(h>.4)+u32(h>.6)+u32(h>.8);
 if(axis.band>0u&&axis.band!=band+1u){return hide();}
 let colors=array<vec3<f32>,5>(${HEAT_BANDS.map(rgb).join(',')});
 return mark(p.anchor.xyz,f32(band+1u)/6.0,colors[band]);
}
`;
const smoke=/* wgsl */`
struct Grid {dims:vec4<u32>,extent:vec4<f32>}
@group(0) @binding(1) var<storage,read> cells:array<vec4<f32>>;
@group(0) @binding(2) var<uniform> grid:Grid;
// Same f32 words used by the transfer's atomic adds and merge.
@group(0) @binding(3) var<storage,read> deposits:array<vec4<f32>>;
@vertex fn center(@builtin(vertex_index) i:u32)->Mark{
 let n=grid.dims.xyz;
 let c=vec3<u32>(i%n.x,i/n.x%n.y,i/(n.x*n.y));
 let p=(vec3<f32>(c)+.5)*grid.extent.xyz/vec3<f32>(n)-1.0;
 if(deposits[i].x>0.0){return mark(p,.9,${rgb(SOOT_PING)});}
 if(deposits[i].y>0.0){return mark(p,.8,${rgb(HEAT_PING)});}
 let soot=cells[i].x;
 if(soot<=0.0){return hide();}
 // Let trace soot fade to the clear color. Half brightness at .01.
 let strength=soot/(.01+soot);
 return mark(p,.1+.5*strength,mix(${rgb(background)},${rgb('#7bcbef')},strength));
}
`;

export function createCarrierInspector(device,abi,retire){
 const pipelines=new Map();
 let ranks=null,axis=null;
 function release(){
  if(ranks)retire([ranks,axis]);
  ranks=axis=null;
 }
 return {release,draw(encoder,{view,format,width,height,mode,options,particles,slots,airStart,heatMax,grid}){
  if(!mode){release();return;}
  if(ranks&&(ranks.width!==width||ranks.height!==height))release();
  if(!ranks){
   ranks=device.createTexture({label:'priority of coincident material centers',size:[width,height],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT});
   axis=device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  }
  const showGrid=mode===2,key=format+':'+showGrid;
  let pipeline=pipelines.get(key);
  if(!pipeline){
   const module=device.createShaderModule({label:'live particle inspection',code:abi+common+(showGrid?smoke:heat)});
   pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'center'},primitive:{topology:'point-list'},
    depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'greater'},
    fragment:{module,entryPoint:'paint',targets:[{format}]}});
   pipelines.set(key,pipeline);
  }
  // Larger ranks win a pixel, even when the hottest center or a new
  // arrival is behind a cooler one. This is an X-ray, independent of gain.
  const pass=encoder.beginRenderPass({label:'live particle inspection',
   colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue}],
   depthStencilAttachment:{view:ranks.createView(),depthLoadOp:'clear',depthClearValue:0,depthStoreOp:'discard'}});
  if(!showGrid||grid){
   if(!showGrid){
    const data=new Float32Array([heatMax,0,0,0]);
    new Uint32Array(data.buffer).set([Math.max(0,mode-2),airStart],1);
    device.queue.writeBuffer(axis,0,data);
   }
   const buffers=showGrid?[options,grid.buffer,grid.params,grid.additions]:[options,particles,axis];
   pass.setPipeline(pipeline);
   pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))}));
   pass.draw(showGrid?grid.count:slots);
  }
  pass.end();
 }};
}
