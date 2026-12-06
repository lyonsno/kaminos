// GPU-only trial state and equilibrium defect for frozen-load relaxation.
export const BAKE_BINDINGS = `
@group(0) @binding(14) var<storage,read_write> acceptedHistory:array<vec2f>;
@group(0) @binding(15) var<storage,read_write> bakeDefects:array<vec4f>;
`;
export const BAKE_KERNELS = `
@compute @workgroup_size(128) fn beginLoad(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z){return;}
 let p=particles[i];acceptedHistory[i]=p.history.xy;
 particles[i].v=vec4f(0,0,0,p.v.w);
 particles[i].c0=vec4f(0);particles[i].c1=vec4f(0);particles[i].c2=vec4f(0);
}
@compute @workgroup_size(128) fn acceptLoad(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}
 let p=particles[i];let Fe=stoneElasticF(particleF(p),p.v.w,params.time.w);
 particles[i].history.y=stoneHistory(acceptedHistory[i].y,stonePositiveEnergy(Fe,params.time.y,params.time.z));
 particles[i].v=vec4f(0,0,0,p.v.w);
 particles[i].c0=vec4f(0);particles[i].c1=vec4f(0);particles[i].c2=vec4f(0);
}
@compute @workgroup_size(128) fn commitHeat(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i<params.dims.z && !broken()){particles[i].v.w+=thermalDelta[i];}
}
// Projected grid velocity is a force-only impulse when incoming momentum is
// omitted and damping is zero. Include constraints, gravity and two-field contact.
@compute @workgroup_size(128) fn bakeDefect(@builtin(global_invocation_id) gid:vec3u,@builtin(local_invocation_id) lid:vec3u,@builtin(workgroup_id) wg:vec3u){
 let i=gid.x;var value=vec4f(0);
 if(i<arrayLength(&nodes)){
  let node=nodes[i];let m=node.v.w;let force=m*node.v.xyz/params.time.x;
  value.x=dot(force,force);value.y=m*m;
 }
 if(i<params.dims.z){value.z=thermalDelta[i];}
 sums[lid.x]=value;workgroupBarrier();
 for(var stride=64u;stride>0u;stride/=2u){
  if(lid.x<stride){
   let a=sums[lid.x];let b=sums[lid.x+stride];
   sums[lid.x]=vec4f(a.xy+b.xy,max(a.z,b.z),0);
  }
  workgroupBarrier();
 }
 if(lid.x==0u){bakeDefects[wg.x]=sums[0];}
}
`;
