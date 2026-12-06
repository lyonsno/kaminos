// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {saveCheckpoint} from '../training-library.mjs';

test('a finished save owns its inputs after source removal and concurrent repeated saves',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'train-library-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const lib=path.join(dir,'store'), source={commit:'abc'};
  const ref=async(name,value)=>{
    const file=path.join(dir,name), raw=JSON.stringify(value);
    await fs.writeFile(file,raw);
    return {path:file,sha256:createHash('sha256').update(raw).digest('hex')};
  };
  const manifest=await ref('run',{updates:2});
  const checkpoint=await ref('weights',{schema:'kaminos.training-checkpoint.v1',source,state:{update:2,runIdentity:'id'}});
  const report={schema:'kaminos.training-report.v1',status:'completed',source,cleanup:{browserClosed:true,serverClosed:true},
    checkpoint:{...checkpoint,update:2}, manifest:{...manifest,runIdentity:'id'},progress:{update:2,total:2}};
  await assert.rejects(saveCheckpoint({...report,status:'failed'},lib));
  await assert.rejects(saveCheckpoint({...report,checkpoint:{...report.checkpoint,sha256:'0'.repeat(64)}},lib));
  await Promise.all([saveCheckpoint(report,lib),saveCheckpoint(report,lib)]);
  await fs.unlink(manifest.path);await fs.unlink(checkpoint.path);
  const saved=JSON.parse(await fs.readFile(path.join(lib,'checkpoints',checkpoint.sha256,'report.json')));
  assert.equal(JSON.parse(await fs.readFile(saved.manifest.path)).updates,2);
  assert.equal(JSON.parse(await fs.readFile(saved.checkpoint.path)).state.update,2);
  assert.equal((await fs.readdir(path.join(lib,'checkpoints'))).length,1);
});

test('a trained adapter is visible only after its factors verify',async()=>{
  const {saveTrainedAdapter}=await import('../training-library.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'trained-adapter-'));
  try{
    const data=Buffer.from(new Float32Array([1,2]).buffer);
    const ref=offset=>({file:'factors.bin',offset,bytes:4,shape:[1,1],dtype:'F32',sha256:createHash('sha256').update(data.subarray(offset,offset+4)).digest('hex')});
    const manifest={schema:'kaminos.qwen35-lora.v1',name:'Pilot',maxRank:1,alpha:1,baseManifestSha256:'a'.repeat(64),projections:{p:{a:ref(0),b:ref(4)}},exact:{}};
    const file=path.join(root,'adapter.json');await fs.writeFile(file,JSON.stringify(manifest));
    await fs.writeFile(path.join(root,'factors.bin'),Buffer.alloc(8));
    await assert.rejects(()=>saveTrainedAdapter(file,root),/factor/i);
    await fs.writeFile(path.join(root,'factors.bin'),data);
    const [a,b]=await Promise.all([saveTrainedAdapter(file,root),saveTrainedAdapter(file,root)]);assert.equal(a,b);
    assert.deepEqual(await fs.readFile(path.join(path.dirname(a),'factors.bin')),data);
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
