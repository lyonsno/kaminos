// kaminos-test: node
import assert from 'node:assert/strict';
import test from 'node:test';
import { withKaminosGpu } from '../tools/shader-herder.mjs';
import { createThermalMpm, thermalConfig, PARTICLE_WORDS } from '../experiments/thermal-jointing/mpm-solver.mjs';

const specimen = {
  planeStrain: true, particlesPerAxis: 8, thicknessPoints: 6, starterDepth: 1,
  variation: 0, boxWalls: false, fixedBase: true, gridPadding: 2,
  frontSpeed: 16, frontThickness: .85, contraction: .1, toughness: .12,
  damageOnset: .5, phaseIterations: 10, damping: .4,
};

test('the reduced section and full periodic slab allocate distinct particle and grid extents', () => {
  const section = thermalConfig(specimen);
  const slab = thermalConfig({ ...specimen, transversePoints: 6 });
  assert.equal(section.depthPoints, 1);
  assert.equal(section.gridDepth, 1);
  assert.equal(section.count, 48);
  assert.equal(slab.depthPoints, 6);
  assert.equal(slab.gridDepth, 3);
  assert.equal(slab.count, 6 * section.count);
  assert.equal(slab.gridNodes, 3 * section.gridNodes);
  assert.throws(() => thermalConfig({ ...specimen, transversePoints: 5 }), /transverse/);
  assert.throws(() => thermalConfig({ ...specimen, starterDepth: 1e-46 }), /[Ss]tarter cut/);
  assert.throws(() => thermalConfig({ ...specimen, starterDepth: 3 - 1e-9 }), /[Ss]tarter cut/);
});

test('the section reproduces the slab under diffuse thermal softening', async () => {
  await withKaminosGpu(async ({ device }) => {
    const section=await createThermalMpm({device,options:specimen});
    let slab;
    try {
      slab=await createThermalMpm({device,options:{...specimen,transversePoints:6}});
      const initial=await section.snapshot();
      assert.equal(initial.state.count,48);
      assert.ok(initial.particles.some((value,index)=>index%PARTICLE_WORDS===32 && value<.4));
      assert.ok(initial.particles.some((value,index)=>index%PARTICLE_WORDS===32 && value===1));
      const bottomCut = [3, 4].map(x => x * PARTICLE_WORDS + 32);
      for (const index of bottomCut) assert.equal(initial.particles[index], 1);
      section.advance(48);
      slab.advance(48);
      const a=await section.snapshot(), b=await slab.snapshot();
      assert.equal(a.state.fault,null);
      assert.equal(b.state.fault,null);
      assert.equal(a.state.completedSteps,48);
      assert.equal(b.state.completedSteps,48);
      assert.equal(a.state.time,b.state.time);
      assert.equal(a.state.mechanicalRoute,'mpm-plane-strain-section');
      assert.equal(b.state.mechanicalRoute,'mpm-plane-strain-periodic-slab');
      const columns=[0,1,4,5,7,8,9,12,13,32,33];
      for(let i=0;i<a.state.count;i++){
        const j=i*PARTICLE_WORDS;
        for(let z=0;z<6;z++){
          const k=(i+z*a.state.count)*PARTICLE_WORDS;
          assert.equal(b.particles[k+2],b.particles[k+38],'reference transverse coordinate');
          assert.equal(b.particles[k+6],0,'zero transverse velocity');
          assert.equal(b.particles[k+18],1,'total transverse stretch');
          for (const shear of [10, 14, 16, 17]) {
            assert.equal(b.particles[k + shear], 0, 'no transverse shear');
          }
          for(const column of columns) {
            const observed=b.particles[k+column], expected=a.particles[j+column];
            assert.ok(Math.abs(observed-expected)<.003, `field ${column} at particle ${i}/${z}: ${observed} vs ${expected}`);
          }
        }
      }
      for (const index of bottomCut) assert.ok(a.particles[index] < .35, 'diffuse loading damages points below the starter band');
      assert.ok(a.particles.some((value,index)=>index%PARTICLE_WORDS===7&&value<.3));
      assert.ok(a.particles.some((value,index)=>index%PARTICLE_WORDS===33&&value>.5));
    } finally {
      slab?.dispose();
      section.dispose();
    }
  });
});
