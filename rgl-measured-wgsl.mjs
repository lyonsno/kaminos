// Copyright 2018 Jonathan Dupuy and Wenzel Jakob. BSD-3-Clause (LICENSES/rgl-brdf-loader.txt).
// Evaluator follows powitacq_rgb::BRDF::eval and Marginal2D::invert/eval.
export function rglWgsl(m){
 const field=f=>`vec3<u32>(${f.w}u,${f.h}u,${f.data}u)`;
 const helpers=`
struct RglParameters { slices:vec4<u32>, weights:vec2<f32> }
fn rglRead(t:texture_2d<f32>,i:u32)->f32{
 let pixel=i/4u;return textureLoad(t,vec2<i32>(i32(pixel%${m.width}u),i32(pixel/${m.width}u)),0)[i%4u];
}
fn rglInterval(t:texture_2d<f32>,offset:u32,size:u32,x:f32)->u32{
 if(size<2u){return 0u;}var lo=0u;var hi=size-1u;
 loop{if(hi-lo<=1u){break;}let mid=(lo+hi)/2u;if(rglRead(t,offset+mid)<=x){lo=mid;}else{hi=mid;}}
 return min(lo,size-2u);
}
fn rglParameters(t:texture_2d<f32>,phi:f32,theta:f32)->RglParameters{
 let ix=rglInterval(t,${m.phi}u,${m.nPhi}u,phi);let iy=rglInterval(t,${m.theta}u,${m.nTheta}u,theta);
 var x=0.;var y=0.;
 if(${m.nPhi}u>1u){let a=rglRead(t,${m.phi}u+ix);x=clamp((phi-a)/(rglRead(t,${m.phi}u+ix+1u)-a),0.,1.);}
 if(${m.nTheta}u>1u){let a=rglRead(t,${m.theta}u+iy);y=clamp((theta-a)/(rglRead(t,${m.theta}u+iy+1u)-a),0.,1.);}
 let jx=min(ix+1u,${m.nPhi-1}u);let jy=min(iy+1u,${m.nTheta-1}u);
 return RglParameters(vec4<u32>(ix*${m.nTheta}u+iy,jx*${m.nTheta}u+iy,ix*${m.nTheta}u+jy,jx*${m.nTheta}u+jy),vec2<f32>(x,y));
}
fn rglAt(t:texture_2d<f32>,i:u32,stride:u32,p:RglParameters)->f32{
 let s=p.slices*stride+vec4<u32>(i);
 return mix(mix(rglRead(t,s.x),rglRead(t,s.y),p.weights.x),mix(rglRead(t,s.z),rglRead(t,s.w),p.weights.x),p.weights.y);
}
fn rglBilinear(t:texture_2d<f32>,f:vec3<u32>,uv:vec2<f32>,stride:u32,p:RglParameters)->f32{
 let q=uv*vec2<f32>(f.xy-1u);let pos=min(vec2<u32>(q),f.xy-2u);let w=q-vec2<f32>(pos);
 let i=f.z+pos.y*f.x+pos.x;
 return mix(mix(rglAt(t,i,stride,p),rglAt(t,i+1u,stride,p),w.x),mix(rglAt(t,i+f.x,stride,p),rglAt(t,i+f.x+1u,stride,p),w.x),w.y);
}
fn rglElevation(d:vec3<f32>)->f32{return 2.*asin(clamp(.5*length(d-vec3<f32>(0.,0.,1.)),0.,1.));}
`;
 const v=m.vndf;
 const response=`fn rglResponse(t:texture_2d<f32>,wi:vec3<f32>,wo:vec3<f32>)->vec3<f32>{
 if(min(wi.z,wo.z)<=0.){return vec3<f32>(0.);}
 let pi=3.141592653589793;let h=normalize(wi+wo);let theta=rglElevation(wi);let phi=atan2(wi.y,wi.x);
 let hm=atan2(h.y,h.x);let u=vec2<f32>(sqrt(rglElevation(h)*2./pi),fract((${m.isotropic?'hm-phi':'hm'}+pi)/(2.*pi)));
 let p=rglParameters(t,phi,theta);let q=u*vec2<f32>(${v.w-1}.,${v.h-1}.);let pos=min(vec2<u32>(q),vec2<u32>(${v.w-2}u,${v.h-2}u));let w=q-vec2<f32>(pos);
 let i=pos.y*${v.w}u+pos.x;let stride=${v.w*v.h}u;
 let c0=mix(rglAt(t,${v.data}u+i,stride,p),rglAt(t,${v.data+v.w}u+i,stride,p),w.y);
 let c1=mix(rglAt(t,${v.data+1}u+i,stride,p),rglAt(t,${v.data+v.w+1}u+i,stride,p),w.y);
 let r0=rglAt(t,${v.conditional}u+(pos.y+1u)*${v.w}u-1u,stride,p);
 let r1=rglAt(t,${v.conditional}u+(pos.y+2u)*${v.w}u-1u,stride,p);
 let sx=(w.x*(c0+.5*w.x*(c1-c0))+mix(rglAt(t,${v.conditional}u+i,stride,p),rglAt(t,${v.conditional+v.w}u+i,stride,p),w.y))/mix(r0,r1,w.y);
 let sy=w.y*(r0+.5*w.y*(r1-r0))+rglAt(t,${v.marginal}u+pos.y,${v.h}u,p);
 let empty=RglParameters(vec4<u32>(0u),vec2<f32>(0.));
 let ndf=rglBilinear(t,${field(m.ndf)},u,0u,empty);
 let sigma=rglBilinear(t,${field(m.sigma)},vec2<f32>(sqrt(theta*2./pi),(phi+pi)/(2.*pi)),0u,empty);
 var result=vec3<f32>(0.);
 for(var c=0u;c<3u;c++){
  let f=${field(m.rgb)}+vec3<u32>(0u,0u,c*${m.rgb.w*m.rgb.h}u);
  result[c]=max(0.,rglBilinear(t,f,vec2<f32>(sx,sy),${3*m.rgb.w*m.rgb.h}u,p));
 }
 return result*ndf/(4.*sigma);
}`;
 return {helpers,response,code:helpers+'\n'+response};
}
