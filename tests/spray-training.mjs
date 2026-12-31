// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {trainingPair} from '../tools/spray-training.mjs';
import {stripLights} from '../experiments/coating-peel/spray-display.mjs';

const sequence=(...values)=>()=>values.shift();
const near=(a,b)=>a.forEach((x,i)=>assert.ok(Math.abs(x-b[i])<1e-10));
test('sample half and difference angles in the coupon frame and keep a paired broad control',async()=>{
  // theta_h = theta_d = pi/6, both azimuths zero. One direction is vertical.
  const shot=await trainingPair(sequence(1/3,1/3,0,0,.94999),()=>assert.fail('unexpected material draw'));
  near(shot.view,[Math.sqrt(.75),.5,0]);
  near(shot.broad,[0,1,0]);
  assert.equal(shot.light,shot.broad);
  assert.equal(shot.source,'half-difference');
});

test('at the five-percent boundary replace the light only and center the actual strip on it',async()=>{
  let calls=0;
  const shot=await trainingPair(sequence(.25,0,0,0,.95),async view=>{
    near(view,[Math.sin(Math.PI/8),Math.cos(Math.PI/8),0]);
    return ++calls===1?null:[0,.6,.8];
  });
  assert.equal(calls,2);
  near(shot.view,shot.broad);
  assert.equal(shot.source,'material');
  near(stripLights(...shot.angles)[3].position,[0,.6,.8]);
});

test('reject a below-horizon pair before choosing a strategy and surface a failed reflection draw',async()=>{
  const shot=await trainingPair(sequence(.75,.75,0,0,0,0,0,0,.2),()=>assert.fail());
  near(shot.view,[0,1,0]);
  await assert.rejects(trainingPair(sequence(0,0,0,0,.99),async()=>null),/reflection/);
  await assert.rejects(trainingPair(sequence(NaN,0,0,0,.2),async()=>null),/uniform/);
});

test('keep a physical reflection that leaves the panel, skipping rejected draws',async()=>{
  const {reflectionAt}=await import('../tools/spray-training.mjs');
  const data=new Float32Array(36);
  data.set([0,1,0,-2]);
  data.set([0,-1,0,4],12);
  data.set([0,1,0,-1],24);
  assert.equal(reflectionAt(data,0),null);
  assert.equal(reflectionAt(data,1),null);
  assert.deepEqual(reflectionAt(data,2),[0,1,0]);
  data[3]=-3;
  assert.throws(()=>reflectionAt(data,0),/primary/);
  assert.throws(()=>reflectionAt(data,3),/record/);
  await assert.rejects(trainingPair(sequence(0,0,0,0,.97),async()=>[0,2,0]),/unit/);
});

test('label the paired strips with matching independent ray lanes and frame seeds',async()=>{
  const {labelStrips}=await import('../tools/spray-training.mjs');
  const control=[1],lights=[2],ray={origin:[0,2,0],direction:[0,-1,0]};
  const calls=[];
  const t={setLights(l){this.l=l;},async evaluate(r,{sample}){
    assert.ok(r.every(q=>q===ray));
    calls.push([this.l,sample,r.length]);
    return r.map((_,i)=>[i,this.l[0],sample,1]);
  }};
  const pair=await labelStrips(t,{ray,control,lights},3,20);
  assert.deepEqual(pair,{baseline:[1,1,20],mixed:[1,2,20]});
  assert.deepEqual(calls,[[control,20,3],[lights,20,3]]);
  calls.length=0;
  await labelStrips(t,{ray,control,lights:control},3,21);
  assert.equal(calls.length,1);
  t.evaluate=async()=>[];
  await assert.rejects(labelStrips(t,{ray,control,lights},3,22),/label/);
});

test('unwritten teacher lanes cannot become black examples',async()=>{
  const {labelStrips}=await import('../tools/spray-training.mjs');
  const control=[],query={control,lights:control,ray:{}};
  const t={setLights(){},evaluate:()=>[[0,0,0,1]]};
  assert.deepEqual((await labelStrips(t,query,1,0)).mixed,[0,0,0]);
  for(const batch of [Array(1),[[0,0,0,0]],[[1,2,3,0]],[[1,2,3]],[[NaN,0,0,1]]]){
    t.evaluate=()=>batch;
    await assert.rejects(labelStrips(t,query,1,0),/label/);
  }
});
