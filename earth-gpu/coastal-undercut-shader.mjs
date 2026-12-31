// The directed edge runs from A to B. Station n faces N-1-n of the twin.
// One interval owns the prism between two radial cross sections. Stations
// continue around the corners of the column, including its sheltered side.
export const stations=16, crestsPerDispatch=128;
export const stoneSlots=21, chipSlots=16;
export const undercutShader=/* wgsl */`
const N=${stations}u;
const ROCK=${stoneSlots*3}u;
const CHIP=${chipSlots*3}u;
struct Settings { incoming: vec2f, storm:f32, spacing:f32 }
struct Wall {
 center:vec4f, // cap center and depth to the bottom of the collar
 outer:vec4f, // A at the outside of the bevel, and arc length
 wave:vec4f,  // outward direction, original rise above neighbor, column id
 tint:vec4f,
 links:vec4u, // prev wall, next wall, twin + 1 or zero, first wall on column
}
struct Station {
 dose:f32, flux:f32, extra:f32, first:f32,
 wear:f32, impact:f32, strength:f32, stress:f32,
 broken:f32, release:u32, work:f32, notch:f32,
 foot:f32, recession:f32, stumpDose:f32, time:f32,
 snapshot:vec4f, // both ends of the loose stone at the moment of failure
}
struct Body {
 center:vec4f, inertia:mat3x3f, impulse:vec4f, angular:vec4f,
 offset:vec4f, orientation:vec4f, velocity:vec4f, omega:vec4f,
}
struct Vertex { pos:vec4f, rgb:vec4f }
@group(0) @binding(0) var<uniform> cfg:Settings;
@group(0) @binding(1) var<storage,read> walls:array<Wall>;
@group(0) @binding(2) var<storage,read_write> rim:array<Station>;
@group(0) @binding(3) var<storage,read_write> mesh:array<Vertex>;
@group(0) @binding(4) var<storage,read_write> chips:array<Vertex>;
@group(0) @binding(5) var<storage,read_write> flights:array<Body>;

fn next(i:u32)->u32{
 if(i%N==N-1u){return walls[i/N].links.y*N;}
 return i+1u;
}
fn prev(i:u32)->u32{
 if(i%N==0u){return (walls[i/N].links.x+1u)*N-1u;}
 return i-1u;
}
fn stepAround(i:u32,forward:bool)->u32{
 return select(prev(i),next(i),forward);
}
fn lengthAt(i:u32)->f32{return walls[i/N].outer.w/f32(N);}
fn outside(i:u32)->vec3f{
 let w=walls[i/N];
 return mix(w.outer.xyz,walls[w.links.y].outer.xyz,f32(i%N)/f32(N));
}
// Material texture is fixed to the stone, independent of wave count or
// bearing. Linear interpolation between grains keeps nearby strengths related.
fn grain(p:vec2i)->f32{
 var h=(u32(p.x)*1597334677u) ^ (u32(p.y)*3812015801u);
 h=(h^(h>>16u))*2246822519u;
 return f32((h^(h>>13u))&65535u)/65535.;
}
fn mineral(x:vec2f)->f32{
 let v=vec2i(floor(x));let t=fract(x);
 return mix(mix(grain(v),grain(v+vec2i(1,0)),t.x),
            mix(grain(v+vec2i(0,1)),grain(v+vec2i(1,1)),t.x),t.y);
}
fn transmission(rise:f32)->f32{
 return .12*smoothstep(-.04,0.,rise)+.88*smoothstep(-.04,.34,rise);
}
// At the full outside radius the top intercept is the worn bevel or,
// after release, the sill below the notch. Same two heights as profile().
fn shoulder(i:u32)->f32{
 return walls[i/N].center.w*(.078125+.245*rim[i].wear);
}
fn sill(i:u32)->f32{
 return walls[i/N].center.w*(.82+.09*(rim[i].strength-1.)+.5*rim[i].recession);
}
fn loss(i:u32)->f32{
 let j=next(i);
 let low=select(shoulder(i)+shoulder(j),sill(i)+sill(j),rim[i].broken>0.);
 return .5*low-.078125*walls[i/N].center.w;
}
fn incident(i:u32)->vec2f{
 let w=walls[i/N];let facing=max(0.,dot(cfg.incoming,w.wave.xy));
 // After the overhang departs the incoming crest can still hit the
 // inset face. Its outer sill is what shelters the opposite ledge.
 let topLoss=select(loss(i),0.,rim[i].broken>0.);
 let rise=(w.wave.z-topLoss)/cfg.spacing;
 var cleared=0.;
 if(w.links.z!=0u){cleared=loss(w.links.z*N-1u-i%N)/cfg.spacing;}
 let direct=transmission(rise);
 let flux=transmission(rise+cleared);
 return facing*vec2f(flux,flux-direct);
}

// Nonlocal bending demand. The pressure moment on a cantilever grows
// quadratically with unsupported length. Transfer it along the still bonded
// lip, weighting by material arc length, even around an unlit corner.
fn demand(i:u32)->f32{
 let reach=.24*cfg.spacing;
 var sum=rim[i].work*lengthAt(i);
 var weight=lengthAt(i);
 for(var side=0u;side<2u;side++){
  var d=.5*lengthAt(i);
  var k=stepAround(i,side==0u);
  while(k!=i && d<reach && rim[k].broken==0.){
   let len=lengthAt(k);
   let a=len*max(0.,1.-(d+.5*len)/reach);
   sum+=a*rim[k].work;
   weight+=a;d+=len;k=stepAround(k,side==0u);
  }
 }
 return sum/(weight*rim[i].strength);
}

fn detach(i:u32,wave:f32,piece:u32){
 let j=next(i);
 rim[i].broken=wave;rim[i].release=piece;rim[i].impact=rim[i].flux;
 rim[i].snapshot=vec4f(rim[i].wear,rim[i].foot,rim[j].wear,rim[j].foot);
}

// One writer per column. A fresh tear can run along contiguous strained
// bonds at lower cost than nucleation. An ineligible span stops the tear. Previous fractures also stop propagation.
fn release(first:u32,wave:f32){
 var i=first;
 loop{
  if(rim[i].broken==0. && rim[i].stress>=1.){
   let piece=i+1u;
   detach(i,wave,piece);
   for(var side=0u;side<2u;side++){
    var k=stepAround(i,side==0u);
    while(rim[k].broken==0. && rim[k].stress>=.21){
     detach(k,wave,piece);
     k=stepAround(k,side==0u);
    }
   }
  }
  i=next(i);if(i==first){break;}
 }
}

var<workgroup> advancing:atomic<u32>;
var<workgroup> running:u32;
var<workgroup> elapsed:f32;
@compute @workgroup_size(128)
fn storm(@builtin(local_invocation_index) lane:u32){
 let count=arrayLength(&rim);
 if(lane==0u){elapsed=rim[0].time;}
 var t=workgroupUniformLoad(&elapsed);
 if(t>0. && t>=cfg.storm){return;}
 let stop=t+${crestsPerDispatch}.;
 if(t==0.){for(var i=lane;i<count;i+=128u){
  let p=outside(i).xz/cfg.spacing;
  rim[i].strength=.63+.5*mineral(7.*p)+.24*mineral(26.*p);
 }}
 storageBarrier();
 // First half of each inter-crest interval is backwash. The loose
 // stone clears the joint before the next half applies any new work.
 let exposure=floor(cfg.storm)+max(0.,2.*fract(cfg.storm)-1.);
 loop{
  let dt=min(1.,exposure-t);
  if(lane==0u){atomicStore(&advancing,0u);}
  workgroupBarrier();
  for(var i=lane;i<count;i+=128u){
   var flow=vec2f(0.);
   if(dt>0.){flow=incident(i);}
   rim[i].flux=flow.x;rim[i].extra=flow.y;
   if(flow.x>0.){
    if(rim[i].broken>0.){
     let old=rim[i].stumpDose;
     rim[i].stumpDose=old+dt*flow.x;
     // This dose feeds the two endpoints i and j. A boundary
     // shared with intact rock stays fixed until that neighbor tears.
     let j=next(i);
     let left=rim[prev(i)].broken>0. && rim[i].recession<.1;
     let right=rim[j].broken>0. && rim[j].recession<.1;
     if(rim[i].stumpDose>old && (left||right)){atomicStore(&advancing,1u);}
     continue;
    }
    let prior=rim[i].dose;
    if(prior==0.){rim[i].first=t;}
    rim[i].dose=prior+dt*flow.x;
    if(rim[i].dose>prior){atomicStore(&advancing,1u);}
   }
  }
  storageBarrier();
  workgroupBarrier();
  // Adjacent spans share their boundary. Keep wearing a surviving
  // bridge, even when both neighbors have gone. Released faces use
  // snapshots so a later wave can never reshape a fragment in flight.
  for(var i=lane;i<count;i+=128u){
   let p=prev(i);
   if(rim[i].broken==0. || rim[p].broken==0.){
    let dose=.5*(rim[i].dose+rim[p].dose)/rim[i].strength;
    let radius=distance(outside(i),walls[i/N].center.xyz);
    rim[i].wear=1.-exp(-1.5*dose);
    rim[i].notch=.42*radius*rim[i].wear;
    rim[i].foot=.07*radius*(1.-exp(-.65*dose));
   }else{
    let dose=.5*(rim[i].stumpDose+rim[p].stumpDose)/rim[i].strength;
    rim[i].recession=.1*(1.-exp(-.3*dose));
   }
  }
  storageBarrier();
  for(var i=lane;i<count;i+=128u){
   let arm=.5*(rim[i].notch+rim[next(i)].notch)/cfg.spacing;
   rim[i].work=36.*arm*arm*rim[i].dose;
  }
  storageBarrier();
  for(var i=lane;i<count;i+=128u){
   if(rim[i].broken==0.){rim[i].stress=demand(i);}
  }
  storageBarrier();
  // A partial crest may abrade the face. Evaluate rupture at its end.
  if(dt==1.){
   for(var w=lane;w<arrayLength(&walls);w+=128u){
    if(walls[w].links.w==w){release(w*N,t+1.);}
   }
  }
  storageBarrier();
  workgroupBarrier();
  if(lane==0u){running=atomicLoad(&advancing);}
  let activeCount=workgroupUniformLoad(&running);
  t+=dt;
  if(t>=exposure || activeCount==0u || t>=stop){
   if(lane==0u){rim[0].time=select(t,cfg.storm,t>=exposure || activeCount==0u);}
   break;
  }
 }
}

// Shared radial cross section, in order from cap center to bottom.
// The arc 1-2-3-4-5 is the overhang. The fracture joins 1 to 5.
// At 5 the wall recedes into the stone and comes back out at 6.
fn profile(i:u32,wear:f32,foot:f32,recession:f32)->array<vec3f,8>{
 let s=rim[i];let w=walls[i/N];let c=w.center.xyz;let r=outside(i)-c;
 let down=vec3f(0.,w.center.w,0.);
 let inward=.42*wear;
 let root=.69-.57*inward+.15*(s.strength-1.);
 return array<vec3f,8>(c,c+(root-recession)*r,
   c+(.895/.968)*r-.20*wear*down,
   c+r-(.078125+.245*wear)*down,
   c+r-foot*normalize(r)-(.34+.055*wear)*down,
   c+(1.-inward-recession)*r-(.575+.08*(s.strength-1.))*down,
   c+r-vec3f(0.,sill(i),0.),c+r-.92*down);
}
fn triangle(index:u32,a:vec3f,b:vec3f,c:vec3f,tint:vec3f,piece:bool){
 let rgb=vec4f(tint,1.);
 let va=Vertex(vec4f(a,1.),rgb);let vb=Vertex(vec4f(b,1.),rgb);let vc=Vertex(vec4f(c,1.),rgb);
 if(piece){chips[index]=va;chips[index+1u]=vb;chips[index+2u]=vc;}
 else{mesh[index]=va;mesh[index+1u]=vb;mesh[index+2u]=vc;}
}
fn face(index:u32,a:vec3f,b:vec3f,c:vec3f,d:vec3f,tint:vec3f,piece:bool){
 triangle(index,a,b,c,tint,piece);triangle(index+3u,a,c,d,tint,piece);
}
@compute @workgroup_size(64)
fn cut(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;if(i>=arrayLength(&rim)){return;}
 let w=walls[i/N];let j=next(i);let a=profile(i,rim[i].wear,rim[i].foot,rim[i].recession);
 let b=profile(j,rim[j].wear,rim[j].foot,rim[j].recession);
 let tint=w.tint.xyz;let piece=rim[i].release!=0u;
 let m=i*ROCK;let f=i*CHIP;
 triangle(m,a[0],b[1],a[1],1.13*tint,false);
 var ca=a;var cb=b;
 if(piece){
  let old=rim[i].snapshot;
  ca=profile(i,old.x,old.y,0.);
  cb=profile(j,old.z,old.w,0.);
 }
 for(var k=1u;k<=4u;k++){
  let index=select(m+3u,f,piece)+6u*(k-1u);
  let brightness=select(select(.83,1.,k<3u),1.13,k==1u);
  face(index,ca[k],cb[k],cb[k+1u],ca[k+1u],brightness*tint,piece);
 }
 if(piece){
  face(m+3u,a[1],b[1],b[5],a[5],1.36*tint,false);
  // Same diagonal and opposite winding on the removed fragment.
  face(f+24u,ca[1],ca[5],cb[5],cb[1],1.36*tint,true);
 }
 face(m+27u,a[5],b[5],b[6],a[6],.92*tint,false);
 face(m+33u,a[6],b[6],b[7],a[7],tint,false);
 // Stitch the fine rim to the original unsplit edge without T junctions.
 let base=walls[w.links.y].outer.xyz-vec3f(0.,w.center.w,0.);
 triangle(m+39u,a[7],b[7],base,tint,false);
 if(i%N==0u){triangle(m+42u,a[7],base,w.outer.xyz-vec3f(0.,w.center.w,0.),tint,false);}
 // End faces close the two sides of a partial release. Fragments from
 // different crests keep the common face even after both have departed.
 for(var side=0u;side<2u;side++){
  let neighbor=select(prev(i),j,side==1u);
  if(rim[neighbor].release==rim[i].release){continue;}
  let start=select(m+45u,f+30u,piece)+side*9u;
  for(var k=0u;k<3u;k++){
   if(side==0u){triangle(start+3u*k,ca[1],ca[k+2u],ca[k+3u],1.23*tint,piece);}
   else{triangle(start+3u*k,cb[1],cb[k+3u],cb[k+2u],1.23*tint,piece);}
  }
 }
}

// Integrate a rigid body from oriented tetrahedra with a shared origin.
// Unit density. Tensor, impulse and attitude all use the same rest frame.
fn outerProduct(a:vec3f)->mat3x3f{return mat3x3f(a*a.x,a*a.y,a*a.z);}
@compute @workgroup_size(64)
fn eject(@builtin(global_invocation_id) gid:vec3u){
 let i=gid.x;
 if(i>=arrayLength(&rim)||rim[i].release!=i+1u){return;}
 let piece=i+1u;
 var start=i;
 while(prev(start)!=i && rim[prev(start)].release==piece){start=prev(start);}
 var k=start;
 let origin=outside(i);
 var impulse=vec3f(0.);var torque=vec3f(0.);
 var mass=0.;var moment=vec3f(0.);var second=mat3x3f();
 loop{
  let w=walls[k/N];
  let snap=rim[k].snapshot;
  let a0=distance(outside(k),w.center.xyz)*.42*snap.x-snap.y;
  let a1=distance(outside(next(k)),w.center.xyz)*.42*snap.z-snap.w;
  let area=lengthAt(k)*.5*(a0+a1);
  let force=.82*cfg.spacing*area*rim[k].impact*vec3f(w.wave.x,1.3,w.wave.y);
  // The pressure acts on the underface of this span at release.
  let f=k*CHIP+18u;
  let arm=.25*(chips[f].pos.xyz+chips[f+1u].pos.xyz+chips[f+2u].pos.xyz+chips[f+5u].pos.xyz)-origin;
  torque+=cross(arm,force);
  impulse+=force;
  for(var j=k*CHIP;j<(k+1u)*CHIP;j+=3u){
   if(chips[j].pos.w==0.){continue;}
   let a=chips[j].pos.xyz-origin;let b=chips[j+1u].pos.xyz-origin;let c=chips[j+2u].pos.xyz-origin;
   let v=dot(a,cross(b,c))/6.;
   mass+=v;moment+=.25*v*(a+b+c);
   second+=v*.05*(outerProduct(a+b+c)+outerProduct(a)+outerProduct(b)+outerProduct(c));
  }
  k=next(k);if(k==start||rim[k].release!=piece){break;}
 }
 if(mass==0.){return;}
 let c=moment/mass;
 let covariance=sign(mass)*(second-mass*outerProduct(c));
 let trace=covariance[0].x+covariance[1].y+covariance[2].z;
 let inertia=mat3x3f(vec3f(trace,0,0),vec3f(0,trace,0),vec3f(0,0,trace))-covariance;
 let angular=torque-cross(c,impulse);
 let r0=cross(inertia[1],inertia[2]);
 let r1=cross(inertia[2],inertia[0]);
 let r2=cross(inertia[0],inertia[1]);
 let det=dot(inertia[0],r0);
 var omega=vec3f(0.);
 if(det>0.){omega=vec3f(dot(angular,r0),dot(angular,r1),dot(angular,r2))/det;}
 // A whole wave displays the just-separated state. The brief backwash
 // advances it, then exports the body with its last pose and velocity.
 let age=.16+.68*min(.5,cfg.storm-rim[i].broken);
 let offset=age*(impulse/abs(mass)-vec3f(0.,1.4*age,0.));
 let halfAngle=.5*age*length(omega);
 let rotation=vec4f(omega*(sin(halfAngle)/max(1e-20,length(omega))),cos(halfAngle));
 flights[i]=Body(vec4f(c+origin,abs(mass)),inertia,vec4f(impulse,0.),vec4f(angular,0.),
  vec4f(offset,age),rotation,vec4f(impulse/abs(mass)-vec3f(0.,2.8*age,0.),0.),vec4f(omega,0.));
}

`;
