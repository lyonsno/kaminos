import assert from 'node:assert/strict';
import test from 'node:test';
import * as jax from '@jax-js/jax';
import {layerFixtureIdentity, runQwenAttentionLayerCase, validateLayerBrowserResult} from './qwen-layer-checks.mjs';

test('complete staged Qwen layer matches monolithic reference input and adapter gradients', async () => {
  await jax.init('cpu');
  const result = await runQwenAttentionLayerCase(jax, 'cpu', 'reference');
  assert.deepEqual(result.blocks, [2, 2, 1]);
  assert.equal(Object.keys(result.errors).length, 16);
  for (const [name, values] of Object.entries(result.reference)) {
    assert.ok(values.some(value => Math.abs(value) > 1e-6), name + ' fixture must detect dropped values');
  }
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
