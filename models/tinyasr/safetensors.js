// Minimal safetensors reader for float32 checkpoints: an 8-byte little-endian
// header length, a JSON header of { name: { dtype, shape, data_offsets } }, then
// the tensor bytes. Returns views into the given bytes, not copies.
export function readSafetensors(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const headerBytes = Number(view.getBigUint64(0, true));
  if (!(headerBytes > 0 && 8 + headerBytes <= data.byteLength)) throw new Error('not a safetensors file');
  const header = JSON.parse(new TextDecoder().decode(data.subarray(8, 8 + headerBytes)));
  const base = data.byteOffset + 8 + headerBytes, tensors = {};
  for (const [name, entry] of Object.entries(header)) {
    if (name === '__metadata__') continue;
    if (entry.dtype !== 'F32') throw new Error(`${name}: expected F32, got ${entry.dtype}`);
    const [begin, end] = entry.data_offsets, count = entry.shape.reduce((a, b) => a * b, 1);
    if (end - begin !== count * 4 || base + end > data.byteOffset + data.byteLength) throw new Error(`${name}: byte range does not match its shape`);
    // Tensor data is not guaranteed to be 4-byte aligned inside the file.
    tensors[name] = { shape: entry.shape, data: (base + begin) % 4 === 0 ? new Float32Array(data.buffer, base + begin, count)
      : new Float32Array(data.buffer.slice(base + begin, base + end)) };
  }
  return tensors;
}
