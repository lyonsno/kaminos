// kaminos-test: node
// Executes the WorldMirror 3 port's WGSL kernels, and its use of the kit's tiled GEMM and flash
// attention, through the model's own dispatch helpers and compares each against a CPU oracle.
import assert from 'node:assert/strict';
import { WorldMirror3Model } from '../models/worldmirror3/worldmirror3-model.js';
import * as kernels from '../models/worldmirror3/worldmirror3-kernels.js';
import { halfBitsToNumber, packFloat32BitsAsHalfPairs } from '../models/worldmirror3/worldmirror3-weights.js';
import { withKaminosGpu } from '../tools/shader-herder.mjs';

let seed = 12345;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };
const randoms = (count, scale = 1) => Float32Array.from({ length: count }, () => random() * 2 * scale);
const close = (actual, expected, tolerance, label) => {
  assert.equal(actual.length, expected.length, `${label}: length`);
  let worst = 0, at = -1;
  for (let i = 0; i < expected.length; i++) {
    const error = Math.abs(actual[i] - expected[i]) / Math.max(1, Math.abs(expected[i]));
    if (!(error <= worst)) { worst = error; at = i; }
  }
  assert.ok(worst <= tolerance, `${label}: error ${worst} at ${at} (got ${actual[at]}, expected ${expected[at]})`);
};
// erf by its Maclaurin series; exact to double rounding for |x| <= 3.
const erf = x => { let sum = 0, term = x; for (let n = 0; n < 80; n++) { sum += term / (2 * n + 1); term *= -x * x / (n + 1); } return 2 / Math.sqrt(Math.PI) * sum; };
const gelu = x => 0.5 * x * (1 + erf(x / Math.SQRT2));
const roundHalf = values => {
  const packed = packFloat32BitsAsHalfPairs(new Uint32Array(values.buffer, values.byteOffset, values.length));
  return Float32Array.from(values, (_, i) => halfBitsToNumber((packed[i >> 1] >>> (16 * (i & 1))) & 0xffff));
};

const sources = Object.entries(kernels).filter(([name, value]) => name.endsWith('_WGSL') && typeof value === 'string' && value.includes('@compute'))
  .map(([name, code]) => ({ label: name, entryPoint: 'main', code }));

await withKaminosGpu(async ctx => {
  const device = ctx.device;
  const gpu = new Map(), cpu = new Map(), owned = [];
  const model = new WorldMirror3Model(device, { gpu, cpu });
  const f32 = (name, values, shape = [values.length]) => {
    const buffer = model.upload(values, name, true); owned.push(buffer);
    gpu.set(name, { buffer, shape, count: values.length, format: 'f32' }); cpu.set(name, values);
    return values;
  };
  // A matrix stored like the checkpoint's: binary16 pairs. Returns the values the GPU will read.
  const matrix = (name, values, shape) => {
    const buffer = model.upload(packFloat32BitsAsHalfPairs(new Uint32Array(values.buffer, values.byteOffset, values.length)), name, true); owned.push(buffer);
    gpu.set(name, { buffer, shape, count: values.length, format: 'f16packed' });
    return roundHalf(values);
  };
  const input = values => model.upload(values, 'input');

  // LayerNorm over an addressed subset of rows, written compactly.
  {
    const C = 70, x = randoms(2 * 5 * C, 3), w = f32('ln.weight', randoms(C)), b = f32('ln.bias', randoms(C));
    const from = { groups: 2, count: 3, groupRows: 5, start: 1 };
    const expected = new Float32Array(6 * C);
    for (let g = 0; g < 2; g++) for (let k = 0; k < 3; k++) {
      const row = x.subarray((g * 5 + 1 + k) * C, (g * 5 + 2 + k) * C);
      const mean = row.reduce((a, v) => a + v, 0) / C;
      const variance = row.reduce((a, v) => a + (v - mean) ** 2, 0) / C;
      for (let c = 0; c < C; c++) expected[(g * 3 + k) * C + c] = (row[c] - mean) / Math.sqrt(variance + 1e-5) * w[c] + b[c];
    }
    const xb = input(x), y = model.take(6 * C);
    await model.layerNorm({ x: xb, y, norm: 'ln', C, from });
    close(await model.read(y, 6 * C), expected, 2e-5, 'layer norm');
    // Control: a valid kernel with the wrong variance term must be rejected by the same oracle.
    const honest = model.pipelines.get('layer-norm');
    const faulty = kernels.WM3_LAYER_NORM_WGSL.replace('let d = X[xb + c] - mean;', 'let d = X[xb + c];');
    assert.notEqual(faulty, kernels.WM3_LAYER_NORM_WGSL);
    model.pipelines.delete('layer-norm');
    await model.pipeline('layer-norm', faulty);
    await model.layerNorm({ x: xb, y, norm: 'ln', C, from });
    const wrong = await model.read(y, 6 * C);
    assert.throws(() => close(wrong, expected, 2e-5, 'faulty layer norm'), /faulty layer norm/);
    model.pipelines.set('layer-norm', honest);
  }

  // Per-head q/k LayerNorm and rotary rotation on fused [q | k | v] rows; v and unrotated rows intact.
  {
    const heads = 2, width = heads * 64, stride = 3 * width, rows = 5, prefix = 2;
    const qkv = randoms(rows * stride, 2);
    f32('b.attn.q_norm.weight', randoms(64)); f32('b.attn.q_norm.bias', randoms(64));
    f32('b.attn.k_norm.weight', randoms(64)); f32('b.attn.k_norm.bias', randoms(64));
    const rope = new Float32Array((rows - prefix) * 128);
    for (let i = 0; i < rows - prefix; i++) for (let d = 0; d < 64; d++) { const a = random() * 6; rope[i * 128 + d] = Math.sin(a); rope[i * 128 + 64 + d] = Math.cos(a); }
    const expected = Float32Array.from(qkv);
    for (let r = 0; r < rows; r++) for (let h = 0; h < heads; h++) for (const [which, norm] of [[0, 'q_norm'], [1, 'k_norm']]) {
      const base = r * stride + which * width + h * 64;
      const v = Array.from(qkv.subarray(base, base + 64));
      const mean = v.reduce((a, x) => a + x, 0) / 64, variance = v.reduce((a, x) => a + (x - mean) ** 2, 0) / 64;
      const n = v.map((x, d) => (x - mean) / Math.sqrt(variance + 1e-5) * cpu.get(`b.attn.${norm}.weight`)[d] + cpu.get(`b.attn.${norm}.bias`)[d]);
      for (let d = 0; d < 64; d++) {
        if (r < prefix) { expected[base + d] = n[d]; continue; }
        const sin = rope[(r - prefix) * 128 + d], cos = rope[(r - prefix) * 128 + 64 + d];
        expected[base + d] = n[d] * cos + (d < 32 ? -n[d + 32] : n[d - 32]) * sin;
      }
    }
    const buffer = input(qkv);
    await model.qkPrep({ qkv: buffer, block: 'b', qkNorm: true, rope: input(rope), ropePrefix: prefix,
      addr: { groups: 1, count: rows, groupRows: rows, start: 0 }, heads, rowStride: stride });
    close(await model.read(buffer, qkv.length), expected, 2e-5, 'qk prep');
  }

  // Layer-scaled residual into addressed rows, scatter through an index, gather, and column copies.
  {
    const C = 12, x = randoms(2 * 4 * C), y = randoms(2 * 2 * C), gamma = f32('g', randoms(C));
    const to = { groups: 2, count: 2, groupRows: 4, start: 1 };
    const expected = Float32Array.from(x);
    for (let g = 0; g < 2; g++) for (let k = 0; k < 2; k++) for (let c = 0; c < C; c++) expected[(g * 4 + 1 + k) * C + c] += gamma[c] * y[(g * 2 + k) * C + c];
    const xb = input(x);
    await model.residual({ x: xb, y: input(y), gamma: 'g', C, to });
    close(await model.read(xb, x.length), expected, 1e-6, 'residual');

    const index = Uint32Array.from([7, 2, 5]), rows = randoms(3 * C), scattered = Float32Array.from(x);
    index.forEach((row, k) => { for (let c = 0; c < C; c++) scattered[row * C + c] += gamma[c] * rows[k * C + c]; });
    const sb = input(x), ib = model.upload(index, 'index');
    await model.scatterResidual({ x: sb, y: input(rows), gamma: 'g', index: ib, count: 3, C });
    close(await model.read(sb, x.length), scattered, 1e-6, 'scatter residual');

    const gathered = model.take(4 * C);
    await model.gatherRows({ source: input(x), index: ib, out: gathered, count: 3, C, outStart: 1 });
    const got = await model.read(gathered, 4 * C);
    index.forEach((row, k) => close(got.subarray((k + 1) * C, (k + 2) * C), x.subarray(row * C, (row + 1) * C), 0, 'gather rows'));

    const wide = model.take(2 * 4 * 2 * C), all = { groups: 2, count: 4, groupRows: 4, start: 0 };
    await model.copyRows({ source: input(x), from: all, sourceStride: C, out: wide, to: all, outStride: 2 * C, C });
    await model.copyRows({ source: input(y), from: { groups: 2, count: 2, groupRows: 2, start: 0 }, sourceStride: C, out: wide, to: { groups: 2, count: 2, groupRows: 4, start: 2 }, outStride: 2 * C, outColumn: C, C });
    const copied = await model.read(wide, 2 * 4 * 2 * C);
    for (let r = 0; r < 8; r++) close(copied.subarray(r * 2 * C, r * 2 * C + C), x.subarray(r * C, (r + 1) * C), 0, 'copy rows (left half)');
    for (let g = 0; g < 2; g++) for (let k = 0; k < 2; k++) close(copied.subarray((g * 4 + 2 + k) * 2 * C + C, (g * 4 + 3 + k) * 2 * C), y.subarray((g * 2 + k) * C, (g * 2 + k + 1) * C), 0, 'copy rows (right half)');
  }

  // Sinusoidal position embedding, both layouts, against upstream's grid and embedding formulas.
  {
    const w = 5, h = 3, C = 16, aspect = 1.75, ratio = 0.1, frames = 2;
    const diagonal = Math.sqrt(aspect * aspect + 1), spanX = aspect / diagonal, spanY = 1 / diagonal;
    const embed = (px, py, c) => {
      const x = -spanX * (w - 1) / w + (w > 1 ? px * 2 * spanX * (w - 1) / w / (w - 1) : 0);
      const y = -spanY * (h - 1) / h + (h > 1 ? py * 2 * spanY * (h - 1) / h / (h - 1) : 0);
      const quarter = C / 4, omega = 1 / 100 ** ((c % quarter) / quarter), part = Math.floor(c / quarter);
      const arg = (part < 2 ? x : y) * omega;
      return part % 2 ? Math.cos(arg) : Math.sin(arg);
    };
    const tokens = randoms(frames * w * h * C), expectedTokens = Float32Array.from(tokens);
    for (let f = 0; f < frames; f++) for (let p = 0; p < w * h; p++) for (let c = 0; c < C; c++) expectedTokens[(f * w * h + p) * C + c] += ratio * embed(p % w, Math.floor(p / w), c);
    const tb = input(tokens);
    await model.posEmbedAdd({ x: tb, w, h, C, layout: 0, frames, aspect });
    close(await model.read(tb, tokens.length), expectedTokens, 2e-6, 'position embedding (token-major)');
    const planes = randoms(C * w * h), expectedPlanes = Float32Array.from(planes);
    for (let c = 0; c < C; c++) for (let p = 0; p < w * h; p++) expectedPlanes[c * w * h + p] += ratio * embed(p % w, Math.floor(p / w), c);
    const pb = input(planes);
    await model.posEmbedAdd({ x: pb, w, h, C, layout: 1, aspect });
    close(await model.read(pb, planes.length), expectedPlanes, 2e-6, 'position embedding (channel-major)');
  }

  // Transposed convolution with kernel = stride, bilinear align-corners resize, ReLU.
  {
    const cin = 3, cout = 2, h = 2, w = 3, s = 2;
    const x = randoms(cin * h * w), weight = matrix('ct.weight', randoms(cin * cout * s * s), [cin, cout, s, s]), bias = f32('ct.bias', randoms(cout));
    const expected = new Float32Array(cout * h * s * w * s);
    for (let co = 0; co < cout; co++) for (let oy = 0; oy < h * s; oy++) for (let ox = 0; ox < w * s; ox++) {
      let acc = bias[co];
      for (let ci = 0; ci < cin; ci++) acc += x[(ci * h + Math.floor(oy / s)) * w + Math.floor(ox / s)] * weight[((ci * cout + co) * s + oy % s) * s + ox % s];
      expected[(co * h * s + oy) * w * s + ox] = acc;
    }
    const y = model.take(expected.length);
    await model.convTranspose({ x: input(x), y, weight: 'ct', cin, cout, h, w, s });
    close(await model.read(y, expected.length), expected, 1e-5, 'transposed convolution');

    for (const [H, W] of [[7, 5], [1, 9], [4, 6]]) {
      const C = 2, ih = 4, iw = 3, image = randoms(C * ih * iw), resized = new Float32Array(C * H * W);
      for (let c = 0; c < C; c++) for (let oy = 0; oy < H; oy++) for (let ox = 0; ox < W; ox++) {
        const sy = H > 1 ? oy * (ih - 1) / (H - 1) : 0, sx = W > 1 ? ox * (iw - 1) / (W - 1) : 0;
        const y0 = Math.min(Math.floor(sy), ih - 1), x0 = Math.min(Math.floor(sx), iw - 1), y1 = Math.min(y0 + 1, ih - 1), x1 = Math.min(x0 + 1, iw - 1);
        const fy = sy - y0, fx = sx - x0, at = (yy, xx) => image[(c * ih + yy) * iw + xx];
        resized[(c * H + oy) * W + ox] = (1 - fy) * ((1 - fx) * at(y0, x0) + fx * at(y0, x1)) + fy * ((1 - fx) * at(y1, x0) + fx * at(y1, x1));
      }
      const out = model.take(resized.length);
      await model.resize({ x: input(image), y: out, C, h: ih, w: iw, H, W });
      close(await model.read(out, resized.length), resized, 2e-5, `bilinear resize to ${H}x${W}`);
    }

    const values = randoms(600), rb = input(values);
    await model.relu(rb, 500);
    close(await model.read(rb, 600), Float32Array.from(values, (v, i) => (i < 500 ? Math.max(v, 0) : v)), 0, 'relu');
  }

  // Kit tiled GEMM as a linear layer over batched row subsets, binary16 weights, bias and GELU.
  {
    const M = 70, K = 36, groups = 3, count = 5, groupRows = 9;
    const weight = matrix('lin.weight', randoms(M * K, 0.3), [M, K]), bias = f32('lin.bias', randoms(M));
    const x = randoms(groups * count * K), expected = Float32Array.from({ length: groups * groupRows * M }, () => 7);
    for (let g = 0; g < groups; g++) for (let k = 0; k < count; k++) for (let m = 0; m < M; m++) {
      let acc = bias[m];
      for (let i = 0; i < K; i++) acc += weight[m * K + i] * x[(g * count + k) * K + i];
      expected[(g * groupRows + 2 + k) * M + m] = gelu(acc);
    }
    const out = input(Float32Array.from({ length: expected.length }, () => 7));
    await model.gemm({ label: 'linear', weight: 'lin.weight', bias: 'lin.bias', activation: 'gelu', b: input(x), bRow: K, bBatch: count * K,
      c: out, cOffset: 2 * M, cN: M, cBatch: groupRows * M, N: count, batch: groups });
    close(await model.read(out, expected.length), expected, 1e-5, 'linear GEMM');
  }

  // Kit tiled GEMM as convolutions: strided 3x3 with bias and ReLU, 3x3 with a residual, and the
  // patch-embedding form that writes token-major rows at an offset.
  {
    const cin = 6, cout = 5, ih = 7, iw = 6, k = 3;
    const weight = matrix('conv.weight', randoms(cout * cin * k * k, 0.3), [cout, cin, k, k]), bias = f32('conv.bias', randoms(cout));
    const image = randoms(cin * ih * iw);
    const convolve = (stride, pad) => {
      const oh = Math.floor((ih + 2 * pad - k) / stride) + 1, ow = Math.floor((iw + 2 * pad - k) / stride) + 1, out = new Float32Array(cout * oh * ow);
      for (let co = 0; co < cout; co++) for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
        let acc = bias[co];
        for (let ci = 0; ci < cin; ci++) for (let ky = 0; ky < k; ky++) for (let kx = 0; kx < k; kx++) {
          const iy = oy * stride + ky - pad, ix = ox * stride + kx - pad;
          if (iy >= 0 && ix >= 0 && iy < ih && ix < iw) acc += weight[((co * cin + ci) * k + ky) * k + kx] * image[(ci * ih + iy) * iw + ix];
        }
        out[(co * oh + oy) * ow + ox] = acc;
      }
      return out;
    };
    const strided = convolve(2, 1), sb = model.take(strided.length);
    await model.conv({ label: 'conv', weight: 'conv.weight', bias: 'conv.bias', activation: 'relu', x: input(image), y: sb, inH: ih, inW: iw, k, stride: 2, pad: 1 });
    close(await model.read(sb, strided.length), strided.map(v => Math.max(v, 0)), 1e-5, 'strided convolution + ReLU');
    const same = convolve(1, 1), skip = randoms(same.length), rb = model.take(same.length);
    await model.conv({ label: 'conv', weight: 'conv.weight', bias: 'conv.bias', residual: input(skip), x: input(image), y: rb, inH: ih, inW: iw, k, pad: 1 });
    close(await model.read(rb, same.length), same.map((v, i) => v + skip[i]), 1e-5, 'convolution + residual');

    const p = 2, ph = 3, pw = 2, dim = 10, pixels = randoms(3 * ph * p * pw * p);
    const embed = matrix('patch.weight', randoms(dim * 3 * p * p, 0.3), [dim, 3, p, p]), embedBias = f32('patch.bias', randoms(dim));
    const tokens = Float32Array.from({ length: (2 + ph * pw) * dim }, () => 3);
    for (let n = 0; n < ph * pw; n++) for (let m = 0; m < dim; m++) {
      let acc = embedBias[m];
      for (let ci = 0; ci < 3; ci++) for (let ky = 0; ky < p; ky++) for (let kx = 0; kx < p; kx++) {
        acc += embed[((m * 3 + ci) * p + ky) * p + kx] * pixels[(ci * ph * p + Math.floor(n / pw) * p + ky) * pw * p + (n % pw) * p + kx];
      }
      tokens[(2 + n) * dim + m] = acc;
    }
    const tb = input(Float32Array.from({ length: tokens.length }, () => 3));
    await model.gemm({ label: 'patch', weight: 'patch.weight', bias: 'patch.bias', b: input(pixels), c: tb, cOffset: 2 * dim, cM: 1, cN: dim, N: ph * pw,
      conv: { k: p, stride: p, pad: 0, inH: ph * p, inW: pw * p, outW: pw } });
    close(await model.read(tb, tokens.length), tokens, 1e-5, 'patch embedding');
  }

  // Kit flash attention in the two layouts the serialized layers use: per-frame query groups over
  // one shared key set, and windows whose key set is wider than their query set.
  {
    const heads = 2, headDim = 64, dim = heads * headDim, stride = 3 * dim;
    const attend = (q, k, v) => {
      const out = new Float32Array(q.length * dim);
      q.forEach((qi, i) => {
        for (let h = 0; h < heads; h++) {
          const scores = k.map(kj => { let s = 0; for (let d = 0; d < headDim; d++) s += qi[h * headDim + d] * kj[h * headDim + d]; return s / Math.sqrt(headDim); });
          const top = Math.max(...scores), weights = scores.map(s => Math.exp(s - top)), total = weights.reduce((a, b) => a + b, 0);
          for (let d = 0; d < headDim; d++) out[i * dim + h * headDim + d] = weights.reduce((a, weight, j) => a + weight * v[j][h * headDim + d], 0) / total;
        }
      });
      return out;
    };
    const frames = 2, perFrame = 7, special = 3, rows = frames * perFrame, fused = randoms(rows * stride);
    const part = (row, which) => fused.subarray(row * stride + which * dim, row * stride + (which + 1) * dim);
    const allRows = Array.from({ length: rows }, (_, i) => i);
    const queries = allRows.filter(row => row % perFrame < special);
    const expected = attend(queries.map(row => part(row, 0)), allRows.map(row => part(row, 1)), allRows.map(row => part(row, 2)));
    const fb = input(fused), out = model.take(queries.length * dim);
    await model.attention({ label: 'shared keys', heads, headDim, domains: frames, queryTokens: special, keyTokens: rows,
      q: { buffer: fb, offset: 0, tokenStride: stride, domainStride: perFrame * stride },
      k: { buffer: fb, offset: dim, tokenStride: stride, domainStride: 0 }, v: { buffer: fb, offset: 2 * dim, tokenStride: stride, domainStride: 0 },
      out: { buffer: out, offset: 0, tokenStride: dim, domainStride: special * dim } });
    close(await model.read(out, expected.length), expected, 2e-5, 'attention over shared keys');

    const windows = 2, window = 4, slots = window + 3, wide = randoms(windows * slots * stride);
    const slot = (win, s, which) => wide.subarray((win * slots + s) * stride + which * dim, (win * slots + s) * stride + (which + 1) * dim);
    const expectedWindows = new Float32Array(windows * window * dim);
    for (let win = 0; win < windows; win++) {
      const keys = Array.from({ length: slots }, (_, s) => s);
      expectedWindows.set(attend(keys.slice(0, window).map(s => slot(win, s, 0)), keys.map(s => slot(win, s, 1)), keys.map(s => slot(win, s, 2))), win * window * dim);
    }
    const wb = input(wide), wo = model.take(expectedWindows.length);
    const tensor = offset => ({ buffer: wb, offset, tokenStride: stride, domainStride: slots * stride });
    await model.attention({ label: 'windows', heads, headDim, domains: windows, queryTokens: window, keyTokens: slots,
      q: tensor(0), k: tensor(dim), v: tensor(2 * dim), out: { buffer: wo, offset: 0, tokenStride: dim, domainStride: window * dim } });
    close(await model.read(wo, expectedWindows.length), expectedWindows, 2e-5, 'windowed attention');
  }

  model.runBuffers.splice(0).forEach(buffer => buffer.destroy());
  owned.forEach(buffer => buffer.destroy());
  model.destroy();
  console.log('WorldMirror 3 kernels match their CPU oracles on hardware');
}, { wgslSources: sources });
