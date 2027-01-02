// WorldMirror 3 weights: the released float32 safetensors checkpoint, read by byte range and
// uploaded one tensor at a time. Matrices (linear and convolution weights) are rounded to binary16
// and stored as pairs in u32 words, which the kit's tiled GEMM reads without the shader-f16 feature;
// everything else (biases, norms, layer scales, tokens) stays float32 and is also kept on the CPU.

export const WM3_CHECKPOINT = Object.freeze({
  repository: 'wangpengfeiatpolyu/WorldMirror-3',
  revision: 'b74bbf7a835b70f58b1a5287170463f69bd1c26b',
  file: 'model.safetensors',
  bytes: 4611430628,
  sha256: 'a3f169669270ba0c1cd02ee3639eb8fe510a15c07daf8fb8816ea7e9cfe49ff9',
  upstreamCommit: 'bd53ee7d7c2c3f686139675b4e5182374fce0831',
});

const ROOT = 'visual_geometry_transformer.aggregator.';
// Conditioning embedders and the mask token are never reached without priors.
const UNUSED = [`${ROOT}depth_embed.`, `${ROOT}pose_embed.`, `${ROOT}ray_embed.`, `${ROOT}patch_embed.mask_token`];

export function wm3TensorIsUsed(name) {
  return !UNUSED.some(prefix => name.startsWith(prefix));
}

// Matrices are stored as binary16; the rule is by name and rank so a reference can round the same set.
export function wm3TensorIsHalf(name, shape) {
  return name.endsWith('.weight') && shape.length >= 2;
}

// Round-to-nearest-even float32 -> binary16 bits, as torch's .half().
export function float32ToHalfBits(bits) {
  const sign = (bits >>> 16) & 0x8000;
  const exponent = (bits >>> 23) & 0xff;
  let mantissa = bits & 0x7fffff;
  if (exponent === 0xff) return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  const e = exponent - 112;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mantissa |= 0x800000;
    const shift = 14 - e;
    let half = mantissa >>> shift;
    const rest = mantissa & ((1 << shift) - 1);
    const tie = 1 << (shift - 1);
    if (rest > tie || (rest === tie && (half & 1))) half++;
    return sign | half;
  }
  let half = (e << 10) | (mantissa >>> 13);
  const rest = mantissa & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && (half & 1))) half++;
  return sign | half;
}

// Float32 values (as their u32 bits) -> binary16 pairs in u32 words, low half first.
export function packFloat32BitsAsHalfPairs(bits, out = new Uint32Array(Math.ceil(bits.length / 2))) {
  const pairs = bits.length >> 1;
  for (let i = 0; i < pairs; i++) {
    out[i] = float32ToHalfBits(bits[2 * i]) | (float32ToHalfBits(bits[2 * i + 1]) << 16);
  }
  if (bits.length & 1) out[pairs] = float32ToHalfBits(bits[bits.length - 1]);
  return out;
}

export function halfBitsToNumber(half) {
  const sign = half & 0x8000 ? -1 : 1;
  const exponent = (half >> 10) & 0x1f;
  const mantissa = half & 0x3ff;
  if (exponent === 0) return sign * mantissa * 2 ** -24;
  if (exponent === 0x1f) return mantissa ? NaN : sign * Infinity;
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15);
}

// Header of a safetensors file: tensor name -> { dtype, shape, start, end } with absolute byte offsets.
export async function readSafetensorsHeader(source) {
  const head = await source.read(0, 8);
  const view = new DataView(head.buffer, head.byteOffset, 8);
  const length = Number(view.getBigUint64(0, true));
  if (!Number.isSafeInteger(length) || length < 2 || length > 100_000_000) throw new Error(`implausible safetensors header length ${length}`);
  const json = JSON.parse(new TextDecoder().decode(await source.read(8, 8 + length)));
  const tensors = new Map();
  for (const [name, entry] of Object.entries(json)) {
    if (name === '__metadata__') continue;
    const [start, end] = entry.data_offsets;
    const count = entry.shape.reduce((a, b) => a * b, 1);
    if (entry.dtype !== 'F32') throw new Error(`${name}: expected F32, found ${entry.dtype}`);
    if (end - start !== count * 4) throw new Error(`${name}: ${end - start} bytes for ${count} float32 values`);
    tensors.set(name, { dtype: entry.dtype, shape: entry.shape, count, start: 8 + length + start, end: 8 + length + end });
  }
  const dataEnd = Math.max(...[...tensors.values()].map(t => t.end));
  if (source.size !== undefined && source.size !== dataEnd) throw new Error(`checkpoint is ${source.size} bytes; its header describes ${dataEnd}`);
  return { headerBytes: length, tensors, bytes: dataEnd };
}

// Byte-range source over an HTTP URL that honors Range requests.
export function createHttpRangeSource(url, { fetch: fetchFn = globalThis.fetch, signal } = {}) {
  return {
    url: String(url),
    async read(start, end) {
      const response = await fetchFn(url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
      if (response.status !== 206) throw new Error(`${url}: expected a 206 range response, got ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== end - start) throw new Error(`${url}: range ${start}-${end} returned ${bytes.length} bytes`);
      return bytes;
    },
  };
}

// Upload every used tensor. Returns { gpu: Map(name -> { buffer, shape, count, format }), cpu:
// Map(name -> Float32Array) for the float32 ones, bytes: { gpu, read }, destroy() }.
export async function loadWorldMirror3Weights(device, source, { onProgress = null, signal = null, only = null } = {}) {
  const header = await readSafetensorsHeader(source);
  const gpu = new Map();
  const cpu = new Map();
  const created = [];
  const totals = { gpu: 0, read: 0 };
  const names = [...header.tensors.keys()].filter(name => wm3TensorIsUsed(name) && (!only || only(name)));
  // Ascending file order keeps range reads sequential.
  names.sort((a, b) => header.tensors.get(a).start - header.tensors.get(b).start);
  const total = names.reduce((sum, name) => sum + (header.tensors.get(name).end - header.tensors.get(name).start), 0);
  try {
    for (const name of names) {
      signal?.throwIfAborted();
      const tensor = header.tensors.get(name);
      const bytes = await source.read(tensor.start, tensor.end);
      const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
      const bits = new Uint32Array(aligned.buffer, aligned.byteOffset, tensor.count);
      const half = wm3TensorIsHalf(name, tensor.shape);
      const words = half ? Math.ceil(tensor.count / 2) : tensor.count;
      const buffer = device.createBuffer({
        label: `wm3.${name}`, size: Math.max(16, Math.ceil(words / 4) * 16),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, mappedAtCreation: true,
      });
      created.push(buffer);
      const mapped = new Uint32Array(buffer.getMappedRange(), 0, words);
      if (half) packFloat32BitsAsHalfPairs(bits, mapped);
      else {
        mapped.set(bits);
        cpu.set(name, new Float32Array(bits.buffer.slice(bits.byteOffset, bits.byteOffset + tensor.count * 4)));
      }
      buffer.unmap();
      gpu.set(name, { buffer, shape: tensor.shape, count: tensor.count, format: half ? 'f16packed' : 'f32' });
      totals.gpu += buffer.size;
      totals.read += tensor.end - tensor.start;
      onProgress?.({ name, readBytes: totals.read, totalBytes: total });
    }
  } catch (error) {
    created.forEach(buffer => buffer.destroy());
    throw error;
  }
  return {
    gpu, cpu, bytes: totals, tensors: names.length,
    destroy() { created.forEach(buffer => buffer.destroy()); gpu.clear(); cpu.clear(); },
  };
}
