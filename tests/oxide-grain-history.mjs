// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCoatingField} from '../experiments/coating-field/source.mjs';
import {peelHistory} from '../experiments/coating-peel/source.mjs';

test('a smaller peak changes the retained peel front during release at the same applied load',()=>{
 const large=peelHistory(1.5),small=peelHistory(1.375,.8);
 assert.ok(Math.abs(large.moment-small.moment)<1e-10,'same current load');
 assert.ok(large.fronts[30]>small.fronts[30]);
 const flake=(cycle,peakLoad)=>createCoatingField({cycle,peakLoad,repeat:false}).mechanics.flakes;
 const smaller=flake(1.375,.8);
 assert.ok(flake(1.5,1).some((f,i)=>f.peelLength>smaller[i].peelLength));
 assert.throws(()=>peelHistory(1,1.1),/peak/i);
});

test('a held-out peak cannot leak into the fitted shadow and angular boundaries retain their sign',async()=>{
 const {fitHorizon,predictVisibility}=await import('../experiments/coating-peel/grain-horizon.mjs');
 const frames=[];
 for(const peak of [.8,1])for(const release of [0,1]){
   frames.push({peak,release,angle:[-20,0,20],visible:[false,release===1,true]});
 }
 const m=fitHorizon(frames);
 assert.equal(predictVisibility(m,.9,0,-20),false);
 assert.equal(predictVisibility(m,.9,1,20),true);
 assert.equal(predictVisibility(m,.9,.25,0),false);
 assert.equal(predictVisibility(m,.9,.75,0),true);
 assert.throws(()=>fitHorizon([...frames,{...frames[0],peak:.95}]),/missing|incomplete/i);
 assert.throws(()=>predictVisibility(m,1.1,0,0),/outside/i);
});

test('a grain capture cannot overwrite previous evidence when a destination is reused', async t => {
  const {mkdtemp, writeFile, readFile, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const path = await import('node:path');
  const {spawnSync} = await import('node:child_process');
  const {fileURLToPath} = await import('node:url');
  const dir = await mkdtemp(path.join(tmpdir(), 'oxide-grain-retry-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const previous = path.join(dir, 'capture.json');
  const failure = dir + '-failed.json';
  t.after(() => rm(failure, {force:true}));
  await writeFile(previous, 'previous successful measurements');
  const tool = fileURLToPath(new URL('../tools/fit-oxide-grain-history.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [tool, 'invalid-revision', dir, path.join(dir, 'studies.json'), '--report', failure], {encoding:'utf8'});
  assert.equal(run.status, 1);
  assert.equal(await readFile(previous, 'utf8'), 'previous successful measurements');
  const report = JSON.parse(await readFile(failure, 'utf8'));
  assert.equal(report.phase, 'claim-evidence');
  assert.equal(report.outcome, 'failed');
  assert.match(report.error, /EEXIST/);
});
