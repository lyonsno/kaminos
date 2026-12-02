// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';
import {buildTriangleVisibility} from '../scene-light-visibility.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {SurfaceMaterialTeacher} from '../surface-material-teacher.mjs';

test('the native light integral keeps the exposed oxide mark fixed when the lip shadows it',async()=>{
  const experiments=new URL('../experiments/',import.meta.url);
  assert.ok((await readdir(experiments)).includes('paint-lip-transport.experiment.json'),
    'Workbench must register a path-traced reference for the trained lip');
  const definition=JSON.parse(await readFile(new URL('paint-lip-transport.experiment.json',experiments)));
  assert.equal(definition.id,'paint-lip-transport');
  const {createLipTransport}=await import('../experiments/paint-lip/transport-source.mjs');
  const specimen=createLipTransport({lift:.3475,curl:2.2367});
  const tree=buildTriangleVisibility(specimen.triangles);
  const hit=(x,z)=>tree.trace([x,1,z],[0,-1,0]);
  const yellow=hit(.80,.138);
  assert.equal(specimen.triangles[yellow.triangleIndex].identity,'oxide-mark');
  assert.equal(specimen.triangles[hit(.80,-.15).triangleIndex].identity,'oxide');
  const key=(u)=>[.80/2.12+.5,.138/1.65+.5,0,0,u,0,0,0];
  await withKaminosGpu(async ({device})=>{
    const teacher=new SurfaceMaterialTeacher(device,{...specimen,environment:0,bounces:1});
    try {
      const rgb=await teacher.evaluateMaterial(new Float32Array([...key(.8),...key(-.8)]),
        {tileSize:2.12,tileDepth:1.65,referenceHeight:1,resolution:1024,samples:8});
      assert.ok(rgb[0]<.001 && rgb[3]>.10,JSON.stringify(Array.from(rgb)));
    } finally {teacher.dispose();}
  });
});

test('moving the light updates the shadow and preserves the existing intersection buffers',async()=>{
  const {SurfaceTeacher}=await import('../surface-teacher.mjs');
  const {createLipTransport}=await import('../experiments/paint-lip/transport-source.mjs');
  const specimen=createLipTransport();
  const key=x=>[{type:'directional',position:[x,.6,0],color:[1,1,1]}];
  await withKaminosGpu(async ({device})=>{
    const teacher=new SurfaceTeacher(device,{...specimen,environment:0,bounces:1,lights:key(-.8)});
    try{
      const structures=teacher.sceneBuffers.slice(0,3),ray=[{origin:[.8,1,.138],direction:[0,-1,0]}];
      const [shadow]=await teacher.evaluate(ray);
      assert.equal(typeof teacher.setLights,'function','moving the lamp must reuse the specimen BVH');
      teacher.setLights(key(.8));
      assert.ok(teacher.sceneBuffers.slice(0,3).every((b,i)=>structures[i]===b));
      const [lit]=await teacher.evaluate(ray);
      assert.ok(shadow[0]<.001 && lit[0]>.08);
      assert.throws(()=>teacher.setLights(key(NaN)),/finite/);
      teacher.setLights([]);
      assert.equal((await teacher.evaluate(ray))[0][0],0);
    }finally{teacher.dispose();}
  });
});
