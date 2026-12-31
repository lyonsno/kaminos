// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {validateRotateRun,validateRotatePanel} from '../tools/klein-rotate-witness.mjs';
const lora={sha256:'72de'},manifests={rotate:{source:{repo:'k',lora}},standard:{source:{repo:'k'}}},reference={sha256:'orb'};
const DIR={rotate:'/klein-rotate-weights/dit-rotate',standard:'/klein-weights/dit'};
const run=(transformer,change={})=>({request:{transformer,prompt:'p',seed:1,size:512},output:{width:512,height:512,distinctRgb:900},transformerFiles:[`${DIR[transformer]}/manifest.json`,`${DIR[transformer]}/globals.bin`],
  provenance:{transformer:DIR[transformer],source:manifests[transformer].source,prompt:'p',seed:1,reference:{sha256:'orb',...(transformer==='rotate'?{background:{removed:true,source:'/cut.png',sha256:'cut'}}:{})},...(transformer==='rotate'?{rotation:{backgroundRemoved:true}}:{})},...change});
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
test('a turn made in the panel must be shown raw beside its input under the four facings asked for',()=>{
  const label='Four generated views, as generated. Asked for: front-right, right, back-right, back (left to right, top to bottom). The background was removed first';
  const run={request:{},entry:{source:'/grid.png'},panel:{comparing:true,input:'/orb.png',shown:'/grid.png',label}};
  const check=panel=>validateRotatePanel({...run,panel:{...run.panel,...panel}},{input:'/orb.png'});
  check({});
  assert.throws(()=>check({comparing:false}),/side by side/);
  assert.throws(()=>check({shown:'/grid-cutout.png'}),/raw grid/);
  assert.throws(()=>check({input:'/other.png'}),/made from/);
  assert.throws(()=>check({label:'Original images'}),/facings/);
  assert.throws(()=>check({label:label.replace(', back (',' (')}),/facings/);
  const plain=label.replace('. The background was removed first','');
  assert.throws(()=>check({label:plain}),/background/);
  const supplied={...run,request:{removeBackground:false}};
  validateRotatePanel({...supplied,panel:{...run.panel,label:plain}},{input:'/orb.png'});
  assert.throws(()=>validateRotatePanel(supplied,{input:'/orb.png'}),/background/);
});
test('a turn must record the cut-out it read, unless the plan asks for the picture as supplied',()=>{
  const using=(background,backgroundRemoved=!!background?.removed)=>({...run('rotate').provenance,reference:{sha256:'orb',background},rotation:{backgroundRemoved}});
  assert.throws(()=>check(run('rotate',{provenance:using(undefined)})),/background/);
  assert.throws(()=>check(run('rotate',{provenance:using({removed:false})})),/background/);
  assert.throws(()=>check(run('rotate',{provenance:using({removed:true,source:'/cut.png'})})),/cut-out/);
  assert.throws(()=>check(run('rotate',{provenance:using({removed:true,sha256:'cut'})})),/cut-out/);
  assert.throws(()=>check(run('rotate',{provenance:using({removed:true,source:'/cut.png',sha256:'cut'},false)})),/background/);
  const supplied={...run('rotate').request,removeBackground:false};
  check(run('rotate',{request:supplied,provenance:using({removed:false})}));
  assert.throws(()=>check(run('rotate',{request:supplied})),/background/);
});
