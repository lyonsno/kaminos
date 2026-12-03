// Quadratic vertical splines mix horizontal rows with different pitches.
// Each row reproduces affine X/Z and deposits to the same nodes from both sides.
export const LAYERED_GRID_WGSL = `
fn periodicXZ()->bool {return params.edges.x!=0u;}
fn wrapped(v:i32,n:i32)->i32 {return ((v%n)+n)%n;}
fn bulkLayers()->u32 {return select(0u, params.dims.w-params.layer.x,params.layer.x!=0u);}
fn materialCell(i:u32)->vec3u {
 let nx=params.dims.y;let nz=params.span.y;let bulk=bulkLayers();
 let upperWidth=nx+2u*params.refinement.z;
 if(bulk==0u){return vec3u(i%upperWidth,(i/upperWidth)%params.dims.w,i/(upperWidth*params.dims.w));}
 let count=bulk*(nx/2u)*(nz/2u);
 if(i<count){let width=nx/2u;return vec3u(2u*(i%width),i/width%bulk,2u*(i/(width*bulk)));}
 let j=i-count;
 return vec3u(j%upperWidth,bulk+j/upperWidth%params.layer.x,j/(upperWidth*params.layer.x));
}
fn materialId(c:vec3u)->u32 {
 let nx=params.dims.y;let nz=params.span.y;let bulk=bulkLayers();
 let upperWidth=nx+2u*params.refinement.z;
 if(bulk==0u){return c.x+upperWidth*(c.y+params.dims.w*c.z);}
 if(c.y<bulk){return c.x/2u+(nx/2u)*(c.y+bulk*(c.z/2u));}
 return bulk*(nx/2u)*(nz/2u)+c.x+upperWidth*((c.y-bulk)+params.layer.x*c.z);
}
fn coarseRow(y:i32)->bool {return params.layer.y>0u && y+i32(params.domain.y)<i32(params.layer.y);}
fn rowPitch(y:i32)->f32 {return select(1.,2.,coarseRow(y));}
struct TransferSample {id:u32, w:f32, dw:vec3f, delta:vec3f}
fn transfer(pos:vec3f,base:vec3i,f:vec3f,o:vec3i)->TransferSample {
 let y=base.y+o.y;
 if(windowed && !coarseRow(y)){return windowTransfer(pos,base,f,o);}
 if(params.layer.y==0u){return TransferSample(nodeId(base+o),weight(f,o),derivative(f,o),vec3f(base+o)-pos);}
 let h=rowPitch(y);let coarse=coarseRow(y);
 let shape=gridShape();let pad=i32(params.domain.y);
 let origin=select(select(f32(-pad),f32(-pad-2),coarse),3.,periodicXZ());
 let coord=(pos.xz-origin)/h;
 let b=vec2i(floor(coord-.5));var ij=b+o.xz;
 let sub=vec3f(coord.x-f32(b.x),f.y,coord.y-f32(b.y));
 let delta=vec3f(origin+h*f32(ij.x),f32(y),origin+h*f32(ij.y))-pos;
 let dims=select(shape.xz,vec2i(params.layer.zw),coarse);
 if(periodicXZ()){ij=vec2i(wrapped(ij.x,dims.x),wrapped(ij.y,dims.y));}
 let row=y+pad;let coarseCount=params.layer.y*params.layer.z*params.layer.w;
 var id=u32(ij.x)+u32(dims.x)*u32(ij.y);
 if(coarse){id+=u32(row)*u32(dims.x*dims.y);}
 else{id+=coarseCount+u32(row-i32(params.layer.y))*u32(dims.x*dims.y);}
 return TransferSample(id,weight(sub,o),derivative(sub,o)/vec3f(h,1.,h),delta);
}
fn inverseMoment(base:vec3i,f:vec3f)->vec3f {
 if(windowed){
  var moment=vec2f(0);
  for(var y=0;y<3;y++){
   let d=select(vec2f(windowAxisX.moment,windowAxisZ.moment),vec2f(1.),coarseRow(base.y+y));
   moment+=d*weights(f,vec3i(0,y,0)).y;
  }
  return vec3f(1./moment.x,4.,1./moment.y);
 }
 if(params.layer.y==0u){return vec3f(4.);}
 var moment=0.;
 for(var y=0;y<3;y++){let h=rowPitch(base.y+y);moment+=weights(f,vec3i(0,y,0)).y*h*h;}
 return vec3f(4./moment,4.,4./moment);
}
fn transferNodeHeight(i:u32)->i32 {
 if(!windowed && params.layer.y==0u){return positionOfNode(i).y;}
 let coarseArea=params.layer.z*params.layer.w;let coarseCount=coarseArea*params.layer.y;
 var row=i/coarseArea;
 if(i>=coarseCount){row=params.layer.y+(i-coarseCount)/((params.dims.x+params.refinement.z)*(params.span.x+params.refinement.z));}
 return i32(row)-i32(params.domain.y);
}
fn tileWave(k:vec2f)->vec2f {
 let size=.5*vec2f(f32(params.dims.y),f32(params.span.y));
 return round(k*size/6.28318530718)*6.28318530718/size;
}
`;
