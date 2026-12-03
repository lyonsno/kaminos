// Stable tool IDs and illustrations can be reused by other mechanism controls.
// All coordinates share a 24-unit tile. The containing native button owns input.
const glyphs = {
  pointer: 'M5 3l14 10-7 1-3 7z',
  draw: 'M3 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0zm4-2 5-7m-1-2a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0zm5 1 5 3',
  shape: 'M3 7l8-4 9 4-9 5z M3 7v9l8 5v-9m0 9 9-5V7 M15 9l5-2v5l-5 2z',
  connect: 'M10 7l2-2a4 4 0 0 1 6 6l-3 3m-1 3-2 2a4 4 0 0 1-6-6l3-3m0 5 6-6',
  piston: 'M3 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0zm3-3 7-7 4 4-7 7zm9-5 4-4m-1-1a2 2 0 1 0 4 0 2 2 0 1 0-4 0z',
  mirror: 'M12 2v20 M3 17V7l6 10zm18 0V7l-6 10z',
  mirrorPlane: 'M6 6l11-3v15L6 21z M2 12h7m6 0h7',
  mirrorCopy: 'M12 2v20 M2 17V8l6 9zm20 0V8l-6 9z M6 5h12m-3-2 3 2-3 2',
  seam: 'M2 5h20v14H2z M8 2v6m0 2v4m0 2v6m8-20v6m0 2v4m0 2v6',
  divide: 'M2 5h5v14H2zm8 0h4v14h-4zm7 0h5v14h-5z',
  horn: 'M2 18l7-12 4 11 8-6 M4 14l3 2 7-6-2-2z M14 9l4-4m-2 0 3-1-1 3',
  mount: 'M3 20h18 M7 20v-7a5 5 0 0 1 10 0v7 M10 13a2 2 0 1 0 4 0 2 2 0 1 0-4 0z',
  snap: 'M2 8v11h6m14-11v11h-6 M4 10h6m-3-3 3 3-3 3m13-3h-6m3-3-3 3 3 3',
  fasten: 'M2 8h20v4H2zm2 5h16v4H4z M10 5h4v3m-2 4v8',
  hinge: 'M2 5l8 4v10l-8-4zm20 0-8 4v10l8-4z M12 6v15',
  copy: 'M4 3h11v4M4 3v13h3 M8 8h12v13H8z',
  remove: 'M5 6h14m-10 0V3h6v3M7 9l1 12h8l1-12m-7 2v7m4-7v7',
  sweep: 'M3 19h17M3 19l3-15M6 4q11 2 14 15M3 19 14 9',
  anatomy: 'M3 17l6-11 12 9M2 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0z M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0z M18 15a2 2 0 1 0 4 0 2 2 0 1 0-4 0z',
  balance: 'M12 3v17m-5 1h10M3 8l17-4M5 8l-3 6h6zm13-3-3 6h6z',
};
// A persistent tool changes what the next viewport click does.
function tool(label,glyph,hint,buildOnly=false) {
  return {label,glyph,hint,buildOnly};
}

export const mechanismModes = {
  select: tool('Select / move','pointer','Pick a body or joint. G reaches and R turns a hinge.'),
  shape: tool('Shape parts','shape','Pick a wall, lip or detail. Drag its gizmo, or use G, R or S.'),
  mirror: tool('Mirror shapes','mirror','Pick bodies, place the mirror plane, then copy across it.'),
  draw: tool('Draw links','draw','Click to extend a link. Shift-click starts another fixed anchor.',true),
  piston: tool('Connect piston','piston','Click the first joint, then the second joint.',true),
  connect: tool('Connect…','connect','Pick two surfaces or joints, then choose their connection.',true),
  mount: tool('Place mounting point','mount','Click a surface to place a mounting point.',true),
  snap: tool('Snap mounts','snap','Pick the source mount, then its destination.'),
  fasten: tool('Fasten mounts','fasten','Pick two mounts to preview their fastening.'),
  'mount-piston': tool('Span mounts','piston','Pick two mounts to span with a piston.'),
};

export const mechanismActions = {
  surfacePreview: tool('Place two seams','seam','Place two movable seam guides on the selected moving surface.'),
  divideSurface: tool('Divide surface · hinge seams','divide','Divide the surface along the placed guides.'),
  actuateSurface: tool('Add hinge cylinders & horns','horn','Add drives across the selected panel chain.'),
  mirrorPlane: tool('Place / select mirror plane','mirrorPlane','Move or rotate the plane using its gizmo.'),
  mirrorCopy: tool('Copy shapes across plane','mirrorCopy','Reflect the selected shapes across the positioned plane.'),
  duplicateShape: tool('Duplicate shape','copy','Copy the selected detail within its body.'),
  removeShape: tool('Remove shape','remove','Remove the selected detail from its body.'),
  anatomy: tool('Anatomy overlay','anatomy','Show the mechanical spans, mount offsets and panel names.'),
  motionSpace: tool('Reserve motion space','sweep','Create a selectable guide for the space swept by the mechanism.'),
  balancePose: tool('Balance this pose','balance','Set counterbalance springs for this pose.'),
  fasten: tool('Fasten together','fasten','Preview a rigid fastening at the two picks.'),
  hinge: tool('Hinge together','hinge','Preview a hinged connection at the two picks.'),
  piston: tool('Add piston','piston','Preview a cylinder spanning the two picks.'),
  mount: tool('Add mount','mount','Add a mount to the chosen owner.'),
  snap: tool('Snap to mount','snap','Snap the selected mount to the chosen destination.'),
  previewFasten: tool('Preview fastening','fasten','Preview the selected mount on its destination.'),
  mountPiston: tool('Piston to mount','piston','Connect the selected mount to the destination with a cylinder.'),
  attach: tool('Attach object','connect','Attach the chosen scene object at the selected joint.'),
};

export function markToolButton(document, button, id, {label, glyph, hint}, kind='tool') {
  button.className += ' mechanism-tool';
  button.setAttribute('data-mechanism-'+kind,id);
  button.setAttribute('aria-label',label);
  button.title = hint;
  const icon = document.createElement('span');
  icon.setAttribute('aria-hidden','true');
  icon.className = 'mechanism-tool-glyph';
  icon.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${glyphs[glyph]}"/></svg>`;
  button.append(icon);
  return button;
}
