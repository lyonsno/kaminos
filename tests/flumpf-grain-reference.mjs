// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import * as facets from '../experiments/flumpf-facets.experiment.mjs';

test('the offline grain sample takes both worked tracks and loose ash from the same lab bed',async()=>{
  assert.ok(facets.makeFacetBed,'missing shared bed');
  const field=facets.makeFacetBed();
  while(field.active())field.advance(1/30);
  const {grainPatch}=await import('../tools/flumpf-grain-reference.mjs');
  const patch=grainPatch(field);
  assert.equal(patch.length,64*64*5);
  const at=(x,y)=>patch.slice(5*(64*y+x),5*(64*y+x+1));
  for(const x of [10,54]){
    const [packing,work,mx,mz,finish]=at(x,32);
    assert.ok(packing>0 && work>0 && mx<0 && Math.abs(mz)<.05 && finish>0);
  }
  assert.deepEqual(Array.from(at(32,32)),[0,0,0,0,0]);
});

test('a ray tests actual caps through the periodic seam and correctly shadows a point on the floor',async()=>{
  assert.ok(facets.makeFacetBed,'missing shared bed');
  const {grainBed}=await import('../tools/flumpf-grain-reference.mjs');
  const scene=grainBed(4);
  scene.add(.1,1,.5,.25,.5,0);
  assert.ok(Math.abs(scene.hit(.1,1,1,0,0,-1)-.5)<1e-7);
  assert.ok(Math.abs(scene.hit(4.1,1,1,0,0,-1)-.5)<1e-7);
  assert.equal(scene.hit(2,1,1,0,0,-1),1);
  assert.ok(scene.hit(3,1,0,1,0,.1)<1.1);
  assert.equal(scene.hit(3,1,0,-1,0,1),Infinity);
  const flat=grainBed(4);
  assert.deepEqual(flat.light(2,2,[0,0,1],[.8,0,.6],()=>.5),[.6,.6,0,0,1]);
});

test('invalid material channels and degenerate grains cannot turn into a blank reference',async()=>{
  const {grainBed,workedGrains}=await import('../tools/flumpf-grain-reference.mjs');
  const patch=new Float32Array(64*64*5);
  for(const [channel,value] of [[0,2],[1,-2],[2,-1.2],[3,1.2],[4,1.5],[0,NaN]]){
    patch[channel]=value;
    assert.throws(()=>workedGrains(patch,1),/patch/);
    patch[channel]=0;
  }
  assert.throws(()=>workedGrains(patch,4),/scale/);
  assert.throws(()=>grainBed(4).add(.5,.5,0,.25,.25,0),/grain/);
});

test('grazing rays still see a grain across the seam and escape above it',async()=>{
  const {grainBed}=await import('../tools/flumpf-grain-reference.mjs');
  const g=grainBed(4);
  g.add(.1,1,.5,.25,.5,0);
  assert.ok(g.hit(3,1,.1,1,0,0)<1);
  assert.equal(g.hit(3,1,2,1,0,0),Infinity);
  assert.equal(g.hit(3,2,.25,1,0,1e-14),Infinity);
});

test('opaque worked grains cast shadows and receive indirect light',async()=>{
  const {workedGrains}=await import('../tools/flumpf-grain-reference.mjs');
  const patch=new Float32Array(64*64*5);
  const sums=[];
  for(const p of [0,.8]){
    for(let i=0;i<patch.length;i+=5)patch[i]=p;
    const g=workedGrains(patch,1);
    const sum=[0,0,0,0,0];
    let seed=231;
    const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
    for(let j=0;j<16;j++)for(let i=0;i<16;i++){
      const out=g.light(i+rand(),j+rand(),[0,0,1],[.96,0,.28],rand);
      out.forEach((x,k)=>sum[k]+=x);
    }
    assert.ok(sum[0]>sum[1] && sum[1]>0 && sum[2]>0 && sum[3]>0,JSON.stringify(sum));
    sums.push(sum);
  }
  assert.notEqual(sums[0][1],sums[1][1]);
});

test('elevated grains leave an overhang and shadow the particles below',async()=>{
  const {grainBed}=await import('../tools/flumpf-grain-reference.mjs');
  const g=grainBed(4);
  g.add(.4,1,.4,.45,.32,0,1);
  assert.ok(Math.abs(g.hit(4.4,1,2,0,0,-1)-.68)<1e-7,'missing suspended grain');
  assert.ok(Math.abs(g.hit(.4,1,.1,0,0,1)-.58)<1e-7);
  // Pass under the first four copies before hitting the fifth.
  const distance=g.hit(3.4,1,.1,1,0,.04);
  assert.ok(distance>16.6 && distance<17.4);
  assert.equal(g.hit(.4,1,.1,0,0,-1),.1);
});

test('pressure, repeated work and fresh cover exercise different histories on a level bed',async()=>{
  const {historyPatches}=await import('../tools/flumpf-grain-reference.mjs');
  assert.ok(historyPatches,'missing matched pressure and burial comparison');
  const {loose,press,rub,dust}=historyPatches();
  for(const j of [12,32,51])for(const i of [12,32,51]){
    const k=5*(64*j+i);
    assert.equal(loose[k],0);
    assert.ok(press[k]>.2 && press[k+1]===0);
    assert.ok(Math.abs(rub[k]-press[k])<.001 && rub[k+1]>.8 && rub[k+4]>.4);
    assert.ok(Math.abs(dust[k+1]-.5*rub[k+1])<.002);
    assert.ok(Math.abs(dust[k+4]-.5*rub[k+4])<.002);
  }
});
