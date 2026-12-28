// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('the Workbench offers a single manual Hector and loads its contribution', async () => {
  const catalogue = JSON.parse(execFileSync('python3', ['-c', [
    'import json',
    'from server.workbench_experiments import discover_experiments, experiment_catalogue',
    'print(json.dumps(experiment_catalogue(".", discover_experiments(".", "experiments"))))',
  ].join('\n')], {cwd:fileURLToPath(new URL('../',import.meta.url))}));
  const matches = catalogue.filter(e => e.id === 'hector');
  assert.equal(matches.length, 1, 'Hector is missing or duplicated in the live catalogue');
  const [{moduleUrl, id, title}] = matches;
  const {default: entry} = await import('..' + moduleUrl);
  assert.equal(entry.id, id);
  assert.equal(entry.title, title);
  assert.equal(typeof entry.create, 'function');
});

import {createHector, drive, advance, observe, hz, area, pressureForces, lung} from '../experiments/hector/body.mjs';

function run(body, command, seconds=1) {
  drive(body, command);
  advance(body, Math.round(seconds * hz));
  return observe(body);
}

test('pressure does work through signed area, with zero net thrust', () => {
  const {points} = createHector();
  pressureForces(points,lung,2);
  for (const i of lung) {
    for (const axis of ['x','y']) {
      const p = points[i], base = p[axis], h = 1e-5;
      p[axis] = base + h;
      const plus = area(points,lung);
      p[axis] = base - h;
      const minus = area(points,lung);
      p[axis] = base;
      assert.ok(Math.abs(p['f'+axis] - (plus-minus)/h) < 1e-8);
    }
  }
  for (const f of ['fx','fy']) assert.ok(Math.abs(points.reduce((s,p)=>s+p[f],0)) < 1e-10);
});

test('the partition draws air through a finite airway and releases it', () => {
  const h = createHector(), base = observe(h);
  const pull = run(h, {breath:1}, .16);
  assert.ok(pull.flow > .01 && pull.pressure < 1, 'inward flow needs subambient pressure');
  const full = run(h, {}, 1.5);
  assert.ok(full.gas > base.gas*1.03);
  assert.ok(Math.abs(full.belly/base.belly - 1) < .06);
  const release = run(h, {breath:0}, .16);
  assert.ok(release.flow < 0 && release.pressure > 1);
  const empty = run(h, {}, 3);
  assert.ok(Math.abs(empty.gas/base.gas-1) < .01);
});

function stride(h,lead,trail) {
  run(h,{[lead]:1,back:1,gut:1},.65);
  run(h,{[trail]:1,[lead]:0,back:0,gut:0},.65);
  return run(h,{[trail]:0},.8);
}
test('alternating real contacts reverses travel and trunk shortening displaces gas', () => {
  const h = createHector(), start = observe(h);
  const right = stride(h,'front','rear'), left = stride(createHector(),'rear','front');
  assert.ok(right.travel > .2 && left.travel < -.2, 'reverse grip order should reverse the crawl');
  const short = run(createHector(),{back:1,gut:1},.55);
  assert.ok(short.span < start.span-.3);
  assert.ok(Math.abs(short.gas-start.gas) > .1);
});

test('the arch stays inverted at rest, then a different pull restores it without reset', () => {
  const h = createHector(), free = observe(h);
  run(h,{pinch:1});
  const stuck = run(h,{pinch:0},4);
  assert.ok(stuck.height < -.2 && stuck.gas < free.gas*.9);
  const twin=structuredClone(h);
  run(h,{liftA:1,liftB:1});
  const restored=run(h,{liftA:0,liftB:0},4);
  assert.ok(restored.height > .2 && Math.abs(restored.gas-free.gas)<.05);
  assert.ok(run(twin,{},5).height < -.2);
});

test('no cable pushes, and exact steps agree from a mid-pull clone', () => {
  const a=createHector();
  run(a,{back:1,breath:.8,front:1},.3);
  const b=structuredClone(a);
  const state=run(a,{},.5);
  assert.ok(state.cables.every(c=>c.force>=0));
  assert.ok(state.cables.some(c=>c.force===0) && state.cables.some(c=>c.force>0));
  run(b,{},.25);
  run(b,{},.25);
  assert.deepEqual(a,b);
  assert.throws(()=>drive(a,{gut:1,back:-1}), /activation/);
  assert.deepEqual(a,b);
});

test('the head stays outside the front rib when the back contracts', () => {
  const h=createHector();
  drive(h,{back:1});
  for (let i=0; i<2*hz; i++) {
    advance(h,1);
    assert.ok(area(h.points,[5,12,6])>0,'snout turned through its supporting rib');
  }
});

test('the arch clears the diaphragm through mixed changes of traction and load', () => {
  const h=createHector();
  let seed=10455;
  const bit=()=>Number((seed=(Math.imul(1664525,seed)+1013904223)>>>0)>2**31);
  for (let n=0;n<60;n++) {
    drive(h,Object.fromEntries(Object.keys(h.target).map(k=>[k,bit()])));
    for (let i=0;i<hz/2;i++) {
      advance(h,1);
      assert.ok(area(h.points,[4,14,15])>0,'the partition crossed the buckled rib');
    }
  }
});

test('either sling alone fails to get the chest unstuck', () => {
  const h=createHector();
  run(h,{pinch:1});
  run(h,{pinch:0},4);
  for (const key of ['liftA','liftB']) {
    const trial=structuredClone(h);
    run(trial,{[key]:1});
    assert.ok(run(trial,{[key]:0},4).height < -.2,key);
  }
});

test('holding the diaphragm does not keep supplying fresh air', () => {
  const h=createHector();
  const rest=run(h,{},5);
  assert.ok(rest.debt > .05);
  assert.ok(run(h,{breath:1},1.5).debt < rest.debt);
  assert.ok(run(h,{},6).debt > rest.debt);
});
