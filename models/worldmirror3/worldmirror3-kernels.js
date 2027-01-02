// WGSL kernels for the WorldMirror 3 port that the kit does not already provide. Matrix products,
// convolutions and attention use the kit's tiled GEMM and flash-attention generators; these are the
// per-row and per-pixel steps around them. All arithmetic is f32.
//
// Row addressing. Several kernels work on a subset of token rows: per frame, only the 19 special
// tokens, or only the patch tokens. A row is named by (group g, index k) with k < count, and lives at
// row g * group_rows + start + k of its buffer. A full buffer uses group_rows = count and start = 0.

export const WM3_HEAD_DIM = 64;

// torch.nn.GELU() (exact erf form), for the kit GEMM's activation hook. erfc is the Numerical
// Recipes Chebyshev fit (fractional error below 1.2e-7).
export const WM3_GELU_WGSL = /* wgsl */`
fn wm3_erfc(x: f32) -> f32 {
  let z = abs(x);
  let t = 1.0 / (1.0 + 0.5 * z);
  let r = t * exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 +
    t * (-0.82215223 + t * 0.17087277)))))))));
  return select(2.0 - r, r, x >= 0.0);
}
fn wm3_gelu(x: f32) -> f32 { return 0.5 * x * (2.0 - wm3_erfc(x * 0.70710678118654752)); }`;

// Y[row] = LayerNorm(X[row]) * weight + bias over C channels. One workgroup per row.
export const WM3_LAYER_NORM_WGSL = /* wgsl */`
struct P { groups: u32, count: u32, C: u32, x_group_rows: u32, x_start: u32, y_group_rows: u32, y_start: u32, eps: f32 };
@group(0) @binding(0) var<storage, read> X: array<f32>;
@group(0) @binding(1) var<storage, read> Wn: array<f32>;
@group(0) @binding(2) var<storage, read> Bn: array<f32>;
@group(0) @binding(3) var<storage, read_write> Y: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
var<workgroup> red: array<f32, 64>;
@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) t: u32) {
  let r = wg.x + wg.y * 65535u;
  if (r >= p.groups * p.count) { return; }
  let g = r / p.count;
  let k = r % p.count;
  let xb = (g * p.x_group_rows + p.x_start + k) * p.C;
  let yb = (g * p.y_group_rows + p.y_start + k) * p.C;
  var s = 0.0;
  for (var c = t; c < p.C; c += 64u) { s += X[xb + c]; }
  red[t] = s;
  workgroupBarrier();
  for (var w = 32u; w > 0u; w >>= 1u) { if (t < w) { red[t] += red[t + w]; } workgroupBarrier(); }
  let mean = red[0] / f32(p.C);
  workgroupBarrier();
  var v = 0.0;
  for (var c = t; c < p.C; c += 64u) { let d = X[xb + c] - mean; v = fma(d, d, v); }
  red[t] = v;
  workgroupBarrier();
  for (var w = 32u; w > 0u; w >>= 1u) { if (t < w) { red[t] += red[t + w]; } workgroupBarrier(); }
  let inv = inverseSqrt(red[0] / f32(p.C) + p.eps);
  for (var c = t; c < p.C; c += 64u) { Y[yb + c] = (X[xb + c] - mean) * inv * Wn[c] + Bn[c]; }
}`;

// In place on fused [q | k | v] rows (each part heads * 64 wide, rows row_stride apart): per head,
// LayerNorm q and k over their 64 dims (flag 1; NORM holds q weight, q bias, k weight, k bias), then
// rotate them by the row's RoPE sin/cos (flag 2) when the row index k is at or past rope_prefix.
// ROPE holds, per patch, 64 sines then 64 cosines. v is left alone.
export const WM3_QK_PREP_WGSL = /* wgsl */`
struct P { groups: u32, count: u32, group_rows: u32, start: u32, heads: u32, row_stride: u32, flags: u32, rope_prefix: u32, eps: f32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read_write> QKV: array<f32>;
@group(0) @binding(1) var<storage, read> NORM: array<f32>;
@group(0) @binding(2) var<storage, read> ROPE: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let idx = gid.x + gid.y * 4194240u;
  if (idx >= p.groups * p.count * p.heads) { return; }
  let head = idx % p.heads;
  let r = idx / p.heads;
  let g = r / p.count;
  let k = r % p.count;
  let width = p.heads * 64u;
  let row = (g * p.group_rows + p.start + k) * p.row_stride + head * 64u;
  let normalize = (p.flags & 1u) != 0u;
  let rotate = (p.flags & 2u) != 0u && k >= p.rope_prefix;
  let rb = (k - min(k, p.rope_prefix)) * 128u;
  for (var which = 0u; which < 2u; which++) {
    let base = row + which * width;
    var v: array<f32, 64>;
    var mean = 0.0;
    for (var d = 0u; d < 64u; d++) { v[d] = QKV[base + d]; mean += v[d]; }
    if (normalize) {
      mean = mean / 64.0;
      var variance = 0.0;
      for (var d = 0u; d < 64u; d++) { let e = v[d] - mean; variance = fma(e, e, variance); }
      let inv = inverseSqrt(variance / 64.0 + p.eps);
      let nb = which * 128u;
      for (var d = 0u; d < 64u; d++) { v[d] = (v[d] - mean) * inv * NORM[nb + d] + NORM[nb + 64u + d]; }
    }
    if (rotate) {
      for (var d = 0u; d < 32u; d++) {
        let a = v[d];
        let b = v[d + 32u];
        QKV[base + d] = a * ROPE[rb + 64u + d] - b * ROPE[rb + d];
        QKV[base + d + 32u] = b * ROPE[rb + 96u + d] + a * ROPE[rb + 32u + d];
      }
    } else if (normalize) {
      for (var d = 0u; d < 64u; d++) { QKV[base + d] = v[d]; }
    }
  }
}`;

// X[row] += G * Y[row] (LayerScale residual); flag 1 applies G, otherwise plain add. X and Y rows are
// addressed separately.
export const WM3_RESIDUAL_WGSL = /* wgsl */`
struct P { groups: u32, count: u32, C: u32, x_group_rows: u32, x_start: u32, y_group_rows: u32, y_start: u32, flags: u32 };
@group(0) @binding(0) var<storage, read_write> X: array<f32>;
@group(0) @binding(1) var<storage, read> Y: array<f32>;
@group(0) @binding(2) var<storage, read> G: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  if (i >= p.groups * p.count * p.C) { return; }
  let c = i % p.C;
  let r = i / p.C;
  let g = r / p.count;
  let k = r % p.count;
  let xi = (g * p.x_group_rows + p.x_start + k) * p.C + c;
  var y = Y[(g * p.y_group_rows + p.y_start + k) * p.C + c];
  if ((p.flags & 1u) != 0u) { y = y * G[c]; }
  X[xi] = X[xi] + y;
}`;

// X[IDX[idx_off + k]] += G * Y[y_start + k] for k < count: the serialized-attention output, in curve
// order, added back to the token rows it came from.
export const WM3_SCATTER_RESIDUAL_WGSL = /* wgsl */`
struct P { count: u32, C: u32, idx_off: u32, y_start: u32 };
@group(0) @binding(0) var<storage, read_write> X: array<f32>;
@group(0) @binding(1) var<storage, read> Y: array<f32>;
@group(0) @binding(2) var<storage, read> G: array<f32>;
@group(0) @binding(3) var<storage, read> IDX: array<u32>;
@group(0) @binding(4) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  if (i >= p.count * p.C) { return; }
  let c = i % p.C;
  let k = i / p.C;
  let xi = IDX[p.idx_off + k] * p.C + c;
  X[xi] = X[xi] + G[c] * Y[(p.y_start + k) * p.C + c];
}`;

// O[o_start + k] = S[IDX[idx_off + k]] for k < count, rows C wide.
export const WM3_GATHER_ROWS_WGSL = /* wgsl */`
struct P { count: u32, C: u32, idx_off: u32, o_start: u32 };
@group(0) @binding(0) var<storage, read> S: array<f32>;
@group(0) @binding(1) var<storage, read> IDX: array<u32>;
@group(0) @binding(2) var<storage, read_write> O: array<f32>;
@group(0) @binding(3) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  if (i >= p.count * p.C) { return; }
  let c = i % p.C;
  let k = i / p.C;
  O[(p.o_start + k) * p.C + c] = S[IDX[p.idx_off + k] * p.C + c];
}`;

// Copy C columns of addressed rows: D[row_d, d_col + c] = S[row_s, s_col + c]. Row widths are
// s_stride and d_stride, so two sources can fill the halves of a wider row.
export const WM3_COPY_ROWS_WGSL = /* wgsl */`
struct P { groups: u32, count: u32, C: u32, s_group_rows: u32, s_start: u32, s_stride: u32, s_col: u32, d_group_rows: u32, d_start: u32, d_stride: u32, d_col: u32, z0: u32 };
@group(0) @binding(0) var<storage, read> S: array<f32>;
@group(0) @binding(1) var<storage, read_write> D: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  if (i >= p.groups * p.count * p.C) { return; }
  let c = i % p.C;
  let r = i / p.C;
  let g = r / p.count;
  let k = r % p.count;
  D[(g * p.d_group_rows + p.d_start + k) * p.d_stride + p.d_col + c] =
    S[(g * p.s_group_rows + p.s_start + k) * p.s_stride + p.s_col + c];
}`;

// X += ratio * sinusoidal embedding of the normalized pixel position (upstream create_uv_grid and
// position_grid_to_embed, omega_0 = 100). layout 0: token-major rows [frames * h * w, C]; layout 1:
// channel-major [C, h, w]. Channels are [sin(x w), cos(x w), sin(y w), cos(y w)], C / 4 each.
export const WM3_POS_EMBED_ADD_WGSL = /* wgsl */`
struct P { w: u32, h: u32, C: u32, channel_major: u32, frames: u32, z0: u32, z1: u32, z2: u32, ratio: f32, span_x: f32, span_y: f32, z3: u32 };
@group(0) @binding(0) var<storage, read_write> X: array<f32>;
@group(0) @binding(1) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  let area = p.w * p.h;
  if (i >= p.frames * area * p.C) { return; }
  var c = i % p.C;
  var pixel = (i / p.C) % area;
  if (p.channel_major == 1u) { c = (i / area) % p.C; pixel = i % area; }
  let x = p.span_x * (2.0 * f32(pixel % p.w) + 1.0 - f32(p.w)) / f32(p.w);
  let y = p.span_y * (2.0 * f32(pixel / p.w) + 1.0 - f32(p.h)) / f32(p.h);
  let quarter = p.C / 4u;
  let part = c / quarter;
  let omega = exp(-4.605170185988092 * f32(c % quarter) / f32(quarter));
  let arg = select(x, y, part >= 2u) * omega;
  X[i] = X[i] + p.ratio * select(sin(arg), cos(arg), (part & 1u) == 1u);
}`;

// ConvTranspose2d with kernel = stride = s and no padding, channel-major. Weights are PyTorch
// [cin, cout, s, s] as binary16 pairs in u32 words; bias f32.
export const WM3_CONV_TRANSPOSE_WGSL = /* wgsl */`
struct P { cin: u32, cout: u32, h: u32, w: u32, s: u32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read> X: array<f32>;
@group(0) @binding(1) var<storage, read> Wt: array<u32>;
@group(0) @binding(2) var<storage, read> Bv: array<f32>;
@group(0) @binding(3) var<storage, read_write> Y: array<f32>;
@group(0) @binding(4) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  let out_w = p.w * p.s;
  let out_area = p.h * p.s * out_w;
  if (i >= p.cout * out_area) { return; }
  let co = i / out_area;
  let pixel = i % out_area;
  let oy = pixel / out_w;
  let ox = pixel % out_w;
  let src_pixel = (oy / p.s) * p.w + ox / p.s;
  let tap = (co * p.s + oy % p.s) * p.s + ox % p.s;
  let weight_stride = p.cout * p.s * p.s;
  let area = p.h * p.w;
  var acc = 0.0;
  for (var ci = 0u; ci < p.cin; ci++) {
    let wi = ci * weight_stride + tap;
    acc = fma(X[ci * area + src_pixel], unpack2x16float(Wt[wi >> 1u])[wi & 1u], acc);
  }
  Y[i] = acc + Bv[co];
}`;

// Bilinear resize with align_corners = True, channel-major [C, h, w] -> [C, H, W].
export const WM3_RESIZE_BILINEAR_WGSL = /* wgsl */`
struct P { C: u32, h: u32, w: u32, H: u32, W: u32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read> X: array<f32>;
@group(0) @binding(1) var<storage, read_write> Y: array<f32>;
@group(0) @binding(2) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  let out_area = p.H * p.W;
  if (i >= p.C * out_area) { return; }
  let c = i / out_area;
  let pixel = i % out_area;
  var scale_y = 0.0;
  if (p.H > 1u) { scale_y = f32(p.h - 1u) / f32(p.H - 1u); }
  var scale_x = 0.0;
  if (p.W > 1u) { scale_x = f32(p.w - 1u) / f32(p.W - 1u); }
  let sy = scale_y * f32(pixel / p.W);
  let sx = scale_x * f32(pixel % p.W);
  let y0 = min(u32(sy), p.h - 1u);
  let x0 = min(u32(sx), p.w - 1u);
  let y1 = min(y0 + 1u, p.h - 1u);
  let x1 = min(x0 + 1u, p.w - 1u);
  let fy = sy - f32(y0);
  let fx = sx - f32(x0);
  let base = c * p.h * p.w;
  let top = (1.0 - fx) * X[base + y0 * p.w + x0] + fx * X[base + y0 * p.w + x1];
  let bottom = (1.0 - fx) * X[base + y1 * p.w + x0] + fx * X[base + y1 * p.w + x1];
  Y[i] = (1.0 - fy) * top + fy * bottom;
}`;

// X[i] = max(X[i], 0) for i < n, in place.
export const WM3_RELU_WGSL = /* wgsl */`
struct P { n: u32, z0: u32, z1: u32, z2: u32 };
@group(0) @binding(0) var<storage, read_write> X: array<f32>;
@group(0) @binding(1) var<uniform> p: P;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 16776960u;
  if (i >= p.n) { return; }
  X[i] = max(X[i], 0.0);
}`;

// Workgroup grid for `count` items at `perGroup` items per workgroup, folding past 65535 groups into y
// (the kernels above unfold it as x + y * 65535 * perGroup).
export function wm3Grid(count, perGroup) {
  const groups = Math.ceil(count / perGroup);
  return groups <= 65535 ? [groups, 1] : [65535, Math.ceil(groups / 65535)];
}
