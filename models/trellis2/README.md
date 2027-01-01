# TRELLIS 2 for WebGPU

Turn an image into a textured 3D mesh with [TRELLIS 2](https://github.com/microsoft/TRELLIS.2)
running in the browser. This port runs the image encoder, shape generation and
material generation on WebGPU, using the [Kaminos inference kit](../../webgpu-inference-kit/README.md).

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
- **A run takes about half an hour** on an M4 Max (27 and 35 minutes in two runs, with other apps open). You can pause or stop it.
- **You need** desktop Chrome or Edge and a GPU with `shader-f16`. It is developed on
  high-memory Apple Silicon Macs; a 512 run there peaked at about 19 GB of memory across the
  browser's processes. Other GPUs are untested, so
  [tell us](https://github.com/lyonsno/kaminos/issues) how yours does.

## Use it in your app

```js
import { createTrellisApp } from './models/trellis2/trellis-app.js';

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
background, generates, and finishes the mesh and textures. The code is plain browser
modules: serve a Kaminos checkout over HTTPS or localhost and import the file. There
is no npm package yet.

| To | Use |
| --- | --- |
| Download before the first image | `await trellis.load({ onProgress })` |
| Ask whether the weights are stored | `await trellis.weightStatus()` |
| Delete them | `await trellis.clearWeights()` |
| Pause, resume or stop | `trellis.pause()`, `trellis.resume()`, `trellis.stop()`, or pass `signal` |
| Choose mesh and texture size | `generate({ image, targetFaces: 100000, textureSize: 2048 })` |
| Show the rough shape early | `generate({ image, onPreview })` |
| Share your renderer's GPU device | `createTrellisApp({ session, foreground })` |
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
