import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {buildTriangleVisibility} from '../scene-light-visibility.mjs';
import {createCoatingField} from '../experiments/coating-field/source.mjs';
import {createCoatingPeel} from '../experiments/coating-peel/source.mjs';
import {fitHorizon,predictVisibility,crossingBrackets} from '../experiments/coating-peel/grain-horizon.mjs';

const args=process.argv.slice(2);
const reportIndex=args.indexOf('--report');
const suppliedReport=reportIndex<0?null:args.splice(reportIndex,2)[1];
const [revision,evidencePath,destination]=args;
const root=fileURLToPath(new URL('../',import.meta.url));
const out=evidencePath?path.resolve(evidencePath):null;
const runId=randomUUID();
const fallback=path.join(homedir(),'.local','state','kaminos','capture-failures',runId+'.json');
const external=suppliedReport?path.resolve(suppliedReport):null;
let ownsEvidence=false, ownsReport=false;
const json=async (filename,data)=>{
  await fs.mkdir(path.dirname(filename),{recursive:true});
  const temp=filename+'.'+process.pid+'.part';
  await fs.writeFile(temp,JSON.stringify(data));await fs.rename(temp,filename);
};
const receipt={runId,phase:'report-destination',outcome:'running',revision,root,evidence:out,files:[]};
const save=()=>json(path.join(out,'capture.json'),receipt);
const sources={
  field:{triangle:'bed/3/8/33/0',bary:[.1267982892573133,.28492305352283964,.5882786572198471],period:2,source:createCoatingField},
  original:{triangle:'oxide/70/30/1',bary:[.3360709846019745,.6274808645248413,.036448150873184204],period:0,source:createCoatingPeel}
};
function checkSource(){
  receipt.actualRevision=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
  assert.equal(revision,receipt.actualRevision,'Pinned product commit');
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim(),'','Clean product checkout');
}
function sample(source,peak,release,angles) {
  // One canonical BVH is instanced over the same nine world transforms as the cockpit.
  const scene=source.source({peakLoad:peak,cycle:1+release,repeat:false});
  const localId=(source.period?'0,0/':'')+source.triangle;
  const tri=scene.triangles.find(t=>t.identity===localId);
  assert.equal(tri?.surface,'oxide');
  const point=tri.a.map((_,i)=>tri.a[i]*source.bary[0]+tri.b[i]*source.bary[1]+tri.c[i]*source.bary[2]);
  const normal=tri.finish.reduce((v,c,k)=>v.map((x,i)=>x+c.normal[i]*source.bary[k]),[0,0,0]);
  const ab=tri.a.map((v,i)=>tri.b[i]-v),ac=tri.a.map((v,i)=>tri.c[i]-v);
  const n=[ab[1]*ac[2]-ab[2]*ac[1],ab[2]*ac[0]-ab[0]*ac[2],ab[0]*ac[1]-ab[1]*ac[0]];
  const length=Math.hypot(...n);assert.ok(n[1]>0);
  const origin=point.map((v,i)=>v+.0001*n[i]/length);
  const bvh=buildTriangleVisibility(scene.triangles),copies=source.period?[-1,0,1]:[0];
  const records=angles.map(degrees=>{
    const a=degrees*Math.PI/180,ray=[Math.sin(a),Math.cos(a),.34];
    const front=n.reduce((v,x,i)=>v+x*ray[i],0)>0 && normal.reduce((v,x,i)=>v+x*ray[i],0)>0;
    let closest=null;
    for(const tx of copies)for(const tz of copies){
      const dx=tx*source.period,dz=tz*source.period,h=bvh.trace([origin[0]-dx,origin[1],origin[2]-dz],ray);
      if(h && (!closest || h.distance<closest.distance)){
        const t=scene.triangles[h.triangleIndex];
        const rest=t.rest[0].map((_,i)=>t.rest.reduce((v,p,k)=>v+p[i]*h.barycentric[k],0)+(i===0?dx:i===2?dz:0));
        closest={distance:h.distance,owner:source.period?tx+','+tz+'/'+h.identity.slice(4):h.identity,rest};
      }
    }
    return {degrees,front,blocker:closest,visible:front&&!closest};
  });
  return {peak,release,point,origin,angle:angles,visible:records.map(r=>r.visible),records};
}
const trainPeaks=[.8,.9,1],heldPeak=.95;
const trainAngles=Array.from({length:17},(_,i)=>-80+10*i);
const testAngles=Array.from({length:33},(_,i)=>-80+5*i);
const report={schema:'kaminos.tracked-grain-release.v1',revision,route:'production CPU triangle BVH; direct point visibility',
  trainPeaks,heldPeak,trainAngles,testAngles,specimens:{}};
try{
  if(external){
    if(out&&(external===out||external.startsWith(out+path.sep)))throw Error('--report must be outside the evidence directory');
    await fs.mkdir(path.dirname(external),{recursive:true});
    await fs.writeFile(external,JSON.stringify(receipt),{flag:'wx'});ownsReport=true;
  }
  receipt.phase='arguments';
  if(args.length!==3||!out||!destination||reportIndex>=0&&!suppliedReport)throw Error('Expected revision, fresh evidence directory, study destination, and optional --report FILE');
  receipt.phase='claim-evidence';
  await fs.mkdir(path.dirname(out),{recursive:true});await fs.mkdir(out);ownsEvidence=true;
  receipt.phase='source';await save();checkSource();assert.ok(!trainPeaks.includes(heldPeak));
  for(const [id,source] of Object.entries(sources)){
    const train=[],held=[];
    for(const peak of [...trainPeaks,heldPeak]){
      const training=peak!==heldPeak,steps=training?10:40,frames=[];
      receipt.phase='tracing direct visibility';receipt.active={id,peak,training};await save();
      for(let index=0;index<=steps;index++){
        const f=sample(source,peak,index/steps,training?trainAngles:testAngles);
        if(frames.length)assert.deepEqual(frames[0].point,f.point,'Oxide material address moved');
        frames.push(f);
      }
      const filename=id+'-'+peak+'.json';
      await json(path.join(out,filename),frames);
      receipt.files.push(filename);(training?train:held).push(...frames);
    }
    const model=fitHorizon(train);assert.deepEqual(model.peaks,trainPeaks);
    const states=held.map(row=>({release:row.release,visible:row.visible,nearbyCaster:row.records.map(r=>r.blocker?.owner??null)}));
    const scores=testAngles.map((angle,i)=>{
      const truth=held.map(r=>r.visible[i]),prediction=held.map(r=>predictVisibility(model,heldPeak,r.release,angle));
      return {angle,agreement:prediction.filter((v,j)=>v===truth[j]).length/truth.length,
        teacher:crossingBrackets(held,truth),fitted:crossingBrackets(held,prediction)};
    });
    report.specimens[id]={receiver:source.triangle,barycentric:source.bary,point:held[0].point,model,states,scores};
  }
  checkSource();await json(path.join(out,'study.json'),report);await json(path.resolve(destination),report);
  receipt.phase='complete';receipt.outcome='passed';delete receipt.active;await save();
  if(ownsReport)await json(external,receipt);
}catch(error){
  receipt.outcome='failed';receipt.error=String(error.stack??error);
  const destinations=[...(ownsReport?[external]:[]),...(ownsEvidence?[path.join(out,'capture.json')]:[])];
  const results=await Promise.allSettled(destinations.map(file=>json(file,receipt)));
  if(!results.length||results.some(item=>item.status==='rejected')){
    await json(fallback,receipt);console.error('Failure receipt:',fallback);
  }
  console.error(receipt.error);process.exitCode=1;
}
