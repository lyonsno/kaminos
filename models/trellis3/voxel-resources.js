// Shared immutable parameters, private per-layout workspaces. Release the
// workspace and Kit leases at stage retirement, leaving session eviction to
// the host. The provider function is the identity of one immutable checkpoint.
import { createGpuTensor, createWebGpuBufferGroup } from '../../webgpu-inference-kit/src/core.js';
import { checkedF32 } from './voxel-ops.js';

const sources = new WeakMap();

// Pop synchronously, before allowing any other work on the borrowed device.
async function checkedSetup(device, build) {
  const filters = ['validation', 'internal', 'out-of-memory'];
  for (const filter of filters) device.pushErrorScope(filter);
  try {
    return build();
  } finally {
    const errors = await Promise.all(filters.map(() => device.popErrorScope()));
    const error = errors.find(Boolean);
    if (error) throw new Error('TRELLIS.3 graph setup failed: ' + error.message);
  }
}

export async function bindVoxelStage(route, graph, plan, weight, allocations) {
  const runtime = route.runtime;
  const { device } = runtime;
  if (!sources.has(weight)) sources.set(weight, crypto.randomUUID());
  const parameters = new Map();

  async function acquire(part, entries) {
    if (!entries.length) return;
    const bytes = entries.reduce((n, [, shape]) => n + shape.reduce((a, b) => a * b, 4), 0);
    const lease = await route.residency.acquireOrCreate({
      resourceId: 'trellis3.f32.' + sources.get(weight) + '.' + part,
      declaredBytes: bytes, kind: 'weights', metadata: { entries },
      async create({ signal }) {
        const group = createWebGpuBufferGroup(device, allocations);
        const tensors = new Map();
        for (const [name, shape] of entries) {
          signal.throwIfAborted();
          const w = await weight(name, { signal });
          // Invalidation can reject the waiter and settle its allocations
          // while a provider that ignores the signal is still awaiting I/O.
          signal.throwIfAborted();
          if (!Array.isArray(w?.shape) || w.shape.length !== shape.length ||
              shape.some((d, i) => d !== w.shape[i])) {
            throw new Error(`${name} expected shape [${shape}]`);
          }
          checkedF32(name, w.data, shape.reduce((a, b) => a * b));
          const t = await checkedSetup(device, () => {
            const tensor = createGpuTensor({ name, shape, dtype: 'f32' }, group);
            runtime.uploadTensor(tensor, w.data);
            return tensor;
          });
          // Bound pending uploads by completion of the preceding tensor.
          signal.throwIfAborted();
          await device.queue.onSubmittedWorkDone();
          signal.throwIfAborted();
          tensors.set(name, t);
        }
        group.publish();
        return { tensors, destroy: group.destroy };
      },
      dispose: resource => resource.destroy(),
    });
    allocations.retain(lease);
    for (const [name, value] of lease.resource.tensors) parameters.set(name, value);
  }

  const entries = Object.entries(plan.parameters);
  try {
    await acquire('base', entries.filter(([name]) => !name.startsWith('mm_image_proj.')));
    await acquire('image', entries.filter(([name]) => name.startsWith('mm_image_proj.')));
    const workspace = createWebGpuBufferGroup(device, allocations);
    await checkedSetup(device, () => graph.bind(runtime, parameters, workspace));
    return graph;
  } catch (error) {
    await allocations.settle();
    throw error;
  }
}
