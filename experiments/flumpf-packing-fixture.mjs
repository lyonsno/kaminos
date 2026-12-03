import {BoxGeometry,Mesh} from '../lib/three.core.js';
import {bakeUnderside,shoeSweep} from '../ash/mesh-underside.mjs';

const centers=[-.60,.60], sourceZ=-.22, destZ=.40, sourceHeight=.048;
function sole(width,length) {
  const mesh=new Mesh(new BoxGeometry(width,.04,length).translate(0,.02,0));
  const map=bakeUnderside(mesh);
  mesh.geometry.dispose();mesh.material.dispose();
  return map;
}
const platen=sole(.81,.39), pickup=sole(.22,.22);

function stroke(field,map,from,to) {
  return field.sweep(from,to,map.radius,shoeSweep(map,from,to,0));
}

export function preparePacking(field,flatShoe) {
  const pitch=field.pitch, area=pitch*pitch;
  for(const x of centers) {
    const depth=x<0 ? sourceHeight : sourceHeight/(1-field.poreFraction);
    for(let i=-19;i<19;i++) for(let j=-9;j<9;j++) {
      field.add('floor',x+(i+.5)*pitch,sourceZ+(j+.5)*pitch,depth*area);
    }
  }
  const right=centers[1];
  stroke(field,platen,[right,.12,sourceZ],[right,sourceHeight,sourceZ]);
  let stage='prepared', doses=null, presses=null;
  const tops=z=>centers.map(x=>field.height('floor',x+pitch*.5,z+pitch*.5));
  return {
    read:()=>({stage,sourceHeights:tops(sourceZ),depositHeights:tops(destZ),doses,presses}),
    transfer() {
      if(stage!=='prepared') throw Error('Reset the beds before taking another sample');
      // Collect just this stroke's fresh ejecta. The fixture meters each
      // stream onto a clean square and leaves its surplus at the scrape lip.
      const batches=centers.map(x=>{
        const start=field.parcels.length;
        stroke(field,pickup,[x-.20,0,sourceZ],[x+.20,0,sourceZ]);
        const packets=field.parcels.slice(start);
        let bulk=0,closed=0;
        for(const p of packets){bulk+=p.volume;closed+=p.closed;}
        return {packets,bulk,closed};
      });
      const mass=.8*Math.min(...batches.map(b=>b.bulk+b.closed));
      if(!(mass>0)) {stage='empty';throw Error('A source bed was empty. Reset the comparison.');}
      doses=batches.map(({packets,bulk,closed},side)=>{
        const share=mass/(bulk+closed);
        for(const p of packets){p.volume*=1-share;p.closed*=1-share;}
        const size=20, count=size*size;
        for(let i=0;i<size;i++) for(let j=0;j<size;j++) {
          field.emit({x:centers[side]+(i+.5-size/2)*pitch,z:destZ+(j+.5-size/2)*pitch,y:.18,
            volume:bulk*share/count,closed:closed*share/count,vy:0});
        }
        return {mass,bulk:bulk*share,closed:closed*share};
      });
      stage='transferred';
    },
    press() {
      if(stage!=='transferred' || field.active()) throw Error('Let the transferred ash settle before pressing both pads');
      const heights=tops(destZ);
      const intrusion=Math.min(.006,Math.min(...heights)*.20);
      if(!(intrusion>0)) throw Error('Both pads need ash under the shoe');
      presses=centers.map((x,i)=>{
        const top=heights[i];
        const result=stroke(field,flatShoe,[x,top+.04,destZ],[x,top-intrusion,destZ]);
        return {top,intrusion,compacted:result.compacted,ejected:result.removed};
      });
      stage='pressed';
    },
  };
}
