import assert from 'node:assert/strict';
import test from 'node:test';
import * as jax from '@jax-js/jax';
import {layerFixtureIdentity, qwenLayerFixture, runQwenAttentionLayerCase, validateLayerBrowserResult} from './qwen-layer-checks.mjs';
import {createQwenFullAttentionLayer} from './qwen-full-attention-layer.mjs';

test('complete staged Qwen layer matches monolithic reference input and adapter gradients', async () => {
  await jax.init('cpu');
  const result = await runQwenAttentionLayerCase(jax, 'cpu', 'reference');
  assert.deepEqual(result.blocks, [2, 2, 1]);
  assert.equal(Object.keys(result.errors).length, 16);
  const blank = Object.fromEntries(Object.entries(result.output).map(([name, values]) => [name, values.map(() => 0)]));
  const bad = {nonce:'current', backend:{effective:'webgpu', vendor:'apple'},
    limits:{maxBufferSize:65536,maxStorageBufferBindingSize:65536},
    layer:{...result,implementation:'packed-affine4',output:blank,reference:blank}};
  assert.throws(() => validateLayerBrowserResult(bad, {nonce:'current',vendor:'apple'}), /blank Qwen layer/);
});

test('an interrupted stage and abandoned backward leave no caller references outstanding', async () => {
  await jax.init('cpu');
  const {layout, hidden, cotangent, factors, base, adapters, dense} = qwenLayerFixture(jax, 'cpu');
  const tensors = {hidden, cotangent, factors, base, dense};
  const leaves = jax.tree.leaves(tensors), before = leaves.map(array => array.refCount);
  const assertReleased = () => assert.deepEqual(leaves.map(array => array.refCount), before);
  let matmuls = 0;
  const failingRuntime = {...jax, numpy: {...jax.numpy, matmul(...args) {
    if (++matmuls === 11) throw new Error('interrupted downstream projection');
    return jax.numpy.matmul(...args);
  }}};
  const options = {implementation:'reference'};
  try {
    const failing = createQwenFullAttentionLayer(failingRuntime, layout, adapters, options);
    await assert.rejects(failing(hidden, factors, base, {blockSize:2}), /interrupted downstream projection/);
    assertReleased();
    const forward = createQwenFullAttentionLayer(jax, layout, adapters, options);
    const abandoned = await forward(hidden, factors, base, {blockSize:2});
    abandoned.dispose();
    abandoned.dispose();
    assertReleased();
    abandoned.output.dispose();
    const completed = await forward(hidden, factors, base, {blockSize:2});
    const derivatives = await completed.backward(cotangent);
    assertReleased();
    jax.tree.dispose([completed.output, derivatives]);
  } finally {
    jax.tree.dispose(tensors);
  }
});

test('invalid early and late projections preserve all caller reference counts', async t => {
  await jax.init('cpu');
  for (const name of ['q','k','down']) await t.test(name, async () => {
    const {layout, hidden, cotangent, factors, base, adapters, dense} = qwenLayerFixture(jax, 'cpu');
    factors[name].a.dispose();
    factors[name].a = jax.numpy.ones([1, layout.hiddenSize], {device:'cpu'});
    const trees = {hidden, cotangent, factors, base, dense};
    const leaves = jax.tree.leaves(trees), before = leaves.map(array => array.refCount);
    try {
      const forward = createQwenFullAttentionLayer(jax, layout, adapters, {implementation:'reference'});
      await assert.rejects(forward(hidden, factors, base, {blockSize:2}), /invalid .*a shape/);
      assert.deepEqual(leaves.map(array => array.refCount), before);
    } finally {
      for (const [i, array] of leaves.entries()) while (array.refCount > before[i]) array.dispose();
      jax.tree.dispose(trees);
    }
  });
});

test('failure at either rotary allocation releases acquired resources', async t => {
  await jax.init('cpu');
  for (const failure of [1, 2]) await t.test('allocation ' + failure, async () => {
    const {layout, hidden, cotangent, factors, base, adapters, dense} = qwenLayerFixture(jax, 'cpu');
    const tensors = {hidden, cotangent, factors, base, dense};
    const leaves = jax.tree.leaves(tensors), initial = leaves.map(array => array.refCount);
    let table, allocation = 0;
    const failingRuntime = {...jax, numpy: {...jax.numpy, array(...args) {
      if (++allocation === failure) throw new Error('rotary allocation failed');
      const array = jax.numpy.array(...args);
      const reshape = array.reshape.bind(array);
      array.reshape = shape => (table = reshape(shape));
      return array;
    }}};
    try {
      const forward = createQwenFullAttentionLayer(failingRuntime, layout, adapters, {implementation:'reference'});
      await assert.rejects(forward(hidden, factors, base, {blockSize:2}), /rotary allocation failed/);
      assert.deepEqual(leaves.map(array => array.refCount), initial);
      if (failure === 2) assert.equal(table?.refCount, 0);
    } finally {
      for (const [index, array] of leaves.entries()) while (array.refCount > initial[index]) array.dispose();
      if (table?.refCount) table.dispose();
      jax.tree.dispose(tensors);
    }
  });
});

test('Qwen layer browser witness rejects stale, fallback, partial and wrong-weight routes', () => {
  const options = {nonce: 'current', vendor: 'apple'};
  const result = {
    nonce: 'current', backend: {effective: 'webgpu', vendor: 'apple'},
    limits: {maxBufferSize: 65536, maxStorageBufferBindingSize: 65536},
    layer: {fixture: layerFixtureIdentity, blocks: [2, 2, 1], implementation: 'packed-affine4'},
  };
  assert.throws(() => validateLayerBrowserResult({...result, nonce: 'earlier'}, options), /stale/);
  assert.throws(() => validateLayerBrowserResult({...result, backend: {...result.backend, effective: 'wasm'}}, options), /wrong.*backend/);
  assert.throws(() => validateLayerBrowserResult({...result, limits: {}}, options), /device limits/);
  assert.throws(() => validateLayerBrowserResult({...result, layer: {...result.layer, implementation: 'reference'}}, options), /wrong.*route/);
  assert.throws(() => validateLayerBrowserResult(result, options), /incomplete Qwen layer/);
});
