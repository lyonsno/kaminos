import {training,held} from './angular-sampling.mjs';
import {pilot,admitPilot,openModel,queryLocal} from './tracked-fit.mjs';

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
    JSON.stringify(m.training)!==JSON.stringify(training)||JSON.stringify(m.held)!==JSON.stringify(held)||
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
  return {manifest:m,model,async frame({view,cycle,key,comparison}){
    if(!pilot.testViews.includes(view)||!pilot.loads.includes(cycle)||!pilot.testKeys.includes(key)||!['tracked','screen'].includes(comparison))throw Error('Choose a captured combination');
    const f=m.frames['load'+pilot.loads.indexOf(cycle)+'-view'+view],n=pilot.resolution*1.5;
    const need=cycle===0?[0]:cycle===1?[1]:[0,1];
    const [truth,atlas,...models]=await Promise.all([block(f?.teacher[key],n*n*3),block(f?.atlas,n*n*4*4),...need.map(c=>model(comparison,c))]);
    return compose({truth,atlas,models,view,cycle,key,comparison,n});
  }};
}

export function compose({truth,atlas,models,view,cycle,key,comparison,n}){
  const rgb=new Float32Array(truth.length),coverage=new Uint8Array(n*n),pitch=2/pilot.resolution;
  const audit={nearest:0,missing:0,soleEndpoint:0,unseen:0,mixedPixels:0},errors={sum:0,boundary:0},byOwner=new Map();
  for(let i=0;i<n*n;i++){
    const owners=[];
    for(let sub=0;sub<4;sub++){
      const idx=(sub*n*n+i)*4,owner=atlas[idx];
      if(!owners.includes(owner))owners.push(owner);
      const [ox,oz]=pilot.footprints[sub];
      const address=comparison==='tracked'?atlas.subarray(idx,idx+4):[0,(i%n+.5+ox-n*.5)*pitch,0,(Math.floor(i/n)+.5+oz-n*.5)*pitch];
      const first=queryLocal(models[0],address,view,key,audit);
      let value=first;
      if(models.length===2){
        const last=queryLocal(models[1],address,view,key,audit);
        if(first&&last)value=first.map((v,k)=>v+cycle*(last[k]-v));
        else if(first||last){audit.soleEndpoint++;value=first??last;}
      }
      if(!value){audit.unseen++;coverage[i]=1;continue;}
      for(let k=0;k<3;k++)rgb[3*i+k]+=.25*value[k];
    }
    const mixed=owners.length>1;if(mixed)audit.mixedPixels++;
    const owner=mixed?'boundary':owners[0]===0?'oxide':['paint','underside','primer','enamel-edge'][(owners[0]-1)%4];
    const bucket=byOwner.get(owner)??{pixels:0,sum:0};byOwner.set(owner,bucket);bucket.pixels++;
    for(let k=0;k<3;k++){
      const delta=(truth[3*i+k]-rgb[3*i+k])**2;errors.sum+=delta;
      bucket.sum+=delta;if(mixed)errors.boundary+=delta;
    }
  }
  return {truth,rgb,coverage,audit,rmse:Math.sqrt(errors.sum/(n*n*3)),
    boundaryRMSE:audit.mixedPixels?Math.sqrt(errors.boundary/(3*audit.mixedPixels)):null,
    surfaces:Object.fromEntries(Array.from(byOwner,([name,v])=>[name,{pixels:v.pixels,rmse:Math.sqrt(v.sum/(3*v.pixels))}]))};
}
