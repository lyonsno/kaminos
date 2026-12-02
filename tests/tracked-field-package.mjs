// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {pilot} from '../experiments/coating-field/tracked-fit.mjs';

const script=fileURLToPath(new URL('../tools/package-tracked-field-pilot.mjs',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const words=120*120*4;
const block=(file,length)=>({file,words:length,sha256:'a'.repeat(64)});
const modelBytes=Buffer.from(new Float32Array(21).buffer);
function capture(){
  const model={},raw={};
  for(const load of [0,1])for(const type of ['tracked','screen'])model[type+'-'+load]={file:'model.f32',words:21,sha256:sha(modelBytes)};
  for(const [i,cycle] of pilot.loads.entries())for(const view of pilot.testViews){
    const name='test-load'+i+'-view'+view;
    raw[name]={role:'test',cycle,view,n:120,keys:[...pilot.testKeys],geometry:block(name+'-address.f32',words*8),
      labels:pilot.testKeys.map(k=>block(name+'-rgb'+k+'.f32',words*3))};
  }
  return {...pilot,phase:'complete',route:'hardware',physicalTiles:9,captureRevision:'f'.repeat(40),raw,model};
}

async function exercise(t,{change,prepare,missingCapture=false}){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-pack-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const raw=path.join(root,'raw'),assets=path.join(root,'served'),report=path.join(root,'outside','report.json');
  await fs.mkdir(assets);await fs.mkdir(raw);const original='{"existing":"published"}';
  await fs.writeFile(path.join(assets,'manifest.json'),original);
  const m=capture();change?.(m);
  if(!missingCapture)await fs.writeFile(path.join(raw,'capture.json'),JSON.stringify(m));
  await fs.writeFile(path.join(raw,'model.f32'),modelBytes);
  await prepare?.({assets,raw,m});
  const r=spawnSync(process.execPath,[script,raw,assets,report],{encoding:'utf8'});
  assert.notEqual(r.status,0,'incomplete or contradicted evidence was published');
  assert.equal(await fs.readFile(path.join(assets,'manifest.json'),'utf8'),original,'earlier publication changed');
  assert.ok(await fs.stat(report).catch(()=>null),'the packaging entrypoint owes a caller-owned receipt');
  const x=JSON.parse(await fs.readFile(report));assert.equal(x.status,'failed');assert.equal(x.raw,raw);assert.equal(x.assets,assets);return x;
}
test('required endpoint, held frame, key and dimensions gate complete publication',async t=>{
  const cases=[
    [m=>{m.raw={};m.model={};},/model/],
    [m=>delete m.model['screen-1'],/screen-1/],
    [m=>delete m.raw['test-load2-view24'],/test-load2-view24/],
    [m=>m.raw['test-load2-view24'].keys.pop(),/keys/],
    [m=>m.raw['test-load2-view24'].labels.pop(),/labels/],
    [m=>m.raw['test-load2-view24'].geometry.words--,/address|geometry/],
    [m=>m.raw['test-load2-view24'].labels[3].words--,/rgb|label/],
    [m=>{m.raw['test-load2-view24'].n=119;},/dimensions|resolution/],
  ];
  for(const [change,pattern] of cases){const r=await exercise(t,{change});assert.equal(r.phase,'inventory');assert.match(r.error,pattern);}
});
test('missing and conflicting fixed illumination and chart metadata reject at the entrypoint',async t=>{
  for(const [key,bad] of [['keyZ',-10],['chartResolution',32],['keyColor',[9,0,0]]]){
    for(const change of [m=>delete m[key],m=>m[key]=bad]){
      const r=await exercise(t,{change});assert.equal(r.phase,'admission');assert.match(r.error,new RegExp(key));
    }
  }
});
test('source, byte verification and publication failures leave phase-specific receipts',async t=>{
  const absent=await exercise(t,{missingCapture:true});assert.equal(absent.phase,'read-capture');
  const missing=await exercise(t,{});assert.equal(missing.phase,'read-block');assert.match(missing.error,/ENOENT/);assert.ok(missing.lastVerified);
  const corrupt=await exercise(t,{prepare:async({raw})=>fs.writeFile(path.join(raw,'model.f32'),Buffer.alloc(modelBytes.length,255))});
  assert.equal(corrupt.phase,'read-block');assert.match(corrupt.error,/hash|digest/);
  const invalid=Buffer.from(new Float32Array(21).fill(NaN).buffer);
  const nonfinite=await exercise(t,{change:m=>{for(const r of Object.values(m.model))r.sha256=sha(invalid);},
    prepare:({raw})=>fs.writeFile(path.join(raw,'model.f32'),invalid)});
  assert.equal(nonfinite.phase,'read-block');assert.match(nonfinite.error,/finite/);
  const publication=await exercise(t,{prepare:({assets})=>fs.mkdir(path.join(assets,'tracked-0-'+sha(modelBytes).slice(0,16)+'.f32'))});
  assert.equal(publication.phase,'publish-block');assert.ok(publication.lastVerified);
});

test('unclaimable reports preserve both manifests and write a unique external failure receipt',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tracked-report-ownership-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const raw=path.join(root,'raw'),assets=path.join(root,'served'),state=path.join(root,'state');
  await fs.mkdir(raw);await fs.mkdir(assets);
  const input=path.join(raw,'capture.json'),output=path.join(assets,'manifest.json'),foreign=path.join(root,'foreign.json');
  await fs.writeFile(input,'original capture');await fs.writeFile(output,'published pilot');await fs.writeFile(foreign,'other job');
  const alias=path.join(root,'served-alias');await fs.symlink(assets,alias,'dir');
  const seen=new Set();
  for(const dest of [input,output,foreign,assets,path.join(foreign,'child.json'),path.join(alias,'model-new.f32')]){
    const r=spawnSync(process.execPath,[script,raw,assets,dest],{encoding:'utf8',env:{...process.env,XDG_STATE_HOME:state}});
    assert.notEqual(r.status,0);assert.equal(await fs.readFile(input,'utf8'),'original capture');
    assert.equal(await fs.readFile(output,'utf8'),'published pilot');assert.equal(await fs.readFile(foreign,'utf8'),'other job');
    const fallback=r.stderr.match(/Failure receipt: (.+)\n/)?.[1];assert.ok(fallback,'existing, obstructed or aliased report needs an external receipt');
    assert.ok(fallback.startsWith(state+path.sep));assert.ok(!seen.has(fallback));seen.add(fallback);
    const receipt=JSON.parse(await fs.readFile(fallback));assert.equal(receipt.status,'failed');assert.equal(receipt.phase,'claim-report');
    assert.equal(receipt.requestedReport,dest);assert.equal(receipt.raw,raw);assert.equal(receipt.assets,assets);
  }
  assert.deepEqual(await fs.readdir(assets),['manifest.json']);
});
