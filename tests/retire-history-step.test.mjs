// kaminos-test: node
// Removing a light that retires its history waits for an undo or redo that is still being replayed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {composeSceneSteps} from '../src/scene-steps/compose.mjs';
import {bindingsFrom} from '../src/workbench-host/compose.mjs';
import * as module from '../src/scene-steps/retire-history.step.mjs';

test('only a handle that retires its history waits for the replay',async()=>{
  const order=[];let replayed;const edits={waitForReplay:()=>new Promise(resolve=>{replayed=()=>{order.push('replayed');resolve();};})};
  const steps=composeSceneSteps({contributions:[{source:'retire-history.step.mjs',module}],bind:bindingsFrom({scenePlacementTools:{edits}}),failed:error=>{throw error;}});
  const host=steps.sceneHost({removeObject(handle){order.push('removed '+handle.id);return handle.id;}});
  assert.equal(await host.removeObject({id:'rock'}),'rock');assert.equal(replayed,undefined);
  const lamp=host.removeObject({id:'lamp',retireHistory:true});await null;assert.deepEqual(order,['removed rock']);
  replayed();assert.equal(await lamp,'lamp');assert.deepEqual(order,['removed rock','replayed','removed lamp']);
});
