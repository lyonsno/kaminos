// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {readPageSource} from './helpers/page-source.mjs';
const source=readPageSource(),start=source.indexOf('  updateVolumeControlLabels();',source.indexOf('async function initKaminosVolumeRoute()')),end=source.indexOf('  createPageVolumePrototype();',start),boundary=source.slice(start,end);
test('route-applied source values reach the inspector before renderer construction',()=>{const sourceControls={temperature:2202.4,shape:'ring',resolution:64},display={temperature:1900,shape:'',resolution:96},before=structuredClone(sourceControls);vm.runInNewContext(boundary,{updateVolumeControlLabels:()=>{},flameInspector:{sync:()=>Object.assign(display,sourceControls)}});assert.deepEqual(display,sourceControls);assert.deepEqual(sourceControls,before,'projection must never edit the loaded source');});
