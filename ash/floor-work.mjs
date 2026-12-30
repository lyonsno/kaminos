// Optical memory, independent of the mass and relief in the support patch.
// Each texel is a partition of the 16 existing contour samples. Uniform
// landings share one partition across the cell. A mesh splits it only at
// measured boundaries, keeping the same pieces on repeated passes.
export const skinDepth=.012;
const full=0xffff;
const clean=[{mask:full,layers:[]}];
export const uncovered=(at,h)=>Math.max(0,1-Math.max(0,h-at)/skinDepth);

export function exposed(layers,h) {
  let work=0,x=0,z=0,print=0;
  for(const layer of layers){
    const gain=uncovered(layer.at,h);
    work+=gain*layer.work;
    x+=gain*layer.x;
    z+=gain*layer.z;
    print+=gain*layer.print;
  }
  return {work,x,z,print};
}

export function printMask(parts,h){
  let mask=0;
  for(const part of parts){
    if(part.layers.some(l=>Math.round(255*l.print*uncovered(l.at,h))>0))mask|=part.mask;
  }
  return mask;
}

// Never fold a partially buried contribution into today's height. Its
// remaining depth is independent of how often new dust lands above it.
// Carry the mobile part of each moment separately. A new pressure print
// can replace coverage at this plane without trapping free grains or
// releasing a direction belonging to a fixed groove.
function apply(layers,h,keep,work,x,z,contact,depth=skinDepth,shift=0){
  // A thick delivery remains worked below the optical exposure depth.
  // New dust still obscures the top over exactly one skinDepth.
  const fresh={at:h,bottom:Math.max(0,h-depth),work,x,z,print:contact?1:0,
    mobileX:contact?0:x,mobileZ:contact?0:z};
  const next=[fresh];
  for(const old of layers){
    const at=old.at+shift,bottom=old.bottom+shift;
    if(!keep || !uncovered(at,h))continue;
    const print=contact ? 0 : old.print*keep;
    if(!print && !old.work)continue;
    if(at===h && bottom===fresh.bottom){
      fresh.work+=keep*old.work;
      fresh.x+=keep*old.x;
      fresh.z+=keep*old.z;
      fresh.mobileX+=keep*old.mobileX;
      fresh.mobileZ+=keep*old.mobileZ;
      fresh.print+=print;
    }else next.push({at,bottom,work:old.work*keep,x:old.x*keep,z:old.z*keep,print,
      mobileX:old.mobileX*keep,mobileZ:old.mobileZ*keep});
  }
  return next;
}

function mapParts(surface,plane,change){
  if(!surface?.samples)return {plane,uniform:change(surface?.uniform??clean)};
  const shared=new Map();
  const samples=surface.samples.map(parts=>{
    if(!shared.has(parts))shared.set(parts,change(parts));
    return shared.get(parts);
  });
  return {plane,samples};
}

export function depositWork(surface,h,mx,mz,work){
  const keep=Math.exp(-work), w=-Math.expm1(-work);
  return mapParts(surface,h,parts=>parts.map(({mask,layers})=>({
    mask,layers:apply(layers,h,keep,w,w*mx,w*mz,false),
  })));
}

export function erodeWork(surface,h,slice){
  function erode(parts,shift=0){
    return parts.map(({mask,layers})=>{
      const after=h+shift;
      const next=[];
      for(const layer of layers){
        if(after>=layer.at)next.push(shift ? {...layer,at:layer.at-shift,bottom:layer.bottom-shift} : layer);
        else if(after>layer.bottom){
          const keep=(after-layer.bottom)/(layer.at-layer.bottom);
          next.push({...layer,at:h,bottom:layer.bottom-shift,work:layer.work*keep,x:layer.x*keep,z:layer.z*keep,
            mobileX:layer.mobileX*keep,mobileZ:layer.mobileZ*keep,print:layer.print*keep});
        }
      }
      return {mask,layers:next};
    });
  }
  if(!slice)return mapParts(surface,h,erode);
  const samples=Array.from(slice.loss,(loss,k)=>erode(
    surface.samples?.[k]??surface.uniform,slice.depth-loss));
  return {plane:h,samples};
}

export function pressWork(surface,h,masks,side,n,retained,fresh){
  const samples=new Array(masks.length);
  // Four texels under one probe often have identical inputs. Share the
  // result until a different contour actually passes through them.
  const ratio=side/n;
  for(let probe=0;probe<n*n;probe++){
    let prior,priorMask,result;
    const start=(Math.floor(probe/n)*side+probe%n)*ratio;
    for(let v=0;v<ratio;v++)for(let u=0;u<ratio;u++){
      const k=start+v*side+u;
      const parts=surface?.samples?.[k]??surface?.uniform??clean, hit=masks[k];
      if(!hit){samples[k]=parts;continue;}
      if(parts!==prior || hit!==priorMask){
        prior=parts;priorMask=hit;
        result=[];
        for(const {mask,layers} of parts){
          if(mask&~hit)result.push({mask:mask&~hit,layers});
          if(mask&hit)result.push({mask:mask&hit,layers:apply(layers,h,retained[probe],
            fresh[3*probe],fresh[3*probe+1],fresh[3*probe+2],true)});
        }
      }
      samples[k]=result;
    }
  }
  return {plane:h,samples};
}

// The bulk deposit already raised the common plane. Give each old layer
// only the cover that actually fell on its texel, retaining its original
// distance from the surface everywhere else. A slump brings existing work
// in linear units. A ballistic arrival also supplies a new rubbing dose.
export function settleWork(surface,h,bulkDepth,samples,slump){
  const next=new Array(samples.length/4);
  for(let k=0;k<next.length;k++){
    const parts=surface?.samples?.[k]??surface?.uniform??clean;
    const depth=samples[4*k],shift=bulkDepth-depth,dose=samples[4*k+1];
    if(!dose && (!shift || parts===clean)){next[k]=parts;continue;}
    const w=slump ? Math.min(1,dose) : -Math.expm1(-dose);
    const factor=dose ? w/dose : 0;
    const mx=factor*samples[4*k+2],mz=factor*samples[4*k+3];
    next[k]=parts.map(({mask,layers})=>{
      if(dose)return {mask,layers:apply(layers,h,1-w,w,mx,mz,false,Math.max(depth,skinDepth),shift)};
      return {mask,layers:layers.map(l=>({...l,at:l.at+shift,bottom:l.bottom+shift}))};
    });
  }
  return {plane:h,samples:next};
}
