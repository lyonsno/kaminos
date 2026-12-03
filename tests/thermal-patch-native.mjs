// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {withKaminosGpu} from '../tools/shader-herder.mjs';
import {createThermalMpm, PARTICLE_WORDS} from '../experiments/thermal-jointing/mpm-solver.mjs';

test('the cooling patch follows reference material when the transfer lattice shifts', async () => {
 const material={particlesPerAxis:8,thicknessPoints:5,boxWalls:false,fixedBase:false,
  cooling:16,coolingVariation:1,variation:0,exposureScale:.5,exposureOffsetX:1,exposureOffsetZ:-1.875};
 await withKaminosGpu(async ({device})=>{
  const run=async gridPhase=>{
   const solver=await createThermalMpm({device,options:{...material,gridPhase}});
   try {
    const initial=await solver.snapshot();
    solver.advance(1);
    const cooled=await solver.snapshot();
    assert.equal(cooled.state.fault,null);
    assert.equal(cooled.state.completedSteps,1);
    return {initial:initial.particles,cooled:cooled.particles};
   } finally {solver.dispose();}
  };
  const a=await run(0),b=await run(.5);
  for(let i=0;i<a.initial.length;i+=PARTICLE_WORDS){
   assert.equal(a.initial[i],a.initial[i+36]);
   assert.equal(b.initial[i],a.initial[i]+.5);
   assert.equal(b.initial[i+2],a.initial[i+2]+.5);
   assert.deepEqual(a.initial.subarray(i+36,i+39),b.initial.subarray(i+36,i+39));
   assert.equal(a.initial[i+32],1);
   assert.equal(a.cooled[i+7],b.cooled[i+7]);
   if(a.initial[i+37]!==5.25){assert.equal(a.cooled[i+7],1);continue;}
   const x=3+(a.initial[i+36]-3)*.5+1, z=3+(a.initial[i+38]-3)*.5-1.875;
   const exposure=1+(Math.sin(1.87*x+.71*z)+Math.sin(-.63*x+1.53*z+.8)+Math.sin(1.29*x-1.11*z+1.9))/3;
   assert.ok(Math.abs(a.cooled[i+7]-(1-.003*16*exposure))<2e-6);
  }
 });
});
