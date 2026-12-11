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

test('force from a falling fragment reaches the attached rock it actually touches', () => {
  const pair=ledge.compareLedge({location:6}),run=pair.local;
  assert.deepEqual(run.rest,pair.whole.rest);
  assert.ok(run.events.some(e=>e.contactReleased.length>0),'rockfall must dislodge another attached panel at unchanged excavation depth');
  assert.ok(run.events.some(e=>e.loadedByContact?.length>0), 'no measured reaction from a falling piece reached attached mechanics');
  assert.ok(run.events.every(e=>(e.loadedByContact??[]).every(id=>e.contactSolved.includes(id))));
});

test('a downward load on a partly excavated lip can break a joint before further excavation', () => {
  const source=hillside({seed:47,jointOffset:-.6});
  const state={front:source.strips.map(()=>1.8),gone:new Set(),broken:new Set()};
  resolveCut(source,state,[],'local');
  const lip=source.strips[4].at(-1);
  state.front[4]=-1.5;
  const held=resolveCut(source,state,[lip.id],'local');
  assert.equal(held.freed.length,0);
  state.contactLoads=new Map([[lip.id,[2e6,0,0]]]);
  const loaded=resolveCut(source,state,[lip.id],'local');
  assert.ok(loaded.failures.length>0 || loaded.freed.length>0,'support ignored an applied load at unchanged cut depth');
});

test('each admitted resting fragment has held a supported quiet pose over the preceding second', async () => {
  const C=await import('../node_modules/cannon-es/dist/cannon-es.js');
  const step=C.World.prototype.step,sleep=C.Body.prototype.sleep,histories=new Map(),admitted=[];
  C.World.prototype.step=function(...args){
    for(const body of this.bodies){
      if(!body.mass||body.sleepState===C.Body.SLEEPING)continue;
      const history=histories.get(body)??[];
      history.push([body.position.clone(),body.quaternion.clone()]);
      if(history.length>90)history.shift();
      histories.set(body,history);
    }
    const value=step.apply(this,args);
    for(const c of this.contacts){
      if(!c.enabled)continue;
      const tangentForce=Math.hypot(...c.tangents.map(t=>t.multiplier));
      assert.ok(tangentForce<=this.defaultContactMaterial.friction*Math.max(0,c.multiplier)+1e-6,
        'a manifold exerted friction without corresponding normal pressure');
    }
    return value;
  };
  C.Body.prototype.sleep=function(){
    const history=histories.get(this);
    if(history?.length){
      const [pos,q]=history[0],rot=this.quaternion;
      const dot=q.x*rot.x+q.y*rot.y+q.z*rot.z+q.w*rot.w;
      const swept=this.position.distanceTo(pos)+2*this.boundingRadius*Math.sqrt(Math.max(0,1-dot*dot));
      const supported=this.world.contacts.some(c=>{
        if(!c.enabled||!(c.multiplier>0))return false;
        const vertical=c.tangents.reduce((f,t)=>f+t.t.y*t.multiplier,c.ni.y*c.multiplier);
        return (c.bi===this&&vertical<0)||(c.bj===this&&vertical>0);
      });
      admitted.push({swept,supported,samples:history.length});
      histories.delete(this);
    }
    return sleep.call(this);
  };
  try{ledge.ledgeHistory();}finally{C.World.prototype.step=step;C.Body.prototype.sleep=sleep;}
  assert.ok(admitted.length>0);
  for(const x of admitted){
    // Every observed pose in the quiet window is within 3 mm of its anchor.
    // Two observations may lie on opposite sides of that anchor.
    assert.ok(x.samples===90&&x.supported&&x.swept<=.00601,JSON.stringify(x));
  }
});

test('the broad failing front reaches a supported resting deposit on the inclined bench', () => {
  const run=ledge.ledgeHistory({reach:15,depth:5});
  assert.ok(run.released.length>0);
  assert.deepEqual(run.deposit.flatMap(b=>b.ids).sort((a,b)=>a-b),[...run.released].sort((a,b)=>a-b));
});
