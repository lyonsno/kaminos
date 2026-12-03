// Capture the additional two-dimensional directions on the exact baseline teacher.
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {training,held,rayAt} from '../experiments/coating-field/angular-sampling.mjs';
import {pilot,admitPilot,chartAddress} from '../experiments/coating-field/tracked-fit.mjs';
const [oldDir,out]=process.argv.slice(2),root=fileURLToPath(new URL('../',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
await fs.mkdir(out,{recursive:true});
const receipt={schema:'kaminos.angular-enamel-capture.v1',phase:'admission',job:process.env.GREENROOM_JOB_ID,frames:[],training,held};
const file=path.join(out,'angular-capture.json');
await fs.writeFile(file,JSON.stringify(receipt),{flag:'wx'});
async function save(){await fs.writeFile(file+'.part',JSON.stringify(receipt,null,2));await fs.rename(file+'.part',file);}
async function writeBlock(name,array){
  if(!array.every(Number.isFinite))throw Error('Nonfinite '+name);
  const b=Buffer.from(array.buffer),file=name+'.f32';await fs.writeFile(path.join(out,file),b);
  return {file,words:array.length,sha256:sha(b)};
}
try{
  assert.ok(receipt.job,'Requires a Greenroom allocation');
  const source=admitPilot(JSON.parse(await fs.readFile(path.join(oldDir,'capture.json'))));
  assert.equal(source.fieldRevision,pilot.fieldRevision);receipt.revision=git('rev-parse','HEAD');
  // The live source added an optional peak-load control after the baseline capture.
  // Verify its complete default material and single-tile geometry at each fitted load.
  for(const name of ['experiments/coating-field/source.mjs','experiments/coating-peel/source.mjs']){
    const dest=path.join(out,'baseline-source',name);
    await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,git('show',source.captureRevision+':'+name));
  }
  const original=await import(pathToFileURL(path.join(out,'baseline-source/experiments/coating-field/source.mjs')));
  for(const name of ['surface-teacher-wgsl.mjs','surface-teacher.mjs']){
    assert.equal(git('rev-parse',source.captureRevision+':'+name),git('hash-object',name),'Physical teacher differs: '+name);
  }
  receipt.baselineRevision=source.captureRevision;receipt.baselineCapture=path.resolve(oldDir);
  receipt.protocol={chartResolution:pilot.chartResolution,resolution:pilot.resolution,keys:pilot.trainKeys,loads:pilot.trainLoads,bounces:pilot.bounces,environment:pilot.environment,footprints:pilot.footprints,paths:pilot.paths,heldPaths:8};
  const [{createCoatingField},{SurfaceTeacher},{withKaminosGpu}]=await Promise.all([import('../experiments/coating-field/source.mjs'),import('../surface-teacher.mjs'),import('./shader-herder.mjs')]);
  await withKaminosGpu(async({device,adapterInfo})=>{
    assert.equal(adapterInfo.isFallbackAdapter,false);receipt.adapter=adapterInfo;
    for(const load of pilot.trainLoads){
      const tileDigest=fn=>{
        const f=fn({cycle:load,repeat:false}),h=createHash('sha256');h.update(JSON.stringify(f.materials));
        for(const t of f.triangles)h.update(JSON.stringify(t));return h.digest('hex');
      };
      const tile=tileDigest(createCoatingField);assert.equal(tile,tileDigest(original.createCoatingField));
      (receipt.tileDigests??={})[load]=tile;
      const field=createCoatingField({cycle:load,repeat:true});
      assert.equal(field.mechanics.physicalTiles,9);
      const engine=new SurfaceTeacher(device,{...field,bounces:pilot.bounces,environment:pilot.environment});
      try{
        assert.equal(engine.state().route,'explicit-surface-webgpu-path-teacher-v1');
        for(const [vi,d] of [...training,...held].entries()){
          const train=vi<training.length,role=train?'train':'held',n=pilot.resolution;
          const id=role+'-'+load+'-'+d.id,frame={id,load,role,direction:d.direction};
          receipt.phase='capture';receipt.active=id;await save();
          if(d.legacyTilt!==undefined){
            const f=source.raw['train-load'+pilot.loads.indexOf(load)+'-view'+d.legacyTilt];
            assert.equal(f.view,d.legacyTilt);assert.equal(f.role,'train');assert.equal(f.cycle,load);
            assert.deepEqual(f.keys,pilot.trainKeys);
            receipt.frames.push({...frame,reused:true,geometry:f.geometry,labels:f.labels});continue;
          }
          const offsets=train?pilot.footprints:[[0,0]],paths=train?pilot.paths:8;
          const geometry=new Float32Array(n*n*offsets.length*8),labels=pilot.trainKeys.map(()=>new Float32Array(n*n*offsets.length*3));
          for(const [fi,[ox,oz]] of offsets.entries()){
            const rays=Array.from({length:n*n},(_,i)=>rayAt((i%n+.5+ox-n/2)*2/n,(Math.floor(i/n)+.5+oz-n/2)*2/n,d.direction));
            const hits=await engine.firstHits(rays);
            for(const [i,h] of hits.entries())geometry.set([...chartAddress(h),h.triangleIndex,...h.barycentric.slice(1),h.distance],(fi*n*n+i)*8);
            for(const [ki,key] of pilot.trainKeys.entries()){
              const a=key*Math.PI/180;
              engine.setLights([{type:'directional',position:[Math.sin(a),Math.cos(a),pilot.keyZ],color:pilot.keyColor}]);
              for(let p=0;p<paths;p++){
                const values=await engine.evaluate(rays,{sample:1500000+load*300000+vi*4000+fi*400+ki*32+p});
                for(let i=0;i<values.length;i++)for(let c=0;c<3;c++)labels[ki][3*(fi*n*n+i)+c]+=values[i][c]/paths;
              }
            }
          }
          assert.ok(labels.every(a=>a.some(v=>v>.025)),'Blank teacher label');
          receipt.frames.push({...frame,geometry:await writeBlock(id+'-hits',geometry),labels:await Promise.all(labels.map((a,i)=>writeBlock(id+'-key'+i,a)))});
        }
      }finally{engine.dispose();}
    }
  },{onEvidence:e=>{receipt.effective=e;}});
  assert.equal(receipt.effective.route,'hardware');receipt.phase='complete';delete receipt.active;
}catch(e){receipt.error=String(e.stack??e);process.exitCode=1;}
await save();
