# Kaminos

Kaminos is an open-source 3D workbench that runs in a browser tab. Image and 3D generators, fire, water and ash simulation, and learned materials all run locally, on the same GPU that draws the viewport.

You build at the level you think in (a blockout, a hinge axis, a skeleton) and a model supplies the detail. What comes back is held to what you built: ports stay where the blockout put them, a generated bore is pulled back onto its pin, and a generated creature gets its skeleton back and walks.

**Try live in browser:** [FLUX.2 Klein](https://lyonsno.github.io/kaminos/inference-kit/klein/) · [Image to 3D (TRELLIS.2)](https://lyonsno.github.io/kaminos/inference-kit/trellis2/) · [UniMate Motion](https://lyonsno.github.io/kaminos/inference-kit/unimate/) · [Relight a Photo](https://lyonsno.github.io/kaminos/inference-kit/material-photo/) · [Live Hand Mesh](https://lyonsno.github.io/kaminos/inference-kit/hand-mesh/) · [All browser demos](https://lyonsno.github.io/kaminos/inference-kit/)

![The Kaminos workbench with a generated iron hinge, its pin selected and outlined, standing beside a plain white CAD hinge of the same design. The outliner lists the reference parts and the corrected generated parts.](docs/readme-assets/workbench-hinge.jpg)

*A generated hinge beside its plain CAD twin. The pin, bore and rotation axis were authored first, and a 3D model invented the metalwork. The bore came back oval, so the authored features pull it onto the joint axis and leave the rest of the generated surface alone ([`docs/generated-part-authoring.md`](docs/generated-part-authoring.md)).*

## A blockout decides where the openings go

A text prompt rarely puts ports, slots or clearances where a working part needs them. Conditioning generation on a minimal CAD blockout carries that functional geometry through a complete change of style.

![Three plain CAD burner blockouts in the left column, each followed by four generated versions: steel and ceramic, Gothic iron, arcane gold, and painted toy.](docs/readme-assets/conditioning-3x5.jpg)

*Three blockouts (a 12-port crown ring, a continuous top slot, a 35 degree lance nozzle), each generated in four styles. The openings and mounting footprints stay where they were drawn.*

## Authored skeletons can steer and animate generated creatures

Draw a rest skeleton ([`docs/skeleton-proportion-atlas.md`](docs/skeleton-proportion-atlas.md)), condition image generation on it, reconstruct the creature in 3D, then refit the joints into the anatomy that came back. Motion runs in the browser through Kaminos's WebGPU port of [UniMate](https://lyonsno.github.io/kaminos/inference-kit/unimate/) ([`models/unimate/README.md`](models/unimate/README.md)), which animates the built-in skeletons or your own rigged `.glb` in 10–30 seconds on an M4 Max while the scene stays near 60 fps.

![Four panels following one quadruped: a wireframe skeleton, a generated creature image, a blue rig and a red rig overlaid inside the 3D model, and the model mid-stride.](docs/readme-assets/creature-pipeline-strip.jpg)

*One quadruped, left to right: the authored skeleton, the image generated from it, the authored rig (blue) against the refitted rig (red) inside the 3D cast, and UniMate motion running live.*

## A coarse fluid grid can drive a finer flame

Narrow a burner while it is lit and the tighter flame forms at the base while the wider plume is still rising above it. The fire is a live fluid and combustion grid, and a grid coarse enough to run interactively blurs fine detail. Learned models have not held up for flame dynamics here. So Kaminos keeps the coarse grid and draws from a second representation: optical carriers seeded from local observations ride the coarse flow and evolve between refreshes, which keeps thin soot curls without stepping the whole grid at high resolution ([`docs/reactive-lagrangian-optical-integrator.md`](docs/reactive-lagrangian-optical-integrator.md)).

![The same fire and smoke inside one wireframe domain box, drawn twice: a diffuse haze on the left, and crisp dark smoke curls around a bright core on the right.](docs/readme-assets/flame-integrator-ab.jpg)

*One live fluid domain drawn two ways: the grid alone (left) and through the optical integrator (right).*

![The Kaminos viewport with a tall flame, blue at its base and orange above, trailing dark smoke. In the outliner beside it the flame source is selected, above its position, rotation and scale.](docs/readme-assets/flame-source-workbench.jpg)

*A flame source selected in the workbench, drawn through the optical integrator. [Watch the captured browser combustion films](https://lyonsno.github.io/kaminos/).*

## Fire, water and ash run in one scene

A burner and a water source are ordinary scene objects: add one, select it, move it with the gizmo, and edit its flow in the inspector while it runs ([`docs/mls-finger-juice.md`](docs/mls-finger-juice.md)). Ash falls, settles on the meshes beneath it, and can be pressed and scraped.

![A jet of water from a nozzle strikes a burning ring burner set among dark hexagonal basalt columns, with the sea behind.](docs/readme-assets/basalt-sea-forge.jpg)

*A water jet striking a lit burner on a basalt shore. The jet and the flame are both simulating in the same scene.*

## A path tracer can teach a live material

Multi-bounce light in fine relief and peeling coatings is too expensive to path-trace interactively. Kaminos path-traces the explicit geometry offline and fits a compact neural material ([`docs/neumip.md`](docs/neumip.md)) that runs live in WebGPU under moving scene lights. In the enamel below, each flake keeps its own tracked surface coordinates while the trained coating stands in for the four-bounce result across light angles and peel loads.

![A 2 by 2 grid of turquoise enamel flakes curling off rusted steel. The left column is path-traced and the right column is the live material, and the two columns match.](docs/readme-assets/peeling-enamel-2x2.jpg)

*Four-bounce path-traced teacher (left) and the live trained coating (right), at `-60°` with peel `1.0` (top) and at `+60°` grazing light with an interpolated peel of `0.785` (bottom).*

## Models share the GPU with the scene

Generation does not pause the viewport. In one measured Chrome run on an M4 Max, SHARP generated 1,179,648 Gaussian splats in 185.3 seconds while a full fire volume kept simulating on every frame on the same GPU, across 21,818 foreground frames (9.3 ms p95, 10.0 ms p99). Stable Fast 3D built a textured GLB in 41.9 seconds while its host page kept rendering (3,644 frames, 9.7 ms p99), and the file was byte-identical to a run on its own.

The scheduler that lets the scene render between model operations ships as [`@kaminos/webgpu-inference-kit`](webgpu-inference-kit/README.md). It works without the editor, and it runs the browser ports of FLUX.2 Klein, SAM 3, TRELLIS.2, UniMate, SuperMat, MoGe, SF3D and SHARP.

## Shaders are tested on a real GPU

[`@kaminos/shader-herder`](docs/testing.md#native-shader-tests) extracts production WGSL functions from the renderer and runs them in-process on Dawn against Metal. Tests exercise the shader itself, with no pattern-matching on source text and no browser to boot for a math kernel ([examples](docs/wgsl-testing/README.md)).

```sh
SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/volume-flow-reconstruction-native.mjs
```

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
