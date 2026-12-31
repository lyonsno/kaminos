// The four entries at a sample are depth, work, and two doubled-angle
// moments. Work and moments are extensive until the receiver resolves all
// arrivals together. A tool's pressure print stays on the tool's substrate.
import {imprintSide as n} from './coating-contact.mjs';
import {skinSide as side,coveredFraction} from './mesh-contact-contour.mjs';
import {fraction,put,take} from './mobile-work.mjs';
import {skinDepth} from './floor-work.mjs';

const step=side/n;
const radius=side/2, width=side-step+2*radius;
// The deposition stencil is scratch for one synchronous landing. Only
// accumulated values in receiver cells survive into the next landing.
const local=new Uint16Array(width*width);
const offsets=new Uint16Array(4*radius*radius);
const weights=new Float64Array(offsets.length);
const shares=new Float64Array(offsets.length);

// Slope transport reads the same overlap erodeWork debits after the move.
function excavate(mark,k,depth,out,index,scale){
  for(let layer=mark.surface.stock?.[k];layer;layer=layer.under){
    const gain=scale*fraction(layer,mark.cover-depth);
    out[index+1]+=gain*layer.work;
    out[index+2]+=gain*layer.x;
    out[index+3]+=gain*layer.z;
  }
}

// The 4 x 4 mechanical probes remove columns. The measured contour
// determines how much NEW work each of the 8 x 8 texels earns. A groove
// stays on the receiver, so this work has no transported direction.
export function cutFootprint(cuts,x,z,previous,mask,relief,mean,rubbed,surface,partition,travel){
  const {removed,material}=partition;
  const samples=removed>0 ? new Float32Array(4*n*n) : null;
  const h=surface.plane;
  let stock=previous?.surface.stock?.slice(),sum=0;
  for(const depth of cuts)sum+=depth;
  const scale=samples ? skinDepth/(sum*step*step*removed) : 0;
  // A projecting foot can close all the pores under a probe without
  // ejecting anything. Its work is still in this bulk cell. The final
  // clearance spends it even if that probe no longer contributes depth.
  const clearing=!!samples && mean<=1e-8;
  for(let k=0;k<cuts.length;k++){
    const i=k%n,j=Math.floor(k/n);
    if(samples)samples[4*k]=cuts[k]/sum;
    if(!clearing && !cuts[k] && !rubbed[k] && !travel)continue;
    const left=Math.max(0,mean+relief[k]);
    const lifted=cuts[k]*material;
    const compression=left>0 ? left/(left+cuts[k]-lifted) : 1;
    const exposed=Math.min(1,left/skinDepth);
    for(let b=j*step;b<(j+1)*step;b++)for(let a=i*step;a<(i+1)*step;a++){
      const t=a+b*side,old=stock?.[t];
      const dose=exposed*(travel ? travel.mean[t] : rubbed[k]*coveredFraction(mask[t]));
      const empty=clearing || (left<=1e-8 && removed>0);
      // pressWork has already split the measured contour by equal travel.
      // Resolve conditioning inside each piece before area averaging. The
      // stock still carries just one extensive dose for the entire texel.
      const parts=surface.samples[t];
      if(dose || (cuts[k] || empty) && parts.some(p=>p.finish)){
        surface.samples[t]=parts.map(part=>{
          // The probe debits stock across its full width. Only a measured
          // contact can plane away the optical finish on a surviving bed.
          if(!clearing && !(part.mask & mask[t]))return part;
          const under=take(part.finish,h,h-lifted,h,compression,undefined,0,0,empty);
          if(!dose)return {...part,finish:under};
          const bit=31-Math.clz32(part.mask & -part.mask);
          const local=travel ? (travel.mean[t]===travel.work ? travel.work : travel.doses[16*t+bit]) : rubbed[k];
          return {...part,finish:put(under,h,Math.min(skinDepth,left),exposed*local,0,0)};
        });
      }
      if(!old && !dose)continue;
      stock??=new Array(side*side).fill(undefined);
      const under=take(old,h,h-lifted,h,compression,samples,4*k,scale,empty);
      stock[t]=put(under,h,Math.min(skinDepth,left),dose,0,0);
    }
  }
  surface.stock=stock;
  if(samples)return {samples,x,z};
}

export function mixFootprints(a,b,t){
  const samples=new Float32Array(a.samples.length);
  for(let i=0;i<samples.length;i++)samples[i]=a.samples[i]+t*(b.samples[i]-a.samples[i]);
  return {samples,x:a.x+t*(b.x-a.x),z:a.z+t*(b.z-a.z)};
}

// The optical slice is deepest at the common face, tapering linearly
// to zero one pitch away on either side. Its mean is the exact bulk
// depth. Fold the removed strip across the face without turning its
// grain axis into a record of the solver's four neighbour directions.
export function slumpedSkin(mark,depth,di,dj){
  const loss=new Float64Array(side*side),gain=new Float64Array(4*side*side);
  for(let j=0;j<side;j++)for(let i=0;i<side;i++){
    const k=i+j*side;
    const dst=4*((di ? side-1-i : i)+(dj ? side-1-j : j)*side);
    loss[k]=gain[dst]=depth*(1+di*((2*i+1)/side-1)+dj*((2*j+1)/side-1));
    if(mark)excavate(mark,k,loss[k],gain,dst,1);
  }
  return {loss,gain};
}

// Packet launch positions share a pitch-wide bin. Spread each probe
// smoothly within half a bin of its translated centre. Never give the bin
// corners special weight. Clip each probe independently across tile seams.
export function landFootprint(hit,parcel,pitch,receiver){
  const {samples,x,z}=parcel.footprint;
  const dx=hit.u-x,dz=hit.v-z,d2=dx*dx+dz*dz;
  const speed=Math.hypot(parcel.vx,parcel.vz)/.09;
  const mx=d2 ? (dx*dx-dz*dz)/d2 : 0, mz=d2 ? 2*dx*dz/d2 : 0;
  // The launch bin carries a cell centre. Translate every cut probe by
  // the same displacement. Recentring on the occupied probes would erase
  // a narrow tooth's offset within its donor cell.
  const startX=(hit.u/pitch-.5)*side+step*.5-.5;
  const startZ=(hit.v/pitch-.5)*side+step*.5-.5;
  const left=Math.floor(startX)-radius+1,top=Math.floor(startZ)-radius+1;
  const cells=new Array(width*width);
  for(let j=Math.floor(top/side);j*side<top+width;j++)for(let i=Math.floor(left/side);i*side<left+width;i++){
    const cell=receiver(i,j);
    if(!cell)continue;
    const ox=i*side-left,oz=j*side-top;
    const a0=Math.max(0,-ox),b0=Math.max(0,-oz),a1=Math.min(side,width-ox),b1=Math.min(side,width-oz);
    for(let b=b0;b<b1;b++)for(let a=a0;a<a1;a++){
      const k=ox+a+(oz+b)*width;
      cells[k]=cell;
      local[k]=4*(a+b*side);
    }
  }
  // The probes are an integral number of texels apart. Reuse one
  // radial stencil, then normalise each probe over its own support.
  let count=0,total=0,kernel=0;
  for(let b=0;b<2*radius;b++)for(let a=0;a<2*radius;a++){
    const r2=((a-(startX-left))**2+(b-(startZ-top))**2)/(radius*radius);
    if(r2>=1)continue;
    offsets[count]=a+b*width;
    weights[count]=(1-r2)**2;
    kernel+=weights[count++];
  }
  for(let k=0;k<samples.length;k+=4)total+=samples[k];
  const bulk=receiver(hit.i,hit.j);
  // An uninterrupted film can support a mark even below one probe's
  // depth. Measure missing support inside each occupied probe, never
  // across the bounding rectangle of a partly occupied footprint.
  const bed=Math.max(0,bulk.h-bulk.depth);
  const coverage=Math.min(1,bed*n*n/skinDepth);
  const needed=bed>0 ? Math.min(bed,skinDepth) : skinDepth;
  const scale=parcel.volume*(side/pitch)**2;
  function add(k,w,depth,dose,ax,az,field='samples'){
    const result=cells[k][field]??=new Float64Array(4*side*side),dst=local[k];
    result[dst]+=w*depth;
    result[dst+1]+=w*dose;
    result[dst+2]+=w*ax;
    result[dst+3]+=w*az;
  }
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const src=4*(i+j*n);
    if(!samples[src] && !samples[src+1])continue;
    const base=(i+j*width)*step;
    let span=coverage;
    if(span>0 && span<1){
      // Compare pre-arrival film depth with the unsupported fraction
      // of one skin. A grazing gap loses influence with its kernel weight.
      let gap=0;
      for(let t=0;t<count;t++){
        const cell=cells[base+offsets[t]];
        const prior=cell ? Math.max(0,cell.h-cell.depth) : 0;
        gap+=weights[t]*Math.max(0,1-prior/bed);
      }
      span=Math.max(span,bed/(bed+skinDepth*gap/kernel));
    }
    const blend=span*span*(3-2*span);
    // A neighbouring deposit can take only the fraction of the optical
    // layer it supports. Keep the balance on the actual mass receiver,
    // distributed over the part of this probe that overlaps it.
    let own=0,missing=0;
    for(let t=0;t<count;t++){
      const cell=cells[base+offsets[t]],w=weights[t];
      if(cell===bulk)own+=w;
      const share=cell===bulk ? w : cell ? w*((1-blend)*Math.min(1,cell.h/skinDepth)
        +blend*Math.min(1,cell.h/needed)) : 0;
      shares[t]=share;
      missing+=w-share;
    }
    const depth=scale*samples[src]/total,work=depth*speed/skinDepth;
    const dose=work+scale*samples[src+1]/skinDepth;
    const ax=work*mx+scale*samples[src+2]/skinDepth,az=work*mz+scale*samples[src+3]/skinDepth;
    const extra=own ? missing/own : 0;
    if(!own){
      // The translated probe misses the receiving cell altogether.
      // Put only its unsupported part on that cell's nearest texel.
      const a=Math.max(hit.i*side,Math.min((hit.i+1)*side-1,Math.round(startX+i*step)));
      const b=Math.max(hit.j*side,Math.min((hit.j+1)*side-1,Math.round(startZ+j*step)));
      const k=a-left+(b-top)*width;
      if(missing)add(k,missing/kernel,depth,dose,ax,az);
      if(dose)add(k,1,depth,dose,ax,az,'inventory');
    }
    for(let t=0;t<count;t++){
      const k=base+offsets[t];
      if(dose && cells[k]===bulk)add(k,weights[t]/own,depth,dose,ax,az,'inventory');
      if(!shares[t])continue;
      const w=shares[t]*(cells[k]===bulk ? 1+extra : 1);
      add(k,w/kernel,depth,dose,ax,az);
    }
  }
}
