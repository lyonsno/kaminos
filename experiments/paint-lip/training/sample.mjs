// node sample.mjs <output directory> -- sample production pigment in linear RGB.
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createGpuTestContext,evalWgslBatch} from '../../../tools/shader-herder.mjs';
import {pigmentWGSL} from '../pigment.mjs';
import {domains,resolution as n,groups} from '../appearance.mjs';

const out=process.argv[2];
if(!out) throw Error('Specify a dataset directory');
await mkdir(out,{recursive:true});
const digest=data=>createHash('sha256').update(data).digest('hex');
const report={phase:'open Metal teacher',resolution:n,groups,domains,shaderSha256:digest(pigmentWGSL),sets:{}};
const save=()=>writeFile(join(out,'samples.json'),JSON.stringify(report,null,2)+'\n');
let ctx;
try {
  await save();
  ctx=await createGpuTestContext({requiredVendor:'apple'});
  report.adapter=ctx.adapterInfo;
  for(const [name,offset] of [['training',0],['validation',.5]]){
    const count=offset===0?n:n-1, output=new Float32Array(domains.length*count*count*3);
    for(const [face,[u0,u1,v0,v1]] of domains.entries()){
      report.phase=name+' face '+face;await save();
      const inputs=Array.from({length:count*count},(_,i)=>[
        u0+(u1-u0)*(Math.floor(i/count)+offset)/(n-1),v0+(v1-v0)*(i%count+offset)/(n-1),face]);
      const colors=await evalWgslBatch(ctx,{preamble:pigmentWGSL,argTypes:['f32','f32','i32'],returnType:'vec3<f32>',
        body:'return lipPigment(vec2<f32>(arg0,arg1),arg2);',inputs});
      output.set(colors.flat(),face*count*count*3);
    }
    const bytes=Buffer.from(output.buffer);
    await writeFile(join(out,name+'.rgb32'),bytes);
    report.sets[name]={axisSamples:count,offset,sha256:digest(bytes)};
  }
  report.phase='complete';
} catch(e){report.failure=String(e);throw e;}
finally{ctx?.destroy();await save();}
