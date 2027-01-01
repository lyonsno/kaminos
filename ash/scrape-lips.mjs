import {imprintSide} from './coating-contact.mjs';
import {mixFootprints} from './scrape-transfer.mjs';

// Route removed volume through the struck cells of one receiver. Open
// neighbors form its lips. Two separated feet therefore have separate lips.
const offsets=[[-1,0],[1,0],[0,-1],[0,1]];
const key=(i,j)=>i+','+j;

// A translating sole ploughs across its path. The front and back of
// the *current frame's* cut are not open banks. Use the same projected
// underside as the load calculation, including gaps between the teeth.
function sideBanks(cells,pitch,release,{shoe,dx,dz,from,to,height},fraction){
  const span=Math.hypot(dx,dz),nx=dz/span,nz=-dx/span;
  const tops=new Map(cells.map(c=>[key(c.i,c.j),c.top]));
  const lanes=new Map();
  function lane(i,j){
    const id=key(i,j);
    if(lanes.has(id))return lanes.get(id);
    let low=Infinity;
    for(let u=0;u<imprintSide;u++)for(let v=0;v<imprintSide;v++){
      const x=(i+(u+.5)/imprintSide)*pitch,z=(j+(v+.5)/imprintSide)*pitch;
      low=Math.min(low,shoe.soleOffsetAt(x,z,Infinity));
    }
    // Restore the pre-cut height only where this stroke actually cut.
    // A high foot can clear the ash beside a deeper cut.
    const top=tops.get(id)??height('floor',(i+.5)*pitch,(j+.5)*pitch);
    const section={low,top};
    lanes.set(id,section);
    return section;
  }
  for(const c of cells){
    const t=((c.x-from[0])*dx+(c.z-from[2])*dz)/(span*span);
    const base=from[1]+(to[1]-from[1])*t;
    // Walk to either side in cell units, crossing both grid lines on
    // a corner. Outside the finite sole the section is empty.
    function exit(sign){
      const ux=sign*nx,uz=sign*nz;
      let i=c.i,j=c.j,rx=.5,rz=.5;
      for(;;){
        const vx=rx/Math.abs(nx),vz=rz/Math.abs(nz);
        const dist=Math.min(vx,vz);
        if(vx<=vz+1e-9){i+=Math.sign(ux);rx++;}
        if(vz<=vx+1e-9){j+=Math.sign(uz);rz++;}
        const {low,top}=lane(i,j);
        if(low+base>Math.min(c.top,top)+1e-8)return {dist,x:(i+.5)*pitch,z:(j+.5)*pitch,ux,uz};
      }
    }
    const left=exit(-1),right=exit(1);
    // Split the medial cell continuously when the two banks are tied.
    const share=Math.max(0,Math.min(1,.5+.5*(right.dist-left.dist)));
    function send(p,w){
      if(w)release(p.x-p.ux*pitch*.49,p.z-p.uz*pitch*.49,c.top,
        c.volume*w,p.ux,p.uz,(c.closed??0)*w,c.footprint);
    }
    send(left,share*fraction);
    send(right,(1-share)*fraction);
  }
}

export function releaseScrapeLips(cells,pitch,release,motion) {
  if(motion?.shoe.map && (motion.dx || motion.dz)){
    // A vertical press still has a full perimeter. Blend by the squared
    // horizontal component of travel so a small wobble can't switch modes.
    const travel=motion.dx**2+motion.dz**2;
    const fraction=travel/(travel+(motion.to[1]-motion.from[1])**2);
    sideBanks(cells,pitch,release,motion,fraction);
    if(fraction===1)return;
    for(const c of cells){
      c.volume*=1-fraction;
      c.closed=(c.closed??0)*(1-fraction);
    }
  }
  const byPosition=new Map(cells.map(c=>[key(c.i,c.j),c]));
  const wave=[];
  for (const cell of cells) {
    cell.neighbors=offsets.map(([di,dj])=>byPosition.get(key(cell.i+di,cell.j+dj)));
    if (cell.neighbors.some(n=>!n)) {
      cell.distance=0;
      wave.push(cell);
    }
  }
  // A breadth-first walk establishes the shortest connected route to an
  // edge. Moving volume down those distances in reverse order is linear.
  for (let i=0;i<wave.length;i++) {
    const cell=wave[i];
    for (const n of cell.neighbors) if (n && n.distance===undefined) {
      n.distance=cell.distance+1;
      wave.push(n);
    }
  }
  for (let i=wave.length-1;i>=0;i--) {
    const cell=wave[i];
    const outward=n=>(n?.distance ?? -1)===cell.distance-1;
    const exits=cell.neighbors.filter(outward).length;
    const share=cell.volume/exits, closed=(cell.closed??0)/exits;
    for (let k=0;k<offsets.length;k++) {
      const n=cell.neighbors[k];
      if (!outward(n)) continue;
      if (n) {
        if(cell.footprint)n.footprint=mixFootprints(n.footprint,cell.footprint,share/(n.volume+share));
        n.volume+=share; n.closed=(n.closed??0)+closed;
      }
      else {
        const [dx,dz]=offsets[k];
        release(cell.x+dx*pitch*.51,cell.z+dz*pitch*.51,cell.top,share,dx,dz,closed,cell.footprint);
      }
    }
  }
}
