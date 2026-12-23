export const coastalWearShader = /* wgsl */ `
// The exposed rim of a column is the intersection of its developed stone
// with one advancing fracture plane. The wave solve and the mesh use the
// same half-space. Never clip a previous frame's triangle soup again.
struct Rim { a: vec4f, b: vec4f, acrossA: vec4f, acrossB: vec4f }
struct Lip {
 cut: vec4f,       // outward normal and offset, zero until first contact
 support: vec4f,   // original peak, maximum incision
 result: vec4f,    // last flux, accumulated dose, fracture, cap perimeter
 contact: vec4f,   // directed wall + 1, flux due to lost shelter, first wave start, break exposure
}
struct Vertex { p: vec4f, color: vec4f }
struct Settings { incoming: vec2f, exposure: f32, spacing: f32 }
@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var<storage,read> columns: array<vec4u>;
@group(0) @binding(2) var<storage,read> walls: array<vec4f>;
@group(0) @binding(3) var<storage,read> source: array<Vertex>;
@group(0) @binding(4) var<storage,read_write> output: array<Vertex>;
@group(0) @binding(5) var<storage,read_write> lips: array<Lip>;
@group(0) @binding(6) var<storage,read> rims: array<Rim>;

var<workgroup> normal: vec3f;
var<workgroup> packet: f32;
var<workgroup> offset: f32;
var<workgroup> summary: array<vec4f,64>;

fn crossing(a: Vertex,b: Vertex,da: f32,db: f32)->Vertex {
 let t=da/(da-db);
 return Vertex(mix(a.p,b.p,t),mix(a.color,b.color,t));
}

fn removed(cut:vec4f, p:vec3f)->f32{
 return clamp(dot(cut.xyz,p)-cut.w,0.,p.y);
}

fn transmission(rise:f32)->f32{
 // A crest can wash over a nearly level step but cannot pass through a tall one.
 return .12*smoothstep(-.04,0.,rise)+.88*smoothstep(-.04,.34,rise);
}

fn incident(id:u32,wall:u32)->vec2f{
 let w=walls[wall];let rim=rims[wall];
 let facing=dot(w.xy,settings.incoming);
 if(facing<=0.){return vec2f(0.);}
 var other=vec4f(0.);
 if(rim.a.w>=0.){other=lips[u32(rim.a.w)].cut;}
 // Integrate the aperture along the paired ledge. Measure against the
 // untouched blocker too, to distinguish unmasking from direct exposure.
 var sum=vec2f(0.);
 for(var i=0u;i<8u;i++){
  let t=(f32(i)+.5)/8.;
  let ownLoss=removed(lips[id].cut,mix(rim.a.xyz,rim.b.xyz,t));
  let lost=removed(other,mix(rim.acrossA.xyz,rim.acrossB.xyz,t));
  let rise=(w.z-ownLoss)/settings.spacing;
  let open=transmission(rise+lost/settings.spacing);
  sum+=vec2f(open,open-transmission(rise));
 }
 return (facing/8.)*sum;
}

// One synchronized group advances the small periodic patch. Each lane
// may own several stones. All read the previous crest before any cut moves.
@compute @workgroup_size(64)
fn waves(@builtin(local_invocation_index) lane:u32){
 var elapsed=0.;
 let count=arrayLength(&columns);
 loop{
  var interval=settings.exposure-elapsed;
  for(var id=lane;id<count;id+=64u){
   let col=columns[id];
   var hit=lips[id].contact;
   var drive=vec2f(0.);
   if(hit.x>0.){
    // Hold the first loaded plane, so a different wall cannot grow rock back.
    drive=incident(id,u32(hit.x)-1u);
   }else{
    for(var i=0u;i<col.w;i++){
     let wall=col.z+i;
     let f=incident(id,wall);
     if(f.x>drive.x){drive=f;hit.x=f32(wall+1u);hit.z=elapsed;}
    }
   }
   hit.y=drive.y;
   lips[id].contact=hit;
   lips[id].result.x=drive.x;
   let dose=lips[id].result.y;
   if(drive.x>0. && 1.-exp(-dose)<1.){
    // Resolve active crests individually. Approximate quiet runs in whole
    // waves of at most .05 work, always stopping on the wave of a break.
    interval=min(interval,max(1.,floor(.05/drive.x)));
    if(dose<1.){interval=min(interval,max(1.,ceil((1.-dose)/drive.x)));}
   }
  }
  summary[lane].x=interval;
  workgroupBarrier();
  storageBarrier();
  if(lane==0u){
   for(var i=1u;i<64u;i++){interval=min(interval,summary[i].x);}
   packet=interval;
  }
  let amount=workgroupUniformLoad(&packet);
  for(var id=lane;id<count;id+=64u){
   var lip=lips[id];
   if(lip.result.x==0.){continue;}
   if(lip.result.y==0.){
    let wall=u32(lip.contact.x)-1u;
    // An inclined flake across the loaded rim. Following the wall keeps
    // the cut on that joint even for glancing incidence.
    let dir=walls[wall].xy;
    let n=vec3f(.40*dir.x,1.,.40*dir.y);
    let col=columns[id];
    var peak=-1e30;var foot=-1e30;
    for(var i=0u;i<col.y*3u;i++){
     let p=source[3u*col.x+i].p.xyz;let s=dot(n,p);
     peak=max(peak,s);if(p.y==0.){foot=max(foot,s);}
    }
    lip.support=vec4f(peak,max(0.,.9*(peak-foot)),0.,0.);
    lip.cut=vec4f(n,peak);
   }
   let dose=lip.result.y+amount*lip.result.x;
   if(lip.result.y<1. && dose>=1.){
    lip.contact.w=elapsed+(1.-lip.result.y)/lip.result.x;
    lip.result.z=1.;
   }
   lip.result.y=dose;
   let incision=settings.spacing*(.15*(1.-exp(-dose))+.25*lip.result.z);
   lip.cut.w=lip.support.x-min(incision,lip.support.y);
   lips[id]=lip;
  }
  storageBarrier();
  if(amount>=settings.exposure-elapsed){break;}
  elapsed+=amount;
 }
}

@compute @workgroup_size(64)
fn wear(@builtin(workgroup_id) group: vec3u,@builtin(local_invocation_index) lane: u32){
 let id=group.x;
 let col=columns[id];
 if(lane==0u){
  normal=lips[id].cut.xyz;
  offset=lips[id].cut.w;
 }
 workgroupBarrier();
 // Store the original clipped triangles and their actual cut segments.
 // The segment endpoints subsequently close the exposed fracture face.
 var total=vec4f(0.);
 for(var i=lane;i<col.y;i+=64u){
  let first=3u*(col.x+i);let out=3u*first;
  var poly: array<Vertex,4>;var count=0u;var entry: Vertex;var exitPoint: Vertex;
  var entering=false;var exiting=false;
  for(var k=0u;k<3u;k++){
   let a=source[first+k];let b=source[first+(k+1u)%3u];
   let da=dot(normal,a.p.xyz)-offset;let db=dot(normal,b.p.xyz)-offset;
   if(da<=0.){poly[count]=a;count++;}
   if((da<=0.)!=(db<=0.)){
    let hit=crossing(a,b,da,db);poly[count]=hit;count++;
    if(da>0.){entry=hit;entering=true;}else{exitPoint=hit;exiting=true;}
   }
  }
  if(count>=3u){output[out]=poly[0];output[out+1u]=poly[1];output[out+2u]=poly[2];}
  if(count==4u){output[out+3u]=poly[0];output[out+4u]=poly[2];output[out+5u]=poly[3];}
  if(entering && exiting){
   let len=distance(entry.p.xyz,exitPoint.p.xyz);
   if(len>0.){
    total+=vec4f(.5*(entry.p.xyz+exitPoint.p.xyz),1.)*len;
    output[out+7u]=entry;output[out+8u]=exitPoint;
   }
  }
 }
 summary[lane]=total;
 workgroupBarrier();
 if(lane==0u){
  for(var i=1u;i<64u;i++){summary[0]+=summary[i];}
  lips[id].result.w=summary[0].w;
 }
 workgroupBarrier();
 storageBarrier();
 if(summary[0].w<=0.){return;}
 let center=vec4f(summary[0].xyz/summary[0].w,1.);
 for(var i=lane;i<col.y;i+=64u){
  let out=9u*(col.x+i)+6u;
  if(output[out+1u].p.w==0.){continue;}
  let tint=source[3u*col.x].color*select(1.,1.28,lips[id].result.z>0.);
  output[out]=Vertex(center,tint);output[out+1u].color=tint;output[out+2u].color=tint;
 }
}
`;
