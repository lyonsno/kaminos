// Kaldi-compatible log mel filterbank features on the CPU, matching
// torchaudio.compliance.kaldi.fbank with the settings TinyASR trains on:
// 16 kHz, 25 ms povey window, 10 ms shift, 80 bins from 20 Hz to Nyquist - 400 Hz,
// pre-emphasis 0.97, DC removal, no dither, snip_edges off, power spectrum.
// Samples are floats in [-1, 1] and are not rescaled.

const mel = hz => 1127 * Math.log(1 + hz / 700);

export function createFbank({ sampleRate = 16000, frameLengthMs = 25, frameShiftMs = 10, bins = 80, lowHz = 20, highHz = -400,
  preemphasis = 0.97 } = {}) {
  const size = Math.round(sampleRate * frameLengthMs / 1000), shift = Math.round(sampleRate * frameShiftMs / 1000);
  let fft = 1;
  while (fft < size) fft *= 2;
  const half = fft / 2, window = new Float64Array(size);
  for (let n = 0; n < size; n++) window[n] = Math.pow(0.5 - 0.5 * Math.cos(2 * Math.PI * n / (size - 1)), 0.85);

  // Triangular filters in mel space over FFT bins 0..half-1; the Nyquist bin carries no weight.
  const nyquist = sampleRate / 2, melLow = mel(lowHz), melHigh = mel(highHz > 0 ? highHz : nyquist + highHz);
  const delta = (melHigh - melLow) / (bins + 1), binWidth = sampleRate / fft;
  const starts = new Int32Array(bins), lengths = new Int32Array(bins), taps = [];
  for (let b = 0; b < bins; b++) {
    const left = melLow + b * delta, center = left + delta, right = center + delta, row = [];
    let first = -1;
    for (let k = 0; k < half; k++) {
      const m = mel(k * binWidth), w = Math.max(0, Math.min((m - left) / (center - left), (right - m) / (right - center)));
      if (w > 0) { if (first < 0) first = k; row[k - first] = w; }
    }
    starts[b] = Math.max(first, 0);
    lengths[b] = row.length;
    taps.push(Float64Array.from(row, v => v ?? 0));
  }

  // Iterative radix-2 FFT tables.
  const reverse = new Uint32Array(fft), cos = new Float64Array(half), sin = new Float64Array(half);
  for (let i = 0, bits = Math.log2(fft); i < fft; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    reverse[i] = r;
  }
  for (let i = 0; i < half; i++) { cos[i] = Math.cos(2 * Math.PI * i / fft); sin[i] = -Math.sin(2 * Math.PI * i / fft); }
  const re = new Float64Array(fft), im = new Float64Array(fft), frame = new Float64Array(size);
  const epsilon = 1.1920928955078125e-7;

  const frameCount = samples => Math.floor((samples + Math.floor(shift / 2)) / shift);

  // wave: Float32Array of mono samples. Returns { frames, bins, data: Float32Array [frames, bins] }.
  function compute(wave) {
    const n = wave.length, frames = frameCount(n), out = new Float32Array(frames * bins);
    const pad = Math.floor(size / 2) - Math.floor(shift / 2);
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      for (let j = 0; j < size; j++) {
        // Reflect past either end, repeating the edge sample.
        let s = f * shift + j - pad;
        if (s < 0) s = -s - 1;
        else if (s >= n) s = 2 * n - 1 - s;
        const v = s >= 0 && s < n ? wave[s] : 0;
        frame[j] = v;
        sum += v;
      }
      const dc = sum / size;
      for (let j = 0; j < size; j++) frame[j] -= dc;
      for (let j = size - 1; j > 0; j--) frame[j] -= preemphasis * frame[j - 1];
      frame[0] -= preemphasis * frame[0];
      re.fill(0);
      im.fill(0);
      for (let j = 0; j < size; j++) re[reverse[j]] = frame[j] * window[j];
      for (let len = 2; len <= fft; len *= 2) {
        const step = fft / len, h = len / 2;
        for (let i = 0; i < fft; i += len) {
          for (let k = 0; k < h; k++) {
            const wr = cos[k * step], wi = sin[k * step], a = i + k, b = a + h;
            const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
            re[b] = re[a] - xr; im[b] = im[a] - xi;
            re[a] += xr; im[a] += xi;
          }
        }
      }
      for (let b = 0; b < bins; b++) {
        const row = taps[b], start = starts[b];
        let energy = 0;
        for (let k = 0; k < lengths[b]; k++) { const i = start + k; energy += row[k] * (re[i] * re[i] + im[i] * im[i]); }
        out[f * bins + b] = Math.log(Math.max(energy, epsilon));
      }
    }
    return { frames, bins, data: out };
  }

  return Object.freeze({ compute, frameCount, bins, frameShift: shift, frameLength: size });
}
