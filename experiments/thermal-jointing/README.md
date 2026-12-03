# Cooling stone: experimental thermal phase-field MPM

Open the Workbench experiment with
?workspace=workbench&experiment=thermal-jointing. A hot, already solid block
cools from its exposed upper boundary. Persistent material points carry position,
velocity, deformation, temperature, intact fraction and maximum tensile-energy
history. GPU kernels perform initialization, neighbor search, transfer,
mechanics, heat evolution and phase solving. The shared scene renders the same
GPU state as deforming cells. JavaScript supplies orchestration and controls.

The purpose is to inspect cooling-driven contraction and fracture, eventually
supplying detailed offline material sources. No polygon columns or transverse
joints are prescribed. Displayed cells are a diagnostic material representation,
not a reconstructed smooth stone surface.

## Numerical construction and limits

The elastic law uses a Borden neo-Hookean split, retaining compressive resistance
as tensile/shear stiffness degrades. Temperature changes the stress-free stretch.
Temperature 1 is the initial hot solid and 0 the selected cold endpoint; the
contraction parameter is total fractional contraction, without basalt calibration.
Stress transferred to the grid is Kirchhoff stress, weighted by reference volume.

Quadratic APIC transfer uses two motion fields selected by particle damage
gradients. Fields combine where the separability criterion fails and otherwise
exchange unilateral contact/friction impulses. The prepared damaged-band fixture
tests this behavior; it is disabled in the cooling experiment. This does not
establish arbitrary junctions or subcell opening at every fracture orientation.

A matrix-free, lumped-mass preconditioned conjugate-gradient solve updates the
phase field. Its configurable iteration count is an approximation. A positive
damage onset subtracts a local threshold, multiplied by material strength,
from the peak energy that drives the phase solve. The peak energy itself
remains available. This is an experimental thresholded driving law. The phase
solve can still spread damage from neighboring points. Irreversible particle
history and intact fraction survive transfer.

Width and thickness set the starting block or slab dimensions at a fixed
spacing of half a mechanical cell. Box walls remove outward grid velocity at
the original six faces. Grid padding adds storage beyond those faces at the
same coordinates and resolution. Disable Box walls to let material move into
the padded region. An open run still needs a full transfer stencil inside the
allocated grid. Base support can pin the lower grid layers, stop downward
motion with a sliding floor, or leave the base free. Floor friction applies
only when the floor stops inward motion. It defaults to zero. Initial lean
rotates material positions and their initial deformation together. The lower
edge starts at the same floor elevation, and gravity continues along the
simulation's vertical axis. Changing the initial lean restarts the material.
If the tilted particle centers would lose transfer support at startup, increase
Grid padding or reduce Initial lean.
The scene gizmo still transforms the presentation root.

Wall and floor stop counts sum the velocity components stopped since reset.
Split grid nodes counts the nodes carrying two motion fields on the latest step.

Heat evolves directly on the persistent reference material lattice, with six
neighbors at spacing0.5 and an exposed upper-layer cooling condition. The
optional surface cooling variation changes the heat transfer coefficient on
that same top layer, in reference coordinates. An amplitude of zero applies
uniform cooling. The explicit stability check uses
`dt*(24*diffusivity+cooling*(1+coolingVariation))<=0.8`. Ambient is
a boundary input; existing material may remain colder after ambient is raised.
The admissible normalized material temperature interval remains[0,1]. Equal-mass
interior exchanges are symmetric; the thermal state avoids interpolation
through the mechanical grid. The previous FLIP transfer produced ringing even
after bounding its overshoot and is removed from this route. Reference thermal
connections currently survive mechanical separation: heat isolation across new
cracks, changing free surfaces and thermal contact remain unimplemented.
This source does not yet establish heat transport for detached fragments.

Strength-variation edits update the stored material field in reference
coordinates while preserving deformation and damage history. Prestrain,
initial lean, prepared-split and split-velocity are initialization options. Live
edits through the solver reject changes to these options. Reset can apply them
when they fit the existing allocation.

Fixed-point integer atomics accumulate mechanical transfer terms. Phase coefficients and matrix products use floating-point compare/exchange accumulation because finite tensile-history coefficients can exceed the fixed-point range. Fault
counters reject nonfinite/out-of-range individual contributions, invalid
deformation and escaped grid support. A failed step may partially update
particles and must not be interpreted as completed state; reset restarts the
initial material. Both individual contributions and signed aggregate integer overflow are
checked; a fault pauses acceptance instead of silently wrapping the sum. Completed and submitted step counts are
separate. Material time advances by explicit dt, not the wall clock.

Live and exact offline advancement use the same solver. A single batch runs at
a time; presentation frames do not create a catch-up backlog. Inputs retain the
starting recipe. Snapshot export pauses playback and retains evolved particle state and effective
configuration; snapshot restoration, adaptive refinement, debris ownership
transfer and coupling to Grist/waves are subsequent work.

## Sources and checks

The material law and phase formulation follow
[CD-MPM](https://github.com/penn-graphics-research/ziran2019/tree/35742ac3ab1ae42cf2bbe8761fd7c8e630a638c4),
particularly NeoHookeanBorden.cpp and PhaseField.h. The damage-gradient
partition/contact follows
[TwoFieldMPM](https://github.com/penn-graphics-research/TwoFieldMPM/tree/79e4a15c3a3bcc2e30a0de2590c70c03a7e5c67c).
Both MIT licenses are retained adjacent to the port.

Run npm test -- --only tests/thermal-jointing-native.mjs,tests/thermal-mpm-native.mjs.
Native tests execute production WGSL on Apple hardware. Explicit Dawn null is
compiler/pipeline validation only. On this machine, direct launch can lack Metal
compiler XPC access; the managed host worker executes the native route.

Tests distinguish hot equilibrium, cooling gradients, persistent mass,
irreversible constitutive history and prepared-band independent motion. None of
these alone establishes emergent columnar fracture, geological fidelity or a
performance result. The first longer cooling probe showed widespread damage
without split motion nodes; inspect the actual scene before interpreting it.

## Matched-front loading from Cooling Section

A Workbench link prepared in Cooling Section opens a fresh 3D solve with settings
derived from the source recipe. Heat is prescribed on the reference material
lattice using the source front speed and thickness. The volume still runs the
MPM mechanics, phase-field damage and contact passes. At each step the thermal
driver evaluates the profile at particle-center depth from the original top.
The diffusion controls are inactive under this driver. Standard thermal-jointing
links use surface cooling and diffusion by default.

The transferred reference time is available as a playback checkpoint. Current
settings can be edited in the 3D bench and the link preserves the source recipe
and any target overrides. See the Cooling Section README for the transfer
assumptions and the comparison it supports.

## Plane-strain section and matched slab

Start the Workbench with `material.planeStrain: true` and
`material.transversePoints: 1` in the experiment inputs. The section uses one
grid layer and a 3×3 transfer stencil, with the transverse weights integrated
out. **Open matched slab** carries the starting recipe and current material
time into a fresh run with six particle layers and a full 3×3×3 transfer
stencil on a periodic transverse grid. **Run to matched time** advances the
fresh specimen to the paired checkpoint. Material edits restart a plane-strain
specimen so its recipe can reproduce the history. View and batch edits keep
the evolved material.

Both runs hold total transverse stretch at one and zero out transverse shear
and velocity. Constrained thermal contraction still contributes transverse
elastic stress through the shared 3D constitutive law. The slab repeats the
same cooling and strength along its periodic direction. Starter cut depth
seeds a finite band of reduced intact fraction below the top center using the
damage length. It keeps the original material and transfer support in place.

`tests/thermal-plane-strain-native.mjs` compares actual GPU particle fields
from the section and every slab layer under the same loading. This comparison
checks the reduction in a prescribed transverse-invariant case. Variation
along the transverse axis and the formation of columns require a further
comparison with the transverse constraint released.
