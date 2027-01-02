// Turning WorldMirror 3 outputs into things to look at: the depth-edge mask and colored world
// points upstream exports, a binary PLY, and depth previews. Pure CPU, shared by Node and the page.
import { unprojectDepth } from './worldmirror3-geometry.js';

// Upstream's filter (wm_common/utils/depth.py depth_edge): a pixel is dropped when the depth range
// of its valid 3x3 neighborhood exceeds rtol times its own depth. Returns 1 for kept pixels.
export function depthKeepMask(depth, frames, height, width, rtol = 0.03) {
  const keep = new Uint8Array(frames * height * width);
  for (let f = 0; f < frames; f++) {
    const base = f * height * width;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const z = depth[base + y * width + x];
      if (!(z > 0) || !Number.isFinite(z)) continue;
      let low = Infinity, high = -Infinity;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy < 0 || xx < 0 || yy >= height || xx >= width) continue;
        const n = depth[base + yy * width + xx];
        if (!(n > 0) || !Number.isFinite(n)) continue;
        if (n < low) low = n;
        if (n > high) high = n;
      }
      keep[base + y * width + x] = rtol > 0 && (high - low) / z > rtol ? 0 : 1;
    }
  }
  return keep;
}

// World points with the input pixel's color, one per kept pixel (every `stride`-th pixel).
// axes 'opencv' is the model's frame (x right, y down, z forward from the first camera);
// 'gl' negates y and z so the first camera looks down -z with y up.
export function worldPointCloud({ images, depth, cameraVectors, frames, height, width, keep = null, stride = 1, axes = 'opencv' }) {
  const { points, valid } = unprojectDepth({ depth, cameras: cameraVectors, frames, h: height, w: width, imageHeight: height, imageWidth: width, pixelScale: 1 });
  const plane = height * width, flip = axes === 'gl' ? -1 : 1;
  if (axes !== 'gl' && axes !== 'opencv') throw new Error(`unknown axes ${axes}`);
  let count = 0;
  const wanted = i => valid[i] && (!keep || keep[i]);
  for (let f = 0; f < frames; f++) for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) if (wanted(f * plane + y * width + x)) count++;
  const positions = new Float32Array(count * 3), colors = new Uint8Array(count * 3), perFrame = new Uint32Array(frames);
  let at = 0;
  for (let f = 0; f < frames; f++) for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) {
    const i = f * plane + y * width + x;
    if (!wanted(i)) continue;
    positions[at * 3] = points[i * 3]; positions[at * 3 + 1] = flip * points[i * 3 + 1]; positions[at * 3 + 2] = flip * points[i * 3 + 2];
    for (let c = 0; c < 3; c++) colors[at * 3 + c] = Math.max(0, Math.min(255, Math.round(images[(f * 3 + c) * plane + y * width + x] * 255)));
    perFrame[f]++; at++;
  }
  return { positions, colors, count, perFrame };
}

// Binary little-endian PLY with float x y z and uchar red green blue, as upstream writes it.
export function encodePly(positions, colors) {
  const count = positions.length / 3;
  const header = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${count}\nproperty float x\nproperty float y\nproperty float z\nproperty uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n`);
  const bytes = new Uint8Array(header.length + count * 15), view = new DataView(bytes.buffer);
  bytes.set(header);
  for (let i = 0, at = header.length; i < count; i++, at += 15) {
    view.setFloat32(at, positions[i * 3], true); view.setFloat32(at + 4, positions[i * 3 + 1], true); view.setFloat32(at + 8, positions[i * 3 + 2], true);
    bytes[at + 12] = colors[i * 3]; bytes[at + 13] = colors[i * 3 + 1]; bytes[at + 14] = colors[i * 3 + 2];
  }
  return bytes;
}

// Turbo colormap (Mikhailov's polynomial fit), t in 0..1 -> [r, g, b] in 0..255.
export function turbo(t) {
  const x = Math.max(0, Math.min(1, t));
  const r = 0.13572138 + x * (4.61539260 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))));
  const g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))));
  const b = 0.10667330 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))));
  return [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v * 255))));
}

// RGB bytes for one map, scaled between its 2nd and 98th percentiles over `valid` pixels. Near is
// warm when `invert` (upstream's depth preview); pixels outside `valid` are black.
export function previewRgb(values, valid, { invert = false } = {}) {
  const sample = [];
  for (let i = 0; i < values.length; i++) if (!valid || valid[i]) sample.push(values[i]);
  const rgb = new Uint8Array(values.length * 3);
  if (!sample.length) return { rgb, low: null, high: null };
  sample.sort((a, b) => a - b);
  const at = q => sample[Math.min(sample.length - 1, Math.max(0, Math.round(q * (sample.length - 1))))];
  const low = at(0.02), high = at(0.98), span = Math.max(high - low, 1e-8);
  for (let i = 0; i < values.length; i++) {
    if (valid && !valid[i]) continue;
    const t = Math.max(0, Math.min(1, (values[i] - low) / span));
    rgb.set(turbo(invert ? 1 - t : t), i * 3);
  }
  return { rgb, low, high };
}
