// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as offline from '../experiments/hector-02/gait.mjs';
const hz=240,h=Math.sqrt(9.81)/hz;
function fixture(kind='walk',seconds=10) {
  const rows=[];
  for(let i=0;i<=seconds*hz;i++) {
    const t=i/hz,phase=i%240,contacts=[];
    function load(name,pad,load=1,slip=0) {
      contacts.push({name,pad,normal:load*h,slip});
    }
    for(const [side,offset] of [['left',0],['right',120]]) {
      const p=(phase+offset)%240;
      const stance=kind==='statue'||(kind==='pogo'?phase<138:p<(kind==='run'?85:144));
      if(stance)load(side+'Heel',side+'Foot',1,kind==='statue'||kind==='slide'?.3:0);
      if(kind==='crawl'&&p>80) load(side+'Palm',side+'Hand');
    }
    if(kind==='drag')load('rightTip','rightHand',.12);
    if(kind==='roll')load('H',null,.7);
    const angle=kind==='crawl'?Math.PI/2:kind==='roll'?t*4:0;
    const len=kind==='fold'?.28:.8;
    const shoulder={x:len*Math.sin(angle),y:1+len*Math.cos(angle)};
    rows.push({tick:i,com:{x:.5*t},nodes:{D0:{x:0,y:1},leftSlide:shoulder,rightSlide:shoulder},
      contacts,capacity:1,reserve:kind==='hold'?Math.max(0,1-.11*t):.6,phase:{dir:phase<120?1:-1},
      fresh:.01*t,work:.03*t,cycles:kind==='hold'?0:Math.floor(t+.5),failure:null});
  }
  return rows;
}
test('the offline judge requires one whole eight-second window after the two-second lead-in',()=>{
  const pass=offline.classify(fixture());
  assert.equal(pass.label,'walking');
  assert.equal(pass.windows.length,1);
  assert.ok(pass.windows[0].passes);
  assert.equal(pass.windows[0].distance,4);
  // The touchdown on the final sample has not yet met the 40 ms dwell.
  assert.equal(pass.windows[0].alternating,15);
  const withFollowThrough=offline.classify(fixture('walk',10.1));
  assert.equal(withFollowThrough.windows[0].alternating,16);
  assert.ok(Math.abs(withFollowThrough.windows[0].double-.2)<1e-10);
  assert.equal(pass.longest,8);
  assert.equal(offline.classify(fixture().slice(0,-1)).longest,0);
});
test('sliding, jumping, hand support, rotation, folding and air depletion cannot pass',()=>{
  for(const [kind,reason,label] of [
    ['statue','steps','uncertain'],['slide','slip','uncertain'],['pogo','steps','hopping'],
    ['drag','assistance','assisted'],['run','flight','running'],['roll','upright','uncertain'],
    ['fold','length','uncertain'],['hold','reserve','uncertain'],['crawl','upright','crawling']]){
    const result=offline.classify(fixture(kind));
    assert.equal(result.longest,0,kind);
    assert.equal(result.label,label,kind);
    assert.ok(result.windows[0].misses.includes(reason),kind+' '+reason);
  }
});
test('chatter is merged, short flights cannot count, and raw belly impulse survives debouncing',()=>{
  const rows=fixture(),before=offline.classify(rows);
  for(const row of rows.slice(505,514))row.contacts=[];
  assert.deepEqual(offline.classify(rows).raster,before.raster);
  const short=fixture();
  for(const row of short)for(const [name,off] of [['left',0],['right',120]])
    if((row.tick+off)%240>=144&&(row.tick+off)%240<222)
      row.contacts.push({pad:name+'Foot',name:name+'Toe',normal:h,slip:0});
  assert.equal(offline.classify(short).windows[0].alternating,0);
  rows[987].contacts.push({pad:null,name:'B',normal:44*h,slip:0});
  assert.ok(offline.classify(rows).windows[0].misses.includes('assistance'));
});
test('separate good intervals do not combine and corrupt or truncated input fails loud',()=>{
  const rows=fixture('walk',12);
  rows[1600].reserve=0;
  assert.equal(offline.classify(rows).longest,0);
  rows[2000].failure={message:'crossing'};
  assert.throws(()=>offline.classify(rows),/failure/);
  rows[2000].failure=null;
  rows[1192].contacts[0].slip=NaN;
  assert.throws(()=>offline.classify(rows),/contact/);
  rows.splice(508,1);
  assert.throws(()=>offline.classify(rows),/tick/);
  assert.throws(()=>offline.classify([]),/empty/);
});
test('sensitivity is reported independently of the primary verdict',()=>{
  const rows=fixture();
  for(const row of rows)row.com.x*=.76;
  const primary=offline.classify(rows);
  assert.equal(primary.longest,8);
  assert.ok(offline.classify(rows,{strictness:1}).windows[0].misses.includes('distance'));
  assert.equal(offline.classify(rows,{strictness:-1}).longest,8);
  assert.deepEqual(primary,offline.classify(rows));
});

import {diagnostic} from '../experiments/hector-02/diagnostic.mjs';
test('a named sandbox run acts through bounded inputs and starts at rest on all fours',()=>{
  const bench=diagnostic({playing:false}),start=bench.invoke('sandbox',{trial:'rise'});
  assert.equal(start.stance,'low');
  assert.equal(start.tick,0);
  const p=bench.invoke('step',240);
  assert.ok(p.nodes.leftPalm.y>.10&&p.nodes.rightPalm.y>.10,'both palms should have cleared');
  assert.ok(p.action.every(x=>Number.isFinite(x)&&x>=0&&x<=1));
  assert.equal(p.bodyHash,'31ede5f8');
});

test('sandbox selection, branch overrides and mid-cycle restart preserve the physical run',()=>{
  const bench=diagnostic({sandbox:{trial:'rise'},playing:false});
  assert.equal(bench.read().sandbox,'rise');
  assert.equal(bench.read().playing,false);
  assert.throws(()=>bench.invoke('sandbox',{trial:'swim'}),/sandbox/);
  assert.throws(()=>bench.invoke('sandbox',{trial:'rise',stance:'high'}),/sandbox/);
  bench.invoke('step',163);
  const saved=bench.invoke('snapshot');
  const goal=bench.invoke('step',336);
  bench.invoke('restore',saved);
  bench.invoke('fork');
  bench.invoke('applyAction',{diaphragm:0});
  const edited=bench.invoke('step',336);
  assert.deepEqual(edited.reference.q,goal.q);
  assert.equal(edited.action[30],0);
  assert.notEqual(edited.gas,goal.gas);
  assert.equal(bench.invoke('reset',{stance:'high'}).sandbox,null);
  assert.throws(()=>bench.invoke('restore',{...saved,sandbox:'crawl2'}),/sandbox/);
});
test('the low start and walking window are continuous, and every pad shares the crawl',()=>{
  for(const trial of ['rise','crawl']){
    const bench=diagnostic({sandbox:{trial},playing:false}),rows=[];
    let s=bench.read();
    assert.equal(s.stance,'low');
    assert.ok(s.v.every(v=>!v));
    for(let i=0;i<=12*hz;i++){
      if(i)s=bench.invoke('step',1);
      const {tick,com,nodes,contacts,capacity,reserve,phase,cycles,work,fresh,failure}=s;
      rows.push({tick,com,nodes,contacts,capacity,reserve,phase,cycles,work,fresh,failure});
    }
    const result=offline.classify(rows),w=result.windows[0];
    const cruising=result.windows.find(win=>win.start===4*hz);
    assert.ok(Math.abs(cruising.distance/(8*Math.sqrt(9.81))-.35)<.007,trial+' cruising speed');
    if(trial==='rise')assert.ok(cruising.passes);
    assert.ok(w.minReserve>.4&&w.drop<=.1&&w.breaths>=2&&w.work>0);
    if(trial==='rise') {
      assert.equal(w.label,'walking');
      assert.equal(w.assist,0);
      assert.ok(w.alternating>=16&&w.distance>3);
    } else {
      assert.equal(w.label,'crawling');
      assert.ok(Math.abs(w.distance/(8*Math.sqrt(9.81))-.35)<.003);
      assert.ok(w.impulses.slice(0,4).every(v=>v>3));
      assert.equal(w.impulses[4],0);
    }
  }
});

test('a collapse after four strides does not count as continued crawling',()=>{
  const rows=fixture('crawl');
  for(const row of rows.slice(5*hz))row.contacts=[{name:'H',pad:null,normal:h,slip:0},
    {name:'leftPalm',pad:'leftHand',normal:h,slip:0}];
  const result=offline.classify(rows);
  assert.equal(result.label,'uncertain');
  assert.equal(result.collapseCount,1);
});
test('no breaths can be purchased with an unchanged fresh-air counter',()=>{
  const rows=fixture();
  for(const row of rows)row.fresh=0;
  assert.throws(()=>offline.classify(rows),/cycle/);
});

test('a trace replays from its actual commands and rejects route, length and sample drift',async()=>{
  const trace=await import('../experiments/hector-02/trace.mjs').catch(err=>{
    if(err.code!=='ERR_MODULE_NOT_FOUND')throw err;
    return {};
  });
  assert.equal(typeof trace.record,'function','no physical trace recorder');
  const data=trace.record('rise',25);
  const {q}=diagnostic({sandbox:{trial:'rise'}}).invoke('step',25);
  assert.deepEqual(trace.verify(data).q,q);
  assert.throws(()=>trace.record('swim',1),/trial/);
  assert.throws(()=>trace.verify({...data,trial:'walk'}),/start|trial/);
  assert.throws(()=>trace.verify({...data,ticks:26}),/length/);
  assert.throws(()=>trace.verify({...data,rows:data.rows.slice(0,-1)}),/length/);
  const copy=()=>structuredClone(data);
  const wrong=copy();wrong.start.backend='gpu';
  assert.throws(()=>trace.verify(wrong),/start|identity/);
  const stale=copy();stale.actions[1][0]=.351;
  assert.throws(()=>trace.verify(stale),/command/);
  const partial=copy();partial.rows[21].com.x+=.001;
  assert.throws(()=>trace.verify(partial),/tick 21/);
});
