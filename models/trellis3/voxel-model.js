// Adapted from microsoft/TRELLIS.3 trellis3/models/voxel_flow.py (see LICENSE).
import { voxelOps } from './voxel-ops.js';

// Each 16³ input token is packed into 4³ super-voxels of 4³ four-channel field tuples.
// The channel axis is innermost in both layouts.
const patchIndex = `
  let outer = (i / 256u) % 64u;
  let inner = (i / 4u) % 64u;
  let a = outer / 16u * 4u + inner / 16u;
  let b = (outer / 4u) % 4u * 4u + (inner / 4u) % 4u;
  let c = outer % 4u * 4u + inner % 4u;
  let field = (i / 16384u) * 16384u + ((a * 16u + b) * 16u + c) * 4u + i % 4u;
`;

export function buildVoxelModel(args, tokens, mllmTokens, dinoTokens, voxelChunkSize, limits) {
  const { tensor, segment, parameter, linear, map, attention, plan, bind, boundary } = voxelOps(limits);
  const { model_channels: C, voxel_channels: V, num_heads: H, num_head_channels: D } = args;
  const size = tokens * 16384;
  const state = tensor('field', size);
  const rope = tensor('phases', tokens * D);
  const time = tensor('time', 256);
  const mllm = tensor('mllm', mllmTokens * args.mllm_cond_channels);
  const dino = dinoTokens ? tensor('dino', dinoTokens * args.dino_cond_channels) : null;

  function norm(x, n, width, scale) {
    return map('rms', scale ? { x, scale } : { x }, n, `
      let off = i * ${width}u;
      var ss = 0.0;
      for (var j = 0u; j < ${width}u; j++) { ss += x[off+j] * x[off+j]; }
      let inv = inverseSqrt(ss / ${width}.0 + 1e-6);
      for (var j = 0u; j < ${width}u; j++) {
        y[off+j] = x[off+j] * inv ${scale ? '* scale[j]' : ''};
      }`, tensor('normalized', n * width));
  }

  function mlp(name, x, n, width, ratio) {
    const hidden = Math.max(1, Math.round(Math.floor(width * ratio) * 2 / 3));
    const gate = linear(name + '.mlp.gate_proj', x, n, width, hidden, true);
    const up = linear(name + '.mlp.up_proj', x, n, width, hidden);
    const h = map('swiglu', { gate, up }, n * hidden, 'y[i] = gate[i] * up[i];');
    return linear(name + '.mlp._out_proj', h, n, hidden, width);
  }

  function attend(name, x, n, { context, keys = n, rotate = false } = {}) {
    // Fused projections store gate logits after all the channels of the row.
    const qStride = (context ? C : 3 * C) + H;
    const kvStride = context ? 2 * C : qStride;
    const packed = linear(name + (context ? 'to_q' : 'to_qkv'), x, n, C, qStride);
    const kv = context ? linear(name + 'to_kv', context, keys, C, kvStride) : packed;
    function normalizeHead(kind, data, count, stride, offset) {
      const gamma = parameter(name + kind + '_rms_norm.gamma', H, D);
      const inputs = rotate ? { data, gamma, rope } : { data, gamma };
      return map('head-norm', inputs, count * H, `
        let row = i / ${H}u;
        let head = (i % ${H}u) * ${D}u;
        let start = row * ${stride}u + ${offset}u + head;
        var ss = 0.0;
        for (var j = 0u; j < ${D}u; j++) { ss += data[start+j] * data[start+j]; }
        let inv = sqrt(${D}.0) / max(sqrt(ss), 1e-12);
        for (var j = 0u; j < ${D}u; j += 2u) {
          let u = data[start+j] * gamma[head+j] * inv;
          let v = data[start+j+1u] * gamma[head+j+1u] * inv;
          let dest = i * ${D}u + j;
          ${rotate ? `let p = row * ${D}u + j;
          y[dest] = u * rope[p] - v * rope[p+1u];
          y[dest+1u] = u * rope[p+1u] + v * rope[p];` : 'y[dest] = u; y[dest+1u] = v;'}
        }`, tensor(kind, count * C));
    }
    const q = normalizeHead('q', packed, n, qStride, 0);
    const k = normalizeHead('k', kv, keys, kvStride, context ? 0 : C);
    const v = map('unpack-v', { kv }, keys * C,
      `y[i] = kv[i / ${C}u * ${kvStride}u + ${context ? C : 2 * C}u + i % ${C}u];`);
    const a = attention(q, k, v, n, keys, H, D);
    const gated = map('gate', { a, packed }, n * C, `
      let g = packed[i / ${C}u * ${qStride}u + ${qStride - H}u + i % ${C}u / ${D}u];
      y[i] = a[i] / (1.0 + exp(-g));`);
    return linear(name + 'to_out', gated, n, C, C);
  }

  function project(name, x, n, width) {
    const h = linear(name + '.net.0', x, n, width, C, true);
    return linear(name + '.net.2', h, n, C, C);
  }

  function encode(x, n) {
    for (let i = 0; i < args.mm_encoder_num_blocks; ++i) {
      const name = `mm_encoder_blocks.${i}`;
      const a = attend(name + '.', norm(x, n, C), n);
      x = map('residual', { x, a }, n * C, 'y[i] = x[i] + a[i];');
      const h = mlp(name, norm(x, n, C), n, C, args.mm_encoder_mlp_ratio);
      x = map('residual', { x, h }, n * C, 'y[i] = x[i] + h[i];');
    }
    return norm(x, n, C);
  }

  const keys = mllmTokens + dinoTokens;
  let both = project('mm_global_proj', mllm, mllmTokens, args.mllm_cond_channels);
  if (dino) {
    const image = project('mm_image_proj', dino, dinoTokens, args.dino_cond_channels);
    both = map('concat', { text: both, image }, keys * C, `
      if (i < arrayLength(&text)) { y[i] = text[i]; }
      else { y[i] = image[i - arrayLength(&text)]; }`);
  }
  const semantic = encode(both, keys);
  const condition = segment();
  const empty = encode(tensor('null', C, new Float32Array(C)), 1);
  const uncondition = segment();

  // Shift, scale, gate. The trunk broadcasts one row across tokens, while the
  // decoder gets its own modulation per super-voxel from the trunk projection.
  function modulated(x, n, width, modulation, update, { offset = 0, perRow = false } = {}) {
    const index = `let j = ${offset}u + i % ${width}u${perRow ? ` + i / ${width}u * ${3 * width}u` : ''};`;
    const z = norm(x, n, width);
    const h = map('affine', { z, modulation }, n * width,
      `${index} y[i] = z[i] * (1.0 + modulation[j + ${width}u]) + modulation[j];`);
    const delta = update(h);
    return map('gated-residual', { x, delta, modulation }, n * width,
      `${index} y[i] = x[i] + delta[i] * modulation[j + ${2 * width}u];`);
  }

  const stem = linear('t_embedder.stem.0', time, 1, 256, C, true);
  const trunkTime = linear('adaLN_modulation_trunk.1', linear('t_embedder.outs.0', stem, 1, C, C, true), 1, C, 6 * C);
  const voxelTime = linear('adaLN_modulation_voxel.1', linear('t_embedder.outs.1', stem, 1, C, V, true), 1, V, 3 * V);
  function voxelBlocks(x, rows, projection) {
    const perRow = Boolean(projection);
    const t = projection ? map('decoder-time', { projection, voxelTime }, rows * 3 * V,
      `y[i] = projection[i] + voxelTime[i % ${3 * V}u];`) : voxelTime;
    for (let i = 0; i < args.num_voxel_blocks; ++i) {
      const name = `${perRow ? 'dec' : 'enc'}_blocks.${i}`;
      const m = parameter(name + '.modulation', 3 * V);
      const modulation = map('voxel-modulation', { t, m }, (perRow ? rows : 1) * 3 * V,
        `y[i] = t[i] + m[i % ${3 * V}u];`);
      x = modulated(x, rows, V, modulation, h => mlp(name, h, rows, V, 4), { perRow });
    }
    return x;
  }
  // Voxel operations are block-local. Only the trunk needs all sparse rows at once.
  const chunks = [];
  const merged = tensor('merged', tokens * C);
  for (let start = 0; start < tokens; start += voxelChunkSize) {
    const count = Math.min(voxelChunkSize, tokens - start);
    const rows = count * 64;
    const patches = map('pack', { state }, count * 16384,
      patchIndex + 'y[i] = state[field + rangeInfo.y];', undefined, start * 16384);
    const skip = voxelBlocks(linear('input_layer.proj', patches, rows, 256, V), rows);
    const part = linear('merge_block.proj', skip, count, 64 * V, C);
    map('merge', { part }, count * C, 'y[i + rangeInfo.y] = part[i];', merged, start * C);
    chunks.push({ start, count, rows, skip });
    boundary();
  }
  const startStep = segment();

  function trunk(context, keyCount) {
    let x = merged;
    let intermediate;
    for (let i = 0; i < args.num_blocks; ++i) {
      const name = `blocks.${i}`;
      const m = parameter(name + '.modulation', 6 * C);
      const modulation = map('trunk-modulation', { trunkTime, m }, 6 * C, 'y[i] = trunkTime[i] + m[i];');
      x = modulated(x, tokens, C, modulation, h => attend(name + '.self_', h, tokens, { rotate: true }));
      const h = norm(x, tokens, C, parameter(name + '.norm2.weight', C));
      const a = attend(name + '.cross_', h, tokens, { context, keys: keyCount });
      // Empty spatial attention returns zeros before the biased output projection.
      const bias = parameter(name + '.spatial_cross_to_out.bias', C);
      x = map('cross-residual', { x, a, bias }, tokens * C,
        `y[i] = x[i] + (a[i] + bias[i % ${C}u]);`);
      x = modulated(x, tokens, C, modulation, z => mlp(name, z, tokens, C, args.mlp_ratio), { offset: 3 * C });
      boundary();
      if (i + 1 === args.internal_guidance_layer) intermediate = x;
    }
    return { final: x, intermediate };
  }

  function decode(x, name) {
    const result = tensor('field-prediction', size);
    for (const { start, count, rows, skip } of chunks) {
      const part = map('trunk-slice', { x }, count * C, 'y[i] = x[i + rangeInfo.y];', undefined, start * C);
      const d = voxelBlocks(skip, rows, linear(name, part, count, C, 64 * 3 * V));
      const packed = linear('out_layer.proj', norm(d, rows, V), rows, V, 256);
      map('expand', { packed }, count * 16384,
        patchIndex + 'y[field + rangeInfo.y] = packed[i];', result, start * 16384);
      boundary();
    }
    return result;
  }
  const positive = trunk(semantic, keys);
  const final = decode(positive.final, 'c2s_proj');
  const predict = segment();
  const intermediate = decode(positive.intermediate, 'c2s_proj_inter');
  const internal = segment();
  const negative = decode(trunk(empty, 1).final, 'c2s_proj');
  const unconditional = segment();
  return { state, rope, time, mllm, dino, condition, uncondition, startStep,
    predict, internal, unconditional, final, intermediate, negative, tensor, map, segment, plan, bind };
}
