// kaminos-test: node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { withGpuErrorScopes, withKaminosGpu } from '../tools/shader-herder.mjs';
import {
  createWebGpuInferenceSession, createWebGpuBufferGroup, createWebGpuAllocationScope,
  createWebGpuResourceFactory, createWebGpuResourceResidency,
} from '../webgpu-inference-kit/src/core.js';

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
  assert.equal(expected.length, 5 * width);
  assert.ok(expected.every(Number.isFinite));
  assert.throws(() => check('blank', new Float32Array(width), 0), /absolute error/);
  await withKaminosGpu(async ({ device, adapterInfo }) => {
    const session = await createWebGpuInferenceSession({
      sessionId: 'trellis3-test', device, adapterName: adapterInfo.vendor,
    });
    const route = await session.registerRoute({ routeId, runtimeOptions: {
      kernel: { profile: 'trellis3-f32' }, yieldMs: 0,
    } });
    const stages = [];
    try {
      await withGpuErrorScopes(device, 'trellis3', async () => {
        // Force the common map kernel to span three rows of workgroups on the real device.
        const { voxelOps } = await import('../models/trellis3/voxel-ops.js');
        const ops = voxelOps({ maxComputeWorkgroupsPerDimension: 4 });
        const data = values('rows', 700);
        const x = ops.tensor('input', data.length, data);
        const y = ops.map('negate', { x }, data.length, 'y[i] = -x[i];');
        const execute = ops.segment();
        ops.plan();
        const buffers = createWebGpuBufferGroup(device);
        try {
          const rowJob = await route.enqueue({ jobId: 'rows', execute: async schedulerInvocation => {
            ops.bind(route.runtime, new Map(), buffers);
            await execute(schedulerInvocation);
            return new Float32Array(await route.runtime.readTensor(y.gpu, { schedulerInvocation }));
          } }).completion;
          assert.equal(rowJob.status, 'succeeded', JSON.stringify(rowJob.failure));
          assert.deepEqual(rowJob.output, data.map(v => -v));
        } finally {
          await device.queue.onSubmittedWorkDone();
          buffers.destroy();
        }
        const { createVoxelFlowStage } = await import('../models/trellis3/voxel-flow.js');
        const coords = Int32Array.from(ref.xyz.flat());
        const inputs = { noise: values('noise', width), coords,
          condition: { mllm_context: values('mllm', 32), dino_context: values('dino', 36),
            dino_metadata: [{ grid_size: [1, 2], prefix_tokens: 1 }] } };
        let uploads = 0;
        const config = { route, model: ref.model, weight(name) { ++uploads; return weight(name); },
          tokens: 2, mllmTokens: 2, dinoTokens: 3 };
        function stageFor(options) {
          const stage = createVoxelFlowStage({ ...config, ...options });
          stages.push(stage);
          return stage;
        }
        let stage = stageFor({});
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
        const { refineVoxelCoords, extractVoxelMesh } = await import('../models/trellis3/refinement.js');
        assert.equal(typeof extractVoxelMesh, 'function', 'the sampled field needs an indexed mesh consumer on Mac');
        const { vertices, faces } = extractVoxelMesh({ coords, field: sample, resolution: 128,
          normalization: ref.normalization, truncVoxels: 8 });
        assert.ok(vertices instanceof Float32Array && faces instanceof Int32Array);
        assert.equal(vertices.length, ref.mesh.vertexCount * 3);
        assert.equal(faces.length, ref.mesh.faceCount * 3);
        const triangles = new Float32Array(Uint8Array.from(fixture('triangles.f32')).buffer);
        assert.equal(triangles.length, faces.length * 3);
        let maxDelta = 0;
        for (let i = 0; i < triangles.length; ++i) {
          const v = vertices[faces[Math.floor(i / 3)] * 3 + i % 3];
          maxDelta = Math.max(maxDelta, Math.abs(triangles[i] - v));
        }
        assert.ok(maxDelta < 1e-5, 'ordered triangle max absolute error ' + maxDelta);
        console.log('ordered triangle max absolute error', maxDelta);
        console.log('raw indexed mesh from the guided field', vertices.length / 3, 'vertices', faces.length / 3, 'faces');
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
        const narrow = refineVoxelCoords({ ...refinement, from: 256, to: 512, band: 1,
          truncVoxels: 8, normalization: ref.shifted });
        assert.deepEqual(narrow, Int32Array.from(ref.narrow.flat()));
        // All 64 nearest endpoints project beyond the negative X face. The
        // closest lies at local (0,3,15), in the second half of Z.
        const outside = new Float32Array(16384);
        for (let i = 0; i < 4096; ++i) outside[i * 4 + 3] = -1;
        for (let i = 0; i < 64; ++i) {
          outside[i * 4] = -1;
          outside[i * 4 + 3] = i / 64;
        }
        assert.deepEqual(refineVoxelCoords({ ...refinement, coords: Int32Array.of(0, 2, 2),
          field: outside, truncVoxels: 100, band: 1 }), Int32Array.of(0, 4, 5));
        for (const normalization of [null, { mean: null, std: [1, 1, 1, 1] }]) {
          assert.throws(() => refineVoxelCoords({ ...refinement, truncVoxels: 8, normalization }), /normalization/);
        }
        assert.throws(() => stage.enqueue({ jobId: 'null-condition', ...inputs, time: 1, condition: null }), /condition/);
        assert.throws(() => stage.enqueue({ jobId: 'null-sampler', ...inputs, sampler: null }), /sampler/);
        assert.throws(() => stage.enqueue({ jobId: 'null-grid', ...inputs, time: 1,
          condition: { ...inputs.condition, dino_metadata: [null] } }), /dino_metadata/);
        assert.throws(() => stageFor({ weight: null }), /weight/);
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
        const compiled = route.runtime.caches.sizes();
        assert.ok(compiled.computePipelines > 0);
        const firstUploads = uploads;
        assert.ok(firstUploads > 0);
        const first = stage;
        stage = stageFor({ tokens: 3, voxelChunkSize: 2 });
        const three = { time: 1, noise: values('new', 3 * 16384), coords: Int32Array.of(...coords, 0, 0, 1) };
        const extended = await run('new token count', three);
        await stage.dispose();
        stage = stageFor({ tokens: 3 });
        assert.deepEqual((await run('unsplit three', three)).final, extended.final);
        assert.equal(uploads, firstUploads, 'new token layout must reuse the resident checkpoint');
        const split = stageFor({ voxelChunkSize: 1 });
        const splitSample = await split.enqueue({ ...inputs, jobId: 'split voxels',
          sampler: { steps: 3, rescaleT: 2, sigmaMin: 1e-5 } }).completion;
        assert.equal(splitSample.status, 'succeeded', JSON.stringify(splitSample.failure));
        check('split voxels', splitSample.output, 2);
        assert.equal(uploads, firstUploads);
        assert.deepEqual(route.runtime.caches.sizes(), compiled, 'layout and chunk count must reuse compiled pipelines');
        console.log('Kit caches across chunk sizes and layouts', compiled);
        await split.dispose();
        await first.dispose();
        assert.throws(() => first.enqueue({ jobId: 'retired', ...inputs, time: 1 }), /disposed/);
        await stage.dispose();
        assert.equal(session.residency.snapshot().activeLeaseCount, 0);
        stage = stageFor({ dinoTokens: 9, voxelChunkSize: 1 });
        const tail = await run('multiple key tiles', {
          condition: { mllm_context: inputs.condition.mllm_context, dino_context: values('views', 108),
            dino_metadata: [{ grid_size: [2, 4], prefix_tokens: 1 }] },
          sampler: { steps: 4, rescaleT: 1, sigmaMin: 1e-5 },
        });
        check('multiple key tiles and unguided tail', tail, 4);
        assert.deepEqual(route.runtime.caches.sizes(), compiled);
        await stage.dispose();
        stage = stageFor({ dinoTokens: 0 });
        const text = await run('text only', { time: 1, condition: {
          mllm_context: inputs.condition.mllm_context, dino_context: new Float32Array(), dino_metadata: [],
        } });
        check('text-only', text.final, 3);
        assert.equal(uploads, firstUploads);
        await stage.dispose();
        const residentBytes = session.residency.snapshot().totalResidentDeclaredBytes;
        assert.ok(residentBytes > 0);
        let requested = 0;
        const broken = stageFor({ weight: name => ++requested === 3 ? { shape: [1], data: Float32Array.of(0) } : weight(name) });
        const failure = await broken.enqueue({ ...inputs, time: 1, jobId: 'bad checkpoint' }).completion;
        assert.equal(failure.status, 'failed');
        assert.match(failure.failure.message, /expected shape/);
        assert.equal(failure.output, undefined);
        assert.equal(session.residency.snapshot().totalResidentDeclaredBytes, residentBytes);
        assert.equal(session.residency.snapshot().activeLeaseCount, 0);
      });
    } finally {
      await route.drain();
      for (const stage of stages) await stage.dispose?.();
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
  const bigger = { ...config, tokens: 8192 };
  const chunked = planVoxelFlowStage({ ...bigger, voxelChunkSize: 1024 });
  const whole = planVoxelFlowStage({ ...bigger, voxelChunkSize: bigger.tokens });
  assert.equal(whole.largestBindingBytes, 2415919104);
  assert.equal(chunked.largestBindingBytes, plan.largestBindingBytes);
  assert.ok(chunked.activationBytes < whole.activationBytes);
  assert.throws(() => planVoxelFlowStage({ ...config, voxelChunkSize: 0 }), /voxelChunkSize/);
  console.log('8192 tokens planned activation bytes, chunked and whole', chunked.activationBytes, whole.activationBytes);
  assert.ok(plan.activationBytes < plan.unsharedActivationBytes);
  console.log('published 128³ semantic plan (2 + 3 context tokens)', plan.weightBytes, 'weight bytes,',
    plan.activationBytes, 'activation bytes vs', plan.unsharedActivationBytes, 'without reuse');
});

test('sparse mesh welds across XYZ blocks, skips incomplete cells and merges exact endpoints', async () => {
  const { extractVoxelMesh } = await import('../models/trellis3/refinement.js');
  assert.equal(typeof extractVoxelMesh, 'function', 'mesh extraction must accept a field without CuMesh or CUDA');
  const { triangles } = await import('../models/trellis3/triangle-table.js');
  assert.equal(createHash('sha256').update(triangles).digest('hex'), ref.mesh.table_sha256);
  const normalization = { mean: [0, 0, 0, 0], std: [1, 1, 1, 1] };
  const coords = Int32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0);
  const field = new Float32Array(4 * 16384);
  for (let i = 0; i < 4 * 4096; ++i) field[4 * i + (Math.floor(i / 4096) % 2 ? 0 : 3)] = 1;
  const plane = { coords, field, resolution: 32, normalization, truncVoxels: 8 };
  const { vertices, faces } = extractVoxelMesh(plane);
  assert.equal(vertices.length, 32 * 16 * 3);
  assert.equal(faces.length, 31 * 15 * 6);
  assert.equal(new Set(faces).size, vertices.length / 3);
  for (let i = 0; i < vertices.length; i += 3) assert.ok(Math.abs(vertices[i] + 0.006114455) < 1e-6);
  for (let i = 0; i < faces.length; i += 3) {
    const a = faces[i] * 3, b = faces[i + 1] * 3, c = faces[i + 2] * 3;
    assert.equal((vertices[b+1]-vertices[a+1]) * (vertices[c+2]-vertices[a+2]) -
      (vertices[b+2]-vertices[a+2]) * (vertices[c+1]-vertices[a+1]), -1 / (32 * 32));
  }
  const single = { ...plane, coords: coords.slice(0, 3), field: field.slice(0, 16384) };
  assert.throws(() => extractVoxelMesh(single), /no surface/);
  assert.throws(() => extractVoxelMesh({ ...plane, coords: new Int32Array(12) }), /duplicate/);
  assert.throws(() => extractVoxelMesh({ ...plane, level: -1 }), /level/);
  assert.throws(() => extractVoxelMesh({ ...plane, resolution: 16 }), /coords/);
  assert.throws(() => extractVoxelMesh({ ...plane, field: field.subarray(4) }), /field/);
  // At the level itself an isolated voxel belongs to the outside. CuMesh
  // emits eight degenerate faces whose distinct edges share the endpoint.
  single.field.set([1, 0, 0, 0], 4 * (256 + 16 + 1));
  const endpoint = extractVoxelMesh({ ...single, level: 3.2858264446258545 });
  assert.deepEqual(endpoint.vertices, Float32Array.of(-0.453125, -0.453125, -0.453125));
  assert.deepEqual(endpoint.faces, new Int32Array(24));
});

test('Kit invalidation during an async checkpoint read prevents late uploads', async () => {
  const { bindVoxelStage } = await import('../models/trellis3/voxel-resources.js');
  const sessionId = 'trellis3-invalidation';
  const factory = createWebGpuResourceFactory({ sessionId,
    residency: createWebGpuResourceResidency({ sessionId }) });
  const started = Promise.withResolvers(), release = Promise.withResolvers(), done = Promise.withResolvers();
  let late = 0;
  const device = { queue: { onSubmittedWorkDone: async () => {} },
    pushErrorScope() { ++late; throw new Error('access after invalidation'); } };
  const allocations = createWebGpuAllocationScope(device);
  const route = { runtime: { device }, residency: {
    acquireOrCreate: request => factory.acquireOrCreate({ ...request, routeId,
      async create(context) {
        try { return await request.create(context); }
        finally { done.resolve(); }
      } }),
  } };
  let received;
  const binding = bindVoxelStage(route, {}, { parameters: { a: [1] } }, async (name, options) => {
    received = options?.signal;
    started.resolve();
    await release.promise;
    return { shape: [1], data: Float32Array.of(1) };
  }, allocations);
  await started.promise;
  factory.invalidateAll('test-loss');
  await assert.rejects(binding, /invalidated/);
  release.resolve();
  await done.promise;
  assert.equal(late, 0, 'no GPU work may start after the job failed');
  assert.equal(received?.aborted, true);
  assert.equal(allocations.pending, false);
});
