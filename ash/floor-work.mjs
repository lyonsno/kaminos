import {put,take} from './mobile-work.mjs';
// Optical memory, independent of the mass and relief in the support patch.
// Each texel is a partition of the 16 existing contour samples. Uniform
// landings share one partition across the cell. A mesh splits it only at
// measured boundaries, keeping the same pieces on repeated passes.
export const skinDepth=.012;
const full=0xffff;
const clean=[{mask:full,layers:[]}];
export const uncovered=(at,h)=>Math.max(0,1-Math.max(0,h-at)/skinDepth);

// Optical layers hold additive work. Recover dose per unit thickness
// before saturating, then average through the exposed 12 mm. A fresh veil
// obscures a part of a finish without unworking the material below it.
// The 12-dose scale is an optical hypothesis (0.30 m of continuous rub).
// A small fraction stays with worn grains when the organized surface
// breaks up. This split is provisional, separate from conserved work.
function conditioning(rate,local) {
  return -.25*Math.expm1(-rate)-.75*Math.expm1(-local);
}
export function exposedFinish(finish,h) {
  const base=h-skinDepth;
  let events;
  for(let l=finish;l;l=l.under){
    const lo=Math.max(base,l.bottom),hi=Math.min(h,l.at);
    if(!(hi>lo))continue;
    const scale=skinDepth/(12*(l.at-l.bottom));
    const rate=l.work*scale,local=l.inPlace*scale;
    if(!events && !l.under)return (hi-lo)/skinDepth*conditioning(rate,local);
    events??=[];
    events.push([lo,rate,local],[hi,-rate,-local]);
  }
  if(!events)return 0;
  // Distinct passes may occupy the same grains or only part of the
  // previous layer. Integrate each interval once, in depth order.
  events.sort((a,b)=>a[0]-b[0]);
  let at=base,rate=0,local=0,sum=0;
  for(const [next,delta,ordered] of events){
    if(next>at && rate>0)sum+=(next-at)*conditioning(rate,Math.max(0,local));
    rate+=delta;local+=ordered;
    at=next;
  }
  return Math.min(1,sum/skinDepth);
}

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
function apply(layers,h,keep,work,x,z,contact,depth=skinDepth,shift=0){
  // A thick delivery remains worked below the optical exposure depth.
  // New dust still obscures the top over exactly one skinDepth.
  const fresh={at:h,bottom:Math.max(0,h-depth),work,x,z,print:contact?1:0};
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
      fresh.print+=print;
    }else next.push({at,bottom,work:old.work*keep,x:old.x*keep,z:old.z*keep,print});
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

export function depositWork(surface,h,mx,mz,work,side,depth){
  const keep=Math.exp(-work), w=-Math.expm1(-work);
  const amount=w*Math.min(depth/skinDepth,1);
  const add=old=>put(old,h,Math.min(depth,skinDepth),amount,amount*mx,amount*mz,0);
  const next=mapParts(surface,h,parts=>parts.map(({mask,layers,finish})=>({
    mask,layers:apply(layers,h,keep,w,w*mx,w*mz,false),finish:add(finish),
  })));
  next.stock=surface?.stock ? surface.stock.map(add) : new Array(side*side).fill(add());
  return next;
}

export function erodeWork(surface,h,slice){
  function erode(parts,shift=0){
    return parts.map(({mask,layers,finish})=>{
      const after=h+shift;
      const next=[];
      for(const layer of layers){
        if(after>=layer.at)next.push(shift ? {...layer,at:layer.at-shift,bottom:layer.bottom-shift} : layer);
        else if(after>layer.bottom){
          const keep=(after-layer.bottom)/(layer.at-layer.bottom);
          next.push({...layer,at:h,bottom:layer.bottom-shift,work:layer.work*keep,x:layer.x*keep,z:layer.z*keep,
            print:layer.print*keep});
        }
      }
      return {mask,layers:next,finish:take(finish,surface.plane,after,h)};
    });
  }
  const stock=surface.stock?.map((old,k)=>take(old,surface.plane,
    slice ? h+slice.depth-slice.loss[k] : h,h));
  if(!slice)return {...mapParts(surface,h,erode),stock};
  const samples=Array.from(slice.loss,(loss,k)=>erode(
    surface.samples?.[k]??surface.uniform,slice.depth-loss));
  return {plane:h,samples,stock};
}

// Equal travel can share a layer. A leading or trailing edge can give
// different pieces of a single texel different contact times.
function rubParts(parts,h,hit,travel,k){
  if(travel.mean[k]===travel.work){
    const w=-Math.expm1(-travel.work);
    return parts.map(({mask,layers,finish})=>({mask,finish,layers:apply(layers,h,1-w,w,w*travel.x,w*travel.z,true)}));
  }
  const start=k*16;
  const result=[];
  for(const {mask,layers,finish} of parts){
    if(mask&~hit)result.push({mask:mask&~hit,layers,finish});
    let left=mask&hit;
    while(left){
      const dose=travel.doses[start+31-Math.clz32(left&-left)];
      let group=left&-left;
      for(let bits=left^group;bits;bits&=bits-1){
        const bit=bits&-bits;
        if(Math.abs(travel.doses[start+31-Math.clz32(bit)]-dose)<1e-12)group|=bit;
      }
      const work=-Math.expm1(-dose);
      result.push({mask:group,finish,layers:apply(layers,h,1-work,work,work*travel.x,work*travel.z,true)});
      left&=~group;
    }
  }
  return result;
}

export function pressWork(surface,h,masks,side,n,retained,fresh,travel){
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
      if(travel){samples[k]=rubParts(parts,h,hit,travel,k);continue;}
      if(parts!==prior || hit!==priorMask){
        prior=parts;priorMask=hit;
        result=[];
        for(const {mask,layers,finish} of parts){
          if(mask&~hit)result.push({mask:mask&~hit,layers,finish});
          if(mask&hit)result.push({mask:mask&hit,finish,layers:apply(layers,h,retained[probe],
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
export function settleWork(surface,h,bulkDepth,samples,slump,inventory){
  const next=new Array(samples.length/4);
  for(let k=0;k<next.length;k++){
    const parts=surface?.samples?.[k]??surface?.uniform??clean;
    const depth=samples[4*k],shift=bulkDepth-depth,dose=samples[4*k+1];
    if(!dose && (!shift || parts===clean)){next[k]=parts;continue;}
    const w=slump ? Math.min(1,dose) : -Math.expm1(-dose);
    const factor=dose ? w/dose : 0;
    const mx=factor*samples[4*k+2],mz=factor*samples[4*k+3];
    next[k]=parts.map(({mask,layers,finish})=>{
      // The visible landing spans the optical kernel. The stock below
      // belongs to the bulk receiver and can be concentrated at a corner.
      const under=shift ? take(finish,h-bulkDepth,h-bulkDepth,h-depth) : finish;
      const landed=depth>0 ? put(under,h,depth,dose,0,0,0) : under;
      if(dose)return {mask,finish:landed,layers:apply(layers,h,1-w,w,mx,mz,false,Math.max(depth,skinDepth),shift)};
      return {mask,finish:landed,layers:layers.map(l=>({...l,at:l.at+shift,bottom:l.bottom+shift}))};
    });
  }
  // A ballistic footprint can shade adjacent ash but its grains land
  // on the bulk receiver. Slumps physically move each tapered slice.
  let stock=surface?.stock;
  const arrival=slump ? samples : inventory;
  if(arrival){
    stock=Array.from({length:next.length},(_,k)=>{
      const i=4*k,depth=slump ? arrival[i] : bulkDepth;
      const old=surface?.stock?.[k],shift=bulkDepth-depth;
      const under=shift ? take(old,h-bulkDepth,h-bulkDepth,h-depth) : old;
      return put(under,h,depth,arrival[i+1],arrival[i+2],arrival[i+3],0);
    });
  }
  return {plane:h,samples:next,stock};
}
