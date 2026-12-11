// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import experiment from '../experiments/grist-basalt-front.experiment.mjs';

test('shore exposure removes rock before the first local break and follows the incident direction', async () => {
 await withKaminosGpu(async ({device}) => {
  let root, tile, view, selected, saved;
  const session = {redraw(){},setView(next){view=next;},readView(){return view;},dispose(){},attach(group){root=group;tile=group.children[0];return {id:'stone'};}};
  const host = {scene:{open:async()=>session,select:id=>{selected=id;},renderer:()=>({backend:{device}})}};
  const scene = await experiment.create({host,record(){},updateInputs:inputs=>{saved=inputs;}});
  function volume() {
   const a=tile.geometry.getAttribute('position').array;
   let six=0;
   for(let i=0;i<a.length;i+=9){
    const [ax,ay,az,bx,by,bz,cx,cy,cz]=a.subarray(i,i+9);
    six+=ax*(by*cz-bz*cy)+ay*(bz*cx-bx*cz)+az*(bx*cy-by*cx);
   }
   return Math.abs(six/6);
  }
  try {
   assert.equal(selected,'stone','the coastal rock must own the native inspector');
   const pristine=volume();
   const mild=await scene.operations.configure({storm:.35});
   const rubbed=volume();
   assert.ok(rubbed<pristine-1e-4,'exposed rock must lose measurable geometric volume');
   assert.equal(mild.coast.chippedColumns.length,0);
   const threshold=1/Math.max(...mild.coast.columns.map(c=>c.flux));
   await scene.operations.configure({storm:threshold*.999});
   const justBefore=volume();
   const first=await scene.operations.configure({storm:threshold*1.001});
   assert.ok(first.coast.chippedColumns.length>0);
   assert.ok(justBefore-volume()>pristine-rubbed,'releasing a lip removes more rock than the initial gentle wear');
   const heavy=await scene.operations.configure({storm:2});
   assert.equal(saved.storm,2);
   assert.deepEqual(saved.view,view);
   assert.ok(volume()<rubbed);
   assert.ok(heavy.coast.chippedColumns.length>0 && heavy.coast.chippedColumns.length<heavy.columns);
   const reversed=await scene.operations.configure({bearing:210});
   assert.notDeepEqual(reversed.coast.chippedColumns,heavy.coast.chippedColumns);
   assert.equal(saved.bearing,210);
   await scene.operations.inspectExchange('below');
   assert.equal(saved.mode,'First exchange');
   assert.deepEqual(saved.view,view);
   assert.deepEqual(scene.snapshotInputs(),saved);
   await scene.operations.configure({storm:0,section:64,terraced:true,mode:'Basalt'});
   assert.equal(volume(),pristine);
   root.position.set(2,.4,-1);
   root.quaternion.setFromAxisAngle(root.up,.4);
   root.scale.setScalar(1.25);
   scene.operations.frame();
   const navigated={...view,position:[5,5,8],target:[2,.5,-1],zoom:1.4};
   session.setView(navigated);
   assert.equal(typeof scene.operations.saveView,'function','the inspected camera needs an explicit shareable save');
   scene.operations.saveView();
   const setup=JSON.parse(JSON.stringify(saved));
   assert.deepEqual(setup.transform.position,[2,.4,-1]);
   assert.deepEqual(setup.view,navigated);
   const reopened=await experiment.create({host,inputs:setup,record(){},updateInputs(){}});
   try{
    assert.deepEqual(root.position.toArray(),setup.transform.position);
    assert.deepEqual(root.quaternion.toArray(),setup.transform.quaternion);
    assert.deepEqual(root.scale.toArray(),setup.transform.scale);
    assert.deepEqual(view,setup.view);
   }finally{await reopened.dispose();}
  } finally {await scene.dispose();}
 });
});
