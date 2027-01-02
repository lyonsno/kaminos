// kaminos-test: node
// CPU side of the WorldMirror 3 port: binary16 rounding, the checkpoint header reader, the Hilbert
// ordering and window plan, and the camera math, the last three against tensors observed from
// upstream PyTorch (tests/fixtures/worldmirror3-serial-order.json; provenance is in the fixture).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  activateCameraVectors, cameraFromVector, cameraToWorld, curveOrder, hilbertCode, quantizePoints, serialWindowPlan, unprojectDepth,
} from '../models/worldmirror3/worldmirror3-geometry.js';
import { WM3, wm3RopeTable, wm3Shape } from '../models/worldmirror3/worldmirror3-model.js';
import { depthKeepMask, encodePly, previewRgb, turbo, worldPointCloud } from '../models/worldmirror3/worldmirror3-export.js';
import { parsePlyPointCloud } from '../src/splat-point-cloud.mjs';
import {
  float32ToHalfBits, halfBitsToNumber, packFloat32BitsAsHalfPairs, readSafetensorsHeader, wm3TensorIsHalf, wm3TensorIsUsed,
} from '../models/worldmirror3/worldmirror3-weights.js';

const bitsOf = value => new Uint32Array(new Float32Array([value]).buffer)[0];

// Round-to-nearest-even binary16: exact cases, ties, subnormals, overflow, and the platform's own
// Float16Array over a sweep when it exists.
{
  const cases = [
    [0, 0x0000], [-0, 0x8000], [1, 0x3c00], [-2, 0xc000], [65504, 0x7bff], [65520, 0x7c00], [1e10, 0x7c00], [-1e10, 0xfc00],
    [2 ** -14, 0x0400], [2 ** -24, 0x0001], [2 ** -25, 0x0000], [1.5 * 2 ** -25, 0x0001], [3 * 2 ** -25, 0x0002],
    [1 + 2 ** -11, 0x3c00], [1 + 3 * 2 ** -11, 0x3c02], [1 + 2 ** -11 + 2 ** -20, 0x3c01], [Infinity, 0x7c00], [-Infinity, 0xfc00],
  ];
  for (const [value, half] of cases) assert.equal(float32ToHalfBits(bitsOf(value)), half, `half(${value})`);
  assert.equal(float32ToHalfBits(bitsOf(NaN)) & 0x7c00, 0x7c00);
  assert.notEqual(float32ToHalfBits(bitsOf(NaN)) & 0x3ff, 0);
  if (typeof Float16Array === 'function') {
    const half = new Float16Array(1), view = new Uint16Array(half.buffer);
    let state = 99;
    for (let i = 0; i < 200000; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const value = new Float32Array(new Uint32Array([state]).buffer)[0];
      if (Number.isNaN(value)) continue;
      half[0] = value;
      assert.equal(float32ToHalfBits(state), view[0], `half of bits ${state.toString(16)}`);
    }
  }
  const values = new Float32Array([0.1, -0.2, 0.3]);
  const packed = packFloat32BitsAsHalfPairs(new Uint32Array(values.buffer));
  assert.equal(packed.length, 2);
  values.forEach((value, i) => assert.ok(Math.abs(halfBitsToNumber((packed[i >> 1] >>> (16 * (i & 1))) & 0xffff) - value) <= Math.abs(value) * 2 ** -11));
  assert.equal(packed[1] >>> 16, 0, 'odd tail is zero-padded');
}

// Checkpoint header: absolute offsets, and loud failures for a wrong dtype, a wrong byte count and
// a file whose size disagrees with its header.
{
  const build = (entries, extraBytes = 0) => {
    const json = new TextEncoder().encode(JSON.stringify(entries));
    const data = Math.max(0, ...Object.values(entries).filter(e => e.data_offsets).map(e => e.data_offsets[1]));
    const bytes = new Uint8Array(8 + json.length + data + extraBytes);
    new DataView(bytes.buffer).setBigUint64(0, BigInt(json.length), true);
    bytes.set(json, 8);
    return { size: bytes.length, read: async (start, end) => bytes.slice(start, end) };
  };
  const good = { __metadata__: { format: 'pt' }, 'a.weight': { dtype: 'F32', shape: [2, 3], data_offsets: [0, 24] }, 'a.bias': { dtype: 'F32', shape: [2], data_offsets: [24, 32] } };
  const header = await readSafetensorsHeader(build(good));
  assert.deepEqual([...header.tensors.keys()], ['a.weight', 'a.bias']);
  assert.equal(header.tensors.get('a.bias').start - header.tensors.get('a.weight').start, 24);
  assert.equal(header.tensors.get('a.weight').start, 8 + header.headerBytes);
  assert.equal(header.tensors.get('a.weight').count, 6);
  await assert.rejects(readSafetensorsHeader(build({ x: { dtype: 'F16', shape: [2], data_offsets: [0, 4] } })), /expected F32/);
  await assert.rejects(readSafetensorsHeader(build({ x: { dtype: 'F32', shape: [3], data_offsets: [0, 8] } })), /8 bytes for 3 float32/);
  await assert.rejects(readSafetensorsHeader(build(good, 4)), /its header describes/);
  assert.equal(wm3TensorIsHalf('cam_head.trunk.0.attn.qkv.weight', [6144, 2048]), true);
  assert.equal(wm3TensorIsHalf('cam_head.trunk.0.norm1.weight', [2048]), false);
  assert.equal(wm3TensorIsHalf('visual_geometry_transformer.aggregator.camera_token', [1, 2, 1, 1024]), false);
  assert.equal(wm3TensorIsUsed('visual_geometry_transformer.aggregator.pose_embed.0.weight'), false);
  assert.equal(wm3TensorIsUsed('visual_geometry_transformer.aggregator.frame_blocks.0.attn.qkv.weight'), true);
}

// Hilbert curve: a bijection on the cube whose consecutive indices are face-adjacent cells.
{
  for (const bits of [1, 2, 3]) {
    const side = 2 ** bits, cells = [];
    for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) for (let z = 0; z < side; z++) cells[hilbertCode(x, y, z, bits)] = [x, y, z];
    assert.equal(cells.filter(Boolean).length, side ** 3, `${bits}-bit codes are a bijection`);
    for (let i = 1; i < cells.length; i++) {
      const step = cells[i].reduce((sum, value, axis) => sum + Math.abs(value - cells[i - 1][axis]), 0);
      assert.equal(step, 1, `${bits}-bit curve moves one cell per step at ${i}`);
    }
  }
  assert.equal(hilbertCode(0, 0, 0, 16), 0);
  assert.ok(hilbertCode(65535, 65535, 65535, 16) < 2 ** 48);
}

// Window plan: padding repeats the tail of the order; the no-window cases collapse to one window.
{
  assert.deepEqual(serialWindowPlan(96, 64), { window: 64, windows: 2, pad: 32, slots: Uint32Array.from([...Array(96).keys(), ...Array.from({ length: 32 }, (_, i) => 64 + i)]) });
  const short = serialWindowPlan(96, 40);
  assert.deepEqual([short.window, short.windows, short.pad], [40, 3, 24]);
  assert.deepEqual([...short.slots.subarray(96)], Array.from({ length: 24 }, (_, i) => 72 + i));
  for (const window of [0, -1, 96, 4096]) assert.deepEqual([serialWindowPlan(96, window).window, serialWindowPlan(96, window).windows, serialWindowPlan(96, window).pad], [96, 1, 0]);
}

// Against upstream: its layer-16 camera and probe depth reproduce its world points, and its world
// points reproduce both of its curve orders exactly.
{
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/worldmirror3-serial-order.json', import.meta.url), 'utf8'));
  const tensor = name => {
    const entry = fixture.tensors[name], bytes = Buffer.from(entry.base64, 'base64');
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return entry.dtype === 'i32' ? new Int32Array(copy) : new Float32Array(copy);
  };
  const { frames, height, width } = fixture.provenance;
  const shape = wm3Shape(frames, height, width);
  assert.deepEqual([shape.ph, shape.pw, shape.nPatch, shape.N, shape.M], [6, 8, 48, 67, 96]);
  const cameras = tensor('camera/layer16/vector'), depth = tensor('probe/l16/depth'), world = tensor('serial/layer16/world_xyz');
  const { points, valid } = unprojectDepth({ depth, cameras, frames, h: shape.ph, w: shape.pw, imageHeight: height, imageWidth: width, pixelScale: WM3.patch });
  assert.ok(valid.every(Boolean));
  for (let i = 0; i < world.length; i++) assert.ok(Math.abs(points[i] - world[i]) <= 2e-6 * Math.max(1, Math.abs(world[i])), `world point ${i}: ${points[i]} vs ${world[i]}`);
  const cells = quantizePoints(world, null, WM3.serialBits);
  WM3.serialCurves.forEach((curve, index) => {
    const { order } = curveOrder(cells, curve, WM3.serialBits);
    assert.deepEqual([...order], [...tensor(`serial/layer16/order${index}`)], `${curve} order`);
  });
  assert.notDeepEqual([...curveOrder(cells, 'hilbert').order], [...curveOrder(cells, 'hilbert-trans').order], 'the transposed curve is a different order');
  assert.throws(() => curveOrder(cells, 'z'), /unsupported serialization curve/);

  // Final camera vectors -> camera-to-world and intrinsics.
  const final = tensor('camera/final/vector'), poses = tensor('output/camera_poses'), intrinsics = tensor('output/camera_intrinsics');
  for (let frame = 0; frame < frames; frame++) {
    const camera = cameraFromVector(final, frame * 9, height, width), c2w = cameraToWorld(camera);
    for (let i = 0; i < 16; i++) assert.ok(Math.abs(c2w[i] - poses[frame * 16 + i]) <= 2e-5, `pose ${frame}[${i}]: ${c2w[i]} vs ${poses[frame * 16 + i]}`);
    const K = [camera.fx, 0, camera.cx, 0, camera.fy, camera.cy, 0, 0, 1];
    for (let i = 0; i < 9; i++) assert.ok(Math.abs(K[i] - intrinsics[frame * 9 + i]) <= 1e-4 * Math.max(1, Math.abs(K[i])), `intrinsics ${frame}[${i}]`);
  }
}

// Camera activation, invalid depth, and the rotary table's layout.
{
  const raw = new Float32Array([1, 2, 3, 0.1, -0.2, 0.3, -0.9, -0.5, 0.7]);
  const active = activateCameraVectors(raw);
  assert.deepEqual([...active.subarray(0, 3)], [1, 2, 3]);
  for (let i = 3; i < 7; i++) assert.equal(active[i], -raw[i]);
  assert.ok(Math.abs(active[7] - 0.01) < 1e-7 && Math.abs(active[8] - 0.71) < 1e-6);
  assert.equal(activateCameraVectors(new Float32Array([0, 0, 0, 0, 0, 0, 1, 1, 1]))[6], 1);
  const identity = new Float32Array([0, 0, 0, 0, 0, 0, 1, Math.PI / 2, Math.PI / 2]);
  const { points, valid } = unprojectDepth({ depth: new Float32Array([2, 0, 2, 2]), cameras: identity, frames: 1, h: 2, w: 2, imageHeight: 2, imageWidth: 2 });
  assert.deepEqual([...valid], [1, 0, 1, 1]);
  assert.deepEqual([...points.subarray(0, 3)].map(v => Math.round(v * 1e5) / 1e5), [-2, -2, 2]);
  const cells = quantizePoints(points, valid);
  assert.deepEqual([...cells.subarray(9, 12)], [65535, 65535, 0], 'bounds come from valid points only');

  const periods = Float32Array.from({ length: 16 }, (_, i) => 100 ** (2 * i / 32));
  const table = wm3RopeTable(periods, 2, 3);
  assert.equal(table.length, 6 * 128);
  const patch = 4, ch = 2 * (1.5 / 3) - 1, cw = 2 * (1.5 / 3) - 1;
  for (let d = 0; d < 16; d++) {
    assert.ok(Math.abs(table[patch * 128 + d] - Math.sin(2 * Math.PI * ch / periods[d])) < 1e-6);
    assert.ok(Math.abs(table[patch * 128 + 64 + 16 + d] - Math.cos(2 * Math.PI * cw / periods[d])) < 1e-6);
    assert.equal(table[patch * 128 + d], table[patch * 128 + 32 + d], 'angles repeat across the two halves');
  }
}
// Export: upstream's depth-edge filter, colored world points, and a PLY the scene viewer parses.
{
  // A step from depth 1 to 2: both sides of the step are dropped, flat regions and invalid pixels' neighbors are kept.
  const width = 6, height = 3, depth = Float32Array.from({ length: width * height }, (_, i) => (i % width < 3 ? 1 : 2));
  depth[0] = 0;
  const keep = depthKeepMask(depth, 1, height, width, 0.03);
  assert.deepEqual([...keep.subarray(width, 2 * width)], [1, 1, 0, 0, 1, 1]);
  assert.deepEqual([keep[0], keep[1]], [0, 1], 'an invalid pixel is dropped without poisoning its neighbor');
  assert.ok(depthKeepMask(depth, 1, height, width, 0).every((k, i) => k === (depth[i] > 0 ? 1 : 0)), 'a zero threshold keeps every valid pixel');

  const camera = new Float32Array([0, 0, 0, 0, 0, 0, 1, Math.PI / 2, Math.PI / 2]);
  const images = new Float32Array(3 * 4); images.set([1, 0.5, 0, 0.25], 0); images.set([0, 1, 0, 0], 4); images.set([0, 0, 1, 0], 8);
  const flat = new Float32Array([2, 2, 0, 2]);
  const model = worldPointCloud({ images, depth: flat, cameraVectors: camera, frames: 1, height: 2, width: 2 });
  assert.equal(model.count, 3);
  assert.deepEqual([...model.perFrame], [3]);
  assert.deepEqual([...model.positions.subarray(0, 3)].map(v => Math.round(v * 1e5) / 1e5), [-2, -2, 2]);
  assert.deepEqual([...model.colors.subarray(0, 6)], [255, 0, 0, 128, 255, 0]);
  const gl = worldPointCloud({ images, depth: flat, cameraVectors: camera, frames: 1, height: 2, width: 2, axes: 'gl' });
  assert.deepEqual([...gl.positions.subarray(0, 3)].map(v => Math.round(v * 1e5) / 1e5), [-2, 2, -2]);
  assert.equal(worldPointCloud({ images, depth: flat, cameraVectors: camera, frames: 1, height: 2, width: 2, keep: new Uint8Array([0, 1, 1, 1]) }).count, 2);
  assert.equal(worldPointCloud({ images, depth: flat, cameraVectors: camera, frames: 1, height: 2, width: 2, stride: 2 }).count, 1);
  assert.throws(() => worldPointCloud({ images, depth: flat, cameraVectors: camera, frames: 1, height: 2, width: 2, axes: 'up' }), /unknown axes/);

  const ply = encodePly(model.positions, model.colors);
  const parsed = parsePlyPointCloud(ply.buffer);
  assert.equal(parsed.pointCount, 3);
  assert.deepEqual(parsed.bounds.min, [-2, -2, 2]);
  assert.deepEqual(parsed.bounds.max, [0, 0, 2]);
  // The viewer recenters and rescales to a two-unit box.
  assert.deepEqual([...parsed.positions], [-1, -1, 0, 1, -1, 0, 1, 1, 0]);
  assert.deepEqual([...parsed.colors.subarray(0, 3)], [1, 0, 0]);

  assert.ok(turbo(0.1)[2] > 2 * turbo(0.1)[0] && turbo(0.9)[0] > 2 * turbo(0.9)[2] && turbo(0.5)[1] > 200, 'turbo runs from blue through green to red');
  const view = previewRgb(new Float32Array([1, 2, 3, 4]), new Uint8Array([1, 1, 1, 0]), { invert: true });
  assert.deepEqual([...view.rgb.subarray(9, 12)], [0, 0, 0], 'pixels outside the mask are black');
  assert.deepEqual([...view.rgb.subarray(0, 3)], turbo(1), 'the nearest pixel takes the warm end when inverted');
  assert.deepEqual([view.low, view.high], [1, 3]);
}
console.log('WorldMirror 3 CPU geometry, ordering, weight packing and export contracts hold');
