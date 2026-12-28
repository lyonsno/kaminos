// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('Workbench can open both generations independently', async()=>{
  const catalogue=JSON.parse(execFileSync('python3',['-c',[
    'from server.workbench_experiments import discover_experiments, experiment_catalogue',
    'import json',
    'print(json.dumps(experiment_catalogue(".", discover_experiments(".", "experiments"))))',
  ].join('\n')],{cwd:fileURLToPath(new URL('../',import.meta.url))}));
  for (const id of ['hector','hector-02']) {
    const matches=catalogue.filter(e=>e.id===id);
    assert.equal(matches.length,1,'Missing version '+id);
    const entry=(await import('..'+matches[0].moduleUrl)).default;
    assert.equal(entry.id,id);
    assert.equal(entry.title,matches[0].title);
  }
});

import {shape,drives,joints,pose,size,thorax,abdomen} from '../experiments/hector-02/body.mjs';
import {layout,polygon,dot} from '../experiments/hector-02/links.mjs';

test('both stances have unit mass, free translations, mirrored passive pads and positive cavities',()=>{
  assert.equal(drives.length,32);
  for (const stance of ['low','high']) {
    const g=layout(pose(stance),Array(size).fill(0));
    assert.ok(Math.abs(g.masses.reduce((s,m)=>s+m.mass,0)-1)<1e-12);
    for (const loop of [thorax,abdomen]) {
      const {area,gradient}=polygon(g.nodes,loop);
      assert.ok(area>.01);
      assert.ok(Math.hypot(...gradient.slice(0,3))<1e-12);
    }
    assert.ok(g.nodes.H.y>shape.head);
    for (const side of ['left','right']) {
      for (const name of ['Heel','Toe']) assert.ok(Math.abs(g.nodes[side+name].y-shape.soleRadius)<1e-10);
      assert.ok(stance==='low'?Math.abs(g.nodes[side+'Palm'].y-shape.handRadius)<1e-10:g.nodes[side+'Palm'].y>1);
    }
  }
});

test('both chambers load the diaphragm with opposite signs and transmit anchor torques',()=>{
  const q=pose('high'),v=q.map((_,i)=>Math.sin(i));
  const g=layout(q,v), n=g.nodes;
  const offset=h=>layout(q.map((x,i)=>x+h*v[i]),v).nodes;
  for(const loop of [abdomen,thorax]){
    const expected=(polygon(offset(1e-6),loop).area-polygon(offset(-1e-6),loop).area)/2e-6;
    assert.ok(Math.abs(dot(polygon(n,loop).gradient,v)-expected)<1e-8);
  }
  const a=polygon(n,thorax).gradient,b=polygon(n,abdomen).gradient;
  assert.ok(a[15]<0 && Math.abs(a[15]+b[15])<1e-12);
});

test('a folded or self-crossing boundary fails explicitly even with net positive area',()=>{
  const q=pose('low'),{nodes}=layout(q,q.map(()=>0));
  const crossed={...nodes};
  for(const [id,x,y] of [['a',0,0],['b',3,2],['c',0,2],['d',1,0]]) crossed[id]={...nodes.D0,x,y};
  assert.throws(()=>polygon(crossed,['a','b','c','d']),/boundary/);
  assert.throws(()=>polygon(nodes,[...thorax].reverse()),/boundary/);
});

import {create,step,inspect,applyAction,snapshot,restore,fork,replay,updateGas,credit,stored,hold} from '../experiments/hector-02/cpu.mjs';
import {task} from '../experiments/hector-02/task.mjs';

test('fixed-area flow relaxes exactly, dead space is charged once per inspiration',()=>{
  assert.throws(()=>updateGas(-1,1,.1),/gas/);
  assert.ok(Math.abs(updateGas(.5,1,.2)-updateGas(updateGas(.5,1,.1),1,.1))<1e-12);
  const h=create(),d=h.dead;
  for (let i=0;i<60;i++){credit(h,d*.1);credit(h,-d*.1);}
  assert.equal(h.fresh,0);
  credit(h,d*.6);credit(h,d*.6);credit(h,d*.8);
  assert.ok(Math.abs(h.fresh-d)<1e-10);
  credit(h,-d*2);
  assert.equal(h.cycles,1);
  const before=h.fresh;
  for(let i=0;i<100;i++)credit(h,0);
  assert.equal(h.fresh,before);
});
test('shortening changes stored energy only under load and respects the force ceiling',()=>{
  assert.equal(stored(.9,1,10,2),0);
  assert.ok(Math.abs(stored(1,.9,10,2)-.05)<1e-12);
  assert.ok(Math.abs(stored(1,.5,10,2)-.8)<1e-12);
});
test('unchanged diagnostic body supports both starts, exchanges air and can fall',()=>{
  for (const stance of ['low','high']) {
    const h=create({stance});
    step(h,120);
    const start=inspect(h);
    assert.ok(start.nodes.H.y>.4 && start.loads.leftFoot>0 && start.loads.rightFoot>0);
    if (stance==='high') assert.ok(start.nodes.H.y>1.65 && !start.loads.leftHand);
    else assert.ok(start.loads.leftHand>0 && start.loads.rightHand>0);
    applyAction(h,{diaphragm:.8});step(h,180);
    const breath=inspect(h);
    assert.ok(breath.gas>start.gas*1.01,stance+' diaphragm should draw air');
    assert.ok(breath.work>start.work);
    applyAction(h,{diaphragm:0});step(h,180);
    assert.ok(inspect(h).gas<breath.gas);
  }
  const h=create({stance:'high'});
  applyAction(h,Array(32).fill(0));step(h,720);
  assert.ok(inspect(h).nodes.H.y<1);
});
test('a fork carries momentum, controller, gas history and clocks through exact replay',()=>{
  const h=create({seed:4});
  applyAction(h,{diaphragm:.5});step(h,23);
  const saved=snapshot(h), b=fork(h);
  const actions=[{ticks:16,action:{'leftElbow+':.2}},{ticks:20,action:{diaphragm:0}}];
  const other=replay(saved,actions);
  for(const {action,ticks} of actions) {applyAction(h,action);step(h,ticks);}
  assert.deepEqual(snapshot(other),snapshot(h));
  assert.deepEqual(snapshot(b),saved);
  assert.throws(()=>restore({...saved,bodyHash:'wrong'}),/identity/);
  assert.throws(()=>applyAction(b,{diaphragm:1,grip:1}),/action/);
  assert.deepEqual(snapshot(b),saved);
});

test('four quiet cycles cover resting demand on both sets of supports',()=>{
  for(const stance of ['low','high']){
    const h=create({stance}),initial=h.reserve;
    for(let i=0;i<4;i++) {
      applyAction(h,{diaphragm:.72});step(h,240);
      applyAction(h,{diaphragm:0});step(h,240);
    }
    assert.equal(h.cycles,4);
    assert.ok(h.reserve>=initial && h.reserve<=h.capacity,'quiet breathing is not sustainable');
    assert.ok(inspect(h).loads.leftFoot>.1);
  }
});
test('the shared shoulder sling has mirrored moment arms',()=>{
  const c=inspect(create()).cables.find(c=>c.name==='sling');
  const a=c.arms[joints.leftSlide.index],b=c.arms[joints.rightSlide.index];
  assert.ok(Math.abs(a)>0 && Math.abs(a-b)<1e-10);
});

test('air depletion and recovery change available muscle strength gradually',()=>{
  const h=create();
  step(h,650);
  assert.equal(h.reserve,0);
  assert.ok(h.strength<1 && h.strength>.2);
  step(h,240);
  assert.equal(h.strength,.2);
  applyAction(h,{diaphragm:1});step(h,120);
  assert.ok(h.reserve>0 && h.strength>.2);
});
test('a damaged snapshot cannot enter a fork as valid history',()=>{
  const saved=snapshot(create());
  assert.throws(()=>restore({...saved,gas:0}),/snapshot/i);
  assert.throws(()=>restore({...saved,phase:null}),/snapshot/i);
  assert.throws(()=>restore({...saved,v:[]}),/snapshot/i);
  assert.throws(()=>restore({...saved,action:saved.action.map(()=>2)}),/snapshot/i);
});

test('replay shifts support from the right foot to a new left contact and retains the ensuing fall',()=>{
  const h=create({stance:'high'}), before=inspect(h);
  step(h,120);
  applyAction(h,{'leftHip-':.46,'leftKnee+':.19,'leftAnkle-':.15});
  step(h,96);
  const airborne=inspect(h);
  assert.ok(airborne.loads.rightFoot>.8 && !airborne.loads.leftFoot && airborne.nodes.leftHeel.y>.045);
  applyAction(h,{'leftHip-':.53,'leftKnee+':.415,'leftAnkle-':.28});step(h,120);
  applyAction(h,{diaphragm:.72});step(h,240);
  const landed=inspect(h);
  assert.ok(landed.loads.leftFoot>.8 && landed.loads.rightFoot<.01 && landed.nodes.leftToe.x-before.nodes.leftToe.x>.15);
  assert.equal(landed.loads.leftHand+landed.loads.rightHand+landed.loads.other,0);
  applyAction(h,{diaphragm:0});step(h,480);
  const fell=inspect(h);
  assert.ok(fell.nodes.H.y<.4 && fell.loads.leftHand+fell.loads.rightHand>.4);
});

test('the same replay can be interrupted, forked, changed and restored in the viewer and headless',async()=>{
  const cpu=await import('../experiments/hector-02/diagnostic.mjs');
  assert.equal(typeof cpu.diagnostic,'function','no common intervention driver');
  const bench=cpu.diagnostic({playing:false});
  bench.invoke('replay');
  bench.invoke('step',216);
  const saved=bench.invoke('snapshot');
  assert.ok(saved.body.tick===216 && saved.body.q.length===size);
  bench.invoke('fork');
  bench.invoke('applyAction',{'rightKnee+':.6});
  const changed=bench.invoke('step',360);
  assert.equal(changed.tick,576);
  assert.ok(changed.reference.loads.leftFoot>.8);
  assert.notDeepEqual(changed.q,changed.reference.q);
  const resumed=bench.invoke('restore',JSON.parse(JSON.stringify(saved)));
  assert.equal(resumed.tick,216);
  assert.equal(resumed.reference,null);
  assert.deepEqual(bench.invoke('step',360).q,changed.reference.q);
  const end=bench.invoke('step',480);
  assert.ok(end.nodes.H.y<.4 && !end.playing);
  bench.invoke('reset',{stance:'low'});
  const fresh=bench.invoke('inspect');
  assert.ok(fresh.automatic && fresh.tick===0 && fresh.stance==='low');
});

test('sub-hysteresis chatter around a held inflation cannot mint fresh air',()=>{
  const h=create(),d=h.dead,noise=d*.01;
  credit(h,2*d);
  const fresh=h.fresh;
  for(let i=0;i<100;i++){credit(h,-noise);credit(h,noise);}
  assert.ok(Math.abs(fresh-h.fresh)<1e-12,'tiny reversals credited more gas');
});

test('a breathing lung moves the trunk and a leg command changes gas pressure',()=>{
  const start=create({stance:'high'}),quiet=fork(start),active=fork(start);
  applyAction(active,{'leftHip-':.46,'leftKnee+':.19,'leftAnkle-':.15});
  applyAction(start,{diaphragm:.72});
  for(const s of [start,quiet,active]) step(s,24);
  assert.ok(Math.abs(inspect(quiet).pressure-inspect(active).pressure)>.0001);
  assert.ok(Math.abs(inspect(quiet).nodes.D6.x-inspect(start).nodes.D6.x)>.0001);
});

test('a shareable replay cue stops at the supported instant with two independent copies',async()=>{
  const {diagnostic}=await import('../experiments/hector-02/diagnostic.mjs');
  const d=diagnostic({cue:{tick:576,fork:true}}),a=d.read();
  assert.equal(a.tick,576);
  assert.equal(a.playing,false);
  assert.deepEqual(a.q,a.reference.q);
  assert.ok(a.loads.leftFoot>.8);
  assert.throws(()=>diagnostic({cue:{tick:-1}}),/tick/);
  assert.throws(()=>d.invoke('replay',{tick:1057}),/tick/);
  assert.deepEqual(d.read(),a);
});

test('snapshots reject invalid contact readings and inconsistent generator state',()=>{
  const h=create();
  step(h,30);
  const s=snapshot(h);
  for(const bad of [{contacts:[null]},{contacts:[{...s.contacts[0],normal:-1}]},{rng:null},{seed:-1},{strength:'1'}])
    assert.throws(()=>restore({...s,...bad}),/snapshot/i);
});

test('fixed bow still transmits diaphragm tension between the spine and first rib',()=>{
  for(const stance of ['low','high']){
    const s=create({stance}),i=drives.findIndex(d=>d.name==='diaphragm');
    s.activation[i]=.5;
    const at=angle=>{
      const trial=fork(s);
      trial.q[joints.rib0.index]+=angle;
      return inspect(trial).cables[i];
    };
    const t=at(0);
    const derivative=(at(1e-6).length-at(-1e-6).length)/2e-6;
    const arm=t.arms[joints.rib0.index];
    assert.ok(Math.abs(derivative)>.01,stance+' angle must change cable length with bow held');
    assert.ok(Math.abs(arm+derivative)<1e-8);
    assert.ok(t.tension*arm<-.001,stance+' contraction must apply direct rib torque');
    assert.ok(t.arms.slice(0,3).every(x=>Math.abs(x)<1e-12));
  }
});
