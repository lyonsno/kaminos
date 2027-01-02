import { createHash } from 'node:crypto';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';

export const WITNESS_SERVED_FILES = Object.freeze([
  'index.html',
  'src/scene-worker-page-entry.mjs',
  'src/scene-worker-workbench-host.mjs',
  'src/workbench-host/declarations.mjs',
  'experiments/material-hierarchy.experiment.mjs',
  'src/scene-worker.entry.bundle.mjs',
]);

export function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function persistReportSnapshot(reportPath, report) {
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

export function shapeRuntimeIdentityInputs({
  expectedCommit,
  expectedRepoRoot,
  reportDirty,
  dirtyEntries = [],
  runtimeConfig,
  observedServerCwd,
  servedDigests,
  checkoutDigests,
}) {
  return {
    expectedCommit,
    expectedRepoRoot,
    observedHeadCommit: runtimeConfig?.source?.commit ?? null,
    observedDirty: reportDirty,
    runtimeDirty: runtimeConfig?.source?.dirty,
    dirtyEntries,
    apiRepoRoot: runtimeConfig?.source?.repoRoot ?? null,
    observedServerCwd,
    servedDigests,
    checkoutDigests,
  };
}

export function verifyEffectiveRuntimeIdentity({
  expectedCommit,
  expectedRepoRoot,
  observedHeadCommit,
  observedDirty,
  runtimeDirty,
  dirtyEntries = [],
  apiRepoRoot,
  observedServerCwd,
  servedDigests,
  checkoutDigests,
}) {
  if (!expectedCommit || typeof expectedCommit !== 'string' || !/^[0-9a-f]{40}$/i.test(expectedCommit)) {
    throw new Error(`Invalid expectedCommit: ${expectedCommit}`);
  }
  if (observedHeadCommit !== expectedCommit) {
    throw new Error(`Runtime HEAD commit (${observedHeadCommit}) does not match reviewed checkout (${expectedCommit})`);
  }
  if (typeof observedDirty !== 'boolean') {
    throw new Error(`Checkout cleanliness observation must be an explicit boolean (observed ${String(observedDirty)})`);
  }
  if (observedDirty !== false) {
    throw new Error(`Refusing to record WebGPU witness against dirty worktree: ${JSON.stringify(dirtyEntries)}`);
  }
  if (typeof runtimeDirty !== 'boolean') {
    throw new Error(`Runtime /api/runtime-config source.dirty must be an explicit boolean (observed ${String(runtimeDirty)})`);
  }
  if (runtimeDirty !== false) {
    throw new Error('Refusing to record WebGPU witness when /api/runtime-config reports dirty=true');
  }
  const canonicalExpectedRoot = realpathSync(expectedRepoRoot);
  if (typeof apiRepoRoot !== 'string' || apiRepoRoot.length === 0) {
    throw new Error(`Missing /api/runtime-config source.repoRoot (${String(apiRepoRoot)})`);
  }
  const canonicalApiRoot = realpathSync(apiRepoRoot);
  if (canonicalApiRoot !== canonicalExpectedRoot) {
    throw new Error(`Runtime /api/runtime-config source.repoRoot (${canonicalApiRoot}) does not match reviewed checkout root (${canonicalExpectedRoot})`);
  }
  if (typeof observedServerCwd !== 'string' || observedServerCwd.length === 0) {
    throw new Error(`Missing independent lsof serve.py process cwd (${String(observedServerCwd)})`);
  }
  const canonicalServerRoot = realpathSync(observedServerCwd);
  if (canonicalServerRoot !== canonicalExpectedRoot) {
    throw new Error(`Independent lsof serve.py process cwd (${canonicalServerRoot}) does not match reviewed checkout root (${canonicalExpectedRoot})`);
  }
  if (!servedDigests || !checkoutDigests) {
    throw new Error('Missing served or checkout module SHA-256 digests');
  }
  const requiredKeys = Object.keys(checkoutDigests);
  if (requiredKeys.length === 0) {
    throw new Error('Checkout digest table must not be empty');
  }
  for (const relPath of requiredKeys) {
    const served = servedDigests[relPath];
    const expected = checkoutDigests[relPath];
    if (!expected || !served || served !== expected) {
      throw new Error(`Served file ${relPath} sha256 (${served ?? 'missing'}) does not match clean HEAD checkout (${expected ?? 'missing'})`);
    }
  }
  return {
    verifiedCommit: expectedCommit,
    verifiedRepoRoot: canonicalExpectedRoot,
    verifiedFiles: requiredKeys.length,
  };
}

export function qualifyPageAdapterProbe(adapterInfo) {
  return {
    routeAuthority: 'page-main-thread-navigator-gpu-probe',
    certifiesWorkerSelectedAdapter: false,
    adapter: adapterInfo ?? null,
  };
}

export function parseCoverageStatusLine(statuses) {
  if (!Array.isArray(statuses)) throw new Error('Expected status array from Material Hierarchy panel');
  for (const raw of statuses) {
    const text = String(raw ?? '');
    const match = text.match(/(\d+)\s+moves?\s*\/\s*(\d+)\s+checks?/i);
    if (match) {
      return {
        raw: text,
        moves: Number(match[1]),
        checks: Number(match[2]),
        mentionsFireDemand: /fire demand/i.test(text),
      };
    }
  }
  return null;
}

export function requireParsedCoverageStatusLine(statuses, stageLabel = 'coverage') {
  const parsed = parseCoverageStatusLine(statuses);
  if (!parsed || !Number.isInteger(parsed.moves) || !Number.isInteger(parsed.checks)) {
    throw new Error(`Missing numeric moves/checks coverage baseline at ${stageLabel}: ${JSON.stringify(statuses)}`);
  }
  return parsed;
}

export function requireWorkerCoverageBaseline(coverage, stageLabel = 'worker coverage') {
  if (!coverage || typeof coverage !== 'object' || !Number.isInteger(coverage.checks) || !Number.isInteger(coverage.moves)) {
    throw new Error(`Missing integer checks/moves coverage baseline at ${stageLabel}: ${JSON.stringify(coverage)}`);
  }
  return { checks: coverage.checks, moves: coverage.moves };
}

export function verifyCoverageProgress({
  baselineChecks,
  baselineMoves = 0,
  currentChecks,
  currentMoves,
  requireMove = false,
  effectiveMode,
  expectedMode = 'sources',
  effectiveMargin,
  expectedMargin = 0.25,
  demandStatus = null,
  mentionsFireDemand = false,
}) {
  if (effectiveMode !== expectedMode) {
    throw new Error(`Coverage mode mismatch: expected ${expectedMode}, observed ${effectiveMode}`);
  }
  if (!Number.isFinite(effectiveMargin) || Math.abs(effectiveMargin - expectedMargin) > 1e-6) {
    throw new Error(`Coverage margin mismatch: expected ${expectedMargin}, observed ${effectiveMargin}`);
  }
  if (expectedMode === 'sources' && mentionsFireDemand) {
    throw new Error('Sources-mode status unexpectedly reported an active fire-demand path');
  }
  if (expectedMode === 'sources' && demandStatus !== null && demandStatus !== 'source-only' && demandStatus !== 'not-requested') {
    throw new Error(`Sources-mode demandStatus must remain source-only (observed ${demandStatus})`);
  }
  if (!Number.isInteger(currentChecks) || !Number.isInteger(baselineChecks) || currentChecks <= baselineChecks) {
    throw new Error(`Coverage checks did not advance beyond preceding stage (${baselineChecks} -> ${currentChecks})`);
  }
  if (requireMove && (!Number.isInteger(currentMoves) || !Number.isInteger(baselineMoves) || currentMoves <= baselineMoves)) {
    throw new Error(`Coverage moves did not advance beyond preceding stage (${baselineMoves} -> ${currentMoves})`);
  }
  return {
    checksDelta: currentChecks - baselineChecks,
    movesDelta: Number.isInteger(currentMoves) && Number.isInteger(baselineMoves) ? currentMoves - baselineMoves : 0,
  };
}

export function verifyPostReplacementResidentReadback({
  preReplaceGeneration,
  postReplaceGeneration,
  read,
  fireCoverage,
  expectedMode = 'sources',
  expectedMargin = 0.25,
}) {
  if (!Number.isInteger(preReplaceGeneration) || !Number.isInteger(postReplaceGeneration) || postReplaceGeneration <= preReplaceGeneration) {
    throw new Error(`Scene generation did not advance across replacement (${preReplaceGeneration} -> ${postReplaceGeneration})`);
  }
  if (!read || read.enabled !== true) {
    throw new Error(`Expected post-replacement adaptive material enabled=true (observed ${JSON.stringify(read)})`);
  }
  if (read.allocationBackend !== 'gpu-resident') {
    throw new Error(`Expected post-replacement allocationBackend='gpu-resident' (observed ${String(read.allocationBackend)})`);
  }
  if (!Number.isFinite(read.allocatedBricks) || read.allocatedBricks <= 0 || !Number.isFinite(read.leafBricks) || read.leafBricks <= 0) {
    throw new Error(`Expected positive post-replacement resident brick counts (observed ${JSON.stringify(read)})`);
  }
  if (read.observation?.header !== true || !Number.isInteger(read.observation?.steps) || read.observation.steps < 1) {
    throw new Error(`Expected active post-replacement resident header observation (observed ${JSON.stringify(read.observation)})`);
  }
  if (!fireCoverage || typeof fireCoverage !== 'object') {
    throw new Error(`Missing post-replacement fireCoverage snapshot (${String(fireCoverage)})`);
  }
  if (fireCoverage.options?.mode !== expectedMode) {
    throw new Error(`Post-replacement coverage mode mismatch: expected ${expectedMode}, observed ${String(fireCoverage.options?.mode)}`);
  }
  if (!Number.isFinite(fireCoverage.options?.margin) || Math.abs(fireCoverage.options.margin - expectedMargin) > 1e-6) {
    throw new Error(`Post-replacement coverage margin mismatch: expected ${expectedMargin}, observed ${String(fireCoverage.options?.margin)}`);
  }
  if (expectedMode === 'sources' && fireCoverage.demandStatus !== 'source-only') {
    throw new Error(`Post-replacement sources-mode demandStatus must be 'source-only' (observed ${String(fireCoverage.demandStatus)})`);
  }
  return {
    routeAuthority: 'scene-worker-resident-material-hierarchy-readback',
    allocationBackend: read.allocationBackend,
    allocatedBricks: read.allocatedBricks,
    leafBricks: read.leafBricks,
    postReplaceObservation: read.observation,
    postReplaceCoverageMode: fireCoverage.options.mode,
    postReplaceCoverageMargin: fireCoverage.options.margin,
    postReplaceDemandStatus: fireCoverage.demandStatus,
  };
}

export function resolveIndependentTestingBrowser({
  requestedPath,
  existsFn = existsSync,
  realpathFn = realpathSync,
} = {}) {
  if (typeof requestedPath !== 'string' || !requestedPath.trim()) {
    throw new Error('Independent testing browser executable path is required (set KAMINOS_BROWSER or --chrome to Chrome for Testing)');
  }
  if (!existsFn(requestedPath)) {
    throw new Error(`Independent testing browser executable not found: ${requestedPath}`);
  }
  const resolved = realpathFn(requestedPath);
  if (typeof resolved !== 'string' || !resolved.trim()) {
    throw new Error(`Failed to resolve browser executable realpath for ${requestedPath}`);
  }
  const guiChromeBundleRe = /\/(?:Google Chrome(?: Canary| Beta| Dev)?|Chromium)\.app\/Contents\/MacOS\//i;
  const isChromeForTesting = /Google Chrome for Testing\.app\/Contents\/MacOS\/Google Chrome for Testing$/i.test(resolved);
  if (!isChromeForTesting && guiChromeBundleRe.test(resolved)) {
    throw new Error(
      `Refusing installed GUI Google Chrome executable (${resolved}); supply an independent Chrome for Testing executable instead`,
    );
  }
  return resolved;
}

export function stepReadbackReleaseTracker(tracker, {
  preReleaseObservedSteps,
  fireObsHeader,
  residentObsHeader,
  simSteps,
  observedSteps,
  requiredFrozenSimSteps = 4,
}) {
  if (!Number.isInteger(preReleaseObservedSteps) || preReleaseObservedSteps < 1) {
    throw new Error(`stepReadbackReleaseTracker requires positive integer preReleaseObservedSteps (observed ${String(preReleaseObservedSteps)})`);
  }
  if (!tracker) {
    if (fireObsHeader !== false || residentObsHeader !== false) {
      return { settled: false, tracker: null };
    }
    if (!Number.isInteger(simSteps) || !Number.isInteger(observedSteps)) {
      throw new Error(`Malformed counters on initial release sample (simSteps=${String(simSteps)}, observedSteps=${String(observedSteps)})`);
    }
    if (observedSteps < preReleaseObservedSteps || observedSteps > simSteps) {
      throw new Error(
        `Release observedSteps (${observedSteps}) lost continuity with pre-release resident observation (${preReleaseObservedSteps}, simSteps=${simSteps})`,
      );
    }
    return {
      settled: false,
      tracker: {
        preReleaseObservedSteps,
        releaseDetectedAtSimSteps: simSteps,
        anchorSimSteps: simSteps,
        anchorObservedSteps: observedSteps,
        preReleaseDrains: 0,
        samples: [{ simSteps, observedSteps, fireObsHeader, residentObsHeader }],
      },
    };
  }
  if (fireObsHeader !== false || residentObsHeader !== false) {
    throw new Error(
      `Contradictory observation header state during release interval (fireObsHeader=${String(fireObsHeader)}, residentObsHeader=${String(residentObsHeader)})`,
    );
  }
  if (!Number.isInteger(simSteps) || !Number.isInteger(observedSteps)) {
    throw new Error(
      `Missing or non-integer counters during release interval (simSteps=${String(simSteps)}, observedSteps=${String(observedSteps)})`,
    );
  }
  if (simSteps < tracker.anchorSimSteps) {
    throw new Error(`Simulation step counter regressed during release interval (${tracker.anchorSimSteps} -> ${simSteps})`);
  }
  if (observedSteps > tracker.releaseDetectedAtSimSteps) {
    throw new Error(
      `Post-release GPU readback was scheduled after release step ${tracker.releaseDetectedAtSimSteps} (observedSteps=${observedSteps})`,
    );
  }
  const samples = [...tracker.samples, { simSteps, observedSteps, fireObsHeader, residentObsHeader }];
  let nextTracker = { ...tracker, samples };
  if (observedSteps !== tracker.anchorObservedSteps) {
    if (observedSteps < tracker.anchorObservedSteps || tracker.preReleaseDrains >= 1) {
      throw new Error(
        `Expected observedSteps to stay frozen after single pre-release mapAsync drain (${tracker.anchorObservedSteps} -> ${observedSteps}, drains=${tracker.preReleaseDrains})`,
      );
    }
    nextTracker = {
      preReleaseObservedSteps: tracker.preReleaseObservedSteps,
      releaseDetectedAtSimSteps: tracker.releaseDetectedAtSimSteps,
      anchorSimSteps: simSteps,
      anchorObservedSteps: observedSteps,
      preReleaseDrains: tracker.preReleaseDrains + 1,
      samples,
    };
  }
  if (simSteps >= nextTracker.anchorSimSteps + requiredFrozenSimSteps) {
    return {
      settled: true,
      tracker: nextTracker,
      receipt: {
        preReleaseObservedSteps: nextTracker.preReleaseObservedSteps,
        releaseDetectedAtSimSteps: nextTracker.releaseDetectedAtSimSteps,
        preReleaseDrains: nextTracker.preReleaseDrains,
        frozenObservedSteps: nextTracker.anchorObservedSteps,
        simStepsAtFreezeAnchor: nextTracker.anchorSimSteps,
        simStepsAfterAdvance: simSteps,
        samples: nextTracker.samples,
      },
    };
  }
  return { settled: false, tracker: nextTracker };
}

export function verifyReplacementAndCloseState({
  particlesOpenRead,
  particlesState,
  afterClose,
}) {
  if (particlesState?.id !== 'optical-particles') {
    throw new Error(`Expected replacement experiment id 'optical-particles' (observed ${JSON.stringify(particlesState)})`);
  }
  if (!particlesOpenRead || typeof particlesOpenRead !== 'object') {
    throw new Error(`Expected non-null optical-particles open() read receipt (observed ${JSON.stringify(particlesOpenRead)})`);
  }
  if (!afterClose || afterClose.state?.id !== null || afterClose.contentChildCount !== 0) {
    throw new Error(`Expected closed Workbench experiment container after close() (observed ${JSON.stringify(afterClose)})`);
  }
  if (afterClose.fireObservationHeader !== false || afterClose.residentObservationHeader !== false) {
    throw new Error(
      `Expected both fire and resident observationHeader=false after close() (observed ${JSON.stringify(afterClose)})`,
    );
  }
  return true;
}

export async function finalizeWitnessCleanup({
  report,
  ws = null,
  browser = null,
  server = null,
  stopChildFn,
  leaseClaimed = false,
  leaseId = null,
  releaseLeaseFn,
  releaseReason = 'Worker Workbench host headless Chrome WebGPU witness completed and browser/server processes settled',
  runDir = null,
  rmRunDirFn = null,
}) {
  report.cleanup ??= {
    wsClosed: false,
    browserStopped: false,
    serverStopped: false,
    leaseReleased: false,
    leaseRetained: false,
    retainedHolder: null,
    runDirRemoved: false,
    errors: [],
  };
  try {
    ws?.close?.();
    report.cleanup.wsClosed = true;
  } catch (err) {
    report.cleanup.errors.push(`wsClose: ${err.message}`);
  }
  try {
    report.cleanup.browserStopped = browser ? Boolean(await stopChildFn(browser)) : true;
    if (!report.cleanup.browserStopped) {
      report.cleanup.errors.push(`stopBrowser: child pid=${browser?.pid ?? 'unknown'} remained unsettled`);
    }
  } catch (err) {
    report.cleanup.browserStopped = false;
    report.cleanup.errors.push(`stopBrowser: ${err.message}`);
  }
  try {
    report.cleanup.serverStopped = server ? Boolean(await stopChildFn(server)) : true;
    if (!report.cleanup.serverStopped) {
      report.cleanup.errors.push(`stopServer: child pid=${server?.pid ?? 'unknown'} remained unsettled`);
    }
  } catch (err) {
    report.cleanup.serverStopped = false;
    report.cleanup.errors.push(`stopServer: ${err.message}`);
  }

  const holdersSettled = report.cleanup.browserStopped === true
    && report.cleanup.serverStopped === true
    && report.cleanup.errors.filter(e => e.startsWith('stopBrowser:') || e.startsWith('stopServer:')).length === 0;

  if (leaseClaimed && leaseId) {
    if (holdersSettled) {
      try {
        await releaseLeaseFn(leaseId, releaseReason);
        report.cleanup.leaseReleased = true;
        report.cleanup.leaseRetained = false;
        report.cleanup.retainedHolder = null;
      } catch (err) {
        report.cleanup.leaseReleased = false;
        report.cleanup.leaseRetained = true;
        report.cleanup.errors.push(`releaseLease: ${err.message}`);
      }
    } else {
      report.cleanup.leaseReleased = false;
      report.cleanup.leaseRetained = true;
      report.cleanup.retainedHolder = {
        leaseId,
        browserPid: browser?.pid ?? null,
        browserExitCode: browser?.exitCode ?? null,
        browserSignalCode: browser?.signalCode ?? null,
        serverPid: server?.pid ?? null,
        serverExitCode: server?.exitCode ?? null,
        serverSignalCode: server?.signalCode ?? null,
        terminationErrors: [...report.cleanup.errors],
        recoveryRequired: 'Verify actual GPU holder and child processes have stopped on site before releasing Greenroom lease',
      };
    }
  } else {
    report.cleanup.leaseReleased = !leaseClaimed;
    report.cleanup.leaseRetained = false;
    report.cleanup.retainedHolder = null;
  }

  if (runDir && rmRunDirFn) {
    if (holdersSettled) {
      try {
        await rmRunDirFn(runDir);
        report.cleanup.runDirRemoved = true;
      } catch (err) {
        report.cleanup.errors.push(`rmRunDir: ${err.message}`);
      }
    } else {
      report.cleanup.runDirRemoved = false;
    }
  } else if (!runDir) {
    report.cleanup.runDirRemoved = true;
  }

  const cleanupHealthy = report.cleanup.browserStopped === true
    && report.cleanup.serverStopped === true
    && report.cleanup.leaseReleased === true
    && report.cleanup.leaseRetained === false
    && report.cleanup.errors.length === 0;

  report.ok = Boolean(report.assertionsPassed && cleanupHealthy);
  if (!cleanupHealthy) {
    report.failurePhase ??= 'cleanup';
  }
  return { cleanupHealthy, holdersSettled };
}
