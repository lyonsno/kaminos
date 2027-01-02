#!/usr/bin/env node
// Point cloud and preview images from a saved WorldMirror 3 result (witness-parity.mjs --save).
//
//   node models/worldmirror3/export-point-cloud.mjs --result <dir> --out <dir> [--edge 0.03] [--stride 1] [--axes gl|opencv]
//
// Writes points.ply (upstream's layout: float xyz, uchar rgb), sheet.png (one row per frame:
// photo | depth | confidence | kept pixels) and export.json. No GPU.
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import { depthKeepMask, encodePly, previewRgb, worldPointCloud } from './worldmirror3-export.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []));
for (const required of ['result', 'out']) if (!args[required]) { console.error(`missing --${required}`); process.exit(2); }
const edge = Number(args.edge ?? 0.03), stride = Number(args.stride ?? 1), axes = args.axes ?? 'gl';

function encodePng(rgb, width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * width * 3, width * 3).copy(raw, y * (width * 3 + 1) + 1);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const directory = path.resolve(args.result), out = path.resolve(args.out);
await fs.mkdir(out, { recursive: true });
const result = JSON.parse(await fs.readFile(path.join(directory, 'result.json'), 'utf8'));
const { frames, height, width } = result, plane = height * width;
const floats = async (name, count) => {
  const bytes = await fs.readFile(path.join(directory, name));
  if (bytes.byteLength !== count * 4) throw new Error(`${name}: ${bytes.byteLength} bytes, expected ${count * 4}`);
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};
const images = await floats('images.f32', frames * 3 * plane), depth = await floats('depth.f32', frames * plane), confidence = await floats('confidence.f32', frames * plane);
const cameraVectors = Float32Array.from(result.cameraVectors);

const keep = depthKeepMask(depth, frames, height, width, edge);
const cloud = worldPointCloud({ images, depth, cameraVectors, frames, height, width, keep, stride, axes });
await fs.writeFile(path.join(out, 'points.ply'), encodePly(cloud.positions, cloud.colors));

const columns = 4, sheet = new Uint8Array(columns * width * frames * height * 3), perFrame = [];
for (let f = 0; f < frames; f++) {
  const d = depth.subarray(f * plane, (f + 1) * plane), c = confidence.subarray(f * plane, (f + 1) * plane), k = keep.subarray(f * plane, (f + 1) * plane);
  const positive = Uint8Array.from(d, z => (z > 0 && Number.isFinite(z) ? 1 : 0));
  const depthView = previewRgb(d, positive, { invert: true }), confidenceView = previewRgb(c, null);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, row = ((f * height + y) * columns * width) * 3;
    for (let ch = 0; ch < 3; ch++) {
      const photo = Math.round(Math.max(0, Math.min(1, images[(f * 3 + ch) * plane + i])) * 255);
      sheet[row + x * 3 + ch] = photo;
      sheet[row + (width + x) * 3 + ch] = depthView.rgb[i * 3 + ch];
      sheet[row + (2 * width + x) * 3 + ch] = confidenceView.rgb[i * 3 + ch];
      sheet[row + (3 * width + x) * 3 + ch] = k[i] ? photo : (ch === 0 ? 255 : 0);
    }
  }
  const sorted = Float32Array.from(d).sort();
  perFrame.push({ frame: f, depthMin: sorted[0], depthMedian: sorted[sorted.length >> 1], depthMax: sorted[sorted.length - 1],
    previewRange: [depthView.low, depthView.high], confidenceRange: [confidenceView.low, confidenceView.high],
    keptPixels: k.reduce((a, b) => a + b, 0), points: cloud.perFrame[f] });
}
await fs.writeFile(path.join(out, 'sheet.png'), encodePng(sheet, columns * width, frames * height));

const bounds = [0, 1, 2].map(axis => { let lo = Infinity, hi = -Infinity; for (let i = axis; i < cloud.positions.length; i += 3) { lo = Math.min(lo, cloud.positions[i]); hi = Math.max(hi, cloud.positions[i]); } return [lo, hi]; });
const summary = {
  schema: 'kaminos.worldmirror3-export.v0', source: directory, producer: result.producer, frames, height, width,
  filter: { edgeRelativeThreshold: edge, stride, note: "upstream's depth-edge filter only; its sky, visibility and voxel filters are not applied" },
  axes, points: cloud.count, bounds, perFrame,
  cameraCenters: Array.from({ length: frames }, (_, f) => [3, 7, 11].map(i => result.cameraToWorld[f * 16 + i])),
  sheet: { file: 'sheet.png', columns: ['photo', 'depth (near is warm, 2nd-98th percentile)', 'confidence', 'kept pixels (dropped are red)'] },
};
await fs.writeFile(path.join(out, 'export.json'), JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary, null, 1));
