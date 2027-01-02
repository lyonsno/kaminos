// kaminos-test: node
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from '../lib/three.webgpu.js';
import { mountDistributedSceneRadiance } from '../src/scene-hybrid-radiance.mjs';

globalThis.GPUBufferUsage ??= { STORAGE: 1, COPY_DST: 2, UNIFORM: 4, COPY_SRC: 8 };
globalThis.GPUTextureUsage ??= { STORAGE_BINDING: 1, TEXTURE_BINDING: 2, COPY_SRC: 4, COPY_DST: 8 };

test('hybrid surface route activates standalone pyramid surface irradiance when legacy lighting is off and resets surfaceOn cleanly on disable', async () => {
  let particleField = null;
  let envTexReceived = undefined;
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
  const prototype = {
    setSceneMediumSource() {},
    setSceneSourceFrameConsumer() {},
    setSceneDistributedLightFrame() {},
    setSceneEnvironmentTexture(tex) { envTexReceived = tex; },
    sceneVolumeSourceField: () => ({ status: 'unbuilt', texture: null }),
    particleDistributedLightField: () => particleField,
  };
  const renderer = { library: new THREE.StandardNodeLibrary(), backend: { get() { return {}; } } };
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
    assert.notEqual(envTexReceived, undefined, 'standalone pyramid lighting receives scene smoke environment updates');

    // Now turn pyramid surface lighting OFF: both surfaceOn and useParticleDistVolume MUST reset to false!
    particleField = null;
    mount.prepareVisibleReceivers();
    assert.equal(mount.debugState().surfaceOn, false, 'disabling pyramid surface lighting resets surfaceOn to false');
    assert.equal(mount.debugState().useParticleDistVolume, false, 'disabling pyramid surface lighting resets useParticleDistVolume to false');
    assert.equal(mount.debugState().particleSurfaceActive, false);
  } finally {
    await mount.dispose();
  }
});
