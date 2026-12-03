// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
const run=promisify(execFile);
test('enamel tools preserve obstructed outputs and report the failing phase externally',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'enamel-receipts-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const [tool,name,args] of [['capture-angular-enamel','angular-capture.json',['absent']],['fit-angular-enamel','fit-report.json',['absent','absent']]]){
    for(const obstruction of ['output','receipt']){
      const out=path.join(root,tool+obstruction),failure=out+'.json';
      if(obstruction==='receipt')await fs.mkdir(out);
      const sentinel=obstruction==='output'?out:path.join(out,name);
      await fs.writeFile(sentinel,'prior evidence');
      await assert.rejects(run(process.execPath,['tools/'+tool+'.mjs',...args,out,failure]));
      assert.equal(await fs.readFile(sentinel,'utf8'),'prior evidence');
      const report=JSON.parse(await fs.readFile(failure));
      assert.equal(report.phase,'claim output');assert.match(report.error,/EEXIST/);
    }
  }
});
test('failed terminal publication keeps last evidence and the publication failure',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'enamel-terminal-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const {runReported}=await import('../tools/angular-enamel-receipt.mjs');
  const failure=path.join(root,'failure.json'),out=path.join(root,'run'),report={frames:[1,2]};
  await assert.rejects(runReported(report,out,'report.json',failure,async()=>{
    await fs.rename(path.join(out,'report.json'),path.join(out,'original'));
    await fs.mkdir(path.join(out,'report.json'));
    report.phase='complete';
  }));
  const d=JSON.parse(await fs.readFile(failure));assert.equal(d.phase,'publish report');assert.deepEqual(d.frames,[1,2]);
});
