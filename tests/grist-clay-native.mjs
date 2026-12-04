// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRegionState} from '../earth-gpu/regions.mjs';
import {createRegionSolver} from '../earth-gpu/region-solver.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import * as integral from '../earth-gpu/worked-earth-integral.mjs';

test('free clay crumbs acquire several contacts, carry a load, tear and form new contacts',async()=>{
 await withKaminosGpu(async({device})=>{
  const state=makeRegionState({compaction:true,mixing:true,worked:true,clay:true,samplesPerRegion:8});
  assert.ok(state.clayCrumbCount>3,'clay phase must contain free cohesive crumbs');
  const [a,b,c]=[0,1,2].map(x=>state.mineralCount+x);
  const y=.012,z=.006,x=-.005;
  const solver=await createRegionSolver({device,state,gravity:0,iterations:4});
  const writes=(id,p)=>{
   const offset=id*24;
   device.queue.writeBuffer(solver.bodies,offset*4,new Float32Array([...p,state.floats[offset+3],0,0,0,1,0,0,0,state.floats[offset+11],0,0,0,state.floats[offset+15]]));
  };
  const advance=async steps=>{
   assert.equal(solver.advance({steps}),true);
   await solver.wait();
   return solver.capture();
  };
  const bonds=current=>integral.readClayBonds(current).filter(row=>row.a===a&&(row.b===b||row.b===c));
  const position=(current,id)=>Array.from(current.floats.subarray(id*24,id*24+3));
  const reach=id=>state.floats[a*24+11]+state.floats[id*24+11];
  async function press(){
   for(let step=0;step<16;step++){
    writes(a,[x,y,z]);
    writes(b,[x+reach(b)*.95,y,z]);
    writes(c,[x,y,z+reach(c)*.95]);
    await advance(1);
   }
   return solver.capture();
  }
  try{
   writes(a,[x,y,z]);writes(b,[x+.003,y,z]);writes(c,[x,y,z+.003]);
   assert.equal(bonds(await advance(10)).length,0,'separated crumbs cannot bind');
   let live=await press();
   assert.deepEqual(bonds(live).map(row=>row.b).sort((u,v)=>u-v),[b,c],'two simultaneous new neighbors carry the work');
   const before=position(live,b)[0];
   for(let step=1;step<=8;step++){
    writes(a,[x-step*.000023,y,z]);
    live=await advance(1);
   }
   assert.ok(position(live,b)[0]<before-.000055,'the new connection pulls an unforced crumb');
   assert.equal(bonds(live).length,2);
   writes(a,[x-.003,y,z]);
   live=await advance(1);
   assert.equal(bonds(live).length,0,'extension fractures the formed bridges');
   await advance(26);
   live=await press();
   assert.equal(bonds(live).length,2,'contact after fracture is able to form new bridges');
   solver.control({clayCohesion:0});
   assert.equal(bonds(await advance(1)).length,0,'dry control drops the cohesive links');
   solver.restart();
   assert.equal(integral.readClayBonds(await solver.capture()).length,0);
  }finally{solver.dispose();}
 },{onEvidence:e=>assert.equal(e.authority,'hardware-execution')});
});
