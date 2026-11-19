// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as jax from '@jax-js/jax';
import {arrays} from './checks.mjs';
import {fixture, reference, cotangents, finiteDifference, compare} from './reference.mjs';

test('checkpointed recurrence preserves every output and gradient with a short final block', async () => {
  const {checkpointedGatedDelta} = await import('./checkpointed-recurrence.mjs');
  jax.defaultDevice('cpu');
  const f = fixture({batch: 2, steps: 5, heads: 2, keys: 3, values: 2});
  const input = arrays(jax, f);
  const run = await checkpointedGatedDelta(jax, input, {blockSize: 2});
  const expected = reference(f);
  const ct = cotangents(f);
  const outputCotangent = ct.output.length
    ? jax.numpy.array(new Float32Array(ct.output)).reshape(run.output.shape)
    : jax.numpy.zeros(run.output.shape);
  const stateCotangent = jax.numpy.array(new Float32Array(ct.state)).reshape(run.state.shape);
  try {
    assert.deepEqual(run.blocks, [2, 2, 1]);
    assert.equal(run.checkpointBytes, 3 * f.data.state.length * 4);
    compare(Array.from(await run.output.ref.data()), expected.output);
    compare(Array.from(await run.state.ref.data()), expected.state);
    const grads = await run.backward({output: outputCotangent, state: stateCotangent});
    for (const [name, want] of Object.entries(finiteDifference(f))) {
      assert.deepEqual(grads[name].shape, f.shapes[name]);
      compare(Array.from(await grads[name].data()), want);
    }
    await assert.rejects(run.backward({output: outputCotangent, state: stateCotangent}), /released/);
    compare(Array.from(await input.q.ref.data()), f.data.q);
  } finally {
    run.dispose();
    jax.tree.dispose([input, outputCotangent, stateCotangent, run.output, run.state]);
  }
});

test('checkpoint length does not truncate the sequence and zero steps pass state cotangent through', async () => {
  const {checkpointedGatedDelta} = await import('./checkpointed-recurrence.mjs');
  await jax.init('wasm');
  jax.defaultDevice('wasm');
  for (const [steps, blockSize, blocks] of [[0, 2, []], [3, 1, [1, 1, 1]], [3, 8, [3]]]) {
    const f = fixture({steps});
    const input = arrays(jax, f);
    const run = await checkpointedGatedDelta(jax, input, {blockSize});
    jax.tree.dispose(input);
    const ct = cotangents(f);
    const outputCotangent = ct.output.length
    ? jax.numpy.array(new Float32Array(ct.output)).reshape(run.output.shape)
    : jax.numpy.zeros(run.output.shape);
    const stateCotangent = jax.numpy.array(new Float32Array(ct.state)).reshape(run.state.shape);
    try {
      assert.deepEqual(run.blocks, blocks);
      assert.equal(run.checkpointBytes, blocks.length * f.data.state.length * 4);
      await assert.rejects(run.backward({output: stateCotangent, state: stateCotangent}), /output cotangent shape/);
      const grads = await run.backward({output: outputCotangent, state: stateCotangent});
      compare(Array.from(await run.output.ref.data()), reference(f).output);
      compare(Array.from(await run.state.ref.data()), reference(f).state);
      for (const [name, want] of Object.entries(finiteDifference(f))) {
        assert.equal(grads[name].device, 'wasm');
        compare(Array.from(await grads[name].data()), want);
      }
    } finally {
      run.dispose();
      jax.tree.dispose([outputCotangent, stateCotangent, run.output, run.state]);
    }
  }
});

test('checkpoint witness rejects missing gradients and false retained-state accounting', async () => {
  const {validateCheckpointedResult} = await import('./checkpointed-checks.mjs');
  const f = fixture({batch: 2, steps: 5, heads: 2, keys: 3, values: 2});
  const good = {
    nonce: 'current', backend: {effective: 'webgpu', vendor: 'apple'},
    blocks: [2, 2, 1], checkpointBytes: 3 * f.data.state.length * 4,
    values: reference(f), gradients: finiteDifference(f),
  };
  const expected = {nonce: 'current', vendor: 'apple'};
  assert.equal(validateCheckpointedResult(good, expected), good);
  for (const corrupt of [
    r => { r.nonce = 'old'; },
    r => { r.backend.effective = 'wasm'; },
    r => { delete r.gradients.state; },
    r => { r.blocks = [2, 2]; },
    r => { r.checkpointBytes = 5 * f.data.state.length * 4; },
  ]) {
    const bad = structuredClone(good);
    corrupt(bad);
    assert.throws(() => validateCheckpointedResult(bad, expected));
  }
});
