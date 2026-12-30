// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createEngagement} from '../experiments/creature-motion/engagement.mjs';
import {creatureInterests} from '../experiments/creature-motion/encounter-engagement.mjs';
const peer=(x,z)=>({id:'ochre',kind:'creature',point:[x,.5,z],radius:.25,approach:false});
const input=(time,observed,extra={})=>({time,position:[0,0,0],route:{velocity:[1,0],radius:.25},observed,...extra});

test('Predicted separation and a same-time gap retain their observation authority',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,-.7)]));
 e.update(input(.1,[peer(1,-.6)]));
 let state=e.update(input(.1,[]));
 assert.equal(state.prediction.remembered,true,'An empty current observation is a gap even at the last timestamp');
 assert.equal(state.reason,'predicted crossing after sight loss');
 for(const time of [.2,.5,.6])state=e.update(input(time,[]));
 assert.equal(state.reason,'predicted route clear');
 assert.equal(state.prediction.remembered,true);
 assert.equal(state.prediction.observedAt,.1);
 assert.equal(state.phase,'resuming');
 state=e.update(input(.7,[peer(1,2)]));
 assert.equal(state.reason,'motion unknown');assert.equal(state.prediction.remembered,false);
 state=e.update(input(.71,[peer(1,2)]));
 assert.equal(state.reason,'observed route clear');assert.equal(state.prediction.remembered,false);
 state=e.update(input(2,[]));assert.equal(state.reason,'observation expired');
});

test('Every sparse coordinate is rejected without changing the next valid prediction',()=>{
 const invalid=[
  {position:[0,,0]},
  {route:{velocity:[1,,],radius:.25}},
  {observed:[{...peer(1,-.6),point:[1,.5,,]}]},
 ];
 for(const change of invalid){
  const e=createEngagement(),reference=createEngagement();
  e.update(input(0,[peer(1,-.7)]));reference.update(input(0,[peer(1,-.7)]));
  assert.throws(()=>e.update(input(.1,[peer(1,-.6)],change)),/finite|velocity|radii/);
  assert.deepEqual(e.update(input(.1,[peer(1,-.6)])),reference.update(input(.1,[peer(1,-.6)])));
 }
 assert.throws(()=>creatureInterests({selfId:'amber',peers:[{id:'ochre',point:[1,.5,,],radius:.25}]}),/world point/);
});

test('A clear peer releases encounter gaze feedback when requested pace resumes',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,-1)]));
 assert.equal(e.update(input(.1,[peer(1,-.9)])).phase,'yielding');
 const state=e.update(input(.5,[peer(1,2)]));
 assert.equal(state.speedScale,1);assert.equal(state.watch,null);
 assert.equal(state.prediction.crossing,false,'Current peer diagnostics survive after engagement releases');
});

test('A gap cannot release a stationary obstruction merely by losing its velocity estimate',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,0)]));
 const prior=e.update(input(.1,[peer(1,0)]));assert.equal(prior.phase,'yielding');
 e.update(input(.2,[]));let state=e.update(input(.3,[peer(1,0)]));
 assert.equal(state.prediction.velocityKnown,false,'Reacquisition must not estimate motion across the gap');
 assert.equal(state.phase,'yielding');assert.equal(state.speedScale,prior.speedScale);
 assert.equal(state.reason,'crossing motion unknown');assert.equal(state.watch.id,'ochre');
 for(let i=4;i<=12;i++){
  state=e.update(input(i/10,i%2?[peer(1,0)]:[]));
  assert.equal(state.phase,'yielding');assert.equal(state.speedScale,prior.speedScale);assert.equal(state.watch.id,'ochre');
 }
 state=e.update(input(1.3,[peer(2,2)]));
 assert.ok(state.speedScale>prior.speedScale,'Actual separation can release the request without inventing velocity');
 assert.equal(state.reason,'motion unknown');
 state=e.update(input(1.4,[peer(2,2)]));assert.equal(state.reason,'observed route clear');
});

const other={...peer(.4,.75),id:'bystander'};
test('A visible bystander cannot promote predicted clearance or inherit recovery watch',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,-.7),other]));e.update(input(.1,[peer(1,-.6),other]));
 let state;
 for(const time of [.2,.5])state=e.update(input(time,[other]));
 const precedingPace=state.speedScale;state=e.update(input(.6,[other]));
 assert.equal(state.phase,'resuming');assert.equal(state.reason,'predicted route clear');
 assert.equal(state.id,'ochre');assert.equal(state.watch.id,'ochre');assert.equal(state.watch.remembered,true);
 assert.ok(state.speedScale>precedingPace&&state.speedScale<1);
});

test('Expiry releases the causal crossing without giving a bystander its gaze commitment',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,0),other]));e.update(input(.1,[peer(1,0),other]));
 const prior=e.update(input(.89,[other]));assert.equal(prior.phase,'yielding');
 const state=e.update(input(.91,[other]));
 assert.equal(state.phase,'resuming');assert.equal(state.reason,'observation expired');
 assert.equal(state.id,'ochre');assert.equal(state.watch,null);assert.equal(state.prediction,null);
 assert.ok(state.speedScale>prior.speedScale&&state.speedScale<1);
});

test('A genuinely crossing second peer can take over the yield commitment',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,0),other]));e.update(input(.1,[peer(1,0),other]));
 const state=e.update(input(.2,[{...other,point:[.4,.5,.1]}]));
 assert.equal(state.phase,'yielding');assert.equal(state.id,'bystander');assert.equal(state.watch.id,'bystander');
 assert.equal(state.reason,'perceived proximity');assert.equal(state.speedScale,0);
});

test('A previously observed second obstruction survives a gap before taking over',()=>{
 const second={...peer(1.4,0),id:'second'};
 const e=createEngagement();e.update(input(0,[peer(1,0),second]));e.update(input(.1,[peer(1,0),second]));
 const prior=e.update(input(.15,[peer(1,0)]));
 const state=e.update(input(.2,[peer(1,2),second]));
 assert.equal(state.phase,'yielding');assert.equal(state.id,'second');
 assert.equal(state.prediction.velocityKnown,false);assert.equal(state.reason,'crossing motion unknown');
 assert.ok(state.speedScale<=prior.speedScale,'Clearing the most urgent obstruction cannot erase the other established one');
});

test('Predicted separation cannot erase an obstruction before its actual reacquisition',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,-.7)]));
 e.update(input(.1,[peer(1,-.6)]));
 let state;for(const time of [.2,.5,.6])state=e.update(input(time,[]));
 assert.equal(state.reason,'predicted route clear');
 const recoveryPace=state.speedScale;
 state=e.update(input(.7,[peer(1,-.6)]));
 assert.equal(state.phase,'yielding');assert.equal(state.prediction.velocityKnown,false);
 assert.equal(state.reason,'crossing motion unknown');assert.ok(state.speedScale<=recoveryPace);
});

test('First reacquisition past memory expiry is independent of an extra empty update',()=>{
 function run(time,emptyBefore=false,point=peer(1,-.6)){
  const e=createEngagement();e.update(input(0,[peer(1,-.7)]));e.update(input(.1,[peer(1,-.6)]));
  for(const t of [.2,.5,.6,.85])e.update(input(t,[]));
  if(emptyBefore)e.update(input(time-.005,[]));
  const seen=e.update(input(time,[point]));
  const after=e.update(input(time+.02,[peer(point.point[0],point.point[2]-.02)]));
  return {seen,after};
 }
 for(const time of [.9167,12]){
  const plain=run(time),extra=run(time,true);
  assert.equal(plain.seen.phase,'watching');assert.equal(plain.seen.speedScale,1);
  assert.equal(plain.seen.watch,null);assert.equal(plain.seen.prediction.velocityKnown,false);
  assert.deepEqual(plain,extra,'An expired obstruction cannot revive only because no empty update cleared it first');
 }
 assert.equal(run(.89).seen.phase,'yielding','Short-gap protection survives before the memory deadline');
 const near=run(12,false,peer(.4,0)).seen;
 assert.equal(near.phase,'yielding');assert.equal(near.speedScale,0,'A genuinely close new observation still requests space immediately');
});

test('Fresh sight after expiry cannot inherit the expired recovery watch',()=>{
 const e=createEngagement();e.update(input(0,[peer(1,0)]));e.update(input(.1,[peer(1,0)]));
 const prior=e.update(input(.89,[]));
 const seen=e.update(input(.91,[peer(1,0)]));
 assert.equal(seen.phase,'resuming');assert.equal(seen.reason,'observation expired');
 assert.equal(seen.id,'ochre');assert.equal(seen.watch,null);assert.equal(seen.prediction,null);
 assert.ok(seen.speedScale>prior.speedScale);
 const next=e.update(input(.92,[peer(1,0)]));
 assert.equal(next.phase,'yielding','Consecutive new observations can establish a new crossing');
 assert.equal(next.prediction.velocityKnown,true);assert.equal(next.watch.id,'ochre');
});

test('Separating and parallel proximity cannot hold the journey indefinitely',()=>{
 const away=createEngagement();let state;
 for(let i=0;i<=100;i++)state=away.update(input(i/10,[peer(-.6,0)]));
 assert.equal(state.speedScale,1);assert.equal(state.watch,null);
 const parallel=createEngagement();
 for(let i=0;i<=100;i++)state=parallel.update(input(i/10,[peer(i/10,.6)],{position:[i/10,0,0]}));
 assert.equal(state.speedScale,1);assert.equal(state.watch,null);
 const leaving=createEngagement();leaving.update(input(0,[peer(.6,0)]));
 const held=leaving.update(input(.1,[peer(.6,0)]));assert.equal(held.speedScale,0);
 state=leaving.update(input(.2,[peer(.6,0)],{route:{velocity:[-1,0],radius:.25}}));
 assert.equal(state.phase,'resuming');assert.ok(state.speedScale>held.speedScale);
 state=leaving.update(input(.6,[peer(.6,0)],{route:{velocity:[-1,0],radius:.25}}));
 assert.equal(state.speedScale,1);assert.equal(state.watch,null);
});

test('Rotating parallel travel does not turn arithmetic roundoff into closing proximity',()=>{
 const e=createEngagement();let state;
 for(let i=0;i<=100;i++){
  const time=i/10,x=.3*time,z=.4*time;
  state=e.update(input(time,[peer(x+.48,z-.36)],{position:[x,0,z],route:{velocity:[.3,.4],radius:.25}}));
 }
 assert.equal(state.speedScale,1);assert.equal(state.watch,null);
});
