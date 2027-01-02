# TRELLIS.3 voxel flow on WebGPU

This experimental model adapter runs the semantic denoising stage from [Microsoft TRELLIS.3](https://github.com/microsoft/TRELLIS.3/tree/273c0efb1f091cd15f986520f7030cc096a6493e) through the [Kaminos WebGPU Inference Kit](../../webgpu-inference-kit/). It consumes precomputed text or text and image features. A guided run returns a normalized four-channel field. The host can use that field to select the next sparse blocks or extract a raw indexed mesh.

The numerical test uses a small deterministic network with nonzero synthetic parameters. Image and text feature extraction, released checkpoint loading, full-scale execution, spatial controls and final mesh cleanup remain open.

## Run the comparison

From the Kaminos checkout with its development dependencies and an Apple Metal adapter, run

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/trellis3-voxel-flow.mjs
```

[The test](../../tests/trellis3-voxel-flow.mjs) submits through a Kit session, checks both heads and three guided Euler updates against CPU PyTorch, then compares all selected XYZ blocks for a 128³ to 256³ refinement. It also checks text-only input, a longer image sequence with a fourth step outside both guidance intervals, uneven voxel chunks, and a narrow 256³ to 512³ band on the same synthetic field. The reduced model keeps the 16³ block layout, four channels and 128-wide heads. The PyTorch comparison evaluates two input blocks. For raw meshing it compares all ordered triangle coordinates with a CPU expansion of the upstream CuMesh lookup table on the PyTorch field. A four-block plane tests welding across seams. A separate allocation plan uses the published architecture and all 512 first-stage blocks.

To regenerate the fixtures from a clean, pinned upstream checkout, use a Python environment with the upstream CPU dependencies including Torch, NumPy and Pillow. The exporter runs the official model with SDPA and the official stage sampler. It constructs the published network on the PyTorch meta device to obtain shapes without loading a checkpoint.

```sh
PYTHONDONTWRITEBYTECODE=1 python tests/fixtures/trellis3/export.py \
  --source "$TRELLIS3_SOURCE" --out tests/fixtures/trellis3
```

## Calling the stage

Use the denoiser entry `models.denoiser` from the upstream configuration. Before requesting a device, call `planVoxelFlowStage({ model, tokens, mllmTokens, dinoTokens })`. The result lists the required Torch parameter shapes and storage bytes. Request at least `largestBindingBytes` for both `maxBufferSize` and `maxStorageBufferBindingSize`. Weight and activation estimates exclude host memory, uniforms, readbacks and driver overhead. A large enough binding limit alone cannot establish that a model fits. The optional `voxelChunkSize` (default 1024) bounds block-local operations in both planner and stage. The global attention sequence, skip features and full fields still grow with the number of active blocks. Token counts and chunk offsets can change without recompiling the same kernels. This F32 implementation submits individual kernels, with cooperative yield points after voxel chunks and trunk blocks.

```js
import { VOXEL_FLOW_ROUTE_ID, createVoxelFlowStage } from './voxel-flow.js';
import { refineVoxelCoords, extractVoxelMesh } from './refinement.js';

const route = await session.registerRoute({
  routeId: VOXEL_FLOW_ROUTE_ID,
  runtimeOptions: { kernel: { profile: 'trellis3-f32' } },
});
let stage;
try {
  stage = createVoxelFlowStage({ route, model, weight, tokens, mllmTokens, dinoTokens });
  const job = stage.enqueue({ jobId, coords, noise, condition, sampler: { steps, rescaleT, sigmaMin } });
  const result = await job.completion;
  if (result.status !== 'succeeded') throw Error(result.failure?.message ?? result.status);
  const next = refineVoxelCoords({
    coords, field: result.output, from: 128, to: 256, band: 2, normalization, truncVoxels,
  });
  // next consists of XYZ triples for the next stage's noise and position encoding.
  // To stop at this resolution, instead extract the raw mesh from the current field.
  const mesh = extractVoxelMesh({
    coords, field: result.output, resolution: 128, normalization, truncVoxels,
  });
} finally {
  await stage?.dispose();
  session.unregisterRoute(route.routeId);
}
```

- Each stage is tied to one sample layout and one parameter set. Supply a synchronous or asynchronous `weight(name, { signal })` returning `{ shape, data }` with row-major Float32Array data in upstream layout. When fetching parameters asynchronously, propagate the Kit abort signal to the underlying request. The function identifies one immutable checkpoint. Reuse the same function across layouts on a route to share weights and a new function for a different checkpoint. Await `stage.dispose()` before replacing the layout or retrying failed setup. This releases workspace buffers and weight leases. Resident weights remain subject to the Kit session’s eviction and shutdown policy.
- Supply Int32Array XYZ triples without a batch column, in the same order as the Float32Array noise shaped `[tokens,16,16,16,4]`. Flatten `condition.mllm_context` and `condition.dino_context` in token-major order. For text alone, set `dinoTokens` to zero and pass an empty Float32Array. Optional `dino_metadata` describes the unpacked image grids.
- For a single forward pass supply `time` in [0, 1] in place of `sampler`. The output contains `final` and `intermediate`. Sampling uses x₀ prediction with the ShapeToolkit defaults for classifier-free guidance (3 over [0.6, 1]) and internal guidance (2.5 over [0.3, 1]). Supply shift, noise floor, normalization and truncation from the inference configuration.
- The host refinement helper covers positive sparse bands. It uses the upstream nearest-64 fallback for empty surface masks, breaking equal distances in input order. Floating-point threshold cases and tied fallback choices can differ from PyTorch.

## Raw mesh extraction

`extractVoxelMesh` is a synchronous host reference for the uncleaned surface at `level` (default 1). It accepts one sample with unique XYZ blocks. The result has flat Float32Array `vertices` in normalized model coordinates and Int32Array `faces` in triangle order. An empty surface raises an error. Each block reads the boundary samples of its positive neighbors. Cells with missing corners are skipped. Edges share vertex indices, including exact lattice endpoints. Raw triangles may be degenerate. This path leaves component selection, hole filling and simplification to the caller. Use it on small fields while validating the port. Host time and memory at release scale remain unmeasured.

The [upstream MIT license](LICENSE) covers the adapted model and sampling algorithms. See [CuMesh's license](LICENSE-CuMesh) for the indexed marching cubes algorithm and case table. [The fixture generator](../../tests/fixtures/trellis3/export.py) reads the table from Microsoft's bundled CuMesh source. Vertex numbers can differ from the CUDA implementation, and values near a threshold can change connectivity. CUDA comparisons remain open.
