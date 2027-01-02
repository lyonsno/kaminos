# TRELLIS.3 voxel flow on WebGPU

This experimental model adapter runs the semantic denoising stage from [Microsoft TRELLIS.3](https://github.com/microsoft/TRELLIS.3/tree/273c0efb1f091cd15f986520f7030cc096a6493e) through the [Kaminos WebGPU Inference Kit](../../webgpu-inference-kit/). It consumes precomputed text or text and image features. A guided run returns a normalized four-channel field. The host can use that field to select the next sparse blocks.

The numerical test uses a small deterministic network with nonzero synthetic parameters. Image and text feature extraction, released checkpoint loading, full-scale execution, spatial controls and mesh extraction remain open.

## Run the comparison

From the Kaminos checkout with its development dependencies and an Apple Metal adapter, run

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/trellis3-voxel-flow.mjs
```

[The test](../../tests/trellis3-voxel-flow.mjs) submits through a Kit session, checks both heads and three guided Euler updates against CPU PyTorch, then compares all selected XYZ blocks for a 128³ to 256³ refinement. It also checks a text-only input. The reduced model keeps the 16³ block layout, four channels and 128-wide heads. Only two input blocks are evaluated. A separate allocation plan uses the published architecture and all 512 first-stage blocks.

To regenerate the fixtures from a clean, pinned upstream checkout, use a Python environment with the upstream CPU dependencies including Torch, NumPy and Pillow. The exporter runs the official model with SDPA and the official stage sampler. It constructs the published network on the PyTorch meta device to obtain shapes without loading a checkpoint.

```sh
PYTHONDONTWRITEBYTECODE=1 python tests/fixtures/trellis3/export.py \
  --source "$TRELLIS3_SOURCE" --out tests/fixtures/trellis3
```

## Calling the stage

Use the denoiser entry `models.denoiser` from the upstream configuration. Before requesting a device, call `planVoxelFlowStage({ model, tokens, mllmTokens, dinoTokens })`. The result lists the required Torch parameter shapes and storage bytes. Request at least `largestBindingBytes` for both `maxBufferSize` and `maxStorageBufferBindingSize`. Weight and activation estimates exclude host memory, uniforms, readbacks and driver overhead. A large enough binding limit alone cannot establish that a model fits.

```js
import { VOXEL_FLOW_ROUTE_ID, createVoxelFlowStage } from './voxel-flow.js';
import { refineVoxelCoords } from './refinement.js';

const route = await session.registerRoute({
  routeId: VOXEL_FLOW_ROUTE_ID,
  runtimeOptions: { kernel: { profile: 'trellis3-f32' } },
});
try {
  const stage = createVoxelFlowStage({ route, model, weight, tokens, mllmTokens, dinoTokens });
  const job = stage.enqueue({ jobId, coords, noise, condition, sampler: { steps, rescaleT, sigmaMin } });
  const result = await job.completion;
  if (result.status !== 'succeeded') throw Error(result.failure?.message ?? result.status);
  const next = refineVoxelCoords({
    coords, field: result.output, from: 128, to: 256, band: 2, normalization, truncVoxels,
  });
  // next consists of XYZ triples for the next stage's noise and position encoding.
} finally {
  await route.drain();
  await route.runtime.device.queue.onSubmittedWorkDone();
  session.unregisterRoute(route.routeId);
}
```

- Each stage is tied to one sample layout and one parameter set. Supply a synchronous `weight(name)` returning `{ shape, data }` with row-major Float32Array data in upstream layout. Keep it stable through the first job. The route owns the uploaded buffers until unregistered. Retire a failed build with its route.
- Supply Int32Array XYZ triples without a batch column, in the same order as the Float32Array noise shaped `[tokens,16,16,16,4]`. Flatten `condition.mllm_context` and `condition.dino_context` in token-major order. For text alone, set `dinoTokens` to zero and pass an empty Float32Array. Optional `dino_metadata` describes the unpacked image grids.
- For a single forward pass supply `time` in [0, 1] in place of `sampler`. The output contains `final` and `intermediate`. Sampling uses x₀ prediction with the ShapeToolkit defaults for classifier-free guidance (3 over [0.6, 1]) and internal guidance (2.5 over [0.3, 1]). Supply shift, noise floor, normalization and truncation from the inference configuration.
- The host refinement helper covers positive sparse bands. It uses the upstream nearest-64 fallback for empty surface masks, breaking equal distances in input order. Floating-point threshold cases and tied fallback choices can differ from PyTorch.

See the [upstream MIT license](LICENSE) for the adapted model, sampler and refinement algorithms.
