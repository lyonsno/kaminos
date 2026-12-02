// kaminos-test: node
import assert from 'node:assert/strict';
import {initialGrammar,checkedGrammar,featureCenter,moveFeature} from '../experiments/mothergrammar/grammar.mjs';

const source = initialGrammar();
const start = featureCenter(source, 'mount-a'), end = featureCenter(source, 'mount-b');
const moved = moveFeature(source, 'mount-b', end.map((v,i) => v + [1,2,-1][i]));
assert.notDeepEqual(featureCenter(moved, 'mount-b'), end, 'Moving the second mount must change its authored position');
assert.deepEqual(featureCenter(moved, 'mount-a'), start);
assert.deepEqual(moved.opening,source.opening);
for (const section of source.sections) {
  const wanted=start.map((a,i)=>a+(featureCenter(moved,'mount-b')[i]-a)*section.t);
  assert.deepEqual(featureCenter(moved,section.id),wanted);
}
const middle=start.map((x,i)=>(x+end[i])/2);
const slid=moveFeature(source,source.sections[0].id,middle);
assert.ok(Math.abs(slid.sections[0].t-.5)<1e-12);
assert.deepEqual(source,initialGrammar());
assert.deepEqual(checkedGrammar(JSON.parse(JSON.stringify(slid))),slid);
assert.throws(()=>checkedGrammar({...source,occupancy:NaN}));
assert.throws(()=>checkedGrammar({...source,mounts:[start,start]}));
assert.throws(()=>checkedGrammar({...source,sections:[source.sections[0],source.sections[0]]}));
