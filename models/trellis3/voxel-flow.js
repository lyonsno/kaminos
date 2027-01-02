import { createWebGpuAllocationScope } from '../../webgpu-inference-kit/src/core.js';
import { bindVoxelStage } from './voxel-resources.js';
import { buildVoxelModel } from './voxel-model.js';
import { checkedF32 } from './voxel-ops.js';

export const VOXEL_FLOW_ROUTE_ID = 'trellis3.semantic-voxel-flow.f32.v0';

function positive(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(name + ' must be a positive integer');
}

function architecture(model) {
  if (model?.name !== 'VoxelFlowMMEncoderDecoderModel' || !model.args) throw new Error('expected voxel flow model');
  const a = { ...model.args };
  for (const key of ['model_channels', 'voxel_channels', 'mllm_cond_channels', 'dino_cond_channels',
    'num_blocks', 'num_voxel_blocks', 'num_heads', 'internal_guidance_layer', 'mm_encoder_num_blocks']) {
    positive(key, a[key]);
  }
  const expected = {
    in_channels: 4, out_channels: 4, dino_pack_size: 1, num_head_channels: 128,
    model_channels: 128 * a.num_heads, mm_encoder_num_heads: a.num_heads,
    norm_type: 'rms', mm_encoder_norm_type: 'rms', use_gated_attention: true,
    use_spatial_condition: true, ffn_type: 'swiglu', voxel_ffn_type: 'swiglu',
    mm_encoder_ffn_type: 'swiglu', mlp_ratio: 4.5, mm_encoder_mlp_ratio: 4.5,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (a[key] !== value) throw new Error('unsupported ' + key);
  }
  if (a.internal_guidance_layer > a.num_blocks || JSON.stringify(a.rope_freq) !== '[1,10000]' ||
      (a.null_condition_after_encoder ?? false) !== false || (a.mm_input_mlp_ratio ?? 1) !== 1 ||
      (a.dtype ?? 'float32') !== 'float32') throw new Error('unsupported model settings');
  return a;
}

function checkRecord(name, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ArrayBuffer.isView(value)) {
    throw new Error(name + ' must be an object');
  }
}

function checkGrid(metadata, tokens) {
  // dino_pack_size == 1 leaves the concatenated image sequence unchanged.
  if (metadata == null) return;
  if (!Array.isArray(metadata)) throw new Error('dino_metadata must be an image list');
  let count = 0;
  for (const image of metadata) {
    checkRecord('dino_metadata entry', image);
    const { grid_size: grid, prefix_tokens: prefix = 0, pack_size: pack = 1 } = image;
    if (!Array.isArray(grid) || grid.length !== 2 || !Number.isSafeInteger(prefix) || prefix < 0 || pack !== 1) {
      throw new Error('invalid dino_metadata');
    }
    positive('dino_metadata height', grid[0]);
    positive('dino_metadata width', grid[1]);
    count += grid[0] * grid[1] + prefix;
  }
  if (count !== tokens) throw new Error('dino_metadata does not match dino_context');
}

function phases(coords, tokens, dim) {
  if (!(coords instanceof Int32Array) || coords.length !== tokens * 3) throw new Error('expected XYZ coords');
  const out = new Float32Array(tokens * dim);
  const bands = Math.floor(dim / 6);
  for (let t = 0; t < tokens; ++t) {
    for (let j = 0; j < dim / 2; ++j) {
      const axis = Math.floor(j / bands);
      const angle = axis < 3 ? coords[3 * t + axis] / 10000 ** ((j % bands) / bands) : 0;
      out[t * dim + 2 * j] = Math.cos(angle);
      out[t * dim + 2 * j + 1] = Math.sin(angle);
    }
  }
  return out;
}

function timestep(t) {
  const out = new Float32Array(256);
  const f = Math.fround;
  for (let j = 0; j < 128; ++j) {
    const freq = f(Math.exp(f(f(-Math.log(10000)) * j / 128)));
    const angle = f(f(t * 1000) * freq);
    out[j] = Math.cos(angle);
    out[128 + j] = Math.sin(angle);
  }
  return out;
}

// ShapeToolkit defaults. Schedule and sigma come from the caller, since the
// checkpoint's trainer settings can override the values used in the paper.
function schedule(sampler) {
  checkRecord('sampler', sampler);
  for (const key of Object.keys(sampler)) {
    if (!['steps', 'rescaleT', 'sigmaMin'].includes(key)) throw new Error('unsupported sampler option ' + key);
  }
  const { steps, rescaleT, sigmaMin } = sampler;
  positive('steps', steps);
  if (!Number.isFinite(rescaleT) || rescaleT <= 0) throw new Error('invalid rescaleT');
  if (!Number.isFinite(sigmaMin) || sigmaMin < 0 || sigmaMin >= 1) throw new Error('invalid sigmaMin');
  return { steps, rescaleT, sigmaMin };
}

function addEuler(g, size) {
  const params = g.tensor('euler', 5);
  const { final: pos, intermediate: mid, negative: neg } = g;
  // Each invocation reads and writes only its own field entry. Never consult
  // stale predictions outside their respective guidance intervals.
  g.map('guided-x0', { pos, mid, neg, params }, size, `
    var pred = pos[i];
    if (params[0] != 1.0) { pred = params[0] * pos[i] + (1.0 - params[0]) * neg[i]; }
    if (params[1] != 1.0) { pred += (params[1] - 1.0) * (pos[i] - mid[i]); }
    let velocity = (params[2] * y[i] - pred) / params[3];
    y[i] -= params[4] * velocity;`, g.state);
  return { ...g, params, advance: g.segment() };
}

async function sample(runtime, g, invocation, { steps, rescaleT, sigmaMin }) {
  await g.uncondition(invocation);
  let t = 1;
  for (let i = 0; i < steps; ++i) {
    const raw = i + 1 === steps ? 0 : 1 - (i + 1) * (1 / steps);
    const next = rescaleT * raw / (1 + (rescaleT - 1) * raw);
    const cfg = t >= 0.6 ? 3 : 1;
    const internal = t >= 0.3 ? 2.5 : 1;
    runtime.uploadTensor(g.time.gpu, timestep(t));
    runtime.uploadTensor(g.params.gpu, Float32Array.of(cfg, internal, 1 - sigmaMin,
      sigmaMin + (1 - sigmaMin) * t, t - next));
    await g.startStep(invocation);
    await g.predict(invocation);
    if (internal !== 1) await g.internal(invocation);
    if (cfg !== 1) await g.unconditional(invocation);
    await g.advance(invocation);
    t = next;
    invocation.reportProgress({ phase: 'voxel-flow', completed: i + 1, total: steps });
  }
}

function prepare({ model, tokens, mllmTokens, dinoTokens, voxelChunkSize = 1024 }, limits) {
  const args = architecture(model);
  positive('tokens', tokens);
  positive('voxelChunkSize', voxelChunkSize);
  positive('mllmTokens', mllmTokens);
  if (dinoTokens !== 0) positive('dinoTokens', dinoTokens);
  const size = tokens * 16384;
  const graph = addEuler(buildVoxelModel(args, tokens, mllmTokens, dinoTokens, voxelChunkSize, limits), size);
  return { args, size, graph, plan: graph.plan() };
}

export function planVoxelFlowStage(options) {
  return prepare(options).plan;
}

// The Kit session retains immutable weights across layouts. Each stage has its own activations.
export function createVoxelFlowStage({ route, model, weight, tokens, mllmTokens, dinoTokens, voxelChunkSize }) {
  if (route?.routeId !== VOXEL_FLOW_ROUTE_ID || !route.runtime) throw new Error('wrong voxel flow route');
  if (typeof weight !== 'function') throw new Error('expected a weight provider');
  const runtime = route.runtime;
  const limits = runtime.device.limits;
  const { args, size, graph, plan } = prepare({ model, tokens, mllmTokens, dinoTokens, voxelChunkSize }, limits);
  const capacity = Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize);
  if (plan.largestBindingBytes > capacity) {
    throw new Error(`${plan.largestBinding} requires ${plan.largestBindingBytes} bytes, device allows ${capacity}`);
  }
  const allocations = createWebGpuAllocationScope(runtime.device);
  let bound;
  let disposed = false;
  async function dispose() {
    disposed = true;
    await route.drain();
    if (allocations.pending) await allocations.settle();
  }

  function enqueue({ jobId, noise, coords, condition, time, sampler }) {
    if (disposed) throw new Error('voxel stage disposed');
    if ((time === undefined) === (sampler === undefined)) throw new Error('supply time or sampler');
    const sampling = sampler === undefined ? null : schedule(sampler);
    if (!sampling && (!Number.isFinite(time) || time < 0 || time > 1)) throw new Error('expected time in [0,1]');
    checkRecord('condition', condition);
    for (const key of Object.keys(condition)) {
      if (!['mllm_context', 'dino_context', 'dino_metadata'].includes(key)) throw new Error('unsupported condition ' + key);
    }
    checkGrid(condition.dino_metadata, dinoTokens);
    const input = checkedF32('noise', noise, size).slice();
    const mllm = checkedF32('mllm', condition.mllm_context, args.mllm_cond_channels * mllmTokens).slice();
    const dino = checkedF32('dino', condition.dino_context, args.dino_cond_channels * dinoTokens).slice();
    const rope = phases(coords, tokens, args.num_head_channels);
    return route.enqueue({ jobId, execute: async invocation => {
      const g = await (bound ??= bindVoxelStage(route, graph, plan, weight, allocations));
      const read = async t => checkedF32(t.name,
        new Float32Array(await runtime.readTensor(t.gpu, { schedulerInvocation: invocation })), size);
      runtime.uploadTensor(g.state.gpu, input);
      runtime.uploadTensor(g.mllm.gpu, mllm);
      if (g.dino) runtime.uploadTensor(g.dino.gpu, dino);
      runtime.uploadTensor(g.rope.gpu, rope);
      await g.condition(invocation);
      if (sampling) {
        await sample(runtime, g, invocation, sampling);
        return read(g.state);
      }
      runtime.uploadTensor(g.time.gpu, timestep(time));
      await g.startStep(invocation);
      await g.predict(invocation);
      await g.internal(invocation);
      return { final: await read(g.final), intermediate: await read(g.intermediate) };
    } });
  }

  return { enqueue, dispose };
}
