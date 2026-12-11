// Surface ownership follows material identity through deformation and fracture.
// The third cell list contains boundary nodes only, including intact seam faces.
export function clodBoundaryOwners(state){
 const owners=new Uint32Array(state.material.nodes.length);
 for(let face=0;face<state.faceCount;face++){
  for(let k=0;k<3;k++){
   const i=state.triangles[face*4+k]-state.grainCount;
   owners[i]=state.material.nodes[i].region+1;
  }
 }
 return owners;
}

export const CLOD_CONTACT_WGSL=/* wgsl */`
fn nodeListBase()->u32{return p.counts.y+u32(regionControl.gripDelta.w);}
fn surfaceOwner(i:u32)->u32{return next[nodeListBase()+p.counts.x-p.counts.y+i-p.counts.y];}
@compute @workgroup_size(64) fn indexBoundary(@builtin(global_invocation_id) id:vec3u){
 let i=p.counts.y+id.x;
 if(i>=p.counts.x||surfaceOwner(i)==0u){return;}
 let bucket=2u*hardBucketBase()+cellKey(cell(bodies[i].p.xyz));
 next[nodeListBase()+id.x]=atomicExchange(&heads[bucket],i);
}

@compute @workgroup_size(64) fn clodCompression(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=p.counts.w){return;}
 let ids=faces[id.x].xyz;
 let owner=surfaceOwner(ids.x);
 let a=bodies[ids.x].p.xyz; let b=bodies[ids.y].p.xyz; let c=bodies[ids.z].p.xyz;
 let area=cross(b-a,c-a);
 if(length(area)<1e-14){return;}
 let n=normalize(area);
 // A thin contact skin gives the discrete solver time to catch a crossing.
 let skin=.00006;
 let searchDepth=.00065;
 let lo=min(a,min(b,c))-searchDepth; let hi=max(a,max(b,c))+searchDepth;
 let last=vec3i(p.grid.xyz)-1;
 let firstCell=clamp(cell(lo),vec3i(0),last); let lastCell=clamp(cell(hi),vec3i(0),last);
 for(var z=firstCell.z;z<=lastCell.z;z++){
  for(var y=firstCell.y;y<=lastCell.y;y++){
   for(var x=firstCell.x;x<=lastCell.x;x++){
    var candidate=atomicLoad(&heads[2u*hardBucketBase()+cellKey(vec3i(x,y,z))]);
    loop{
     if(candidate==END){break;}
     let i=candidate;
     candidate=next[nodeListBase()+i-p.counts.y];
     if(surfaceOwner(i)==owner){continue;}
     let pos=bodies[i].p.xyz;
     let side=dot(pos-a,n);
     if(side>=skin||side< -searchDepth||any(pos<lo)||any(pos>hi)){continue;}
     let weights=triBary(pos,a,b,c);
     let nearest=a*weights.x+b*weights.y+c*weights.z;
     if(distance(nearest,pos-side*n)>skin){continue;}
     var effective=bodies[i].p.w;
     for(var k=0u;k<3u;k++){effective+=bodies[ids[k]].p.w*weights[k]*weights[k];}
     let impulse=n*((skin-side)*.65/effective);
     addDelta(i,impulse*bodies[i].p.w,vec3f(0));
     for(var k=0u;k<3u;k++){addDelta(ids[k],-impulse*(weights[k]*bodies[ids[k]].p.w),vec3f(0));}
    }
   }
  }
 }
}
`;
