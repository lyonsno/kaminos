import * as jax from '@jax-js/jax';
import {checkFrozenAffine4} from '/_packed/checks.mjs';

export async function runBrowserChecks(nonce,progress){
  await jax.init('webgpu');jax.defaultDevice('webgpu');
  const device=jax.getWebGPUDevice(),errors=[];
  device.addEventListener('uncapturederror',e=>errors.push(e.error.message));
  const backend={effective:'webgpu',vendor:device.adapterInfo.vendor,architecture:device.adapterInfo.architecture};
  await progress({phase:'packed-affine4',backend});
  try{
    const result=await checkFrozenAffine4(jax,'webgpu');
    await device.queue.onSubmittedWorkDone();
    if(errors.length)throw new Error('WebGPU errors: '+errors.join('; '));
    for(const value of result.results)await progress({phase:'packed-case',case:{shape:value.shape,retainedBytes:value.retainedBytes}});
    return {nonce,backend,result};
  }finally{await device.queue.onSubmittedWorkDone();device.destroy();}
}
