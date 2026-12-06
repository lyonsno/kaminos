// Damage-gradient partition/contact follows TwoFieldMPM (MIT, adjacent license).
// penn-graphics-research/TwoFieldMPM@79e4a15c3a3bcc2e30a0de2590c70c03a7e5c67c
import {THERMAL_STONE_WGSL} from './material-law.mjs';
import {LAYERED_GRID_WGSL} from './layered-grid.mjs';
import {WINDOW_GRID_WGSL} from './window-grid.mjs';
import {BAKE_BINDINGS,BAKE_KERNELS} from './bake-kernels.mjs';
export function thermalMpmSource(bake=false){return THERMAL_STONE_WGSL+`
struct Particle {
 x:vec4f, v:vec4f, f0:vec4f, f1:vec4f, f2:vec4f,
 c0:vec4f, c1:vec4f, c2:vec4f, history:vec4f, rest:vec4f, grad:vec4f
}
struct Node {v:vec4f, damage:vec4f, normal:vec4f, phase:vec4f}
struct Choice {norm:atomic<u32>, seed:atomic<u32>}
struct Params {dims:vec4u, time:vec4f, heat:vec4f, fracture:vec4f, motion:vec4f, init:vec4f, domain:vec4u, pose:vec4f, onset:vec4f, front:vec4f, span:vec4u, exposure:vec4f, layer:vec4u, edges:vec4u, refinement:vec4u}
@group(0) @binding(0) var<storage,read_write> particles:array<Particle>;
@group(0) @binding(1) var<storage,read_write> acc:array<atomic<i32>>;
@group(0) @binding(2) var<storage,read_write> nodes:array<Node>;
@group(0) @binding(3) var<uniform> params:Params;
@group(0) @binding(4) var<storage,read_write> choices:array<Choice>;
@group(0) @binding(5) var<storage,read_write> cg:array<vec4f>;
@group(0) @binding(6) var<storage,read_write> matrixAcc:array<atomic<i32>>;
@group(0) @binding(7) var<storage,read_write> gradients:array<vec4f>;
@group(0) @binding(8) var<storage,read_write> partials:array<vec4f>;
@group(0) @binding(9) var<storage,read_write> control:array<vec4f>;
@group(0) @binding(10) var<storage,read_write> thermalDelta:array<f32>;
@group(0) @binding(11) var<storage,read_write> heads:array<atomic<u32>>;
@group(0) @binding(12) var<storage,read_write> next:array<u32>;
@group(0) @binding(13) var<storage,read_write> diagnostics:array<atomic<u32>>;
${bake?BAKE_BINDINGS:''}
const FP:f32=1048576.;
// Keep the 3D tensor law. Collapse only transfer and storage along z in the section.
fn planeStrain()->bool {return params.span.z!=0u;}
fn reducedSection()->bool {return planeStrain()&&params.span.y==1u;}
fn zStencilSize()->i32 {return select(3,1,reducedSection());}
fn gridShape()->vec3i {return vec3i(i32(params.dims.x),i32(params.domain.x),i32(params.span.x));}
fn gridPadding()->vec3i {return vec3i(i32(params.domain.y));}
fn nodeId(p:vec3i)->u32 {
 let q=p+gridPadding();let shape=gridShape();
 if(periodicXZ()){return u32((wrapped(p.z-3,shape.z)*shape.y+q.y)*shape.x+wrapped(p.x-3,shape.x));}
 var z=q.z;
 if(planeStrain()){
  let wrapped=(p.z-3)%shape.z;
  z=select(wrapped,wrapped+shape.z,wrapped<0);
 }
 return u32((z*shape.y+q.y)*shape.x+q.x);
}
fn inside(p:vec3i)->bool {
 let q=p+gridPadding();let shape=gridShape();
 if(periodicXZ()){return q.y>=0&&q.y<shape.y;}
 return all(q.xy>=vec2i(0))&&all(q.xy<shape.xy)&&(planeStrain()||(q.z>=0&&q.z<shape.z));
}
fn positionOfNode(i:u32)->vec3i {
 let width=params.dims.x;let height=params.domain.x;
 let z=i32(i/(width*height));
 let xy=vec2i(i32(i%width),i32((i/width)%height))-gridPadding().xy;
 return vec3i(xy,select(z-gridPadding().z,z+3,planeStrain()));
}
fn materialIndex(i:u32)->vec3u {
 let width=params.dims.y;let height=params.dims.w;
 return vec3u(i%width,(i/width)%height,i/(width*height));
}
${LAYERED_GRID_WGSL}
${WINDOW_GRID_WGSL}
fn strengthAt(rest:vec3f)->f32 {
 let z=select(rest.z,3.25,planeStrain());
 if(params.edges.y!=0u){
  let k=tileWave(vec2f(1.71,1.37));let mid=vec2f(3.)+.25*vec2f(f32(params.dims.y),f32(params.span.y));
  let a=k*(rest.xz-mid)+vec2f(1.71,1.37)*mid;
  return 1.+params.fracture.w*sin(a.x)*sin(rest.y*2.13)*sin(a.y);
 }
 return 1.+params.fracture.w*sin(rest.x*1.71)*sin(rest.y*2.13)*sin(z*1.37);
}
fn particleF(p:Particle)->mat3x3f{return mat3x3f(p.f0.xyz,p.f1.xyz,p.f2.xyz);}
fn particleC(p:Particle)->mat3x3f{return mat3x3f(p.c0.xyz,p.c1.xyz,p.c2.xyz);}
@compute @workgroup_size(128) fn initialize(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x;if(i>=params.dims.z){return;}
 let n=params.dims.y;let cell=materialCell(i);let coarse=cell.y<bulkLayers();let v=vec3f(cell);
 let center=3.+f32(n)*.25;var rest=vec3f(3.25)+v*.5+select(vec3f(0),vec3f(.25,0,.25),coarse);
 var widths=vec2f(select(.5,1.,coarse));
 if(windowed && !coarse){
  let ax=fineCell(cell.x,params.refinement.x);let az=fineCell(cell.z,params.refinement.y);
  widths=vec2f(ax.y,az.y);rest.x=ax.x;rest.z=az.x;
 }
 let centerOfSlab=vec3f(center,3.+f32(params.dims.w)*.25,3.+f32(params.span.y)*.25);
 let stretch=1.+params.init.x;
 let stretchXYZ=vec3f(stretch,stretch,select(stretch,1.,planeStrain()));
 var x=centerOfSlab+(rest-centerOfSlab)*stretchXYZ;
 let cosine=params.pose.x;let sine=params.pose.y;
 let rotation=mat3x3f(vec3f(cosine,-sine,0),vec3f(sine,cosine,0),vec3f(0,0,1));
 if(sine!=0.){
  // Preserve particle spacing and place the lowest face edge on the floor.
  let halfWidth=f32(n)*.25;
  let bottomCenter=vec3f(center,centerOfSlab.y+(3.-centerOfSlab.y)*stretch,centerOfSlab.z);
  let placedCenter=vec3f(center,3.+abs(sine)*halfWidth*stretch,centerOfSlab.z);
  x=placedCenter+rotation*(x-bottomCenter);
 }
 x+=vec3f(params.exposure.w,0.,params.exposure.w);
 if(sine!=0.||params.exposure.w!=0.){
  let base=vec3i(floor(x-.5));
  if(!inside(base)||!inside(base+vec3i(2))){atomicAdd(&diagnostics[1],1u);return;}
 }
 let F=mat3x3f(rotation[0]*stretchXYZ.x,rotation[1]*stretchXYZ.y,rotation[2]*stretchXYZ.z);
 let split=params.init.y>0.;
 var intact=select(1.,0.,split&&abs(rest.x-center)<.76);
 if(params.onset.y>0.){
  // A regularized cut from the top to the specified depth, invariant in z.
  let depth=(f32(params.dims.w)-v.y-.5)*.5;
  let distance=length(vec2f(rest.x-center,max(0.,depth-params.onset.y)));
  intact=min(intact,smoothstep(0.,2.*params.fracture.x,distance));
 }
 let velocity=rotation*select(vec3f(0),vec3f(select(-params.init.z,params.init.z,rest.x>=center),0,0),split);
 let strength=strengthAt(rest);
 // Two half-spacing depth samples per unit thickness in the full slab.
 let volume=select(.5*widths.x*widths.y,.25,reducedSection());
 particles[i]=Particle(vec4f(x,volume),vec4f(velocity,1.),
  vec4f(F[0],select(0.,widths.x*2.,windowed)),vec4f(F[1],0),vec4f(F[2],select(0.,widths.y*2.,windowed)),
  vec4f(0),vec4f(0),vec4f(0),vec4f(intact,0,volume,strength),vec4f(rest,1),vec4f(0));
}

fn weights(f:vec3f,o:vec3i)->vec3f {
 var r=vec3f(0);for(var k=0;k<3;k++){let a=f[k];if(o[k]==0){r[k]=.5*(1.5-a)*(1.5-a);}else if(o[k]==1){r[k]=.75-(a-1.)*(a-1.);}else{r[k]=.5*(a-.5)*(a-.5);}}return r;
}
fn weight(f:vec3f,o:vec3i)->f32 {let w=weights(f,o);return w.x*w.y*select(w.z,1.,reducedSection());}
fn derivative(f:vec3f,o:vec3i)->vec3f {
 let w=weights(f,o);var d=vec3f(0);for(var k=0;k<3;k++){if(o[k]==0){d[k]=f[k]-1.5;}else if(o[k]==1){d[k]=-2.*(f[k]-1.);}else{d[k]=f[k]-.5;}}
 let wz=select(w.z,1.,reducedSection());
 return vec3f(d.x*w.y*wz,w.x*d.y*wz,select(w.x*w.y*d.z,0.,reducedSection()));
}
fn outer(a:vec3f,b:vec3f)->mat3x3f{return mat3x3f(a*b.x,a*b.y,a*b.z);}
fn validF(F:mat3x3f)->bool {let j=determinant(F);return j>0.&&j<3.4e38;}
fn broken()->bool{return atomicLoad(&diagnostics[0])+atomicLoad(&diagnostics[1])+atomicLoad(&diagnostics[2])>0u;}
fn arithmeticFault(kind:u32){atomicAdd(&diagnostics[2],1u);atomicAdd(&diagnostics[kind],1u);}
fn checkedAtomic(cell:ptr<storage,atomic<i32>,read_write>,v:f32) {
 if(!(abs(v)<=bitcast<f32>(0x7f7fffffu))){arithmeticFault(3u);return;}
 if(!(abs(v)<2047.)){arithmeticFault(5u);return;}
 let amount=i32(round(v*FP));let old=atomicAdd(cell,amount);
 if((amount>0&&old>2147483647-amount)||(amount<0&&old<(-2147483647-1)-amount)){arithmeticFault(5u);}
}
// Phase coefficients grow with tensile history / toughness. Accumulate their
// f32 bit patterns with CAS instead of imposing the transfer's fixed-point range.
fn phaseAdd(cell:ptr<storage,atomic<i32>,read_write>,v:f32) {
 let largest=bitcast<f32>(0x7f7fffffu);
 if(!(abs(v)<=largest)){arithmeticFault(3u);return;}
 var old=atomicLoad(cell);
 loop {
  let current=bitcast<f32>(old);
  if(!(abs(current)<=largest)){arithmeticFault(3u);return;}
  let sum=current+v;
  if(!(abs(sum)<=largest)){arithmeticFault(7u);return;}
  let result=atomicCompareExchangeWeak(cell,old,bitcast<i32>(sum));
  if(result.exchanged){break;}
  old=result.old_value;
 }
}
fn add(i:u32,v:f32){checkedAtomic(&acc[i],v);}
fn side(p:Particle,n:u32)->u32 {
 let seed=atomicLoad(&choices[n].seed);if(seed==0u){return 0u;}
 return select(1u,0u,dot(p.grad.xyz,particles[params.dims.z-seed].grad.xyz)>=0.);
}
fn fieldFor(p:Particle,n:u32)->u32 {if(nodes[n*2u].normal.w>.5){return n*2u+side(p,n);}return n*2u;}
@compute @workgroup_size(128) fn binParticles(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}let p=particles[i];let base=vec3i(floor(p.x.xyz-.5));
 if(!inside(base)||!inside(base+vec3i(2))){atomicAdd(&diagnostics[1],1u);return;}
 let h=nodeId(vec3i(floor(p.x.xyz)));next[i]=atomicExchange(&heads[h],i+1u);
 // The last slot is separate from every spatial bin and is cleared with them.
 if(p.history.x!=1.){atomicOr(&heads[arrayLength(&heads)-1u],1u);}
}
struct DamageNeighborhood {weight:f32, damage:f32, gradWeight:vec3f, gradDamage:vec3f}
fn addDamageNeighbor(samples:ptr<function,DamageNeighborhood>,delta:vec3f,damage:f32,massRatio:f32){
 let dist=length(delta);let r=dist/1.5;
 if(dist>0.&&r<1.){
  let w=massRatio*(1.-3.*r*r+2.*r*r*r);let dw=massRatio*6.*(r*r-r)*delta/(1.5*dist);
  (*samples).weight+=w;(*samples).damage+=w*damage;
  (*samples).gradWeight+=dw;(*samples).gradDamage+=dw*damage;
 }
}
@compute @workgroup_size(128) fn damageGradients(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}
 if(atomicLoad(&heads[arrayLength(&heads)-1u])==0u){particles[i].grad=vec4f(0);return;}
 let p=particles[i];let cell=vec3i(floor(p.x.xyz));
 let ownWeight=p.history.z*8.;
 var samples=DamageNeighborhood(ownWeight,ownWeight*(1.-p.history.x),vec3f(0),vec3f(0));
 let radius=select(2,0,reducedSection());
 for(var z=-radius;z<=radius;z++){for(var y=-2;y<=2;y++){for(var x=-2;x<=2;x++){
  let c=cell+vec3i(x,y,z);if(!inside(c)){continue;}var link=atomicLoad(&heads[nodeId(c)]);
  while(link>0u){
   let j=link-1u;link=next[j];let q=particles[j];var delta=p.x.xyz-q.x.xyz;
   if(reducedSection()){
    // Integrate the same spherical kernel over the invariant half-spaced layers.
    for(var layer=-2;layer<=2;layer++){
     addDamageNeighbor(&samples,vec3f(delta.xy,f32(layer)*.5),1.-q.history.x,q.history.z*8.);
    }
   }else if(j!=i){
    if(periodicXZ()){delta.x-=f32(c.x)-floor(q.x.x);delta.z-=f32(c.z)-floor(q.x.z);}
    if(planeStrain()){delta.z-=f32(c.z)-floor(q.x.z);}
    addDamageNeighbor(&samples,delta,1.-q.history.x,q.history.z*8.);
   }
  }
 }}}
 let S=samples.weight;
 var g=(samples.gradDamage*S-samples.damage*samples.gradWeight)/(S*S);
 if(planeStrain()){g.z=0.;}
 particles[i].grad=vec4f(g,0);
 let base=vec3i(floor(p.x.xyz-.5));let magnitude=bitcast<u32>(dot(g,g));
 if(windowed){prepareWindow(p.x.xyz);}
 for(var z=0;z<zStencilSize();z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){atomicMax(&choices[transfer(p.x.xyz,base,p.x.xyz-vec3f(base),vec3i(x,y,z)).id].norm,magnitude);}}}
}
@compute @workgroup_size(128) fn gradientSeeds(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}let p=particles[i];let base=vec3i(floor(p.x.xyz-.5));
 let magnitude=bitcast<u32>(dot(p.grad.xyz,p.grad.xyz));if(magnitude==0u){return;}
 if(windowed){prepareWindow(p.x.xyz);}
 for(var z=0;z<zStencilSize();z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){let n=transfer(p.x.xyz,base,p.x.xyz-vec3f(base),vec3i(x,y,z)).id;if(atomicLoad(&choices[n].norm)==magnitude){atomicMax(&choices[n].seed,params.dims.z-i);}}}}
}
@compute @workgroup_size(128) fn deposit(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}var p=particles[i];let F=particleF(p);let Fe=stoneElasticF(F,p.v.w,params.time.w);
 if(!validF(Fe)){atomicAdd(&diagnostics[0],1u);return;}
 let oldPeak=${bake?'select(p.history.y,acceptedHistory[i].y,params.onset.z>0.)':'p.history.y'};
 p.history.y=stoneHistory(oldPeak,stonePositiveEnergy(Fe,params.time.y,params.time.z));
 ${bake?'if(params.onset.z!=2.){particles[i].history=p.history;}':'particles[i].history=p.history;'}
 let stress=stoneStress(Fe,p.history.x,params.fracture.z,params.time.y,params.time.z);
 let volume=p.history.z*determinant(F);
 // Subtract the local onset energy before driving tensile damage. Stored
 // peak energy stays available in material diagnostics.
 let drive=max(0.,p.history.y-params.onset.x*p.history.w);
 let beta=4.*params.fracture.x*(1.-params.fracture.z)/(params.fracture.y*p.history.w);
 let base=vec3i(floor(p.x.xyz-.5));let f=p.x.xyz-vec3f(base);let C=particleC(p);
 if(windowed){prepareWindow(p.x.xyz);}
 for(var z=0;z<zStencilSize();z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){
  let o=vec3i(x,y,z);let sample=transfer(p.x.xyz,base,f,o);let n=sample.id;let j=(n*2u+side(p,n))*16u;let w=sample.w;let dw=sample.dw;let d=sample.delta;
  let m=p.x.w*w;var momentum=m*(p.v.xyz+C*d)-params.time.x*p.history.z*(stress*dw);
  ${bake?'if(params.onset.z==2.){momentum=-params.time.x*p.history.z*(stress*dw);}':''}
  if(planeStrain()){momentum.z=0.;}
  add(j,m);add(j+1u,momentum.x);add(j+2u,momentum.y);add(j+3u,momentum.z);
  add(j+5u,m*(1.-p.history.x));atomicMax(&acc[j+7u],bitcast<i32>(1.-p.history.x));
  add(j+8u,p.x.w*dw.x);add(j+9u,p.x.w*dw.y);add(j+10u,p.x.w*dw.z);
  phaseAdd(&acc[j+11u],volume*w*(1.+beta*drive));phaseAdd(&acc[j+12u],volume*w);phaseAdd(&acc[j+13u],volume*w*p.history.x);
 }}}
}
fn value(i:u32)->f32{return f32(atomicLoad(&acc[i]))/FP;}
fn nodeFrom(j:u32)->Node {
 let a=j*16u;let m=value(a);var n=Node(vec4f(0),vec4f(0),vec4f(0),vec4f(0));
 if(m<=0.){return n;}n.v=vec4f(value(a+1u),value(a+2u),value(a+3u),m);
 n.damage=vec4f(0,0,value(a+5u),bitcast<f32>(atomicLoad(&acc[a+7u])));
 n.normal=vec4f(value(a+8u),value(a+9u),value(a+10u),0);
 n.phase=vec4f(bitcast<f32>(atomicLoad(&acc[a+11u])),bitcast<f32>(atomicLoad(&acc[a+12u])),bitcast<f32>(atomicLoad(&acc[a+13u])),0);return n;
}
@compute @workgroup_size(128) fn reconcile(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.edges.z||broken()){return;}
 var a=nodeFrom(i*2u);var b=nodeFrom(i*2u+1u);
 let separate=a.v.w>0.&&b.v.w>0.&&max(a.damage.w,b.damage.w)>=params.motion.w&&min(a.damage.z/a.v.w,b.damage.z/b.v.w)>.03;
 if(!separate){a.v+=b.v;a.damage.z+=b.damage.z;a.phase+=b.phase;a.normal+=b.normal;b=Node(vec4f(0),vec4f(0),vec4f(0),vec4f(0));}
 if(a.v.w>0.){a.v=vec4f(a.v.xyz/a.v.w,a.v.w);a.phase.z/=max(a.phase.y,1e-20);}
 if(b.v.w>0.){b.v=vec4f(b.v.xyz/b.v.w,b.v.w);b.phase.z/=max(b.phase.y,1e-20);}
 if(separate){
  var n=a.normal.xyz/max(length(a.normal.xyz),1e-20)-b.normal.xyz/max(length(b.normal.xyz),1e-20);
  n/=max(length(n),1e-20);let relative=b.v.xyz-a.v.xyz;let reduced=a.v.w*b.v.w/(a.v.w+b.v.w);
  let impulse=max(0.,-dot(relative,n))*reduced;let tangent=relative-dot(relative,n)*n;
  let friction=min(params.motion.z*impulse,reduced*length(tangent))*tangent/max(length(tangent),1e-20);
  let J=impulse*n-friction;a.v=vec4f(a.v.xyz-J/a.v.w,a.v.w);b.v=vec4f(b.v.xyz+J/b.v.w,b.v.w);
  a.normal.w=1.;b.normal.w=1.;atomicAdd(&diagnostics[4],1u);
 }
 let pos=positionOfNode(i);
 let wallHigh=gridShape()-2*gridPadding()-vec3i(2);
 for(var k=0;k<2;k++){
  var n=a;if(k==1){n=b;}
  if(n.v.w>0.){
   n.v.y-=params.time.x*params.motion.x;n.v=vec4f(n.v.xyz*exp(-params.motion.y*params.time.x),n.v.w);
   if(transferNodeHeight(i)<=3){
    if(params.heat.w>.5){n.v=vec4f(0,0,0,n.v.w);}
    else if(params.domain.w!=0u&&n.v.y<0.){
     let tangent=n.v.xz;
     let speed=length(tangent);
     let normalChange=-n.v.y;
     let friction=min(speed,params.pose.z*normalChange);
     let remaining=tangent*(1.-friction/max(speed,1e-20));
     n.v=vec4f(remaining.x,0.,remaining.y,n.v.w);
     atomicAdd(&diagnostics[14],1u);
    }
   }
   if(params.domain.z!=0u){
    for(var axis=0u;axis<select(3u,2u,planeStrain());axis++){
     if(pos[axis]<2&&n.v[axis]<0.){
      n.v[axis]=0.;
      atomicAdd(&diagnostics[8u+2u*axis],1u);
     }else if(pos[axis]>=wallHigh[axis]&&n.v[axis]>0.){
      n.v[axis]=0.;
      atomicAdd(&diagnostics[9u+2u*axis],1u);
     }
    }
   }
  }else{n.phase=vec4f(1,0,1,0);}
  nodes[i*2u+u32(k)]=n;
 }
}
// Diffusion on the persistent reference material lattice (spacing .5).
// Reference thermal connectivity is retained after mechanical separation.
fn surfaceExposure(rest:vec2f)->f32 {
 if(params.pose.w==0.){return 1.;}
 // Crossed waves give the boundary different cooling patches at a fixed
 // material scale, with no variation prescribed through the thickness.
 let reference=vec2f(rest.x,select(rest.y,3.25,planeStrain()));
 let surface=(reference-3.)*params.exposure.x+3.+params.exposure.yz;
 if(params.edges.y!=0u){
  let mid=vec2f(3.)+.25*vec2f(f32(params.dims.y),f32(params.span.y));let rel=reference-mid;
  let anchor=(mid-3.)*params.exposure.x+3.+params.exposure.yz;
  let ka=vec2f(1.87,.71);let kb=vec2f(-.63,1.53);let kc=vec2f(1.29,-1.11);
  let sum=sin(dot(rel,tileWave(ka*params.exposure.x))+dot(anchor,ka))
         +sin(dot(rel,tileWave(kb*params.exposure.x))+dot(anchor,kb)+.8)
         +sin(dot(rel,tileWave(kc*params.exposure.x))+dot(anchor,kc)+1.9);
  return 1.+params.pose.w*sum/3.;
 }
 let a=sin(dot(surface,vec2f(1.87,.71)));
 let b=sin(dot(surface,vec2f(-.63,1.53))+.8);
 let c=sin(dot(surface,vec2f(1.29,-1.11))+1.9);
 return 1.+params.pose.w*(a+b+c)/3.;
}
// Reconstruct the coarse cell temperature at the center of a fine subface.
// Opposite offsets cancel exactly in the coarse face average. Limiting the
// slopes flattens extrema and preserves a lateral affine field in the interior.
fn coarseFaceTemperature(fine:vec3u)->f32 {
 let center=vec3i(vec3u(fine.x&~1u,fine.y,fine.z&~1u));
 let T=particles[materialId(vec3u(center))].v.w;
 var result=T;
 for(var axis=0;axis<=2;axis+=2){
  let extent=select(i32(params.dims.y),i32(params.span.y),axis==2);
  var left=center;var right=center;left[axis]-=2;right[axis]+=2;
  if(periodicXZ()){left[axis]=wrapped(left[axis],extent);right[axis]=wrapped(right[axis],extent);}
  else if(left[axis]<0||right[axis]>=extent){continue;}
  let a=T-particles[materialId(vec3u(left))].v.w;
  let b=particles[materialId(vec3u(right))].v.w-T;
  if(a*b>0.){result+=select(-.25,.25,(fine[axis]&1u)==1u)*sign(a)*min(abs(a),abs(b));}
 }
 return result;
}
@compute @workgroup_size(128) fn heatStep(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}let n=params.dims.y;let height=params.dims.w;
 let coordinates=materialCell(i);
 let T=particles[i].v.w;
 if(params.front.x>0.){
  // Evaluate at the next material time and at the center of the reference cell.
  let front=(control[1].x+params.time.x)*params.front.x;
  let depth=(f32(height-coordinates.y)-.5)*.5;
  let nextT=smoothstep(0.,1.,1.+(depth-front)/params.front.y);
  thermalDelta[i]=nextT-T;
  return;
 }
 let strides=vec3u(1u,n,n*height);
 let extent=vec3u(n,height,params.span.y);
 var rate=0.;
 if(windowed){rate=windowHeatRate(coordinates,T);}
 else if(params.layer.x!=0u||periodicXZ()){
  // Finite-volume flux on the reference material. A coarse horizontal face
  // shares its vertical flux equally across four fine neighbors.
  let pitch=select(1,2,coordinates.y<bulkLayers());
  for(var axis=0;axis<3;axis++){for(var sign=-1;sign<=1;sign+=2){
   var c=vec3i(coordinates);let width=i32(extent[axis]);
   if(axis==1){
    c.y+=sign;if(c.y<0||c.y>=width){continue;}
    if(pitch==2&&u32(c.y)>=bulkLayers()){
     for(var dz=0;dz<2;dz++){for(var dx=0;dx<2;dx++){
      rate+=params.heat.x*(particles[materialId(vec3u(c+vec3i(dx,0,dz)))].v.w-T);
     }}
    }else if(pitch==1&&u32(c.y)<bulkLayers()){
     rate+=4.*params.heat.x*(coarseFaceTemperature(vec3u(c))-T);
    }else{rate+=4.*params.heat.x*(particles[materialId(vec3u(c))].v.w-T);}
   }else{
    c[axis]+=pitch*sign;
    if(periodicXZ()){c[axis]=wrapped(c[axis],width);}else if(c[axis]<0||c[axis]>=width){continue;}
    rate+=4.*params.heat.x/f32(pitch*pitch)*(particles[materialId(vec3u(c))].v.w-T);
   }
  }}
 }else{
 for(var axis=0;axis<select(3,2,planeStrain());axis++){
  if(coordinates[axis]>0){rate+=4.*params.heat.x*(particles[i-strides[axis]].v.w-T);}
  if(coordinates[axis]+1u<extent[axis]){rate+=4.*params.heat.x*(particles[i+strides[axis]].v.w-T);}
 }
 }
 if(coordinates.y+1u==height){
  rate+=params.heat.y*surfaceExposure(particles[i].rest.xz)*(params.heat.z-T);
 }
 let delta=params.time.x*rate;let nextT=T+delta;
 if(!(nextT>=-.000001&&nextT<=1.000001)){atomicAdd(&diagnostics[2],1u);return;}
 thermalDelta[i]=delta;
}
@compute @workgroup_size(128) fn updateStrength(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z){return;}let r=particles[i].rest.xyz;
 particles[i].history.w=strengthAt(r);
}
@compute @workgroup_size(128) fn phaseSeed(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=arrayLength(&cg)){return;}let c=nodes[i].phase.z;cg[i]=vec4f(c,0,c,0);
}
@compute @workgroup_size(128) fn matrixGather(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}let p=particles[i];let base=vec3i(floor(p.x.xyz-.5));let f=p.x.xyz-vec3f(base);var g=vec3f(0);
 if(windowed){prepareWindow(p.x.xyz);}
 for(var z=0;z<zStencilSize();z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){let o=vec3i(x,y,z);let sample=transfer(p.x.xyz,base,f,o);g+=sample.dw*cg[fieldFor(p,sample.id)].z;}}}
 gradients[i]=vec4f(g*(4.*params.fracture.x*params.fracture.x*p.history.z*determinant(particleF(p))),0);
}
@compute @workgroup_size(128) fn matrixScatter(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}let p=particles[i];let base=vec3i(floor(p.x.xyz-.5));let f=p.x.xyz-vec3f(base);
 if(windowed){prepareWindow(p.x.xyz);}
 for(var z=0;z<zStencilSize();z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){
  let o=vec3i(x,y,z);let sample=transfer(p.x.xyz,base,f,o);let v=dot(gradients[i].xyz,sample.dw);
  if(v!=0.){phaseAdd(&matrixAcc[fieldFor(p,sample.id)],v);}
 }}}
}
fn appliedPhase(i:u32, direction:f32)->f32 {
 return nodes[i].phase.x*direction+bitcast<f32>(atomicLoad(&matrixAcc[i]));
}
@compute @workgroup_size(128) fn phaseStart(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;
 if(i>=arrayLength(&cg)){return;}
 let x=cg[i].x;
 let r=nodes[i].phase.y-appliedPhase(i,cg[i].z);
 cg[i]=vec4f(x,r,r/max(nodes[i].phase.x,1e-20),0);
}
var<workgroup> sums:array<vec4f,128>;
fn writePhasePartial(lane:u32, group:u32, value:vec4f) {
 sums[lane]=value;
 workgroupBarrier();
 for(var stride=64u;stride>0u;stride/=2u){
  if(lane<stride){sums[lane]+=sums[lane+stride];}
  workgroupBarrier();
 }
 if(lane==0u){partials[group]=sums[0];}
}
@compute @workgroup_size(128) fn dotPA(@builtin(global_invocation_id) gid:vec3u,@builtin(local_invocation_id) lid:vec3u,@builtin(workgroup_id) group:vec3u){
 let i=gid.x;
 var value=vec4f(0);
 if(i<arrayLength(&cg)){
  let s=cg[i];
  let applied=appliedPhase(i,s.z);
  cg[i].w=applied;
  value=vec4f(s.y*s.y/max(nodes[i].phase.x,1e-20),s.z*applied,0,0);
 }
 writePhasePartial(lid.x,group.x,value);
}
@compute @workgroup_size(128) fn reducePA(@builtin(local_invocation_id) lid:vec3u){
 var v=vec4f(0);for(var i=lid.x;i<arrayLength(&partials);i+=128u){v+=partials[i];}
 sums[lid.x]=v;workgroupBarrier();for(var stride=64u;stride>0u;stride/=2u){if(lid.x<stride){sums[lid.x]+=sums[lid.x+stride];}workgroupBarrier();}if(lid.x==0u){control[0]=sums[0];}
}
@compute @workgroup_size(128) fn phaseUpdate(@builtin(global_invocation_id) gid:vec3u,@builtin(local_invocation_id) lid:vec3u,@builtin(workgroup_id) group:vec3u){
 let i=gid.x;
 var value=vec4f(0);
 if(i<arrayLength(&cg)){
  var alpha=0.;
  if(control[0].x>1e-14&&control[0].y>1e-14){alpha=control[0].x/control[0].y;}
  let s=cg[i];
  let r=s.y-alpha*s.w;
  cg[i]=vec4f(s.x+alpha*s.z,r,s.z,s.w);
  value.x=r*r/max(nodes[i].phase.x,1e-20);
 }
 writePhasePartial(lid.x,group.x,value);
}
@compute @workgroup_size(128) fn reduceR(@builtin(local_invocation_id) lid:vec3u){
 var v=0.;for(var i=lid.x;i<arrayLength(&partials);i+=128u){v+=partials[i].x;}
 sums[lid.x]=vec4f(v,0,0,0);workgroupBarrier();for(var stride=64u;stride>0u;stride/=2u){if(lid.x<stride){sums[lid.x]+=sums[lid.x+stride];}workgroupBarrier();}if(lid.x==0u){control[0].z=sums[0].x;}
}
@compute @workgroup_size(128) fn phaseDirection(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=arrayLength(&cg)){return;}let beta=control[0].z/max(control[0].x,1e-30);cg[i].z=cg[i].y/max(nodes[i].phase.x,1e-20)+beta*cg[i].z;
}
@compute @workgroup_size(128) fn gather(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=params.dims.z||broken()){return;}var p=particles[i];let base=vec3i(floor(p.x.xyz-.5));let f=p.x.xyz-vec3f(base);
 if(windowed){prepareWindow(p.x.xyz);}
 let invD=inverseMoment(base,f);var velocity=vec3f(0);var C=mat3x3f(vec3f(0),vec3f(0),vec3f(0));var L=C;let heat=${bake?'select(thermalDelta[i],0.,params.onset.z>0.)':'thermalDelta[i]'};var damage=0.;
 for(var z=0;z<zStencilSize();z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){
  let o=vec3i(x,y,z);let sample=transfer(p.x.xyz,base,f,o);let j=fieldFor(p,sample.id);let n=nodes[j];let w=sample.w;let dw=sample.dw;
  // Transfer damage so an exactly intact field stays intact in f32.
  velocity+=w*n.v.xyz;C+=w*outer(n.v.xyz,sample.delta*invD);L+=outer(n.v.xyz,dw);damage+=w*(1.-cg[j].x);
 }}}
 if(planeStrain()){
  velocity.z=0.;
  C=mat3x3f(vec3f(C[0].xy,0),vec3f(C[1].xy,0),vec3f(0));
  L=mat3x3f(vec3f(L[0].xy,0),vec3f(L[1].xy,0),vec3f(0));
 }
 ${bake?`let baseIntact=select(p.history.x,acceptedHistory[i].x,params.onset.z>0.);
 let trialIntact=stoneIntact(baseIntact,1.-damage);
 if(params.onset.z==2.){thermalDelta[i]=abs(trialIntact-p.history.x);return;}`:''}
 let F=(stoneIdentity()+params.time.x*L)*particleF(p);let x=p.x.xyz+params.time.x*velocity;
 if(!validF(F)){atomicAdd(&diagnostics[0],1u);return;}
 let newBase=vec3i(floor(x-.5));if(!inside(newBase)||!inside(newBase+vec3i(2))){atomicAdd(&diagnostics[1],1u);return;}
 if(!(all(abs(velocity)<vec3f(3.4e38))&&abs(p.v.w+heat)<3.4e38)){atomicAdd(&diagnostics[2],1u);return;}
 p.x=vec4f(x,p.x.w);p.v=vec4f(velocity,p.v.w+heat);p.f0=vec4f(F[0],p.f0.w);p.f1=vec4f(F[1],0);p.f2=vec4f(F[2],p.f2.w);
 p.c0=vec4f(C[0],0);p.c1=vec4f(C[1],0);p.c2=vec4f(C[2],0);
 if(params.init.w>.5){p.history.x=${bake?'select(trialIntact,mix(p.history.x,trialIntact,params.onset.w),params.onset.z==1.)':'stoneIntact(p.history.x,1.-damage)'};}particles[i]=p;
}
@compute @workgroup_size(128) fn finishStep(@builtin(global_invocation_id) gid:vec3u){
 if(gid.x!=0u||broken()){return;}atomicAdd(&diagnostics[6],1u);control[1].x+=params.time.x;
}
${bake?BAKE_KERNELS:''}
`;}
export const THERMAL_MPM_WGSL=thermalMpmSource();
