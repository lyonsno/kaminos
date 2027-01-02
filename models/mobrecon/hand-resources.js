import { captureQueuePrefix } from '../../webgpu-inference-kit/src/queue-prefix.js';

// Unwind in reverse acquisition order. Keep a failed step for the next
// attempt, and preserve immediate teardown for synchronous device methods.
function resumable(stack, dispose) {
  let pending;
  function complete(receipt) {
    if (receipt?.status === 'release-failed') {
      const reason = receipt.failures?.map(row => row.message).join(', ') || receipt.message;
      throw new Error(reason || 'Hand resource release failed', { cause: receipt });
    }
    stack.pop();
  }
  function drain() {
    while (stack.length) {
      const result = dispose(stack.at(-1));
      if (typeof result?.then === 'function') {
        return Promise.resolve(result).then(receipt => { complete(receipt); return drain(); });
      }
      complete(result);
    }
  }
  return () => pending ??= drain()?.finally(() => { pending = null; });
}

export function handBufferCleanup(buffers, retain) {
  const dispose = resumable(buffers, buffer => buffer.destroy());
  retain?.(dispose);
  return dispose;
}

export function createHandResources(retain, queue) {
  const steps = [];
  const drain = resumable(steps, step => step?.());
  let retiring = false;
  function release() {
    retiring = true;
    return drain();
  }
  retain?.(release);
  return {
    release,
    get retiring() { return retiring; },
    // Reserve a slot before constructing a child. Its partial cleanup can
    // then be replaced by the finished child's release, never run alongside it.
    defer(step) {
      const index = steps.push(step) - 1;
      return action => { steps[index] = action; };
    },
    async fail(error) {
      // A runner already owns its fence. Standalone setup must cover its
      // writes and copies before unwinding, including an unfinished child.
      if (retain) throw error;
      if (queue) steps.push(() => captureQueuePrefix(queue));
      if (error?.retryCleanup) {
        steps.push(() => error.retryCleanup());
        throw Object.assign(new AggregateError([error], 'Hand setup failed: ' + error.message, { cause: error }),
          { gpuRouteHeld: true, retryCleanup: release });
      }
      try { await release(); }
      catch (failure) {
        throw Object.assign(new AggregateError([error, failure], 'Hand setup and cleanup failed'),
          { gpuRouteHeld: true, retryCleanup: release });
      }
      throw error;
    },
  };
}
