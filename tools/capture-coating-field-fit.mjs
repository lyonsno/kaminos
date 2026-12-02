// Greenroom: revision, fresh evidence directory, product asset directory, optionally --report NEW_EXTERNAL_FILE.
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {trainAngles,heldAngles,cycles,fitAngular,compareCrop,checkedStudy} from '../experiments/coating-field/fit.mjs';

const args=process.argv.slice(2);
const reportIndex=args.indexOf('--report');
const reportArg=reportIndex===-1?null:args.splice(reportIndex,2)[1];
const [revision,evidenceArg,assetsArg]=args;
const root=fileURLToPath(new URL('../',import.meta.url));
const evidence=evidenceArg?path.resolve(evidenceArg):null, assets=assetsArg?path.resolve(assetsArg):null;
const report=reportArg?path.resolve(reportArg):null;
let ownsEvidence=false,ownsReport=false;
const n=96;
const study={schema:'kaminos.coating-field-fit.v1',resolution:n,period:2,world:[-2,2,-2,2],
  sourceRevision:revision,repeat:true,cycles,trainCycles:[0,1],heldAngles,trainAngles,samples:16,bounces:4,
  environment:.18,keyColor:[2,1.96,1.88],keyZ:.34,view:[0,-1,0],blocks:{},
  fit:'Per central-tile overhead RGB site: least squares intercept, sin(angle), cos(angle) at each fitted cycle; linear interpolation across this prescribed loading path.'};
const receipt={runId:randomUUID(),requestedRevision:revision,root,evidence,assets,report,phase:'report-destination',outcome:'running',effectiveRoute:null,raw:{},geometry:{},scores:[]};
async function atomic(file,bytes){
  const tmp=file+'.'+process.pid+'.part';await fs.writeFile(tmp,bytes);await fs.rename(tmp,file);
}
const save=()=>atomic(path.join(evidence,'capture.json'),JSON.stringify(receipt,null,2));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
function sourceCheck(){
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const source={revision:git('rev-parse','HEAD'),status:git('status','--porcelain')};
  receipt.source=source;assert.match(revision??'',/^[0-9a-f]{40}$/);assert.equal(source.revision,revision);
  assert.equal(source.status,'','Capture requires committed, clean source');return source;
}
function key(angle){const r=angle*Math.PI/180;return {type:'directional',position:[Math.sin(r),Math.cos(r),study.keyZ],color:study.keyColor};}
function overhead(x,z,height){return {origin:[x,height,z],direction:study.view};}
function grid(width,height,halfExtent){
  return Array.from({length:width*width},(_,i)=>overhead((i%width+.5)*2*halfExtent/width-halfExtent,
    (Math.floor(i/width)+.5)*2*halfExtent/width-halfExtent,height));
}
async function frame(engine,angle,width,halfExtent,height,seed){
  engine.setLights([key(angle)]);
  const rays=grid(width,height,halfExtent),pitch=2*halfExtent/width, rgb=new Float32Array(rays.length*3);
  for(let sample=0;sample<study.samples;sample++){
    // Four-by-four stratified averages in the same physical footprint for training and reference.
    const ox=((sample%4+.5)/4-.5)*pitch,oz=((Math.floor(sample/4)+.5)/4-.5)*pitch;
    for(let i=0;i<rays.length;i++){
      rays[i].origin[0]=(i%width+.5)*pitch-halfExtent+ox;
      rays[i].origin[2]=(Math.floor(i/width)+.5)*pitch-halfExtent+oz;
    }
    const values=await engine.evaluate(rays,{sample:seed+sample});
    assert.equal(values.length,rays.length);
    for(let j=0;j<values.length;j++)for(let c=0;c<3;c++)rgb[3*j+c]+=values[j][c]/study.samples;
  }
  assert.ok(rgb.every(Number.isFinite)&&rgb.some(v=>v>0),'Capture must contain finite nonblank radiance');
  return rgb;
}
async function raw(name,values,metadata){
  const bytes=Buffer.from(values.buffer,values.byteOffset,values.byteLength);
  const sha256=digest(bytes),file=name+'-'+sha256.slice(0,16)+'.f32';
  await atomic(path.join(evidence,file),bytes);receipt.raw[name]={file,sha256,...metadata};await save();
  return {file,sha256};
}
function mse(a,b){let sum=0;for(let i=0;i<a.length;i++)sum+=(a[i]-b[i])**2;return sum/a.length;}
try {
  if(report){
    if(evidence&&(report===evidence||report.startsWith(evidence+path.sep)))throw Error('--report must be outside the evidence directory');
    await fs.mkdir(path.dirname(report),{recursive:true});
    await fs.writeFile(report,JSON.stringify(receipt,null,2),{flag:'wx'});ownsReport=true;
  }
  receipt.phase='arguments';
  if(args.length!==3||!evidence||!assets||!revision||reportIndex!==-1&&!reportArg)throw Error('Expected revision, fresh evidence directory, product asset directory, and optional --report FILE');
  receipt.phase='claim-evidence';
  await fs.mkdir(path.dirname(evidence),{recursive:true});await fs.mkdir(evidence);ownsEvidence=true;
  receipt.phase='source';await save();sourceCheck();
  const {createCoatingField}=await import('../experiments/coating-field/source.mjs');
  const {SurfaceTeacher}=await import('../surface-teacher.mjs');
  const {withKaminosGpu}=await import('./shader-herder.mjs');
  receipt.phase='hardware-admission';await save();
  const fits=[], teacher=[];
  await withKaminosGpu(async({device,adapterInfo})=>{
    assert.equal(adapterInfo.isFallbackAdapter,false);receipt.adapter=adapterInfo;
    for(const cycle of cycles){
      receipt.phase='geometry';receipt.active={cycle};await save();
      const s=createCoatingField({cycle,repeat:true});
      assert.equal(s.schema,'kaminos.periodic-coating-field.v1');assert.equal(s.mechanics.physicalTiles,9);
      assert.equal(s.period,2);assert.equal(s.config.cycle,cycle);assert.equal(s.config.repeat,true);
      const height=2+s.triangles.reduce((h,t)=>Math.max(h,t.a[1],t.b[1],t.c[1]),0);
      const engine=new SurfaceTeacher(device,{...s,lights:[key(0)],environment:study.environment,bounces:study.bounces});
      try{
        const hits=await engine.firstHits([-1.5,-.5,.5,1.5].flatMap(z=>[-1.5,-.5,.5,1.5].map(x=>overhead(x,z,height))));
        assert.ok(hits.every(h=>h&&h.identity),'Physical neighbor probes must reach the authored sheet or bed');
        receipt.geometry[cycle]={schema:s.schema,triangles:s.triangles.length,physicalTiles:s.mechanics.physicalTiles,
          referenceHeight:height,probeFirstHits:hits.map(h=>h.identity)};
        const capture=async(role,angle,width,half,seed)=>{
          receipt.phase='tracing';receipt.active={cycle,role,angle,seed,width};await save();
          const rgb=await frame(engine,angle,width,half,height,seed);
          const name=[role,cycle,angle].join('-'), entry=await raw(name,rgb,{role,cycle,angle,seed,width});
          if(role==='teacher')study.blocks[name]=entry;
          return rgb;
        };
        if(cycle===0||cycle===1){
          const labels=[];
          for(const [i,angle] of trainAngles.entries())labels.push(await capture('train',angle,n,1,11000+cycle*1000+i*100));
          const coefficients=fitAngular(labels);fits.push(coefficients);
          study.blocks['fit-'+cycle]=await raw('fit-'+cycle,coefficients,{cycle,role:'fit',trainingAngles:trainAngles});
        }
        const refs=[];teacher.push(refs);
        for(const [i,angle] of heldAngles.entries())refs.push(await capture('teacher',angle,2*n,2,33000+cycle*2000+i*100));
        if(cycle===1){const replica=await capture('replicate',-45,2*n,2,71000);receipt.replicateMSE=mse(replica,refs[0]);}
      }finally{engine.dispose();}
    }
  },{onEvidence:async e=>{receipt.effectiveRoute=e;await save();}});
  assert.equal(receipt.effectiveRoute?.route,'hardware');study.route='hardware';checkedStudy(study);
  receipt.phase='scoring';await save();
  for(const cycle of cycles)for(const angle of heldAngles){
    const pair=compareCrop({manifest:study,fits,teacher},{cycle,angle,shiftX:.5,shiftZ:.25});
    receipt.scores.push({cycle,angle,shiftX:.5,shiftZ:.25,size:pair.size,mse:mse(pair.fit,pair.teacher)});
  }
  sourceCheck();receipt.phase='publishing';await save();await fs.mkdir(assets,{recursive:true});
  for(const {file} of Object.values(study.blocks))await fs.copyFile(path.join(evidence,file),path.join(assets,file));
  study.scores=receipt.scores;study.replicateMSE=receipt.replicateMSE;
  const manifest=JSON.stringify(study,null,2);
  await atomic(path.join(evidence,'manifest.json'),manifest);await atomic(path.join(assets,'manifest.json'),manifest);
  receipt.phase='complete';receipt.outcome='passed';receipt.manifestSHA256=digest(manifest);await save();
  if(ownsReport)await atomic(report,JSON.stringify(receipt,null,2));
}catch(error){
  process.exitCode=1;receipt.outcome='failed';receipt.error=String(error.stack??error);
  const failedReports=[];
  if(ownsEvidence)try{await save();}catch(problem){failedReports.push(String(problem));}
  if(ownsReport)try{await atomic(report,JSON.stringify(receipt,null,2));}catch(problem){failedReports.push(String(problem));}
  if(!ownsEvidence&&!ownsReport||failedReports.length){
    // Legacy invocations also need a durable result when their output cannot be claimed.
    const failureDir=path.join(homedir(),'.local','state','kaminos','capture-failures');
    const fallback=path.join(failureDir,receipt.runId+'.json');
    await fs.mkdir(failureDir,{recursive:true});
    await fs.writeFile(fallback,JSON.stringify({...receipt,failedReports},null,2),{flag:'wx'});
    console.error('Setup failure receipt:',fallback);
  }
  console.error(receipt.error);
}
