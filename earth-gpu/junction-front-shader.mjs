// Directed wall (start, end, cell to the left, cell to the right).
export const junctionFrontShader = /* wgsl */ `
struct Cell { origin:vec2f, rest:f32, entry:u32, loaded:f32, pad0:f32, pad1:f32, pad2:f32 }
struct Config { period:f32, sidePreference:f32, dt:f32, spacing:f32, loadStart:f32, loadEnd:f32, pad0:f32, pad1:f32 }
@group(0) @binding(0) var<uniform> cfg:Config;
@group(0) @binding(1) var<storage,read_write> points:array<vec2f>;
@group(0) @binding(2) var<storage,read_write> walls:array<vec4u>;
@group(0) @binding(3) var<storage,read_write> incidence:array<vec4u>;
@group(0) @binding(4) var<storage,read_write> cells:array<Cell>;
@group(0) @binding(5) var<storage,read_write> pressure:array<f32>;
@group(0) @binding(6) var<storage,read_write> nextPoints:array<vec2f>;

@group(0) @binding(7) var<storage,read_write> iteration:array<u32>;
fn restArea(c:u32)->f32 { return mix(cells[c].rest,cells[c].loaded,smoothstep(cfg.loadStart,cfg.loadEnd,f32(iteration[0]))); }
fn wrap(x:vec2f)->vec2f { return x-cfg.period*floor(x/cfg.period+.5); }
fn cross2(a:vec2f,b:vec2f)->f32 { return a.x*b.y-a.y*b.x; }
fn share(w:vec4u,c:u32)->bool { return w.z==c||w.w==c; }
fn other(w:vec4u,c:u32)->u32 { return select(w.z,w.w,w.z==c); }
fn areaTerm(w:vec4u,c:u32,a:vec2f,b:vec2f,origin:vec2f)->f32 {
 if(!share(w,c)){return 0.;}
 return select(-.5,.5,w.z==c)*cross2(wrap(a-origin),wrap(b-origin));
}
// Walk only this cell's perimeter. Material IDs survive every exchange.
fn nextWall(e:u32,c:u32)->u32 {
 let w=walls[e];let arms=incidence[select(w.x,w.y,w.z==c)];
 for(var i=0u;i<3u;i++){if(arms[i]!=e && share(walls[arms[i]],c)){return arms[i];}}
 return e;
}
fn area(c:u32)->f32 {
 let first=cells[c].entry;var e=first;var sum=0.;var pos=vec2f(0);
 loop{let w=walls[e];let delta=select(-1.,1.,w.z==c)*wrap(points[w.y]-points[w.x]);
  sum+=.5*cross2(pos,delta);pos+=delta;e=nextWall(e,c);if(e==first){break;}}
 return sum;
}
fn areaEnergy(c:u32,a:f32)->f32 {
 let err=a-restArea(c);return 3.*err*err/(cfg.spacing*restArea(c));
}
fn preferred(w:vec4u)->f32 {return sqrt((cells[w.z].rest+cells[w.w].rest)/ (3.*sqrt(3.)));}
// Weak basalt preference. Its added tension vanishes at zero length.
fn lineEnergy(w:vec4u,dist:f32)->f32 {
 let r=preferred(w);let k=.12*r;
 return dist+cfg.sidePreference*(.5*dist*dist/r-dist+k*(1.-exp(-dist/k)));
}
fn tension(w:vec4u,dist:f32)->f32 {
 let t=dist/preferred(w);return 1.+cfg.sidePreference*(t-1.+exp(-t/.12));
}
@compute @workgroup_size(64) fn measure(@builtin(global_invocation_id) gid:vec3u){
 let c=gid.x;if(c>=arrayLength(&cells)){return;}
 pressure[c]=6.*(area(c)-restArea(c))/(cfg.spacing*restArea(c));
}
@compute @workgroup_size(64) fn moveJunction(@builtin(global_invocation_id) gid:vec3u){
 let v=gid.x;if(v>=arrayLength(&points)){return;}
 var force=vec2f(0);let arms=incidence[v];
 for(var i=0u;i<3u;i++){
  let w=walls[arms[i]];let d=wrap(points[w.y]-points[w.x]);let len=length(d);
  force+=select(-1.,1.,v==w.x)*tension(w,len)*d/max(len,1e-8*cfg.spacing);
  force-=.5*(pressure[w.z]-pressure[w.w])*vec2f(d.y,-d.x);
 }
 nextPoints[v]=wrap(points[v]+cfg.dt*force);
}
fn armFor(v:u32,skip:u32,c:u32)->u32 {
 let arms=incidence[v];
 for(var i=0u;i<3u;i++){if(arms[i]!=skip && share(walls[arms[i]],c)){return arms[i];}}
 return skip;
}
fn replaceArm(v:u32,old:u32,replacement:u32){
 for(var i=0u;i<3u;i++){if(incidence[v][i]==old){incidence[v][i]=replacement;return;}}
}
fn redirect(w:vec4u,old:u32,replacement:u32)->vec4u {
 return vec4u(select(w.x,replacement,w.x==old),select(w.y,replacement,w.y==old),w.zw);
}
fn trialPos(v:u32,ab:vec2u,a:vec2f,b:vec2f)->vec2f{
 if(v==ab.x){return a;}if(v==ab.y){return b;}return points[v];
}
// Resolve near-zero walls in a stable order. The four neighboring cells pay
// the full trial energy change, including the cost of the newborn contact.
fn tryExchange(e:u32){
 let w=walls[e];let delta=wrap(points[w.y]-points[w.x]);let len=length(delta);
 if(len>.028*cfg.spacing || len<1e-9*cfg.spacing){return;}
 let al=armFor(w.x,e,w.z);let ar=armFor(w.x,e,w.w);
 let bl=armFor(w.y,e,w.z);let br=armFor(w.y,e,w.w);
 let c=other(walls[al],w.z);let d=other(walls[bl],w.z);
 if(c==d){return;}
 let faces=vec4u(w.z,w.w,c,d);var original=vec4f(0);
 for(var f=0u;f<4u;f++){
  let id=faces[f];var wall=cells[id].entry;var sides=0u;
  loop{
   let edge=walls[wall];if(id==c && share(edge,d)){return;}
   sides++;
   wall=nextWall(wall,id);if(wall==cells[id].entry){break;}
  }
  if(f<2u && sides<=3u){return;}
  original[f]=area(id);
 }
 let armIds=array<u32,5>(e,al,ar,bl,br);
 let trial=array<vec4u,5>(vec4u(w.xy,d,c),walls[al],redirect(walls[ar],w.x,w.y),redirect(walls[bl],w.y,w.x),walls[br]);
 let mid=points[w.x]+delta*.5;
 // Try the perpendicular orientation at finite, short length.
 let offset=vec2f(-delta.y,delta.x)/len*(.012*cfg.spacing);
 let a=wrap(mid+offset);let b=wrap(mid-offset);
 var change=0.;var areas=original;
 for(var i=0u;i<5u;i++){
  let old=walls[armIds[i]];let replacement=trial[i];
  let p=points[old.x];let q=points[old.y];
  let s=trialPos(replacement.x,w.xy,a,b);let t=trialPos(replacement.y,w.xy,a,b);
  change+=lineEnergy(replacement,length(wrap(t-s)))-lineEnergy(old,length(wrap(q-p)));
  for(var f=0u;f<4u;f++){areas[f]+=areaTerm(replacement,faces[f],s,t,mid)-areaTerm(old,faces[f],p,q,mid);}
 }
 for(var f=0u;f<4u;f++){
  if(areas[f]<=0.){return;}
  change+=areaEnergy(faces[f],areas[f])-areaEnergy(faces[f],original[f]);
 }
 if(change>=-1e-6*cfg.spacing){return;}
 points[w.x]=a;points[w.y]=b;walls[e]=trial[0];walls[ar]=trial[2];walls[bl]=trial[3];
 replaceArm(w.x,ar,bl);replaceArm(w.y,bl,ar);
 if(cells[w.z].entry==e){cells[w.z].entry=al;}
 if(cells[w.w].entry==e){cells[w.w].entry=ar;}
}
@compute @workgroup_size(1) fn exchange(){
 for(var e=0u;e<arrayLength(&walls);e++){tryExchange(e);}
 iteration[0]++;
}
`;
