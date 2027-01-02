// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
registerHooks({
  resolve(specifier, context, next) {
    const local = {
      three: '../lib/three.webgpu.js',
      'three/webgpu': '../lib/three.webgpu.js',
      'three/tsl': '../lib/three.tsl.js',
    }[specifier];
    return local ? { url: new URL(local, import.meta.url).href, shortCircuit: true } : next(specifier, context);
  },
});
import * as THREE from '../lib/three.webgpu.js';
import { crossesToWorker } from '../src/workbench-host/contract.mjs';
import { workbenchHostMembers } from '../src/workbench-host/compose.mjs';
import { composeFromCheckout } from '../tools/workbench-host-check.mjs';
import { loadExperimentContributions, openExperiment } from '../src/workbench-experiments.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hostModuleUrl = new URL('../src/scene-worker-workbench-host.mjs', import.meta.url);
const hostApi = await import(hostModuleUrl).catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND' && error.url === hostModuleUrl.href) return {};
  throw error;
});

function walkLocalModuleClosure(entryRelPaths) {
  const visited = new Set();
  const queue = [...entryRelPaths];
  const importRe = /\b(?:import|export)\b[^'"]*?\bfrom\s*['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g;
  while (queue.length) {
    const rel = queue.shift().split(path.sep).join('/');
    if (visited.has(rel)) continue;
    visited.add(rel);
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs) || !/\.(mjs|js)$/.test(rel) || /\.bundle\.(mjs|js)$/.test(rel)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const match of text.matchAll(importRe)) {
      const spec = match[1] ?? match[2];
      if (!spec) continue;
      const resolved = path.relative(repoRoot, path.resolve(path.dirname(abs), spec)).split(path.sep).join('/');
      if (!visited.has(resolved)) queue.push(resolved);
    }
  }
  return visited;
}

test('worker Workbench host declares all 45 canonical members with honest availability and zero stage/page-family imports', async () => {
  assert.equal(typeof hostApi.createSceneWorkerWorkbenchHost, 'function', 'worker shell must export createSceneWorkerWorkbenchHost');
  assert.equal(typeof hostApi.workerWorkbenchHostAvailability, 'function', 'worker shell must export workerWorkbenchHostAvailability');

  const canonical = await composeFromCheckout(repoRoot);
  const canonicalPaths = Object.keys(canonical.members).sort();
  assert.equal(canonicalPaths.length, 45);

  const volumeCanvas = { style: { opacity: '1' } };
  const dummyOwner = {
    read: () => ({ ui: null }),
    canvases: { scene: { style: {} }, volume: volumeCanvas },
    flame: { read: () => ({ active: false, paused: null }), subscribe: () => () => {}, setPaused: async () => ({}) },
    editor: {
      particleQualityHost: { kind: 'quality-slot' },
      addObject: async () => ({ objectId: 'flame-emitter' }),
      select: async () => ({}),
      materials: {
        read: () => ({ recipes: [], bindings: [] }),
        create: async () => ({ recipeId: 'mat:1' }),
        edit: async () => ({ changed: true }),
      },
      edits: { subscribe: () => () => {} },
    },
    page: {
      request: () => ({ completion: Promise.resolve({ output: {} }) }),
    },
  };

  const host = hostApi.createSceneWorkerWorkbenchHost({
    owner: dummyOwner,
    workspace: { setMode() {} },
    setActiveTab() {},
  });

  const declared = workbenchHostMembers(host);
  assert.deepEqual(Object.keys(declared).sort(), canonicalPaths, 'worker host must carry the full canonical member declaration table');
  for (const memberPath of canonicalPaths) {
    assert.equal(declared[memberPath].kind, canonical.members[memberPath].kind, `kind parity for ${memberPath}`);
  }

  const availability = hostApi.workerWorkbenchHostAvailability(host);
  const expectedShellLocal = new Set(['controls.installNumberDrag', 'scene.enterWorkbench', 'scene.materials.subscribe']);
  for (const memberPath of canonicalPaths) {
    const row = availability[memberPath];
    assert.ok(row, `availability entry missing for ${memberPath}`);
    const shouldBeAvailable = crossesToWorker(canonical.members[memberPath]) || expectedShellLocal.has(memberPath);
    assert.equal(row.available, shouldBeAvailable, `availability mismatch for ${memberPath}`);
    if (!shouldBeAvailable) {
      assert.equal(typeof row.reason, 'string');
      assert.ok(row.reason.length > 0, `unavailable member ${memberPath} must state its reason`);
      const parts = memberPath.split('.');
      let parent = host;
      for (const seg of parts.slice(0, -1)) parent = parent[seg];
      const leaf = parts.at(-1);
      const desc = Object.getOwnPropertyDescriptor(parent, leaf);
      assert.ok(desc, `${memberPath} property must exist on composed worker host`);
      if (typeof desc.get === 'function') {
        assert.throws(() => parent[leaf], /unavailable in the worker editor/i, `${memberPath} getter must fail closed`);
      } else {
        await assert.rejects(
          async () => parent[leaf](),
          /unavailable in the worker editor/i,
          `${memberPath} method must fail closed`,
        );
      }
    }
  }

  // Preserves existing worker-specific owner capabilities for flame and optical-particles
  assert.equal(host.particleQualityHost, dummyOwner.editor.particleQualityHost);
  assert.equal(typeof host.flame.setPaused, 'function');
  assert.equal(typeof host.flame.subscribe, 'function');

  // Static module-closure check: worker and worker-page entries must never import stage.mjs or src/page/*
  const closure = walkLocalModuleClosure([
    'src/scene-worker-page-entry.mjs',
    'src/scene-worker-workbench-host.mjs',
    'src/scene-worker-scene-resources.mjs',
    'src/scene-worker-fire-resources.mjs',
  ]);
  assert.equal(closure.has('src/workbench-state/stage.mjs'), false, 'worker closure must never import stage.mjs');
  const pageFamilyImports = [...closure].filter(file => file.startsWith('src/page/'));
  assert.deepEqual(pageFamilyImports, [], 'worker closure must never import src/page/* modules');
});

test('synchronous revision-mirrored snapshots and worker operations round-trip through real worker scene and fire resources', async () => {
  assert.equal(typeof hostApi.createSceneWorkerWorkbenchHost, 'function');
  const { createSceneWorkerSceneResources } = await import('../src/scene-worker-scene-resources.mjs');
  const { createSceneWorkerFireResources } = await import('../src/scene-worker-fire-resources.mjs');
  const { createSceneLightingGraph } = await import('../src/scene-lighting-graph.mjs');

  let mirroredUi = null;
  const historyListeners = new Set();
  const applyUi = patch => {
    if (!patch) return;
    mirroredUi = { ...(mirroredUi ?? {}), ...structuredClone(patch) };
    for (const fn of historyListeners) fn();
  };

  let witnessMuted = false;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
  const liveControls = {
    resolution: 32,
    gridHeightRatio: 2,
    emitterSourceLaw: 'immersed-source',
    worldSmoke: 'off',
    toneMapping: 'aces',
    immersedCentreX: 0,
    immersedCentreY: -0.5,
    immersedCentreZ: 0,
    immersedRadius: 0.2,
    immersedYaw: 0,
    immersedPitch: 90,
  };
  const pmremTarget = () => ({ texture: new THREE.Texture(), dispose() {} });
  const retained = [];
  let sceneResources;
  const renderResources = {
    renderer: {
      info: { autoReset: false, frame: 0 },
      compileAsync: async () => {},
      toneMappingExposure: 1,
      samples: 4,
      getOutputBufferType: () => THREE.HalfFloatType,
      capabilities: { getMaxAnisotropy: () => 8 },
      isWebGPURenderer: true,
      hasFeature: () => false,
      getDrawingBufferSize: v => v.set(320, 240),
      library: { fromMaterial: m => m },
      backend: { get: () => ({ texture: 'depth' }) },
    },
    lighting: null,
    pmremGenerator: { fromEquirectangular: pmremTarget, fromScene: pmremTarget },
    async initializeRenderer() {},
    resize() {},
    initializeLighting() {
      this.lighting = createSceneLightingGraph({
        ...sceneResources.lightingOptions,
        THREE,
        scene,
        camera,
        renderer: this.renderer,
        retain: resource => retained.push(resource),
      });
      this.lighting.renderPipeline.render = () => {};
      return this.lighting;
    },
    async retireLighting() {
      while (retained.length) {
        await retained.at(-1).dispose?.();
        retained.pop();
      }
      this.lighting = null;
    },
    async retire() { await this.retireLighting(); },
  };
  sceneResources = createSceneWorkerSceneResources({
    THREE,
    scene,
    camera,
    viewport: () => ({ width: 320, height: 240, pixelRatio: 1 }),
    sharedGpu: { device: { queue: { submit() {}, onSubmittedWorkDone: async () => {} } } },
    payload: { location: { href: 'http://localhost/?scene_worker=1', search: '?scene_worker=1', hash: '' } },
    renderResources,
    services: { loadHDR: async () => null },
    createDomains: domainCtx => {
      const fire = createSceneWorkerFireResources({
        ...domainCtx,
        readFlameControls: () => ({ ...liveControls }),
        applyFlameControls: next => { Object.assign(liveControls, next); },
      }, {
        definitions: {},
        settingsLoader: {
          mapEdit: saved => ({ settings: structuredClone(saved), controls: { ...liveControls }, clamps: [] }),
        prepare: async () => ({
          settings: {
            domControls: {
              'volume-emitter-source-law': { value: 'immersed-source' },
              'volume-pressure-solver': { value: 'converged-open-top' },
              'volume-advection-scheme': { value: 'maccormack' },
              'volume-time-step': { value: 'uniform' },
              'volume-coverage-mode': { value: 'sources' },
              'volume-coverage-margin': { value: 0.15 },
              'volume-coverage-headroom': { value: 0.75 },
              'volume-coverage-lookahead': { value: 0.3 },
              'volume-coverage-interval': { value: 0.25 },
              'volume-coverage-activity-weight': { value: 1 },
              'volume-coverage-source-weight': { value: 1 },
              'volume-coverage-hysteresis': { value: 0.08 },
              'volume-adaptive-material': { value: false, rawValue: false },
              'volume-adaptive-budget': { value: 1 },
              'volume-adaptive-spread': { value: 1 },
              'volume-adaptive-max-detail': { value: 2 },
              'volume-adaptive-persistence': { value: 0.2 },
              'volume-adaptive-lookahead': { value: 1 },
              'volume-adaptive-reaction-weight': { value: 1 },
              'volume-adaptive-mixing-weight': { value: 1 },
              'volume-adaptive-thermal-weight': { value: 0.5 },
              'volume-adaptive-smoke-weight': { value: 0.25 },
            },
            rendererControls: {},
            presentationControls: {},
          },
          controls: {
            immersedCentreX: 0,
            immersedCentreY: -0.5,
            immersedCentreZ: 0,
            immersedRadius: 0.2,
            immersedYaw: 0,
            immersedPitch: 90,
            emitterSourceLaw: 'immersed-source',
          },
          presentation: 'on',
          warning: null,
          source: { presetId: 'vsp-' + 'c'.repeat(64), label: 'Kiln Starter' },
        }),
      },
        mountRadiance: async () => ({
          canRender: () => true,
          setGain() {},
          setSurfaceGain() {},
          setSurfaceScattering() {},
          setSmokeMode() {},
          setSourceSoftness() {},
          setDirections() {},
          setAngularPattern() {},
          dispose: async () => {},
        }),
      });
      class UncloneableGpuHandle {
        constructor() { this.fn = () => {}; }
      }
      fire.createFireLightFieldReceiverPass = base => ({
        outputNode: base,
        debugState: () => ({
          identity: 'world-position-fire-light-field-receiver-pass-v0',
          requested: true,
          status: 'mounted',
          witnessMuted,
          atlasGrid: new THREE.Vector3(8, 8, 8),
          lightField: { status: 'effective', rawGpuTexture: new UncloneableGpuHandle() },
        }),
        setWitnessMute(muted) { witnessMuted = Boolean(muted); return this.debugState(); },
        dispose() {},
      });
      return fire;
    },
  });

  const cmdCtx = () => ({
    requestId: 'req-1',
    signal: new AbortController().signal,
    assertCurrent() {},
    report: msg => { if (msg?.ui) applyUi(msg.ui); },
    withFrames: fn => fn(),
    commitForeground: async fn => {
      const value = fn();
      const ui = { ...sceneResources.projection(), ...sceneResources.readUi() };
      applyUi(ui);
      return { value, ui, mutationApplied: true, foregroundReceipt: { result: { sceneDrawn: false } } };
    },
  });

  await sceneResources.initialize(cmdCtx());
  const fakeVolume = {
    active: false,
    paused: false,
    sources: [],
    isActive() { return this.active; },
    async setActive(v) { this.active = Boolean(v); },
    isSimulationPaused() { return this.paused; },
    setSimulationPaused(v) { this.paused = Boolean(v); return { mutationApplied: true, value: { paused: this.paused } }; },
    setSceneCompositionPresentation() {},
    setVolumePrimitives() {},
    restoreWorldFrame() {},
    relocateOrdinaryDomain() {},
    setRaymarchSmokePresentationMode: mode => ({ effectiveMode: mode, fallbackReason: null }),
    setImmersedSources(list) { this.sources = structuredClone(list); },
    setSceneTransportConsumer() {},
    fineDomainBounds: () => ({ min: [-1, -1, -1], max: [1, 3, 1] }),
    fireIrradianceLightField: () => ({ debugState: () => ({ witnessMuted }) }),
    setControls() {},
  };
  await sceneResources.prepareVolume({ volume: fakeVolume, context: cmdCtx() });
  await sceneResources.attachVolume({ volume: fakeVolume, context: cmdCtx() });
  applyUi({ ...sceneResources.projection(), ...sceneResources.readUi() });

  const dispatchCommand = async (name, input = {}) => {
    const fn = sceneResources.foregroundCommands[name] ?? sceneResources.commands[name];
    assert.equal(typeof fn, 'function', `missing worker command ${name}`);
    const out = await fn(input, cmdCtx());
    applyUi({ ...sceneResources.projection(), ...sceneResources.readUi(), ...(out?.ui ?? out?.value?.ui ?? {}) });
    return out;
  };

  const volumeCanvas = { style: { opacity: '1' } };
  let enteredTab = null;
  let workspaceMode = 'authoring';
  const owner = {
    read: () => ({ ui: mirroredUi }),
    canvases: { scene: { style: {} }, volume: volumeCanvas },
    flame: {
      read: () => ({ ...(mirroredUi?.firePlayback ?? { active: false, paused: null }) }),
      subscribe: () => () => {},
      setPaused: paused => dispatchCommand('fire.pause', { paused }),
    },
    editor: {
      particleQualityHost: null,
      addObject: (kind, opts = {}) => dispatchCommand('scene.addObject', {
        ...opts,
        kind,
        camera: { position: [0, 1, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: 100 },
      }),
      select: ids => dispatchCommand('scene.select', { ids: [...ids], activeId: ids.at(-1) ?? null }),
      materials: {
        read: () => mirroredUi?.materials ?? { recipes: [], bindings: [] },
        create: input => dispatchCommand('scene.materialCreate', input),
        edit: (recipeId, patch) => dispatchCommand('scene.materialEdit', { recipeId, patch }),
      },
      edits: {
        subscribe: fn => { historyListeners.add(fn); return () => historyListeners.delete(fn); },
      },
    },
    page: {
      request: (name, input) => ({
        completion: dispatchCommand(name, input).then(output => ({ output })),
      }),
    },
  };

  const host = hostApi.createSceneWorkerWorkbenchHost({
    owner,
    workspace: { setMode: mode => { workspaceMode = mode; } },
    setActiveTab: tab => { enteredTab = tab; },
  });

  // 1. Initial synchronous snapshots
  assert.deepEqual(host.controls.transformSettings(), { orientation: 'world', pivot: 'median', explicit: true });
  assert.equal(host.scene.ground().height, -0.85);
  assert.equal(host.scene.ground().radius, 5);
  assert.equal(host.scene.ground().visible, true);
  assert.equal(host.rendering.readGI().mode, 'combined');
  assert.equal(host.rendering.readReflections().enabled, false);
  assert.equal(host.fire.read().authoredPresent, false);

  // 2. Rendering operations update synchronous snapshots immediately upon await
  await host.rendering.gi({ mode: 'gtao', gain: 3.5 });
  assert.equal(host.rendering.readGI().mode, 'gtao');
  assert.equal(host.rendering.readGI().gain, 3.5);

  await host.rendering.reflections({ enabled: true });
  assert.equal(host.rendering.readReflections().enabled, true);
  assert.equal(host.rendering.readReflections().settings.enabled, true);

  await host.rendering.muteFireLighting(true);
  assert.equal(host.rendering.readFireLighting().witnessMuted, true);
  await host.rendering.muteFireLighting(false);
  assert.equal(host.rendering.readFireLighting().witnessMuted, false);

  // 3. Fire operations (add -> read -> settings -> setEnabled -> coverage -> adaptiveMaterial -> setVisible -> select)
  const emitterId = await host.fire.add('vsp-' + 'c'.repeat(64));
  assert.equal(emitterId, 'flame-emitter');
  assert.equal(host.fire.read().authoredPresent, true);
  assert.equal(host.fire.read().emissionEnabled, true);
  assert.equal(host.fire.settings().source.presetId, 'vsp-' + 'c'.repeat(64));
  assert.equal(host.scene.isVisible('flame-emitter'), true);

  await host.fire.setEnabled(false);
  assert.equal(host.fire.read().emissionEnabled, false);
  await host.fire.setEnabled(true);
  assert.equal(host.fire.read().emissionEnabled, true);

  assert.equal(host.fire.coverage.read().options.margin, 0.15);
  await host.fire.coverage.set({ margin: 0.4 });
  assert.equal(host.fire.coverage.read().options.margin, 0.4);

  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);
  const adopted = await host.fire.adaptiveMaterial.adopt({ enabled: true, options: { budget: 1.75 } });
  assert.equal(adopted, true);
  assert.equal(host.fire.adaptiveMaterial.read().enabled, true);
  assert.equal(host.fire.adaptiveMaterial.read().options.budget, 1.75);
  const secondAdopt = await host.fire.adaptiveMaterial.adopt({ enabled: false });
  assert.equal(secondAdopt, false, 'adopt must not overwrite already-authored adaptive material settings');

  await host.fire.adaptiveMaterial.set({ enabled: false });
  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);
  await dispatchCommand('scene.undo');
  assert.equal(host.fire.adaptiveMaterial.read().enabled, true);
  assert.equal(host.fire.adaptiveMaterial.read().options.budget, 1.75);
  await dispatchCommand('scene.redo');
  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);

  await dispatchCommand('scene.undo'); // undo adaptiveMaterial.set
  await dispatchCommand('scene.undo'); // undo coverage.set({ margin: 0.4 })
  assert.equal(host.fire.coverage.read().options.margin, 0.15);
  await dispatchCommand('scene.redo');
  assert.equal(host.fire.coverage.read().options.margin, 0.4);
  await dispatchCommand('scene.redo');
  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);

  host.fire.setVisible(false);
  assert.equal(volumeCanvas.style.opacity, '0');
  host.fire.setVisible(true);
  assert.equal(volumeCanvas.style.opacity, '1');

  // 4. Scene transform, selection, materials subscribe, and enterWorkbench
  let subscribedCount = 0;
  const unsub = host.scene.materials.subscribe(() => { subscribedCount++; });
  await host.scene.setTransform('flame-emitter', { position: [0.25, -0.4, 0.1], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.deepEqual(host.fire.read().pose.position, [0.25, -0.4, 0.1]);
  assert.ok(subscribedCount > 0, 'materials.subscribe hears worker projection revisions');
  unsub();

  await host.scene.select(null);
  assert.deepEqual(mirroredUi.selection.ids, []);
  await host.fire.select();
  assert.deepEqual(mirroredUi.selection.ids, ['flame-emitter']);

  host.scene.enterWorkbench();
  assert.equal(workspaceMode, 'workbench');
  assert.equal(enteredTab, 'assets');
  assert.equal(typeof host.controls.installNumberDrag, 'function');

  await sceneResources.retire(cmdCtx());
});

test('worker experiment loader runs shared create({ host }) when worker:true has no bespoke createWorker factory', async () => {
  const entries = [
    { id: 'page-only', title: 'Page Only', moduleUrl: '/page-only' },
    { id: 'shared-host', title: 'Shared Host Study', moduleUrl: '/shared-host', worker: true },
    { id: 'bespoke-worker', title: 'Bespoke Worker Study', moduleUrl: '/bespoke-worker', worker: true },
  ];
  const definitions = await loadExperimentContributions(entries, {
    worker: true,
    loadModule: async url => {
      if (url === '/shared-host') {
        return {
          default: {
            id: 'shared-host',
            title: 'Shared Host Study',
            async create({ host }) {
              return {
                read: () => ({ giMode: host.rendering.readGI().mode }),
                operations: { setMode: mode => host.rendering.gi({ mode }) },
              };
            },
          },
        };
      }
      return {
        default: {
          id: 'bespoke-worker',
          title: 'Bespoke Worker Study',
          create() { assert.fail('bespoke createWorker must take precedence when present'); },
          createWorker({ host }) {
            return { read: () => ({ fromWorkerFactory: host.tag }), operations: {} };
          },
        },
      };
    },
  });

  await assert.rejects(openExperiment(definitions[0]), /unavailable in the worker viewport/i);

  let mode = 'gtao';
  const sharedInstance = await openExperiment(definitions[1], {
    host: { rendering: { readGI: () => ({ mode }), gi: async next => { mode = next.mode; } } },
  });
  assert.deepEqual(await sharedInstance.read(), { giMode: 'gtao' });
  await sharedInstance.invoke('setMode', 'combined');
  assert.deepEqual(await sharedInstance.read(), { giMode: 'combined' });

  const bespokeInstance = await openExperiment(definitions[2], { host: { tag: 'ok' } });
  assert.deepEqual(await bespokeInstance.read(), { fromWorkerFactory: 'ok' });
});
