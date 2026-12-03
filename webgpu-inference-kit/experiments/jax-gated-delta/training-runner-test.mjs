// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {makeTrainingRun} from './training.mjs';
import {q4Fixture} from './q4-reference.mjs';

// Only pre-browser failures. GPU integration is separately exercised against
// an independent Chrome and the actual Greenroom SDK, not faked here.
test('runner preserves phase report for missing data, fallback route and stale checkpoint',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-negative-'));
  const manifest=path.join(dir,'run.json'),out=path.join(dir,'report.json');
  const run=await makeTrainingRun({fixtures:[q4Fixture()],updates:1});
  for(const [name,configure,extra,phase]of [
    ['missing',async()=>{},[],'manifest'],
    ['route',async()=>fs.writeFile(manifest,JSON.stringify({...run,backend:'wasm'})),[],'manifest'],
    ['stale',async()=>{await fs.writeFile(manifest,JSON.stringify(run));await fs.writeFile(path.join(dir,'saved.json'),JSON.stringify({schema:'kaminos.training-checkpoint.v1',source:{}}));},['--resume',path.join(dir,'saved.json')],'resume-validation']
  ]){
    await configure();
    const child=spawnSync(process.execPath,['training-runner.mjs','--manifest',manifest,'--out',out,'--chrome','/missing/browser',...extra],{cwd:import.meta.dirname,encoding:'utf8'});
    assert.equal(child.status,1,name+child.stderr);
    const report=JSON.parse(await fs.readFile(out));assert.equal(report.status,'failed');assert.equal(report.phase,phase);assert.ok(report.error.message);
    assert.equal(report.browserPid,undefined);assert.equal(report.cleanup.browserClosed,true);
  }
});

test('report alias cannot overwrite the caller manifest',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-alias-')),file=path.join(dir,'run.json');
  const bytes=JSON.stringify(await makeTrainingRun({fixtures:[q4Fixture()],updates:1}));await fs.writeFile(file,bytes);
  const child=spawnSync(process.execPath,['training-runner.mjs','--manifest',file,'--out',file],{cwd:import.meta.dirname,encoding:'utf8'});
  assert.equal(child.status,1);assert.match(child.stderr,/output aliases/);assert.equal(await fs.readFile(file,'utf8'),bytes);
});

test('equals-form manifest and browser executable are protected before any report write',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-parsed-alias-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const manifest=path.join(dir,'run.json'),chrome=path.join(dir,'chrome-file');
  const manifestBytes=JSON.stringify(await makeTrainingRun({fixtures:[q4Fixture()],updates:1}));
  const chromeBytes='browser executable placeholder';
  for(const [file,flag,bytes] of [[manifest,'manifest',manifestBytes],[chrome,'chrome',chromeBytes]]){
    await t.test(flag,async()=>{
      await fs.writeFile(manifest,manifestBytes);await fs.writeFile(chrome,chromeBytes);
      const child=spawnSync(process.execPath,['training-runner.mjs','--manifest='+manifest,'--chrome='+chrome,'--out',file],{cwd:import.meta.dirname,encoding:'utf8'});
      assert.equal(child.status,1);
      assert.equal(await fs.readFile(file,'utf8'),bytes,flag+' bytes must survive');
      assert.match(child.stderr,new RegExp('output aliases --'+flag));
    });
  }
});

test('checkpoint output cannot replace the browser executable',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-browser-checkpoint-alias-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const manifest=path.join(dir,'run.json'),chrome=path.join(dir,'chrome-file'),out=path.join(dir,'report.json');
  await fs.writeFile(manifest,JSON.stringify(await makeTrainingRun({fixtures:[q4Fixture()],updates:1})));
  await fs.writeFile(chrome,'browser executable placeholder');
  const child=spawnSync(process.execPath,['training-runner.mjs','--manifest='+manifest,'--chrome='+chrome,'--out',out,'--checkpoint-out='+chrome],{cwd:import.meta.dirname,encoding:'utf8'});
  assert.equal(child.status,1);
  const report=JSON.parse(await fs.readFile(out,'utf8'));
  assert.match(report.error.message,/checkpoint output aliases/);
  assert.equal(report.browserPid,undefined);
  assert.equal(await fs.readFile(chrome,'utf8'),'browser executable placeholder');
});

test('malformed arguments preserve phase reporting without writing over a named input',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-argument-report-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const input=path.join(dir,'run.json'),out=path.join(dir,'report.json');
  const bytes='original manifest bytes';
  await fs.writeFile(input,bytes);
  const invoke=output=>spawnSync(process.execPath,
    ['training-runner.mjs','--manifest='+input,'--out='+output,'--invalid-flag'],
    {cwd:import.meta.dirname,encoding:'utf8'});
  assert.equal(invoke(out).status,1);
  const report=JSON.parse(await fs.readFile(out,'utf8'));
  assert.equal(report.phase,'arguments');
  assert.match(report.error.message,/invalid-flag/);
  const rejected=invoke(input);
  assert.equal(rejected.status,1);
  assert.match(rejected.stderr,/report output aliases --manifest/);
  assert.equal(await fs.readFile(input,'utf8'),bytes);
});

test('checkpoint symlink alias rejects before browser launch and preserves input',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-checkpoint-alias-'));
  const file=path.join(dir,'run.json'),checkpoint=path.join(dir,'saved.json'),out=path.join(dir,'report.json');
  const bytes=JSON.stringify(await makeTrainingRun({fixtures:[q4Fixture()],updates:1}));
  await fs.writeFile(file,bytes);await fs.symlink(file,checkpoint);
  const child=spawnSync(process.execPath,['training-runner.mjs','--manifest',file,'--out',out,'--checkpoint-out',checkpoint,'--chrome','/missing/browser'],{cwd:import.meta.dirname,encoding:'utf8'});
  assert.equal(child.status,1);const report=JSON.parse(await fs.readFile(out));
  assert.match(report.error.message,/checkpoint output aliases/);assert.equal(report.browserPid,undefined);
  assert.equal(await fs.readFile(file,'utf8'),bytes);
});

test('custom runtime is identified before launch and protected from output aliasing',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'training-runtime-'));
  const manifest=path.join(dir,'run.json'),out=path.join(dir,'report.json'),runtime=path.join(dir,'jax.mjs');
  await fs.writeFile(manifest,JSON.stringify(await makeTrainingRun({fixtures:[q4Fixture()],updates:1,projection:'packed-affine4'})));
  const bytes='export const marker = 1;\n';await fs.writeFile(runtime,bytes);
  const invoke=extra=>spawnSync(process.execPath,['training-runner.mjs','--manifest',manifest,'--out',out,'--chrome','/missing/browser','--jax-module',runtime,...extra],{cwd:import.meta.dirname,encoding:'utf8'});
  assert.equal(invoke([]).status,1);
  const report=JSON.parse(await fs.readFile(out));
  assert.equal(report.phase,'browser-launch');assert.equal(report.source.jax.kind,'bundle');
  const {createHash}=await import('node:crypto');assert.equal(report.source.jax.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(report.requested.projection,'packed-affine4');
  const alias=spawnSync(process.execPath,['training-runner.mjs','--manifest',manifest,'--out',runtime,'--jax-module',runtime],{cwd:import.meta.dirname,encoding:'utf8'});
  assert.equal(alias.status,1);assert.match(alias.stderr,/output aliases/);assert.equal(await fs.readFile(runtime,'utf8'),bytes);
});

test('workspace registration uses the runner’s complete resume identity without opening a browser', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'training-registration-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const manifest = path.join(dir, 'run.json'), checkpoint = path.join(dir, 'checkpoint.json');
  const output = path.join(dir, 'report.json'), cwd = import.meta.dirname;
  const fixture = q4Fixture();
  const run = await makeTrainingRun({fixtures:[fixture], updates:2});
  await fs.writeFile(manifest, JSON.stringify(run));
  await fs.writeFile(checkpoint, '{}');
  const argv = ['training-runner.mjs', '--manifest', manifest, '--resume', checkpoint,
    '--out', output, '--validate-resume'];
  const probe = () => spawnSync(process.execPath, argv, {cwd, encoding:'utf8'});
  assert.equal(probe().status, 1);
  const observed = JSON.parse(await fs.readFile(output));
  assert.equal(observed.phase, 'resume-validation');
  const {a,b} = fixture.params;
  const zeros = {a:a.map(()=>0), b:b.map(()=>0)};
  const state = {schema:'kaminos.q4-training-state.v1', update:0, epoch:0, cursor:0, rng:run.seed,
    order:[0], runIdentity:observed.manifest.runIdentity, params:{a,b}, m:zeros, v:zeros, lastLoss:null};
  const envelope = {schema:'kaminos.training-checkpoint.v1', source:observed.source,
    route:{backend:'webgpu', vendor:'apple'}, state};
  const repo = path.resolve(cwd, '../../..');
  const python = process.env.PYTHON || 'python3';
  const {createHash} = await import('node:crypto');
  for (const complete of [true, false]) {
    if (!complete) delete envelope.source.files['q4-lora.mjs'];
    const bytes = JSON.stringify(envelope);
    await fs.writeFile(checkpoint, bytes);
    const profile = {trainerRoot:repo, node:process.execPath, chrome:process.execPath, greenroomPython:python};
    const report = {manifest:observed.manifest, backend:{vendor:'apple'}, source:envelope.source,
      checkpoint:{path:checkpoint, update:0, sha256:createHash('sha256').update(bytes).digest('hex')}};
    const registration = spawnSync(python, ['-c',
      'import json,sys;from training_workspace import validate_runtime;validate_runtime(*json.load(sys.stdin))'],
      {cwd:repo, encoding:'utf8', input:JSON.stringify([profile,report])});
    const actual = probe();
    const receipt = JSON.parse(await fs.readFile(output));
    assert.equal(registration.status, actual.status, registration.stderr || actual.stderr);
    assert.equal(actual.status, complete ? 0 : 1);
    if (complete) {
      assert.equal(receipt.phase, 'resume-validated');
      assert.equal(receipt.status, 'validated');
      assert.equal(receipt.browserPid, undefined);
    } else {
      assert.match(registration.stderr, /checkpoint source identity mismatch/);
      assert.match(receipt.error.message, /checkpoint source identity mismatch/);
    }
  }
});
