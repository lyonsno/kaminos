// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FLAME_PROPERTY_GROUPS} from '../src/flame-authoring.mjs';
import {resolveBoundaryFieldExecutionPlan} from '../src/volume-core.js';
import {OPTICAL_STEPPING_WGSL} from '../src/volume-optical-native.mjs';
import {RAY_START_WGSL} from '../src/volume-ray-start.mjs';
import {updateVolumeControlLabels} from '../src/page/volume.mjs';
import {withVolumeCockpit} from './fixtures/volume-runtime-controls/cockpit.mjs';
test('Quality offers saved animation and flame guidance, preserving older basins',()=>{
 const fields=FLAME_PROPERTY_GROUPS.find(g=>g.name==='Ray marching').fields;
 const schema=JSON.parse(readFileSync(new URL('../schemas/volume-settings-preset-schema-v2.json',import.meta.url)));
 for(const [id,value] of [['volume-ray-noise-animated',true],['volume-quadrature-jitter',true],['volume-flame-priority',0]]){
  assert.equal(fields.filter(([key])=>key===id).length,1,id);
  assert.equal(schema.rendererControls.find(c=>c.key===id)?.additiveDefault,value);
 }
});
test('noise stays available on every marcher; priority leaves both controls unmodified',()=>{
 for(const mode of ['current','fixed','numerical']){
  withVolumeCockpit({'volume-raymarch-mode':mode,'volume-ray-start-noise':true},find=>{
   updateVolumeControlLabels();
   assert.equal(find('volume-ray-start-noise').disabled,false,mode+' must allow blue noise');
   assert.equal(find('volume-flame-priority').disabled,mode!=='numerical');
  });
 }
});
test('priority requests fresh sidecar coverage even when appearance uses live support',()=>{
 const base={boundarySidecarSource:'live'};
 assert.equal(resolveBoundaryFieldExecutionPlan({...base,flamePriority:0}).required,false);
 const guided=resolveBoundaryFieldExecutionPlan({...base,flamePriority:1,raymarchMode:'numerical'});
 assert.equal(guided.required,true);
 assert.equal(guided.consumer,'flame-guidance');
 for(const raymarchMode of ['current','fixed'])assert.equal(resolveBoundaryFieldExecutionPlan({...base,flamePriority:1,raymarchMode}).required,false);
});
test('phasing retains the optical entry and constraining cannot discard retained probes',()=>{
 assert.match(OPTICAL_STEPPING_WGSL,/fn opticalStepInitPhased\(/);
 assert.match(OPTICAL_STEPPING_WGSL,/fn opticalStepConstrain\(/);
 assert.match(OPTICAL_STEPPING_WGSL,/\(\*s\)\.mask > 1u/);
 assert.match(RAY_START_WGSL,/fn rayStartPhaseAtFrame\(/);
});
