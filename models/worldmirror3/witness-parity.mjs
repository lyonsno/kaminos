#!/usr/bin/env node
// Parity witness: run the WebGPU port on Dawn against tensors exported from upstream PyTorch
// (export-reference.py) and report the error of every tensor both sides produced.
//
//   node models/worldmirror3/witness-parity.mjs --checkpoint model.safetensors --reference <export dir> --out <dir> [--save <dir>]
//
// report.json is written on every exit, naming the phase reached. The run fails when the adapter is
// not Apple hardware, when the reference is not a completed export, when a reference tensor that the
// port should produce was never compared, or when any compared tensor is outside tolerance.
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { createGpuTestContext } from '../../tools/shader-herder.mjs';
import { WM3, WorldMirror3Model } from './worldmirror3-model.js';
import { WM3_CHECKPOINT, loadWorldMirror3Weights } from './worldmirror3-weights.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]] : pairs), []));
for (const required of ['checkpoint', 'reference', 'out']) if (!args[required]) { console.error(`missing --${required}`); process.exit(2); }
const tolerance = Number(args.tolerance ?? 1e-3);
const out = path.resolve(args.out);
await fs.mkdir(out, { recursive: true });

const report = {
  schema: 'kaminos.worldmirror3-parity.v0', status: 'running', phase: 'start',
  requested: { ...args, tolerance },
  effective: {}, comparisons: [], missing: [], failures: [],
};
const writeReport = () => fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
const fail = message => { report.failures.push(message); };

async function fileSource(file) {
  const handle = await fs.open(file, 'r');
  const { size } = await handle.stat();
  return {
    size, close: () => handle.close(),
    async read(start, end) {
      const bytes = new Uint8Array(end - start);
      const { bytesRead } = await handle.read(bytes, 0, end - start, start);
      if (bytesRead !== end - start) throw new Error(`short read at ${start}: ${bytesRead} of ${end - start}`);
      return bytes;
    },
  };
}

let ctx = null, source = null, weights = null, model = null;
try {
  report.phase = 'reference';
  const reference = path.resolve(args.reference);
  const referenceReport = JSON.parse(await fs.readFile(path.join(reference, 'report.json'), 'utf8'));
  if (referenceReport.status !== 'complete') throw new Error(`reference export is ${referenceReport.status}, not complete`);
  const manifest = JSON.parse(await fs.readFile(path.join(reference, 'manifest.json'), 'utf8'));
  const effective = referenceReport.effective;
  report.effective.reference = {
    directory: reference, upstreamCommit: referenceReport.declared?.upstreamCommit ?? null,
    attentionDtypes: effective.attentionDtypes, weights: effective.weights ?? 'f32', torch: effective.torch, device: effective.device,
    serialWindowsConfigured: effective.serialWindowsConfigured, serialLayers: effective.serialLayers,
    frames: effective.frames, height: effective.height, width: effective.width, tensors: effective.tensors,
  };
  const serialWindows = WM3.serialUpdateLayers.map(layer => effective.serialWindowsConfigured[String(layer)]);
  const load = async name => {
    const entry = manifest[name];
    const bytes = await fs.readFile(path.join(reference, entry.file));
    const expected = entry.shape.reduce((a, b) => a * b, 1);
    if (bytes.byteLength !== expected * 4) throw new Error(`${name}: ${bytes.byteLength} bytes for shape ${entry.shape}`);
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    return entry.dtype === 'i32' ? new Int32Array(copy) : new Float32Array(copy);
  };

  report.phase = 'device';
  const megabytes = Number(args['max-buffer-mb'] ?? 1024);
  ctx = await createGpuTestContext({ requiredLimits: { maxStorageBufferBindingSize: megabytes * 2 ** 20, maxBufferSize: megabytes * 2 ** 20 } });
  report.effective.adapter = ctx.adapterInfo;
  if (ctx.adapterInfo.vendor !== 'apple' || ctx.adapterInfo.isFallbackAdapter) throw new Error(`adapter is not Apple hardware: ${JSON.stringify(ctx.adapterInfo)}`);
  const device = ctx.device;
  const deviceErrors = [];
  device.addEventListener?.('uncapturederror', event => deviceErrors.push(String(event.error?.message ?? event.error)));

  report.phase = 'weights';
  const checkpoint = path.resolve(args.checkpoint);
  source = await fileSource(checkpoint);
  report.effective.checkpoint = { path: checkpoint, bytes: source.size, expectedBytes: WM3_CHECKPOINT.bytes, expectedSha256: WM3_CHECKPOINT.sha256 };
  if (source.size !== WM3_CHECKPOINT.bytes) throw new Error(`checkpoint is ${source.size} bytes, expected ${WM3_CHECKPOINT.bytes}`);
  if (args['verify-sha256'] === 'true') {
    const hash = createHash('sha256');
    for (let at = 0; at < source.size; at += 2 ** 26) hash.update(await source.read(at, Math.min(source.size, at + 2 ** 26)));
    report.effective.checkpoint.sha256 = hash.digest('hex');
    if (report.effective.checkpoint.sha256 !== WM3_CHECKPOINT.sha256) throw new Error(`checkpoint sha256 ${report.effective.checkpoint.sha256} is not the pinned release`);
  }
  const loadStarted = performance.now();
  weights = await loadWorldMirror3Weights(device, source);
  report.effective.weights = { tensors: weights.tensors, gpuBytes: weights.bytes.gpu, readBytes: weights.bytes.read, seconds: (performance.now() - loadStarted) / 1000, matrices: 'binary16 pairs in u32' };

  report.phase = 'forward';
  model = new WorldMirror3Model(device, weights, { serialWindows });
  report.effective.serialWindows = serialWindows;
  const images = await load('input/images');
  const seen = new Set();
  model.tap = async (name, read) => {
    // Per-frame DPT taps compare against the matching frame of the reference tensor.
    const frameTap = /^dpt\/f(\d+)\/(.+)$/.exec(name);
    const referenceName = frameTap ? `dpt/${frameTap[2]}` : name;
    if (!manifest[referenceName]) return;
    const expectedAll = await load(referenceName);
    const actual = await read();
    let expected = expectedAll;
    if (frameTap) {
      const per = expectedAll.length / effective.frames;
      expected = expectedAll.subarray(Number(frameTap[1]) * per, (Number(frameTap[1]) + 1) * per);
    }
    seen.add(referenceName);
    const entry = { name, values: expected.length };
    if (actual.length !== expected.length) {
      entry.error = `length ${actual.length} vs reference ${expected.length}`;
      fail(`${name}: ${entry.error}`);
    } else if (manifest[referenceName].dtype === 'i32') {
      let mismatches = 0;
      for (let i = 0; i < expected.length; i++) if (actual[i] !== expected[i]) mismatches++;
      entry.mismatches = mismatches;
      if (mismatches) fail(`${name}: ${mismatches} of ${expected.length} indices differ`);
    } else {
      let maxAbs = 0, sumSq = 0, refSq = 0, bad = 0;
      for (let i = 0; i < expected.length; i++) {
        const d = actual[i] - expected[i];
        if (!Number.isFinite(actual[i])) bad++;
        if (Math.abs(d) > maxAbs) maxAbs = Math.abs(d);
        sumSq += d * d; refSq += expected[i] * expected[i];
      }
      entry.maxAbs = maxAbs;
      entry.rms = Math.sqrt(sumSq / expected.length);
      entry.referenceRms = Math.sqrt(refSq / expected.length);
      entry.relative = entry.rms / (entry.referenceRms || 1);
      entry.nonFinite = bad;
      if (bad || !(entry.relative <= tolerance)) fail(`${name}: relative RMS error ${entry.relative} (tolerance ${tolerance}), ${bad} non-finite`);
    }
    report.comparisons.push(entry);
    console.log(`${name.padEnd(36)} ${entry.mismatches !== undefined ? `mismatches ${entry.mismatches}` : `rel ${entry.relative?.toExponential(2)} maxAbs ${entry.maxAbs?.toExponential(2)}`}${entry.error ? ` ${entry.error}` : ''}`);
    await writeReport();
  };
  model.onStage = name => { report.phase = `forward:${name}`; };
  const stopAfter = args['stop-after'] && args['stop-after'] !== 'true' ? args['stop-after'] : null;
  const started = performance.now();
  const result = await model.run({ images, frames: effective.frames, height: effective.height, width: effective.width, stopAfter });
  report.effective.forward = { seconds: (performance.now() - started) / 1000, stopAfter, serial: result.serial ?? null, stats: result.stats ?? null };
  await device.queue.onSubmittedWorkDone();
  if (deviceErrors.length) fail(`device errors: ${deviceErrors.slice(0, 5).join(' | ')}`);
  if (args.save && args.save !== 'true' && !stopAfter) {
    // The port's own outputs from this same run, for export-point-cloud.mjs.
    const save = path.resolve(args.save);
    await fs.mkdir(save, { recursive: true });
    const write = (name, values) => fs.writeFile(path.join(save, name), new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
    await write('images.f32', images);
    await write('depth.f32', result.depth);
    await write('confidence.f32', result.confidence);
    await fs.writeFile(path.join(save, 'result.json'), JSON.stringify({
      schema: 'kaminos.worldmirror3-result.v0', producer: 'worldmirror3 WebGPU port (witness-parity.mjs)',
      frames: effective.frames, height: effective.height, width: effective.width,
      images: 'images.f32 [frames,3,height,width] in 0..1', depth: 'depth.f32 [frames,height,width]', confidence: 'confidence.f32 [frames,height,width]',
      cameraVectors: Array.from(result.cameraVectors), cameraToWorld: Array.from(result.cameraToWorld), intrinsics: Array.from(result.intrinsics),
      adapter: ctx.adapterInfo, checkpoint: report.effective.checkpoint, reference, serial: result.serial,
    }, null, 1));
    report.effective.saved = save;
  }

  report.phase = 'coverage';
  // Every reference tensor the port reaches must have been compared; the input and the probe's
  // confidence (which the port does not expose) are not outputs of the port.
  const skipped = name => name === 'input/images' || /^probe\/.*\/confidence$/.test(name) || name === 'encoder/patch_tokens'
    || (stopAfter === 'encoder' && name !== 'aggregator/input_tokens')
    || (stopAfter === 'aggregator' && (name.startsWith('dpt/') || name.startsWith('output/') || name === 'camera/final/vector'));
  report.missing = Object.keys(manifest).filter(name => !seen.has(name) && !skipped(name));
  if (report.missing.length) fail(`${report.missing.length} reference tensors were never compared: ${report.missing.slice(0, 6).join(', ')}`);
  if (!report.comparisons.length) fail('no tensors were compared');
  const floats = report.comparisons.filter(entry => entry.relative !== undefined);
  report.summary = {
    compared: report.comparisons.length, tolerance,
    worstRelative: floats.reduce((worst, entry) => (entry.relative > worst.relative ? entry : worst), { relative: -1 }),
    indexMismatches: report.comparisons.filter(entry => entry.mismatches).map(entry => ({ name: entry.name, mismatches: entry.mismatches })),
  };
  report.status = report.failures.length ? 'failed' : 'passed';
  report.phase = 'done';
} catch (error) {
  report.status = 'failed';
  report.error = `${error?.name}: ${error?.message}`;
  report.stack = String(error?.stack ?? '');
  report.failures.push(`exception during ${report.phase}: ${error?.message}`);
} finally {
  model?.destroy();
  weights?.destroy();
  await source?.close().catch(() => {});
  await writeReport();
  ctx?.destroy();
}
console.log(JSON.stringify({ status: report.status, phase: report.phase, summary: report.summary, failures: report.failures.slice(0, 12), error: report.error }, null, 1));
process.exit(report.status === 'passed' ? 0 : 1);
