import {shoeSweep} from './mesh-underside.mjs';
import {imprintSide} from './coating-contact.mjs';
import {mixFootprints} from './scrape-transfer.mjs';

// Route removed volume through the struck cells of one receiver. Open
// neighbors form its lips. Two separated feet therefore have separate lips.
const offsets=[[-1,0],[1,0],[0,-1],[0,1]];
const key=(i,j)=>i+','+j;

// A narrow tooth unloads through its open sides. On a broad sole some
// ash is closer to the leading edge. Give it a forward way out without
// treating every frame boundary in a narrow groove as an open bank.
function sideBanks(cells,pitch,release,{shoe,dx,dz,from,to,height},fraction){
  const span=Math.hypot(dx,dz),nx=dz/span,nz=-dx/span;
  const cut=new Set(cells.map(c=>key(c.i,c.j)));
  // A bare stripe through the swept bed isn't an exit. Look back from
  // the final pose by one diameter to include any projecting toe, even
  // if the drag event itself travelled less than that.
  const tips=new Map();
  let outline;
  function covered(i,j,id){
    if(tips.has(id))return tips.get(id);
    const d=2*shoe.radius;
    outline??=shoeSweep(shoe.map,[to[0]+nz*d,to[1],to[2]-nx*d],to,shoe.yaw);
    let low=Infinity;
    for(let u=0;u<imprintSide;u++)for(let v=0;v<imprintSide;v++){
      const x=(i+(u+.5)/imprintSide)*pitch,z=(j+(v+.5)/imprintSide)*pitch;
      low=Math.min(low,outline.height(x,z));
    }
    tips.set(id,low);
    return low;
  }
  const lanes=new Map();
  function lane(i,j,id){
    if(lanes.has(id))return lanes.get(id);
    let low=Infinity;
    for(let u=0;u<imprintSide;u++)for(let v=0;v<imprintSide;v++){
      const x=(i+(u+.5)/imprintSide)*pitch,z=(j+(v+.5)/imprintSide)*pitch;
      low=Math.min(low,shoe.soleOffsetAt(x,z,Infinity));
    }
    const top=height('floor',(i+.5)*pitch,(j+.5)*pitch);
    const section={low,top};
    lanes.set(id,section);
    return section;
  }
  for(const c of cells){
    const t=((c.x-from[0])*dx+(c.z-from[2])*dz)/(span*span);
    const base=from[1]+(to[1]-from[1])*Math.max(0,Math.min(1,t));
    // Walk to either side in cell units, crossing both grid lines on
    // a corner. Outside the finite sole the section is empty.
    function exit(ux,uz,frontLimit=Infinity){
      let i=c.i,j=c.j,rx=.5,rz=.5;
      for(;;){
        const vx=rx/Math.abs(ux),vz=rz/Math.abs(uz);
        const dist=Math.min(vx,vz);
        if(vx<=vz+1e-9){i+=Math.sign(ux);rx++;}
        if(vz<=vx+1e-9){j+=Math.sign(uz);rz++;}
        if(dist>=frontLimit)return;
        // A plunge can cut well ahead of its pivot. No cell actually
        // carved by this stroke is an open exit, even while lifting.
        const id=key(i,j);
        if(cut.has(id))continue;
        if(frontLimit===Infinity){
          const {low,top}=lane(i,j,id);
          if(low+base<=Math.min(c.top,top)+1e-8)continue;
        }
        else if(dist<(1-t)*span/pitch || covered(i,j,id)<=c.top+1e-8)continue;
        return {dist,x:(i+.5)*pitch,z:(j+.5)*pitch,ux,uz};
      }
    }
    const left=exit(-nx,-nz),right=exit(nx,nz);
    const nearest=Math.min(left.dist,right.dist);
    let front=nearest>1 && nearest>(1-t)*span/pitch && exit(-nz,nx,nearest);
    // Two separate feet can cover adjacent cells without closing the
    // gap between them. Probe across to the neighbouring centres on
    // both sides, or further if it takes longer to reach the front.
    if(front){
      const width=Math.ceil(Math.max(1,front.dist)*imprintSide);
      for(let k=-width;k<=width;k++){
        const d=k*pitch/imprintSide;
        if(shoe.soleOffsetAt(c.x+nx*d,c.z+nz*d,Infinity)+base>c.top+1e-8){
          front=null;
          break;
        }
      }
    }
    // Split the medial cell continuously when the two banks are tied.
    const share=Math.max(0,Math.min(1,.5+.5*(right.dist-left.dist)));
    function send(p,w){
      if(!w)return;
      let source;
      if(p===front)source=c.pushed ? c : {...c,pushed:true,volume:c.volume*w,closed:(c.closed??0)*w};
      release(p.x-p.ux*pitch*.49,p.z-p.uz*pitch*.49,c.top,
        c.volume*w,p.ux,p.uz,(c.closed??0)*w,c.footprint,source);
    }
    const moving=c.pushed ? 1 : fraction;
    if(front)send(front,moving);
    else{
      send(left,share*moving);
      send(right,(1-share)*moving);
    }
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
    // Only the new cut was pressed down. The ridge is already in flight.
    cells=cells.filter(c=>!c.pushed);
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
