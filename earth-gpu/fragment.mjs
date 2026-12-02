import {makeRegionState} from './regions.mjs';
import {REGION_WGSL} from './region-shader.mjs';
import {SLAB_WGSL} from './slab-shader.mjs';
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a,b)=>a.reduce((v,x,k)=>v+x*b[k],0),sub=(a,b)=>a.map((x,k)=>x-b[k]);

export function makeFragmentState({fragment,fragmentExtent=.007,density=6500,...options}={}){
 if(!fragment||!Array.isArray(fragment.vertices)||fragment.vertices.length%3||fragment.vertices.length<12||!fragment.vertices.every(Number.isFinite)||!Array.isArray(fragment.faces)||!fragment.faces.length||!(fragmentExtent>0&&density>0&&Number.isFinite(fragmentExtent)&&Number.isFinite(density)))throw Error('A finite closed fragment hull, positive size and density are required');
 const vertices=Array.from({length:fragment.vertices.length/3},(_,i)=>fragment.vertices.slice(i*3,i*3+3));
 const lo=[0,1,2].map(k=>Math.min(...vertices.map(v=>v[k]))),hi=[0,1,2].map(k=>Math.max(...vertices.map(v=>v[k]))),extent=hi.map((x,k)=>x-lo[k]);
 if(!(Math.min(...extent)>0))throw Error('Fragment hull must enclose volume');
 let volume=0;const center=[0,0,0],planes=[],edges=new Map();
 for(const face of fragment.faces){
  if(face.length<3||!face.every(i=>Number.isSafeInteger(i)&&i>=0&&i<vertices.length))throw Error('Fragment hull face indices are invalid');
  const [a,b,c]=face.map(i=>vertices[i]),n=cross(sub(b,a),sub(c,a)),length=Math.hypot(...n);if(!(length>0))throw Error('Fragment hull face is degenerate');
  const normal=n.map(x=>x/length),d=dot(normal,a);if(vertices.some(v=>dot(normal,v)>d+Math.max(...extent)*1e-5))throw Error('Fragment hull must be convex with outward faces');planes.push([...normal,d]);
  for(let k=0;k<face.length;k++){const a=face[k],b=face[(k+1)%face.length],key=[a,b].sort((x,y)=>x-y).join(':');edges.set(key,(edges.get(key)??0)+1);}
  for(let k=1;k+1<face.length;k++){const b=vertices[face[k]],c=vertices[face[k+1]],v=dot(a,cross(b,c))/6;volume+=v;for(let j=0;j<3;j++)center[j]+=v*(a[j]+b[j]+c[j])/4;}
 }
 if(!(volume>0)||[...edges.values()].some(n=>n!==2))throw Error('Fragment hull must be a closed outward manifold');
 for(let k=0;k<3;k++)center[k]/=volume;
 const scale=fragmentExtent/Math.max(...extent),local=vertices.map(v=>sub(v,center).map(x=>x*scale)),mass=volume*scale**3*density;
 const state=makeRegionState(options),body=0,o=body*24,half=extent.map(x=>x*scale/2),im=state.massScale/mass;
 const top=state.material.nodes.reduce((y,node)=>Math.max(y,node.p[1]),0);
 const centerOffset=state.slabSize%2===0 ? .5 : 0;
 const position=[
  state.slabSize ? state.patchPitch[0]*centerOffset : .0035,
  top-Math.min(...local.map(v=>v[1]))+.001,
  state.slabSize ? state.patchPitch[1]*centerOffset : 0,
 ];
 state.floats.set([...position,im,0,0,0,1,0,0,0,0,0,0,0,0,0,0,3,.5,im/( (half[1]**2+half[2]**2)/3 ),im/( (half[0]**2+half[2]**2)/3 ),im/( (half[0]**2+half[1]**2)/3 ),mass],o);
 // The right patch is free; the new native grip holds only the fragment.
 for(const g of state.grips)if(g.region===1){const at=state.attachments.length+state.connections.length+state.grips.indexOf(g);state.linkWords[at*16+12]=0;}
 const old=state.linkWords,linkWords=new Float32Array(old.length+16);linkWords.set(old);const u=new Uint32Array(linkWords.buffer),at=old.length;u.set([body,0,0,0,0,2,1,0],at);linkWords.set(position,at+8);linkWords[at+12]=.55;state.linkWords=linkWords;
 const vertexOffset=state.triangles.length/4,planeOffset=vertexOffset+local.length,words=new Uint32Array((planeOffset+planes.length)*4),f=new Float32Array(words.buffer);words.set(state.triangles);local.forEach((v,i)=>f.set([...v,0],(vertexOffset+i)*4));planes.forEach((p,i)=>f.set([...p.slice(0,3),(p[3]-dot(p.slice(0,3),center))*scale],(planeOffset+i)*4));state.triangles=words;
 state.fragment={source:{...fragment.source},body,vertices:local.flat(),faces:fragment.faces.map(f=>[...f]),position,mass,density,scale,center,halfExtents:half,vertexOffset,faceOffset:planeOffset,planeCount:planes.length,radius:Math.max(...local.map(v=>Math.hypot(...v))),inertiaModel:'uniform hull mass with bounding-box diagonal inertia'};
 state.dispatchSizes={formingContacts:1};return state;
}

export function fragmentContactShader(state, {residentHand=false}={}){
 const f=state.fragment;if(!f)throw Error('Resident imported fragment required');
 const replace=(s,a,b)=>{if(!s.includes(a))throw Error('Grist contact stage changed: '+a);return s.replace(a,b);};
 const slab=Boolean(state.slabSize);
 let code=slab?SLAB_WGSL:REGION_WGSL;
 if(slab) {
  // The fragment owns its hull contact. Only the remaining grit enters the
  // slab's candidate buckets, while law.w keeps the shared grit reach.
  code=replace(code,'if(i>=u32(regionControl.gripDelta.w)){return;}',
   `if(i==0u||i>=${state.mineralCount}u){return;}`);
 } else {
  code=replace(code,'let b=bodies[i];if(b.shape.z>1.5){return;}','let b=bodies[i];if(i==0u||b.shape.z>1.5){return;}');
 }
 code=replace(code,'let i=id.x;if(i>=p.counts.y){return;}let a=bodies[i];','let i=id.x;if(i>=p.counts.y){return;}if(i==0u){fragmentFloor();return;}let a=bodies[i];');
 code=replace(code,'if(j>i){let b=bodies[j];','if(j>i&&j!=0u){let b=bodies[j];');
 code=replace(code,'@compute @workgroup_size(64) fn formingContacts(@builtin(global_invocation_id) id:vec3u){','fn formingToolContacts(id:vec3u){');
 code=replace(code,'let lobes=select(1u,2u,i<p.counts.y);','let lobes=select(select(1u,2u,i<p.counts.y),0u,i==0u);');
 const gripEnabled=slab?'regionControl.gripDelta.w':'regionControl.law.w';
 const handControl = residentHand
  ? `if(a==0u){if(fragmentHand.anchor.w==1.0){applyFragmentHand(c.law.x);return;}if(fragmentHand.anchor.w==2.0||${gripEnabled}<0.5){return;}}`
  : `if(a==0u&&${gripEnabled}<0.5){return;}`;
 code=replace(code,'if(c.extra.y==2u){let delta=',`if(c.extra.y==2u){${handControl}let delta=`);
 if(residentHand)code+=`
 struct FragmentHand {
  anchor:vec4f,
  goal:vec4f,
  planePoint:vec4f,
  planeNormal:vec4f,
 }
 @group(0) @binding(10) var<uniform> fragmentHand:FragmentHand;

 fn applyFragmentHand(strength:f32) {
  let body = bodies[0];
  let arm = qrotate(body.q, fragmentHand.anchor.xyz);
  let error = fragmentHand.goal.xyz - body.p.xyz - arm;
  let distance = length(error);
  if (distance < 1e-12) { return; }
  let direction = error / distance;
  let gradient = cross(arm, direction);
  let angular = invInertia(body, gradient);
  let effective = body.p.w + dot(gradient, angular);
  let correction = strength * distance / effective;
  addDelta(0u, direction * (correction * body.p.w), angular * correction);
 }
 `;
 return code+`
const FRAGMENT_VERTICES:u32=${f.vertices.length/3}u;
const FRAGMENT_PLANES:u32=${f.planeCount}u;
var<workgroup> clipA:array<vec3f,${f.planeCount+3}>;
var<workgroup> clipB:array<vec3f,${f.planeCount+3}>;
fn fragmentVertex(i:u32)->vec3f{return bitcast<vec4f>(faces[${f.vertexOffset}u+i]).xyz;}
fn fragmentPlane(i:u32)->vec4f{return bitcast<vec4f>(faces[${f.faceOffset}u+i]);}
fn fragmentFloor(){
 let b=bodies[0];var lowest=vec3f(0,1e30,0);
 for(var i=0u;i<FRAGMENT_VERTICES;i++){let arm=qrotate(b.q,fragmentVertex(i));if(b.p.y+arm.y<lowest.y){lowest=b.p.xyz+arm;}}
 if(lowest.y>=0.0){return;}let arm=lowest-b.p.xyz;let n=vec3f(0,1,0);let g=cross(arm,n);let lambda=-lowest.y/max(b.p.w+dot(g,invInertia(b,g)),1e-30)*.35;
 addDelta(0u,n*(lambda*b.p.w),invInertia(b,cross(arm,n*lambda)));
}
@compute @workgroup_size(1) fn formingContacts(@builtin(global_invocation_id) id:vec3u){
 formingToolContacts(id);
 let fi=id.x;if(fi>=p.counts.w){return;}
 let face=faces[fi];
 ${slab?'if(!faceExposed(face)){return;}':''}
 let ids=face.xyz;let b=bodies[0];let a=bodies[ids.x].p.xyz;let c=bodies[ids.y].p.xyz;let d=bodies[ids.z].p.xyz;
 let reach=vec3f(${f.radius*1.00001});if(any(b.p.xyz<min(a,min(c,d))-reach)||any(b.p.xyz>max(a,max(c,d))+reach)){return;}
 let area=cross(c-a,d-a);let len=length(area);if(len<1e-20){return;}let n=area/len;
 let normalLocal=qrotate(qconj(b.q),n);var depth=1e30;
 for(var i=0u;i<FRAGMENT_VERTICES;i++){depth=min(depth,dot(b.p.xyz+qrotate(b.q,fragmentVertex(i))-a,n));}
 if(depth>=0.0){return;}
 clipA[0]=qrotate(qconj(b.q),a-b.p.xyz);clipA[1]=qrotate(qconj(b.q),c-b.p.xyz);clipA[2]=qrotate(qconj(b.q),d-b.p.xyz);var count=3u;
 for(var face=0u;face<FRAGMENT_PLANES;face++){
  if(count==0u){return;}let plane=fragmentPlane(face);var out=0u;var prev=clipA[count-1u];var dp=dot(prev,plane.xyz)-plane.w;
  for(var i=0u;i<count;i++){let next=clipA[i];let dn=dot(next,plane.xyz)-plane.w;
   if((dp<0.0&&dn>0.0)||(dp>0.0&&dn<0.0)){clipB[out]=mix(prev,next,dp/(dp-dn));out++;}
   if(dn<=0.0){clipB[out]=next;out++;}prev=next;dp=dn;
  }
  count=out;for(var i=0u;i<count;i++){clipA[i]=clipB[i];}
 }
 if(count<3u){return;}var center=vec3f(0);for(var i=0u;i<count;i++){center+=clipA[i];}center/=f32(count);let point=b.p.xyz+qrotate(b.q,center);let bary=triBary(point,a,c,d);let arm=point-b.p.xyz;let gradient=cross(arm,n);
 var effective=b.p.w+dot(gradient,invInertia(b,gradient));for(var k=0u;k<3u;k++){effective+=bodies[ids[k]].p.w*bary[k]*bary[k];}
 let lambda=-depth/max(effective,1e-30)*.35;var correction=n*lambda;
 var relative=b.p.xyz-before[0].p.xyz;for(var k=0u;k<3u;k++){relative-=(bodies[ids[k]].p.xyz-before[ids[k]].p.xyz)*bary[k];}let tangent=relative-n*dot(relative,n);let speed=length(tangent);
 if(speed>1e-12){correction-=tangent/speed*min(p.law.y*lambda,speed/max(effective,1e-30)*.35);}
 addDelta(0u,correction*b.p.w,invInertia(b,cross(arm,correction)));for(var k=0u;k<3u;k++){addDelta(ids[k],-correction*bodies[ids[k]].p.w*bary[k],vec3f(0));}
}
`;
}
