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

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  for(const file of process.argv.slice(2)) console.log(await saveCheckpoint(JSON.parse(await fs.readFile(file))));
}
