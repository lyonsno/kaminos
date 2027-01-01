// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {gzipSync} from 'node:zlib';
import * as strip from '../experiments/coating-peel/strip-return.mjs';

test('both histories return to the same lift, without silently snapping other histories',()=>{
  assert.equal(typeof strip.returnPose,'function','missing held peel registration');
  for(const peak of [.89,.95]){
    const [time,height]=strip.returnPose(peak);
    assert.equal(height,peak);
    assert.ok(Math.abs((2-time)*height-.78)<1e-12);
  }
  assert.throws(()=>strip.returnPose(.9),/peak/);
});

test('held contacts are bound to the correct peel, ray order and byte content',async()=>{
  assert.equal(typeof strip.checkContacts,'function','missing held contact check');
  const {readFile}=await import('node:fs/promises');
  const folder=new URL('../experiments/coating-peel/',import.meta.url);
  const manifest=JSON.parse(await readFile(new URL('return-addresses.json',folder)));
  for (const peak of [.89,.95]){
    const entry=manifest[peak], bytes=await readFile(new URL(entry.file,folder));
    const a=await strip.checkContacts(entry,peak,bytes);
    assert.equal(a.length,4025*32*6);
    await assert.rejects(strip.checkContacts(entry,peak===.89?.95:.89,bytes),/registration/);
    await assert.rejects(strip.checkContacts({...entry,rays:'wrong'},peak,bytes),/registration/);
    await assert.rejects(strip.checkContacts(entry,peak,bytes.subarray(1)),/digest/);
    if(peak===.89){
      const trial=async (index,l,r)=>{
        const edited=a.slice();edited.set([l,0,0,r,0,0],index);
        const packed=gzipSync(edited);
        return strip.checkContacts({...entry,digest:await strip.digest(packed)},peak,packed);
      };
      const hit=a.findIndex((v,i)=>i%6===0&&v>=0&&a[i+3]>=0);
      const rejected=a.findIndex((v,i)=>i%6===0&&v===-2);
      assert.ok(hit>=0&&rejected>=0);
      for(const [j,l,r] of [[hit,-3,a[hit+3]],[hit,a[hit],-2],[hit,-2,-2],[rejected,-1,-1],[rejected,-3,-3]]){
        await assert.rejects(trial(j,l,r),/path class/);
      }
      // A valid secondary ray may miss for either prediction.
      await trial(hit,-1,a[hit+3]);
      await trial(hit,a[hit],-1);
    }
    if(peak===.89){
      // A pack with a valid digest can still extrapolate off its triangle.
      const j=a.findIndex((v,i)=>i%3===0&&v>=0);
      assert.ok(j>=0);
      for(const change of [[a[j],.75,.75],[a[j],-.01,.5],[a[j],.5,-.01],[-4,0,0]]){
        a.set(change,j);
        const packed=gzipSync(a);
        await assert.rejects(strip.checkContacts({...entry,digest:await strip.digest(packed)},peak,packed),/coordinates/);
      }
    }
    bytes[0]^=1;
    await assert.rejects(strip.checkContacts(entry,peak,bytes),/digest/);
  }
});

import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {SurfaceTeacher} from '../src/surface-teacher.mjs';
import {readFile} from 'node:fs/promises';
import {Color,PerspectiveCamera,WebGPUCoordinateSystem} from '../lib/three.core.js';
import {materials,stripLights} from '../experiments/coating-peel/spray-display.mjs';
import {referenceSource} from '../experiments/coating-peel/spray-reference.mjs';
import {peelHistory} from '../experiments/coating-peel/source.mjs';
import {deposit,cure,scoreSegment} from '../experiments/coating-peel/spray-cure.mjs';

test('live relight follows each peel through the last six degrees on the held rays',async()=>{
  const folder=new URL('../experiments/coating-peel/',import.meta.url);
  const json=async file=>JSON.parse(await readFile(new URL(file,folder)));
  const fit=await json('held-spray-fit.json');
  const manifest=await json('return-addresses.json');
  const blue=materials.map((m,i)=>({...m,color:new Color([0xbcc5c9,0xd7ad71,0x173a81][i]).toArray()}));
  const sheet=cure(deposit(fit.seed),'long');
  for(const s of fit.strokes)s.points.forEach((p,i)=>scoreSegment(sheet,s.points[Math.max(0,i-1)],p,s.depth));
  const study=await import('../experiments/coating-peel/strip-return.mjs');
  assert.equal(typeof study.heldRays,'function','held RGB rays are missing from the live renderer');
  const {returnRenderer}=await import('../experiments/coating-peel/return-renderer.mjs');
  // Independent hardware captures, transfer/results.json, row +1, right 54 columns.
  const truth=[
    [.89,[[69.369,57.172,67.245],[57.603,58.800,59.701]]],
    [.95,[[24.774,24.043,21.414],[36.651,34.884,34.647]]]
  ];
  await withKaminosGpu(async({device})=>{
    for(const [peak,expected] of truth){
      const source=referenceSource(sheet,{long:true},blue,peelHistory(...strip.returnPose(peak)));
      const engine=new SurfaceTeacher(device,{...source,lights:stripLights(18,42),bounces:4,environment:.15});
      try{
        const entry=manifest[peak];
        await strip.checkSheet(entry,engine);
        await assert.rejects(strip.checkSheet(manifest[peak===.89?.95:.89],engine),/order|sheet/);
        const contacts=await strip.checkContacts(entry,peak,await readFile(new URL(entry.file,folder)));
        const renderer=returnRenderer(engine);
        for(const [i,elevation] of [42,48].entries()){
          engine.setLights(stripLights(18,elevation));
          engine.writeParams({view:strip.originalView});
          renderer.light(contacts);
          const data=await renderer.read();
          assert.equal(data.length,4025*16);
          if(i===0)await checkPresentation(engine,renderer,data);
          for(const [mode,target] of expected[i].entries()){
            let y=0;
            for(let col=107;col<161;col++){
              const p=(13*161+col)*16+(mode+1)*4;
              y+=.2126*data[p]+.7152*data[p+1]+.0722*data[p+2];
            }
            y*=1000/54;
            assert.ok(Math.abs(y-target)<.12,JSON.stringify({peak,elevation,mode,target,y}));
          }
        }
      }finally{engine.dispose();}
    }
  });
});

// Aim a three-pixel camera halfway between two known rays on the same
// source row. At this magnification the two samples should blend in linear
// RGB. On a different ray the original output must be left untouched.
async function checkPresentation(engine,renderer,data){
  const {device}=engine;
  const ray=strip.rays(),k=13*161+146;
  assert.equal(strip.profile[146],strip.profile[147]);
  const view=strip.originalView;
  const d=ray[k].direction.map((x,i)=>(x+ray[k+1].direction[i])/2);
  const detail={...view,target:view.position.map((x,i)=>x+2*d[i]),fov:.01};
  const read=device.createBuffer({size:256*3,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  const tex=device.createTexture({format:'rgba32float',size:[3,3],usage:GPUTextureUsage.STORAGE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});
  const clear=[.25,.5,.75];
  const dest=new Float32Array(36);
  dest.set(clear,16);
  try{
    async function pixel(camera,key){
      const lens=new PerspectiveCamera(camera.fov,1,camera.near,camera.far);
      lens.coordinateSystem=WebGPUCoordinateSystem;
      lens.position.fromArray(camera.position);lens.up.fromArray(camera.up);lens.lookAt(...camera.target);
      lens.updateMatrixWorld(true);lens.updateProjectionMatrix();
      device.queue.writeTexture({texture:tex},dest,{bytesPerRow:48},[3,3]);
      renderer.present(tex,key,lens);
      const encoder=device.createCommandEncoder();
      encoder.copyTextureToBuffer({texture:tex},{buffer:read,bytesPerRow:256},[3,3]);
      device.queue.submit([encoder.finish()]);await read.mapAsync(GPUMapMode.READ);
      const rgb=new Float32Array(read.getMappedRange()).slice(68,71);
      read.unmap();return rgb;
    }
    assert.deepEqual(Array.from(await pixel({...view,fov:.01},'teacher')),clear);
    for(const [i,key] of ['teacher','combined','bend'].entries()){
      for(const clip of [{far:1},{near:5}]){
        assert.deepEqual(Array.from(await pixel({...detail,...clip},key)),clear,'clipped '+key+' altered the destination');
      }
      const rgb=await pixel(detail,key);
      for(let c=0;c<3;c++){
        const full=j=>data[j*16+c]+data[j*16+(i+1)*4+c];
        const x=full(k),y=full(k+1),expected=(x+y)/2;
        assert.ok(Math.abs(rgb[c]-expected)<.001+Math.abs(x-y)*.015,JSON.stringify({key,x,y,expected,actual:rgb[c]}));
      }
    }
  }finally{tex.destroy();read.destroy();}
}
