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
                return {
                  identity: 'fire-light-field-witness-mute-v0',
                  muted: localMuted,
                  strength: localMuted ? 0 : 1,
                };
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
      select: async ids => (await sendWorkerRequest('scene.select', { ids: [...ids], activeId: ids.at(-1) ?? null, sceneGeneration: mirroredUi?.sceneGeneration ?? null })).output,
      materials: {
        read: () => mirroredUi?.materials ?? { recipes: [], bindings: [] },
        create: async input => (await sendWorkerRequest('scene.materialCreate', input)).output,
        edit: async (recipeId, patch, sceneGeneration) => (await sendWorkerRequest('scene.materialEdit', {
          recipeId,
          patch,
          ...(sceneGeneration !== undefined ? { sceneGeneration } : {}),
        })).output,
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
  assert.equal(host.fire.read().source, null);
  assert.equal(host.fire.read().effectiveMode, null);
  assert.equal(host.fire.read().basinSource?.presetId, 'vsp-' + 'c'.repeat(64));
  assert.equal(host.fire.read().authoredSourceLaw, 'immersed-source');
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
  assert.equal(host.fire.read().injectionSuspended, false, 'WWH-09: explicit authored disable is not out-of-bounds injection suspension');
  await host.fire.setEnabled(true);
  assert.equal(host.fire.read().emissionEnabled, true);

  // WWH-01 + WWH-02 + WWH-05 + WWH-11: Establish fresh baseline BEFORE displacing coverageSourceBox, then verify explicit frame advances checks/moves!
  const covResult = await host.fire.coverage.set({ mode: 'sources', margin: 0.35, lookahead: 0 });
  assert.equal(covResult.margin, 0.35);
  assert.equal(host.fire.coverage.read().options.margin, 0.35, 'WWH-01: immediate post-await snapshot after fire.coverage.set');
  assert.equal(page.read().frameRequests, 0, 'WWH-01: all ordered & foreground post-await snapshots above updated with ZERO worker frames');

  const covBaseline = host.fire.coverage.read();
  const framesBaseline = page.read().frameCompletions;
  coverageSourceBox.lo = [-2.0, 0.2, -0.1];
  coverageSourceBox.hi = [-1.6, 0.6, 0.1];
  coverageSourceBox.authoredSupply = 's2';

  // Run ONE real worker frame across MessageChannel and require increased checks/moves over the immediate baseline
  assert.equal(typeof scheduledFrame, 'function');
  scheduledFrame();
  await new Promise((resolve, reject) => {
    const check = () => {
      const st = page.read();
      if (st.phase === 'held' || st.error) return reject(new Error(`Worker frame failed: ${st.error ?? st.phase}`));
      if (st.frameCompletions > framesBaseline) return resolve();
      setImmediate(check);
    };
    check();
  });
  const covAfterFrame = host.fire.coverage.read();
  assert.ok(covAfterFrame.checks > covBaseline.checks, 'WWH-11: explicit worker frame must advance FineCoverageController checks beyond preceding baseline');
  assert.ok(covAfterFrame.moves > covBaseline.moves, 'WWH-11: newly displaced source must trigger a fresh FineCoverageController move beyond preceding baseline');
  assert.ok(host.fire.read().domainTranslation[0] < -1, 'WWH-02: domainTranslation must follow newly displaced source to negative X');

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

async function createRealPortWorkerHostFixture(t, { worldSmoke = 'on' } = {}) {
  const { createSceneWorkerSceneResources } = await import('../src/scene-worker-scene-resources.mjs');
  const { createSceneWorkerFireResources } = await import('../src/scene-worker-fire-resources.mjs');
  const { createSceneLightingGraph } = await import('../src/scene-lighting-graph.mjs');

  const historyListeners = new Set();
  const playbackListeners = new Set();
  let lastPlayback = { active: false, paused: null };
  let mirroredUi = null;
  let scheduledFrame = null;
  let observeHeader = false;
  let activeVolume = null;
  const relocatedFrames = [];
  const coverageSourceBox = { id: 'flame-emitter', lo: [0.8, 0.2, -0.1], hi: [1.2, 0.6, 0.1], weight: 1, authoredSupply: 's1' };

  const liveControls = {
    resolution: 32,
    gridHeightRatio: 2,
    emitterSourceLaw: 'immersed-source',
    worldSmoke,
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
  let sceneResources = null;
  let workerObjects = null;

  const device = {
    queue: { submit() {}, onSubmittedWorkDone: async () => {} },
    destroy() {},
  };
  const shared = { device, adapter: {}, queue: device.queue };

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

  const defaultPreparedSettings = () => ({
    domControls: {
      'volume-emitter-source-law': { value: 'immersed-source' },
      'volume-world-smoke': { value: liveControls.worldSmoke },
      'volume-pressure-solver': { value: 'converged-open-top' },
      'volume-advection-scheme': { value: 'maccormack' },
      'volume-time-step': { value: 'uniform' },
      'volume-coverage-mode': { value: 'sources' },
      'volume-coverage-margin': { value: 0.15 },
      'volume-coverage-headroom': { value: 0.75 },
      'volume-coverage-lookahead': { value: 0 },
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
  });

  const makeRuntime = createSceneWorkerRuntimeFactory({
    THREE,
    services: {
      requestDevice: async () => shared,
      createRenderResources: () => renderResources,
      kit: { createWebGpuForegroundService },
      createVolume: input => {
        activeVolume = {
          active: false,
          paused: false,
          sources: [],
          adaptiveOptions: null,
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
          worldFrame: () => null,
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
            sources: [structuredClone(coverageSourceBox)],
            demand: [],
            demandStatus: 'not-requested',
          }),
          observeAdaptiveMaterial(opts = {}) {
            if (Object.hasOwn(opts, 'header')) observeHeader = Boolean(opts.header);
          },
          adaptiveMaterialState: () => ({
            requested: activeVolume.adaptiveOptions,
            effective: activeVolume.adaptiveOptions ? {
              leafBricks: observeHeader ? 64 : null,
              allocatedBricks: observeHeader ? 72 : null,
              capacity: 512,
              materialBytes: 1048576,
              estimatedCellWork: 4096,
              revision: 1,
              bricks: [],
            } : null,
            error: null,
          }),
          configureAdaptiveMaterial(opts) { this.adaptiveOptions = opts; },
          validateGridControls() {},
          emissiveCameraState: () => null,
          setControls(next = {}) {
            if (Object.hasOwn(next, 'adaptiveMaterial')) this.adaptiveOptions = next.adaptiveMaterial;
          },
          foregroundGpuContext: () => ({ device, queue: device.queue, renderer: 'ordinary-volume', productFrameOwner: 'prototype' }),
          renderSharedFrame: () => ({ flameDrawn: true }),
          dispose: async () => {},
        };
        return activeVolume;
      },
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
              prepare: async (_target, planArg) => ({
                settings: planArg?.fireSettings ? structuredClone(planArg.fireSettings) : defaultPreparedSettings(),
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
          fire.createFireLightFieldReceiverPass = base => {
            let localMuted = false;
            const pass = {
              get localMuted() { return localMuted; },
              outputNode: { ...base, setup: (...args) => base.setup?.(...args) },
              debugState: () => ({
                identity: 'world-position-fire-light-field-receiver-pass-v0',
                requested: true,
                status: 'mounted',
                witnessMuted: localMuted,
              }),
              setWitnessMute(muted) {
                localMuted = Boolean(muted);
                return { identity: 'fire-light-field-witness-mute-v0', muted: localMuted, strength: localMuted ? 0 : 1 };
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
      const prevFields = mirroredUi?.fields;
      const next = mergeSceneWorkerUi(mirroredUi, value);
      if (next === mirroredUi) return;
      mirroredUi = next;
      const currentPlayback = mirroredUi?.firePlayback ?? { active: false, paused: null };
      if (Boolean(currentPlayback.active) !== lastPlayback.active || currentPlayback.paused !== lastPlayback.paused) {
        lastPlayback = { active: Boolean(currentPlayback.active), paused: currentPlayback.paused };
        for (const fn of playbackListeners) fn();
      }
      const fieldsChanged = Object.hasOwn(value, 'fields') && JSON.stringify(value.fields) !== JSON.stringify(prevFields);
      if (fieldsChanged || Object.keys(value).some(k => ['objects', 'selection', 'groups', 'history', 'document'].includes(k))) {
        for (const fn of historyListeners) fn();
      }
    },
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
  const send = (name, input = {}) => page.request(name, input).completion;
  const stepFrame = async () => {
    const before = page.read().frameCompletions;
    assert.equal(typeof scheduledFrame, 'function');
    scheduledFrame();
    await new Promise((resolve, reject) => {
      const check = () => {
        const st = page.read();
        if (st.phase === 'held' || st.error) return reject(new Error(`Worker frame failed: ${st.error ?? st.phase}`));
        if (st.frameCompletions > before) return resolve();
        setImmediate(check);
      };
      check();
    });
  };

  const owner = {
    read: () => ({ worker: page.read(), ui: mirroredUi }),
    canvases: { scene: sceneCanvas, volume: volumeCanvas },
    flame: {
      read: () => ({ ...(mirroredUi?.firePlayback ?? { active: false, paused: null }) }),
      subscribe: fn => { playbackListeners.add(fn); return () => playbackListeners.delete(fn); },
      setPaused: async paused => (await send('fire.pause', { paused })).output.value,
    },
    editor: {
      particleQualityHost: null,
      addObject: async (kind, opts = {}) => (await send('scene.addObject', {
        ...opts,
        kind,
        camera: captureSceneWorkerCamera(pageCamera, pageTarget),
      })).output,
      select: async ids => {
        const reply = await send('scene.select', { ids: [...ids], activeId: ids.at(-1) ?? null, sceneGeneration: mirroredUi?.sceneGeneration ?? null });
        return reply.output?.value ?? reply.output;
      },
      materials: {
        read: () => mirroredUi?.materials ?? { recipes: [], bindings: [] },
        create: async input => (await send('scene.materialCreate', input)).output,
        edit: async (recipeId, patch, sceneGeneration) => (await send('scene.materialEdit', {
          recipeId,
          patch,
          ...(sceneGeneration !== undefined ? { sceneGeneration } : {}),
        })).output,
      },
      edits: {
        subscribe: fn => { historyListeners.add(fn); return () => historyListeners.delete(fn); },
      },
    },
    page,
  };

  const host = hostApi.createSceneWorkerWorkbenchHost({ owner, workspace: { setMode() {} }, setActiveTab() {} });
  return {
    host,
    owner,
    page,
    send,
    stepFrame,
    liveControls,
    coverageSourceBox,
    readObserveHeader: () => observeHeader,
    readVolume: () => activeVolume,
    captureCamera: () => captureSceneWorkerCamera(pageCamera, pageTarget),
  };
}

test('WWH-07: document-relative host operations bind sceneGeneration at activation and reject across scene replacement without mutating replacement values or history', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));
  assert.equal(fx.owner.read().ui.sceneGeneration, 0);

  const captured = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;
  const replacementDoc = structuredClone(captured);
  const repEmitter = replacementDoc.objects.find(o => o.id === 'flame-emitter');
  repEmitter.transform.position = [0.75, -0.5, 0];
  repEmitter.emissionEnabled = true;

  // Queue document replacement AND immediately issue stale generation-0 edits before load settles!
  const loadHandle = fx.page.request('scene.loadFile', {
    file: new Blob([JSON.stringify(replacementDoc)], { type: 'application/json' }),
    sceneFile: 'replacement.kaminos.json',
  });
  const staleDisable = fx.host.fire.setEnabled(false);
  const staleBudget = fx.host.fire.adaptiveMaterial.set({ enabled: true, options: { budget: 4.5 } });
  const staleCoverage = fx.host.fire.coverage.set({ margin: 0.42 });
  const staleTransform = fx.host.scene.setTransform('flame-emitter', { position: [-0.4, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  for (const p of [staleDisable, staleBudget, staleCoverage, staleTransform]) p.catch(() => {});

  await loadHandle.completion;
  await Promise.allSettled([staleDisable, staleBudget, staleCoverage, staleTransform]);
  await assert.rejects(staleDisable, /replaced/i);
  await assert.rejects(staleBudget, /replaced/i);
  await assert.rejects(staleCoverage, /replaced/i);
  await assert.rejects(staleTransform, /replaced/i);

  assert.equal(fx.owner.read().ui.sceneGeneration, 1);
  assert.equal(fx.host.fire.read().emissionEnabled, true, 'replacement emitter enablement must remain untouched');
  assert.deepEqual(fx.host.fire.read().pose.position, [0.75, -0.5, 0], 'replacement emitter pose must remain untouched');
  assert.equal(fx.host.fire.adaptiveMaterial.read().enabled, false, 'replacement adaptiveMaterial must remain untouched');
  assert.equal(fx.host.fire.coverage.read().options.margin, 0.15, 'replacement coverage must remain untouched');
  assert.equal(fx.owner.read().ui.history.undoCount, 0, 'refused stale edits must record zero history entries on replacement');
  await fx.page.retire();
});

test('WWH-02 residual: automatic Fine coverage relocation updates mirrored fields transform across frames and respects active domain placement', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));
  await fx.host.scene.select('flame-field');
  await fx.host.fire.coverage.set({ mode: 'sources', lookahead: 0 });

  // Displace source after initial add and advance real frames without any authoring command
  const baselineCov = fx.host.fire.coverage.read();
  fx.coverageSourceBox.lo = [-2.0, 0.2, -0.1];
  fx.coverageSourceBox.hi = [-1.6, 0.6, 0.1];
  fx.coverageSourceBox.authoredSupply = 'displaced-1';
  await fx.stepFrame();
  await fx.stepFrame();

  const movedTranslation = fx.host.fire.read().domainTranslation;
  assert.ok(movedTranslation[0] < -1, 'Fine domain must relocate toward negative-X displaced source');
  assert.ok(fx.host.fire.coverage.read().moves > baselineCov.moves);

  const mirroredField = fx.owner.read().ui.fields?.find(f => f.id === 'flame-field');
  assert.ok(mirroredField?.transform, 'mirrored flame-field must carry transform');
  assert.deepEqual(
    mirroredField.transform.position,
    [movedTranslation[0], movedTranslation[1] + 1, movedTranslation[2]],
    'WWH-02 residual: frame reply must update mirrored flame-field transform without requiring an authoring command',
  );

  // Begin, preview, cancel, and re-begin/commit placement using the actual mirrored field transform!
  const begin1 = (await fx.send('scene.placement', {
    id: 'flame-field',
    phase: 'begin',
    sceneGeneration: fx.owner.read().ui.sceneGeneration,
    before: mirroredField.transform,
  })).output.value;
  assert.equal(typeof begin1.token, 'string');

  // While domain placement is active, automatic Fine coverage must hold with status 'editing' rather than fighting the user!
  fx.coverageSourceBox.lo = [1.8, 0.2, -0.1];
  fx.coverageSourceBox.hi = [2.2, 0.6, 0.1];
  fx.coverageSourceBox.authoredSupply = 'displaced-during-drag';
  const movesBeforeDragFrame = fx.host.fire.coverage.read().moves;
  await fx.stepFrame();
  assert.equal(fx.host.fire.coverage.read().status, 'editing');
  assert.equal(fx.host.fire.coverage.read().moves, movesBeforeDragFrame, 'FineCoverageController must not move domain during active @flame-domain placement');

  const previewPose = { position: [0.5, 1, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  await fx.send('scene.placement', { id: 'flame-field', phase: 'preview', token: begin1.token, pose: previewPose });
  await fx.send('scene.placement', { id: 'flame-field', phase: 'cancel', token: begin1.token });

  const afterCancelField = fx.owner.read().ui.fields.find(f => f.id === 'flame-field');
  const begin2 = (await fx.send('scene.placement', {
    id: 'flame-field',
    phase: 'begin',
    sceneGeneration: fx.owner.read().ui.sceneGeneration,
    before: afterCancelField.transform,
  })).output.value;
  await fx.send('scene.placement', { id: 'flame-field', phase: 'preview', token: begin2.token, pose: previewPose });
  await fx.send('scene.placement', { id: 'flame-field', phase: 'commit', token: begin2.token });
  assert.deepEqual(fx.host.fire.read().domainTranslation, [0.5, 0, 0]);
  await fx.page.retire();
});

test('WWH-05 residual: setTransform, select, materials.edit, and muteFireLighting return canonical domain values with zero transport envelope leakage', async t => {
  const fx = await createRealPortWorkerHostFixture(t);

  // Unconstructed mute returns standard error receipt without {ui}
  const preMute = await fx.host.rendering.muteFireLighting(true);
  assert.deepEqual(preMute, { error: 'fire-light-field-pass-not-constructed', witnessMuteRequested: true });

  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  // Mounted mute returns canonical fire-light-field-witness-mute-v0 receipt
  const unmutedReceipt = await fx.host.rendering.muteFireLighting(false);
  assert.deepEqual(unmutedReceipt, { identity: 'fire-light-field-witness-mute-v0', muted: false, strength: 1 });
  assert.equal(fx.host.rendering.readFireLighting().witnessMuted, false);

  // selection returns undefined (never {ui})
  const selectRes = await fx.host.scene.select('flame-emitter');
  assert.equal(selectRes, undefined);
  const fireSelectRes = await fx.host.fire.select();
  assert.equal(fireSelectRes, undefined);

  // setTransform returns the transformed object record (never {ui})
  const newPose = { position: [0.25, -0.4, 0.1], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const transformedRecord = await fx.host.scene.setTransform('flame-emitter', newPose);
  assert.equal(Object.hasOwn(transformedRecord ?? {}, 'ui'), false);
  assert.equal(transformedRecord?.id, 'flame-emitter');
  assert.deepEqual(transformedRecord?.transform?.position, [0.25, -0.4, 0.1]);

  // Add a procedural box mesh, create a material, and verify materials.edit returns applied material library (never {changed, ui, mutationApplied})
  const addedBox = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output;
  await fx.host.scene.select(addedBox.objectId);
  const recipeId = await fx.host.scene.materials.create({ objectId: addedBox.objectId });
  assert.equal(typeof recipeId, 'string');
  const editRes = await fx.host.scene.materials.edit(recipeId, { name: 'Kiln Brick Glaze' });
  assert.equal(Object.hasOwn(editRes ?? {}, 'ui'), false);
  assert.equal(Object.hasOwn(editRes ?? {}, 'mutationApplied'), false);
  assert.equal(editRes?.recipes?.find(r => r.id === recipeId)?.name, 'Kiln Brick Glaze');
  assert.equal(fx.host.scene.materials.read().recipes.find(r => r.id === recipeId)?.name, 'Kiln Brick Glaze');
  await fx.page.retire();
});

test('WWH-08: shared material-hierarchy requests and releases worker adaptive-material header observation on the normal sources route', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  // Initially unobserved even after enabling adaptive material directly
  assert.equal(fx.readObserveHeader(), false);

  const matModule = (await import('../experiments/material-hierarchy.experiment.mjs')).default;
  const dom = makeMiniDom();
  const panel = dom.createElement('div');
  const prevWin = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const matExp = await openExperiment(matModule, { host: fx.host });
    await matExp.mount({ root: panel, document: dom });

    await matExp.invoke('setEnabled', true);
    assert.equal(fx.readObserveHeader(), true, 'WWH-08: mounted material-hierarchy must request worker header observation');
    await fx.stepFrame();
    const observedRead = await matExp.read();
    assert.equal(observedRead.effective?.allocatedBricks, 72);
    assert.equal(observedRead.effective?.leafBricks, 64);

    // Disposing / switching experiments must release worker header observation
    await matExp.dispose();
    assert.equal(fx.readObserveHeader(), false, 'WWH-08: disposing material-hierarchy must release worker header observation');
  } finally {
    globalThis.window = prevWin;
  }
  await fx.page.retire();
});

test('WWH-09: worker fire.read derives injectionSuspended from actual source-domain admission with and without world-source supply', async t => {
  // Part 1: worldSmoke OFF — out-of-bounds suspends injection, authored disable does NOT report injectionSuspended
  const fxLocal = await createRealPortWorkerHostFixture(t, { worldSmoke: 'off' });
  await fxLocal.host.fire.add('vsp-' + 'c'.repeat(64));
  assert.equal(fxLocal.host.fire.read().emissionEnabled, true);
  assert.equal(fxLocal.host.fire.read().injectionSuspended, false);
  assert.equal(fxLocal.readVolume().sources[0]?.controls?.immersedSourceEnabled, true);
  assert.equal(fxLocal.host.fire.read().source, null, 'WWH-09: worker must not claim compiler descriptor receipt from basin reference');
  assert.equal(fxLocal.host.fire.read().effectiveMode, null, 'WWH-09: worker must not claim runtime effectiveMode receipt from authored control');

  // Move enabled source outside Fine domain [9, 0, 0] with worldSmoke off
  await fxLocal.host.scene.setTransform('flame-emitter', { position: [9, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  await fxLocal.stepFrame();
  assert.equal(fxLocal.host.fire.read().emissionEnabled, true);
  assert.equal(fxLocal.host.fire.read().injectionSuspended, true, 'WWH-09: out-of-bounds enabled source with worldSmoke off must report injectionSuspended=true');
  assert.equal(fxLocal.readVolume().sources[0]?.controls?.immersedSourceEnabled, false);

  // Return in-bounds and explicitly disable source: emissionEnabled=false, injectionSuspended=false
  await fxLocal.host.scene.setTransform('flame-emitter', { position: [0, -0.5, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  await fxLocal.host.fire.setEnabled(false);
  assert.equal(fxLocal.host.fire.read().emissionEnabled, false);
  assert.equal(fxLocal.host.fire.read().injectionSuspended, false);
  await fxLocal.page.retire();

  // Part 2: worldSmoke ON — source outside Fine domain [9, 0, 0] supplies world field without suspending injection
  const fxWorld = await createRealPortWorkerHostFixture(t, { worldSmoke: 'on' });
  await fxWorld.host.fire.add('vsp-' + 'c'.repeat(64));
  await fxWorld.host.scene.setTransform('flame-emitter', { position: [9, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  await fxWorld.stepFrame();
  assert.equal(fxWorld.host.fire.read().emissionEnabled, true);
  assert.equal(fxWorld.host.fire.read().injectionSuspended, false, 'WWH-09: world-source supply keeps injection active outside Fine box');
  assert.equal(fxWorld.readVolume().sources[0]?.controls?.immersedSourceEnabled, true);
  await fxWorld.page.retire();
});

test('WWH-10: switching away from material-hierarchy during an in-flight worker edit settles cleanly without false disposal errors while preserving accepted records', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  const matModule = (await import('../experiments/material-hierarchy.experiment.mjs')).default;
  const dom = makeMiniDom();
  const panel = dom.createElement('div');
  const recorded = [];
  const prevWin = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const matExp = await openExperiment(matModule, {
      host: fx.host,
      record: entry => recorded.push(entry),
    });
    await matExp.mount({ root: panel, document: dom });

    // Trigger an actual mounted input edit (budget = 2.3) and immediately dispose before worker reply returns!
    const budgetInput = panel.querySelectorAll('[data-setting]').find(el => el.dataset.setting === 'budget');
    assert.ok(budgetInput);
    const pendingInvoke = matExp.invoke('setOptions', { budget: 2.3 });
    pendingInvoke.catch(() => {});
    const disposePromise = matExp.dispose();

    const settledResult = await pendingInvoke;
    await disposePromise;
    assert.equal(settledResult.requested.budget, 2.3, 'WWH-10: accepted in-flight edit must resolve truthfully across disposal');
    assert.equal(fx.host.fire.adaptiveMaterial.read().options.budget, 2.3);
    assert.equal(recorded.some(r => r.kind === 'material-allocation.policy' && r.requested?.budget === 2.3), true, 'WWH-10: accepted edit record must not be skipped');

    // Also test a refused mounted edit overlapping immediate disposal
    const panel2 = dom.createElement('div');
    const matExp2 = await openExperiment(matModule, { host: fx.host });
    await matExp2.mount({ root: panel2, document: dom });
    const badInvoke = matExp2.invoke('setOptions', { maxDetail: 1.5 });
    badInvoke.catch(() => {});
    const dispose2 = matExp2.dispose();
    await assert.rejects(badInvoke, /maxDetail/i);
    await dispose2;
  } finally {
    globalThis.window = prevWin;
  }
  await fx.page.retire();
});

test('shared pure Workbench host declarations module feeds both page capability modules and worker host without a duplicated declaration table', async () => {
  const declMod = await import(new URL('../src/workbench-host/declarations.mjs', import.meta.url));
  assert.equal(typeof declMod.CANONICAL_HOST_DECLARATIONS, 'object');
  const canonical = await composeFromCheckout(repoRoot);
  assert.deepEqual(
    Object.keys(declMod.CANONICAL_HOST_DECLARATIONS).sort(),
    Object.keys(canonical.members).sort(),
    'shared declarations.mjs must match the checkout *.host.mjs composition 1-for-1',
  );
  const workerSource = fs.readFileSync(path.join(repoRoot, 'src/scene-worker-workbench-host.mjs'), 'utf8');
  assert.equal(workerSource.includes("const CANONICAL_DECLARATIONS ="), false, 'worker host must import shared declarations rather than carrying a duplicate table');
});
