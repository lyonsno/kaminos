// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {mkdtempSync,existsSync,rmSync,writeFileSync,readFileSync} from 'node:fs';import os from 'node:os';import path from 'node:path';
test('a missing explicit recipe value fails before writing or admitting a fit',()=>{
 const out=mkdtempSync(path.join(os.tmpdir(),'neumip-cli-'));const env={...process.env};delete env.GREENROOM_JOB_ID;
 try{const r=spawnSync(process.execPath,['tools/neumip-fit.mjs','unused.model',out,'--training-recipe'],{encoding:'utf8',env});
 assert.notEqual(r.status,0);assert.match(r.stderr,/Missing value for --training-recipe/);assert.equal(existsSync(path.join(out,'report.json')),false);
 }finally{rmSync(out,{recursive:true,force:true});}
});

test('captured ground records the effective recipe before checking the frozen source', t=>{
 const root=mkdtempSync(path.join(os.tmpdir(),'neumip-ground-recipe-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'captured.json');
 writeFileSync(source,'{}');
 const cases=[
  {name:'default',recipe:'author-web-spatial-v1',error:/Captured source SHA-256 mismatch/},
  {name:'legacy',input:'legacy-unsmoothed-v1',recipe:'legacy-unsmoothed-v1',error:/Captured source SHA-256 mismatch/},
  {name:'invalid',input:'typo',error:/Unknown NeuMIP training recipe/},
 ];
 for(const entry of cases){
  const config=path.join(root,entry.name+'.json'),out=path.join(root,entry.name);
  writeFileSync(config,JSON.stringify({
   capturedSource:source,capturedSourceSha256:'0'.repeat(64),
   trainingRecipe:entry.input,fit:{steps:7},
  }));
  const child=spawnSync(process.execPath,['tools/ground-material-fit.mjs',config,out],{
   encoding:'utf8',env:{...process.env,GREENROOM_JOB_ID:'cpu-source-rejection-test'},
  });
  const report=JSON.parse(readFileSync(path.join(out,'report.json'),'utf8'));
  assert.equal(child.status,1,entry.name);
  assert.equal(report.status,'failed');
  assert.match(report.error,entry.error);
  assert.equal(report.training?.recipe,entry.recipe);
  if(entry.recipe)assert.equal(report.options.steps,7);
  assert.equal(report.adapter,undefined);
 }
});
