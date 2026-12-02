import test from 'node:test';
import assert from 'node:assert/strict';
import * as jax from '@jax-js/jax';
import {attentionCases, runAttentionCase, validateAttentionResult} from './attention-checks.mjs';
import {blockwiseCausalAttention} from './blockwise-attention.mjs';

for (const backend of ['cpu', 'wasm']) {
  test(backend + ' split causal attention matches independent output and input derivatives', async () => {
    await jax.init(backend);
    for (const spec of attentionCases) await runAttentionCase(jax, backend, spec);
  });
}

test('backward rejects malformed or released inputs without taking caller ownership', async () => {
  await jax.init('cpu');
  const q = jax.numpy.ones([1, 2, 2, 3], {device: 'cpu'});
  const k = jax.numpy.ones([1, 2, 1, 3], {device: 'cpu'});
  const v = jax.numpy.ones(k.shape, {device: 'cpu'});
  const inputs = {q, k, v};
  await assert.rejects(blockwiseCausalAttention(jax, inputs, {blockSize: 0}), /positive integer/);
  const run = await blockwiseCausalAttention(jax, inputs, {blockSize: 1});
  try {
    await assert.rejects(run.backward(k), /cotangent shape/);
    const gradients = await run.backward(q);
    jax.tree.dispose(gradients);
    await assert.rejects(run.backward(q), /inputs released/);
    assert.deepEqual(Array.from(await run.output.ref.data()), Array(q.size).fill(1));
  } finally {
    run.dispose();
    run.output.dispose();
    jax.tree.dispose(inputs);
  }
});

test('attention evidence rejects wrong route, stale identity and partial or blank output', () => {
  const nonce = 'current';
  const vendor = 'apple';
  const backend = {effective: 'webgpu', vendor};
  assert.throws(() => validateAttentionResult({nonce: 'old', backend}, {nonce, vendor}), /stale/);
  assert.throws(() => validateAttentionResult({nonce, backend: {...backend, effective: 'wasm'}}, {nonce, vendor}), /wrong attention backend/);
  assert.throws(() => validateAttentionResult({nonce, backend, cases: []}, {nonce, vendor}), /incomplete/);
  const blank = attentionCases.map(({blocks}) => ({queryBlockSizes: blocks, output: [], gradients: {}}));
  assert.throws(() => validateAttentionResult({nonce, backend, cases: blank}, {nonce, vendor}), /wrong output length/);
});
