import {blockwiseCausalAttention} from './blockwise-attention.mjs';

const fields = ['q', 'k', 'v'];

function makeFixture({batch, tokens, heads, kvHeads, width}) {
  const qShape = [batch, tokens, heads, width];
  const kvShape = [batch, tokens, kvHeads, width];
  const shapes = {q: qShape, k: kvShape, v: kvShape, ct: qShape};
  const inputs = Object.fromEntries(Object.entries(shapes).map(([name, shape], shift) => {
    const count = shape.reduce((a, b) => a * b);
    const data = Float32Array.from({length: count}, (_, i) => 0.7 * Math.sin((i + 1) * 0.37 + shift * 0.63));
    return [name, data];
  }));
  return {batch, tokens, heads, kvHeads, width, shapes, inputs};
}

function scalarForward({batch, tokens, heads, kvHeads, width}, {q, k, v}) {
  const groups = heads / kvHeads;
  const index = (b, t, h, d, n) => ((b * tokens + t) * n + h) * width + d;
  const output = new Float64Array(q.length);
  for (let b = 0; b < batch; b++) {
    for (let t = 0; t < tokens; t++) {
      for (let h = 0; h < heads; h++) {
        const group = Math.floor(h / groups);
        const scores = [];
        for (let s = 0; s <= t; s++) {
          let dot = 0;
          for (let d = 0; d < width; d++) dot += q[index(b, t, h, d, heads)] * k[index(b, s, group, d, kvHeads)];
          scores.push(dot / Math.sqrt(width));
        }
        const max = Math.max(...scores);
        const exp = scores.map(score => Math.exp(score - max));
        const z = exp.reduce((a, b) => a + b);
        for (let s = 0; s <= t; s++) {
          for (let d = 0; d < width; d++) output[index(b, t, h, d, heads)] += exp[s] / z * v[index(b, s, group, d, kvHeads)];
        }
      }
    }
  }
  return output;
}

export function attentionReference(fixture) {
  const {inputs} = fixture;
  const output = scalarForward(fixture, inputs);
  const loss = x => scalarForward(fixture, x).reduce((sum, y, i) => sum + y * inputs.ct[i], 0);
  const epsilon = 1e-5;
  const gradients = Object.fromEntries(fields.map(name => {
    const changed = Float64Array.from(inputs[name]);
    const perturb = {...inputs, [name]: changed};
    const derivative = changed.map((value, i) => {
      changed[i] = value + epsilon;
      const above = loss(perturb);
      changed[i] = value - epsilon;
      const below = loss(perturb);
      changed[i] = value;
      return (above - below) / (2 * epsilon);
    });
    return [name, derivative];
  }));
  return {output, gradients};
}

export const attentionCases = Object.freeze([
  {batch: 2, tokens: 5, heads: 4, kvHeads: 2, width: 3, blockSize: 2, blocks: [2, 2, 1]},
  {batch: 1, tokens: 3, heads: 2, kvHeads: 2, width: 2, blockSize: 1, blocks: [1, 1, 1]},
  {batch: 1, tokens: 2, heads: 2, kvHeads: 1, width: 2, blockSize: 8, blocks: [2]},
]);

function checkQueryBlocks(blocks, spec) {
  if (JSON.stringify(blocks) !== JSON.stringify(spec.blocks)) throw new Error('wrong query blocks');
}

export function validateAttentionCase(record, spec) {
  checkQueryBlocks(record.queryBlockSizes, spec);
  const {output, gradients} = attentionReference(makeFixture(spec));
  const comparisons = [['output', record.output, output], ...fields.map(name => [name, record.gradients?.[name], gradients[name]])];
  return Object.fromEntries(comparisons.map(([name, observed, expected]) => {
    if (!Array.isArray(observed) || observed.length !== expected.length) throw new Error('wrong ' + name + ' length');
    const error = observed.reduce((max, y, i) => {
      if (!Number.isFinite(y)) throw new Error('nonfinite attention ' + name + ' at ' + i);
      return Math.max(max, Math.abs(y - expected[i]));
    }, 0);
    if (!(error <= 2e-6)) throw new Error('attention ' + name + ' max absolute error ' + error);
    return [name, error];
  }));
}

export function validateAttentionResult(result, {nonce, vendor}) {
  if (result?.nonce !== nonce) throw new Error('stale attention witness');
  if (result.backend?.effective !== 'webgpu' || result.backend.vendor?.toLowerCase() !== vendor.toLowerCase()) {
    throw new Error('wrong attention backend or vendor');
  }
  if (result.cases?.length !== attentionCases.length) throw new Error('incomplete attention witness');
  for (const [index, spec] of attentionCases.entries()) validateAttentionCase(result.cases[index], spec);
}

export async function runAttentionCase(jax, backend, spec) {
  const {shapes, inputs} = makeFixture(spec);
  const tensors = Object.fromEntries(Object.entries(inputs).map(([name, data]) =>
    [name, jax.numpy.array(data, {device: backend}).reshape(shapes[name])]));
  const {ct, ...source} = tensors;
  let run, gradients;
  const read = async array => {
    if (array.device !== backend) throw new Error('attention result on wrong backend');
    return Array.from(await array.ref.data());
  };
  try {
    run = await blockwiseCausalAttention(jax, source, {blockSize: spec.blockSize});
    checkQueryBlocks(run.queryBlockSizes, spec);
    gradients = await run.backward(ct);
    const record = {queryBlockSizes: run.queryBlockSizes, output: await read(run.output), gradients: {}};
    for (const name of fields) record.gradients[name] = await read(gradients[name]);
    return {...record, errors: validateAttentionCase(record, spec)};
  } finally {
    run?.dispose();
    run?.output.dispose();
    if (gradients) jax.tree.dispose(gradients);
    jax.tree.dispose(tensors);
  }
}
