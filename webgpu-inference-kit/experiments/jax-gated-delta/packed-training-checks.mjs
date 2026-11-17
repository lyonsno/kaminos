import {q4Fixture} from './q4-reference.mjs';
import {makeTrainingRun,createQ4Trainer,stable} from './training.mjs';
import {compare} from './reference.mjs';

export async function runPackedTrainingChecks(jax,backend){
  const f=q4Fixture(),g=q4Fixture();g.target=g.target.map(v=>v+0.01);
  const run=await makeTrainingRun({fixtures:[f,g],updates:5,projection:'packed-affine4'});
  async function train(manifest,steps,resume){
    const trainer=await createQ4Trainer(jax,manifest,backend,resume);
    try{for(let i=0;i<steps;i++)await trainer.step();return await trainer.snapshot();}
    finally{await trainer.dispose();}
  }
  const packed=await train(run,5),saved=await train(run,2),resumed=await train(run,3,saved);
  if(stable(packed)!==stable(resumed))throw new Error('packed resumed training diverged');
  const reference=await train({...run,projection:'reference'},5),maxDelta={};
  for(const section of ['params','m','v'])for(const name of ['a','b'])maxDelta[section+'.'+name]=compare(packed[section][name],reference[section][name]);
  compare([packed.lastLoss],[reference.lastLoss]);
  return {backend,projection:run.projection,run,packed,saved,resumed,reference,maxDelta,resumeEqual:true};
}
