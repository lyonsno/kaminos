import { createAdaptiveRangePlanner } from './adaptive-command-duty.js';
import { WEBGPU_COOPERATIVE_BOUNDARY_MANIFEST_SCHEMA } from './cooperative-boundary-manifest.js';
import { captureQueuePrefix, observeQueuePrefix, readQueueTime, retireOldestPrefix } from './queue-prefix.js';

export const WEBGPU_COOPERATIVE_EXECUTION_REPORT_SCHEMA =
  'kaminos.webgpu-cooperative-execution-report.v0';
export const WEBGPU_COOPERATIVE_PROGRESS_SCHEMA =
  'kaminos.webgpu-cooperative-progress.v0';
export const WEBGPU_COOPERATIVE_RANGE_SCHEMA =
  'kaminos.webgpu-cooperative-range.v0';

const SCHEDULING_MODES = new Set(['cooperative', 'disabled']);
const COMPLETION_POLICIES = new Set(['strict-prefix', 'bounded-prefix']);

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

function requirePositiveSafeInteger(name, value) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive safe integer`);
  }
  return value;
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
        : 'cooperative execution was cancelled',
  );
  error.name = 'AbortError';
  return error;
}

function createFixedRangePlanner({
  plannerId,
  unit,
  totalItems,
  chunkItems,
  metadata,
  maxPendingRanges = 1,
  ranges,
}) {
  // The boundary owns this history. Only public snapshots need a detached copy.
  let status = 'active';
  let issuedItems = 0;
  let completedItems = 0;
  const pendingRanges = new Map();
  let failure = null;

  function snapshot() {
    return clone({
      status,
      plannerId,
      unit,
      totalItems,
      issuedItems,
      completedItems,
      progress: completedItems / totalItems,
      maxPendingRanges,
      pendingRangeId: pendingRanges.keys().next().value ?? null,
      pendingRangeIds: [...pendingRanges.keys()],
      pendingRangeCount: pendingRanges.size,
      rangeCount: ranges.length,
      actualRangeCount: status === 'complete' ? ranges.length : null,
      rangeCountAuthority: status === 'complete' ? 'actual' : 'open-until-completion',
      ranges,
      failure,
    });
  }

  function interrupt() {
    if (status !== 'active') return;
    for (const { rangeIndex } of pendingRanges.values()) {
      ranges[rangeIndex].status = 'interrupted';
    }
    pendingRanges.clear();
    status = 'interrupted';
  }

  return Object.freeze({
    interrupt,
    nextRange() {
      if (status === 'failed' || status === 'interrupted') {
        throw new Error(`${status} planner cannot produce another range`);
      }
      if (status === 'complete') return null;
      if (pendingRanges.size >= maxPendingRanges) {
        throw new Error(
          `pending range capacity ${maxPendingRanges} must retire before another range is issued`,
        );
      }
      if (issuedItems === totalItems) return null;
      const itemStart = issuedItems;
      const itemCount = Math.min(chunkItems, totalItems - itemStart);
      const rangeIndex = ranges.length;
      const pendingRange = deepFreeze({
        schema: WEBGPU_COOPERATIVE_RANGE_SCHEMA,
        plannerId,
        rangeId: `${plannerId}:${rangeIndex}`,
        rangeIndex,
        rangeTotal: null,
        rangeCountAuthority: 'actual-after-completion',
        unit,
        itemStart,
        itemEnd: itemStart + itemCount,
        itemCount,
        totalItems,
        completedItemsBefore: itemStart,
        completedItemsAfter: itemStart + itemCount,
        progressBefore: itemStart / totalItems,
        progressAfter: (itemStart + itemCount) / totalItems,
        plannedChunkItems: chunkItems,
        metadata: clone(metadata),
      });
      issuedItems = pendingRange.itemEnd;
      pendingRanges.set(pendingRange.rangeId, pendingRange);
      ranges.push({ ...clone(pendingRange), status: 'pending-completion' });
      return pendingRange;
    },

    hasPendingRange(rangeId) {
      return pendingRanges.has(rangeId);
    },

    completeRange(rangeId, detail = {}) {
      if (status !== 'active' || pendingRanges.size === 0) {
        throw new Error('planner has no active range to complete');
      }
      // Retirement is FIFO, so the pending ranges form a contiguous suffix.
      const range = pendingRanges.get(rangeId);
      if (range?.rangeIndex !== ranges.length - pendingRanges.size) {
        throw new Error('range does not match the oldest pending planner range');
      }
      completedItems = range.itemEnd;
      status = completedItems === totalItems ? 'complete' : 'active';
      pendingRanges.delete(rangeId);
      ranges[range.rangeIndex] = {
        ...ranges[range.rangeIndex],
        ...clone(detail),
        status: 'completed',
      };
      return { completedItems, status };
    },

    failRange(rangeId, phase, error) {
      if (status !== 'active' || pendingRanges.size === 0) return;
      const pendingRange = pendingRanges.get(rangeId);
      if (!pendingRange) throw new Error('range does not match a pending planner range');
      failure = {
        rangeId,
        rangeIndex: pendingRange.rangeIndex,
        phase,
        error: normalizeError(error),
      };
      interrupt();
      ranges[pendingRange.rangeIndex] = {
        ...ranges[pendingRange.rangeIndex],
        status: 'failed',
        failure: clone(failure),
      };
      status = 'failed';
    },

    snapshot,
  });
}

function decorateError(error, report) {
  const decorated = error instanceof Error ? error : new Error(String(error));
  try {
    Object.defineProperty(decorated, 'cooperativeExecutionReport', {
      value: report,
      configurable: true,
      enumerable: false,
    });
  } catch {
    decorated.cooperativeExecutionReport = report;
  }
  return decorated;
}

export function createWebGpuCooperativeExecution(input = {}) {
  if (!isPlainObject(input)) throw new TypeError('cooperative execution input must be an object');
  const runtime = input.runtime;
  const manifest = input.manifest;
  if (!runtime || typeof runtime !== 'object') throw new TypeError('runtime must be an object');
  if (manifest?.schema !== WEBGPU_COOPERATIVE_BOUNDARY_MANIFEST_SCHEMA) {
    throw new TypeError('a cooperative boundary manifest is required');
  }
  if (runtime.routeId !== manifest.routeId) throw new Error('cooperative execution runtime route mismatch');
  if (typeof runtime.runInvocation !== 'function') {
    throw new TypeError('runtime.runInvocation must be available');
  }
  if (!runtime.queue || typeof runtime.queue !== 'object') {
    throw new TypeError('runtime.queue must be available');
  }
  if (!isNonEmptyString(input.invocationId)) {
    throw new TypeError('invocationId must be a non-empty caller-owned identity');
  }
  const schedulingMode = input.schedulingMode || 'cooperative';
  if (!SCHEDULING_MODES.has(schedulingMode)) {
    throw new TypeError('schedulingMode must be cooperative or disabled');
  }
  const completionPolicy = input.completionPolicy || 'strict-prefix';
  if (!COMPLETION_POLICIES.has(completionPolicy)) {
    throw new TypeError('completionPolicy must be strict-prefix or bounded-prefix');
  }
  if (completionPolicy === 'bounded-prefix' && schedulingMode !== 'cooperative') {
    throw new TypeError('bounded-prefix completion requires cooperative scheduling');
  }
  if (completionPolicy === 'bounded-prefix') {
    requirePositiveSafeInteger('maxInFlightGpuDuties', input.maxInFlightGpuDuties);
    const adaptiveGpuBoundary = manifest.phases
      .flatMap(phase => phase.boundaries)
      .find(boundary => boundary.kind === 'gpu-command' && boundary.chunking.mode === 'adaptive');
    if (adaptiveGpuBoundary) {
      throw new TypeError(
        `bounded-prefix completion supports fixed GPU boundaries only; ${adaptiveGpuBoundary.boundaryId} is adaptive`,
      );
    }
  } else if (input.maxInFlightGpuDuties != null) {
    throw new TypeError('maxInFlightGpuDuties is available only with bounded-prefix completion');
  }
  const maxInFlightGpuDuties = completionPolicy === 'bounded-prefix'
    ? input.maxInFlightGpuDuties
    : 1;
  if (input.onProgress != null && typeof input.onProgress !== 'function') {
    throw new TypeError('onProgress must be a function when provided');
  }
  if (input.now != null && typeof input.now !== 'function') {
    throw new TypeError('now must be a function when provided');
  }
  const now = input.now || (() => globalThis.performance?.now?.() ?? Date.now());
  const inferenceControl = input.inferenceControl ?? null;
  if (inferenceControl != null && typeof inferenceControl.runDuty !== 'function') {
    throw new TypeError('inferenceControl must expose runDuty');
  }
  if (inferenceControl && input.signal && input.signal !== inferenceControl.signal) {
    throw new TypeError('inferenceControl and execution must share the same AbortSignal');
  }
  const signal = input.signal || inferenceControl?.signal || null;
  if (signal != null && typeof signal.aborted !== 'boolean') {
    throw new TypeError('signal must be an AbortSignal when provided');
  }

  const definitions = new Map();
  const boundaryStates = new Map();
  for (const phase of manifest.phases) {
    for (const boundary of phase.boundaries) {
      definitions.set(boundary.boundaryId, { phase, boundary });
      boundaryStates.set(boundary.boundaryId, {
        phaseId: phase.phaseId,
        boundaryId: boundary.boundaryId,
        kind: boundary.kind,
        unit: boundary.unit,
        status: 'pending',
        totalItems: boundary.totalItems,
        completedItems: 0,
        progressWeight: boundary.progressWeight,
        planner: null,
        controller: null,
        ranges: [],
        failure: null,
      });
    }
  }

  const state = {
    status: 'pending',
    startedAtMs: null,
    endedAtMs: null,
    failure: null,
    currentPhaseId: null,
    currentBoundaryId: null,
    schedulerRevision: null,
    invocationScheduler: null,
    runCalled: false,
    terminalQueueFenceObserved: false,
    submittedGpuDutyCount: 0,
    observedPrefixFenceCount: 0,
    unfencedSubmittedGpuDutyCount: 0,
    gpuDuties: [],
    inFlightGpuDuties: [],
    maxObservedInFlightGpuDuties: 0,
  };

  function checkCancellation() {
    if (signal?.aborted) throw createAbortError(signal);
  }

  function boundaryProgress(boundaryState) {
    if (boundaryState.totalItems == null) return null;
    return boundaryState.completedItems / boundaryState.totalItems;
  }

  function createProgress() {
    const phases = manifest.phases.map(phase => {
      const states = phase.boundaries.map(boundary => boundaryStates.get(boundary.boundaryId));
      const allTotalsKnown = states.every(boundary => boundary.totalItems != null);
      const totalItems = allTotalsKnown
        ? states.reduce((sum, boundary) => sum + boundary.totalItems, 0)
        : null;
      const completedItems = states.reduce((sum, boundary) => sum + boundary.completedItems, 0);
      const completedWeight = allTotalsKnown
        ? states.reduce(
            (sum, boundary) => sum + boundary.progressWeight * boundaryProgress(boundary),
            0,
          )
        : null;
      const progress = completedWeight == null ? null : completedWeight / phase.progressWeight;
      const statuses = new Set(states.map(boundary => boundary.status));
      const phaseStatus = statuses.has('failed')
        ? 'failed'
        : statuses.has('cancelled')
          ? 'cancelled'
          : statuses.has('interrupted')
            ? 'interrupted'
            : states.every(boundary => boundary.status === 'complete')
              ? 'complete'
              : states.some(boundary => boundary.status === 'active')
                ? 'active'
                : 'pending';
      return {
        phaseId: phase.phaseId,
        status: phaseStatus,
        completedItems,
        totalItems,
        progress,
        percent: progress == null ? null : progress * 100,
        completedWeight,
        totalWeight: phase.progressWeight,
      };
    });
    const allTotalsKnown = [...boundaryStates.values()].every(boundary => boundary.totalItems != null);
    const completedItems = [...boundaryStates.values()]
      .reduce((sum, boundary) => sum + boundary.completedItems, 0);
    const totalItems = allTotalsKnown
      ? [...boundaryStates.values()].reduce((sum, boundary) => sum + boundary.totalItems, 0)
      : null;
    const completedWeight = allTotalsKnown
      ? [...boundaryStates.values()].reduce(
          (sum, boundary) => sum + boundary.progressWeight * boundaryProgress(boundary),
          0,
        )
      : null;
    const progress = completedWeight == null ? null : completedWeight / manifest.progressWeight;
    return deepFreeze({
      schema: WEBGPU_COOPERATIVE_PROGRESS_SCHEMA,
      routeId: manifest.routeId,
      invocationId: input.invocationId,
      status: state.status,
      completedItems,
      totalItems,
      progress,
      percent: progress == null ? null : progress * 100,
      completedWeight,
      totalWeight: manifest.progressWeight,
      currentPhaseId: state.currentPhaseId,
      currentBoundaryId: state.currentBoundaryId,
      phases,
    });
  }

  function emitProgress(boundaryState) {
    const progress = createProgress();
    if (input.onProgress) {
      try {
        input.onProgress(progress);
      } catch (error) {
        throw failExecution(error, 'progress-callback', boundaryState);
      }
    }
    return progress;
  }

  function createReport() {
    const gpuBoundaryCount = [...definitions.values()]
      .filter(definition => definition.boundary.kind === 'gpu-command').length;
    const queueCompletionAuthority = gpuBoundaryCount === 0
      ? 'not-applicable'
      : state.submittedGpuDutyCount === 0
        ? 'no-gpu-duty-submitted'
        : state.unfencedSubmittedGpuDutyCount > 0
          ? 'incomplete-prefix-fence-authority'
          : schedulingMode === 'cooperative'
        ? completionPolicy === 'bounded-prefix'
          ? 'bounded-per-gpu-duty-prefix-fence'
          : 'per-gpu-duty-prefix-fence'
        : state.terminalQueueFenceObserved
          ? 'one-terminal-prefix-fence'
          : state.observedPrefixFenceCount === state.submittedGpuDutyCount
            ? 'exceptional-per-duty-prefix-fence'
            : 'terminal-prefix-fence-pending';
    return deepFreeze({
      schema: WEBGPU_COOPERATIVE_EXECUTION_REPORT_SCHEMA,
      status: state.status,
      routeId: manifest.routeId,
      manifestId: manifest.manifestId,
      invocationId: input.invocationId,
      schedulingMode,
      completionPolicy,
      maxInFlightGpuDuties,
      maxObservedInFlightGpuDuties: state.maxObservedInFlightGpuDuties,
      issuedGpuDutyCount: state.gpuDuties.length,
      retiredGpuDutyCount: state.gpuDuties.filter(duty => duty.status === 'retired').length,
      inFlightGpuDutyCount: state.inFlightGpuDuties.length,
      inFlightGpuDutyIds: state.inFlightGpuDuties.map(entry => entry.dutyId),
      gpuDuties: clone(state.gpuDuties),
      schedulerRevision: state.schedulerRevision,
      invocationScheduler: clone(state.invocationScheduler),
      queueCompletionAuthority,
      submittedGpuDutyCount: state.submittedGpuDutyCount,
      observedPrefixFenceCount: state.observedPrefixFenceCount,
      unfencedSubmittedGpuDutyCount: state.unfencedSubmittedGpuDutyCount,
      retention: 'uncapped',
      startedAtMs: state.startedAtMs,
      endedAtMs: state.endedAtMs,
      durationMs: state.startedAtMs == null || state.endedAtMs == null
        ? null
        : state.endedAtMs - state.startedAtMs,
      progress: createProgress(),
      boundaries: manifest.phases.flatMap(phase => phase.boundaries.map(boundary => {
        const boundaryState = boundaryStates.get(boundary.boundaryId);
        const plannerSnapshot = boundaryState.planner?.snapshot() || null;
        return {
          phaseId: phase.phaseId,
          boundaryId: boundary.boundaryId,
          kind: boundary.kind,
          unit: boundary.unit,
          status: boundaryState.status,
          completedItems: boundaryState.completedItems,
          totalItems: boundaryState.totalItems,
          progress: boundaryProgress(boundaryState),
          progressWeight: boundary.progressWeight,
          rangeCount: boundaryState.ranges.length,
          actualRangeCount: boundaryState.status === 'complete'
            ? boundaryState.ranges.length
            : null,
          rangeCountAuthority: boundaryState.status === 'complete'
            ? 'actual'
            : 'open-until-completion',
          ranges: clone(boundaryState.ranges),
          planner: clone(plannerSnapshot),
          resources: clone(boundary.resources),
          failure: clone(boundaryState.failure),
        };
      })),
      runtimeTelemetry: {
        commandDuties: runtime.commandDuties?.snapshot?.() || null,
        hostPhases: runtime.hostPhases?.snapshot?.() || null,
      },
      failure: clone(state.failure),
      lastTrustworthyBoundary: clone(
        [...boundaryStates.values()].findLast(boundary => boundary.ranges.length > 0) || null,
      ),
    });
  }

  function timestamp(boundaryState = null, range = null) {
    const { time, timingError } = readQueueTime(now);
    if (!timingError) return time;
    if (range) failRange(boundaryState, range, 'timing', timingError);
    throw failExecution(timingError, 'timing', boundaryState);
  }

  function isCancellation(error) {
    return error?.name === 'AbortError' && signal?.aborted === true;
  }

  function failExecution(error, phase, boundaryState = null, diagnostics = {}) {
    // The consumer may already have issued the next stage before waiting on
    // this stage's fence. No pending range can ever run after terminal failure.
    for (const other of boundaryStates.values()) {
      if (other.status !== 'active') continue;
      other.planner?.interrupt();
      other.status = 'interrupted';
    }
    const cancelled = isCancellation(error);
    const status = cancelled ? 'cancelled' : 'failed';
    const secondaryFailures = clone(diagnostics.secondaryFailures || []);
    if (boundaryState) {
      boundaryState.status = status;
      boundaryState.failure = {
        phase: cancelled ? 'cancellation' : phase,
        error: normalizeError(error),
        secondaryFailures,
      };
    }
    state.status = status;
    state.failure = {
      phase: cancelled ? 'cancellation' : phase,
      boundaryId: boundaryState?.boundaryId || null,
      error: normalizeError(error),
      secondaryFailures,
    };
    const end = phase === 'timing' ? { time: null } : readQueueTime(now);
    state.endedAtMs = end.time;
    if (end.timingError) secondaryFailures.push({ phase: 'timing', error: normalizeError(end.timingError) });
    return decorateError(error, createReport());
  }

  function requirePendingRange(boundaryState, range) {
    if (!range || typeof range !== 'object') throw new TypeError('range must be an object');
    if (!boundaryState.planner.hasPendingRange(range.rangeId)) {
      throw new Error(`range ${range.rangeId || '<missing>'} is not pending for ${boundaryState.boundaryId}`);
    }
  }

  function completeRange(boundaryState, range, detail) {
    const result = boundaryState.planner.completeRange(range.rangeId, detail);
    boundaryState.completedItems = result.completedItems;
    boundaryState.status = result.status;
  }

  function failRange(boundaryState, range, phase, error) {
    const { planner } = boundaryState;
    if (planner?.hasPendingRange(range?.rangeId)) planner.failRange(range.rangeId, phase, error);
  }

  function createPlanner(definition, boundaryState, totalItems) {
    const plannerId = `${input.invocationId}:${definition.boundary.boundaryId}:range`;
    if (definition.boundary.chunking.mode === 'adaptive' && schedulingMode === 'cooperative') {
      return createAdaptiveRangePlanner({
        plannerId,
        unit: definition.boundary.unit,
        totalItems,
        initialChunkItems: definition.boundary.chunking.initialItems,
        targetDurationMs: definition.boundary.chunking.targetDurationMs,
        adjustmentGain: definition.boundary.chunking.adjustmentGain,
        bounds: {
          minChunkItems: definition.boundary.chunking.minItems,
          maxChunkItems: definition.boundary.chunking.maxItems,
        },
        metadata: {
          manifestId: manifest.manifestId,
          routeId: manifest.routeId,
          phaseId: definition.phase.phaseId,
          boundaryId: definition.boundary.boundaryId,
        },
      }, boundaryState.ranges);
    }
    const chunkItems = definition.boundary.chunking.mode === 'adaptive'
      ? definition.boundary.chunking.initialItems
      : definition.boundary.chunking.chunkItems;
    return createFixedRangePlanner({
      plannerId,
      ranges: boundaryState.ranges,
      unit: definition.boundary.unit,
      totalItems,
      chunkItems,
      maxPendingRanges: completionPolicy === 'bounded-prefix'
        && definition.boundary.kind === 'gpu-command'
        ? maxInFlightGpuDuties
        : 1,
      metadata: {
        manifestId: manifest.manifestId,
        routeId: manifest.routeId,
        phaseId: definition.phase.phaseId,
        boundaryId: definition.boundary.boundaryId,
      },
    });
  }

  function updateGpuDuty(entry, detail) {
    state.gpuDuties[entry.dutyIndex] = {
      ...state.gpuDuties[entry.dutyIndex],
      ...clone(detail),
    };
  }

  function registerBoundedGpuDuty({
    boundaryId,
    boundaryState,
    range,
    encoded,
    submittedAtMs,
    timingError,
    prefixFence,
  }) {
    const dutyIndex = state.gpuDuties.length;
    const entry = {
      dutyId: range.rangeId,
      dutyIndex,
      boundaryState,
      range,
      encoded,
      submittedAtMs,
      timingError,
      fenceOutcome: prefixFence,
    };
    state.gpuDuties.push({
      dutyId: entry.dutyId,
      rangeId: range.rangeId,
      rangeIndex: range.rangeIndex,
      boundaryId,
      status: 'issued',
      submittedAtMs,
      retiredAtMs: null,
      rawQueueDurationMs: null,
      timingAuthority: 'queue-work-done-prefix-fence-pending',
      failure: null,
    });
    state.inFlightGpuDuties.push(entry);
    state.maxObservedInFlightGpuDuties = Math.max(
      state.maxObservedInFlightGpuDuties,
      state.inFlightGpuDuties.length,
    );
    return entry;
  }

  async function settleOldestGpuDuty(interrupted) {
    const entry = state.inFlightGpuDuties[0];
    const outcome = await retireOldestPrefix(state.inFlightGpuDuties);
    const errors = [];
    if (!outcome.ok) errors.push({ phase: 'queue-completion', error: outcome.error });
    for (const error of [entry.timingError, outcome.timingError]) {
      if (error) errors.push({ phase: 'timing', error });
    }
    const duration = entry.submittedAtMs == null || outcome.completedAtMs == null
      ? null : outcome.completedAtMs - entry.submittedAtMs;
    updateGpuDuty(entry, {
      status: !outcome.ok ? 'failed'
        : interrupted || errors.length ? 'retired-after-failure' : 'retired',
      retiredAtMs: outcome.completedAtMs,
      rawQueueDurationMs: duration,
      timingAuthority: !outcome.ok ? 'queue-work-done-prefix-fence-rejected'
        : duration == null ? 'unavailable' : 'queue-work-done',
      failure: outcome.ok ? null : normalizeError(outcome.error),
    });
    return { duration, errors };
  }

  async function drainGpuDutiesAfterFailure() {
    const secondaryFailures = [];
    while (state.inFlightGpuDuties.length > 0) {
      const { dutyId } = state.inFlightGpuDuties[0];
      const { errors } = await settleOldestGpuDuty(true);
      for (const { phase, error } of errors) {
        secondaryFailures.push({ phase, dutyId, error: normalizeError(error) });
      }
    }
    return secondaryFailures;
  }

  async function retireOldestGpuDuty() {
    const entry = state.inFlightGpuDuties[0];
    if (!entry) return null;
    const { duration, errors } = await settleOldestGpuDuty(false);
    if (errors.length) {
      const [{ error, phase }, ...other] = errors;
      failRange(entry.boundaryState, entry.range, phase, error);
      const secondaryFailures = other.map(row => ({
        phase: row.phase, dutyId: entry.dutyId, error: normalizeError(row.error),
      }));
      secondaryFailures.push(...await drainGpuDutiesAfterFailure());
      throw failExecution(error, phase, entry.boundaryState, { secondaryFailures });
    }
    completeRange(entry.boundaryState, entry.range, {
      timingAuthority: 'queue-work-done',
      observedDurationMs: duration,
    });
    emitProgress(entry.boundaryState);
    return entry;
  }

  async function drainGpuDuties() {
    while (state.inFlightGpuDuties.length > 0) {
      await retireOldestGpuDuty();
    }
  }

  function startBoundary(boundaryId, options = {}, schedulerInvocation) {
    checkCancellation();
    const definition = definitions.get(boundaryId);
    if (!definition) throw new Error(`unknown cooperative boundary: ${boundaryId}`);
    const boundaryState = boundaryStates.get(boundaryId);
    if (boundaryState.controller) throw new Error(`cooperative boundary ${boundaryId} was already started`);
    const declaredTotal = definition.boundary.totalItems;
    const totalItems = options.totalItems ?? declaredTotal;
    requirePositiveSafeInteger(`${boundaryId}.totalItems`, totalItems);
    if (declaredTotal != null && options.totalItems != null && options.totalItems !== declaredTotal) {
      throw new Error(`${boundaryId}.totalItems does not match the boundary manifest`);
    }
    boundaryState.totalItems = totalItems;
    boundaryState.status = 'active';
    boundaryState.boundary = definition.boundary;
    boundaryState.planner = createPlanner(definition, boundaryState, totalItems);

    async function yieldAfterDuty(range) {
      if (schedulingMode !== 'cooperative' || definition.boundary.yieldPolicy !== 'after-duty') return null;
      return schedulerInvocation.yieldToBrowser({
        reason: completionPolicy === 'bounded-prefix'
          && definition.boundary.kind === 'gpu-command'
          ? 'cooperative-boundary-duty-issued'
          : 'cooperative-boundary-duty-complete',
        metadata: {
          manifestId: manifest.manifestId,
          phaseId: definition.phase.phaseId,
          boundaryId,
          rangeId: range.rangeId,
          rangeIndex: range.rangeIndex,
        },
      });
    }

    let gpuDutyAdmissionTail = Promise.resolve();
    async function acquireGpuDutyAdmission() {
      const predecessor = gpuDutyAdmissionTail;
      let release;
      gpuDutyAdmissionTail = new Promise(resolve => {
        release = resolve;
      });
      await predecessor;
      return release;
    }

    const controller = {
      boundaryId,
      kind: definition.boundary.kind,
      unit: definition.boundary.unit,

      nextRange() {
        checkCancellation();
        const range = boundaryState.planner.nextRange();
        if (range) {
          state.currentPhaseId = definition.phase.phaseId;
          state.currentBoundaryId = boundaryId;
        }
        return range;
      },

      async runGpuDuty(range, handlers = {}) {
        const releaseAdmission = await acquireGpuDutyAdmission();
        try {
          checkCancellation();
          if (completionPolicy === 'bounded-prefix'
              && state.inFlightGpuDuties.some(entry => entry.boundaryState !== boundaryState)) {
            await drainGpuDuties();
          }
          if (definition.boundary.kind !== 'gpu-command') {
            throw new Error(`${boundaryId} is not a gpu-command boundary`);
          }
          requirePendingRange(boundaryState, range);
          if (typeof handlers.encode !== 'function') {
            const error = new TypeError('GPU duty encode must be a function');
            failRange(boundaryState, range, 'command-encoding', error);
            throw failExecution(error, 'command-encoding', boundaryState);
          }
          if (handlers.submit != null) {
            const error = new TypeError(
              'GPU duty submit callbacks are unsupported; encode must return command buffers',
            );
            failRange(boundaryState, range, 'command-encoding', error);
            throw failExecution(error, 'command-encoding', boundaryState);
          }

        let descriptor = {
          phase: definition.phase.phaseId,
          kind: definition.boundary.commandDutyKind,
          metadata: {
            ...clone(definition.boundary.metadata),
            manifestId: manifest.manifestId,
            boundaryId,
            rangeId: range.rangeId,
            rangeIndex: range.rangeIndex,
            itemStart: range.itemStart,
            itemEnd: range.itemEnd,
            itemCount: range.itemCount,
            totalItems: range.totalItems,
            unit: range.unit,
          },
        };
        let prepared = false;
        let encoded;
        try {
          if (schedulingMode === 'cooperative') {
            if (typeof runtime.prepareCommandDutyAtBoundary !== 'function') {
              throw new Error('cooperative GPU duties require runtime.prepareCommandDutyAtBoundary');
            }
            descriptor = await runtime.prepareCommandDutyAtBoundary(descriptor, schedulerInvocation);
            prepared = true;
            checkCancellation();
          }
          encoded = await handlers.encode({
            range,
            commandDuty: deepFreeze(clone(descriptor)),
            schedulerInvocation,
          });
        } catch (error) {
          const secondaryFailures = [];
          if (prepared && typeof runtime.settleCommandDuty === 'function') {
            try {
              runtime.settleCommandDuty(descriptor, {
                status: 'failed-before-encode',
                phase: 'command-encoding',
                error,
              });
            } catch (settlementError) {
              secondaryFailures.push({
                phase: 'scheduler-settlement',
                error: normalizeError(settlementError),
              });
            }
          }
          failRange(boundaryState, range, 'command-encoding', error);
          throw failExecution(error, 'command-encoding', boundaryState, { secondaryFailures });
        }

        if (prepared && typeof runtime.settleCommandDuty === 'function') {
          try {
            runtime.settleCommandDuty(descriptor, { status: 'encoded' });
          } catch (error) {
            failRange(boundaryState, range, 'scheduler-settlement', error);
            throw failExecution(error, 'scheduler-settlement', boundaryState);
          }
        }

        const commandBuffers = Array.isArray(encoded) ? [...encoded] : [encoded];
        if (commandBuffers.length === 0 || commandBuffers.some(buffer => buffer == null)) {
          const error = new TypeError('GPU duty encode must return command buffers');
          failRange(boundaryState, range, 'command-encoding', error);
          throw failExecution(error, 'command-encoding', boundaryState);
        }

        const submitStartMs = timestamp(boundaryState, range);
        let prefixFence = null;
        let submitted = false;
        let submittedTime;
        let boundedEntry = null;
        let phase = 'queue-submission';
        const capturePrefixFence = () => {
          if (typeof runtime.queue.onSubmittedWorkDone !== 'function') {
            throw new Error('GPU duties require queue.onSubmittedWorkDone');
          }
          // Observe rejections now, even when the recorder returns in a later task.
          const fence = observeQueuePrefix(runtime.queue,
            completionPolicy === 'bounded-prefix' ? now : undefined);
          state.observedPrefixFenceCount += 1;
          return fence;
        };

        try {
          const submit = () => {
            if (submitted) {
              throw new Error('command duty recorder attempted duplicate GPU submission');
            }
            runtime.queue.submit(commandBuffers);
            submitted = true;
            state.submittedGpuDutyCount += 1;
            // Record submit return, not the (potentially expensive) fence call.
            // A failed sample is data, so observation is still installed.
            submittedTime = readQueueTime(now);
            if (schedulingMode === 'cooperative') {
              phase = 'queue-fence-creation';
              prefixFence = capturePrefixFence();
            }
            phase = 'queue-submission';
            if (completionPolicy === 'bounded-prefix') {
              boundedEntry = registerBoundedGpuDuty({
                boundaryId,
                boundaryState,
                range,
                encoded,
                submittedAtMs: submittedTime.time,
                timingError: submittedTime.timingError,
                prefixFence,
              });
            } else if (submittedTime.timingError && !prefixFence) {
              phase = 'timing';
              throw submittedTime.timingError;
            }
          };
          if (runtime.commandDuties?.measureSubmission) {
            await runtime.commandDuties.measureSubmission(descriptor, submit);
          } else {
            submit();
          }
          if (!submitted) throw new Error('command duty recorder did not submit GPU work');
          if (schedulingMode === 'cooperative' && !prefixFence) {
            throw new Error('command duty recorder suppressed a queue fence failure');
          }
        } catch (error) {
          const secondaryFailures = [];
          if (submitted && completionPolicy === 'bounded-prefix') {
            if (!boundedEntry) {
              try {
                if (!prefixFence) prefixFence = capturePrefixFence();
                boundedEntry = registerBoundedGpuDuty({
                  boundaryId,
                  boundaryState,
                  range,
                  encoded,
                  submittedAtMs: submittedTime?.time ?? null,
                  timingError: submittedTime?.timingError,
                  prefixFence,
                });
              } catch (fenceError) {
                state.unfencedSubmittedGpuDutyCount += 1;
                if (submittedTime?.timingError && submittedTime.timingError !== error) {
                  secondaryFailures.push({ phase: 'timing', error: normalizeError(submittedTime.timingError) });
                }
                secondaryFailures.push({
                  phase: 'queue-prefix-drain',
                  error: normalizeError(fenceError),
                });
              }
            }
            failRange(boundaryState, range, phase, error);
            if (boundedEntry) {
              secondaryFailures.push(...await drainGpuDutiesAfterFailure());
            }
            throw failExecution(error, phase, boundaryState, { secondaryFailures });
          }
          if (submittedTime?.timingError && submittedTime.timingError !== error) {
            secondaryFailures.push({ phase: 'timing', error: normalizeError(submittedTime.timingError) });
          }
          if (submitted) {
            try {
              const outcome = await (prefixFence ?? capturePrefixFence());
              if (!outcome.ok) {
                secondaryFailures.push({ phase: 'queue-completion', error: normalizeError(outcome.error) });
              }
            } catch (fenceError) {
              state.unfencedSubmittedGpuDutyCount += 1;
              secondaryFailures.push({
                phase: 'queue-prefix-drain',
                error: normalizeError(fenceError),
              });
            }
          }
          failRange(boundaryState, range, phase, error);
          throw failExecution(error, phase, boundaryState, { secondaryFailures });
        }

        if (completionPolicy === 'bounded-prefix') {
          if (boundedEntry.timingError) await drainGpuDuties();
          try {
            await yieldAfterDuty(range);
          } catch (error) {
            failRange(boundaryState, range, 'browser-yield', error);
            const secondaryFailures = await drainGpuDutiesAfterFailure();
            throw failExecution(error, 'browser-yield', boundaryState, { secondaryFailures });
          }
          const retired = state.inFlightGpuDuties.length >= maxInFlightGpuDuties
            ? await retireOldestGpuDuty()
            : null;
          return {
            range,
            encoded,
            queueCompletionAuthority: 'bounded-prefix-fence',
            settledRangeId: retired?.range.rangeId || null,
          };
        }

        // A rejected observed fence is a completion failure, not an
        // unobserved submission. Do not drain the same rejection a second time.
        if (prefixFence) {
          const outcome = await prefixFence;
          if (!outcome.ok) {
            failRange(boundaryState, range, 'queue-completion', outcome.error);
            const secondaryFailures = submittedTime.timingError
              ? [{ phase: 'timing', error: normalizeError(submittedTime.timingError) }] : [];
            throw failExecution(outcome.error, 'queue-completion', boundaryState, { secondaryFailures });
          }
        }
        const { time: completedAtMs, timingError } = submittedTime.timingError ? submittedTime : readQueueTime(now);
        if (timingError) {
          failRange(boundaryState, range, 'timing', timingError);
          throw failExecution(timingError, 'timing', boundaryState);
        }

        completeRange(boundaryState, range, {
          timingAuthority: schedulingMode === 'cooperative'
            ? 'queue-work-done'
            : 'host-submit-call-only',
          observedDurationMs: completedAtMs - submitStartMs,
        });
        try {
          await yieldAfterDuty(range);
        } catch (error) {
          throw failExecution(error, 'browser-yield', boundaryState);
        }
        emitProgress(boundaryState);
          return {
            range,
            encoded,
            queueCompletionAuthority: prefixFence
              ? 'immediate-prefix-fence'
              : 'terminal-prefix-fence-pending',
          };
        } finally {
          releaseAdmission();
        }
      },

      async runCpuDuty(range, handlers = {}) {
        checkCancellation();
        if (definition.boundary.kind !== 'cpu-work') {
          throw new Error(`${boundaryId} is not a cpu-work boundary`);
        }
        if (typeof handlers.work !== 'function') throw new TypeError('CPU duty work must be a function');
        requirePendingRange(boundaryState, range);
        if (completionPolicy === 'bounded-prefix') {
          await drainGpuDuties();
          checkCancellation();
        }
        const startedAtMs = timestamp(boundaryState, range);
        try {
          const work = () => handlers.work({ range, schedulerInvocation });
          if (runtime.hostPhases && typeof runtime.runHostPhase === 'function') {
            await runtime.runHostPhase(definition.boundary.hostPhase, work, {
              detail: {
                manifestId: manifest.manifestId,
                boundaryId,
                rangeId: range.rangeId,
                rangeIndex: range.rangeIndex,
                itemStart: range.itemStart,
                itemEnd: range.itemEnd,
                totalItems: range.totalItems,
                unit: range.unit,
              },
            });
          } else {
            await work();
          }
        } catch (error) {
          failRange(boundaryState, range, 'cpu-work', error);
          throw failExecution(error, 'cpu-work', boundaryState);
        }
        completeRange(boundaryState, range, {
          timingAuthority: 'host-work-call',
          observedDurationMs: timestamp(boundaryState, range) - startedAtMs,
        });
        try {
          await yieldAfterDuty(range);
        } catch (error) {
          throw failExecution(error, 'browser-yield', boundaryState);
        }
        emitProgress(boundaryState);
        return { range };
      },

      snapshot() {
        return deepFreeze(clone({
          phaseId: definition.phase.phaseId,
          boundaryId,
          status: boundaryState.status,
          totalItems: boundaryState.totalItems,
          completedItems: boundaryState.completedItems,
          progress: boundaryProgress(boundaryState),
          ranges: boundaryState.ranges,
        }));
      },
    };
    if (inferenceControl) {
      for (const method of ['runGpuDuty', 'runCpuDuty']) {
        const duty = controller[method];
        controller[method] = (...args) => inferenceControl.runDuty(() => duty(...args));
      }
    }
    Object.freeze(controller);
    boundaryState.controller = controller;
    return controller;
  }

  async function run(fn) {
    if (typeof fn !== 'function') throw new TypeError('cooperative execution run requires a function');
    if (state.runCalled) throw new Error('cooperative execution can run only once');
    state.runCalled = true;
    state.status = 'running';
    try {
      state.startedAtMs = timestamp();
      checkCancellation();
      const output = await runtime.runInvocation({ invocationId: input.invocationId }, async invocation => {
        state.schedulerRevision = invocation.schedulerRevision ?? null;
        state.invocationScheduler = clone(invocation.scheduler || null);
        return fn(Object.freeze({
          invocationId: input.invocationId,
          schedulingMode,
          schedulerInvocation: invocation,
          startBoundary(boundaryId, options = {}) {
            return startBoundary(boundaryId, options, invocation);
          },
          progress: createProgress,
          throwIfCancelled: checkCancellation,
        }));
      });
      if (completionPolicy === 'bounded-prefix') {
        await drainGpuDuties();
      }
      checkCancellation();
      const incomplete = [...boundaryStates.values()]
        .filter(boundary => boundary.status !== 'complete')
        .map(boundary => boundary.boundaryId);
      if (incomplete.length > 0) {
        throw new Error(`incomplete cooperative boundaries: ${incomplete.join(', ')}`);
      }
      if (schedulingMode === 'disabled'
        && [...definitions.values()].some(definition => definition.boundary.kind === 'gpu-command')) {
        if (typeof runtime.queue.onSubmittedWorkDone !== 'function') {
          throw new Error('disabled scheduling A/B requires a terminal queue.onSubmittedWorkDone fence');
        }
        await captureQueuePrefix(runtime.queue);
        state.terminalQueueFenceObserved = true;
      }
      state.endedAtMs = timestamp();
      state.status = 'succeeded';
      state.currentPhaseId = null;
      state.currentBoundaryId = null;
      return output;
    } catch (error) {
      if (completionPolicy === 'bounded-prefix' && state.inFlightGpuDuties.length > 0) {
        const priorReport = error?.cooperativeExecutionReport || null;
        const phase = priorReport?.failure?.phase
          || (isCancellation(error) ? 'cancellation' : 'completion');
        const boundaryState = boundaryStates.get(priorReport?.failure?.boundaryId)
          || state.inFlightGpuDuties[0]?.boundaryState
          || null;
        const oldestPending = state.inFlightGpuDuties[0];
        if (boundaryState && oldestPending) {
          failRange(boundaryState, oldestPending.range, phase, error);
        }
        const secondaryFailures = [
          ...(priorReport?.failure?.secondaryFailures || []),
          ...await drainGpuDutiesAfterFailure(),
        ];
        throw failExecution(error, phase, boundaryState, { secondaryFailures });
      }
      if (error?.cooperativeExecutionReport) throw error;
      throw failExecution(
        error,
        isCancellation(error) ? 'cancellation' : 'completion',
      );
    }
  }

  return Object.freeze({
    schema: WEBGPU_COOPERATIVE_EXECUTION_REPORT_SCHEMA,
    routeId: manifest.routeId,
    manifestId: manifest.manifestId,
    invocationId: input.invocationId,
    schedulingMode,
    completionPolicy,
    maxInFlightGpuDuties,
    run,
    progress: createProgress,
    snapshot: createReport,
    finish() {
      if (state.status !== 'succeeded' && state.status !== 'failed' && state.status !== 'cancelled') {
        throw new Error('cooperative execution cannot finish before run settles');
      }
      return createReport();
    },
  });
}
