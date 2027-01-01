// FLUX.2 VAE decoder on WebGPU, channels-last activations stored as f16 (actType 'f16', the
// default, about half the working memory) or f32, with f32 arithmetic either way.
// Mirrors diffusers: Flux2KleinPipeline latent un-packing, batch-norm
// de-normalization and un-patchify, then AutoencoderKLFlux2 post_quant_conv
// and Decoder (conv_in, mid block with single-head attention, four up blocks,
// GroupNorm + SiLU, conv_out). Weights come from pack-vae.py.
import { SCORE_BYTES, gemmShader, gemmShaderV2, softmaxShader } from './klein-kernels.js';
import { createWebGpuBufferGroup } from '../../webgpu-inference-kit/src/core.js';
import { KleinDutyScheduler } from './klein-duties.js';

const GN_EPS = 1e-6;
const GROUPS = 32;
// Query rows of decoder attention per chunk: as many as fit SCORE_BYTES of scores (at 1024 x 1024,
// 1024 of 16384 rows: 64 MiB instead of 1.07 GB), in multiples of 64.
const scoreRows = L => Math.min(L, Math.max(64, Math.floor(SCORE_BYTES / (L * 4) / 64) * 64));

// Implicit-GEMM convolution: out[pix][cout] = bias[cout] + sum_k in(pix, k) * w[cout][k],
// k = tap * Cin + ci with taps 9 (3x3, pad 1) or 1 (1x1). `up` reads a 2x nearest-upsampled input.
// xType and cType are the input and output storage types (f32 or f16).
function convStore(epilogue, cType) {
  return epilogue === 'bias' ? `c[ci] = ${cType}(v);` : `c[ci] = ${cType}(f32(c[ci]) + v);`;
}
function convShader(epilogue, xType = 'f32', cType = 'f32') {
  const store = convStore(epilogue, cType);
  return `enable f16;
struct P { M: u32, N: u32, K: u32, Cin: u32, Hout: u32, Wout: u32, Hin: u32, Win: u32, taps: u32, w_off: u32, b_off: u32, up: u32 };
@group(0) @binding(0) var<storage, read> x: array<${xType}>;
@group(0) @binding(1) var<storage, read> w: array<f16>;
@group(0) @binding(2) var<storage, read_write> c: array<${cType}>;
@group(0) @binding(3) var<uniform> p: P;
var<workgroup> ta: array<f32, 1024>;
var<workgroup> tb: array<f32, 1024>;
fn load_in(m: u32, k: u32) -> f32 {
  let oy = m / p.Wout; let ox = m % p.Wout;
  let tap = k / p.Cin; let ci = k % p.Cin;
  if (p.taps == 1u) { return f32(x[m * p.Cin + ci]); }
  let down = p.up == 2u;
  let iy = select(i32(oy) + i32(tap / 3u) - 1, i32(oy * 2u + tap / 3u), down);
  let ix = select(i32(ox) + i32(tap % 3u) - 1, i32(ox * 2u + tap % 3u), down);
  if (iy < 0 || ix < 0 || iy >= i32(select(p.Hout,p.Hin,down)) || ix >= i32(select(p.Wout,p.Win,down))) { return 0.0; }
  var sy = u32(iy); var sx = u32(ix);
  if (p.up == 1u) { sy = sy / 2u; sx = sx / 2u; }
  return f32(x[(sy * p.Win + sx) * p.Cin + ci]);
}
@compute @workgroup_size(16, 16)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let tid = lid.y * 16u + lid.x;
  let m0 = wid.y * 64u; let n0 = wid.x * 64u;
  var acc: array<array<f32, 4>, 4>;
  for (var k0 = 0u; k0 < p.K; k0 += 16u) {
    for (var q = 0u; q < 4u; q++) {
      let idx = tid + q * 256u; let kk = idx % 16u; let rr = idx / 16u; let k = k0 + kk;
      let m = m0 + rr; var av = 0.0;
      if (m < p.M && k < p.K) { av = load_in(m, k); }
      ta[kk * 64u + rr] = av;
      let n = n0 + rr; var bv = 0.0;
      if (n < p.N && k < p.K) { bv = f32(w[p.w_off + n * p.K + k]); }
      tb[kk * 64u + rr] = bv;
    }
    workgroupBarrier();
    for (var kk = 0u; kk < 16u; kk++) {
      var av: array<f32, 4>; var bv: array<f32, 4>;
      for (var i = 0u; i < 4u; i++) { av[i] = ta[kk * 64u + lid.y * 4u + i]; }
      for (var j = 0u; j < 4u; j++) { bv[j] = tb[kk * 64u + lid.x * 4u + j]; }
      for (var i = 0u; i < 4u; i++) { for (var j = 0u; j < 4u; j++) { acc[i][j] = fma(av[i], bv[j], acc[i][j]); } }
    }
    workgroupBarrier();
  }
  for (var i = 0u; i < 4u; i++) {
    let m = m0 + lid.y * 4u + i; if (m >= p.M) { continue; }
    for (var j = 0u; j < 4u; j++) {
      let n = n0 + lid.x * 4u + j; if (n >= p.N) { continue; }
      let v = acc[i][j] + f32(w[p.b_off + n]);
      let ci = m * p.N + n;
      ${store}
    }
  }
}`;
}

// Conv v2: the GEMM-v2 structure for the implicit-GEMM convolution. vec4 loads run along
// input channels, which are contiguous in channels-last activations and never cross a tap
// because Cin is a multiple of 4; K tile 32; selectable shared-tile type; m_base selects a
// pixel-row range so a cooperative caller can split one convolution into duties.
function convShaderV2(epilogue, sType, xType = 'f32', cType = 'f32') {
  const store = convStore(epilogue, cType);
  return `enable f16;
struct P { M: u32, N: u32, K: u32, Cin: u32, Hout: u32, Wout: u32, Hin: u32, Win: u32, taps: u32, w_off: u32, b_off: u32, up: u32,
  m_base: u32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read> x: array<vec4<${xType}>>;
@group(0) @binding(1) var<storage, read> w: array<f16>;
@group(0) @binding(2) var<storage, read_write> c: array<${cType}>;
@group(0) @binding(3) var<uniform> p: P;
var<workgroup> ta: array<${sType}, 2048>;
var<workgroup> tb: array<${sType}, 2048>;
fn load4(m: u32, k: u32) -> vec4<f32> {
  let tap = k / p.Cin; let ci = k % p.Cin;
  if (p.taps == 1u) { return vec4<f32>(x[(m * p.Cin + ci) / 4u]); }
  let oy = m / p.Wout; let ox = m % p.Wout;
  let down = p.up == 2u;
  let iy = select(i32(oy) + i32(tap / 3u) - 1, i32(oy * 2u + tap / 3u), down);
  let ix = select(i32(ox) + i32(tap % 3u) - 1, i32(ox * 2u + tap % 3u), down);
  if (iy < 0 || ix < 0 || iy >= i32(select(p.Hout,p.Hin,down)) || ix >= i32(select(p.Wout,p.Win,down))) { return vec4<f32>(0.0); }
  var sy = u32(iy); var sx = u32(ix);
  if (p.up == 1u) { sy = sy / 2u; sx = sx / 2u; }
  return vec4<f32>(x[((sy * p.Win + sx) * p.Cin + ci) / 4u]);
}
@compute @workgroup_size(16, 16)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let tid = lid.y * 16u + lid.x;
  let m0 = p.m_base + wid.y * 64u; let n0 = wid.x * 64u;
  var acc: array<array<f32, 4>, 4>;
  for (var k0 = 0u; k0 < p.K; k0 += 32u) {
    for (var q = 0u; q < 2u; q++) {
      let idx = tid + q * 256u; let row = idx / 8u; let c4 = idx % 8u; let k = k0 + c4 * 4u;
      let m = m0 + row; var av = vec4<f32>(0.0);
      if (m < p.M && k < p.K) { av = load4(m, k); }
      let n = n0 + row; var bv = vec4<f32>(0.0);
      if (n < p.N && k < p.K) {
        let wi = p.w_off + n * p.K + k;
        bv = vec4<f32>(f32(w[wi]), f32(w[wi + 1u]), f32(w[wi + 2u]), f32(w[wi + 3u]));
      }
      for (var cc = 0u; cc < 4u; cc++) { ta[(c4 * 4u + cc) * 64u + row] = ${sType}(av[cc]); tb[(c4 * 4u + cc) * 64u + row] = ${sType}(bv[cc]); }
    }
    workgroupBarrier();
    for (var kk = 0u; kk < 32u; kk++) {
      var av: array<f32, 4>; var bv: array<f32, 4>;
      for (var i = 0u; i < 4u; i++) { av[i] = f32(ta[kk * 64u + lid.y * 4u + i]); }
      for (var j = 0u; j < 4u; j++) { bv[j] = f32(tb[kk * 64u + lid.x * 4u + j]); }
      for (var i = 0u; i < 4u; i++) { for (var j = 0u; j < 4u; j++) { acc[i][j] = fma(av[i], bv[j], acc[i][j]); } }
    }
    workgroupBarrier();
  }
  for (var i = 0u; i < 4u; i++) {
    let m = m0 + lid.y * 4u + i; if (m >= p.M) { continue; }
    for (var j = 0u; j < 4u; j++) {
      let n = n0 + lid.x * 4u + j; if (n >= p.N) { continue; }
      let v = acc[i][j] + f32(w[p.b_off + n]);
      let ci = m * p.N + n;
      ${store}
    }
  }
}`;
}

// GroupNorm statistics over channels-last x [HW][C]: mode 0 sums values, mode 1 sums
// squared deviations from the finalized mean. One workgroup per (group, chunk).
const gnPartialShader = xType => `enable f16;
struct P { HW: u32, C: u32, chunk: u32, chunks: u32, mode: u32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read> x: array<${xType}>;
@group(0) @binding(1) var<storage, read> stats: array<f32>;
@group(0) @binding(2) var<storage, read_write> part: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
var<workgroup> red: array<f32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let g = wid.x; let ch = wid.y; let t = lid.x;
  let cg = p.C / ${GROUPS}u; let p0 = ch * p.chunk; let p1 = min(p0 + p.chunk, p.HW);
  let mean = stats[g * 2u];
  var s = 0.0;
  for (var e = t; e < (p1 - p0) * cg; e += 256u) {
    let v = f32(x[(p0 + e / cg) * p.C + g * cg + e % cg]);
    if (p.mode == 0u) { s += v; } else { let d = v - mean; s += d * d; }
  }
  red[t] = s; workgroupBarrier();
  for (var w = 128u; w > 0u; w >>= 1u) { if (t < w) { red[t] += red[t + w]; } workgroupBarrier(); }
  if (t == 0u) { part[g * p.chunks + ch] = red[0]; }
}`;

const gnFinalizeShader = `struct P { HW: u32, C: u32, chunks: u32, mode: u32, eps: f32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read> part: array<f32>;
@group(0) @binding(1) var<storage, read_write> stats: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
var<workgroup> red: array<f32, 256>;
@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  let g = wid.x; let t = lid.x;
  var s = 0.0;
  for (var i = t; i < p.chunks; i += 256u) { s += part[g * p.chunks + i]; }
  red[t] = s; workgroupBarrier();
  for (var w = 128u; w > 0u; w >>= 1u) { if (t < w) { red[t] += red[t + w]; } workgroupBarrier(); }
  if (t == 0u) {
    let n = f32(p.HW * (p.C / ${GROUPS}u));
    if (p.mode == 0u) { stats[g * 2u] = red[0] / n; } else { stats[g * 2u + 1u] = inverseSqrt(red[0] / n + p.eps); }
  }
}`;

const gnApplyShader = actType => `enable f16;
struct P { n: u32, C: u32, gamma_off: u32, beta_off: u32, silu: u32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read> x: array<${actType}>;
@group(0) @binding(1) var<storage, read> stats: array<f32>;
@group(0) @binding(2) var<storage, read> w: array<f16>;
@group(0) @binding(3) var<storage, read_write> y: array<${actType}>;
@group(0) @binding(4) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x + gid.y * 65535u * 256u; if (i >= p.n) { return; }
  let c = i % p.C; let g = c / (p.C / ${GROUPS}u);
  var v = (f32(x[i]) - stats[g * 2u]) * stats[g * 2u + 1u] * f32(w[p.gamma_off + c]) + f32(w[p.beta_off + c]);
  if (p.silu == 1u) { v = v / (1.0 + exp(-v)); }
  y[i] = ${actType}(v);
}`;

// Packed transformer latents [h*w][128] -> de-normalized, un-patchified channels-last [2h*2w][32].
const latentPrepShader = `struct P { h: u32, w: u32, eps: f32, z0: u32 };
@group(0) @binding(0) var<storage, read> lat: array<f32>;
@group(0) @binding(1) var<storage, read> bn: array<f32>;
@group(0) @binding(2) var<storage, read_write> y: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x; let W2 = p.w * 2u; if (i >= p.h * 2u * W2 * 32u) { return; }
  let c32 = i % 32u; let pix = i / 32u; let yy = pix / W2; let xx = pix % W2;
  let c = c32 * 4u + (yy % 2u) * 2u + (xx % 2u);
  let tok = (yy / 2u) * p.w + (xx / 2u);
  y[i] = lat[tok * 128u + c] * sqrt(bn[128u + c] + p.eps) + bn[c];
}`;

// Live preview input: the clean-latent estimate x0 = x_t - sigma * velocity (rectified flow), from
// packed transformer latents, de-normalized and un-patchified like latentPrepShader.
const previewPrepShader = `struct P { h: u32, w: u32, eps: f32, sigma: f32 };
@group(0) @binding(0) var<storage, read> lat: array<f32>;
@group(0) @binding(1) var<storage, read> vel: array<f32>;
@group(0) @binding(2) var<storage, read> bn: array<f32>;
@group(0) @binding(3) var<storage, read_write> y: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x; let W2 = p.w * 2u; if (i >= p.h * 2u * W2 * 32u) { return; }
  let c32 = i % 32u; let pix = i / 32u; let yy = pix / W2; let xx = pix % W2;
  let c = c32 * 4u + (yy % 2u) * 2u + (xx % 2u);
  let j = ((yy / 2u) * p.w + (xx / 2u)) * 128u + c;
  y[i] = (lat[j] - p.sigma * vel[j]) * sqrt(bn[128u + c] + p.eps) + bn[c];
}`;

const transposeShader = `struct P { rows: u32, cols: u32, z0: u32, z1: u32 };
@group(0) @binding(0) var<storage, read> x: array<f32>;
@group(0) @binding(1) var<storage, read_write> y: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = gid.x; let r = gid.y; if (r >= p.rows || c >= p.cols) { return; }
  y[c * p.rows + r] = x[r * p.cols + c];
}`;

export class KleinVaeDecoder {
  constructor(device, manifest, allocations) {
    this.device = device; this.manifest = manifest; this.pipelines = {};
    this.sched = new KleinDutyScheduler(device, { label: 'klein.vae' });
    this.actType = 'f16';
    this.weightBuffers = createWebGpuBufferGroup(device, allocations);
    this.inputBuffers = createWebGpuBufferGroup(device, allocations);
    this.workBuffers = createWebGpuBufferGroup(device, allocations);
    this.tensors = Object.fromEntries(manifest.bundle.tensors.map(t => [t.name, t]));
  }

  async load(bytes) {
    this.wbuf = this.weightBuffers.createBuffer({ size: Math.ceil(bytes.byteLength / 4) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.weightBuffers.queue.writeBuffer(this.wbuf, 0, bytes);
    const bnMean = this.tensors['bn.running_mean'], bnVar = this.tensors['bn.running_var'];
    this.bn = this.weightBuffers.createBuffer({ size: 256 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.weightBuffers.queue.writeBuffer(this.bn, 0, bytes, bnMean.offset, 512);
    this.weightBuffers.queue.writeBuffer(this.bn, 512, bytes, bnVar.offset, 512);
    this.weightBuffers.publish();
  }

  pipeline(key, code) {
    if (!this.pipelines[key] && this.pipelineCollector) { this.pipelineCollector.set(`${this.constructor.name}:${key}`, { owner: this, key, code }); return null; }
    if (!this.pipelines[key]) {
      this.syncCompiles = (this.syncCompiles ?? 0) + 1; (this.syncCompiledKeys ??= []).push(key);
      this.pipelines[key] = this.device.createComputePipeline({ layout: 'auto', compute: { module: this.device.createShaderModule({ code }), entryPoint: 'main' } });
    }
    return this.pipelines[key];
  }
  buffer(bytes, owner = this.device) { return owner.createBuffer({ size: Math.max(16, Math.ceil(bytes / 16) * 16), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }); }
  uniform(words) {
    const b = this.device.createBuffer({ size: Math.ceil(words.length * 4 / 16) * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(b, 0, new Uint32Array(words)); return this.sched.track(b);
  }
  f32bits(x) { return new Uint32Array(new Float32Array([x]).buffer)[0]; }
  dispatch(enc, pipe, buffers, x, y = 1, z = 1) {
    if (!pipe) return;
    const bind = this.device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: buffers.map((b, i) => ({ binding: i, resource: { buffer: b } })) });
    const e = enc?.encoder ? enc.encoder() : enc;
    const pass = e.beginComputePass(); pass.setPipeline(pipe); pass.setBindGroup(0, bind); pass.dispatchWorkgroups(x, y, z); pass.end();
  }
  t(name) { const t = this.tensors[name]; if (!t) throw new Error(`missing VAE tensor ${name}`); return t; }

  // Under a cooperative schedule a convolution above the duty budget runs as pixel-row
  // ranges (conv v2 only) with a split point between them.
  // xType/cType: storage types of x and out (default: the activation type).
  async conv(enc, x, out, name, { Hin, Win, Cin, up = false, down = false, epilogue = 'bias', xType = this.actType, cType = this.actType }) {
    const wt = this.t(`${name}.weight`), bt = this.t(`${name}.bias`);
    const [Cout, K] = wt.shape; const taps = K / Cin;
    const Hout = up ? Hin * 2 : down ? Math.floor(Hin/2) : Hin, Wout = up ? Win * 2 : down ? Math.floor(Win/2) : Win, M = Hout * Wout;
    const v2 = (this.convVersion ?? 2) === 2 && Cin % 4 === 0;
    const st = this.sharedType ?? 'f32';
    const pipe = v2 ? this.pipeline(`conv2-${epilogue}-${st}-${xType}-${cType}`, convShaderV2(epilogue, st, xType, cType))
      : this.pipeline(`conv-${epilogue}-${xType}-${cType}`, convShader(epilogue, xType, cType));
    const issue = (mBase, mCount) => {
      this.dispatch(enc, pipe, [x, this.wbuf, out, this.uniform([M, Cout, K, Cin, Hout, Wout, Hin, Win, taps, wt.offset / 2, bt.offset / 2, down ? 2 : up ? 1 : 0, mBase, 0, 0, 0])],
        Math.ceil(Cout / 64), Math.ceil(mCount / 64));
      this.sched.addFlops(2 * mCount * Cout * K);
    };
    const flops = 2 * M * Cout * K, budget = this.sched.budget();
    if (!v2 || flops <= budget) issue(0, M);
    else {
      const rows = Math.max(64, Math.floor(budget / (2 * Cout * K) / 64) * 64);
      for (let mBase = 0; mBase < M; mBase += rows) {
        issue(mBase, Math.min(rows, M - mBase));
        await this.sched.boundary(`${name}[${mBase}]`);
      }
    }
    return { H: Hout, W: Wout, C: Cout };
  }

  groupNorm(enc, x, y, name, { HW, C, silu }) {
    const chunk = 1024, chunks = Math.ceil(HW / chunk);
    const at = this.actType;
    const partial = this.pipeline(`gn-partial-${at}`, gnPartialShader(at)), fin = this.pipeline('gn-finalize', gnFinalizeShader);
    for (const mode of [0, 1]) {
      this.dispatch(enc, partial, [x, this.gnStats, this.gnPart, this.uniform([HW, C, chunk, chunks, mode, 0, 0, 0])], GROUPS, chunks);
      this.dispatch(enc, fin, [this.gnPart, this.gnStats, this.uniform([HW, C, chunks, mode, this.f32bits(GN_EPS), 0, 0, 0])], GROUPS);
    }
    const n = HW * C, groups = Math.ceil(n / 256);
    this.dispatch(enc, this.pipeline(`gn-apply-${at}`, gnApplyShader(at)), [x, this.gnStats, this.wbuf, y,
      this.uniform([n, C, this.t(`${name}.weight`).offset / 2, this.t(`${name}.bias`).offset / 2, silu ? 1 : 0, 0, 0, 0])],
      Math.min(groups, 65535), Math.ceil(groups / 65535));
  }

  get actBytes() { return this.actType === 'f16' ? 2 : 4; }
  copy(enc, src, dst, bytes) { (enc?.encoder ? enc.encoder() : enc).copyBufferToBuffer(src, 0, dst, 0, bytes); }

  async resnet(enc, x, out, name, s, CoutNew) {
    const { H, W, C } = s; const HW = H * W; const Cout = CoutNew ?? C;
    this.groupNorm(enc, x, this.t1, `${name}.norm1`, { HW, C, silu: true });
    await this.conv(enc, this.t1, this.t2, `${name}.conv1`, { Hin: H, Win: W, Cin: C });
    this.groupNorm(enc, this.t2, this.t1, `${name}.norm2`, { HW, C: Cout, silu: true });
    if (this.tensors[`${name}.conv_shortcut.weight`]) await this.conv(enc, x, out, `${name}.conv_shortcut`, { Hin: H, Win: W, Cin: C });
    else this.copy(enc, x, out, HW * C * this.actBytes);
    await this.conv(enc, this.t1, out, `${name}.conv2`, { Hin: H, Win: W, Cin: Cout, epilogue: 'bias-add' });
    return { H, W, C: Cout };
  }

  // Single-head attention over latent pixels in query-row chunks that reuse one scores buffer of at most
  // SCORE_BYTES (see scoreRows); cooperative runs also size the chunks to the duty budget.
  async attention(enc, x, out, name, s) {
    const { H, W, C } = s; const L = H * W;
    this.groupNorm(enc, x, this.t1, `${name}.group_norm`, { HW: L, C, silu: false });
    // Attention runs at latent resolution in f32 (q, k, v, its output and the scores).
    await this.conv(enc, this.t1, this.q, `${name}.to_q`, { Hin: H, Win: W, Cin: C, cType: 'f32' });
    await this.conv(enc, this.t1, this.k, `${name}.to_k`, { Hin: H, Win: W, Cin: C, cType: 'f32' });
    await this.conv(enc, this.t1, this.v, `${name}.to_v`, { Hin: H, Win: W, Cin: C, cType: 'f32' });
    this.dispatch(enc, this.pipeline('transpose', transposeShader), [this.v, this.vt, this.uniform([L, C, 0, 0])], Math.ceil(C / 16), Math.ceil(L / 16));
    const st = this.sharedType ?? 'f32';
    const v2 = (this.convVersion ?? 2) === 2;
    const g = v2 ? this.pipeline(`gemm2-f32-store-${st}`, gemmShaderV2({ bType: 'f32', epilogue: 'store', sType: st }))
      : this.pipeline('gemm-f32-store', gemmShader({ bType: 'f32', epilogue: 'store' }));
    const budget = this.sched.budget();
    const rows = !v2 ? L : Math.min(scoreRows(L), !Number.isFinite(budget) ? L : Math.max(64, Math.floor(budget / (4 * L * C) / 64) * 64));
    for (let r0 = 0; r0 < L; r0 += rows) {
      const rn = Math.min(rows, L - r0);
      // Rows r0.. of q score into rows 0.. of the scores buffer; their outputs land at rows r0.. of v.
      this.dispatch(enc, g, [this.q, this.k, this.scores, this.uniform([rn, L, C, this.f32bits(1 / Math.sqrt(C)), r0 * C, C, 0, 0, C, 0, 0, L, 0, 0, 0, 0, 0, 0, 0, 0])], Math.ceil(L / 64), Math.ceil(rn / 64));
      this.dispatch(enc, this.pipeline('softmax', softmaxShader()), [this.scores, this.uniform([rn, L, 0, 0])], rn);
      this.dispatch(enc, g, [this.scores, this.vt, this.v, this.uniform([rn, C, L, this.f32bits(1), 0, L, 0, 0, L, 0, r0 * C, C, 0, 0, 0, 0, 0, 0, 0, 0])], Math.ceil(C / 64), Math.ceil(rn / 64));
      this.sched.addFlops(4 * rn * L * C);
      if (rn < L) await this.sched.boundary(`${name}.rows[${r0}]`);
    }
    this.copy(enc, x, out, L * C * this.actBytes);
    await this.conv(enc, this.v, out, `${name}.to_out.0`, { Hin: H, Win: W, Cin: C, epilogue: 'bias-add', xType: 'f32' });
    return s;
  }

  // Decoder input [2h*2w][32], sized per image shape.
  allocateInput(latH, latW) {
    this.inputBuffers.destroy();
    this.prepped = this.buffer(latH * 2 * latW * 2 * 32 * 4, this.inputBuffers);
    this.latH = latH; this.latW = latW;
  }

  // Working activations for decode(), allocated after the input (kept if the shape matches).
  allocate(latH, latW) {
    if (!this.inputBuffers.size || this.latH !== latH || this.latW !== latW) this.allocateInput(latH, latW);
    this.releaseWork();
    // Largest activation: 256 channels at full resolution (up block 2 output, upsampled). t2 holds
    // only convolution outputs inside resnets, at most 128 channels at full resolution.
    const H = latH * 16, W = latW * 16;
    const big = H * W * 256 * this.actBytes;
    const allocate = bytes => this.buffer(bytes, this.workBuffers);
    this.a = allocate(big); this.b = allocate(big); this.t1 = allocate(big); this.t2 = allocate(big / 2);
    const Lm = latH * 2 * latW * 2;
    this.q = allocate(Lm * 512 * 4); this.k = allocate(Lm * 512 * 4); this.v = allocate(Lm * 512 * 4); this.vt = allocate(Lm * 512 * 4);
    this.rgb = allocate(H * W * 3 * 4);
    this.scores = allocate(scoreRows(Lm) * Lm * 4);
    this.gnPart = allocate(GROUPS * Math.ceil(H * W / 1024) * 4); this.gnStats = allocate(GROUPS * 2 * 4);
  }

  // Free the working activations (including this.out), or everything with release().
  releaseWork() {
    this.workBuffers.destroy();
    for (const name of ['a', 'b', 't1', 't2', 'q', 'k', 'v', 'vt', 'scores', 'rgb', 'gnPart', 'gnStats']) this[name] = null;
    this.out = null;
  }
  release() { this.releaseWork(); this.inputBuffers.destroy(); this.prepped = null; }
  // Free everything, weights included; the instance is unusable afterwards.
  destroy() { this.release(); this.weightBuffers.destroy(); this.wbuf = null; this.bn = null; }

  // Live preview: x0 = latents - sigma * velocity for packed latents of latH x latW tokens, written
  // as decoder-space channels-last [2h*2w][32] f32 into `out`.
  prepPreview(enc, packed, velocity, sigma, latH, latW, out) {
    const n = latH * 2 * latW * 2 * 32;
    this.dispatch(enc, this.pipeline('preview-prep', previewPrepShader), [packed, velocity, this.bn, out,
      this.uniform([latH, latW, this.f32bits(this.manifest.config.batch_norm_eps), this.f32bits(sigma)])], Math.ceil(n / 256));
  }

  // Packed latents (GPU buffer [h*w][128]) -> decoder input [2h*2w][32] in this.prepped.
  prepLatents(enc, packed) {
    const n = this.latH * 2 * this.latW * 2 * 32;
    this.dispatch(enc, this.pipeline('latent-prep', latentPrepShader), [packed, this.bn, this.prepped,
      this.uniform([this.latH, this.latW, this.f32bits(this.manifest.config.batch_norm_eps), 0])], Math.ceil(n / 256));
  }

  // Decode channels-last latents [2h*2w][32] (GPU buffer) to channels-last RGB [H*W][3] in this.out.
  // Uncooperatively every resnet, attention and upsampler ends its own command buffer; under a
  // cooperative schedule the scheduler submits at the duty budget. Resolves when the GPU is done.
  async decode(z) {
    const enc = this.sched;
    const cut = label => this.sched.boundary(label, { force: !this.sched.cooperative });
    let s = { H: this.latH * 2, W: this.latW * 2, C: 32 };
    await this.conv(enc, z, this.t2, 'post_quant_conv', { Hin: s.H, Win: s.W, Cin: 32, xType: 'f32' });
    s = await this.conv(enc, this.t2, this.a, 'decoder.conv_in', { Hin: s.H, Win: s.W, Cin: 32 });
    let cur = this.a, other = this.b;
    const swap = label => { [cur, other] = [other, cur]; return cut(label); };
    s = await this.resnet(enc, cur, other, 'decoder.mid_block.resnets.0', s); await swap('vae.mid.resnet0');
    s = await this.attention(enc, cur, other, 'decoder.mid_block.attentions.0', s); await swap('vae.mid.attention');
    s = await this.resnet(enc, cur, other, 'decoder.mid_block.resnets.1', s); await swap('vae.mid.resnet1');
    const outCh = [512, 512, 256, 128];
    for (let u = 0; u < 4; u++) {
      for (let r = 0; r < 3; r++) {
        s = await this.resnet(enc, cur, other, `decoder.up_blocks.${u}.resnets.${r}`, s, r === 0 ? outCh[u] : undefined); await swap(`vae.up${u}.resnet${r}`);
      }
      if (u < 3) { s = await this.conv(enc, cur, other, `decoder.up_blocks.${u}.upsamplers.0.conv`, { Hin: s.H, Win: s.W, Cin: s.C, up: true }); await swap(`vae.up${u}.upsample`); }
    }
    this.groupNorm(enc, cur, this.t1, 'decoder.conv_norm_out', { HW: s.H * s.W, C: s.C, silu: true });
    s = await this.conv(enc, this.t1, this.rgb, 'decoder.conv_out', { Hin: s.H, Win: s.W, Cin: s.C, cType: 'f32' });
    this.out = this.rgb;
    await this.sched.flush('vae.end');
    return s;
  }

  // Uniforms now live with the duty that used them; kept for callers of the earlier API.
  releaseUniforms() {}
}
