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

test('a periodic refinement window adds unknowns only to upper rows and preserves physical volume', async () => {
 const base={...options,periodicXZ:true,cooling:0,contraction:0,damage:false,gravity:0,damping:0};
 const window={windowCells:3,windowX:2,windowZ:1};
 const local=thermalConfig({...base,...window});
 assert.equal(local.count,4*22*22+4*8*8);
 assert.ok(local.gridNodes>thermalConfig(base).gridNodes);
 assert.ok(local.gridNodes<thermalConfig({...base,windowCells:8}).gridNodes);
 assert.throws(()=>thermalConfig({...base,...window,windowX:6}),/window/i);
 await withKaminosGpu(async({device})=>{
  const solver=await createThermalMpm({device,options:{...base,...window}});
  try{
   const before=(await solver.snapshot()).particles;
   let mass=0,heat=0;
   for(let i=0;i<before.length;i+=PARTICLE_WORDS){
    const x=before[i+36],y=before[i+37],z=before[i+38],m=before[i+3];
    const hx=y<5?1:x>=5&&x<8?.25:.5, hz=y<5?1:z>=4&&z<7?.25:.5;
    assert.equal(m,.5*hx*hz);mass+=m;
    before[i+4]=.04;
    before[i+7]=.2+.02*(x+z-6)+.15*Number(y<5);heat+=m*before[i+7];
   }
   assert.equal(mass,256);
   device.queue.writeBuffer(solver.particles,0,before);solver.advance(1);
   const {particles:a,state}=await solver.snapshot();assert.equal(state.fault,null);
   let afterHeat=0,interior=0;
   for(let i=0;i<a.length;i+=PARTICLE_WORDS){
    afterHeat+=a[i+3]*a[i+7];assert.ok(Math.abs(a[i+4]-.04)<.00035);
    if(a[i+37]===5.25&&[36,38].every(k=>a[i+k]>4.5&&a[i+k]<9.5)){
     assert.ok(Math.abs(a[i+7]-before[i+7]-.003*.6*4*.15)<2e-6);interior++;
    }
   }
   assert.ok(interior>0);assert.ok(Math.abs(afterHeat-heat)<.0001);
  }finally{solver.dispose();}
 });
});

test('a pulse crosses the lateral refinement transition and loads the rock beneath the window',async()=>{
 await withKaminosGpu(async({device})=>{
  const solver=await createThermalMpm({device,options:{...options,windowX:2,windowZ:1,windowCells:3,
   periodicXZ:true,damage:false,cooling:0,contraction:0,gravity:0,damping:0}});
  try{
   for(const vertical of [false,true]){
    for(const reverse of [false,true]){
     solver.reset();
     const {particles}=await solver.snapshot();
     function sample(i){
      const x=particles[i+36],y=particles[i+37],z=particles[i+38];
      const plane=vertical?5:4.5, distance=(vertical?y:x)-plane;
      const along=vertical?x:y;
      return {distance,near:(vertical || x<4.5 || x>5) && Math.abs(distance)<1.25 && z>4.5 && z<6.5 && along>5.5 && along<6.8};
     }
     let initial=0;
     for(let i=0;i<particles.length;i+=PARTICLE_WORDS){
      const {distance,near}=sample(i);
      if(near && (distance>0)===reverse){
       particles[i+6]=.09;initial+=particles[i+3]*.09;
      }
     }
     assert.ok(initial>.01);device.queue.writeBuffer(solver.particles,0,particles);
     solver.advance(1);const {particles:a,state}=await solver.snapshot();assert.equal(state.fault,null);
     let total=0,receiver=0;
     for(let i=0;i<a.length;i+=PARTICLE_WORDS){
      const momentum=a[i+3]*a[i+6],{distance,near}=sample(i);total+=momentum;
      if(near && (distance>0)!==reverse)receiver+=momentum;
     }
     assert.ok(receiver>initial*.015);assert.ok(Math.abs(total-initial)<.0005);
    }
   }
  }finally{solver.dispose();}
 });
});
