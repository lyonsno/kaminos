// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {Group,Mesh,MeshStandardMaterial,PlaneGeometry,Vector3} from '../lib/three.core.js';
import {createHash} from 'node:crypto';
import experiment from '../experiments/trellis-support.experiment.mjs';
import {createNeumipStudent} from '../neumip-training.mjs';
import {writeNeumipModel} from '../neumip-model.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {createTrellisPatchComparison,createPatchPlaneGeometry,rawBundleSiblingUrl} from '../trellis-patch-comparison.mjs';
import {supportFrame,supportSourceFromMesh} from '../trellis-local-support.mjs';
test('patch carrier faces the trained hemisphere while preserving its physical UV axes',()=>{
 const region={origin:[.12,.095,.48],normal:[0,1,1],tangent:[1,0,0],radius:.04,depth:.05},f=supportFrame(region),g=createPatchPlaneGeometry(region,.04,.01),p=g.attributes.position;
 try{for(let i=0;i<p.count;i+=3){const a=[p.getX(i),p.getY(i),p.getZ(i)],u=[p.getX(i+1)-a[0],p.getY(i+1)-a[1],p.getZ(i+1)-a[2]],v=[p.getX(i+2)-a[0],p.getY(i+2)-a[1],p.getZ(i+2)-a[2]],cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];assert.ok(cross.reduce((s,x,k)=>s+x*f.n[k],0)>0,'winding must face the same hemisphere as the supplied normal and training rays');}
 assert.equal(g.attributes.tangent.itemSize,4);for(let i=0;i<p.count;i++)assert.equal(g.attributes.tangent.getW(i),-1,'UV V follows -frame.v, so its tangent basis has negative handedness');
 }finally{g.dispose();}
});

test('raw source bundle siblings preserve the asset read route',()=>{
 const input='http://127.0.0.1:8799/api/read?root=image-inbox&path=trellis-patch-comparison%2Fraw-panel%2Freport.json';
 const out=new URL(rawBundleSiblingUrl(input,'surfels.f32'));
 assert.equal(out.pathname,'/api/read');assert.equal(out.searchParams.get('root'),'image-inbox');assert.equal(out.searchParams.get('path'),'trellis-patch-comparison/raw-panel/surfels.f32');
 assert.equal(rawBundleSiblingUrl('http://localhost/assets/report.json','triangles.u32'),'http://localhost/assets/triangles.u32');
 assert.throws(()=>rawBundleSiblingUrl(input,'../outside'),/Invalid raw bundle sibling/);
});

test('unavailable NeuMIP bytes keep this exact source cut and the requested learner distinct from pending training',async t=>{
 const sourceMesh=new Mesh(new PlaneGeometry(1,1),new MeshStandardMaterial());
 new Group().add(sourceMesh);
 const region={origin:[0,0,0],normal:[0,0,1],tangent:[1,0,0],radius:.2,depth:.025,top:.0004};
 const entry={id:'bank-2000',label:'2000 steps',contextSource:'/plate.glb',contextSha256:'a'.repeat(64),
  region,samplingPlaneHeight:region.top,tileSize:.12,lod:0,teacher:{kind:'glb'},model:{url:'/step.model',sha256:'b'.repeat(64)}};
 let absent=true;
 const request=t.mock.method(globalThis,'fetch',async url=>{
  assert.equal(url,entry.model.url);
  return absent?new Response(null,{status:404}):new Response('wrong bytes');
 });
 try{await withKaminosGpu(async({device})=>{
  const args={device,sourceMesh,source:supportSourceFromMesh(sourceMesh),entry,contextSourceUrl:entry.contextSource,contextHash:entry.contextSha256};
  await assert.rejects(createTrellisPatchComparison({...args,contextHash:'other'}),/context source/);
  assert.equal(request.mock.callCount(),0);
  for(const reason of [/HTTP 404/,/digest mismatch/]){
   const section=await createTrellisPatchComparison(args);
   try{
    section.set('learned',new Vector3(0,0,1));
    const c=section.read();
    assert.equal(c.requested,'learned');assert.equal(c.effective,'source-weights-unavailable');
    assert.equal(c.trainingPending,false);assert.equal(c.learnedAvailable,false);assert.match(c.modelError,reason);
    assert.equal(c.checkpoint.id,entry.id);assert.equal(c.checkpoint.expectedSha256,entry.model.sha256);
    assert.equal(c.checkpoint.coverage,null);assert.equal(c.checkpoint.sha256,null);assert.equal(c.checkpoint.bytes,0);
    assert.equal(c.sourceIdentity,entry.contextSha256);assert.deepEqual(c.worldCenter,[0,0,.0004]);
    assert.ok(c.sourceTriangles>0);assert.equal(section.sourcePatch.visible,true);assert.equal(c.renderState.length,1);
    section.set('source');assert.equal(section.read().effective,'source');
   }finally{section.dispose();}
   absent=false;
  }
  const pending=await createTrellisPatchComparison({...args,entry:{...entry,trainingPending:true,model:null}});
  try{assert.throws(()=>pending.set('learned'),/Training pending/);assert.equal(pending.read().trainingPending,true);assert.equal(pending.read().checkpoint.coverage,null);}
  finally{pending.dispose();}
  assert.equal(request.mock.callCount(),2);
 });}finally{sourceMesh.material.dispose();sourceMesh.geometry.dispose();}
});

test('a malformed archive reference is a catalog error before any fetch or fallback',async t=>{
 const request=t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:404}));
 const entry={contextSource:'/plate.glb',contextSha256:'a'.repeat(64),tileSize:.12,region:{radius:.2},samplingPlaneHeight:.0004,lod:0};
 const reference={url:'/step.model',sha256:'b'.repeat(64)};
 for(const bad of [{url:undefined},{url:''},{url:'   '},{url:42},{sha256:42},{sha256:' '},{sha256:'abcd'}]){
  await assert.rejects(createTrellisPatchComparison({entry:{...entry,model:{...reference,...bad}},contextSourceUrl:entry.contextSource,contextHash:entry.contextSha256}),/model URL and SHA-256/);
 }
 assert.equal(request.mock.callCount(),0);
});

test('the first read of a reopened bank uses the framed camera and a missing catalog cannot silently select another cut',async t=>{
 const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
 const bytes=writeNeumipModel(createNeumipStudent({resolution:4,seed:42,coverage:true}));
 const region={origin:[0,0,0],normal:[0,0,1],tangent:[1,0,0],radius:.2,depth:.025,top:.0004};
 const entry={id:'bank',label:'Bank',contextSource:'/plate.glb',contextSha256:digest('plate'),region,
  samplingPlaneHeight:region.top,tileSize:.12,lod:0,teacher:{kind:'glb'},model:{url:'/model',sha256:digest(bytes)}};
 const inputs={sourceUrl:entry.contextSource,comparisonCatalog:'/catalog',checkpoint:entry.id,region,comparison:'learned',frame:'region',inspectionLight:false};
 let catalog=true;
 t.mock.method(globalThis,'fetch',async url=>{
  if(url==='/catalog')return catalog?Response.json({schema:'kaminos.trellis-patch-comparison.v1',checkpoints:[entry]}):new Response(null,{status:404});
  if(url===entry.contextSource)return new Response('plate');
  if(url==='/model')return new Response(bytes);
  throw Error('Unexpected URL '+url);
 });
 await withKaminosGpu(async({device})=>{
  const surface=new Mesh(new PlaneGeometry(),new MeshStandardMaterial()),root=new Group();root.add(surface);
  let view={position:[0,0,-2],target:[0,0,0],up:[0,1,0],near:.01,far:20,fov:50,zoom:1},enabled=true;
  const lod={read:()=>({enabled}),setSettings:s=>{enabled=s.enabled;}};
  const session={loadAsset:async()=>({id:'plate',root}),readView:()=>view,setView:v=>{view={...view,...v};return view;},onFrame:()=>()=>{},redraw(){},async dispose(){}};
  const host={controls:{document:{defaultView:{kaminosSceneLodBudget:lod}}},scene:{open:async()=>session,objects:()=>[],renderer:()=>({backend:{device,isWebGPUBackend:true},domElement:{width:600,height:400}})}};
  const open=()=>experiment.create({host,inputs,record(){}});
  try{
   const owner=await open();
   try{
    const first=owner.read();assert.ok(first.comparison.view.position[2]>0);assert.equal(first.comparison.effective,'learned');
    assert.equal(first.comparison.checkpoint.coverage,true);assert.equal(first.shareInputs.checkpoint,'bank');
    owner.operations.setView({position:[0,0,-2]});assert.equal(owner.read().comparison.effective,'source-outside-trained-hemisphere');
    owner.operations.frameRegion();assert.equal(owner.read().comparison.effective,'learned');assert.equal(owner.read().projectedPixels,first.projectedPixels);
   }finally{await owner.dispose();}
   await assert.rejects(experiment.create({host,inputs:{...inputs,checkpoint:'unknown'},record(){}}),/unknown.*catalog/i);assert.equal(enabled,true);
   entry.contextSha256='a'.repeat(64);
   await assert.rejects(open(),/bank.*context source/i);assert.equal(enabled,true);
   catalog=false;
   await assert.rejects(open(),/bank.*catalog HTTP 404/);assert.equal(enabled,true);
  }finally{surface.material.dispose();surface.geometry.dispose();}
 });
});
