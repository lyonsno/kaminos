// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {deposit,cure,scoreSegment,sample} from '../experiments/coating-peel/spray-cure.mjs';
import {referenceSource} from '../experiments/coating-peel/spray-reference.mjs';
import {SurfaceTeacher} from '../src/surface-teacher.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

const surface=cure(deposit(34),'long');
scoreSegment(surface,[.18,2.6],[6.2,2.6],30);
const {triangles,materials}=referenceSource(surface,{long:true});
const enamel=triangles.filter(t=>t.surface==='Enamel');
const onRim=t=>[0,2].some(axis=>t.rest.every(p=>p[axis]===t.rest[0][axis]));
test('finite enamel rim carries the opaque enamel color',()=>{
  const rim=enamel.find(onRim);
  for(const corner of rim.finish)assert.deepEqual(corner.color,materials[2].color);
});

test('clipped enamel bevel shades the interpolated thickness at the actual ray hit',async()=>{
  const depths=t=>t.rest.map(p=>sample(surface,[p[0],p[2]]).remainingEnamel);
  const bevel=enamel.find(t=>!onRim(t)&&Math.min(...depths(t))<1e-4&&Math.max(...depths(t))>8);
  assert.ok(bevel);
  const tri={...bevel,a:[0,0,0],b:[0,0,1],c:[1,0,0],finish:bevel.finish.map(v=>({...v,normal:[0,1,0]}))};
  await withKaminosGpu(async({device})=>{
    const options={triangles:[tri],materials,lights:[{type:'directional',position:[0,1,0],color:[1,1,1]}],environment:0,bounces:1};
    const reference=new SurfaceTeacher(device,options);
    try{
      for(const weights of [[.2,.3,.5],[.5,.4,.1]]){
        const address=[0,2].map(axis=>tri.rest.reduce((s,p,i)=>s+p[axis]*weights[i],0));
        const transmittance=Math.exp(-sample(surface,address).remainingEnamel/6);
        const color=materials[2].color.map((e,i)=>e+(materials[1].color[i]-e)*transmittance);
        const solid=new SurfaceTeacher(device,{...options,materials:[{...materials[2],color}],
          triangles:[{a:tri.a,b:tri.b,c:tri.c,materialIndex:0}]});
        try{
          const ray=[{origin:[weights[2],1,weights[1]],direction:[0,-1,0]}];
          const [actual]=await reference.evaluate(ray),[expected]=await solid.evaluate(ray);
          for(let c=0;c<3;c++)assert.ok(Math.abs(actual[c]-expected[c])<1e-5,'traced albedo follows the local pigment thickness');
        }finally{solid.dispose();}
      }
    }finally{reference.dispose();}
  });
});
