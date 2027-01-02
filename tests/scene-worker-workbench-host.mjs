// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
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
import { crossesToWorker, live } from '../src/workbench-host/contract.mjs';
import { workbenchHostMembers } from '../src/workbench-host/compose.mjs';
import { composeFromCheckout } from '../tools/workbench-host-check.mjs';
import { loadExperimentContributions, openExperiment } from '../src/workbench-experiments.mjs';
import { captureSceneWorkerCamera, createSceneWorkerPage, mergeSceneWorkerUi } from '../src/scene-worker-page.mjs';
import { installSceneWorkerHost } from '../src/scene-worker-handoff.mjs';
import { createSceneWorkerRuntimeFactory } from '../src/scene-worker-runtime.mjs';
import { createWebGpuForegroundService } from '../webgpu-inference-kit/src/core.js';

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

function makeMiniDom() {
  const makeEl = (tag = 'div') => {
    const el = {
      tagName: String(tag).toUpperCase(),
      type: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      textContent: '',
      className: '',
      title: '',
      id: '',
      min: '',
      max: '',
      step: '',
      style: {},
      dataset: {},
      options: [],
      children: [],
      listeners: new Map(),
      attributes: new Map(),
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      addEventListener(type, fn) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = this.listeners.get(type);
        if (list) this.listeners.set(type, list.filter(f => f !== fn));
      },
      dispatchEvent(ev) {
        for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
      },
      click() {
        if (typeof this.onclick === 'function') return this.onclick();
        this.dispatchEvent({ type: 'click' });
      },
      append(...nodes) {
        for (const n of nodes) {
          const obj = typeof n === 'string' ? { nodeType: 3, textContent: n } : n;
          this.children.push(obj);
          if (this.tagName === 'SELECT' && obj?.tagName === 'OPTION') {
            this.options.push(obj);
            if (!this.value) this.value = obj.value;
          }
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.options = [];
        this.append(...nodes);
      },
      querySelectorAll(sel) {
        const out = [];
        const visit = node => {
          for (const child of node.children ?? []) {
            if (!child || typeof child !== 'object') continue;
            if (sel === 'button' && child.tagName === 'BUTTON') out.push(child);
            else if (sel === 'input[type="checkbox"]' && child.tagName === 'INPUT' && child.type === 'checkbox') out.push(child);
            else if (sel === '[data-setting]' && child.dataset?.setting !== undefined) out.push(child);
            else if (sel === '[data-toggle]' && child.dataset?.toggle !== undefined) out.push(child);
            else if (sel === '[data-coverage]' && child.dataset?.coverage !== undefined) out.push(child);
            else if (sel === '[role="status"]' && child.attributes?.get('role') === 'status') out.push(child);
            visit(child);
          }
        };
        visit(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] ?? null;
      },
      classList: { contains: () => false, add() {}, toggle() {} },
    };
    return el;
  };
  const doc = {
    activeElement: null,
    createElement: tag => {
      const el = makeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode: text => ({ nodeType: 3, textContent: String(text), ownerDocument: null }),
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  };
  return doc;
}

test('worker Workbench host composes canonical and additive declarations with honest availability and zero stage/page-family imports', async () => {
  assert.equal(typeof hostApi.createSceneWorkerWorkbenchHost, 'function', 'worker shell must export createSceneWorkerWorkbenchHost');
  assert.equal(typeof hostApi.workerWorkbenchHostAvailability, 'function', 'worker shell must export workerWorkbenchHostAvailability');

  const canonical = await composeFromCheckout(repoRoot);
  const canonicalPaths = Object.keys(canonical.members).sort();
  assert.ok(canonicalPaths.length >= 45);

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

  // Include canonical declarations PLUS a synthetic additive *.host.mjs member from another lane (e.g. scene.spotLight)
  const additiveDeclarations = {
    ...canonical.members,
    'scene.spotLight': { ...live('attaches a live spot-light rig on the page'), source: 'src/workbench-host/scene-spot-light.host.mjs' },
  };
  const host = hostApi.createSceneWorkerWorkbenchHost({
    owner: dummyOwner,
    workspace: { setMode() {} },
    setActiveTab() {},
    discoveredDeclarations: additiveDeclarations,
  });

  const expectedPaths = Object.keys(additiveDeclarations).sort();
  const declared = workbenchHostMembers(host);
  assert.deepEqual(Object.keys(declared).sort(), expectedPaths, 'worker host must carry canonical + additive declarations without editing a central pin');

  const availability = hostApi.workerWorkbenchHostAvailability(host);
  assert.equal(availability['controls.transformSettings'].fidelity, 'fixed-default');
  assert.equal(availability['fire.read'].fidelity, 'live');
  assert.equal(availability['scene.spotLight'].available, false);
  await assert.rejects(async () => host.scene.spotLight(), /unavailable in the worker editor/i);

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
        await assert.rejects(async () => parent[leaf](), /unavailable in the worker editor/i, `${memberPath} method must fail closed`);
      }
    }
  }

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

test('real MessageChannel handoff + runtime + worker page round-trips ordered & foreground replies, FineCoverageController, authored-adaptive history, and per-receiver mute state (WWH-01..WWH-06)', async t => {
  const { createSceneWorkerSceneResources } = await import('../src/scene-worker-scene-resources.mjs');
  const { createSceneWorkerFireResources } = await import('../src/scene-worker-fire-resources.mjs');
  const { createSceneLightingGraph } = await import('../src/scene-lighting-graph.mjs');

  const historyListeners = new Set();
  const playbackListeners = new Set();
  let lastPlayback = { active: false, paused: null };

  const liveControls = {
    resolution: 32,
    gridHeightRatio: 2,
    emitterSourceLaw: 'immersed-source',
    worldSmoke: 'on',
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
  const constructedReceivers = [];
  const relocatedFrames = [];
  const coverageSourceBox = { id: 'flame-emitter', lo: [0.8, 0.2, -0.1], hi: [1.2, 0.6, 0.1], weight: 1, authoredSupply: 's1' };
  let sceneResources = null;
  let workerObjects = null;

  const device = {
    queue: { submit() {}, onSubmittedWorkDone: async () => {} },
    destroy() {},
  };
  const shared = { device, adapter: {}, queue: device.queue };

  class UncloneableGpuHandle {
    constructor() { this.fn = () => {}; }
  }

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
      dispose() {},
    },
    lighting: null,
    pmremGenerator: { fromEquirectangular: pmremTarget, fromScene: pmremTarget, dispose() {} },
    async initializeRenderer() {},
    resize() {},
    initializeLighting() {
      this.lighting = createSceneLightingGraph({
        ...sceneResources.lightingOptions,
        THREE,
        scene: workerObjects.scene,
        camera: workerObjects.camera,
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

  const makeRuntime = createSceneWorkerRuntimeFactory({
    THREE,
    services: {
      requestDevice: async () => shared,
      createRenderResources: () => renderResources,
      kit: { createWebGpuForegroundService },
      createVolume: input => ({
        active: false,
        paused: false,
        sources: [],
        isActive() { return this.active; },
        async setActive(v) {
          this.active = Boolean(v);
          input.presentationSurface.setActive(this.active);
        },
        isSimulationPaused() { return this.paused; },
        setSimulationPaused(v) { this.paused = Boolean(v); return { mutationApplied: true, value: { paused: this.paused } }; },
        setSceneCompositionPresentation() {},
        setVolumePrimitives() {},
        restoreWorldFrame() {},
        relocateOrdinaryDomain(translate, _prims, scale) { relocatedFrames.push({ translate: [...translate], scale }); },
        setRaymarchSmokePresentationMode: mode => ({ effectiveMode: mode, fallbackReason: null }),
        setImmersedSources(list) { this.sources = structuredClone(list); },
        setSceneTransportConsumer() {},
        fineDomainBounds: () => ({ min: [-1, -1, -1], max: [1, 3, 1] }),
        fireIrradianceLightField: () => ({ debugState: () => ({}) }),
        fineCoverageInputs: () => ({
          status: 'active',
          frame: { translate: relocatedFrames.at(-1)?.translate ?? [0, 0, 0], scale: relocatedFrames.at(-1)?.scale ?? 1 },
          dims: [32, 64, 32],
          world: { lo: [-4, -1, -4], hi: [4, 7, 4] },
          sources: [coverageSourceBox],
          demand: [],
          demandStatus: 'not-requested',
        }),
        adaptiveMaterialState: () => ({
          effective: { leafBricks: 64, allocatedBricks: 72, capacity: 512, materialBytes: 1048576, estimatedCellWork: 4096, revision: 1, bricks: [] },
          error: null,
          rawHandle: new UncloneableGpuHandle(),
        }),
        configureAdaptiveMaterial() {},
        validateGridControls() {},
        emissiveCameraState: () => null,
        setControls() {},
        foregroundGpuContext: () => ({ device, queue: device.queue, renderer: 'ordinary-volume', productFrameOwner: 'prototype' }),
        renderSharedFrame: () => ({ flameDrawn: true }),
        dispose: async () => {},
      }),
    },
    createSceneResources: input => {
      workerObjects = { scene: input.scene, camera: input.camera };
      sceneResources = createSceneWorkerSceneResources({
        ...input,
        services: { loadHDR: async () => null },
        createDomains: domainCtx => {
          const fire = createSceneWorkerFireResources(domainCtx, {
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
                    'volume-coverage-interval': { value: 0 },
                    'volume-coverage-activity-weight': { value: 1 },
                    'volume-coverage-source-weight': { value: 1 },
                    'volume-coverage-hysteresis': { value: 0.05 },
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
                controls: { ...liveControls },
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
          // WWH-04: Each constructed receiver owns its OWN independent mute variable!
          fire.createFireLightFieldReceiverPass = base => {
            let localMuted = false;
            const pass = {
              get localMuted() { return localMuted; },
              outputNode: {
                ...base,
                setup: (...args) => base.setup?.(...args),
              },
              debugState: () => ({
                identity: 'world-position-fire-light-field-receiver-pass-v0',
                requested: true,
                status: 'mounted',
                witnessMuted: localMuted,
                atlasGrid: new THREE.Vector3(8, 8, 8),
                lightField: { status: 'effective', rawGpuTexture: new UncloneableGpuHandle() },
              }),
              setWitnessMute(muted) {
                localMuted = Boolean(muted);
                return this.debugState();
              },
              update() {},
              renderShadows() {},
              dispose() {},
            };
            constructedReceivers.push(pass);
            return pass;
          };
          return fire;
        },
      });
      return sceneResources;
    },
  });

  const { port1, port2 } = new MessageChannel();
  port1.terminate = () => {};
  const workerHost = installSceneWorkerHost({
    port: port2,
    createRuntime: input => makeRuntime({
      ...input,
      payload: {
        ...input.payload,
        sceneCanvas: {},
        volumeCanvas: { getContext() { return null; } },
        location: { href: 'http://localhost/?scene_worker=1&volume_light_field=1', search: '?scene_worker=1&volume_light_field=1', hash: '' },
      },
    }),
  });

  const makePageCanvas = () => ({
    style: { opacity: '1' },
    hidden: false,
    classList: { toggle() {} },
    transferControlToOffscreen: () => new ArrayBuffer(8),
  });
  const sceneCanvas = makePageCanvas();
  const volumeCanvas = makePageCanvas();
  const pageCamera = new THREE.PerspectiveCamera(45, 320 / 240, 0.1, 100);
  pageCamera.position.set(0, 1, 3);
  const pageTarget = new THREE.Vector3(0, 0, 0);
  let mirroredUi = null;
  let scheduledFrame = null;

  const page = createSceneWorkerPage({
    entryUrl: '/worker',
    createWorker: () => port1,
    sceneCanvas,
    volumeCanvas,
    readViewport: () => ({ width: 320, height: 240, pixelRatio: 1 }),
    readCamera: () => captureSceneWorkerCamera(pageCamera, pageTarget),
    readFlameControls: () => ({ ...liveControls }),
    initializePayload: {
      location: { href: 'http://localhost/?scene_worker=1&volume_light_field=1', search: '?scene_worker=1&volume_light_field=1', hash: '' },
    },
    applyUi: value => {
      const next = mergeSceneWorkerUi(mirroredUi, value);
      if (next === mirroredUi) return;
      mirroredUi = next;
      const currentPlayback = mirroredUi?.firePlayback ?? { active: false, paused: null };
      if (Boolean(currentPlayback.active) !== lastPlayback.active || currentPlayback.paused !== lastPlayback.paused) {
        lastPlayback = { active: Boolean(currentPlayback.active), paused: currentPlayback.paused };
        for (const fn of playbackListeners) fn();
      }
      if (Object.keys(value).some(k => ['objects', 'selection', 'groups', 'history', 'document'].includes(k))) {
        for (const fn of historyListeners) fn();
      }
    },
    // Hold RAF idle so ZERO frames run automatically during command round-trips!
    requestAnimationFrame: fn => { scheduledFrame = fn; return 1; },
    cancelAnimationFrame: () => { scheduledFrame = null; },
  });

  t.after(() => {
    page.disconnect();
    workerHost.disconnect();
    port1.close();
    port2.close();
  });

  await page.start();
  assert.equal(page.read().frameRequests, 0, 'RAF held idle: zero frames executed on startup');

  const sendWorkerRequest = (name, input = {}) => page.request(name, input).completion;

  let enteredTab = null;
  let workspaceMode = 'authoring';
  const owner = {
    read: () => ({ worker: page.read(), ui: mirroredUi }),
    canvases: { scene: sceneCanvas, volume: volumeCanvas },
    flame: {
      read: () => ({ ...(mirroredUi?.firePlayback ?? { active: false, paused: null }) }),
      subscribe: fn => { playbackListeners.add(fn); return () => playbackListeners.delete(fn); },
      setPaused: async paused => (await sendWorkerRequest('fire.pause', { paused })).output.value,
    },
    editor: {
      particleQualityHost: null,
      addObject: async (kind, opts = {}) => (await sendWorkerRequest('scene.addObject', {
        ...opts,
        kind,
        camera: captureSceneWorkerCamera(pageCamera, pageTarget),
      })).output,
      select: async ids => (await sendWorkerRequest('scene.select', { ids: [...ids], activeId: ids.at(-1) ?? null })).output,
      materials: {
        read: () => mirroredUi?.materials ?? { recipes: [], bindings: [] },
        create: async input => (await sendWorkerRequest('scene.materialCreate', input)).output,
        edit: async (recipeId, patch) => (await sendWorkerRequest('scene.materialEdit', { recipeId, patch })).output,
      },
      edits: {
        subscribe: fn => { historyListeners.add(fn); return () => historyListeners.delete(fn); },
      },
    },
    page,
  };

  const host = hostApi.createSceneWorkerWorkbenchHost({
    owner,
    workspace: { setMode: mode => { workspaceMode = mode; } },
    setActiveTab: tab => { enteredTab = tab; },
  });

  // WWH-04 part 1: Muting before Add Flame (no receiver constructed yet) keeps effective witnessMuted=false and witnessMuteRequested=true
  assert.equal(constructedReceivers.length, 0);
  const preFlameMuteResult = await host.rendering.muteFireLighting(true);
  assert.equal(Object.hasOwn(preFlameMuteResult, 'ui'), false, 'WWH-05: muteFireLighting must not leak transport {value,ui} envelope');
  assert.equal(host.rendering.readFireLighting().status, 'pass-not-constructed');
  assert.equal(host.rendering.readFireLighting().witnessMuted, false, 'WWH-04: unconstructed pass cannot claim effective witnessMuted=true');
  assert.equal(host.rendering.readFireLighting().witnessMuteRequested, true);

  // WWH-05 + WWH-01: Rendering operations return unwrapped domain objects (no {value, ui} envelope)
  const giResult = await host.rendering.gi({ mode: 'combined', gain: 3.5 });
  assert.equal(Object.hasOwn(giResult, 'ui'), false, 'WWH-05: rendering.gi must return GI settings directly without transport envelope');
  assert.equal(giResult.mode, 'combined');
  assert.equal(giResult.gain, 3.5);
  assert.equal(host.rendering.readGI().gain, 3.5);

  const reflResult = await host.rendering.reflections({ enabled: true });
  assert.equal(Object.hasOwn(reflResult, 'ui'), false, 'WWH-05: rendering.reflections must return reflection state directly');
  assert.equal(reflResult.enabled, true);

  // WWH-01: Add Flame ordered command MUST immediately update host.fire.read() with ZERO intervening frames!
  const emitterId = await host.fire.add('vsp-' + 'c'.repeat(64));
  assert.equal(emitterId, 'flame-emitter');
  assert.equal(host.fire.read().authoredPresent, true, 'WWH-01: immediate post-await snapshot after fire.add must have authoredPresent=true');
  assert.equal(host.fire.read().emissionEnabled, true);
  assert.equal(host.fire.read().source?.presetId, 'vsp-' + 'c'.repeat(64));
  assert.equal(host.fire.read().effectiveMode, 'immersed-source');
  assert.equal(host.fire.settings().source.presetId, 'vsp-' + 'c'.repeat(64));

  // WWH-04 part 2: Newly constructed receiver upon Add Flame inherits witnessMuteRequested=true, and cached graph switches keep active receiver synchronized!
  assert.ok(constructedReceivers.length >= 1, 'Add Flame on volume_light_field=1 route constructs receiver');
  assert.equal(constructedReceivers.at(-1).localMuted, true, 'WWH-04: newly mounted receiver must apply pre-requested mute');
  assert.equal(host.rendering.readFireLighting().witnessMuted, true);

  await host.rendering.gi({ mode: 'gtao' });
  assert.equal(constructedReceivers.length >= 2, true, 'switching GI mode constructs second display graph receiver');
  const combinedReceiver = constructedReceivers[0];
  const gtaoReceiver = constructedReceivers.at(-1);
  assert.equal(gtaoReceiver.localMuted, true);
  await host.rendering.muteFireLighting(false);
  assert.equal(gtaoReceiver.localMuted, false);
  assert.equal(host.rendering.readFireLighting().witnessMuted, false);
  // Switch back to cached Combined GI graph: combinedReceiver MUST be synchronized to unmuted (false)!
  await host.rendering.gi({ mode: 'combined' });
  assert.equal(combinedReceiver.localMuted, false, 'WWH-04: returning to cached Combined GI graph must unmute its cached receiver');
  assert.equal(host.rendering.readFireLighting().witnessMuted, false);

  // WWH-01 + Boolean ingress validation on fire.setEnabled / fire.setSourceEnabled
  await assert.rejects(() => host.fire.setEnabled('false'), /boolean/i);
  await assert.rejects(() => sendWorkerRequest('fire.setSourceEnabled', { enabled: 'false' }), /boolean/i);
  await assert.rejects(() => sendWorkerRequest('fire.setSourceEnabled', {}), /boolean/i);
  assert.equal(host.fire.read().emissionEnabled, true, 'rejected non-boolean setSourceEnabled must leave state unchanged');

  const disabledResult = await host.fire.setEnabled(false);
  assert.equal(disabledResult, false);
  assert.equal(host.fire.read().emissionEnabled, false, 'WWH-01: immediate post-await snapshot after fire.setEnabled(false) must read false');
  assert.equal(host.fire.read().injectionSuspended, true);
  await host.fire.setEnabled(true);
  assert.equal(host.fire.read().emissionEnabled, true);

  // WWH-01 + WWH-02 + WWH-05: Fine coverage set returns options directly, updates immediate snapshot with ZERO frames, and a real worker frame advances FineCoverageController!
  const covResult = await host.fire.coverage.set({ mode: 'sources', margin: 0.35 });
  assert.equal(covResult.margin, 0.35);
  assert.equal(host.fire.coverage.read().options.margin, 0.35, 'WWH-01: immediate post-await snapshot after fire.coverage.set');
  assert.equal(page.read().frameRequests, 0, 'WWH-01: all ordered & foreground post-await snapshots above updated with ZERO worker frames');

  // Now run ONE real worker frame across MessageChannel to verify FineCoverageController executes inside prepareFrame()
  assert.equal(typeof scheduledFrame, 'function');
  scheduledFrame();
  await new Promise(resolve => {
    const check = () => (page.read().frameCompletions >= 1 ? resolve() : setImmediate(check));
    check();
  });
  assert.equal(page.read().frameCompletions, 1);
  const covAfterFrame = host.fire.coverage.read();
  assert.ok(covAfterFrame.checks >= 1, 'WWH-02: real worker frame must advance FineCoverageController checks');
  assert.ok(covAfterFrame.moves >= 1, 'WWH-02: displaced source must trigger FineCoverageController domain relocation');
  assert.notDeepEqual(host.fire.read().domainTranslation, [0, 0, 0], 'WWH-02: domainTranslation must follow displaced source');

  // WWH-01 + WWH-03 + WWH-05: Adaptive material return values + authorship retained across flame removal -> Undo -> Redo!
  const adapEnabled = await host.fire.adaptiveMaterial.set({ enabled: true, options: { budget: 1.8 } });
  assert.equal(adapEnabled.enabled, true, 'WWH-05: adaptiveMaterial.set must return {enabled, options} directly');
  assert.equal(adapEnabled.options.budget, 1.8);
  assert.equal(host.fire.adaptiveMaterial.read().enabled, true, 'WWH-01: immediate post-await snapshot after adaptiveMaterial.set');

  // Remove the last flame emitter (retiring the fire field), then Undo removal, then test adopt({enabled: false})
  await sendWorkerRequest('scene.remove', { id: 'flame-emitter' });
  assert.equal(host.fire.read().authoredPresent, false);
  await sendWorkerRequest('scene.undo');
  assert.equal(host.fire.read().authoredPresent, true);
  assert.equal(host.fire.adaptiveMaterial.read().enabled, true);
  assert.equal(host.fire.adaptiveMaterial.read().options.budget, 1.8);
  const adoptAfterUndoEnabled = await host.fire.adaptiveMaterial.adopt({ enabled: false });
  assert.equal(adoptAfterUndoEnabled, false, 'WWH-03: restored authored enabled adaptiveMaterial must refuse adopt overwrite');
  assert.equal(host.fire.adaptiveMaterial.read().enabled, true);

  // Also cover explicit authored disabled state across remove -> Undo -> Redo -> Undo!
  await host.fire.adaptiveMaterial.set({ enabled: false });
  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);
  await sendWorkerRequest('scene.remove', { id: 'flame-emitter' });
  await sendWorkerRequest('scene.undo');
  await sendWorkerRequest('scene.redo');
  await sendWorkerRequest('scene.undo');
  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);
  const adoptAfterUndoDisabled = await host.fire.adaptiveMaterial.adopt({ enabled: true });
  assert.equal(adoptAfterUndoDisabled, false, 'WWH-03: restored authored disabled adaptiveMaterial must also refuse adopt overwrite');
  assert.equal(host.fire.adaptiveMaterial.read().enabled, false);

  // WWH-06: Exercise real Flame experiment (createWorker) subscriptions, error retention, and close/reopen visibility lifetime
  const flameModule = (await import('../experiments/flame.experiment.mjs')).default;
  const dom = makeMiniDom();
  const panel1 = dom.createElement('div');
  const exp1 = await openExperiment({ id: 'flame', title: 'Flame', create: ctx => flameModule.createWorker(ctx) }, { host });
  await exp1.mount({ root: panel1, document: dom });
  const checkboxes1 = panel1.querySelectorAll('input[type="checkbox"]');
  const sourceCb1 = checkboxes1.find(c => c.getAttribute('aria-label') === 'Flame source enabled');
  const visibleCb1 = checkboxes1.find(c => c.getAttribute('aria-label') === 'Flame layer visible');
  const statusEl1 = panel1.querySelector('[role="status"]');
  assert.equal(sourceCb1.checked, true);

  // Disable source via host, then Undo/Redo while playback stays unchanged: sourceCb1 MUST track every change!
  await host.fire.setEnabled(false);
  assert.equal(sourceCb1.checked, false, 'WWH-06: source checkbox must update when authoring/history changes while playback is unchanged');
  await sendWorkerRequest('scene.undo');
  assert.equal(sourceCb1.checked, true, 'WWH-06: source checkbox must update on Undo');

  // Force a failing setEnabled via temporary page failure and verify error text survives finally { sync() }!
  owner.page = { request: () => ({ completion: Promise.reject(new Error('Simulated source RPC rejection')) }) };
  try {
    sourceCb1.checked = false;
    await sourceCb1.onchange();
  } finally {
    owner.page = page;
  }
  assert.match(statusEl1.textContent, /Simulated source RPC rejection/, 'WWH-06: operation error must remain visible after sync()');

  // Hide fire layer, dispose experiment, and reopen: canvas opacity and read().visible must agree!
  visibleCb1.checked = false;
  await visibleCb1.onchange();
  assert.equal(volumeCanvas.style.opacity, '0');
  await exp1.dispose();

  const panel2 = dom.createElement('div');
  const exp2 = await openExperiment({ id: 'flame', title: 'Flame', create: ctx => flameModule.createWorker(ctx) }, { host });
  await exp2.mount({ root: panel2, document: dom });
  assert.equal((await exp2.read()).visible, volumeCanvas.style.opacity !== '0', 'WWH-06: reopened Flame experiment read().visible must match volumeCanvas opacity');
  assert.equal(volumeCanvas.style.opacity, '1');
  await exp2.dispose();

  // Real shared plain-data experiment (`material-hierarchy`) admitted by production catalogue and running unchanged `create({ host })` in worker mode!
  const catalogue = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(repoRoot)})
from server.workbench_experiments import discover_experiments, experiment_catalogue
mods = discover_experiments(${JSON.stringify(repoRoot)}, "experiments")
print(json.dumps(experiment_catalogue(${JSON.stringify(repoRoot)}, mods)))
`], { encoding: 'utf8' }));
  const matEntry = catalogue.find(e => e.id === 'material-hierarchy');
  assert.equal(matEntry?.worker, true, 'material-hierarchy must be admitted with worker: true in the production catalogue');
  const loadedWorkerDefs = await loadExperimentContributions([matEntry], {
    worker: true,
    loadModule: url => import(new URL('..' + url, import.meta.url)),
  });
  const matPanel = dom.createElement('div');
  const prevWin = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const matExp = await openExperiment(loadedWorkerDefs[0], { host });
    await matExp.mount({ root: matPanel, document: dom });
    const afterEnable = await matExp.invoke('setEnabled', true);
    assert.equal(afterEnable.enabled, true);
    const afterBudget = await matExp.invoke('setOptions', { budget: 2.2 });
    assert.equal(afterBudget.requested.budget, 2.2);
    assert.equal(host.fire.adaptiveMaterial.read().options.budget, 2.2);
    const afterCov = await matExp.invoke('setCoverage', { mode: 'sources', margin: 0.25 });
    assert.equal(afterCov.options.margin, 0.25);
    await matExp.dispose();
  } finally {
    globalThis.window = prevWin;
  }

  host.scene.enterWorkbench();
  assert.equal(workspaceMode, 'workbench');
  assert.equal(enteredTab, 'assets');

  await page.retire();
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
