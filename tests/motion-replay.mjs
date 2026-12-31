// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.core.js';
import {frameAt, seekTime, addPose, relativeTurn, makeBody} from '../experiments/motion-replay/pose.mjs';

const identity = [1,0,0, 0,1,0, 0,0,1], quarter = [0,0,1, 0,1,0, -1,0,0];
const rest = {xyz:[[0,0,0],[0,-1,0]],R:[identity,identity]};
const fit = {...rest,px:[[1,2],[2,3]],valid:true,t:0,i:0};
test('frame selection follows presentation time including uneven spacing and the last frame',()=>{
  const ts=[0,.03335,.06670,.150,.18];
  assert.equal(frameAt(ts,.134),2);
  assert.equal(frameAt(ts,.15),3);
  assert.equal(frameAt(ts,.18),4);
  assert.equal(frameAt(ts,15),4);
  assert.equal(frameAt(ts,-1),0);
  for(let i=0;i<ts.length;i++){
    const seek=seekTime(ts,i,.20);
    assert.ok(seek>ts[i] && seek<(ts[i+1]??.2));
    assert.equal(frameAt(ts,seek),i);
  }
});
test('keep failed samples in place and reject wrong timestamps, skipped rows or broken fits',()=>{
  const frames=[], ts=[0,.032,.068];
  addPose(frames,ts,fit,2);
  addPose(frames,ts,{valid:false,t:.032,i:1,reason:'missing'},2);
  assert.equal(frames[1].valid,false);
  const next={...fit,i:2,t:.068};
  for(const bad of [{...next,t:.07},{...next,i:3},{...next,R:[]},{...next,px:null},
                     {...next,xyz:[[1,null,1],[0,1,1]]},{...next,valid:0}]){
    assert.throws(()=>addPose(frames,ts,bad,2));
    assert.equal(frames.length,2);
  }
  addPose(frames,ts,next,2);
  assert.equal(frames[2].t,.068);
});
test('common world rotations cancel, a turn in place remains visible',()=>{
  assert.equal(relativeTurn(rest.R,[quarter,quarter],1,0),0);
  assert.equal(relativeTurn(rest.R,[identity,quarter],1,0),90);
  assert.equal(relativeTurn([quarter,identity],[quarter,quarter],1,0),90);
});
test('rotating a bone at a fixed joint turns the actual mesh about that pivot',()=>{
  const bytes=new ArrayBuffer(3*22+12);
  new Float32Array(bytes,0,9).set([1,-1,0,0,-1,1,0,-1,0]);
  new Uint8Array(bytes,36,6).set([1,0,1,0,1,0]);
  new DataView(bytes).setFloat32(42,1,true);
  new DataView(bytes).setFloat32(50,1,true);
  new DataView(bytes).setFloat32(58,1,true);
  [0,1,2].forEach((x,i)=>new DataView(bytes).setUint32(66+i*4,x,true));
  const rig={...rest,vertices:3,triangles:1,colors:['#ffffff','#dddddd']};
  assert.throws(()=>makeBody(rig,bytes.slice(0,-1)));
  const {mesh,root,setPose}=makeBody(rig,bytes);
  setPose({...rest,R:[identity,quarter]});
  root.updateMatrixWorld(true);
  const v = mesh.getVertexPosition(0,new THREE.Vector3());
  assert.ok(v.distanceTo(new THREE.Vector3(0,-1,-1))<1e-5, v.toArray().join());
});

test('refuse nonsensical clock and image inputs before asking the decoder for data',async t=>{
  const module=await import('../experiments/motion-replay/motion.experiment.mjs');
  const doc={location:new URL('https://example.test/'),createElement(){throw Error('Decoder reached');}};
  const manifest={schema:'motion-replay.v1',times:[0,1],width:100,height:100,duration:2,
    usable:[0,1],rig:{xyz:Array(24).fill([1,1,1])}};
  let change;
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({...manifest,...change})}));
  for(const [meta,time] of [[{duration:'2'},0],[{usable:['0',1]},1],[{width:0},1],[{height:1.2},0],[{},'bad']]){
    change=meta;
    await assert.rejects(module.default.create({inputs:{time,bundle:'/local/'},host:{controls:{document:doc}}}),
      /Invalid motion/);
  }
});
