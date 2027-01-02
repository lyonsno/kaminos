# U2Net background removal

Turn an opaque RGB or RGBA image into a cutout on your application's WebGPU device. `createU2NetApp` handles model loading, queued execution, pause/resume, cancellation and cleanup through the inference kit's shared application runner. Its output retains the existing rembg-compatible RGBA bytes, dimensions and provenance.

## Install

```sh
npm install @kaminos/u2net
```

Use a WebGPU browser on localhost or HTTPS. The first call downloads the 176 MB weight package. No Python service or model files to arrange.

```js
import { createU2NetApp } from '@kaminos/u2net';

export async function cutOut({ data, width, height }) {
  const app = await createU2NetApp({ load: false });
  try {
    return await app.removeForeground({ pixels: data, width, height, channels: 4 });
  } finally {
    await app.destroy();
  }
}
```

Pass opaque `ImageData`. The result contains `{ rgba, width, height, provenance }`. Use the **returned** dimensions: the long edge is at most 1024 pixels. For RGB bytes use `channels: 3`. If you already have transparency, keep it and skip this model.

**Upgrading from 0.1.x:** Starting with 0.2.0, npm installs the WebGPU Inference Kit as a dependency. Use Vite, esbuild or a [browser import map](https://github.com/lyonsno/kaminos/blob/main/webgpu-inference-kit/docs/model-applications.md#browser-modules). For local archives, [install the matching Kit and model together](https://github.com/lyonsno/kaminos/blob/main/webgpu-inference-kit/docs/model-applications.md#install-the-source-packages). If you used to copy a single JS file into your page, run `node scripts/build-u2net-module.mjs --out /absolute/path/to/artifacts` after `npm ci` in the Kaminos checkout. Import the resulting `./u2net-inference.js`; it includes the runtime.

## Reuse the model

For a sequence of images, keep the app open and await each call. To [share one session with SuperMat](https://github.com/lyonsno/kaminos/blob/main/webgpu-inference-kit/docs/model-applications.md#one-photo-two-models), pass the host's `session` and `foreground` together. The host keeps its device and renderer after `await app.destroy()`.

```js
import { createU2NetApp } from '@kaminos/u2net';

const app = await createU2NetApp({ session, foreground, load: false });
try {
  for (const { data, width, height } of images) {
    const result = await app.removeForeground({ pixels: data, width, height, channels: 4 });
    display(result);
  }
} finally {
  await app.destroy();
}
```

Call `app.pause()`, `app.resume()` or `app.stop()` from controls while the request is in flight. Stop rejects the pending request with `AbortError`; catch it in the calling code to continue using the app.

`pause()` returns `null` during loading or while queued. An application accepts one cutout at a time; independent applications share session admission. Cancelling a queued call does not take the current renderer's foreground ownership. Loading is shared per instance and retryable after failure; destroying the application cancels its load. `load: false` defers loading until `load()` or the first call. `snapshot()` reports loading/run/control state and resource ownership.

The default `weightsUrl` pins `BasinShapers/u2net-webgpu` revision `f4f82a54b6e8d7ffd4321005dbff1cb03198c78b`, `f32/`. The loader verifies the graph schema, complete byte count and SHA-256. Set `weightsUrl` to serve that package from your own origin. `loadPackage` can supply an alternative loader returning the same `{graph, weights}` contract. `onProgress` reports loading and loaded package identity. Device/session/foreground identity must agree when borrowed; default WebGPU device limits suffice for this fixed network. In a browser the 176 MB of weights are kept in the Cache API and checked on every read, so they download once; `clearU2NetWeights()` removes them.

`removeForeground` preserves the producer's `segmentSize` option (default 32 dispatches). It offers the renderer a boundary before each segment, with one segment in flight, and services CPU preparation in foreground windows. `onPhase` receives each CPU phase and may return a promise. `cooperative: false` uses the direct producer path; pause and between-segment cancellation require cooperative execution. No fixed display cadence is promised.

The numerical route remains rembg 2.0.76 U2Net: source max-1024 Lanczos resize, 320×320 inference, min/max normalization, Lanczos mask resize, and naive cutout compositing. Already-transparent images belong in the downstream alpha-preparation path. EXIF orientation is not applied; supply orientation-1 decoded pixels. Model weights are Apache-2.0 and rembg is MIT; their licenses and source details accompany the [pinned weight package](https://huggingface.co/BasinShapers/u2net-webgpu/tree/f4f82a54b6e8d7ffd4321005dbff1cb03198c78b).

The lower-level `loadU2NetPackage`, `createU2NetRunner` and `removeForegroundU2Net` exports remain available. `app.model` exposes its loaded runner for advanced use; use it only when the application is idle, and let the application own disposal. Creating your own low-level runner leaves its admission, cancellation and disposal with you.
