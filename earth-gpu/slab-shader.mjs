import { REGION_WGSL } from './region-shader.mjs';

// Each face queries only the hard-grain buckets intersecting its expanded
// bounds. The existing grain/triangle narrow phase and reactions are shared.
const oldContact = REGION_WGSL.slice(
  REGION_WGSL.indexOf('@compute @workgroup_size(64) fn materialContacts'),
  REGION_WGSL.indexOf('// The tool uses the same continuous boundary'),
);
const areaStart = oldContact.indexOf('  let area=');
const narrowPhase = oldContact.slice(areaStart, oldContact.lastIndexOf('\n }\n}'));
if (areaStart < 0 || !narrowPhase.includes('addDelta(ids[k]')) {
  throw new Error('Grain and face contact entry changed');
}

const slabFaces = `
fn hardBucketBase()->u32{return p.grid.x*p.grid.y*p.grid.z;}
fn faceExposed(face:vec4u)->bool{
 if(face.w==END||regionControl.law.x==0.0){return true;}
 let band=faces[face.w];
 for(var i=band.x;i<band.y;i++){
  if(regionLinks[i].law.z<1.0){return false;}
 }
 return true;
}
@compute @workgroup_size(64) fn indexHard(@builtin(global_invocation_id) id:vec3u){
 let i=id.x;
 if(i>=u32(regionControl.gripDelta.w)){return;}
 let key=cellKey(cell(bodies[i].p.xyz))+hardBucketBase();
 next[p.counts.y+i]=atomicExchange(&heads[key],i);
}
@compute @workgroup_size(64) fn materialContacts(@builtin(global_invocation_id) id:vec3u){
 let f=id.x;
 if(f>=p.counts.w){return;}
 let face=faces[f];
 if(!faceExposed(face)){return;}
 let a=bodies[face.x].p.xyz;
 let c=bodies[face.y].p.xyz;
 let d=bodies[face.z].p.xyz;
 let extent=vec3f(regionControl.law.w);
 let boxMin=min(a,min(c,d))-extent;
 let boxMax=max(a,max(c,d))+extent;
 let hi=vec3i(p.grid.xyz)-1;
 let lower=clamp(cell(boxMin),vec3i(0),hi);
 let upper=clamp(cell(boxMax),vec3i(0),hi);
 for(var z=lower.z;z<=upper.z;z++){
  for(var y=lower.y;y<=upper.y;y++){
   for(var x=lower.x;x<=upper.x;x++){
    var candidate=atomicLoad(&heads[cellKey(vec3i(x,y,z))+hardBucketBase()]);
    loop{
     if(candidate==END){break;}
     let i=candidate;
     candidate=next[p.counts.y+i];
     let b=bodies[i];
     if(any(b.p.xyz<boxMin)||any(b.p.xyz>boxMax)){continue;}
${narrowPhase}
    }
   }
  }
 }
}
`;

export const SLAB_WGSL = REGION_WGSL
  .replace(oldContact, slabFaces)
  // Measure excess separation against a material length. The tiny authored
  // gap controls rest spacing and does not set the tear toughness.
  .replace('distance(bodies[c.ids.x].p.xyz,bodies[c.ids.y].p.xyz)/c.law.y-1.0',
    '(distance(bodies[c.ids.x].p.xyz,bodies[c.ids.y].p.xyz)-c.law.y)/.0006')
  // The specimen sits on an open tray. Keep the floor and let a pulled
  // corner travel over the side instead of crushing it against a hidden wall.
  .replace('let difference=clamp(center,lower,upper)-center;',
    'let difference=vec3f(0.0,max(0.0,lower.y-center.y),0.0);')
  .replace('let ids=faces[fi].xyz;', 'let face=faces[fi];if(!faceExposed(face)){return;}let ids=face.xyz;')
  .replace('let ti=id.x;if(ti>=p.counts.z){return;}let t=tets[ti];',
    'let lane=p.grid.w+id.x;if(lane>=arrayLength(&faces)){return;}let ti=faces[lane].x;if(ti>=p.counts.z){return;}let t=tets[ti];')
  // Keep positional correction resolution independent of the tray width.
  .replace('262144.0/p.domain.x', '262144.0/.026')
  .replace('p.domain.x/262144.0', '.026/262144.0');

// The compaction bed is prepared on a rough tray so a shear can work the
// surface while grains and support still have finite floor slip.
export const COMPACTION_WGSL = SLAB_WGSL.replace('const ROUGH_TRAY = false;', 'const ROUGH_TRAY = true;');

// The loose charge can mix at either side of the continuous bed boundary.
// Single-sphere crumbs still use the same reciprocal face contact as grit.
export const MIXING_WGSL = COMPACTION_WGSL
  .replace('for(var lobe=0u;lobe<2u;lobe++)', 'for(var lobe=0u;lobe<select(2u,1u,b.shape.z>1.5);lobe++)')
  .replace('let lobes=select(1u,2u,i<p.counts.y);', 'let lobes=select(1u,2u,i<p.counts.y&&b.shape.z<1.5);')
  .replace('let difference=vec3f(0.0,max(0.0,lower.y-center.y),0.0);',
    'let difference=clamp(center,lower,upper)-center;')
  .replace('var c=regionLinks[i];if(c.extra.y!=1u){return;}',`
 var c=regionLinks[i];
 if(c.extra.y==0u){
  let sweep=p.tool.xyz-p.previousTool.xyz;
  let travel=length(sweep);
  let brushChange=max(travel,abs(p.tool.w-p.previousTool.w));
  if(p.tool.w>0.0&&brushChange>1e-8){
   let point=bodies[c.ids.x].p.xyz;
   let a=clamp(dot(point-p.previousTool.xyz,sweep)/max(dot(sweep,sweep),1e-16),0.0,1.0);
   let reach=max(p.tool.w,p.previousTool.w)+bodies[c.ids.x].v.w*1.5;
   if(distance(point,p.previousTool.xyz+a*sweep)<reach){
    c.law.w+=brushChange;
    regionLinks[i]=c;
   }
  }
  return;
 }
 if(c.extra.y!=1u){return;}`)
  .replace('let tangent=relative-n*dot(relative,n);let speed=length(tangent);',
    `let mobile=u32(regionControl.gripDelta.w);
 if(i<mobile&&j>=mobile){
  // A solved local neighborhood may be invalidated by a moving loose grain.
  // Keep the largest current slip per attached packet for this iteration.
  let activity=length(relative)+length(a.q-before[i].q)*length(armI)*2.0;
  if(activity>1e-6){atomicMax(&deltas[j].p[3],i32(min(activity,0.001)*1e8));}
 }
 let tangent=relative-n*dot(relative,n);let speed=length(tangent);`)
  .replace('let dq=qmul(b.q,qconj(before[i].q));',`
 let mobile=u32(regionControl.gripDelta.w);
 if(i>=mobile&&i<p.counts.y){
  let amount=atomicLoad(&deltas[i].p[3]);
  if(amount>0){
   var attachment=regionLinks[i-mobile];
   attachment.law.w+=f32(amount)*1e-8;
   regionLinks[i-mobile]=attachment;
  }
 }
 let dq=qmul(b.q,qconj(before[i].q));`);


// Faces, range records and the element dispatch list share one readonly binding.
// Keep Tet order canonical so plastic state can be captured without remapping.
export function packSlabDispatch(state) {
  const byColor = Array.from({ length: state.materialColors }, () => []);
  const tetWords = new Uint32Array(state.tets.buffer, state.tets.byteOffset, state.tets.length);
  for (let i = 0; i < state.material.tets.length; i++) {
    byColor[tetWords[i*20+18]].push(i);
  }
  const firstBand = state.faceCount;
  let offset = firstBand+state.bands.length;
  const dispatches = byColor.map(indices => {
    const range = { offset, count: indices.length };
    offset += indices.length;
    return range;
  });
  const words = new Uint32Array(offset*4);
  words.set(state.triangles.subarray(0,state.faceCount*4));
  for (const [i,band] of state.faceBands.entries()) {
    words[i*4+3] = band < 0 ? 0xffffffff : firstBand+band;
  }
  for (const [i,{first,count}] of state.bands.entries()) {
    const start = state.attachments.length+first;
    words.set([start,start+count],(firstBand+i)*4);
  }
  for (const [i,indices] of byColor.entries()) {
    for (const [lane,tet] of indices.entries()) words[(dispatches[i].offset+lane)*4] = tet;
  }
  return { words, dispatches };
}
