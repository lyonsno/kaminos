// kaminos-test: node
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeRegionState, regionSummary} from '../earth-gpu/regions.mjs';
import {makeFineJob, solveFineJob} from '../earth-gpu/local-refinement.mjs';

const makeTray=()=>makeRegionState({
  compaction:true,mixing:true,worked:true,gritCount:272,samplesPerRegion:12,
});

test('an explicit Earth return cannot silently seed a different specimen',async()=>{
  const {default:earth}=await import('../experiments/grist-mixing.experiment.mjs');
  const open=(inputs,value)=>earth.create({inputs,bench:{read:async()=>value},
    host:{scene:{open(){throw Error('started a new tray');}}}});
  await assert.rejects(open({returnToEarth:true}),/No saved Earth specimen/);
  await assert.rejects(open({returnToEarth:true},{schema:'unknown'}),/Unsupported Earth/);
  await assert.rejects(open({returnToEarth:true,worked:true}),/separate from a setup/);
  await assert.rejects(open({},{schema:'unknown'}),/started a new tray/);
  await assert.rejects(open({worked:true,clay:true,clodPair:true},{schema:'unknown'}),/started a new tray/);
  for(const flag of ['true',1,false,null])await assert.rejects(open({returnToEarth:flag}),/returnToEarth must be true/);
});

const camera=()=>({schema:'kaminos.workbench-scene-view.v0',position:[1,2,3],target:[0,0,0],up:[0,1,0],
  zoom:1,fov:42,near:.05,far:200});
const lifted=async()=>{
  const {EARTH_SCHEMA,PHYSICS_SCHEMA}=await import('../experiments/grist-bench.mjs');
  return {schema:EARTH_SCHEMA,view:camera(),step:122,inputs:{worked:true,clay:true,clodPair:true},
    physics:{schema:PHYSICS_SCHEMA,physicalSteps:122,lastTool:[0,0,0,0],controls:{gripGain:1,gripDelta:[0,.005,0],strength:.7,breakability:1,pickup:1,clayCohesion:1.6}},
    objects:Object.fromEntries(['root','tray','tool','grip'].map(name=>[name,{position:[0,0,0],quaternion:[0,0,0,1],scale:[1,1,1]}])),
    fine:{groups:[],unfinished:[]},inspection:{scale:.5,shapingView:camera(),
      source:{schema:'kaminos.grist-worked-integral.v1',config:{triangles:5,step:122},packed:{triangleCount:5}}}};
};

test('Earth bench and chooser open the pressed example only on a genuinely empty bench',async()=>{
  const {default:earth}=await import('../experiments/grist-mixing.experiment.mjs');
  const example={worked:true,clay:true,clodPair:true,lifted:true,paused:true,clayCohesion:1.6};
  const open=(route,read,updates)=>earth.create({...route,bench:{read},updateInputs:inputs=>updates.push(inputs),
    host:{scene:{open(){throw Error('reached scene');}}}});
  for(const route of [{fromChooser:true,inputs:{}},{inputs:{earthBench:true}}]){
    const updates=[];
    await assert.rejects(open(route,async()=>undefined,updates),/reached scene/);
    assert.deepEqual(updates,[example]);
    for(const invalid of [null,{schema:'unknown'}]){
      await assert.rejects(open(route,async()=>invalid,updates),/Unsupported Earth/);
    }
    await assert.rejects(open(route,async()=>{throw Error('storage unavailable');},updates),/storage unavailable/);
    assert.equal(updates.length,1);
    // No frozen inspection can mask a failed live continuation in this check.
    const saved=await lifted();
    delete saved.inspection;
    await assert.rejects(open(route,async()=>saved,updates),/reached scene/);
    assert.deepEqual(updates,[example,{returnToEarth:true}]);
  }
  await assert.rejects(open({inputs:example},()=>assert.fail('a named example read the bench'),[]),/reached scene/);
});

test('Earth bench links cannot silently replace a named setup or explicit restore',async()=>{
  const {default:earth}=await import('../experiments/grist-mixing.experiment.mjs');
  const open=inputs=>earth.create({inputs,bench:{read:()=>assert.fail('ambiguous route read the bench')},
    host:{scene:{open(){throw Error('started a new tray');}}}});
  for(const invalid of [null,[],false,'earth',42])await assert.rejects(open(invalid),/Earth inputs must be an object/);
  await assert.rejects(open({earthBench:true,lifted:true}),/separate from a setup/);
  await assert.rejects(open({earthBench:true,returnToEarth:true}),/separate from a setup/);
  for(const flag of ['true',1,false,null])await assert.rejects(open({earthBench:flag}),/earthBench must be true/);
});

test('Earth leaves distinguish deliberate work from a settling example, including after restart',async()=>{
  const {earthVisit}=await import('../experiments/grist-bench.mjs');
  const {Object3D}=await import('../lib/three.webgpu.js');
  const tool=new Object3D(),writes=[];
  const open=restored=>earthVisit({objects:{tool},restored,save:async replace=>{writes.push(replace);}});
  const fresh=open(false);
  fresh.observe();fresh.observe();
  await fresh.leave();
  assert.deepEqual(writes,[]);
  tool.position.y-=1;
  fresh.observe();
  tool.position.y+=1; // a live stroke can end where it started
  await fresh.leave();
  assert.deepEqual(writes,[false]);
  const saved=open(true);
  saved.edit();
  await saved.leave('discard');
  assert.deepEqual(writes,[false]);
  await saved.leave();
  assert.deepEqual(writes,[false,true]);
  const restarted=open(false);
  restarted.observe();
  await restarted.leave();
  assert.deepEqual(writes,[false,true]);
  restarted.edit();
  await restarted.leave();
  await open(false).leave('save');
  assert.deepEqual(writes,[false,true,false,true]);
});

test('a failed first save leaves a comparison protected until explicitly replaced',async()=>{
  const {earthVisit}=await import('../experiments/grist-bench.mjs');
  const writes=[];
  const visit=earthVisit({objects:{},save:async replace=>{
    writes.push(replace);
    if(!replace)throw Error('already saved');
  }});
  visit.edit();
  await assert.rejects(visit.leave(),/already saved/);
  await assert.rejects(visit.leave(),/already saved/);
  await visit.leave('save');
  await visit.leave();
  assert.deepEqual(writes,[false,false,true,true]);
});

test('fresh Earth writes claim a slot and keep the original failure on an interrupted open',async t=>{
  const {earthBench}=await import('../experiments/grist-bench.mjs');
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  t.after(()=>{
    if(descriptor)Object.defineProperty(globalThis,'indexedDB',descriptor);
    else delete globalThis.indexedDB;
  });
  // Exercise local handling of an abort. The Workbench browser run covers IndexedDB itself.
  let failure,stored;
  const db={open(){
    const request={result:{close(){},transaction(){
      const tx={objectStore:()=>({
        add(){tx.error={name:'ConstraintError'};queueMicrotask(()=>tx.onabort());},
        put(value){stored=value;queueMicrotask(()=>tx.oncomplete());return {result:'earth'};},
      })};
      return tx;
    }}};
    queueMicrotask(()=>{if(failure){request.error=null;request.onerror();}else request.onsuccess();});
    return request;
  }};
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:db});
  const bench=earthBench();
  await assert.rejects(bench.write(123,{replace:false}),/already has a save/);
  assert.equal(stored,undefined);
  await bench.write(122);
  assert.equal(stored,122);
  failure=true;
  await assert.rejects(bench.write(124,{replace:false}),/Could not open Earth storage/);
});

test('sparse camera coordinates cannot enter either saved view',async()=>{
  const {checkSavedEarth,checkContinuation}=await import('../experiments/grist-bench.mjs');
  for(const key of ['position','target','up']){
    const saved=await lifted();
    delete saved.view[key][1];
    assert.throws(()=>checkSavedEarth(structuredClone(saved)),/Earth camera/,key);
    saved.view=camera();
    delete saved.inspection.shapingView[key][1];
    checkSavedEarth(saved);
    assert.throws(()=>checkContinuation(structuredClone(saved)),/shaping camera/,key);
  }
});

test('sparse controls or object coordinates fail before live scene acquisition',async()=>{
  const {default:earth}=await import('../experiments/grist-mixing.experiment.mjs');
  const {checkContinuation}=await import('../experiments/grist-bench.mjs');
  const saved=await lifted();
  checkContinuation(saved);
  delete saved.inspection;
  let opened=0;
  for(const [edit,error] of [
    [s=>delete s.physics.controls.gripDelta[1],/grip controls/],
    [s=>delete s.physics.lastTool[1],/previous tool/],
    [s=>delete s.objects.tool.quaternion[1],/tool quaternion/],
    [s=>{s.objects.grip.position='abc';},/grip position/],
    [s=>{s.autoPose={position:[0,,0],radius:.0034};},/tool pose/],
  ]){
    const specimen=structuredClone(saved);
    edit(specimen);
    await assert.rejects(earth.create({inputs:{returnToEarth:true},bench:{read:async()=>structuredClone(specimen)},
      host:{scene:{open(){opened++;throw Error('opened scene');}}}}),error);
  }
  assert.equal(opened,0);
});

test('a retained fine grain needs all three local coordinates before a live return',async()=>{
  const {default:earth}=await import('../experiments/grist-mixing.experiment.mjs');
  const {checkContinuation,checkSavedEarth}=await import('../experiments/grist-bench.mjs');
  const saved=await lifted();
  const state=makeRegionState({...saved.inputs,compaction:true,mixing:true,samplesPerRegion:96});
  const body=state.attachments[0].body;
  saved.fine.groups=solveFineJob(makeFineJob(state,null,[],new Set([body])));
  const child=saved.fine.groups[0].children[0];
  assert.equal(child.id,body*8);
  checkContinuation(saved);
  for(const edit of [
    children=>delete children[0].local[1],
    children=>{children[0].local='abc';},
    children=>delete children[1],
    children=>{children[7]=null;},
    children=>{children[0].local[2]=Infinity;},
    children=>{children[0].local[1]=Number.MAX_VALUE;},
    children=>{children[2].radius=NaN;},
  ]){
    const copy=structuredClone(saved);
    edit(copy.fine.groups[0].children);
    const invalid=structuredClone(copy);
    checkSavedEarth(invalid);
    assert.throws(()=>checkContinuation(invalid),/saved fine grain/);
    delete invalid.inspection;
    let opened=0;
    await assert.rejects(earth.create({inputs:{returnToEarth:true},bench:{read:async()=>invalid},
      host:{scene:{open(){opened++;throw Error('live scene acquired');}}}}),/saved fine grain/);
    assert.equal(opened,0);
  }
});

test('an incomplete saved inspection cannot borrow the current camera',async()=>{
  const {checkSavedEarth}=await import('../experiments/grist-bench.mjs');
  for(const key of Object.keys(camera())){
    const specimen=await lifted();
    delete specimen.view[key];
    assert.throws(()=>checkSavedEarth(specimen),/Earth camera/,key);
  }
});

test('a broken shaping camera leaves a valid orbit but no live return',async()=>{
  const {checkSavedEarth,checkContinuation}=await import('../experiments/grist-bench.mjs');
  for(const invalid of [{near:undefined},{target:[NaN,0,1]},{up:[0,0,0]},{fov:180},{position:[0,0,0]},{far:.05}]){
    const specimen=await lifted();
    Object.assign(specimen.inspection.shapingView,invalid);
    checkSavedEarth(specimen);
    assert.throws(()=>checkContinuation(specimen),/shaping camera/);
  }
});

test('a missing held control is refused before acquiring a live scene',async()=>{
  const {default:earth}=await import('../experiments/grist-mixing.experiment.mjs');
  const specimen=await lifted();
  delete specimen.inspection;
  delete specimen.physics.controls;
  let opened=0;
  await assert.rejects(earth.create({inputs:{returnToEarth:true},bench:{read:async()=>specimen},
    host:{scene:{open(){opened++;throw Error('opened scene');}}}}),/controls/);
  assert.equal(opened,0);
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
