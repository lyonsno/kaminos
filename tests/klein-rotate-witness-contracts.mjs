// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {validateRotateRun} from '../tools/klein-rotate-witness.mjs';
const lora={sha256:'72de'},manifests={rotate:{source:{repo:'k',lora}},standard:{source:{repo:'k'}}},reference={sha256:'orb'};
const DIR={rotate:'/klein-rotate-weights/dit-rotate',standard:'/klein-weights/dit'};
const run=(transformer,change={})=>({request:{transformer,prompt:'p',seed:1,size:512},output:{width:512,height:512,distinctRgb:900},transformerFiles:[`${DIR[transformer]}/manifest.json`,`${DIR[transformer]}/globals.bin`],
  provenance:{transformer:DIR[transformer],source:manifests[transformer].source,prompt:'p',seed:1,reference:{sha256:'orb'},...(transformer==='rotate'?{rotation:{}}:{})},...change});
const check=(value,previous=null)=>validateRotateRun(value,{reference,manifests,previous});
test('a turn, a second turn and a following ordinary edit are accepted',()=>{
  check(run('rotate'));check(run('rotate',{transformerFiles:[]}),'rotate');check(run('standard'),'rotate');
});
test('wrong or unread weights are not accepted as a turn',()=>{
  assert.throws(()=>check(run('rotate',{provenance:{...run('rotate').provenance,transformer:DIR.standard}})),/effective transformer address/);
  assert.throws(()=>check(run('rotate',{provenance:{...run('rotate').provenance,source:manifests.standard.source}})),/transformer source/);
  assert.throws(()=>check(run('rotate',{transformerFiles:[]}),'standard'),/weight files/);
  assert.throws(()=>check(run('standard',{transformerFiles:[]}),'rotate'),/weight files/,'an ordinary edit on retained rotation weights');
  assert.throws(()=>check(run('standard',{transformerFiles:run('rotate').transformerFiles}),'rotate'),/weight files/);
});
test('a blank image or another reference is not accepted',()=>{
  assert.throws(()=>check(run('rotate',{output:{width:512,height:512,distinctRgb:1}})),/nonblank/);
  assert.throws(()=>check(run('rotate',{provenance:{...run('rotate').provenance,reference:{sha256:'other'}}})),/supplied image/);
});
test('compressed ordinary bundles count as read weights',()=>{
  // The installed ordinary package is served as .bin.gz, the rotation pack as .bin.
  check(run('standard',{transformerFiles:['/klein-weights/dit/manifest.json','/klein-weights/dit/globals.bin.gz']}),'rotate');
  assert.throws(()=>check(run('standard',{transformerFiles:['/klein-weights/dit/manifest.json']}),'rotate'),/weight files/);
});
