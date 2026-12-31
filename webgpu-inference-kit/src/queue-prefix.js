// Capture the queue prefix in the submitting turn, before control or browser
// callbacks can add unrelated work. Observe rejection even if retirement is late.
export function captureQueuePrefix(queue) {
  const fence = queue.onSubmittedWorkDone();
  if (typeof fence?.then !== 'function') {
    throw new TypeError('queue onSubmittedWorkDone must return a Promise');
  }
  return Promise.resolve(fence);
}

export function observeQueuePrefix(queue, now) {
  return captureQueuePrefix(queue).then(
    () => ({ ok: true, completedAtMs: now?.() }),
    error => ({ ok: false, error, completedAtMs: now?.() }),
  );
}

export function submitQueuePrefix(queue, commandBuffers, now) {
  try {
    queue.submit(commandBuffers);
  } catch (error) {
    return { submitted: false, error };
  }
  const submittedAtMs = now();
  try {
    const fenceOutcome = observeQueuePrefix(queue, now);
    return { submitted: true, submittedAtMs, fenceOutcome };
  } catch (error) {
    // The queue owns the commands even though no completion was observed.
    return { submitted: true, submittedAtMs, error };
  }
}

export async function retireOldestPrefix(inFlight) {
  const entry = inFlight[0];
  try {
    return await entry.fenceOutcome;
  } finally {
    if (inFlight[0] !== entry) throw new Error('queue prefix already retired');
    inFlight.shift();
  }
}
