import { captureQueuePrefix } from './queue-prefix.js';

// A single application can upload through several private routes and plain
// buffer groups. Until publication, their releases belong to the same queue.
export const bindAllocationScope = Symbol.for('kaminos.webgpu.bindAllocationScope');

export function createWebGpuAllocationScope(device) {
  const queue = device?.queue;
  const pending = new Set();
  function retain(lease) {
    pending.add(lease);
    return () => pending.delete(lease);
  }
  // Called only after the owner has observed completion on this queue. Both
  // GPUBuffer and residency leases release synchronously, and may need retry.
  function release() {
    for (const lease of pending) {
      const result = lease.release();
      if (result?.status === 'release-failed') {
        const reason = result.failures?.map(row => row.message).join(', ') || result.message;
        throw new Error(reason || 'GPU allocation release failed', { cause: result });
      }
      pending.delete(lease);
    }
  }
  async function settle() {
    await captureQueuePrefix(queue);
    release();
  }
  return Object.freeze({ queue, retain, release, settle, get pending() { return pending.size > 0; } });
}

// Own a synchronous GPUBuffer from createBuffer's return, before writeBuffer,
// bind group creation or any other fallible setup. The caller still owns the
// completion fence. A failed destroy leaves the remaining buffers reachable.
export function createWebGpuBufferGroup(device, allocations) {
  const queue = allocations?.queue ?? device.queue;
  const buffers = [];
  let withdraw;
  function publish() {
    withdraw?.();
    withdraw = null;
  }
  function createBuffer(descriptor) {
    const buffer = device.createBuffer(descriptor);
    buffers.push(buffer);
    withdraw ??= allocations?.retain({ release: destroy });
    return buffer;
  }
  function destroy() {
    while (buffers.length) {
      buffers.at(-1).destroy();
      buffers.pop();
    }
    publish();
  }
  return { queue, createBuffer, publish, destroy, get size() { return buffers.length; } };
}
