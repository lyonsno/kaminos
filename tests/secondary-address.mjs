// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {deposit,cure} from '../experiments/coating-peel/spray-cure.mjs';
import {peelHistory} from '../experiments/coating-peel/source.mjs';
import {referenceSource} from '../experiments/coating-peel/spray-reference.mjs';

test('equal moment, different peel front moves the bend but keeps material registration and the flat cut',()=>{
  const film=cure(deposit(34),'long');
  const make=history=>referenceSource(film,{long:true},undefined,history).triangles;
  const a=peelHistory(.78), b=peelHistory(1.22);
  assert.equal(a.moment,b.moment);
  const base=make(a), moved=make(b);
  assert.equal(base.length,moved.length);
  const vertex=x=>base.findIndex(t=>t.materialIndex===2 && Math.abs(t.rest[0][0]-x)<.001 && Math.abs(t.rest[0][2]-2.85)<.001);
  const near=vertex(1.75), far=vertex(4.85);
  assert.ok(near>=0&&far>=0);
  assert.deepEqual(base[near].a,moved[near].a);
  assert.deepEqual(base[far].rest,moved[far].rest);
  assert.ok(moved[far].a[1]-base[far].a[1]>.1,'returning from higher load must lift the remote address');
  assert.deepEqual(make()[far].a,base[far].a);
});

// Exercise the real geometry reader including seam identity and the native
// tracer guard. The compact paths have one address per sampled direction.
import {existsSync} from 'node:fs';
const tool=new URL('../tools/secondary-address.mjs',import.meta.url);
test('UV twins on disconnected surfaces survive packing, and packing moves no vertex',async()=>{
  assert.ok(existsSync(tool),'no secondary-address experiment for imported UV meshes');
  const {charts}=await import(tool);
  const triangle=z=>({a:[0,0,z],b:[1,0,z],c:[0,1,z],uv:[[0,0],[1,0],[0,1]]});
  const tris=[triangle(0),triangle(1),{...triangle(0),a:[1,1,0],uv:[[1,1],[1,0],[0,1]]}];
  const before=structuredClone(tris);
  const c=charts(tris);
  assert.equal(c[0],c[2]);assert.notEqual(c[0],c[1]);
  assert.deepEqual(tris,before);
  assert.throws(()=>charts([{...triangle(0),uv:undefined}]),/UV/);
});
test('an incomplete, fallback or blank optical observation cannot be a result',async()=>{
  assert.ok(existsSync(tool),'no check of the effective path data');
  const {verify}=await import(tool);
  const sample={authority:'hardware-execution',count:2,observed:new Float32Array([0,1]),replayed:new Float32Array([0,1])};
  verify(sample);
  assert.throws(()=>verify({...sample,authority:'validation-only'}),/hardware/);
  assert.throws(()=>verify({...sample,count:3}),/length/);
  assert.throws(()=>verify({...sample,observed:new Float32Array(2)}),/blank/);
  assert.throws(()=>verify({...sample,replayed:new Float32Array([1,0])}),/replay/);
});

import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {SurfaceTeacher} from '../src/surface-teacher.mjs';
test('relight the same stored addresses as the strip moves, including a shadowed wall and misses',async()=>{
  let authority,check;
  await withKaminosGpu(async({device})=>{
    const {probe,verify}=await import(tool);
    const floor={a:[-3,0,-3],b:[0,0,3],c:[3,0,-3],materialIndex:0};
    const wall={a:[.3,0,-5],b:[.3,5,0],c:[.3,0,5],materialIndex:0};
    const lights=x=>[{type:'directional',position:[x,1,0],color:[2,2,2]}];
    const t=new SurfaceTeacher(device,{triangles:[wall,floor],lights:lights(-1),
      materials:[{color:[.6,.6,.6],roughness:.7,metalness:0}]});
    try{
      const rays=Array.from({length:75},(_,i)=>({origin:[i?0:6,1,0],direction:[0,-1,0],pixel:i+10}));
      const p=await probe(t,rays,3),ref=await t.secondLight(rays,{samples:3});
      const observed=ref.data.filter((_,i)=>i%4===2);
      for(let i=0;i<observed.length;i++){
        assert.equal(Math.max(-1,p[i*12+3]),ref.ids[i*4+3]|0);
        if(i%75===0)assert.equal(p[i*12+3],-3);
      }
      const replayed=await probe(t,rays,3,p);
      check=()=>verify({authority,count:225,observed,replayed});
      t.setLights(lights(1));
      assert.ok((await probe(t,rays,3,p)).every(v=>v===0));
    }finally{t.dispose();}
  },{onEvidence:e=>{authority=e.authority;}});
  check();
});

test('relight rejects the wrong fit bytes and impossible hits before replacing any probe',async()=>{
  const {verifyAddresses,sha}=await import(tool);
  assert.equal(typeof verifyAddresses,'function','missing relight identity guard');
  const frame=new Float32Array(12*2);
  frame[3]=-1;frame[15]=-3;
  const valid=new Float32Array([1,.5,.2,-3,0,0]);
  assert.throws(()=>verifyAddresses(valid,'stale',frame,2),/digest/);
  const invalid=new Float32Array([1,.9,.2,-3,0,0]);
  assert.throws(()=>verifyAddresses(invalid,sha(invalid),frame,2),/address/);
  const missed=new Float32Array([1,.5,.2,-1,0,0]);
  assert.throws(()=>verifyAddresses(missed,sha(missed),frame,2),/address/);
  verifyAddresses(valid,sha(valid),frame,2);
  assert.equal(frame[3],-1);
});


test('a loader failure still names the last stage',async()=>{
  const {spawnSync}=await import('node:child_process');
  const {fileURLToPath}=await import('node:url');
  const fs=await import('node:fs');
  const path=await import('node:path');
  const os=await import('node:os');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'secondary-dep-'));
  const out=path.join(dir,'run');
  try{
    const cli=fileURLToPath(new URL('../tools/assay-secondary.mjs',import.meta.url));
    const r=spawnSync(process.execPath,[cli,out],{env:{...process.env,SHADER_HERDER_ROOT:path.join(dir,'missing')}});
    assert.notEqual(r.status,0);
    assert.match(String(r.stderr),/ERR_MODULE_NOT_FOUND/);
    const file=path.join(out,'report.json');
    assert.ok(fs.existsSync(file),'lost loader failure');
    const report=JSON.parse(fs.readFileSync(file));
    assert.deepEqual([report.phase,report.failedAt],['failed','dependencies']);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('a genuinely dark result needs a positive control from the matching light',async()=>{
  const {checkControl,sha}=await import(tool);
  assert.equal(typeof checkControl,'function','missing positive dispatch control');
  const bright=new Float32Array([.1,.4]),dark=new Float32Array(2);
  assert.throws(()=>checkControl(dark,sha(dark)),/blank/);
  assert.throws(()=>checkControl(bright,sha(new Float32Array([.4,.1]))),/control/);
  checkControl(bright,sha(bright));
});
