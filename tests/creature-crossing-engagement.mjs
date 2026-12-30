// kaminos-test: node
import assert from 'node:assert/strict';
import {createEngagement} from '../experiments/creature-motion/engagement.mjs';

const peer=(x,z)=>({id:'ochre',kind:'creature',point:[x,.5,z],radius:.25,approach:false});
const route={velocity:[1,0],radius:.25};
const input=(time,observed,extra={})=>({time,position:[0,0,0],route,observed,focus:observed[0]??null,...extra});
const encounter=createEngagement();
let state=encounter.update(input(0,[peer(1,-1)]));
assert.equal(state.phase,'watching','A perceived creature can be watched without starting curiosity approach');
assert.equal(state.preserveDestination,true,'Watching must retain the movement owner destination');
assert.equal(state.speedScale,1,'Watching alone must not slow the animal');
state=encounter.update(input(.1,[peer(1,-.9)]));
assert.equal(state.phase,'yielding','An observed crossing inside the route envelope requests yielding');
assert.equal(state.hold,false,'Yielding is a pace request, not a stopped gait clock');
assert.ok(state.speedScale<.5,'The near crossing requests substantial braking');
assert.equal(state.destination,null,'The peer must not become a replacement destination');
assert.equal(state.watch.id,'ochre');
assert.equal(state.watch.remembered,false);
assert.ok(Math.abs(state.prediction.timeToClosest-.95)<1e-8);
// A stationary movement body retains its intended route. Braking cannot make
// the threat disappear merely by removing self velocity from the prediction.
state=encounter.update(input(.2,[peer(1,-.8)]));assert.equal(state.phase,'yielding');
const yieldedPace=state.speedScale;
state=encounter.update(input(.3,[peer(1,2)]));
assert.equal(state.phase,'resuming','Observed separation releases yielding');
assert.ok(state.speedScale>yieldedPace&&state.speedScale<1,'Resumption increases pace from the preceding yield on the independent observation clock');
state=encounter.update(input(2,[peer(1,4)]));
assert.equal(state.speedScale,1,'Pace returns fully without a new play or destination command');
assert.equal(state.preserveDestination,true);
// An unseen, stopped or divergent neighbour cannot manufacture a crossing.
const empty=createEngagement();assert.equal(empty.update(input(0,[])).speedScale,1);
const away=createEngagement();away.update(input(0,[peer(1,1)]));
assert.equal(away.update(input(.1,[peer(1,1.1)])).speedScale,1);
const parallel=createEngagement();parallel.update(input(0,[peer(0,2)]));
assert.equal(parallel.update(input(.1,[peer(.1,2)])).speedScale,1);
// Losing sight is explicitly remembered prediction, not observed clearance.
const hidden=createEngagement();hidden.update(input(0,[peer(1,-1)]));hidden.update(input(.1,[peer(1,-.9)]));
state=hidden.update(input(.2,[]));
assert.equal(state.watch.remembered,true);
assert.equal(state.watch.observedAt,.1);
assert.equal(state.reason,'predicted crossing after sight loss');
state=hidden.update(input(3,[]));
assert.equal(state.speedScale,1,'Missing observations cannot cause an indefinite freeze');
assert.equal(state.reason,'observation expired','Expiry must not claim the way was observed clear');
assert.equal(state.watch,null);
// Reacquisition after a gap has no velocity across the missing interval.
const gap=createEngagement();gap.update(input(0,[peer(2,2)]));gap.update(input(.1,[]));
state=gap.update(input(.2,[peer(1,-1)]));
assert.equal(state.prediction.velocityKnown,false);
assert.equal(state.speedScale,1);
// Existing curiosity remains unchanged when no creature encounter is supplied.
const curiosity=createEngagement(),prop={id:'bronze',point:[5,0,0],approach:true};
assert.equal(curiosity.update({time:0,position:[0,0,0],observed:[prop],focus:prop}).phase,'watching');
assert.equal(curiosity.update({time:2,position:[0,0,0],observed:[prop],focus:prop}).phase,'approaching');


// An alarm keeps the established interruption priority over social pace.
const startled=createEngagement();
assert.equal(startled.update(input(0,[peer(1,-1)],{alarm:{id:'fire',since:0,strength:.5}})).phase,'cautious');
assert.equal(startled.update(input(.1,[peer(1,-.9)],{interrupted:true})).phase,'wandering');
// Bad peer input is refused before the observation clock or memory changes.
const validated=createEngagement();validated.update(input(0,[peer(1,-1)]));
assert.throws(()=>validated.update(input(.1,[{...peer(1,-.9),radius:NaN}])),/positive radii/);
assert.equal(validated.update(input(.1,[peer(1,-.9)])).phase,'yielding');

console.log('Observed crossing watches, yields without owning the gait clock, and releases to the retained journey');
