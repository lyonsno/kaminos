import {WORKED_EARTH_WGSL} from './worked-earth-shader.mjs';
import {CLAY_LINKS_PER_OWNER} from './clay-state.mjs';

const bridges = /* wgsl */`
const CLAY_SLOTS=${CLAY_LINKS_PER_OWNER}u;

fn acceptsClay(id:u32)->bool{
 return (id>=u32(regionControl.clayFirst)&&id<u32(regionControl.clayCrumbsEnd))
  ||id>=u32(regionControl.gripDelta.w);
}

// The lower body id owns the pair. A stable partner slot keeps the same pair
// from being duplicated as its direction changes. The grain grid is shared.
@compute @workgroup_size(64) fn clayContacts(@builtin(global_invocation_id) id:vec3u){
 let base=u32(regionControl.clayStart)+id.x*CLAY_SLOTS;
 if(base>=arrayLength(&regionLinks)){return;}
 let aId=regionLinks[base].ids.x;
 let a=bodies[aId];
 let dt=p.domain.w;
 let cohesion=regionControl.clayCohesion;
 var available:array<bool,CLAY_SLOTS>;
 var nearest:array<u32,CLAY_SLOTS>;
 var scores:array<f32,CLAY_SLOTS>;
 var search=false;
 for(var slot=0u;slot<CLAY_SLOTS;slot++){
  let index=base+slot;
  var bond=regionLinks[index];
  nearest[slot]=0u;
  scores[slot]=1e10;
  if(cohesion==0.0){
   bond.ids.y=0u;bond.extra.z=0u;bond.law=vec4f(0);
   regionLinks[index]=bond;
  }else if(bond.extra.z==1u){
   let b=bodies[bond.ids.y];
   let reach=a.v.w+b.v.w;
   let distanceNow=distance(a.p.xyz,b.p.xyz);
   // A bridge takes a set under compression and wears out under tension.
   // Several non-collinear bridges also resist shear.
   let stretch=max(0.0,(distanceNow-bond.law.y)/reach);
   let damageStart=.14+.06*cohesion;
   bond.law.z=min(1.0,bond.law.z+dt*48.0*max(0.0,stretch-damageStart));
   if(stretch>.44+.13*cohesion||bond.law.z>=1.0){
    bond.ids.y=0u;bond.extra.z=0u;bond.law=vec4f(-.034,0,0,0);
   }else{
    let compressed=max(.86*reach,min(bond.law.y,distanceNow));
    bond.law.y=mix(bond.law.y,compressed,min(1.0,dt*9.0));
   }
   regionLinks[index]=bond;
  }else if(bond.law.x<0.0){
   bond.law.x=min(0.0,bond.law.x+dt);
   regionLinks[index]=bond;
  }else{
   available[slot]=true;
   search=true;
  }
 }
 if(!search){return;}
 let hi=vec3i(p.grid.xyz)-1;
 let cellOfA=clamp(cell(a.p.xyz),vec3i(0),hi);
 let lo=max(vec3i(0),cellOfA-vec3i(1));
 let end=min(hi,cellOfA+vec3i(1));
 for(var z=lo.z;z<=end.z;z++){
  for(var y=lo.y;y<=end.y;y++){
   for(var x=lo.x;x<=end.x;x++){
    var peer=atomicLoad(&heads[cellKey(vec3i(x,y,z))]);
    loop{
     if(peer==END){break;}
     let bId=peer;peer=next[peer];
     let slot=bId%CLAY_SLOTS;
     if(bId<=aId||!available[slot]||!acceptsClay(bId)){continue;}
     let bond=regionLinks[base+slot];
     let b=bodies[bId];
     let reach=a.v.w+b.v.w;
     let delta=b.p.xyz-a.p.xyz;
     let relativeDistance=dot(delta,delta)/(reach*reach);
     let alreadyPressing=bId==bond.ids.y&&bond.law.x>0.0;
     let limit=select(.989,1.015,alreadyPressing);
     if(relativeDistance>limit*limit){continue;}
     let score=relativeDistance*select(1.0,.85,alreadyPressing);
     if(score<scores[slot]||(score==scores[slot]&&bId<nearest[slot])){
      nearest[slot]=bId;scores[slot]=score;
     }
    }
   }
  }
 }
 for(var slot=0u;slot<CLAY_SLOTS;slot++){
  if(!available[slot]){continue;}
  let index=base+slot;
  var bond=regionLinks[index];
  let bId=nearest[slot];
  if(bId!=bond.ids.y){bond.law.x=0.0;}
  bond.ids.y=bId;
  if(bId!=0u){
   bond.law.x+=dt;
   if(bond.law.x>=.012){
    let b=bodies[bId];
    bond.extra.z=1u;
    bond.law.y=max(.86*(a.v.w+b.v.w),distance(a.p.xyz,b.p.xyz));
   }
  }
  regionLinks[index]=bond;
 }
}
`;

export const CLAY_EARTH_WGSL=WORKED_EARTH_WGSL
 .replace('bindingStart:f32}', 'bindingStart:f32,clayStart:f32,clayFirst:f32,clayCrumbsEnd:f32,clayCohesion:f32}')
 .replace('if(slot>=arrayLength(&regionLinks)){return;}',
  'if(slot>=u32(regionControl.clayStart)){return;}')
 .replace('let limit=arrayLength(&regionLinks)-u32(regionControl.bindingStart);',
  'let limit=u32(regionControl.clayStart)-u32(regionControl.bindingStart);')
 .replace('if(c.extra.y==3u){', `
 if(c.extra.y==4u){
  let cohesion=regionControl.clayCohesion;
  if(c.extra.z==0u||cohesion==0.0){return;}
  let b=c.ids.y;
  let delta=bodies[a].p.xyz-bodies[b].p.xyz;
  let len=length(delta);
  if(len<=c.law.y){return;}
  let inverseMass=bodies[a].p.w+bodies[b].p.w;
  let strength=min(.48,.24*cohesion)*(1.0-c.law.z);
  let correction=regionCorrection(delta/len*(len-c.law.y),inverseMass,strength);
  addDelta(a,correction*bodies[a].p.w,vec3f(0));
  addDelta(b,-correction*bodies[b].p.w,vec3f(0));
  return;
 }
 if(c.extra.y==3u){`) + bridges;
