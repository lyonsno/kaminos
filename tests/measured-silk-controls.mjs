// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {silkSettings} from '../measured-silk-controls.mjs';
test('silk controls preserve the conventional lobes and reject invalid edits atomically',()=>{
 const accepted=silkSettings({angle:45,pbr:{anisotropy:.95,sheenColor:'#ff1166',clearcoat:.3}});
 assert.equal(accepted.pbr.anisotropy,.95);assert.equal(accepted.pbr.clearcoat,.3);assert.equal(accepted.angle,45);
 for(const patch of [{lightPolar:90},{angle:NaN},{mode:'unknown'},{playing:'yes'},{pbr:{roughness:-1}},{pbr:{sheenColor:'red'}},{pbr:{unrecognizedLobe:1}}])assert.throws(()=>silkSettings({...accepted,...patch,pbr:{...accepted.pbr,...patch.pbr}}));
 assert.equal(accepted.pbr.roughness,.42);
});

test('a fitted silk can be selected at the exact centered measured view',()=>{
 const current=silkSettings({mode:'learned',lighting:'room',carrier:'sphere',angle:-90,spherePole:'gallery'});
 assert.equal(current.mode,'learned');
 assert.equal(current.angle,-90);
});
