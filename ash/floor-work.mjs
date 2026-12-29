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
// Contributions at the same exposed height compose into one record.
function apply(layers,h,keep,work,x,z,contact){
  const fresh={at:h,bottom:Math.max(0,h-skinDepth),work,x,z,print:contact?1:0};
  const next=[fresh];
  for(const old of layers){
    if(!keep || !uncovered(old.at,h))continue;
    const print=contact ? 0 : old.print*keep;
    if(!print && !old.work)continue;
    if(old.at===h && old.bottom===fresh.bottom){
      fresh.work+=keep*old.work;
      fresh.x+=keep*old.x;
      fresh.z+=keep*old.z;
      fresh.print+=print;
    }else next.push({...old,work:old.work*keep,x:old.x*keep,z:old.z*keep,print});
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

export function erodeWork(surface,h){
  return mapParts(surface,h,parts=>parts.map(({mask,layers})=>{
    const next=[];
    for(const layer of layers){
      if(h>=layer.at)next.push(layer);
      else if(h>layer.bottom){
        const keep=(h-layer.bottom)/(layer.at-layer.bottom);
        next.push({...layer,at:h,work:layer.work*keep,x:layer.x*keep,z:layer.z*keep,print:layer.print*keep});
      }
    }
    return {mask,layers:next};
  }));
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
