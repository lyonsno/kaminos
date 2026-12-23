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
