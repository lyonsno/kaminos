// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {mapVolumeControlValues} from './helpers/volume-control-values.mjs';
test('live occupancy threshold enters the actual cockpit control snapshot',()=>{
 const inputs={'volume-steps':24,'volume-occupancy-skip':0.7,'volume-occupancy-threshold':0.125};
 const snapshot=mapVolumeControlValues(inputs);
 assert.equal(snapshot.occupancySkip,0.7);assert.equal(snapshot.occupancyThreshold,0.125);
 assert.equal(mapVolumeControlValues({...inputs,'volume-occupancy-threshold':0.25}).occupancyThreshold,0.25);
 assert.equal(snapshot.fireScale,1);
});
