// kaminos-test: node
import test from 'node:test';import assert from 'node:assert/strict';
import {reconstructionSourceChanges,createReconstructionControlLock} from '../src/volume-reconstruction-pause.mjs';
test('held filter inputs are distinct from sampling, mode and simulation inputs',()=>{
 const c={raySteps:2,integralReconstruction:'combined',reconstructionWindow:3};
 assert.deepEqual(reconstructionSourceChanges(c,{...c,reconstructionWindow:2,reconstructionEdges:'image'}),[]);
 assert.deepEqual(reconstructionSourceChanges(c,{...c,raySteps:3}),['raySteps']);
 assert.deepEqual(reconstructionSourceChanges(c,{...c,integralReconstruction:'off'}),['integralReconstruction']);
 assert.deepEqual(reconstructionSourceChanges(c,{...c,reconstructionFresh:false}),['reconstructionFresh']);
});
test('disabled availability is visible, repeated synchronization is stable and release restores existing conditions',()=>{
 const make=(id,disabled=false)=>({id,disabled,title:'original',dataset:{},closest:()=>null});
 const count=make('selected-volume-steps');count.dataset.authoringAlias='volume-steps';const unavailable=make('volume-history-influence',true),radius=make('volume-reconstruction-radius'),play=make('volume-viewer-play'),resume=make('volume-reconstruction-pause');
 const lock=createReconstructionControlLock({querySelectorAll:()=>[count,unavailable,radius,play,resume]});lock.sync(true);
 assert.equal(count.disabled,true);assert.equal(count.dataset.reconstructionLocked,'true');assert.match(count.title,/Resume/);assert.equal(radius.disabled,false);assert.equal(play.disabled,true);assert.equal(resume.disabled,false);
 lock.sync(true);lock.sync(false);assert.equal(count.disabled,false);assert.equal(count.title,'original');assert.equal(unavailable.disabled,true);assert.equal(play.disabled,false);assert.equal(count.dataset.reconstructionLocked,undefined);
});
test('only controls that affect the selected comparison view remain enabled',async()=>{
 const {syncReconstructionFilterAvailability,RECONSTRUCTION_FILTER_CONTROLS}=await import('../src/volume-reconstruction-pause.mjs');
 const fields=Object.fromEntries(Object.values(RECONSTRUCTION_FILTER_CONTROLS).map(id=>[id,{disabled:false}])),document={getElementById:id=>fields[id]};
 syncReconstructionFilterAvailability(document,'spatial',{reconstructionWindow:3,reconstructionRadius:1,reconstructionEdges:'off'});
 assert.equal(fields['volume-reconstruction-window'].disabled,true);assert.equal(fields['volume-reconstruction-edge'].disabled,true);assert.equal(fields['volume-reconstruction-radius'].disabled,false);
 syncReconstructionFilterAvailability(document,'temporal',{reconstructionWindow:1,reconstructionRadius:1,reconstructionEdges:'image'});
 assert.equal(fields['volume-reconstruction-window'].disabled,false);assert.equal(fields['volume-reconstruction-response'].disabled,true);assert.equal(fields['volume-reconstruction-edges'].disabled,true);
});

test('viewport playback changes preserve particle observations while real source edits still invalidate them',()=>{
 const before={lookFreeze:0,raySteps:8,radius:1,resolution:8,renderScale:.5};
 const options={consumer:'particles',acquisitionMode:1};
 assert.deepEqual(reconstructionSourceChanges(before,{...before,lookFreeze:1},options),[],
  'Pause must preserve the particle population instead of changing its source generation');
 assert.deepEqual(reconstructionSourceChanges({...before,lookFreeze:1},before,options),[],'Play preserves the held population');
 assert.deepEqual(reconstructionSourceChanges(before,{...before,lookFreeze:1,resolution:12},options),['resolution']);
 assert.deepEqual(reconstructionSourceChanges(before,{...before,raySteps:24},options),[]);
 assert.deepEqual(reconstructionSourceChanges(before,{...before,renderScale:.75},options),[]);
 assert.deepEqual(reconstructionSourceChanges(before,{...before,lookFreeze:1}),['lookFreeze'],'ordinary reconstruction keeps its own source policy');
});
