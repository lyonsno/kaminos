import { captureWebGpuQueuePrefix, createWebGpuBufferGroup } from '../../webgpu-inference-kit/src/core.js';

function layout(bundle) {
  return Object.fromEntries(bundle.tensors.map(t => [t.name, t]));
}

// The text encoder and transformer use the same packed bundles. A partially
// populated layout is not resident, even if the first upload succeeded.
export class KleinBundledModel {
  constructor(device, manifest) {
    this.device = device;
    this.manifest = manifest;
    this.weights = {};
    this.weightBuffers = createWebGpuBufferGroup(device);
    this.weightsResident = false;
  }

  async loadBundles(fetchBundle, onProgress) {
    if (this.weightBuffers.size) {
      await captureWebGpuQueuePrefix(this.device.queue);
      this.unloadWeights();
    }
    for (const [name, bundle] of Object.entries(this.manifest.bundles)) {
      const bytes = await fetchBundle(bundle.file, bundle);
      const buf = this.weightBuffers.createBuffer({
        size: Math.ceil(bytes.byteLength / 4) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.device.queue.writeBuffer(buf, 0, bytes);
      this.weights[name] = { buf, tensors: layout(bundle) };
      onProgress?.(name, bytes.byteLength);
    }
    this.weightsResident = this.weightBuffers.size > 0;
  }

  // Lean residency frees the weights but keeps compiled pipelines.
  unloadWeights() {
    this.weightsResident = false;
    this.weightBuffers.destroy();
    this.weights = {};
  }

  stubWeights() {
    for (const [name, bundle] of Object.entries(this.manifest.bundles)) {
      this.weights[name] = { buf: null, tensors: layout(bundle) };
    }
  }
}
