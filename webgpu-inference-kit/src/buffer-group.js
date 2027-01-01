import { captureQueuePrefix } from './queue-prefix.js';

// A single application can upload through several private routes and plain
// buffer groups. Until publication, their releases belong to the same queue.
export const bindAllocationScope = Symbol.for('kaminos.webgpu.bindAllocationScope');

export function assertRelease(result) {
  const disposal = result?.residency?.invalidation?.managedDisposal;
  if (disposal?.failedCount) {
    const reason = disposal.failures.map(row => row.message).join(', ');
    throw Object.assign(Error('managed GPU disposal failed: ' + reason, { cause: disposal }), { gpuRouteHeld: true });
  }
  if (result?.status === 'release-failed') {
    const failure = result.releases?.find(row => row.release?.status === 'release-failed')?.release ?? result;
    const reason = failure.failures?.map(row => row.message).join(', ') || failure.message;
    throw new Error(reason || 'GPU allocation release failed', { cause: result });
  }
  return result;
}

export function createWebGpuAllocationScope(device) {
  const queue = device?.queue;
  const pending = new Map();
  let latest = 0;
  function retain(lease) {
    const serial = ++latest;
    pending.set(lease, serial);
    return () => pending.get(lease) === serial && pending.delete(lease);
  }
  // Called only after the owner has observed completion on this queue. Both
  // GPUBuffer and residency leases release synchronously, and may need retry.
  function releaseThrough(prefix) {
    for (const [lease, serial] of pending) {
      if (serial > prefix) continue;
      assertRelease(lease.release());
      if (pending.get(lease) === serial) pending.delete(lease);
    }
  }
  function release() { releaseThrough(latest); }
  // A completed queue prefix covers neither new groups nor additions to an
  // existing group made while the fence was outstanding.
  async function settle(canRelease) {
    const prefix = latest;
    await captureQueuePrefix(queue);
    if (!canRelease || canRelease()) releaseThrough(prefix);
  }
  return Object.freeze({ queue, retain, release, settle, get pending() { return pending.size > 0; } });
}

// Own a synchronous GPUBuffer from createBuffer's return, before writeBuffer,
// bind group creation or any other fallible setup. The caller still owns the
// completion fence. A failed destroy leaves the remaining buffers reachable.
export function createWebGpuBufferGroup(device, allocations) {
  const queue = allocations?.queue ?? device.queue;
  const buffers = [];
  const lease = { release: destroy };
  let withdraw;
  function publish() {
    withdraw?.();
    withdraw = null;
  }
  function createBuffer(descriptor) {
    const buffer = device.createBuffer(descriptor);
    buffers.push(buffer);
    withdraw = allocations?.retain(lease);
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
