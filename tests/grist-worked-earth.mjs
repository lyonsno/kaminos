// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeRegionState, regionSummary} from '../earth-gpu/regions.mjs';
import {makeFineJob, solveFineJob} from '../earth-gpu/local-refinement.mjs';

const makeTray=()=>makeRegionState({
  compaction:true,mixing:true,worked:true,gritCount:272,samplesPerRegion:12,
});

test('worked tray has separate compactable clods and initially free mineral grains',()=>{
  const state=makeTray();
  assert.ok(state.regionCount>1);
  assert.ok(state.bands.length>0);
  assert.equal(state.attachments.length,state.regionCount*12);
  assert.equal(state.bindings.length,state.mineralCount);
  const words=new Uint32Array(state.linkWords.buffer);
  for(const [index,link] of state.bindings.entries()){
    assert.equal(words[link*16],index);
    assert.equal(words[link*16+5],3);
    assert.equal(words[link*16+6],0);
  }
  for(const tet of state.material.tets){
    assert.equal(tet.packing,1);
    assert.ok(tet.ids.every(id=>state.material.nodes[id].region===tet.group));
  }
  assert.ok(Math.abs(regionSummary(state).matrixMass-state.referenceMatrixMass)<1e-9);
});

test('the frozen solve visits the full damp tray and includes every loose ingredient',()=>{
  const state=makeTray();
  const job=makeFineJob(state,null);
  assert.deepEqual(job.parents.map(p=>p.body),state.attachments.map(a=>a.body));
  assert.equal(new Set(job.obstacles.map(o=>o.body)).size,state.mobileCount);
  const solved=solveFineJob(job);
  assert.equal(solved.length,state.attachments.length);
  for(const [index,group] of solved.entries()){
    assert.equal(group.body,state.attachments[index].body);
    assert.equal(group.children.length,8);
    assert.equal(group.children.reduce((sum,child)=>sum+child.mass,0),state.floats[group.body*24+23]);
  }
});

test('the integral source names the frozen clock and represents the whole tray exactly once',async()=>{
  const {prepareWorkedIntegral}=await import('../earth-gpu/worked-earth-integral.mjs');
  const state=makeTray();
  state.physicalSteps=37;
  // Rig one known binding in the frozen GPU layout. The native test exercises acquisition.
  const words=new Uint32Array(state.linkWords.buffer);
  words[state.bindings[0]*16+1]=state.attachments[0].body;
  words[state.bindings[0]*16+6]=1;
  const source=prepareWorkedIntegral(state,[]);
  assert.equal(source.config.step,37);
  assert.equal(source.config.regions,state.regionCount);
  assert.equal(source.config.refinedParents,state.attachments.length);
  assert.equal(source.config.fineGrains,state.attachments.length*8);
  assert.equal(source.config.mobileGrains,state.mobileCount);
  assert.equal(source.config.embeddedGrains,1);
  assert.deepEqual(source.config.bindings,[{grain:0,body:state.attachments[0].body}]);
  assert.ok(source.triangles.some(t=>t.identity==='tray:floor'));
  assert.ok(source.triangles.some(t=>t.identity==='grit:0:0'));
  assert.equal(new Set(source.triangles.filter(t=>t.identity.startsWith('fine:')).map(t=>t.identity)).size,
    state.attachments.length*8);
});

test('a frozen source with an unusable material frame fails instead of dropping part of the tray',()=>{
  const state=makeTray();
  const ids=state.attachments[0].nodeIds;
  state.floats.set(state.floats.subarray(ids[0]*24,ids[0]*24+3),ids[1]*24);
  assert.throws(()=>makeFineJob(state,null),/invalid frozen frame/);
});
