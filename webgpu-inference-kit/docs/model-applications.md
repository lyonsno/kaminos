# Model applications

Klein, SuperMat, UniMate and U2Net use a shared runner for session admission, foreground ownership, cancellation and retirement. Each model keeps its application interface, complete output and lower-level producer available for hosts that need direct control.

The [hand application guide](https://github.com/lyonsno/kaminos/blob/main/models/mobrecon/GETTING_STARTED.md) applies the same shared runner to WiLoR detection and MobRecon reconstruction. Its `createHandMeshApp()` entry point takes browser frames and returns hand presence, vertices and landmarks; the standalone hand demo consumes it. That port currently uses checkout/bundler imports and locally prepared models, with model terms handled by its one-command setup. Its guide explains fresh input after admission and whole-operation waiting when sharing a session.

## Install

Choose the model package for your application:

```sh
# Image generation (the kit is also installed as a dependency):
npm install @kaminos/flux2-klein@^0.1.2
# Material estimation (includes a CPU worker):
npm install @kaminos/supermat
# Motion generation with your own shared rendering host:
npm install @kaminos/unimate-webgpu@^0.2.1 @kaminos/webgpu-inference-kit@^0.1.60
# Background removal:
npm install @kaminos/u2net
```

Install only the model you need. The package manager brings in its dependencies; the Kit alone doesn't include any models or weights.

**Sharing a session?** The packages in this checkout use Kit `^0.1.62`: Klein `0.1.3`, UniMate `0.2.2`, SuperMat `0.2.0` or U2Net `0.2.0`. SuperMat and U2Net `0.1.x` each bundle their own runtime. If a version isn't on npm yet, [install matching local archives](#install-the-source-packages). In an existing project, run `npm ls @kaminos/webgpu-inference-kit` to check that the host and models resolve the same version.

Serve the app on localhost or HTTPS. Weights download separately on first use. For SuperMat, [configure the CPU worker](https://github.com/lyonsno/kaminos/blob/main/models/supermat/GETTING_STARTED.md#install): exclude `@kaminos/supermat` from Vite's `optimizeDeps` or copy the worker beside your esbuild bundle.

## One photo, two models

Start with a square photo of one object on an opaque background. U2Net supplies the outline. SuperMat uses the original colors inside that outline to estimate albedo, roughness and metalness. If the photo already has transparency, skip U2Net and pass the decoded image directly to SuperMat.

First download: about **176 MB** for U2Net and **1.94 GB** for SuperMat. The npm packages contain the code, not those weights. When your registry offers 0.2.0, install both with:

```sh
npm install @kaminos/supermat@^0.2.0 @kaminos/u2net@^0.2.0
```

```js
import { createSuperMatApp, decodeImageRgba } from '@kaminos/supermat';
import { createU2NetApp } from '@kaminos/u2net';

export async function materialCutout(file) {
  const materials = await createSuperMatApp({ load: false });
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: 512, resizeHeight: 512 });
    const image = await decodeImageRgba(bitmap, materials.device)
      .finally(() => bitmap.close());
    const cutouts = await createU2NetApp({
      session: materials.session,
      foreground: materials.foreground,
      load: false,
    });
    try {
      const { rgba } = await cutouts.removeForeground({
        pixels: image.data, width: image.width, height: image.height, channels: 4,
      });
      // Keep the original RGB: the cutout's RGB already includes the mask.
      for (let i = 3; i < rgba.length; i += 4) image.data[i] = rgba[i];
      return await materials.infer({ image, size: 512 });
    } finally {
      await cutouts.destroy();
    }
  } finally {
    await materials.destroy();
  }
}
```

Call `const { maps, alpha } = await materialCutout(file)` with a browser `File`. The four RGBA images in `maps` are opaque; use `alpha` as a separate opacity mask. This example resizes once to keep both inputs aligned. For a rectangular source, crop or pad it to a square first.

SuperMat creates the device with the limits it needs. U2Net borrows its session and foreground service. The two apps take turns using the GPU, even if both have weights loaded. For a batch, create both apps once, await each photo in sequence and destroy the borrower before the owner. Passing just `device` shares hardware, not admission.

## Browser modules

The raw 0.2.0 npm files import `@kaminos/webgpu-inference-kit/core`. Vite or esbuild resolves that name. For plain HTML, serve the complete Kit `src` directory under `/kit/` and put this import map before your module scripts. Serve both model entry files under `/models/` with `supermat-cpu-worker.js` beside them.

```html
<script type="importmap">
{
  "imports": {
    "@kaminos/webgpu-inference-kit/core": "/kit/core.js",
    "@kaminos/supermat": "/models/supermat-inference.js",
    "@kaminos/u2net": "/models/u2net-inference.js"
  }
}
</script>
```

For one model without a bundler or import map, use the standalone [SuperMat](https://github.com/lyonsno/kaminos/blob/main/models/supermat/GETTING_STARTED.md#build-from-source) or [U2Net](https://github.com/lyonsno/kaminos/tree/main/models/u2net#install) build. Those include their runtime.

## Install the source packages

Build the kit and model packages from the same Kaminos checkout. This recipe exercises the application APIs in this source revision; it does not require a matching npm release. Choose a new artifact directory outside the checkout. From Kaminos:

```sh
mkdir -p /path/to/artifacts
npm pack ./webgpu-inference-kit --pack-destination /path/to/artifacts
node models/flux2-klein/pack-klein.mjs --out /path/to/artifacts/klein
node scripts/pack-supermat-module.mjs --out /path/to/artifacts/supermat
node scripts/pack-u2net-module.mjs --out /path/to/artifacts/u2net
node models/unimate/pack-npm.mjs --out /path/to/artifacts/unimate
npm pack /path/to/artifacts/unimate --pack-destination /path/to/artifacts
```

In your browser application, install the kit tarball and the model tarball you need using the paths printed by those commands:

```sh
npm install /path/to/artifacts/kaminos-webgpu-inference-kit-VERSION.tgz /path/to/artifacts/klein/kaminos-flux2-klein-VERSION.tgz
# For the photo example, install both models and the Kit in one command:
npm install /path/to/artifacts/kaminos-webgpu-inference-kit-VERSION.tgz /path/to/artifacts/supermat/kaminos-supermat-VERSION.tgz /path/to/artifacts/u2net/kaminos-u2net-VERSION.tgz
# Or install UniMate with the kit tarball from the same checkout:
npm install /path/to/artifacts/kaminos-webgpu-inference-kit-VERSION.tgz /path/to/artifacts/kaminos-unimate-webgpu-VERSION.tgz
```

All four source packages depend on Kit `^0.1.62`. Update the shared dependency and rebuild your application to pick up runtime fixes without repacking each model. Standalone builds must be regenerated.

## Choose the model operation

| Application | Input and output | Model-specific controls |
| --- | --- | --- |
| `createKleinApp()` → `generate(...)` | Text prompt → `{ width, height, rgba, ... }` | `pipelineOptions` at creation; generation size, steps, seed, previews and other pipeline options per call; direct `app.pipeline` |
| `createSuperMatApp()` → `infer(...)` | RGBA `{ width, height, data }` → material `maps`, floating-point `planes`, identity and timing | `adapterOptions` at creation; image, size and adapter run options per call; direct `app.adapter` |
| `createU2NetApp()` → `removeForeground(...)` | Opaque RGB or RGBA → cutout `rgba`, dimensions and provenance | `segmentSize`, `onPhase`; direct `app.model` |

All three retain loaded state for sequential calls. An overlapping call on the same app rejects. Each app has `load(onProgress)`, `pause()`, `resume()`, `stop(reason)`, `snapshot()` and `destroy()`. A run accepts `signal` for cancellation and `scheduling` for scheduler policy. Creation also accepts default `scheduling`; per-run values override those defaults. The app supplies runtime, invocation, control, signal and foreground bindings itself.

Pause applies to an admitted cooperative inference. It waits behind an active CPU foreground window, then parks model duties while frames remain serviceable. It returns `null` during loading or while queued. Loading remains model-owned: Klein downloads/compiles before admitted GPU warmup; SuperMat retains its weight resource route and uses a CPU worker. Stopping SuperMat inference while it waits for a shared load cancels that inference request, while the load continues. `destroy()` stops active work and waits for its resources to retire.

`cooperative: false` explicitly uses the model's direct execution path, retaining outer session admission and cleanup. It has no GPU pause or mid-model cancellation contract. For a host that already owns an admitted invocation, use the direct pipeline/adapter rather than enqueueing an application run inside that same session job.

## Turn an image into a 3D model with TRELLIS.2

`createTrellisApp()` → `generate({ image })` returns a finished GLB. It has the same `load`, `pause`, `resume`, `stop`, `snapshot` and `destroy` as the applications above, and accepts the host's `session` and `foreground`. It is imported from a Kaminos checkout rather than npm; see the [TRELLIS.2 guide](https://github.com/lyonsno/kaminos/tree/main/models/trellis2#use-it-in-your-app).

## Animate a skeleton with UniMate

UniMate retains its existing host-injected consumer interface:

```js
import { createUniMateConsumer } from '@kaminos/unimate-webgpu';
const motion = createUniMateConsumer({ device, session,
  beginRun: (id, options) => foreground.beginRun(id, options),
});
try {
  const animation = await motion.run({
    asset: { skeleton: 'go2' }, prompt: 'An object trots forward.', seed: 7,
  });
  // animation.glb is the complete animated asset; animation.motion holds joint motion.
} finally {
  await motion.destroy();
}
```

The host supplies its device, kit session and foreground service, and submits frames through that service. The first `run()` loads UniMate; subsequent calls reuse it. `read()` exposes stage and solver progress, `togglePause()` pauses/resumes an admitted cooperative run, and `stop()` cancels pending work. `destroy()` settles work and frees model resources while leaving the borrowed host alive. The generator's text encoding and solver both run inside admission; queued cancellation does not take foreground ownership. Each generator receives a distinct runtime route by default.

Inputs may be a stock skeleton, prepared conditioning, or a rigged GLB. Solver tolerances, guidance and partial-motion callbacks remain available through the [UniMate API](https://github.com/lyonsno/kaminos/blob/main/models/unimate/package/README.md). Its lower-level denoiser, text encoder, solver and decoding functions are still exported. UniMate's interface differs from the `load/pause/resume` wrappers above; the shared runner supplies their common lifetime.

## Keep your renderer drawing

Obtain the application before loading, configure your renderer with its device, and submit each frame through its foreground service. Here `encodeFrame(device)` is your renderer's function returning a finished `GPUCommandBuffer`:

```js
const app = await createKleinApp({ load: false });
let drawing = true;
function frame() {
  if (!drawing) return;
  app.foreground.request({
    requestId: crypto.randomUUID(),
    run(opportunity) {
      opportunity.submit([encodeFrame(app.device)]);
    },
  }).completion.then(receipt => {
    if (receipt.status === 'completed' && drawing) requestAnimationFrame(frame);
  });
}
requestAnimationFrame(frame);
await app.load();
const image = await app.generate({ prompt: 'a blue tank engine', seed: 7 });
// Keep rendering and reuse app.generate(...) for the application's lifetime.
// On teardown:
drawing = false;
await app.destroy();
```

Run [Klein Image Studio](https://github.com/lyonsno/kaminos/tree/main/models/flux2-klein/examples/external-app) for a complete application with a prompt form, WebGPU image view and PNG download. Its renderer uses the model's cooperative boundaries during inference and remains interactive between generations. The [SuperMat example](https://github.com/lyonsno/kaminos/blob/main/models/supermat/examples/external-app/app.js) demonstrates the same foreground API for material inference.

To borrow your renderer's device, pass `{ device, load: false }`. Klein requires `shader-f16` on that device. To share a coordinated host, pass `{ session, foreground, load: false }` using the same device and queue. The host must finish its current foreground run before releasing its admission. An app destroys only the device/session/foreground objects it created; borrowed resources survive. `snapshot()` exposes that ownership, load state, active phase, control state and fatal error.

An idle model can keep its weights while another model or the renderer uses the queue. To shut down a shared host, first `await app.destroy()` for each app, then dispose the foreground service and close the session. If cleanup fails, retry it on that same app. The session refuses to close while an application still holds resources or has unsettled work. A refused close does not destroy the device.

When closing a session directly, check `session.close().residency.invalidation.managedDisposal.failedCount`. A closed session accepts no more work, but if disposal failed it still holds the device. Inspect `managedDisposal.failures` and retry `close()` on the same session before releasing the device. The editor host seals new admission once retirement begins; use the session snapshot to inspect activity, not a trial retirement.

## Shared runner for port authors

`createWebGpuApplicationRunner` from `@kaminos/webgpu-inference-kit/core` queues one invocation at a time. The host lends `session` and `foreground`; the port supplies `routeId`, `label`, `phase`, `runtimeLabel`, `assertOpen()`, `getError()` and `onFatal(error)`. Use the actual session and foreground service together. The runner checks the session's device and queue against each runtime. A session facade without a queue property uses `session.device.queue`; it must still register routes on that queue. Pass through the original foreground handle and opportunities, including when observing completion.

- `prepare(signal)` runs before queue admission. A model may instead supply `weights` for a shared `load()` with its own cancellation signal. Stopping one run stops that waiter, not a shared download.
- `execute(options, schedule)` runs after admission. Use the supplied runtime, invocation, control and foreground windows. With `cooperative: false`, the schedule is `null`. The runner applies `scheduling` defaults and accepts a port-specific `sleep(ms)` for task yields.
- `run()`, `pause()`, `resume()`, `stop()`, `snapshot()` and `pending` expose the active request. By default even a late Stop rejects the result. An editor can opt into `keepCompletedOnStop` for successfully settled output and use `identify(options)` to bind the host's `{ routeId, runId }`. It must still discard stale or externally cancelled commands.
- For a pipeline with a scheduled warmup, `prepareWeights(work, discard)` tracks the outer upload without blocking `warmup(work, { signal, routeId, runId })` behind it. Between invocations, `transferWeights({ signal, routeId, jobPrefix, upload, release })` lets such a pipeline adopt replacement weights after queue completion. The runner retains failed uploads for cleanup.
- If the renderer needs to install its frame requester for each run, supply `beforeRun({ runId, routeId })` to `createWebGpuForegroundService`. It runs after identity validation and before foreground acquisition. During installation, idle frames can still draw, but another run or disposal must wait. A failed installation rejects the start and permits a retry.
- The runner retains the session when loading weights. Set `ownsResources: true` for a model that owns resources from construction. The session snapshot reports `applicationCount` separately from `unsettledApplicationWork`; an idle application does not hold admission.
- An optional `settle()` hook can perform additional cleanup. The runner still fences the submitting queue, drains foreground work and detaches the transient route. Stop active work before calling `retire(pending, release, finalize)`. Pass model cleanup callbacks in release order, then any private session or device teardown in the optional finalizer. The runner drops its claims between those steps. If retirement fails, keep the runner and retry retirement before closing the host. Never destroy a borrowed device.

See [Klein's wrapper](https://github.com/lyonsno/kaminos/blob/main/models/flux2-klein/klein-app.js), [SuperMat's wrapper](https://github.com/lyonsno/kaminos/blob/main/models/supermat/supermat-app.js) and [UniMate's generator](https://github.com/lyonsno/kaminos/blob/main/models/unimate/unimate-generator.js) for the complete integrations.

## U2Net background removal

`createU2NetApp` turns opaque RGB/RGBA pixels into the existing rembg-style cutout, with the shared application's queued admission, pause/resume, stop/retry and resource lifetime. It accepts the host's session and foreground service, exposes its loaded low-level runner, and preserves the producer's segment size and output provenance. See [the U2Net application](https://github.com/lyonsno/kaminos/blob/main/models/u2net/README.md) for installation and the image input contract.

[Install U2Net](#install) or [combine it with material estimation](#one-photo-two-models).

U2Net keeps its existing 320×320 network and rembg preparation semantics. The application offers foreground service at its real GPU segments and CPU preparation windows; it does not change the mask model or guarantee a particular display cadence.
