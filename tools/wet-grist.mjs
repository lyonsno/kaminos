// kaminos-test: manual
// The lower-plane Grist specimen and ray schedule from job 96f1adc0c368.
// Reuse only ray inputs. Every light transport observation is new.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const sha=b=>createHash('sha256').update(b).digest('hex');
const files={
 'source.json':'c2ea7725cb60eb2448ec02d4ff486591f0f20b55b2d960ee6610738e49ab7424',
 'fresh-training-queries.f32':'0b68245cc866e3ccff540c154b50460e10b46b7dd155929d86c7336f5baf4116',
 'heldout-queries.f32':'e2cc426bee14e6f1ab4ff6ef96ced1689c69a934c51fa090c918f7f4e03fa2f6'
};
const widths=[64,32,16,8,4,2];
export function wetMaterials(dry){
 if(dry.length!==9||dry.some(m=>m.water||m.roughness!==.93||m.metalness!==0))throw Error('Expected dry lower-plane Grist');
 return dry.map((m,i)=>i===8?{...m}:{...m,roughness:.26,water:true});
}
export function checkComplete(r,job){
 const e=r.evidence;
 if(!job||r.job!==job||!r.sourceChanged||r.trainingRows!==2048000||JSON.stringify(r.mipWidths)!==JSON.stringify(widths)||
  e?.route!=='hardware'||e.adapterInfo?.vendor!=='apple'||e.adapterInfo.isFallbackAdapter!==false||!(r.peak>0))throw Error('Incomplete native wet capture');
}
// Independent direction sets for fitting and testing. Half-vector samples
// include near-mirror pairs that are rare under independent hemispheres.
export function directions(seed,n,mode='mixed'){
 if(!['mixed','front','side'].includes(mode))throw Error('Unknown view');
 let state=seed;
 const rand=()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)+.5)/4294967296;
 const disk=r=>{const a=2*Math.PI*rand();return [Math.cos(a)*r,Math.sin(a)*r];};
 const data=[];
 while(data.length<n*4){
  if(mode!=='mixed'){
   // Equal solid angle. Every training or check light is shared between views.
   const z=.05+.95*rand();
   data.push(mode==='front'?0:.3420201433,0,...disk(Math.sqrt(1-z*z)));continue;
  }
  const [x,y]=disk(Math.sqrt(rand())*.94);
  if(data.length/4%4===0){data.push(x,y,...disk(Math.sqrt(rand())*.96));continue;}
  const [hx,hy]=disk(Math.sqrt(rand())*(data.length/4%4===1?.13:.48));
  const hz=Math.sqrt(1-hx*hx-hy*hy),z=Math.sqrt(1-x*x-y*y),twice=2*(hx*x+hy*y+hz*z);
  if(twice*hz-z>.08)data.push(x,y,hx*twice-x,hy*twice-y);
 }
 return new Float32Array(data);
}
async function trace(args){
 const fixed=args.length===3&&args[1]==='--fixed-views';
 const root=args[0],out=args.at(-1);
 if((args.length!==2&&!fixed)||!root||!out||root.startsWith('-')||out.startsWith('-'))throw Error('Expected source [--fixed-views] destination');
 if(path.resolve(root)===path.resolve(out))throw Error('Source and destination coincide');
 const r={job:process.env.GREENROOM_JOB_ID,status:'running',phase:'admission',root:process.cwd(),input:root,files,outputs:{},peak:0,mipWidths:[]};
 await fs.mkdir(out,{recursive:true});
 if(await fs.realpath(out)===await fs.realpath(root).catch(()=>null)||(await fs.readdir(out)).length)throw Error('A fresh output directory is required');
 await fs.writeFile(path.join(out,'report.json'),JSON.stringify(r),{flag:'wx'});
 const publish=async()=>{await fs.writeFile(path.join(out,'report.part'),JSON.stringify(r,null,2));await fs.rename(path.join(out,'report.part'),path.join(out,'report.json'));};
 await publish();
 const save=async(name,bytes)=>{
  await fs.writeFile(path.join(out,name),bytes,{flag:'wx'});
  r.outputs[name]={bytes:bytes.byteLength,sha256:sha(bytes)};
 };
 try{
  if(!r.job)throw Error('Greenroom admission required');
  r.phase='dependencies';await publish();
  const {withKaminosGpu,withGpuErrorScopes}=await import('./shader-herder.mjs');
  const {SurfaceMaterialTeacher}=await import('../surface-material-teacher.mjs');
  r.phase='source';r.commit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const read=async name=>{const b=await fs.readFile(path.join(root,name));if(sha(b)!==files[name])throw Error('Wrong captured '+name);return b;};
  const src=JSON.parse(await read('source.json'));
  if(src.triangles.some(t=>(t.materialIndex===8)!==t.identity.startsWith('tray:')))throw Error('Unexpected tray mapping');
  const wet={...src,materials:wetMaterials(src.materials)};
  await save('wet.json',Buffer.from(JSON.stringify(wet)));
  const cap={resolution:64,tileSize:src.config.tileSize,referenceHeight:src.referenceHeight};
  Object.assign(r,{cap,triangles:src.triangles.length,trainingSamples:8,heldoutSamples:32,bounces:3,trainingRows:0});
  const input=async name=>new Float32Array(new Uint8Array(await read(name)).buffer);
  const training=await input('fresh-training-queries.f32'),heldout=await input('heldout-queries.f32');
  r.phase='hardware';await publish();
  await withKaminosGpu(async ctx=>withGpuErrorScopes(ctx.device,'grist-wet',async()=>{
   const run=async(s,bounces,fn)=>{
    const teacher=new SurfaceMaterialTeacher(ctx.device,{...s,lights:[],environment:0,bounces});
    try{await fn(async(q,samples,seed)=>{
     const output=await teacher.evaluateMaterial(q,{...cap,samples,seed});
     for(const x of output){if(!(x>=0&&Number.isFinite(x)))throw Error('Invalid radiance');r.peak=Math.max(x,r.peak);}
     return output;
    });}finally{teacher.dispose();}
   };
   if(!fixed){
    r.phase='dry and wet reference';
    const grid=(v,l)=>{
     const q=new Float32Array(128*128*8);
     for(let i=0;i<128*128;i++)q.set([(i%128+.5)/128,((i>>7)+.5)/128,...v,...l,0,0],i*8);
     return q;
    };
    r.views={front:[[0,0],[.5,.3]],oblique:[[.75,.2],[-.5,.5]],glint:[[.45,0],[-.45,0]]};
    await run(src,3,async evaluate=>{
     for(const [key,args] of Object.entries(r.views))await save(key+'-dry.f32',await evaluate(grid(...args),32,43));
    });
    await run(wet,3,async evaluate=>{
     for(const [key,args] of Object.entries(r.views))await save(key+'-wet.f32',await evaluate(grid(...args),32,43));
     r.sourceChanged=Object.keys(r.views).every(k=>r.outputs[k+'-wet.f32'].sha256!==r.outputs[k+'-dry.f32'].sha256);
     if(!r.sourceChanged)throw Error('Unchanged wet response');
     await save('heldout.f32',await evaluate(heldout,32,42));
     r.phase='three-vertex wet transport';await publish();
     const labels=new Float32Array(training.length/8*3);
     for(let step=0;step<1000;step++){
      const q=training.subarray(step*2048*8,(step+1)*2048*8);
      labels.set(await evaluate(q,8,45+step),step*2048*3);r.trainingRows+=q.length/8;
     }
     await save('training.f32',labels);
    });
   }
   // The direct model sees every path. For the guide isolate single reflection
   // with the same shape, shadow tests and coat but a black substrate.
   r.phase='isolated specular';r.guide={train:128,test:64,samples:16,bounces:1};await publish();
   const black=wet.materials.map(m=>({...m,color:[0,0,0]}));
   await run({...wet,materials:black},1,async evaluate=>{
    r.viewModes=fixed?['front','side']:['mixed'];
    for(const mode of r.viewModes){
     const prefix=fixed?mode+'-':'';
     const dirs=directions(7531,r.guide.train+r.guide.test,mode),pairs=dirs.length/4;
     await save(prefix+'pairs.f32',dirs);
     for(const [lod,w] of widths.entries()){
      const result=new Float32Array(w*w*pairs);
      for(let start=0;start<w*w;start+=64){
       const q=new Float32Array(Math.min(64,w*w-start)*pairs*8);
       for(let i=0;i<q.length/8;i++){
        const p=start+Math.floor(i/pairs),d=i%pairs*4;
        q.set([(p%w+.5)/w,(Math.floor(p/w)+.5)/w,...dirs.subarray(d,d+4),lod,0],i*8);
       }
       const rgb=await evaluate(q,r.guide.samples,654+lod*8192+start);
       for(let i=0;i<q.length/8;i++)result[start*pairs+i]=rgb[3*i];
      }
      if(!result.some(v=>v>0))throw Error('Empty specular field');
      await save(prefix+'spec-'+lod+'.f32',result);if(mode!=='side')r.mipWidths.push(w);await publish();
     }
    }
   });
  }),{onEvidence:e=>r.evidence=e});
  if(fixed){
   if(r.evidence?.route!=='hardware'||r.evidence.adapterInfo?.vendor!=='apple'||r.evidence.adapterInfo.isFallbackAdapter!==false||
      widths.some(w=>!r.mipWidths.includes(w))||r.outputs['front-pairs.f32'].sha256===r.outputs['side-pairs.f32'].sha256)
    throw Error('Missing view comparison');
  }else checkComplete(r,process.env.GREENROOM_JOB_ID);
  r.phase='complete';r.status='completed';
 }catch(e){r.error=e.stack;r.status='failed';throw e;}finally{await publish();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await trace(process.argv.slice(2));
