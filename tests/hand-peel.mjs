// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';

test('the Workbench hand peel frees a different piece when the same lip is pulled around opposite sides of the pin',async()=>{
  const definitions=await readdir(new URL('../experiments/',import.meta.url));
  assert.ok(definitions.includes('enamel-hand-peel.experiment.json'),'Workbench has no hand-pullable enamel specimen');
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  function strip(side){
    const sheet=createSheet();
    const lip=sheet.nearestLip(0,.53);
    assert.ok(lip>=0);
    assert.equal(sheet.grab(sheet.pin),false,'bonded paint cannot be grabbed through the surface');
    assert.ok(sheet.grab(lip));
    sheet.pull([side*.63,.85,-.56]);
    const removed=sheet.release();
    assert.ok(removed.length>4,'a connected piece must come away');
    assert.ok(sheet.cells[sheet.pin].bonded && !sheet.cells[sheet.pin].removed);
    assert.ok(removed.every(i=>sheet.cells[i].removed));
    assert.equal(sheet.grab(lip),false);
    return new Set(removed);
  }
  const a=strip(-1), b=strip(1);
  assert.ok([...a].filter(i=>!b.has(i)).length+[...b].filter(i=>!a.has(i)).length>4,'the gesture changes the outline');
});

test('making only the buried pin weak changes how far the same pull disbonds paint',async()=>{
  const {createSheet,weatheredBond}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const result=[true,false].map(keepPin=>{
    const s=createSheet((x,z,variation)=>{
      const bond=weatheredBond(x,z,variation);
      if(!keepPin&&bond.threshold===.22)bond.threshold=.002;
      return bond;
    });
    const seated=s.cells.filter(c=>c.bonded).length;
    assert.ok(s.grab(s.nearestLip(0,.53)));
    s.pull([-.63,.85,-.56]);s.release();
    return {pin:s.cells[s.pin].bonded,released:seated-s.cells.filter(c=>c.bonded).length};
  });
  assert.deepEqual(result.map(r=>r.pin),[true,false]);
  assert.ok(result[1].released>result[0].released);
});

test('collinear pointer subdivision preserves torn and adhesive bonds',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const run=count=>{
    const s=createSheet();s.grab(s.nearestLip(0,.53));
    for(let i=1;i<=count;i++)s.pull([-.63,.85,-.56].map(v=>v*i/count));
    return [s.release().sort((a,b)=>a-b),s.cells.filter(c=>!c.bonded).map(c=>c.id),s.seams.map(e=>e.broken)];
  };
  assert.deepEqual(run(9),run(1));
});

test('fresh specimen checkpoints a released tear before replacing it and respects a failed checkpoint',async()=>{
  const {default:hand}=await import('../experiments/enamel-hand-peel.experiment.mjs');
  let hold=true;
  const session={attach:()=>({id:'hand'}),setView(){},readView:()=>({fov:41}),redraw(){},dispose(){}};
  const host={scene:{open:()=>session,rendering:()=>({renderer:{domElement:{style:{}}}})},controls:{}};
  const study=await hand.create({host,record(){},updateInputs(){}});
  try{
    const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
    const lip=createSheet().nearestLip(0,.53);
    assert.equal(study.operations.grab(lip),true);
    study.operations.pull([-.63,.85,-.56]);study.operations.release();
    assert.ok(study.read().removed>0);
    const worked=study.snapshotInputs();
    let saved;
    host.controls.beforeFreshSpecimen=id=>{
      assert.equal(id,hand.id);
      if(hold)throw Error('storage blocked');
      saved=study.snapshotInputs();
    };
    assert.throws(()=>study.operations.reset(),/storage blocked/);
    assert.deepEqual(study.snapshotInputs(),worked);
    hold=false;study.operations.reset();
    assert.deepEqual(saved,worked);
    assert.equal(study.read().removed,0);
  }finally{await study.dispose();}
});

test('Paint shows catchable edges as a separate guide, following the panel and the next tear',async()=>{
  const {default:hand}=await import('../experiments/enamel-hand-peel.experiment.mjs');
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {Scene}=await import('../lib/three.webgpu.js');
  const scene=new Scene();
  let specimen,guide,tick;
  const session={
    attach(root,{presentation}){scene.add(root);if(presentation)guide=root;else specimen=root;return {id:root.uuid};},
    setView(){},readView:()=>({fov:43}),redraw(){},dispose(){scene.clear();},onFrame(fn){tick=fn;},
  };
  const host={scene:{open:()=>session,rendering:()=>({renderer:{domElement:{style:{}}}})}};
  const start=inputs=>hand.create({host,inputs,record(){},updateInputs(){}});
  let study=await start();
  try{
    assert.ok(guide?.visible,'the first pull needs a visible hint before any pointer event');
    assert.equal(guide.parent,scene);
    assert.equal(guide.material.depthTest,true);
    assert.equal(guide.material.depthWrite,false);
    const outline=()=>Array.from(guide.geometry.attributes.position.array);
    const initial=outline();
    assert.ok(initial.length>0);
    specimen.position.x=.25;specimen.rotation.y=.45;tick();scene.updateMatrixWorld();
    assert.ok(guide.matrixWorld.equals(specimen.matrixWorld));
    specimen.visible=false;tick();assert.equal(guide.visible,false);
    specimen.visible=true;tick();assert.equal(guide.visible,true);
    const first=study.snapshotInputs();
    study.operations.showGrips(false);
    assert.equal(guide.visible,false);
    assert.deepEqual(study.snapshotInputs(),first);
    study.operations.showGrips(true);
    assert.ok(study.operations.grab(createSheet().nearestLip(0,.53)));
    assert.equal(guide.visible,false);
    study.operations.pull([-.63,.85,-.56]);study.operations.release();
    assert.ok(guide.visible);
    const worked=outline();
    assert.notDeepEqual(worked,initial);
    const inputs=study.snapshotInputs();
    await study.dispose();study=await start(inputs);
    assert.deepEqual(outline(),worked);
    study.operations.reset();assert.deepEqual(outline(),initial);
  }finally{await study.dispose();}
});

test('grips agree with direct facets and the partial loose area on either side of a tear',async()=>{
  const {createSheet}=await import('../experiments/coating-peel/hand-sheet.mjs');
  const {gripMap}=await import('../experiments/coating-peel/hand-grips.mjs');
  const s=createSheet(),lip=s.nearestLip(0,.53);
  for(const torn of [false,true]){
    if(torn){s.grab(lip);s.pull([-.63,.85,-.56]);s.release();}
    const map=gripMap(s);
    let partial=0;
    for(const c of s.cells){
      const results=[c.c,...c.rest].map(({x,z})=>{
        const picked=map.pick(c.id,{x:(x+1.03)/2.06,y:(z+.76)/1.52});
        let expected=null;
        if(s.canGrab(c))expected=c.id;
        else if(!c.removed&&!c.bonded){
          const other=s.cells[s.nearestLip(x,z)];
          if(other&&Math.hypot(other.c.x-x,other.c.z-z)<.066)expected=other.id;
        }
        assert.equal(picked,expected,'material pick on facet '+c.id);
        return picked;
      });
      if(results.includes(null)&&results.some(i=>i!==null))partial++;
    }
    assert.ok(partial>0,'the grab area cuts across loose triangles');
  }
});
