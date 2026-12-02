// Package measured reference frames, exact baked addresses and fitted responses.
import fs from 'node:fs/promises';
import path from 'node:path';
import {homedir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {pilot,admitPilot,openModel} from '../experiments/coating-field/tracked-fit.mjs';
import {compose} from '../experiments/coating-field/tracked-view.mjs';

const [rawArg,assetsArg,reportArg]=process.argv.slice(2);
const raw=rawArg&&path.resolve(rawArg),assets=assetsArg&&path.resolve(assetsArg);
const runId=randomUUID(),reportPath=path.resolve(reportArg??(assets??'tracked-field')+'.packaging-'+runId+'.json');
let ownsReport=false;
const report={schema:'kaminos.coating-packaging.v1',status:'running',phase:'claim-report',runId,requestedReport:reportPath,raw,assets,lastVerified:null,
  job:process.env.GREENROOM_JOB_ID??null};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function replace(file,bytes){
  const temp=file+'.'+randomUUID()+'.part';
  try{await fs.writeFile(temp,bytes,{flag:'wx'});await fs.rename(temp,file);}
  finally{await fs.rm(temp,{force:true});}
}
const save=()=>replace(reportPath,JSON.stringify(report,null,2));
// Resolve existing symlinks for a destination which may not have been created.
async function physicalName(file){
  try{return await fs.realpath(file);}
  catch(error){
    if(error.code!=='ENOENT')throw error;
    return path.join(await physicalName(path.dirname(file)),path.basename(file));
  }
}
async function claimReport(){
  const dest=await physicalName(reportPath);
  for(const [root,manifests] of [[raw,['capture.json','pilot-manifest.json']],[assets,['manifest.json']]]){
    if(!root)continue;
    const directory=await physicalName(root),base=path.basename(dest);
    if(dest===directory||path.dirname(dest)===directory&&(manifests.includes(base)||base.endsWith('.f32'))){
      throw Error('Report destination aliases a capture or publication path');
    }
  }
  await fs.mkdir(path.dirname(reportPath),{recursive:true});
  await fs.writeFile(reportPath,JSON.stringify(report,null,2),{flag:'wx'});
  ownsReport=true;
  if(!reportArg)console.error('Packaging report:',reportPath);
}
const active=(phase,subject)=>{report.phase=phase;report.subject=subject;};
function descriptor(record,where,words){
  assert.ok(record&&/^[\w.-]+\.f32$/.test(record.file)&&/^[a-f\d]{64}$/.test(record.sha256)
    &&Number.isSafeInteger(record.words)&&record.words>0&&(words===undefined||record.words===words),
    'Invalid or missing '+where+' block dimensions/identity');
}
function inventory(source){
  const modelNames=pilot.trainLoads.flatMap(load=>['tracked','screen'].map(type=>type+'-'+load));
  for(const name of modelNames){
    const record=source.model?.[name];descriptor(record,'model '+name);
    assert.equal(record.words%21,0,'Invalid model row dimensions for '+name);
  }
  const frames=[],n=pilot.resolution*1.5;
  for(const [i,cycle] of pilot.loads.entries())for(const view of pilot.testViews){
    const id='test-load'+i+'-view'+view,f=source.raw?.[id];
    assert.ok(f?.role==='test'&&f.cycle===cycle&&f.view===view,'Missing or misidentified '+id);
    assert.equal(f.n,n,'Incorrect frame dimensions for '+id);
    assert.deepEqual(f.keys,pilot.testKeys,'Incorrect light keys for '+id);
    assert.ok(Array.isArray(f.labels)&&f.labels.length===f.keys.length,'Missing light labels for '+id);
    descriptor(f.geometry,id+' geometry',n*n*4*8);
    for(const [j,key] of f.keys.entries())descriptor(f.labels[j],id+' rgb '+key,n*n*4*3);
    frames.push(f);
  }
  return {modelNames,frames};
}
async function read(record){
  active('read-block',record.file);
  const bytes=await fs.readFile(path.join(raw,record.file));
  assert.equal(bytes.byteLength,4*record.words,'Incorrect byte length of '+record.file);
  assert.equal(sha(bytes),record.sha256,'Incorrect digest for '+record.file);
  const values=new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  assert.ok(values.every(Number.isFinite),'Nonfinite values in '+record.file);
  report.lastVerified={file:record.file,sha256:record.sha256};
  return values;
}
async function write(tag,values){
  const bytes=Buffer.from(values.buffer,values.byteOffset,values.byteLength),digest=sha(bytes),file=tag+'-'+digest.slice(0,16)+'.f32';
  active('publish-block',file);await replace(path.join(assets,file),bytes);
  return {file,words:values.length,sha256:digest};
}

try{
  await claimReport();active('arguments',null);
  assert.ok(raw&&assets,'Expected raw capture directory and experiment assets directory, and optional report path');
  active('read-capture','capture.json');
  const captured=await fs.readFile(path.join(raw,'capture.json'));
  active('admission','capture.json');const source=admitPilot(JSON.parse(captured));
  report.lastVerified={file:'capture.json',sha256:sha(captured)};report.captureRevision=source.captureRevision;report.fieldRevision=source.fieldRevision;report.captureJob=source.job;
  active('inventory','models and held frames');const {modelNames,frames}=inventory(source);
  active('prepare-assets',assets);await fs.mkdir(assets,{recursive:true});
  const manifest={...pilot,phase:'complete',route:source.route,physicalTiles:source.physicalTiles,fieldRevision:source.fieldRevision,captureRevision:source.captureRevision,job:source.job,
    frames:{},model:{},scores:[],adapter:source.adapter};
  const models={};
  for(const name of modelNames){
    const values=await read(source.model[name]);active('decode-model',name);models[name]=openModel(values,source.chartResolution);
    manifest.model[name]=await write(name,values);
  }
  for(const f of frames){
    const {cycle,view,n}=f,ci=pilot.loads.indexOf(cycle),name='load'+ci+'-view'+view;
    const coordinates=await read(f.geometry),atlas=new Float32Array(n*n*4*4);
    for(let i=0;i<atlas.length/4;i++)atlas.set(coordinates.subarray(8*i,8*i+4),4*i);
    const record={cycle,view,n,atlas:await write(name+'-atlas',atlas),teacher:{}};manifest.frames[name]=record;
    for(const [ki,key] of f.keys.entries()){
      const rays=await read(f.labels[ki]),truth=new Float32Array(n*n*3);
      for(let i=0;i<rays.length;i++)truth[i%truth.length]+=.25*rays[i];
      record.teacher[key]=await write(name+'-key'+key,truth);
      for(const comparison of ['tracked','screen']){
        active('score',name+' key '+key+' '+comparison);
        const selected=(cycle===0?[0]:cycle===1?[1]:[0,1]).map(l=>models[comparison+'-'+l]);
        const {rmse,boundaryRMSE,surfaces,audit}=compose({truth,atlas,models:selected,view,cycle,key,comparison,n});
        assert.ok(Number.isFinite(rmse)&&(boundaryRMSE===null||Number.isFinite(boundaryRMSE)),'Nonfinite pilot score');
        manifest.scores.push({cycle,view,key,comparison,rmse,boundaryRMSE,surfaces,audit});
      }
    }
  }
  const bytes=JSON.stringify(manifest,null,2);
  active('save-measured-summary',path.join(raw,'pilot-manifest.json'));await replace(report.subject,bytes);
  active('publish-manifest',path.join(assets,'manifest.json'));await replace(report.subject,bytes);
  report.lastVerified={file:report.subject,sha256:sha(bytes),frames:frames.length,models:modelNames.length,scores:manifest.scores.length};
  report.phase='complete';report.status='complete';await save();
}catch(error){
  process.exitCode=1;report.error=String(error.stack??error);report.status='failed';
  let saved=false;
  if(ownsReport){
    try{await save();saved=true;}
    catch(problem){report.reportWriteError=String(problem);}
  }
  if(!saved){
    const state=process.env.XDG_STATE_HOME||path.join(homedir(),'.local','state');
    const fallback=path.join(state,'kaminos','capture-failures','coating-package-'+runId+'.json');
    await fs.mkdir(path.dirname(fallback),{recursive:true});
    await fs.writeFile(fallback,JSON.stringify(report,null,2),{flag:'wx'});
    console.error('Failure receipt:',fallback);
  }
  console.error(report.error);
}
