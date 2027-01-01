import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWebGPUFingerFluidSolver, resolveFingerFluidPressureOptimizations } from '../src/finger-fluid-webgpu-core.js';
import { loadFingerFluidBenchFeature } from '../src/finger-fluid-feature.mjs';
import { fingerFluidBenchConfigFromRoute, receiveFingerFluidBenchFeature } from '../src/page/finger-fluid-bench.mjs';
import { startBench } from './fixtures/finger-fluid-bench-runtime.mjs';

const shaderSource = readFileSync(new URL('../src/finger-fluid-webgpu-core.js', import.meta.url), 'utf8');
// The bench module takes the solver runtime the way the page hands it over, so its reading of the route runs here.
receiveFingerFluidBenchFeature(await loadFingerFluidBenchFeature(new URLSearchParams('kaminos_finger_fluid_bench=1')));
const benchRouteConfig = query => fingerFluidBenchConfigFromRoute(new URLSearchParams(query));
const shaderFunctions = source => new Map(
  [...source.matchAll(/^fn ([A-Za-z_][A-Za-z0-9_]*)\b[\s\S]*?^\}/gm)]
    .map(match => [match[1], match[0]]),
);
const functions = shaderFunctions(shaderSource);
const shaderFunction = name => {
  const source = functions.get(name);
  assert.ok(source, `shader function ${name} exists`);
  return source;
};
const lambda = shaderFunction('compute_density_lambda');
const delta = shaderFunction('solve_position_delta');
function assertDensityProjectionScope(source) {
  const callers = [];
  for (const [name, block] of shaderFunctions(source)) {
    const body = block.slice(block.indexOf('\n') + 1);
    if (/\bdensity_pair_kernel_(?:weight|gradient)\s*\(/.test(body)) callers.push(name);
  }
  assert.deepEqual(callers.sort(), ['compute_density_lambda', 'solve_position_delta'],
    'the specialized helpers are called only by density projection');
}

assert.match(shaderSource, /uniformVolumeDensityKernel = false/, 'direct API keeps specialization separately opt-in');
assert.match(shaderSource, /uniformVolumeDensityKernel !== 'boolean'/, 'direct API rejects truthy nonboolean requests');
for(const config of [{adaptiveDensity:true},{pressureSolver:'ipbf'}])assert.equal(resolveFingerFluidPressureOptimizations({...config,uniformVolumeDensityKernel:true}).uniformVolumeDensityKernel,false,'variable volume and IPBF bypass PBF specialization');
assert.equal(resolveFingerFluidPressureOptimizations({uniformVolumeDensityKernel:true}).uniformVolumeDensityKernel,true);
assert.match(shaderSource, /densityControl: vec4<f32>/, 'uniform density constants have an explicit GPU parameter block');
assert.match(shaderSource, /const buffer = new ArrayBuffer\(224\)/, 'CPU upload matches the extended WGSL parameter layout');
assert.match(shaderSource, /view\.setFloat32\(208, safeUniformParticleVolumeScale, true\)/, 'the active uniform volume scale reaches the shader');
assert.match(shaderSource, /view\.setFloat32\(212, safeUniformParticleRadiusScale, true\)/, 'the shared support radius scale reaches the shader');
assert.match(shaderSource, /view\.setFloat32\(216, safeUniformVolumeKernelNormalization, true\)/, 'the shared kernel normalization reaches the shader');
assert.match(shaderSource, /view\.setFloat32\(220, safeUniformVolumeDensityKernel \? 1 : 0, true\)/, 'the effective specialization switch reaches the shader');
assert.match(shaderSource, /fn density_pair_kernel_weight\(index: u32, neighborIndex: u32, distance: f32\)/, 'density has a specialized weight path');
assert.match(shaderSource, /fn density_pair_kernel_gradient\(index: u32, neighborIndex: u32, offset: vec3<f32>\)/, 'density has a specialized gradient path');
assert.match(lambda, /density_pair_kernel_weight\(index, neighborIndex, distance\)[\s\S]*density_pair_kernel_gradient\(index, neighborIndex, offset\)/, 'lambda uses the specialized helpers');
assert.match(delta, /density_pair_kernel_weight\(index, index,[\s\S]*density_pair_kernel_gradient\(index, neighborIndex, offset\)/, 'position correction and tensile reference use the specialized helpers');
assertDensityProjectionScope(shaderSource);
const viscosity = shaderFunction('compute_velocity_viscosity');
const mutatedViscosity = viscosity.replace('adaptive_pair_kernel_weight', 'density_pair_kernel_weight');
assert.notEqual(mutatedViscosity, viscosity, 'the viscosity consumer mutation witness matches live shader source');
assert.throws(
  () => assertDensityProjectionScope(shaderSource.replace(viscosity, mutatedViscosity)),
  /specialized helpers are called only by density projection/,
  'the scope contract rejects moving the specialization into the actual viscosity consumer',
);
assert.equal(benchRouteConfig('finger_fluid_uniform_volume_density_kernel=1').requestedUniformVolumeDensityKernel, true, 'the browser URL has an independent comparison switch');
for (const [query, effective] of [['finger_fluid_uniform_volume_density_kernel=1', true], ['finger_fluid_uniform_volume_density_kernel=1&finger_fluid_adaptive_density=1', false]]) {
  const { solver, restore } = await startBench(query, { frames: 0 });
  assert.equal(solver.options.uniformVolumeDensityKernel, effective, 'the browser forwards the effective switch');
  restore();
}
assert.deepEqual(
  ['finger_fluid_uniform_volume_density_kernel=1', 'finger_fluid_uniform_volume_density_kernel=1&finger_fluid_adaptive_density=1']
    .map(query => benchRouteConfig(query).effectiveUniformVolumeDensityKernel),
  [true, false],
  'the browser reports adaptive bypass truthfully',
);

await assert.rejects(
  createWebGPUFingerFluidSolver({ uniformVolumeDensityKernel: 1 }),
  /uniform volume density kernel must be a boolean/,
  'the solver rejects a silently coerced API value',
);
console.log('Finger Fluid uniform-volume density kernel contracts passed');
