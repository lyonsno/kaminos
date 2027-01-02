# Kaminos

Kaminos is an open-source WebGPU workbench for generative 3D, live physics, and local inference on a single GPU. Pieces that survive inside a live scene graduate into standalone packages ([`@kaminos/webgpu-inference-kit`](webgpu-inference-kit/README.md), [`@kaminos/shader-herder`](docs/testing.md#native-shader-tests)).

**Try live in browser:** [FLUX.2 Klein](https://lyonsno.github.io/kaminos/inference-kit/klein/) · [Image to 3D (TRELLIS.2)](https://lyonsno.github.io/kaminos/inference-kit/trellis2/) · [UniMate Motion](https://lyonsno.github.io/kaminos/inference-kit/unimate/) · [Relight a Photo](https://lyonsno.github.io/kaminos/inference-kit/material-photo/) · [Live Hand Mesh](https://lyonsno.github.io/kaminos/inference-kit/hand-mesh/) · [All browser demos](https://lyonsno.github.io/kaminos/inference-kit/)

[![Golden flames pour out of an open refractory kiln door onto dark concentric floor rings in the Kaminos browser workbench.](docs/readme-assets/hero-kiln.jpg)](https://lyonsno.github.io/kaminos/)

*A live WebGPU combustion study in Kaminos. [Watch the captured browser combustion films](https://lyonsno.github.io/kaminos/).*

## Local inference can share a GPU with a live simulation

Narrow a burner while it is lit and the tighter flame forms at the base while the wider plume is still rising above it—pausing simulation for a model call breaks that continuity. In measured Chrome runs on an M4 Max sharing one WebGPU device with live fire, SHARP reconstructed 1,179,648 Gaussian splats across 21,818 foreground frames (9.3 ms p95, 10.0 ms p99) and Stable Fast 3D built a textured GLB across 3,644 frames (9.7 ms p99), byte-identical to a monolithic run. That cooperative scheduler lives in [`@kaminos/webgpu-inference-kit`](webgpu-inference-kit/README.md) and powers Kaminos's standalone browser ports of FLUX.2 Klein, SAM 3, TRELLIS 2, UniMate, SuperMat, MoGe, SF3D, and SHARP.

## Coarse fluid grids can drive subgrid optical flame

Interactive Eulerian fire grids blur out fine detail quickly, and learned models have not held up for flame dynamics here. Instead, Kaminos pairs the coarse live fluid and combustion grid with a continuously refreshed reactive Lagrangian optical integrator ([`docs/reactive-lagrangian-optical-integrator.md`](docs/reactive-lagrangian-optical-integrator.md)): optical carriers seed from local observations, ride the coarse flow, and evolve between refreshes so fine soot curls survive without stepping the whole grid at high resolution.

![Side-by-side comparison inside the same live fire and smoke domain box: on the left, the Eulerian grid baseline blurs into diffuse haze and stippled glow; on the right, the reactive Lagrangian optical integrator preserves crisp billowing dark smoke curls, internal amber illumination, and a bright combustion core.](docs/readme-assets/flame-integrator-ab.jpg)

*Same live fluid domain: Eulerian grid baseline (left) versus the reactive Lagrangian optical integrator (right). Subgrid super-resolution applies to the optical representation riding the coarse velocity field.*

## Rough geometry can steer generation across whole art styles

Text prompting alone rarely puts ports, slots, or clearances where a real scene needs them. Conditioning generation on minimal CAD blockouts lets authored functional geometry survive a complete change of visual world.

![A 3 by 5 grid showing three simple CAD burner blockouts on the left and generated Steel and ceramic, Gothic iron, Arcane gold, and Painted toy variants on the right, each preserving the 12 crown ports, top slot, or 35 degree bore.](docs/readme-assets/conditioning-3x5.jpg)

*Three minimal CAD blockouts (12-port crown ring, continuous top slot, 35 degree lance nozzle) steered into four art styles while keeping openings and mounting footprints intact.*

## Offline path-traced teachers can train live WebGPU materials

Multi-bounce micro-geometry and peeling weathered coatings are too expensive to path-trace interactively. Kaminos runs offline path-traced teachers over explicit geometry and fits compact neural appearance networks ([`docs/neumip.md`](docs/neumip.md)) that run live in WebGPU under moving scene lights. For peeling turquoise enamel over rusted oxide, each flake keeps its own tracked surface coordinates on the posed mesh while the trained coating replaces the four-bounce path-traced integral across light angles, peel loads, and sliding oxide coordinates.

![A 2 by 2 comparison of turquoise enamel flakes curling off rusted oxide steel: four-bounce path-traced teacher on the left versus the live trained WebGPU coating on the right, shown at minus 60 degrees with full peel load on the top row and plus 60 degrees grazing angle with interpolated 0.785 peel load on the bottom row.](docs/readme-assets/peeling-enamel-2x2.jpg)

*Four-bounce path-traced teacher (left) versus live trained WebGPU coating with tracked per-flake coordinates (right), at `-60°` / peel `1.0` (top) and `+60°` grazing light / interpolated peel `0.785` (bottom).*

## Generated geometry can go back into working mechanisms

Specify a hinge's pin, bore, and rotation axis, then let a 3D model invent the metalwork. Keeping the authored feature identities lets you rectify an oval generated bore back onto the joint axis without sanding generated detail off the rest of the part ([`docs/generated-part-authoring.md`](docs/generated-part-authoring.md)).

![Side-by-side workbench frames of a generated metal hinge swinging from minus 25 degrees to plus 70 degrees beside its white analytical CAD twin.](docs/readme-assets/hinge-pair.jpg)

*A rectified generated metal hinge swinging from -25 to +70 degrees beside its analytical twin.*

## Authored skeletons can steer and animate generated creatures

Start from an authored rest skeleton ([`docs/skeleton-proportion-atlas.md`](docs/skeleton-proportion-atlas.md)), condition image generation on that layout, reconstruct the 3D cast, and refit the rest joints back into the returned anatomy before animating it. Motion runs locally in the browser through Kaminos's WebGPU port of [UniMate](https://lyonsno.github.io/kaminos/inference-kit/unimate/) ([`models/unimate/README.md`](models/unimate/README.md)), animating built-in skeletons or your own dropped rigged `.glb` in 10–30 seconds on an M4 Max while the scene stays near 60 fps.

![Four panels tracking one quadruped through the Kaminos creature pipeline: wireframe skeleton guide, conditioned creature image, blue original rig versus red fitted rig inside the reconstructed 3D cast, and live WebGPU UniMate running motion.](docs/readme-assets/creature-pipeline-strip.jpg)

*One quadruped carried from an authored skeleton guide to a conditioned image, a 3D cast with fitted rest joints, and live WebGPU UniMate motion.*

## Shaders are checked on real GPU hardware

[`@kaminos/shader-herder`](docs/testing.md#native-shader-tests) extracts production WGSL functions directly from the renderer and executes them in-process on Dawn against Metal hardware—no regexing shader source text or booting a full browser just to test math kernels ([examples](docs/wgsl-testing/README.md)).

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/volume-flow-reconstruction-native.mjs
```

## Across the workbench

![A 2 by 5 contact strip of Kaminos workbench studies showing MLS water colliding with live flame, live adaptive Grist granular soil, an 18-sample path-traced Grist whole-tray integral, Flumpf ash settling on Gothic kilns, phase-field MPM cooling-front thermal cracks, NeuMIP rock on a generated kiln, a burning bear, live creature skeleton articulation, Grand Staircase rock benches, and live WebGPU SSGI reflections.](docs/readme-assets/workbench-banner.jpg)

*Top: MLS water hitting live flame, live adaptive Grist granular soil, an 18-sample path-traced Grist whole-tray integral, Flumpf ash settling on Gothic kilns, and phase-field MPM cooling-front thermal cracks. Bottom: NeuMIP rock on a generated kiln, a burning bear, live creature skeleton articulation, Grand Staircase live GPU geology, and live WebGPU SSGI reflections.*

All of these studies share one WebGPU workbench and scene architecture—combining generated meshes, neural relief, live combustion, fluid jets, surface-splat assets ([`docs/surface-splat-assets.md`](docs/surface-splat-assets.md)), granular soil, and rigged creatures.

## Run locally

```sh
python3 serve.py 8095
```

Open `http://127.0.0.1:8095/` in a WebGPU-capable Chromium browser (or `?kaminos_volume_smoke=1&volume_scene=tall_plume` for the volume route; strongest routes are measured on Apple Silicon).

| Area | Doc |
| --- | --- |
| Standalone WebGPU inference runtime and model catalog | [`webgpu-inference-kit/README.md`](webgpu-inference-kit/README.md) |
| Image to textured 3D model in the browser (TRELLIS.2) | [`models/trellis2/README.md`](models/trellis2/README.md) |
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
