// MobRecon model port for the Kaminos WebGPU inference kit. A registered kit
// route loads and verifies the packed weights and decoder topology once; the
// network's buffers, pipelines and bind groups then stay resident, and each
// inference maps one normalized 128x128 hand crop to 778 mesh vertices and 21
// crop-space landmarks.
import { defineWebGpuModelResourceManifest } from '../../webgpu-inference-kit/src/core.js';
import { createMobReconNetwork, MOBRECON_LANDMARKS, MOBRECON_VERTICES } from './mobrecon-network.js';
import { readModelPackage } from './model-package-source.js';
import { createHandResources } from './hand-resources.js';

export const MOBRECON_ROUTE_ID = 'mobrecon.crop-to-hand-mesh.webgpu-local.v0';
export const MOBRECON_PACKAGE_SCHEMA = 'mobrecon.browser-weight-package.v0';

async function readU32(device, tensor, resources) {
  const staging = device.createBuffer({ size: tensor.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const clearStaging = resources.defer(() => staging.destroy());
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(tensor.buffer, tensor.bufferOffset, staging, 0, tensor.byteLength);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const clearMapping = resources.defer(() => staging.unmap());
  const faces = new Uint32Array(staging.getMappedRange().slice(0));
  // A successful map covers this copy. Otherwise the owner retains staging.
  await staging.unmap(); clearMapping();
  await staging.destroy(); clearStaging();
  return faces;
}

// route: a kit session route (session.registerRoute). packageUrl: directory
// holding package.json and the bundle written by pack-weights.py.
export async function loadMobRecon({ route, packageUrl, packageSource, signal, onProgress, retain } = {}) {
  if (!route?.runtime?.device || typeof route.loadModelResourcesFromSource !== 'function') {
    throw new Error('MobRecon requires a registered kit session route');
  }
  const { metadata: weightPackage, source, row } = await readModelPackage({ packageUrl, packageSource, schema: MOBRECON_PACKAGE_SCHEMA, signal });
  const resources = createHandResources(retain, route.runtime.device.queue);
  const started = performance.now();
  const lease = await route.loadModelResourcesFromSource({
    manifest: defineWebGpuModelResourceManifest(row.manifest), source, signal,
    onProgress: event => onProgress?.({ phase: 'weights', loadedBytes: event.loadedBytes, totalBytes: event.totalBytes }),
  });
  resources.defer(() => lease.release());
  try {
    const device = route.runtime.device;
    const keepNetwork = resources.defer();
    const network = createMobReconNetwork({ device, tensors: lease.tensors, retain: keepNetwork });
    keepNetwork(() => network.dispose());
    const faces = await readU32(device, lease.tensors['topology.faces'], resources);
    if (faces.length !== 1538 * 3 || faces.some(v => v >= MOBRECON_VERTICES) || new Set(faces).size !== MOBRECON_VERTICES) {
      throw new Error('MobRecon faces must index all 778 vertices in 1538 triangles');
    }
    const identity = Object.freeze({
      routeId: MOBRECON_ROUTE_ID, backend: 'webgpu-local', modelId: row.manifest.modelId,
      revision: weightPackage.revision, dtype: weightPackage.dtype, bundleSha256: row.manifest.bundle.sha256,
      provenance: weightPackage.provenance, dispatchCount: network.dispatchCount,
      loadMs: performance.now() - started,
    });
    return Object.freeze({
      identity, network, faces,
      vertexCount: MOBRECON_VERTICES, landmarkCount: MOBRECON_LANDMARKS,
      release: resources.release,
    });
  } catch (error) {
    return resources.fail(error);
  }
}
