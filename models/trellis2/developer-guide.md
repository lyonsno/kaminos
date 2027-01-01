# TRELLIS.2 WebGPU: developer guide

**To generate a model, you do not need this guide.** [Open the page](https://lyonsno.github.io/kaminos/inference-kit/trellis2/)
or call [`createTrellisApp()`](README.md#use-it-in-your-app): both download
[ready-made weights](https://huggingface.co/BasinShapers/trellis2-webgpu).

This guide is for preparing your own checkpoint package, which the 1024 profile
needs, and for working on the port. Prepare the original checkpoints once, register
the package, and generate from an image in Kaminos. The image encoder, shape and
material models run on WebGPU beside the application renderer. The browser
also prepares the image and finishes the mesh, UVs and textures.

Start with the **512 profile and eight sampling steps**. The larger
`1024_cascade` profile needs additional weights and a second shape pass. These
are 3D grid sizes; exported textures default to 1024 × 1024.

## Requirements

You need [uv](https://docs.astral.sh/uv/getting-started/installation/) for the
Python environment, a POSIX host (Linux or macOS) for the Python server,
Python 3.12, Node.js 22+, and a WebGPU-capable Chromium
browser with `shader-f16` and sufficient buffer limits/memory. Preparation is
CPU-only and does not require MLX, a GPU, or a second repository. The package
retains the verified deterministic mathematical tables used by this port;
those tables contain no learned weights.

The exercised inference target is high-memory Apple Silicon. Other adapters
are experimental until witnessed on physical hardware. This is not a memory-fit
claim for 16–18 GB machines. The ordinary browser generation and finisher do
not require an MLX process. Native Windows server startup is not supported:
`serve.py` and model registration currently use POSIX `fcntl`. This setup guide
does not establish a Windows server or WSL configuration.

To reproduce the observed first-run chain, use Chrome for Testing
152.0.7977.65. Two attempts using Playwright Chromium build 1248 lost the page's
GPU device before model execution; changing browser builds did not diagnose or
repair that failure. The passing build also logged an initial history-view
host warning without preventing generation and export. For automation, use an
independent browser executable and a disposable profile.

You obtain weights under their own terms: [Microsoft TRELLIS.2](https://huggingface.co/microsoft/TRELLIS.2-4B),
[the TRELLIS occupancy decoder](https://huggingface.co/microsoft/TRELLIS-image-large),
and [Meta DINOv3 ViT-L/16](https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m).
DINOv3 has its own license and gated access. Obtain access with your Hugging Face
account before downloading it. The [published browser package](https://huggingface.co/BasinShapers/trellis2-webgpu)
contains converted copies for the 512 profile, with each license included.

## 1. Check out the code and obtain checkpoints

These examples use a POSIX shell. Choose durable, writable directories outside
the source checkout. In a fresh checkout `npm ci` installs the tooling;
worktrees sharing another install must keep that shared install intact.

~~~sh
git clone https://github.com/lyonsno/kaminos.git
cd kaminos
npm ci
TRELLIS_KAMINOS_ROOT="$(pwd)"
TRELLIS_KAMINOS_REV="$(git rev-parse HEAD)"
TRELLIS_SETUP="$HOME/trellis-webgpu"
TRELLIS_DOWNLOADS="$TRELLIS_SETUP/original-checkpoints"
TRELLIS_WEIGHTS="$TRELLIS_SETUP/checkpoints-512-8"
mkdir -p "$TRELLIS_SETUP"
uv venv --python 3.12 .venv
TRELLIS_PYTHON="$TRELLIS_KAMINOS_ROOT/.venv/bin/python"
uv pip install --python "$TRELLIS_PYTHON" -r requirements.txt huggingface_hub
# If your account is not already authenticated:
"$TRELLIS_KAMINOS_ROOT/.venv/bin/hf" auth login
~~~

Download the files for the 512 profile. Revisions are pinned so the commands
remain reproducible; the converter checks parameter coverage, shapes and
configurations before admitting a package. Keep the originals if you want to
rebuild or investigate a result.

~~~sh
"$TRELLIS_PYTHON" - "$TRELLIS_DOWNLOADS" <<'DOWNLOAD'
from pathlib import Path
import sys
from huggingface_hub import snapshot_download
root = Path(sys.argv[1])
stems = ['ss_flow_img_dit_1_3B_64_bf16',
         'slat_flow_img2shape_dit_1_3B_512_bf16',
         'slat_flow_imgshape2tex_dit_1_3B_512_bf16',
         'shape_dec_next_dc_f16c32_fp16', 'tex_dec_next_dc_f16c32_fp16']
snapshot_download('microsoft/TRELLIS.2-4B',
    revision='af44b45f2e35a493886929c6d786e563ec68364d',
    allow_patterns=['pipeline.json'] + ['ckpts/' + s + ext for s in stems for ext in ['.json', '.safetensors']],
    local_dir=root / 'trellis2')
snapshot_download('microsoft/TRELLIS-image-large',
    revision='25e0d31ffbebe4b5a97464dd851910efc3002d96',
    allow_patterns=['ckpts/ss_dec_conv3d_16l8_fp16.*'], local_dir=root / 'occupancy')
snapshot_download('facebook/dinov3-vitl16-pretrain-lvd1689m',
    revision='ea8dc2863c51be0a264bab82070e3e8836b02d51',
    allow_patterns=['model.safetensors', 'config.json', 'preprocessor_config.json'],
    local_dir=root / 'dinov3')
DOWNLOAD
~~~

A denied DINO download is an access failure; resolve it on the model page and
retry. No replacement encoder is silently selected.

## 2. Prepare and register the browser package

~~~sh
"$TRELLIS_PYTHON" models/trellis2/pack-generation.py --from-checkpoints \
  --repo-root "$TRELLIS_KAMINOS_ROOT" --expected-commit "$TRELLIS_KAMINOS_REV" \
  --trellis-snapshot "$TRELLIS_DOWNLOADS/trellis2" \
  --dino-snapshot "$TRELLIS_DOWNLOADS/dinov3" \
  --occupancy-checkpoint "$TRELLIS_DOWNLOADS/occupancy/ckpts/ss_dec_conv3d_16l8_fp16.safetensors" \
  --pipeline-type 512 --steps 8 --out "$TRELLIS_WEIGHTS"
node --input-type=module - "$TRELLIS_WEIGHTS/manifest.json" <<'VALIDATE'
import fs from 'node:fs';
import {validateGenerationCheckpoints} from './models/trellis2/generation-inputs.js';
const result = validateGenerationCheckpoints(JSON.parse(fs.readFileSync(process.argv[2])));
console.log({tensorCount: result.tensorCount});
VALIDATE
python3 server/model_installations.py register trellisPage --root "$TRELLIS_WEIGHTS"
python3 server/model_installations.py status
python3 serve.py 8090
~~~

Preparation reads one checkpoint tensor at a time. BF16/F16 files retain compact
storage and the runtime reconstructs the original logical float32 values; this
is lossless storage, not model quantization. The package includes the image
encoder, all shape/material stages and mathematical tables. It contains no
stand-in image. Source revisions, checkpoint digests and the first failure
phase are written to `manifest.json`. A package with `status: failed` cannot
run. Output must be outside the checkpoint and source directories; use another
output directory when changing the requested profile or source revisions.

Registration records the location without copying weights. Restart an already
running server after changing it. See [shared model installations](../../docs/local-model-installations.md)
for per-invocation overrides and availability diagnostics.

## 3. Generate and inspect the asset

Open [Kaminos on port 8090](http://127.0.0.1:8090/), choose **Generate**, select
an image, select **TRELLIS 2** as the mesh model, and start mesh generation. Use
a clear view of one whole object. Existing transparency is respected; opaque
photos use the browser's U2Net foreground remover on the application device.
That remover downloads its own browser package on first use.

The current Generate controls use the profile and sampling settings from your
registered package. The application shares its GPU with generation, retains
coarse voxel history, and finishes the output using its browser remesher,
simplifier, UV unwrapper and material baker. A successful result is saved in
the asset library and can be placed in the scene. Export/download the GLB to
keep a single file containing geometry, color and metallic/roughness textures.
Reopen that saved GLB to inspect the actual export. Switching the viewer to a
neutral material helps inspect geometry separately from textures.

If **TRELLIS 2** is unavailable, open
[/api/runtime-config](http://127.0.0.1:8090/api/runtime-config) and inspect
`trellisPage` and `modelAvailability.trellisPage`. The response distinguishes a
missing installation from an invalid/unavailable manifest and identifies the
selected package. Availability here establishes a mounted manifest; it does
not certify conversion or model execution. Check `manifest.json` has
`status: succeeded` and run the package validator in Step 2 before registering
it. Browser admission rejects a failed package. An app-GPU-host error concerns the running page/worker host;
a weight package alone cannot supply that host. Reload the ordinary Kaminos
page rather than using an obsolete standalone model shell.

For 1024 generation, download the two additional 1024 flow checkpoints and
prepare a **separate** package with `--pipeline-type 1024_cascade` (normally
`--steps 12`). It needs `slat_flow_img2shape_dit_1_3B_1024_bf16` and
`slat_flow_imgshape2tex_dit_1_3B_1024_bf16`, including each `.json` and
`.safetensors`. Register that package instead. A 512 package cannot become a
1024 package just by changing the image size.

## Experimental non-Apple hardware handoff

The established reference evidence is from Apple hardware. Other physical
WebGPU adapters are an experimental test target, not an established support
claim. A package can be prepared from the recipient's authorized checkpoint downloads
on the test machine itself, using CPU NumPy and Node. No Mac or transferred
weight package is required. Keep the manifest and checkpoint provenance.

The diagnostic's process-footprint collector uses Darwin `libproc`. On an
experimental non-Darwin host without `--process-memory-budget-mib`, it records
`memory.processes.status: unavailable`, no samples, and a null peak, then
continues to browser/GPU observation. Its WebGPU buffer ledger remains active.
A requested process allowance still refuses before browser launch when that
measurement is unavailable; it is never silently ignored. The Apple-reference
route and failed macOS probes retain their required observation contract.

The ordinary application supplies the real shared-device consumer. For a
controlled developer diagnostic, the generation witness additionally accepts
`--hardware-policy experimental-native-webgpu`. Its default remains
`apple-reference`; other numerical reference witnesses keep their original
Apple hardware contract. The experimental path still refuses software/fallback
adapters and requires the actual model features and buffer limits. Its report
records the observed adapter, all adapter limits/features, requested policy,
and the first failing phase, including failure before a GLB. A successful
experimental result retains that evidence class; it does not become an Apple
numerical-reference result.

The ordinary app path above already accepts native non-Apple adapters without
an Apple vendor gate. Start there. This explicit witness policy is for collecting
a controlled diagnostic, not a substitute for that application consumer.

The diagnostic runner consumes a **per-image** generation-input package, not
the checkpoint-only package above. `pack-prepared-generation.py` accepts both checkpoint-only and older per-image
bases. It prepares that input using the CPU `trellmlx.preprocess` helper from
a separate reference checkout; its `--help` lists the exact image digest and
preprocessing source arguments. This optional reference-image diagnostic has
additional dependencies; the ordinary browser preparation above does not. A receiver with an already prepared input can run:

~~~sh
node models/trellis2/run-sparse-prefix-witness.mjs \
  --repo-root "$TRELLIS_KAMINOS_ROOT" --expected-commit "$TRELLIS_KAMINOS_REV" \
  --witness generation --fields-only --fixture /path/to/prepared-image-input \
  --hardware-policy experimental-native-webgpu \
  --chrome /path/to/independent/chromium-executable \
  --receiver local-user --report /path/to/hardware-trial/report.json
~~~

Use an independent Chrome for Testing/Playwright Chromium executable, with the
runner's disposable profile. This witness captures detailed model evidence and
is not the routine interactive generation path. Preserve the whole report,
input package identity and raw output directory when reporting a failure. A
missing `shader-f16`, insufficient buffer limit, driver validation error and
model numerical failure are different observations. No non-Apple inference run
has yet been established by this guide.

## Existing stage-reference tooling

`pack-generation.py` without `--from-checkpoints` retains its original mode:
assemble previously exported DINO, sparse-flow, shape, occupancy and decoder
references. Those exporters execute reference stages and require captured
inputs; they are for numerical investigation. `pack-compact-generation.mjs`
can compact an existing expanded per-image package. Retained-field finishing
can still use `finalize-retained-generation.mjs`, but the ordinary application
finishes in the browser and does not call that MLX command.

## Publishing a browser package

To host weights for `createTrellisApp()`, pack a prepared 512 checkpoint package:

~~~sh
node models/trellis2/build-hosted-checkpoints.mjs --package "$TRELLIS_WEIGHTS" --out /path/to/hosted
~~~

It writes an index and files of about 64 MB in the order generation reads them. Any
static host works if it allows cross-origin requests. Pass its address and the index's
SHA-256 as `weights: { baseUrl, indexFile, indexSha256 }`. The model licenses apply to
your copy.

## Embedding generation in a browser application

Most applications want [`createTrellisApp()`](README.md#use-it-in-your-app). Use the
parts below when your application already runs its own inference-kit route.

The model uses a registered inference-kit **route**, which groups model work
on an existing WebGPU device. Queue one invocation through that route, then
consume the returned GPU tensors before disposing the generator:

~~~js
import { createTrellisImageGenerationAdapter } from "./models/trellis2/trellis-generation.js";
import { loadGenerationInputs } from "./models/trellis2/generation-inputs.js";

// manifest: a per-image generation-input package's manifest.json (see the
// diagnostic preparation section), including its normalized pixel tensor.
// fetchTensor: loads a named tensor from that package as a Float32Array.
// route: a registered route from the application's inference-kit session.
const inputs = await loadGenerationInputs(manifest, fetchTensor);
const generator = createTrellisImageGenerationAdapter({ route, ...inputs });
const job = route.enqueue({
  jobId: crypto.randomUUID(),
  execute: invocation => generator.run(invocation),
});
const result = await job.completion;
if (result.status === "succeeded") {
  // result.output contains resident geometry and material tensors.
  // Read or consume them before calling generator.dispose().
}
~~~

For Kaminos renderer integration, [`createTrellisSharedHost`](shared-host.js)
attaches to the host's existing device and queue. Its `beginRun({runId,signal})`
returns a run object with a `route` field; use that route for generation, then
call the run's `finish()` to wait for model/foreground work and release it.
The host retains ownership of its device. The
[shared-generation example](shared-generation-smoke.js) shows that connection.

An experimental scheduling option is available as
`beginRun({runId, signal, scheduling: 'per-duty-fence-task'})`. It waits for each
GPU duty to complete, then yields through a browser task; the existing app frame
source keeps ownership of scene rendering. `run.scheduling()` returns the
effective policy and counters. Omit `scheduling` to keep the current timer policy.
Unknown policy names fail before run admission.

The same option passes through `runTrellisInPage` and
`window.kaminosTrellisPage`; add `scheduling: 'per-duty-fence-task'` to the
options for an otherwise wanted generation. The returned timing and saved
generation receipt retain the effective scheduling snapshot. Retained-block
checks preserve output and scene service, but do not establish full-generation
speed or interactive comfort; use the option provisionally on useful work.

## Completed sparse occupancy previews

Pass `runId` and an optional `onPreview` callback to
`createTrellisImageGenerationAdapter` to observe the completed occupied support
before low-resolution shape sampling. Live delivery stays on the GPU:

~~~js
const generator = createTrellisImageGenerationAdapter({
  route, ...inputs, runId: crypto.randomUUID(),
  onPreview: preview => {
    if (!preview.isCurrent()) return;
    // Your same-device renderer consumes or copies the resident support here.
    // Complete a retaining copy submission before returning or awaiting anything.
  },
});
~~~

`runTrellisInPage` accepts an optional nonblank `runId` and the same callback;
when omitted it creates one ID and returns it with the result. The public
`window.kaminosTrellisPage` caller passes its actual run ID through, so preview,
host, job and final generation record agree. The observer is called directly
without an added foreground window or completion join. Its returned promise is
never awaited. A thrown or rejected observer is recorded in `previewDelivery`
without failing the model; a still-pending last observer is `expired` at model
completion. Preview promises are not joined during final decoding or cleanup.

The live event schema is `trellis2.sparse-occupancy-preview.gpu.v1`, kind
`sparse-occupancy`. It includes actual run/route/job/invocation identities,
completed sampling `step`/`steps`, `count`, the actual `device`, and resident
`coordinates` tensor (`buffer`, `bufferOffset`, `byteLength`, dtype `i32`,
shape `[count,3]`). Coordinates are packed i32 triples: a shader reads
`array<i32>` at `row*3+axis`; `array<vec3<i32>>` has a different array stride.
The buffer supports `STORAGE`, `COPY_SRC` and `COPY_DST`; it has no vertex-buffer
usage. Use the same device/queue, not another tab's or process's WebGPU device.

The live source is borrowed until that support owner retires. `isCurrent()`
becomes false at support retirement, model completion, failure or disposal,
whichever happens first. The default1024 cascade retires the initial coarse
support before high-resolution shape sampling, while the model is still running. It is a validity check, not an async
lease: a consumer retaining support must encode and submit a GPU-to-GPU copy
synchronously during callback delivery, within its existing command admission,
before awaiting renderer initialization or other work. The consumer owns that
copy and its disposal. Later rendering/delivery must also respect the consumer's
active run and final-result identity so a late preview cannot replace a final
result or a newer run. A pending renderer must never hold model progress.

`grid` declares source/support dimensions, strict-positive threshold and
max-any downsampling. Normal64³ occupancy becomes32³ support, the exact input
for the shape model. `layout` preserves raw component/row order. A cell center
adds `spatial.cellCenterOffset`, then applies `spatial.gridToSource` (scale,
then offset). `spatial.sourceToGltf` is the column-major node transform used by
the ordinary geometry exporter, separate from the unmodified raw components.
The live event and generation's `coordinateBytesToCPUDuringServing` report zero;
with no observer there is no preview buffer/readback work or decoding. Intermediate
sampler tensors remain latents, not evolving occupancy.

For an explicit capture/export boundary, `readTrellisOccupancyPreview` in
`occupancy-coordinates.js` can copy the complete resident support using its
actual runtime and scheduler invocation. Its separate schema
`trellis2.sparse-occupancy-preview.v1` contains an owned CPU `Int32Array` that
survives producer disposal, and reports the exact copied bytes. At normal
source dimensions complete support fits at most384KiB. This explicit helper is
not called by live delivery or used as a required inference/display dependency.

## Memory and performance

Model weights are float32 and load one stage at a time. Keep the weight package
on local storage and start with the 512 profile before spending on 1024.
Generation time and memory grow with settings and the complexity of the
generated surface; simultaneous rendering also consumes GPU time.

On December 31, 2026, the public page's 512 run of the helmet sample peaked at
about 9.6 GB across Chrome's processes on an M4 Max, sampled every 10 seconds.
Its live WebGPU buffers peaked at 6.95 GB, part of that total, and the largest
single buffer was 553 MB. Buffers grow with the object's surface.

An earlier 512 sneaker run peaked at about 6.27 GiB of WebGPU buffers. The
sampled sum of browser/runner process footprints reached about 16.4 GiB.
Those counters measure different allocations and must not be added together;
the process sum is not unique physical RAM usage. This historical sample does
not establish capacity for another device or the current first-run route.

### Setting a memory allowance

The isolated diagnostic witness accepts `--gpu-buffer-budget-mib` and
`--process-memory-budget-mib`. Both are optional; they stop a run that exceeds
your allowance rather than changing its precision, image, steps or model.

The GPU allowance checks checkpoint sizes before launching the browser and
then checks live WebGPU buffer allocations. The process allowance samples the
runner and its browser's process footprints once per second on macOS. If the
allowance is exceeded or observation fails, the command stops its own
independent browser and retains the failure report and any reached outputs.

For a quick refusal check, add these options to the isolated diagnostic witness:

~~~sh
--gpu-buffer-budget-mib 4096 --process-memory-budget-mib 8192
~~~

The current float32 sparse-flow checkpoint alone needs about 4.81 GiB, so
this 4 GiB buffer allowance rejects the run before inference. For generation,
choose allowances from your machine's available headroom, leaving space for
the operating system and other applications. These controls do not measure
all driver-private allocations or catch every spike between samples.
The process allowance is a stop threshold, not a hard RAM limit: memory can
grow by several GiB between samples. Leave room for that growth as well; do
not set the threshold equal to all available memory.

GPU-buffer allowances currently support the command's isolated browser only;
shared-renderer runs with a GPU allowance are rejected before touching the
host device. The process control stops only a command-owned browser, not an
operator's ordinary browser.

## Weight conversion and model development

[`pack-generation.py`](pack-generation.py) defaults to its historical
exported-reference assembly mode. This is separate from the
`--from-checkpoints` first-run path above. The historical mode takes the
original TRELLIS checkpoint snapshot and five exported-stage directories:

| Input | Contents |
| --- | --- |
| `--dino-reference` | Normalized image/prefix tensors and all 24 DINOv3 layer weights, described by `reference-manifest.json` |
| `--sparse-reference` | Sparse-flow weights and activation tables |
| `--shape-reference` | Low-resolution shape-flow weights |
| `--decoder-reference` | Shape-decoder weights and activation tables |
| `--occupancy-reference` | Occupancy-decoder weights |

The last four directories use `manifest.json`. The exporter scripts in this
directory produce individual stages for model development. New installations
can extract DINOv3 and all other weights directly with `--from-checkpoints`,
without first producing those numerical reference captures.

Tests live under [`tests/`](tests/). Numerical development uses the individual
sparse, shape and decoder exporters plus their browser runners; the ordinary
generation workflow above uses the complete model rather than those isolated
stage tests.


### Stage-specific image conditioning

The `512` pipeline encodes its prepared 512 image once. The `1024_cascade`
pipeline encodes two images from the same prepared foreground crop: 512 for
sparse structure and low-resolution shape, and 1024 for high-resolution shape
and texture flow. The resident context shapes are `[1,1029,1024]` and
`[1,4101,1024]`. Both DINO passes run through the same cooperative route.

Direct adapter callers provide `pixelValues` and, for a cascade,
`highResolutionPixelValues`. Browser preparation accepts `highResolution:true`
and returns the second RGB image under `highResolution`; normalize each with
`normalizePreparedTrellisRgb`. Both resizes start from the foreground crop;
upsampling the 512 image is not equivalent.

`pack-prepared-generation.py --pipeline-type 1024_cascade` writes both pixel
tensors. Old packages remain valid checkpoint stores, but their old 512-only
image cannot run the corrected cascade: select the original image in Kaminos
or prepare a new package from the original foreground. The weight files can
be reused when their texture checkpoint matches the requested pipeline. Generation outputs and page asset provenance expose
`conditioningShapes` for the actual stage bindings.

This adds the second encoder pass and its larger context. Input and checkpoint
selection alone do not establish numerical or generated-output parity.

### Pipeline-matched texture checkpoints

`pack-generation.py --pipeline-type 1024_cascade` (the default) expands the official 1024 texture flow and high-resolution shape flow. `--pipeline-type 512` expands the 512 texture flow and omits the high-resolution shape checkpoint. Prepared-image packaging reuses those weights; it cannot convert a checkpoint base from one texture profile to the other. Rebuild the base for the desired profile before preparing its images. Browser execution rejects an unidentified or mismatched texture checkpoint before fetching model tensors, while historical package validation and retained-result inspection remain available. Existing correctly identified 512 packages continue to execute.
