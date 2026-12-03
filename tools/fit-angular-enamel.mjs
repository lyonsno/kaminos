// Train and score the alternative on the hardware teacher's captured linear RGB.
import {runReported} from './angular-enamel-receipt.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {training,held} from '../experiments/coating-field/angular-sampling.mjs';
import {fitDirections,queryCurved} from '../experiments/coating-field/curved-fit.mjs';
import {pilot,admitPilot,openModel,queryBasis} from '../experiments/coating-field/tracked-fit.mjs';
import {packChart} from '../experiments/coating-field/live-chart.mjs';
const [capture,baseline,out,failure]=process.argv.slice(2);
const start=Date.now(),sha=b=>createHash('sha256').update(b).digest('hex');
const report={phase:'admission',job:process.env.GREENROOM_JOB_ID,models:{},scores:[],totals:{}};
async function json(dir,name){return JSON.parse(await fs.readFile(path.join(dir,name)));}
async function block(dir,descriptor,words){
  const {file,sha256}=descriptor;
  assert.match(file,/^[a-zA-Z0-9._-]+\.f32$/);
  const bytes=await fs.readFile(path.join(dir,file));
  assert.equal(sha(bytes),sha256);assert.equal(bytes.length,words*4);assert.equal(words,descriptor.words);
  const values=new Float32Array(bytes.buffer,bytes.byteOffset,words);assert.ok(values.every(Number.isFinite));return values;
}
async function save(name,obj){await fs.writeFile(path.join(out,name+'.tmp'),JSON.stringify(obj,null,2));await fs.rename(path.join(out,name+'.tmp'),path.join(out,name));}
await runReported(report,out,'fit-report.json',failure,async()=>{
  assert.ok(report.job,'Requires a Greenroom allocation');
  const raw=await json(capture,'angular-capture.json'),old=admitPilot(await json(baseline,'manifest.json'));
  assert.equal(raw.schema,'kaminos.angular-enamel-capture.v1');assert.equal(raw.phase,'complete');assert.equal(raw.effective.route,'hardware');assert.equal(raw.baselineRevision,old.captureRevision);
  assert.deepEqual(raw.protocol,{chartResolution:pilot.chartResolution,resolution:pilot.resolution,keys:pilot.trainKeys,loads:pilot.trainLoads,bounces:pilot.bounces,environment:pilot.environment,footprints:pilot.footprints,paths:pilot.paths,heldPaths:8});
  assert.deepEqual(raw.training,training);assert.deepEqual(raw.held,held);assert.equal(raw.frames.length,(training.length+held.length)*2);
  const manifest={schema:'kaminos.curved-enamel.v1',phase:'complete',route:'hardware',captureJob:raw.job,fitJob:report.job,fieldRevision:old.fieldRevision,baselineRevision:old.captureRevision,baselineBlocks:[],model:[],training,held,chartResolution:pilot.chartResolution};
  async function frame(load,role,design){
    const id=role+'-'+load+'-'+design.id,entries=raw.frames.filter(f=>f.id===id);assert.equal(entries.length,1,id);
    const f=entries[0];assert.equal(f.load,load);assert.equal(f.role,role);assert.deepEqual(f.direction,design.direction);
    assert.equal(!!f.reused,design.legacyTilt!==undefined);
    const dir=f.reused?raw.baselineCapture:capture,n=pilot.resolution**2*(role==='train'?4:1);assert.equal(f.labels.length,3);
    return {direction:f.direction,geometry:await block(dir,f.geometry,8*n),labels:await Promise.all(f.labels.map(d=>block(dir,d,3*n)))};
  }
  const sums={baseline:0,control:0,curved:0};let samples=0,skipped=0,background=0;
  for(const load of pilot.trainLoads){
    assert.match(raw.tileDigests[load],/^[a-f0-9]{64}$/);
    report.phase='fit endpoint '+load;
    const bd=old.model['tracked-'+load];manifest.baselineBlocks.push(bd.sha256);
    const original=openModel(await block(baseline,bd,bd.words));
    const data=[];for(const d of training)data.push(await frame(load,'train',d));
    const curved=fitDirections(data,pilot.chartResolution,true);data.length=0;
    const bytes=Buffer.from(curved.rows.buffer),digest=sha(bytes),file='curved-'+load+'-'+digest.slice(0,16)+'.f32';
    await fs.writeFile(path.join(out,file),bytes);manifest.model.push({file,sha256:digest,words:bytes.length/4});
    report.models[load]=Object.fromEntries(Object.entries({original,curved}).map(([k,v])=>[k,{rows:v.nodes.size,bytes:v.rows.byteLength,packedBytes:packChart(v).data.byteLength}]));
    report.phase='evaluate endpoint '+load;
    for(const d of held){
      const f=await frame(load,'held',d),basis=[1,d.direction[0]];
      const per={baseline:0,control:0,curved:0};let compared=0,missing=0;
      for(let i=0;i<f.geometry.length/8;i++){
        const addr=f.geometry.subarray(i*8,i*8+4);
        if(addr[0]===-1){background++;continue;}
        for(let k=0;k<pilot.trainKeys.length;k++){
          const key=pilot.trainKeys[k];
          const values={baseline:queryBasis(original,addr,basis,key),control:queryBasis(curved.control,addr,basis,key),curved:queryCurved(curved,addr,d.direction,key)};
          if(Object.values(values).some(x=>!x)){missing++;continue;}
          for(const [name,rgb] of Object.entries(values))for(let ch=0;ch<3;ch++)per[name]+=(rgb[ch]-f.labels[k][3*i+ch])**2;
          compared++;
        }
      }
      assert.ok(compared>0);samples+=compared;skipped+=missing;
      const rmse={};for(const k of Object.keys(per)){sums[k]+=per[k];rmse[k]=Math.sqrt(per[k]/(compared*3));}
      report.scores.push({load,id:d.id,compared,missing,rmse});
    }
  }
  report.totals={compared:samples,skipped,backgroundRays:background,rmse:Object.fromEntries(Object.entries(sums).map(([k,v])=>[k,Math.sqrt(v/(3*samples))]))};
  report.seconds=(Date.now()-start)/1000;report.phase='publish weights';await save('manifest.json',manifest);report.phase='complete';
});
