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
Projected marks represent the section's solved bond openings on the displayed
surface. They do not add out-of-plane fracture motion, contact or heat flow.


Width and depth are model lengths. Cells per unit changes spatial resolution
at fixed physical dimensions and starter positions. The horizontal period has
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
