// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import { mountDistributedSceneRadiance } from '../src/scene-hybrid-radiance.mjs';

globalThis.GPUBufferUsage ??= { STORAGE: 1, COPY_DST: 2, UNIFORM: 4, COPY_SRC: 8 };
globalThis.GPUTextureUsage ??= { STORAGE_BINDING: 1, TEXTURE_BINDING: 2, COPY_SRC: 4, COPY_DST: 8 };

test('hybrid surface route activates standalone pyramid surface irradiance when legacy lighting is off and resets surfaceOn cleanly on disable', async () => {
  let particleField = null;
  let wantsParticleEnv = false;
  const envCalls = [];
  const pipeline = { getBindGroupLayout() { return {}; } };
  const device = {
    limits: {
      maxUniformBufferBindingSize: 65536,
      maxStorageBufferBindingSize: 1e9,
      maxTextureDimension2D: 2048,
      maxTextureDimension3D: 256,
      maxComputeWorkgroupsPerDimension: 65535,
    },
    queue: { writeBuffer() {}, submit() {}, onSubmittedWorkDone: () => Promise.resolve() },
    createBuffer({ label }) { return { label, destroy() {} }; },
    createTexture({ label } = {}) { return { label, createView() { return {}; }, destroy() {} }; },
    createShaderModule() { return {}; },
    createComputePipeline() { return pipeline; },
    createBindGroup() { return {}; },
    createCommandEncoder() {
      return {
        beginComputePass() {
          return { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} };
        },
        finish() { return {}; },
      };
    },
  };
  let capturedPolicy = null;
  const prototype = {
    setSceneMediumSource() {},
    setSceneSourceFrameConsumer(_consumer, policy = null) { capturedPolicy = policy; },
    setSceneDistributedLightFrame() {},
    setSceneEnvironmentTexture(tex, gen = 0) { envCalls.push({ tex, gen }); },
    wantsSceneEnvironmentTexture: () => wantsParticleEnv,
    sceneVolumeSourceField: () => ({ status: 'unbuilt', texture: null }),
    particleDistributedLightField: () => particleField,
  };
  const backendTextures = new WeakMap();
  const renderer = {
    library: new THREE.StandardNodeLibrary(),
    backend: {
      device,
      get(tex) {
        let entry = backendTextures.get(tex);
        if (!entry) {
          entry = { texture: { label: 'projected-env-' + (tex?.uuid ?? 'none'), destroyed: false } };
          backendTextures.set(tex, entry);
        }
        return entry;
      },
    },
    getRenderTarget: () => null,
    setRenderTarget() {},
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getRenderObjectFunction: () => null,
    setRenderObjectFunction() {},
    getPixelRatio: () => 1,
    setPixelRatio() {},
    getMRT: () => null,
    setMRT() {},
    getViewport: (v) => v?.set(0, 0, 4, 2),
    setViewport() {},
    getScissor: (v) => v?.set(0, 0, 4, 2),
    setScissor() {},
    getScissorTest: () => false,
    setScissorTest() {},
    getClearColor: (c) => c?.setRGB(0, 0, 0),
    getClearAlpha: () => 0,
    setClearColor() {},
    autoClear: true,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    render() {},
    renderObject() {},
  };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
  camera.position.set(0, 0, 10);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
  scene.add(mesh);

  let stagedCommits = 0;
  const surfaceLighting = {
    camera,
    proxyRoots: [],
    setProxyMaterialAdapter() { return () => {}; },
    bind() {},
    unbind() {},
    forMaterial(_builder, _mat, node) { return node; },
    prepareBindings() { return { enter() {}, commit() {}, discard() {}, bind() {}, unbind() {} }; },
    discardUnusedCapture() {},
  };
  const rebuild = {
    hold() { return Promise.resolve(); },
    async stage(build, wanted) {
      if (!wanted()) return true;
      const plan = build();
      plan.commit();
      stagedCommits++;
      return true;
    },
  };

  const mount = mountDistributedSceneRadiance({
    renderer,
    scene,
    prototype,
    device,
    volumeGrid: 2,
    smokeRefinement: 1,
    pointCount: 2,
    surfaceLighting,
    rebuild,
    createShadow: () => ({ visibility: THREE.TSL.float(1), render() {}, debugState: () => ({}), dispose() {} }),
  });

  try {
    // Turn legacy shared distributed lighting completely OFF (standalone pyramid evaluation mode!)
    mount.configureLiveLighting({ enabled: false, lightSurfaces: false });
    mount.prepareVisibleReceivers();
    assert.equal(stagedCommits, 0, 'no surface compile while both legacy and pyramid lighting are off');

    // Now enable pyramid distributed surface lighting while legacy shared lighting remains disabled
    const fluenceAtlas = device.createTexture({ label: 'fluence-atlas' });
    const fluxDirAtlas = device.createTexture({ label: 'fluxdir-atlas' });
    particleField = {
      status: 'effective',
      fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
      device,
      fluenceAtlas,
      fluxDirAtlas,
      grid: 16,
      gridY: 16,
      gridZ: 16,
      tilesX: 8,
      tilesY: 2,
      atlasWidth: 128,
      atlasHeight: 32,
      worldMin: [-80, -80, -80],
      worldMax: [80, 80, 80],
      generation: 1,
    };

    mount.prepareVisibleReceivers();
    await mount.whenRebuilt();
    // Immediately upon commit() — even before another prepareVisibleReceivers() tick — surfaceOn & useParticleDistVolume are both true!
    assert.equal(mount.debugState().surfaceOn, true, 'surfaceOn enabled immediately when standalone pyramid receiver commits');
    assert.equal(mount.debugState().useParticleDistVolume, true, 'useParticleDistVolume enabled for standalone pyramid surface lighting');
    assert.equal(mount.debugState().particleSurfaceActive, true);

    assert.ok(stagedCommits >= 1, 'standalone pyramid surface lighting stages and installs receiver materials even when legacy shared lighting is off');
    assert.ok(mesh.material.sceneRadianceNode, 'receiver material has sceneRadianceNode installed');
    assert.ok(envCalls.length >= 1, 'standalone pyramid lighting updates scene smoke environment');

    // R2-F2: Standalone smoke-only mode (distributedLightEnabled=true, distributedLightSurfaces=false ->
    // wantsParticleEnv=true while particleField=null) MUST still project & forward Studio Look HDRI,
    // clear before replacing RenderTarget, and clear to null when pyramid lighting turns off!
    const envMap4 = new THREE.Texture({ width: 4, height: 2 });
    scene.environment = envMap4;
    scene.environmentIntensity = 1.0;
    const origQuadRender = THREE.QuadMesh.prototype.render;
    THREE.QuadMesh.prototype.render = function () {};
    try {
      wantsParticleEnv = true;
      particleField = null;
      envCalls.length = 0;
      mount.prepareVisibleReceivers();
      assert.ok(envCalls.at(-1)?.tex && envCalls.at(-1)?.gen === 1, 'smoke-only standalone mode forwards projected HDRI even when Light scene surfaces is unchecked');
      const firstProjectedTex = envCalls.at(-1).tex;

      // Switch Studio Look HDRI to a different resolution (triggers smokeEnvironment release() -> beforeReplace)
      const envMap8 = new THREE.Texture({ width: 8, height: 4 });
      scene.environment = envMap8;
      envCalls.length = 0;
      mount.prepareVisibleReceivers();
      assert.equal(envCalls[0]?.tex, null, 'smokeEnvironment beforeReplace clears borrowed texture before disposing previous RenderTarget');
      assert.ok(envCalls.at(-1)?.tex && envCalls.at(-1).tex !== firstProjectedTex && envCalls.at(-1).gen === 2, 'new Studio Look HDRI forwards fresh texture and incremented generation=2');

      // Disable pyramid lighting altogether -> must clear sceneEnvironmentTexture to null immediately!
      wantsParticleEnv = false;
      envCalls.length = 0;
      mount.prepareVisibleReceivers();
      assert.equal(envCalls.at(-1)?.tex, null, 'disabling pyramid lighting clears sceneEnvironmentTexture to null');
    } finally {
      THREE.QuadMesh.prototype.render = origQuadRender;
      scene.environment = null;
    }

    // Restore active surface field for ExternalTexture swap verification
    wantsParticleEnv = true;
    particleField = {
      status: 'effective',
      fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
      device,
      fluenceAtlas,
      fluxDirAtlas,
      grid: 16,
      gridY: 16,
      gridZ: 16,
      tilesX: 8,
      tilesY: 2,
      atlasWidth: 128,
      atlasHeight: 32,
      worldMin: [-80, -80, -80],
      worldMax: [80, 80, 80],
      generation: 1,
    };
    mount.prepareVisibleReceivers();

    // Track ExternalTexture wrappers in the installed TSL graph across resize + disable + re-enable:
    // Three's WebGPUTextureUtils.createTexture throws "Texture already initialized" if an already-seen
    // ExternalTexture instance ever has its .version mutated, while Bindings._update requires strictly
    // increasing .version on each fresh ExternalTexture wrapper so retired GPUTextures are unbound.
    const graphNodes = [];
    const runJsFunc = (fn) => {
      const st = THREE.TSL.stack();
      THREE.TSL.setCurrentStack(st);
      let out;
      try {
        out = fn([], { material: mesh.material, context: {} });
      } finally {
        THREE.TSL.setCurrentStack(null);
      }
      if (out?.traverse) out.traverse((n) => graphNodes.push(n));
      for (const child of st.nodes) {
        child.traverse?.((n) => graphNodes.push(n));
        if (typeof child.ifNode?.jsFunc === 'function') runJsFunc(child.ifNode.jsFunc);
        if (typeof child.elseNode?.jsFunc === 'function') runJsFunc(child.elseNode.jsFunc);
      }
    };
    runJsFunc(mesh.material.sceneRadianceNode.node.shaderNode.jsFunc);
    const fluenceTexNode = graphNodes.find((n) => n.value?.sourceTexture === fluenceAtlas);
    const fluxDirTexNode = graphNodes.find((n) => n.value?.sourceTexture === fluxDirAtlas);
    assert.ok(fluenceTexNode && fluxDirTexNode, 'sceneRadianceNode samples fluence and fluxDir ExternalTextures');
    const uniqueSampledTextures = new Set(graphNodes.filter((n) => n.isTextureNode && n.value).map((n) => n.value));
    assert.equal(
      uniqueSampledTextures.size,
      2,
      'pyramid surface graph must bind only the 2 pyramid atlases (excluding legacy shadow/point textures) so TRELLIS2 PBR materials stay within WebGPU maxSamplersPerShaderStage=16'
    );
    // Guard against TSL a.mix(b, t) method-chaining trap (in Three TSL, x.mix(a, b) treats x as weight t,
    // which would use fluence RGB as the Z-slice interpolation factor instead of scalar sMix!).
    const mixNodes = graphNodes.filter((n) => n.method === 'mix');
    assert.ok(mixNodes.length >= 2, 'pyramid surface graph performs Z-slice linear mix on fluence and fluxDir');
    for (const mn of mixNodes) {
      assert.equal(mn.cNode?.isTextureNode || mn.cNode?.node?.isTextureNode, undefined, 'mix() weight cNode must be scalar sMix, never a sampled atlas texture');
      assert.notEqual(mn.cNode?.property, 'rgb', 'mix() weight cNode must not be .rgb swizzle of fluence');
      assert.notEqual(mn.cNode?.property, 'xyz', 'mix() weight cNode must not be .xyz swizzle of fluxDir');
    }
    const seenWrappers = new Map([
      [fluenceTexNode.value, fluenceTexNode.value.version],
      [fluxDirTexNode.value, fluxDirTexNode.value.version],
    ]);
    let prevFluenceVersion = fluenceTexNode.value.version;
    let prevFluxDirVersion = fluxDirTexNode.value.version;

    // Now turn pyramid surface lighting OFF: both surfaceOn and useParticleDistVolume MUST reset to false,
    // and fallback placeholder wrappers MUST be fresh ExternalTexture instances with higher .version!
    particleField = null;
    mount.prepareVisibleReceivers();
    assert.equal(mount.debugState().surfaceOn, false, 'disabling pyramid surface lighting resets surfaceOn to false');
    assert.equal(mount.debugState().useParticleDistVolume, false, 'disabling pyramid surface lighting resets useParticleDistVolume to false');
    assert.equal(mount.debugState().particleSurfaceActive, false);
    assert.ok(!seenWrappers.has(fluenceTexNode.value), 'disable swap creates fresh fluence placeholder ExternalTexture');
    assert.ok(!seenWrappers.has(fluxDirTexNode.value), 'disable swap creates fresh fluxDir placeholder ExternalTexture');
    assert.ok(fluenceTexNode.value.version > prevFluenceVersion, 'disable swap increments fluence ExternalTexture.version');
    assert.ok(fluxDirTexNode.value.version > prevFluxDirVersion, 'disable swap increments fluxDir ExternalTexture.version');
    seenWrappers.set(fluenceTexNode.value, fluenceTexNode.value.version);
    seenWrappers.set(fluxDirTexNode.value, fluxDirTexNode.value.version);
    prevFluenceVersion = fluenceTexNode.value.version;
    prevFluxDirVersion = fluxDirTexNode.value.version;

    // Re-enable at a resized atlas dimension and disable a second time (this exact sequence threw
    // "THREE.WebGPUTextureUtils: Texture already initialized." when default placeholders were reused!)
    particleField = {
      status: 'effective',
      fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
      device,
      fluenceAtlas: device.createTexture({ label: 'fluence-atlas-2' }),
      fluxDirAtlas: device.createTexture({ label: 'fluxdir-atlas-2' }),
      grid: 32,
      gridY: 32,
      gridZ: 32,
      tilesX: 8,
      tilesY: 4,
      atlasWidth: 256,
      atlasHeight: 128,
      worldMin: [-80, -80, -80],
      worldMax: [80, 80, 80],
      generation: 2,
    };
    mount.prepareVisibleReceivers();
    assert.ok(!seenWrappers.has(fluenceTexNode.value) && fluenceTexNode.value.version > prevFluenceVersion);
    assert.ok(!seenWrappers.has(fluxDirTexNode.value) && fluxDirTexNode.value.version > prevFluxDirVersion);
    seenWrappers.set(fluenceTexNode.value, fluenceTexNode.value.version);
    seenWrappers.set(fluxDirTexNode.value, fluxDirTexNode.value.version);
    prevFluenceVersion = fluenceTexNode.value.version;
    prevFluxDirVersion = fluxDirTexNode.value.version;

    particleField = null;
    mount.prepareVisibleReceivers();
    assert.ok(!seenWrappers.has(fluenceTexNode.value), 'second disable swap creates fresh fluence placeholder ExternalTexture instead of mutating initialized default');
    assert.ok(!seenWrappers.has(fluxDirTexNode.value), 'second disable swap creates fresh fluxDir placeholder ExternalTexture instead of mutating initialized default');
    assert.ok(fluenceTexNode.value.version > prevFluenceVersion);
    assert.ok(fluxDirTexNode.value.version > prevFluxDirVersion);
    for (const [wrapper, initialVersion] of seenWrappers) {
      assert.equal(wrapper.version, initialVersion, 'no previously seen ExternalTexture had its .version mutated');
    }

    // Also test the legacy index.html host contract (rebuild.prepare without rebuild.stage, driven by policy.retain() when mode() === 'off')!
    assert.ok(capturedPolicy && typeof capturedPolicy.retain === 'function', 'mount registers liveSourcePolicy on setSceneSourceFrameConsumer');
    let indexPrepareRuns = 0;
    const indexMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xcccccc }));
    const indexScene = new THREE.Scene();
    indexScene.add(indexMesh);
    let indexPolicy = null;
    const indexMount = mountDistributedSceneRadiance({
      renderer,
      scene: indexScene,
      prototype: {
        ...prototype,
        setSceneSourceFrameConsumer(_c, pol = null) { indexPolicy = pol; },
      },
      device,
      volumeGrid: 2,
      smokeRefinement: 1,
      pointCount: 2,
      surfaceLighting: { ...surfaceLighting, camera },
      rebuild: {
        hold() { return Promise.resolve(); },
        async prepare(apply) { apply(); indexPrepareRuns++; },
      },
      createShadow: () => ({ visibility: THREE.TSL.float(1), render() {}, debugState: () => ({}), dispose() {} }),
    });
    try {
      indexMount.configureLiveLighting({ enabled: false, lightSurfaces: false });
      assert.equal(indexPolicy.mode(), 'off', 'turning legacy Distributed lighting off puts liveSourcePolicy into off mode');
      wantsParticleEnv = true;
      particleField = {
        status: 'effective',
        fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
        device,
        fluenceAtlas,
        fluxDirAtlas,
        grid: 16,
        gridY: 16,
        gridZ: 16,
        tilesX: 8,
        tilesY: 2,
        atlasWidth: 128,
        atlasHeight: 32,
        worldMin: [-80, -80, -80],
        worldMax: [80, 80, 80],
        generation: 3,
      };
      indexPolicy.retain(null);
      await indexMount.whenRebuilt();
      assert.ok(indexPrepareRuns >= 1, 'index.html rebuild.prepare runs when policy.retain() syncs standalone pyramid surfaces');
      assert.equal(indexMount.debugState().surfaceOn, true, 'index.html rebuild.prepare immediately activates surfaceOn for standalone pyramid surfaces');
      assert.equal(indexMount.debugState().particleSurfaceActive, true);
      assert.ok(indexMesh.material.sceneRadianceNode, 'index.html mesh receives PBR sceneRadianceNode via policy.retain()');
    } finally {
      await indexMount.dispose();
    }

    // R4-F1 & R4 WO #4: Async rebuild.hold(true) A/B toggle race between Legacy and Pyramid distributed lighting
    // plus supersession of legacy 240ms/500ms due() and legacy surfaceOn whenever pyramid distributed lighting is active.
    let holdGate = null;
    let pyramidModeActive = false;
    let abParticleField = null;
    let abPolicy = null;
    let abConsumer = null;
    const abMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: 0xdddddd }));
    const abScene = new THREE.Scene();
    abScene.add(abMesh);
    const abMount = mountDistributedSceneRadiance({
      renderer,
      scene: abScene,
      device,
      volumeGrid: 2,
      smokeRefinement: 1,
      pointCount: 2,
      surfaceLighting: { ...surfaceLighting, camera },
      surfaceEnabled: true,
      createShadow: () => ({ visibility: THREE.TSL.float(1), render() {}, debugState: () => ({}), dispose() {} }),
      rebuild: {
        hold(active) {
          if (!active) return Promise.resolve();
          return new Promise((resolve) => { holdGate = resolve; });
        },
        async prepare(apply) {
          apply();
        },
      },
      prototype: {
        ...prototype,
        setSceneDistributedLightFrame() {},
        setSceneSourceFrameConsumer(consumer, policy) {
          abConsumer = consumer;
          abPolicy = policy;
        },
        wantsSceneEnvironmentTexture: () => pyramidModeActive,
        isPyramidDistributedLightingActive: () => pyramidModeActive,
        setSceneEnvironmentTexture() {},
        particleDistributedLightField: () => abParticleField,
      },
    });
    try {
      const sampleField = (gen) => ({
        status: 'effective',
        fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
        device,
        fluenceAtlas,
        fluxDirAtlas,
        grid: 16,
        gridY: 16,
        gridZ: 16,
        tilesX: 8,
        tilesY: 2,
        atlasWidth: 128,
        atlasHeight: 32,
        worldMin: [-80, -80, -80],
        worldMax: [80, 80, 80],
        generation: gen,
      });

      // 1. Install surfaces via initial Pyramid ON
      pyramidModeActive = true;
      abParticleField = sampleField(10);
      abPolicy.retain(null);
      assert.ok(holdGate, 'initial surface install holds rebuild');
      let release = holdGate; holdGate = null; release();
      await abMount.whenRebuilt();
      assert.equal(abMount.debugState().surfaceOn, true);

      // 2. Turn Pyramid OFF completely while enabling Legacy ON (intervalMs: 5000):
      // Rebuilding back to legacy graph must start eagerly, keeping surfaceOn = false and policy.due() = false
      // until the legacy graph finishes compiling (so prepareLive does not waste the 5000ms cadence window!),
      // and after whenRebuilt() resolves, surfaceOn stays false until a legacy solve populates points/shadows
      // while policy.due() becomes true immediately!
      pyramidModeActive = false;
      abParticleField = null;
      abMount.configureLiveLighting({ enabled: true, lightSurfaces: true, intervalMs: 5000 });
      abPolicy.retain(null);
      assert.equal(abMount.debugState().status, 'compiling-lighting', 'switching back to legacy surfaces starts legacy graph rebuild');
      assert.equal(abMount.debugState().surfaceOn, false, 'surfaceOn stays false during legacy graph rebuild');
      assert.equal(abPolicy.due('domain-1'), false, 'R4-F1: legacy due() waits for legacy graph rebuild so cadence window is not wasted');
      assert.ok(abConsumer, 'consumer registered');
      release = holdGate; holdGate = null; release();
      await abMount.whenRebuilt();
      assert.equal(abMount.debugState().surfaceOn, false, 'R4-F1: legacy graph rebuild finishes with surfaceOn=false until legacy solve populates points/shadows');
      assert.equal(abPolicy.due('domain-1'), true, 'R4-F1: legacy cadence remains immediately due after legacy graph rebuild completes');

      // 3. Switch Pyramid ON (with surfaces ON) while Legacy is still requested (Legacy ON -> Pyramid ON):
      // Immediately after policy.retain() (while rebuild.hold(true) is still pending!),
      // surfaceOn MUST stay false (compiling-lighting) and policy.due() MUST be false!
      pyramidModeActive = true;
      abParticleField = sampleField(11);
      abPolicy.retain('domain-1');
      assert.equal(abMount.debugState().status, 'compiling-lighting');
      assert.equal(abMount.debugState().surfaceOn, false, 'R4-F1: surfaceOn must remain false while pyramid graph rebuild is pending');
      assert.equal(abPolicy.due('domain-1'), false, 'R4-F1/WO#4: legacy solve must not be due while pyramid lighting or rebuild is active');
      release = holdGate; holdGate = null; release();
      await abMount.whenRebuilt();
      assert.equal(abMount.debugState().surfaceOn, true, 'pyramid surfaceOn activates once pyramid graph finishes compiling');

      // 4. Keep Pyramid volume lighting ON, but uncheck Light scene surfaces (abParticleField = null):
      // Even though legacy lightingRequested still has { enabled: true, lightSurfaces: true },
      // pyramid supersession must keep surfaceOn = false and policy.due() = false!
      abParticleField = null;
      abPolicy.retain('domain-1');
      assert.equal(abMount.debugState().surfaceOn, false, 'pyramid mode with Light scene surfaces unchecked keeps legacy surfaceOn muted');
      assert.equal(abPolicy.due('domain-1'), false, 'pyramid mode supersedes legacy 240ms/500ms due() solve');

      // 5. R5-F1 (paced mode): Re-enable Pyramid surfaces ON, then toggle Pyramid OFF completely WITHOUT calling configureLiveLighting!
      // Calling policy.due('domain-1') on the next frame (as prepareSharedSceneConsumers does in paced mode) must start the legacy
      // graph rebuild cleanly without poisoning rejectedPlan or sticking liveLightingState().error at 'lighting compilation pending'!
      abMount.configureLiveLighting({ enabled: true, lightSurfaces: true, intervalMs: 1 });
      abParticleField = sampleField(12);
      abPolicy.retain('domain-1');
      if (holdGate) { release = holdGate; holdGate = null; release(); }
      await abMount.whenRebuilt();
      assert.equal(abMount.debugState().surfaceOn, true);
      await new Promise((r) => setTimeout(r, 10)); // let 1ms legacy cadence elapse while Pyramid is active

      pyramidModeActive = false;
      abParticleField = null;
      // Exact prepareSharedSceneConsumers paced sequence WITHOUT configureLiveLighting:
      const dueDuringTransition = abPolicy.due('domain-1');
      if (dueDuringTransition) abConsumer({ domainIdentity: 'domain-1', source: { worldTransform: { translate: [0, 0, 0], scale: 1 }, dimensions: [8, 8, 8] } });
      else abPolicy.retain('domain-1');
      assert.equal(dueDuringTransition, false, 'R5-F1: due() must start legacy graph rebuild and defer solve instead of entering prepareLive while particleGraphMode is true');
      assert.equal(abMount.debugState().status, 'compiling-lighting');
      if (holdGate) { release = holdGate; holdGate = null; release(); }
      await abMount.whenRebuilt();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(abMount.liveLightingState().error, null, 'R5-F1: switching Pyramid OFF must not leave liveLightingState().error poisoned');
      assert.equal(abPolicy.due('domain-1'), true, 'R5-F1: paced legacy lighting must remain due after Pyramid OFF rebuild completes without touching configureLiveLighting');
    } finally {
      if (holdGate) holdGate();
      await abMount.dispose();
    }

    // 6. R5-F1 (strict mode, lightingRequested === null): Pyramid Surfaces ON -> Pyramid OFF -> strict consumer(field) must not throw uncaught!
    let strictHold = null;
    let strictPyramidActive = true;
    let strictParticleField = {
      status: 'effective',
      fluxVolumeIdentity: 'particle-distributed-fluence-flux-v1',
      device,
      fluenceAtlas,
      fluxDirAtlas,
      grid: 16,
      gridY: 16,
      gridZ: 16,
      tilesX: 8,
      tilesY: 2,
      atlasWidth: 128,
      atlasHeight: 32,
      worldMin: [-80, -80, -80],
      worldMax: [80, 80, 80],
      generation: 20,
    };
    let strictConsumer = null;
    let strictPolicy = null;
    const strictMount = mountDistributedSceneRadiance({
      renderer,
      scene: abScene,
      device,
      volumeGrid: 2,
      smokeRefinement: 1,
      pointCount: 2,
      surfaceLighting: { ...surfaceLighting, camera },
      surfaceEnabled: true,
      createShadow: () => ({ visibility: THREE.TSL.float(1), render() {}, debugState: () => ({}), dispose() {} }),
      rebuild: {
        hold(active) {
          if (!active) return Promise.resolve();
          return new Promise((resolve) => { strictHold = resolve; });
        },
        async prepare(apply) { apply(); },
      },
      prototype: {
        ...prototype,
        setSceneDistributedLightFrame() {},
        setSceneSourceFrameConsumer(consumer, policy) { strictConsumer = consumer; strictPolicy = policy; },
        wantsSceneEnvironmentTexture: () => strictPyramidActive,
        isPyramidDistributedLightingActive: () => strictPyramidActive,
        setSceneEnvironmentTexture() {},
        particleDistributedLightField: () => strictParticleField,
      },
    });
    try {
      assert.equal(strictPolicy.mode(), 'strict');
      strictPolicy.retain('domain-1');
      if (strictHold) { const r = strictHold; strictHold = null; r(); }
      await strictMount.whenRebuilt();
      assert.equal(strictMount.debugState().surfaceOn, true);

      strictPyramidActive = false;
      strictParticleField = null;
      assert.doesNotThrow(() => {
        strictConsumer({ domainIdentity: 'domain-1', source: { worldTransform: { translate: [0, 0, 0], scale: 1 }, dimensions: [8, 8, 8] } });
      }, 'R5-F1: strict mode consumer(field) must defer cleanly during Pyramid OFF graph rebuild instead of throwing uncaught');
      if (strictHold) { const r = strictHold; strictHold = null; r(); }
      await strictMount.whenRebuilt();
    } finally {
      if (strictHold) strictHold();
      await strictMount.dispose();
    }
  } finally {
    await mount.dispose();
  }
});
