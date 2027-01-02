// Pure Step 5a Workbench host capability declarations consumed by `fire.host.mjs`
// (which adds `adaptiveMaterial.observe`) and `src/scene-worker-workbench-host.mjs`.
// Kept separate from the remaining 7 baseline `*.host.mjs` files during Step 5a to
// avoid sibling merge conflicts; scheduled for retirement when Step 5b introduces
// shared declaration discovery. Imports ONLY `./contract.mjs`.

import { live, mount, operation, snapshot } from './contract.mjs';

export const HOST_DECLARATIONS_BY_GROUP = Object.freeze({
  atmosphere: Object.freeze({
    source: 'src/workbench-host/atmosphere.host.mjs',
    members: Object.freeze({
      open: live('returns the ash atmosphere, which holds the live scene, camera and renderer and owns GPU resources'),
    }),
  }),
  controls: Object.freeze({
    source: 'src/workbench-host/controls.host.mjs',
    members: Object.freeze({
      document: live('the page Document'),
      installNumberDrag: mount('binds drag-to-change to a number input in the page'),
      mountObject: mount('mounts an object’s property and playback controls in the page inspector, with selection callbacks'),
      transformSettings: snapshot('the transform orientation and pivot preferences'),
      'components.register': live('takes a component-editing adapter made of callbacks'),
    }),
  }),
  fire: Object.freeze({
    source: 'src/workbench-host/fire.host.mjs',
    members: Object.freeze({
      placeBasin: operation('places a fire unit from a saved basin', {
        handles: 'the fire unit’s object id, out',
        revision: 'none; the unit is owned by the caller, outside scene history',
        disposal: 'the returned dispose() removes the owned unit',
        pageOnly: 'the result carries active() and dispose() as callbacks',
      }),
      add: operation('adds the scene’s flame field, from a saved basin when one is named', { handles: 'the basin id, in', revision: 'as scene authoring records it', disposal: 'none' }),
      setEnabled: operation('enables or disables the fire source', { handles: 'none', revision: 'recorded as a scene edit', disposal: 'none' }),
      read: snapshot('the flame emitter’s state'),
      settings: snapshot('the authored flame settings'),
      'coverage.read': snapshot('fine coverage options, controller state and status'),
      'coverage.set': operation('patches fine coverage settings', { handles: 'none', revision: 'recorded as a flame edit unless history is false', disposal: 'none' }),
      'adaptiveMaterial.read': snapshot('adaptive material settings'),
      'adaptiveMaterial.set': operation('patches adaptive material settings', { handles: 'none', revision: 'recorded as a flame edit unless history is false', disposal: 'none' }),
      'adaptiveMaterial.adopt': operation('seeds adaptive material settings from experiment inputs when none are authored', { handles: 'none', revision: 'none', disposal: 'none' }),
      'adaptiveMaterial.observe': operation('requests or releases adaptive material telemetry readback', { handles: 'none', revision: 'none', disposal: 'call again with header and topology false on dispose' }),
      select: operation('selects the primary flame source', { handles: 'none', revision: 'recorded in selection history', disposal: 'none' }),
      setVisible: operation('shows or hides the fire layer', { handles: 'none', revision: 'none', disposal: 'none' }),
    }),
  }),
  flame: Object.freeze({
    source: 'src/workbench-host/flame.host.mjs',
    members: Object.freeze({
      open: live('returns the flame workbench, an object of methods that includes a subscribe callback'),
    }),
  }),
  fluid: Object.freeze({
    source: 'src/workbench-host/fluid.host.mjs',
    members: Object.freeze({
      open: live('returns the water feature’s experiment capability, an object of live methods, and reveals the page’s water tool'),
    }),
  }),
  rendering: Object.freeze({
    source: 'src/workbench-host/rendering.host.mjs',
    members: Object.freeze({
      gi: operation('sets scene global-illumination controls', { handles: 'none', revision: 'none', disposal: 'none' }),
      readGI: snapshot('the scene global-illumination settings'),
      reflections: operation('sets scene reflection settings', { handles: 'none', revision: 'none', disposal: 'none' }),
      readReflections: snapshot('scene reflection state and settings'),
      openGISourceComparison: mount('mounts the GI source comparison in a page element the caller supplies'),
      readFireLighting: snapshot('the fire light field’s debug state'),
      muteFireLighting: operation('mutes or restores fire lighting for a witness', { handles: 'none', revision: 'none', disposal: 'none; call again with false to restore' }),
    }),
  }),
  scene: Object.freeze({
    source: 'src/workbench-host/scene.host.mjs',
    members: Object.freeze({
      open: live('returns a scene session that attaches live Three roots and frame callbacks, and reveals the page’s assets tool'),
      refreshPresentation: live('takes the session handle that carries the live Three root'),
      rendering: live('returns the shared render context: renderer, scene and camera'),
      isVisible: snapshot('whether the scene item with this object id is shown in the viewport'),
      renderer: live('returns the Three renderer'),
      objects: live('returns the working scene’s records, each holding its live Three object'),
      select: operation('selects a scene object', { handles: 'the object id, in', revision: 'recorded in selection history', disposal: 'none' }),
      'materials.create': operation('creates a scene material', { handles: 'the material id, out', revision: 'recorded as a scene edit', disposal: 'none; undo removes it' }),
      'materials.edit': operation('edits a scene material', { handles: 'the material id, in', revision: 'recorded as a scene edit', disposal: 'none' }),
      'materials.read': snapshot('the scene’s materials'),
      'materials.subscribe': live('takes a listener callback and returns its unsubscribe'),
      ground: snapshot('the ground plane’s centre, height, radius and visibility'),
      frame: live('takes live Three objects to frame in the viewport camera'),
      setTransform: operation('sets a scene object’s pose', { handles: 'the object id, in', revision: 'recorded as a scene edit', disposal: 'none' }),
      enterWorkbench: mount('switches the page to the Workbench workspace and its assets tool'),
    }),
  }),
  volume: Object.freeze({
    source: 'src/workbench-host/volume.host.mjs',
    members: Object.freeze({
      ready: live('a promise for the volume runtime'),
      get: live('returns the volume runtime, which owns GPU resources'),
      followObject: live('takes a live Three object and binds the flame domain to follow it'),
    }),
  }),
});

export const CANONICAL_HOST_DECLARATIONS = Object.freeze(
  Object.fromEntries(
    Object.entries(HOST_DECLARATIONS_BY_GROUP).flatMap(([group, { source, members }]) =>
      Object.entries(members).map(([name, decl]) => [`${group}.${name}`, Object.freeze({ ...decl, source })]),
    ),
  ),
);
