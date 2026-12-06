// Shared by the normal training runner and the one-time import of older reports.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';

export const libraryRoot = () => path.resolve(process.env.KAMINOS_TRAIN_LIBRARY ||
  path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(),'.local/share'),'kaminos','training'));

async function copyVerified(ref, destination) {
  const bytes = await fs.readFile(ref.path);
  if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) throw Error('Training artifact digest changed');
  await fs.writeFile(destination,bytes,{mode:0o600});
  return JSON.parse(bytes);
}

export async function saveCheckpoint(report, root=libraryRoot()) {
  const digest = report.checkpoint?.sha256;
  if (report.schema !== 'kaminos.training-report.v1' || !['completed','checkpointed'].includes(report.status) ||
      !report.cleanup?.browserClosed || !report.cleanup?.serverClosed || !/^[0-9a-f]{64}$/.test(digest))
    throw Error('Only a released training checkpoint can be archived');
  const parent = path.resolve(root,'checkpoints'), final = path.join(parent,digest);
  await fs.mkdir(parent,{recursive:true,mode:0o700});
  const stage = await fs.mkdtemp(path.join(parent,'.saving-'));
  try {
    const state = await copyVerified(report.checkpoint,path.join(stage,'checkpoint.json'));
    const run = await copyVerified(report.manifest,path.join(stage,'manifest.json'));
    if (state.schema !== 'kaminos.training-checkpoint.v1' || !isDeepStrictEqual(state.source,report.source) ||
        state.state.runIdentity !== report.manifest.runIdentity || state.state.update !== report.checkpoint.update ||
        state.state.update !== report.progress.update || run.updates !== report.progress.total ||
        (report.status==='completed') !== (state.state.update===run.updates)) throw Error('Training artifact identity mismatch');
    const saved = {...report, checkpoint:{...report.checkpoint,path:path.join(final,'checkpoint.json')},
      manifest:{...report.manifest,path:path.join(final,'manifest.json')}};
    await fs.writeFile(path.join(stage,'report.json'),JSON.stringify(saved),{mode:0o600});
    try { await fs.rename(stage,final); }
    catch (e) { if (!['ENOTEMPTY','EEXIST'].includes(e.code)) throw e;
      // Another writer owns this digest. Verify the incumbent bytes before acknowledging it.
      for (const [name,ref] of [['checkpoint.json',report.checkpoint],['manifest.json',report.manifest]]) {
        const existing=await fs.readFile(path.join(final,name));
        if(createHash('sha256').update(existing).digest('hex')!==ref.sha256) throw Error('Stored '+name+' differs');
      }
      const existing=JSON.parse(await fs.readFile(path.join(final,'report.json')));
      if(existing.checkpoint.sha256!==digest || existing.manifest.sha256!==report.manifest.sha256)throw Error('Stored report differs');
    }
    return path.join(final,'report.json');
  } finally { await fs.rm(stage,{recursive:true,force:true}); }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function saveTrainedAdapter(file, root=libraryRoot()) {
  const raw=await fs.readFile(file), manifest=JSON.parse(raw);
  if(manifest.schema!=='kaminos.qwen35-lora.v1' || !/^[a-f0-9]{64}$/.test(manifest.baseManifestSha256)
     || !Number.isSafeInteger(manifest.maxRank) || manifest.maxRank<1 || manifest.alpha!==manifest.maxRank
     || !Object.keys(manifest.projections).length || Object.keys(manifest.exact).length) throw Error('Invalid trained adapter');
  const bytes=await fs.readFile(path.join(path.dirname(file),'factors.bin'));
  for(const pair of Object.values(manifest.projections)){
    for(const [key,axis] of [['a',0],['b',1]]){
      const t=pair[key];
      if(t.file!=='factors.bin' || t.dtype!=='F32' || t.shape.length!==2 ||
         !t.shape.every(n=>Number.isSafeInteger(n)&&n>0) || t.shape[axis]!==manifest.maxRank ||
         t.bytes!==4*t.shape[0]*t.shape[1] || !Number.isSafeInteger(t.offset) || t.offset<0 ||
         t.offset+t.bytes>bytes.length || sha256(bytes.subarray(t.offset,t.offset+t.bytes))!==t.sha256)
        throw Error('Invalid trained adapter factor '+key);
    }
  }
  const parent=path.join(root,'adapters'), final=path.join(parent,sha256(raw));
  await fs.mkdir(parent,{recursive:true,mode:0o700});
  const stage=await fs.mkdtemp(path.join(parent,'.saving-'));
  try{
    await fs.writeFile(path.join(stage,'adapter.json'),raw,{mode:0o600});
    await fs.writeFile(path.join(stage,'factors.bin'),bytes,{mode:0o600});
    try{await fs.rename(stage,final);}
    catch(error){
      if(!['EEXIST','ENOTEMPTY'].includes(error.code))throw error;
      if(!(await fs.readFile(path.join(final,'adapter.json'))).equals(raw) ||
         !(await fs.readFile(path.join(final,'factors.bin'))).equals(bytes))throw Error('Existing trained adapter differs');
    }
    return path.join(final,'adapter.json');
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  for(const file of process.argv.slice(2)){
    const input=JSON.parse(await fs.readFile(file));
    console.log(input.schema==='kaminos.qwen35-lora.v1'?await saveTrainedAdapter(file):await saveCheckpoint(input));
  }
}
