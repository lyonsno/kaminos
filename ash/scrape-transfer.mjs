// The four entries at a sample are depth, work, and two doubled-angle
// moments. Work and moments are extensive until the receiver resolves all
// arrivals together. A tool's pressure print stays on the tool's substrate.
import {imprintSide as n} from './coating-contact.mjs';
import {skinSide as side,coveredFraction} from './mesh-contact-contour.mjs';
import {skinDepth,uncovered} from './floor-work.mjs';

const step=side/n;
const radius=side/2, width=side-step+2*radius;
// The deposition stencil is scratch for one synchronous landing. Only
// accumulated values in receiver cells survive into the next landing.
const local=new Uint16Array(width*width);
const offsets=new Uint16Array(4*radius*radius);
const weights=new Float64Array(offsets.length);
const shares=new Float64Array(offsets.length);

// Match erodeWork's overlap with the mobile slice. Removing clean cover
// alone releases nothing. Average over the actual area of each old mark.
function excavate(mark,k,depth,out,index,scale,area=0xffff,cleared=false){
  const parts=mark.surface.samples?.[k]??mark.surface.uniform;
  const bottom=mark.cover-depth;
  for(const {mask,layers} of parts)for(const layer of layers){
    // Local cover can be deeper than the remaining stock at this probe.
    // A sole clearing it lifts every exposed contribution in its contour.
    // Partial cuts and slope slices still stop at their excavation depth.
    if(!layer.work || (!cleared && bottom>=layer.at))continue;
    const amount=cleared ? 1 : Math.min(1,(layer.at-bottom)/(layer.at-layer.bottom));
    const gain=scale*amount*uncovered(layer.at,mark.cover)*coveredFraction(mask & area);
    out[index+1]+=gain*layer.work;
    // A printed groove belongs to its receiver. Only free material
    // retains a travel axis through a further transfer.
    out[index+2]+=gain*layer.mobileX;
    out[index+3]+=gain*layer.mobileZ;
  }
}

// The solver already measured each probe's cut depth. Store fractions of
// the ejected bulk so every outlet can share one immutable footprint.
export function cutFootprint(cuts,x,z,previous,mask,cleared){
  const samples=new Float32Array(4*n*n);
  let sum=0;
  for(let k=0;k<cuts.length;k++)sum+=cuts[k];
  for(let k=0;k<cuts.length;k++){
    if(!cuts[k])continue;
    const i=k%n,j=Math.floor(k/n),fraction=cuts[k]/sum;
    samples[4*k]=fraction;
    if(!previous)continue;
    const scale=skinDepth/(sum*step*step);
    for(let b=j*step;b<(j+1)*step;b++)for(let a=i*step;a<(i+1)*step;a++){
      excavate(previous,a+b*side,cuts[k],samples,4*k,scale,mask[a+b*side],cleared & (1<<k));
    }
  }
  return {samples,x,z};
}

export function mixFootprints(a,b,t){
  const samples=new Float32Array(a.samples.length);
  for(let i=0;i<samples.length;i++)samples[i]=a.samples[i]+t*(b.samples[i]-a.samples[i]);
  return {samples,x:a.x+t*(b.x-a.x),z:a.z+t*(b.z-a.z)};
}

// All exits in a step take material from one exposed layer. At each
// texel measure the combined cut, then divide the excavated work by
// the local thickness going through each edge. Reflect positions
// across that edge without rotating the grain axis.
export function transferSlumps(cells,history,pitch){
  const donors=[];
  for(const c of cells.values()){
    c.mark=history.sample((c.i+.5)*pitch,(c.j+.5)*pitch);
    if(c.exits)donors.push(c);
  }
  // Clean inflow also reshapes cover on a receiver that is worked
  // already, or is taking worked material through another edge.
  for(const c of donors)for(const {to} of c.exits){
    if(c.mark || to.mark)to.gain??=new Float64Array(4*side*side);
  }
  for(const donor of donors){
    const exits=donor.exits.filter(e=>e.to.gain);
    if(!exits.length)continue;
    const loss=donor.mark ? new Float64Array(side*side) : null;
    const work=new Float64Array(4);
    for(let j=0;j<side;j++)for(let i=0;i<side;i++){
      const k=i+j*side;
      let total=0;
      for(const e of exits){
        const di=e.to.i-donor.i,dj=e.to.j-donor.j;
        e.depth=e.mean*(1+di*((2*i+1)/side-1)+dj*((2*j+1)/side-1));
        e.dst=4*((di ? side-1-i : i)+(dj ? side-1-j : j)*side);
        total+=e.depth;
      }
      if(loss){
        loss[k]=total;
        work.fill(0);
        excavate(donor.mark,k,total,work,0,1);
      }
      for(const {to,dst,depth} of exits){
        to.gain[dst]+=depth;
        if(loss)for(let n=1;n<4;n++)to.gain[dst+n]+=work[n]*(depth/total);
      }
    }
    if(loss)donor.slice={loss,depth:donor.outflow};
  }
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
  const scale=parcel.volume*(side/pitch)**2;
  function add(k,w,depth,dose,ax,az){
    const result=cells[k].samples??=new Float64Array(4*side*side),dst=local[k];
    result[dst]+=w*depth;
    result[dst+1]+=w*dose;
    result[dst+2]+=w*ax;
    result[dst+3]+=w*az;
  }
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const src=4*(i+j*n);
    if(!samples[src])continue;
    const base=(i+j*width)*step;
    // A neighbouring deposit can take only the fraction of the optical
    // layer it supports. Keep the balance on the actual mass receiver,
    // distributed over the part of this probe that overlaps it.
    let own=0,missing=0;
    for(let t=0;t<count;t++){
      const cell=cells[base+offsets[t]],w=weights[t];
      if(cell===bulk)own+=w;
      const share=cell===bulk ? w : cell ? w*Math.min(1,cell.h/skinDepth) : 0;
      shares[t]=share;
      missing+=w-share;
    }
    const depth=scale*samples[src]/total,work=depth*speed/skinDepth;
    const dose=work+scale*samples[src+1]/skinDepth;
    const ax=work*mx+scale*samples[src+2]/skinDepth,az=work*mz+scale*samples[src+3]/skinDepth;
    const extra=own ? missing/own : 0;
    if(!own && missing){
      // The translated probe misses the receiving cell altogether.
      // Put only its unsupported part on that cell's nearest texel.
      const a=Math.max(hit.i*side,Math.min((hit.i+1)*side-1,Math.round(startX+i*step)));
      const b=Math.max(hit.j*side,Math.min((hit.j+1)*side-1,Math.round(startZ+j*step)));
      add(a-left+(b-top)*width,missing/kernel,depth,dose,ax,az);
    }
    for(let t=0;t<count;t++){
      const k=base+offsets[t];
      if(!shares[t])continue;
      const w=shares[t]*(cells[k]===bulk ? 1+extra : 1);
      add(k,w/kernel,depth,dose,ax,az);
    }
  }
}
