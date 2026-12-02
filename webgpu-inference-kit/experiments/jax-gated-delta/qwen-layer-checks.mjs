import {createQwenFullAttentionLayer, projectionDimensions} from './qwen-full-attention-layer.mjs';
import {denseWeights, q4Fixture} from './q4-reference.mjs';
import {q4Arrays} from './q4-checks.mjs';

const layout = {hiddenSize: 64, intermediateSize: 64, queryHeads: 4, kvHeads: 2, headDim: 16, rotaryDim: 4, ropeTheta: 1e7, epsilon: 1e-6};
const tokens = 5, offset = 3, rank = 3, alpha = 2;
const {hiddenSize: C, queryHeads: Q, kvHeads: K, headDim: D, rotaryDim: R} = layout;
export const layerFixtureIdentity = Object.freeze({...layout, tokens, offset, rank, alpha});

export function qwenLayerFixture(jax, backend) {
  const np = jax.numpy;
  const tensor = (data, shape) => np.array(Float32Array.from(data), {device: backend}).reshape(shape);
  const signal = (n, phase, norm) => Array.from({length: n}, (_, i) => norm + 0.28 * Math.sin(i * 0.23 + phase));
  jax.defaultDevice(backend);
  const hidden = tensor(signal(tokens * C, 0, 0), [1, tokens, C]);
  const cotangent = tensor(signal(tokens * C, 1, 0), [1, tokens, C]);
  const factors = {}, projections = {}, dense = {}, adapters = {};
  for (const [name, [columns, rows]] of Object.entries(projectionDimensions(layout))) {
    const spec = q4Fixture({tokens, columns, rows, rank, alpha});
    spec.base.scales = spec.base.scales.map(x => x * 0.15);
    spec.base.biases = spec.base.biases.map(x => x * 0.15);
    const {params, base} = q4Arrays(jax, spec);
    params.input.dispose();
    factors[name] = {a: params.a, b: params.b};
    adapters[name] = {rank, alpha};
    projections[name] = base;
    dense[name] = tensor(denseWeights(spec), [rows, columns]);
  }
  const base = {projections, inputNorm: tensor(signal(C, 0.7, 1), [C]), qNorm: tensor(signal(D, 1.4, 1), [D]),
    kNorm: tensor(signal(D, 2.1, 1), [D]), postNorm: tensor(signal(C, 2.8, 1), [C])};
  return {layout, hidden, cotangent, factors, base, adapters, dense, tensor};
}

export async function runQwenAttentionLayerCase(jax, backend, implementation) {
  const {hidden, cotangent, factors, base, adapters, dense, tensor} = qwenLayerFixture(jax, backend);
  const np = jax.numpy;
  const refs = tree => jax.tree.map(x => x.ref, tree);
  const encode = async array => {
    if (array.device !== backend) throw new Error('Qwen layer result on wrong backend');
    return Array.from(await array.ref.data());
  };

  // Monolithic AD over dense scalar-dequantized matrices. Attention uses
  // the entire sequence; the block oracle does not call the staged layer.
  function denseForward({hidden, factors}) {
    const rms = (x, weight) => x.ref.div(np.sqrt(x.mul(x.ref).mean(-1, {keepdims: true}).add(layout.epsilon))).mul(weight.ref);
    const project = (x, name) => {
      const m = x.reshape([tokens, -1]);
      const lowRank = np.matmul(np.matmul(m.ref, factors[name].a.transpose()), factors[name].b.transpose()).mul(alpha / rank);
      return np.matmul(m, dense[name].ref.transpose()).add(lowRank);
    };
    const trig = fn => tensor(Array.from({length: tokens * R / 2}, (_, i) =>
      fn((offset + Math.floor(i / (R / 2))) * layout.ropeTheta ** (-(i % (R / 2)) / (R / 2)))), [1, tokens, 1, R / 2]);
    const rotate = x => {
      const left = x.ref.slice([], [], [], [0, R / 2]);
      const right = x.ref.slice([], [], [], [R / 2, R]);
      const cos = trig(Math.cos), sin = trig(Math.sin);
      return np.concatenate([left.ref.mul(cos.ref).sub(right.ref.mul(sin.ref)), right.mul(cos).add(left.mul(sin)),
        x.slice([], [], [], [R, D])], -1);
    };
    const x = rms(hidden.ref, base.inputNorm);
    const qg = project(x.ref, 'q').reshape([1, tokens, Q, 2 * D]);
    const q = rotate(rms(qg.ref.slice([], [], [], [0, D]), base.qNorm));
    const gate = qg.slice([], [], [], [D, 2 * D]);
    const k = rotate(rms(project(x.ref, 'k').reshape([1, tokens, K, D]), base.kNorm));
    const v = project(x, 'v').reshape([1, tokens, K, D]);
    const attention = jax.nn.dotProductAttention(q, k, v, {isCausal: true}).mul(jax.nn.sigmoid(gate)).reshape([tokens, Q * D]);
    const residual = hidden.add(project(attention, 'out').reshape([1, tokens, C]));
    const y = rms(residual.ref, base.postNorm);
    const g = project(y.ref, 'gate');
    const feedForward = g.ref.mul(jax.nn.sigmoid(g)).mul(project(y, 'up'));
    return residual.add(project(feedForward, 'down').reshape([1, tokens, C]));
  }
  let run, actualGrad, expectedGrad, expectedOutput;
  try {
    const forward = createQwenFullAttentionLayer(jax, layout, adapters, {implementation});
    run = await forward(hidden, factors, base, {blockSize: 2, positionOffset: offset});
    actualGrad = await run.backward(cotangent);
    expectedOutput = denseForward(refs({hidden, factors}));
    expectedGrad = jax.grad(input => denseForward(input).mul(cotangent.ref).sum())(refs({hidden, factors}));
    const flatten = ({hidden, factors}) => ({hidden, ...Object.fromEntries(Object.entries(factors)
      .flatMap(([name, {a, b}]) => [[name + '.a', a], [name + '.b', b]]))});
    const actual = {...flatten(actualGrad), output: run.output};
    const expected = {...flatten(expectedGrad), output: expectedOutput};
    const output = {}, reference = {};
    for (const [name, array] of Object.entries(actual)) {
      output[name] = await encode(array);
      reference[name] = await encode(expected[name]);
    }
    const result = {implementation, fixture: layerFixtureIdentity, blocks: run.queryBlockSizes, output, reference};
    return {...result, errors: validateLayerCase(result, implementation)};
  } finally {
    run?.dispose();
    jax.tree.dispose([hidden, cotangent, factors, base, dense, run?.output, expectedOutput, actualGrad, expectedGrad].filter(Boolean));
  }
}

export function validateLayerCase(result, implementation) {
  const blocks = [2, 2, 1];
  if (result?.implementation !== implementation || !Object.entries(layerFixtureIdentity).every(([name, value]) => result.fixture?.[name] === value)
      || result.blocks?.length !== blocks.length || !blocks.every((size, i) => result.blocks[i] === size)) {
    throw new Error('wrong Qwen layer route, fixture or query blocks');
  }
  const sizes = {hidden: tokens * C, output: tokens * C};
  for (const [name, [columns, rows]] of Object.entries(projectionDimensions(layout))) {
    sizes[name + '.a'] = rank * columns;
    sizes[name + '.b'] = rows * rank;
  }
  return Object.fromEntries(Object.entries(sizes).map(([name, count]) => {
    const actual = result.output?.[name], expected = result.reference?.[name];
    if (!Array.isArray(actual) || !Array.isArray(expected) || actual.length !== count || expected.length !== count) {
      throw new Error('incomplete Qwen layer ' + name);
    }
    let max = 0, actualMagnitude = 0, expectedMagnitude = 0;
    for (let i = 0; i < count; i++) {
      if (!Number.isFinite(actual[i]) || !Number.isFinite(expected[i])) throw new Error('nonfinite Qwen layer ' + name);
      max = Math.max(max, Math.abs(actual[i] - expected[i]));
      actualMagnitude = Math.max(actualMagnitude, Math.abs(actual[i]));
      expectedMagnitude = Math.max(expectedMagnitude, Math.abs(expected[i]));
    }
    if (actualMagnitude <= 1e-6 || expectedMagnitude <= 1e-6) throw new Error('blank Qwen layer ' + name);
    if (max > 2e-5) throw new Error('Qwen layer ' + name + ' max absolute error ' + max);
    return [name, max];
  }));
}

export function validateLayerBrowserResult(result, {nonce, vendor}) {
  if (result?.nonce !== nonce) throw new Error('stale Qwen layer witness');
  if (result.backend?.effective !== 'webgpu' || result.backend.vendor?.toLowerCase() !== vendor.toLowerCase()) {
    throw new Error('wrong Qwen layer backend or vendor');
  }
  if (!['maxBufferSize', 'maxStorageBufferBindingSize'].every(name =>
    Number.isSafeInteger(result.limits?.[name]) && result.limits[name] > 0)) {
    throw new Error('missing Qwen layer device limits');
  }
  return validateLayerCase(result.layer, 'packed-affine4');
}
