import {mixFootprints} from './scrape-transfer.mjs';

// Route removed volume through the struck cells of one receiver. Open
// neighbors form its lips. Two separated feet therefore have separate lips.
const offsets=[[-1,0],[1,0],[0,-1],[0,1]];
const key=(i,j)=>i+','+j;

export function releaseScrapeLips(cells,pitch,release) {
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
