// Worker-shell composer for the Workbench host contract (Step 5).
// Serves all 11 plain-data `snapshot` members synchronously from the worker
// shell's revision-mirrored `owner.read().ui` projection, dispatches the 13
// worker-owned `operation` members as RPC promises whose completion updates
// `ui` before resolving, handles `fire.setVisible` and the 3 shell-local UI
// helpers (`controls.installNumberDrag`, `scene.enterWorkbench`,
// `scene.materials.subscribe`) directly on the page shell, and fails closed
// with explicit reasons for device/Three-bound `pageOnly` members (including
// any additive `*.host.mjs` declarations discovered from the checkout).
// Intentionally imports zero `stage.mjs` or `src/page/*` modules.

import { live, mount, operation, snapshot, checkMember, crossesToWorker } from './workbench-host/contract.mjs';
import { WORKBENCH_HOST_MEMBERS, workbenchHostMembers } from './workbench-host/compose.mjs';
import { installRelativeNumberDrag } from './scene-control-history.mjs';
import { resolveSceneGIControlState } from './scene-gi-settings.mjs';
import { resolveReflectionSettings } from './scene-reflection-settings.mjs';
import { sceneItemVisible } from './scene-visibility.mjs';
import { ADAPTIVE_MATERIAL_FIELDS, checkedAdaptiveMaterialSettings, readAdaptiveMaterialControls } from './volume-adaptive-material-controls.mjs';
import { FINE_COVERAGE_FIELDS } from './volume-fine-coverage-controls.mjs';
import { checkedFineCoverageOptions } from './volume-fine-coverage.mjs';

export const WORKER_WORKBENCH_HOST_AVAILABILITY = Symbol.for('kaminos.workbench-host.worker-availability');

const SHELL_LOCAL_PAGE_MEMBERS = new Set([
  'controls.installNumberDrag',
  'scene.enterWorkbench',
  'scene.materials.subscribe',
]);

const WORKER_IMPLEMENTED_MEMBERS = new Set([
  'controls.installNumberDrag',
  'controls.transformSettings',
  'fire.add',
  'fire.setEnabled',
  'fire.read',
  'fire.settings',
  'fire.coverage.read',
  'fire.coverage.set',
  'fire.adaptiveMaterial.read',
  'fire.adaptiveMaterial.set',
  'fire.adaptiveMaterial.adopt',
  'fire.select',
  'fire.setVisible',
  'rendering.gi',
  'rendering.readGI',
  'rendering.reflections',
  'rendering.readReflections',
  'rendering.readFireLighting',
  'rendering.muteFireLighting',
  'scene.isVisible',
  'scene.select',
  'scene.materials.create',
  'scene.materials.edit',
  'scene.materials.read',
  'scene.materials.subscribe',
  'scene.ground',
  'scene.setTransform',
  'scene.enterWorkbench',
]);

const GETTER_PAGE_ONLY_MEMBERS = new Set([
  'controls.document',
  'volume.ready',
]);

const CANONICAL_DECLARATIONS = Object.freeze({
  'atmosphere.open': { ...live('returns the ash atmosphere, which holds the live scene, camera and renderer and owns GPU resources'), source: 'src/workbench-host/atmosphere.host.mjs' },
  'controls.document': { ...live('the page Document'), source: 'src/workbench-host/controls.host.mjs' },
  'controls.installNumberDrag': { ...mount('binds drag-to-change to a number input in the page'), source: 'src/workbench-host/controls.host.mjs' },
  'controls.mountObject': { ...mount('mounts an object’s property and playback controls in the page inspector, with selection callbacks'), source: 'src/workbench-host/controls.host.mjs' },
  'controls.transformSettings': { ...snapshot('the transform orientation and pivot preferences'), source: 'src/workbench-host/controls.host.mjs' },
  'controls.components.register': { ...live('takes a component-editing adapter made of callbacks'), source: 'src/workbench-host/controls.host.mjs' },
  'fire.placeBasin': {
    ...operation('places a fire unit from a saved basin', {
      handles: 'the fire unit’s object id, out',
      revision: 'none; the unit is owned by the caller, outside scene history',
      disposal: 'the returned dispose() removes the owned unit',
      pageOnly: 'the result carries active() and dispose() as callbacks',
    }),
    source: 'src/workbench-host/fire.host.mjs',
  },
  'fire.add': { ...operation('adds the scene’s flame field, from a saved basin when one is named', { handles: 'the basin id, in', revision: 'as scene authoring records it', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'fire.setEnabled': { ...operation('enables or disables the fire source', { handles: 'none', revision: 'recorded as a scene edit', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'fire.read': { ...snapshot('the flame emitter’s state'), source: 'src/workbench-host/fire.host.mjs' },
  'fire.settings': { ...snapshot('the authored flame settings'), source: 'src/workbench-host/fire.host.mjs' },
  'fire.coverage.read': { ...snapshot('fine coverage options, controller state and status'), source: 'src/workbench-host/fire.host.mjs' },
  'fire.coverage.set': { ...operation('patches fine coverage settings', { handles: 'none', revision: 'recorded as a flame edit unless history is false', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'fire.adaptiveMaterial.read': { ...snapshot('adaptive material settings'), source: 'src/workbench-host/fire.host.mjs' },
  'fire.adaptiveMaterial.set': { ...operation('patches adaptive material settings', { handles: 'none', revision: 'recorded as a flame edit unless history is false', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'fire.adaptiveMaterial.adopt': { ...operation('seeds adaptive material settings from experiment inputs when none are authored', { handles: 'none', revision: 'none', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'fire.select': { ...operation('selects the primary flame source', { handles: 'none', revision: 'recorded in selection history', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'fire.setVisible': { ...operation('shows or hides the fire layer', { handles: 'none', revision: 'none', disposal: 'none' }), source: 'src/workbench-host/fire.host.mjs' },
  'flame.open': { ...live('returns the flame workbench, an object of methods that includes a subscribe callback'), source: 'src/workbench-host/flame.host.mjs' },
  'fluid.open': { ...live('returns the water feature’s experiment capability, an object of live methods, and reveals the page’s water tool'), source: 'src/workbench-host/fluid.host.mjs' },
  'rendering.gi': { ...operation('sets scene global-illumination controls', { handles: 'none', revision: 'none', disposal: 'none' }), source: 'src/workbench-host/rendering.host.mjs' },
  'rendering.readGI': { ...snapshot('the scene global-illumination settings'), source: 'src/workbench-host/rendering.host.mjs' },
  'rendering.reflections': { ...operation('sets scene reflection settings', { handles: 'none', revision: 'none', disposal: 'none' }), source: 'src/workbench-host/rendering.host.mjs' },
  'rendering.readReflections': { ...snapshot('scene reflection state and settings'), source: 'src/workbench-host/rendering.host.mjs' },
  'rendering.openGISourceComparison': { ...mount('mounts the GI source comparison in a page element the caller supplies'), source: 'src/workbench-host/rendering.host.mjs' },
  'rendering.readFireLighting': { ...snapshot('the fire light field’s debug state'), source: 'src/workbench-host/rendering.host.mjs' },
  'rendering.muteFireLighting': { ...operation('mutes or restores fire lighting for a witness', { handles: 'none', revision: 'none', disposal: 'none; call again with false to restore' }), source: 'src/workbench-host/rendering.host.mjs' },
  'scene.open': { ...live('returns a scene session that attaches live Three roots and frame callbacks, and reveals the page’s assets tool'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.refreshPresentation': { ...live('takes the session handle that carries the live Three root'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.rendering': { ...live('returns the shared render context: renderer, scene and camera'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.isVisible': { ...snapshot('whether the scene item with this object id is shown in the viewport'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.renderer': { ...live('returns the Three renderer'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.objects': { ...live('returns the working scene’s records, each holding its live Three object'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.select': { ...operation('selects a scene object', { handles: 'the object id, in', revision: 'recorded in selection history', disposal: 'none' }), source: 'src/workbench-host/scene.host.mjs' },
  'scene.materials.create': { ...operation('creates a scene material', { handles: 'the material id, out', revision: 'recorded as a scene edit', disposal: 'none; undo removes it' }), source: 'src/workbench-host/scene.host.mjs' },
  'scene.materials.edit': { ...operation('edits a scene material', { handles: 'the material id, in', revision: 'recorded as a scene edit', disposal: 'none' }), source: 'src/workbench-host/scene.host.mjs' },
  'scene.materials.read': { ...snapshot('the scene’s materials'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.materials.subscribe': { ...live('takes a listener callback and returns its unsubscribe'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.ground': { ...snapshot('the ground plane’s centre, height, radius and visibility'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.frame': { ...live('takes live Three objects to frame in the viewport camera'), source: 'src/workbench-host/scene.host.mjs' },
  'scene.setTransform': { ...operation('sets a scene object’s pose', { handles: 'the object id, in', revision: 'recorded as a scene edit', disposal: 'none' }), source: 'src/workbench-host/scene.host.mjs' },
  'scene.enterWorkbench': { ...mount('switches the page to the Workbench workspace and its assets tool'), source: 'src/workbench-host/scene.host.mjs' },
  'volume.ready': { ...live('a promise for the volume runtime'), source: 'src/workbench-host/volume.host.mjs' },
  'volume.get': { ...live('returns the volume runtime, which owns GPU resources'), source: 'src/workbench-host/volume.host.mjs' },
  'volume.followObject': { ...live('takes a live Three object and binds the flame domain to follow it'), source: 'src/workbench-host/volume.host.mjs' },
});

const DEFAULT_FIRE_EMITTER_STATE = Object.freeze({
  registered: false,
  authoredPresent: false,
  active: false,
  id: null,
  emissionEnabled: false,
  pose: Object.freeze({ position: Object.freeze([0, 0, 0]), rotation: Object.freeze([0, 0, 0]), scale: Object.freeze([1, 1, 1]) }),
  sources: Object.freeze([]),
  domain: 'translated-world-aligned-volume',
  domainTranslation: Object.freeze([0, 0, 0]),
  domainScale: 1,
  followSource: true,
  source: null,
  effectiveMode: null,
  injectionSuspended: false,
  adaptiveMaterialState: null,
});

const DEFAULT_FINE_COVERAGE_OPTIONS = Object.freeze(
  checkedFineCoverageOptions(Object.fromEntries(FINE_COVERAGE_FIELDS.map(field => [field.key, field.value]))),
);

function defaultAdaptiveMaterial(document) {
  if (document?.getElementById) {
    try {
      const descriptors = Object.fromEntries(ADAPTIVE_MATERIAL_FIELDS.map(field => {
        const el = document.getElementById(field.id);
        return [field.id, { value: el?.type === 'checkbox' ? Boolean(el.checked) : (el?.value ?? field.value) }];
      }));
      return readAdaptiveMaterialControls(descriptors);
    } catch { /* fall back to canonical defaults */ }
  }
  const descriptors = Object.fromEntries(ADAPTIVE_MATERIAL_FIELDS.map(field => [field.id, { value: field.value }]));
  return checkedAdaptiveMaterialSettings(readAdaptiveMaterialControls(descriptors));
}

function unavailableError(memberPath, reason) {
  return new Error(`${memberPath} is unavailable in the worker editor: ${reason}`);
}

export function workerWorkbenchHostAvailability(host) {
  return host?.[WORKER_WORKBENCH_HOST_AVAILABILITY] ?? {};
}

export function createSceneWorkerWorkbenchHost({
  document = globalThis.document,
  owner,
  workspace = null,
  setActiveTab = null,
  discoveredDeclarations = null,
} = {}) {
  if (!owner || typeof owner.read !== 'function') {
    throw new Error('Worker Workbench host requires the mounted scene-worker page owner');
  }

  const mergedDeclarations = {
    ...CANONICAL_DECLARATIONS,
    ...(discoveredDeclarations ?? {}),
  };

  const declarations = {};
  const availability = {};
  for (const [memberPath, decl] of Object.entries(mergedDeclarations)) {
    checkMember(memberPath, decl);
    declarations[memberPath] = Object.freeze({ ...decl });
    const shellLocal = SHELL_LOCAL_PAGE_MEMBERS.has(memberPath);
    const implemented = WORKER_IMPLEMENTED_MEMBERS.has(memberPath);
    const available = implemented && (crossesToWorker(decl) || shellLocal);
    const executionOwner = !available
      ? 'page-device'
      : (shellLocal || memberPath === 'fire.setVisible')
        ? 'shell'
        : 'worker';
    const synchrony = !available
      ? 'unavailable'
      : decl.kind === 'snapshot'
        ? 'sync-mirror'
        : executionOwner === 'shell'
          ? 'sync-shell'
          : 'async-rpc';
    const fidelity = !available
      ? 'unavailable'
      : memberPath === 'controls.transformSettings'
        ? 'fixed-default'
        : 'live';
    const reason = available
      ? null
      : (decl.pageOnly ? String(decl.pageOnly) : 'not yet wired in the worker Workbench host');
    availability[memberPath] = Object.freeze({
      kind: decl.kind,
      available,
      executionOwner,
      synchrony,
      fidelity,
      reason,
    });
  }

  const readUi = () => owner.read()?.ui ?? null;
  const ensureTransport = command => {
    if (!owner.page || typeof owner.page.request !== 'function') {
      throw new Error(`Worker command ${command} is unavailable: worker transport is not mounted`);
    }
  };
  // Ordered commands return their handler payload `{ ...fields, ui, mutationApplied }` at `reply.output`.
  const requestOrdered = async (command, input = {}) => {
    ensureTransport(command);
    const reply = await owner.page.request(command, input).completion;
    return reply?.output ?? null;
  };
  // Foreground mutation commands return `{ mutationApplied, value: { result, ui }, ui }` at `reply.output`.
  const requestForegroundResult = async (command, input = {}) => {
    ensureTransport(command);
    const reply = await owner.page.request(command, input).completion;
    const envelope = reply?.output?.value ?? reply?.output;
    return envelope && typeof envelope === 'object' && Object.hasOwn(envelope, 'result')
      ? envelope.result
      : envelope;
  };

  const failSync = memberPath => () => {
    throw unavailableError(memberPath, availability[memberPath].reason);
  };
  const failAsync = memberPath => async () => {
    throw unavailableError(memberPath, availability[memberPath].reason);
  };

  const controlsGroup = {
    installNumberDrag: installRelativeNumberDrag,
    mountObject: failSync('controls.mountObject'),
    transformSettings: () => structuredClone(readUi()?.transformSettings ?? { orientation: 'world', pivot: 'median', explicit: true }),
    components: {
      register: failSync('controls.components.register'),
    },
  };

  const volumeGroup = {
    get: failSync('volume.get'),
    followObject: failSync('volume.followObject'),
  };

  const primaryFlameId = () => {
    const ui = readUi();
    if (ui?.fireEmitter?.id) return ui.fireEmitter.id;
    const objects = ui?.objects ?? [];
    const primary = objects.find(row => row.id === 'flame-emitter' && row.type === 'flame-emitter')
      ?? objects.find(row => row.type === 'flame-emitter');
    return primary?.id ?? null;
  };

  const selectSceneIds = async id => {
    const ids = id == null ? [] : Array.isArray(id) ? id.filter(Boolean) : [id];
    if (owner.editor?.select) return owner.editor.select(ids);
    return requestForegroundResult('scene.select', { ids, activeId: ids.at(-1) ?? null });
  };

  const fireGroup = {
    placeBasin: failAsync('fire.placeBasin'),
    add: async presetId => {
      const options = presetId ? { presetId } : {};
      const result = owner.editor?.addObject
        ? await owner.editor.addObject('flame-emitter', options)
        : await requestOrdered('scene.addObject', { kind: 'flame-emitter', ...options });
      return result?.objectId ?? 'flame-emitter';
    },
    setEnabled: async enabled => {
      if (typeof enabled !== 'boolean') throw new Error('Fire source enablement requires a Boolean');
      const out = await requestOrdered('fire.setSourceEnabled', { enabled });
      return typeof out?.enabled === 'boolean' ? out.enabled : enabled;
    },
    read: () => {
      const projected = readUi()?.fireEmitter;
      return projected ? structuredClone(projected) : structuredClone(DEFAULT_FIRE_EMITTER_STATE);
    },
    settings: () => {
      const projected = readUi()?.fireSettings;
      return projected ? structuredClone(projected) : null;
    },
    coverage: {
      read: () => {
        const projected = readUi()?.fireCoverage;
        return projected
          ? structuredClone(projected)
          : { options: structuredClone(DEFAULT_FINE_COVERAGE_OPTIONS), moves: 0, checks: 0, status: 'off' };
      },
      set: async (patch, options = {}) => {
        const out = await requestOrdered('fire.setCoverage', { patch, history: options?.history !== false });
        return out?.options ?? fireGroup.coverage.read().options;
      },
    },
    adaptiveMaterial: {
      read: () => {
        const projected = readUi()?.fireAdaptiveMaterial;
        return projected ? structuredClone(projected) : defaultAdaptiveMaterial(document);
      },
      set: async (patch, options = {}) => {
        const out = await requestOrdered('fire.setAdaptiveMaterial', { patch, history: options?.history !== false });
        return out?.result ?? fireGroup.adaptiveMaterial.read();
      },
      adopt: async inputs => {
        const out = await requestOrdered('fire.adoptAdaptiveMaterial', { inputs: inputs ?? {} });
        return Boolean(out?.adopted);
      },
    },
    select: () => {
      const id = primaryFlameId();
      return selectSceneIds(id ? [id] : []);
    },
    setVisible: visible => {
      if (owner.canvases?.volume?.style) {
        owner.canvases.volume.style.opacity = visible ? '1' : '0';
      }
    },
  };

  const flameGroup = {
    ...(owner.flame ?? {}),
    open: failAsync('flame.open'),
  };

  const renderingGroup = {
    gi: async patch => {
      const out = await requestForegroundResult('rendering.setGI', { patch: patch ?? {} });
      return out ?? renderingGroup.readGI();
    },
    readGI: () => {
      const projected = readUi()?.rendering?.gi;
      return projected ? structuredClone(projected) : resolveSceneGIControlState();
    },
    reflections: async patch => {
      const out = await requestForegroundResult('rendering.setReflections', { patch: patch ?? {} });
      return out ?? renderingGroup.readReflections();
    },
    readReflections: () => {
      const projected = readUi()?.rendering?.reflections;
      if (projected) return structuredClone(projected);
      const settings = resolveReflectionSettings();
      return { enabled: Boolean(settings.enabled), effective: false, settings: { ...settings } };
    },
    openGISourceComparison: failSync('rendering.openGISourceComparison'),
    readFireLighting: () => {
      const projected = readUi()?.fireLighting;
      return projected
        ? structuredClone(projected)
        : { identity: 'world-position-fire-light-field-receiver-pass-v0', requested: false, status: 'pass-not-constructed', witnessMuted: false, witnessMuteRequested: false };
    },
    muteFireLighting: async muted => requestForegroundResult('rendering.muteFireLighting', { muted: Boolean(muted) }),
  };

  const sceneGroup = {
    open: failAsync('scene.open'),
    refreshPresentation: failSync('scene.refreshPresentation'),
    rendering: failSync('scene.rendering'),
    isVisible: id => {
      const ui = readUi();
      return sceneItemVisible(id, ui?.editorDisplay?.hiddenIds ?? [], { objects: ui?.objects ?? [], groups: ui?.groups ?? [] });
    },
    renderer: failSync('scene.renderer'),
    objects: failSync('scene.objects'),
    select: id => selectSceneIds(id),
    materials: {
      create: async options => {
        const res = owner.editor?.materials?.create
          ? await owner.editor.materials.create(options)
          : await requestOrdered('scene.materialCreate', options);
        return typeof res === 'string' ? res : (res?.recipeId ?? null);
      },
      edit: async (id, patch) => (owner.editor?.materials?.edit
        ? owner.editor.materials.edit(id, patch)
        : requestOrdered('scene.materialEdit', { recipeId: id, patch })),
      read: () => structuredClone(owner.editor?.materials?.read?.() ?? readUi()?.materials ?? { recipes: [], bindings: [] }),
      subscribe: listener => (owner.editor?.edits?.subscribe ? owner.editor.edits.subscribe(listener) : () => {}),
    },
    ground: () => {
      const projected = readUi()?.ground;
      return projected ? structuredClone(projected) : { center: [0, -0.85, 0], height: -0.85, radius: 5, visible: true };
    },
    frame: failSync('scene.frame'),
    setTransform: (id, pose) => {
      const normalizedId = typeof id === 'string' && id.startsWith('@assembly:') ? `@group:${id.slice(10)}` : id;
      return requestForegroundResult('scene.transform', { id: normalizedId, transform: pose });
    },
    enterWorkbench: () => {
      workspace?.setMode?.('workbench');
      setActiveTab?.('assets');
    },
  };

  const host = {
    atmosphere: { open: failAsync('atmosphere.open') },
    controls: controlsGroup,
    fire: fireGroup,
    flame: flameGroup,
    fluid: { open: failAsync('fluid.open') },
    rendering: renderingGroup,
    scene: sceneGroup,
    volume: volumeGroup,
    particleQualityHost: owner.editor?.particleQualityHost ?? null,
  };

  // Ensure getter-based and any newly discovered additive `*.host.mjs` members are attached fail-closed
  for (const [memberPath, row] of Object.entries(availability)) {
    if (row.available) continue;
    const parts = memberPath.split('.');
    let cursor = host;
    for (const seg of parts.slice(0, -1)) {
      if (!cursor[seg] || typeof cursor[seg] !== 'object') cursor[seg] = {};
      cursor = cursor[seg];
    }
    const leaf = parts.at(-1);
    if (GETTER_PAGE_ONLY_MEMBERS.has(memberPath)) {
      Object.defineProperty(cursor, leaf, {
        enumerable: true,
        configurable: true,
        get: failSync(memberPath),
      });
    } else if (!Object.hasOwn(cursor, leaf)) {
      cursor[leaf] = failAsync(memberPath);
    }
  }

  Object.defineProperty(host, WORKBENCH_HOST_MEMBERS, { value: Object.freeze(declarations) });
  Object.defineProperty(host, WORKER_WORKBENCH_HOST_AVAILABILITY, { value: Object.freeze(availability) });
  if (Object.keys(workbenchHostMembers(host)).length !== Object.keys(declarations).length) {
    throw new Error('Worker Workbench host declarations failed to attach');
  }
  return host;
}
