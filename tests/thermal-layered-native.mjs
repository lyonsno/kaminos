// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import {createThermalMpm, thermalConfig, PARTICLE_WORDS} from '../experiments/thermal-jointing/mpm-solver.mjs';
import {withKaminosGpu} from '../tools/shader-herder.mjs';

const options = {particlesPerAxis: 16, thicknessPoints: 8, fineLayers: 4, boxWalls: false, fixedBase: false};
test('a fine skin and coarse substrate cover the same physical slab with fewer unknowns', () => {
 const uniform = thermalConfig({...options, fineLayers: 0});
 const band = thermalConfig(options);
 assert.equal(band.count, 4*16*16 + 4*8*8);
 assert.ok(band.gridNodes < uniform.gridNodes);
 assert.equal(thermalConfig({...options, periodicXZ:true}).gridSize, 8);
});
test('the mixed-resolution interface conserves heat and transmits a mechanical impulse in both directions', async () => {
 await withKaminosGpu(async ({device}) => {
  for (const periodicXZ of [false,true]) {
   const solver = await createThermalMpm({device, options:{...options, periodicXZ, damage:false, cooling:0, gravity:0, contraction:0, damping:0}});
   try {
    for (const driveUpper of [true,false]) {
     solver.reset();
     const {particles} = await solver.snapshot();
     let initialHeat=0, initialMomentum=0, mass=0;
     for (let i=0;i<particles.length;i+=PARTICLE_WORDS) {
      const upper=particles[i+37]>=5;
      particles[i+7]=Number(upper);
      particles[i+4]=Number(upper===driveUpper)*.06;
      mass+=particles[i+3]; initialHeat+=particles[i+3]*particles[i+7]; initialMomentum+=particles[i+3]*particles[i+4];
     }
     assert.equal(mass,256);
     device.queue.writeBuffer(solver.particles,0,particles);
     solver.advance(1);
     const after=await solver.snapshot();
     assert.equal(after.state.fault,null);
     let heat=0, momentum=0, received=0;
     for(let i=0;i<particles.length;i+=PARTICLE_WORDS){
      const a=after.particles, m=a[i+3]; heat+=m*a[i+7];momentum+=m*a[i+4];
      if((a[i+37]>=5)!==driveUpper)received+=m*a[i+4];
     }
     assert.ok(Math.abs(initialHeat-heat)<.0001);
     assert.ok(received>.01);
     assert.ok(Math.abs(initialMomentum-momentum)<.003);
    }
   } finally {solver.dispose();}
  }
 });
});
test('heat and motion cross both periodic seams of the fine and coarse layers', async()=>{
 await withKaminosGpu(async({device})=>{
  for(const periodicXZ of [false,true]){
   const solver=await createThermalMpm({device,options:{...options,periodicXZ,cooling:0,contraction:0,damage:false}});
   try {
    for(const axis of [0,2]){
     solver.reset();
     const {particles}=await solver.snapshot();
     for(let i=0;i<particles.length;i+=PARTICLE_WORDS){
      const low=particles[i+36+axis]<4;
      particles[i+7]=Number(low);particles[i+4+axis]=.03*Number(low);
     }
     device.queue.writeBuffer(solver.particles,0,particles);solver.advance(1);
     const after=await solver.snapshot();assert.equal(after.state.fault,null);
     for(const y of [3.75,6.25]){
      let receivedHeat=0,receivedMomentum=0;
      for(let i=0;i<particles.length;i+=PARTICLE_WORDS){
       if(particles[i+37]!==y||particles[i+36+axis]<10)continue;
       receivedHeat+=after.particles[i+7];receivedMomentum+=after.particles[i+4+axis];
      }
      if(periodicXZ){assert.ok(receivedHeat>0);assert.ok(receivedMomentum>0);}
      else{assert.equal(receivedHeat,0);assert.equal(receivedMomentum,0);}
     }
    }
   }finally{solver.dispose();}
  }
 });
});
test('mixed heat faces transfer normal heat and preserve an interior lateral temperature ramp',async()=>{
 await withKaminosGpu(async({device})=>{
  const solver=await createThermalMpm({device,options:{...options,cooling:0,contraction:0,damage:false}});
  try{
   for(const horizontal of [true,false]){
    solver.reset();const {particles}=await solver.snapshot();
    for(let i=0;i<particles.length;i+=PARTICLE_WORDS){
     particles[i+7]=horizontal?.25+.02*(particles[i+36]+particles[i+38]-6):Number(particles[i+37]<5);
    }
    device.queue.writeBuffer(solver.particles,0,particles);solver.advance(1);
    const after=await solver.snapshot();assert.equal(after.state.fault,null);
    let sampled=0;
    for(let i=0;i<particles.length;i+=PARTICLE_WORDS){
     if(particles[i+37]!==5.25||[36,38].some(k=>particles[i+k]<5||particles[i+k]>9))continue;
     sampled++;
     if(horizontal)assert.ok(Math.abs(after.particles[i+7]-particles[i+7])<1e-6);
     else assert.ok(after.particles[i+7]>.001);
    }
    assert.ok(sampled>0);
   }
  }finally{solver.dispose();}
 });
});
