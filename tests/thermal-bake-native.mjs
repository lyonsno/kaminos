// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {createThermalMpm} from '../experiments/thermal-jointing/mpm-solver.mjs';

test('a frozen-load equilibrium trial distinguishes force from motion and restores its complete material state', async()=>{
 await withKaminosGpu(async({device})=>{
  const options={particlesPerAxis:6,thicknessPoints:4,fixedBase:false,boxWalls:false,gridPadding:1,
   cooling:3,contraction:0,gravity:0,damageOnset:2};
  const sim=await createThermalMpm({device,options,bake:true});
  try{
   assert.equal(typeof sim.bake?.probe,'function','frozen-load probe must be available');
   sim.advance(4);
   const saved=await sim.snapshot();
   sim.restore(saved);
   sim.bake.begin();
   const quiet=await sim.bake.probe();
   assert.ok(quiet.forceRms<.003,JSON.stringify(quiet));
   sim.setOptions({gravity:.2});
   const loaded=await sim.bake.probe();
   assert.ok(Math.abs(loaded.forceRms-.2)<.003,JSON.stringify(loaded));
   sim.bake.heat(5);sim.bake.relax(3,.01,8);
   const trial=await sim.snapshot();
   assert.equal(trial.state.completedSteps,9,'only heat ticks advance physical time');
   sim.setOptions({gravity:0});sim.restore(saved);
   const back=await sim.snapshot();
   assert.deepEqual(back.particles,saved.particles);
   assert.equal(back.state.completedSteps,4);
   assert.equal(back.state.time,saved.state.time);
   assert.throws(()=>sim.restore({...saved,particles:saved.particles.subarray(1)}));
  }finally{sim.dispose();}
 });
});

test('frozen load acceptance records current strain energy and hands off a resting body',async()=>{
 await withKaminosGpu(async({device})=>{
  const sim=await createThermalMpm({device,options:{particlesPerAxis:6,thicknessPoints:4,fixedBase:false,boxWalls:false,damageOnset:100},bake:true});
  try{
   const initial=await sim.snapshot();
   // Uniformly strain the free specimen. Boundary nodes must carry force even before it moves.
   for(let i=0;i<initial.particles.length;i+=44)initial.particles[i+8]=1.05;
   sim.restore(initial);sim.bake.begin();
   assert.ok((await sim.bake.probe(1e-9)).forceRms>.01,'elastic force cannot vanish with the pseudo-time step');
   sim.bake.relax(1,.01,2);
   const moving=await sim.snapshot();assert.ok(moving.particles.some((x,i)=>i%44===4&&x!==0));
   sim.bake.accept();const resting=await sim.snapshot();
   for(let i=0;i<resting.particles.length;i+=44){
    const p=resting.particles.subarray(i,i+44);
    assert.ok(p[33]>0);assert.deepEqual([...p.slice(4,7)],[0,0,0]);
    assert.ok(p.slice(20,32).every(x=>x===0));
   }
   sim.restore(initial);sim.bake.begin();await sim.bake.probe();sim.bake.accept();
   const immediate=await sim.snapshot();
   const J=1.05,expected=10*(Math.pow(J,-2/3)*(J*J+2)-3)+25*(.5*(J*J-1)-Math.log(J));
   assert.ok(Math.abs(immediate.particles[33]-expected)<1e-4,'save final F even on immediate acceptance');
   sim.advance(1);const next=await sim.snapshot();
   assert.ok(next.particles[33]>=immediate.particles[33]);assert.equal(next.state.fault,null);
  }finally{sim.dispose();}
 });
});
