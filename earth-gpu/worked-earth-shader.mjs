import {CLOD_CONTACT_WGSL} from './clod-contact.mjs';
import { MIXING_WGSL } from './slab-shader.mjs';

const uptake = /* wgsl */`
@compute @workgroup_size(64) fn gritUptake(@builtin(global_invocation_id) id:vec3u){
 let grain=id.x;
 let slot=u32(regionControl.bindingStart)+grain;
 if(slot>=arrayLength(&regionLinks)){return;}
 var link=regionLinks[slot];
 let pickup=regionControl.pickup;
 let dt=p.domain.w;
 if(link.extra.z==1u){
  let owner=link.ids.y;
  let delta=bodies[grain].p.xyz-bodies[owner].p.xyz;
  let extension=length(delta)-link.law.y;
  let normal=normalize(delta+vec3f(0,1e-16,0));
  let travel=(bodies[grain].v.xyz-bodies[owner].v.xyz)*dt;
  let slide=length(travel-normal*dot(travel,normal));
  link.law.w=max(0.,link.law.w-dt*.014)+slide;
  if(pickup==0.||extension>link.law.z||link.law.w>3.*link.law.z){
   link.extra.z=0u;
   link.extra.w+=1u;
   link.law.x=-.04; // A recently released mineral needs a fresh contact.
   link.law.w=0.;
  }
 }else if(link.law.x<0.){
  link.law.x=min(0.,link.law.x+dt);
 }else{
  let candidate=u32(atomicLoad(&deltas[grain].r[3]))&0x3fffffffu;
  if(candidate==0u||pickup==0.){
   link.law.x=max(0.,link.law.x-2.*dt);
  }else{
   let owner=candidate-1u;
   if(owner!=link.ids.y){link.law.x=0.;}
   link.ids.y=owner;
   link.law.x+=dt;
   if(link.law.x*pickup>=.014){
    link.extra.z=1u;
    link.law.y=distance(bodies[grain].p.xyz,bodies[owner].p.xyz);
    link.law.z=max(bodies[owner].v.w,bodies[grain].v.w)*(.65+.3*pickup);
    link.law.w=0.;
   }
  }
 }
 regionLinks[slot]=link;
}
`;

// Reuse the spatial contact pass. The fourth rotational delta lane is unused
// for impulses and is cleared each iteration. One grain owns its candidate.
export const WORKED_EARTH_WGSL = MIXING_WGSL
  .replace('gripGain:f32}', 'gripGain:f32,pickup:f32,breakability:f32,bindingStart:f32}')
  .replace('if(i<mobile&&j>=mobile){', `
 let limit=arrayLength(&regionLinks)-u32(regionControl.bindingStart);
 if(i<limit&&j>=mobile&&penetration>.005*min(a.v.w,b.v.w)){
  let link=regionLinks[u32(regionControl.bindingStart)+i];
  let candidate=j+1u+select(0u,0x40000000u,j==link.ids.y);
  atomicMax(&deltas[i].r[3],i32(candidate));
 }
 if(i<mobile&&j>=mobile){`)
  .replace('regionControl.law.y);regionLinks[i]=c;', 'regionControl.law.y*regionControl.breakability);regionLinks[i]=c;')
  .replace('if(c.extra.y==2u){', `
 if(c.extra.y==3u){
  if(c.extra.z==0u){return;}
  let b=c.ids.y;
  let d=bodies[a].p.xyz-bodies[b].p.xyz;
  let len=length(d);
  if(len<=c.law.y){return;}
  let inverseMass=bodies[a].p.w+bodies[b].p.w;
  let shift=regionCorrection(d/len*(len-c.law.y),inverseMass,.36);
  addDelta(a,shift*bodies[a].p.w,vec3f(0));
  addDelta(b,-shift*bodies[b].p.w,vec3f(0));
  return;
 }
 if(c.extra.y==2u){`) + uptake + CLOD_CONTACT_WGSL;
