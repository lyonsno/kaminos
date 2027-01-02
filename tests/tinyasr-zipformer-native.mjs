// kaminos-test: node
// The TinyASR Zipformer encoder's production WGSL graph, executed natively and
// compared with activations computed by TinyASR's own PyTorch model code on a
// small random-weight model of the same architecture
// (models/tinyasr/export-reference.py tiny).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withKaminosGpu } from '../tools/shader-herder.mjs';
import { createZipformerEncoder, uploadZipformerTensors } from '../models/tinyasr/zipformer-encoder.js';
import { SHADERS } from '../models/tinyasr/zipformer-kernels.js';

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
