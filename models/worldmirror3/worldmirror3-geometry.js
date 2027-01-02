// CPU side of WorldMirror 3: the camera vector, unprojection of a depth map through it, and the
// space-filling-curve order of patch tokens that the serialized attention layers use. Arithmetic
// follows upstream's float32 operation order (Math.fround per step) so curve cells land the same.

const f = Math.fround;

// Keep the quaternion's real part non-negative and the fields of view positive. `raw` is
// [frames * 9]: translation (3), quaternion xyzw (4), vertical and horizontal field of view.
export function activateCameraVectors(raw) {
  const out = new Float32Array(raw);
  for (let base = 0; base < out.length; base += 9) {
    if (out[base + 6] < 0) for (let i = 3; i < 7; i++) out[base + i] = -out[base + i];
    out[base + 7] = f(Math.max(out[base + 7], 0) + f(0.01));
    out[base + 8] = f(Math.max(out[base + 8], 0) + f(0.01));
  }
  return out;
}

// One camera vector -> world-to-camera rotation (row-major 3x3) and translation, and the pinhole
// intrinsics for an image of `height` x `width` (principal point at the image center).
export function cameraFromVector(vector, base, height, width) {
  const tx = vector[base], ty = vector[base + 1], tz = vector[base + 2];
  const i = vector[base + 3], j = vector[base + 4], k = vector[base + 5], r = vector[base + 6];
  const twoS = f(2 / f(f(f(i * i) + f(j * j)) + f(f(k * k) + f(r * r))));
  const rotation = new Float32Array([
    1 - twoS * f(f(j * j) + f(k * k)), twoS * f(f(i * j) - f(k * r)), twoS * f(f(i * k) + f(j * r)),
    twoS * f(f(i * j) + f(k * r)), 1 - twoS * f(f(i * i) + f(k * k)), twoS * f(f(j * k) - f(i * r)),
    twoS * f(f(i * k) - f(j * r)), twoS * f(f(j * k) + f(i * r)), 1 - twoS * f(f(i * i) + f(j * j)),
  ]);
  const fy = f(f(height * 0.5) / f(Math.tan(f(vector[base + 7] * 0.5))));
  const fx = f(f(width * 0.5) / f(Math.tan(f(vector[base + 8] * 0.5))));
  return { rotation, translation: new Float32Array([tx, ty, tz]), fx, fy, cx: f(width * 0.5), cy: f(height * 0.5) };
}

// Camera-to-world of a world-to-camera [R | t]: [R^T | -R^T t], as a row-major 4x4.
export function cameraToWorld({ rotation: R, translation: t }) {
  const out = new Float32Array(16);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) out[row * 4 + col] = R[col * 3 + row];
    out[row * 4 + 3] = -f(f(f(R[row] * t[0]) + f(R[3 + row] * t[1])) + f(R[6 + row] * t[2]));
  }
  out[15] = 1;
  return out;
}

// Depth [frames, h, w] -> world points [frames * h * w, 3] and validity. Pixel (u, v) is the integer
// column and row; intrinsics are for the `imageHeight` x `imageWidth` image divided by `pixelScale`
// (the patch size when `depth` is on the patch grid, 1 for a full-resolution map).
export function unprojectDepth({ depth, cameras, frames, h, w, imageHeight, imageWidth, pixelScale = 1 }) {
  const points = new Float32Array(frames * h * w * 3);
  const valid = new Uint8Array(frames * h * w);
  for (let frame = 0; frame < frames; frame++) {
    const camera = cameraFromVector(cameras, frame * 9, imageHeight, imageWidth);
    const c2w = cameraToWorld(camera);
    const fx = f(camera.fx / pixelScale), fy = f(camera.fy / pixelScale);
    const cx = f(camera.cx / pixelScale), cy = f(camera.cy / pixelScale);
    for (let v = 0; v < h; v++) {
      for (let u = 0; u < w; u++) {
        const index = (frame * h + v) * w + u;
        const z = depth[index];
        const x = f(f(f(u - cx) * z) / fx);
        const y = f(f(f(v - cy) * z) / fy);
        for (let axis = 0; axis < 3; axis++) {
          const rotated = f(f(f(x * c2w[axis * 4]) + f(y * c2w[axis * 4 + 1])) + f(z * c2w[axis * 4 + 2]));
          points[index * 3 + axis] = f(rotated + c2w[axis * 4 + 3]);
        }
        valid[index] = z > 1e-8 ? 1 : 0;
      }
    }
  }
  return { points, valid };
}

// Quantize points to a 16-bit grid over the bounding box of the valid, finite ones.
export function quantizePoints(points, valid, bits = 16) {
  const count = points.length / 3;
  const grid = 2 ** bits - 1;
  const finite = i => Number.isFinite(points[3 * i]) && Number.isFinite(points[3 * i + 1]) && Number.isFinite(points[3 * i + 2]);
  let any = false;
  for (let i = 0; i < count && !any; i++) any = Boolean(valid?.[i] ?? 1) && finite(i);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    if (any && !(Boolean(valid?.[i] ?? 1) && finite(i))) continue;
    for (let axis = 0; axis < 3; axis++) {
      const value = points[3 * i + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  const cells = new Uint16Array(count * 3);
  for (let axis = 0; axis < 3; axis++) {
    const scale = Math.max(f(max[axis] - min[axis]), f(1e-6));
    for (let i = 0; i < count; i++) {
      const cell = Math.floor(f(f(f(points[3 * i + axis] - min[axis]) / scale) * grid));
      cells[3 * i + axis] = Number.isNaN(cell) ? 0 : Math.min(grid, Math.max(0, cell));
    }
  }
  return cells;
}

// Hilbert index of a 3-D cell with `bits` bits per axis (Skilling's transform), as an exact double.
// Axis order x, y, z with x the most significant; bits <= 16.
export function hilbertCode(x, y, z, bits = 16) {
  const axes = [x, y, z];
  for (let bit = 0; bit < bits; bit++) {
    const position = bits - 1 - bit;
    const low = (1 << position) - 1;
    for (let axis = 0; axis < 3; axis++) {
      if ((axes[axis] >>> position) & 1) axes[0] ^= low;
      else {
        const flip = (axes[0] ^ axes[axis]) & low;
        axes[axis] ^= flip;
        axes[0] ^= flip;
      }
    }
  }
  // Interleave to one Gray-coded word, most significant bit first, then prefix-xor it to binary.
  let parity = 0;
  let code = 0;
  for (let bit = 0; bit < bits; bit++) {
    const position = bits - 1 - bit;
    for (let axis = 0; axis < 3; axis++) {
      parity ^= (axes[axis] >>> position) & 1;
      code = code * 2 + parity;
    }
  }
  return code;
}

// Curve order of quantized cells: `order[rank] = point`, sorted by curve index (ties keep point
// order). 'hilbert-trans' swaps the first two axes.
export function curveOrder(cells, curve, bits = 16) {
  if (curve !== 'hilbert' && curve !== 'hilbert-trans') throw new Error(`unsupported serialization curve ${curve}`);
  const count = cells.length / 3;
  const codes = new Float64Array(count);
  const swap = curve === 'hilbert-trans';
  for (let i = 0; i < count; i++) {
    const a = cells[3 * i], b = cells[3 * i + 1];
    codes[i] = hilbertCode(swap ? b : a, swap ? a : b, cells[3 * i + 2], bits);
  }
  const order = Array.from({ length: count }, (_, i) => i);
  order.sort((p, q) => codes[p] - codes[q] || p - q);
  return { order: Uint32Array.from(order), codes };
}

// Window plan of one serialized-attention layer over `count` ordered tokens: every window holds
// `window` slots; a short last window is filled with the last `pad` tokens of the order, which attend
// and are attended to but whose outputs are dropped. Returns the slot -> order-rank table.
export function serialWindowPlan(count, window) {
  const size = window <= 0 || window >= count ? count : window;
  const windows = Math.ceil(count / size);
  const pad = windows * size - count;
  const slots = new Uint32Array(windows * size);
  for (let i = 0; i < count; i++) slots[i] = i;
  for (let i = 0; i < pad; i++) slots[count + i] = count - pad + i;
  return { window: size, windows, pad, slots };
}
