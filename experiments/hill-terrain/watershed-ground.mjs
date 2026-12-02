import {PARTICLE_WORDS} from './volume-model.mjs';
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

export function terrainHeight(g,x,z){
 const u=Math.max(0,Math.min(g.n-1,(x-g.x0)/g.dx)),v=Math.max(0,Math.min(g.n-1,(z-g.z0)/g.dz));
 const ix=Math.min(g.n-2,Math.floor(u)),iz=Math.min(g.n-2,Math.floor(v)),i=iz*g.n+ix;
 const fx=u-ix,fz=v-iz,h=g.heights;
 if(fx+fz<=1)return h[i]+fx*(h[i+1]-h[i])+fz*(h[i+g.n]-h[i]);
 return h[i+g.n+1]+(1-fx)*(h[i+g.n]-h[i+g.n+1])+(1-fz)*(h[i+1]-h[i+g.n+1]);
}

export function materializeSoil(ground,localDepth,config){
 // Sample each node's dual cell by subcolumns. Their masses partition the
 // column volume exactly, including partial layers and sub-grain deposits.
 const {n,dx,dz,x0,z0}=ground,N=n*n,area=dx*dz,soilDensity=config.density;
 const particles=[],h=config.spacing,sx=Math.ceil(dx/h),sz=Math.ceil(dz/h);
 for(let i=0;i<N;i++){
  const depth=localDepth[i];if(depth<=0)continue;
  const layers=Math.ceil(depth/h),vol=area*depth/(sx*sz*layers);
  for(let a=0;a<sx;a++)for(let b=0;b<sz;b++){
   const x=x0+(i%n+((a+.5)/sx-.5))*dx,z=z0+(Math.floor(i/n)+((b+.5)/sz-.5))*dz;
   const bottom=terrainHeight(ground,x,z);
   for(let l=0;l<layers;l++){
    const p=Array(PARTICLE_WORDS).fill(0);p[0]=x;p[1]=bottom+(l+.5)*depth/layers;p[2]=z;p[3]=vol*soilDensity;p[7]=vol;particles.push(...p);
   }
  }
 }
 return new Float32Array(particles);
}
