// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {section} from '../experiments/paint-lip/section.mjs';

// Independent projection of a densely tessellated cross-section. Keep the
// first visible surface for rays arriving from above the oxide.
function firstHit(points, x, slope) {
  let closest = null;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i-1], [bx, by] = points[i];
    const start = ax - slope * ay, end = bx - slope * by;
    const fraction = (x - start) / (end - start);
    if (fraction >= 0 && fraction <= 1) {
      const height = ay + (by-ay)*fraction;
      if (!closest || height > closest.height) closest = {height, t:(i-1+fraction)/(points.length-1),face:end>start?0:1};
    }
  }
  return closest;
}

test('at fixed lift the straight lip hides the backing mark and the curled lip reveals it', () => {
  const points = curl => Array.from({length:1025}, (_, i) => section(.4,curl,i/1024));
  assert.ok(Math.abs(points(2.3).at(-1)[1]-.4) < 1e-12);
  assert.ok(firstHit(points(0), .79, .06));
  assert.equal(firstHit(points(2.3), .79, .06), null);
});

import {readFileSync} from 'node:fs';
import {angles,samples,width,selectPose,atlasBytes} from '../experiments/paint-lip/basis.mjs';
const encoded=readFileSync(new URL('../experiments/paint-lip/correspondence.bin',import.meta.url));
const packed=new Int16Array(encoded.buffer,encoded.byteOffset,encoded.byteLength/2);

function fromAtlas(rowData, x, slope) {
  const theta=Math.atan(slope), p=x*Math.cos(theta);
  const angle=(theta/Math.PI+.5)*(angles-1);
  const k=Math.min(angles-2,Math.floor(angle)), f=angle-k;
  const sample=(side,i,c)=>{
    const index=((2*k+side)*width+i)*4+c;
    return rowData[index]*(1-f)+rowData[index+2*width*4]*f;
  };
  let nearest=null;
  for(const side of [0,1]) {
    const a=sample(side,0,0),b=sample(side,0,1);
    if(b-a<=1e-5 || p<a || p>b) continue;
    const q=(p-a)/(b-a)*(samples-1),j=Math.min(samples-2,Math.floor(q)),s=q-j;
    const channel=c=>sample(side,1+j,c)*(1-s)+sample(side,2+j,c)*s;
    const height=channel(1);
    if(!nearest || height>nearest.height) nearest={height,t:channel(0),face:side};
  }
  return nearest;
}

test('at held-out poses the baked field preserves backing visibility and paint addresses', () => {
  for(const lift of [.27,.40,.53]) for(const curl of [.3,1.5,2.1]) {
    const data=selectPose(packed,lift,curl);
    const points=Array.from({length:513},(_,i)=>section(lift,curl,i/512));
    let total=0,visibilityMisses=0,distance=0,matched=0;
    for(const slope of [-1.63,-.57,.06,.71,2.13]) for(let i=0;i<181;i++) {
      const x=-.6+i*.01;
      const ref=firstHit(points,x,slope),fit=fromAtlas(data,x,slope);
      total++;
      if((ref?.face??2)!==(fit?.face??2)){visibilityMisses++;continue;}
      if(ref){distance+=Math.abs(ref.t-fit.t);matched++;}
    }
    assert.ok(visibilityMisses/total<.025,JSON.stringify({lift,curl,total,visibilityMisses}));
    assert.ok(distance/matched<.022,JSON.stringify({lift,curl,distance,matched}));
  }
});
test('zero curl produces the same control and both lifts expose their intended discriminator', () => {
  assert.equal(packed.byteLength,atlasBytes);
  assert.ok(fromAtlas(selectPose(packed,.4,0),.79,.06));
  assert.equal(fromAtlas(selectPose(packed,.4,2.1),.79,.06),null);
  assert.throws(()=>selectPose(packed,.4,NaN),/range/);
  assert.throws(()=>selectPose(packed.subarray(1),.4,0),/Incomplete/);
});

test('a ray just inside the free tip still sees paint between stored poses', () => {
  const lift=.4, curl=1.5, angleIndex=35;
  const slope=Math.tan(Math.PI*(angleIndex/(angles-1)-.5));
  const [tipX, tipY]=section(lift,curl,1);
  const groundAtTip=tipX-tipY*slope, data=selectPose(packed,lift,curl);
  const points=Array.from({length:1025},(_,i)=>section(lift,curl,i/1024));
  for(const [delta,visible] of [[-.001,true],[.001,false]]){
    const x=groundAtTip+delta;
    assert.equal(Boolean(firstHit(points,x,slope)),visible);
    assert.equal(Boolean(fromAtlas(data,x,slope)),visible,'free-end coverage at '+delta);
  }
});
