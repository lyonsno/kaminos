// Worker-shell composer for the Workbench host contract (Step 5a transport & telemetry foundation).
// Serves all 11 plain-data `snapshot` members synchronously from the worker
// shell's revision-mirrored `owner.read().ui` projection, dispatches the 13
// worker-owned `operation` members as RPC promises whose completion updates
// `ui` before resolving, handles `fire.setVisible` and the 3 shell-local UI
// helpers (`controls.installNumberDrag`, `scene.enterWorkbench`,
// `scene.materials.subscribe`) directly on the page shell, and fails closed
// with explicit reasons for device/Three-bound `pageOnly` members (including
// any additive declarations supplied via `discoveredDeclarations`; automatic
// runtime declaration discovery on the worker page is scoped to Step 5b).
// Intentionally imports zero `stage.mjs` or `src/page/*` modules.

import { checkMember, crossesToWorker } from './workbench-host/contract.mjs';
import { WORKBENCH_HOST_MEMBERS, workbenchHostMembers } from './workbench-host/compose.mjs';
import { CANONICAL_HOST_DECLARATIONS } from './workbench-host/declarations.mjs';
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

export const WORKER_IMPLEMENTED_MEMBERS = new Set([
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
  'fire.adaptiveMaterial.observe',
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
  authoredSourceLaw: null,
  basinSource: null,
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
    ...CANONICAL_HOST_DECLARATIONS,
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
  const activeSceneGeneration = () => {
    const gen = readUi()?.sceneGeneration;
    return Number.isInteger(gen) ? gen : undefined;
  };
  const withOriginGeneration = (input = {}) => {
    const gen = activeSceneGeneration();
    return gen !== undefined ? { ...input, sceneGeneration: gen } : { ...input };
  };
  const subscribedPages = new WeakSet();
  let desiredObservation = null;
  let observationSeq = 0;
  let observationReconcilePending = false;
  let observationReconcileInFlight = false;

  const tryReconcileObservation = () => {
    if (!observationReconcilePending || observationReconcileInFlight || !desiredObservation) return;
    if (!owner.page || typeof owner.page.request !== 'function') return;
    const workerPhase = owner.read()?.worker?.phase;
    if (workerPhase === 'closed' || workerPhase === 'retired' || workerPhase === 'retiring') {
      observationReconcilePending = false;
      return;
    }
    const target = { ...desiredObservation };
    const seqAtDispatch = observationSeq;
    observationReconcileInFlight = true;
    Promise.resolve()
      .then(() => owner.page.request('fire.observeAdaptiveMaterial', { options: target }).completion)
      .then(() => {
        if (observationSeq === seqAtDispatch) {
          observationReconcilePending = false;
        }
      })
      .catch(() => {
        // Keep observationReconcilePending = true for the next available worker turn
      })
      .finally(() => {
        observationReconcileInFlight = false;
        if (observationReconcilePending && observationSeq !== seqAtDispatch) {
          tryReconcileObservation();
        }
      });
  };

  const attachPageSubscriber = () => {
    const p = owner.page;
    if (p && typeof p === 'object' && typeof p.subscribe === 'function' && !subscribedPages.has(p)) {
      subscribedPages.add(p);
      p.subscribe(tryReconcileObservation);
    }
  };
  attachPageSubscriber();
  owner.editor?.edits?.subscribe?.(tryReconcileObservation);
  owner.flame?.subscribe?.(tryReconcileObservation);

  const ensureTransport = command => {
    attachPageSubscriber();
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
  // Never allow a missing `result` property to leak a `{ ui }` transport envelope to callers.
  const requestForegroundResult = async (command, input = {}) => {
    ensureTransport(command);
    const reply = await owner.page.request(command, input).completion;
    const envelope = reply?.output?.value ?? reply?.output;
    if (envelope && typeof envelope === 'object') {
      if (Object.hasOwn(envelope, 'result')) return envelope.result;
      if (Object.hasOwn(envelope, 'ui')) return undefined;
    }
    return envelope;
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
    const payload = withOriginGeneration();
    const ids = id == null ? [] : Array.isArray(id) ? id.filter(Boolean) : [id];
    if (owner.editor?.select) {
      await owner.editor.select(ids);
      return undefined;
    }
    await requestForegroundResult('scene.select', { ...payload, ids, activeId: ids.at(-1) ?? null });
    return undefined;
  };

  const fireGroup = {
    placeBasin: failAsync('fire.placeBasin'),
    add: async presetId => {
      const options = withOriginGeneration(presetId ? { presetId } : {});
      const result = owner.editor?.addObject
        ? await owner.editor.addObject('flame-emitter', options)
        : await requestOrdered('scene.addObject', { kind: 'flame-emitter', ...options });
      return result?.objectId ?? 'flame-emitter';
    },
    setEnabled: async enabled => {
      if (typeof enabled !== 'boolean') throw new Error('Fire source enablement requires a Boolean');
      const out = await requestOrdered('fire.setSourceEnabled', withOriginGeneration({ enabled }));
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
        const out = await requestOrdered('fire.setCoverage', withOriginGeneration({ patch, history: options?.history !== false }));
        return out?.options ?? fireGroup.coverage.read().options;
      },
    },
    adaptiveMaterial: {
      read: () => {
        const projected = readUi()?.fireAdaptiveMaterial;
        return projected ? structuredClone(projected) : defaultAdaptiveMaterial(document);
      },
      set: async (patch, options = {}) => {
        const out = await requestOrdered('fire.setAdaptiveMaterial', withOriginGeneration({ patch, history: options?.history !== false }));
        return out?.result ?? fireGroup.adaptiveMaterial.read();
      },
      adopt: async inputs => {
        const out = await requestOrdered('fire.adoptAdaptiveMaterial', withOriginGeneration({ inputs: inputs ?? {} }));
        return Boolean(out?.adopted);
      },
      observe: async options => {
        const target = { header: Boolean(options?.header), topology: Boolean(options?.topology) };
        desiredObservation = target;
        const seq = ++observationSeq;
        try {
          const out = await requestOrdered('fire.observeAdaptiveMaterial', { options: target });
          if (seq === observationSeq) observationReconcilePending = false;
          return out?.observation ?? target;
        } catch (err) {
          if (seq === observationSeq) observationReconcilePending = true;
          throw err;
        }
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
      const out = await requestForegroundResult('rendering.setGI', withOriginGeneration({ patch: patch ?? {} }));
      return out ?? renderingGroup.readGI();
    },
    readGI: () => {
      const projected = readUi()?.rendering?.gi;
      return projected ? structuredClone(projected) : resolveSceneGIControlState();
    },
    reflections: async patch => {
      const out = await requestForegroundResult('rendering.setReflections', withOriginGeneration({ patch: patch ?? {} }));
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
    muteFireLighting: async muted => requestForegroundResult('rendering.muteFireLighting', withOriginGeneration({ muted: Boolean(muted) })),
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
        const input = withOriginGeneration(options ?? {});
        const res = owner.editor?.materials?.create
          ? await owner.editor.materials.create(input)
          : await requestOrdered('scene.materialCreate', input);
        return typeof res === 'string' ? res : (res?.recipeId ?? null);
      },
      edit: async (id, patch) => {
        const gen = activeSceneGeneration();
        const res = owner.editor?.materials?.edit
          ? await owner.editor.materials.edit(id, patch, gen)
          : await requestOrdered('scene.materialEdit', {
              recipeId: id,
              patch,
              ...(gen !== undefined ? { sceneGeneration: gen } : {}),
            });
        if (res && typeof res === 'object') {
          if (Object.hasOwn(res, 'changed')) return res.changed;
          if (Object.hasOwn(res, 'ui')) return undefined;
        }
        return res;
      },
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
      return requestForegroundResult('scene.transform', withOriginGeneration({ id: normalizedId, transform: pose }));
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
