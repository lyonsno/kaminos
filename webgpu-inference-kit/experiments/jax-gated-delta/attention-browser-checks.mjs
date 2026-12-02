import * as jax from '@jax-js/jax';
import {attentionCases, runAttentionCase} from './attention-checks.mjs';

export async function runBrowserChecks(nonce, progress) {
  await jax.init('webgpu');
  const device = jax.getWebGPUDevice();
  const {vendor, architecture} = device.adapterInfo;
  if (!vendor) throw new Error('missing attention GPU vendor');
  const backend = {effective: 'webgpu', vendor, architecture};
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  await progress({phase: 'backend', backend});
  const cases = [];
  for (const spec of attentionCases) {
    const result = await runAttentionCase(jax, 'webgpu', spec);
    cases.push(result);
    await progress({phase: 'numerics', case: {queryBlockSizes: result.queryBlockSizes, errors: result.errors}});
  }
  await device.queue.onSubmittedWorkDone();
  if (errors.length) throw new Error('attention WebGPU validation errors: ' + errors.join('; '));
  return {nonce, backend, cases};
}
