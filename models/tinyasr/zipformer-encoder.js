// TinyASR's Zipformer encoder on WebGPU: fbank features in, joiner-projected
// encoder frames out. The graph mirrors the source module tree
// (icefall Zipformer2 as shipped in TelegramMessenger/TinyASR train/zipformer_v9a),
// with weights named by source module path.
//
// The topology is fixed but every size is a uniform: buffers are allocated for
// a maximum utterance length and one run writes the shape words, then replays
// the recorded dispatches in a single compute pass and a single submit.
import { createWebGpuTiledGemmShader } from '../../webgpu-inference-kit/src/tiled-gemm-kernel.js';
import { KERNEL_PARAMS, SHADERS, SWOOSH_L, TDT_RESULT_HEADER } from './zipformer-kernels.js';

const U = globalThis.GPUBufferUsage ?? { MAP_READ: 0x1, COPY_SRC: 0x4, COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 };
const SLOT_WORDS = 64;
const TILE = Object.freeze({ tm: 2, tn: 2, bk: 16 });
const UNIFORM = Symbol('uniform');
const product = shape => shape.reduce((a, b) => a * b, 1);
const value = (v, d) => (typeof v === 'function' ? v(d) : (v ?? 0));

// Accepts this port's array form or TinyASR's runtime_config ("encoder_dim.0", ...).
export function normalizeZipformerConfig(raw) {
  const stacks = raw.n_stacks ?? raw.encoder_dim.length;
  const list = key => (Array.isArray(raw[key]) ? raw[key]
    : raw[`${key}.0`] !== undefined ? Array.from({ length: stacks }, (_, i) => raw[`${key}.${i}`])
      : Array(stacks).fill(raw[key]));
  return Object.freeze({
    feature_dim: raw.feature_dim ?? 80, stacks, encoder_dim: list('encoder_dim'), downsampling_factor: list('downsampling_factor'),
    num_encoder_layers: list('num_encoder_layers'), num_heads: list('num_heads'), query_head_dim: list('query_head_dim'),
    value_head_dim: list('value_head_dim'), pos_head_dim: list('pos_head_dim'), pos_dim: raw.pos_dim,
  });
}

// Sizes that follow from the number of feature frames.
export function zipformerDims(config, frames, { chunk = 0, leftContextChunks = -1 } = {}) {
  const F = config.feature_dim;
  const h1 = frames - 2, h2 = Math.floor((h1 - 3) / 2) + 1, w2 = Math.floor((F - 3) / 2) + 1;
  const h3 = h2 - 2, w3 = Math.floor((w2 - 3) / 2) + 1;
  if (!(h3 >= 1)) throw new RangeError(`${frames} feature frames are too few for the encoder front end`);
  return { frames, F, h1, h2, w2, h3, w3, T0: h3, T: config.downsampling_factor.map(ds => Math.ceil(h3 / ds)),
    Tout: Math.ceil(h3 / 2), chunk, left: leftContextChunks < 0 ? 1000000 : leftContextChunks };
}

// CompactRelPositionalEncoding: rows for relative positions -(T-1)..(T-1).
export function compactRelPositions(T, dim) {
  const out = new Float32Array((2 * T - 1) * dim), compression = Math.sqrt(dim), scale = dim / (2 * Math.PI);
  for (let n = 0; n < 2 * T - 1; n++) {
    const x = n - (T - 1);
    const angle = Math.atan(compression * Math.sign(x) * (Math.log(Math.abs(x) + compression) - Math.log(compression)) / scale);
    for (let f = 0; f < dim / 2; f++) {
      out[n * dim + 2 * f] = Math.cos(angle * (f + 1));
      out[n * dim + 2 * f + 1] = Math.sin(angle * (f + 1));
    }
    out[n * dim + dim - 1] = 1;
  }
  return out;
}

const onGpu = name => name.startsWith('encoder_embed.') || name.startsWith('encoder.') || name.startsWith('joiner.encoder_proj.');

// weights: { name: { shape, data: Float32Array } }. Returns lease-shaped tensors for the encoder's own weights.
export function uploadZipformerTensors(device, weights, { label = 'tinyasr' } = {}) {
  const tensors = {}, buffers = [];
  for (const [name, { shape, data }] of Object.entries(weights)) {
    if (!onGpu(name)) continue;
    const buffer = device.createBuffer({ label: `${label}:${name}`, size: Math.max(16, data.byteLength), usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    buffers.push(buffer);
    tensors[name] = { buffer, bufferOffset: 0, byteLength: data.byteLength, shape };
  }
  return { tensors, destroy() { for (const b of buffers) b.destroy(); } };
}

// tensors: lease tensors by name ({ buffer, bufferOffset, byteLength, shape }).
// languageEmbedding: the [languages, encoder_dim[0]] table as a Float32Array.
// retainStages keeps every layer's intermediates in their own buffers so they can be read back.
// search: { weights, allowed, durations, maxZeroRun, blank } adds the greedy TDT search as the last dispatch,
// where weights holds the checkpoint's decoder.* and joiner.* tensors as { shape, data: Float32Array }.
export function createZipformerEncoder({ device, tensors, config: rawConfig, maxFeatureFrames, languageEmbedding, language = 0,
  label = 'tinyasr', retainStages = false, search = null }) {
  if (!device?.createBuffer) throw new TypeError('GPUDevice required');
  const config = normalizeZipformerConfig(rawConfig);
  const cap = zipformerDims(config, maxFeatureFrames);
  const owned = [], pending = [], named = new Map(), pipelines = new Map();
  const buffer = (bytes, usage, tag) => {
    const b = device.createBuffer({ label: `${label}:${tag}`, size: Math.max(16, Math.ceil(bytes / 4) * 4), usage });
    owned.push(b);
    return b;
  };
  const alloc = (elements, tag) => ({ buffer: buffer(elements * 4, U.STORAGE | U.COPY_SRC | U.COPY_DST, tag), tag });
  const rows = (rowCap, width, tag) => ({ ...alloc(rowCap * width, tag), width });
  const whole = view => ({ buffer: view.buffer });
  const weight = name => {
    const t = tensors[name];
    if (!t) throw new Error(`missing TinyASR tensor ${name}`);
    return t;
  };
  const wres = name => { const t = weight(name); return { buffer: t.buffer, offset: t.bufferOffset ?? 0, size: t.byteLength }; };
  const unused = { buffer: buffer(16, U.STORAGE, 'unused') };
  const name = (key, view, shape) => { named.set(key, { view, shape }); return view; };
  const grid1 = n => { const groups = Math.ceil(n / 256); return [Math.min(groups, 65535), Math.ceil(groups / 65535), 1]; };
  const record = (key, code, resources, params, groups, tag) => pending.push({ key, code, resources, params, groups, tag });
  const kernel = (kind, resources, values, threads, tag) => record(kind, SHADERS[kind], [UNIFORM, ...resources],
    d => ({ u: KERNEL_PARAMS[kind].map(field => value(values[field], d)) }), d => grid1(threads(d)), tag);

  // C[b,m,n] = sum_k A[b,m,k] B[b,k,n] (+ biasM[m]) (+ biasN[n]) (+ R[b,m,n]), then the activation.
  // Sizes, offsets and strides may be functions of the run's dims.
  function gemm({ tag, M, N, K, a, b, c, biasM = null, biasN = null, residual = null, activation = null, batch = 1,
    bNContiguous = true }) {
    const layout = { tile: TILE, biasM: Boolean(biasM), biasN: Boolean(biasN), residual: Boolean(residual), bNContiguous, activation };
    const resources = [a.resource, b.resource];
    if (biasM) resources.push(biasM);
    if (biasN) resources.push(biasN);
    if (residual) resources.push(residual);
    resources.push(c.resource, UNIFORM);
    const bm = 16 * TILE.tm, bn = 16 * TILE.tn;
    record(`gemm:${JSON.stringify(layout)}`, createWebGpuTiledGemmShader(layout), resources, d => ({
      u: [value(M, d), value(N, d), value(K, d), 0, value(a.off, d), value(a.sm, d), value(a.sk, d), value(a.sb, d),
        value(b.off, d), value(b.sk, d), value(b.sn, d), value(b.sb, d), value(c.off, d), value(c.sm, d), value(c.sn, d), value(c.sb, d)],
      f: { 3: 1 } }), d => [Math.ceil(value(N, d) / bn), Math.ceil(value(M, d) / bm), batch], tag);
  }

  // Linear over rows: y[T, out] = x[T, col..col+in] W^T + bias, W [out, in], with an optional residual and activation.
  function linear(x, prefix, T, rowCap, { col = 0, activation = null, residual = null, bias = true, out = null } = {}) {
    const w = weight(`${prefix}.weight`), [n, k] = w.shape;
    if (col + k > x.width) throw new Error(`${prefix}: input columns ${col}+${k} exceed width ${x.width}`);
    const y = out ?? rows(rowCap, n, prefix);
    if (y.width !== n) throw new Error(`${prefix}: output width ${y.width} is not ${n}`);
    gemm({ tag: prefix, M: T, N: n, K: k, a: { resource: whole(x), off: col, sm: x.width, sk: 1 },
      b: { resource: wres(`${prefix}.weight`), sk: 1, sn: k }, c: { resource: whole(y), sm: n, sn: 1 },
      biasN: bias ? wres(`${prefix}.bias`) : null, residual: residual ? whole(residual) : null, activation, bNContiguous: false });
    return y;
  }

  // Convolutional front end over [C, H, W] with H = time: three convolutions, a ConvNeXt block, a linear and BiasNorm.
  const F = config.feature_dim, D0 = config.encoder_dim[0];
  const c1 = weight('encoder_embed.conv.0.weight').shape[0], c2 = weight('encoder_embed.conv.4.weight').shape[0];
  const c3 = weight('encoder_embed.conv.7.weight').shape[0], hidden = weight('encoder_embed.convnext.pointwise_conv1.weight').shape[0];
  const area = d => d.h3 * d.w3, capArea = cap.h3 * cap.w3;
  const features = alloc(maxFeatureFrames * F, 'features');
  const conv = (x, y, prefix, values, threads) => kernel('conv2d', [whole(x), wres(`${prefix}.weight`), wres(`${prefix}.bias`), whole(y)],
    { kh: 3, kw: 3, act: 1, ...values }, threads, prefix);
  const e0 = name('embed.conv3', alloc(c1 * cap.h1 * F, 'embed.conv3'), d => [c1, d.h1, F]);
  conv(features, e0, 'encoder_embed.conv.0', { cin: 1, h: d => d.frames, w: F, cout: c1, ho: d => d.h1, wo: F, sh: 1, sw: 1, ph: 0, pw: 1 },
    d => c1 * d.h1 * F);
  const e1 = name('embed.conv6', alloc(c2 * cap.h2 * cap.w2, 'embed.conv6'), d => [c2, d.h2, d.w2]);
  conv(e0, e1, 'encoder_embed.conv.4', { cin: c1, h: d => d.h1, w: F, cout: c2, ho: d => d.h2, wo: d => d.w2, sh: 2, sw: 2 },
    d => c2 * d.h2 * d.w2);
  const e2 = name('embed.conv9', alloc(c3 * capArea, 'embed.conv9'), d => [c3, d.h3, d.w3]);
  conv(e1, e2, 'encoder_embed.conv.7', { cin: c2, h: d => d.h2, w: d => d.w2, cout: c3, ho: d => d.h3, wo: d => d.w3, sh: 1, sw: 2 },
    d => c3 * area(d));
  const e3 = alloc(c3 * capArea, 'embed.depthwise');
  kernel('depthwise2d', [whole(e2), wres('encoder_embed.convnext.depthwise_conv.weight'), wres('encoder_embed.convnext.depthwise_conv.bias'), whole(e3)],
    { c: c3, h: d => d.h3, w: d => d.w3, k: 7, pad: 3 }, d => c3 * area(d), 'encoder_embed.convnext.depthwise_conv');
  const e4 = alloc(hidden * capArea, 'embed.pointwise1');
  gemm({ tag: 'encoder_embed.convnext.pointwise_conv1', M: hidden, N: area, K: c3,
    a: { resource: wres('encoder_embed.convnext.pointwise_conv1.weight'), sm: c3, sk: 1 }, b: { resource: whole(e3), sk: area, sn: 1 },
    c: { resource: whole(e4), sm: area, sn: 1 }, biasM: wres('encoder_embed.convnext.pointwise_conv1.bias'), activation: SWOOSH_L });
  const e5 = name('embed.convnext', alloc(c3 * capArea, 'embed.convnext'), d => [c3, d.h3, d.w3]);
  gemm({ tag: 'encoder_embed.convnext.pointwise_conv2', M: c3, N: area, K: hidden,
    a: { resource: wres('encoder_embed.convnext.pointwise_conv2.weight'), sm: hidden, sk: 1 }, b: { resource: whole(e4), sk: area, sn: 1 },
    c: { resource: whole(e5), sm: area, sn: 1 }, biasM: wres('encoder_embed.convnext.pointwise_conv2.bias'), residual: whole(e2) });
  const e6 = rows(cap.T0, c3 * cap.w3, 'embed.rows');
  kernel('permuteRows', [whole(e5), whole(e6)], { c: c3, h: d => d.h3, w: d => d.w3 }, d => c3 * area(d), 'embed.rows');
  if (weight('encoder_embed.out.weight').shape[1] !== e6.width) throw new Error('front end width does not match encoder_embed.out');
  const e7 = linear(e6, 'encoder_embed.out', d => d.T0, cap.T0);
  if (languageEmbedding.length % D0) throw new Error('language embedding width does not match the encoder');
  const languageRow = buffer(D0 * 4, U.STORAGE | U.COPY_DST, 'language');
  const setLanguage = index => {
    if (!(index >= 0 && (index + 1) * D0 <= languageEmbedding.length)) throw new RangeError(`language ${index} is not in the embedding table`);
    device.queue.writeBuffer(languageRow, 0, languageEmbedding, index * D0, D0);
  };
  setLanguage(language);
  let x = name('encoder_in', rows(cap.T0, D0, 'encoder_in'), d => [d.T0, D0]);
  kernel('biasNorm', [whole(e7), wres('encoder_embed.out_norm.bias'), wres('encoder_embed.out_norm.log_scale'), { buffer: languageRow }, whole(x)],
    { t: d => d.T0, c: D0, add: 1 }, d => d.T0, 'encoder_embed.out_norm');

  // One Zipformer2EncoderLayer. Residual sums alternate between two buffers; src0 is kept for both bypasses.
  function layer(prefix, key, src0, out, S, T, rowCap, D, H, i) {
    const ds = config.downsampling_factor[i], dq = config.query_head_dim[i], dp = config.pos_head_dim[i], dv = config.value_head_dim[i];
    const stage = (tag, view) => (retainStages ? name(`${key}.${tag}`, view, d => [T(d), view.width]) : view);
    gemm({ tag: `${prefix}.self_attn_weights.linear_pos`, M: d => 2 * T(d) - 1, N: H * dp, K: config.pos_dim,
      a: { resource: whole(S.pe), sm: config.pos_dim, sk: 1 }, b: { resource: wres(`${prefix}.self_attn_weights.linear_pos.weight`), sk: 1, sn: config.pos_dim },
      c: { resource: whole(S.pos), sm: H * dp, sn: 1 }, bNContiguous: false });
    const qkp = linear(src0, `${prefix}.self_attn_weights.in_proj`, T, rowCap, { out: S.qkp });
    kernel('attnWeights', [whole(qkp), whole(S.pos), whole(S.attn)],
      { t: T, h: H, dq, dp, in_w: qkp.width, chunk: d => d.chunk, left: d => d.left, ds }, d => H * T(d), `${prefix}.self_attn_weights`);
    if (retainStages) name(`${key}.self_attn_weights`, S.attn, d => [H, T(d), T(d)]);

    const feedForward = (tag, input, output) => {
      const h = linear(input, `${prefix}.${tag}.in_proj`, T, rowCap, { activation: SWOOSH_L, out: S[tag] });
      return linear(h, `${prefix}.${tag}.out_proj`, T, rowCap, { residual: input, out: output });
    };
    const selfAttention = (tag, input, output) => {
      const values = linear(input, `${prefix}.${tag}.in_proj`, T, rowCap, { out: S.values });
      gemm({ tag: `${prefix}.${tag}`, M: T, N: dv, K: T, batch: H, a: { resource: whole(S.attn), sm: T, sk: 1, sb: d => T(d) * T(d) },
        b: { resource: whole(values), sk: H * dv, sn: 1, sb: dv }, c: { resource: whole(S.attended), sm: H * dv, sn: 1, sb: dv } });
      return linear(S.attended, `${prefix}.${tag}.out_proj`, T, rowCap, { residual: input, out: output });
    };
    const convolution = (tag, input, output) => {
      const gated = linear(input, `${prefix}.${tag}.in_proj`, T, rowCap, { out: S.gateIn });
      kernel('gateMul', [whole(gated), whole(gated), whole(S.gated)], { t: T, c: D, a_w: 2 * D, a_col: 0, g_w: 2 * D, g_col: D, mode: 2 },
        d => T(d) * D, `${prefix}.${tag}.gate`);
      const conv1d = `${prefix}.${tag}.depthwise_conv`, k = weight(`${conv1d}.chunkwise_conv.weight`).shape[2];
      kernel('depthwise1d', [whole(S.gated), wres(`${conv1d}.chunkwise_conv.weight`), wres(`${conv1d}.chunkwise_conv.bias`),
        wres(`${conv1d}.causal_conv.weight`), wres(`${conv1d}.causal_conv.bias`), wres(`${conv1d}.chunkwise_conv_scale`), whole(S.convolved)],
      { t: T, c: D, k, kc: weight(`${conv1d}.causal_conv.weight`).shape[2], chunk: d => (d.chunk ? Math.floor(d.chunk / ds) : 0), act: 1 },
      d => T(d) * D, conv1d);
      return linear(S.convolved, `${prefix}.${tag}.out_proj`, T, rowCap, { residual: input, out: output });
    };

    // Sum n of the residual chain. Odd and even sums alternate between two buffers unless stages are retained.
    const sum = n => (retainStages ? rows(rowCap, D, `${key}.sum${n}`) : n % 2 ? S.a : S.b);
    const src1 = stage('src1', feedForward('feed_forward1', src0, sum(1)));
    // NonlinAttention: (s | x | y) = in_proj(src); out_proj((attn[head 0] (x tanh(s))) * y).
    const nonlin = linear(src1, `${prefix}.nonlin_attention.in_proj`, T, rowCap, { out: S.nonlinIn });
    const hd = nonlin.width / 3;
    kernel('gateMul', [whole(nonlin), whole(nonlin), whole(S.nonlinX)], { t: T, c: hd, a_w: nonlin.width, a_col: hd, g_w: nonlin.width, g_col: 0, mode: 1 },
      d => T(d) * hd, `${prefix}.nonlin_attention.gate`);
    gemm({ tag: `${prefix}.nonlin_attention`, M: T, N: hd, K: T, a: { resource: whole(S.attn), sm: T, sk: 1 },
      b: { resource: whole(S.nonlinX), sk: hd, sn: 1 }, c: { resource: whole(S.nonlinMixed), sm: hd, sn: 1 } });
    kernel('gateMul', [whole(S.nonlinMixed), whole(nonlin), whole(S.nonlinOut)], { t: T, c: hd, a_w: hd, a_col: 0, g_w: nonlin.width, g_col: 2 * hd, mode: 0 },
      d => T(d) * hd, `${prefix}.nonlin_attention.scale`);
    const src2 = stage('src2', linear(S.nonlinOut, `${prefix}.nonlin_attention.out_proj`, T, rowCap, { residual: src1, out: sum(2) }));
    const src3 = stage('src3', selfAttention('self_attn1', src2, sum(3)));
    const src4 = stage('src4', convolution('conv_module1', src3, sum(4)));
    const src5 = stage('src5', feedForward('feed_forward2', src4, sum(5)));
    const src6 = stage('bypass_mid', sum(6));
    kernel('bypass', [whole(src0), whole(src5), wres(`${prefix}.bypass_mid.bypass_scale`), whole(src6)], { t: T, c: D, x_div: 1 },
      d => T(d) * D, `${prefix}.bypass_mid`);
    const src7 = stage('src7', selfAttention('self_attn2', src6, sum(7)));
    const src8 = stage('src8', convolution('conv_module2', src7, sum(8)));
    const src9 = stage('src9', feedForward('feed_forward3', src8, sum(9)));
    const normed = stage('norm', sum(10));
    kernel('biasNorm', [whole(src9), wres(`${prefix}.norm.bias`), wres(`${prefix}.norm.log_scale`), unused, whole(normed)], { t: T, c: D },
      T, `${prefix}.norm`);
    kernel('bypass', [whole(src0), whole(normed), wres(`${prefix}.bypass.bypass_scale`), whole(out)], { t: T, c: D, x_div: 1 },
      d => T(d) * D, `${prefix}.bypass`);
    return out;
  }

  const positions = [], outputs = [];
  config.encoder_dim.forEach((D, i) => {
    const ds = config.downsampling_factor[i], H = config.num_heads[i], T = d => d.T[i], rowCap = cap.T[i];
    const stackPrefix = `encoder.encoders.${i}`, layerPrefix = ds > 1 ? `${stackPrefix}.encoder.layers` : `${stackPrefix}.layers`;
    let input = x;
    if (x.width !== D) {
      input = rows(cap.T0, D, `stack${i}.in`);
      kernel('copyCols', [whole(x), whole(input)], { t: d => d.T0, count: D, valid: Math.min(D, x.width), src_w: x.width, dst_w: D },
        d => d.T0 * D, `stack${i}.channels`);
    }
    let current = input;
    if (ds > 1) {
      current = name(`stack${i}.downsample`, rows(rowCap, D, `stack${i}.downsample`), d => [T(d), D]);
      kernel('downsample', [whole(input), wres(`${stackPrefix}.downsample.bias`), whole(current)], { t: d => d.T0, c: D, ds, td: T },
        d => T(d) * D, `${stackPrefix}.downsample`);
    }
    const pe = alloc((2 * rowCap - 1) * config.pos_dim, `stack${i}.positions`);
    positions.push(pe);
    const first = `${layerPrefix}.0`, width = suffix => weight(`${first}.${suffix}.weight`).shape[0];
    const scratch = tag => {
      const r = (w, role) => rows(rowCap, w, `${tag}.${role}`);
      return { pe, pos: rows(2 * rowCap - 1, H * config.pos_head_dim[i], `${tag}.pos`), qkp: r(width('self_attn_weights.in_proj'), 'qkp'),
        attn: alloc(H * rowCap * rowCap, `${tag}.attn`), a: r(D, 'a'), b: r(D, 'b'),
        feed_forward1: r(width('feed_forward1.in_proj'), 'ff1'), feed_forward2: r(width('feed_forward2.in_proj'), 'ff2'),
        feed_forward3: r(width('feed_forward3.in_proj'), 'ff3'), nonlinIn: r(width('nonlin_attention.in_proj'), 'nonlinIn'),
        nonlinX: r(width('nonlin_attention.in_proj') / 3, 'nonlinX'), nonlinMixed: r(width('nonlin_attention.in_proj') / 3, 'nonlinMixed'),
        nonlinOut: r(width('nonlin_attention.in_proj') / 3, 'nonlinOut'), values: r(width('self_attn1.in_proj'), 'values'),
        attended: r(width('self_attn1.in_proj'), 'attended'), gateIn: r(2 * D, 'gateIn'), gated: r(D, 'gated'), convolved: r(D, 'convolved') };
    };
    const shared = retainStages ? null : scratch(`stack${i}`);
    const flip = retainStages ? null : [rows(rowCap, D, `stack${i}.even`), rows(rowCap, D, `stack${i}.odd`)];
    for (let j = 0; j < config.num_encoder_layers[i]; j++) {
      const key = `stack${i}.layer${j}`, out = flip ? flip[j % 2] : rows(rowCap, D, key);
      current = layer(`${layerPrefix}.${j}`, key, current, out, shared ?? scratch(key), T, rowCap, D, H, i);
      if (retainStages) name(key, current, d => [T(d), D]);
    }
    if (ds > 1) {
      const combined = rows(cap.T0, D, `stack${i}.out`);
      kernel('bypass', [whole(input), whole(current), wres(`${stackPrefix}.out_combiner.bypass_scale`), whole(combined)],
        { t: d => d.T0, c: D, x_div: ds }, d => d.T0 * D, `${stackPrefix}.out_combiner`);
      current = combined;
    }
    x = name(`stack${i}`, current, d => [d.T0, D]);
    outputs.push(x);
  });

  // The widest prefix of channels comes from the last stack; wider stacks supply the columns above it.
  const widest = Math.max(...config.encoder_dim), full = rows(cap.T0, widest, 'full');
  let filled = 0;
  for (let i = outputs.length - 1; i >= 0; i--) {
    const D = config.encoder_dim[i];
    if (D <= filled) continue;
    const start = filled, count = D - filled;
    kernel('copyCols', [whole(outputs[i]), whole(full)],
      { t: d => d.T0, count, valid: count, src_w: D, src_col: start, dst_w: widest, dst_col: start },
      d => d.T0 * count, `full.stack${i}`);
    filled = D;
  }
  const encoderOut = name('encoder_out', rows(cap.Tout, widest, 'encoder_out'), d => [d.Tout, widest]);
  kernel('downsample', [whole(full), wres('encoder.downsample_output.bias'), whole(encoderOut)], { t: d => d.T0, c: widest, ds: 2, td: d => d.Tout },
    d => d.Tout * widest, 'encoder.downsample_output');
  const projected = linear(encoderOut, 'joiner.encoder_proj', d => d.Tout, cap.Tout);
  name('joiner.encoder_proj', projected, d => [d.Tout, projected.width]);

  // Greedy TDT search over the projected frames, in the same pass: only its result needs reading back.
  let setAllowedTokens = null;
  const maxSteps = d => 6 * d.Tout;
  if (search) {
    const cpu = key => {
      const t = search.weights[key];
      if (!t) throw new Error(`missing TinyASR tensor ${key}`);
      return t;
    };
    const durations = search.durations ?? [0, 1, 2, 3, 4];
    if (durations.some((v, i) => v !== i)) throw new Error('the GPU search needs durations 0, 1, 2, ...');
    const embedding = cpu('decoder.embedding.weight'), [vocab, dim] = embedding.shape;
    const conv = cpu('decoder.conv.weight'), [, group, ctx] = conv.shape;
    const hiddenSize = cpu('decoder.lstm.weight_hh_l0').shape[1], J = projected.width, gate = cpu('decoder.lstm_gate_m.g').data[0];
    if (dim / (dim / group) !== group || conv.shape[0] !== dim) throw new Error('unexpected decoder conv grouping');
    const layout = {};
    let size = 0;
    for (const [key, count] of [['emb', vocab * dim], ['conv', conv.data.length], ['wih', 4 * hiddenSize * dim], ['whh', 4 * hiddenSize * hiddenSize],
      ['lb', 4 * hiddenSize], ['lp', dim * hiddenSize], ['wq', J * dim], ['bq', J], ['wd', durations.length * J], ['bd', durations.length],
      ['wo', vocab * J], ['bo', vocab]]) { layout[key] = size; size += count; }
    const packed = new Float32Array(layout.wo);
    packed.set(embedding.data, layout.emb);
    packed.set(conv.data, layout.conv);
    packed.set(cpu('decoder.lstm.weight_ih_l0').data, layout.wih);
    packed.set(cpu('decoder.lstm.weight_hh_l0').data, layout.whh);
    const bih = cpu('decoder.lstm.bias_ih_l0').data, bhh = cpu('decoder.lstm.bias_hh_l0').data;
    for (let r = 0; r < 4 * hiddenSize; r++) packed[layout.lb + r] = bih[r] + bhh[r];
    const lstmProj = cpu('decoder.lstm_proj.weight').data;
    for (let n = 0; n < lstmProj.length; n++) packed[layout.lp + n] = gate * lstmProj[n];
    packed.set(cpu('joiner.decoder_proj.weight').data, layout.wq);
    packed.set(cpu('joiner.decoder_proj.bias').data, layout.bq);
    packed.set(cpu('joiner.duration_linear.weight').data, layout.wd);
    packed.set(cpu('joiner.duration_linear.bias').data, layout.bd);
    const searchWeights = buffer(size * 4, U.STORAGE | U.COPY_DST, 'search.weights');
    device.queue.writeBuffer(searchWeights, 0, packed);
    const ids = buffer(vocab * 4, U.STORAGE | U.COPY_DST, 'search.ids');
    const outW = cpu('joiner.output_linear.weight').data, outB = cpu('joiner.output_linear.bias').data;
    let allowedCount = 0;
    // The token head is stored restricted to the rows that may be emitted, in the order given.
    setAllowedTokens = allowed => {
      const list = allowed ?? Array.from({ length: vocab }, (_, i) => i);
      if (!list.length || list.length > vocab) throw new RangeError('allowed tokens must name between 1 and vocab ids');
      const w = new Float32Array(list.length * J), b = new Float32Array(list.length);
      list.forEach((id, n) => { w.set(outW.subarray(id * J, (id + 1) * J), n * J); b[n] = outB[id]; });
      device.queue.writeBuffer(searchWeights, layout.wo * 4, w);
      device.queue.writeBuffer(searchWeights, layout.bo * 4, b);
      device.queue.writeBuffer(ids, 0, Uint32Array.from(list));
      allowedCount = list.length;
    };
    setAllowedTokens(search.allowed ?? null);
    const work = alloc(2 * J + 2 * hiddenSize + dim + 4 * hiddenSize + 256, 'search.work');
    const result = { buffer: buffer((TDT_RESULT_HEADER + 4 * maxSteps(cap)) * 4, U.STORAGE | U.COPY_SRC | U.COPY_DST, 'search.result') };
    kernel('tdtSearch', [whole(projected), { buffer: searchWeights }, { buffer: ids }, whole(work), whole(result)],
      { t: d => d.Tout, j: J, d: dim, h: hiddenSize, allowed: () => allowedCount, ctx, group, ndur: durations.length,
        max_run: search.maxZeroRun ?? 5, blank: search.blank ?? 0, ...layout, max_steps: maxSteps }, () => 256, 'tdt.search');
    named.set('tdt.result', { view: result, shape: d => [TDT_RESULT_HEADER + 4 * maxSteps(d)], type: 'u32' });
    // The search's scratch, for tests: the prediction network's output is `decoderOut.count` floats at `decoderOut.offset`.
    named.set('tdt.work', { view: work, shape: () => [2 * J + 2 * hiddenSize + dim + 4 * hiddenSize + 256],
      decoderOut: { offset: 2 * J + 2 * hiddenSize, count: dim } });
  }

  // Every step reads its sizes from its own slot of one uniform buffer.
  const slotBytes = Math.max(SLOT_WORDS * 4, device.limits?.minUniformBufferOffsetAlignment ?? 256);
  const uniforms = buffer(pending.length * slotBytes, U.UNIFORM | U.COPY_DST, 'params');
  const steps = pending.map((step, index) => {
    if (!pipelines.has(step.key)) {
      pipelines.set(step.key, device.createComputePipeline({ label: `${label}:${step.key.slice(0, 120)}`, layout: 'auto',
        compute: { module: device.createShaderModule({ label: `${label}:${step.key.slice(0, 120)}`, code: step.code }), entryPoint: 'main' } }));
    }
    const pipeline = pipelines.get(step.key);
    const bindGroup = device.createBindGroup({ label: `${label}:${step.tag}`, layout: pipeline.getBindGroupLayout(0),
      entries: step.resources.map((resource, binding) => ({ binding,
        resource: resource === UNIFORM ? { buffer: uniforms, offset: index * slotBytes, size: SLOT_WORDS * 4 } : resource })) });
    return { pipeline, bindGroup, params: step.params, groups: step.groups, label: step.tag, kind: step.key.split(':')[0] };
  });

  // Writes the features, the positional encodings and every step's sizes for one utterance.
  function prepare(featureData, frames, { chunk = 0, leftContextChunks = -1 } = {}) {
    if (frames > maxFeatureFrames) throw new RangeError(`${frames} feature frames exceed this encoder's capacity of ${maxFeatureFrames}`);
    if (featureData.length < frames * F) throw new RangeError('feature data is shorter than frames x feature_dim');
    const d = zipformerDims(config, frames, { chunk, leftContextChunks });
    device.queue.writeBuffer(features.buffer, 0, featureData, 0, frames * F);
    positions.forEach((view, i) => device.queue.writeBuffer(view.buffer, 0, compactRelPositions(d.T[i], config.pos_dim)));
    const words = new Uint32Array(steps.length * (slotBytes / 4)), floats = new Float32Array(words.buffer);
    steps.forEach((step, index) => {
      const { u, f = {} } = step.params(d), base = index * (slotBytes / 4);
      words.set(u, base);
      for (const [word, v] of Object.entries(f)) floats[base + Number(word)] = v;
    });
    device.queue.writeBuffer(uniforms, 0, words);
    return d;
  }

  // Diagnostic: each dispatch in its own timestamped pass (needs the timestamp-query feature).
  // Returns [{ label, kind, ms }] in order; the split into passes changes the timing it measures.
  async function profile(featureData, frames, options = {}) {
    const d = prepare(featureData, frames, options), count = steps.length;
    const querySet = device.createQuerySet({ type: 'timestamp', count: 2 * count });
    const resolved = device.createBuffer({ size: 16 * count, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const staging = device.createBuffer({ size: 16 * count, usage: U.MAP_READ | U.COPY_DST });
    const encoder = device.createCommandEncoder({ label: `${label}:profile` });
    steps.forEach((step, i) => {
      const pass = encoder.beginComputePass({ timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 } });
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.bindGroup);
      pass.dispatchWorkgroups(...step.groups(d));
      pass.end();
    });
    encoder.resolveQuerySet(querySet, 0, 2 * count, resolved, 0);
    encoder.copyBufferToBuffer(resolved, 0, staging, 0, 16 * count);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(1);
    const stamps = new BigUint64Array(staging.getMappedRange().slice(0));
    staging.unmap();
    for (const b of [staging, resolved]) b.destroy();
    querySet.destroy();
    return steps.map((step, i) => ({ label: step.label, kind: step.kind, ms: Number(stamps[2 * i + 1] - stamps[2 * i]) / 1e6 }));
  }

  async function run(featureData, frames, { read = ['joiner.encoder_proj'], ...options } = {}) {
    const d = prepare(featureData, frames, options);
    const encoder = device.createCommandEncoder({ label: `${label}:run` }), pass = encoder.beginComputePass();
    for (const step of steps) {
      pass.setPipeline(step.pipeline);
      pass.setBindGroup(0, step.bindGroup);
      pass.dispatchWorkgroups(...step.groups(d));
    }
    pass.end();
    const staged = read.map(key => {
      const entry = named.get(key);
      if (!entry) throw new Error(`no readable stage named ${key}`);
      const shape = entry.shape(d), bytes = product(shape) * 4;
      const staging = device.createBuffer({ label: `${label}:read:${key}`, size: bytes, usage: U.MAP_READ | U.COPY_DST });
      encoder.copyBufferToBuffer(entry.view.buffer, 0, staging, 0, bytes);
      return [key, staging, shape];
    });
    device.queue.submit([encoder.finish()]);
    const result = {};
    for (const [key, staging, shape] of staged) {
      await staging.mapAsync(1);
      const copy = staging.getMappedRange().slice(0);
      result[key] = { shape, data: named.get(key).type === 'u32' ? new Uint32Array(copy) : new Float32Array(copy) };
      staging.unmap();
      staging.destroy();
    }
    return { dims: d, outputs: result };
  }

  return Object.freeze({ config, capacity: cap, steps, stageNames: () => [...named.keys()], stage: key => named.get(key), run, profile, setLanguage,
    setAllowedTokens,
    dispose() { for (const b of owned) b.destroy(); } });
}

// Decodes the search's result words: { tokens, steps: [[frame, token, advance], ...], overflow }.
export function readTdtResult(words) {
  const capacity = (words.length - TDT_RESULT_HEADER) / 4, tokens = Array.from(words.subarray(TDT_RESULT_HEADER, TDT_RESULT_HEADER + words[0]));
  const base = TDT_RESULT_HEADER + capacity, steps = [];
  for (let s = 0; s < words[1]; s++) steps.push([words[base + 3 * s], words[base + 3 * s + 1], words[base + 3 * s + 2]]);
  return { tokens, steps, overflow: words[5] === 1 };
}
