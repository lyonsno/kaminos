export const PRESSURE_SOLVER_LEGACY = 'legacy';
export const PRESSURE_SOLVER_CONVERGED = 'converged';
export const PRESSURE_SOLVER_CONVERGED_OPEN_TOP = 'converged-open-top';
export const PRESSURE_SOLVER_IDENTITY = 'converged-red-black-sor-v0';
export const PRESSURE_SOLVER_SOR_OMEGA = 1.9;
export const PRESSURE_SOLVER_DEFAULT_SWEEPS = 60;
export const PRESSURE_SOLVER_MAX_SWEEPS = 1000;

const PRESSURE_SOLVER_VALUES = Object.freeze([PRESSURE_SOLVER_LEGACY, PRESSURE_SOLVER_CONVERGED, PRESSURE_SOLVER_CONVERGED_OPEN_TOP]);

export function defaultPressureIterationsForScene(value) {
  return 2;
}

export function normalizePressureIterationCount(value, scene) {
  const requested = Math.round(Number(value));
  if (!Number.isFinite(requested)) return defaultPressureIterationsForScene(scene);
  return Math.max(0, Math.min(12, requested));
}

function normalizePressureSolverSweeps(value) {
  const requested = Math.round(Number(value));
  if (!Number.isFinite(requested)) return PRESSURE_SOLVER_DEFAULT_SWEEPS;
  return Math.max(1, Math.min(PRESSURE_SOLVER_MAX_SWEEPS, requested));
}

export function resolvePressureSolverConfig(controls = {}) {
  const requestedSolver = controls.pressureSolver === undefined || controls.pressureSolver === null
    ? PRESSURE_SOLVER_LEGACY
    : String(controls.pressureSolver).toLowerCase();
  const requestedSweeps = controls.pressureSolverIterations;
  const sweeps = normalizePressureSolverSweeps(requestedSweeps);
  const known = PRESSURE_SOLVER_VALUES.includes(requestedSolver);
  const converged = known && requestedSolver !== PRESSURE_SOLVER_LEGACY;
  const projection = Math.max(0, Math.min(1.5, Number.isFinite(Number(controls.projection)) ? Number(controls.projection) : 0.65));
  // Projection stays an operator gain in converged mode, clamped to full
  // projection; legacy keeps its material-weighted scene gain in-shader. Below
  // 1 the correction is a partial projection that leaves (1 - gain) of the
  // divergence even when the Poisson solve is exact; the receipt says which
  // regime is in force so a low solver residual is not read as incompressibility.
  // The dispatch gate is decided here, once, for both solvers: legacy pressure
  // iterations 0 (route override or the GPU-pressure impostor tier) and an
  // effective gain of zero turn all pressure work off. encodePressureProjection
  // consumes this decision so the receipt cannot say "full" while zero passes run.
  const legacyIterations = normalizePressureIterationCount(controls.pressureIterations, controls.volumeScene);
  const dispatchGain = projection;
  const disabledReason = legacyIterations <= 0
    ? 'pressure-iterations-zero'
    : (dispatchGain <= 0.001 ? 'projection-zero' : null);
  const dispatchEnabled = disabledReason === null;
  const projectionGain = converged ? Math.min(1, dispatchGain) : null;
  return {
    identity: PRESSURE_SOLVER_IDENTITY,
    requested: { solver: requestedSolver, iterations: requestedSweeps ?? null, legacyIterations: controls.pressureIterations ?? null },
    effective: {
      solver: converged ? PRESSURE_SOLVER_CONVERGED : PRESSURE_SOLVER_LEGACY,
      dispatch: dispatchEnabled ? (converged ? PRESSURE_SOLVER_CONVERGED : PRESSURE_SOLVER_LEGACY) : 'disabled',
      disabledReason,
      openTop: requestedSolver === PRESSURE_SOLVER_CONVERGED_OPEN_TOP,
      iterations: converged ? (dispatchEnabled ? sweeps : 0) : null,
      omega: converged ? PRESSURE_SOLVER_SOR_OMEGA : null,
      projectionGain,
      projection: converged
        ? (!dispatchEnabled ? 'disabled' : (projectionGain >= 1 ? 'full' : 'partial'))
        : null,
      reason: known ? null : 'unknown-solver',
    },
  };
}
