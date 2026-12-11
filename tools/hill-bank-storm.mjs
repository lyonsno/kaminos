// Replay the two measured end states of the off-centre bank, then deliver the
// same regional rain pulse to their occupied surfaces. Output is in SI units.
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {bankSolids,bankWaterGrid,ledgeHistory} from '../experiments/hill-terrain/strata.mjs';

const [output,reference,...settings]=process.argv.slice(2);
if(!output)throw Error('Usage: node tools/hill-bank-storm.mjs OUTPUT_DIR RECORDED_BANKS_JSON [CELL_METRES,TIME_STEP_SECONDS ...]');
fs.mkdirSync(output,{recursive:true});
const root=fileURLToPath(new URL('../',import.meta.url)),states={},forcing={rainMm:48,rainSeconds:3600,recessionSeconds:3600};
const sourceFiles=['experiments/hill-terrain/strata.mjs','experiments/hill-terrain/strata-source.mjs','experiments/hill-terrain/strata-fall.mjs','experiments/hill-terrain/strata-storm.mjs','tools/hill-bank-storm.mjs','tools/hill-bank-routing.py'];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const report={root,forcing,results:[],phase:'reading recorded banks'};
const summary=path.join(output,'summary.json');
function write(){
 const next=summary+'.'+process.pid+'.tmp';fs.writeFileSync(next,JSON.stringify(report,null,2));fs.renameSync(next,summary);
}
write();
try{
 if(!reference)throw Error('Provide the recorded banks JSON path');
 report.reference=path.resolve(reference);
 const input=fs.readFileSync(reference);report.referenceHash=digest(input);
 const saved=JSON.parse(input);
 Object.assign(report,{revision:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),sources:Object.fromEntries(sourceFiles.map(f=>[f,digest(fs.readFileSync(path.join(root,f)))])),phase:'checking settled states'});write();
 for(const key of ['noReactionOnAttached','production']){
   const state=ledgeHistory(saved.config,'whole',false,{contactFeedback:key==='production'});
   assert.deepEqual(state.released,saved[key].released);assert.deepEqual(state.rest,saved[key].rest);
   assert.deepEqual(state.failures,saved[key].failures);
   states[key]=bankSolids(state);
 }
 for(const setting of settings.length?settings:['0.1875,60']){
   const [spacing,dt]=setting.split(',').map(Number);
   if(![spacing,dt].every(n=>Number.isFinite(n)&&n>0))throw Error('Invalid spacing or timestep');
   let previous;
   const files=[];
   for(const [name,parts] of Object.entries(states)){
     report.phase='storm '+name+' '+setting;write();
     const g=bankWaterGrid(parts,spacing,Object.values(states).flat()),C=g.columns.length;
     const cells=Object.fromEntries(['height','fallen','soil'].map(k=>[k,Array(C).fill(0)]));
     const catchment=Array(C).fill(0),soilStock=Array(C).fill(0);
     for(const [i,ids] of g.columns.entries()){
       if(!ids.length){cells.height[i]=null;continue;}
       for(const j of ids){
         const n=g.nodes[j];
         if(n.sky){catchment[i]+=n.area;cells.height[i]+=n.height*n.area;}
         if(n.kind==='fallen')cells.fallen[i]=1;
         if(n.loose>0){cells.soil[i]=1;soilStock[i]+=n.area*n.loose;}
       }
       cells.height[i]/=catchment[i];
     }
     if(previous){assert.deepEqual(catchment,previous.catchment);assert.deepEqual(soilStock,previous.soilStock);}
     previous={catchment,soilStock};
     const raw={name,spacing,forcing,recipe:saved.config,nx:g.nx,nz:g.nz,x0:g.x0,z0:g.z0,cells,nodes:g.nodes,edges:g.edges,
                referenceHash:report.referenceHash,sources:report.sources,released:saved[name].released};
     const inputFile=path.join(output,name+'-'+spacing+'-geometry.json.gz');
     fs.writeFileSync(inputFile,gzipSync(JSON.stringify(raw)));files.push(inputFile);
   }
   report.phase='routing '+setting;write();
   const dest=path.join(output,'storm-'+spacing+'-'+dt);
   execFileSync(process.env.PYTHON || 'python3',[path.join(root,'tools/hill-bank-routing.py'),dest,String(dt),...files],{stdio:'inherit'});
   const result=JSON.parse(fs.readFileSync(path.join(dest,'summary.json')));
   assert.equal(result.phase,'complete');
   assert.deepEqual(result.results.map(r=>r.name),Object.keys(states));
   for(const item of result.results)report.results.push({...item,file:path.join(path.basename(dest),item.file)});
   write();
 }
 report.phase='complete';write();
}catch(err){report.error=String(err.stack);write();throw err;}
