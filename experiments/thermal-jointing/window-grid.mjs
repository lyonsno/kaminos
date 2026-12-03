// Tensor-product quadratic splines on periodic, locally bisected knot spans.
// The fine rows and the substrate share vertical basis functions.
export const WINDOW_GRID_WGSL = `
override windowed:bool=false;
struct WindowAxis { ids:vec3u, w:vec3f, dw:vec3f, delta:vec3f, moment:f32 }
var<private> windowAxisX:WindowAxis;
var<private> windowAxisZ:WindowAxis;

fn knot(i:i32, period:i32)->f32 {
 let count=period+i32(params.refinement.z);
 let rank=wrapped(i,count);
 let bisected=min(rank,2*i32(params.refinement.z));
 return f32(((i-rank)/count)*period + rank)-.5*f32(bisected);
}
fn windowAxis(position:f32,start:u32,period:u32)->WindowAxis {
 // In the untouched region, knot centers coincide with the original integer grid.
 let n=i32(period);let count=n+i32(params.refinement.z);
 let relative=position-(2.5+f32(start));
 let x=relative-floor(relative/f32(n))*f32(n);
 let span=i32(floor(x+min(x,f32(params.refinement.z))));
 let prev=knot(span-1,n);let lo=knot(span,n);let hi=knot(span+1,n);let nextKnot=knot(span+2,n);
 let leftDen=(hi-lo)*(hi-prev);let rightDen=(hi-lo)*(nextKnot-lo);
 let left=(hi-x)*(hi-x)/leftDen;let right=(x-lo)*(x-lo)/rightDen;
 let dLeft=-2.*(hi-x)/leftDen;let dRight=2.*(x-lo)/rightDen;
 let w=vec3f(left,1.-left-right,right);
 let delta=.5*vec3f(prev+lo,lo+hi,hi+nextKnot)-x;
 return WindowAxis(vec3u(u32(wrapped(span-1,count)),u32(wrapped(span,count)),u32(wrapped(span+1,count))),
                   w,vec3f(dLeft,-dLeft-dRight,dRight),delta,dot(w,delta*delta));
}
fn prepareWindow(pos:vec3f) {
 windowAxisX=windowAxis(pos.x,params.refinement.x,params.dims.x);
 windowAxisZ=windowAxis(pos.z,params.refinement.y,params.span.x);
}
fn windowTransfer(pos:vec3f,base:vec3i,f:vec3f,o:vec3i)->TransferSample {
 let x=windowAxisX;let z=windowAxisZ;
 let y=base.y+o.y;let wy=weights(f,o).y;
 let dy=select(select(f.y-1.5,-2.*(f.y-1.),o.y==1),f.y-.5,o.y==2);
 let wx=x.w[o.x];let wz=z.w[o.z];
 let nx=params.dims.x+params.refinement.z;let nz=params.span.x+params.refinement.z;
 let row=u32(y+i32(params.domain.y))-params.layer.y;
 let id=params.layer.y*params.layer.z*params.layer.w + nx*(nz*row+z.ids[o.z])+x.ids[o.x];
 return TransferSample(id,wx*wy*wz,vec3f(x.dw[o.x]*wy*wz,wx*dy*wz,wx*wy*z.dw[o.z]),
                       vec3f(x.delta[o.x],f32(y)-pos.y,z.delta[o.z]));
}

// Material cell faces use the original specimen origin. The second component
// is physical cell width, used for both the mass and the heat flux.
fn fineCell(rank:u32,start:u32)->vec2f {
 let first=2u*start;let subcells=4u*params.refinement.z;
 let inside=rank>=first && rank<first+subcells;
 let refinedBefore=min(rank-min(rank,first),subcells);
 let width=select(.5,.25,inside);
 return vec2f(3.+.5*f32(rank)-.25*f32(refinedBefore)+.5*width,width);
}
fn firstChild(cell:u32,start:u32)->u32 {
 // Lower material cell indices are in units of the original half grid cell.
 return cell+min(cell-min(cell,2u*start),2u*params.refinement.z);
}
fn parentFace(c:vec3u,pos:vec2f)->f32 {
 let parent=vec3i(2*i32(floor(pos.x-3.)),i32(c.y),2*i32(floor(pos.y-3.)));
 let T=particles[materialId(vec3u(parent))].v.w;
 var result=T;
 for(var j=0;j<2;j++){
  let axis=2*j;let extent=i32(select(params.dims.y,params.span.y,j==1));
  var a=parent;var b=parent;
  a[axis]=wrapped(a[axis]-2,extent);b[axis]=wrapped(b[axis]+2,extent);
  let left=T-particles[materialId(vec3u(a))].v.w;
  let right=particles[materialId(vec3u(b))].v.w-T;
  if(left*right>0.){
   let offset=pos[j]-(3.5+.5*f32(parent[axis]));
   result+=offset*sign(left)*min(abs(left),abs(right));
  }
 }
 return result;
}
fn windowHeatRate(c:vec3u,T:f32)->f32 {
 let bulk=bulkLayers();let lower=c.y<bulk;
 var lap=0.;
 for(var j=0;j<2;j++){
  let axis=2*j;let start=params.refinement[j];
  let extent=select(params.dims.y,params.span.y,j==1)+select(2u*params.refinement.z,0u,lower);
  let dx=select(fineCell(c[axis],start).y,1.,lower);
  for(var s=-1;s<=1;s+=2){
   var nbr=c;nbr[axis]=u32(wrapped(i32(c[axis])+s*select(1,2,lower),i32(extent)));
   let other=select(fineCell(nbr[axis],start).y,1.,lower);
   lap+=2.*(particles[materialId(nbr)].v.w-T)/(dx*(dx+other));
  }
 }
 for(var s=-1;s<=1;s+=2){
  let y=i32(c.y)+s;if(y<0 || y>=i32(params.dims.w)){continue;}
  var nbr=c;nbr.y=u32(y);
  if(lower && nbr.y>=bulk){
   let begin=vec2u(firstChild(c.x,params.refinement.x),firstChild(c.z,params.refinement.y));
   let end=vec2u(firstChild(c.x+2u,params.refinement.x),firstChild(c.z+2u,params.refinement.y));
   let area=1./f32((end.x-begin.x)*(end.y-begin.y));
   for(var z=begin.y;z<end.y;z++){for(var x=begin.x;x<end.x;x++){
    lap+=4.*area*(particles[materialId(vec3u(x,nbr.y,z))].v.w-T);
   }}
  }else if(!lower && nbr.y<bulk){
   let pos=vec2f(fineCell(c.x,params.refinement.x).x,fineCell(c.z,params.refinement.y).x);
   lap+=4.*(parentFace(nbr,pos)-T);
  }else{lap+=4.*(particles[materialId(nbr)].v.w-T);}
 }
 return params.heat.x*lap;
}
`;
