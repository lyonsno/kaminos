// Own a synchronous GPUBuffer from createBuffer's return, before writeBuffer,
// bind group creation or any other fallible setup. The caller still owns the
// completion fence. A failed destroy leaves the remaining buffers reachable.
export function createWebGpuBufferGroup(device) {
  const buffers = [];
  function createBuffer(descriptor) {
    const buffer = device.createBuffer(descriptor);
    buffers.push(buffer);
    return buffer;
  }
  function destroy() {
    while (buffers.length) {
      buffers.at(-1).destroy();
      buffers.pop();
    }
  }
  return { createBuffer, destroy, get size() { return buffers.length; } };
}
