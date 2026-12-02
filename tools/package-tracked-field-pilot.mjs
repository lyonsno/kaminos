// Package measured reference frames, exact baked addresses and fitted responses.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {pilot,admitPilot,openModel} from '../experiments/coating-field/tracked-fit.mjs';
import {compose} from '../experiments/coating-field/tracked-view.mjs';
const [raw,assets]=process.argv.slice(2);
if(!raw||!assets)throw Error('Expected raw capture directory and experiment assets directory');
await fs.mkdir(assets,{recursive:true});
const source=admitPilot(JSON.parse(await fs.readFile(path.join(raw,'capture.json'),'utf8')));
const manifest={...pilot,phase:'complete',route:source.route,physicalTiles:9,fieldRevision:source.fieldRevision,captureRevision:source.captureRevision,job:source.job,
  frames:{},model:{},scores:[],adapter:source.adapter};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function read(record){
  const bytes=await fs.readFile(path.join(raw,record.file));assert.equal(sha(bytes),record.sha256);assert.equal(bytes.byteLength,4*record.words);
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
}
async function write(tag,values){
  const bytes=Buffer.from(values.buffer,values.byteOffset,values.byteLength),digest=sha(bytes),file=tag+'-'+digest.slice(0,16)+'.f32';
  await fs.writeFile(path.join(assets,file),bytes);
  return {file,words:values.length,sha256:digest};
}
const models={};
for(const [name,record] of Object.entries(source.model)){
  const values=await read(record);models[name]=openModel(values);manifest.model[name]=await write(name,values);
}
for(const f of Object.values(source.raw).filter(f=>f.role==='test')){
  const {cycle,view,n}=f,ci=pilot.loads.indexOf(cycle),name='load'+ci+'-view'+view;
  const coordinates=await read(f.geometry),atlas=new Float32Array(n*n*4*4);
  for(let i=0;i<atlas.length/4;i++)atlas.set(coordinates.subarray(8*i,8*i+4),4*i);
  const record={cycle,view,n,atlas:await write(name+'-atlas',atlas),teacher:{}};manifest.frames[name]=record;
  for(const [ki,key] of f.keys.entries()){
    const rays=await read(f.labels[ki]),truth=new Float32Array(n*n*3);
    for(let i=0;i<rays.length;i++)truth[i%truth.length]+=.25*rays[i];
    record.teacher[key]=await write(name+'-key'+key,truth);
    for(const comparison of ['tracked','screen']){
      const selected=(cycle===0?[0]:cycle===1?[1]:[0,1]).map(l=>models[comparison+'-'+l]);
      const {rmse,boundaryRMSE,surfaces,audit}=compose({truth,atlas,models:selected,view,cycle,key,comparison,n});
      manifest.scores.push({cycle,view,key,comparison,rmse,boundaryRMSE,surfaces,audit});
    }
  }
}
const bytes=JSON.stringify(manifest,null,2);
await fs.writeFile(path.join(raw,'pilot-manifest.json'),bytes);
await fs.writeFile(path.join(assets,'manifest.json.part'),bytes);await fs.rename(path.join(assets,'manifest.json.part'),path.join(assets,'manifest.json'));
