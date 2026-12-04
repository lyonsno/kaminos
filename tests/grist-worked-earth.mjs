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

test('an inverted captured tet keeps its damp material in the frozen integral',async()=>{
  const {prepareWorkedIntegral}=await import('../earth-gpu/worked-earth-integral.mjs');
  const state=makeTray();
  state.physicalSteps=54;
  const ids=state.attachments[0].nodeIds;
  const position=state.floats.slice(ids[0]*24,ids[0]*24+3);
  state.floats.set(state.floats.subarray(ids[1]*24,ids[1]*24+3),ids[0]*24);
  state.floats.set(position,ids[1]*24);
  const before=state.floats.slice();
  const source=prepareWorkedIntegral(state);
  assert.ok(source.config.reconstructedFrames>0);
  assert.equal(source.config.fineGrains,state.sampleCount*8);
  const parent=state.attachments[0].body;
  const child=source.triangles.find(t=>t.identity==='fine:'+parent*8);
  assert.ok(child);
  assert.ok(child.a.every((value,i)=>Math.abs(value/100-before[parent*24+i])<before[parent*24+11]*3));
  assert.deepEqual(state.floats,before);
});

test('the larger tray increases area, wet material and grit at the same clod and packet scale',()=>{
  const small=makeTray();
  const large=makeRegionState({compaction:true,mixing:true,worked:true,largeWorked:true,samplesPerRegion:12});
  assert.equal(large.regionCount,25);
  assert.equal(large.sampleCount,25*small.samplesPerRegion);
  assert.deepEqual(large.patchPitch,small.patchPitch);
  assert.ok(large.width>small.width&&large.depth>small.depth);
  assert.ok(large.referenceMatrixMass>2.6*small.referenceMatrixMass);
  assert.ok(large.mobileCount>2.6*small.mobileCount);
  assert.equal(large.bindings.length,large.mineralCount);
  for(let body=0;body<large.mobileCount;body++){
    const offset=body*24,f=large.floats;
    const reach=Math.max(Math.abs(f[offset+16])+f[offset+11],Math.abs(f[offset+17])+f[offset+15]);
    assert.ok(Math.abs(f[offset])+reach<large.width/2);
    assert.ok(Math.abs(f[offset+2])+reach<large.depth/2);
  }
});

test('inspection progress records actual relaxation steps and completed geometry',async()=>{
  const {prepareWorkedIntegral}=await import('../earth-gpu/worked-earth-integral.mjs');
  const state=makeTray();
  state.physicalSteps=37;
  const progress=[];
  const source=prepareWorkedIntegral(state,[],undefined,event=>progress.push(event));
  const work=progress.filter(event=>event.stage==='relaxing');
  assert.deepEqual(work.map(event=>event.completed),Array.from({length:11},(_,i)=>i));
  assert.ok(work.every(event=>event.total===10&&event.packets===state.sampleCount));
  assert.equal(progress[0]?.stage,'planning');
  assert.deepEqual(progress.at(-1),{
    stage:'geometry',completed:state.grainCount,total:state.grainCount,triangles:source.triangles.length,
  });
});

test('a packed integral rejects mismatched material references before GPU upload',async()=>{
  const {SurfaceTeacher}=await import('../surface-teacher.mjs');
  const {packSurfaceTriangles}=await import('../scene-light-visibility.mjs');
  const triangles=[{a:[0,0,0],b:[1,0,0],c:[0,1,0],materialIndex:1}];
  const packed=packSurfaceTriangles(triangles,2);
  const materials=[{color:[.5,.5,.5],roughness:.9,metalness:0}];
  const teacher={buffer(){assert.fail('invalid material reached GPU upload');}};
  for(const source of [{triangles},{packed}]){
    assert.throws(()=>SurfaceTeacher.prototype.setScene.call(teacher,{...source,materials}),
      /each triangle must address an existing material/);
  }
});

test('deep worked clay has ten charges in the shallow tray footprint and load paths between layers',()=>{
  const setup={compaction:true,mixing:true,worked:true,clay:true,samplesPerRegion:12};
  const shallow=makeRegionState(setup);
  const deep=makeRegionState({...setup,deepWorked:true});
  assert.deepEqual([deep.width,deep.depth],[shallow.width,shallow.depth]);
  assert.equal(deep.regionCount,10*shallow.regionCount);
  assert.equal(deep.sampleCount,10*shallow.sampleCount);
  assert.equal(deep.mobileCount,10*shallow.mobileCount);
  assert.equal(deep.clayCrumbCount,10*shallow.clayCrumbCount);
  assert.ok(Math.abs(regionSummary(deep).matrixMass/shallow.referenceMatrixMass-10)<.04);
  const top=Math.max(...deep.material.nodes.map(({p})=>p[1]));
  assert.ok(top>.020 && top<deep.trayWallHeight);
  assert.ok(deep.preparationHeight>deep.trayWallHeight);
  const layers=deep.regionCount/shallow.regionCount;
  const vertical=deep.bands.filter(({a,b})=>b-a===shallow.regionCount);
  assert.equal(vertical.length,(layers-1)*shallow.regionCount);
  assert.ok(vertical.every(({count})=>count>=4));
  for(const {start,count} of deep.ingredients.slice(0,-1)){
    let lowest=Infinity,highest=-Infinity;
    for(let body=start;body<start+count;body++){
      const o=body*24,f=deep.floats;
      const r=Math.max(Math.abs(f[o+16])+f[o+11],Math.abs(f[o+17])+f[o+15]);
      lowest=Math.min(lowest,f[o+1]);
      highest=Math.max(highest,f[o+1]);
      assert.ok(Math.abs(f[o])+r<deep.width/2&&Math.abs(f[o+2])+r<deep.depth/2);
      assert.ok(f[o+1]>r);
    }
    assert.ok(lowest<.003 && highest>.020);
  }
  const faceBands=new Set(deep.faceBands);
  assert.ok(vertical.every(band=>faceBands.has(deep.bands.indexOf(band))));
});
