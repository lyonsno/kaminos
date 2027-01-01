// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {SurfaceTeacher} from '../src/surface-teacher.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

// The eye sees the floor. Only the wall at +X can return a second direct-light sample.
test('record the second surface and its weighted incident light, excluding direct and sky',async()=>{
 await withKaminosGpu(async({device})=>{
  const floor={a:[-3,0,-3],b:[0,0,3],c:[3,0,-3],materialIndex:0};
  const wall={a:[.3,0,-5],b:[.3,5,0],c:[.3,0,5],materialIndex:1};
  const opts={triangles:[wall,floor],materials:[.6,.9].map(v=>({color:[v,v,v],roughness:.7,metalness:0})),
   lights:[{type:'directional',position:[-1,1,0],color:[2,2,2]}],environment:0,bounces:2};
  const t=new SurfaceTeacher(device,opts);
  const rays=Array.from({length:128},(_,i)=>({origin:[i===0?6:0,1,0],direction:[0,-1,0]}));
  try{
   const two=await t.evaluate(rays,{sample:7});
   t.setTransport({bounces:1});
   const direct=await t.evaluate(rays,{sample:7});
   await assert.rejects(t.secondLight(rays),/two surface/);
   t.setTransport({bounces:4,environment:3});
   const batch=await t.secondLight(rays,{sample:6,samples:2});
   assert.equal(batch.data.length,rays.length*2*4);
   const one=await t.secondLight(rays,{sample:7});
   assert.deepEqual(batch.data.slice(rays.length*4),one.data);
   let n=0;
   rays.forEach((_,i)=>{
    const j=i*4,amount=one.data[j+2];
    assert.ok(Math.abs(amount-(two[i][0]-direct[i][0]))<1e-5);
    if(!i)assert.equal(one.ids[j+3],0xffffffff);
    if(amount>0){
     assert.equal(one.triangles[one.indices[one.ids[j+3]]],wall);
     assert.ok(one.data[j]>=0&&one.data[j+1]>=0&&one.data[j]+one.data[j+1]<=1.00001);
     n++;
    }
   });
   assert.ok(n>5);
   t.setLights([{...opts.lights[0],position:[1,1,0]}]);
   const dark=await t.secondLight(rays,{sample:7});
   assert.ok(rays.every((_,i)=>dark.data[i*4+2]===0));
   await assert.rejects(t.secondLight(rays,{samples:0}),/samples/);
  }finally{t.dispose();}
 });
});
