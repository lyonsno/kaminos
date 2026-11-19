import * as jax from '@jax-js/jax';
import {runCheckpointedChecks} from './checkpointed-checks.mjs';

export async function runBrowserChecks(nonce, progress) {
  await jax.init('webgpu');
  jax.defaultDevice('webgpu');
  const device = jax.getWebGPUDevice();
  const {vendor, architecture} = device.adapterInfo;
  const backend = {effective: 'webgpu', vendor, architecture};
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  try {
    await progress({phase: 'checkpointed-recurrence', backend});
    const result = await runCheckpointedChecks(jax, 'webgpu');
    await device.queue.onSubmittedWorkDone();
    if (errors.length) throw new Error('WebGPU errors: ' + errors.join('; '));
    await progress({phase: 'checkpointed-recurrence-result', case: {
      blocks: result.blocks, checkpointBytes: result.checkpointBytes,
    }});
    return {nonce, backend, ...result};
  } finally {
    device.destroy();
  }
}
