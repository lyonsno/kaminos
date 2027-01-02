// TinyASR's Zipformer+TDT prediction network and joiner on the CPU, with a
// greedy token-and-duration search that follows TinyASR's runtime. The encoder (and the joiner's encoder
// projection) run on WebGPU; this consumes the projected frames.
//
// Decoder: embeddings of the last `context` tokens through a grouped conv and
// ReLU, plus gate * proj(LSTM state) where the LSTM has consumed the start
// token and every emitted token. Joiner: tanh(enc + decoder_proj(dec)) into a
// token head and a duration head.

const sigmoid = x => 1 / (1 + Math.exp(-x));

// y[rows] = W[rows, cols] x + b over the listed rows (all rows when `only` is null).
function affine(w, b, x, cols, y, only) {
  const count = only ? only.length : y.length;
  for (let n = 0; n < count; n++) {
    const r = only ? only[n] : n, base = r * cols;
    let a0 = 0, a1 = 0, a2 = 0, a3 = 0, k = 0;
    for (; k + 3 < cols; k += 4) {
      a0 += w[base + k] * x[k]; a1 += w[base + k + 1] * x[k + 1];
      a2 += w[base + k + 2] * x[k + 2]; a3 += w[base + k + 3] * x[k + 3];
    }
    for (; k < cols; k++) a0 += w[base + k] * x[k];
    y[r] = a0 + a1 + a2 + a3 + (b ? b[r] : 0);
  }
  return y;
}

// weights: { name: { shape, data: Float32Array } } with the checkpoint's decoder.* and joiner.* tensors.
export function createTdtDecoder({ weights, durations = [0, 1, 2, 3, 4], blank = 0 }) {
  const get = name => {
    const t = weights[name];
    if (!t) throw new Error(`missing TinyASR tensor ${name}`);
    return t;
  };
  const embedding = get('decoder.embedding.weight'), [vocab, dim] = embedding.shape;
  const conv = get('decoder.conv.weight'), [, groupIn, context] = conv.shape;
  const wih = get('decoder.lstm.weight_ih_l0').data, whh = get('decoder.lstm.weight_hh_l0').data;
  const bih = get('decoder.lstm.bias_ih_l0').data, bhh = get('decoder.lstm.bias_hh_l0').data;
  const hidden = get('decoder.lstm.weight_hh_l0').shape[1], gate = get('decoder.lstm_gate_m.g').data[0];
  const lstmProj = get('decoder.lstm_proj.weight').data;
  const decoderProj = get('joiner.decoder_proj.weight'), joinerDim = decoderProj.shape[0];
  const outW = get('joiner.output_linear.weight').data, outB = get('joiner.output_linear.bias').data;
  const durW = get('joiner.duration_linear.weight').data, durB = get('joiner.duration_linear.bias').data;
  if (durB.length !== durations.length) throw new Error('duration head size does not match the duration list');

  const gates = new Float32Array(4 * hidden), gatesH = new Float32Array(4 * hidden);
  const state = { h: new Float32Array(hidden), c: new Float32Array(hidden) };
  function lstmStep(token) {
    const x = embedding.data.subarray(token * dim, (token + 1) * dim);
    affine(wih, bih, x, dim, gates, null);
    affine(whh, bhh, state.h, hidden, gatesH, null);
    for (let j = 0; j < hidden; j++) {
      const i = sigmoid(gates[j] + gatesH[j]), f = sigmoid(gates[hidden + j] + gatesH[hidden + j]);
      const g = Math.tanh(gates[2 * hidden + j] + gatesH[2 * hidden + j]), o = sigmoid(gates[3 * hidden + j] + gatesH[3 * hidden + j]);
      state.c[j] = f * state.c[j] + i * g;
      state.h[j] = o * Math.tanh(state.c[j]);
    }
  }

  const decoderOut = new Float32Array(dim), projected = new Float32Array(joinerDim), lstmOut = new Float32Array(dim);
  // Output of the prediction network for the last `context` tokens (-1 = nothing yet), projected into the joiner.
  function predict(recent) {
    for (let o = 0; o < dim; o++) {
      const group = Math.floor(o / groupIn) * groupIn;
      let acc = 0;
      for (let k = 0; k < context; k++) {
        const token = recent[k];
        if (token < 0) continue;
        for (let i = 0; i < groupIn; i++) acc += conv.data[(o * groupIn + i) * context + k] * embedding.data[token * dim + group + i];
      }
      decoderOut[o] = Math.max(acc, 0);
    }
    affine(lstmProj, null, state.h, hidden, lstmOut, null);
    for (let o = 0; o < dim; o++) decoderOut[o] += gate * lstmOut[o];
    affine(decoderProj.data, get('joiner.decoder_proj.bias').data, decoderOut, dim, projected, null);
  }

  // encoderProjected: Float32Array [frames, joinerDim]. allowed: token ids that may be emitted (blank included), or null for all.
  function decode(encoderProjected, frames, { allowed = null, maxZeroRun = 5, trace = null } = {}) {
    const only = allowed ? Uint32Array.from(allowed) : null;
    const logits = new Float32Array(vocab), durationLogits = new Float32Array(durations.length), joined = new Float32Array(joinerDim);
    const tokens = [], steps = [], recent = new Int32Array(context).fill(-1);
    recent[context - 1] = blank;
    state.h.fill(0);
    state.c.fill(0);
    lstmStep(blank);
    predict(recent);
    let t = 0, run = 0;
    while (t < frames) {
      for (let j = 0; j < joinerDim; j++) joined[j] = Math.tanh(encoderProjected[t * joinerDim + j] + projected[j]);
      affine(outW, outB, joined, joinerDim, logits, only);
      affine(durW, durB, joined, joinerDim, durationLogits, null);
      let token = only ? only[0] : 0;
      if (only) { for (let n = 1; n < only.length; n++) if (logits[only[n]] > logits[token]) token = only[n]; }
      else { for (let v = 1; v < vocab; v++) if (logits[v] > logits[token]) token = v; }
      if (trace && !steps.length) Object.assign(trace, { decoderOut: decoderOut.slice(), logits: logits.slice(), durationLogits: durationLogits.slice() });
      // TinyASR's rule: a blank advances by the best duration of at least one frame; a token by the best
      // duration, and after maxZeroRun zero-duration tokens in a row by one frame.
      const from = token === blank ? 1 : 0;
      let best = from;
      for (let n = from + 1; n < durations.length; n++) if (durationLogits[n] > durationLogits[best]) best = n;
      let advance = durations[best];
      if (token === blank) run = 0;
      else {
        tokens.push(token);
        recent.copyWithin(0, 1);
        recent[context - 1] = token;
        lstmStep(token);
        predict(recent);
        run = advance === 0 ? run + 1 : 0;
        if (run >= maxZeroRun) { advance = 1; run = 0; }
      }
      steps.push([t, token, advance]);
      t += advance;
    }
    if (trace) trace.lastDecoderOut = decoderOut.slice();
    return { tokens, steps };
  }

  return Object.freeze({ decode, vocab, joinerDim });
}

// Token ids a language may emit: the shared block (blank, specials, punctuation) and that language's own block.
export function languageTokens({ shared = 32, langSize = 1024, language = 0 }) {
  return [...Array(shared).keys(), ...Array.from({ length: langSize }, (_, i) => shared + language * langSize + i)];
}

// Pieces use the SentencePiece word-boundary marker.
export const tokensToText = (ids, pieces) => ids.map(i => pieces[i]).join('').replaceAll('\u2581', ' ').trim();
