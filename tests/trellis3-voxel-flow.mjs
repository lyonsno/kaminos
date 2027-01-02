// kaminos-test: node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { withGpuErrorScopes, withKaminosGpu } from '../tools/shader-herder.mjs';
import { createWebGpuInferenceSession } from '../webgpu-inference-kit/src/core.js';

const fixture = file => readFileSync(new URL('./fixtures/trellis3/' + file, import.meta.url));
const ref = JSON.parse(fixture('reference.json'));
const expected = new Float32Array(Uint8Array.from(fixture('predictions.f32')).buffer);
const width = ref.xyz.length * 16 ** 3 * 4;
const routeId = 'trellis3.semantic-voxel-flow.f32.v0';

function values(name, size, scale = 1, center = 0) {
  let seed = 2166136261;
  for (const c of name) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
  return Float32Array.from({ length: size }, (_, i) => {
    let x = seed + i;
    x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
    x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
    return (((x ^ (x >>> 16)) >>> 8) / 8388608 - 1) * scale + center;
  });
}

function weight(name) {
  const [shape, scale, center] = ref.parameters[name];
  return { shape, data: values(name, shape.reduce((a, b) => a * b), scale, center) };
}

function check(label, actual, index) {
  assert.ok(actual instanceof Float32Array);
  assert.equal(actual.length, width);
  let max = 0;
  for (let i = 0; i < width; ++i) {
    max = Math.max(max, Math.abs(actual[i] - expected[index * width + i]));
  }
  assert.ok(max < 0.0001, label + ' max absolute error ' + max);
  console.log(label, actual.length, 'f32 values, max absolute error', max);
}

test('TRELLIS.3 Kit route matches Microsoft CPU SDPA heads and guided x0 steps', async () => {
  assert.equal(ref.source, '273c0efb1f091cd15f986520f7030cc096a6493e');
  assert.equal(expected.length, 4 * width);
  assert.ok(expected.every(Number.isFinite));
  assert.throws(() => check('blank', new Float32Array(width), 0), /absolute error/);
  await withKaminosGpu(async ({ device, adapterInfo }) => {
    const session = await createWebGpuInferenceSession({
      sessionId: 'trellis3-test', device, adapterName: adapterInfo.vendor,
    });
    const route = await session.registerRoute({ routeId, runtimeOptions: {
      kernel: { profile: 'trellis3-f32' }, yieldMs: 0,
    } });
    try {
      await withGpuErrorScopes(device, 'trellis3', async () => {
        const { createVoxelFlowStage } = await import('../models/trellis3/voxel-flow.js');
        const coords = Int32Array.from(ref.xyz.flat());
        const inputs = { noise: values('noise', width), coords,
          condition: { mllm_context: values('mllm', 32), dino_context: values('dino', 36),
            dino_metadata: [{ grid_size: [1, 2], prefix_tokens: 1 }] } };
        const config = { route, model: ref.model, weight, tokens: 2, mllmTokens: 2, dinoTokens: 3 };
        let stage = createVoxelFlowStage(config);
        const run = async (jobId, request) => {
          const result = await withGpuErrorScopes(device, jobId, () =>
            stage.enqueue({ jobId, ...inputs, ...request }).completion);
          assert.equal(result.routeId, routeId);
          assert.equal(result.status, 'succeeded', JSON.stringify(result.failure));
          return result.output;
        };
        const heads = await run('heads', { time: 1 });
        check('final', heads.final, 0);
        check('intermediate', heads.intermediate, 1);
        const sample = await run('sample', { sampler: { steps: 3, rescaleT: 2, sigmaMin: 1e-5 } });
        check('guided sample', sample, 2);
        const { refineVoxelCoords } = await import('../models/trellis3/refinement.js');
        const refinement = { coords, field: sample, from: 128, to: 256, band: 2, normalization: ref.normalization };
        for (const [truncVoxels, xyz] of [[8, ref.refined], [2, ref.populated]]) {
          const selected = refineVoxelCoords({ ...refinement, truncVoxels });
          assert.deepEqual(selected, Int32Array.from(xyz.flat()));
          console.log('refinement', truncVoxels, 'selected', selected.length / 3, 'blocks');
        }
        assert.throws(() => refineVoxelCoords({ ...refinement, truncVoxels: 8,
          field: sample.subarray(4) }), /field/);
        assert.throws(() => refineVoxelCoords({ ...refinement, truncVoxels: 8,
          to: 128 }), /resolution/);
        const shifted = await run('changed geometry', { time: 1, coords: new Int32Array(6) });
        assert.throws(() => check('lost RoPE', shifted.final, 0), /absolute error/);
        assert.throws(() => stage.enqueue({ jobId: 'size', ...inputs, time: 1, noise: inputs.noise.subarray(1) }), /noise/);
        assert.throws(() => stage.enqueue({ jobId: 'spatial', ...inputs, time: 1,
          condition: { ...inputs.condition, point_cloud: values('points', 6) } }), /point_cloud/);
        assert.throws(() => stage.enqueue({ jobId: 'bad', ...inputs, sampler: { steps: 0, rescaleT: 2, sigmaMin: 1e-5 } }), /steps/);
        assert.throws(() => createVoxelFlowStage({ ...config, route: { routeId: 'trellis2' } }), /route/);
        assert.throws(() => stage.enqueue({ jobId: 'bad-grid', ...inputs, time: 1,
          condition: { ...inputs.condition, dino_metadata: [{ grid_size: [1, 2] }] } }), /dino_metadata/);
        assert.throws(() => stage.enqueue({ jobId: 'ambiguous', ...inputs, time: 1,
          sampler: { steps: 1, rescaleT: 1, sigmaMin: 0 } }), /time or sampler/);
        assert.throws(() => stage.enqueue({ jobId: 'unsupported', ...inputs,
          sampler: { steps: 1, rescaleT: 1, sigmaMin: 0, guidanceRescale: 0.5 } }), /guidanceRescale/);
        stage = createVoxelFlowStage({ ...config, dinoTokens: 0 });
        const text = await run('text only', { time: 1, condition: {
          mllm_context: inputs.condition.mllm_context, dino_context: new Float32Array(), dino_metadata: [],
        } });
        check('text-only', text.final, 3);
        const broken = createVoxelFlowStage({ ...config, weight: () => ({ shape: [1], data: Float32Array.of(0) }) });
        const failure = await broken.enqueue({ ...inputs, time: 1, jobId: 'bad checkpoint' }).completion;
        assert.equal(failure.status, 'failed');
        assert.match(failure.failure.message, /expected shape/);
        assert.equal(failure.output, undefined);
      });
    } finally {
      await route.drain();
      await device.queue.onSubmittedWorkDone();
      session.unregisterRoute(routeId);
      session.close();
    }
  });
});

test('published first stage checks device capacity before fetching any weights', async () => {
  const { createVoxelFlowStage, planVoxelFlowStage } = await import('../models/trellis3/voxel-flow.js');
  const { model, shapes } = JSON.parse(fixture('architecture.json'));
  const config = { model, tokens: 8 ** 3, mllmTokens: 2, dinoTokens: 3 };
  const limits = { maxStorageBufferBindingSize: 134217728, maxBufferSize: 268435456,
    maxComputeWorkgroupsPerDimension: 65535 };
  const route = { routeId, runtime: { device: { limits } } };
  let accesses = 0;
  assert.throws(() => createVoxelFlowStage({ ...config, route, weight() { ++accesses; } }),
    /c2s_proj.weight.*603979776/);
  assert.equal(accesses, 0);
  const plan = planVoxelFlowStage(config);
  const semantic = Object.fromEntries(Object.entries(shapes).filter(([name]) =>
    !name.includes('spatial_') || name.endsWith('spatial_cross_to_out.bias')));
  assert.equal(Object.keys(semantic).length, 852);
  assert.deepEqual(plan.parameters, semantic);
  assert.equal(plan.weightBytes, 2980590800 * 4);
  assert.equal(plan.largestBindingBytes, 603979776);
  assert.ok(plan.activationBytes < plan.unsharedActivationBytes);
  console.log('published 128³ semantic plan (2 + 3 context tokens)', plan.weightBytes, 'weight bytes,',
    plan.activationBytes, 'activation bytes vs', plan.unsharedActivationBytes, 'without reuse');
});
