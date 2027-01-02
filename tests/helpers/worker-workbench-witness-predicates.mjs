import { createHash } from 'node:crypto';
import { realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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

export function verifyEffectiveRuntimeIdentity({
  expectedCommit,
  expectedRepoRoot,
  observedHeadCommit,
  observedDirty,
  dirtyEntries = [],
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
  if (observedDirty) {
    throw new Error(`Refusing to record WebGPU witness against dirty worktree: ${JSON.stringify(dirtyEntries)}`);
  }
  const canonicalExpectedRoot = realpathSync(expectedRepoRoot);
  const canonicalServerRoot = observedServerCwd ? realpathSync(observedServerCwd) : null;
  if (canonicalServerRoot !== canonicalExpectedRoot) {
    throw new Error(`serve.py process cwd (${canonicalServerRoot}) does not match reviewed checkout root (${canonicalExpectedRoot})`);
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

export function verifyCoverageProgress({
  baselineChecks = 0,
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
