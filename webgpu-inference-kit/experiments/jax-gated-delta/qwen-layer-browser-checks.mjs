import * as jax from '@jax-js/jax';
import {runQwenAttentionLayerCase} from './qwen-layer-checks.mjs';

export async function runBrowserChecks(nonce, progress) {
  await jax.init('webgpu');
  const device = jax.getWebGPUDevice();
  const {vendor, architecture} = device.adapterInfo;
  if (!vendor) throw new Error('missing Qwen layer GPU vendor');
  const backend = {effective: 'webgpu', vendor, architecture};
  const limits = {maxBufferSize: device.limits.maxBufferSize, maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize};
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  await progress({phase: 'backend', backend});
  const layer = await runQwenAttentionLayerCase(jax, 'webgpu', 'packed-affine4');
  await device.queue.onSubmittedWorkDone();
  if (errors.length) throw new Error('Qwen layer validation errors: ' + errors.join('; '));
  await progress({phase: 'numerics', case: {blocks: layer.blocks, errors: layer.errors}});
  return {nonce, backend, limits, layer};
}
