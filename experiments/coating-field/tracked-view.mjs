import {training,held,matchesDirections} from './angular-sampling.mjs';
import {pilot,admitPilot,openModel} from './tracked-fit.mjs';

function loadBlocks(url){
  const pending=new Map();
  async function block(record,words){
    if(!record||!/^[a-zA-Z0-9._-]+\.f32$/.test(record.file)||!/^([a-f0-9]{64})$/.test(record.sha256)||!Number.isSafeInteger(record.words)||record.words<1||words&&record.words!==words)throw Error('Invalid pilot data block');
    if(!pending.has(record.file)){
      const task=(async()=>{
        const r=await fetch(new URL(record.file,url),{redirect:'error'});if(!r.ok)throw Error('Missing '+record.file);
        const buffer=await r.arrayBuffer();if(buffer.byteLength!==record.words*4)throw Error('Wrong size for '+record.file);
        const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buffer)),b=>b.toString(16).padStart(2,'0')).join('');
        if(digest!==record.sha256)throw Error('Capture bytes changed for '+record.file);
        const values=new Float32Array(buffer);if(!values.every(Number.isFinite))throw Error('Nonfinite capture');
        return values;
      })();pending.set(record.file,task);task.catch(()=>pending.delete(record.file));
    }
    return pending.get(record.file);
  }
  return block;
}

export async function loadCurved(manifestURL,original){
  const url=new URL(manifestURL,location.href);
  if(url.origin!==location.origin)throw Error('Expected a same-origin enamel fit');
  const response=await fetch(url,{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error('Two-angle model unavailable: HTTP '+response.status);
  const m=await response.json(), baseline=pilot.trainLoads.map(i=>original.model['tracked-'+i].sha256);
  if(m.schema!=='kaminos.curved-enamel.v1'||m.phase!=='complete'||m.route!=='hardware'||
    m.fieldRevision!==original.fieldRevision||m.baselineRevision!==original.captureRevision||
    JSON.stringify(m.baselineBlocks)!==JSON.stringify(baseline)||m.chartResolution!==pilot.chartResolution||
    !matchesDirections(m.training,training)||!matchesDirections(m.held,held)||
    !Array.isArray(m.model)||m.model.length!==2||m.model[0]?.file===m.model[1]?.file)throw Error('Two-angle weights do not match the live enamel experiment');
  const block=loadBlocks(url);
  return {manifest:m,models:await Promise.all(m.model.map(async row=>openModel(await block(row),m.chartResolution,6)))};
}

export async function loadPilot(manifestURL){
  const url=new URL(manifestURL,location.href);
  if(url.origin!==location.origin)throw Error('Choose a same-origin capture');
  const response=await fetch(url,{cache:'no-store',redirect:'error'});if(!response.ok)throw Error('Pilot manifest unavailable: HTTP '+response.status);
  const m=admitPilot(await response.json());
  const block=loadBlocks(url);
  const modelCache=new Map();
  async function model(type,load){
    const name=type+'-'+load;
    if(!modelCache.has(name)){
      const promise=block(m.model[name]).then(rows=>openModel(rows,m.chartResolution));modelCache.set(name,promise);promise.catch(()=>modelCache.delete(name));
    }
    return modelCache.get(name);
  }
  return {manifest:m, model};
}
