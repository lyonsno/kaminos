export const coastalWearShader = /* wgsl */ `
// One workgroup clips one developed column. This is a reduced exposure model:
// a sheltered wall receives less incident work. A local threshold releases a chip.
struct Vertex { p: vec4f, color: vec4f }
struct Settings { incoming: vec2f, exposure: f32, spacing: f32 }
@group(0) @binding(0) var<uniform> settings: Settings;
@group(0) @binding(1) var<storage,read> columns: array<vec4u>;
@group(0) @binding(2) var<storage,read> walls: array<vec4f>;
@group(0) @binding(3) var<storage,read> source: array<Vertex>;
@group(0) @binding(4) var<storage,read_write> output: array<Vertex>;
@group(0) @binding(5) var<storage,read_write> observations: array<vec4f>;

var<workgroup> normal: vec3f;
var<workgroup> incision: f32;
var<workgroup> offset: f32;
var<workgroup> summary: array<vec4f,64>;

fn crossing(a: Vertex,b: Vertex,da: f32,db: f32)->Vertex {
 let t=da/(da-db);
 return Vertex(mix(a.p,b.p,t),mix(a.color,b.color,t));
}

@compute @workgroup_size(64)
fn wear(@builtin(workgroup_id) group: vec3u,@builtin(local_invocation_index) lane: u32){
 let id=group.x;
 let col=columns[id]; // first triangle, count, first directed wall, wall count
 if(lane==0u){
  var flux=0.; var face=settings.incoming;
  for(var i=0u;i<col.w;i++){
   let w=walls[col.z+i];
   let incidence=max(0.,dot(w.xy,settings.incoming));
   let exposure=.12+.88*smoothstep(-.04,.34,w.z/settings.spacing);
   let local=incidence*exposure;
   if(local>flux){flux=local;face=w.xy;}
  }
  // Tilt the cut toward the incident bearing along the selected ledge.
  let direction=normalize(.45*face+.55*settings.incoming);
  normal=vec3f(direction.x*.80,1.,direction.y*.80);
  let dose=settings.exposure*flux;
  let chipped=dose>=1.;
  incision=settings.spacing*(.15*(1.-exp(-dose)) + select(0.,.25,chipped));
  observations[id]=vec4f(flux,dose,select(0.,1.,chipped),0.);
 }
 workgroupBarrier();
 var peak=-1e30; var foot=-1e30;
 for(var i=lane;i<col.y*3u;i+=64u){
  let p=source[3u*col.x+i].p.xyz;let s=dot(normal,p);
  peak=max(peak,s);if(p.y==0.){foot=max(foot,s);}
 }
 summary[lane]=vec4f(peak,foot,0.,0.);
 workgroupBarrier();
 if(lane==0u){
  var m=summary[0].xy;
  for(var k=1u;k<64u;k++){m=max(m,summary[k].xy);}
  offset=m.x-min(incision,max(0.,.9*(m.x-m.y)));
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
  observations[id].w=summary[0].w;
 }
 workgroupBarrier();
 storageBarrier();
 if(summary[0].w<=0.){return;}
 let center=vec4f(summary[0].xyz/summary[0].w,1.);
 for(var i=lane;i<col.y;i+=64u){
  let out=9u*(col.x+i)+6u;
  if(output[out+1u].p.w==0.){continue;}
  let tint=source[3u*col.x].color*select(1.,1.28,observations[id].z>0.);
  output[out]=Vertex(center,tint);output[out+1u].color=tint;output[out+2u].color=tint;
 }
}
`;
