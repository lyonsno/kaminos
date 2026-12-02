# Cooling section

Open the Cooling section experiment in Workbench. The lit band shows the
prescribed thermal transition moving through one continuous 2D solid with short
starter cuts. Dark marks are broken bonds, widened in the display according to
solved normal displacement between their endpoints. The image is drawn in
reference coordinates. It is a view of the section state, rather than a mesh
of fully separated, deformed fragments. Stone view keeps the same crack state
and removes temperature color. Material edits start a fresh specimen.

## 3D preview

**Section projection** changes the geometry while showing the same running
GPU solve. Pause to compare the same instant across modes.

- **Flat section** shows the reference coordinates directly.
- **Straight extrusion** maps that section along the block's thickness.
  The top and bottom show the corresponding edge of the solved section.
- **Periodic ring** wraps the horizontal period once around the opening.
  The section width is the circumference at the inner rim. The outer rim
  stretches the same projected features and the two ends meet periodically.

Preview thickness is a fraction of the section width. The preview geometry,
thickness and material recipe are retained by the experiment inputs. Preview
changes preserve the simulation's time, temperature and fracture state.
The 3D surfaces recede into grooves wherever the section has broken bonds.
Solved bond opening varies the groove width. The preview sets the groove depth
as a fraction of a lattice cell, bounded by the stock dimensions. The GPU
updates the relief from the same point buffer used for the flat section.
The geometry represents prescribed extrusion or wrapping of relief. Independent
fragment motion, contact and heat flow out of the section require a 3D solve.


Width and depth are model lengths. The grid rounds requests to whole cells at
the chosen Cells per unit, with at least four cells across and two cells deep.
Depth also keeps the starter cuts above the pinned base. The controls show the
effective dimensions. A later resolution edit fits the original requested size
to the new grid. The 3D handoff uses the effective section size. The horizontal period has
zero imposed mean horizontal strain. The lower edge is fixed. At the top there
are no exterior mechanical bonds. Gravity adds a body load in the equilibrium
relaxation, without dynamic debris motion.

Axial and diagonal linear springs resolve elastic motion. Temperature contracts
each bond's stress-free length. Each front increment runs GPU displacement
relaxation and then breaks overstressed tensile bonds. The energy threshold
per bond is scaled by grid spacing using three bonds per row crossing a
vertical section. This scaling supports a convergence question. It alone does
not establish isotropic toughness, convergence or mesh-independent crack paths.
Default relaxation effort scales with the square of cells per unit so that
refinement does not automatically reduce its nominal physical reach. Finite
sweeps still require a convergence check at each resolution.

Front depth advances at the requested speed. Thermal diffusivity divided by
speed gives the prescribed width of the thermal transition. This approximates
a controlled traveling front and makes its thickness an independent physical
scale relative to the cells. Temperature follows that profile rather than a
coupled heat solve, so new crack faces cannot change thermal transport in this
experiment. The material is normalized. There is no basalt calibration or 3D
junction claim.

Run `SHADER_HERDER_STRICT_METAL=1 npm test -- --only tests/cooling-section-projection.mjs,tests/cooling-section-native.mjs`
to check geometric refinement, temperature and force response, and irreversible
fracture against an unloaded control.

## Transfer settings to the 3D thermal solve

Tune and advance the section, then use **Prepare 3D solve** and **Open 3D
solve**. The second tab opens a fresh volumetric phase-field MPM specimen with
the transferred recipe. **Run to section checkpoint** advances to the closest
3D step to the selected section time. Later 3D edits are saved as overrides to
the transferred recipe.

The 3D thermal driver evaluates the section's prescribed temperature profile
at each material point's initial depth. The same front speed and transition
thickness apply at the same normalized model time. The transferred thickness
is the section's thermal diffusivity divided by its front speed. Contraction is identical
over the normalized temperature interval. Width and depth are rounded to the
nearest supported half-unit increment. The transverse extent uses the width.

An intact lattice with unit axial spring stiffness and half-unit diagonal
stiffness has small-strain Lamé coefficients lambda = mu = .5. The transfer
uses that linear plane-strain interpretation to pick the 3D bulk-to-shear
ratio. It multiplies nominal fracture energy and gravity by 40 to preserve
their ratios to shear stiffness when moving from mu = .5 to mu = 20.
The fracture-energy conversion is an initial calibration hypothesis. The 3D
damage length, threshold, and numerical resolution are independent settings.

The 3D run begins intact, with open side faces and its pinned support. Starter
cuts and lateral periodic restraint belong to the 2D specimen. Matching the
thermal profile and material scales gives a controlled comparison of the
two solves while their boundary conditions and fracture laws remain different.
