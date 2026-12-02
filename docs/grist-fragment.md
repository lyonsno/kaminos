# Imported arm fragment in yielding material

Open `/?workspace=workbench&experiment=grist-fragment`. Play advances the
resident simulation. Press directly on the silver fragment in the viewport,
drag down or sideways, and release the pointer to let it go. The fragment
starts suspended so it is available to grab after pressing Play. The surface
hit uses the rendered triangles and current GPU pose. The material point
follows the pointer in a plane through the hit, so you can grab the fragment
again after it moves or rotates.
The bench defaults to four by four connected material patches and 16,384
matrix samples. The material spans the tray in both horizontal directions.
The left edge is held and the patch seams can weaken. Connection edits apply live and do not
heal existing damage. Start again reconstructs the initial specimen.

This experiment imports actual arm cell 19 from the retained whole-arm
preparation at ea1c8304a. It preserves the fragment's complete 80-vertex,
156-face convex hull and original clipped surface. The default scales the
fragment to 7 mm maximum extent and assigns density 6500 kg/m³. Mass comes
from its closed hull volume; its rotational response uses bounding-box
principal inertia, as the coarse arm representation did. The new specimen
advances this single fragment in Grist's rigid-body state, alongside its
material, rather than running the whole-arm AVBD engine. It exercises the
geometry/contact/material composition; it does not establish a two-solver
adapter or change the accepted whole-arm simulation.

A conservative bound rejects distant triangles before a GPU workgroup clips each remaining material boundary triangle against the
fragment's actual convex half-spaces. Its contact patch supplies barycentric
weights and reciprocal position/angular corrections. Material samples follow
the support through the existing reciprocal tethers. The fragment does not
also collide with those samples as if they were a second matrix. This first
join addresses the coarse support boundary; direct fragment contact with the
separate hard grit is not implemented. Floor contact
uses the same full convex shape. Normal interaction and rendering use resident
GPU buffers; `snapshot` explicitly reads them for diagnosis.

The viewport calls `grab(ray)`, `drag(ray)`, and `release()`. A ray carries
the origin, direction, view normal, and nearest external occluder in scene
coordinates. Exact scripted driving remains available through
`grip([dx,dy,dz])` and `hold(boolean)`. The remaining operations are
`pause(boolean)`, `connection(fraction)`, `advance({steps})`, `snapshot()`,
and `frame()`. Inputs retain starting `fragment`, `fragmentExtent`, `density`,
`slabSize`, `samplesPerRegion` and `paused`. Use `slabSize:null` for the
original two-patch specimen. These inputs do not restore evolved material.

The underlying yielding patches retain their fixed tetrahedral topology and
plastic shape metrics. This first contact law is positional and frictional,
with finite-iteration corrections; it does not provide calibrated clay,
continuous collision detection, arbitrary concave contact, internal adaptive
tearing or a real-time clock. It advances two 1/480-second steps per accepted
display batch, while the complete material remains on the GPU.

Run CPU construction tests with `node --test tests/grist-fragment.mjs`.
`tests/grist-fragment-native.mjs` executes the production WGSL and checks
opposing translation, off-center angular reaction, shared-mass conservation
at atomic precision and separated no-attraction. Native hardware tests use
Greenroom on the shared machine. The Workbench press/release is the additional
consumer exercise; numerical contact tests alone do not establish visible
material quality or performance.
