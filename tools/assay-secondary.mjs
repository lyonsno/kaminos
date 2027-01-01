// Usage: node tools/assay-secondary.mjs OUTPUT_DIR KILN.glb CHAIR.glb
// A second invocation with a source run also relights model addresses.
import fs from 'node:fs';
import path from 'node:path';

const [directory,kiln,chair,trained]=process.argv.slice(2);
fs.mkdirSync(directory);
const report={phase:'dependencies',kind:trained?'relight':'capture',scenes:{},trained};
const file=f=>path.join(directory,f);
const json=(f,data)=>fs.writeFileSync(file(f),JSON.stringify(data,null,2));
const stage=phase=>{report.phase=phase;json('report.json',report);};
const write=(f,v)=>fs.writeFileSync(file(f),v);
const read=f=>{
  const b=fs.readFileSync(f);
  if(b.length%4)throw Error('Incomplete f32 data');
  return new Float32Array(b.buffer,b.byteOffset,b.length/4);
};
const poses={start:[.78,1],release:[1.01,.78],after:[1.22,1]};
const meshFiles={kiln,chair};
let previous,held;
stage('dependencies');
try{
  const {Color}=await import('three');
  const {withKaminosGpu}=await import('./shader-herder.mjs');
  const {SurfaceTeacher}=await import('../src/surface-teacher.mjs');
  const {assetRays,imported,probe,sha,verify,verifyAddresses,checkControl}=await import('./secondary-address.mjs');
  const {peelHistory}=await import('../experiments/coating-peel/source.mjs');
  const {cure,deposit,scoreSegment}=await import('../experiments/coating-peel/spray-cure.mjs');
  const {materials,stripLights}=await import('../experiments/coating-peel/spray-display.mjs');
  const {referenceSource}=await import('../experiments/coating-peel/spray-reference.mjs');
  const {rays,registered}=await import('../experiments/coating-peel/strip-return.mjs');
  stage('inputs');
  const blue=materials.map((m,i)=>({...m,color:new Color([0xbcc5c9,0xd7ad71,0x173a81][i]).toArray()}));
  held=JSON.parse(fs.readFileSync(new URL('../experiments/coating-peel/held-spray-fit.json',import.meta.url)));
  if(!await registered(held))throw Error('Expected the registered four-stroke loop');
  if(!kiln||!chair||sha(fs.readFileSync(kiln))===sha(fs.readFileSync(chair)))throw Error('Pass two distinct UV assets');
  const film=cure(deposit(held.seed),'long');
  for(const s of held.strokes)s.points.forEach((p,i)=>scoreSegment(film,s.points[Math.max(i-1,0)],p,s.depth));
  report.loop=held.loopSHA;
  if(trained){
    previous=JSON.parse(fs.readFileSync(path.join(trained,'report.json')));
    if(previous.kind!=='fit'||previous.phase!=='complete'||previous.loop!==report.loop||previous.adapter?.authority!=='hardware-execution')
      throw Error('Missing hardware source');
  }
  stage('adapter');
  await withKaminosGpu(async({device})=>{
    for(const name of ['kiln','chair',...Object.keys(poses)]){
      stage(name+' geometry');
      const pose=poses[name];
      const scene=pose?referenceSource(film,{long:true},blue,peelHistory(...pose)):await imported(meshFiles[name],blue[2]);
      const angles=pose?[27,33,39,42,48]:[27,39,48];
      const samples=pose?128:32;
      const queries=pose?rays():assetRays(32);
      const t=new SurfaceTeacher(device,{...scene,lights:stripLights(18,39),environment:.15,bounces:4});
      try{
        const count=queries.length, size=count*samples;
        const info=report.scenes[name]={count,samples,angles,azimuth:18,pose,asset:scene.meta,triangles:scene.triangles.length,checks:{},outputs:{}};
        const rows=new Float32Array(scene.triangles.length*17);
        scene.triangles.forEach((tri,i)=>{
          const uv=tri.finish.map(c=>c.uv);
          rows.set([tri.chart??0,tri.materialIndex,...uv.flat(),...tri.a,...tri.b,...tri.c],i*17);
        });
        const indices=new Uint32Array(t.packedIndices);
        info.geometry=sha(rows);info.order=sha(indices);info.rays=sha(JSON.stringify(queries));
        const base=name+'-';
        stage(name+' paths');
        const paths=await probe(t,queries,samples);
        info.paths=sha(paths);
        if(!paths.every(Number.isFinite))throw Error('Nonfinite path');
        const measured=trained?paths.slice():null;
        const storeLight=(key,data)=>{
          const filename=base+key+'.f32';
          write(filename,data);
          info.outputs[filename]=sha(data);
        };
        let frozen;
        if(trained){
          const old=previous.scenes[name];
          info.receiverDigest=sha(JSON.stringify(await t.firstHits(queries),null,2));
          if(info.receiverDigest!==old.receiverDigest)throw Error('Changed receiver sequence');
          for(const field of ['geometry','order','paths','rays','count','samples'])
            if(info[field]!==old[field])throw Error(name+' changed '+field);
          function apply(target,tag,digest){
            const replacement=read(path.join(trained,base+tag+'.f32'));
            verifyAddresses(replacement,digest,paths,indices.length);
            for(let j=0;j<size;j++){
              target[j*12+3]=replacement[3*j];target[j*12+7]=replacement[3*j+1];target[j*12+11]=replacement[3*j+2];
            }
          }
          if(name==='after'){
            frozen=paths.slice();
            apply(frozen,'frozen',old.lookup.frozenDigest);
            info.frozen=old.lookup.frozenDigest;
          }
          apply(paths,'predicted',old.predicted);
          info.predicted=old.predicted;
        }else{
          write(base+'tri.f32',rows);write(base+'index.u32',indices);
          write(base+'paths.f32',paths);
          json(base+'rays.json',queries);
          const receivers=await t.firstHits(queries);
          info.receivers=receivers.filter(Boolean).length;
          if(pose&&receivers.some(h=>h?.materialIndex!==2))throw Error('Registered receiver lost');
          if(!info.receivers)throw Error('Empty primary query');
          json(base+'receivers.json',receivers);
          info.receiverDigest=sha(fs.readFileSync(file(base+'receivers.json')));
        }
        for(const elevation of angles){
          stage(name+' '+elevation);
          t.setLights(stripLights(18,elevation));
          if(trained){
            const actual=await probe(t,queries,samples,measured);
            const expected=previous.scenes[name].outputs[base+elevation+'.f32'];
            checkControl(actual,expected);
            info.checks[elevation]={control:expected};
          }
          const replayed=await probe(t,queries,samples,paths);
          if(replayed.length!==size||!replayed.every(v=>v>=0&&Number.isFinite(v)))throw Error('Invalid relight result');
          storeLight(elevation,replayed);
          if(frozen){
            const held=await probe(t,queries,samples,frozen);
            if(held.length!==size||!held.every(v=>v>=0&&Number.isFinite(v)))throw Error('Invalid frozen return');
            storeLight('frozen-'+elevation,held);
          }
          if(!trained){
            const {data,ids}=await t.secondLight(queries,{samples});
            const observed=new Float32Array(size);
            let mismatches=0;
            for(let j=0;j<size;j++){
              if(Math.max(-1,paths[12*j+3])!==(ids[j*4+3]|0))mismatches++;
              observed[j]=data[j*4+2];
            }
            info.checks[elevation]={mismatches};
            storeLight(elevation+'-teacher',observed);
            if(mismatches)throw Error('Secondary hits disagree with production query '+mismatches);
          }
        }
      }finally{t.dispose();}
    }
  },{onEvidence:e=>{report.adapter=e;}});
  stage('compare');
  const authority=report.adapter?.authority;
  if(authority!=='hardware-execution')throw Error('Expected hardware');
  if(!trained)for(const [name,info] of Object.entries(report.scenes)){
    for(const angle of info.angles){
      const base=name+'-'+angle;
      Object.assign(info.checks[angle],verify({authority,count:info.count*info.samples,
        observed:read(file(base+'-teacher.f32')),replayed:read(file(base+'.f32'))}));
    }
  }
  stage('complete');
}catch(e){report.failedAt=report.phase;report.failure=e.stack;stage('failed');throw e;}
