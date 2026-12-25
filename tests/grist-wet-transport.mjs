// kaminos-test: node
import assert from 'node:assert/strict';
import {SurfaceMaterialTeacher} from '../surface-material-teacher.mjs';
import {withKaminosGpu,withGpuErrorScopes} from '../tools/shader-herder.mjs';
await withKaminosGpu(async ctx=>withGpuErrorScopes(ctx.device,'wet grist',async()=>{
 const a=[-30,0,-30],b=[30,0,-30],c=[0,0,30];
 const opt={tileSize:1,referenceHeight:.1,resolution:64,samples:1};
 async function measure(water,color){
  const materials=[{roughness:.26,metalness:0,color:[color,color,color],water}];
  const teacher=new SurfaceMaterialTeacher(ctx.device,{materials,triangles:[{a,b,c,materialIndex:0}],lights:[],environment:0,bounces:1});
  try{return (await teacher.evaluateMaterial(new Float32Array([.5,.5,0,0,0,0,0,0]),opt))[0];}
  finally{teacher.dispose();}
 }
 const peak=f0=>f0/(4*Math.PI*.26**4);
 const close=(a,b)=>assert.ok(Math.abs(a-b)<.0001,'received '+a+', expected '+b);
 close(await measure(false,0),peak(.04));
 const ior=1.333,f=((ior-1)/(ior+1))**2;
 close(await measure(true,0),peak(f));
 close(await measure(true,.25),peak(f)+.25*((1-f)/ior)**2/Math.PI);
}));
