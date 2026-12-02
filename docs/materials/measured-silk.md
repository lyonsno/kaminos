# Measured two-color silk comparison

The Workbench `measured-silk` experiment evaluates RGL's spatially averaged
`aniso_sari_silk_2color` measurement on a folded sheet or sphere. Its source is
an angular BRDF, with no spatial weave, displacement, parallax or mip pyramid.
The measured view is the teacher. To compare a fit, pass an optional
`checkpoint: {url, sha256}` for a Kaminos neural-appearance bundle trained on
that same measurement and choose `mode: "learned"`. A single spatial latent
describes the uniform specimen. Both centered views share the carrier,
tangent frame, lighting, per-vertex room evaluation on the sphere and display
transfer. Changing the comparison preserves the camera and weave orientation.

Pass `experiment_inputs` with `source: {url, sha256}`. The observed RGB tensor's
SHA-256 is `9340fa1d6dcd2fa281b62f4882f739634c50c097a27ba6eef4332e051301b192`.
The original download is recorded in the [RGL database](https://rgl.epfl.ch/materials).
The database distributes measurements under CC0; the evaluator port retains
Dupuy/Jakob's BSD-3-Clause notice in `LICENSES/rgl-brdf-loader.txt`.

`rgl-measured.mjs` parses the original tensor and builds the authors' trapezoidal
VNDF CDFs. `rgl-measured-wgsl.mjs` evaluates that adaptive parameterization at
runtime; it does not bake a coarse angular lookup. In the authors' Mitsuba
convention, call `eval(view, light)`; the returned response already includes
the light cosine. RGB is linear in sRGB primaries, with negative channels clipped
as in the original loader. The native oracle is
`rgl-epfl/brdf-loader@c9ea6f9f8a5fae7135cd359d29c50302a8a3b9ab`.

Compare the measured response to Three's actual `MeshPhysicalNodeMaterial` with
anisotropic GGX, colored sheen, colored specular and optional clearcoat. Controls
are an adjustable initial baseline, not a certified optimum. A mismatch with
that initial baseline does not establish that conventional PBR cannot fit it.
Both materials take their illumination from the selected fixture. The default
is one adjustable white directional light. The fitted-room option uses 24
weighted world-space directions to approximate the room reconstructed from
RGL's Spectralon and glossy-paint images. The reduction was fitted on silk
and low-order lighting moments. The room is an approximation of incident
lighting with no scene interreflection. It uses the linear-to-sRGB display
of the CPU reference. Scene display settings resume when leaving the room.

For the gallery camera, set `carrier: "sphere"`, `lighting: "room"`,
`spherePole: "gallery"`, and `angle: -90`. Aim at the carrier center from
+Z at 4.06 sphere radii. The tilt was fitted to the visible fan in the gallery
image. The sphere recomputes the room-lit measured response at mesh vertices
as the camera moves and interpolates it over each face. The folded sheet
evaluates the measured response per fragment.
The experiment temporarily selects standalone GTAO and disables scene
reflections/studio lights, restoring the borrowed settings on disposal. Source
and conventional centered modes use the same camera and carrier position; the
split mode is convenient for discovery but has different view vectors at left
and right. Use the centered toggle for the final visual comparison.

Operations: `setSettings(patch)`, `setView(view)`, `read()`. Settings include
`mode`, `carrier`, `lighting`, `spherePole`, `angle`, `lightAzimuth`, `lightPolar`, `playing` and `pbr`.
The white-light sweep uses the shared frame subscription; when paused, it does
no source evaluation, readback or sampling on the CPU. The GPU evaluates the measured reference live in both lighting modes.

Tests:

```sh
npm test -- --only tests/rgl-measured.mjs,tests/measured-silk-controls.mjs,tests/measured-silk-lifetime.mjs,tests/measured-bsdf-read.py
RGL_SILK_SOURCE=/absolute/path/to/aniso_sari_silk_2color.bsdf node --test tests/rgl-measured-native.mjs
RGL_SHADER_ROUTE=compiler-only node --test tests/rgl-measured-native.mjs
```

The last command validates WGSL and the compute pipeline only. Native execution
is required for a GPU numeric claim; the browser consumer is required for a
rendered-material claim. The committed author-oracle probes retain exact values
and source identity. Set `RGL_SILK_SOURCE` on a machine without the locally retained
measurement. At the exact azimuth branch cut, a one-ULP difference in `atan2`
between libm/JavaScript can choose the opposite measured seam endpoint. Those
singular probes require finite outputs; adjacent off-axis probes retain strict
numerical comparisons. The reference itself need not be seamless there.
