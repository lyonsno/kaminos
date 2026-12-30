// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {create,step,inspect,applyAction,restore} from '../experiments/hector-02/cpu.mjs';
import {index,shape,pose} from '../experiments/hector-02/body.mjs';
import {layout,vec} from '../experiments/hector-02/links.mjs';
import {inertia} from '../experiments/hector-02/dynamics.mjs';
import {diagnostic} from '../experiments/hector-02/diagnostic.mjs';
import {section,pick} from '../experiments/hector-02/plate.mjs';

const model=(chest={})=>create({stance:'high',chest});
const cable=(s,name)=>s.cables.find(c=>c.name===name);
const copy=x=>JSON.parse(JSON.stringify(x));
function breath(commands,stance='high'){
  const s=create({stance,chest:{}});
  applyAction(s,commands);
  return inspect(step(s,84));
}

test('additional inspiratory cables only exist on the new animal, with independently carried weight',()=>{
  const old=create(),s=model();
  assert.equal(old.bodyHash,'31ede5f8');
  assert.equal(old.action.length,32);
  assert.notEqual(s.bodyHash,old.bodyHash,'requested body was silently replaced by Hector 02');
  assert.equal(s.action.length,34);
  assert.deepEqual(inspect(s).cables.slice(32).map(c=>c.name),['neckLift','ribBrace']);
  assert.throws(()=>applyAction(old,{neckLift:.4}),/action/);
  assert.throws(()=>model({contents:-1}),/chest/i);
  assert.throws(()=>model({contents:shape.mass.spine+1}),/chest/i);
  assert.throws(()=>model({lung:NaN}),/chest/i);
  assert.throws(()=>model({walls:1}),/chest/i);
  assert.throws(()=>model(null),/chest/i);
  assert.throws(()=>restore({...s,chest:{...s.chest,wall:0}}),/identity/);
  assert.throws(()=>restore({...s,action:old.action}),/snapshot/);
  assert.throws(()=>restore({...s,activation:old.activation}),/snapshot/);
  assert.deepEqual(restore(copy(s)),s);
});

test('internal mass follows the cavity and gravity loads its wall differently in each stance',()=>{
  const delta=stance=>{
    const q=pose(stance);
    function study(contents){
      const g=layout(q,vec(),contents);
      assert.ok(Math.abs(g.masses.reduce((t,m)=>t+m.mass,0)-1)<1e-12);
      return inertia(g,vec(),0).f;
    }
    const f=study(.06),b=study(0);
    assert.ok(Math.abs(f[1]-b[1])<1e-12);
    return f[index('belly')]-b[index('belly')];
  };
  assert.ok(delta('low')>.001,'the belly should carry some weight on all fours');
  assert.ok(Math.abs(delta('high'))<1e-12);
  assert.notDeepEqual(step(model({contents:0}),30).q,step(model({contents:.06}),30).q);
});

test('opposing recoil loads survive equal air pressure and have independent effects',()=>{
  const x=inspect(model());
  assert.ok(x.respiration,'missing pressure breakdown');
  assert.ok(Math.abs(x.pressure-1)<1e-12);
  assert.ok(x.respiration.lungRecoil>0&&x.respiration.wallRecoil>0);
  const normal=step(model(),60),inward=step(model({wall:0}),60),outward=step(model({lung:0}),60);
  assert.ok(inspect(inward).area<inspect(normal).area);
  assert.ok(inspect(outward).area>inspect(normal).area);
});

test('real moving anchors elevate ribs, react on neck and change leverage with posture',()=>{
  const s=model(),x=inspect(s);
  assert.ok(cable(x,'neckLift'),'missing cable between neck and upper rib');
  const a=cable(x,'neckLift').arms;
  assert.ok(a[index('rib2')]>0&&a[index('neck0')]<0);
  assert.ok(cable(x,'ribBrace').arms[index('rib0')]<0);
  assert.ok(a[index('bow')]===0);
  const q=index('neck0');
  s.q[q]+=.2;
  assert.ok(Math.abs(cable(inspect(s),'neckLift').arms[q]-a[q])>.001);
  assert.ok(a[0]===0&&a[1]===0);
  assert.ok(Math.abs(a[2])<1e-12);
});

test('chest can draw air on contraction and load a coactive diaphragm',()=>{
  for(const stance of ['high','low']){
    const quiet=breath({},stance);
    assert.ok(cable(quiet,'neckLift'),'no independent chest breathing');
    const ribs={neckLift:.8,ribBrace:.65},chest=breath(ribs,stance);
    const dome=breath({diaphragm:.65},stance),both=breath({...ribs,diaphragm:.65},stance);
    assert.equal(chest.activation[30],0);
    assert.ok(chest.gas>quiet.gas*1.01&&chest.fresh>quiet.fresh,stance+' chest must admit fresh air during the pull');
    assert.ok(chest.q[index('rib2')]>quiet.q[index('rib2')]+.015);
    assert.ok(chest.work>quiet.work);
    assert.equal(both.activation[30],dome.activation[30]);
    assert.ok(both.gas>dome.gas,stance+' coactivation should move more air');
    assert.ok(both.q[index('bow')]>dome.q[index('bow')],stance+' dome descends less under the rib load');
    assert.ok(cable(both,'diaphragm').length>cable(dome,'diaphragm').length);
    assert.ok(cable(both,'diaphragm').tension>cable(dome,'diaphragm').tension);
  }
});

test('a chest pin survives a fork, seek and reload and remains separate from the walking control',()=>{
  const config={chest:{contents:.04},stance:'high',automatic:false};
  const run=diagnostic(config);
  assert.equal(run.read().action.length,34);
  run.invoke('step',20);run.invoke('fork');
  run.invoke('hold',{drive:'neckLift',value:.6});run.invoke('release',{pin:true});
  const x=run.invoke('step',160),tape=copy(run.invoke('exportRun'));
  assert.notDeepEqual(x.q,x.reference.q);
  assert.equal(x.action[32],.6);assert.equal(x.reference.action[32],0);
  assert.deepEqual(run.invoke('seek',{tick:180}).q,x.q);
  const y=diagnostic(config).invoke('loadRun',tape);
  assert.deepEqual(y.q,x.q);assert.deepEqual(y.reference.q,x.reference.q);
  assert.equal(y.chest.contents,.04);
  assert.throws(()=>diagnostic().invoke('loadRun',tape),/body/i);
  assert.throws(()=>run.invoke('loadRun',diagnostic().invoke('exportRun')),/body/i);
  assert.throws(()=>run.invoke('restore',diagnostic().invoke('snapshot')),/body/i);
  assert.deepEqual(run.read().q,x.q);
  for(const trial of ['ribs','dome','together','rise','crawl']){
    run.invoke('sandbox',{trial});
    const p=run.invoke('step',60);
    assert.equal(p.chest.contents,.04);
    assert.equal(p.action.length,34);
    assert.equal(run.invoke('fresh').bodyHash,p.bodyHash);
  }
  const view=section(diagnostic(config).read(),1120,800);
  for (const name of ['neckLift','ribBrace','diaphragm']){
    const {handle}=view.panes[0].strands.find(c=>c.name===name);
    assert.equal(pick(view,...handle,'drive').drive,name);
  }
  assert.throws(()=>diagnostic({sandbox:{trial:'ribs'}}),/trial/);
});

test('the loaded animal remains a locomotion experiment from a low start',async()=>{
  const {classify}=await import('../experiments/hector-02/gait.mjs');
  for(const [trial,label] of [['rise','walking'],['crawl','crawling']]){
    const d=diagnostic({chest:{},sandbox:{trial}});
    const rows=[d.read()];
    assert.equal(rows[0].stance,'low');
    for(let tick=0;tick<2400;tick++){
      const {nodes:{D0,leftSlide,rightSlide},cables,reference,...sample}=d.invoke('step',1);
      rows.push({...sample,nodes:{D0,leftSlide,rightSlide}});
    }
    const w=classify(rows).windows[0];
    assert.equal(w.label,label,trial+' '+w.misses.join(' '));
    assert.ok(w.minReserve>0);
  }
});

test('Workbench can select the loaded animal separately from the control',async()=>{
  const {execFileSync}=await import('node:child_process');
  const catalogue=JSON.parse(execFileSync('python3',['-c',[
    'from server.workbench_experiments import discover_experiments,experiment_catalogue',
    'import json','print(json.dumps(experiment_catalogue(".",discover_experiments(".","experiments"))))',
  ].join('\n')],{cwd:new URL('../',import.meta.url)}));
  const found=catalogue.filter(e=>e.id==='hector-03');
  assert.equal(found.length,1,'missing loaded body in Workbench');
  const actual=(await import('..'+found[0].moduleUrl)).default;
  assert.equal(actual.id,'hector-03');
  assert.equal(actual.title,found[0].title);
});

test('the two reach comparisons replay one free-body breath, including the delayed loss of balance',()=>{
  assert.throws(()=>diagnostic({sandbox:{trial:'reachLater'}}),/trial/);
  for(const trial of ['reachLater','reachDome']){
    const run=diagnostic({chest:{},sandbox:{trial},playing:false});
    const start=run.read();
    assert.equal(start.reference.sandbox,'reachEarly');
    assert.equal(start.playing,false);
    assert.deepEqual(start.q,start.reference.q);
    const first=run.invoke('step',61);
    assert.equal(first.reference.action[12],.2);
    assert.equal(first.action[12],trial==='reachLater'?0:.2);
    const peak=run.invoke('step',59);
    if(trial==='reachDome'){
      assert.ok(peak.reference.fresh>0);
      assert.ok(Math.abs(peak.fresh-peak.reference.fresh)<1e-8*start.gas);
      assert.ok(peak.respiration.abdominalPressure>2*peak.reference.respiration.abdominalPressure);
      assert.equal(peak.activation[32],0);
    }
    const release=run.invoke('step',1);
    assert.equal(release.reference.action[12],0);
    assert.equal(release.action[12],trial==='reachLater'?.2:0);
    const end=run.invoke('step',599);
    assert.ok(end.reference.nodes.H.y<.35&&end.nodes.H.y>1.9);
    assert.equal(end.strength,1);assert.equal(end.reference.strength,1);
    assert.equal(end.reference.action[32],0);assert.equal(end.action[30],0);
    const replay=diagnostic({chest:{},run:copy(run.invoke('exportRun'))});
    replay.invoke('restart');replay.advance(840);
    const y=replay.read();
    assert.equal(y.playing,false);assert.equal(y.tick,720);
    assert.deepEqual(y.q,end.q);assert.deepEqual(y.reference.q,end.reference.q);
    assert.equal(replay.invoke('fresh').reference.sandbox,'reachEarly');
    assert.equal(replay.invoke('sandbox',{trial:'ribs'}).reference,null);
  }
});
