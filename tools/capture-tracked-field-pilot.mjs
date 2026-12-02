// Greenroom capture. All replays live under the caller's chosen directory.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {pilot,originalFieldRevision,chartAddress,trainLocal} from '../experiments/coating-field/tracked-fit.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),[revision,outArg,failureArg]=process.argv.slice(2);
if(!outArg)throw Error('Expected capture revision, fresh output directory and optional separate setup failure path');
const out=path.resolve(outArg),failurePath=path.resolve(failureArg??out+'-failure.json');
try{
  await fs.mkdir(path.dirname(out),{recursive:true});await fs.mkdir(out);
}catch(error){
  await fs.mkdir(path.dirname(failurePath),{recursive:true});
  await fs.writeFile(failurePath,JSON.stringify({phase:'setup',output:out,revision,root,job:process.env.GREENROOM_JOB_ID??null,error:String(error)},null,2),{flag:'wx'});
  throw error;
}
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const report={...pilot,phase:'admission',captureRevision:revision,root,job:process.env.GREENROOM_JOB_ID??null,
  raw:{},model:{},physicalTiles:9,geometry:{},ownership:{},route:null};
const save=async()=>{const name=path.join(out,'capture.json');await fs.writeFile(name+'.part',JSON.stringify(report,null,2));await fs.rename(name+'.part',name);};
async function block(id,values){
  if(!values.length||!values.every(Number.isFinite))throw Error('Missing or non-finite values in '+id);
  const bytes=Buffer.from(values.buffer,values.byteOffset,values.byteLength),file=id+'.f32';
  await fs.writeFile(path.join(out,file),bytes);return {file,words:values.length,sha256:digest(bytes)};
}
const key=degrees=>{const a=degrees*Math.PI/180;return {type:'directional',position:[Math.sin(a),Math.cos(a),pilot.keyZ],color:pilot.keyColor};};
function sites(n,pitch,offset,angle){
  const a=angle*Math.PI/180,dir=[Math.sin(a),-Math.cos(a),0],height=1.2;
  return Array.from({length:n*n},(_,i)=>{
    const x=(i%n+.5+offset[0]-n*.5)*pitch,z=(Math.floor(i/n)+.5+offset[1]-n*.5)*pitch;
    return {origin:[x-height*Math.tan(a),height,z],direction:dir};
  });
}
try{
  await save();assert.match(revision,/^[a-f0-9]{40}$/);assert.ok(report.job,'Greenroom worker required');
  assert.equal(git('merge-base',originalFieldRevision,revision),originalFieldRevision);
  report.fieldBlobs={};
  for(const f of ['experiments/coating-field/source.mjs','experiments/coating-peel/source.mjs']){
    const actual=git('rev-parse',revision+':'+f);
    assert.equal(actual,git('rev-parse',pilot.fieldRevision+':'+f),'Capture must use the corrected physical field');
    report.fieldBlobs[f]=actual;
  }
  const dependencies=['experiments/coating-field/source.mjs','experiments/coating-peel/source.mjs','surface-teacher.mjs','surface-teacher-wgsl.mjs','scene-light-visibility.mjs','experiments/coating-field/tracked-fit.mjs','tools/capture-tracked-field-pilot.mjs','tools/shader-herder.mjs'];
  const verify=async()=>{
    for(const f of dependencies){
      const disk=await fs.readFile(path.join(root,f)),pinned=execFileSync('git',['show',revision+':'+f],{cwd:root});
      assert.equal(digest(disk),digest(pinned),'Pinned dependency changed: '+f);
    }
  };
  await verify();
  const [{createCoatingField},{SurfaceTeacher},{withKaminosGpu}]=await Promise.all([
    import('../experiments/coating-field/source.mjs'),import('../surface-teacher.mjs'),import('./shader-herder.mjs')]);
  const pitch=2/pilot.resolution;
  await withKaminosGpu(async({device,adapterInfo})=>{
    assert.equal(adapterInfo.isFallbackAdapter,false);report.adapter=adapterInfo;report.route='hardware';
    for(const [ci,cycle] of pilot.loads.entries()){
      report.phase='geometry';report.active={cycle};await save();
      const source=createCoatingField({cycle,repeat:true});
      assert.equal(source.period,2);assert.equal(source.mechanics.physicalTiles,9);assert.equal(source.config.cycle,cycle);
      const engine=new SurfaceTeacher(device,{...source,bounces:pilot.bounces,environment:pilot.environment});
      assert.equal(engine.state().route,'explicit-surface-webgpu-path-teacher-v1');
      const manifest=source.triangles.map(t=>t.identity);
      await fs.writeFile(path.join(out,'triangles-'+ci+'.json'),JSON.stringify(manifest));
      report.geometry[cycle]={triangles:manifest.length,source:source.schema,period:source.period,flakes:source.mechanics.flakes};
      const tracked=[],screen=[];
      try{
        for(const role of ['train','test']){
          if(role==='train'&&!pilot.trainLoads.includes(cycle))continue;
          const training=role==='train',views=training?pilot.trainViews:pilot.testViews,keys=training?pilot.trainKeys:pilot.testKeys,n=training?pilot.resolution:pilot.resolution*1.5;
          for(const [vi,view] of views.entries()){
            const id=role+'-load'+ci+'-view'+view,geometry=new Float32Array(n*n*4*8),images=keys.map(()=>new Float32Array(n*n*4*3));
            const plane=training?new Float32Array(geometry.length):null;
            const owners={},tiles={};
            for(const [fi,offset] of pilot.footprints.entries()){
              report.phase='rays';report.active={role,cycle,view,offset};await save();
              const rays=sites(n,pitch,offset,view),hits=await engine.firstHits(rays);
              for(const [i,h] of hits.entries()){
                const row=(fi*n*n+i)*8,addr=chartAddress(h);geometry.set([...addr,h.triangleIndex,...h.barycentric.slice(1),h.distance],row);
                owners[h.surface]=(owners[h.surface]??0)+1;const tile=h.identity.split('/')[0];tiles[tile]=(tiles[tile]??0)+1;
                if(training)plane.set([0,(i%n+.5+offset[0]-n*.5)*pitch,0,(Math.floor(i/n)+.5+offset[1]-n*.5)*pitch],row);
              }
              for(const [ki,angle] of keys.entries()){
                engine.setLights([key(angle)]);
                for(let s=0;s<pilot.paths;s++){
                  const seed=(training?11000:510000)+ci*31000+vi*6500+fi*1600+ki*160+s;
                  const values=await engine.evaluate(rays,{sample:seed}),rgb=images[ki];
                  for(let i=0;i<values.length;i++)for(let c=0;c<3;c++)rgb[(fi*n*n+i)*3+c]+=values[i][c]/pilot.paths;
                }
              }
            }
            if(!owners.paint||!owners.oxide||(!training&&Object.keys(tiles).length<4))throw Error('Field capture lost enamel, oxide or neighboring physical tiles');
            const g=await block(id+'-address',geometry),labels=[];
            for(let ki=0;ki<keys.length;ki++){
              if(!images[ki].some(v=>v>.025))throw Error('Blank teacher label');
              labels.push(await block(id+'-rgb'+keys[ki],images[ki]));
            }
            report.raw[id]={role,cycle,view,n,keys,geometry:g,labels};report.ownership[id]={owners,tiles};await save();
            if(training){tracked.push({view,geometry,labels:images});screen.push({view,geometry:plane,labels:images});}
          }
          if(training){
            report.phase='training';await save();
            for(const [name,examples] of [['tracked',tracked],['screen',screen]]){
              const m=trainLocal(examples);report.model[name+'-'+cycle]=await block('model-'+name+'-'+cycle,m.rows);
            }
            tracked.length=0;screen.length=0;
          }
        }
      }finally{engine.dispose();}
    }
  },{onEvidence:async e=>{report.effective=e;}});
  assert.equal(report.effective?.route,'hardware');await verify();report.phase='complete';delete report.active;await save();
}catch(error){report.error=String(error.stack??error);await save();process.exitCode=1;console.error(report.error);}
