// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRegionState} from '../earth-gpu/regions.mjs';
import {createRegionSolver} from '../earth-gpu/region-solver.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

test('under gravity the ten dry layers carry the overlying clods',async()=>{
 await withKaminosGpu(async({device})=>{
  const state=makeRegionState({compaction:true,mixing:true,worked:true,clay:true,deepWorked:true,samplesPerRegion:96});
  const solver=await createRegionSolver({device,state});
  try{
   solver.control({clayCohesion:0,strength:0});
   solver.advance({steps:44});
   await solver.wait();
   const {floats}=await solver.capture();
   const layerMeans=Array(10).fill(0),counts=Array(10).fill(0);
   for(const [i,node] of state.material.nodes.entries()){
    const layer=Math.floor(node.region/9);
    layerMeans[layer]+=floats[(i+state.grainCount)*24+1]*1000;
    counts[layer]++;
   }
   layerMeans.forEach((_,i)=>{layerMeans[i]/=counts[i];});
   assert.ok(layerMeans[9]>14 && layerMeans.every((y,i)=>i===0||y-layerMeans[i-1]>.9),
    'Layer centers in millimeters: '+layerMeans.map(v=>v.toFixed(2)).join(', '));
  }finally{solver.dispose();}
 },{onEvidence:e=>assert.equal(e.authority,'hardware-execution')});
});

test('two unjoined clods can be pressed and lifted by the upper edge',async()=>{
 const state=makeRegionState({compaction:true,mixing:true,worked:true,clay:true,clodPair:true,samplesPerRegion:96});
 assert.equal(state.regionCount,2);
 assert.equal(state.connections.length,0,'no prepared seam can carry the lower clod');
 assert.ok(state.grips.length>0 && state.grips.every(g=>state.material.nodes[g.node-state.grainCount].region===1));
});

test('working a damp join lifts more of the lower clod than a light touch or a dry press',async()=>{
 await withKaminosGpu(async({device})=>{
  const state=makeRegionState({compaction:true,mixing:true,worked:true,clay:true,clodPair:true,samplesPerRegion:96});
  const solver=await createRegionSolver({device,state});
  async function lift(cohesion,depth){
   solver.restart();
   solver.control({clayCohesion:cohesion});
   let last=0;
   for(const [target,steps] of [[0,8],[-depth,20],[-depth,16],[0,12],[.0028,36],[.005,30]]){
    for(let s=1;s<=steps;s++){
     solver.control({gripDelta:[0,last+(target-last)*s/steps,0]});
     solver.advance(); await solver.wait();
    }
    last=target;
   }
   const snap=await solver.capture();
   const heights=state.material.nodes.flatMap(({region},i)=>region===0?[snap.floats[(state.grainCount+i)*24+1]*1000]:[]);
   return heights.reduce((a,b)=>a+b)/heights.length;
  }
  try{
   const dry=await lift(0,.001),light=await lift(1.6,.0001),pressed=await lift(1.6,.001);
   assert.ok(dry<1.6 && pressed>dry+.65 && pressed>light+.45,
    'Lower-clod mean height after the same edge lift (mm): '+JSON.stringify({dry,light,pressed}));
  }finally{solver.dispose();}
 },{onEvidence:e=>assert.equal(e.authority,'hardware-execution')});
});
