# TRELLIS 2 for WebGPU

Turn an image into a textured 3D mesh with [TRELLIS 2](https://github.com/microsoft/TRELLIS.2)
running in the browser. This port runs the image encoder, shape generation and
material generation on WebGPU, using the [Kaminos inference kit](../../webgpu-inference-kit/README.md).

**[Try it in your browser](https://lyonsno.github.io/kaminos/inference-kit/trellis2/)**: drop in a picture, download a GLB. Nothing to install.

[![A photograph of a brass diving helmet beside the textured 3D model TRELLIS 2 made from it in the browser, turning](assets/example-turntable.webp)](https://lyonsno.github.io/kaminos/inference-kit/trellis2/)

*One photograph in, one textured model out, made by the page above.*

The output is a **GLB**: a single 3D file containing the mesh and its textures,
which you can open in Kaminos, Blender or another glTF-compatible application.
Materials include color, roughness and metallic textures.

![A red textured sneaker generated with the WebGPU port, shown in a three-quarter view in Kaminos](assets/sneaker.png)

*A 512-resolution generated sneaker, displayed in Kaminos.*

## What it does

- **512-resolution previews** for exploring an image, and **1024-resolution
  generation** that refines a coarse shape into a more detailed one.
- **Automatic image preparation:** remove the background, crop the foreground
  and prepare the pixels before generation. Images with transparency use their
  existing foreground mask.
- **Mesh finishing:** clean up and simplify the generated surface, unwrap its
  texture coordinates, and bake 1K material textures.
- **Generation alongside rendering:** a host application can share its GPU
  device with the model and render between model operations.
- **Stage-by-stage loading:** load and release each model's weights as the
  pipeline progresses instead of keeping all models in GPU memory together.

Everything runs in the browser, from the picture to the finished mesh.

## Try it

**[Open the page](https://lyonsno.github.io/kaminos/inference-kit/trellis2/)**, drop in
a picture of one object, and download the GLB. There is nothing to install and no
account to make. Your picture stays on your computer.

- **The first run downloads 11 GB** and keeps it in your browser. Later runs start at once.
- **A run takes 20 to 35 minutes** on an M4 Max (21, 27 and 35 minutes in three runs of the helmet sample). You can pause or stop it.
- **You need** desktop Chrome or Edge and a GPU with `shader-f16`. It is developed on
  high-memory Apple Silicon Macs; the helmet sample peaked at about 10 GB across the browser's
  processes. Other GPUs are untested, so
  [tell us](https://github.com/lyonsno/kaminos/issues) how yours does.

## Use it in your app

```js
import { createTrellisApp } from 'https://lyonsno.github.io/kaminos/models/trellis2/trellis-app.js';

const trellis = await createTrellisApp();
const { glb } = await trellis.generate({
  image: file,                      // a File or Blob: PNG, JPEG, WebP or AVIF
  onPhase: event => {
    if (event.phase === 'weight-download') console.log(event.doneBytes, 'of', event.totalBytes);
    else console.log(event.phase);
  },
});
// glb is an ArrayBuffer. Keep the app for more images, then release it:
await trellis.destroy();
```

That one call downloads the weights if the browser does not have them, removes the
background, generates, and finishes the mesh and textures.

The import above needs nothing installed or built, in a page served over HTTPS or
localhost. It follows Kaminos `main`. To pin a version, import the same file from
jsDelivr at a commit,
`https://cdn.jsdelivr.net/gh/lyonsno/kaminos@<commit>/models/trellis2/trellis-app.js`,
or serve a Kaminos checkout and import `./models/trellis2/trellis-app.js`; the code is
plain browser modules. There is no npm package yet.

Two kinds of page need more:

- **A Content-Security-Policy** must allow the host you import from and
  `'wasm-unsafe-eval'` in `script-src`,
  that host, `huggingface.co` and the `hf.co` hosts it redirects downloads to in
  `connect-src`, and `blob:` in `worker-src`. A browser
  starts workers only from the page's own origin, so when the code comes from another
  site the app starts each worker from a small same-origin module.
- **A cross-origin-isolated page** (`Cross-Origin-Embedder-Policy: require-corp`) cannot
  import from GitHub Pages, which does not send the header such pages require. jsDelivr
  sends it.

| To | Use |
| --- | --- |
| Download before the first image | `await trellis.load(onProgress)`, or `load({ signal, onProgress })` to be able to stop waiting |
| Ask whether the weights are stored | `await trellis.weightStatus()` |
| Delete them | `await trellis.clearWeights()` |
| Pause, resume or stop | `trellis.pause()`, `trellis.resume()`, `trellis.stop()`, or pass `signal` |
| Choose mesh and texture size | `generate({ image, targetFaces: 100000, textureSize: 2048 })` |
| Show the rough shape early | `generate({ image, onPreview })` |
| Share your renderer's GPU device | `createTrellisApp({ session, foreground })` |
| Stop a run when a device you lend reports a GPU error | `createTrellisApp({ session, foreground, stopOnGpuError: true })`; on its own device the app always does |
| Serve the weights yourself | copy [the package](https://huggingface.co/BasinShapers/trellis2-webgpu), then `createTrellisApp({ weights: { ...TRELLIS_HOSTED_WEIGHTS, baseUrl } })`; both come from `trellis-app.js` |

The [page's own source](trellis-demo.js) is a complete example.

## Use it in Kaminos

Run `python3 serve.py 8095`, open Generate and choose TRELLIS 2. Without a local
checkpoint package, Kaminos downloads the same published weights on the first run.

Preparing your own checkpoints, the 1024 profile, and lower-level access are in the
[developer guide](developer-guide.md).

## Choosing an input and output size

Use a clear view of one object, with its whole outline visible. Background
preparation happens before the model sees the image; mesh cleanup is for the
generated surface, not for removing a photographed background.

The published weights are the 512 profile with eight sampling steps. The 1024 profile adds a
second shape-generation pass for more detail, takes longer, and needs
[your own checkpoint package](developer-guide.md). The ordinary Generate route targets 200,000 faces. Retained-output developer
finishing tools can choose another target without rerunning the model.
These profile sizes describe the model's 3D grid, not the texture dimensions;
the ordinary route bakes 1K textures.

This version uses a float32 weight interface with lossless BF16/F16 storage
where applicable, and is developed on high-memory Apple
Silicon Macs. Support for 16–18 GB machines is being worked on. See the
[developer guide](developer-guide.md#memory-and-performance) for current memory
measurements and performance considerations.

## Related projects

- [Microsoft TRELLIS 2](https://github.com/microsoft/TRELLIS.2) — the original model.
- [Meta DINOv3](https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m) — the image encoder.
- [TRELLIS2MLX](https://github.com/lyonsno/trellis2mlx) — the Apple Silicon MLX port supplying setup tables and numerical-reference tools.
