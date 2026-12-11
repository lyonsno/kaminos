// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {hillside} from '../experiments/hill-terrain/strata-source.mjs';
import {resolveCut} from "../experiments/hill-terrain/strata-support.mjs";
import * as ledge from '../experiments/hill-terrain/strata.mjs';

// Both traversals start from exactly the same generated rock and physical cut.
test('local mechanics follows a cut across its first footprint and reproduces the complete ledge', async () => {
  assert.equal(typeof ledge.compareLedge, 'function', 'the connected bank needs a whole-ledge / event-local comparison');
  const shallow = await ledge.compareLedge({depth: 3,jointOffset:0});
  const deep = await ledge.compareLedge({depth: 5,jointOffset:0});
  for (const run of [shallow, deep]) {
    assert.deepEqual(run.local.failures, run.whole.failures);
    assert.deepEqual(run.local.released, run.whole.released);
    assert.deepEqual(run.local.rest, run.whole.rest);
    assert.ok(run.local.checked.length < run.whole.checked.length);
  }
  assert.equal(shallow.local.released.length, 0);
  assert.ok(shallow.local.peakDemand > 0);
  assert.ok(deep.local.events.some(e=>e.solvedOutsideCut.length>0));
  assert.ok(deep.local.released.length > 0);
  assert.ok(deep.local.checked.some(id => !deep.local.cutIds.includes(id)), 'force crosses the excavation footprint');
  assert.ok(deep.local.released.every(id => !deep.local.attached.includes(id)), 'source solids leave the bank');
});


test('moving a joint on the same beds changes when the lip leaves and where it rests', () => {
  const a=ledge.compareLedge({jointOffset:-.6});
  const b=ledge.ledgeHistory({jointOffset:0});
  assert.deepEqual(a.local.events.map(e=>e.released),a.whole.events.map(e=>e.released));
  assert.deepEqual(a.local.rest,a.whole.rest);
  const first=r=>r.events.find(e=>e.released.length).depth;
  assert.ok(first(a.local)<first(b));
  assert.equal(a.local.exported.length,0);
  const source=hillside({seed:47,jointOffset:-.6});
  const volume=a.local.released.reduce((sum,id)=>sum+source.slabs[id].volume,0);
  assert.ok(Math.abs(volume-a.local.releasedVolume)<1e-9);
  const drop=a.local.deposit.map(b=>b.origin[1]-b.pose[1]);
  assert.ok(Math.max(...drop)>.5,'the mass centre of a released piece clears a substantial part of the cap thickness');
  const accounted=a.local.deposit.flatMap(b=>b.ids).sort((a,b)=>a-b);
  assert.deepEqual(accounted,[...a.local.released].sort((a,b)=>a-b));
});
test('a quiet slope and a cut across the full face retain distinct work footprints', () => {
  const quiet=ledge.ledgeHistory({reach:0});
  assert.deepEqual(quiet.checked,[]);
  assert.deepEqual(quiet.released,[]);
  const local=ledge.ledgeHistory({depth:3,reach:3});
  const wide=ledge.compareLedge({depth:3,reach:15});
  assert.ok(wide.local.checked.length>local.checked.length);
  assert.deepEqual(wide.local.released,wide.whole.released);
  assert.deepEqual(wide.local.failures,wide.whole.failures);
});

test('a free slab can tip from a residual toe once the available foot cannot resist its weight',()=>{
  const run=front=>{
    const source=hillside({seed:47,jointOffset:0}),s=source.strips[4].at(-1);
    const state={front:source.strips.map(()=>1.8),gone:new Set(),broken:new Set(s.edges.map(e=>e.id))};
    state.front[4]=front;
    return resolveCut(source,state,[s.id],'local').freed.flat();
  };
  assert.equal(run(-.3).length,0);
  assert.equal(run(-1.64).length,1);
});

test('the whole-ledge reference lets intact bedding deform under redistributed load',()=>{
  const h=ledge.ledgeHistory({depth:3},'whole');
  assert.ok(h.events.some(e=>e.beddedResponseM>1e-6),'an intact panel beyond the cut changes pose relative to its initial gravity equilibrium');
});
