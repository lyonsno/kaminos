import {
  captureQueuePrefix, observeQueuePrefix, readQueueTime, retireOldestPrefix, submitQueuePrefix,
} from './queue-prefix.js';

const now = () => performance.now();

function throwFailures(failures) {
  if (!failures.size) return;
  const [first] = failures;
  if (failures.size === 1) throw first;
  throw new AggregateError(failures, 'Multiple command duties or cleanup failed', { cause: first });
}

// Accumulate encoded operations and submit at the producer's lawful boundaries.
// Queue completion adapts the FLOP budget; it includes earlier queued GPU work.
export class WebGpuCommandDutyScheduler {
  #unfenced = null;

  constructor(device, { label = 'inference', model = label } = {}) {
    this.device = device; this.label = label; this.model = model;
    this.schedule = null; this.current = null; this.pendingFlops = 0; this.transient = [];
    this.adaptiveFlops = null; this.inFlight = [];
    this.submitting = false; this.settling = false;
    this.stats = { duties: 0, submits: 0, history: [] };
  }

  get cooperative() { return Boolean(this.schedule); }

  // Defaults preserve the Klein/UniMate policy. The producer supplies FLOP
  // estimates, split points and any different scheduling policy.
  setSchedule(schedule) {
    this.#requireFenced();
    if (this.current || this.transient.length) throw new Error('cannot change the command-duty schedule with unsubmitted work');
    if (this.submitting || this.settling || this.inFlight.length) throw new Error('flush pending command duties before changing the schedule');
    if (schedule && (typeof schedule.runtime?.prepareCommandDutyAtBoundary !== 'function'
      || typeof schedule.runtime?.settleCommandDuty !== 'function' || !schedule.invocation)) {
      throw new Error('command-duty schedule requires a route runtime and its queued invocation');
    }
    if (schedule?.maxInFlight !== undefined && (!Number.isSafeInteger(schedule.maxInFlight) || schedule.maxInFlight < 1)) {
      throw new Error('maxInFlight must be a positive safe integer');
    }
    this.schedule = schedule ? { targetDutyMs: 12, dutyFlops: 4e9, dutyFlopsBounds: [2.5e8, 6.4e10], growthLimit: 1.5,
      maxInFlight: 1, ...schedule } : null;
    this.pendingFlops = 0; this.adaptiveFlops = null;
  }

  encoder() { return (this.current ??= this.device.createCommandEncoder({ label: `${this.label}.duty` })); }
  track(buffer) { this.transient.push(buffer); return buffer; }
  addFlops(flops) { this.pendingFlops += flops; }

  budget() {
    if (!this.schedule) return Infinity;
    if (!this.schedule.targetDutyMs) return this.schedule.dutyFlops;
    return this.adaptiveFlops ?? this.schedule.dutyFlops;
  }

  throwIfStopped() {
    const signal = this.schedule?.signal;
    if (!signal?.aborted) return;
    if (signal.reason?.name === 'AbortError') throw signal.reason;
    const error = new Error(String(signal.reason?.message ?? signal.reason ?? `${this.label} stopped`));
    error.name = 'AbortError';
    throw error;
  }

  async boundary(label, { force = false } = {}) {
    if (!this.schedule) {
      if (force && this.current) this.submitNow();
      return;
    }
    this.throwIfStopped();
    if (force || this.pendingFlops >= this.budget()) await this.submitDuty(label);
  }

  #requireFenced() {
    if (this.#unfenced) throw new Error('discard the unfenced command duty before continuing');
  }

  #requireIdle() {
    if (this.submitting) throw new Error('await the pending command-duty submission');
    if (this.settling) throw new Error('await the pending command-duty flush or discard');
  }

  #trackSubmission(prefix, buffers, onComplete) {
    if (!prefix?.submitted) {
      buffers.forEach(buffer => buffer.destroy());
      return;
    }
    this.stats.submits++;
    if (!prefix.fenceOutcome) {
      // Only a later queue fence in discard can cover these commands.
      this.#unfenced = buffers;
      return;
    }
    this.retire(buffers, onComplete, prefix.fenceOutcome, prefix.timingError);
  }

  retire(buffers, onComplete, fenceOutcome = observeQueuePrefix(this.device.queue, now), submitTimingError) {
    const fence = fenceOutcome.then(outcome => {
      if (!outcome.ok) throw outcome.error;
      const timingError = submitTimingError ?? outcome.timingError;
      if (timingError) throw timingError;
      return onComplete?.(outcome.completedAtMs);
    }).finally(() => {
      buffers.forEach(buffer => buffer.destroy());
    });
    // Backpressure, flush and discard consume the same outcome exactly once.
    this.inFlight.push({ fenceOutcome: fence.then(
      () => ({ ok: true }),
      error => ({ ok: false, error }),
    ) });
  }

  submitNow() {
    this.#requireIdle();
    this.#submitNow();
  }

  #submitNow() {
    this.#requireFenced();
    const commands = this.current.finish(); this.current = null;
    const buffers = this.transient; this.transient = []; this.pendingFlops = 0;
    const prefix = submitQueuePrefix(this.device.queue, [commands], now);
    this.#trackSubmission(prefix, buffers);
    if (!prefix.fenceOutcome) throw prefix.error;
  }

  async submitDuty(label) {
    this.#requireIdle();
    return this.#submitDuty(label);
  }

  async #submitDuty(label) {
    this.#requireFenced();
    this.throwIfStopped();
    if (!this.current) return;
    const commands = this.current.finish(); this.current = null;
    const buffers = this.transient; this.transient = [];
    const flops = this.pendingFlops; this.pendingFlops = 0;
    const schedule = this.schedule;
    const { runtime, invocation, control } = schedule;
    let prefix = null;
    const { time: gateStart, timingError } = readQueueTime(now);
    this.submitting = true;
    try {
      if (timingError) throw timingError;
      while (this.inFlight.length >= schedule.maxInFlight) {
        const outcome = await retireOldestPrefix(this.inFlight);
        if (!outcome.ok) throw outcome.error;
      }
      const work = async () => {
        this.throwIfStopped();
        const descriptor = await runtime.prepareCommandDutyAtBoundary({ phase: label, kind: 'compute',
          metadata: { model: this.model, estimatedFlops: flops } }, invocation);
        this.throwIfStopped();
        runtime.settleCommandDuty(descriptor, { status: 'encoded' });
        prefix = submitQueuePrefix(this.device.queue, [commands], now);
        if (!prefix.fenceOutcome) throw prefix.error;
      };
      if (control) await control.runDuty(work); else await work();
    } catch (error) {
      this.#trackSubmission(prefix, buffers);
      throw error;
    } finally { this.submitting = false; }
    const submitted = prefix.submittedAtMs;
    this.stats.duties++;
    const row = { label, estimatedFlops: flops, gateWaitMs: submitted == null ? null : submitted - gateStart,
      dutyFlopsBudget: this.budget(), submittedAt: submitted, inFlightAtSubmit: this.inFlight.length };
    this.stats.history.push(row);
    this.#trackSubmission(prefix, buffers, completedAtMs => {
      row.queueMs = completedAtMs - submitted;
      this.observe(flops, row.queueMs, row.inFlightAtSubmit);
      try { schedule.onDuty?.(row); } catch { /* telemetry must not fail inference */ }
    });
  }

  observe(flops, queueMs, depthAtSubmit = 0) {
    const s = this.schedule;
    if (!s?.targetDutyMs || !(queueMs > 0) || !(flops > 0)) return;
    const [min, max] = s.dutyFlopsBounds;
    const current = this.budget();
    const perDutyMs = queueMs / (1 + depthAtSubmit);
    const ideal = flops * s.targetDutyMs / perDutyMs;
    const next = ideal < current ? ideal : Math.min(ideal, current * s.growthLimit);
    this.adaptiveFlops = Math.min(max, Math.max(min, next));
  }

  async flush(label = 'flush') {
    this.#requireFenced();
    this.#requireIdle();
    this.settling = true;
    try {
      const failures = new Set();
      try {
        if (this.schedule) await this.#submitDuty(label);
        else if (this.current) this.#submitNow();
      } catch (error) {
        failures.add(error);
      }
      // A failure at the final gate can leave earlier accepted duties live.
      await this.#settleSubmissions(failures);
      throwFailures(failures);
      if (!this.schedule) await captureQueuePrefix(this.device.queue);
    } finally { this.settling = false; }
  }

  async #settleSubmissions(failures) {
    const outcomes = await Promise.all(this.inFlight.map(entry => entry.fenceOutcome));
    this.inFlight.splice(0, outcomes.length);
    for (const outcome of outcomes) if (!outcome.ok) failures.add(outcome.error);
  }

  async discard() {
    this.#requireIdle();
    this.settling = true;
    try {
      let terminal;
      try { terminal = observeQueuePrefix(this.device.queue); }
      catch (error) { terminal = { ok: false, error }; }
      this.current = null; this.pendingFlops = 0;
      const buffers = this.transient; this.transient = [];
      const failures = new Set();
      await this.#settleSubmissions(failures);
      const outcome = await terminal;
      if (outcome.ok) {
        this.#unfenced?.forEach(buffer => buffer.destroy());
        this.#unfenced = null;
      } else failures.add(outcome.error);
      buffers.forEach(buffer => buffer.destroy());
      this.schedule = null;
      throwFailures(failures);
    } finally { this.settling = false; }
  }
}
