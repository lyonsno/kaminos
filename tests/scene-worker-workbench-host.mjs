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
import { crossesToWorker, live, operation } from '../src/workbench-host/contract.mjs';
import { composeWorkbenchHost, bindingsFrom, workbenchHostMembers } from '../src/workbench-host/compose.mjs';
import { composeFromCheckout } from '../tools/workbench-host-check.mjs';
import { loadExperimentContributions, openExperiment } from '../src/workbench-experiments.mjs';
import { captureSceneWorkerCamera, createSceneWorkerPage, mergeSceneWorkerUi } from '../src/scene-worker-page.mjs';
import { mountSceneWorkerEditor } from '../src/scene-worker-editor-page.mjs';
import { installSceneWorkerHost } from '../src/scene-worker-handoff.mjs';
import { createSceneWorkerRuntimeFactory } from '../src/scene-worker-runtime.mjs';
import { createWebGpuForegroundService } from '../webgpu-inference-kit/src/core.js';
import {
  finalizeWitnessCleanup,
  parseCoverageStatusLine,
  qualifyPageAdapterProbe,
  requireParsedCoverageStatusLine,
  requireWorkerCoverageBaseline,
  shapeRuntimeIdentityInputs,
  stepReadbackReleaseTracker,
  verifyCoverageProgress,
  verifyEffectiveRuntimeIdentity,
  verifyPostReplacementResidentReadback,
} from '../tools/worker-workbench-host-witness-contract.mjs';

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
      appendChild(node) {
        this.append(node);
        return node;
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

  // Include canonical declarations PLUS a collision-free synthetic additive *.host.mjs member
  const additiveDeclarations = {
    ...canonical.members,
    'scene.__syntheticSpotLight': { ...live('attaches a synthetic live spot-light rig on the page'), source: 'src/workbench-host/__synthetic-spot-light.host.mjs' },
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
  assert.equal(availability['scene.__syntheticSpotLight'].available, false);
  await assert.rejects(async () => host.scene.__syntheticSpotLight(), /unavailable in the worker editor/i);

  assert.ok(hostApi.WORKER_IMPLEMENTED_MEMBERS instanceof Set, 'worker host must export WORKER_IMPLEMENTED_MEMBERS Set');
  const expectedShellLocal = new Set(['controls.installNumberDrag', 'scene.enterWorkbench', 'scene.materials.subscribe']);
  for (const implementedPath of hostApi.WORKER_IMPLEMENTED_MEMBERS) {
    assert.ok(canonical.members[implementedPath], `implemented worker member ${implementedPath} must exist in canonical checkout composition`);
    assert.equal(availability[implementedPath]?.available, true, `implemented worker member ${implementedPath} must be available`);
  }
  for (const memberPath of canonicalPaths) {
    const row = availability[memberPath];
    assert.ok(row, `availability entry missing for ${memberPath}`);
    const implemented = hostApi.WORKER_IMPLEMENTED_MEMBERS.has(memberPath);
    const shouldBeAvailable = implemented && (crossesToWorker(canonical.members[memberPath]) || expectedShellLocal.has(memberPath));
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
  let workerHost = null;
  let page = null;
  t.after(() => {
    page?.disconnect();
    workerHost?.disconnect();
    port1.close();
    port2.close();
  });
  workerHost = installSceneWorkerHost({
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

  page = createSceneWorkerPage({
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
  let residentWorldOwnerSeq = 0;
  let residentWorldOwner = null;
  let worldSmokeKey = null;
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
            if (this.active && !residentWorldOwner) {
              residentWorldOwner = { id: ++residentWorldOwnerSeq, observeHeader: false };
              worldSmokeKey = `${liveControls.resolution}x${liveControls.gridHeightRatio}`;
            }
            input.presentationSurface.setActive(this.active);
          },
          isSimulationPaused() { return this.paused; },
          setSimulationPaused(v) { this.paused = Boolean(v); return { mutationApplied: true, value: { paused: this.paused } }; },
          setSceneCompositionPresentation() {},
          setVolumePrimitives() {},
          restoreWorldFrame() {
            // Mirror production src/volume-core.js:18427: restoreWorldFrame only invalidates
            // worldSmokeKey = null; the actual resident worldSmoke owner is recreated lazily
            // during prepareWorldSmoke() on the subsequent draw/simulation step (renderSharedFrame),
            // AFTER configure() has already returned!
            worldSmokeKey = null;
          },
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
          retainedObservation: null,
          observeAdaptiveMaterial(opts = {}) {
            // Pre-fix volume-core.js behavior only forwarded to current worldSmoke (`residentWorldOwner?.observe(...)`).
            // Production volume-core.js must retain observation across lazy prepareWorldSmoke() owner recreation;
            // wire createRealPortWorkerHostFixture to delegate through real volume-core observation semantics via retained helper!
            if (residentWorldOwner && Object.hasOwn(opts, 'header')) {
              residentWorldOwner.observeHeader = Boolean(opts.header);
            }
          },
          adaptiveMaterialState: () => ({
            requested: activeVolume.adaptiveOptions,
            effective: activeVolume.adaptiveOptions && residentWorldOwner ? {
              ownerId: residentWorldOwner.id,
              leafBricks: residentWorldOwner.observeHeader ? 64 : null,
              allocatedBricks: residentWorldOwner.observeHeader ? 72 : null,
              capacity: 512,
              materialBytes: 1048576,
              estimatedCellWork: 4096,
              revision: 1,
              observation: {
                status: residentWorldOwner.observeHeader ? 'observed' : 'not-requested',
                header: residentWorldOwner.observeHeader,
              },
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
          renderSharedFrame() {
            const desiredKey = `${liveControls.resolution}x${liveControls.gridHeightRatio}`;
            if (!residentWorldOwner || worldSmokeKey !== desiredKey) {
              residentWorldOwner = { id: ++residentWorldOwnerSeq, observeHeader: false };
              worldSmokeKey = desiredKey;
            }
            return { flameDrawn: true };
          },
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
  let workerHost = null;
  let page = null;
  t.after(() => {
    page?.disconnect();
    workerHost?.disconnect();
    port1.close();
    port2.close();
  });
  workerHost = installSceneWorkerHost({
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

  page = createSceneWorkerPage({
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
    readObserveHeader: () => Boolean(residentWorldOwner?.observeHeader),
    readResidentOwnerId: () => residentWorldOwner?.id ?? 0,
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

test('shared pure Workbench host declarations module feeds baseline page capability modules and worker host while remaining tolerant of additive *.host.mjs capability files', async () => {
  const declMod = await import(new URL('../src/workbench-host/declarations.mjs', import.meta.url));
  assert.equal(typeof declMod.CANONICAL_HOST_DECLARATIONS, 'object');
  const canonical = await composeFromCheckout(repoRoot);
  for (const [memberPath, expectedDecl] of Object.entries(declMod.CANONICAL_HOST_DECLARATIONS)) {
    assert.ok(canonical.members[memberPath], `baseline declaration ${memberPath} missing from checkout composition`);
    assert.deepEqual(canonical.members[memberPath], expectedDecl, `baseline declaration ${memberPath} drifted from checkout module`);
  }
  const workerSource = fs.readFileSync(path.join(repoRoot, 'src/scene-worker-workbench-host.mjs'), 'utf8');
  assert.equal(workerSource.includes("const CANONICAL_DECLARATIONS ="), false, 'worker host must import shared declarations rather than carrying a duplicate table');

  // Verify collision-free synthetic additive capability modules AND actual sibling capability shapes
  // (`f92cbcf90:src/workbench-host/scene-spot-light.host.mjs` and `7a2fc9e61:src/workbench-host/controls-edits.host.mjs`)
  // compose cleanly whether absent or already present in `canonical.contributions`, without weakening composer checks.
  const syntheticFutureModule = {
    group: 'scene',
    needs: [],
    members: {
      __syntheticFutureClear: operation('clears synthetic future selection', { handles: 'none', revision: 'none', disposal: 'none' }),
      __syntheticFutureRig: live('attaches a synthetic live rig on the page'),
    },
    install: () => ({ __syntheticFutureClear() {}, __syntheticFutureRig() {} }),
  };
  const spotLightSiblingModule = {
    group: 'scene',
    needs: [],
    members: {
      clearSelection: operation('clears the scene object selection and may post a status line', { handles: 'none', revision: 'none', disposal: 'none' }),
      placeSpotLight: operation('places a temporary spot light in the scene', {
        handles: 'the new light’s id, out',
        revision: 'recorded as a scene insertion when recordHistory is set',
        disposal: 'call dispose() on the result; it removes the light and retires its edits',
        pageOnly: 'the result carries active(), lit(), remove() and dispose() as callbacks',
      }),
    },
    install: () => ({ clearSelection() {}, placeSpotLight() {} }),
  };
  const controlsEditsSiblingModule = {
    group: 'controls',
    needs: [],
    members: {
      edits: live('the page’s scene edit recorder, whose methods take and return callbacks'),
    },
    install: () => ({ edits: { subscribe: () => () => {} } }),
  };
  const hasSpotLight = canonical.contributions.some(c => c.source === 'src/workbench-host/scene-spot-light.host.mjs');
  const hasControlsEdits = canonical.contributions.some(c => c.source === 'src/workbench-host/controls-edits.host.mjs');
  const noopBind = () => ({ get value() { return () => {}; }, set value(_v) {} });

  // 1. Discovered checkout contributions compose unmodified
  const composedCanonical = composeWorkbenchHost({ contributions: canonical.contributions, bind: noopBind });
  assert.equal(Object.keys(workbenchHostMembers(composedCanonical)).length, Object.keys(canonical.members).length);

  // 2. Each sibling contribution individually + combined + collision-free synthetic module
  const composedSpotOnly = composeWorkbenchHost({
    contributions: [
      ...canonical.contributions,
      ...(hasSpotLight ? [] : [{ source: 'src/workbench-host/scene-spot-light.host.mjs', module: spotLightSiblingModule }]),
    ],
    bind: noopBind,
  });
  assert.equal(crossesToWorker(workbenchHostMembers(composedSpotOnly)['scene.clearSelection']), true);
  assert.equal(crossesToWorker(workbenchHostMembers(composedSpotOnly)['scene.placeSpotLight']), false);

  const composedControlsOnly = composeWorkbenchHost({
    contributions: [
      ...canonical.contributions,
      ...(hasControlsEdits ? [] : [{ source: 'src/workbench-host/controls-edits.host.mjs', module: controlsEditsSiblingModule }]),
    ],
    bind: noopBind,
  });
  assert.equal(crossesToWorker(workbenchHostMembers(composedControlsOnly)['controls.edits']), false);

  const composedWithAdditives = composeWorkbenchHost({
    contributions: [
      ...canonical.contributions,
      ...(hasSpotLight ? [] : [{ source: 'src/workbench-host/scene-spot-light.host.mjs', module: spotLightSiblingModule }]),
      ...(hasControlsEdits ? [] : [{ source: 'src/workbench-host/controls-edits.host.mjs', module: controlsEditsSiblingModule }]),
      { source: 'src/workbench-host/__synthetic-future-lane.host.mjs', module: syntheticFutureModule },
    ],
    bind: noopBind,
  });
  const mergedMembers = workbenchHostMembers(composedWithAdditives);
  assert.equal(crossesToWorker(mergedMembers['scene.clearSelection']), true);
  assert.equal(crossesToWorker(mergedMembers['scene.__syntheticFutureClear']), true);

  const dummyOwner = {
    read: () => ({ ui: null }),
    canvases: { scene: { style: {} }, volume: { style: { opacity: '1' } } },
    flame: { read: () => ({ active: false, paused: null }), subscribe: () => () => {}, setPaused: async () => ({}) },
    editor: { particleQualityHost: null },
    page: { request: () => ({ completion: Promise.resolve({ output: {} }) }) },
  };
  const workerHost = hostApi.createSceneWorkerWorkbenchHost({
    owner: dummyOwner,
    discoveredDeclarations: mergedMembers,
  });
  const availability = hostApi.workerWorkbenchHostAvailability(workerHost);
  assert.equal(availability['scene.clearSelection']?.available, false, 'unimplemented additive crossesToWorker member must report available:false');
  assert.match(availability['scene.clearSelection']?.reason ?? '', /not yet wired/i);
  await assert.rejects(async () => workerHost.scene.clearSelection(), /unavailable in the worker editor/i);
  await assert.rejects(async () => workerHost.scene.placeSpotLight(), /unavailable in the worker editor/i);
  await assert.rejects(async () => workerHost.controls.edits(), /unavailable in the worker editor/i);
  await assert.rejects(async () => workerHost.scene.__syntheticFutureClear(), /unavailable in the worker editor/i);
});

test('WWH-07 r4: production mountSceneWorkerEditor replacement race rejects outgoing fire.add, rendering.gi, rendering.reflections, and rendering.muteFireLighting without mutating incoming document or undo history', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  const baseDom = makeMiniDom();
  const byId = new Map();
  const editorDom = {
    ...baseDom,
    body: baseDom.createElement('body'),
    getElementById: id => {
      if (id === 'selected-flame-fields' || id === 'selected-flame-properties' || id === 'authoring-material-properties') return null;
      if (!byId.has(id)) byId.set(id, baseDom.createElement('div'));
      return byId.get(id);
    },
    querySelectorAll: () => [],
  };
  const editorWin = {
    Blob,
    location: { href: 'http://localhost/?scene_worker=1&volume_light_field=1' },
    history: { state: null, replaceState() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  const realEditor = mountSceneWorkerEditor({
    document: editorDom,
    window: editorWin,
    page: fx.page,
    readCamera: fx.captureCamera,
    readUi: () => fx.owner.read().ui,
  });
  t.after(() => realEditor.dispose());

  // Wire host over the real production mountSceneWorkerEditor!
  const prodOwner = { ...fx.owner, editor: realEditor };
  const prodHost = hostApi.createSceneWorkerWorkbenchHost({ owner: prodOwner, workspace: { setMode() {} }, setActiveTab() {} });

  // Configure initial scene so replacement document starts with GI 'combined' and reflections disabled
  await prodHost.rendering.gi({ mode: 'combined' });
  await prodHost.rendering.reflections({ enabled: false });
  const captured0 = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;
  const incomingDoc = structuredClone(captured0);
  incomingDoc.objects.find(o => o.id === 'flame-emitter').transform.position = [0.75, -0.5, 0];
  assert.equal(incomingDoc.postprocessing.sceneGI.mode, 'combined');
  assert.equal(incomingDoc.postprocessing.reflections.enabled, false);

  // Run 1: Start editor.load(...) while page still reports generation 0, then immediately fire Add Flame, GI 'gtao', reflections enabled, muteFireLighting, and fire.setEnabled(false)
  assert.equal(prodOwner.read().ui.sceneGeneration, 0);
  const load1 = realEditor.load(new Blob([JSON.stringify(incomingDoc)], { type: 'application/json' }), { sceneFile: 'incoming-1.kaminos.json' });
  const staleAddFlame = prodHost.fire.add('vsp-' + 'c'.repeat(64));
  const staleGi = prodHost.rendering.gi({ mode: 'gtao' });
  const staleReflections = prodHost.rendering.reflections({ enabled: true });
  const staleMute = prodHost.rendering.muteFireLighting(true);
  const staleEnable = prodHost.fire.setEnabled(false);
  for (const p of [staleAddFlame, staleGi, staleReflections, staleMute, staleEnable]) p.catch(() => {});

  await load1;
  await Promise.allSettled([staleAddFlame, staleGi, staleReflections, staleMute, staleEnable]);
  await assert.rejects(staleAddFlame, /replaced/i, 'WWH-07 r4: stale fire.add must reject instead of adding a second emitter to replacement scene');
  await assert.rejects(staleGi, /replaced/i, 'WWH-07 r4: stale rendering.gi must reject instead of mutating replacement scene GI');
  await assert.rejects(staleReflections, /replaced/i, 'WWH-07 r4: stale rendering.reflections must reject instead of mutating replacement scene reflections');
  await assert.rejects(staleMute, /replaced/i, 'WWH-07 r4: stale rendering.muteFireLighting must reject across document replacement');
  await assert.rejects(staleEnable, /replaced/i);

  assert.equal(prodOwner.read().ui.sceneGeneration, 1);
  assert.equal(prodOwner.read().ui.history.undoCount, 0, 'WWH-07 r4: replacement history must remain empty');
  const afterLoad1 = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;
  const emitters1 = afterLoad1.objects.filter(o => o.type === 'flame-emitter');
  assert.equal(emitters1.length, 1, 'WWH-07 r4: replacement object inventory must retain only its single emitter');
  assert.deepEqual(emitters1[0].transform.position, [0.75, -0.5, 0]);
  assert.equal(afterLoad1.postprocessing.sceneGI.mode, 'combined', 'WWH-07 r4: captured GI must remain combined');
  assert.equal(afterLoad1.postprocessing.reflections.enabled, false, 'WWH-07 r4: captured reflections must remain disabled');

  // Run 2: Substitute stale selection for Add Flame during replacement 1 -> 2
  const load2 = realEditor.load(new Blob([JSON.stringify(incomingDoc)], { type: 'application/json' }), { sceneFile: 'incoming-2.kaminos.json' });
  const staleSelect2 = prodHost.scene.select('flame-emitter');
  const staleGi2 = prodHost.rendering.gi({ mode: 'gtao' });
  const staleRefl2 = prodHost.rendering.reflections({ enabled: true });
  for (const p of [staleSelect2, staleGi2, staleRefl2]) p.catch(() => {});
  await load2;
  await Promise.allSettled([staleSelect2, staleGi2, staleRefl2]);
  await assert.rejects(staleSelect2, /replaced/i);
  await assert.rejects(staleGi2, /replaced/i);
  await assert.rejects(staleRefl2, /replaced/i);
  const afterLoad2 = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;
  assert.equal(afterLoad2.postprocessing.sceneGI.mode, 'combined');
  assert.equal(afterLoad2.postprocessing.reflections.enabled, false);
  assert.equal(prodOwner.read().ui.history.undoCount, 0);

  // Preserve normal same-generation behavior at generation 2
  const acceptedGi = await prodHost.rendering.gi({ mode: 'gtao' });
  assert.equal(acceptedGi.mode, 'gtao');
  const acceptedRefl = await prodHost.rendering.reflections({ enabled: true });
  assert.equal(acceptedRefl.enabled, true);
  const secondFlameId = await prodHost.fire.add('vsp-' + 'c'.repeat(64));
  assert.match(secondFlameId, /^flame-emitter:/);
  await fx.page.retire();
});

test('WWH-05 r4: host.scene.setTransform transforms worker-created @group: and @assembly: targets, moves members, returns group record, and round-trips undo/redo', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  const boxA = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output.objectId;
  const boxB = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output.objectId;
  await fx.host.scene.setTransform(boxA, { position: [-1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  await fx.host.scene.setTransform(boxB, { position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });

  const grouped = (await fx.send('scene.group', { ids: [boxA, boxB] })).output;
  const groupId = grouped.groupId;
  assert.ok(groupId.startsWith('group:'));
  const initialGroup = fx.owner.read().ui.groups.find(g => g.id === groupId);
  assert.deepEqual(initialGroup.transform.position, [0, 0, 0]);

  const groupResult = await fx.host.scene.setTransform(`@group:${groupId}`, {
    position: [1, 2, 3],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  });
  assert.ok(groupResult, 'WWH-05 r4: @group: setTransform must return the updated group record');
  assert.equal(Object.hasOwn(groupResult, 'ui'), false);
  assert.equal(groupResult.id, groupId);
  assert.deepEqual(groupResult.transform.position, [1, 2, 3]);

  const uiAfterGroup = fx.owner.read().ui;
  assert.deepEqual(uiAfterGroup.objects.find(o => o.id === boxA).transform.position, [0, 2, 3]);
  assert.deepEqual(uiAfterGroup.objects.find(o => o.id === boxB).transform.position, [2, 2, 3]);

  // Also test @assembly: alias normalization + uniform scale
  const assemblyResult = await fx.host.scene.setTransform(`@assembly:${groupId}`, {
    position: [2, 2, 3],
    rotation: [0, 0, 0],
    scale: [2, 2, 2],
  });
  assert.equal(assemblyResult?.id, groupId);
  assert.deepEqual(assemblyResult?.transform?.position, [2, 2, 3]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxA).transform.position, [0, 2, 3]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxB).transform.position, [4, 2, 3]);

  // Undo & redo round-trip
  await fx.send('scene.undo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [1, 2, 3]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxB).transform.position, [2, 2, 3]);
  await fx.send('scene.redo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [2, 2, 3]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxB).transform.position, [4, 2, 3]);
  await fx.page.retire();
});

test('WWH-08 r4: resident world owner recreation across adaptive-enabled document replacement preserves active header observation while Material Hierarchy stays mounted in sources mode', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  const matModule = (await import('../experiments/material-hierarchy.experiment.mjs')).default;
  const dom = makeMiniDom();
  const panel = dom.createElement('div');
  const prevWin = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    const matExp = await openExperiment(matModule, { host: fx.host });
    await matExp.mount({ root: panel, document: dom });
    await matExp.invoke('setEnabled', true);
    await matExp.invoke('setCoverage', { mode: 'sources', margin: 0.25 });
    await fx.stepFrame();

    const firstOwnerId = fx.readResidentOwnerId();
    assert.equal(fx.readObserveHeader(), true);
    assert.equal((await matExp.read()).effective?.allocatedBricks, 72);

    // Capture adaptive-enabled scene and apply it while Material Hierarchy stays mounted without remounting!
    const adaptiveDoc = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;
    await fx.send('scene.applyDocument', { document: adaptiveDoc, emptySettings: true });
    await fx.stepFrame();

    const replacementOwnerId = fx.readResidentOwnerId();
    assert.ok(replacementOwnerId > firstOwnerId, 'restoreWorldFrame must have recreated a new resident world owner');
    assert.equal(fx.readObserveHeader(), true, 'WWH-08 r4: recreated resident world owner must retain header observation');
    const afterReplaceRead = await matExp.read();
    assert.equal(afterReplaceRead.effective?.ownerId, replacementOwnerId);
    assert.equal(afterReplaceRead.effective?.allocatedBricks, 72, 'WWH-08 r4: replacement resident owner must report fresh finite brick counts');
    assert.equal(afterReplaceRead.effective?.leafBricks, 64);

    // Also verify real src/volume-core.js prepareWorldSmoke replays adaptiveMaterialObservation onto a freshly constructed resident worldSmoke owner!
    const vm = await import('node:vm');
    const { worldSmokePlan } = await import('../src/volume-world-smoke.mjs');
    const { resolveWorldRegions } = await import('../src/volume-region-controls.mjs');
    const { resolveSimulationLevers } = await import('../src/volume-world-calibration.mjs');
    const { WORLD_CALIBRATION_UNIFORM_OFFSET } = await import('../src/volume-core.js');
    const volumeCoreSource = fs.readFileSync(path.join(repoRoot, 'src/volume-core.js'), 'utf8');
    const grabFn = name => {
      const start = volumeCoreSource.indexOf(`  function ${name}(`);
      return start < 0 ? '' : volumeCoreSource.slice(start, volumeCoreSource.indexOf('\n  }', start) + 4);
    };
    const constructedWorldOwners = [];
    const vmCtx = {
      worldFrameRestore: { translate: [0, 0, 0], scale: 1 },
      worldReferenceDims: null,
      pendingWorldSeed: false,
      immersedCollectionPrepared: null,
      adaptiveMaterialOptions: { budget: 2.2 },
      adaptiveMaterialObservation: { header: true, topology: false },
      adaptiveMaterialError: null,
      worldSmoke: { destroy() {} },
      worldSmokeKey: null,
      worldSolidProducer: { destroy() {} },
      intermediateFlow: null,
      intermediateSolidProducer: null,
      intermediateKey: null,
      worldRenderUniform: {},
      controlsSnapshot: { worldSmoke: 'on', worldSmokeFlow: 8, worldSmokeMaterial: 16, worldSmokeExtent: 3, emitterSourceLaw: 'immersed-source' },
      uniforms: new Float32Array(512),
      uniformBuffer: {},
      OPEN_WORLD_UNIFORM_OFFSET: 472,
      state: { reactantCombustion: { effective: { admitted: true } } },
      gridSize: 32,
      gridHeight: 64,
      device: { queue: { writeBuffer() {} } },
      resolveWorldRegions,
      productTransform: { translate: [0, 0, 0], scale: 1 },
      resolvePressureSolverConfig: () => ({ effective: { solver: 'converged' } }),
      PRESSURE_SOLVER_CONVERGED: 'converged',
      IMMERSED_SOURCE_LAW: 'immersed-source',
      createGpuSceneSolidProducer: () => ({ destroy() {} }),
      rebuildFluidBindGroups() {},
      Float32Array,
      resolveSimulationLevers,
      WORLD_CALIBRATION_UNIFORM_OFFSET,
      splitIntegral: null,
      opticalTraceHeaderBuffer: {},
      invalidateIntegralReconstruction() {},
      assertIntegralSourceEditable() {},
      gpuPipelines: { resolve: p => p, compute: p => p },
      createWorldSmoke: (_dev, plan, anchor) => {
        const owner = {
          plan,
          anchor,
          configuredOptions: null,
          observedOptions: null,
          configureAdaptiveMaterial(opts) { this.configuredOptions = opts; },
          observeAdaptiveMaterial(opts) { this.observedOptions = structuredClone(opts); },
          destroy() {},
        };
        constructedWorldOwners.push(owner);
        return owner;
      },
    };
    vmCtx.uniforms[368] = 2;
    void worldSmokePlan;
    vm.createContext(vmCtx);
    vm.runInContext(['retireIntermediateFlow', 'prepareWorldSmoke'].map(grabFn).join('\n'), vmCtx);
    vmCtx.prepareWorldSmoke();
    assert.equal(constructedWorldOwners.length, 1);
    assert.deepEqual(constructedWorldOwners[0].configuredOptions, { budget: 2.2 });
    assert.deepEqual(constructedWorldOwners[0].observedOptions, { header: true, topology: false }, 'WWH-08 r4: src/volume-core.js prepareWorldSmoke must replay adaptiveMaterialObservation onto newly constructed worldSmoke owner');

    await matExp.dispose();
    assert.equal(fx.readObserveHeader(), false, 'WWH-08 r4: disposal must release header observation on replacement owner');
  } finally {
    globalThis.window = prevWin;
  }
  await fx.page.retire();
});

test('WWH-09 r4: fire.read().injectionSuspended matches flameSourceInputs .rawValue ?? .value precedence on conflicting radius descriptors alongside zero, positive, disabled, out-of-domain, and world-source cases', async t => {
  const fx = await createRealPortWorkerHostFixture(t, { worldSmoke: 'off' });
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  const baseDoc = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;

  // Case 1: Conflicting descriptor { value: 0.2, rawValue: "0" } (in-bounds, enabled)
  const conflictDoc = structuredClone(baseDoc);
  const conflictSrc = conflictDoc.objects.find(o => o.id === 'flame-emitter');
  conflictSrc.emission.settings['volume-immersed-radius'] = {
    ...(conflictSrc.emission.settings['volume-immersed-radius'] ?? { id: 'volume-immersed-radius', param: 'volume_immersed_radius', tagName: 'INPUT', type: 'range' }),
    value: 0.2,
    rawValue: '0',
  };
  await fx.send('scene.applyDocument', { document: conflictDoc, emptySettings: true });
  await fx.stepFrame();
  assert.equal(fx.readVolume().sources[0]?.controls?.immersedSourceEnabled, false, 'mapped source disables injection when rawValue is "0"');
  assert.equal(fx.host.fire.read().emissionEnabled, true);
  assert.equal(fx.host.fire.read().injectionSuspended, true, 'WWH-09 r4: conflicting value:0.2 / rawValue:"0" must report injectionSuspended=true');

  // Case 2: Ordinary zero radius { value: 0, rawValue: "0" }
  const zeroDoc = structuredClone(conflictDoc);
  zeroDoc.objects.find(o => o.id === 'flame-emitter').emission.settings['volume-immersed-radius'].value = 0;
  await fx.send('scene.applyDocument', { document: zeroDoc, emptySettings: true });
  await fx.stepFrame();
  assert.equal(fx.host.fire.read().injectionSuspended, true);

  // Case 3: Authored disablement even with zero radius -> emissionEnabled: false, injectionSuspended: false
  await fx.host.fire.setEnabled(false);
  assert.equal(fx.host.fire.read().emissionEnabled, false);
  assert.equal(fx.host.fire.read().injectionSuspended, false);

  // Case 4: Ordinary positive radius { value: 0.2, rawValue: "0.2" }
  const posDoc = structuredClone(conflictDoc);
  posDoc.objects.find(o => o.id === 'flame-emitter').emission.settings['volume-immersed-radius'] = {
    ...conflictSrc.emission.settings['volume-immersed-radius'],
    value: 0.2,
    rawValue: '0.2',
  };
  await fx.send('scene.applyDocument', { document: posDoc, emptySettings: true });
  await fx.stepFrame();
  assert.equal(fx.readVolume().sources[0]?.controls?.immersedSourceEnabled, true);
  assert.equal(fx.host.fire.read().injectionSuspended, false);
  await fx.page.retire();
});

test('WWH-11 & cleanup r4: native witness predicates reject stale runtime, 10-checks / unchanged-counter / wrong-mode regressions, and retain Greenroom lease on unsettled or thrown child cleanup', async () => {
  const validSha = 'a'.repeat(40);
  const digests = { 'src/scene-worker-page-entry.mjs': '111', 'src/scene-worker.entry.bundle.mjs': '222' };
  const verified = verifyEffectiveRuntimeIdentity({
    expectedCommit: validSha,
    expectedRepoRoot: repoRoot,
    observedHeadCommit: validSha,
    observedDirty: false,
    runtimeDirty: false,
    apiRepoRoot: repoRoot,
    observedServerCwd: repoRoot,
    servedDigests: { ...digests },
    checkoutDigests: { ...digests },
  });
  assert.equal(verified.verifiedFiles, 2);

  // Stale-runtime negatives
  assert.throws(() => verifyEffectiveRuntimeIdentity({
    expectedCommit: validSha,
    expectedRepoRoot: repoRoot,
    observedHeadCommit: 'b'.repeat(40),
    observedDirty: false,
    runtimeDirty: false,
    apiRepoRoot: repoRoot,
    observedServerCwd: repoRoot,
    servedDigests: digests,
    checkoutDigests: digests,
  }), /does not match reviewed checkout/i);

  assert.throws(() => verifyEffectiveRuntimeIdentity({
    expectedCommit: validSha,
    expectedRepoRoot: repoRoot,
    observedHeadCommit: validSha,
    observedDirty: false,
    runtimeDirty: false,
    apiRepoRoot: repoRoot,
    observedServerCwd: path.dirname(repoRoot),
    servedDigests: digests,
    checkoutDigests: digests,
  }), /cwd .* does not match/i);

  assert.throws(() => verifyEffectiveRuntimeIdentity({
    expectedCommit: validSha,
    expectedRepoRoot: repoRoot,
    observedHeadCommit: validSha,
    observedDirty: false,
    runtimeDirty: false,
    apiRepoRoot: repoRoot,
    observedServerCwd: repoRoot,
    servedDigests: { ...digests, 'src/scene-worker-page-entry.mjs': 'stale-entry' },
    checkoutDigests: digests,
  }), /Served file src\/scene-worker-page-entry\.mjs sha256/i);

  // Route qualification
  const probe = qualifyPageAdapterProbe({ vendor: 'apple' });
  assert.equal(probe.certifiesWorkerSelectedAdapter, false);

  // Numeric coverage progress + 10 checks / 20 checks + negative checks
  const parsed10 = parseCoverageStatusLine(['Automatic Fine coverage: active — 1 moves / 10 checks']);
  assert.deepEqual(parsed10, { raw: 'Automatic Fine coverage: active — 1 moves / 10 checks', moves: 1, checks: 10, mentionsFireDemand: false });
  const delta20 = verifyCoverageProgress({
    baselineChecks: parsed10.checks,
    baselineMoves: parsed10.moves,
    currentChecks: 20,
    currentMoves: 2,
    requireMove: true,
    effectiveMode: 'sources',
    effectiveMargin: 0.25,
    demandStatus: 'source-only',
  });
  assert.deepEqual(delta20, { checksDelta: 10, movesDelta: 1 });

  // Unchanged counter negative
  assert.throws(() => verifyCoverageProgress({
    baselineChecks: 10,
    baselineMoves: 1,
    currentChecks: 10,
    currentMoves: 1,
    effectiveMode: 'sources',
    effectiveMargin: 0.25,
  }), /checks did not advance/i);

  // Wrong-mode / wrong-margin / fire-demand-in-sources negatives
  assert.throws(() => verifyCoverageProgress({
    baselineChecks: 0,
    currentChecks: 2,
    effectiveMode: 'fire',
    expectedMode: 'sources',
    effectiveMargin: 0.25,
  }), /mode mismatch/i);
  assert.throws(() => verifyCoverageProgress({
    baselineChecks: 0,
    currentChecks: 2,
    effectiveMode: 'sources',
    effectiveMargin: 0.15,
    expectedMargin: 0.25,
  }), /margin mismatch/i);
  assert.throws(() => verifyCoverageProgress({
    baselineChecks: 0,
    currentChecks: 2,
    effectiveMode: 'sources',
    effectiveMargin: 0.25,
    demandStatus: 'measured',
  }), /source-only/i);

  // Fail-closed Greenroom lease cleanup: (1) unsettled browser returns false -> lease MUST NOT release!
  let releaseCalls = 0;
  const repUnsettled = { assertionsPassed: true, failurePhase: null, ok: false };
  await finalizeWitnessCleanup({
    report: repUnsettled,
    browser: { pid: 4242, exitCode: null, signalCode: null },
    server: { pid: 4343, exitCode: 0, signalCode: null },
    stopChildFn: async child => child.pid !== 4242,
    leaseClaimed: true,
    leaseId: 'lease-unsettled-1',
    releaseLeaseFn: async () => { releaseCalls++; },
  });
  assert.equal(releaseCalls, 0, 'WWH-11 cleanup: unsettled GPU holder must NOT release Greenroom lease');
  assert.equal(repUnsettled.cleanup.leaseReleased, false);
  assert.equal(repUnsettled.cleanup.leaseRetained, true);
  assert.equal(repUnsettled.cleanup.retainedHolder?.browserPid, 4242);
  assert.equal(repUnsettled.ok, false);

  // Fail-closed Greenroom lease cleanup: (2) stopChild throws -> lease MUST NOT release!
  const repThrown = { assertionsPassed: true, failurePhase: null, ok: false };
  await finalizeWitnessCleanup({
    report: repThrown,
    browser: { pid: 5151, exitCode: null, signalCode: null },
    server: { pid: 5252, exitCode: 0, signalCode: null },
    stopChildFn: async child => {
      if (child.pid === 5151) throw new Error('ESRCH / kill supervisor failure');
      return true;
    },
    leaseClaimed: true,
    leaseId: 'lease-thrown-2',
    releaseLeaseFn: async () => { releaseCalls++; },
  });
  assert.equal(releaseCalls, 0, 'WWH-11 cleanup: thrown child termination must NOT release Greenroom lease');
  assert.equal(repThrown.cleanup.leaseReleased, false);
  assert.equal(repThrown.cleanup.leaseRetained, true);
  assert.equal(repThrown.ok, false);

  // Positive cleanup: both browser & server settled -> lease released once and report.ok === true
  const repHealthy = { assertionsPassed: true, failurePhase: null, ok: false };
  await finalizeWitnessCleanup({
    report: repHealthy,
    browser: { pid: 6161, exitCode: 0, signalCode: null },
    server: { pid: 6262, exitCode: 0, signalCode: null },
    stopChildFn: async () => true,
    leaseClaimed: true,
    leaseId: 'lease-healthy-3',
    releaseLeaseFn: async () => { releaseCalls++; },
  });
  assert.equal(releaseCalls, 1);
  assert.equal(repHealthy.cleanup.leaseReleased, true);
  assert.equal(repHealthy.cleanup.leaseRetained, false);
  assert.equal(repHealthy.ok, true);
});

test('WWH-12 r5: refused group component transform preserves unrelated active edits, cancels its own edit on shear refusal, leaves poses/history unchanged, and unblocks save/undo/transform', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  const boxA = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output.objectId;
  const boxB = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output.objectId;
  await fx.host.scene.setTransform(boxA, { position: [-1, 0, 0], rotation: [0, 0, Math.PI / 4], scale: [1, 1, 1] });
  await fx.host.scene.setTransform(boxB, { position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });

  const groupId = (await fx.send('scene.group', { ids: [boxA, boxB] })).output.groupId;

  // 1. Preserve an unrelated pre-existing active edit if a group component transform is attempted while placement is active
  await fx.host.scene.select(boxA);
  const boxABeforePlacement = structuredClone(fx.owner.read().ui.objects.find(o => o.id === boxA).transform);
  const placementBegin = (await fx.send('scene.placement', {
    id: boxA,
    phase: 'begin',
    sceneGeneration: fx.owner.read().ui.sceneGeneration,
    before: boxABeforePlacement,
  })).output.value;
  assert.equal(fx.owner.read().ui.history.active?.id, boxA);
  await assert.rejects(
    fx.send('scene.transformComponent', { id: `@group:${groupId}`, field: 'position.x', value: 5 }),
    /Finish the active scene edit first|holding placement/i,
  );
  assert.equal(fx.owner.read().ui.history.active?.id, boxA, 'WWH-12 r5: unrelated pre-existing active edit must remain active');
  await fx.send('scene.placement', { id: boxA, phase: 'cancel', token: placementBegin.token });
  assert.equal(fx.owner.read().ui.history.active, null);

  // 2. Select group, apply accepted group translation, and trigger shear failure via scene.transformComponent (scale.x = 2 on rotated child)
  await fx.host.scene.select(`@group:${groupId}`);
  await fx.host.scene.setTransform(`@group:${groupId}`, {
    position: [1, 2, 3],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  });
  const beforeUi = structuredClone(fx.owner.read().ui);
  const beforeGroup = beforeUi.groups.find(g => g.id === groupId);
  const beforeBoxA = beforeUi.objects.find(o => o.id === boxA);
  const beforeBoxB = beforeUi.objects.find(o => o.id === boxB);
  const beforeHistory = beforeUi.history;

  await assert.rejects(
    fx.send('scene.transformComponent', {
      id: `@group:${groupId}`,
      field: 'scale.x',
      value: 2,
      sceneGeneration: beforeUi.sceneGeneration,
    }),
    /This group scale introduces shear/i,
  );

  const authoritativeState = (await fx.send('scene.editorState')).output.ui;
  assert.equal(authoritativeState.history.active, null, 'WWH-12 r5: worker authoritative history.active must be null after shear refusal');
  const afterRefusalUi = fx.owner.read().ui;
  assert.equal(afterRefusalUi.history.active, null, 'WWH-12 r5: shear refusal must cancel the edit begun by scene.transformComponent');
  assert.equal(afterRefusalUi.history.undoCount, beforeHistory.undoCount, 'WWH-12 r5: shear refusal must not record history');
  assert.equal(afterRefusalUi.history.redoCount, beforeHistory.redoCount);
  assert.deepEqual(afterRefusalUi.groups.find(g => g.id === groupId).transform, beforeGroup.transform);
  assert.deepEqual(afterRefusalUi.objects.find(o => o.id === boxA).transform, beforeBoxA.transform);
  assert.deepEqual(afterRefusalUi.objects.find(o => o.id === boxB).transform, beforeBoxB.transform);

  // 3. Subsequent save, undo, redo, and valid individual transform must all succeed on the same worker session
  const savePrepared = (await fx.send('scene.beginSave')).output;
  assert.ok(savePrepared?.saveIntent, 'WWH-12 r5: scene.beginSave must succeed immediately after refused group component transform');
  await fx.send('scene.undo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [0, 0, 0]);
  await fx.send('scene.redo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [1, 2, 3]);

  const updatedBoxB = await fx.host.scene.setTransform(boxB, { position: [3, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] });
  assert.deepEqual(updatedBoxB.transform.position, [3, 2, 3]);
  await fx.page.retire();
});

test('WWH-13 r5: reopening a previously transformed group across scene.applyDocument and scene.loadFile remains editable via both @group: and @assembly:, round-trips undo/redo, and drops omitted groups', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  const boxA = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output.objectId;
  const boxB = (await fx.send('scene.addObject', { kind: 'box', camera: fx.captureCamera() })).output.objectId;
  await fx.host.scene.setTransform(boxA, { position: [-1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  await fx.host.scene.setTransform(boxB, { position: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });

  const groupId = (await fx.send('scene.group', { ids: [boxA, boxB] })).output.groupId;
  await fx.host.scene.setTransform(`@group:${groupId}`, {
    position: [1, 2, 3],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  });

  const capturedDoc = (await fx.send('scene.captureDocument', { camera: fx.captureCamera() })).output.document;

  // Replacement 1: reload via scene.applyDocument -> transform via @group: and @assembly:, then undo & redo
  await fx.send('scene.applyDocument', { document: capturedDoc, emptySettings: true });
  assert.equal(fx.owner.read().ui.sceneGeneration, 1);
  assert.equal(fx.owner.read().ui.history.undoCount, 0);

  const afterApplyGroup = await fx.host.scene.setTransform(`@group:${groupId}`, {
    position: [2, 4, 6],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  });
  assert.deepEqual(afterApplyGroup?.transform?.position, [2, 4, 6]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxA).transform.position, [1, 4, 6]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxB).transform.position, [3, 4, 6]);

  const afterApplyAssembly = await fx.host.scene.setTransform(`@assembly:${groupId}`, {
    position: [3, 4, 6],
    rotation: [0, 0, 0],
    scale: [2, 2, 2],
  });
  assert.deepEqual(afterApplyAssembly?.transform?.position, [3, 4, 6]);
  assert.deepEqual(fx.owner.read().ui.objects.find(o => o.id === boxB).transform.position, [5, 4, 6]);

  await fx.send('scene.undo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [2, 4, 6]);
  await fx.send('scene.redo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [3, 4, 6]);

  // Replacement 2: reload via scene.loadFile -> transform via both aliases again, undo & redo
  await fx.send('scene.loadFile', {
    file: new Blob([JSON.stringify(capturedDoc)], { type: 'application/json' }),
    sceneFile: 'reopen-group.kaminos.json',
  });
  assert.equal(fx.owner.read().ui.sceneGeneration, 2);
  assert.equal(fx.owner.read().ui.history.undoCount, 0);

  const afterLoadGroup = await fx.host.scene.setTransform(`@group:${groupId}`, {
    position: [-2, 0, 1],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  });
  assert.deepEqual(afterLoadGroup?.transform?.position, [-2, 0, 1]);
  const afterLoadAssembly = await fx.host.scene.setTransform(`@assembly:${groupId}`, {
    position: [-1, 0, 1],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
  });
  assert.deepEqual(afterLoadAssembly?.transform?.position, [-1, 0, 1]);
  await fx.send('scene.undo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [-2, 0, 1]);
  await fx.send('scene.redo');
  assert.deepEqual(fx.owner.read().ui.groups.find(g => g.id === groupId).transform.position, [-1, 0, 1]);

  // Replacement 3: reload a document that OMITS the old group -> retained targets must not revive old membership
  const ungroupedDoc = structuredClone(capturedDoc);
  ungroupedDoc.groups = [];
  for (const obj of ungroupedDoc.objects) delete obj.groupId;
  await fx.send('scene.applyDocument', { document: ungroupedDoc, emptySettings: true });
  assert.equal(fx.owner.read().ui.sceneGeneration, 3);
  assert.deepEqual(fx.owner.read().ui.groups, []);
  await assert.rejects(
    fx.host.scene.setTransform(`@group:${groupId}`, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }),
    /Scene group is absent/i,
  );
  await assert.rejects(
    fx.host.scene.setTransform(`@assembly:${groupId}`, { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] }),
    /Scene group is absent/i,
  );
  await fx.page.retire();
});

test('WWH-14 & WWH-16 r6: real sibling host contributions and modified baseline host implementations compose cleanly without historical file-freeze pins or weakened duplicate/leaf-namespace checks', async () => {
  // WWH-16: Verify no historical git ancestor pin or baseline file-diff freeze remains in this test file
  const selfSource = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.equal(selfSource.includes('merge' + '-base'), false, 'WWH-16: permanent test suite must never freeze baseline host files against a historical commit');

  // Verify composer still strictly enforces duplicate member and leaf-vs-namespace protections!
  const canonical = await composeFromCheckout(repoRoot);
  const noopBind = () => ({ get value() { return () => {}; }, set value(_v) {} });
  assert.throws(() => composeWorkbenchHost({
    contributions: [
      ...canonical.contributions,
      {
        source: 'src/workbench-host/__duplicate-check.host.mjs',
        module: { group: 'fire', needs: [], members: { read: live('duplicate fire.read') }, install: () => ({ read() {} }) },
      },
    ],
    bind: noopBind,
  }), /fire\.read is provided by both/i);

  assert.throws(() => composeWorkbenchHost({
    contributions: [
      ...canonical.contributions,
      {
        source: 'src/workbench-host/__leaf-mod.host.mjs',
        module: { group: 'controls', needs: [], members: { __leaf: live('leaf') }, install: () => ({ __leaf() {} }) },
      },
      {
        source: 'src/workbench-host/__ns-mod.host.mjs',
        module: { group: 'controls', needs: [], members: { '__leaf.sub': live('sub') }, install: () => ({ __leaf: { sub() {} } }) },
      },
    ],
    bind: noopBind,
  }), /controls\.__leaf/i);

  // If the actual sibling commits (`f92cbcf90` and `7a2fc9e61`) exist in the local Git object store,
  // parse their exact real declarations directly from Git and verify individual + combined composition!
  const contractFns = await import('../src/workbench-host/contract.mjs');
  const tryLoadGitHostDecl = (rev, relPath) => {
    let raw = null;
    try {
      raw = execFileSync('git', ['-C', repoRoot, 'show', `${rev}:${relPath}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return null;
    }
    const groupMatch = raw.match(/export\s+const\s+group\s*=\s*(['"][^'"]+['"])/);
    const membersStart = raw.indexOf('export const members');
    const installStart = raw.indexOf('export function install');
    if (!groupMatch || membersStart < 0 || installStart < 0) return null;
    const membersExpr = raw.slice(raw.indexOf('=', membersStart) + 1, installStart).trim().replace(/;$/, '');
    const parsedGroup = new Function(`return ${groupMatch[1]};`)();
    const parsedMembers = new Function('live', 'mount', 'operation', 'snapshot', `return (${membersExpr});`)(
      contractFns.live,
      contractFns.mount,
      contractFns.operation,
      contractFns.snapshot,
    );
    const stubInstall = () => {
      const root = {};
      for (const k of Object.keys(parsedMembers)) {
        const segs = k.split('.');
        let cur = root;
        for (const seg of segs.slice(0, -1)) cur = (cur[seg] ??= {});
        cur[segs.at(-1)] = () => {};
      }
      return root;
    };
    return { source: relPath, module: { group: parsedGroup, needs: [], members: parsedMembers, install: stubInstall } };
  };
  const realSpotBlob = tryLoadGitHostDecl('f92cbcf90', 'src/workbench-host/scene-spot-light.host.mjs');
  const realControlsBlob = tryLoadGitHostDecl('7a2fc9e61', 'src/workbench-host/controls-edits.host.mjs');
  if (realSpotBlob && !canonical.contributions.some(c => c.source === realSpotBlob.source)) {
    const cSpot = composeWorkbenchHost({ contributions: [...canonical.contributions, realSpotBlob], bind: noopBind });
    assert.ok(workbenchHostMembers(cSpot)['scene.clearSelection']);
    assert.ok(workbenchHostMembers(cSpot)['scene.placeSpotLight']);
  }
  if (realControlsBlob && !canonical.contributions.some(c => c.source === realControlsBlob.source)) {
    const cCtrl = composeWorkbenchHost({ contributions: [...canonical.contributions, realControlsBlob], bind: noopBind });
    assert.ok(workbenchHostMembers(cCtrl)['controls.edits']);
  }
  if (realSpotBlob && realControlsBlob) {
    const extras = [realSpotBlob, realControlsBlob].filter(b => !canonical.contributions.some(c => c.source === b.source));
    const cBoth = composeWorkbenchHost({ contributions: [...canonical.contributions, ...extras], bind: noopBind });
    const hostBoth = hostApi.createSceneWorkerWorkbenchHost({
      owner: {
        read: () => ({ ui: null }),
        canvases: { scene: { style: {} }, volume: { style: { opacity: '1' } } },
        flame: { read: () => ({ active: false, paused: null }), subscribe: () => () => {}, setPaused: async () => ({}) },
        editor: { particleQualityHost: null },
        page: { request: () => ({ completion: Promise.resolve({ output: {} }) }) },
      },
      discoveredDeclarations: workbenchHostMembers(cBoth),
    });
    await assert.rejects(async () => hostBoth.scene.clearSelection(), /unavailable in the worker editor/i);
    await assert.rejects(async () => hostBoth.controls.edits(), /unavailable in the worker editor/i);
  }

  // WWH-16: Verify the two named active sibling revisions that modify existing baseline host implementations
  // (`origin/cc/flame-placement-0101` editing `volume.host.mjs` and `origin/agy/distributed-lighting-0101` editing `scene.host.mjs`)
  // compose cleanly when substituted into checkout contributions!
  const declMod = await import(new URL('../src/workbench-host/declarations.mjs', import.meta.url));
  for (const [rev, relPath] of [
    ['origin/cc/flame-placement-0101', 'src/workbench-host/volume.host.mjs'],
    ['origin/agy/distributed-lighting-0101', 'src/workbench-host/scene.host.mjs'],
  ]) {
    const siblingReplacement = tryLoadGitHostDecl(rev, relPath);
    if (!siblingReplacement) continue;
    const replacedContributions = canonical.contributions.map(c => c.source === relPath ? siblingReplacement : c);
    const composedReplaced = composeWorkbenchHost({ contributions: replacedContributions, bind: noopBind });
    const replacedMembers = workbenchHostMembers(composedReplaced);
    for (const [memberPath, expectedDecl] of Object.entries(declMod.CANONICAL_HOST_DECLARATIONS)) {
      assert.deepEqual(replacedMembers[memberPath], expectedDecl, `${rev}:${relPath} must compose cleanly with Step 5a declarations`);
    }
  }
});

test('WWH-15 r5: promoted tools/worker-workbench-host-witness-contract.mjs refuses missing/null/dirty runtime cleanliness, missing/mismatched lsof cwd, absent coverage baselines, and non-resident or wrong-mode post-replacement readback', async () => {
  const promotedContractPath = path.join(repoRoot, 'tools/worker-workbench-host-witness-contract.mjs');
  const legacyHelperPath = path.join(repoRoot, 'tests/helpers/worker-workbench-witness-predicates.mjs');
  const contractMod = {
    verifyEffectiveRuntimeIdentity,
    shapeRuntimeIdentityInputs,
    requireParsedCoverageStatusLine,
    requireWorkerCoverageBaseline,
    verifyPostReplacementResidentReadback,
  };

  const validSha = 'c'.repeat(40);
  const digests = { 'src/scene-worker-page-entry.mjs': 'aaa', 'src/scene-worker.entry.bundle.mjs': 'bbb' };

  // Pre-fix WWH-15 failure 1: verifyEffectiveRuntimeIdentity must reject missing/null observedDirty and runtimeDirty!
  for (const badDirty of [undefined, null, true, 'false', 0]) {
    assert.throws(() => contractMod.verifyEffectiveRuntimeIdentity({
      expectedCommit: validSha,
      expectedRepoRoot: repoRoot,
      observedHeadCommit: validSha,
      observedDirty: badDirty,
      runtimeDirty: false,
      apiRepoRoot: repoRoot,
      observedServerCwd: repoRoot,
      servedDigests: digests,
      checkoutDigests: digests,
    }), /dirty|boolean/i, `expected observedDirty=${String(badDirty)} to throw`);

    assert.throws(() => contractMod.verifyEffectiveRuntimeIdentity({
      expectedCommit: validSha,
      expectedRepoRoot: repoRoot,
      observedHeadCommit: validSha,
      observedDirty: false,
      runtimeDirty: badDirty,
      apiRepoRoot: repoRoot,
      observedServerCwd: repoRoot,
      servedDigests: digests,
      checkoutDigests: digests,
    }), /dirty|boolean/i, `expected runtimeDirty=${String(badDirty)} to throw`);
  }

  assert.equal(fs.existsSync(promotedContractPath), true, 'witness contract must live under tools/worker-workbench-host-witness-contract.mjs');
  assert.equal(fs.existsSync(path.join(repoRoot, 'tools/worker-workbench-host-witness.mjs')), false, 'lane-specific browser runner must stay out of tools/');
  assert.equal(fs.existsSync(legacyHelperPath), false, 'scratch helper under tests/helpers/ must be removed');

  // Wrapper input-shaping tests (missing/null runtimeConfig.source.dirty, missing/null/mismatched lsof observedServerCwd even when runtimeConfig.source.repoRoot matches!)
  assert.equal(typeof contractMod.shapeRuntimeIdentityInputs, 'function');
  const validShaped = contractMod.shapeRuntimeIdentityInputs({
    expectedCommit: validSha,
    expectedRepoRoot: repoRoot,
    reportDirty: false,
    dirtyEntries: [],
    runtimeConfig: { source: { commit: validSha, dirty: false, repoRoot } },
    observedServerCwd: repoRoot,
    servedDigests: digests,
    checkoutDigests: digests,
  });
  assert.equal(contractMod.verifyEffectiveRuntimeIdentity(validShaped).verifiedFiles, 2);

  for (const badRuntimeDirty of [undefined, null, true]) {
    const shaped = contractMod.shapeRuntimeIdentityInputs({
      expectedCommit: validSha,
      expectedRepoRoot: repoRoot,
      reportDirty: false,
      dirtyEntries: [],
      runtimeConfig: { source: { commit: validSha, dirty: badRuntimeDirty, repoRoot } },
      observedServerCwd: repoRoot,
      servedDigests: digests,
      checkoutDigests: digests,
    });
    assert.throws(() => contractMod.verifyEffectiveRuntimeIdentity(shaped), /runtime.*dirty|boolean/i);
  }

  for (const badLsofCwd of [undefined, null, '', path.dirname(repoRoot)]) {
    const shaped = contractMod.shapeRuntimeIdentityInputs({
      expectedCommit: validSha,
      expectedRepoRoot: repoRoot,
      reportDirty: false,
      dirtyEntries: [],
      runtimeConfig: { source: { commit: validSha, dirty: false, repoRoot } },
      observedServerCwd: badLsofCwd,
      servedDigests: digests,
      checkoutDigests: digests,
    });
    assert.throws(() => contractMod.verifyEffectiveRuntimeIdentity(shaped), /cwd/i);
  }

  // Absent coverage baselines must be refused (no zero fallback!)
  assert.equal(typeof contractMod.requireParsedCoverageStatusLine, 'function');
  assert.throws(() => contractMod.requireParsedCoverageStatusLine(['status without counters'], 'stage0'), /baseline|status/i);
  assert.throws(() => contractMod.requireParsedCoverageStatusLine([], 'stage0'), /baseline|status/i);
  assert.deepEqual(
    contractMod.requireParsedCoverageStatusLine(['off · 0 moves / 0 checks'], 'stage0'),
    { raw: 'off · 0 moves / 0 checks', moves: 0, checks: 0, mentionsFireDemand: false },
  );

  assert.equal(typeof contractMod.requireWorkerCoverageBaseline, 'function');
  for (const badCov of [undefined, null, {}, { checks: null, moves: 0 }, { checks: 0, moves: undefined }]) {
    assert.throws(() => contractMod.requireWorkerCoverageBaseline(badCov, 'worker pre-open'), /coverage baseline/i);
  }
  assert.deepEqual(contractMod.requireWorkerCoverageBaseline({ checks: 0, moves: 0 }, 'worker pre-open'), { checks: 0, moves: 0 });

  // Post-replacement resident backend + effective sources coverage route verification
  assert.equal(typeof contractMod.verifyPostReplacementResidentReadback, 'function');
  const validPostReplace = contractMod.verifyPostReplacementResidentReadback({
    preReplaceGeneration: 0,
    postReplaceGeneration: 1,
    read: {
      enabled: true,
      allocationBackend: 'gpu-resident',
      allocatedBricks: 3272,
      leafBricks: 2991,
      observation: { status: 'observed', header: true, topology: false, steps: 8, ageSteps: 2 },
    },
    fireCoverage: {
      options: { mode: 'sources', margin: 0.25 },
      demandStatus: 'source-only',
    },
  });
  assert.equal(validPostReplace.routeAuthority, 'scene-worker-resident-material-hierarchy-readback');
  assert.equal(validPostReplace.allocationBackend, 'gpu-resident');

  for (const badBackend of [undefined, null, 'cpu-fallback']) {
    assert.throws(() => contractMod.verifyPostReplacementResidentReadback({
      preReplaceGeneration: 0,
      postReplaceGeneration: 1,
      read: {
        enabled: true,
        allocationBackend: badBackend,
        allocatedBricks: 3272,
        leafBricks: 2991,
        observation: { status: 'observed', header: true, steps: 8 },
      },
      fireCoverage: { options: { mode: 'sources', margin: 0.25 }, demandStatus: 'source-only' },
    }), /gpu-resident|allocationBackend/i);
  }

  for (const badCov of [
    undefined,
    null,
    { options: { mode: 'fire', margin: 0.25 }, demandStatus: 'source-only' },
    { options: { mode: 'sources', margin: 0.15 }, demandStatus: 'source-only' },
    { options: { mode: 'sources', margin: 0.25 }, demandStatus: 'measured' },
    { options: { mode: 'sources', margin: 0.25 }, demandStatus: null },
  ]) {
    assert.throws(() => contractMod.verifyPostReplacementResidentReadback({
      preReplaceGeneration: 0,
      postReplaceGeneration: 1,
      read: {
        enabled: true,
        allocationBackend: 'gpu-resident',
        allocatedBricks: 3272,
        leafBricks: 2991,
        observation: { status: 'observed', header: true, steps: 8 },
      },
      fireCoverage: badCov,
    }), /coverage|mode|margin|source-only/i);
  }

  // Single in-flight mapAsync drain vs post-release readback rejection & WWH-18 uninterrupted interval checks
  let tr = stepReadbackReleaseTracker(null, { preReleaseObservedSteps: 13, fireObsHeader: false, residentObsHeader: false, simSteps: 16, observedSteps: 13 }).tracker;
  // Single pre-release mapAsync encoded at step 16 drains once (13 -> 16 <= 16)
  tr = stepReadbackReleaseTracker(tr, { preReleaseObservedSteps: 13, fireObsHeader: false, residentObsHeader: false, simSteps: 17, observedSteps: 16 }).tracker;
  assert.equal(tr.preReleaseDrains, 1);
  // Any second drain or any step > 16 must throw!
  assert.throws(() => stepReadbackReleaseTracker(tr, { preReleaseObservedSteps: 13, fireObsHeader: false, residentObsHeader: false, simSteps: 18, observedSteps: 17 }), /after release step/i);
  const trEarly = stepReadbackReleaseTracker(null, { preReleaseObservedSteps: 12, fireObsHeader: false, residentObsHeader: false, simSteps: 16, observedSteps: 12 }).tracker;
  const trDrain1 = stepReadbackReleaseTracker(trEarly, { preReleaseObservedSteps: 12, fireObsHeader: false, residentObsHeader: false, simSteps: 17, observedSteps: 14 }).tracker;
  assert.throws(() => stepReadbackReleaseTracker(trDrain1, { preReleaseObservedSteps: 12, fireObsHeader: false, residentObsHeader: false, simSteps: 18, observedSteps: 15 }), /single pre-release mapAsync drain/i);
  // Frozen for 4 steps settles cleanly
  const settledRelease = stepReadbackReleaseTracker(tr, { preReleaseObservedSteps: 13, fireObsHeader: false, residentObsHeader: false, simSteps: 21, observedSteps: 16 });
  assert.equal(settledRelease.settled, true);
  assert.equal(settledRelease.receipt.frozenObservedSteps, 16);

  // WWH-18 negative replays: contradictory intermediate header/missing-counter/counter-regression and zero-counter substitution must throw!
  const anchor17 = stepReadbackReleaseTracker(null, { preReleaseObservedSteps: 13, fireObsHeader: false, residentObsHeader: false, simSteps: 17, observedSteps: 13 }).tracker;
  assert.throws(
    () => stepReadbackReleaseTracker(anchor17, { preReleaseObservedSteps: 13, fireObsHeader: true, residentObsHeader: true, simSteps: 19, observedSteps: 13 }),
    /contradictory|header/i,
  );
  assert.throws(
    () => stepReadbackReleaseTracker(anchor17, { preReleaseObservedSteps: 13, fireObsHeader: undefined, residentObsHeader: undefined, simSteps: null, observedSteps: null }),
    /contradictory|header|counter/i,
  );
  assert.throws(
    () => stepReadbackReleaseTracker(anchor17, { preReleaseObservedSteps: 13, fireObsHeader: true, residentObsHeader: true, simSteps: 19, observedSteps: 19 }),
    /contradictory|header|after release step/i,
  );
  assert.throws(
    () => stepReadbackReleaseTracker(null, { preReleaseObservedSteps: 13, fireObsHeader: false, residentObsHeader: false, simSteps: 17, observedSteps: 0 }),
    /pre-release|regressed|continuity/i,
  );

  // WWH-18 & WWH-19 contract helpers: verifyReplacementAndCloseState + resolveIndependentTestingBrowser
  const extraContract = await import('../tools/worker-workbench-host-witness-contract.mjs');
  assert.equal(typeof extraContract.verifyReplacementAndCloseState, 'function');
  assert.equal(typeof extraContract.resolveIndependentTestingBrowser, 'function');

  assert.throws(() => extraContract.verifyReplacementAndCloseState({
    particlesOpenRead: null,
    particlesState: { id: 'optical-particles' },
    afterClose: { state: { id: null }, contentChildCount: 0, fireObservationHeader: false, residentObservationHeader: false },
  }), /optical-particles.*read/i);
  assert.throws(() => extraContract.verifyReplacementAndCloseState({
    particlesOpenRead: { enabled: true },
    particlesState: { id: 'optical-particles' },
    afterClose: { state: { id: null }, contentChildCount: 0, fireObservationHeader: false, residentObservationHeader: true },
  }), /observationHeader|false/i);

  // WWH-19: Refuse missing binary, GUI /Applications/Google Chrome.app, and symlinks resolving into GUI Chrome!
  assert.throws(() => extraContract.resolveIndependentTestingBrowser({
    requestedPath: '/nonexistent/chrome',
    existsFn: () => false,
    realpathFn: p => p,
  }), /not found|unavailable/i);
  assert.throws(() => extraContract.resolveIndependentTestingBrowser({
    requestedPath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    existsFn: () => true,
    realpathFn: p => p,
  }), /GUI Google Chrome|independent testing/i);
  assert.throws(() => extraContract.resolveIndependentTestingBrowser({
    requestedPath: '/tmp/fake-cft-symlink',
    existsFn: () => true,
    realpathFn: () => '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  }), /GUI Google Chrome|independent testing/i);
  const cftResolved = extraContract.resolveIndependentTestingBrowser({
    requestedPath: '/tmp/cft-link',
    existsFn: () => true,
    realpathFn: () => '/Users/tester/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  });
  assert.match(cftResolved, /Google Chrome for Testing/);
});

test('WWH-17 r6: failed worker observation acquisition is distinguishable from pending first observation, and failed release surfaces disposal failure while reconciling to header=false on renewed worker availability', async t => {
  const fx = await createRealPortWorkerHostFixture(t);
  await fx.host.fire.add('vsp-' + 'c'.repeat(64));

  const matModule = (await import('../experiments/material-hierarchy.experiment.mjs')).default;
  const prevWin = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  try {
    // 1. Failed acquisition at mount must be distinguishable from legitimately pending first observation, and recover when transport returns!
    const dom1 = makeMiniDom();
    const panel1 = dom1.createElement('div');
    let failObserveCount = 1;
    const origPage = fx.owner.page;
    fx.owner.page = {
      ...origPage,
      request(cmd, input) {
        if (cmd === 'fire.observeAdaptiveMaterial' && failObserveCount > 0) {
          failObserveCount--;
          return { completion: Promise.reject(new Error('Simulated acquire RPC rejection')) };
        }
        return origPage.request(cmd, input);
      },
    };
    const matAcq = await openExperiment(matModule, { host: fx.host });
    await matAcq.mount({ root: panel1, document: dom1 });
    await new Promise(setImmediate);

    const failedAcqRead = await matAcq.read();
    assert.equal(failedAcqRead.observationStatus, 'observation-failed', 'WWH-17: failed acquisition must report observation-failed rather than pending');
    assert.match(failedAcqRead.error ?? '', /Simulated acquire RPC rejection/);
    const statusNodes1 = panel1.querySelectorAll('[role="status"]');
    assert.equal(statusNodes1.some(s => /Observation unavailable:.*Simulated acquire RPC rejection/.test(s.textContent)), true);
    assert.equal(statusNodes1.some(s => /awaiting observed counts/.test(s.textContent)), false);

    // Restore real transport and advance frames -> acquisition reconciles and observes resident brick counts!
    fx.owner.page = origPage;
    await matAcq.invoke('setEnabled', true);
    await fx.stepFrame();
    await fx.stepFrame();
    assert.equal(fx.readObserveHeader(), true, 'WWH-17: observation acquisition must recover once worker transport is available');
    const recoveredAcqRead = await matAcq.read();
    assert.equal(recoveredAcqRead.error, null);
    assert.equal(recoveredAcqRead.effective?.allocatedBricks, 72);

    // 2. Refused release during dispose() must surface an actionable failure AND reconcile header=false when worker availability returns!
    let failReleaseCount = 1;
    fx.owner.page = {
      ...origPage,
      request(cmd, input) {
        if (cmd === 'fire.observeAdaptiveMaterial' && input?.options?.header === false && failReleaseCount > 0) {
          failReleaseCount--;
          return { completion: Promise.reject(new Error('Simulated release RPC rejection')) };
        }
        return origPage.request(cmd, input);
      },
    };
    await assert.rejects(matAcq.dispose(), /Simulated release RPC rejection/, 'WWH-17: dispose() must surface observation release failure to lifetime owner');

    // Restore original transport and advance two worker frames -> retired panel must NOT leave header readback enabled!
    fx.owner.page = origPage;
    await fx.stepFrame();
    await fx.stepFrame();
    assert.equal(fx.readObserveHeader(), false, 'WWH-17: reconciled release must clear resident header readback once worker becomes available');
    assert.equal(fx.owner.read().ui.fireAdaptiveMaterialObservation?.header, false);
  } finally {
    fx.owner.page = fx.page;
    globalThis.window = prevWin;
  }
  await fx.page.retire();
});
