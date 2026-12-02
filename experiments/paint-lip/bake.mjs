// Offline: node experiments/paint-lip/bake.mjs. All inverse searches end here.
import {writeFileSync} from 'node:fs';
import {section} from './section.mjs';
import {angles,samples,liftMin,liftMax,curlMax,liftCount,curlCount,atlasBytes} from './basis.mjs';

const packed = Buffer.alloc(atlasBytes);
let offset = 0;
function entry(a,b,c=0) {
  for (const x of [a,b,c,0]) {
    if (!Number.isFinite(x) || Math.abs(x) > 1.000001) throw Error('Atlas coordinate outside packing domain');
    packed.writeInt16LE(Math.round(x*32767),offset); offset += 2;
  }
}

function bakeDirection(lift,curl,angle) {
  const mean = Math.asin(lift / (curl ? Math.sin(curl/2)/(curl/2) : 1));
  const rootAngle = mean+curl/2;
  const project = t => {
    const [x,h] = section(lift,curl,t);
    return x*Math.cos(angle)-h*Math.sin(angle);
  };
  // At a grazing tangent the map from arclength to projected position folds.
  const cuts = [0,1];
  for(const tangent of [-Math.PI/2,Math.PI/2]) {
    const t = (rootAngle+angle-tangent)/curl;
    if (t>0 && t<1) cuts.splice(1,0,t);
  }
  for(const face of [0,1]) {
    let lo,hi;
    for(let i=1;i<cuts.length;i++) {
      const left=cuts[i-1],right=cuts[i];
      const back = Math.cos(rootAngle+angle-curl*(left+right)/2)<0;
      if (Number(back)===face) {lo=left;hi=right;break;}
    }
    if(lo===undefined) {
      // Continue a vanishing branch at the endpoint closest to grazing.
      lo=hi=Math.abs(Math.cos(rootAngle+angle)) < Math.abs(Math.cos(rootAngle+angle-curl)) ? 0 : 1;
    }
    if(project(lo)>project(hi)) [lo,hi]=[hi,lo];
    const start=project(lo),end=project(hi);
    entry(start,end);
    for(let k=0;k<samples;k++) {
      const p=start+(end-start)*k/(samples-1);
      let a=lo,b=hi;
      for(let iter=0;iter<19 && a!==b;iter++) {
        const t=(a+b)/2;
        if(project(t)<p) a=t; else b=t;
      }
      const t=k===0?lo:k===samples-1?hi:(a+b)/2;
      const [x,h]=section(lift,curl,t);
      entry(t,h,x);
    }
  }
}
for(let i=0;i<liftCount;i++) for(let j=0;j<curlCount;j++) {
  for(let k=0;k<angles;k++) bakeDirection(liftMin+(liftMax-liftMin)*i/(liftCount-1),curlMax*j/(curlCount-1),Math.PI*(k/(angles-1)-.5));
}
if(offset!==atlasBytes) throw Error('Incomplete atlas');
writeFileSync(new URL('./correspondence.bin',import.meta.url),packed);
