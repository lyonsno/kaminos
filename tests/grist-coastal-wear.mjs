// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {basaltSeed,basaltAreaTargets} from '../earth-gpu/basalt-seed.mjs';
import {bakeJunctionFront} from '../earth-gpu/junction-front.mjs';
import {frontSurface} from '../earth-gpu/junction-section.mjs';
import experiment from '../experiments/grist-basalt-front.experiment.mjs';

import {BoxGeometry} from '../lib/three.webgpu.js';
import {weatherCoast} from '../earth-gpu/coastal-wear.mjs';

function volumeOf(vertices) {
 let six=0;
 for(let i=0;i<vertices.length;i+=9){
  const [ax,ay,az,bx,by,bz,cx,cy,cz]=vertices.subarray(i,i+9);
  six+=ax*(by*cz-bz*cy)+ay*(bz*cx-bx*cz)+az*(bx*cy-by*cx);
 }
 return Math.abs(six/6);
}

test('shore exposure removes rock before the first local break and follows the incident direction', async () => {
 await withKaminosGpu(async ({device}) => {
  let root, tile, view, selected, saved;
  const session = {redraw(){},setView(next){view=next;},readView(){return view;},dispose(){},attach(group){root=group;tile=group.children[0];return {id:'stone'};}};
  const host = {scene:{open:async()=>session,select:id=>{selected=id;},renderer:()=>({backend:{device}})}};
  const scene = await experiment.create({host,record(){},updateInputs:inputs=>{saved=inputs;}});
  const volume=()=>volumeOf(tile.geometry.getAttribute('position').array);
  try {
   assert.equal(selected,'stone','the coastal rock must own the native inspector');
   const pristine=volume();
   const mild=await scene.operations.configure({storm:.35});
   const rubbed=volume();
   assert.ok(rubbed<pristine-1e-4,'exposed rock must lose measurable geometric volume');
   assert.equal(mild.coast.chippedColumns.length,0);
   // The second wave sees the abrasion left by the first. Predict its first
   // event from the incoming work on that wave, before any lip breaks.
   const firstCrest=await scene.operations.configure({storm:1});
   const next=await scene.operations.configure({storm:1.01});
   assert.equal(next.coast.chippedColumns.length,0);
   const threshold=1+Math.min(...next.coast.columns.filter(c=>c.flux>0).map(c=>(1-firstCrest.coast.columns[c.id].dose)/c.flux));
   assert.ok(threshold>1.01&&threshold<2);
   await scene.operations.configure({storm:threshold*.999});
   const justBefore=volume();
   const first=await scene.operations.configure({storm:threshold*1.001});
   assert.ok(first.coast.chippedColumns.length>0);
   const justAfter=volume();
   assert.ok(justBefore-justAfter>pristine-rubbed,'releasing a lip removes more rock than the initial gentle wear');
   const heavy=await scene.operations.configure({storm:2});
   assert.equal(saved.storm,2);
   assert.deepEqual(saved.view,view);
   assert.ok(volume()<justAfter);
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

// Looking from +X, a taller lip screens the entire rear ledge. Both widths
// fracture on the first crest. Only the thin lip loses its landward edge.
function shelf(width) {
 function block(x,w,h){
  const box=new BoxGeometry(w,h,1).translate(x+w/2,h/2,0).toNonIndexed();
  const xyz=box.getAttribute('position').array;
  box.dispose();return xyz;
 }
 const positions=new Float32Array([...block(0,1,1),...block(1,width,1.08)]);
 return {positions,colors:new Float32Array(positions.length).fill(.3),
  columns:new Uint32Array([0,12,0,1, 12,12,1,1]),
  shoreWalls:new Float32Array([1,0,-.08,1, 1,0,1,1]),
  // Endpoints on this rim, then on the matching neighbor rim, in their own charts.
  shoreRims:new Float32Array([1,1,-.5,1, 1,1,.5,0, 1,1.08,-.5,0, 1,1.08,.5,0,
    1+width,1.08,-.5,-1, 1+width,1.08,.5,0, 0,0,0,0, 0,0,0,0])};
}

test('a broken lip exposes the rear ledge only on the next wave and only where the cut reaches it',async()=>{
 await withKaminosGpu(async({device})=>{
  const run=(surface,storm)=>weatherCoast(device,surface,{storm,bearing:0,spacing:1});
  const narrow=shelf(.2),wide=shelf(.8);
  const first=await run(narrow,1),second=await run(narrow,2),blocked=await run(wide,2);
  assert.deepEqual(first.coast.chippedColumns,[1]);
  assert.equal(first.coast.columns[0].dose,0,'no wave work through the intact lip, even on the crest that breaks it');
  assert.ok(second.coast.columns[0].dose>0);
  assert.equal(second.coast.columns[0].neighbor,1);
  assert.equal(blocked.coast.columns[1].chipped,true);
  assert.equal(blocked.coast.columns[0].dose,0,'a missing seaward corner cannot lower the whole upstream column');
  const rear=surface=>surface.positions.subarray(0,9*surface.columns[1]);
  assert.deepEqual(rear(first),rear(narrow));
  assert.deepEqual(rear(blocked),rear(wide));
  assert.ok(volumeOf(rear(second))<1-1e-5,'the newly exposed ledge must lose actual volume');
  assert.deepEqual((await run(narrow,1)).positions,first.positions,'replaying an earlier exposure restores both stones');
 });
});

test('the new fracture face closes the cut with the opposite edge winding',async()=>{
 await withKaminosGpu(async({device})=>{
  const box=new BoxGeometry(1,1,1).translate(0,.5,0).toNonIndexed();
  const positions=box.getAttribute('position').array;
  const surface={positions,colors:new Float32Array(positions.length).fill(.3),columns:new Uint32Array([0,12,0,4]),
   shoreRims:new Float32Array(64),
   shoreWalls:new Float32Array([1,0,1,1, 0,1,1,1, -1,0,1,1, 0,-1,1,1])};
  for(let i=3;i<64;i+=16)surface.shoreRims[i]=-1;
  const result=await weatherCoast(device,surface,{storm:2,bearing:30,spacing:1});
  assert.deepEqual(result.coast.chippedColumns,[0]);
  const edges=new Map(),vertices=result.positions;
  const volume=volumeOf(vertices);
  assert.ok(volume>0 && volume<volumeOf(positions),'the clipped box must retain a solid after losing rock');
  const vertex=i=>[0,1,2].map(k=>Math.round(vertices[i+k]*1e5)).join(',');
  for(let i=0;i<vertices.length;i+=9){
   for(let k=0;k<3;k++){
    const a=vertex(i+3*k),b=vertex(i+3*((k+1)%3));
    if(a===b)continue;
    const key=a<b?a+'|'+b:b+'|'+a;
    edges.set(key,(edges.get(key)??0)+(a<b?1:-1));
   }
  }
  assert.ok([...edges.values()].every(v=>v===0),'each boundary segment must have an oppositely wound counterpart');
  box.dispose();
 });
});

test('the developed coast loses its shelter across a real joint and the next wave wears that ledge',async()=>{
 await withKaminosGpu(async({device})=>{
  const history=await bakeJunctionFront(device,basaltSeed,{steps:280,sidePreference:.45,targetAreas:basaltAreaTargets(basaltSeed,.55)});
  const source=frontSurface(basaltSeed,history);
  const run=(storm,surface=source)=>weatherCoast(device,surface,{storm,bearing:270,spacing:1});
  const stone=(s,id)=>s.positions.subarray(9*s.columns[4*id],9*(s.columns[4*id]+s.columns[4*id+1]));
  const before=await run(8),broken=await run(9),struck=await run(10),later=await run(18);
  assert.equal(broken.coast.columns.length,16);
  assert.equal(before.coast.columns[4].chipped,false);
  assert.equal(broken.coast.columns[4].chipped,true);
  assert.ok(volumeOf(stone(broken,4))<volumeOf(stone(before,4))-.04);
  assert.equal(broken.coast.columns[8].dose,0);
  assert.deepEqual(stone(broken,8),stone(source,8));
  const rear=struck.coast.columns[8];
  assert.equal(rear.neighbor,4);
  assert.equal(rear.firstExposure,9);
  assert.ok(rear.dose>.1 && !rear.chipped);
  assert.equal(rear.unshieldedFlux,rear.flux);
  assert.ok(volumeOf(stone(struck,8))<volumeOf(stone(broken,8))-.001);
  assert.equal(later.coast.columns[8].chipped,true);
  assert.ok(volumeOf(stone(later,8))<volumeOf(stone(struck,8))-.1);
  // Hold just this blocker at pristine height for its downstream neighbor.
  // All other cuts (including the blocker's own fracture) still run.
  const held={...source,shoreRims:source.shoreRims.slice()};
  for(let j=source.columns[34];j<source.columns[34]+source.columns[35];j++){
   if(held.shoreRims[16*j+3]===4)held.shoreRims[16*j+3]=-1;
  }
  const control=await run(10,held);
  assert.deepEqual(stone(control,4),stone(struck,4));
  assert.equal(control.coast.columns[8].dose,0);
  assert.deepEqual(stone(control,8),stone(source,8));
 });
});

test('a weak swell cannot group the first wave after a break into the same sheltered interval',async()=>{
 await withKaminosGpu(async({device})=>{
  const bearing=Math.acos(.013)*180/Math.PI;
  const run=storm=>weatherCoast(device,shelf(.2),{storm,bearing,spacing:1});
  const broken=await run(77),next=await run(78);
  assert.ok(broken.coast.columns[1].chipped);
  assert.equal(broken.coast.columns[0].dose,0);
  assert.ok(next.coast.columns[0].dose>0);
  assert.equal(next.coast.columns[0].firstExposure,77);
 });
});
