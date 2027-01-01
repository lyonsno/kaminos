// The finger-fluid bench and the Finger Juice host tabs: their state, readouts, witness hooks and the
// helpers of the bench's frame loop. The frame loop itself and the route start-up are still in the page.
import { BIG_PAPA_FINGER_JUICE_HOST_PACKET_SCHEMA, BIG_PAPA_FINGER_JUICE_HOST_PACKET_ROUTE, KAMINOS_FINGER_JUICE_HOST_ROUTE, KAMINOS_FINGER_JUICE_HOST_STATE_SCHEMA } from '../finger-juice-host-core.js';
import { BIG_PAPA_FLUID_SOURCE_SCHEMA, KAMINOS_FINGER_FLUID_BENCH_ROUTE, createFingerFluidBenchState } from '../finger-fluid-bench-core.js';
import { createFingerFluidOracleABReplayUrls, createFingerFluidOracleCockpitState, fingerFluidOracleRequestedConfigFromParams, isFingerFluidOracleCockpitRoute } from '../finger-fluid-oracle-cockpit.js';
import { volumePrototype } from '../workbench-state/stage.mjs';

// The page loads the bench feature only when the route asks for the bench, and hands its exports over here.
// On every other route these stay undefined.
let createFingerFluidAnalyticJetDescriptor, measureFingerFluidAnalyticJetFirstImpact,
    createFingerFluidAnalyticImpactHandoffReceipt, KAMINOS_FINGER_FLUID_DEFAULT_CAPILLARY_STRENGTH,
    KAMINOS_FINGER_FLUID_DEFAULT_FREE_FLIGHT_VISCOSITY_BOOST, KAMINOS_FINGER_FLUID_DEFAULT_MAX_SPEED,
    KAMINOS_FINGER_FLUID_DEFAULT_PARTICLE_COUNT, KAMINOS_FINGER_FLUID_FIXED_STEP_SECONDS,
    KAMINOS_FINGER_FLUID_BENCH_TIME_INTEGRATION_CONTRACT, KAMINOS_FINGER_FLUID_DEFAULT_SUPPORT_FRICTION,
    KAMINOS_FINGER_FLUID_DEFAULT_THIN_SHEET_VORTICITY_ATTENUATION,
    KAMINOS_FINGER_FLUID_DEFAULT_UNSUPPORTED_SHEET_STRENGTH, KAMINOS_FINGER_FLUID_LIVE_INLET_AGE_CONTRACT,
    createFingerFluidAnalyticCarrierOpticalGeometry, createFingerFluidPulseControlReadout,
    createFingerFluidWaterfallOracleConfig, measureFingerFluidLiveInletReleasePlan, planFingerFluidLiveInletEconomics,
    resolveFingerFluidEnergyDiagnosticsMode, resolveFingerFluidColorMode, resolveFingerFluidTruthScene,
    resolveFingerFluidRendererMode, resolveFingerFluidOpticalDebugMode, resolveFingerFluidOpticalLightingMode,
    resolveFingerFluidOpticalFootprintMode, resolveFingerFluidTransmissionFootprintMode,
    resolveFingerFluidBodyTransportMode, resolveFingerFluidInterfaceFrequencyMode,
    resolveFingerFluidParticleShiftStrength, resolveFingerFluidSupportFriction, resolveFingerFluidChemistryDiffusion,
    resolveFingerFluidCapillaryStrength, resolveFingerFluidThinSheetVorticityAttenuation,
    resolveFingerFluidFreeFlightViscosityBoost, resolveFingerFluidMaxSpeed,
    resolveFingerFluidUnsupportedSheetStrength, resolveFingerFluidInletCutoffStep, resolveFingerFluidParticleCount,
    resolveFingerFluidWaterfallOraclePreset;
export function receiveFingerFluidBenchFeature(feature) {
  ({
    createFingerFluidAnalyticJetDescriptor, measureFingerFluidAnalyticJetFirstImpact,
    createFingerFluidAnalyticImpactHandoffReceipt, KAMINOS_FINGER_FLUID_DEFAULT_CAPILLARY_STRENGTH,
    KAMINOS_FINGER_FLUID_DEFAULT_FREE_FLIGHT_VISCOSITY_BOOST, KAMINOS_FINGER_FLUID_DEFAULT_MAX_SPEED,
    KAMINOS_FINGER_FLUID_DEFAULT_PARTICLE_COUNT, KAMINOS_FINGER_FLUID_FIXED_STEP_SECONDS,
    KAMINOS_FINGER_FLUID_BENCH_TIME_INTEGRATION_CONTRACT, KAMINOS_FINGER_FLUID_DEFAULT_SUPPORT_FRICTION,
    KAMINOS_FINGER_FLUID_DEFAULT_THIN_SHEET_VORTICITY_ATTENUATION,
    KAMINOS_FINGER_FLUID_DEFAULT_UNSUPPORTED_SHEET_STRENGTH, KAMINOS_FINGER_FLUID_LIVE_INLET_AGE_CONTRACT,
    createFingerFluidAnalyticCarrierOpticalGeometry, createFingerFluidPulseControlReadout,
    createFingerFluidWaterfallOracleConfig, measureFingerFluidLiveInletReleasePlan, planFingerFluidLiveInletEconomics,
    resolveFingerFluidEnergyDiagnosticsMode, resolveFingerFluidColorMode, resolveFingerFluidTruthScene,
    resolveFingerFluidRendererMode, resolveFingerFluidOpticalDebugMode, resolveFingerFluidOpticalLightingMode,
    resolveFingerFluidOpticalFootprintMode, resolveFingerFluidTransmissionFootprintMode,
    resolveFingerFluidBodyTransportMode, resolveFingerFluidInterfaceFrequencyMode,
    resolveFingerFluidParticleShiftStrength, resolveFingerFluidSupportFriction, resolveFingerFluidChemistryDiffusion,
    resolveFingerFluidCapillaryStrength, resolveFingerFluidThinSheetVorticityAttenuation,
    resolveFingerFluidFreeFlightViscosityBoost, resolveFingerFluidMaxSpeed,
    resolveFingerFluidUnsupportedSheetStrength, resolveFingerFluidInletCutoffStep, resolveFingerFluidParticleCount,
    resolveFingerFluidWaterfallOraclePreset,
  } = feature);
}

export const FINGER_JUICE_TAB_EMBED_ROUTE = 'kaminos-finger-juice-tab-embed-v0';
export const FINGER_JUICE_STANDALONE_ROUTE = 'lerms-finger-juice.html?lerms_world_finger_juice=1';
export const FINGER_JUICE_HOST_DEFAULT_ROOT = 'lerms-preview';
export const FINGER_JUICE_HOST_DEFAULT_PATH = 'big-papa-finger-juice-host-packet.json';
export const FINGER_JUICE_HOST_DEFAULT_URL = `/api/read?${new URLSearchParams({
  root: FINGER_JUICE_HOST_DEFAULT_ROOT,
  path: FINGER_JUICE_HOST_DEFAULT_PATH,
})}`;
export let fingerJuiceHostPacket = null;
export function setFingerJuiceHostPacket(value) { fingerJuiceHostPacket = value; }
export let fingerJuiceHostState = {
  schema: KAMINOS_FINGER_JUICE_HOST_STATE_SCHEMA,
  route: KAMINOS_FINGER_JUICE_HOST_ROUTE,
  status: 'idle',
  effectiveUrl: FINGER_JUICE_HOST_DEFAULT_URL,
  packetSchema: BIG_PAPA_FINGER_JUICE_HOST_PACKET_SCHEMA,
  packetRoute: BIG_PAPA_FINGER_JUICE_HOST_PACKET_ROUTE,
  sourceAuthority: 'pending',
  sourceTruthAuthority: 'pending',
  freshness: { status: 'pending' },
  terrain: {},
  previewParticles: [],
  previewTrails: [],
  downgrades: ['host_packet_preview_payload_not_native_render_buffer'],
  rejectedDebugSurfaces: [],
  error: null,
};
export function setFingerJuiceHostState(value) { fingerJuiceHostState = value; }
export let fingerJuiceHostRouteInitialized = false;
export function setFingerJuiceHostRouteInitialized(value) { fingerJuiceHostRouteInitialized = value; }
export let fingerFluidBenchRouteInitialized = false;
export function setFingerFluidBenchRouteInitialized(value) { fingerFluidBenchRouteInitialized = value; }
export let fingerFluidBenchAnimationFrame = null;
export function setFingerFluidBenchAnimationFrame(value) { fingerFluidBenchAnimationFrame = value; }
export let fingerFluidBenchFrameStartedAt = performance.now();
export function setFingerFluidBenchFrameStartedAt(value) { fingerFluidBenchFrameStartedAt = value; }
export let fingerFluidBenchLastFrameMs = 26.5;
export function setFingerFluidBenchLastFrameMs(value) { fingerFluidBenchLastFrameMs = value; }
export let fingerFluidBenchSolver = null;
export function setFingerFluidBenchSolver(value) { fingerFluidBenchSolver = value; }
export let fingerFluidBenchSolverPromise = null;
export function setFingerFluidBenchSolverPromise(value) { fingerFluidBenchSolverPromise = value; }
export let fingerFluidBenchRunning = false;
export function setFingerFluidBenchRunning(value) { fingerFluidBenchRunning = value; }
export let fingerFluidBenchSimulationPaused = false;
export function setFingerFluidBenchSimulationPaused(value) { fingerFluidBenchSimulationPaused = value; }
export let fingerFluidBenchCamera = { yaw: -0.62, pitch: 0.52, distance: 6.2, target: [0, -0.48, 0.2] };
export function setFingerFluidBenchCamera(value) { fingerFluidBenchCamera = value; }
export const FINGER_FLUID_ANALYTIC_CARRIER_MODES = Object.freeze([
  'particle_only',
  'analytic_carrier_only',
  'hybrid_analytic_carrier',
]);
export const FINGER_FLUID_ANALYTIC_CARRIER_SOURCE_MECHANICS_REVISION =
  '3db86bc203c954fb76d301e21b0ba7126d5c36be';
export const FINGER_FLUID_ANALYTIC_CARRIER_SMOKE_PACKET = Object.freeze({
  packet_id: 'outfoxed-analytic-carrier-smoke-source-v1',
  route_identity: 'kaminos/finger-fluid-bench/analytic-carrier-smoke-source-v1',
  artifact_sha256: '76b920f0af55234c2d64b8ec1807029409af3873b0d25ef702ec580f44da73f3',
  simulation_authority: 'live_simulation',
  authority: Object.freeze({ simulation_safe: true, stale: false }),
  emitters: Object.freeze([Object.freeze({
    id: 'index-finger',
    origin_world: Object.freeze([-0.16, 0.62, -0.9]),
    aim_world: Object.freeze([0.08, -0.3, 1]),
    radius: 0.055,
    strength: 1.05,
    active: true,
    emission_state: 'jet',
    source_flux_particles_per_second: 720,
    active_budget_particles: 720,
    lifetime_seconds: 2,
    residence_distance_world: 3,
  })]),
});
export const FINGER_FLUID_ANALYTIC_CARRIER_SUPPORT_IDENTITY = Object.freeze({
  schema: 'kaminos.portable-macro-support-source.v1',
  sourceId: 'finger-fluid-bench-toy-floor-v1',
  providerRoute: 'kaminos/finger-fluid-bench/toy-floor-signed-distance-v1',
  artifactSha256: 'c30a6700903800dbca456f8a48ef366dc9f59348b6017df2538509ce18be9059',
  terrainId: 'multi-regime-playground-toy-floor',
  terrainGeneration: 1,
  transformEpoch: 1,
  topologyEpoch: 1,
  supportEpoch: 1,
  remapEpoch: 0,
  stale: false,
  fallbackRoute: null,
});
export let fingerFluidBenchAnalyticCarrierState = {
  schema: 'kaminos.finger-fluid.analytic-carrier-browser-route.v1',
  requestedMode: 'not_requested',
  effectiveMode: 'not_requested',
  requestedRoute: null,
  effectiveRoute: null,
  fallbackRoute: null,
  status: 'inactive_not_requested',
  canonicalParticleVisibility: 'all',
  primaryOutputWritten: false,
  failurePhase: null,
  lastTrustworthyEvidence: 'route-not-requested',
};
export function setFingerFluidBenchAnalyticCarrierState(value) { fingerFluidBenchAnalyticCarrierState = value; }
export const FINGER_FLUID_PYRO_PRE_CONTACT_CAPTURE_MIN_SIM_STEPS = 180;
export const FINGER_FLUID_PYRO_SOURCE_MOTION_START_STEP = 220;
export const FINGER_FLUID_PYRO_SOURCE_MOTION_END_STEP = 230;
export const FINGER_FLUID_PYRO_SOURCE_DRY_POSITION = [0.65, -0.35, 0.51];
export const FINGER_FLUID_PYRO_SOURCE_WET_POSITION = [0.54, -0.81, 0.29];
export const FINGER_FLUID_PYRO_SOURCE_WET_POSITION_PROVENANCE = 'step-238-stable-contact-record-v0';
export let fingerFluidBenchConfig = null;
export function setFingerFluidBenchConfig(value) { fingerFluidBenchConfig = value; }
export let fingerFluidOracleCockpitState = null;
export function setFingerFluidOracleCockpitState(value) { fingerFluidOracleCockpitState = value; }
export let fingerFluidOracleCockpitControlsInstalled = false;
export function setFingerFluidOracleCockpitControlsInstalled(value) { fingerFluidOracleCockpitControlsInstalled = value; }
export let fingerFluidPyroCompositionState = {
  schema: 'kaminos.finger-fluid-pyro-composition.v0',
  requestedRoute: 'finger_fluid_pyro_composition=1',
  effectiveRoute: 'inactive',
  source: 'unbound',
  consumer: 'unbound',
  sameDevice: false,
};
export function setFingerFluidPyroCompositionState(value) { fingerFluidPyroCompositionState = value; }
export let fingerFluidPyroCompositionActivatedAtMs = null;
export function setFingerFluidPyroCompositionActivatedAtMs(value) { fingerFluidPyroCompositionActivatedAtMs = value; }
export let fingerFluidPyroCompositionSourceTrajectoryEnabled = true;
export function setFingerFluidPyroCompositionSourceTrajectoryEnabled(value) { fingerFluidPyroCompositionSourceTrajectoryEnabled = value; }

export function resolveFingerFluidAnalyticCarrierMode(value) {
  if (value === null || value === undefined || value === '') return 'not_requested';
  const mode = String(value);
  if (!FINGER_FLUID_ANALYTIC_CARRIER_MODES.includes(mode)) {
    throw new RangeError(`Unsupported Finger Fluid analytic carrier mode: ${mode}`);
  }
  return mode;
}

export function fingerFluidBenchConfigFromRoute(params = new URLSearchParams(window.location.search)) {
  const requestedTruthScene = params.get('finger_fluid_truth_scene') || 'multi_regime_playground';
  const oracleCockpitRequested = isFingerFluidOracleCockpitRoute(params)
    ? fingerFluidOracleRequestedConfigFromParams(params)
    : null;
  const effectiveTruthScene = resolveFingerFluidTruthScene(requestedTruthScene);
  const requestedWaterfallOraclePreset = params.get('finger_fluid_oracle_resolution')
    ?? oracleCockpitRequested?.resolutionPreset
    ?? 'baseline';
  const effectiveWaterfallOraclePreset = resolveFingerFluidWaterfallOraclePreset(requestedWaterfallOraclePreset);
  const waterfallOracleConfig = effectiveTruthScene === 'waterfall_resolution_oracle'
    ? createFingerFluidWaterfallOracleConfig(effectiveWaterfallOraclePreset)
    : null;
  const requestedColorMode = params.get('finger_fluid_color_mode') || 'phase';
  const requestedRendererMode = params.get('finger_fluid_renderer') || 'screen_space_surface';
  const requestedAnalyticCarrierMode = params.get('finger_fluid_analytic_carrier');
  const effectiveAnalyticCarrierMode = resolveFingerFluidAnalyticCarrierMode(
    requestedAnalyticCarrierMode,
  );
  const requestedOpticalDebugMode = params.get('finger_fluid_optical_debug') || 'shaded';
  const requestedOpticalLightingMode = params.get('finger_fluid_optical_lighting') || 'transport_only';
  const requestedOpticalFootprintMode = params.get('finger_fluid_optical_footprint') || 'resolved_detail';
  const requestedTransmissionFootprintMode = params.get('finger_fluid_transmission_footprint') || 'resolved_exit';
  const requestedBodyTransportMode = params.get('finger_fluid_body_transport') || 'geometric_slab';
  const requestedInterfaceFrequencyMode = params.get('finger_fluid_interface_frequency') || 'coupled_detail';
  const requestedParticleShiftStrength = Number(params.get('finger_fluid_particle_shift') ?? 0);
  const requestedSupportFriction = Number(params.get('finger_fluid_support_friction') ?? KAMINOS_FINGER_FLUID_DEFAULT_SUPPORT_FRICTION);
  const requestedChemistryDiffusion = Number(params.get('finger_fluid_chemistry_diffusion') ?? 0);
  const requestedCapillaryStrength = Number(params.get('finger_fluid_capillary_strength') ?? oracleCockpitRequested?.cohesion ?? KAMINOS_FINGER_FLUID_DEFAULT_CAPILLARY_STRENGTH);
  const requestedThinSheetVorticityAttenuation = Number(params.get('finger_fluid_thin_sheet_vorticity_attenuation') ?? KAMINOS_FINGER_FLUID_DEFAULT_THIN_SHEET_VORTICITY_ATTENUATION);
  const requestedFreeFlightViscosityBoost = Number(params.get('finger_fluid_free_flight_viscosity_boost') ?? oracleCockpitRequested?.viscosity ?? KAMINOS_FINGER_FLUID_DEFAULT_FREE_FLIGHT_VISCOSITY_BOOST);
  const requestedUnsupportedSheetStrength = Number(params.get('finger_fluid_unsupported_sheet_strength')
    ?? oracleCockpitRequested?.unsupportedSheetStrength
    ?? KAMINOS_FINGER_FLUID_DEFAULT_UNSUPPORTED_SHEET_STRENGTH);
  const requestedMaxFluidSpeed = Number(params.get('finger_fluid_max_speed')
    ?? KAMINOS_FINGER_FLUID_DEFAULT_MAX_SPEED);
  const requestedAdaptiveDensityValue = params.get('finger_fluid_adaptive_density');
  if (requestedAdaptiveDensityValue !== null && !['0', '1'].includes(requestedAdaptiveDensityValue)) {
    throw new RangeError(`Finger Fluid adaptive density must be 0 or 1: ${requestedAdaptiveDensityValue}`);
  }
  const requestedAdaptiveDensity = requestedAdaptiveDensityValue === '1';
  const requestedDensityCellRejectionValue = params.get('finger_fluid_density_cell_rejection');
  if (requestedDensityCellRejectionValue !== null && !['0', '1'].includes(requestedDensityCellRejectionValue)) {
    throw new RangeError(`Finger Fluid density cell rejection must be 0 or 1: ${requestedDensityCellRejectionValue}`);
  }
  const requestedDensityCellRejection = requestedDensityCellRejectionValue === '1';
  const requestedUniformVolumeDensityKernelValue = params.get('finger_fluid_uniform_volume_density_kernel');
  if (requestedUniformVolumeDensityKernelValue !== null
    && !['0', '1'].includes(requestedUniformVolumeDensityKernelValue)) {
    throw new RangeError(
      `Finger Fluid uniform volume density kernel must be 0 or 1: ${requestedUniformVolumeDensityKernelValue}`,
    );
  }
  const requestedUniformVolumeDensityKernel = requestedUniformVolumeDensityKernelValue === '1';
  const requestedParticleCount = Number(params.get('finger_fluid_particle_count')
    ?? oracleCockpitRequested?.particleCount
    ?? waterfallOracleConfig?.defaultParticleCount
    ?? KAMINOS_FINGER_FLUID_DEFAULT_PARTICLE_COUNT);
  const fixedVolumeReferenceParticleCountValue = params.get('finger_fluid_fixed_volume_reference_count');
  const requestedFixedVolumeReferenceParticleCount = fixedVolumeReferenceParticleCountValue === null
    ? null
    : Number(fixedVolumeReferenceParticleCountValue);
  if (requestedFixedVolumeReferenceParticleCount !== null
    && (!Number.isSafeInteger(requestedFixedVolumeReferenceParticleCount)
      || requestedFixedVolumeReferenceParticleCount < requestedParticleCount)) {
    throw new RangeError(
      `Fixed-volume reference count must be a safe integer at least as large as the requested population: ${fixedVolumeReferenceParticleCountValue}`,
    );
  }
  if (requestedFixedVolumeReferenceParticleCount !== null
    && effectiveTruthScene !== 'multi_regime_playground') {
    throw new RangeError(
      `Fixed-volume population comparison requires multi_regime_playground, not ${effectiveTruthScene}`,
    );
  }
  if (requestedFixedVolumeReferenceParticleCount !== null && requestedAdaptiveDensity) {
    throw new RangeError('Fixed-volume population comparison does not support adaptive density refinement');
  }
  const requestedPressureIterations = Number(params.get('finger_fluid_density_iterations') ?? oracleCockpitRequested?.pressureIterations ?? 3);
  const requestedEnergyDiagnosticsMode = params.get('finger_fluid_energy_diagnostics') ?? 'every_step';
  const requestedWitnessTargetStepValue = params.get('finger_fluid_witness_target_step');
  const requestedWitnessTargetStep = requestedWitnessTargetStepValue === null
    ? null
    : Number(requestedWitnessTargetStepValue);
  if (requestedWitnessTargetStep !== null
    && (!Number.isSafeInteger(requestedWitnessTargetStep) || requestedWitnessTargetStep < 1)) {
    throw new RangeError(`Finger Fluid witness target step must be a positive safe integer: ${requestedWitnessTargetStepValue}`);
  }
  const requestedWitnessStartStepValue = params.get('finger_fluid_witness_start_step');
  const requestedWitnessStartStep = requestedWitnessStartStepValue === null
    ? null
    : Number(requestedWitnessStartStepValue);
  if (
    requestedWitnessStartStep !== null
    && (
      !Number.isSafeInteger(requestedWitnessStartStep)
      || requestedWitnessStartStep < 1
      || requestedWitnessTargetStep === null
      || requestedWitnessStartStep >= requestedWitnessTargetStep
    )
  ) {
    throw new RangeError(
      `Finger Fluid witness start step must be a positive safe integer below the routed target: `
      + `${requestedWitnessStartStepValue}`,
    );
  }
  const requestedInletCutoffStepValue = params.get('finger_fluid_inlet_cutoff_step');
  const requestedInletCutoffStep = requestedInletCutoffStepValue === null
    ? null
    : Number(requestedInletCutoffStepValue);
  if (
    effectiveAnalyticCarrierMode !== 'not_requested'
    && effectiveTruthScene !== 'live_hand_inlets'
  ) {
    throw new Error(
      `Finger Fluid analytic carrier mode ${effectiveAnalyticCarrierMode} requires live_hand_inlets, not ${effectiveTruthScene}`,
    );
  }
  return {
    schema: 'kaminos.finger-fluid-bench.route-config.v0',
    oracleCockpitRequested,
    requestedTruthScene,
    effectiveTruthScene,
    requestedWaterfallOraclePreset,
    effectiveWaterfallOraclePreset,
    waterfallOracleConfig,
    requestedColorMode,
    effectiveColorMode: resolveFingerFluidColorMode(requestedColorMode),
    requestedRendererMode,
    effectiveRendererMode: resolveFingerFluidRendererMode(requestedRendererMode),
    requestedAnalyticCarrierMode: requestedAnalyticCarrierMode ?? 'not_requested',
    effectiveAnalyticCarrierMode,
    sphereDebugRoute: 'finger_fluid_renderer=sphere_debug',
    refractionRoute: 'finger_fluid_renderer=screen_space_refraction',
    requestedOpticalDebugMode,
    effectiveOpticalDebugMode: resolveFingerFluidOpticalDebugMode(requestedOpticalDebugMode),
    requestedOpticalLightingMode,
    effectiveOpticalLightingMode: resolveFingerFluidOpticalLightingMode(requestedOpticalLightingMode),
    requestedOpticalFootprintMode,
    effectiveOpticalFootprintMode: resolveFingerFluidOpticalFootprintMode(requestedOpticalFootprintMode),
    requestedTransmissionFootprintMode,
    effectiveTransmissionFootprintMode: resolveFingerFluidTransmissionFootprintMode(requestedTransmissionFootprintMode),
    requestedBodyTransportMode,
    effectiveBodyTransportMode: resolveFingerFluidBodyTransportMode(requestedBodyTransportMode),
    requestedInterfaceFrequencyMode,
    effectiveInterfaceFrequencyMode: resolveFingerFluidInterfaceFrequencyMode(requestedInterfaceFrequencyMode),
    requestedParticleShiftStrength,
    effectiveParticleShiftStrength: resolveFingerFluidParticleShiftStrength(requestedParticleShiftStrength),
    requestedSupportFriction,
    effectiveSupportFriction: resolveFingerFluidSupportFriction(requestedSupportFriction),
    requestedChemistryDiffusion,
    effectiveChemistryDiffusion: resolveFingerFluidChemistryDiffusion(requestedChemistryDiffusion),
    requestedCapillaryStrength,
    effectiveCapillaryStrength: resolveFingerFluidCapillaryStrength(requestedCapillaryStrength),
    requestedThinSheetVorticityAttenuation,
    effectiveThinSheetVorticityAttenuation: resolveFingerFluidThinSheetVorticityAttenuation(requestedThinSheetVorticityAttenuation),
    requestedFreeFlightViscosityBoost,
    effectiveFreeFlightViscosityBoost: resolveFingerFluidFreeFlightViscosityBoost(requestedFreeFlightViscosityBoost),
    requestedUnsupportedSheetStrength,
    effectiveUnsupportedSheetStrength: resolveFingerFluidUnsupportedSheetStrength(requestedUnsupportedSheetStrength),
    requestedMaxFluidSpeed,
    effectiveMaxFluidSpeed: resolveFingerFluidMaxSpeed(requestedMaxFluidSpeed),
    requestedAdaptiveDensity,
    effectiveAdaptiveDensity: requestedAdaptiveDensity,
    requestedDensityCellRejection,
    effectiveDensityCellRejection: requestedDensityCellRejection && !requestedAdaptiveDensity,
    densityCellRejectionBypassReason: requestedDensityCellRejection && requestedAdaptiveDensity
      ? 'adaptive_density_neighbor_radius'
      : null,
    requestedUniformVolumeDensityKernel,
    effectiveUniformVolumeDensityKernel: requestedUniformVolumeDensityKernel && !requestedAdaptiveDensity,
    uniformVolumeDensityKernelBypassReason: requestedUniformVolumeDensityKernel && requestedAdaptiveDensity
      ? 'adaptive_density_has_variable_particle_volumes'
      : null,
    requestedParticleCount,
    effectiveParticleCount: resolveFingerFluidParticleCount(requestedParticleCount),
    requestedFixedVolumeReferenceParticleCount,
    effectiveFixedVolumeReferenceParticleCount: requestedFixedVolumeReferenceParticleCount
      ?? resolveFingerFluidParticleCount(requestedParticleCount),
    requestedPressureIterations,
    effectivePressureIterations: Math.max(1, Math.min(12, Math.round(Number.isFinite(requestedPressureIterations) ? requestedPressureIterations : 3))),
    requestedEnergyDiagnosticsMode,
    effectiveEnergyDiagnosticsMode: resolveFingerFluidEnergyDiagnosticsMode(requestedEnergyDiagnosticsMode),
    requestedWitnessTargetStep,
    effectiveWitnessTargetStep: requestedWitnessTargetStep,
    requestedWitnessStartStep,
    effectiveWitnessStartStep: requestedWitnessStartStep,
    requestedInletCutoffStep,
    effectiveInletCutoffStep: resolveFingerFluidInletCutoffStep(requestedInletCutoffStep),
    timeIntegrationContract: KAMINOS_FINGER_FLUID_BENCH_TIME_INTEGRATION_CONTRACT,
    fixedTimeStepSeconds: KAMINOS_FINGER_FLUID_FIXED_STEP_SECONDS,
  };
}
export let fingerFluidBenchState = createFingerFluidBenchState({
  status: 'idle',
  viewport: { width: 0, height: 0 },
  basinFillRatio: 0.48,
  activeRatio: 0.42,
  frameTimeMsEstimate: fingerFluidBenchLastFrameMs,
});
export function setFingerFluidBenchState(value) { fingerFluidBenchState = value; }

export function ensureFingerJuiceTabFrameLoaded() {
  const fingerJuiceFrame = document.getElementById('finger-juice-viewport-frame');
  if (!fingerJuiceFrame || fingerJuiceFrame.src) return;
  fingerJuiceFrame.src = fingerJuiceFrame.dataset.src || FINGER_JUICE_STANDALONE_ROUTE;
}

export function fingerJuiceHostRouteFromParams(params = new URLSearchParams(window.location.search)) {
  const directUrl = params.get('finger_juice_host_url');
  if (directUrl) return { url: directUrl, mode: 'external_url' };
  const root = params.get('finger_juice_host_root');
  const path = params.get('finger_juice_host_path');
  if (root && path) {
    return {
      url: `/api/read?${new URLSearchParams({ root, path })}`,
      mode: 'root_path',
      root,
      path,
    };
  }
  return {
    url: FINGER_JUICE_HOST_DEFAULT_URL,
    mode: 'default_root_path',
    root: FINGER_JUICE_HOST_DEFAULT_ROOT,
    path: FINGER_JUICE_HOST_DEFAULT_PATH,
  };
}

export async function loadFingerJuiceHostPacketFromUrl(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Finger Juice host packet fetch failed ${response.status}: ${url}`);
  return response.json();
}

export function updateFingerJuiceHostReadout() {
  const state = fingerJuiceHostState;
  const sourceAuthorityEl = document.getElementById('finger-juice-host-source-authority');
  document.getElementById('finger-juice-host-packet-schema').textContent = state.packetSchema || BIG_PAPA_FINGER_JUICE_HOST_PACKET_SCHEMA;
  document.getElementById('finger-juice-host-packet-url').textContent = state.effectiveUrl || 'pending';
  sourceAuthorityEl.textContent = state.sourceAuthority || 'pending';
  document.getElementById('finger-juice-host-source-truth').textContent = state.sourceTruthAuthority || 'pending';
  document.getElementById('finger-juice-host-freshness').textContent = state.freshness?.status || 'pending';
  document.getElementById('finger-juice-host-terrain').textContent = state.terrain?.sampleChecksum || state.terrain?.couplingMode || 'pending';
  document.getElementById('finger-juice-host-particles').textContent = String(state.previewParticleCount ?? state.previewParticles?.length ?? 0);
  document.getElementById('finger-juice-host-hits').textContent = String(state.hitEventCount || 0);
  document.getElementById('finger-juice-host-render').textContent = state.renderDowngraded
    ? `${state.renderPayloadSchema || 'preview'} downgraded`
    : (state.renderPayloadSchema || 'pending');
  document.getElementById('finger-juice-host-custody').textContent = state.custody?.bigPapaOwns?.length
    ? 'split'
    : 'pending';
  sourceAuthorityEl.classList.toggle('present', state.sourceAuthority === 'synthetic_fixture' || state.sourceAuthority === 'live_simulation');
  sourceAuthorityEl.classList.toggle('missing', state.status === 'error' || state.sourceAuthority === 'pending');
  const downgradeList = document.getElementById('finger-juice-host-downgrades');
  downgradeList.innerHTML = '';
  const downgrades = state.downgrades?.length ? state.downgrades : ['host_packet_preview_payload_not_native_render_buffer'];
  for (const downgrade of downgrades) {
    const chip = document.createElement('span');
    chip.className = 'finger-juice-host-chip';
    chip.textContent = downgrade;
    downgradeList.appendChild(chip);
  }
  document.getElementById('finger-juice-host-overlay-body').textContent = [
    KAMINOS_FINGER_JUICE_HOST_ROUTE,
    state.packetSchema || BIG_PAPA_FINGER_JUICE_HOST_PACKET_SCHEMA,
    state.sourceAuthority || 'pending',
    state.freshness?.status || 'pending',
    ...(downgrades.slice(0, 2)),
  ].join(' · ');
}

export function projectFingerJuiceHostPoint(position, bounds, width, height) {
  const min = Array.isArray(bounds?.min) ? bounds.min : [-1, 0, -1];
  const max = Array.isArray(bounds?.max) ? bounds.max : [1, 1, 1];
  const spanX = Math.max(0.001, max[0] - min[0]);
  const spanY = Math.max(0.001, max[1] - min[1]);
  const spanZ = Math.max(0.001, max[2] - min[2]);
  const x = (position[0] - min[0]) / spanX;
  const y = (position[1] - min[1]) / spanY;
  const z = (position[2] - min[2]) / spanZ;
  const screenX = width * (0.5 + (x - 0.5) * 0.74 + (z - 0.5) * 0.22);
  const screenY = height * (0.62 - (y - 0.35) * 0.58 - (z - 0.5) * 0.18);
  return [screenX, screenY, z];
}

export function drawFingerJuiceHostPreview() {
  const canvas = document.getElementById('finger-juice-host-canvas');
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width * window.devicePixelRatio));
  const height = Math.max(1, Math.floor(rect.height * window.devicePixelRatio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  const gradient = ctx.createRadialGradient(width * 0.52, height * 0.52, width * 0.04, width * 0.5, height * 0.55, width * 0.7);
  gradient.addColorStop(0, '#182434');
  gradient.addColorStop(0.55, '#0b0f15');
  gradient.addColorStop(1, '#030405');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  const state = fingerJuiceHostState;
  const bounds = state.visual?.bounds || state.solver?.bounds || { min: [-1, 0, -1], max: [1, 1, 1] };
  ctx.save();
  ctx.globalAlpha = 0.45;
  ctx.strokeStyle = '#3d708a';
  ctx.lineWidth = Math.max(1, window.devicePixelRatio);
  const floorY = height * 0.72;
  ctx.beginPath();
  ctx.ellipse(width * 0.52, floorY, width * 0.28, height * 0.12, -0.08, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  for (const trail of state.previewTrails || []) {
    if (!trail.samples?.length) continue;
    ctx.save();
    ctx.strokeStyle = `rgba(${Math.round((trail.color?.[0] || 1) * 255)}, ${Math.round((trail.color?.[1] || 0.4) * 255)}, ${Math.round((trail.color?.[2] || 0.1) * 255)}, ${trail.color?.[3] || 0.55})`;
    ctx.lineWidth = Math.max(1.5, 2.5 * window.devicePixelRatio);
    ctx.beginPath();
    trail.samples.forEach((sample, index) => {
      const [x, y] = projectFingerJuiceHostPoint(sample, bounds, width, height);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.restore();
  }

  for (const particle of state.previewParticles || []) {
    const [x, y, z] = projectFingerJuiceHostPoint(particle.position, bounds, width, height);
    const radius = Math.max(3, particle.radius * Math.min(width, height) * (0.42 + z * 0.28));
    const [r, g, b, a] = particle.color || [1, 0.35, 0.08, 0.85];
    const glow = ctx.createRadialGradient(x, y, 0, x, y, radius * 2.7);
    glow.addColorStop(0, `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`);
    glow.addColorStop(0.38, `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a * 0.38})`);
    glow.addColorStop(1, `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, 0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, radius * 2.7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${Math.min(1, a + 0.15)})`;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function kaminosFingerJuiceHostDebugState() {
  return fingerJuiceHostState;
}

export function fingerJuiceChildDebugState() {
  const fingerJuiceFrame = document.getElementById('finger-juice-viewport-frame');
  try {
    const debug = fingerJuiceFrame.contentWindow.__lermsFingerJuiceDebug;
    return typeof debug === 'function' ? debug() : null;
  } catch (error) {
    return {
      error: String(error?.message || error),
      sourceDiagnostics: { authority: 'unreadable_child_frame' },
    };
  }
}

export function fingerJuiceChildCameraState() {
  const fingerJuiceFrame = document.getElementById('finger-juice-viewport-frame');
  try {
    const camera = fingerJuiceFrame.contentWindow.__lermsFingerJuiceCameraForWitness;
    return typeof camera === 'function' ? camera() : null;
  } catch {
    return null;
  }
}

export function sourceAuthorityFromFingerJuiceState(childState) {
  return childState?.sourceTruth?.authority
    || childState?.sourceDiagnostics?.authority
    || childState?.sourceDiagnostics?.sourceTruth?.authority
    || childState?.source?.authority
    || childState?.simulation_authority
    || childState?.emitterPacket?.simulation_authority
    || 'pending';
}

export function kaminosFingerJuiceTabDebugState() {
  const childState = fingerJuiceChildDebugState();
  const cameraState = fingerJuiceChildCameraState();
  const sourceAuthority = sourceAuthorityFromFingerJuiceState(childState);
  return {
    schema: 'kaminos.lerms-finger-juice-tab.v0',
    embedRoute: FINGER_JUICE_TAB_EMBED_ROUTE,
    standaloneRoute: FINGER_JUICE_STANDALONE_ROUTE,
    route: 'kaminos_lerms_finger_juice=1',
    childReady: !!childState && !childState.error,
    childRoute: childState?.effectiveRoute || childState?.solverRoute || null,
    solverBackend: childState?.solver_backend || childState?.solverBackend || null,
    renderBackend: childState?.render_backend || childState?.renderBackend || null,
    sourceAuthority,
    particleCount: childState?.particleCount ?? childState?.particles?.length ?? 0,
    hitCount: childState?.juiceHitEventCount ?? childState?.lermImpulseCount ?? 0,
    childState,
    cameraState,
  };
}

export function updateFingerJuiceTabReadout() {
  const state = kaminosFingerJuiceTabDebugState();
  document.getElementById('finger-juice-embed-route').textContent = state.embedRoute;
  document.getElementById('finger-juice-child-route').textContent = state.childRoute || 'pending';
  document.getElementById('finger-juice-source-authority').textContent = state.sourceAuthority || 'pending';
  document.getElementById('finger-juice-solver-backend').textContent = state.solverBackend || 'pending';
  document.getElementById('finger-juice-render-backend').textContent = state.renderBackend || 'pending';
  document.getElementById('finger-juice-particle-count').textContent = String(state.particleCount || 0);
  document.getElementById('finger-juice-hit-count').textContent = String(state.hitCount || 0);
  document.getElementById('finger-juice-camera-state').textContent = state.cameraState
    ? `z ${state.cameraState.zoom} p ${state.cameraState.panX},${state.cameraState.panY}`
    : 'pending';
  document.getElementById('finger-juice-source-authority').classList.toggle('present', state.sourceAuthority === 'synthetic_fixture' || state.sourceAuthority === 'live_simulation');
  document.getElementById('finger-juice-source-authority').classList.toggle('missing', state.sourceAuthority === 'pending' || state.sourceAuthority === 'unreadable_child_frame');
  return state;
}

export function updateFingerFluidBenchReadout() {
  const state = fingerFluidBenchState;
  const sourceEl = document.getElementById('finger-fluid-bench-source-schema');
  if (!sourceEl) return;
  sourceEl.textContent = state.source?.schema || BIG_PAPA_FLUID_SOURCE_SCHEMA;
  document.getElementById('finger-fluid-bench-status').textContent = state.status || 'pending';
  document.getElementById('finger-fluid-bench-solver').textContent = state.solver?.backend === 'webgpu_compute' ? 'WebGPU PBF 3D' : (state.solver?.backend || 'pending');
  const requestedRendererModeLabel = state.renderer?.requestedMode || 'pending';
  const effectiveRendererModeLabel = state.renderer?.effectiveMode || state.renderer?.backend || 'pending';
  document.getElementById('finger-fluid-bench-renderer-requested').textContent = requestedRendererModeLabel;
  document.getElementById('finger-fluid-bench-renderer').textContent = effectiveRendererModeLabel;
  const requestedOpticalLightingModeLabel = state.renderer?.requestedOpticalLightingMode || state.config?.requestedOpticalLightingMode || 'pending';
  const effectiveOpticalLightingModeLabel = state.renderer?.effectiveOpticalLightingMode || state.config?.effectiveOpticalLightingMode || 'pending';
  document.getElementById('finger-fluid-bench-lighting-requested').textContent = requestedOpticalLightingModeLabel;
  document.getElementById('finger-fluid-bench-lighting-effective').textContent = effectiveOpticalLightingModeLabel;
  const requestedOpticalFootprintModeLabel = state.renderer?.requestedOpticalFootprintMode || state.config?.requestedOpticalFootprintMode || 'pending';
  const effectiveOpticalFootprintModeLabel = state.renderer?.effectiveOpticalFootprintMode || state.config?.effectiveOpticalFootprintMode || 'pending';
  document.getElementById('finger-fluid-bench-footprint-requested').textContent = requestedOpticalFootprintModeLabel;
  document.getElementById('finger-fluid-bench-footprint-effective').textContent = effectiveOpticalFootprintModeLabel;
  const requestedTransmissionFootprintModeLabel = state.renderer?.requestedTransmissionFootprintMode || state.config?.requestedTransmissionFootprintMode || 'pending';
  const effectiveTransmissionFootprintModeLabel = state.renderer?.effectiveTransmissionFootprintMode || state.config?.effectiveTransmissionFootprintMode || 'pending';
  document.getElementById('finger-fluid-bench-transmission-footprint-requested').textContent = requestedTransmissionFootprintModeLabel;
  document.getElementById('finger-fluid-bench-transmission-footprint-effective').textContent = effectiveTransmissionFootprintModeLabel;
  const requestedBodyTransportModeLabel = state.renderer?.requestedBodyTransportMode || state.config?.requestedBodyTransportMode || 'pending';
  const effectiveBodyTransportModeLabel = state.renderer?.effectiveBodyTransportMode || state.config?.effectiveBodyTransportMode || 'pending';
  document.getElementById('finger-fluid-bench-body-transport-requested').textContent = requestedBodyTransportModeLabel;
  document.getElementById('finger-fluid-bench-body-transport-effective').textContent = effectiveBodyTransportModeLabel;
  const requestedInterfaceFrequencyModeLabel = state.renderer?.requestedInterfaceFrequencyMode || state.config?.requestedInterfaceFrequencyMode || 'pending';
  const effectiveInterfaceFrequencyModeLabel = state.renderer?.effectiveInterfaceFrequencyMode || state.config?.effectiveInterfaceFrequencyMode || 'pending';
  document.getElementById('finger-fluid-bench-interface-frequency-requested').textContent = requestedInterfaceFrequencyModeLabel;
  document.getElementById('finger-fluid-bench-interface-frequency-effective').textContent = effectiveInterfaceFrequencyModeLabel;
  document.getElementById('finger-fluid-bench-active').textContent = (state.visual?.activeRatio ?? 0).toFixed(2);
  document.getElementById('finger-fluid-bench-basin').textContent = (state.visual?.basinFillRatio ?? 0).toFixed(2);
  document.getElementById('finger-fluid-bench-frame-ms').textContent = `${(state.solver?.frameTimeMsEstimate ?? 0).toFixed(1)} ms`;
  document.getElementById('finger-fluid-bench-exports').textContent = state.compatibility?.lermsEventSchemas?.length ? 'juice-hit-event.v0' : 'pending';
  const downgradeList = document.getElementById('finger-fluid-bench-downgrades');
  downgradeList.innerHTML = '';
  for (const downgrade of state.downgrades || []) {
    const chip = document.createElement('span');
    chip.className = 'finger-fluid-bench-chip';
    chip.textContent = downgrade;
    downgradeList.appendChild(chip);
  }
  document.getElementById('finger-fluid-bench-overlay-body').textContent = [
    KAMINOS_FINGER_FLUID_BENCH_ROUTE,
    state.source?.sourceTruthAuthority || 'synthetic source',
    `${state.solver?.particleCount || 0} particles`,
    state.config?.effectiveTruthScene || 'multi_regime_playground',
    `${state.solver?.densityIterationCount || 0} density iterations`,
    `${state.playgroundZoneDiagnostics?.occupiedZoneCount || 0}/6 regimes`,
    `${state.interfaceCarrier?.activeCount || 0} interface records`,
    state.downgrades?.[0] || 'no downgrade recorded',
  ].join(' · ');
  const pulseControlElement = document.getElementById('finger-fluid-bench-pulse-control');
  const pulseControlReadout = state.runtime?.pulseControlReadout || null;
  pulseControlElement.hidden = !pulseControlReadout;
  pulseControlElement.textContent = pulseControlReadout?.text || '';
  updateFingerFluidOracleCockpitState(state.runtime || {});
}

export function replaceFingerFluidOracleUrl(nextUrl) {
  const next = new URL(nextUrl, window.location.href);
  window.history.replaceState(null, '', `${next.pathname}${next.search}${next.hash}`);
}

export function renderFingerFluidOracleCockpit() {
  const panel = document.getElementById('finger-fluid-oracle-cockpit-panel');
  if (!panel) return;
  const active = isFingerFluidOracleCockpitRoute(new URLSearchParams(window.location.search));
  panel.hidden = !active;
  if (!active) return;
  const state = fingerFluidOracleCockpitState || createFingerFluidOracleCockpitState({ url: window.location.href });
  const requested = state.requested;
  const setValue = (id, value) => {
    const el = document.getElementById(id);
    if (el && el.value !== String(value)) el.value = String(value);
  };
  setValue('finger-fluid-oracle-resolution', requested.resolutionPreset);
  setValue('finger-fluid-oracle-spacing', requested.particleSpacing);
  setValue('finger-fluid-oracle-kernel', requested.kernelScale);
  setValue('finger-fluid-oracle-flux', requested.sourceFlux);
  setValue('finger-fluid-oracle-pressure', requested.pressureIterations);
  setValue('finger-fluid-oracle-viscosity', requested.viscosity);
  setValue('finger-fluid-oracle-cohesion', requested.cohesion);
  setValue('finger-fluid-oracle-sheet-support', requested.unsupportedSheetStrength);
  setValue('finger-fluid-oracle-replay', requested.replayId);
  document.getElementById('finger-fluid-oracle-pause').textContent = requested.paused ? 'Resume' : 'Pause';
  document.getElementById('finger-fluid-oracle-fixed-camera').textContent = requested.fixedCamera ? 'Fixed Cam' : 'Camera';
  document.getElementById('finger-fluid-oracle-restart').disabled = !requested.restartRequired;
  document.getElementById('finger-fluid-oracle-requested').textContent = state.display.requestedSummary;
  document.getElementById('finger-fluid-oracle-effective').textContent = state.display.effectiveSummary;
  document.getElementById('finger-fluid-oracle-route').textContent = state.effective.routeIdentity.waterfallContinuityContract;
  document.getElementById('finger-fluid-oracle-unsupported').textContent = state.display.unsupportedSummary;
  document.getElementById('finger-fluid-oracle-warning').textContent = [
    state.operatorJudgment,
    requested.restartRequired ? 'restart required for structural URL change' : '',
  ].filter(Boolean).join(' | ');
  const replayUrls = createFingerFluidOracleABReplayUrls({
    url: window.location.href,
    replayId: requested.replayId || 'waterfall-oracle',
  });
  document.getElementById('finger-fluid-oracle-low-url').href = replayUrls.low;
  document.getElementById('finger-fluid-oracle-high-url').href = replayUrls.high;
}

export function updateFingerFluidOracleCockpitState(runtime = {}) {
  fingerFluidOracleCockpitState = createFingerFluidOracleCockpitState({
    url: window.location.href,
    effective: runtime,
  });
  renderFingerFluidOracleCockpit();
  return fingerFluidOracleCockpitState;
}

export function ensureFingerFluidBenchCanvasSize(canvas) {
  const rect = canvas.getBoundingClientRect();
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
  const width = Math.max(1, Math.floor(rect.width * pixelRatio));
  const height = Math.max(1, Math.floor(rect.height * pixelRatio));
  return { width, height };
}

export function fingerFluidCompositionCameraState() {
  return {
    schema: 'kaminos.finger-fluid-composition-camera.v0',
    controls: 'composition-camera-orbit-wheel-zoom-v0',
    yaw: fingerFluidBenchCamera.yaw,
    pitch: fingerFluidBenchCamera.pitch,
    distance: fingerFluidBenchCamera.distance,
    target: [...fingerFluidBenchCamera.target],
  };
}

export function setFingerFluidPyroCompositionPilotEnabled(enabled) {
  const receipt = volumePrototype.setLiquidFireSourcePilotEnabled(enabled === true);
  fingerFluidPyroCompositionState.sourcePilotEnabled = receipt.enabled;
  return receipt;
}

export function advanceFingerFluidPyroCompositionSource(stepCount) {
  if (fingerFluidPyroCompositionState.effectiveRoute !== 'same-device-liquid-contact-pyro-near-field-v0') return;
  if (!fingerFluidPyroCompositionSourceTrajectoryEnabled) return;
  const linear = Math.max(0, Math.min(1,
    (Number(stepCount) - FINGER_FLUID_PYRO_SOURCE_MOTION_START_STEP)
      / (FINGER_FLUID_PYRO_SOURCE_MOTION_END_STEP - FINGER_FLUID_PYRO_SOURCE_MOTION_START_STEP),
  ));
  const progress = linear * linear * (3 - 2 * linear);
  const position = FINGER_FLUID_PYRO_SOURCE_DRY_POSITION.map((start, axis) =>
    start + (FINGER_FLUID_PYRO_SOURCE_WET_POSITION[axis] - start) * progress);
  const updated = volumePrototype.updateVolumePrimitiveTransform(
    fingerFluidPyroCompositionState.sourcePrimitiveId,
    { position },
  );
  if (!updated) return;
  fingerFluidPyroCompositionState.sourcePrimitivePosition = [...updated.transform.position];
  fingerFluidPyroCompositionState.sourceTrajectoryProgress = progress;
  fingerFluidPyroCompositionState.sourceTrajectoryStep = Number(stepCount);
}

export function setFingerFluidPyroCompositionSourcePosition(position) {
  if (!volumePrototype || !fingerFluidPyroCompositionState.sourcePrimitiveId) return null;
  if (!Array.isArray(position) || position.length < 3 || position.slice(0, 3).some(value => !Number.isFinite(Number(value)))) {
    throw new Error('Finger Fluid Pyro source position must contain three finite coordinates');
  }
  const updated = volumePrototype.updateVolumePrimitiveTransform(
    fingerFluidPyroCompositionState.sourcePrimitiveId,
    { position: position.slice(0, 3).map(Number) },
  );
  if (!updated) return null;
  fingerFluidPyroCompositionSourceTrajectoryEnabled = false;
  fingerFluidPyroCompositionState.sourcePrimitivePosition = [...updated.transform.position];
  fingerFluidPyroCompositionState.sourceTrajectory = 'explicit-live-position-v0';
  return {
    sourcePrimitiveId: updated.id,
    position: [...updated.transform.position],
    simulationReset: false,
  };
}

export async function sampleFingerFluidPyroComposition() {
  const consumer = await volumePrototype?.sampleLiquidFireContactConsumer?.();
  const volume = volumePrototype?.debugState?.() || null;
  const contactPhase = (consumer?.sourceContactWetness || 0) > 0
    ? 'physical-contact-active'
    : 'physical-contact-awaiting-overlap';
  fingerFluidPyroCompositionState.contactPhase = contactPhase;
  return {
    ...fingerFluidPyroCompositionState,
    contactPhase,
    consumerWitness: consumer || null,
    volume,
    liquid: fingerFluidBenchSolver?.getDebugState?.() || null,
    camera: fingerFluidCompositionCameraState(),
    physicalTransferDispatchCount: volume?.liquidFireContactDispatchCount ?? 0,
  };
}

export async function requestFingerFluidBenchDiagnostics() {
  if (!fingerFluidBenchSolver?.available) return null;
  const diagnostics = await fingerFluidBenchSolver.requestDiagnostics();
  if (fingerFluidBenchRunning) updateFingerFluidBenchReadout();
  const runtime = fingerFluidBenchSolver.getDebugState();
  return {
    diagnosticsStepCount: diagnostics?.stepCount ?? null,
    diagnosticsRequestCount: runtime.diagnosticsRequestCount,
    diagnosticsCompletionCount: runtime.diagnosticsCompletionCount,
    diagnosticsLastDurationMs: runtime.diagnosticsLastDurationMs,
  };
}

export function setFingerFluidBenchLiveInletPacket(packet) {
  if (!fingerFluidBenchSolver?.available) {
    throw new Error('Finger Fluid solver unavailable for live-inlet packet publication');
  }
  if (fingerFluidBenchConfig?.effectiveTruthScene !== 'live_hand_inlets') {
    throw new Error(`Finger Fluid live-inlet packets require effective truth scene live_hand_inlets, not ${fingerFluidBenchConfig?.effectiveTruthScene || 'uninitialized'}`);
  }
  const receipt = fingerFluidBenchSolver.setLiveInletPacket(packet);
  const runtime = fingerFluidBenchSolver.getDebugState();
  if (fingerFluidBenchState) fingerFluidBenchState.runtime = runtime;
  updateFingerFluidBenchReadout();
  return {
    schema: 'kaminos.finger-fluid.live-inlet-publication-receipt.v0',
    ...receipt,
    runtimeEconomics: runtime.liveInlets,
  };
}

export function fingerFluidAnalyticCarrierToyFloorHeight(position) {
  const [x, , z] = position;
  const smoothstep = (edge0, edge1, value) => {
    const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  };
  const radial = 0.15 * (x * x + z * z);
  const sourceShelfWidth = 1 - smoothstep(1.55, 2.55, Math.abs(x + 0.35));
  const sourceShelf = (1 - smoothstep(-1.54, -1.31, z)) * 0.94 * sourceShelfWidth;
  const spillway = -0.17 * Math.exp(-x * x * 2.4) * Math.exp(-((z + 0.72) ** 2) * 1.1);
  const shallowPool = -0.15 * Math.exp(
    -((x - 1.42) ** 2) * 2 - ((z - 0.35) ** 2) * 1.7,
  );
  const deepPool = -0.34 * Math.exp(
    -((x + 1.42) ** 2) * 1.8 - ((z - 0.48) ** 2) * 1.45,
  );
  const catchBasin = -0.27 * Math.exp(-x * x * 0.62 - ((z - 2.05) ** 2) * 2.2);
  const leftGate = 0.22 * Math.exp(
    -((x + 0.58) ** 2) * 11 - ((z - 0.48) ** 2) * 4,
  );
  const rightGate = 0.22 * Math.exp(
    -((x - 0.58) ** 2) * 11 - ((z - 0.48) ** 2) * 4,
  );
  const toyRipple = 0.035 * Math.sin(x * 2.25) * Math.cos(z * 1.8);
  return -1.02
    + radial * 0.22
    + sourceShelf
    + spillway
    + shallowPool
    + deepPool
    + catchBasin
    + leftGate
    + rightGate
    + toyRipple;
}

export function createFingerFluidAnalyticCarrierSmokeSupportQuery() {
  const epsilon = 0.018;
  return {
    identity: FINGER_FLUID_ANALYTIC_CARRIER_SUPPORT_IDENTITY,
    maximumSignedDistanceRate: 32,
    sampleSignedDistance(position) {
      const height = fingerFluidAnalyticCarrierToyFloorHeight(position);
      const gradientX = (
        fingerFluidAnalyticCarrierToyFloorHeight([position[0] + epsilon, 0, position[2]])
        - fingerFluidAnalyticCarrierToyFloorHeight([position[0] - epsilon, 0, position[2]])
      ) / (2 * epsilon);
      const gradientZ = (
        fingerFluidAnalyticCarrierToyFloorHeight([position[0], 0, position[2] + epsilon])
        - fingerFluidAnalyticCarrierToyFloorHeight([position[0], 0, position[2] - epsilon])
      ) / (2 * epsilon);
      const length = Math.hypot(-gradientX, 1, -gradientZ);
      return {
        distance: position[1] - height,
        point: [position[0], height, position[2]],
        normal: [-gradientX / length, 1 / length, -gradientZ / length],
      };
    },
  };
}

export function configureFingerFluidAnalyticCarrierSmoke() {
  const requestedMode = fingerFluidBenchConfig.effectiveAnalyticCarrierMode;
  if (requestedMode === 'not_requested') return fingerFluidBenchAnalyticCarrierState;
  if (!fingerFluidBenchSolver?.available) {
    throw new Error('Finger Fluid solver unavailable for analytic carrier smoke admission');
  }
  if (requestedMode === 'particle_only') {
    const cleared = fingerFluidBenchSolver.clearAnalyticCarrierOpticalGeometry();
    fingerFluidBenchAnalyticCarrierState = {
      schema: 'kaminos.finger-fluid.analytic-carrier-browser-route.v1',
      requestedMode,
      effectiveMode: 'particle_only',
      requestedRoute: 'particle_only',
      effectiveRoute: 'particle_only',
      fallbackRoute: null,
      status: 'admitted_control',
      sourceMechanicsRevision: FINGER_FLUID_ANALYTIC_CARRIER_SOURCE_MECHANICS_REVISION,
      ageContract: KAMINOS_FINGER_FLUID_LIVE_INLET_AGE_CONTRACT,
      sourcePacketId: null,
      sourceRoute: null,
      sourceArtifactSha256: null,
      sourceGeneration: null,
      particleSuppressionContract: null,
      canonicalParticleVisibility: 'all',
      sampleCount: 0,
      primaryOutputWritten: false,
      failurePhase: null,
      lastTrustworthyEvidence: cleared.lastTrustworthyEvidence,
    };
    return fingerFluidBenchAnalyticCarrierState;
  }
  const packet = FINGER_FLUID_ANALYTIC_CARRIER_SMOKE_PACKET;
  const economics = planFingerFluidLiveInletEconomics(
    packet,
    fingerFluidBenchConfig.effectiveParticleCount,
  );
  const releasePlan = measureFingerFluidLiveInletReleasePlan(
    packet,
    fingerFluidBenchConfig.effectiveParticleCount,
  );
  const runtime = fingerFluidBenchSolver.getDebugState();
  const publication = {
    generation: runtime.liveInlets?.generation,
    packetId: runtime.liveInlets?.packetId,
    sourceRoute: runtime.liveInlets?.sourceRoute,
    artifactSha256: runtime.liveInlets?.artifactSha256,
  };
  const supportQuery = createFingerFluidAnalyticCarrierSmokeSupportQuery();
  const descriptor = createFingerFluidAnalyticJetDescriptor({
    packet,
    economics,
    releasePlan,
    publication,
    sourceMechanicsRevision: FINGER_FLUID_ANALYTIC_CARRIER_SOURCE_MECHANICS_REVISION,
    handId: 'operator-right-hand',
    fingerId: 'index',
    inletId: 'index-finger',
    material: {
      id: 'kaminos-water-v1',
      density: 998.2,
      chemistry: [0.04, 0.62, 0.21, 0.13],
    },
    sourceTimeInterval: [0, 2],
    gravity: [0, -9.81, 0],
    supportIdentity: FINGER_FLUID_ANALYTIC_CARRIER_SUPPORT_IDENTITY,
  });
  const impact = measureFingerFluidAnalyticJetFirstImpact(descriptor, supportQuery, {
    maximumFlightSeconds: 2,
    bracketStepSeconds: 1 / 120,
    timeToleranceSeconds: 1e-7,
  });
  const particleCount = 12;
  const transferDuration = particleCount / releasePlan.inlets[0].expectedParticleReleaseRate;
  const handoffReceipt = createFingerFluidAnalyticImpactHandoffReceipt({
    descriptor,
    impact,
    supportQuery,
    transitionGeneration: publication.generation + 1,
    transitionInterval: [impact.sourceEmissionTime, impact.sourceEmissionTime + transferDuration],
    particleAllocation: {
      allocationId: `${publication.packetId}/canonical-pool-generation-${publication.generation + 1}`,
      particleIds: Array.from({ length: particleCount }, (_, index) => index),
      particleVolume: releasePlan.particleVolume,
      velocities: Array.from({ length: particleCount }, () => impact.incomingVelocity),
      material: descriptor.material,
    },
    expectedParticleCount: particleCount,
  });
  const geometry = createFingerFluidAnalyticCarrierOpticalGeometry({
    descriptor,
    impact,
    handoffReceipt,
    sourceIndex: 0,
  });
  const canonicalParticleVisibility = requestedMode === 'analytic_carrier_only'
    ? 'hidden'
    : 'matching_pre_impact_suppressed';
  const admission = fingerFluidBenchSolver.setAnalyticCarrierOpticalGeometry(geometry, {
    canonicalParticleVisibility,
  });
  fingerFluidBenchAnalyticCarrierState = {
    schema: 'kaminos.finger-fluid.analytic-carrier-browser-route.v1',
    requestedMode,
    effectiveMode: requestedMode,
    requestedRoute: geometry.route.requested,
    effectiveRoute: admission.effectiveRoute,
    fallbackRoute: admission.fallbackRoute,
    status: admission.status,
    sourcePacketId: admission.sourcePacketId,
    sourceRoute: admission.sourceRoute,
    sourceArtifactSha256: admission.sourceArtifactSha256,
    sourceGeneration: admission.sourceGeneration,
    sourceMechanicsRevision: admission.sourceMechanicsRevision,
    ageContract: admission.ageContract,
    supportSourceId: admission.supportSourceId,
    supportEpoch: admission.supportEpoch,
    remapEpoch: admission.remapEpoch,
    handoffReceiptId: admission.handoffReceiptId,
    sampleCount: admission.sampleCount,
    particleSuppressionContract: requestedMode === 'hybrid_analytic_carrier'
      ? admission.particleSuppressionContract
      : null,
    canonicalParticleVisibility: admission.canonicalParticleVisibility,
    primaryOutputWritten: false,
    failurePhase: admission.failurePhase,
    lastTrustworthyEvidence: admission.lastTrustworthyEvidence,
  };
  return fingerFluidBenchAnalyticCarrierState;
}

export function setFingerFluidBenchAnalyticCarrierModeForWitness(mode) {
  const effectiveMode = resolveFingerFluidAnalyticCarrierMode(mode);
  if (effectiveMode === 'not_requested') {
    throw new Error(
      'Analytic carrier witness mode must be particle_only, analytic_carrier_only, or hybrid_analytic_carrier',
    );
  }
  if (fingerFluidBenchConfig?.effectiveTruthScene !== 'live_hand_inlets') {
    throw new Error('Analytic carrier witness mode requires live_hand_inlets');
  }
  fingerFluidBenchConfig = {
    ...fingerFluidBenchConfig,
    requestedAnalyticCarrierMode: effectiveMode,
    effectiveAnalyticCarrierMode: effectiveMode,
  };
  const evidence = configureFingerFluidAnalyticCarrierSmoke();
  if (fingerFluidBenchState?.runtime) {
    applyFingerFluidAnalyticCarrierRuntimeEvidence(fingerFluidBenchState.runtime);
  }
  updateFingerFluidBenchReadout();
  return { ...evidence };
}

export function applyFingerFluidAnalyticCarrierRuntimeEvidence(runtime) {
  const rendererEvidence = runtime.analyticCarrierOptics || {};
  const carrierActive = (
    fingerFluidBenchAnalyticCarrierState.effectiveMode === 'hybrid_analytic_carrier'
    || fingerFluidBenchAnalyticCarrierState.effectiveMode === 'analytic_carrier_only'
  );
  const hybridActive =
    fingerFluidBenchAnalyticCarrierState.effectiveMode === 'hybrid_analytic_carrier';
  runtime.analyticCarrierOptics = {
    geometrySchema: rendererEvidence.geometrySchema ?? null,
    gpuPayloadSchema: rendererEvidence.gpuPayloadSchema ?? null,
    visualOwnership: rendererEvidence.visualOwnership ?? null,
    accumulationDrawCount: rendererEvidence.accumulationDrawCount ?? 0,
    carrierDrawCount: rendererEvidence.lastFrameDrawCount ?? 0,
    ...fingerFluidBenchAnalyticCarrierState,
    admittedCarrierSourceIdentity: carrierActive ? {
      packetId: fingerFluidBenchAnalyticCarrierState.sourcePacketId,
      sourceRoute: fingerFluidBenchAnalyticCarrierState.sourceRoute,
      artifactSha256: fingerFluidBenchAnalyticCarrierState.sourceArtifactSha256,
      generation: fingerFluidBenchAnalyticCarrierState.sourceGeneration,
      sourceMechanicsRevision: fingerFluidBenchAnalyticCarrierState.sourceMechanicsRevision,
      ageContract: fingerFluidBenchAnalyticCarrierState.ageContract,
    } : null,
    particleSuppressionContract: hybridActive
      ? fingerFluidBenchAnalyticCarrierState.particleSuppressionContract
      : null,
    sampleCount: carrierActive ? fingerFluidBenchAnalyticCarrierState.sampleCount : 0,
    primaryOutputWritten: (rendererEvidence.lastFrameDrawCount || 0) > 0
      || fingerFluidBenchAnalyticCarrierState.effectiveMode === 'particle_only',
  };
  if (runtime.analyticCarrierOptics.primaryOutputWritten) {
    fingerFluidBenchAnalyticCarrierState.primaryOutputWritten = true;
      fingerFluidBenchAnalyticCarrierState.lastTrustworthyEvidence =
      fingerFluidBenchAnalyticCarrierState.effectiveMode === 'particle_only'
        ? 'particle-control-frame-rendered'
        : fingerFluidBenchAnalyticCarrierState.effectiveMode === 'analytic_carrier_only'
          ? 'analytic-carrier-only-accumulation-frame-rendered'
          : 'hybrid-carrier-accumulation-frame-rendered';
  }
  return runtime;
}

export function renderFingerFluidBenchCurrentStateForWitness(
  rendererMode,
  opticalDebugMode = fingerFluidBenchConfig.effectiveOpticalDebugMode,
  opticalLightingMode = fingerFluidBenchConfig.effectiveOpticalLightingMode,
  opticalFootprintMode = fingerFluidBenchConfig.effectiveOpticalFootprintMode,
  transmissionFootprintMode = fingerFluidBenchConfig.effectiveTransmissionFootprintMode,
  bodyTransportMode = fingerFluidBenchConfig.effectiveBodyTransportMode,
  interfaceFrequencyMode = fingerFluidBenchConfig.effectiveInterfaceFrequencyMode,
) {
  if (!fingerFluidBenchSolver?.available) throw new Error('Finger Fluid solver unavailable for same-state renderer witness');
  const effectiveRendererMode = resolveFingerFluidRendererMode(rendererMode);
  const effectiveOpticalDebugMode = resolveFingerFluidOpticalDebugMode(opticalDebugMode);
  const requestedOpticalLightingMode = String(opticalLightingMode || fingerFluidBenchConfig.effectiveOpticalLightingMode);
  const effectiveOpticalLightingMode = resolveFingerFluidOpticalLightingMode(requestedOpticalLightingMode);
  const requestedOpticalFootprintMode = String(opticalFootprintMode || fingerFluidBenchConfig.effectiveOpticalFootprintMode);
  const effectiveOpticalFootprintMode = resolveFingerFluidOpticalFootprintMode(requestedOpticalFootprintMode);
  const requestedTransmissionFootprintMode = String(transmissionFootprintMode || fingerFluidBenchConfig.effectiveTransmissionFootprintMode);
  const effectiveTransmissionFootprintMode = resolveFingerFluidTransmissionFootprintMode(requestedTransmissionFootprintMode);
  const requestedBodyTransportMode = String(bodyTransportMode || fingerFluidBenchConfig.effectiveBodyTransportMode);
  const effectiveBodyTransportMode = resolveFingerFluidBodyTransportMode(requestedBodyTransportMode);
  const requestedInterfaceFrequencyMode = String(interfaceFrequencyMode || fingerFluidBenchConfig.effectiveInterfaceFrequencyMode);
  const effectiveInterfaceFrequencyMode = resolveFingerFluidInterfaceFrequencyMode(requestedInterfaceFrequencyMode);
  const canvas = document.getElementById('finger-fluid-bench-canvas');
  if (!canvas) throw new Error('Finger Fluid canvas missing for same-state renderer witness');
  if (fingerFluidBenchAnimationFrame) cancelAnimationFrame(fingerFluidBenchAnimationFrame);
  fingerFluidBenchAnimationFrame = null;
  fingerFluidBenchRunning = false;
  fingerFluidBenchSolver.render({
    width: canvas.clientWidth,
    height: canvas.clientHeight,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
    rendererMode: effectiveRendererMode,
    opticalDebugMode: effectiveOpticalDebugMode,
    opticalLightingMode: requestedOpticalLightingMode,
    opticalFootprintMode: requestedOpticalFootprintMode,
    transmissionFootprintMode: requestedTransmissionFootprintMode,
    bodyTransportMode: requestedBodyTransportMode,
    interfaceFrequencyMode: requestedInterfaceFrequencyMode,
    ...fingerFluidBenchCamera,
  });
  const runtime = applyFingerFluidAnalyticCarrierRuntimeEvidence(
    fingerFluidBenchSolver.getDebugState(),
  );
  if (fingerFluidBenchState?.renderer) {
    fingerFluidBenchState.renderer.requestedMode = effectiveRendererMode;
    fingerFluidBenchState.renderer.effectiveMode = runtime.effectiveRendererMode;
    fingerFluidBenchState.renderer.requestedRenderer = runtime.requestedRenderer;
    fingerFluidBenchState.renderer.effectiveRenderer = runtime.effectiveRenderer;
    fingerFluidBenchState.renderer.fallbackReason = runtime.fallbackReason;
    fingerFluidBenchState.renderer.identity = runtime.effectiveRenderer;
    fingerFluidBenchState.renderer.sphereDebugRenderFrameCount = runtime.sphereDebugRenderFrameCount;
    fingerFluidBenchState.renderer.screenSpaceSurfaceRenderFrameCount = runtime.screenSpaceSurfaceRenderFrameCount;
    fingerFluidBenchState.renderer.screenSpaceRefractionRenderFrameCount = runtime.screenSpaceRefractionRenderFrameCount;
    fingerFluidBenchState.renderer.requestedOpticalDebugMode = effectiveOpticalDebugMode;
    fingerFluidBenchState.renderer.effectiveOpticalDebugMode = runtime.opticalDebugMode;
    fingerFluidBenchState.renderer.requestedOpticalLightingMode = requestedOpticalLightingMode;
    fingerFluidBenchState.renderer.effectiveOpticalLightingMode = runtime.effectiveOpticalLightingMode;
    fingerFluidBenchState.renderer.requestedOpticalLightingRoute = runtime.requestedOpticalLightingRoute;
    fingerFluidBenchState.renderer.effectiveOpticalLightingRoute = runtime.effectiveOpticalLightingRoute;
    fingerFluidBenchState.renderer.opticalLightingFallbackReason = runtime.opticalLightingFallbackReason;
    fingerFluidBenchState.renderer.requestedOpticalFootprintMode = requestedOpticalFootprintMode;
    fingerFluidBenchState.renderer.effectiveOpticalFootprintMode = runtime.effectiveOpticalFootprintMode;
    fingerFluidBenchState.renderer.requestedOpticalFootprintRoute = runtime.requestedOpticalFootprintRoute;
    fingerFluidBenchState.renderer.effectiveOpticalFootprintRoute = runtime.effectiveOpticalFootprintRoute;
    fingerFluidBenchState.renderer.opticalFootprintFallbackReason = runtime.opticalFootprintFallbackReason;
    fingerFluidBenchState.renderer.requestedTransmissionFootprintMode = requestedTransmissionFootprintMode;
    fingerFluidBenchState.renderer.effectiveTransmissionFootprintMode = runtime.effectiveTransmissionFootprintMode;
    fingerFluidBenchState.renderer.requestedTransmissionFootprintRoute = runtime.requestedTransmissionFootprintRoute;
    fingerFluidBenchState.renderer.effectiveTransmissionFootprintRoute = runtime.effectiveTransmissionFootprintRoute;
    fingerFluidBenchState.renderer.transmissionFootprintFallbackReason = runtime.transmissionFootprintFallbackReason;
    fingerFluidBenchState.renderer.requestedBodyTransportMode = requestedBodyTransportMode;
    fingerFluidBenchState.renderer.effectiveBodyTransportMode = runtime.effectiveBodyTransportMode;
    fingerFluidBenchState.renderer.requestedBodyTransportRoute = runtime.requestedBodyTransportRoute;
    fingerFluidBenchState.renderer.effectiveBodyTransportRoute = runtime.effectiveBodyTransportRoute;
    fingerFluidBenchState.renderer.bodyTransportFallbackReason = runtime.bodyTransportFallbackReason;
    fingerFluidBenchState.renderer.requestedInterfaceFrequencyMode = requestedInterfaceFrequencyMode;
    fingerFluidBenchState.renderer.effectiveInterfaceFrequencyMode = runtime.effectiveInterfaceFrequencyMode;
    fingerFluidBenchState.renderer.requestedInterfaceFrequencyRoute = runtime.requestedInterfaceFrequencyRoute;
    fingerFluidBenchState.renderer.effectiveInterfaceFrequencyRoute = runtime.effectiveInterfaceFrequencyRoute;
    fingerFluidBenchState.renderer.interfaceFrequencyFallbackReason = runtime.interfaceFrequencyFallbackReason;
  }
  fingerFluidBenchState.runtime = runtime;
  updateFingerFluidBenchReadout();
  return {
    schema: 'kaminos.finger-fluid.same-state-renderer-witness.v0',
    requestedRendererMode: effectiveRendererMode,
    effectiveRendererMode: runtime.effectiveRendererMode,
    requestedRenderer: runtime.requestedRenderer,
    effectiveRenderer: runtime.effectiveRenderer,
    fallbackReason: runtime.fallbackReason,
    stepCount: runtime.stepCount,
    directRenderFrameCount: runtime.directRenderFrameCount,
    sphereDebugRenderFrameCount: runtime.sphereDebugRenderFrameCount,
    screenSpaceSurfaceRenderFrameCount: runtime.screenSpaceSurfaceRenderFrameCount,
    screenSpaceRefractionRenderFrameCount: runtime.screenSpaceRefractionRenderFrameCount,
    requestedOpticalDebugMode: effectiveOpticalDebugMode,
    effectiveOpticalDebugMode: runtime.opticalDebugMode,
    requestedOpticalLightingMode,
    effectiveOpticalLightingMode: runtime.effectiveOpticalLightingMode,
    requestedOpticalLightingRoute: runtime.requestedOpticalLightingRoute,
    effectiveOpticalLightingRoute: runtime.effectiveOpticalLightingRoute,
    opticalLightingFallbackReason: runtime.opticalLightingFallbackReason,
    requestedOpticalFootprintMode,
    effectiveOpticalFootprintMode: runtime.effectiveOpticalFootprintMode,
    requestedOpticalFootprintRoute: runtime.requestedOpticalFootprintRoute,
    effectiveOpticalFootprintRoute: runtime.effectiveOpticalFootprintRoute,
    opticalFootprintFallbackReason: runtime.opticalFootprintFallbackReason,
    requestedTransmissionFootprintMode,
    effectiveTransmissionFootprintMode: runtime.effectiveTransmissionFootprintMode,
    requestedTransmissionFootprintRoute: runtime.requestedTransmissionFootprintRoute,
    effectiveTransmissionFootprintRoute: runtime.effectiveTransmissionFootprintRoute,
    transmissionFootprintFallbackReason: runtime.transmissionFootprintFallbackReason,
    requestedBodyTransportMode,
    effectiveBodyTransportMode: runtime.effectiveBodyTransportMode,
    requestedBodyTransportRoute: runtime.requestedBodyTransportRoute,
    effectiveBodyTransportRoute: runtime.effectiveBodyTransportRoute,
    bodyTransportFallbackReason: runtime.bodyTransportFallbackReason,
    requestedInterfaceFrequencyMode,
    effectiveInterfaceFrequencyMode: runtime.effectiveInterfaceFrequencyMode,
    requestedInterfaceFrequencyRoute: runtime.requestedInterfaceFrequencyRoute,
    effectiveInterfaceFrequencyRoute: runtime.effectiveInterfaceFrequencyRoute,
    interfaceFrequencyFallbackReason: runtime.interfaceFrequencyFallbackReason,
    supportPresentationEvidence: runtime.supportPresentationEvidence,
    linearHdrSceneEvidence: runtime.linearHdrSceneEvidence,
    finalPresentationEvidence: runtime.finalPresentationEvidence,
    deferredSceneEvidence: runtime.deferredSceneEvidence,
    screenSpaceSurfaceEvidence: runtime.screenSpaceSurfaceEvidence,
    refractionEvidence: runtime.refractionEvidence,
    ...(runtime.worldSpaceReflectionEvidence ? {
      worldSpaceReflectionEvidence: runtime.worldSpaceReflectionEvidence,
    } : {}),
    ...(runtime.opticalQueryEvidence ? {
      opticalQueryEvidence: runtime.opticalQueryEvidence,
    } : {}),
    ...(runtime.environmentMapEvidence ? {
      environmentMapEvidence: runtime.environmentMapEvidence,
    } : {}),
    analyticCarrierOptics: runtime.analyticCarrierOptics,
  };
}

export function setFingerFluidBenchReflectionMeshPhaseForWitness(phase) {
  if (!fingerFluidBenchSolver?.available) throw new Error('Finger Fluid solver unavailable for reflection mesh witness');
  return fingerFluidBenchSolver.setReflectionMeshPhaseForWitness(phase);
}

export function advanceFingerFluidBenchToStepForWitness(targetStep) {
  if (!fingerFluidBenchSolver?.available) {
    throw new Error('Finger Fluid solver unavailable for exact-step witness advance');
  }
  if (!fingerFluidBenchSimulationPaused) {
    throw new Error('Finger Fluid exact-step witness advance requires a paused simulation');
  }
  if (!Number.isSafeInteger(targetStep) || targetStep < 1) {
    throw new Error(`Finger Fluid exact-step witness target is invalid: ${targetStep}`);
  }
  if (
    fingerFluidBenchConfig.effectiveWitnessTargetStep !== null
    && targetStep > fingerFluidBenchConfig.effectiveWitnessTargetStep
  ) {
    throw new Error(
      `Finger Fluid exact-step witness target exceeds the routed target: `
      + `${targetStep} > ${fingerFluidBenchConfig.effectiveWitnessTargetStep}`,
    );
  }
  const startStep = fingerFluidBenchSolver.getDebugState().stepCount;
  if (targetStep <= startStep) {
    throw new Error(
      `Finger Fluid exact-step witness target must advance the simulation: `
      + `${targetStep} <= ${startStep}`,
    );
  }
  let endStep = startStep;
  while (endStep < targetStep) {
    fingerFluidBenchSolver.step(KAMINOS_FINGER_FLUID_FIXED_STEP_SECONDS);
    endStep = fingerFluidBenchSolver.getDebugState().stepCount;
  }
  if (endStep !== targetStep) {
    throw new Error(
      `Finger Fluid exact-step witness advance overshot its target: ${endStep} != ${targetStep}`,
    );
  }
  renderFingerFluidBenchCurrentStateForWitness(
    fingerFluidBenchConfig.effectiveRendererMode,
    fingerFluidBenchConfig.effectiveOpticalDebugMode,
    fingerFluidBenchConfig.requestedOpticalLightingMode,
    fingerFluidBenchConfig.requestedOpticalFootprintMode,
    fingerFluidBenchConfig.requestedTransmissionFootprintMode,
    fingerFluidBenchConfig.requestedBodyTransportMode,
    fingerFluidBenchConfig.requestedInterfaceFrequencyMode,
  );
  const runtime = fingerFluidBenchState.runtime;
  runtime.requestedWitnessTargetStep = fingerFluidBenchConfig.requestedWitnessTargetStep;
  runtime.effectiveWitnessTargetStep = fingerFluidBenchConfig.effectiveWitnessTargetStep;
  runtime.requestedWitnessStartStep = fingerFluidBenchConfig.requestedWitnessStartStep;
  runtime.effectiveWitnessStartStep = fingerFluidBenchConfig.effectiveWitnessStartStep;
  runtime.witnessStartAutoPaused = fingerFluidBenchConfig.effectiveWitnessStartStep !== null
    && fingerFluidBenchSimulationPaused
    && endStep === fingerFluidBenchConfig.effectiveWitnessStartStep;
  runtime.witnessTargetAutoPaused = fingerFluidBenchConfig.effectiveWitnessTargetStep !== null
    && fingerFluidBenchSimulationPaused
    && endStep === targetStep;
  runtime.pulseControlReadout = createFingerFluidPulseControlReadout({
    stepCount: endStep,
    inletCutoffStep: fingerFluidBenchConfig.effectiveInletCutoffStep,
    witnessTargetStep: fingerFluidBenchConfig.effectiveWitnessTargetStep,
    paused: fingerFluidBenchSimulationPaused,
  });
  updateFingerFluidBenchReadout();
  return {
    schema: 'kaminos.finger-fluid.exact-step-witness-advance.v0',
    startStep,
    endStep,
    targetStep,
    exact: endStep === targetStep,
    fixedTimeStepSeconds: KAMINOS_FINGER_FLUID_FIXED_STEP_SECONDS,
  };
}

export function stopFingerFluidBench() {
  fingerFluidBenchRunning = false;
  if (fingerFluidBenchAnimationFrame) cancelAnimationFrame(fingerFluidBenchAnimationFrame);
  fingerFluidBenchAnimationFrame = null;
}

export function kaminosFingerFluidBenchDebugState() {
  return fingerFluidBenchState;
}
