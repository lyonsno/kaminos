// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import {makeRegionState} from '../earth-gpu/regions.mjs';
import {createRegionSolver} from '../earth-gpu/region-solver.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

test('a cold clay join holds the same load for a tick, releases freely and can still restart',async()=>{
 await withKaminosGpu(async({device})=>{
  const setup={compaction:true,mixing:true,worked:true,clay:true,clodPair:true,samplesPerRegion:96};
  const state=makeRegionState(setup);
  const tool={position:[-.0086,.0065,0],radius:.0034};
  let solver=await createRegionSolver({device,state});
  async function step(steps=1){
   assert.ok(solver.advance({steps,tool}));
   await solver.wait();
  }
  const mean=(s,region)=>{
   const y=s.material.nodes.filter(n=>n.region===region).map(n=>n.p[1]*1000);
   return y.reduce((a,b)=>a+b,0)/y.length;
  };
  async function continuePress(){
   await step();
   const held=await solver.capture();
   solver.control({gripGain:0});
   await step(24);
   return [held,await solver.capture()];
  }
  try{
   solver.control({clayCohesion:1.6,pickup:1.35,breakability:.8,strength:1.2});
   let last=0;
   for(const [target,count] of [[0,8],[-.001,20],[-.001,16],[0,12],[.0028,36],[.005,30]]){
    for(let i=1;i<=count;i++){
     solver.control({gripDelta:[0,last+(target-last)*i/count,0]});
     await step();
    }
    last=target;
   }
   const saved=structuredClone(await solver.capture());
   assert.ok(mean(saved,0)>2,'the pressed lower clod must carry real load');
   assert.deepEqual(saved.controls?.gripDelta,[0,.005,0],'held displacement must survive capture');
   const baseline=await continuePress();
   solver.dispose();
   solver=await createRegionSolver({device,state:makeRegionState(setup),checkpoint:saved});
   const restored=await solver.capture();
   for(const key of ['physicalSteps','floats','linkWords','tets','controls','lastTool'])
    assert.deepEqual(restored[key],saved[key],key);
   const continued=await continuePress();
   for(const i of [0,1]){
    assert.equal(continued[i].physicalSteps,baseline[i].physicalSteps);
    for(const region of [0,1]){
     const delta=Math.abs(mean(continued[i],region)-mean(baseline[i],region));
     assert.ok(delta<.05,'clod '+region+' differs by '+delta+' mm at step '+continued[i].physicalSteps);
    }
   }
   assert.ok(mean(continued[0],1)-mean(continued[1],1)>.2,'upper edge must fall on release');
   solver.restart();
   const fresh=await solver.capture();
   assert.equal(fresh.physicalSteps,0);
   assert.deepEqual(fresh.floats,state.floats);
   assert.deepEqual(fresh.linkWords,state.linkWords);
   assert.equal(fresh.controls.gripGain,1);
   await assert.rejects(createRegionSolver({device,state,checkpoint:{...saved,linkWords:saved.linkWords.slice(16)}}),/linkWords/);
   await assert.rejects(createRegionSolver({device,state,checkpoint:{...saved,controls:{...saved.controls,gripDelta:undefined}}}),/grip/i);
  }finally{solver.dispose();}
 },{onEvidence:e=>assert.equal(e.authority,'hardware-execution')});
});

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
