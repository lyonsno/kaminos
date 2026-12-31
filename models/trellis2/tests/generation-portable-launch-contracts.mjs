import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {m} from './generation-input-fixture.js';

// Exercise the production CLI through source/input admission and browser spawn.
// Platform/probe failures and the terminal browser are explicit test doubles;
// this establishes launcher policy, not physical Linux/GPU conformance.
const root=fileURLToPath(new URL('../../..',import.meta.url));
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'trellis-portable-launch-'));
try{
  const source=path.join(temp,'source');await fs.mkdir(source);
  const files=execFileSync('git',['ls-files','-z','models/trellis2','webgpu-inference-kit/src','package.json'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
  for(const file of files){
    const target=path.join(source,file);await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.copyFile(path.join(root,file),target);
  }
  const git=args=>execFileSync('git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git(['init','-q']);git(['add','.']);
  // This disposable repository records test input identity only. Do not run
  // machine-global production commit hooks against a copy of the shader tree.
  git(['-c','core.hooksPath=/dev/null','-c','user.name=Launcher contract fixture','-c','user.email=fixture@example.invalid',
    'commit','-qm','Freeze production launcher snapshot','--no-gpg-sign']);
  const commit=git(['rev-parse','HEAD']),fixture=path.join(temp,'inputs');await fs.mkdir(fixture);
  await fs.writeFile(path.join(fixture,'manifest.json'),JSON.stringify(m));
  const browser=path.join(temp,'terminal-browser');
  await fs.writeFile(browser,`#!${process.execPath}\nprocess.exit(73);\n`,{mode:0o755});
  const python=execFileSync('python3',['-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
  const probe=path.join(temp,'non-darwin-probe');
  await fs.writeFile(probe,`#!${python}\nimport runpy, sys\nsys.platform = 'linux'\nsys.argv = sys.argv[1:]\nrunpy.run_path(sys.argv[0], run_name='__main__')\n`,{mode:0o755});
  let serial=0;
  async function run(platform,policy,budget){
    const out=path.join(temp,String(serial++));await fs.mkdir(out);
    const preload=path.join(out,'platform.mjs'),report=path.join(out,'report.json');
    await fs.writeFile(preload,`Object.defineProperty(process,'platform',{value:${JSON.stringify(platform)}});\n`);
    const result=spawnSync(process.execPath,['--import',preload,path.join(source,'models/trellis2/run-sparse-prefix-witness.mjs'),
      '--repo-root',source,'--expected-commit',commit,'--fixture',fixture,'--chrome',browser,
      '--report',report,'--receiver','portable-launch-contract','--witness','generation','--fields-only',
      '--hardware-policy',policy,'--memory-python',probe,...(budget===undefined?[]:['--process-memory-budget-mib',String(budget)])],
      {encoding:'utf8'});
    assert.notEqual(result.status,0,'terminal browser is an intentional failed boundary');
    await fs.access(report).catch(()=>{throw Error('CLI failed before its report: '+result.stderr+'\n'+result.stdout);});
    const row=JSON.parse(await fs.readFile(report,'utf8'));
    assert.ok(row.finishedAt,'even pre-browser failure must have a durable terminal report');
    assert.equal(row.status,'failed');
    return row;
  }
  const linux=await run('linux','experimental-native-webgpu');
  assert.ok(linux.ownedBrowserPid,'unbudgeted experimental Linux must reach actual browser spawn: '+JSON.stringify({phase:linux.phase,error:linux.error?.message}));
  assert.match(linux.error.message,/browser exited before CDP/);
  assert.equal(linux.memory.processes.status,'unavailable');
  assert.equal(linux.memory.processes.sampleCount,0);
  assert.equal(linux.memory.processes.sampledPeakAggregatePhysicalFootprintBytes,null,'missing telemetry is never zero memory');
  assert.equal(linux.memory.processes.platform,'linux');
  const bounded=await run('linux','experimental-native-webgpu',8192);
  assert.equal(bounded.phase,'process-memory-admission');
  assert.match(bounded.error.message,/process.memory.*(unavailable|unsupported)/i);
  assert.equal(bounded.ownedBrowserPid,undefined,'a requested allowance cannot be silently dropped');
  const reference=await run('linux','apple-reference');
  assert.equal(reference.phase,'process-memory-admission');assert.equal(reference.ownedBrowserPid,undefined);
  for(const policy of ['apple-reference','experimental-native-webgpu']){
    const darwin=await run('darwin',policy);
    assert.equal(darwin.ownedBrowserPid,undefined,'a failed supported-platform probe must still prevent launch');
    assert.match(darwin.error.message,/observed current.owner process.memory sample required/);
    assert.equal(darwin.memory.processes.status,'failed');
  }
  console.log('Production CLI reaches browser spawn on simulated experimental Linux, records unavailable telemetry, preserves requested-limit refusal and Darwin probe failures. No hardware support claim.');
}finally{await fs.rm(temp,{recursive:true,force:true});}
