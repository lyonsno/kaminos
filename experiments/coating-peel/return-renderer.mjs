import {Box3,Vector3} from '../../lib/three.core.js';
import {SURFACE_TEACHER_COMMON_WGSL} from '../../src/surface-teacher-wgsl.mjs';
import {heldRays,firstDraw,heldCount,captureFrame,profile,radius} from './strip-return.mjs';

const count=profile.length*(2*radius+1);
const fields=/* wgsl */`
struct Pixel {base:vec4<f32>,teacher:vec4<f32>,combined:vec4<f32>,bend:vec4<f32>}
`;
const lightCode=SURFACE_TEACHER_COMMON_WGSL+fields+/* wgsl */`
struct Query {origin:vec4<f32>,direction:vec4<f32>}
@group(0) @binding(5) var<storage,read> queries:array<Query>;
@group(0) @binding(6) var<storage,read> addresses:array<f32>;
@group(0) @binding(7) var<storage,read_write> output:array<Pixel>;

// Same directional strip, finish and shadow rays as secondary-address.mjs.
// Neither proposal can consult the teacher's second hit or its visibility.
fn relight(k:u32,ray:SecondRGB)->vec3<f32>{
 if(addresses[k]<0.0||all(ray.throughput==vec3<f32>(0.0))){return vec3<f32>(0.0);}
 let j=u32(addresses[k]);let tri=triangles[j];
 let v=-ray.direction;let uv=vec2<f32>(addresses[k+1u],addresses[k+2u]);
 let gn=normalize(cross(tri.e1.xyz,tri.e2.xyz));
 let g=select(gn,-gn,dot(gn,v)<0.0);
 let f=surfaceFinish(Hit(0.0,j,g,uv),v);
 let o=tri.a.xyz+tri.e1.xyz*uv.x+tri.e2.xyz*uv.y+g*.0001;
 var sum=vec3<f32>(0.0);
 for(var i=0u;i<u32(params.knobs.w);i++){
   let l=normalize(lights[i].positionType.xyz);
   if(dot(g,l)>0.0&&dot(f.normal,l)>0.0&&trace(o,l,1e20).id==0xffffffffu){
     sum+=ray.throughput*bsdf(f.normal,v,l,f.material)*dot(f.normal,l)*lights[i].color.rgb;
   }
 }
 return sum;
}

const draws=${heldCount}u;
var<workgroup> samples:array<Pixel,draws>;
@compute @workgroup_size(draws) fn main(@builtin(workgroup_id) id:vec3<u32>,@builtin(local_invocation_index) lane:u32){
 let q=queries[id.x];
 var seed=bitcast<u32>(q.origin.w)*747796405u+(${firstDraw}u+lane+1u)*2891336453u;
 var ignored:SecondLight;var ray:SecondRGB;
 let base=traceSeparated(q.origin.xyz,normalize(q.direction.xyz),&seed,vec3<f32>(0,1,0),
      false,vec2<f32>(0,1e20),false,&ignored,true,&ray);
 let k=(id.x*draws+lane)*6u;
 samples[lane]=Pixel(vec4<f32>(base,0),vec4<f32>(ray.direct,0),
   vec4<f32>(relight(k,ray),0),vec4<f32>(relight(k+3u,ray),0));
 workgroupBarrier();
 if(lane==0u){
   var total:Pixel;
   for(var i=0u;i<draws;i++){
     let p=samples[i];
     total.base+=p.base;total.teacher+=p.teacher;total.combined+=p.combined;total.bend+=p.bend;
   }
   output[id.x]=Pixel(total.base/f32(draws),total.teacher/f32(draws),total.combined/f32(draws),total.bend/f32(draws));
 }
}`;

const {f,r,u,tan,aspect}=captureFrame();
const presentCode=fields+/* wgsl */`
@group(0) @binding(0) var<uniform> rayFrame:mat4x4<f32>;
@group(0) @binding(1) var<storage,read> pixels:array<Pixel>;
@group(0) @binding(2) var<storage,read> profile:array<i32>;
@group(0) @binding(3) var<uniform> mode:u32;
@group(0) @binding(4) var panel:texture_storage_2d<rgba32float,write>;

// Inverse of rays(). Resolve against the original eye even when the shared
// viewport has a different aspect, backing scale, crop or projection center.
fn address(q:vec2<f32>)->vec2<f32>{
 let xy=vec2<f32>(2.0*q.x-1.0,1.0-2.0*q.y);
 let d=(rayFrame*vec4<f32>(xy,1,1)).xyz;
 let z=dot(d,vec3<f32>(${f}));
 if(z<=0.0){return vec2<f32>(-1000.0);}
 let x=dot(d,vec3<f32>(${r}))/(z*${aspect*tan});
 let y=dot(d,vec3<f32>(${u}))/(z*${tan});
 return vec2<f32>(((1.0+x)*590.5-107.0)*710.0/486.0-357.5,((1.0-y)*640.0-377.0)*360.0/246.0-.5);
}
fn tap(cell:vec2<i32>)->vec4<f32>{
 if(cell.x<0||cell.x>=${profile.length}){return vec4<f32>(0);}
 let j=cell.y-profile[cell.x]+${radius};
 if(j<0||j>${radius*2}){return vec4<f32>(0);}
 let sample=pixels[j*${profile.length}+cell.x];
 let direct=select(select(sample.teacher,sample.combined,mode==1u),sample.bend,mode==2u);
 return vec4<f32>(sample.base.rgb+direct.rgb,1);
}
@compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 let extent=textureDimensions(panel);
 if(any(id.xy>=extent)){return;}
 let size=vec2<f32>(extent);
 let p=address((vec2<f32>(id.xy)+.5)/size);
 if(p.x<-.5||p.x>=${profile.length-.5}){return;}
 let col=i32(round(p.x));let row=i32(round(p.y))-profile[col]+${radius};
 if(row<0||row>${radius*2}){return;}
 // Filter in original image coordinates, not along the stepped centerline.
 let dpdx=address((vec2<f32>(id.xy)+vec2<f32>(1.5,.5))/size)-p;
 let dpdy=address((vec2<f32>(id.xy)+vec2<f32>(.5,1.5))/size)-p;
 let n=i32(ceil(max(length(dpdx),length(dpdy))));
 var sum=vec4<f32>(0);
 if(n<=1){
   let a=vec2<i32>(floor(p));let f=fract(p);
   sum=mix(mix(tap(a),tap(a+vec2<i32>(1,0)),f.x),
           mix(tap(a+vec2<i32>(0,1)),tap(a+vec2<i32>(1,1)),f.x),f.y);
 }else{
   for(var y=0;y<n;y++){for(var x=0;x<n;x++){
     let delta=(vec2<f32>(f32(x),f32(y))+.5)/f32(n)-.5;
     sum+=tap(vec2<i32>(round(p+dpdx*delta.x+dpdy*delta.y)));
   }}
 }
 if(sum.w>0.0){textureStore(panel,id.xy,sum/sum.w);}
}`;

export function returnRenderer(engine){
  const {device}=engine;
  const pipeline=(label,code)=>device.createComputePipeline({label,layout:'auto',
    compute:{module:device.createShaderModule({label,code}),entryPoint:'main'}});
  const relight=pipeline('enamel second contact',lightCode);
  const show=pipeline('enamel contact projection',presentCode);
  const rays=engine.buffer('enamel held rays',heldRays());
  const line=engine.buffer('enamel footprint',new Int32Array(profile));
  const frame=engine.buffer('enamel eye directions',new Float32Array(16),GPUBufferUsage.UNIFORM);
  const mode=engine.buffer('enamel mode',new Uint32Array(4),GPUBufferUsage.UNIFORM);
  const result=engine.buffer('enamel RGB terms',new Float32Array(count*16),GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
  // The held rays have no primary clip interval. Only substitute them if
  // both clip planes enclose the sheet. Off-axis crops can still use them.
  const sheet=new Box3(),viewBounds=new Box3(),point=new Vector3();
  let addresses,current,triangles;
  function enclosesSheet(camera){
    if(triangles!==engine.sourceTriangles){
      triangles=engine.sourceTriangles;
      sheet.makeEmpty();
      for(const tri of triangles){
        sheet.expandByPoint(point.fromArray(tri.a));
        sheet.expandByPoint(point.fromArray(tri.b));
        sheet.expandByPoint(point.fromArray(tri.c));
      }
    }
    viewBounds.copy(sheet).applyMatrix4(camera.matrixWorldInverse);
    return -viewBounds.max.z>=camera.near&&-viewBounds.min.z<=camera.far;
  }
  function run(program,resources,x,y=1){
    const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();
    pass.setPipeline(program);pass.setBindGroup(0,engine.group(program,resources));
    pass.dispatchWorkgroups(x,y);pass.end();device.queue.submit([encoder.finish()]);
  }
  return {
    light(data){
      if(!addresses)addresses=engine.buffer('enamel predicted contacts',data);
      else if(current!==data)device.queue.writeBuffer(addresses,0,data);
      current=data;
      run(relight,[...engine.common(),rays,addresses,result],count);
    },
    present(texture,key,camera){
      const index=['teacher','combined','bend'].indexOf(key);
      if(index<0)throw Error('Unknown second-contact response');
      if(!enclosesSheet(camera))return false;
      device.queue.writeBuffer(mode,0,new Uint32Array([index]));
      // Remove the eye translation before rounding the inverse projection
      // to f32. At this scale cancelling it in the shader shifts the tip.
      const rayFrame=camera.matrixWorld.clone().setPosition(0,0,0).multiply(camera.projectionMatrixInverse);
      device.queue.writeBuffer(frame,0,new Float32Array(rayFrame.elements));
      run(show,[frame,result,line,mode,texture],Math.ceil(texture.width/8),Math.ceil(texture.height/8));
      return true;
    },
    async read(){
      const buffer=device.createBuffer({size:result.size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
      try{
        const encoder=device.createCommandEncoder();
        encoder.copyBufferToBuffer(result,0,buffer,0,result.size);device.queue.submit([encoder.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        return new Float32Array(buffer.getMappedRange().slice(0));
      }finally{buffer.destroy();}
    }
  };
}
