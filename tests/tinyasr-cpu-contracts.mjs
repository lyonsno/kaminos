// kaminos-test: node
// The CPU halves of the TinyASR port: Kaldi fbank features against torchaudio,
// and the TDT prediction network, joiner and greedy search against TinyASR's own
// PyTorch modules (models/tinyasr/export-reference.py tiny).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFbank } from '../models/tinyasr/fbank.js';
import { createTdtDecoder, languageTokens, tokensToText } from '../models/tinyasr/tdt-decoder.js';
import { readSafetensors } from '../models/tinyasr/safetensors.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/tinyasr-zipformer-tiny.json', import.meta.url)));
const floats = b64 => {
  const bytes = Buffer.from(b64, 'base64');
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
};
const weights = Object.fromEntries(Object.entries(fixture.weights).map(([name, t]) => [name, { shape: t.shape, data: floats(t.data) }]));
const worst = (actual, expected) => {
  assert.equal(actual.length, expected.length, 'element count');
  let error = 0;
  for (let i = 0; i < actual.length; i++) error = Math.max(error, Math.abs(actual[i] - expected[i]));
  return error;
};

test('fbank features match torchaudio on a synthetic waveform', () => {
  const fbank = createFbank(), wave = floats(fixture.fbank.wave), want = floats(fixture.fbank.data);
  const got = fbank.compute(wave);
  assert.equal(got.frames, fixture.fbank.frames, 'frame count with snip_edges off');
  assert.equal(got.bins, fixture.fbank.bins);
  const error = worst(got.data, want);
  assert.ok(error < 2e-3, `max log-mel error ${error}`);
  // Edge frames exercise the reflection padding; a zero-padded start would differ by far more than the tolerance.
  const zeroPadded = createFbank().compute(Float32Array.from([...new Float32Array(120), ...wave])).data.subarray(0, got.bins);
  assert.ok(worst(zeroPadded, want.subarray(0, got.bins)) > 0.05, 'the first frame depends on how the edge is padded');
});

test('the greedy TDT search reproduces the reference tokens, durations and first-step logits', () => {
  for (const label of ['full', 'chunk8']) {
    const c = fixture.cases[label], projected = floats(c.stages['joiner.encoder_proj'].data);
    const decoder = createTdtDecoder({ weights, durations: fixture.config.durations }), trace = {};
    const { tokens, steps } = decoder.decode(projected, c.stages['joiner.encoder_proj'].shape[0], { trace });
    assert.deepEqual(steps, c.steps, `${label}: (frame, token, duration) per step`);
    assert.deepEqual(tokens, c.tokens, `${label}: emitted tokens`);
    // The fixture is built so the search meets every branch of the rule.
    assert.ok(steps.some(([, token]) => token === 0), `${label}: a blank is chosen`);
    assert.ok(steps.some(([, token, advance]) => token !== 0 && advance === 0), `${label}: a token stays on its frame`);
    let run = 0, forced = false;
    for (const [, token, advance] of steps) {
      if (token === 0) run = 0;
      else if (advance === 0) run++;
      else { forced ||= run >= 4 && advance === 1; run = 0; }
    }
    assert.ok(forced, `${label}: a run of zero-duration tokens is forced to advance`);
    assert.ok(worst(trace.decoderOut, floats(c.stages['decode.first.decoder_out'].data)) < 1e-5, `${label}: first decoder output`);
    assert.ok(worst(trace.logits, floats(c.stages['decode.first.logits'].data)) < 1e-4, `${label}: first token logits`);
    assert.ok(worst(trace.durationLogits, floats(c.stages['decode.first.duration_logits'].data)) < 1e-4, `${label}: first duration logits`);
    assert.ok(worst(trace.lastDecoderOut, floats(c.stages['decode.last.decoder_out'].data)) < 1e-4, `${label}: decoder output after the last token`);
  }
});

test('an allowed-token list restricts what the search can emit', () => {
  const c = fixture.cases.full, projected = floats(c.stages['joiner.encoder_proj'].data);
  const decoder = createTdtDecoder({ weights, durations: fixture.config.durations });
  const allowed = [0, ...c.tokens.filter(t => t !== c.tokens[0])];
  const { tokens } = decoder.decode(projected, c.stages['joiner.encoder_proj'].shape[0], { allowed });
  assert.ok(tokens.every(t => allowed.includes(t)), 'only allowed tokens are emitted');
  assert.ok(!tokens.includes(c.tokens[0]), 'the excluded token is not emitted');
  assert.deepEqual(languageTokens({ shared: 2, langSize: 3, language: 1 }), [0, 1, 5, 6, 7]);
  assert.equal(tokensToText([1, 2, 3], ['<blk>', '\u2581he', 'llo', '\u2581there']), 'hello there');
});

test('the safetensors reader returns named float tensors and rejects a truncated file', () => {
  const header = JSON.stringify({ a: { dtype: 'F32', shape: [2, 2], data_offsets: [0, 16] }, b: { dtype: 'F32', shape: [1], data_offsets: [16, 20] } });
  const headerBytes = new TextEncoder().encode(header), file = new Uint8Array(8 + headerBytes.length + 20);
  new DataView(file.buffer).setBigUint64(0, BigInt(headerBytes.length), true);
  file.set(headerBytes, 8);
  new DataView(file.buffer).setFloat32(8 + headerBytes.length + 4, 2.5, true);
  new DataView(file.buffer).setFloat32(8 + headerBytes.length + 16, -1, true);
  const tensors = readSafetensors(file);
  assert.deepEqual(tensors.a.shape, [2, 2]);
  assert.deepEqual([...tensors.a.data], [0, 2.5, 0, 0]);
  assert.deepEqual([...tensors.b.data], [-1]);
  assert.throws(() => readSafetensors(file.subarray(0, file.length - 4)), /byte range/);
});
