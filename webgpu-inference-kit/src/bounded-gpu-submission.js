import { readQueueTime, retireOldestPrefix, submitQueuePrefix } from './queue-prefix.js';

export const WEBGPU_BOUNDED_GPU_SUBMISSION_REPORT_SCHEMA =
  'kaminos.webgpu-bounded-gpu-submission-report.v0';

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value == null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function normalizeError(error) {
  return {
    name: isNonEmptyString(error?.name) ? error.name : 'Error',
    message: isNonEmptyString(error?.message) ? error.message : String(error),
  };
}

function createAbortError(signal) {
  const reason = signal?.reason;
  const error = new Error(
    isNonEmptyString(reason?.message)
      ? reason.message
      : isNonEmptyString(reason)
        ? reason
        : 'bounded GPU submission was cancelled',
  );
  error.name = 'AbortError';
  return error;
}

function duration(start, end) {
  return start == null || end == null ? null : end - start;
}

function decorateError(error, report) {
  const decorated = error instanceof Error ? error : new Error(String(error));
  try {
    Object.defineProperty(decorated, 'boundedGpuSubmissionReport', {
      value: report,
      configurable: true,
      enumerable: false,
    });
  } catch {
    decorated.boundedGpuSubmissionReport = report;
  }
  return decorated;
}

export function createWebGpuBoundedSubmissionQueue(input = {}) {
  if (!isPlainObject(input)) {
    throw new TypeError('bounded GPU submission input must be an object');
  }
  const queue = input.queue;
  if (!queue || typeof queue !== 'object'
      || typeof queue.submit !== 'function'
      || typeof queue.onSubmittedWorkDone !== 'function') {
    throw new TypeError('queue must provide submit and onSubmittedWorkDone');
  }
  if (!Number.isSafeInteger(input.maxInFlightDuties) || input.maxInFlightDuties <= 0) {
    throw new TypeError('maxInFlightDuties must be a positive safe integer');
  }
  if (input.retention != null && input.retention !== 'uncapped') {
    throw new TypeError('retention must be uncapped');
  }
  if (input.now != null && typeof input.now !== 'function') {
    throw new TypeError('now must be a function when provided');
  }
  if (input.yieldToBrowser != null && typeof input.yieldToBrowser !== 'function') {
    throw new TypeError('yieldToBrowser must be a function when provided');
  }
  if (input.signal != null && typeof input.signal.aborted !== 'boolean') {
    throw new TypeError('signal must be an AbortSignal when provided');
  }

  const now = input.now || (() => globalThis.performance?.now?.() ?? Date.now());
  const yieldToBrowser = input.yieldToBrowser || (async () => null);
  const signal = input.signal || null;
  const start = readQueueTime(now);
  if (start.timingError) throw start.timingError;
  const timingFailures = [];
  const state = {
    status: 'active',
    startedAtMs: start.time,
    endedAtMs: null,
    sequence: 0,
    inFlight: [],
    duties: [],
    dutyIds: new Set(),
    backpressure: [],
    maxObservedInFlightDuties: 0,
    failure: null,
  };
  let admissionTail = Promise.resolve();
  let draining = null;

  function snapshot() {
    return deepFreeze({
      schema: WEBGPU_BOUNDED_GPU_SUBMISSION_REPORT_SCHEMA,
      status: state.status,
      maxInFlightDuties: input.maxInFlightDuties,
      maxObservedInFlightDuties: state.maxObservedInFlightDuties,
      retention: 'uncapped',
      timingAuthority: {
        rawQueueDurationMs: 'queue-work-done-prefix-fence',
        controlWaitMs: 'host-backpressure-await',
        presentation: 'not-observed',
      },
      startedAtMs: state.startedAtMs,
      endedAtMs: state.endedAtMs,
      submittedDutyCount: state.duties.length,
      completedDutyCount: state.duties.filter(
        duty => duty.status === 'completed' || duty.status === 'completed-after-failure',
      ).length,
      failedDutyCount: state.duties.filter(duty => duty.status === 'failed').length,
      inFlightDutyCount: state.inFlight.length,
      inFlightDutyIds: state.inFlight.map(entry => entry.dutyId),
      duties: clone(state.duties),
      backpressure: clone(state.backpressure),
      failure: clone(state.failure),
    });
  }

  function recordTimingFailure(dutyId, error) {
    if (error) timingFailures.push({ phase: 'timing', dutyId, error });
  }

  function timestamp(dutyId) {
    const { time, timingError } = readQueueTime(now);
    recordTimingFailure(dutyId, timingError);
    return time;
  }

  function terminalStateError() {
    const error = new Error(
      state.failure?.error?.message || `bounded GPU submission queue is ${state.status}`,
    );
    error.name = state.failure?.error?.name || 'Error';
    return decorateError(error, snapshot());
  }

  function updateDuty(entry, detail) {
    state.duties[entry.sequence - 1] = {
      ...state.duties[entry.sequence - 1],
      ...clone(detail),
    };
  }

  async function settleOldest(statusAfterFailure = false) {
    const entry = state.inFlight[0];
    const outcome = await retireOldestPrefix(state.inFlight);
    recordTimingFailure(entry.dutyId, outcome.timingError);
    const rawQueueDurationMs = duration(entry.submittedAtMs, outcome.completedAtMs);
    updateDuty(entry, {
      status: !outcome.ok ? 'failed' : statusAfterFailure ? 'completed-after-failure' : 'completed',
      completedAtMs: outcome.completedAtMs,
      rawQueueDurationMs,
      timingAuthority: !outcome.ok ? 'queue-work-done-prefix-fence-rejected'
        : rawQueueDurationMs == null ? 'unavailable' : 'queue-work-done',
      failure: outcome.ok ? null : normalizeError(outcome.error),
    });
    return outcome;
  }

  // Retire every accepted prefix before publishing a terminal report. A clock
  // failure makes the report fail, but cannot replace a real queue failure.
  async function finish(failure = null) {
    const failures = failure ? [failure] : [];
    while (state.inFlight.length > 0) {
      const entry = state.inFlight[0];
      const outcome = await settleOldest(failures.length > 0 || timingFailures.length > 0);
      if (!outcome.ok) {
        failures.push({ phase: 'queue-completion', dutyId: entry.dutyId, error: outcome.error });
      }
    }
    if (!failures.length && signal?.aborted) {
      failures.push({ phase: 'cancellation', dutyId: null, error: createAbortError(signal) });
    }
    state.endedAtMs = timestamp(null);
    const [primary, ...secondary] = failures.concat(timingFailures);
    if (!primary) {
      state.status = 'drained';
      return snapshot();
    }
    state.status = primary.error?.name === 'AbortError' ? 'cancelled' : 'failed';
    state.failure = {
      ...primary,
      error: normalizeError(primary.error),
      secondaryFailures: secondary.map(row => ({ ...row, error: normalizeError(row.error) })),
    };
    throw decorateError(primary.error, snapshot());
  }

  async function settleOldestWithBackpressure(triggerDutyId) {
    const entry = state.inFlight[0];
    const waitStartedAtMs = timestamp(triggerDutyId);
    const outcome = await settleOldest();
    const waitEndedAtMs = timestamp(triggerDutyId);
    const controlWaitMs = duration(waitStartedAtMs, waitEndedAtMs);
    state.backpressure.push({
      triggerDutyId,
      settledDutyId: entry.dutyId,
      inFlightDutyCountBeforeWait: input.maxInFlightDuties,
      waitStartedAtMs,
      waitEndedAtMs,
      controlWaitMs,
      timingAuthority: controlWaitMs == null ? 'unavailable' : 'host-backpressure-await',
    });
    if (!outcome.ok) {
      return finish({ phase: 'queue-completion', dutyId: entry.dutyId, error: outcome.error });
    }
    if (timingFailures.length) return finish();
    return entry;
  }

  async function submitDutyInternal(duty) {
    if (signal?.aborted) {
      return finish({ phase: 'cancellation', dutyId: duty.dutyId, error: createAbortError(signal) });
    }
    const submitStartedAtMs = timestamp(duty.dutyId);
    if (timingFailures.length) return finish();
    const sequence = ++state.sequence;
    const { submitted, submittedAtMs, fenceOutcome, error, timingError } =
      submitQueuePrefix(queue, duty.commandBuffers, now);
    recordTimingFailure(duty.dutyId, timingError);
    const submitReturnedAtMs = submitted ? submittedAtMs : timestamp(duty.dutyId);
    state.duties.push({
      dutyId: duty.dutyId,
      sequence,
      metadata: clone(duty.metadata || {}),
      status: fenceOutcome ? 'in-flight' : 'failed',
      submitStartedAtMs,
      submitReturnedAtMs,
      submittedAtMs: submitted ? submittedAtMs : null,
      completedAtMs: null,
      submitDurationMs: submitted ? duration(submitStartedAtMs, submitReturnedAtMs) : null,
      rawQueueDurationMs: null,
      timingAuthority: fenceOutcome ? 'queue-work-done-prefix-fence-pending'
        : submitted ? 'queue-work-done-fence-creation-failed' : 'queue-submit-call-failed',
      failure: fenceOutcome ? null : normalizeError(error),
    });
    if (!fenceOutcome) {
      return finish({ phase: submitted ? 'queue-fence-creation' : 'queue-submission', dutyId: duty.dutyId, error });
    }
    state.inFlight.push({ dutyId: duty.dutyId, sequence, submittedAtMs, fenceOutcome });
    state.maxObservedInFlightDuties = Math.max(
      state.maxObservedInFlightDuties,
      state.inFlight.length,
    );
    if (timingFailures.length) return finish();

    try {
      await yieldToBrowser({
        dutyId: duty.dutyId,
        sequence,
        metadata: deepFreeze(clone(duty.metadata || {})),
        inFlightDutyCount: state.inFlight.length,
        maxInFlightDuties: input.maxInFlightDuties,
      });
    } catch (error) {
      return finish({ phase: 'browser-yield', dutyId: duty.dutyId, error });
    }
    if (signal?.aborted) {
      return finish({ phase: 'cancellation', dutyId: duty.dutyId, error: createAbortError(signal) });
    }

    let settledEntry = null;
    if (state.inFlight.length >= input.maxInFlightDuties) {
      settledEntry = await settleOldestWithBackpressure(duty.dutyId);
    }
    if (signal?.aborted) {
      return finish({ phase: 'cancellation', dutyId: duty.dutyId, error: createAbortError(signal) });
    }
    return deepFreeze({
      status: 'admitted',
      dutyId: duty.dutyId,
      sequence,
      backpressureApplied: settledEntry != null,
      settledDutyId: settledEntry?.dutyId || null,
      inFlightDutyCount: state.inFlight.length,
      maxInFlightDuties: input.maxInFlightDuties,
      authority: 'queue-submitted-with-bounded-prefix-completion',
    });
  }

  function submitDuty(duty = {}) {
    if (state.status !== 'active') {
      throw new Error(`bounded GPU submission queue is ${state.status}`);
    }
    if (draining) throw new Error('bounded GPU submission queue is draining');
    if (!isPlainObject(duty)) throw new TypeError('GPU duty must be an object');
    if (!isNonEmptyString(duty.dutyId)) {
      throw new TypeError('dutyId must be a non-empty caller-owned identity');
    }
    if (state.dutyIds.has(duty.dutyId)) {
      throw new Error(`duplicate GPU duty ${duty.dutyId}`);
    }
    if (duty.submit != null) {
      throw new TypeError('GPU duty submit callbacks are unsupported; provide commandBuffers');
    }
    if (!Array.isArray(duty.commandBuffers) || duty.commandBuffers.length === 0) {
      throw new TypeError('GPU duty commandBuffers must be a non-empty array');
    }
    if (duty.metadata != null && !isPlainObject(duty.metadata)) {
      throw new TypeError('GPU duty metadata must be an object when provided');
    }
    let metadata;
    try {
      metadata = clone(duty.metadata || {});
    } catch {
      throw new TypeError('GPU duty metadata must be JSON-serializable');
    }
    const commandBuffers = [...duty.commandBuffers];
    state.dutyIds.add(duty.dutyId);
    const operation = admissionTail.then(() => {
      if (state.status !== 'active') throw terminalStateError();
      return submitDutyInternal({ dutyId: duty.dutyId, commandBuffers, metadata });
    });
    admissionTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async function drainSubmitted() {
    await admissionTail;
    if (state.status === 'drained') return snapshot();
    if (state.status === 'failed' || state.status === 'cancelled') {
      throw terminalStateError();
    }
    return finish();
  }

  function drain() {
    // Seal admission now, but let already queued calls finish in call order.
    return draining ??= drainSubmitted().finally(() => { draining = null; });
  }

  return Object.freeze({
    schema: WEBGPU_BOUNDED_GPU_SUBMISSION_REPORT_SCHEMA,
    maxInFlightDuties: input.maxInFlightDuties,
    submitDuty,
    drain,
    snapshot,
  });
}
