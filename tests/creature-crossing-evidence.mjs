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
 const state=e.update(input(2,[peer(1,2)]));
 assert.equal(state.speedScale,1);assert.equal(state.watch,null);
 assert.equal(state.prediction.crossing,false,'Current peer diagnostics survive after engagement releases');
});
