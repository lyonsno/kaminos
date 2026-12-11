// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {BoxGeometry} from '../lib/three.webgpu.js';
import {weatherCoast} from '../earth-gpu/coastal-wear.mjs';
import experiment from '../experiments/grist-basalt-front.experiment.mjs';

function enclosedVolume(vertices) {
 let six=0;
 for(let i=0;i<vertices.length;i+=9){
  const [ax,ay,az,bx,by,bz,cx,cy,cz]=vertices.subarray(i,i+9);
  six+=ax*(by*cz-bz*cy)+ay*(bz*cx-bx*cz)+az*(bx*cy-by*cx);
 }
 return Math.abs(six/6);
}

test('shore exposure removes rock before the first local break and follows the incident direction', async () => {
 await withKaminosGpu(async ({device}) => {
  let tile;
  const session = {redraw(){},setView(){},dispose(){},attach(group){tile=group.children[0];return {id:'stone'};}};
  const host = {scene:{open:async()=>session,renderer:()=>({backend:{device}})}};
  const scene = await experiment.create({host,record(){},updateInputs(){}});
  const volume=()=>enclosedVolume(tile.geometry.getAttribute('position').array);
  try {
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
   const justAfter=volume();
   assert.ok(justBefore-justAfter>pristine-rubbed,'releasing a lip removes more rock than the initial gentle wear');
   const heavy=await scene.operations.configure({storm:2});
   assert.ok(volume()<justAfter);
   assert.ok(heavy.coast.chippedColumns.length>0 && heavy.coast.chippedColumns.length<heavy.columns);
   const reversed=await scene.operations.configure({bearing:210});
   assert.notDeepEqual(reversed.coast.chippedColumns,heavy.coast.chippedColumns);
   await scene.operations.configure({storm:0});
   assert.equal(volume(),pristine);
  } finally {await scene.dispose();}
 });
});

test('the new fracture face closes the cut with the opposite edge winding',async()=>{
 await withKaminosGpu(async({device})=>{
  const box=new BoxGeometry(1,1,1).translate(0,.5,0).toNonIndexed();
  const positions=box.getAttribute('position').array;
  const surface={positions,colors:new Float32Array(positions.length).fill(.3),columns:new Uint32Array([0,12,0,4]),
   shoreWalls:new Float32Array([1,0,1,1, 0,1,1,1, -1,0,1,1, 0,-1,1,1])};
  const result=await weatherCoast(device,surface,{storm:2,bearing:30,spacing:1});
  assert.deepEqual(result.coast.chippedColumns,[0]);
  const edges=new Map(),vertices=result.positions;
  const volume=enclosedVolume(vertices);
  assert.ok(volume>0 && volume<enclosedVolume(positions),'the clipped box must retain a solid after losing rock');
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
