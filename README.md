# Kaminos

Kaminos is an open-source WebGPU workbench for testing a few engineering bets about generative 3D, live simulation, and local inference on a single GPU. Pieces that hold up get pulled out into standalone packages ([`@kaminos/webgpu-inference-kit`](webgpu-inference-kit/README.md), [`@kaminos/shader-herder`](docs/testing.md#native-shader-tests)). The rest stays here where it has to survive inside a live scene.

[Combustion studies](https://lyonsno.github.io/kaminos/) · [Browser model demos](https://lyonsno.github.io/kaminos/inference-kit/) · [Generated part fitting](docs/generated-part-authoring.md) · [Native shader tests](docs/testing.md#native-shader-tests)

[![Golden flames pour out of an open refractory kiln door onto dark concentric floor rings in the Kaminos browser workbench.](docs/readme-assets/hero-kiln.jpg)](https://lyonsno.github.io/kaminos/)

*A live WebGPU combustion study in the Kaminos workbench. [Watch the captured browser combustion films](https://lyonsno.github.io/kaminos/).*

## Local inference can share a GPU with a live simulation

Narrow a burner while it is lit, and the tighter flame forms at the base while the plume from the wider burner is still rising above it. Pausing the simulation for a model call breaks that continuity, and resetting on edit throws it away.

In a measured Chrome run on an M4 Max, SHARP reconstructed 1,179,648 Gaussian splats in 185.3 seconds while the fire volume simulated on every frame of the same WebGPU device (21,818 foreground frames, 9.3 ms p95, 10.0 ms p99). In a separate shared-device run, Stable Fast 3D built a textured GLB in 41.9 seconds across 3,644 host frames (9.7 ms p99) with output byte-identical to a monolithic run.

The cooperative scheduler and model lifecycle behind those runs live in [`@kaminos/webgpu-inference-kit`](webgpu-inference-kit/README.md), which works with your own renderer without Kaminos. It powers WebGPU browser ports including FLUX.2 Klein, SAM 3, TRELLIS 2, UniMate, SuperMat, MoGe, SF3D, and SHARP. You can also try [Material Photograph](https://lyonsno.github.io/kaminos/inference-kit/material-photo/) in the browser, where MoGe depth and SuperMat PBR inference run together beside the raw photograph used as flat albedo.

```js
import { createKleinApp } from '@kaminos/flux2-klein';

const klein = await createKleinApp();
try {
  const image = await klein.generate({
    prompt: 'a cast-iron burner nozzle on a workshop bench',
    seed: 7, width: 512, height: 512,
  });
  // image.rgba, image.width, and image.height are ready for a canvas or WebGPU texture
} finally {
  await klein.destroy();
}
```

## Rough geometry can steer generation across whole art styles

Prompting a 3D model from text alone rarely puts ports, slots, or clearances where a real scene needs them. Conditioning image generation on minimal CAD blockouts lets a few authored features survive a complete change of visual world.

![A 3 by 5 grid showing three simple CAD burner blockouts on the left and generated Steel and ceramic, Gothic iron, Arcane gold, and Painted toy variants on the right, each preserving the 12 crown ports, top slot, or 35 degree bore.](docs/readme-assets/conditioning-3x5.jpg)

*Three functional CAD blockouts (12-port crown ring, continuous top slot, 35 degree lance nozzle) steered into four distinct art styles while keeping the openings and mounting footprint intact.*

Even sparser guides work when only the openings matter. Two gray rings with a blurred bridge fix the intake and exhaust mouths while leaving the exterior housing free to vary from cast-iron gargoyles to white enamel.

![Four columns pairing minimal gray ring guides on top with generated basalt nozzles, a cast-iron gargoyle nozzle, and a white enamel housing below.](docs/readme-assets/rings-to-housings.jpg)

*Minimal ring guides fixing intake and exhaust openings while the model invents the surrounding housing.*

## Offline integrals train live materials, and simulation drives them

Some surface behavior is too expensive to path-trace on every interactive frame, like dense micro-geometry, multi-bounce scattering, or weathered coatings. Kaminos runs offline path-traced teachers over explicit geometry, fits compact neural appearance networks ([`docs/neumip.md`](docs/neumip.md)), and evaluates them live in WebGPU under ordinary point, spot, and directional scene lights on curved carriers.

The loop also runs in the opposite direction. Coarse live simulations of fire, smoke, granular soil, and water can drive cheap learned surfaces and optical carriers ([`docs/reactive-lagrangian-optical-integrator.md`](docs/reactive-lagrangian-optical-integrator.md)), while surface-splat assets ([`docs/surface-splat-assets.md`](docs/surface-splat-assets.md)) split dense optical rendering from simpler triangle proxies that handle physics, shadows, and editing. Keeping offline teachers, neural shaders, procedural GPU controls, and live solvers in one workbench makes it possible to measure where one representation can feed the next.

![Four panels showing a 720-blade path-traced grass ribbon teacher patch on the left, followed by three dark-lit views of a live WebGPU NeuMIP grass shader evaluated on a sphere under two light angles and wrapped onto a folded surface.](docs/readme-assets/neural-grass-strip.jpg)

*Left: a 720-blade path-traced grass teacher patch in the workbench. Right: an early WebGPU NeuMIP shader trained from the grass-ribbon teacher, evaluated on a curved sphere under shifting directional light and wrapped onto a folded carrier.*

## Generated geometry can go back into working mechanisms

Start with a hinge, specify the pin, the bore, and the rotation axis, and let a 3D model invent the metalwork. A generated bore can match the target average radius and still come out oval. Keeping the authored feature identities lets you rectify the bore and pin profile back onto the joint axis without sanding the generated detail off the rest of the part.

![Side-by-side workbench frames of a generated metal hinge swinging from minus 25 degrees to plus 70 degrees beside its white analytical CAD twin.](docs/readme-assets/hinge-pair.jpg)

*A rectified generated metal hinge swinging from -25 to +70 degrees beside its analytical twin. See [generated-part-authoring.md](docs/generated-part-authoring.md) for the registration, profile-rectification, and export stages.*

## Authored skeletons can steer and animate generated creatures

The same structure-first rule applies to creatures. Start from an authored rest skeleton or smooth body envelope ([`docs/skeleton-proportion-atlas.md`](docs/skeleton-proportion-atlas.md)), condition image generation on that layout, reconstruct the 3D cast, and fit the skeleton back into the returned anatomy before animating it. When the rig misses the generated limbs, skinning tears mid-stride. Fitting the rest joints to the cast keeps articulation coherent without regenerating the body.

![Four panels tracking one quadruped through the Kaminos creature pipeline: wireframe skeleton guide, conditioned creature image, blue original rig versus red fitted rig inside the reconstructed 3D cast, and live WebGPU UniMate running motion.](docs/readme-assets/creature-pipeline-strip.jpg)

*One quadruped carried from an authored skeleton guide to a conditioned image, a 3D cast with fitted rest joints, and live WebGPU UniMate motion.*

Motion generation runs locally in the browser through Kaminos's WebGPU port of [UniMate](https://lyonsno.github.io/kaminos/inference-kit/unimate/) ([`models/unimate/README.md`](models/unimate/README.md)), which animates eight built-in skeletons or your own dropped rigged `.glb` in about 10 to 30 seconds on an M4 Max while the scene keeps rendering near 60 fps. Inside the workbench, those rigged bodies share the live scene with joint editing, terrain-relative motion, and responsive physical contact.

## Shaders are checked on real GPU hardware

WGSL tests in Kaminos do not regex shader source text or launch a full browser just to check math kernels. [`@kaminos/shader-herder`](docs/testing.md#native-shader-tests) extracts production WGSL functions directly from the renderer and executes them in-process on Dawn against Metal hardware, checking numerical outputs against controlled fields and deliberate valid-WGSL faults.

Each run logs whether it got real hardware execution or fell back to compiler-only validation, and `SHADER_HERDER_STRICT_METAL=1` requires hardware execution. See [Testing WGSL behavior](docs/wgsl-testing/README.md) for examples.

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/volume-flow-reconstruction-native.mjs
```

## Across the workbench

![A 2 by 5 contact strip of Kaminos workbench studies showing a piston-linked iron kiln, reactive optical fire, MLS water colliding with live flame, NeuMIP rock on a generated kiln, a burning bear, live creature skeleton articulation, surfel grass terraces, Grand Staircase rock benches, articulated burner arms, and live WebGPU SSGI reflections.](docs/readme-assets/workbench-banner.jpg)

*Top row: piston-linked iron kiln, reactive optical fire, MLS water hitting live flame, NeuMIP rock on a generated kiln, and a burning bear. Bottom row: live creature skeleton articulation, surfel grass terraces, Grand Staircase live GPU geology, articulated burner arms, and live WebGPU SSGI reflections.*

All of these studies run in the same WebGPU scene and on the same device. Outputs from one experiment become inputs to another, so generated meshes take neural relief or live combustion, water jets collide with active fire, and procedural landscapes sit beside rigged creatures and reconstructed parts. Pieces that survive those handoffs graduate into standalone packages.

## Run locally

Serve the checkout and open it in a WebGPU-capable Chromium browser.

```sh
python3 serve.py 8095
```

Open `http://127.0.0.1:8095/` for the workbench, or `http://127.0.0.1:8095/?kaminos_volume_smoke=1&volume_scene=tall_plume` for the volume route. To use the inference runtime on its own, install `@kaminos/webgpu-inference-kit`. The strongest current routes are developed and measured on Apple Silicon.

| Area | Doc |
| --- | --- |
| Standalone WebGPU inference runtime and model catalog | [`webgpu-inference-kit/README.md`](webgpu-inference-kit/README.md) |
| Browser text-to-motion for arbitrary skeletons (UniMate) | [`models/unimate/README.md`](models/unimate/README.md) |
| Building an experiment in the shared scene | [`docs/workbench-common-main.md`](docs/workbench-common-main.md) |
| Spatial Asset Kiln workbench architecture | [`docs/spatial-asset-kiln.md`](docs/spatial-asset-kiln.md) |
| Generated part registration and rectification | [`docs/generated-part-authoring.md`](docs/generated-part-authoring.md) |
| Editable skeleton proportion reference atlas | [`docs/skeleton-proportion-atlas.md`](docs/skeleton-proportion-atlas.md) |
| Neural surface materials (NeuMIP) | [`docs/neumip.md`](docs/neumip.md) |
| Reactive Lagrangian optical integrator | [`docs/reactive-lagrangian-optical-integrator.md`](docs/reactive-lagrangian-optical-integrator.md) |
| Surface-splat assets and triangle proxies | [`docs/surface-splat-assets.md`](docs/surface-splat-assets.md) |
| MLS fluid simulation | [`docs/mls-finger-juice.md`](docs/mls-finger-juice.md) |
| Native WGSL hardware shader testing | [`docs/testing.md#native-shader-tests`](docs/testing.md#native-shader-tests) |
