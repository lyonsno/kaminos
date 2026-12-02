// Header contains the grid origin and spacings, then one vec4 per four
// heights. A single storage binding carries both metadata and the samples.
export function packWatershedGround(g){
 const data=new Float32Array(8+g.heights.length);data.set([g.x0,g.z0,g.dx,g.dz,g.n]);data.set(g.heights,8);return data;
}
export const WATERSHED_GROUND_WGSL=`
@group(0) @binding(10) var<storage,read> ground:array<f32>;
fn bed_sample(p:vec3f)->vec4f{
 let n=u32(ground[4]);let step=vec2f(ground[2],ground[3]);let uv=(p.xz-vec2f(ground[0],ground[1]))/step;
 if(any(uv<vec2f(0.))||any(uv>vec2f(f32(n-1u)))){return vec4f(0,1,0,1e20);}
 let ij=min(vec2u(uv),vec2u(n-2u));let f=uv-vec2f(ij);let i=8u+ij.x+n*ij.y;
 let h0=ground[i];let h1=ground[i+1u];let h2=ground[i+n];let h3=ground[i+n+1u];
 var delta=vec2f(h1-h0,h2-h0);var y=h0+dot(f,delta);
 if(f.x+f.y>1.){delta=vec2f(h3-h2,h3-h1);y=h3+dot(f-vec2f(1.),delta);}
 let grad=delta/step;let normal=normalize(vec3f(-grad.x,1.,-grad.y));
 return vec4f(normal,(p.y-y)*normal.y);
}`;
