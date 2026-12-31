// Capture the queue prefix in the submitting turn, before control or browser
// callbacks can add unrelated work. Observe rejection even if retirement is late.
export function captureQueuePrefix(queue) {
  const fence = queue.onSubmittedWorkDone();
  if (typeof fence?.then !== 'function') {
    throw new TypeError('queue onSubmittedWorkDone must return a Promise');
  }
  return Promise.resolve(fence);
}

// A bad sample is not a rejected fence. Keep the queue outcome available even
// if the reporter throws, or does not need a timestamp in the first place.
export function readQueueTime(now) {
  if (now == null) return { time: null };
  try {
    const time = now();
    if (!Number.isFinite(time)) throw new TypeError('queue clock returned a non-finite value');
    return { time };
  } catch (error) {
    const timingError = error instanceof Error ? error : new Error('queue clock failed', { cause: error });
    return { time: null, timingError };
  }
}

export function observeQueuePrefix(queue, now) {
  function complete(outcome) {
    const { time, timingError } = readQueueTime(now);
    outcome.completedAtMs = time;
    if (timingError) outcome.timingError = timingError;
    return outcome;
  }
  return captureQueuePrefix(queue).then(
    () => complete({ ok: true }),
    error => complete({ ok: false, error }),
  );
}

export function submitQueuePrefix(queue, commandBuffers, now) {
  try {
    queue.submit(commandBuffers);
  } catch (error) {
    return { submitted: false, error };
  }
  // Fence acquisition is part of the queue interval, not the submit call.
  const { time, timingError } = readQueueTime(now);
  const prefix = { submitted: true, submittedAtMs: time };
  if (timingError) prefix.timingError = timingError;
  try {
    prefix.fenceOutcome = observeQueuePrefix(queue, now);
  } catch (error) {
    // The queue owns the commands even though no completion was observed.
    prefix.error = error;
  }
  return prefix;
}

export async function retireOldestPrefix(inFlight) {
  const entry = inFlight[0];
  const outcome = await entry.fenceOutcome;
  if (inFlight[0] !== entry) throw new Error('queue prefix already retired');
  inFlight.shift();
  return outcome;
}
