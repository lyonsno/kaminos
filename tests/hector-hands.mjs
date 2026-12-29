// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {diagnostic} from '../experiments/hector-02/diagnostic.mjs';
import {drives} from '../experiments/hector-02/body.mjs';
const walk=()=>diagnostic({sandbox:{trial:'rise'},playing:false});
const copy=x=>JSON.parse(JSON.stringify(x));
const di=drives.findIndex(d=>d.name==='diaphragm');
test('a moving foot pulls through the solver, leaves the program alone and replays at the same tick',()=>{
  const d=walk(),before=d.invoke('step',1070),foot=before.nodes.rightToe;
  d.invoke('fork');
  const grabbed=d.invoke('hold',{node:'rightToe',x:foot.x-.1,y:foot.y+.28});
  assert.deepEqual(grabbed.q,before.q);
  const moved=d.invoke('step',24);
  assert.notDeepEqual(moved.q,moved.reference.q);
  assert.ok(moved.nodes.rightToe.y>moved.reference.nodes.rightToe.y+.015);
  assert.ok(Math.abs(moved.loads.rightFoot-moved.reference.loads.rightFoot)>.1);
  assert.equal(moved.held.node,'rightToe');
  assert.deepEqual(grabbed.action,grabbed.reference.action);
  assert.deepEqual(moved.overrides,{}); // The scripted feedback may respond to the changed body.
  d.invoke('release');
  const end=d.invoke('step',40);
  assert.equal(end.held,null);
  const tape=copy(d.invoke('exportRun'));
  assert.deepEqual(d.invoke('seek',{tick:1084}).held,grabbed.held);
  assert.deepEqual(d.invoke('step',50).q,end.q);
  const restored=walk().invoke('loadRun',tape);
  assert.deepEqual(restored.q,end.q);
  assert.deepEqual(restored.reference.q,end.reference.q);
  assert.throws(()=>walk().invoke('loadRun',{...tape,events:[{tick:1,name:'hold',input:{node:'oops'}}]}),/node|pull/);
});
test('a transient diaphragm edit follows live control underneath and unpins separately across rewind',()=>{
  const d=walk();d.invoke('step',115);d.invoke('fork');
  d.invoke('hold',{drive:'diaphragm',value:.3});
  const held=d.invoke('step',34);
  assert.equal(held.action[di],.3);
  assert.notEqual(held.reference.action[di],held.action[di]);
  assert.ok(held.activation[di]!==held.action[di]);
  const loose=d.invoke('release');
  assert.equal(loose.action[di],loose.reference.action[di]);
  d.invoke('applyAction',{'leftHip+':.2});
  d.invoke('hold',{drive:'diaphragm',value:.12});
  d.invoke('release',{pin:true});
  const s=d.invoke('step',19);
  assert.equal(s.action[di],.12);
  assert.deepEqual(d.invoke('unpin','diaphragm').overrides,{'leftHip+':.2});
  d.invoke('seek',{tick:90});d.invoke('fork');d.invoke('applyAction',{'rightKnee+':.2});
  const b=d.invoke('step',78);
  assert.deepEqual(b.reference.q,s.q);
  assert.equal(b.held,null);
  assert.deepEqual(b.overrides,{'rightKnee+':.2});
  assert.equal(b.reference.held,null);
});
test('saved point pulls, rate, and timeline bounds survive pause and restart',()=>{
  const d=walk();d.invoke('step',82);const p=d.read().nodes.H;
  d.invoke('hold',{node:'H',x:p.x,y:p.y+.12});d.invoke('release',{pin:true});
  const saved=copy(d.invoke('snapshot')),goal=d.invoke('step',18);
  d.invoke('restore',saved);
  assert.throws(()=>d.invoke('seek',{tick:50}),/tick/);
  assert.deepEqual(d.invoke('step',18).q,goal.q);
  assert.equal(d.invoke('rate',.5).rate,.5);
  assert.equal(d.invoke('restart').tick,82);
  assert.equal(d.invoke('unpin','H').pulls.length,0);
  assert.throws(()=>d.invoke('hold',{node:'H',x:0,y:NaN}),/pull/);
  assert.throws(()=>d.invoke('hold',{drive:'diaphragm',value:2}),/action/);
  assert.throws(()=>d.invoke('rate',Infinity),/rate/);
});
test('both views use one scale and origin, and picking separates the two feet, belly and muscle channels',async()=>{
  const plate=await import('../experiments/hector-02/plate.mjs');
  assert.equal(typeof plate.section,'function','the illustration needs an interactive representation');
  const d=walk(),s=d.invoke('fork'),view=plate.section(s,1250,700);
  assert.equal(view.panes.length,2);
  const [a,b]=view.panes;
  assert.equal(a.unit,b.unit);
  assert.equal(a.floor,b.floor);
  assert.ok(Math.abs(a.point({x:0,y:0})[0]-a.left-(b.point({x:0,y:0})[0]-b.left))<1e-9);
  for(const id of ['H','B','leftToe','rightToe']){
    const p=b.nodes[id];
    const hit=plate.pick(view,...p,'hand',id.startsWith('right')?'right':'both');
    assert.equal(hit.node,id);
    assert.deepEqual(hit.lane,'B');
  }
  assert.equal(plate.pick(view,10,10,'hand','both'),null);
  assert.equal(b.strands.length,32);
  const diaphragm=b.strands[di];
  assert.equal(plate.pick(view,...diaphragm.handle,'drive','both').drive,'diaphragm');
  const changed={...s,nodes:Object.fromEntries(Object.entries(s.nodes).map(([k,p])=>[k,{x:p.x+1,y:p.y}]))};
  const [x,y]=plate.section(changed,1250,700).panes;
  assert.ok(Math.abs((y.nodes.H[0]-y.left)-(x.nodes.H[0]-x.left)-x.unit)<1e-8);
});
test('restoring a moment during a hand gesture cannot turn a temporary hold into an invisible pin',()=>{
  const d=walk();d.invoke('step',41);
  d.invoke('applyAction',{'leftHip-':.72});
  d.invoke('hold',{drive:'diaphragm',value:.327});
  d.invoke('snapshot');d.invoke('release');
  const restored=d.invoke('restore');
  assert.equal(restored.held,null);
  assert.notEqual(restored.action[di],.327);
  assert.equal(restored.overrides['leftHip-'],.72);
});
test('a fresh trial clears the take while replay still retains a pin at zero',()=>{
  const d=walk();d.invoke('applyAction',{diaphragm:.72});
  assert.equal(d.invoke('restart').overrides.diaphragm,.72);
  const s=d.invoke('fresh');
  assert.equal(s.sandbox,'rise');assert.equal(s.tick,0);
  assert.deepEqual(s.overrides,{});
});
