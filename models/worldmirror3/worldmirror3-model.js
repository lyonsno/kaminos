// WorldMirror 3 forward pass on WebGPU: DINOv3 ViT-L patch encoder, the 24-layer frame / inter-frame
// aggregator with its register, global and serialized (space-filling-curve window) attention, the
// camera head, the low-resolution depth probe that feeds the curve ordering, and the DPT depth head.
//
// Operations are encoded as they are reached (shapes and the serial order are only known mid-run)
// through the kit's command-duty scheduler, so a cooperative schedule can submit them in duties.
// Matrix products and convolutions are the kit's tiled GEMM; attention is the kit's tiled flash
// attention. Token streams and every intermediate are float32; matrices are binary16.
import { WebGpuCommandDutyScheduler } from '../../webgpu-inference-kit/src/command-duty-scheduler.js';
import {
  createWebGpuTiledFlashAttentionShader, flashAttentionDispatch, flashAttentionStridedParams,
} from '../../webgpu-inference-kit/src/flash-attention-kernel.js';
import { createWebGpuTiledGemmShader, tiledGemmTileShape } from '../../webgpu-inference-kit/src/tiled-gemm-kernel.js';
import {
  activateCameraVectors, cameraFromVector, cameraToWorld, curveOrder, quantizePoints, serialWindowPlan, unprojectDepth,
} from './worldmirror3-geometry.js';
import {
  WM3_CONV_TRANSPOSE_WGSL, WM3_COPY_ROWS_WGSL, WM3_GATHER_ROWS_WGSL, WM3_GELU_WGSL, WM3_LAYER_NORM_WGSL,
  WM3_POS_EMBED_ADD_WGSL, WM3_QK_PREP_WGSL, WM3_RELU_WGSL, WM3_RESIDUAL_WGSL, WM3_RESIZE_BILINEAR_WGSL,
  WM3_SCATTER_RESIDUAL_WGSL, wm3Grid,
} from './worldmirror3-kernels.js';

export const WM3 = Object.freeze({
  patch: 16, dim: 1024, heads: 16, headDim: 64, depth: 24, prefix: 19, encoderPrefix: 5, registers: 16,
  registerLayers: Object.freeze([0, 2, 3, 5, 6, 8, 9]),
  serialLayers: Object.freeze([17, 18, 19, 20, 21, 22, 23]),
  serialUpdateLayers: Object.freeze([16, 20]),
  serialWindows: Object.freeze([4096, 2048]),
  serialCurves: Object.freeze(['hilbert', 'hilbert-trans']),
  serialBits: 16,
  cachedLayers: Object.freeze([4, 11, 16, 17, 20, 23]),
  dptLayers: Object.freeze([4, 11, 17, 23]),
  dptChannels: Object.freeze([256, 512, 1024, 1024]),
  dptFeatures: 256,
  cameraDim: 2048, cameraHeads: 16, cameraHeadDim: 128, cameraDepth: 4,
  mean: Object.freeze([0.485, 0.456, 0.406]), std: Object.freeze([0.229, 0.224, 0.225]),
  eps: 1e-5,
});

const ROOT = 'visual_geometry_transformer.aggregator';
const ENCODER = `${ROOT}.patch_embed`;
const ACTIVATIONS = {
  gelu: { expression: 'wm3_gelu(value)', helpers: WM3_GELU_WGSL },
  relu: { expression: 'max(value, 0.0)' },
};
const f32bits = value => new Uint32Array(new Float32Array([value]).buffer)[0];
const rowsOf = addr => addr.groups * addr.count;
const compact = addr => ({ groups: addr.groups, count: addr.count, groupRows: addr.count, start: 0 });
const whole = rows => ({ groups: 1, count: rows, groupRows: rows, start: 0 });

// Per patch: 64 sines then 64 cosines of the rotary angles (upstream normalize_coords='max').
export function wm3RopeTable(periods, ph, pw) {
  const out = new Float32Array(ph * pw * 128);
  const longest = Math.max(ph, pw);
  for (let i = 0; i < ph; i++) {
    const ch = Math.fround(2 * Math.fround((i + 0.5) / longest) - 1);
    for (let j = 0; j < pw; j++) {
      const cw = Math.fround(2 * Math.fround((j + 0.5) / longest) - 1);
      const base = (i * pw + j) * 128;
      for (let d = 0; d < 16; d++) {
        const ah = Math.fround(Math.fround(2 * Math.PI * ch) / periods[d]);
        const aw = Math.fround(Math.fround(2 * Math.PI * cw) / periods[d]);
        for (const half of [0, 32]) {
          out[base + half + d] = Math.sin(ah);
          out[base + half + 16 + d] = Math.sin(aw);
          out[base + 64 + half + d] = Math.cos(ah);
          out[base + 64 + half + 16 + d] = Math.cos(aw);
        }
      }
    }
  }
  return out;
}

// [frames, 3, H, W] in [0, 1] -> ImageNet-normalized.
export function wm3NormalizeImages(images, frames, height, width) {
  const plane = height * width;
  if (images.length !== frames * 3 * plane) throw new RangeError(`expected ${frames * 3 * plane} image values, got ${images.length}`);
  const out = new Float32Array(images.length);
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < 3; channel++) {
      const base = (frame * 3 + channel) * plane;
      const mean = WM3.mean[channel], std = WM3.std[channel];
      for (let i = 0; i < plane; i++) out[base + i] = (images[base + i] - mean) / std;
    }
  }
  return out;
}

export function wm3Shape(frames, height, width) {
  if (!Number.isInteger(frames) || frames < 1) throw new RangeError('frames must be a positive integer');
  if (height % WM3.patch || width % WM3.patch || height < WM3.patch || width < WM3.patch) {
    throw new RangeError(`image size ${width}x${height} must be positive multiples of ${WM3.patch}`);
  }
  const ph = height / WM3.patch, pw = width / WM3.patch, nPatch = ph * pw;
  return { F: frames, H: height, W: width, ph, pw, nPatch, Ne: WM3.encoderPrefix + nPatch, N: WM3.prefix + nPatch, M: frames * nPatch };
}

export class WorldMirror3Model {
  constructor(device, weights, { scheduler = null, serialWindows = WM3.serialWindows } = {}) {
    this.device = device;
    this.weights = weights;
    this.sched = scheduler ?? new WebGpuCommandDutyScheduler(device, { label: 'worldmirror3', model: 'worldmirror3' });
    this.serialWindows = [...serialWindows];
    this.pipelines = new Map();
    this.derived = new Map();
    this.pool = new Map();
    this.runBuffers = [];
    this.tap = null;      // async (name, read) => void; read() returns the tensor as a Float32Array
    this.onStage = null;  // (name) => void
    this.stats = { dispatches: 0, flops: 0 };
  }

  // ---- resources -------------------------------------------------------------------------------

  w(name) {
    const entry = this.weights.gpu.get(name);
    if (!entry) throw new Error(`missing weight ${name}`);
    return entry;
  }

  cpu(name) {
    const values = this.weights.cpu.get(name);
    if (!values) throw new Error(`missing float32 tensor ${name}`);
    return values;
  }

  storageSize(floats, label) {
    const size = Math.max(16, Math.ceil(floats / 4) * 16);
    const limit = Math.min(this.device.limits.maxStorageBufferBindingSize, this.device.limits.maxBufferSize);
    if (size > limit) throw new RangeError(`${label} needs a ${size}-byte buffer; this device allows ${limit}`);
    return size;
  }

  upload(values, label, persistent = false) {
    const buffer = this.device.createBuffer({
      label: `wm3.${label}`, size: this.storageSize(values.length, label), mappedAtCreation: true,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    new (values instanceof Uint32Array ? Uint32Array : Float32Array)(buffer.getMappedRange(), 0, values.length).set(values);
    buffer.unmap();
    if (!persistent) this.runBuffers.push(buffer);
    return buffer;
  }

  // Pooled float32 scratch of exactly `floats` values; give() returns it for a later take().
  take(floats, label = 'scratch') {
    const size = this.storageSize(floats, label);
    const free = this.pool.get(size);
    if (free?.length) return free.pop();
    const buffer = this.device.createBuffer({
      label: `wm3.${label}`, size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this.runBuffers.push(buffer);
    return buffer;
  }

  give(buffer) {
    if (!this.pool.has(buffer.size)) this.pool.set(buffer.size, []);
    this.pool.get(buffer.size).push(buffer);
  }

  derive(key, build) {
    if (!this.derived.has(key)) this.derived.set(key, this.upload(build(), key, true));
    return this.derived.get(key);
  }

  // qkv bias with the key third zeroed by the checkpoint's mask.
  maskedQkvBias(block) {
    return this.derive(`${block}.attn.qkv.bias*mask`, () => {
      const bias = this.cpu(`${block}.attn.qkv.bias`), mask = this.cpu(`${block}.attn.qkv.bias_mask`);
      return Float32Array.from(bias, (value, i) => value * mask[i]);
    });
  }

  // [q weight, q bias, k weight, k bias], 64 each.
  qkNormTable(block) {
    return this.derive(`${block}.attn.qk_norm`, () => {
      const out = new Float32Array(256);
      out.set(this.cpu(`${block}.attn.q_norm.weight`), 0);
      out.set(this.cpu(`${block}.attn.q_norm.bias`), 64);
      out.set(this.cpu(`${block}.attn.k_norm.weight`), 128);
      out.set(this.cpu(`${block}.attn.k_norm.bias`), 192);
      return out;
    });
  }

  get placeholder() { return this.derive('placeholder', () => new Float32Array(256)); }

  async pipeline(key, code) {
    if (!this.pipelines.has(key)) {
      const module = this.device.createShaderModule({ label: `wm3.${key}`, code });
      this.pipelines.set(key, this.device.createComputePipelineAsync({ label: `wm3.${key}`, layout: 'auto', compute: { module, entryPoint: 'main' } }));
    }
    return this.pipelines.get(key);
  }

  uniform(words) {
    const data = words instanceof Uint32Array ? words : Uint32Array.from(words);
    const buffer = this.device.createBuffer({ size: Math.ceil(data.byteLength / 16) * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, data);
    return this.sched.track(buffer);
  }

  pass(pipeline, buffers, x, y = 1, z = 1) {
    const bind = this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    const pass = this.sched.encoder().beginComputePass();
    pass.setPipeline(pipeline); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(x, y, z); pass.end();
    this.stats.dispatches++;
  }

  flops(count) { this.sched.addFlops(count); this.stats.flops += count; }

  // A block boundary: a cooperative schedule decides whether to submit; otherwise submit now so one
  // command buffer never holds the whole network.
  async boundary(label) { await this.sched.boundary(label, { force: !this.sched.cooperative }); }

  async read(buffer, floats, offset = 0) {
    const bytes = floats * 4;
    const staging = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      this.sched.encoder().copyBufferToBuffer(buffer, offset * 4, staging, 0, bytes);
      await this.sched.flush('read');
      await staging.mapAsync(GPUMapMode.READ);
      return new Float32Array(staging.getMappedRange().slice(0));
    } finally { staging.destroy(); }
  }

  async tapped(name, buffer, floats, offset = 0) {
    if (this.tap) await this.tap(name, () => this.read(buffer, floats, offset));
  }

  // ---- kernels ---------------------------------------------------------------------------------

  // C[n, m] = sum_k W[m, k] B[n, k] (+ bias[m]) (+ residual) with optional activation. `c.m` / `c.n`
  // are the output strides of the weight row and of the column (token or pixel); conv reads B as a
  // channel-major image instead.
  async gemm({ label, weight, b, bOffset = 0, bRow = 0, bBatch = 0, c, cOffset = 0, cM = 1, cN, cBatch = 0, N, batch = 1,
    bias = null, activation = null, residual = null, conv = null }) {
    const w = this.w(weight);
    const M = w.shape[0], K = w.count / M;
    const packed = w.format === 'f16packed';
    const options = {
      aKContiguous: true, bNContiguous: Boolean(conv), biasM: Boolean(bias), residual: Boolean(residual),
      types: { a: w.format }, aPairs: packed,
      ...(activation ? { activation: ACTIVATIONS[activation] } : {}),
      ...(conv ? { conv: { kh: conv.k, kw: conv.k, stride: conv.stride, upsample: false } } : {}),
    };
    if (conv && batch !== 1) throw new Error('convolution GEMM runs one image per dispatch');
    const key = `gemm:${w.format}:${bias ? 'b' : ''}${residual ? 'r' : ''}:${activation ?? ''}:${conv ? `${conv.k}x${conv.k}s${conv.stride}` : 'lin'}`;
    const pipeline = await this.pipeline(key, createWebGpuTiledGemmShader(options));
    const { bm, bn } = tiledGemmTileShape();
    const biasBuffer = bias ? (typeof bias === 'string' ? this.w(bias).buffer : bias) : null;
    const issue = (nBase, nCount) => {
      const words = Uint32Array.from([
        M, N, K, f32bits(1), 0, K, 1, 0,
        bOffset, conv ? conv.inH : 1, conv ? conv.inW : bRow, conv ? conv.outW : bBatch,
        cOffset, cM, cN, cBatch,
        conv?.pad ?? 0, conv?.pad ?? 0, nBase, 0,
      ]);
      const buffers = [w.buffer, b, ...(biasBuffer ? [biasBuffer] : []), ...(residual ? [residual] : []), c, this.uniform(words)];
      this.pass(pipeline, buffers, Math.ceil(nCount / bn), Math.ceil(M / bm), batch);
      this.flops(2 * M * nCount * K * batch);
    };
    const budget = this.sched.budget();
    if (2 * M * N * K * batch <= budget) { issue(0, N); return; }
    const columns = Math.max(bn, Math.floor(budget / (2 * M * K * batch) / bn) * bn);
    for (let nBase = 0; nBase < N; nBase += columns) {
      issue(nBase, Math.min(columns, N - nBase));
      await this.sched.boundary(`${label}[${nBase}]`);
    }
  }

  // Channel-major convolution [cin, inH, inW] -> [cout, outH, outW], both at float offsets.
  conv({ label, weight, bias = null, x, xOffset = 0, y, yOffset = 0, inH, inW, k, stride = 1, pad = 0, activation = null, residual = null }) {
    const outH = Math.floor((inH + 2 * pad - k) / stride) + 1, outW = Math.floor((inW + 2 * pad - k) / stride) + 1;
    return this.gemm({ label, weight, bias, activation, residual, b: x, bOffset: xOffset, c: y, cOffset: yOffset,
      cM: outH * outW, cN: 1, N: outH * outW, conv: { k, stride, pad, inH, inW, outW } });
  }

  async layerNorm({ x, y, norm, C, from, to = compact(from), eps = WM3.eps }) {
    const pipeline = await this.pipeline('layer-norm', WM3_LAYER_NORM_WGSL);
    const rows = rowsOf(from);
    const u = this.uniform([from.groups, from.count, C, from.groupRows, from.start, to.groupRows, to.start, f32bits(eps)]);
    this.pass(pipeline, [x, this.w(`${norm}.weight`).buffer, this.w(`${norm}.bias`).buffer, y, u], ...wm3Grid(rows, 1));
  }

  async qkPrep({ qkv, block, qkNorm, rope, ropePrefix = 0, addr, heads, rowStride }) {
    const pipeline = await this.pipeline('qk-prep', WM3_QK_PREP_WGSL);
    const flags = (qkNorm ? 1 : 0) | (rope ? 2 : 0);
    const u = this.uniform([addr.groups, addr.count, addr.groupRows, addr.start, heads, rowStride, flags, ropePrefix, f32bits(WM3.eps), 0, 0, 0]);
    const norm = qkNorm ? this.qkNormTable(block) : this.placeholder;
    this.pass(pipeline, [qkv, norm, rope ?? this.placeholder, u], ...wm3Grid(rowsOf(addr) * heads, 64));
  }

  // Each of q, k, v, out is { buffer, offset, tokenStride, domainStride } in float elements.
  async attention({ label, heads, headDim, domains, queryTokens, keyTokens, q, k, v, out }) {
    const pipeline = await this.pipeline(`attention:${headDim}`, createWebGpuTiledFlashAttentionShader({ headDim, layout: 'strided' }));
    const spec = t => ({ offset: t.offset, tokenStride: t.tokenStride, headStride: headDim, domainStride: t.domainStride });
    const issue = (queryOffset, queryCount) => {
      const words = flashAttentionStridedParams({ queryTokens, keyTokens, heads, headDim, queryOffset, queryCount,
        q: spec(q), k: spec(k), v: spec(v), out: spec(out) });
      this.pass(pipeline, [q.buffer, k.buffer, v.buffer, out.buffer, this.uniform(words)], ...flashAttentionDispatch({ queryCount, heads, domains }));
      this.flops(4 * queryCount * keyTokens * heads * headDim * domains);
    };
    const perQuery = 4 * keyTokens * heads * headDim * domains;
    const budget = this.sched.budget();
    if (perQuery * queryTokens <= budget) { issue(0, queryTokens); return; }
    const chunk = Math.max(64, Math.floor(budget / perQuery / 64) * 64);
    for (let offset = 0; offset < queryTokens; offset += chunk) {
      issue(offset, Math.min(chunk, queryTokens - offset));
      await this.sched.boundary(`${label}[${offset}]`);
    }
  }

  // x[to] += gamma * y[from] (gamma null: plain add).
  async residual({ x, y, gamma = null, C, to, from = compact(to) }) {
    const pipeline = await this.pipeline('residual', WM3_RESIDUAL_WGSL);
    const u = this.uniform([to.groups, to.count, C, to.groupRows, to.start, from.groupRows, from.start, gamma ? 1 : 0]);
    this.pass(pipeline, [x, y, gamma ? this.w(gamma).buffer : this.placeholder, u], ...wm3Grid(rowsOf(to) * C, 256));
  }

  async scatterResidual({ x, y, gamma, index, indexOffset = 0, count, C, yStart = 0 }) {
    const pipeline = await this.pipeline('scatter-residual', WM3_SCATTER_RESIDUAL_WGSL);
    const u = this.uniform([count, C, indexOffset, yStart]);
    this.pass(pipeline, [x, y, this.w(gamma).buffer, index, u], ...wm3Grid(count * C, 256));
  }

  async gatherRows({ source, index, indexOffset = 0, out, count, C, outStart = 0 }) {
    const pipeline = await this.pipeline('gather-rows', WM3_GATHER_ROWS_WGSL);
    const u = this.uniform([count, C, indexOffset, outStart]);
    this.pass(pipeline, [source, index, out, u], ...wm3Grid(count * C, 256));
  }

  async copyRows({ source, from, sourceStride, sourceColumn = 0, out, to, outStride, outColumn = 0, C }) {
    const pipeline = await this.pipeline('copy-rows', WM3_COPY_ROWS_WGSL);
    const u = this.uniform([from.groups, from.count, C, from.groupRows, from.start, sourceStride, sourceColumn, to.groupRows, to.start, outStride, outColumn, 0]);
    this.pass(pipeline, [source, out, u], ...wm3Grid(rowsOf(from) * C, 256));
  }

  async posEmbedAdd({ x, w, h, C, layout, frames = 1, aspect, ratio = 0.1 }) {
    const pipeline = await this.pipeline('pos-embed-add', WM3_POS_EMBED_ADD_WGSL);
    const diagonal = Math.sqrt(aspect * aspect + 1);
    const u = this.uniform([w, h, C, layout, frames, 0, 0, 0, f32bits(ratio), f32bits(aspect / diagonal), f32bits(1 / diagonal), 0]);
    this.pass(pipeline, [x, u], ...wm3Grid(frames * w * h * C, 256));
  }

  async convTranspose({ x, y, weight, cin, cout, h, w, s }) {
    const pipeline = await this.pipeline('conv-transpose', WM3_CONV_TRANSPOSE_WGSL);
    const u = this.uniform([cin, cout, h, w, s, 0, 0, 0]);
    this.pass(pipeline, [x, this.w(`${weight}.weight`).buffer, this.w(`${weight}.bias`).buffer, y, u], ...wm3Grid(cout * h * w * s * s, 256));
    this.flops(2 * cin * cout * h * w * s * s);
  }

  async resize({ x, y, C, h, w, H, W }) {
    const pipeline = await this.pipeline('resize-bilinear', WM3_RESIZE_BILINEAR_WGSL);
    this.pass(pipeline, [x, y, this.uniform([C, h, w, H, W, 0, 0, 0])], ...wm3Grid(C * H * W, 256));
  }

  async relu(x, count) {
    const pipeline = await this.pipeline('relu', WM3_RELU_WGSL);
    this.pass(pipeline, [x, this.uniform([count, 0, 0, 0])], ...wm3Grid(count, 256));
  }

  // ---- transformer blocks ----------------------------------------------------------------------

  // Pre-norm block over the rows `addr` of token stream x. domain 'group': each group attends within
  // itself; 'all': the addressed rows form one sequence.
  async block(name, x, addr, { dim, heads, headDim, qkNorm = false, rope = null, ropePrefix = 0, domain }) {
    const s = this.scratch, rows = rowsOf(addr), c = compact(addr);
    await this.layerNorm({ x, y: s.T, norm: `${name}.norm1`, C: dim, from: addr });
    await this.gemm({ label: `${name}.qkv`, weight: `${name}.attn.qkv.weight`, bias: this.maskedQkvBias(name),
      b: s.T, bRow: dim, c: s.QKV, cN: 3 * dim, N: rows });
    if (qkNorm || rope) await this.qkPrep({ qkv: s.QKV, block: name, qkNorm, rope, ropePrefix, addr: c, heads, rowStride: 3 * dim });
    const domains = domain === 'group' ? addr.groups : 1, tokens = rows / domains;
    const qkv = offset => ({ buffer: s.QKV, offset, tokenStride: 3 * dim, domainStride: tokens * 3 * dim });
    await this.attention({ label: `${name}.attention`, heads, headDim, domains, queryTokens: tokens, keyTokens: tokens,
      q: qkv(0), k: qkv(dim), v: qkv(2 * dim), out: { buffer: s.AO, offset: 0, tokenStride: dim, domainStride: tokens * dim } });
    await this.gemm({ label: `${name}.proj`, weight: `${name}.attn.proj.weight`, bias: `${name}.attn.proj.bias`,
      b: s.AO, bRow: dim, c: s.T, cN: dim, N: rows });
    await this.residual({ x, y: s.T, gamma: `${name}.ls1.gamma`, C: dim, to: addr });
    await this.boundary(`${name}.attention`);
    await this.mlp(name, x, addr, dim);
  }

  async mlp(name, x, addr, dim) {
    const s = this.scratch, rows = rowsOf(addr);
    await this.layerNorm({ x, y: s.T, norm: `${name}.norm2`, C: dim, from: addr });
    await this.gemm({ label: `${name}.fc1`, weight: `${name}.mlp.fc1.weight`, bias: `${name}.mlp.fc1.bias`, activation: 'gelu',
      b: s.T, bRow: dim, c: s.HID, cN: 4 * dim, N: rows });
    await this.gemm({ label: `${name}.fc2`, weight: `${name}.mlp.fc2.weight`, bias: `${name}.mlp.fc2.bias`,
      b: s.HID, bRow: 4 * dim, c: s.T, cN: dim, N: rows });
    await this.residual({ x, y: s.T, gamma: `${name}.ls2.gamma`, C: dim, to: addr });
    await this.boundary(`${name}.mlp`);
  }

  // A serialized layer: the special tokens of every frame attend to all tokens, then the patch tokens
  // attend within windows along the curve (plus every special token as extra keys).
  async serialLayer(name, x, shape, order) {
    const { F, N, nPatch, M } = shape, dim = WM3.dim, heads = WM3.heads, headDim = WM3.headDim, P = WM3.prefix;
    const s = this.scratch;
    const all = whole(F * N);
    const prefix = { groups: F, count: P, groupRows: N, start: 0 };
    const patches = { groups: F, count: nPatch, groupRows: N, start: P };
    const qkvBias = this.maskedQkvBias(name);
    await this.layerNorm({ x, y: s.T, norm: `${name}.norm1`, C: dim, from: all });
    await this.gemm({ label: `${name}.qkv`, weight: `${name}.attn.qkv.weight`, bias: qkvBias, b: s.T, bRow: dim, c: s.QKV, cN: 3 * dim, N: F * N });
    await this.qkPrep({ qkv: s.QKV, block: name, qkNorm: true, addr: all, heads, rowStride: 3 * dim });
    // Special tokens of each frame query all F * N tokens: one domain per frame over shared keys.
    await this.attention({ label: `${name}.register-cross`, heads, headDim, domains: F, queryTokens: P, keyTokens: F * N,
      q: { buffer: s.QKV, offset: 0, tokenStride: 3 * dim, domainStride: N * 3 * dim },
      k: { buffer: s.QKV, offset: dim, tokenStride: 3 * dim, domainStride: 0 },
      v: { buffer: s.QKV, offset: 2 * dim, tokenStride: 3 * dim, domainStride: 0 },
      out: { buffer: s.AO, offset: 0, tokenStride: dim, domainStride: P * dim } });
    await this.gemm({ label: `${name}.register-proj`, weight: `${name}.attn.proj.weight`, bias: `${name}.attn.proj.bias`,
      b: s.AO, bRow: dim, c: s.T, cN: dim, N: F * P });
    await this.residual({ x, y: s.T, gamma: `${name}.ls1.gamma`, C: dim, to: prefix });
    await this.boundary(`${name}.register-cross`);
    await this.mlp(name, x, prefix, dim);
    // The special tokens changed: redo their norm and keys/values; the patch rows' are still current.
    await this.layerNorm({ x, y: s.T, norm: `${name}.norm1`, C: dim, from: prefix });
    await this.gemm({ label: `${name}.prefix-qkv`, weight: `${name}.attn.qkv.weight`, bias: qkvBias,
      b: s.T, bRow: dim, bBatch: P * dim, c: s.QKV, cN: 3 * dim, cBatch: N * 3 * dim, N: P, batch: F });
    await this.qkPrep({ qkv: s.QKV, block: name, qkNorm: true, addr: prefix, heads, rowStride: 3 * dim });
    const { window, windows } = order.plan, slots = window + F * P;
    await this.gatherRows({ source: s.QKV, index: order.gather, out: s.SQ, count: windows * slots, C: 3 * dim });
    const sq = offset => ({ buffer: s.SQ, offset, tokenStride: 3 * dim, domainStride: slots * 3 * dim });
    await this.attention({ label: `${name}.serial`, heads, headDim, domains: windows, queryTokens: window, keyTokens: slots,
      q: sq(0), k: sq(dim), v: sq(2 * dim), out: { buffer: s.SO, offset: 0, tokenStride: dim, domainStride: window * dim } });
    await this.gemm({ label: `${name}.serial-proj`, weight: `${name}.attn.proj.weight`, bias: `${name}.attn.proj.bias`,
      b: s.SO, bRow: dim, c: s.SP, cN: dim, N: M });
    await this.scatterResidual({ x, y: s.SP, gamma: `${name}.ls1.gamma`, index: order.rows, count: M, C: dim });
    await this.boundary(`${name}.serial`);
    await this.mlp(name, x, patches, dim);
  }

  // ---- heads -----------------------------------------------------------------------------------

  // Camera vectors [F, 9] from the special tokens of a payload [F * N, 2048].
  async cameraHead(payload, shape) {
    const { F, N } = shape, dim = WM3.cameraDim, P = WM3.prefix, rows = F * P;
    const tokens = this.take(rows * dim, 'camera.tokens');
    await this.layerNorm({ x: payload, y: tokens, norm: 'cam_head.token_norm', C: dim, from: { groups: F, count: P, groupRows: N, start: 0 } });
    for (let i = 0; i < WM3.cameraDepth; i++) {
      await this.block(`cam_head.trunk.${i}`, tokens, whole(rows), { dim, heads: WM3.cameraHeads, headDim: WM3.cameraHeadDim, domain: 'all' });
    }
    const s = this.scratch;
    await this.layerNorm({ x: tokens, y: s.T, norm: 'cam_head.trunk_norm', C: dim, from: { groups: F, count: 1, groupRows: P, start: 0 } });
    await this.gemm({ label: 'camera.branch0', weight: 'cam_head.camera_branch.0.weight', bias: 'cam_head.camera_branch.0.bias', activation: 'gelu',
      b: s.T, bRow: dim, c: s.HID, cN: dim / 2, N: F });
    await this.gemm({ label: 'camera.branch2', weight: 'cam_head.camera_branch.2.weight', bias: 'cam_head.camera_branch.2.bias',
      b: s.HID, bRow: dim / 2, c: s.AO, cN: 9, N: F });
    const raw = await this.read(s.AO, F * 9);
    this.give(tokens);
    return activateCameraVectors(raw);
  }

  // Patch-grid depth [F * nPatch] from a payload's patch tokens (the low-resolution probe).
  async depthProbe(layer, payload, shape) {
    const { F, N, nPatch, ph, pw, H, W } = shape, name = `depth_head_aux.l${layer}`, s = this.scratch;
    await this.layerNorm({ x: payload, y: s.T, norm: `${name}.norm`, C: 2048, from: { groups: F, count: nPatch, groupRows: N, start: WM3.prefix } });
    await this.gemm({ label: `${name}.proj_in`, weight: `${name}.proj_in.weight`, bias: `${name}.proj_in.bias`, activation: 'gelu',
      b: s.T, bRow: 2048, c: s.HID, cN: 256, N: F * nPatch });
    await this.posEmbedAdd({ x: s.HID, w: pw, h: ph, C: 256, layout: 0, frames: F, aspect: W / H });
    await this.gemm({ label: `${name}.proj_out`, weight: `${name}.proj_out.weight`, bias: `${name}.proj_out.bias`,
      b: s.HID, bRow: 256, c: s.AO, cN: 2, N: F * nPatch });
    const raw = await this.read(s.AO, F * nPatch * 2);
    const depth = new Float32Array(F * nPatch), confidence = new Float32Array(F * nPatch);
    for (let i = 0; i < depth.length; i++) { depth[i] = Math.exp(raw[2 * i]); confidence[i] = 1 + Math.exp(raw[2 * i + 1]); }
    return { depth, confidence };
  }

  // Curve orders of the patch tokens from a layer's camera and probe depth, as GPU index tables.
  async serialOrders(layer, payload, shape, windowSetting) {
    const { F, N, nPatch, ph, pw, H, W, M } = shape, P = WM3.prefix;
    const cameras = await this.cameraHead(payload, shape);
    const { depth, confidence } = await this.depthProbe(layer, payload, shape);
    const { points, valid } = unprojectDepth({ depth, cameras, frames: F, h: ph, w: pw, imageHeight: H, imageWidth: W, pixelScale: WM3.patch });
    const cells = quantizePoints(points, valid, WM3.serialBits);
    const plan = serialWindowPlan(M, windowSetting);
    const slots = plan.window + F * P;
    const orders = WM3.serialCurves.map(curve => {
      const { order } = curveOrder(cells, curve, WM3.serialBits);
      const rows = Uint32Array.from(order, point => Math.floor(point / nPatch) * N + P + (point % nPatch));
      const gather = new Uint32Array(plan.windows * slots);
      for (let win = 0; win < plan.windows; win++) {
        for (let slot = 0; slot < plan.window; slot++) gather[win * slots + slot] = rows[plan.slots[win * plan.window + slot]];
        for (let j = 0; j < F * P; j++) gather[win * slots + plan.window + j] = Math.floor(j / P) * N + (j % P);
      }
      return { curve, order, plan, rows: this.upload(rows, `serial.l${layer}.${curve}.rows`), gather: this.upload(gather, `serial.l${layer}.${curve}.gather`) };
    });
    return { layer, cameras, depth, confidence, points, valid, plan, orders };
  }

  // DPT depth head for one frame: [2, H * W] logits (log depth, log (confidence - 1)).
  async depthHeadFrame(frame, shape, payloads) {
    const { N, nPatch, ph, pw, H, W } = shape, features = WM3.dptFeatures, head = 'depth_head', aspect = W / H;
    const sizes = [[4 * ph, 4 * pw], [2 * ph, 2 * pw], [ph, pw], [Math.floor((ph - 1) / 2) + 1, Math.floor((pw - 1) / 2) + 1]];
    const tokens = this.take(nPatch * 2048, 'dpt.tokens');
    const layers = [];
    for (let i = 0; i < 4; i++) {
      const channels = WM3.dptChannels[i], [h, w] = sizes[i];
      await this.layerNorm({ x: payloads.get(WM3.dptLayers[i]), y: tokens, norm: `${head}.norm`, C: 2048,
        from: { groups: 1, count: nPatch, groupRows: nPatch, start: frame * N + WM3.prefix }, to: whole(nPatch) });
      const projected = this.take(channels * nPatch, 'dpt.project');
      await this.gemm({ label: `dpt.project${i}`, weight: `${head}.projects.${i}.weight`, bias: `${head}.projects.${i}.bias`,
        b: tokens, bRow: 2048, c: projected, cM: nPatch, cN: 1, N: nPatch });
      await this.tapped(`dpt/f${frame}/project${i}`, projected, channels * nPatch);
      await this.posEmbedAdd({ x: projected, w: pw, h: ph, C: channels, layout: 1, aspect });
      let resized = projected;
      if (i < 2) {
        resized = this.take(channels * h * w, 'dpt.resize');
        await this.convTranspose({ x: projected, y: resized, weight: `${head}.resize_layers.${i}`, cin: channels, cout: channels, h: ph, w: pw, s: i === 0 ? 4 : 2 });
        this.give(projected);
      } else if (i === 3) {
        resized = this.take(channels * h * w, 'dpt.resize');
        await this.conv({ label: 'dpt.resize3', weight: `${head}.resize_layers.3.weight`, bias: `${head}.resize_layers.3.bias`,
          x: projected, y: resized, inH: ph, inW: pw, k: 3, stride: 2, pad: 1 });
        this.give(projected);
      }
      await this.tapped(`dpt/f${frame}/resize${i}`, resized, channels * h * w);
      const reduced = this.take(features * h * w, 'dpt.rn');
      await this.conv({ label: `dpt.layer${i + 1}_rn`, weight: `${head}.scratch.layer${i + 1}_rn.weight`, x: resized, y: reduced, inH: h, inW: w, k: 3, pad: 1 });
      this.give(resized);
      await this.tapped(`dpt/f${frame}/layer${i + 1}_rn`, reduced, features * h * w);
      layers.push(reduced);
      await this.boundary(`dpt.f${frame}.layer${i}`);
    }
    this.give(tokens);
    // Residual conv unit with upstream's in-place ReLU: conv2(relu(conv1(relu(x)))) + relu(x).
    const unit = async (name, x, h, w) => {
      const count = features * h * w;
      await this.relu(x, count);
      const hidden = this.take(count, 'dpt.rcu');
      await this.conv({ label: `${name}.conv1`, weight: `${name}.conv1.weight`, bias: `${name}.conv1.bias`, activation: 'relu', x, y: hidden, inH: h, inW: w, k: 3, pad: 1 });
      const out = this.take(count, 'dpt.rcu');
      await this.conv({ label: `${name}.conv2`, weight: `${name}.conv2.weight`, bias: `${name}.conv2.bias`, residual: x, x: hidden, y: out, inH: h, inW: w, k: 3, pad: 1 });
      this.give(hidden);
      return out;
    };
    let path = null;
    for (let i = 3; i >= 0; i--) {
      const name = `${head}.scratch.refinenet${i + 1}`, [h, w] = sizes[i], count = features * h * w;
      let current = layers[i];
      if (path) {
        const skip = await unit(`${name}.resConfUnit1`, layers[i], h, w);
        await this.residual({ x: path, y: skip, C: 1, to: whole(count) });
        this.give(skip); this.give(layers[i]);
        current = path;
      }
      const refined = await unit(`${name}.resConfUnit2`, current, h, w);
      this.give(current);
      const [th, tw] = i > 0 ? sizes[i - 1] : [2 * h, 2 * w];
      const up = this.take(features * th * tw, 'dpt.up');
      await this.resize({ x: refined, y: up, C: features, h, w, H: th, W: tw });
      this.give(refined);
      path = this.take(features * th * tw, 'dpt.path');
      await this.conv({ label: `${name}.out_conv`, weight: `${name}.out_conv.weight`, bias: `${name}.out_conv.bias`, x: up, y: path, inH: th, inW: tw, k: 1 });
      this.give(up);
      await this.tapped(`dpt/f${frame}/refinenet${i + 1}`, path, features * th * tw);
      await this.boundary(`dpt.f${frame}.refine${i}`);
    }
    const h8 = 8 * ph, w8 = 8 * pw;
    const half = this.take(128 * h8 * w8, 'dpt.out1');
    await this.conv({ label: 'dpt.output_conv1', weight: `${head}.scratch.output_conv1.weight`, bias: `${head}.scratch.output_conv1.bias`, x: path, y: half, inH: h8, inW: w8, k: 3, pad: 1 });
    this.give(path);
    await this.tapped(`dpt/f${frame}/output_conv1`, half, 128 * h8 * w8);
    const full = this.take(128 * H * W, 'dpt.full');
    await this.resize({ x: half, y: full, C: 128, h: h8, w: w8, H, W });
    this.give(half);
    await this.posEmbedAdd({ x: full, w: W, h: H, C: 128, layout: 1, aspect });
    const hidden = this.take(32 * H * W, 'dpt.out2');
    await this.conv({ label: 'dpt.output_conv2.0', weight: `${head}.scratch.output_conv2.0.weight`, bias: `${head}.scratch.output_conv2.0.bias`, activation: 'relu', x: full, y: hidden, inH: H, inW: W, k: 3, pad: 1 });
    this.give(full);
    const logits = this.take(2 * H * W, 'dpt.logits');
    await this.conv({ label: 'dpt.output_conv2.2', weight: `${head}.scratch.output_conv2.2.weight`, bias: `${head}.scratch.output_conv2.2.bias`, x: hidden, y: logits, inH: H, inW: W, k: 1 });
    this.give(hidden);
    await this.tapped(`dpt/f${frame}/output_conv2`, logits, 2 * H * W);
    const values = await this.read(logits, 2 * H * W);
    this.give(logits);
    return values;
  }

  // ---- forward ---------------------------------------------------------------------------------

  // images: Float32Array [frames, 3, height, width] in [0, 1]. stopAfter: 'encoder' | 'aggregator' |
  // null ends the run early (for staged checks).
  async run({ images, frames, height, width, stopAfter = null }) {
    const shape = wm3Shape(frames, height, width);
    const started = performance.now();
    const stage = name => this.onStage?.(name);
    const serialReport = [];
    try {
      const result = await this.forward({ images, shape, stopAfter, stage, serialReport, started });
      await this.sched.flush('end');
      return result;
    } catch (error) {
      await this.sched.discard().catch(() => {});
      throw error;
    } finally {
      this.runBuffers.splice(0).forEach(buffer => buffer.destroy());
      this.pool.clear();
      this.scratch = null;
    }
  }

  async forward({ images, shape, stopAfter, stage, serialReport, started }) {
    const { F, H, W, ph, pw, nPatch, Ne, N, M } = shape, dim = WM3.dim, P = WM3.prefix, EP = WM3.encoderPrefix;
    {
      const windows = this.serialWindows.map(size => serialWindowPlan(M, size));
      const serialSlots = Math.max(...windows.map(plan => plan.windows * (plan.window + F * P)));
      const serialRows = Math.max(...windows.map(plan => plan.windows * plan.window));
      this.scratch = {
        T: this.take(F * N * 2048, 'T'),
        QKV: this.take(Math.max(F * N * 3 * dim, F * P * 3 * WM3.cameraDim), 'QKV'),
        AO: this.take(Math.max(F * N * dim, F * P * WM3.cameraDim), 'AO'),
        HID: this.take(Math.max(F * N * 4 * dim, F * P * 4 * WM3.cameraDim), 'HID'),
        SQ: this.take(serialSlots * 3 * dim, 'SQ'),
        SO: this.take(serialRows * dim, 'SO'),
        SP: this.take(serialRows * dim, 'SP'),
      };

      // Patch encoder: [cls, 4 storage tokens, patches] per frame.
      stage('encoder');
      const image = this.upload(wm3NormalizeImages(images, F, H, W), 'images');
      const encoderInit = new Float32Array(F * Ne * dim);
      const cls = this.cpu(`${ENCODER}.cls_token`), storage = this.cpu(`${ENCODER}.storage_tokens`);
      for (let frame = 0; frame < F; frame++) {
        encoderInit.set(cls, frame * Ne * dim);
        encoderInit.set(storage, (frame * Ne + 1) * dim);
      }
      const XE = this.upload(encoderInit, 'encoder.tokens');
      for (let frame = 0; frame < F; frame++) {
        await this.gemm({ label: 'encoder.patch_embed', weight: `${ENCODER}.patch_embed.proj.weight`, bias: `${ENCODER}.patch_embed.proj.bias`,
          b: image, bOffset: frame * 3 * H * W, c: XE, cOffset: (frame * Ne + EP) * dim, cM: 1, cN: dim, N: nPatch,
          conv: { k: WM3.patch, stride: WM3.patch, pad: 0, inH: H, inW: W, outW: pw } });
      }
      const encoderRope = this.upload(wm3RopeTable(this.cpu(`${ENCODER}.rope_embed.periods`), ph, pw), 'encoder.rope');
      const encoderRows = { groups: F, count: Ne, groupRows: Ne, start: 0 };
      for (let i = 0; i < WM3.depth; i++) {
        await this.block(`${ENCODER}.blocks.${i}`, XE, encoderRows, { dim, heads: WM3.heads, headDim: WM3.headDim, rope: encoderRope, ropePrefix: EP, domain: 'group' });
      }

      // Aggregator tokens: [camera, 16 registers, pose null, intrinsics null, patches] per frame; the
      // special tokens have one value for the first frame and one for the rest.
      const init = new Float32Array(F * N * dim);
      const special = [[`${ROOT}.camera_token`, 1], [`${ROOT}.register_token`, WM3.registers], [`${ROOT}.pose_cond_null_token`, 1], [`${ROOT}.intr_cond_null_token`, 1]];
      for (let frame = 0; frame < F; frame++) {
        let row = frame * N;
        for (const [name, count] of special) {
          const values = this.cpu(name), slot = frame === 0 ? 0 : 1;
          init.set(values.subarray(slot * count * dim, (slot + 1) * count * dim), row * dim);
          row += count;
        }
      }
      const X = this.upload(init, 'tokens');
      await this.layerNorm({ x: XE, y: X, norm: `${ENCODER}.norm`, C: dim,
        from: { groups: F, count: nPatch, groupRows: Ne, start: EP }, to: { groups: F, count: nPatch, groupRows: N, start: P } });
      await this.boundary('encoder');
      await this.tapped('aggregator/input_tokens', X, F * N * dim);
      if (stopAfter === 'encoder') return { shape, stopped: 'encoder', tokens: await this.read(X, F * N * dim) };

      stage('aggregator');
      const rope = this.upload(wm3RopeTable(this.cpu(`${ROOT}.rope_embed.periods`), ph, pw), 'rope');
      const allRows = { groups: F, count: N, groupRows: N, start: 0 };
      const prefixRows = { groups: F, count: P, groupRows: N, start: 0 };
      const blockOptions = { dim, heads: WM3.heads, headDim: WM3.headDim, qkNorm: true };
      const payloads = new Map();
      let serial = null, serialIndex = 0;
      for (let i = 0; i < WM3.depth; i++) {
        const cached = WM3.cachedLayers.includes(i);
        await this.block(`${ROOT}.frame_blocks.${i}`, X, allRows, { ...blockOptions, rope, ropePrefix: P, domain: 'group' });
        await this.tapped(`aggregator/layer${String(i).padStart(2, '0')}/frame`, X, F * N * dim);
        if (cached) {
          payloads.set(i, this.take(F * N * 2 * dim, 'payload'));
          await this.copyRows({ source: X, from: allRows, sourceStride: dim, out: payloads.get(i), to: allRows, outStride: 2 * dim, C: dim });
        }
        const name = `${ROOT}.inter_frame_blocks.${i}`;
        if (serial && WM3.serialLayers.includes(i)) {
          const order = serial.orders[serialIndex++ % serial.orders.length];
          serialReport.push({ layer: i, curve: order.curve, window: order.plan.window, windows: order.plan.windows, pad: order.plan.pad });
          await this.serialLayer(name, X, shape, order);
        } else if (WM3.registerLayers.includes(i)) {
          await this.block(name, X, prefixRows, { ...blockOptions, domain: 'all' });
        } else {
          await this.block(name, X, allRows, { ...blockOptions, domain: 'all' });
        }
        await this.tapped(`aggregator/layer${String(i).padStart(2, '0')}/inter`, X, F * N * dim);
        if (cached) await this.copyRows({ source: X, from: allRows, sourceStride: dim, out: payloads.get(i), to: allRows, outStride: 2 * dim, outColumn: dim, C: dim });
        const update = WM3.serialUpdateLayers.indexOf(i);
        if (update >= 0) {
          stage(`serial-order:${i}`);
          serial = await this.serialOrders(i, payloads.get(i), shape, this.serialWindows[update]);
          serialIndex = 0;
          if (this.tap) {
            const label = `layer${String(i).padStart(2, '0')}`;
            await this.tap(`camera/${label}/vector`, async () => serial.cameras);
            await this.tap(`probe/l${i}/depth`, async () => serial.depth);
            await this.tap(`serial/${label}/world_xyz`, async () => serial.points);
            for (const [index, order] of serial.orders.entries()) await this.tap(`serial/${label}/order${index}`, async () => order.order);
          }
          if (!WM3.dptLayers.includes(i)) { this.give(payloads.get(i)); payloads.delete(i); }
          stage('aggregator');
        }
      }
      if (stopAfter === 'aggregator') return { shape, stopped: 'aggregator', serial: serialReport };

      stage('camera');
      const cameraVectors = await this.cameraHead(payloads.get(WM3.depth - 1), shape);
      if (this.tap) await this.tap('camera/final/vector', async () => cameraVectors);
      const cameraToWorldMatrices = new Float32Array(F * 16), intrinsics = new Float32Array(F * 9);
      for (let frame = 0; frame < F; frame++) {
        const camera = cameraFromVector(cameraVectors, frame * 9, H, W);
        cameraToWorldMatrices.set(cameraToWorld(camera), frame * 16);
        intrinsics.set([camera.fx, 0, camera.cx, 0, camera.fy, camera.cy, 0, 0, 1], frame * 9);
      }

      stage('depth');
      const depth = new Float32Array(F * H * W), confidence = new Float32Array(F * H * W);
      for (let frame = 0; frame < F; frame++) {
        const logits = await this.depthHeadFrame(frame, shape, payloads);
        for (let i = 0; i < H * W; i++) {
          depth[frame * H * W + i] = Math.exp(logits[i]);
          confidence[frame * H * W + i] = 1 + Math.exp(logits[H * W + i]);
        }
      }
      if (this.tap) {
        await this.tap('output/depth', async () => depth);
        await this.tap('output/confidence', async () => confidence);
        await this.tap('output/camera_poses', async () => cameraToWorldMatrices);
        await this.tap('output/camera_intrinsics', async () => intrinsics);
      }
      stage('done');
      return {
        shape, depth, confidence, cameraVectors, cameraToWorld: cameraToWorldMatrices, intrinsics, serial: serialReport,
        stats: { ...this.stats, milliseconds: performance.now() - started, duties: this.sched.stats.duties, submits: this.sched.stats.submits },
      };
    }
  }

  destroy() {
    this.derived.forEach(buffer => buffer.destroy());
    this.derived.clear();
    this.pipelines.clear();
  }
}
