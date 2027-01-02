// kaminos-test: node
// The TinyASR Zipformer encoder's production WGSL graph, executed natively and
// compared with activations computed by TinyASR's own PyTorch model code on a
// small random-weight model of the same architecture
// (models/tinyasr/export-reference.py tiny).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withKaminosGpu } from '../tools/shader-herder.mjs';
import { createZipformerEncoder, readTdtResult, uploadZipformerTensors } from '../models/tinyasr/zipformer-encoder.js';
import { KERNEL_PARAMS, SHADERS } from '../models/tinyasr/zipformer-kernels.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/tinyasr-zipformer-tiny.json', import.meta.url)));
const floats = b64 => {
  const bytes = Buffer.from(b64, 'base64');
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};
const weights = Object.fromEntries(Object.entries(fixture.weights).map(([name, t]) => [name, { shape: t.shape, data: floats(t.data) }]));
const stagesOf = label => Object.fromEntries(Object.entries(fixture.cases[label].stages).map(([name, t]) => [name, floats(t.data)]));
const wgslSources = Object.entries(SHADERS).map(([label, code]) => ({ label: `tinyasr ${label}`, code, entryPoint: 'main' }));
const TOLERANCE = 2e-4;

function worst(actual, expected) {
  assert.equal(actual.length, expected.length, 'element count');
  let error = 0, at = -1;
  for (let i = 0; i < actual.length; i++) {
    const e = Math.abs(actual[i] - expected[i]);
    if (!(e <= error)) { error = e; at = i; }
  }
  return { error, at };
}
const close = (actual, expected, label) => {
  const { error, at } = worst(actual, expected);
  assert.ok(error <= TOLERANCE, `${label}: max error ${error} at ${at} (${actual[at]} vs ${expected[at]})`);
};
const add = (a, b) => a.map((v, i) => v + b[i]);

function build(device, options = {}) {
  const uploaded = uploadZipformerTensors(device, weights);
  const encoder = createZipformerEncoder({ device, tensors: uploaded.tensors, config: fixture.config, maxFeatureFrames: 80,
    languageEmbedding: weights['lang_embed.weight'].data, language: fixture.lang, ...options });
  return { encoder, dispose() { encoder.dispose(); uploaded.destroy(); } };
}
const decoderOut = (encoder, outputs) => {
  const { offset, count } = encoder.stage('tdt.work').decoderOut;
  return outputs['tdt.work'].data.subarray(offset, offset + count);
};
const runCase = (encoder, label, read) => {
  const c = fixture.cases[label], features = floats(c.stages.features.data);
  return encoder.run(features, c.stages.features.shape[0], { chunk: Math.max(c.chunk, 0), leftContextChunks: c.left_context_chunks, read });
};

test('every encoder stage matches the PyTorch reference in full-context mode', async () => {
  await withKaminosGpu(async ({ device }) => {
    const { encoder, dispose } = build(device, { retainStages: true });
    try {
      const want = stagesOf('full'), expected = {};
      for (const name of ['embed.conv3', 'embed.conv6', 'embed.conv9', 'embed.convnext', 'encoder_in', 'encoder_out', 'joiner.encoder_proj']) {
        expected[name] = want[name];
      }
      fixture.config.encoder_dim.forEach((_, i) => {
        const key = `stack${i}.layer0`, input = i === 0 ? want.encoder_in : want[`stack${i}.downsample`];
        if (i > 0) expected[`stack${i}.downsample`] = input;
        expected[`${key}.self_attn_weights`] = want[`${key}.self_attn_weights`];
        // The graph fuses each module with its residual sum, so compare the running sums.
        let sum = input;
        for (const [stage, module] of [['src1', 'feed_forward1'], ['src2', 'nonlin_attention'], ['src3', 'self_attn1'],
          ['src4', 'conv_module1'], ['src5', 'feed_forward2']]) {
          sum = add(sum, want[`${key}.${module}`]);
          expected[`${key}.${stage}`] = sum;
        }
        sum = expected[`${key}.bypass_mid`] = want[`${key}.bypass_mid`];
        for (const [stage, module] of [['src7', 'self_attn2'], ['src8', 'conv_module2'], ['src9', 'feed_forward3']]) {
          sum = add(sum, want[`${key}.${module}`]);
          expected[`${key}.${stage}`] = sum;
        }
        expected[`${key}.norm`] = want[`${key}.norm`];
        for (let j = 0; j < fixture.config.num_encoder_layers[i]; j++) expected[`stack${i}.layer${j}`] = want[`stack${i}.layer${j}`];
        expected[`stack${i}`] = want[`stack${i}`];
      });
      const names = Object.keys(expected);
      const { outputs } = await runCase(encoder, 'full', names);
      for (const name of names) close(outputs[name].data, expected[name], name);
    } finally { dispose(); }
  }, { wgslSources });
});

test('one compiled graph serves full-context and chunk-masked runs below its capacity', async () => {
  await withKaminosGpu(async ({ device }) => {
    const { encoder, dispose } = build(device);
    try {
      for (const label of ['full', 'chunk8', 'full']) {
        const want = stagesOf(label);
        const { outputs, dims } = await runCase(encoder, label, ['encoder_out', 'joiner.encoder_proj']);
        assert.deepEqual(outputs['encoder_out'].shape, fixture.cases[label].stages.encoder_out.shape, `${label} encoder frames`);
        assert.ok(dims.frames < encoder.capacity.frames, 'the run is shorter than the allocated capacity');
        close(outputs['encoder_out'].data, want.encoder_out, `${label} encoder_out`);
        close(outputs['joiner.encoder_proj'].data, want['joiner.encoder_proj'], `${label} joiner.encoder_proj`);
      }
      const full = stagesOf('full').encoder_out, chunked = stagesOf('chunk8').encoder_out;
      assert.ok(worst(full, chunked).error > 100 * TOLERANCE, 'the two reference modes differ, so matching both is informative');
    } finally { dispose(); }
  }, { wgslSources });
});

test('the single-workgroup greedy search emits the reference tokens and steps', async () => {
  const search = { weights, durations: fixture.config.durations };
  const faults = [
    ['never forces a run of zero-duration tokens to advance', 'if(run>=p.max_run){advance=1u;run=0u;}', 'if(run>=p.max_run+1000u){advance=1u;run=0u;}'],
    ['lets a blank stay on its frame', 'if(token==p.blank){first=1u;}', 'if(token==p.blank){first=0u;}'],
    ['drops the ReLU after the decoder conv', 'acc=max(acc,0.0);', 'acc=acc+0.0;'],
    ['feeds the LSTM the blank embedding', 'let eb=p.emb+tk*p.d;', 'let eb=p.emb+p.blank*p.d;'],
  ];
  await withKaminosGpu(async ({ device }) => {
    const sound = build(device, { search });
    try {
      for (const label of ['full', 'chunk8']) {
        const { outputs } = await runCase(sound.encoder, label, ['tdt.result', 'tdt.work']);
        const got = readTdtResult(outputs['tdt.result'].data), c = fixture.cases[label];
        assert.equal(got.overflow, false);
        assert.deepEqual(got.steps, c.steps, `${label}: (frame, token, advance) per step`);
        assert.deepEqual(got.tokens, c.tokens, `${label}: emitted tokens`);
        close(decoderOut(sound.encoder, outputs), floats(c.stages['decode.last.decoder_out'].data), `${label}: decoder output after the last token`);
      }
      // Restricting the token head changes what can be emitted, through the same compiled search.
      const c = fixture.cases.full, allowed = [0, ...new Set(c.tokens.filter(t => t !== c.tokens[0]))];
      sound.encoder.setAllowedTokens(allowed);
      const limited = readTdtResult((await runCase(sound.encoder, 'full', ['tdt.result'])).outputs['tdt.result'].data);
      assert.ok(limited.tokens.length > 0 && limited.tokens.every(t => allowed.includes(t)), 'only allowed tokens are emitted');
    } finally { sound.dispose(); }
    for (const [what, from, to] of faults) {
      let replaced = 0;
      const faulty = new Proxy(device, { get(target, key) {
        if (key === 'createShaderModule') {
          return descriptor => {
            if (descriptor.code.includes(from)) replaced++;
            return target.createShaderModule({ ...descriptor, code: descriptor.code.replaceAll(from, to) });
          };
        }
        const v = Reflect.get(target, key, target);
        return typeof v === 'function' ? v.bind(target) : v;
      } });
      const { encoder, dispose } = build(faulty, { search });
      try {
        assert.equal(replaced, 1, `${what}: the fault is applied to exactly one production shader`);
        const { outputs } = await runCase(encoder, 'full', ['tdt.result', 'tdt.work']);
        const sameSteps = JSON.stringify(readTdtResult(outputs['tdt.result'].data).steps) === JSON.stringify(fixture.cases.full.steps);
        const drift = worst(decoderOut(encoder, outputs), floats(fixture.cases.full.stages['decode.last.decoder_out'].data)).error;
        assert.ok(!sameSteps || drift > 10 * TOLERANCE, `${what}: the reference must reject it (same steps ${sameSteps}, decoder drift ${drift})`);
      } finally { dispose(); }
    }
  }, { wgslSources });
});

test('the reference rejects valid-WGSL faults in the convolution and attention kernels', async () => {
  const faults = [
    ['drops the right chunk-edge scale', 'acc=acc*(1.0+left+right);', 'acc=acc*(1.0+left);'],
    ['drops the causal branch', 'var v=acc+causal;', 'var v=acc;'],
    ['mirrors the relative position', '((p.t-1u)-q+j)', '((p.t-1u)+q-j)'],
    ['ignores the chunk mask', 'if(cj>cq||cj+p.left<cq){s=-1000.0;}', 'if(cj>cq+1000000u){s=-1000.0;}'],
  ];
  await withKaminosGpu(async ({ device }) => {
    const sound = build(device);
    try {
      const { outputs } = await runCase(sound.encoder, 'chunk8', ['encoder_out']);
      close(outputs['encoder_out'].data, stagesOf('chunk8').encoder_out, 'unfaulted encoder_out');
    } finally { sound.dispose(); }
    for (const [what, from, to] of faults) {
      let replaced = 0;
      const faulty = new Proxy(device, { get(target, key) {
        if (key === 'createShaderModule') {
          return descriptor => {
            if (descriptor.code.includes(from)) replaced++;
            return target.createShaderModule({ ...descriptor, code: descriptor.code.replace(from, to) });
          };
        }
        const v = Reflect.get(target, key, target);
        return typeof v === 'function' ? v.bind(target) : v;
      } });
      const { encoder, dispose } = build(faulty);
      try {
        assert.equal(replaced, 1, `${what}: the fault is applied to exactly one production shader`);
        const { outputs } = await runCase(encoder, 'chunk8', ['encoder_out']);
        const { error } = worst(outputs['encoder_out'].data, stagesOf('chunk8').encoder_out);
        assert.ok(error > 10 * TOLERANCE, `${what}: the reference must reject it (max error ${error})`);
      } finally { dispose(); }
    }
  }, { wgslSources });
});

test('gating stays finite for large pre-activations', async () => {
  // Metal's tanh returns NaN for large arguments; an LSTM cell or a gate can reach them.
  await withKaminosGpu(async ({ device }) => {
    const gates = Float32Array.from([-200, -40, -1, 0, 1, 40, 200, 3.0e30]), count = gates.length;
    const make = (data, usage) => {
      const b = device.createBuffer({ size: data.byteLength, usage });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    const STORAGE = 0x80, COPY_SRC = 0x4, COPY_DST = 0x8, UNIFORM = 0x40, MAP_READ = 0x1;
    const a = make(new Float32Array(count).fill(2), STORAGE | COPY_DST), g = make(gates, STORAGE | COPY_DST);
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: SHADERS.gateMul }), entryPoint: 'main' } });
    for (const [mode, f] of [[1, Math.tanh], [2, x => 1 / (1 + Math.exp(-x))]]) {
      const values = { t: 1, c: count, a_w: count, g_w: count, mode };
      const uniform = make(Uint32Array.from(KERNEL_PARAMS.gateMul.map(field => values[field] ?? 0)), UNIFORM | COPY_DST);
      const y = device.createBuffer({ size: count * 4, usage: STORAGE | COPY_SRC }), staging = device.createBuffer({ size: count * 4, usage: MAP_READ | COPY_DST });
      const bindGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: [uniform, a, g, y].map((buffer, binding) => ({ binding, resource: { buffer } })) });
      const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(y, 0, staging, 0, count * 4);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(1);
      const got = new Float32Array(staging.getMappedRange().slice(0));
      staging.unmap();
      gates.forEach((x, i) => assert.ok(Math.abs(got[i] - 2 * f(x)) < 1e-5, `mode ${mode}: gate ${x} gave ${got[i]}, expected ${2 * f(x)}`));
    }
  }, { wgslSources });
});
