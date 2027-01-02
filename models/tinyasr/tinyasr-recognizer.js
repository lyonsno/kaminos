// A finished-utterance recognizer for TinyASR's Zipformer+TDT packs: fbank on
// the CPU, then the encoder and the greedy TDT search on WebGPU in one submit,
// so only the token list is read back. One call transcribes one recording with
// full context, up to the capacity the recognizer was built for. search: 'cpu'
// runs the JavaScript reference search on the projected frames instead.
import { createFbank } from './fbank.js';
import { createZipformerEncoder, readTdtResult, uploadZipformerTensors } from './zipformer-encoder.js';
import { createTdtDecoder, languageTokens, tokensToText } from './tdt-decoder.js';

// weights: { name: { shape, data: Float32Array } } from the float32 checkpoint.
// config: the pack's config.json. pieces: its tokens.json (token id -> piece).
export function createTinyAsrRecognizer({ device, weights, config, pieces, maxSeconds = 30, language = 0, label = 'tinyasr', search = 'gpu' }) {
  const runtime = config.runtime_config ?? config, fbank = createFbank();
  const maxFrames = fbank.frameCount(Math.round(maxSeconds * 16000));
  const uploaded = uploadZipformerTensors(device, weights, { label });
  const shared = runtime.shared ?? 32, langSize = runtime.lang_size ?? 1024;
  let current = language, allowed = languageTokens({ shared, langSize, language });
  const encoder = createZipformerEncoder({ device, tensors: uploaded.tensors, config: runtime, maxFeatureFrames: maxFrames,
    languageEmbedding: weights['lang_embed.weight'].data, language, label, search: search === 'gpu' ? { weights, allowed } : null });
  const decoder = search === 'gpu' ? null : createTdtDecoder({ weights });
  const languages = Object.keys(config.text_config ?? {}).filter(k => /^lang\.\d+$/.test(k)).sort((a, b) => a.length - b.length || a.localeCompare(b))
    .map(k => config.text_config[k]);

  function setLanguage(index) {
    encoder.setLanguage(index);
    current = index;
    allowed = languageTokens({ shared, langSize, language: index });
    if (encoder.setAllowedTokens) encoder.setAllowedTokens(allowed);
  }

  // wave: Float32Array, 16 kHz mono, samples in [-1, 1].
  async function transcribe(wave) {
    const started = performance.now();
    const features = fbank.compute(wave), afterFeatures = performance.now();
    const { outputs, dims } = await encoder.run(features.data, features.frames, { read: [decoder ? 'joiner.encoder_proj' : 'tdt.result'] });
    const afterEncoder = performance.now();
    let tokens, steps;
    if (decoder) {
      const projected = outputs['joiner.encoder_proj'];
      ({ tokens, steps } = decoder.decode(projected.data, projected.shape[0], { allowed }));
    } else {
      const found = readTdtResult(outputs['tdt.result'].data);
      if (found.overflow) throw new Error('the search ran out of step capacity');
      ({ tokens, steps } = found);
    }
    const finished = performance.now();
    return { text: tokensToText(tokens, pieces), tokens, language: current, featureFrames: features.frames, encoderFrames: dims.Tout,
      decodeSteps: steps.length,
      timing: { featuresMs: afterFeatures - started, gpuMs: afterEncoder - afterFeatures, decodeMs: finished - afterEncoder, totalMs: finished - started } };
  }

  return Object.freeze({ transcribe, setLanguage, languages, maxSeconds, maxFeatureFrames: maxFrames, dispatches: encoder.steps.length,
    dispose() { encoder.dispose(); uploaded.destroy(); } });
}

// Mono float samples from a 16-bit PCM WAV file (the first channel of a multichannel file).
export function readPcm16Wav(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = at => String.fromCharCode(data[at], data[at + 1], data[at + 2], data[at + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a RIFF/WAVE file');
  let format = null, at = 12;
  while (at + 8 <= data.length) {
    const id = tag(at), size = view.getUint32(at + 4, true), body = at + 8;
    if (id === 'fmt ') format = { code: view.getUint16(body, true), channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true), bits: view.getUint16(body + 14, true) };
    if (id === 'data') {
      if (!format || format.code !== 1 || format.bits !== 16) throw new Error('only 16-bit PCM WAV is supported');
      const count = Math.floor(Math.min(size, data.length - body) / (2 * format.channels)), samples = new Float32Array(count);
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(body + i * 2 * format.channels, true) / 32768;
      return { sampleRate: format.rate, samples };
    }
    at = body + size + (size & 1);
  }
  throw new Error('WAV file has no data chunk');
}
