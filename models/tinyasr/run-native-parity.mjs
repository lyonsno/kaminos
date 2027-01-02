#!/usr/bin/env node
// Runs the WebGPU Zipformer encoder on a published TinyASR float32 checkpoint and compares every stage it can
// with a reference dump from `export-reference.py full`. Native Dawn through shader-herder, not a browser:
// this establishes numerical agreement, and its timings are diagnostics, not benchmarks.
//
//   node models/tinyasr/run-native-parity.mjs --checkpoint model.safetensors --config config.json \
//        --reference <dump dir> --out report.json [--max-frames 3100] [--tolerance 2e-3]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withKaminosGpu } from '../../tools/shader-herder.mjs';
import { createZipformerEncoder, uploadZipformerTensors } from './zipformer-encoder.js';
import { readSafetensors } from './safetensors.js';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []));
for (const required of ['checkpoint', 'config', 'reference', 'out']) if (!args[required]) throw new Error(`--${required} is required`);
const tolerance = Number(args.tolerance ?? 2e-3);
const report = { schema: 'kaminos.tinyasr-native-parity.v1', phase: 'load', checkpoint: args.checkpoint, reference: args.reference,
  tolerance, route: { requested: 'native Dawn / Metal via shader-herder' }, stages: [] };
const finish = code => { writeFileSync(args.out, JSON.stringify(report, null, 1)); process.exitCode = code; };
try {
  const weights = readSafetensors(readFileSync(args.checkpoint));
  const config = JSON.parse(readFileSync(args.config)).runtime_config;
  const manifest = JSON.parse(readFileSync(join(args.reference, 'manifest.json')));
  const reference = Object.fromEntries(manifest.tensors.map(t => [t.name, t]));
  const load = name => { const b = readFileSync(join(args.reference, `${name}.bin`)); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const frames = reference.features.shape[0], features = load('features');
  report.frames = frames;
  report.mode = { chunk: manifest.chunk, left_context_chunks: manifest.left_context_chunks, lang: manifest.lang };
  await withKaminosGpu(async ({ device, adapterInfo }) => {
    report.route.effective = adapterInfo ?? null;
    report.phase = 'build';
    let mark = performance.now();
    const uploaded = uploadZipformerTensors(device, weights);
    const encoder = createZipformerEncoder({ device, tensors: uploaded.tensors, config, maxFeatureFrames: Number(args['max-frames'] ?? frames),
      languageEmbedding: weights['lang_embed.weight'].data, language: manifest.lang });
    await device.queue.onSubmittedWorkDone();
    report.build_ms = performance.now() - mark;
    report.dispatches = encoder.steps.length;
    const names = encoder.stageNames().filter(name => reference[name]);
    const options = { chunk: Math.max(manifest.chunk, 0), leftContextChunks: manifest.left_context_chunks };
    report.phase = 'run';
    const { outputs, dims } = await encoder.run(features, frames, { ...options, read: names });
    report.dims = dims;
    for (const name of names) {
      const want = load(name), got = outputs[name].data;
      let error = 0, peak = 0;
      if (want.length !== got.length) { report.stages.push({ name, error: 'length', got: got.length, want: want.length }); continue; }
      for (let i = 0; i < want.length; i++) { error = Math.max(error, Math.abs(got[i] - want[i])); peak = Math.max(peak, Math.abs(want[i])); }
      report.stages.push({ name, shape: outputs[name].shape, max_error: error, reference_peak: peak, ok: error <= tolerance });
    }
    // Diagnostic timing of the serving read only (one stage), after the pipelines are warm.
    report.phase = 'time';
    report.run_ms = [];
    for (let i = 0; i < 5; i++) {
      mark = performance.now();
      await encoder.run(features, frames, options);
      report.run_ms.push(performance.now() - mark);
    }
    encoder.dispose();
    uploaded.destroy();
  }, { wgslSources: [] });
  report.phase = 'done';
  report.ok = report.stages.length > 0 && report.stages.every(s => s.ok);
  finish(report.ok ? 0 : 1);
} catch (error) {
  report.error = String(error?.stack ?? error);
  finish(2);
}
for (const s of report.stages) console.log(`${s.ok ? 'ok  ' : 'BAD '} ${String(s.name).padEnd(24)} max error ${Number(s.max_error).toExponential(2)} (peak ${Number(s.reference_peak).toFixed(2)})`);
console.log(JSON.stringify({ phase: report.phase, ok: report.ok ?? false, frames: report.frames, dispatches: report.dispatches,
  build_ms: report.build_ms && Math.round(report.build_ms), run_ms: report.run_ms?.map(v => Math.round(v * 10) / 10), error: report.error }));
